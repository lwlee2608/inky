import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createConnection } from "node:net";
import { fileURLToPath } from "node:url";
import { local, messages } from "./local.ts";
import { conversation } from "./conversation.ts";
import { questions } from "./questions.ts";
import { control, controlLifetime, type Grant, type Phone, type Command } from "./control.ts";
import { VERSION, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import QRCode from "qrcode";

// Two modules per cell, with a four-module white border even on a dark terminal.
function renderQR(text: string) {
  const { size, data } = QRCode.create(text, { errorCorrectionLevel: "L" }).modules;
  const pixel = (x: number, y: number) => x < 0 || y < 0 || x >= size || y >= size ? 0 : data[y * size + x];
  const rows: string[] = [];
  for (let y = -5; y < size + 4; y += 2) {
    let line = "";
    for (let x = -4; x < size + 4; x++) line += " ▀▄█"[pixel(x, y) + 2 * pixel(x, y + 1)];
    rows.push(`\x1b[30;107m${line}\x1b[0m`);
  }
  return rows;
}

// Preserve local CA trust, never arbitrary Node flags, credentials or TLS bypasses.
export function helperOptions(origin: string) {
  const { HOME, DBUS_SESSION_BUS_ADDRESS, NODE_EXTRA_CA_CERTS, NODE_USE_SYSTEM_CA, SSL_CERT_FILE, SSL_CERT_DIR, NODE_OPTIONS } = process.env;
  const args = [...(NODE_OPTIONS ?? "").split(/\s+/), ...process.execArgv];
  return {
    env: { HOME, ...(DBUS_SESSION_BUS_ADDRESS && { DBUS_SESSION_BUS_ADDRESS }), INKY_ORIGIN: origin, NODE_EXTRA_CA_CERTS, NODE_USE_SYSTEM_CA, SSL_CERT_FILE, SSL_CERT_DIR },
    execArgv: args.filter(arg => arg === "--use-system-ca" || arg === "--use-openssl-ca"),
  };
}

// A session socket is a lease: even SIGKILL closes it. The detached helper
// survives the terminal that launched it, but not the last lease.
function attach(origin: string, helper: URL, lost: () => void, receive: (frame: Record<string, unknown>) => void) {
  const { path } = local(origin);
  let closed = false;
  let ready = false;
  let publish: ReturnType<typeof messages> | undefined;
  let retry: NodeJS.Timeout | undefined;
  let lastLaunch = -Infinity;
  let delay = 100;
  function connect() {
    const socket = createConnection(path);
    socket.unref();
    const send = messages(socket, message => {
      if (message.ready === true) {
        ready = true;
        publish = send;
        delay = 100;
      }
      if (!closed && ready) receive(message);
    });
    socket.once("connect", () => send({ role: "session", origin }));
    socket.once("error", (error: NodeJS.ErrnoException) => {
      if (closed || !["ENOENT", "ECONNREFUSED"].includes(error.code ?? "") || performance.now() - lastLaunch < 2000) return;
      lastLaunch = performance.now();
      const { env, execArgv } = helperOptions(origin);
      const child = spawn(process.execPath, [...execArgv, fileURLToPath(helper)], { env, detached: true, stdio: "ignore" });
      child.on("error", () => {});
      child.unref();
    });
    socket.once("close", () => {
      ready = false;
      publish = undefined;
      if (!closed) lost();
      if (!closed) retry = setTimeout(() => { lease = connect(); }, delay).unref();
      delay = Math.min(2000, delay * 2);
    });
    return socket;
  }
  let lease = connect();
  return {
    origin, path,
    get ready() { return ready && lease.writable; },
    send(state: object) {
      if (!publish || !lease.writable || lease.writableLength > 8192) { lease.destroy(); return false; }
      publish(state);
      return true;
    },
    close() { closed = true; clearTimeout(retry); lease.destroy(); },
  };
}

export default function inky(pi: ExtensionAPI) {
  registerInky(pi, new URL("./helper.ts", import.meta.url));
}

const supportsAdmission = VERSION === "1.10.0";

// Pi 1.10.0 reports idle during input hooks and auth. Only navigateTree
// checks its preflight count. An absent ID fails synchronously after that
// guard, before any tree event or mutation. Fail closed on any API change.
export async function deskReady(ctx: ExtensionCommandContext) {
  if (!supportsAdmission || ctx.mode !== "tui") return false;
  const missing = `inky-check:${randomUUID()}`;
  if (ctx.sessionManager.getEntry(missing)) return false;
  try { await ctx.navigateTree(missing, { summarize: false }); }
  catch (error) { return error instanceof Error && error.message === `Entry ${missing} not found`; }
  return false;
}

export function registerInky(pi: ExtensionAPI, helper: URL, connect = attach) {
  let cancel: (() => void) | undefined;
  let session: ReturnType<typeof attach> | undefined;
  let shared: { id: string; ctx: ExtensionCommandContext; timer: NodeJS.Timeout; flush?: NodeJS.Timeout; busy?: boolean; active?: boolean; run?: string; leaf?: string | null;
    approval?: Grant; expires?: NodeJS.Timeout; unwatch?: () => void; ask: ReturnType<typeof questions> } | undefined;
  let phones: Phone[] = [];
  let epoch = 0;
  const prompts = control(pi, frame => session?.send(frame) ?? false, () => shared?.ask);
  function approve(approval?: Grant) {
    if (!shared) return;
    clearTimeout(shared.expires);
    shared.approval = approval;
    prompts.bind(shared.id, approval);
    shared.unwatch?.();
    shared.unwatch = undefined;
    if (approval) {
      shared.expires = setTimeout(() => approve(), approval.until - Date.now()).unref();
      // Ask User owns the editor. Withdraw without replacing or answering it.
      shared.unwatch = shared.ctx.ui.onTerminalInput(key => {
        if (shared?.approval === approval && matchesKey(key, "f6")) {
          epoch++;
          approve();
          return { consume: true };
        }
      });
    }
    // A tall form leaves one row. Below the editor Pi adds no leading spacer.
    const id = `#${shared.id.slice(0, 8)}`;
    const until = approval && new Date(approval.until).toLocaleString("en-GB", {
      day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    shared.ctx.ui.setWidget("inky", [approval
      ? `F6 withdraw control · Shared ${id} Phone ${approval.phone.slice(2, 10)} until ${until}`
      : `● Shared with linked phones · Read-only · ${id}`], { placement: "belowEditor" });
    update(false, true);
  }
  function receive(frame: Record<string, unknown>) {
    if (Array.isArray(frame.phones)) phones = frame.phones;
    if (!shared?.approval) return;
    if (frame.revoked === shared.approval.id) return approve();
    if (frame.prompt) {
      const { ctx } = shared;
      void prompts.execute(frame.prompt as Command, ctx, () => deskReady(ctx)).catch(() => {
        if (shared?.ctx === ctx) { session?.send({ unshare: true }); end(true); }
      });
    }
    if (frame.cancel || frame.confirmed) prompts.reply(frame.cancel ?? frame.confirmed, frame.grant, !frame.cancel && !!session?.ready);
  }
  // One pending flush per terminal. No history reads, IPC or token queue on Pi's streaming path.
  function changed() {
    if (!shared || shared.flush) return;
    shared.flush = setTimeout(update, 200).unref();
  }
  const snapshot = conversation(pi, changed);
  function end(lost = false) {
    epoch++;
    if (!shared) return;
    const { ctx, timer, flush, expires } = shared;
    shared.unwatch?.();
    shared.ask.dispose();
    shared = undefined;
    prompts.bind();
    clearTimeout(expires);
    clearInterval(timer);
    clearTimeout(flush);
    ctx.ui.setWidget("inky", undefined);
    if (lost) ctx.ui.notify("Sharing stopped. Check the Inky helper.", "warning");
  }
  function update(poll = false, change = false) {
    if (!shared) return;
    try {
      const { id, ctx, approval } = shared;
      if (approval && approval.until <= Date.now()) return approve();
      const busy = !prompts.available(ctx);
      const active = !!approval && prompts.active(ctx);
      const leaf = ctx.sessionManager.getLeafId();
      // Finalization may persist after message_end (including other async hooks).
      if (poll && shared.busy === busy && shared.active === active && shared.run === prompts.run && shared.leaf === leaf) return;
      clearTimeout(shared.flush);
      shared.flush = undefined;
      shared.busy = busy;
      shared.active = active;
      shared.run = prompts.run;
      shared.leaf = leaf;
      const name = (pi.getSessionName() || "Untitled").slice(0, 128);
      if (!session?.send({ id, name, busy, conversation: snapshot(ctx, shared.ask.view), ...(approval && { run: prompts.run, active }),
        ...(change && { approval: approval ?? null }) })) end(true);
    } catch {
      session?.send({ unshare: true });
      end(true);
    }
  }
  pi.on("session_start", () => {
    if (!session && process.env.INKY_ORIGIN) session = connect(process.env.INKY_ORIGIN, helper, () => { phones = []; end(true); }, receive);
  });
  pi.on("session_shutdown", () => {
    end();
    cancel?.();
    phones = [];
    session?.close();
    session = undefined;
  });
  pi.registerCommand("inky", {
    description: "Link a phone, forget a phone, share or unshare this terminal",
    async handler(args, ctx) {
      const action = args.trim();
      if (action === "unshare") {
        if (shared) session?.send({ unshare: true });
        end();
        return;
      }
      if (ctx.mode !== "tui" || !process.env.INKY_ORIGIN) {
        ctx.ui.notify("Set INKY_ORIGIN to your Inky web origin and run /inky in interactive Pi.", "error");
        return;
      }
      if (process.env.PI_TUI_DEBUG === "1" || process.env.PI_TUI_WRITE_LOG) {
        ctx.ui.notify("Disable PI_TUI_DEBUG and PI_TUI_WRITE_LOG and restart Pi before scanning.", "error");
        return;
      }
      const active = session;
      if (!active || active.origin !== process.env.INKY_ORIGIN) {
        ctx.ui.notify("Restart Pi with your Inky origin.", "error");
        return;
      }
      if (action === "share") {
        if (!active.ready) return ctx.ui.notify("Helper unavailable. Retry /inky share.", "warning");
        // Start observing before the UI yields: a desk run may start or
        // enter settlement during the local decision.
        prompts.observe(ctx);
        const attempt = ++epoch;
        const options = supportsAdmission ? phones.map(p => `Approve Phone ${p.phone.slice(2, 10)} for 12 hours`) : [];
        const choices = [shared?.approval ? "Read-only (withdraw control)" : "Read-only", ...options];
        const available = phones;
        const choice = await ctx.ui.select("Share recent chat, live questions and previews with all linked phones", choices);
        if (!choice || attempt !== epoch) return;
        const phone = available[options.indexOf(choice)];
        if (phone && !await ctx.ui.confirm(`Approve Phone ${phone.phone.slice(2, 10)} for 12 hours?`,
            "This phone can ask Pi to run commands and change files with your permissions. Replaces any current controller.")) return;
        if (attempt !== epoch || !active.ready) return;
        if (phone && !phones.some(p => p.invitation === phone.invitation && p.phone === phone.phone)) {
          return ctx.ui.notify("Link changed. Retry /inky share.", "warning");
        }
        // Manual compaction and branch summaries can change isIdle without agent events.
        shared ??= { id: randomUUID(), ctx, ask: questions(pi, changed), timer: setInterval(() => update(true), 500).unref() };
        approve(phone && { ...phone, id: randomUUID(), until: Date.now() + controlLifetime });
        return;
      }
      if (action && action !== "forget") return ctx.ui.notify("Use /inky, /inky forget, /inky share or /inky unshare.", "warning");
      const { origin, path } = active;
      await ctx.ui.custom<void>((tui, theme, kb, done) => {
        let lines = ["Starting Inky…"];
        let client: ReturnType<typeof createConnection> | undefined;
        let send: ReturnType<typeof messages> | undefined;
        const deadline = performance.now() + 8000;
        const wait = setInterval(() => {
          if (!active.ready && performance.now() < deadline) return;
          clearInterval(wait);
          if (!active.ready) return update(["Helper unavailable. Check INKY_ORIGIN and restart Pi."]);
          client = createConnection(path);
          send = messages(client, receive);
          client.once("connect", () => send?.({ origin, role: "command", forget: args.trim() === "forget" }));
          client.once("close", ended);
        }, 50);
        let closed = false;
        let finished = false;
        let visible = false;
        let action: string | number | undefined;
        let phones: string[] = [];
        let index = 0;
        function choose() {
          update(["Forget a phone on this computer only", `↑ ↓ Phone ${phones[index]}`, "Enter to select"]);
        }
        function close() {
          if (closed) return;
          closed = true;
          cancel = undefined;
          clearInterval(wait);
          client?.destroy();
          done();
        }
        cancel = close;
        function update(next: string[]) {
          if (closed) return;
          visible = false;
          lines = next;
          tui.requestRender();
        }
        function ended() {
          action = undefined;
          phones = [];
          if (!finished) update(["Scan ended. Check linked devices in Inky or run /inky again."]);
        }
        function receive(message: unknown) {
          const { qr, username, account, computer, phone, digits, confirm, result } = message as Record<string, string>;
          if (result) {
            finished = true;
            update([result]);
          } else if ("phones" in (message as object)) {
            phones = (message as { phones: string[] }).phones;
            choose();
          } else if (qr) {
            update([`Scan in Inky at ${origin} • expires in 2 minutes`, ...renderQR(qr)]);
          } else {
            if (confirm) action = "approve";
            update([
              "Compare with your phone", `@${username} (#${account})`, `Computer ${computer} • Phone ${phone}`,
              `Code: ${digits}`, confirm ? "Enter to link if everything matches" : "Waiting for approval on your phone…",
            ]);
          }
        }
        return {
          render(width) {
            const fits = lines.length < tui.terminal.rows && lines.every(line => visibleWidth(line) <= width);
            visible = fits;
            const content = fits ? lines : ["Enlarge the terminal to see the scan."];
            return [...content, theme.fg("muted", finished ? "Esc to close" : "Esc to cancel")].map(line => truncateToWidth(line, width));
          },
          handleInput(data) {
            if (kb.matches(data, "tui.select.cancel")) return close();
            if (!visible || !send || !client?.writable) return;
            if (kb.matches(data, "tui.select.confirm") && action !== undefined) {
              send(action);
              action = undefined;
              update(["Saving…"]);
            } else if (phones.length) {
              if (kb.matches(data, "tui.select.confirm")) {
                action = index;
                update([`Enter to forget Phone ${phones[index]} on this computer only`]);
                phones = [];
              } else if (kb.matches(data, "tui.select.up") || kb.matches(data, "tui.select.down")) {
                index = (index + (kb.matches(data, "tui.select.up") ? -1 : 1) + phones.length) % phones.length;
                choose();
              }
            }
          },
          invalidate() {},
          dispose: close,
        };
      }, { overlay: true, overlayOptions: { width: "95%" } });
    },
  });
}
