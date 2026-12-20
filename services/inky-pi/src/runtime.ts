import { existsSync, lstatSync, unlinkSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import lockfile from "proper-lockfile";
import { run } from "./command.ts";
import { local, messages } from "./local.ts";
import { presence } from "./presence.ts";
import { profile, profilePath, type OpenStore } from "./profile.ts";

export function serve(open: OpenStore) {
  const origin = process.env.INKY_ORIGIN!;
  const { dir, path } = local(origin);
  // Racing launches must acquire ownership before cleaning up a crashed socket.
  lockfile.lockSync(dir, { lockfilePath: join(dir, "scan.lock"), stale: 5000 });
  if (lstatSync(path, { throwIfNoEntry: false })?.isSocket()) unlinkSync(path);
  process.umask(0o077);
  let idle = setTimeout(() => process.exit(), 5000);
  let sessions = 0;
  let busy = false;
  let online: ReturnType<typeof presence> | undefined;
  let retry: NodeJS.Timeout | undefined;
  // Keep profile writes serialized even while an async unlock prompt is open.
  // The last session's exit timer must never await this promise.
  let loading: Promise<void> | undefined;
  async function resume() {
    clearTimeout(retry);
    if (!existsSync(profilePath(dir, origin))) return;
    try {
      const device = await profile(dir, origin, undefined, open);
      const account = device.state.account ?? device.state.pins[0]?.account;
      if (!account) {
        online?.stop();
        online = undefined;
        return;
      }
      if (online?.computer !== device.state.computer || online.denied || online.account !== account) {
        online?.stop();
        online = presence(origin, account, device);
      }
    } catch {
      // A locked store is not a lost credential. Don't rotate or downgrade.
      retry = setTimeout(() => { if (!busy) loading = resume(); }, 30000);
    }
  }
  const server = createServer(client => {
    let role: string | undefined;
    client.setTimeout(5000, () => client.destroy());
    const send = messages(client, message => {
      if (role === "command") return client.emit("action", message);
      if (role || message.origin !== origin || typeof message.role !== "string") return client.destroy();
      role = message.role;
      client.setTimeout(0);
      if (role === "session") {
        clearTimeout(idle);
        if (++sessions === 1 && !loading) loading = resume();
        client.once("close", () => {
          if (--sessions === 0) idle = setTimeout(() => process.exit(), 250);
        });
        send({ ready: true });
      } else if (role === "command" && sessions && !busy) {
        busy = true;
        void (async () => {
          try {
            await loading;
            if (!client.destroyed) await run(dir, origin, open, client, message.forget === true);
          } catch { client.end(); }
          finally {
            busy = false;
            loading = resume();
          }
        })();
      } else client.end();
    });
  });
  return server.listen(path);
}
