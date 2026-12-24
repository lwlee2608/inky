import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export function terminal(origin, name = "first", profile = name, askUserMode) {
  const root = process.env.INKY_TEST_HOME;
  if (!root) throw new Error("Start the fixture with make test-scan");
  const home = resolve(root, profile);
  mkdirSync(resolve(home, ".pi/agent"), { recursive: true });
  // Let /compact run on the short fixture chat.
  writeFileSync(resolve(home, ".pi/agent/settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 1 } }));
  const env = { HOME: home, PATH: process.env.PATH, TERM: "xterm-256color", INKY_ORIGIN: origin };
  const tmux = (...args) => execFileSync("tmux", ["-f", "/dev/null", "-S", `${root}/tmux`, ...args], {
    cwd: home, env, timeout: 3000, encoding: "utf8",
  });
  const start = () => tmux("new-session", "-s", name, "-e", `HOME=${home}`, "-d", "-x", askUserMode ? "80" : "120", "-y", "50",
    resolve("../inky-pi/node_modules/.bin/pi"),
    "--offline", "--no-approve", "--no-session", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-themes",
    "--no-context-files", "--no-builtin-tools", "-e", resolve("../inky-pi/test/extension.ts"),
    ...(askUserMode ? ["--tui-mode", askUserMode, "-e", resolve("../inky-pi/node_modules/pi-extensions/packages/ask-user/src/index.ts")] : []), "--model", "offline/fixture");
  start();
  const send = (...keys) => tmux("send-keys", "-t", name, ...keys);
  async function wait(pattern) {
    let status;
    for (let i = 0; i < 100; i++) {
      const screen = tmux("capture-pane", "-t", name, "-p");
      if (pattern.test(screen)) return screen;
      status = screen.match(/Inky Bridge unavailable|Scan ended|No linked phones|Prepare QR code|Forget a phone|Restart Pi|Scan QR code|Approval still pending/)?.[0];
      await sleep(80);
    }
    throw new Error(`Pi did not show ${pattern} (status: ${status})`);
  }
  return {
    wait,
    send,
    close() { tmux("kill-session", "-t", name); },
    start,
    restart() { this.close(); start(); },
    // Simulate a restart with the pre-receipt profile while the old socket
    // is still live on the server. Only copy disposable fixture data.
    retry(name) {
      const target = resolve(root, name, ".inky");
      mkdirSync(target, { recursive: true, mode: 0o700 });
      for (const file of readdirSync(resolve(home, ".inky"))) {
        if (file.endsWith(".json")) copyFileSync(resolve(home, ".inky", file), resolve(target, file));
      }
      return terminal(origin, name);
    },
    async command(args = "") {
      await this.type(`/inky${args}`);
      if (args === " share") {
        await wait(/Share recent chat/);
        send("Enter");
        await wait(/Shared with linked phones/);
      }
    },
    async type(text) {
      await wait(/Fixture ready/);
      send("-l", text);
      await sleep(150);
      send("Enter");
    },
    async menu(label) {
      await this.command();
      const selected = /^ *→ (Link a phone|Share this terminal|Change access)$/m;
      const screen = await wait(selected);
      const choices = screen.slice(screen.search(selected)).split("\n\n")[0].split("\n");
      const index = choices.findIndex(line => line.trim().replace(/^→ /, "") === label);
      if (index < 0) throw new Error(`Missing Inky action: ${label}`);
      send(...Array(index).fill("Down"), "Enter");
    },
    async invite() {
      await this.menu("Link a phone");
      const screen = await wait(/tap Scan QR code/);
      // Read the rendered QR modules, never the IPC or network payload.
      const rows = screen.split("tap Scan QR code")[1].split("Esc to cancel")[0].split("\n").filter(line => /[▄▀█]/.test(line));
      const x = rows[0].indexOf("▄▄▄▄▄▄▄");
      if (x < 0) throw new Error("Missing QR finder");
      const width = rows[0].lastIndexOf("▄▄▄▄▄▄▄") + 7 - x;
      return rows.slice(0, (width + 1) / 2).map(line => line.slice(x, x + width));
    },
    async cancel() {
      send("Escape");
      await sleep(300);
    },
  };
}
