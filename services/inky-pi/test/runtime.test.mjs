import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { createConnection } from "node:net";
import test from "node:test";
import { WebSocketServer } from "ws";
import { messages } from "../src/local.ts";

async function startBridge(t, script, args = [], execArgv = [], home = mkdtempSync("/tmp/inky-runtime-")) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  const signal = AbortSignal.timeout(5000);
  t.after(() => {
    for (const client of server.clients) client.terminate();
    server.close();
    rmSync(home, { recursive: true, force: true });
  });
  await once(server, "listening", { signal });
  const origin = `http://localhost:${server.address().port}`;
  const bridge = fork(new URL(script, import.meta.url), args, {
    env: { HOME: home, INKY_ORIGIN: origin }, execArgv,
  });
  t.after(() => bridge.kill());
  await once(bridge, "message", { signal });
  const id = createHash("sha256").update(origin).digest("hex").slice(0, 16);
  const path = `${home}/.inky/${id}.sock`;
  assert.equal(statSync(path).mode & 0o077, 0);
  function connect(role) {
    const socket = createConnection(path);
    t.after(() => socket.destroy());
    messages(socket, message => socket.emit("reply", message))({ origin, role });
    return socket;
  }
  return { home, bridge, server, signal, connect };
}

test("bridge discards an unused QR after sleep even if the socket stays open", async t => {
  // Only the test process advances wall time; keep real timers and monotonic time.
  const preload = `process.once('message', () => { const now = Date.now(); Date.now = () => now + 120000; });`;
  const { bridge, server, signal, connect } = await startBridge(t, "./bridge.mjs", [], [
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
  bridge.send("wake");
  await once(scan, "close", { signal });
  assert.equal(session.destroyed, false);
  session.destroy();
  assert.deepEqual(await once(bridge, "exit", { signal }), [0, null]);
});

for (const stage of ["startup", "command"]) {
  test(`pending ${stage} keychain read serializes commands but not sessions or shutdown`, async t => {
    const { bridge, server, signal, connect } = await startBridge(t, "./delayed-store.mjs", [stage === "startup" ? "2" : "3"]);
    const waiting = once(bridge, "message", { signal });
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
    bridge.on("message", () => assert.fail("overlapping keychain access"));
    const other = connect("session");
    await once(other, "reply", { signal });
    const competing = connect("command");
    await once(competing, "close", { signal });
    assert.equal(command.destroyed, false);
    if (peer) {
      peer.ping();
      await once(peer, "pong", { signal });
    }
    const exited = once(bridge, "exit", { signal: AbortSignal.timeout(2000) });
    session.destroy();
    other.destroy();
    assert.deepEqual(await exited, [0, null]);
  });
}

test("two origins under one home run side by side and exit on their own", async t => {
  const first = await startBridge(t, "./delayed-store.mjs", ["Infinity"]);
  const second = await startBridge(t, "./delayed-store.mjs", ["Infinity"], [], first.home);
  async function online({ server, signal, connect }) {
    const connected = once(server, "connection", { signal });
    const session = connect("session");
    await once(session, "reply", { signal });
    const [peer] = await connected;
    peer.send(JSON.stringify("A".repeat(26)));
    await once(peer, "message", { signal });
    peer.send(JSON.stringify("online"));
    return { session, peer };
  }
  const a = await online(first);
  const b = await online(second);
  a.session.destroy();
  assert.deepEqual(await once(first.bridge, "exit", { signal: first.signal }), [0, null]);
  b.peer.ping();
  await once(b.peer, "pong", { signal: second.signal });
  assert.equal(b.session.destroyed, false);
  b.session.destroy();
  assert.deepEqual(await once(second.bridge, "exit", { signal: second.signal }), [0, null]);
});
