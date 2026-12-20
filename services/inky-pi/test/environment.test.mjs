import assert from "node:assert/strict";
import test from "node:test";
import inky, { helperOptions } from "../src/index.ts";

const origin = "https://inky.test";
const { env, execArgv } = process;
test.afterEach(() => {
  process.env = env;
  process.execArgv = execArgv;
});

test("refuse invitations before opening the UI or spawning a helper if Pi records frames", async () => {
  let command;
  inky({ on() {}, registerCommand(_, options) { command = options.handler; } });
  for (const flags of [{ PI_TUI_DEBUG: "1" }, { PI_TUI_WRITE_LOG: "tui.log" }]) {
    process.env = { INKY_ORIGIN: origin, ...flags };
    let warning;
    await command("", { mode: "tui", ui: { notify(message) { warning = message; } } });
    assert.match(warning, /restart Pi before scanning/);
  }
});

test("only pass CA settings and helper configuration to Node", () => {
  const trust = { NODE_USE_SYSTEM_CA: "1", NODE_EXTRA_CA_CERTS: "local.pem", SSL_CERT_FILE: "ca.pem", SSL_CERT_DIR: "certs" };
  process.env = { HOME: "/test", ...trust, NODE_TLS_REJECT_UNAUTHORIZED: "0", NODE_OPTIONS: "--inspect", API_KEY: "fixture" };
  process.execArgv = ["--inspect", "--use-system-ca"];
  assert.deepEqual(helperOptions(origin), {
    env: { HOME: "/test", INKY_ORIGIN: origin, ...trust }, execArgv: ["--use-system-ca"],
  });
  process.execArgv = [];
  process.env.NODE_OPTIONS = "--use-openssl-ca --inspect";
  assert.deepEqual(helperOptions(origin).execArgv, ["--use-openssl-ca"]);
});
