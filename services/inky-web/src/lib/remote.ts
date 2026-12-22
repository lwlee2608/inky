import { Aes128Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256, type RecipientContext } from "@hpke/core";
import { decode, encode, remoteProof, type Link } from "./devices";
import type { Session } from "./scan";
import { promptResult, type Action, type Outcome, type Receipt } from "./prompt-result";

export type Questionnaire = { id: string; questions: { header?: string; question: string; multiSelect?: boolean;
  options: { label: string; description?: string; preview?: string }[] }[] };
export type Response = { cancelled: true } | {
  answers: { selected: number[]; custom?: string; notes?: string }[]; globalNote?: string;
};
export type Conversation = {
  questionnaire?: Questionnaire;
  messages: { id?: string; role: "user" | "assistant"; text: string }[];
  tools: { name: string; status: "Running" | "Done" | "Failed" | "Unfinished" }[];
  waiting: boolean;
  activity?: "Thinking" | "Compacting";
  truncated: boolean;
};
export type Control = { id: string; until: number; run: string; issued: number; pending?: string; challenge?: string;
  active?: boolean; pendingAction?: Action; receipt?: Receipt };
export type Share = { id: string; name: string; busy: boolean; conversation?: Conversation; control?: Control };
export function status({ busy, conversation }: Share) {
  return conversation?.activity ?? (busy ? "Busy" : "Idle");
}
type Snapshot = { shares: Share[]; hostname?: string };
type Command = { action: "prompt" | "steer"; text: string } | { action: "stop" } |
  { action: "answer"; questionnaire: string; response: Response };
export type Submit = (grant: Control, command: Command) => Promise<string | undefined>;
export function validText(value: string) {
  // oxlint-disable-next-line no-control-regex -- never send terminal control characters
  return !!value.trim() && !/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(value) && new TextEncoder().encode(JSON.stringify(value)).length <= 1000;
}

export function fitsResponse(response: Response) {
  return new TextEncoder().encode(JSON.stringify(response)).length <= 1000 && ("cancelled" in response ||
    [response.globalNote, ...response.answers.flatMap(a => [a.custom, a.notes])].every(s => s === undefined || validText(s)));
}

function valid(chat: Conversation) {
  const form = chat.questionnaire;
  const optional = (s?: string) => s === undefined || typeof s === "string";
  if (form !== undefined && !(chat.waiting && typeof form.id === "string" && Array.isArray(form.questions) &&
      form.questions.length && form.questions.length <= 8 && form.questions.every(q => typeof q.question === "string" &&
        optional(q.header) && (q.multiSelect === undefined || typeof q.multiSelect === "boolean") && Array.isArray(q.options) &&
        q.options.length >= 2 && q.options.length <= 8 && q.options.every(o => typeof o.label === "string" &&
          optional(o.description) && optional(o.preview))))) return false;
  const ids = new Set<string>();
  return typeof chat.waiting === "boolean" && [undefined, "Thinking", "Compacting"].includes(chat.activity) && typeof chat.truncated === "boolean" &&
    Array.isArray(chat.messages) && chat.messages.length <= 24 && chat.messages.every(m => {
      if (m.id !== undefined) {
        if (typeof m.id !== "string" || !m.id || m.id.length > 36 || ids.has(m.id)) return false;
        ids.add(m.id);
      }
      return (m.role === "user" || m.role === "assistant") && typeof m.text === "string";
    }) &&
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
  // Selection is sequence zero on the phone → helper stream. Commands cannot
  // move to another selection, sign-in or socket.
  const input = selected ? await suite.createSenderContext({ senderKey: recipientKey, recipientPublicKey: senderPublicKey,
    info: text.encode(JSON.stringify(["inky/remote/select", ...fields, ours])) }) : undefined;
  const choice = input && selected ? { enc: encode(input.enc), ct: encode(await input.seal(text.encode(selected))) } : undefined;
  let stream: RecipientContext | undefined;
  let initial: string;
  // Only this authenticated, gap-free stream can refer to its last snapshot.
  let previous: Share[] | undefined;
  return {
    proof: JSON.stringify({ exchange: ours, signature: proof, withHostname: true, ...choice }),
    async seal(body: object) {
      if (!input) throw new Error();
      return JSON.stringify({ ct: encode(await input.seal(text.encode(JSON.stringify(body)))) });
    },
    async open(data: string): Promise<Snapshot | undefined> {
      const frame = JSON.parse(data);
      if (frame.id !== id) throw new Error();
      if (!stream) {
        initial = frame.enc;
        stream = await suite.createRecipientContext({ recipientKey, senderPublicKey, enc: decode(initial), info });
      }
      if (frame.enc !== initial) throw new Error();
      // A replay, gap or reordering fails HPKE authentication. Start fresh.
      const raw = await stream.open(decode(frame.ct));
      const snapshot = JSON.parse(new TextDecoder().decode(raw));
      if (snapshot === null && previous) return; // encrypted heartbeat
      // Older helpers send the list without a computer name.
      const list = Array.isArray(snapshot) ? snapshot : snapshot.shares;
      const hostname = typeof snapshot.hostname === "string" && /^[\p{L}\p{N}_.-]{1,253}$/u.test(snapshot.hostname) ? snapshot.hostname : undefined;
      if (!Array.isArray(list) || list.length > 16 || !list.every(item => typeof item.id === "string" &&
          /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(item.id) && typeof item.name === "string" &&
          item.name.length <= 128 && typeof item.busy === "boolean" &&
          (!item.control || (item.id === selected && typeof item.control.id === "string" && typeof item.control.run === "string" &&
            Number.isSafeInteger(item.control.issued) && item.control.until > item.control.issued)) &&
          (item.conversation === undefined || (item.id === selected && valid(item.conversation))))) throw new Error();
      for (const item of list) {
        if (item.unchanged !== true) continue;
        const chat = previous?.find(row => row.id === selected)?.conversation;
        if (item.id !== selected || !chat || item.conversation !== undefined) throw new Error();
        item.conversation = chat;
      }
      previous = list;
      return { shares: list, hostname };
    },
  };
}

export function follow(session: Session, link: Link, show: (snapshot?: Snapshot, submit?: Submit, result?: Outcome, action?: Action) => void, selected?: string) {
  let result: ReturnType<typeof promptResult> | undefined;
  let unsent: Action | undefined;
  let delay = 1000;
  let retry: number | undefined;
  let close: () => void;
  let stopped = false;
  function connect() {
    const socket = new WebSocket("/api/v1/pair/remote");
    let channel: Awaited<ReturnType<typeof handshake>> | undefined;
    let ended = false;
    let pending = 0;
    let request: { id: string; grant: string; action: Action; confirmed?: boolean; timeout: number } | undefined;
    let current: Control | undefined;
    let snapshot: Snapshot | undefined;
    let queue = Promise.resolve();
    let wall = Date.now(), last = performance.now();
    const stale = () => Date.now() - wall >= 10000 || performance.now() - last >= 10000;
    const watchdog = window.setInterval(() => { if (stale()) end(); }, 500);
    function end() {
      if (ended) return;
      ended = true;
      channel = undefined;
      clearTimeout(request?.timeout);
      clearInterval(watchdog);
      socket.close();
      if (!stopped) {
        show();
        retry = window.setTimeout(connect, delay);
        delay = Math.min(10000, delay * 2);
      }
    }
    function live() {
      return !ended && !stale() && socket.readyState === WebSocket.OPEN && !socket.bufferedAmount && document.visibilityState === "visible";
    }
    async function transmit(body: object, control: Control, attempt?: string) {
      const target = result, active = request;
      const ready = () => live() && active && active === request && control.id === current?.id && control.run === current.run &&
        (attempt ? !current.pending : current.pending === active.id && current.challenge === control.challenge);
      try {
        if (channel && target && target.grant === control.id && ready()) {
          const frame = await channel.seal(body);
          if (ready()) {
            if (attempt) target.dispatch(attempt, () => socket.send(frame));
            else socket.send(frame);
            return true;
          }
        }
      } catch { /* No dispatch; discard this encryption sequence. */ }
      end();
      return false;
    }
    async function submit(control: Control, command: Command) {
      const { action } = command;
      if (ended || request || !result) return;
      if (action === "answer") {
        if (command.questionnaire !== snapshot?.shares.find(s => s.id === selected)?.conversation?.questionnaire?.id || !fitsResponse(command.response)) return;
      } else if (action !== "stop" && !validText(command.text)) return;
      const id = crypto.randomUUID();
      request = { id, grant: control.id, action, timeout: window.setTimeout(end, action === "steer" ? 27000 : 12000) };
      show(snapshot, submit, "sending", action);
      const sent = await transmit({ id, grant: control.id, run: control.run, share: selected, issued: control.issued, ...command }, control, id);
      unsent = sent ? undefined : action;
      if (sent) return id;
    }
    function display(next: Snapshot) {
      snapshot = next;
      current = next.shares.find(s => s.id === selected)?.control;
      if (request && (request.grant !== current?.id || current.receipt?.id === request.id)) {
        clearTimeout(request.timeout);
        request = undefined;
      }
      if (!current || !selected) return show(next);
      const { id, pending, challenge, receipt } = current;
      if (result?.grant !== id) {
        result = promptResult(session.view, link.invitation, selected, id);
        unsent = undefined;
      }
      if (challenge && request && !request.confirmed && request.id === pending) {
        request.confirmed = true;
        void transmit({ id: pending, confirm: challenge }, current);
      }
      // Only a live request on this socket can answer a challenge. The
      // persisted ID is for display only, never for confirmation or replay.
      const outcome = request ? "sending" : unsent ? "unsent" : result.read(pending, receipt);
      const action = request?.action ?? unsent ?? (pending ? current.pendingAction : receipt?.action);
      show(next, submit, outcome, action);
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
          const update = await channel.open(data);
          if (ended || stale()) return end();
          wall = Date.now();
          last = performance.now();
          delay = 1000;
          if (update) display(update);
        }
        pending--;
      }).catch(end);
    };
  }
  connect();
  return () => { stopped = true; clearTimeout(retry); close(); };
}
