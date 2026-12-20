import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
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
  const helper = fork(new URL("../src/helper.ts", import.meta.url), {
    env: { HOME: home, INKY_ORIGIN: `http://localhost:${server.address().port}` },
    execArgv: ["--import", `data:text/javascript,${encodeURIComponent(preload)}`],
  });
  t.after(() => helper.kill());
  const exited = once(helper, "exit", { signal: AbortSignal.timeout(5000) });
  const [message] = await once(helper, "message", { signal: AbortSignal.timeout(3000) });
  assert.ok(message.qr);
  helper.send("wake");
  assert.deepEqual(await exited, [1, null]);
});
