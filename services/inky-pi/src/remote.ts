import { Aes128Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256, type SenderContext } from "@hpke/core";
import { createHash } from "node:crypto";
import type { Conversation } from "./conversation.ts";
import { approved, type profile } from "./profile.ts";

export type Share = { id: string; name: string; busy: boolean; conversation?: Conversation };
type Device = Awaited<ReturnType<typeof profile>>;
type Frame = { id: string; phone: string; invitation: string; view: string; exchange: string; signature: string; enc?: string; ct?: string; close?: boolean };
type Reader = {
  phone: string; invitation: string; fields: string[]; keys?: CryptoKeyPair; sender?: SenderContext;
  selected?: string; sending?: boolean; sent?: { list: string; chat?: string };
};
const suite = new CipherSuite({ kem: new DhkemP256HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes128Gcm() });
const encode = (data: ArrayBuffer) => Buffer.from(data).toString("base64");
const token = (s: string) => typeof s === "string" && /^[A-Z2-7]{26}$/.test(s);

// Fit sixteen summaries and one chat in a 24 KiB frame after HPKE and base64.
// Only shorten names if the combined frame would overflow.
function payload(shares: Share[], reader: Reader, heartbeat: boolean) {
  const rows = shares.map(({ id, name, busy }) => ({ id, name, busy }));
  const conversation = shares.find(s => s.id === reader.selected)?.conversation;
  // Keep fingerprints, not an extra copy of each phone's previous chat.
  const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const sent = { list: fingerprint(rows), chat: conversation && fingerprint(conversation) };
  const same = reader.sent?.chat === sent.chat;
  // List-only clients always expect an array. A selected stream can acknowledge
  // liveness with encrypted null, or send just the summaries on a list change.
  if (same && reader.sent?.list === sent.list) {
    if (!heartbeat) return;
    if (reader.selected) return { bytes: Buffer.from("null"), sent };
  }
  const selected = rows.find(row => row.id === reader.selected);
  if (selected && conversation) Object.assign(selected, same ? { unchanged: true } : { conversation });
  const bytes = Buffer.from(JSON.stringify(rows));
  if (bytes.length <= 18000) return { bytes, sent };
  for (const row of rows) {
    while (Buffer.byteLength(JSON.stringify(row.name)) > 240) row.name = row.name.slice(0, -1);
  }
  return { bytes: Buffer.from(JSON.stringify(rows)), sent };
}

// The helper challenges each reader with a fresh signed exchange key. Neither
// a login nor replaying a signed phone response can open another stream.
export function remote(origin: string, account: string, device: Device, nonce: string,
    list: () => Share[], send: (frame: object) => void) {
  const readers = new Map<string, Reader>();
  const pinned = (r: Reader) => device.state.pins.some(pin => pin.account === account &&
    pin.invitation === r.invitation && pin.phone === r.phone);
  function drop(id: string) {
    readers.delete(id);
    send({ id });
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
  async function authorize({ id, exchange, signature, enc, ct }: Frame, reader: Reader) {
    const senderKey = reader.keys;
    reader.keys = undefined;
    const fields = [...reader.fields, exchange];
    if (!senderKey || typeof exchange !== "string" || exchange.length !== 88 ||
        !await approved(reader.phone, ["inky/remote/phone", ...fields], signature)) throw new Error();
    const recipientPublicKey = await suite.kem.deserializePublicKey(Buffer.from(exchange, "base64"));
    if (enc !== undefined || ct !== undefined) {
      if (enc?.length !== 88 || ct?.length !== 72) throw new Error();
      const selection = await suite.open({ recipientKey: senderKey, senderPublicKey: recipientPublicKey,
        info: Buffer.from(JSON.stringify(["inky/remote/select", ...fields])), enc: Buffer.from(enc, "base64") }, Buffer.from(ct, "base64"));
      reader.selected = Buffer.from(selection).toString();
    }
    const info = Buffer.from(JSON.stringify(["inky/remote/list", ...fields]));
    reader.sender = await suite.createSenderContext({ senderKey, recipientPublicKey, info });
    if (readers.get(id) === reader) await snapshot(id, reader);
  }
  // HPKE contexts use implicit sequence numbers. Never seal concurrently,
  // skip a frame or reuse the context on reconnect.
  async function snapshot(id: string, reader: Reader, heartbeat = false) {
    if (!reader.sender || reader.sending) return;
    reader.sending = true;
    try {
      const shares = list();
      const update = payload(shares, reader, heartbeat);
      if (!update) return;
      const ct = await reader.sender.seal(update.bytes);
      if (readers.get(id) !== reader) return;
      // Don't publish a share removed while sealing. A skipped sequence
      // requires a fresh context, so force this reader to reconnect.
      const current = list();
      if (!pinned(reader) || shares.some(s => !current.some(c => c.id === s.id))) return drop(id);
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
    close() { clearTimeout(scheduled); clearInterval(heartbeat); readers.clear(); },
    async receive(frame: Frame) {
      const { id, phone, invitation, view } = frame;
      if (!token(id)) throw new Error();
      if (frame.close) { readers.delete(id); return; }
      let reader = readers.get(id);
      try {
        if (reader) return await authorize(frame, reader);
        reader = { phone, invitation, fields: [origin, account, view, device.state.computer, phone, invitation, nonce, id] };
        if (readers.size >= 32 || !token(view) || !token(invitation) || !pinned(reader)) return drop(id);
        readers.set(id, reader);
        await hello(id, reader);
      } catch { if (readers.get(id) === reader) drop(id); }
    },
  };
}
