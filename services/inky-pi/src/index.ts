import { fork } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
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

export default function inky(pi: ExtensionAPI) {
  registerInky(pi, new URL("./helper.ts", import.meta.url));
}

export function registerInky(pi: ExtensionAPI, helper: URL) {
  let cancel: (() => void) | undefined;
  pi.on("session_shutdown", () => cancel?.());
  pi.registerCommand("inky", {
    description: "Link a phone or use /inky forget to remove one",
    async handler(args, ctx) {
      if (ctx.mode !== "tui" || !process.env.INKY_ORIGIN) {
        ctx.ui.notify("Set INKY_ORIGIN to your Inky web origin and run /inky in interactive Pi.", "error");
        return;
      }
      if (process.env.PI_TUI_DEBUG === "1" || process.env.PI_TUI_WRITE_LOG) {
        ctx.ui.notify("Disable PI_TUI_DEBUG and PI_TUI_WRITE_LOG and restart Pi before scanning.", "error");
        return;
      }
      const origin = process.env.INKY_ORIGIN;
      await ctx.ui.custom<void>((tui, theme, kb, done) => {
        let lines = ["Starting Inky…"];
        const child = fork(helper, [args.trim()], {
          ...helperOptions(origin), stdio: ["ignore", "ignore", "ignore", "ipc"],
        });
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
          child.kill();
          done();
        }
        cancel = close;
        function update(next: string[]) {
          if (closed) return;
          visible = false;
          lines = next;
          tui.requestRender();
        }
        child.on("error", close);
        child.on("exit", () => {
          action = undefined;
          phones = [];
          if (!finished) update(["Scan ended. Check linked devices in Inky or run /inky again."]);
        });
        child.on("message", message => {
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
        });
        return {
          render(width) {
            const fits = lines.length < tui.terminal.rows && lines.every(line => visibleWidth(line) <= width);
            visible = fits;
            const content = fits ? lines : ["Enlarge the terminal to see the scan."];
            return [...content, theme.fg("muted", finished ? "Esc to close" : "Esc to cancel")].map(line => truncateToWidth(line, width));
          },
          handleInput(data) {
            if (kb.matches(data, "tui.select.cancel")) return close();
            if (!visible || !child.connected) return;
            if (kb.matches(data, "tui.select.confirm") && action !== undefined) {
              child.send(action);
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
