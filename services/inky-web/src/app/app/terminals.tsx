import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Link } from "@/lib/devices";
import { follow, type Conversation, type Share } from "@/lib/remote";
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

type Props = { session: Session; link: Link; selected?: string; select: (id?: string) => void };

export default function Terminals({ session, link, selected, select }: Props) {
  const [shares, setShares] = useState<Share[]>();
  const { account, view, username } = session;
  const { computer, phone, invitation, signature } = link;
  useEffect(() => follow({ account, view, username }, { computer, phone, invitation, signature }, setShares, selected),
    [account, view, username, computer, phone, invitation, signature, selected]);
  const current = shares?.find(s => s.id === selected);
  return <section aria-label="Shared terminals" className="ml-6 space-y-1 text-sm">
    {!shares ? <p role="status">Checking shared terminals…</p> : !shares.length ? <p>No shared terminals.</p> : <>
      <h3 className="font-medium">Shared terminals · Read-only</h3>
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
    </>}
  </section>;
}
