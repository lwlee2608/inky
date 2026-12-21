import { existsSync, lstatSync, unlinkSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import lockfile from "proper-lockfile";
import { run } from "./command.ts";
import { local, messages } from "./local.ts";
import { presence } from "./presence.ts";
import { cancelPending, type Share } from "./remote.ts";
import { controlLifetime, uuid, type Grant, type Phone, type Receipt } from "./control.ts";
import { profile, profilePath, type OpenStore } from "./profile.ts";

export function serve(open: OpenStore) {
  const origin = process.env.INKY_ORIGIN!;
  const { dir, path } = local(origin);
  // Racing launches must acquire ownership before cleaning up a crashed socket.
  lockfile.lockSync(dir, { lockfilePath: join(dir, "scan.lock"), stale: 5000 });
  if (lstatSync(path, { throwIfNoEntry: false })?.isSocket()) unlinkSync(path);
  process.umask(0o077);
  let idle = setTimeout(() => process.exit(), 5000);
  const shares = new Map<Socket, Share>();
  const sessions = new Set<(frame: object) => void>();
  let phones: Phone[] = [];
  const linked = (grant: Grant) => phones.some(p => p.phone === grant.phone && p.invitation === grant.invitation);
  function revoke(share?: Share) {
    if (!share?.control) return;
    cancelPending(share);
    clearTimeout(share.control.timer);
    share.send?.({ revoked: share.control.grant.id });
    share.control = undefined;
  }
  function links(next?: Phone[]) {
    phones = next ?? [];
    // No network is not revocation. Reconcile on the first committed snapshot.
    if (next) for (const share of shares.values()) {
      if (share.control && !linked(share.control.grant)) revoke(share);
    }
    for (const send of sessions) send({ phones });
    online?.update();
  }
  let busy = false;
  let online: ReturnType<typeof presence> | undefined;
  let retry: NodeJS.Timeout | undefined;
  // Keep profile writes serialized even while an async unlock prompt is open.
  // The last session's exit timer must never await this promise.
  let loading: Promise<void> | undefined;
  async function resume() {
    clearTimeout(retry);
    if (!existsSync(profilePath(dir, origin))) {
      online?.stop();
      online = undefined;
      links([]);
      return;
    }
    try {
      const device = await profile(dir, origin, undefined, open);
      const account = device.state.account ?? device.state.pins[0]?.account;
      if (!account) {
        online?.stop();
        online = undefined;
        links([]);
        return;
      }
      if (online?.computer !== device.state.computer || online.denied || online.account !== account) {
        online?.stop();
        links([]);
        online = presence(origin, account, device, () => [...shares.values()], links);
      } else online.update(device.state.pins);
    } catch {
      // A locked store is not a lost credential. Don't rotate or downgrade.
      online?.update([]);
      retry = setTimeout(() => { if (!busy) loading = resume(); }, 30000);
    }
  }
  const server = createServer(client => {
    let role: string | undefined;
    client.setTimeout(5000, () => client.destroy());
    const send = messages(client, message => {
      if (role === "command") return client.emit("action", message);
      if (role === "session") {
        const current = shares.get(client);
        if (message.unshare) {
          revoke(current);
          shares.delete(client);
        } else if (message.grant) {
          const control = current?.control;
          if (!current || !control || control.grant.id !== message.grant) return;
          if (message.check) online?.check(current, message.check);
          else if (message.receipt) {
            const receipt = message.receipt as Receipt;
            if (!control.pending || receipt.id !== control.pending.id) return;
            clearTimeout(control.pending.timer);
            control.receipt = { ...receipt, action: control.pending.action, questionnaire: control.pending.questionnaire };
            control.pending = undefined;
          }
        } else {
          const { id, name, busy, conversation } = message;
          if (typeof name !== "string" || name.length > 128 || typeof busy !== "boolean" ||
              !uuid(id)) return client.destroy();
          // The displayed prefix must identify one live share on this computer.
          if (current && current.id !== id) return client.destroy();
          if (!current && (shares.size >= 16 || [...shares.values()].some(s => s.id.startsWith(id.slice(0, 8))))) return client.destroy();
          if (conversation !== undefined && Buffer.byteLength(JSON.stringify(conversation)) > 12800) return client.destroy();
          const share: Share = current ?? { id, name, busy, send: reply };
          Object.assign(share, { name, busy, conversation, run: message.run, active: message.active === true });
          const approval = message.approval as Grant | undefined;
          if ("approval" in message && share.control?.grant.id !== approval?.id) {
            revoke(share);
            if (approval) {
              const remaining = approval.until - Date.now();
              if (!uuid(approval.id) || !uuid(message.run) || !linked(approval) || !Number.isSafeInteger(approval.until) ||
                  remaining <= 0 || remaining > controlLifetime) reply({ revoked: approval.id });
              else share.control = { grant: approval, seen: new Set(), timer: setTimeout(() => {
                revoke(share);
                online?.update();
              }, remaining) };
            }
          }
          shares.set(client, share);
        }
        online?.update();
        return;
      }
      if (role || message.origin !== origin || typeof message.role !== "string") return client.destroy();
      role = message.role;
      client.setTimeout(0);
      if (role === "session") {
        clearTimeout(idle);
        sessions.add(reply);
        if (!loading) loading = resume();
        client.once("close", () => {
          sessions.delete(reply);
          revoke(shares.get(client));
          if (shares.delete(client)) online?.update();
          if (!sessions.size) idle = setTimeout(() => process.exit(), 250);
        });
        send({ ready: true, phones });
      } else if (role === "command" && sessions.size && !busy) {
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
    function reply(frame: object) {
      if (!client.writable || client.writableLength > 16384) client.destroy();
      else send(frame);
    }
  });
  return server.listen(path);
}
