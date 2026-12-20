import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Aes128Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256 } from "@hpke/core";
import lockfile from "proper-lockfile";
import WebSocket from "ws";

// One command-scoped helper. The only local channel is Pi's inherited IPC pipe.
const dir = join(homedir(), ".inky");
mkdirSync(dir, { recursive: true, mode: 0o700 });
const stat = lstatSync(dir);
if (!stat.isDirectory() || stat.uid !== process.getuid?.() || stat.mode & 0o077) process.exit(1);
lockfile.lockSync(dir, { lockfilePath: join(dir, "scan.lock"), stale: 125000 });
process.on("disconnect", () => process.exit());
// Timers can pause across suspend. Recheck both clocks on wake and before output.
const wallEnd = Date.now() + 120000;
const end = performance.now() + 120000;
function checkExpiry() {
  if (Date.now() >= wallEnd || performance.now() >= end) process.exit(1);
}
setTimeout(() => process.exit(1), 120000);
setInterval(checkExpiry, 500);

const origin = process.env.INKY_ORIGIN!;
const url = new URL(origin);
if (origin !== url.origin || !(url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "localhost"))) process.exit(1);
const suite = new CipherSuite({ kem: new DhkemP256HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes128Gcm() });
const keys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
const computer = Buffer.from(await suite.kem.serializePublicKey(keys.publicKey)).toString("base64");
const secret = randomBytes(32);
const ws = new WebSocket(new URL("/api/v1/pair/computer", url), {
  headers: { "X-Inky-Origin": origin }, handshakeTimeout: 5000, perMessageDeflate: false, maxPayload: 2048,
});
ws.on("error", () => process.exit(1));
ws.on("close", () => process.exit());
ws.on("open", () => ws.send(JSON.stringify(computer)));
ws.once("message", data => {
  const id = JSON.parse(data.toString());
  if (typeof id !== "string" || !/^[A-Z2-7]{26}$/.test(id)) process.exit(1);
  checkExpiry();
  process.send!({ qr: `INKY1 ${id} ${secret.toString("base64url")}` });
  ws.once("message", async frame => {
    checkExpiry();
    const { account, username, phone, enc, ct } = JSON.parse(frame.toString());
    if (typeof account !== "string" || !/^[1-9]\d{0,18}$/.test(account) ||
        typeof username !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(username)) process.exit(1);
    const raw = Buffer.from(phone, "base64");
    if (raw.length !== 65 || raw[0] !== 4 || raw.toString("base64") !== phone) process.exit(1);
    const peer = await suite.kem.deserializePublicKey(raw);
    // RFC 9180 AuthPSK in both directions. Tie the reply to this exact phone proof.
    const psk = { id: Buffer.from(id), key: secret };
    const info = (from: string) => Buffer.from(JSON.stringify([
      "inky/scan/1", origin, id, account, username, computer, phone, from,
    ]));
    await suite.open({
      recipientKey: keys, senderPublicKey: peer, psk, info: info("phone"), enc: Buffer.from(enc, "base64"),
    }, Buffer.from(ct, "base64"));
    const reply = await suite.createSenderContext({ senderKey: keys, recipientPublicKey: peer, psk, info: info(enc) });
    const sealed = await reply.seal(new Uint8Array());
    const digits = Buffer.from(await reply.export(Buffer.from("compare"), 4)).readUInt32BE() % 100000000;
    checkExpiry();
    ws.send(JSON.stringify({ enc: Buffer.from(reply.enc).toString("base64"), ct: Buffer.from(sealed).toString("base64") }));
    process.send!({ username, account, computer: computer.slice(2, 10), phone: phone.slice(2, 10), digits: String(digits).padStart(8, "0") });
  });
});
