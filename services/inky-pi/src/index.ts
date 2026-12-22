import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createConnection } from "node:net";
import { fileURLToPath } from "node:url";
import { local, messages } from "./local.ts";
import { conversation } from "./conversation.ts";
import { questions } from "./questions.ts";
import { control, controlLifetime, type Grant, type Phone, type Command } from "./control.ts";
import { ExtensionSelectorComponent, VERSION, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import { deviceDialog } from "./devices.ts";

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
  const helper = import.meta.url.endsWith(".ts") ? "./helper.ts" : "./helper.js";
  registerInky(pi, new URL(helper, import.meta.url));
}

function webOrigin() {
  return process.env.INKY_ORIGIN ?? "https://inky-web-production.up.railway.app";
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

// Inline selectors can scroll the disclosure and phone ID off the top of a split pane.
function accessChoice(ctx: ExtensionCommandContext, title: string, options: string[]) {
  return ctx.ui.custom<string | undefined>((tui, theme, kb, done) => {
    const selector = new ExtensionSelectorComponent(title, options, done, () => done(undefined));
    let visible = false;
    return {
      render(width) {
        const rows = tui.terminal.rows;
        const lines = selector.render(width);
        const compact = lines.length > rows ? lines.filter(line => line.length) : lines;
        visible = compact.length <= rows;
        if (visible) return compact;
        return [theme.fg("warning", "Enlarge this pane to review access."), "Esc to cancel"]
          .slice(0, rows).map(line => truncateToWidth(line, width));
      },
      handleInput(data) {
        if (kb.matches(data, "tui.select.cancel")) return done(undefined);
        if (visible) selector.handleInput(data);
      },
      invalidate() { selector.invalidate(); },
      dispose() { selector.dispose(); },
    };
  }, { overlay: true, overlayOptions: { width: "100%" }, blocked: { kind: "permission", message: "Review terminal access" } });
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
      : `● Shared with linked phones · Read-only · ${id} · /inky to manage`], { placement: "belowEditor" });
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
    const origin = webOrigin();
    if (!session && origin) session = connect(origin, helper, () => { phones = []; end(true); }, receive);
  });
  pi.on("session_shutdown", () => {
    end();
    cancel?.();
    phones = [];
    session?.close();
    session = undefined;
  });
  function stop(ctx: ExtensionCommandContext) {
    if (shared) session?.send({ unshare: true });
    end();
    ctx.ui.notify("This terminal is private. Your phones stay linked.", "info");
  }

  async function menu(ctx: ExtensionCommandContext) {
    const status = !shared ? "Private" : shared.approval
      ? `Phone ${shared.approval.phone.slice(2, 10)} has control` : "Read-only";
    const devices = phones.length ? `${phones.length} linked phone${phones.length === 1 ? "" : "s"}` : "";
    const title = ["Inky", status, devices].filter(Boolean).join(" · ");
    const actions: [string, string][] = [[shared ? "Change access" : "Share this terminal", "share"]];
    if (shared?.approval) actions.push(["Withdraw control (keep read-only access)", "withdraw"]);
    if (shared) actions.push(["Stop sharing", "unshare"]);
    const link: [string, string] = ["Link a phone", "pair"];
    if (!shared && !phones.length) actions.unshift(link);
    else actions.push(link);
    actions.push(["Forget a phone", "forget"]);
    const hint = shared ? "On your phone: Account devices → Shared terminals"
      : phones.length ? "Share this terminal to view Pi on your phone." : "Link a phone, then share this terminal to view Pi.";
    const choice = await ctx.ui.select(`${title}\n${hint}`, actions.map(([label]) => label));
    return actions.find(([label]) => label === choice)?.[1];
  }

  pi.registerCommand("inky", {
    description: "Open the Inky menu to link a phone or manage terminal access",
    async handler(args, ctx) {
      let action: string | undefined = args.trim();
      if (action === "unshare") return stop(ctx);
      if (ctx.mode !== "tui") {
        ctx.ui.notify("Run /inky in interactive Pi.", "error");
        return;
      }
      if (process.env.PI_TUI_DEBUG === "1" || process.env.PI_TUI_WRITE_LOG) {
        ctx.ui.notify("Disable PI_TUI_DEBUG and PI_TUI_WRITE_LOG and restart Pi before scanning.", "error");
        return;
      }
      const active = session;
      if (!active || active.origin !== webOrigin()) {
        ctx.ui.notify("Check INKY_ORIGIN and restart Pi.", "error");
        return;
      }
      if (!action) {
        // The menu targets this share, not its current controller. F6 can change control mid-menu.
        const current = shared;
        action = await menu(ctx);
        if (!action || current !== shared || active !== session) return;
        if (action === "unshare") return stop(ctx);
        if (action === "withdraw") {
          if (shared?.approval) { epoch++; approve(); }
          return;
        }
      }
      if (action === "pair" || action === "forget") {
        const before = phones;
        const next = await deviceDialog(ctx, active, action === "forget", () => !!shared,
          (invitation, id) => !supportsAdmission || phones.some(p => invitation ? p.invitation === invitation
            : p.phone.slice(2, 10) === id && !before.some(old => old.invitation === p.invitation)),
          close => { cancel = close; });
        if (!next || active !== session || shared) return;
      } else if (action !== "share") {
        return ctx.ui.notify("Run /inky to choose an action.", "warning");
      }
      if (!active.ready) return ctx.ui.notify("Helper unavailable. Reopen /inky in a moment.", "warning");
      // Observe before the share decision: a desk run may start or enter settlement.
      prompts.observe(ctx);
      const attempt = ++epoch;
      const available = phones;
      const options = supportsAdmission ? available.map(p => `Approve Phone ${p.phone.slice(2, 10)} (12h control)`) : [];
      const choices = [shared?.approval ? "Read-only (withdraw control)" : "Read-only", ...options];
      const hint = !supportsAdmission ? "Control requires Pi 1.10.0."
        : !options.length ? "No phone available for control. Check your link or connection."
        : 'Match the ID under “This browser”.';
      const choice = await accessChoice(ctx, "Share recent chat, live questions and previews with all linked phones\n" + hint, choices);
      if (!choice || attempt !== epoch) return;
      const phone = available[options.indexOf(choice)];
      if (phone) {
        const title = `Approve Phone ${phone.phone.slice(2, 10)} for 12 hours?\n` +
          "It can ask Pi to run commands and change files as you. Replaces any current controller. F6 withdraws control.";
        if (await accessChoice(ctx, title, ["Approve", "Cancel"]) !== "Approve") return;
      }
      if (attempt !== epoch || !active.ready) return;
      if (phone && !phones.some(p => p.invitation === phone.invitation && p.phone === phone.phone)) {
        return ctx.ui.notify("Phone link changed. Reopen /inky and check the phone ID.", "warning");
      }
      const firstShare = !shared;
      // Manual compaction and branch summaries can change isIdle without agent events.
      shared ??= { id: randomUUID(), ctx, ask: questions(pi, changed), timer: setInterval(() => update(true), 500).unref() };
      approve(phone && { ...phone, id: randomUUID(), until: Date.now() + controlLifetime });
      if (firstShare && shared) ctx.ui.notify(`On your phone: Account devices → Shared terminals → #${shared.id.slice(0, 8)}.`, "info");
    },
  });
}
