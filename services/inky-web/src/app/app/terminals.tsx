import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Link } from "@/lib/devices";
import { follow, validText, type Conversation, type Share, type Submit } from "@/lib/remote";
import { Button } from "@/components/ui/button";
import type { Session } from "@/lib/scan";

function Chat({ chat }: { chat: Conversation }) {
  const panel = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  useLayoutEffect(() => {
    const node = panel.current;
    if (node && pinned.current) node.scrollTop = node.scrollHeight;
  }, [chat]);
  return <section aria-label="Conversation" className="space-y-2 pt-2">
    {chat.truncated && <p className="text-xs text-muted-foreground">Showing recent text only. Some history was cut.</p>}
    <div ref={panel} tabIndex={0} className="max-h-[50svh] space-y-3 overflow-y-auto rounded-md border bg-background p-3"
      onScroll={({ currentTarget: node }) => { pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 24; }}>
      {!chat.messages.length && <p className="text-muted-foreground">No messages yet.</p>}
      {chat.messages.map(({ role, text }, index) => <div key={index}>
        <p className={role === "user" ? "text-xs text-muted-foreground" : "text-xs text-primary"}>{role === "user" ? "You" : "Pi"}</p>
        <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">{text}</p>
      </div>)}
    </div>
    {chat.waiting && <p role="status" className="text-primary">Pi needs input at the desk.</p>}
    {!!chat.tools.length && <div className="flex flex-wrap gap-1 text-xs">
      {chat.tools.map(({ name, status }, index) => <span key={index} className="rounded-md bg-muted px-2 py-1">
        <bdi>{name}</bdi> · <span className={status === "Failed" ? "text-destructive" : "text-muted-foreground"}>{status}</span>
      </span>)}
    </div>}
  </section>;
}

const outcomes = {
  unsent: "Prompt not sent. Check the terminal and try again.",
  sending: "Sending prompt…",
  other: "Another prompt is pending.",
  previous: "A prior prompt has an uncertain outcome. Check chat before sending again.",
  started: "Prompt started.",
  rejected: "Prompt rejected. Check for desk input or a change of run.",
  uncertain: "Prompt outcome uncertain. Check chat before sending again.",
};
export type Draft = { grant: string; text: string; unsent?: boolean; request?: string };
function Prompt({ share, submit, result, value, change }: {
  share: Share; submit: Submit; result?: keyof typeof outcomes; value?: Draft;
  change: React.Dispatch<React.SetStateAction<Draft | undefined>>;
}) {
  const draft = value?.request ? "" : value?.text ?? "";
  const control = share.control!;
  const disabled = share.busy || share.conversation?.waiting || !!control.pending || result === "sending";
  const status = value?.unsent && result !== "sending" ? "unsent" : result;
  return <form className="space-y-2 pt-3" onSubmit={async event => {
    event.preventDefault();
    if (disabled || !value || !validText(draft)) return;
    const request = await submit(control, draft);
    change(previous => previous !== value ? previous : { ...value, request, unsent: !request });
  }}>
    <label className="block">Prompt Pi
      <textarea value={draft} onChange={event => change({ grant: control.id, text: event.target.value, unsent: value?.unsent })} rows={3}
        className="mt-1 block w-full rounded-md border bg-background p-2 text-base" />
    </label>
    {!!draft.trim() && !validText(draft) && <p>Use a shorter prompt without control characters.</p>}
    <div className="flex items-center gap-2">
      <Button type="submit" disabled={disabled || !validText(draft)}>Send prompt</Button>
      <span className="text-xs text-muted-foreground">Control until <time dateTime={new Date(control.until).toISOString()}>{new Date(control.until).toLocaleString()}</time></span>
    </div>
    {status && <p role="status">{outcomes[status]}</p>}
  </form>;
}

type Props = { session: Session; link: Link; selected?: string; select: (id?: string) => void;
  draft?: Draft; setDraft: React.Dispatch<React.SetStateAction<Draft | undefined>> };

export default function Terminals({ session, link, selected, select, draft, setDraft }: Props) {
  const [{ shares, submit, result }, setState] = useState<{ shares?: Share[]; submit?: Submit; result?: keyof typeof outcomes }>({});
  const { account, view, username } = session;
  const { computer, phone, invitation, signature } = link;
  useEffect(() => follow({ account, view, username }, { computer, phone, invitation, signature },
    (shares, submit, result) => {
      if (selected && shares) {
        const control = shares.find(s => s.id === selected)?.control;
        setDraft(previous => {
          if (!previous || previous.grant !== control?.id) return undefined;
          // New editing replaces the pending draft. Only its own confirmed
          // rejection can put the old text back in an untouched editor.
          if (!previous.request || result === "sending" || control.pending === previous.request) return previous;
          if (control.receipt?.id === previous.request && control.receipt.status === "rejected") {
            return { grant: previous.grant, text: previous.text };
          }
          return undefined;
        });
      }
      setState({ shares, submit, result });
    }, selected), [account, view, username, computer, phone, invitation, signature, selected, setDraft]);
  const current = shares?.find(s => s.id === selected);
  return <section aria-label="Shared terminals" className="ml-6 space-y-1 text-sm">
    {!shares ? <p role="status">Checking shared terminals…</p> : !shares.length ? <p>No shared terminals.</p> : <>
      <h3 className="font-medium">Shared terminals{current && !current.control && " · Read-only"}</h3>
      <ul className="space-y-1">{shares.map(share => <li key={share.id}>
        <button type="button" aria-pressed={share.id === selected} onClick={() => select(share.id === selected ? undefined : share.id)}
          className="flex min-h-11 w-full items-center justify-between gap-2 rounded-md border px-2 text-left hover:bg-muted aria-pressed:border-primary aria-pressed:bg-muted">
          <span className="min-w-0">
            <bdi className="wrap-anywhere">{share.name}</bdi>{" "}
            <span className="font-mono text-xs text-muted-foreground">#{share.id.slice(0, 8)}</span>
          </span>
          <span className={share.busy ? "text-primary" : "text-muted-foreground"}>{share.busy ? "Busy" : "Idle"}</span>
        </button>
      </li>)}</ul>
      {current && (current.conversation ? <Chat chat={current.conversation} /> : <p role="status">Chat unavailable. Check Pi and the helper.</p>)}
      {current?.control && submit && <Prompt key={current.control.id} share={current} submit={submit} result={result}
        value={draft?.grant === current.control.id ? draft : undefined} change={setDraft} />}
    </>}
  </section>;
}
