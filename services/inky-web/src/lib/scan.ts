import { Aes128Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256 } from "@hpke/core";

import { approve, canConfirm, decode, encode, identity } from "./devices";

export type Session = { account: string; view: string; username: string };
export type Comparison = { computer: string; phone: string; digits: string; approve?: () => void };

const suite = new CipherSuite({ kem: new DhkemP256HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes128Gcm() });
const text = new TextEncoder();

export function compare(qr: string, session: Session, signal: AbortSignal, show: (result?: Comparison | { refresh: string }) => void) {
  const match = /^INKY1 ([A-Z2-7]{26}) ([\w-]{43})$/.exec(qr);
  if (!match) return show();
  const [, id, secret] = match;
  const { account, username, view } = session;
  const psk = { id: text.encode(id), key: decode(secret.replaceAll("-", "+").replaceAll("_", "/")) };
  const started = performance.now();
  const wallStart = Date.now();
  let lifetime = 10000;
  const remaining = () => lifetime - Math.max(performance.now() - started, Date.now() - wallStart);
  const socket = new WebSocket("/api/v1/pair/phone");
  let ended = false;
  let sent = false;
  let timer = setTimeout(end, lifetime);
  const wakeCheck = setInterval(() => { if (remaining() <= 0) end(); }, 500);
  function end() {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    clearInterval(wakeCheck);
    if (!signal.aborted) show(sent ? { refresh: id } : undefined);
    socket.close();
  }
  async function confirm(event: MessageEvent, fields: string[], signature: string) {
    socket.onmessage = end;
    try {
      const { check } = JSON.parse(event.data);
      if (ended || remaining() <= 0 || typeof check !== "string") return end();
      if (!await canConfirm(fields, signature, check) || ended || remaining() <= 0) return end();
      const response = await fetch("/api/v1/pair/confirm", {
        method: "POST", headers: { "X-Inky-Check": check },
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      });
      if (!response.ok) end();
    } catch { end(); }
  }
  signal.addEventListener("abort", end, { once: true });
  socket.onclose = end;
  socket.onopen = () => socket.send(JSON.stringify({ id, view }));
  socket.onmessage = async event => {
    socket.onmessage = null;
    try {
      if (ended) return;
      const { computer, remainingMs, exchange: remote } = JSON.parse(event.data);
      // Charge the whole round trip against the server's remaining lifetime.
      if (!Number.isInteger(remainingMs) || remainingMs > 120000 || remaining() <= 0) return end();
      lifetime = remainingMs;
      if (remaining() <= 0) return end();
      clearTimeout(timer);
      timer = setTimeout(end, remaining());
      const raw = decode(computer);
      if (raw.length !== 65 || raw[0] !== 4 || encode(raw.buffer) !== computer) throw new Error();
      const peer = await suite.kem.deserializePublicKey(decode(remote));
      const keys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
      const exchange = encode(await suite.kem.serializePublicKey(keys.publicKey));
      const { phone } = await identity(account);
      const fields = ["inky/link", location.origin, id, account, view, computer, phone];
      const info = (from: string) => text.encode(JSON.stringify([
        ...fields, username, remote, exchange, from,
      ]));
      const proof = await suite.seal({ senderKey: keys, recipientPublicKey: peer, psk, info: info("phone") }, new Uint8Array());
      if (ended || remaining() <= 0) return end();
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
          if (ended || remaining() <= 0) return end();
          if (!signal.aborted && socket.readyState === WebSocket.OPEN) {
            const comparison = { computer: computer.slice(2, 10), phone: phone.slice(2, 10), digits: String(digits).padStart(8, "0") };
            show({ ...comparison, async approve() {
              if (sent || ended || remaining() <= 0) return end();
              show(comparison);
              try {
                const response = await fetch("/api/v1/auth/session", { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) });
                if (!response.ok || (await response.json()).pairing?.view !== view) return end();
                const signature = await approve(fields);
                if (ended || remaining() <= 0) return end();
                sent = true;
                socket.onmessage = event => confirm(event, fields, signature);
                socket.send(JSON.stringify(signature));
              } catch { end(); }
            } });
          }
        } catch { end(); }
      };
      socket.send(JSON.stringify({ phone, exchange, enc, ct: encode(proof.ct) }));
    } catch { end(); }
  };
}
