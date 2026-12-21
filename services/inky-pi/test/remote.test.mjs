import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { hostname } from "node:os";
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
  await stream.receive({ id, exchange, signature: await mobile.sign(["inky/remote/phone", ...bound]), withHostname: true, ...choice });
  const chat = frames.shift();
  assert(Buffer.byteLength(JSON.stringify(chat)) < 24576);
  const selected = await suite.createRecipientContext({ recipientKey, senderPublicKey: peer, enc: decode(chat.enc),
    info: Buffer.from(JSON.stringify(["inky/remote/list", ...bound])) });
  const open = async frame => {
    const snapshot = JSON.parse(Buffer.from(await selected.open(decode(frame.ct))).toString());
    if (snapshot === null) return null;
    assert.equal(snapshot.hostname, hostname());
    return snapshot.shares;
  };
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

test("helper binds commands and final checks to one reader, approval, share and matching run", async t => {
  const root = mkdtempSync("/tmp/inky-input-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const origin = "https://inky.test", account = "42", nonce = "B".repeat(26), view = "D".repeat(26);
  const device = () => profile(mkdtempSync(join(root, "device-")), origin, undefined, async () => null);
  const desk = await device(), mobile = await device(), second = await device();
  const phone = mobile.state.computer, invitation = "A".repeat(26);
  const grant = { id: crypto.randomUUID(), until: Date.now() + 60000, phone, invitation };
  const control = { grant, seen: new Set() };
  const dispatched = [], frames = [];
  const share = { id: crypto.randomUUID(), name: "Target", busy: false, run: crypto.randomUUID(), control, send: f => dispatched.push(f) };
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const stream = remote(origin, account, desk, nonce, () => [share], f => frames.push(f));
  t.after(stream.close);
  const encode = raw => Buffer.from(raw).toString("base64");
  async function connect(id, device = mobile, link = invitation) {
    const phone = device.state.computer;
    desk.state.pins.push({ account, invitation: link, phone });
    await stream.receive({ phone, invitation: link, view, id });
    const hello = frames.shift();
    const keys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    const exchange = encode(await suite.kem.serializePublicKey(keys.publicKey));
    const peer = await suite.kem.deserializePublicKey(decode(hello.exchange));
    const fields = [origin, account, view, desk.state.computer, phone, link, nonce, id, hello.exchange, exchange];
    const info = name => Buffer.from(JSON.stringify([`inky/remote/${name}`, ...fields]));
    const writer = await suite.createSenderContext({ senderKey: keys, recipientPublicKey: peer, info: info("select") });
    const signature = await device.sign(["inky/remote/phone", ...fields]);
    await stream.receive({ id, exchange, signature, enc: encode(writer.enc), ct: encode(await writer.seal(Buffer.from(share.id))) });
    const packet = frames.shift();
    const reader = await suite.createRecipientContext({ recipientKey: keys, senderPublicKey: peer, enc: decode(packet.enc), info: info("list") });
    const [row] = JSON.parse(Buffer.from(await reader.open(decode(packet.ct))).toString());
    return { row, seal: async body => ({ id, ct: encode(await writer.seal(Buffer.from(JSON.stringify(body)))) }) };
  }
  const prompt = () => ({ id: crypto.randomUUID(), grant: grant.id, share: share.id, run: share.run, text: "message", issued: Date.now() });
  const other = await connect("E".repeat(26), second, "F".repeat(26));
  assert.equal(other.row.control, undefined);
  await stream.receive(await other.seal(prompt())); // even with the exact grant and run
  assert.deepEqual(frames.shift(), { id: "E".repeat(26) });
  const first = await connect("C".repeat(26));
  assert.equal(first.row.control.id, grant.id);
  for (const change of [{ run: "old" }, { grant: "previous" }, { share: "other" }, { issued: Date.now() - 25000 }, { text: "\x1b" }]) {
    const request = { ...prompt(), ...change };
    await stream.receive(await first.seal(request));
    assert.deepEqual(control.receipt, { id: request.id, status: "rejected" });
  }
  share.busy = true;
  await stream.receive(await first.seal(prompt()));
  assert.deepEqual(dispatched, []);
  share.busy = false;
  const command = prompt();
  await stream.receive(await first.seal(command));
  assert.deepEqual(dispatched.shift(), { prompt: command });
  stream.check(share, command.id);
  const confirm = { id: command.id, confirm: control.pending.challenge };
  const another = await connect("G".repeat(26));
  assert.equal(another.row.control.challenge, undefined);
  assert.equal(another.row.control.pending, command.id);
  assert.equal(another.row.control.receipt, undefined);
  await stream.receive(await another.seal(confirm));
  assert.deepEqual(frames.shift(), { id: "G".repeat(26) });
  assert.deepEqual(dispatched, []);
  const reply = await first.seal(confirm);
  await stream.receive(reply);
  assert.deepEqual(dispatched.shift(), { confirmed: command.id, grant: grant.id });
  await stream.receive(reply);
  assert.deepEqual(dispatched.shift(), { cancel: command.id, grant: grant.id });
  assert.deepEqual(control.receipt, { id: command.id, status: "uncertain" });
  assert.deepEqual(frames.shift(), { id: "C".repeat(26) });
  const reconnected = await connect("H".repeat(26));
  await stream.receive(await reconnected.seal(command));
  assert.deepEqual(dispatched, []);
  assert.deepEqual(frames.shift(), { id: "H".repeat(26) });
  for (const [index, action] of ["steer", "stop"].entries()) {
    const id = (index ? "J" : "K").repeat(26);
    const reader = await connect(id);
    const request = () => ({ ...prompt(), action, text: action === "steer" ? "change" : undefined });
    for (const [busy, active, waiting] of [[false, false, false], [true, false, false], [true, true, true]]) {
      Object.assign(share, { busy, active, conversation: { waiting } });
      const stale = request();
      await stream.receive(await reader.seal(stale));
      assert.deepEqual(control.receipt, { id: stale.id, action, status: "rejected" });
      assert.deepEqual(dispatched, []);
    }
    share.conversation.waiting = false;
    const current = request();
    await stream.receive(await reader.seal(current));
    assert.equal(dispatched.shift().prompt.action, action);
    stream.check(share, current.id);
    const confirmation = await reader.seal({ id: current.id, confirm: control.pending.challenge });
    if (index) share.run = crypto.randomUUID();
    else share.active = false;
    await stream.receive(confirmation);
    assert.deepEqual(dispatched.splice(0), [{ cancel: current.id, grant: grant.id }]);
    assert.deepEqual(control.receipt, { id: current.id, action, status: "uncertain" });
    assert.deepEqual(frames.shift(), { id });
  }
  const answerer = await connect("L".repeat(26));
  const questionnaire = crypto.randomUUID();
  const answer = () => ({ ...prompt(), action: "answer", questionnaire, text: undefined, response: { cancelled: true } });
  Object.assign(share, { busy: true, active: false, conversation: { waiting: true, questionnaire: { id: questionnaire } } });
  for (const change of [{ questionnaire: crypto.randomUUID() }, { text: "ambiguous" }, { response: { custom: "x".repeat(1000) } }]) {
    const stale = { ...answer(), ...change };
    await stream.receive(await answerer.seal(stale));
    assert.deepEqual(control.receipt, { id: stale.id, action: "answer", status: "rejected" });
    assert.deepEqual(dispatched, []);
  }
  const response = answer();
  await stream.receive(await answerer.seal(response));
  assert.deepEqual(dispatched.shift().prompt.response, response.response);
  stream.check(share, response.id);
  share.conversation.questionnaire.id = crypto.randomUUID();
  await stream.receive(await answerer.seal({ id: response.id, confirm: control.pending.challenge }));
  assert.deepEqual(dispatched.splice(0), [{ cancel: response.id, grant: grant.id }]);
  assert.deepEqual(frames.shift(), { id: "L".repeat(26) });
  const again = await connect("M".repeat(26));
  await stream.receive(await again.seal({ ...response, questionnaire: share.conversation.questionnaire.id }));
  assert.deepEqual(frames.shift(), { id: "M".repeat(26) });
  assert.deepEqual(dispatched, []);
  share.conversation = undefined;
  share.busy = share.active = false;
  const final = await connect("I".repeat(26));
  const delayed = prompt();
  await stream.receive(await final.seal(delayed));
  stream.check(share, delayed.id);
  const pending = await final.seal({ id: delayed.id, confirm: control.pending.challenge });
  const opening = stream.receive(pending);
  stream.close();
  await opening;
  assert.deepEqual(dispatched, [{ prompt: delayed }, { cancel: delayed.id, grant: grant.id }]);
});
