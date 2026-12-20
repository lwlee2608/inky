import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { Aes128Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256 } from "@hpke/core";
import { approved, profile } from "../src/profile.ts";
import { remote } from "../src/remote.ts";

const suite = new CipherSuite({ kem: new DhkemP256HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes128Gcm() });
const decode = value => Buffer.from(value, "base64");

test("a fresh signed exchange and exact local approval protect a single ordered list stream", async t => {
  const root = mkdtempSync("/tmp/inky-reader-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const origin = "https://inky.test";
  const device = () => profile(mkdtempSync(join(root, "device-")), origin, undefined, async () => null);
  const desk = await device();
  const mobile = await device();
  const account = "42", computer = desk.state.computer, phone = mobile.state.computer;
  const invitation = "A".repeat(26), nonce = "B".repeat(26), id = "C".repeat(26), view = "D".repeat(26);
  const claim = { phone, invitation, view, id };
  const list = [{ id: crypto.randomUUID(), name: "Private name", busy: false, conversation: { messages: ["not requested"] } }];
  const frames = [];
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  let deliver;
  const stream = remote(origin, account, desk, nonce, () => list, frame => {
    if (deliver) { deliver(frame); deliver = undefined; }
    else frames.push(frame);
  });
  t.after(stream.close);
  await stream.receive(claim);
  assert.deepEqual(frames.shift(), { id });
  desk.state.pins.push({ account, phone, invitation });
  await stream.receive({ ...claim, invitation: "E".repeat(26) });
  assert.deepEqual(frames.shift(), { id });
  await stream.receive(claim);
  const hello = frames.shift();
  const fields = [origin, account, view, computer, phone, invitation, nonce, id, hello.exchange];
  assert(await approved(computer, ["inky/remote/computer", ...fields], hello.signature));
  const recipientKey = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const exchange = Buffer.from(await suite.kem.serializePublicKey(recipientKey.publicKey)).toString("base64");
  const signature = await mobile.sign(["inky/remote/phone", ...fields, exchange]);
  await stream.receive({ id, exchange, signature });
  const packet = frames.shift();
  assert.deepEqual(Object.keys(packet).sort(), ["ct", "enc", "id"]);
  const reader = await suite.createRecipientContext({ recipientKey, enc: decode(packet.enc),
    senderPublicKey: await suite.kem.deserializePublicKey(decode(hello.exchange)),
    info: Buffer.from(JSON.stringify(["inky/remote/list", ...fields, exchange])),
  });
  const openList = async frame => JSON.parse(Buffer.from(await reader.open(decode(frame.ct))).toString());
  const summary = { id: list[0].id, name: list[0].name, busy: false };
  assert.deepEqual(await openList(packet), [summary]);
  // A chat-only change must not consume a sequence number. The following
  // rename must be the very next packet, before the scheduled heartbeat.
  list[0].conversation.messages.push("live reply");
  stream.publish();
  t.mock.timers.tick(300);
  list[0].name = summary.name = "Renamed";
  assert.deepEqual(await openList(await update()), [summary]);
  // Exercise a heartbeat arriving while an unchanged publish is pending.
  t.mock.timers.tick(3200);
  stream.publish();
  assert.deepEqual(await openList(await update()), [summary]);
  await assert.rejects(reader.open(decode(packet.ct)));
  desk.state.pins = [];
  stream.publish();
  assert.deepEqual(frames.shift(), { id });
  desk.state.pins.push({ account, phone, invitation });
  await stream.receive(claim);
  assert.notEqual(frames.shift().exchange, hello.exchange);
  await stream.receive({ id, exchange, signature });
  assert.deepEqual(frames.shift(), { id });

  // Maximal list with one selected chat must still fit the relay frame.
  const conversation = { messages: [{ role: "user", text: "x".repeat(12600) }], tools: [], waiting: false, truncated: true };
  for (let i = 1; i < 16; i++) list.push({ id: crypto.randomUUID(), name: "\0".repeat(128), busy: true, conversation });
  await stream.receive(claim);
  const next = frames.shift();
  const bound = [...fields.slice(0, -1), next.exchange, exchange];
  const peer = await suite.kem.deserializePublicKey(decode(next.exchange));
  const selection = await suite.seal({ senderKey: recipientKey, recipientPublicKey: peer,
    info: Buffer.from(JSON.stringify(["inky/remote/select", ...bound])) }, Buffer.from(list[15].id));
  const choice = { enc: Buffer.from(selection.enc).toString("base64"), ct: Buffer.from(selection.ct).toString("base64") };
  await stream.receive({ id, exchange, signature: await mobile.sign(["inky/remote/phone", ...bound]), ...choice });
  const chat = frames.shift();
  assert(Buffer.byteLength(JSON.stringify(chat)) < 24576);
  const selected = await suite.createRecipientContext({ recipientKey, senderPublicKey: peer, enc: decode(chat.enc),
    info: Buffer.from(JSON.stringify(["inky/remote/list", ...bound])) });
  const open = async frame => JSON.parse(Buffer.from(await selected.open(decode(frame.ct))).toString());
  const rows = await open(chat);
  assert.equal(rows.length, 16);
  assert.equal(rows[15].id, list[15].id);
  assert.deepEqual(rows.filter(r => r.conversation).map(r => r.conversation), [conversation]);

  async function update(heartbeat = false) {
    const frame = new Promise(resolve => { deliver = resolve; });
    if (heartbeat) t.mock.timers.tick(4000);
    else stream.publish();
    t.mock.timers.tick(300);
    return frame;
  }
  const alive = await update(true);
  assert(alive.ct.length < 40);
  assert.equal(await open(alive), null);
  list[0].conversation = { messages: ["another terminal changed"] };
  stream.publish();
  t.mock.timers.tick(300);
  list[0].busy = true;
  list[15].conversation = structuredClone(conversation);
  const summaries = await open(await update());
  assert.equal(summaries[0].busy, true);
  assert.equal(summaries[15].unchanged, true);
  assert(summaries.every(row => !row.conversation));
  list[15].conversation.waiting = true;
  const changed = await open(await update());
  assert.deepEqual(changed[15].conversation, list[15].conversation);
  assert.equal(await open(await update(true)), null);
  list.pop();
  assert.equal((await open(await update())).length, 15);
  await stream.receive({ id, close: true });
  await stream.receive(claim);
  const fresh = [...fields.slice(0, -1), frames.shift().exchange, exchange];
  await stream.receive({ id, exchange, signature: await mobile.sign(["inky/remote/phone", ...fresh]), ...choice });
  assert.deepEqual(frames, [{ id }]);
});
