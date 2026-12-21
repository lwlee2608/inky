import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Link } from "@/lib/devices";
import { follow, validText, type Conversation, type Share, type Submit } from "@/lib/remote";
import type { Action, Outcome } from "@/lib/prompt-result";
import { Button } from "@/components/ui/button";
import Questions from "./questions";
import { MobileChatHeader } from "./mobile";
import { useSwipe, type Navigation } from "./navigation";
import type { Session } from "@/lib/scan";

function Chat({ chat, hidden }: { chat: Conversation; hidden: boolean }) {
  const panel = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  useLayoutEffect(() => {
    const node = panel.current;
    if (!hidden && node && pinned.current) node.scrollTop = node.scrollHeight;
  }, [chat, hidden]);
  return <section aria-label="Conversation" className="space-y-2 pt-2">
    {chat.truncated && <p className="text-xs text-muted-foreground">Showing recent text only. Some history was cut.</p>}
    <div ref={panel} tabIndex={0} className="max-h-[50svh] space-y-3 overflow-y-auto rounded-md border bg-background p-3"
      onScroll={({ currentTarget: node }) => {
        if (!hidden) pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 24;
      }}>
      {!chat.messages.length && <p className="text-muted-foreground">No messages yet.</p>}
      {chat.messages.map(({ role, text }, index) => <div key={index}>
        <p className={role === "user" ? "text-xs text-muted-foreground" : "text-xs text-primary"}>{role === "user" ? "You" : "Pi"}</p>
        <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">{text}</p>
      </div>)}
    </div>
    {chat.waiting && !chat.questionnaire && <p role="status" className="text-primary">Pi needs input at the desk.</p>}
    {!!chat.tools.length && <div className="flex flex-wrap gap-1 text-xs">
      {chat.tools.map(({ name, status }, index) => <span key={index} className="rounded-md bg-muted px-2 py-1">
        <bdi>{name}</bdi> · <span className={status === "Failed" ? "text-destructive" : "text-muted-foreground"}>{status}</span>
      </span>)}
    </div>}
  </section>;
}

function outcome(result: Outcome, action: Action = "prompt", pending?: string) {
  const name = { prompt: "Prompt", steer: "Steer", stop: "Stop", answer: "Answer" }[action];
  return {
    unsent: `${name} not sent. Check the terminal and try again.`,
    sending: pending && action === "steer" ? "Waiting for the next turn…" : `Sending ${action}…`,
    other: `Another ${action} is pending.`,
    previous: `A prior ${action} has an uncertain outcome. Check chat before sending again.`,
    started: "Prompt started.",
    steered: "Steer accepted.",
    stopped: "Run stopped.",
    answered: "Pi accepted the response.",
    rejected: `${name} rejected. Check for desk input or a change of run.`,
    uncertain: "Command outcome uncertain. Check chat before sending again.",
  }[result];
}
function Deadline({ until }: { until: number }) {
  const date = new Date(until);
  return <span className="text-xs text-muted-foreground">Control until <time dateTime={date.toISOString()}>{date.toLocaleString()}</time></span>;
}
export type Draft = { grant: string; text: string; request?: string };
function Controls({ share, submit, result, action, value, change }: {
  share: Share; submit: Submit; result?: Outcome; action?: Action; value?: Draft;
  change: React.Dispatch<React.SetStateAction<Draft | undefined>>;
}) {
  const draft = value?.request ? "" : value?.text ?? "";
  const control = share.control!;
  const running = share.busy && control.active;
  const disabled = (share.busy && !running) || share.conversation?.waiting || !!control.pending || result === "sending";
  return <form className="space-y-2 pt-3" onSubmit={async event => {
    event.preventDefault();
    if (disabled || !value || !validText(draft)) return;
    const request = await submit(control, { action: running ? "steer" : "prompt", text: draft });
    if (request) change(previous => previous === value ? { ...value, request } : previous);
  }}>
    <label className="block">{running ? "Steer Pi on the next turn" : "Prompt Pi"}
      <textarea value={draft} onChange={event => change({ grant: control.id, text: event.target.value })} rows={3}
        className="mt-1 block w-full rounded-md border bg-background p-2 text-base" />
    </label>
    {!!draft.trim() && !validText(draft) && <p>Use a shorter prompt without control characters.</p>}
    <div className="flex flex-wrap items-center gap-2">
      <Button key={control.run} type="submit" disabled={disabled || !validText(draft)}>{running ? "Steer" : "Send prompt"}</Button>
      {running && <Button key={`stop:${control.run}`} type="button" variant="destructive" disabled={disabled}
        onClick={() => void submit(control, { action: "stop" })}>Stop</Button>}
      <Deadline until={control.until} />
    </div>
    {result && <p role="status">{outcome(result, action, control.pending)}</p>}
  </form>;
}

type Props = { session: Session; link: Link; selected?: string; select: (id?: string) => void; nav?: Navigation;
  draft?: Draft; setDraft: React.Dispatch<React.SetStateAction<Draft | undefined>> };

export default function Terminals({ session, link, selected, select, draft, setDraft, nav }: Props) {
  const [{ shares, submit, result, action }, setState] = useState<{ shares?: Share[]; submit?: Submit; result?: Outcome; action?: Action }>({});
  const { account, view, username } = session;
  const { computer, phone, invitation, signature } = link;
  useEffect(() => follow({ account, view, username }, { computer, phone, invitation, signature },
    (shares, submit, result, action) => {
      if (selected && shares) {
        const control = shares.find(s => s.id === selected)?.control;
        setDraft(previous => {
          if (!previous || previous.grant !== control?.id) return undefined;
          if (!previous.request || result === "sending") return previous;
          return result === "rejected" && control.receipt?.id === previous.request
            ? { grant: control.id, text: previous.text } : undefined;
        });
      }
      setState({ shares, submit, result, action });
    }, selected), [account, view, username, computer, phone, invitation, signature, selected, setDraft]);
  const current = shares?.find(s => s.id === selected);
  const swipe = useSwipe(right => { if (right) nav?.open("drawer"); });
  useEffect(() => {
    if (selected && shares && !current) select();
  }, [selected, shares, current, select]);
  const hidden = !!nav && nav.screen !== "chat";
  const form = current?.conversation?.questionnaire;
  const control = current?.control;
  const accepted = control?.receipt?.status === "answered" && control.receipt.questionnaire === form?.id;
  return <section aria-label="Shared terminals" className="space-y-1 text-sm md:ml-6">
    <div className="drawer-row space-y-1">
    {!shares ? <p role="status">Checking shared terminals…</p> : !shares.length ? <>
      <p>No shared terminals.</p>
      <p>In Pi, run <code className="text-primary">/inky</code> and choose <strong>Share this terminal</strong>.</p>
    </> : <>
      {!nav && <h3 className="font-medium">Shared terminals{current && !current.control && " · Read-only"}</h3>}
      <ul className="space-y-1">{shares.map(share => <li key={share.id}>
        <button type="button" aria-pressed={share.id === selected} onClick={() => select(!nav && share.id === selected ? undefined : share.id)}
          className="flex min-h-11 w-full items-center justify-between gap-2 rounded-md border px-2 text-left hover:bg-muted aria-pressed:border-primary aria-pressed:bg-muted">
          <span className="min-w-0">
            <bdi className="wrap-anywhere">{share.name}</bdi>{" "}
            <span className="font-mono text-xs text-muted-foreground">#{share.id.slice(0, 8)}</span>
          </span>
          {nav && <span className="shrink-0 text-xs text-primary">● Live{share.id === selected && " · Current"}</span>}
          <span className={share.busy ? "text-primary" : "text-muted-foreground"}>{share.busy ? "Busy" : "Idle"}</span>
        </button>
      </li>)}</ul>
    </>}
    </div>
    {current && <div className={nav ? "mobile-chat" : "space-y-1"} hidden={hidden} {...(nav ? swipe : {})}>
      {nav && <MobileChatHeader computer={computer} current={current} open={nav.open} />}
      {current.conversation ? <Chat chat={current.conversation} hidden={hidden} /> : <p role="status">Chat unavailable. Check Pi and the helper.</p>}
      {form && <Questions key={`${form.id}:${control?.id}`} form={form} locked={!control || !!control.pending || result === "sending" || accepted}
        respond={control && submit ? response => void submit(control, { action: "answer", questionnaire: form.id, response }) : undefined} />}
      {form && control && <>
        <Deadline until={control.until} />
        {result && <p role="status">{result === "answered" && !accepted
          ? "Pi accepted the previous response." : outcome(result, action, control.pending)}</p>}
      </>}
      {!form && current?.control && submit && <Controls key={current.control.id} share={current} submit={submit} result={result} action={action}
        value={draft?.grant === current.control.id ? draft : undefined} change={setDraft} />}
    </div>}
  </section>;
}
