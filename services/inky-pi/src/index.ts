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
  const { HOME, NODE_EXTRA_CA_CERTS, NODE_USE_SYSTEM_CA, SSL_CERT_FILE, SSL_CERT_DIR, NODE_OPTIONS } = process.env;
  const args = [...(NODE_OPTIONS ?? "").split(/\s+/), ...process.execArgv];
  return {
    env: { HOME, INKY_ORIGIN: origin, NODE_EXTRA_CA_CERTS, NODE_USE_SYSTEM_CA, SSL_CERT_FILE, SSL_CERT_DIR },
    execArgv: args.filter(arg => arg === "--use-system-ca" || arg === "--use-openssl-ca"),
  };
}

export default function inky(pi: ExtensionAPI) {
  let cancel: (() => void) | undefined;
  pi.on("session_shutdown", () => cancel?.());
  pi.registerCommand("inky", {
    description: "Compare a scan with your phone (preview only)",
    async handler(_, ctx) {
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
        const child = fork(new URL("./helper.ts", import.meta.url), {
          ...helperOptions(origin), stdio: ["ignore", "ignore", "ignore", "ipc"],
        });
        let closed = false;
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
          lines = next;
          tui.requestRender();
        }
        child.on("error", close);
        child.on("exit", () => update(["Scan ended. Close any other scan and run /inky again."]));
        child.on("message", message => {
          const { qr, username, account, computer, phone, digits } = message as Record<string, string>;
          if (qr) {
            update([`Scan in Inky at ${origin} • expires in 2 minutes`, ...renderQR(qr)]);
          } else {
            update([
              "Compare with your phone", `@${username} (#${account})`, `Computer ${computer} • Phone ${phone}`,
              `Code: ${digits}`, "Preview only. No devices linked.",
            ]);
          }
        });
        return {
          render(width) {
            const fits = lines.length < tui.terminal.rows && lines.every(line => visibleWidth(line) <= width);
            const content = fits ? lines : ["Enlarge the terminal to see the scan."];
            return [...content, theme.fg("muted", "Esc to cancel")].map(line => truncateToWidth(line, width));
          },
          handleInput(data) { if (kb.matches(data, "tui.select.cancel")) close(); },
          invalidate() {},
          dispose: close,
        };
      }, { overlay: true, overlayOptions: { width: "95%" } });
    },
  });
}
