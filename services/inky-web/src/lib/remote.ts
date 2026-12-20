import { Aes128Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256, type RecipientContext } from "@hpke/core";
import { decode, encode, remoteProof, type Link } from "./devices";
import type { Session } from "./scan";

export type Conversation = {
  messages: { role: "user" | "assistant"; text: string }[];
  tools: { name: string; status: "Running" | "Done" | "Failed" | "Unfinished" }[];
  waiting: boolean;
  truncated: boolean;
};
export type Share = { id: string; name: string; busy: boolean; conversation?: Conversation };

function valid(chat: Conversation) {
  return typeof chat.waiting === "boolean" && typeof chat.truncated === "boolean" &&
    Array.isArray(chat.messages) && chat.messages.length <= 24 && chat.messages.every(m =>
      (m.role === "user" || m.role === "assistant") && typeof m.text === "string") &&
    Array.isArray(chat.tools) && chat.tools.length <= 8 && chat.tools.every(t =>
      typeof t.name === "string" && t.name.length <= 40 && ["Running", "Done", "Failed", "Unfinished"].includes(t.status));
}

const suite = new CipherSuite({ kem: new DhkemP256HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes128Gcm() });
const token = (s: string) => typeof s === "string" && /^[A-Z2-7]{26}$/.test(s);

async function handshake({ account, view }: Session, link: Link, data: string, selected?: string) {
  const { computer, phone, invitation } = link;
  const { remote, id, exchange, signature } = JSON.parse(data);
  if (!token(remote) || !token(id) || typeof exchange !== "string" || exchange.length !== 88) throw new Error();
  const fields = [location.origin, account, view, computer, phone, invitation, remote, id, exchange];
  const recipientKey = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const ours = encode(await suite.kem.serializePublicKey(recipientKey.publicKey));
  const proof = await remoteProof(account, link, fields, signature, ours);
  const senderPublicKey = await suite.kem.deserializePublicKey(decode(exchange));
  const text = new TextEncoder();
  const info = text.encode(JSON.stringify(["inky/remote/list", ...fields, ours]));
  // Switch by opening a fresh read-only stream. Bind the choice to this exchange.
  const choice = selected ? await suite.seal({ senderKey: recipientKey, recipientPublicKey: senderPublicKey,
    info: text.encode(JSON.stringify(["inky/remote/select", ...fields, ours])) }, text.encode(selected)) : undefined;
  let stream: RecipientContext | undefined;
  let initial: string;
  // Only this authenticated, gap-free stream can refer to its last snapshot.
  let previous: Share[] | undefined;
  return {
    proof: JSON.stringify({ exchange: ours, signature: proof, ...(choice && { enc: encode(choice.enc), ct: encode(choice.ct) }) }),
    async open(data: string): Promise<Share[] | undefined> {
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
      if (list === null && previous) return; // encrypted heartbeat
      if (!Array.isArray(list) || list.length > 16 || !list.every(item => typeof item.id === "string" &&
          /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(item.id) && typeof item.name === "string" &&
          item.name.length <= 128 && typeof item.busy === "boolean" &&
          (item.conversation === undefined || (item.id === selected && valid(item.conversation))))) throw new Error();
      for (const item of list) {
        if (item.unchanged !== true) continue;
        const chat = previous?.find(row => row.id === selected)?.conversation;
        if (item.id !== selected || !chat || item.conversation !== undefined) throw new Error();
        item.conversation = chat;
      }
      previous = list;
      return list;
    },
  };
}

export function follow(session: Session, link: Link, show: (list?: Share[]) => void, selected?: string) {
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
      channel = undefined;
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
          channel = await handshake(session, link, data, selected);
          if (!ended) socket.send(channel.proof);
        } else {
          const list = await channel.open(data);
          if (ended || stale()) return end();
          wall = Date.now();
          last = performance.now();
          delay = 1000;
          if (list) show(list);
        }
        pending--;
      }).catch(end);
    };
  }
  connect();
  return () => { stopped = true; clearTimeout(retry); close(); };
}
