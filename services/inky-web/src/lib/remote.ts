import { Aes128Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256, type RecipientContext } from "@hpke/core";
import { decode, encode, remoteProof, type Link } from "./devices";
import type { Session } from "./scan";

export type Share = { id: string; name: string; busy: boolean };
const suite = new CipherSuite({ kem: new DhkemP256HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes128Gcm() });
const token = (s: string) => typeof s === "string" && /^[A-Z2-7]{26}$/.test(s);

async function handshake({ account, view }: Session, link: Link, data: string) {
  const { computer, phone, invitation } = link;
  const { remote, id, exchange, signature } = JSON.parse(data);
  if (!token(remote) || !token(id) || typeof exchange !== "string" || exchange.length !== 88) throw new Error();
  const fields = [location.origin, account, view, computer, phone, invitation, remote, id, exchange];
  const recipientKey = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const ours = encode(await suite.kem.serializePublicKey(recipientKey.publicKey));
  const proof = await remoteProof(account, link, fields, signature, ours);
  const senderPublicKey = await suite.kem.deserializePublicKey(decode(exchange));
  const info = new TextEncoder().encode(JSON.stringify(["inky/remote/list", ...fields, ours]));
  let stream: RecipientContext | undefined;
  let initial: string;
  return {
    proof: JSON.stringify({ exchange: ours, signature: proof }),
    async open(data: string): Promise<Share[]> {
      const frame = JSON.parse(data);
      if (frame.id !== id) throw new Error();
      if (!stream) {
        initial = frame.enc;
        stream = await suite.createRecipientContext({ recipientKey, senderPublicKey, enc: decode(initial), info });
      }
      if (frame.enc !== initial) throw new Error();
      // A replay, gap or reordering fails HPKE authentication. Start fresh.
      const raw = await stream.open(decode(frame.ct));
      const list = JSON.parse(new TextDecoder().decode(raw));
      if (!Array.isArray(list) || list.length > 16 || !list.every(item => typeof item.id === "string" &&
          typeof item.name === "string" && item.name.length <= 128 && typeof item.busy === "boolean")) throw new Error();
      return list;
    },
  };
}

export function follow(session: Session, link: Link, show: (list?: Share[]) => void) {
  let delay = 1000;
  let retry: number | undefined;
  let close: () => void;
  let stopped = false;
  function connect() {
    const socket = new WebSocket("/api/v1/pair/remote");
    let channel: Awaited<ReturnType<typeof handshake>> | undefined;
    let ended = false;
    let pending = 0;
    let queue = Promise.resolve();
    let wall = Date.now(), last = performance.now();
    const stale = () => Date.now() - wall >= 10000 || performance.now() - last >= 10000;
    const watchdog = window.setInterval(() => { if (stale()) end(); }, 500);
    function end() {
      if (ended) return;
      ended = true;
      clearInterval(watchdog);
      socket.close();
      if (!stopped) {
        show();
        retry = window.setTimeout(connect, delay);
        delay = Math.min(10000, delay * 2);
      }
    }
    close = end;
    socket.onclose = end;
    socket.onerror = end;
    socket.onopen = () => {
      const { computer, phone, invitation } = link;
      socket.send(JSON.stringify({ view: session.view, computer, phone, invitation }));
    };
    socket.onmessage = ({ data }) => {
      if (ended || ++pending > 4 || typeof data !== "string" || data.length > 24576) return end();
      queue = queue.then(async () => {
        if (ended || stale()) return end();
        if (!channel) {
          channel = await handshake(session, link, data);
          if (!ended) socket.send(channel.proof);
        } else {
          const list = await channel.open(data);
          if (ended || stale()) return end();
          wall = Date.now();
          last = performance.now();
          delay = 1000;
          show(list);
        }
        pending--;
      }).catch(end);
    };
  }
  connect();
  return () => { stopped = true; clearTimeout(retry); close(); };
}
