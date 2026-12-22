import { ArrowUp, Square } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Link } from "@/lib/devices";
import { follow, status, validText, type Conversation, type Share, type Submit } from "@/lib/remote";
import type { Action, Outcome } from "@/lib/prompt-result";
import { Button } from "@/components/ui/button";
import Questions from "./questions";
import { Deadline, MobileChatHeader, type ComputerName } from "./mobile";
import Reply from "./reply";
import { useChatViewport, useSwipe, type Navigation } from "./navigation";
import type { Session } from "@/lib/scan";

// Prefer a message whose start is visible. Older Pi snapshots have no IDs.
function bookmark(panel: HTMLElement) {
  const bounds = panel.getBoundingClientRect();
  let visible;
  for (const row of panel.querySelectorAll<HTMLElement>("[data-message]")) {
    const rect = row.getBoundingClientRect();
    if (rect.top >= bounds.bottom) break;
    if (rect.bottom <= bounds.top) continue;
    visible = { id: row.dataset.message, y: rect.top - bounds.top, height: rect.height };
    if (visible.y >= 0) break;
  }
  return visible;
}

function restore(panel: HTMLElement, mark: NonNullable<ReturnType<typeof bookmark>>, reflow: boolean) {
  const row = Array.from(panel.querySelectorAll<HTMLElement>("[data-message]")).find(node => node.dataset.message === mark.id);
  if (!row) return;
  const bounds = panel.getBoundingClientRect();
  const rect = row.getBoundingClientRect();
  // Approximate progress within a tall reply when rotation changes its wrapping.
  const offset = reflow && mark.y < 0 ? mark.y * rect.height / mark.height : mark.y;
  const y = reflow ? Math.min(offset, Math.max(0, bounds.height - rect.height)) : offset;
  panel.scrollTop += rect.top - bounds.top - y;
}

function Chat({ chat, busy, hidden, mobile }: { chat: Conversation; busy: boolean; hidden: boolean; mobile: boolean }) {
  const panel = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const width = useRef(0);
  const mark = useRef<ReturnType<typeof bookmark>>(undefined);
  function trackPosition(node: HTMLElement, narrow: boolean) {
    if (!node.clientHeight) return;
    pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < (narrow ? 2 : 24);
    mark.current = narrow && !pinned.current ? bookmark(node) : undefined;
  }
  function reconcile(narrow: boolean, contentChanged = false) {
    const node = panel.current;
    if (!node?.clientHeight) return;
    if (pinned.current) node.scrollTop = node.scrollHeight;
    else if (narrow && mark.current && (contentChanged || width.current !== node.clientWidth)) {
      restore(node, mark.current, width.current !== node.clientWidth);
    }
    width.current = node.clientWidth;
    if (narrow) trackPosition(node, narrow);
  }
  useLayoutEffect(() => {
    if (!hidden) reconcile(mobile, true);
  }, [chat, hidden, mobile]);
  useLayoutEffect(() => {
    if (!mobile || hidden) return;
    // The keyboard can resize the panel; opening or closing tools resizes its contents.
    const node = panel.current!;
    const observer = new ResizeObserver(() => reconcile(mobile));
    observer.observe(node);
    observer.observe(node.firstElementChild!);
    return () => observer.disconnect();
  }, [hidden, mobile]);
  const notice = chat.truncated && <p className="text-xs text-muted-foreground">Showing recent text only. Some history was cut.</p>;
  const tools = !!chat.tools.length && <div className="flex flex-wrap gap-1 text-xs">
    {chat.tools.map(({ name, status }, index) => <span key={index} className="rounded-md bg-muted px-2 py-1">
      <bdi>{name}</bdi> · <span className={status === "Failed" ? "text-destructive" : "text-muted-foreground"}>{status}</span>
    </span>)}
  </div>;
  const messages = chat.messages.map(({ id, role, text }, index) => <div key={id ? `message:${id}` : index} data-message={id}
    className={mobile && role === "user" ? "ml-auto w-fit max-w-[90%] rounded-md bg-muted px-3 py-2" : undefined}>
    <p className={role === "user" ? "text-xs text-muted-foreground" : "text-xs text-primary"}>{role === "user" ? "You" : "Pi"}</p>
    {mobile && role === "assistant" ? <Reply text={text} /> : <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">{text}</p>}
  </div>);
  // Keep activity in the same scroll area, above the text we follow.
  if (mobile && tools) messages.splice(chat.messages.at(-1)?.role === "assistant" ? -1 : messages.length, 0,
    <details key="tools">
      <summary className="cursor-pointer py-3 text-sm text-muted-foreground">Tool details ({chat.tools.length})</summary>
      {tools}
    </details>);
  const activity = mobile && !chat.waiting && (chat.activity ?? (busy && "Working"));
  return <section aria-label="Conversation" hidden={hidden} className="space-y-2 pt-2">
    {!mobile && notice}
    <div ref={panel} tabIndex={0} className="max-h-[50svh] overflow-y-auto rounded-md border bg-background p-3"
      onScroll={({ currentTarget }) => {
        // A reflow can fire scroll before ResizeObserver restores the old anchor.
        if (!hidden && (!mobile || currentTarget.clientWidth === width.current)) trackPosition(currentTarget, mobile);
      }}>
      <div className="space-y-3">
        {mobile && notice}
        {!chat.messages.length && <p className="text-muted-foreground">No messages yet.</p>}
        {messages}
      </div>
    </div>
    {chat.waiting && !chat.questionnaire && <p role="status" className="text-primary">Pi needs input at the desk.</p>}
    {activity && <p role="status" className="flex items-center gap-3 pb-3 text-sm text-primary">
      <span className="activity-dots" aria-hidden><i /><i /><i /></span>{activity}…
    </p>}
    {!mobile && tools}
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
// Extend the touch target to 44px without a larger button.
const round = "relative rounded-full after:absolute after:-inset-1";
export type Draft = { grant: string; text: string; request?: string };
function Controls({ share, submit, result, action, value, change, mobile }: {
  mobile: boolean; share: Share; submit: Submit; result?: Outcome; action?: Action; value?: Draft;
  change: React.Dispatch<React.SetStateAction<Draft | undefined>>;
}) {
  const draft = value?.request ? "" : value?.text ?? "";
  const control = share.control!;
  const running = share.busy && control.active;
  const disabled = (share.busy && !running) || share.conversation?.waiting || !!control.pending || result === "sending";
  return <form className={mobile ? "composer" : "space-y-2 pt-3"} onSubmit={async event => {
    event.preventDefault();
    if (disabled || !value || !validText(draft)) return;
    const request = await submit(control, { action: running ? "steer" : "prompt", text: draft });
    if (request) change(previous => previous === value ? { ...value, request } : previous);
  }}>
    {result && <p role="status">{outcome(result, action, control.pending)}</p>}
    {!!draft.trim() && !validText(draft) && <p>Use a shorter prompt without control characters.</p>}
    <div className="flex items-end gap-2 rounded-3xl border bg-background p-1 has-[textarea:focus-visible]:border-ring">
      <label className="min-w-0 flex-1"><span className="sr-only">{running ? "Steer Pi on the next turn" : "Prompt Pi"}</span>
        <textarea value={draft} onChange={event => change({ grant: control.id, text: event.target.value })} rows={1}
          placeholder={running ? "Steer Pi…" : "Prompt Pi…"}
          className="block field-sizing-content max-h-33 min-h-9 w-full resize-none bg-transparent py-1.5 pl-3 text-base outline-none" />
      </label>
      {/* Tab from the draft must reach Steer before Stop. */}
      {(!running || !!draft.trim()) && <Button key={control.run} type="submit" size="icon" className={`${round} order-last`} aria-label={running ? "Steer" : "Send prompt"}
        disabled={disabled || !validText(draft)}><ArrowUp /></Button>}
      {running && <Button key={`stop:${control.run}`} type="button" variant="secondary" size="icon" className={round} aria-label="Stop" disabled={disabled}
        onClick={() => void submit(control, { action: "stop" })}><Square className="size-3 fill-current" /></Button>}
    </div>
  </form>;
}

type Props = { computerName: ComputerName;
  session: Session; link: Link; selected?: string; select: (id?: string) => void; nav?: Navigation;
  draft?: Draft; setDraft: React.Dispatch<React.SetStateAction<Draft | undefined>> };

// The name belongs to the live link. Only the stream resets on each selection.
export default function Terminals({ registerHost, ...props }: Props & {
  registerHost: (invitation: string, hostname: string) => () => void;
}) {
  const [hostname, setHostname] = useState<string>();
  const { invitation } = props.link;
  useLayoutEffect(() => {
    if (hostname) return registerHost(invitation, hostname);
  }, [invitation, hostname, registerHost]);
  return <TerminalStream key={props.selected} {...props} setHostname={setHostname} />;
}

function TerminalStream({ session, link, selected, select, draft, setDraft, nav, setHostname, computerName }: Props & {
  setHostname: (hostname?: string) => void;
}) {
  const [{ shares, submit, result, action }, setState] = useState<{
    shares?: Share[]; submit?: Submit; result?: Outcome; action?: Action;
  }>({});
  const { account, view, username } = session;
  const { computer, phone, invitation, signature } = link;
  useEffect(() => follow({ account, view, username }, { computer, phone, invitation, signature },
    (snapshot, submit, result, action) => {
      const shares = snapshot?.shares;
      if (selected && shares) {
        const control = shares.find(s => s.id === selected)?.control;
        setDraft(previous => {
          if (!previous || previous.grant !== control?.id) return undefined;
          if (!previous.request || result === "sending") return previous;
          return result === "rejected" && control.receipt?.id === previous.request
            ? { grant: control.id, text: previous.text } : undefined;
        });
      }
      setHostname(snapshot?.hostname);
      setState({ shares, submit, result, action });
    }, selected), [account, view, username, computer, phone, invitation, signature, selected, setDraft, setHostname]);
  const current = shares?.find(s => s.id === selected);
  const viewport = useChatViewport(!!nav && !!current && nav.screen === "chat");
  const swipe = useSwipe(right => { if (right) nav?.open("drawer"); });
  useEffect(() => {
    if (selected && shares && !current) select();
  }, [selected, shares, current, select]);
  const hidden = !!nav && nav.screen !== "chat";
  const form = current?.conversation?.questionnaire;
  const [opened, setOpened] = useState<string>();
  if (opened && opened !== form?.id) setOpened(undefined);
  const reading = !!nav && !!form && opened === form.id;
  const control = current?.control;
  const accepted = control?.receipt?.status === "answered" && control.receipt.questionnaire === form?.id;
  return <section aria-label="Shared terminals" className="space-y-1 text-sm md:ml-6">
    <div className="drawer-row space-y-1">
    {!shares ? <p role="status">Checking shared terminals…</p> : !shares.length ? <>
      <p>No shared terminals.</p>
      <p>In Pi, run <code className="text-primary">/inky</code> and choose <strong>Share this terminal</strong>.</p>
    </> : <>
      {!nav && <h3 className="font-medium">Shared terminals{current && <span className="font-normal text-muted-foreground"> · {current.control ? <Deadline until={current.control.until} /> : "Read-only"}</span>}</h3>}
      <ul className="space-y-1">{shares.map(share => <li key={share.id}>
        <button type="button" aria-pressed={share.id === selected} onClick={() => select(!nav && share.id === selected ? undefined : share.id)}
          className="flex min-h-11 w-full items-center justify-between gap-2 rounded-md border px-2 text-left hover:bg-muted aria-pressed:border-primary aria-pressed:bg-muted">
          <span className="min-w-0">
            <bdi className="wrap-anywhere">{share.name}</bdi>{" "}
            <span className="font-mono text-xs text-muted-foreground">#{share.id.slice(0, 8)}</span>
          </span>
          {nav && <span className="shrink-0 text-xs text-primary">● Live{share.id === selected && " · Current"}</span>}
          <span className={share.busy ? "text-primary" : "text-muted-foreground"}>{status(share)}</span>
        </button>
      </li>)}</ul>
    </>}
    </div>
    {current && <div ref={viewport} className={nav ? "mobile-chat" : "space-y-1"} hidden={hidden} {...(nav && !reading ? swipe : {})}>
      {nav && <MobileChatHeader computer={computerName} current={current} open={nav.open} back={reading ? () => setOpened(undefined) : undefined} />}
      {current.conversation ? <Chat chat={current.conversation} busy={current.busy} hidden={hidden || reading} mobile={!!nav} /> : <p role="status">Chat unavailable. Check Pi and the helper.</p>}
      {nav && form && !reading && <Button className="mx-4 my-2 h-11" onClick={() => setOpened(form.id)}>View questions</Button>}
      {form && <Questions key={`${form.id}:${control?.id}`} form={form} hidden={!!nav && !reading}
        locked={!control || !!control.pending || result === "sending" || accepted}
        respond={control && submit ? response => void submit(control, { action: "answer", questionnaire: form.id, response }) : undefined} />}
      {form && control && result && <p role="status">{result === "answered" && !accepted
        ? "Pi accepted the previous response." : outcome(result, action, control.pending)}</p>}
      {!form && current?.control && submit && <Controls key={current.control.id} mobile={!!nav} share={current} submit={submit} result={result} action={action}
        value={draft?.grant === current.control.id ? draft : undefined} change={setDraft} />}
    </div>}
  </section>;
}
