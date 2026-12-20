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
  const list = [{ id: "share", name: "Private name", busy: false }];
  const frames = [];
  const stream = remote(origin, account, desk, nonce, () => list, frame => frames.push(frame));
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
  assert.deepEqual(JSON.parse(Buffer.from(await reader.open(decode(packet.ct))).toString()), list);
  await assert.rejects(reader.open(decode(packet.ct)));
  desk.state.pins = [];
  stream.publish();
  assert.deepEqual(frames.shift(), { id });
  desk.state.pins.push({ account, phone, invitation });
  await stream.receive(claim);
  assert.notEqual(frames.shift().exchange, hello.exchange);
  await stream.receive({ id, exchange, signature });
  assert.deepEqual(frames, [{ id }]);
});
