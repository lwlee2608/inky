import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import test from "node:test";
import { WebSocketServer } from "ws";
import { messages } from "../src/local.ts";

for (const stage of ["startup", "command"]) {
  test(`pending ${stage} keychain read serializes commands but not sessions or shutdown`, async t => {
    const home = mkdtempSync("/tmp/inky-store-");
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    const signal = AbortSignal.timeout(5000);
    await once(server, "listening", { signal });
    const origin = `http://localhost:${server.address().port}`;
    const helper = fork(new URL("./delayed-store.mjs", import.meta.url), [stage === "startup" ? "2" : "3"], {
      env: { HOME: home, INKY_ORIGIN: origin },
    });
    t.after(() => {
      helper.kill();
      for (const client of server.clients) client.terminate();
      server.close();
      rmSync(home, { recursive: true, force: true });
    });
    const connect = role => {
      const socket = createConnection(`${home}/.inky/pi.sock`);
      t.after(() => socket.destroy());
      messages(socket, message => socket.emit("reply", message))({ origin, role });
      return socket;
    };
    await once(helper, "message", { signal });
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
