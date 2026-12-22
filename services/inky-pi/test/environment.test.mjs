import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters } from "node:util";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { getKeybindings } from "@earendil-works/pi-tui";
import inky, { deskReady, helperOptions, registerInky } from "../src/index.ts";

const origin = "https://inky.test";
initTheme("dark");
const theme = { fg: (_, text) => text };

function access(factory, select = () => 0) {
  const terminal = { rows: 14, columns: 44 };
  let choice;
  const dialog = factory({ terminal }, theme, getKeybindings(), value => { choice = value; });
  const show = () => dialog.render(terminal.columns).map(stripVTControlCharacters).join("\n");
  terminal.rows = 5;
  assert.match(show(), /Enlarge/);
  dialog.handleInput("\r");
  assert.equal(choice, undefined);
  terminal.rows = 14;
  const screen = show();
  const index = screen.includes("for 12 hours?") ? 0 : select(screen);
  if (index === 1) dialog.handleInput("\x1b[B");
  dialog.handleInput(index === undefined ? "\x1b" : "\r");
  dialog.dispose();
  return choice;
}
const { env, execArgv } = process;
test.afterEach(() => {
  process.env = env;
  process.execArgv = execArgv;
});

test("use hosted Inky by default and honor an explicit origin", () => {
  for (const expected of ["https://inky-web-production.up.railway.app", origin]) {
    process.env = expected === origin ? { INKY_ORIGIN: origin } : {};
    const hooks = {};
    let actual;
    registerInky({
      on(event, handler) { hooks[event] = handler; },
      registerCommand() {},
    }, import.meta.url, value => { actual = value; return { close() {} }; });
    hooks.session_start();
    assert.equal(actual, expected);
    hooks.session_shutdown();
  }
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

test("Inky menu keeps the terminal private until selection and can withdraw control without ending the share", async t => {
  process.env = { INKY_ORIGIN: origin };
  const hooks = {}, frames = [];
  let command, receive, widget, input, disconnect;
  registerInky({
    events: { on: () => () => {} },
    on(event, handler) { hooks[event] = handler; },
    registerCommand(_, options) { command = options.handler; },
    getSessionName: () => "Desk",
  }, import.meta.url, (origin, _, lost, listener) => {
    receive = listener;
    disconnect = lost;
    return { origin, ready: true, send: frame => frames.push(frame), close() {} };
  });
  hooks.session_start();
  t.after(hooks.session_shutdown);
  const choices = [];
  const ctx = {
    mode: "tui", isIdle: () => true, sessionManager: { getLeafId: () => null, getLeafEntry() {} },
    ui: { notify() {}, onTerminalInput(fn) { input = fn; return () => { input = undefined; }; },
      setWidget(_, lines) { widget = lines?.[0]; },
      select(title, options) {
        const [heading, first, index, during] = choices.shift();
        during?.();
        assert.match(title, heading);
        assert.equal(options[0], first);
        return options[index];
      },
      custom(factory) {
        return access(factory, screen => {
          const [heading, first, index] = choices.shift();
          assert.match(screen.replace(/\s+/g, " "), heading);
          assert(screen.includes(first));
          return index;
        });
      },
    },
  };
  choices.push([/Private/, "Link a phone"]);
  await command("", ctx);
  let opened = false;
  choices.push([/Private/, "Link a phone", 0, disconnect]);
  await command("", { ...ctx, ui: { ...ctx.ui, custom() { opened = true; } } });
  assert(opened);
  receive({ phones: [{ phone: "xxabcdefgh", invitation: "link" }] });
  choices.push([/1 linked phone/, "Share this terminal", 0], [/all linked phones/, "Read-only"]);
  await command("", ctx);
  assert.deepEqual(frames, []);
  choices.push([/Private/, "Share this terminal", 0], [/all linked phones/, "Read-only", 1]);
  await command("", ctx);
  assert.match(widget, /F6 withdraw control/);
  choices.push([/abcdefgh has control/, "Change access", 1]);
  await command("", ctx);
  assert.match(widget, /Read-only/);
  assert.equal(frames.at(-1).id, frames[0].id);
  assert.equal(frames.at(-1).approval, null);
  choices.push([/Read-only/, "Change access", 0], [/all linked phones/, "Read-only", 1]);
  await command("", ctx);
  choices.push([/abcdefgh has control/, "Change access", 2, () => input("\x1b[17~")]);
  await command("", ctx);
  assert.equal(frames.at(-2).approval, null);
  assert.deepEqual(frames.at(-1), { unshare: true });
  choices.push([/Private/, "Share this terminal", 0], [/all linked phones/, "Read-only", 0]);
  await command("", ctx);
  const count = frames.length;
  choices.push([/Read-only/, "Change access", 1, disconnect]);
  await command("", ctx);
  assert.equal(frames.length, count);
  assert.equal(widget, undefined);
});

test("only an absent entry after Pi's preflight guard proves desk readiness", async () => {
  let calls = 0;
  const ctx = { mode: "tui", sessionManager: { getEntry: () => undefined }, async navigateTree(id) {
    calls++;
    throw new Error(`Entry ${id} not found`);
  } };
  assert(await deskReady(ctx));
  assert(!await deskReady({ ...ctx, sessionManager: { getEntry: () => ({}) } }));
  assert.equal(calls, 1);
  assert(!await deskReady({ ...ctx, navigateTree: async () => ({ cancelled: true }) }));
  for (const error of ["Wait for the current response", "Entry other not found", "unexpected failure"]) {
    assert(!await deskReady({ ...ctx, navigateTree: async () => { throw new Error(error); } }));
  }
});

test("compaction and branch summaries update shared status without agent events", async t => {
  process.env = { INKY_ORIGIN: origin };
  const hooks = {}, frames = [];
  let command, lost;
  registerInky({
    events: { on: () => () => {} },
    on(event, handler) { hooks[event] = handler; },
    registerCommand(_, options) { command = options.handler; },
    getSessionName: () => "Desk",
  }, import.meta.url, (origin, _, onLost) => {
    lost = onLost;
    return { origin, ready: true, send: frame => frames.push(frame), close() {} };
  });
  hooks.session_start();
  let compacting = true, summarizing = false, samples = 0;
  const ctx = {
    mode: "tui", ui: { setWidget() {}, notify() {}, custom: factory => access(factory) },
    sessionManager: { getLeafId: () => null, getLeafEntry: () => undefined },
    waitForIdle: async () => {},
    isIdle() { samples++; return !compacting && !summarizing; },
  };
  // Share mid-compaction. Neither operation below emits an agent event.
  t.mock.timers.enable({ apis: ["setInterval"] });
  await command("share", ctx);
  assert.equal(samples, 2);
  t.mock.timers.tick(1000);
  compacting = false;
  t.mock.timers.tick(500);
  summarizing = true;
  t.mock.timers.tick(500);
  summarizing = false;
  t.mock.timers.tick(500);
  await command("unshare", ctx);
  const before = samples;
  t.mock.timers.tick(1000);
  assert.equal(samples, before);
  const { id } = frames[0];
  assert.match(id, /^[0-9a-f]{8}-/);
  assert.deepEqual(frames, [
    ...[true, false, true, false].map((busy, index) => ({ id, name: "Desk", busy, ...(index === 0 && { approval: null }),
      conversation: { messages: [], tools: [], waiting: false, truncated: false } })),
    { unshare: true },
  ]);
  for (const end of [lost, hooks.session_shutdown]) {
    await command("share", ctx);
    assert.notEqual(frames.at(-1).id, id);
    const count = samples;
    end();
    t.mock.timers.tick(1000);
    assert.equal(samples, count);
  }
});

test("streaming hooks never read history or queue helper writes and unshare cancels the flush", async t => {
  process.env = { INKY_ORIGIN: origin };
  const hooks = {}, frames = [];
  let command, reads = 0;
  registerInky({
    events: { on: () => () => {} },
    on(event, handler) { hooks[event] = handler; },
    registerCommand(_, options) { command = options.handler; },
    getSessionName: () => "Desk",
  }, import.meta.url, origin => ({ origin, ready: true, send: frame => frames.push(frame) }));
  hooks.session_start();
  const ctx = {
    mode: "tui", ui: { setWidget() {}, notify() {}, custom: factory => access(factory) }, isIdle: () => false, waitForIdle: async () => {},
    sessionManager: { getLeafId: () => null, getLeafEntry() { reads++; } },
  };
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  await command("share", ctx);
  const delta = text => hooks.message_update({ message: { role: "assistant", content: [{ type: "text", text }] },
    assistantMessageEvent: { type: "text_delta" } });
  for (let i = 0; i < 1000; i++) delta(String(i));
  assert.equal(reads, 1);
  assert.equal(frames.length, 1);
  t.mock.timers.tick(250);
  assert.equal(reads, 2);
  assert.equal(frames.length, 2);
  const [{ id }] = frames[1].conversation.messages;
  assert.match(id, /^[\da-f-]{36}$/);
  assert.deepEqual(frames[1].conversation.messages, [{ id, role: "assistant", text: "999" }]);
  delta("cancelled");
  await command("unshare", ctx);
  t.mock.timers.tick(1000);
  assert.equal(reads, 2);
  assert.deepEqual(frames.slice(2), [{ unshare: true }]);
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
