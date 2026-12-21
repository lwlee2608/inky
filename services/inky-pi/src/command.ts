import { randomBytes } from "node:crypto";
import { once } from "node:events";
import type { Socket } from "node:net";
import { Aes128Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256 } from "@hpke/core";
import WebSocket from "ws";
import { approved, profile, recoverAccount, type OpenStore } from "./profile.ts";

export async function run(dir: string, origin: string, open: OpenStore, client: Socket, forget: boolean) {
  const controller = new AbortController();
  const { signal } = controller;
  const abort = () => controller.abort();
  client.once("close", abort);
  // Timers can pause across suspend. Recheck both clocks on wake and before output.
  const wallEnd = Date.now() + 120000;
  const end = performance.now() + 120000;
  function checkExpiry() {
    if (Date.now() >= wallEnd || performance.now() >= end) abort();
    signal.throwIfAborted();
  }
  const timer = setInterval(() => {
    if (Date.now() >= wallEnd || performance.now() >= end) abort();
  }, 500);
  try {
    await command(dir, origin, open, client, forget, controller, checkExpiry);
  } finally {
    clearInterval(timer);
    abort();
    client.end();
  }
}

async function command(dir: string, origin: string, open: OpenStore, client: Socket, forget: boolean,
    controller: AbortController, checkExpiry: () => void) {
  const { signal } = controller;
  function send(message: object) {
    checkExpiry();
    client.write(JSON.stringify(message) + "\n");
  }
  let device = await profile(dir, origin, undefined, open);
  function connect(manage: boolean) {
    checkExpiry();
    const ws = new WebSocket(new URL("/api/v1/pair/computer", origin), {
      headers: { "X-Inky-Origin": origin }, handshakeTimeout: 5000, perMessageDeflate: false, maxPayload: manage ? 1024 * 1024 : 2048,
    });
    ws.on("error", () => controller.abort());
    ws.on("close", () => controller.abort());
    signal.addEventListener("abort", () => ws.terminate(), { once: true });
    return ws;
  }
  async function read(ws: WebSocket) {
    const [data] = await once(ws, "message", { signal });
    checkExpiry();
    return JSON.parse(data.toString());
  }
  async function manage(forget = "") {
    const { state, save, sign } = device;
    const ws = connect(true);
    await once(ws, "open", { signal });
    ws.send(JSON.stringify({ computer: state.computer, manage: true }));
    const nonce = await read(ws);
    // This profile has a single writer. Only its last approval can still commit.
    const latest = state.pins.at(-1)?.invitation ?? "";
    const signature = await sign(["inky/manage", origin, nonce, forget, latest]);
    ws.send(JSON.stringify({ signature, forget, latest }));
    const result = await read(ws);
    ws.removeAllListeners("close");
    ws.close();
    if (result.pending) {
      send({ result: "Approval still pending. Check your phone and run /inky again." });
      throw new Error("Pending approval");
    }
    recoverAccount(state, result);
    if (result.revoked) {
      // The old credential can never return. Even a new key must pair afresh.
      device = await profile(dir, origin, state, open);
      return;
    }
    // A receipt only confirms a pair we durably approved, never a server-supplied key.
    state.pins = state.pins.filter(pin => pin.invitation !== forget && result.links.some((link: typeof pin) =>
      link.invitation === pin.invitation && link.phone === pin.phone));
    save();
  }

  if (device.state.pins.length || device.state.account) await manage();
  if (forget) {
    const { pins } = device.state;
    if (pins.length) {
      send({ phones: pins.map(pin => pin.phone.slice(2, 10)) });
      const [index] = await once(client, "action", { signal });
      if (!Number.isInteger(index) || !pins[index]) throw new Error();
      await manage(pins[index].invitation);
    }
    return send({ result: pins.length ? "Phone forgotten on this computer." : "No linked phones." });
  }

  const { state, save, sign } = device;
  const { computer } = state;
  const suite = new CipherSuite({ kem: new DhkemP256HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes128Gcm() });
  const keys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const exchange = Buffer.from(await suite.kem.serializePublicKey(keys.publicKey)).toString("base64");
  const secret = randomBytes(32);
  const ws = connect(false);
  await once(ws, "open", { signal });
  ws.send(JSON.stringify({ computer, exchange }));
  const id = await read(ws);
  if (typeof id !== "string" || !/^[A-Z2-7]{26}$/.test(id)) throw new Error();
  send({ qr: `INKY1 ${id} ${secret.toString("base64url")}` });
  const { account, username, view, phone, exchange: remote, enc, ct } = await read(ws);
  if (typeof account !== "string" || !/^[1-9]\d{0,18}$/.test(account) || (state.account && state.account !== account) ||
      typeof username !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(username)) throw new Error();
  const raw = Buffer.from(phone, "base64");
  if (raw.length !== 65 || raw[0] !== 4 || raw.toString("base64") !== phone) throw new Error();
  const peer = await suite.kem.deserializePublicKey(Buffer.from(remote, "base64"));
  // RFC 9180 AuthPSK in both directions. Bind both long-lived signing keys too.
  const psk = { id: Buffer.from(id), key: secret };
  const fields = ["inky/link", origin, id, account, view, computer, phone];
  const info = (from: string) => Buffer.from(JSON.stringify([...fields, username, exchange, remote, from]));
  await suite.open({
    recipientKey: keys, senderPublicKey: peer, psk, info: info("phone"), enc: Buffer.from(enc, "base64"),
  }, Buffer.from(ct, "base64"));
  const reply = await suite.createSenderContext({ senderKey: keys, recipientPublicKey: peer, psk, info: info(enc) });
  const sealed = await reply.seal(new Uint8Array());
  const digits = Buffer.from(await reply.export(Buffer.from("compare"), 4)).readUInt32BE() % 100000000;
  checkExpiry();
  ws.send(JSON.stringify({ enc: Buffer.from(reply.enc).toString("base64"), ct: Buffer.from(sealed).toString("base64") }));
  const comparison = { username, account, computer: computer.slice(2, 10), phone: phone.slice(2, 10), digits: String(digits).padStart(8, "0") };
  send(comparison);
  const approval = await read(ws);
  if (!await approved(phone, fields, approval)) throw new Error();
  send({ ...comparison, confirm: true });
  if ((await once(client, "action", { signal }))[0] !== "approve") throw new Error();
  checkExpiry();
  state.pins.push({ phone, account, invitation: id });
  save();
  const signature = await sign([...fields, approval]);
  checkExpiry();
  ws.send(JSON.stringify(signature));
  if (await read(ws) !== "linked") throw new Error();
  state.account = account;
  state.pins = state.pins.filter(pin => pin.phone !== phone || pin.invitation === id);
  save();
  send({ result: "Phone linked. Use /inky forget to remove it here." });
}
