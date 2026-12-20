import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { createConnection } from "node:net";
import test from "node:test";
import { WebSocketServer } from "ws";
import { messages } from "../src/local.ts";

async function startHelper(t, script, args = [], execArgv = []) {
  const home = mkdtempSync("/tmp/inky-runtime-");
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  const signal = AbortSignal.timeout(5000);
  t.after(() => {
    for (const client of server.clients) client.terminate();
    server.close();
    rmSync(home, { recursive: true, force: true });
  });
  await once(server, "listening", { signal });
  const origin = `http://localhost:${server.address().port}`;
  const helper = fork(new URL(script, import.meta.url), args, {
    env: { HOME: home, INKY_ORIGIN: origin }, execArgv,
  });
  t.after(() => helper.kill());
  await once(helper, "message", { signal });
  const path = `${home}/.inky/pi.sock`;
  assert.equal(statSync(path).mode & 0o077, 0);
  function connect(role) {
    const socket = createConnection(path);
    t.after(() => socket.destroy());
    messages(socket, message => socket.emit("reply", message))({ origin, role });
    return socket;
  }
  return { helper, server, signal, connect };
}

test("helper discards an unused QR after sleep even if the socket stays open", async t => {
  // Only the test process advances wall time; keep real timers and monotonic time.
  const preload = `process.once('message', () => { const now = Date.now(); Date.now = () => now + 120000; });`;
  const { helper, server, signal, connect } = await startHelper(t, "./helper.mjs", [], [
    "--import", `data:text/javascript,${encodeURIComponent(preload)}`,
  ]);
  server.on("connection", socket => socket.once("message", () => socket.send(JSON.stringify("A".repeat(26)))));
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

for (const stage of ["startup", "command"]) {
  test(`pending ${stage} keychain read serializes commands but not sessions or shutdown`, async t => {
    const { helper, server, signal, connect } = await startHelper(t, "./delayed-store.mjs", [stage === "startup" ? "2" : "3"]);
    const waiting = once(helper, "message", { signal });
    const connected = stage === "command" && once(server, "connection", { signal });
    const session = connect("session");
    await once(session, "reply", { signal });
    const peer = connected && (await connected)[0];
    if (peer) {
      peer.send(JSON.stringify("A".repeat(26)));
      await once(peer, "message", { signal });
      peer.send(JSON.stringify("online"));
    }
    const command = connect("command");
    assert.equal((await waiting)[0], "waiting");
    helper.on("message", () => assert.fail("overlapping keychain access"));
    const other = connect("session");
    await once(other, "reply", { signal });
    const competing = connect("command");
    await once(competing, "close", { signal });
    assert.equal(command.destroyed, false);
    if (peer) {
      peer.ping();
      await once(peer, "pong", { signal });
    }
    const exited = once(helper, "exit", { signal: AbortSignal.timeout(2000) });
    session.destroy();
    other.destroy();
    assert.deepEqual(await exited, [0, null]);
  });
}
