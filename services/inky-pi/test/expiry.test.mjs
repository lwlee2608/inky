import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { createConnection } from "node:net";
import { messages } from "../src/local.ts";
import test from "node:test";
import { WebSocketServer } from "ws";

test("helper discards an unused QR after sleep even if the socket stays open", async t => {
  const home = mkdtempSync("/tmp/inky-expiry-");
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  t.after(() => {
    server.close();
    rmSync(home, { recursive: true, force: true });
  });
  await once(server, "listening");
  server.on("connection", socket => socket.once("message", () => socket.send(JSON.stringify("A".repeat(26)))));
  // Only the test process advances wall time; keep real timers and monotonic time.
  const preload = `process.once('message', () => { const now = Date.now(); Date.now = () => now + 120000; });`;
  const origin = `http://localhost:${server.address().port}`;
  const helper = fork(new URL("./helper.mjs", import.meta.url), {
    env: { HOME: home, INKY_ORIGIN: origin },
    execArgv: ["--import", `data:text/javascript,${encodeURIComponent(preload)}`],
  });
  t.after(() => helper.kill());
  const signal = AbortSignal.timeout(5000);
  await once(helper, "message", { signal });
  const path = `${home}/.inky/pi.sock`;
  assert.equal(statSync(path).mode & 0o077, 0);
  function connect(role) {
    const socket = createConnection(path);
    t.after(() => socket.destroy());
    messages(socket, message => socket.emit("reply", message))({ origin, role });
    return socket;
  }
  const session = connect("session");
  await once(session, "reply", { signal });
  const scan = connect("command");
  const [message] = await once(scan, "reply", { signal });
  assert.ok(message.qr);
  const competing = connect("command");
  competing.on("reply", () => assert.fail("Another session received the QR"));
  await once(competing, "close", { signal });
  helper.send("wake");
  await once(scan, "close", { signal });
  assert.equal(session.destroyed, false);
  session.destroy();
  assert.deepEqual(await once(helper, "exit", { signal }), [0, null]);
});
