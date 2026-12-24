import { Aes128Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256, type SenderContext, type RecipientContext } from "@hpke/core";
import { createHash, randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { commandLifetime, uuid, validCommand, type Grant, type Receipt, type Command } from "./control.ts";
import type { Conversation } from "./conversation.ts";
import { approved, type profile } from "./profile.ts";

export type Controller = {
  grant: Grant; seen: Set<string>; timer: NodeJS.Timeout; receipt?: Receipt;
  pending?: { id: string; action: Command["action"]; questionnaire?: string; reader: Reader; run: string; issued: number; challenge?: string; timer: NodeJS.Timeout };
};
export type Share = { id: string; name: string; busy: boolean; conversation?: Conversation;
  run?: string; active?: boolean; control?: Controller; send?: (frame: object) => void };
type Device = Awaited<ReturnType<typeof profile>>;
type Frame = { id: string; phone: string; invitation: string; view: string; exchange: string; signature: string;
  enc?: string; ct?: string; withHostname?: boolean; close?: boolean };
type Reader = {
  phone: string; invitation: string; fields: string[]; keys?: CryptoKeyPair; sender?: SenderContext;
  hostname?: string; selected?: string; sending?: boolean; sent?: { list: string; chat?: string };
  input?: RecipientContext; opening?: boolean;
};
const suite = new CipherSuite({ kem: new DhkemP256HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes128Gcm() });
const encode = (data: ArrayBuffer) => Buffer.from(data).toString("base64");
const token = (s: string) => typeof s === "string" && /^[A-Z2-7]{26}$/.test(s);

function active(share: Share | undefined, reader: Reader) {
  const control = share?.control;
  const grant = control?.grant;
  if (grant && grant.invitation === reader.invitation && grant.phone === reader.phone && grant.until > Date.now()) return control;
}

function waitingFor(share: Share, questionnaire?: string) {
  return share.busy && share.conversation?.waiting && !!questionnaire && share.conversation.questionnaire?.id === questionnaire;
}

export function cancelPending(share: Share) {
  const control = share.control, pending = control?.pending;
  if (!control || !pending) return;
  clearTimeout(pending.timer);
  control.pending = undefined;
  control.receipt = { id: pending.id, ...(pending.action && { action: pending.action }), status: "uncertain" };
  share.send?.({ cancel: pending.id, grant: control.grant.id });
}

// Fit sixteen summaries, one chat and one grant in a 24 KiB relay frame.
function payload(shares: Share[], reader: Reader, heartbeat: boolean, control?: Controller) {
  const rows = shares.map(({ id, name, busy }) => ({ id, name, busy }));
  const share = shares.find(s => s.id === reader.selected);
  const conversation = share?.conversation;
  const selected = rows.find(row => row.id === reader.selected);
  if (selected && control) {
    const { grant, receipt, pending } = control;
    Object.assign(selected, { control: { id: grant.id, until: grant.until, run: share?.run, active: share?.active,
      pendingAction: pending?.action,
      receipt, pending: pending?.id, challenge: pending?.reader === reader ? pending.challenge : undefined } });
  }
  // Keep fingerprints, not an extra copy of each phone's previous chat.
  const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const sent = { list: fingerprint(rows), chat: conversation && fingerprint(conversation) };
  const same = reader.sent?.chat === sent.chat;
  // Selected streams can acknowledge liveness with encrypted null.
  if (same && reader.sent?.list === sent.list) {
    if (!heartbeat) return;
    if (reader.selected && !control) return { bytes: Buffer.from("null"), sent };
  }
  // Refresh bridge time on heartbeats without forcing a packet on every
  // unrelated chat update. The phone need not have a synchronized clock.
  if (selected && "control" in selected) Object.assign(selected.control as object, { issued: Date.now() });
  if (selected && conversation) Object.assign(selected, same ? { unchanged: true } : { conversation });
  // Only clients that opt in understand the encrypted envelope, including an empty list.
  const snapshot = reader.hostname ? { hostname: reader.hostname, shares: rows } : rows;
  const bytes = Buffer.from(JSON.stringify(snapshot));
  if (bytes.length <= 18000) return { bytes, sent };
  for (const row of rows) {
    while (Buffer.byteLength(JSON.stringify(row.name)) > 200) row.name = row.name.slice(0, -1);
  }
  return { bytes: Buffer.from(JSON.stringify(snapshot)), sent };
}

// The bridge challenges each reader with a fresh signed exchange key. Neither
// a login nor replaying a signed phone response can open another stream.
export function remote(origin: string, account: string, device: Device, nonce: string,
    list: () => Share[], send: (frame: object) => void) {
  const readers = new Map<string, Reader>();
  const pinned = (r: Reader) => device.state.pins.some(pin => pin.account === account &&
    pin.invitation === r.invitation && pin.phone === r.phone);
  function drop(id: string, notify = true) {
    const reader = readers.get(id);
    readers.delete(id);
    if (reader) for (const share of list()) {
      if (share.control?.pending?.reader === reader) cancelPending(share);
    }
    if (notify) send({ id });
  }
  async function hello(id: string, reader: Reader) {
    const keys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    const exchange = encode(await suite.kem.serializePublicKey(keys.publicKey));
    reader.fields.push(exchange);
    const signature = await device.sign(["inky/remote/computer", ...reader.fields]);
    if (readers.get(id) !== reader) return;
    reader.keys = keys;
    send({ id, exchange, signature });
  }
  async function authorize({ id, exchange, signature, enc, ct, withHostname }: Frame, reader: Reader) {
    const senderKey = reader.keys;
    reader.keys = undefined;
    const fields = [...reader.fields, exchange];
    if (!senderKey || typeof exchange !== "string" || exchange.length !== 88 ||
        !await approved(reader.phone, ["inky/remote/phone", ...fields], signature)) throw new Error();
    const recipientPublicKey = await suite.kem.deserializePublicKey(Buffer.from(exchange, "base64"));
    if (enc !== undefined || ct !== undefined) {
      if (enc?.length !== 88 || ct?.length !== 72) throw new Error();
      reader.input = await suite.createRecipientContext({ recipientKey: senderKey, senderPublicKey: recipientPublicKey,
        info: Buffer.from(JSON.stringify(["inky/remote/select", ...fields])), enc: Buffer.from(enc, "base64") });
      reader.selected = Buffer.from(await reader.input.open(Buffer.from(ct, "base64"))).toString();
      if (!uuid(reader.selected)) throw new Error();
    }
    if (withHostname === true) {
      try {
        const name = hostname();
        if (Buffer.byteLength(JSON.stringify(name)) <= 255) reader.hostname = name;
      } catch { /* Keep the device ID if the OS cannot supply a name. */ }
    }
    const info = Buffer.from(JSON.stringify(["inky/remote/list", ...fields]));
    reader.sender = await suite.createSenderContext({ senderKey, recipientPublicKey, info });
    if (readers.get(id) === reader) await snapshot(id, reader);
  }
  async function input({ id, ct }: Frame, reader: Reader) {
    if (!reader.input || reader.opening || !ct || ct.length > 1900) throw new Error();
    reader.opening = true;
    const raw = await reader.input.open(Buffer.from(ct, "base64"));
    reader.opening = false;
    if (readers.get(id) !== reader || !pinned(reader)) return;
    const share = list().find(s => s.id === reader.selected);
    const control = active(share, reader);
    if (!share?.run || !control) throw new Error();
    const request = JSON.parse(Buffer.from(raw).toString());
    const { pending, grant, seen } = control;
    if (request.confirm) {
      if (!pending || pending.reader !== reader || request.confirm !== pending.challenge || pending.id !== request.id ||
          pending.run !== share.run || (pending.action === "answer" ? !waitingFor(share, pending.questionnaire) :
            share.conversation?.waiting || (pending.action && pending.action !== "prompt" && (!share.busy || !share.active))) ||
          Date.now() < pending.issued || Date.now() - pending.issued >= commandLifetime) throw new Error();
      pending.challenge = undefined;
      share.send?.({ confirmed: pending.id, grant: grant.id });
      return;
    }
    const prompt: Command = request;
    if (!uuid(prompt.id) || seen.has(prompt.id) || seen.size >= 4096 || pending) throw new Error();
    seen.add(prompt.id);
    const running = prompt.action === "steer" || prompt.action === "stop";
    const questionnaire = prompt.action === "answer" ? prompt.questionnaire : undefined;
    const ready = prompt.action === "answer" ? waitingFor(share, questionnaire) :
      !share.conversation?.waiting && (running ? share.active && share.busy : !share.busy);
    if (!validCommand(prompt, share.id, share.run, grant) || !ready) {
      control.receipt = { id: prompt.id, ...(running || prompt.action === "answer" ? { action: prompt.action } : {}), status: "rejected" };
    } else {
      const timeout = prompt.action === "steer" ? prompt.issued + commandLifetime - Date.now() + 1000 : 11000;
      const timer = setTimeout(() => { cancelPending(share); publish(); }, timeout);
      control.receipt = undefined;
      control.pending = { id: prompt.id, action: prompt.action, questionnaire, reader, timer, run: prompt.run, issued: prompt.issued };
      share.send?.({ prompt });
    }
    publish();
  }
  // HPKE contexts use implicit sequence numbers. Never seal concurrently,
  // skip a frame or reuse the context on reconnect.
  async function snapshot(id: string, reader: Reader, heartbeat = false) {
    if (!reader.sender || reader.sending) return;
    reader.sending = true;
    try {
      const shares = list();
      const control = active(shares.find(s => s.id === reader.selected), reader);
      const update = payload(shares, reader, heartbeat, control);
      if (!update) return;
      const ct = await reader.sender.seal(update.bytes);
      if (readers.get(id) !== reader) return;
      // Don't publish a share removed while sealing. A skipped sequence
      // requires a fresh context, so force this reader to reconnect.
      const current = list();
      if (!pinned(reader) || (control && active(current.find(s => s.id === reader.selected), reader) !== control) ||
          shares.some(s => !current.some(c => c.id === s.id))) return drop(id);
      send({ id, enc: encode(reader.sender.enc), ct: encode(ct) });
      reader.sent = update.sent;
    } catch { if (readers.get(id) === reader) drop(id); }
    finally { reader.sending = false; }
  }
  // Coalesce simultaneous terminal changes into one list for each reader.
  let scheduled: NodeJS.Timeout | undefined;
  let heartbeatDue = false;
  function publish() {
    for (const [id, reader] of readers) if (!pinned(reader)) drop(id);
    if (scheduled || !readers.size) return;
    scheduled = setTimeout(() => {
      scheduled = undefined;
      for (const [id, reader] of readers) void snapshot(id, reader, heartbeatDue);
      heartbeatDue = false;
    }, 300);
  }
  const heartbeat = setInterval(() => { heartbeatDue = !!readers.size; publish(); }, 4000);
  return {
    publish,
    check(share: Share, id: unknown) {
      const pending = share.control?.pending;
      if (!pending || pending.id !== id) return;
      const reader = pending.reader;
      if (!pinned(reader) || !active(share, reader) || share.run !== pending.run) return cancelPending(share);
      pending.challenge = randomUUID();
      publish();
    },
    close() {
      clearTimeout(scheduled);
      clearInterval(heartbeat);
      for (const id of readers.keys()) drop(id, false);
    },
    async receive(frame: Frame) {
      const { id, phone, invitation, view } = frame;
      if (!token(id)) throw new Error();
      if (frame.close) { drop(id, false); publish(); return; }
      let reader = readers.get(id);
      try {
        if (reader?.sender) return await input(frame, reader);
        if (reader) return await authorize(frame, reader);
        reader = { phone, invitation, fields: [origin, account, view, device.state.computer, phone, invitation, nonce, id] };
        if (readers.size >= 32 || !token(view) || !token(invitation) || !pinned(reader)) return drop(id);
        readers.set(id, reader);
        await hello(id, reader);
      } catch { if (readers.get(id) === reader) drop(id); }
    },
  };
}
