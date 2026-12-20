import { Aes128Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256 } from "@hpke/core";

export type Session = { account: string; view: string; username: string };
export type Comparison = { computer: string; phone: string; digits: string };

const suite = new CipherSuite({ kem: new DhkemP256HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes128Gcm() });
const text = new TextEncoder();
const encode = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b)));
const decode = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));

export function compare(qr: string, session: Session, signal: AbortSignal, show: (result?: Comparison) => void) {
  const match = /^INKY1 ([A-Z2-7]{26}) ([\w-]{43})$/.exec(qr);
  if (!match) return show();
  const [, id, secret] = match;
  const { account, username, view } = session;
  const psk = { id: text.encode(id), key: decode(secret.replaceAll("-", "+").replaceAll("_", "/")) };
  const socket = new WebSocket("/api/v1/pair/phone");
  signal.addEventListener("abort", () => socket.close(), { once: true });
  const timer = setTimeout(() => socket.close(), 120000);
  socket.onclose = () => {
    clearTimeout(timer);
    if (!signal.aborted) show();
  };
  socket.onopen = () => socket.send(JSON.stringify({ id, view }));
  socket.onmessage = async event => {
    socket.onmessage = null;
    try {
      const computer = JSON.parse(event.data);
      const raw = decode(computer);
      if (raw.length !== 65 || raw[0] !== 4 || encode(raw.buffer) !== computer) throw new Error();
      const peer = await suite.kem.deserializePublicKey(raw);
      const keys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
      const phone = encode(await suite.kem.serializePublicKey(keys.publicKey));
      const info = (from: string) => text.encode(JSON.stringify([
        "inky/scan/1", location.origin, id, account, username, computer, phone, from,
      ]));
      const proof = await suite.seal({ senderKey: keys, recipientPublicKey: peer, psk, info: info("phone") }, new Uint8Array());
      const enc = encode(proof.enc);
      socket.onmessage = async response => {
        socket.onmessage = null;
        try {
          const reply = JSON.parse(response.data);
          const context = await suite.createRecipientContext({
            recipientKey: keys, senderPublicKey: peer, psk, info: info(enc), enc: decode(reply.enc),
          });
          await context.open(decode(reply.ct));
          const digits = new DataView(await context.export(text.encode("compare"), 4)).getUint32(0) % 100000000;
          if (!signal.aborted && socket.readyState === WebSocket.OPEN) {
            show({ computer: computer.slice(2, 10), phone: phone.slice(2, 10), digits: String(digits).padStart(8, "0") });
          }
        } catch { socket.close(); }
      };
      socket.send(JSON.stringify({ phone, enc, ct: encode(proof.ct) }));
    } catch { socket.close(); }
  };
}
