import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Link } from "@/lib/devices";
import { follow, validText, type Conversation, type Share, type Submit } from "@/lib/remote";
import type { Action, Outcome } from "@/lib/prompt-result";
import { Button } from "@/components/ui/button";
import Questions from "./questions";
import { MobileChatHeader } from "./mobile";
import Reply from "./reply";
import { useChatViewport, useSwipe, type Navigation } from "./navigation";
import type { Session } from "@/lib/scan";

function caretAt(x: number, y: number) {
  const caret = document.caretPositionFromPoint?.(x, y);
  if (caret) return caret;
  const range = document.caretRangeFromPoint?.(x, y);
  return range && { offsetNode: range.startContainer, offset: range.startOffset };
}

// Anchor one visible passage. Both ends of a streamed message can change at once.
function bookmark(panel: HTMLElement) {
  const { left, top, width, height } = panel.getBoundingClientRect();
  const caret = caretAt(left + width / 2, top + height / 2);
  if (!caret || !(caret.offsetNode instanceof Text) || !panel.contains(caret.offsetNode)) return;
  const message = caret.offsetNode.parentElement?.closest("[data-message]");
  if (!message) return;
  const index = Math.min(caret.offset, caret.offsetNode.length - 1);
  if (index < 0) return;
  const range = document.createRange();
  range.setStart(caret.offsetNode, index);
  range.setEnd(caret.offsetNode, index + 1);
  const before = document.createRange();
  before.selectNodeContents(message);
  before.setEnd(caret.offsetNode, index);
  const offset = before.toString().length;
  const start = Math.max(0, offset - 24);
  return { text: message.textContent.slice(start, offset + 24), offset: offset - start, y: range.getBoundingClientRect().top - top };
}

function restore(panel: HTMLElement, mark: NonNullable<ReturnType<typeof bookmark>>) {
  const matches = Array.from(panel.querySelectorAll("[data-message]")).filter(row => row.textContent.includes(mark.text));
  // Markdown can change around the reader. Only move for a unique match.
  if (matches.length !== 1) return;
  const [message] = matches;
  const text = message.textContent;
  const match = text.indexOf(mark.text);
  if (match !== text.lastIndexOf(mark.text)) return;
  let offset = match + mark.offset;
  const walker = document.createTreeWalker(message, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent!.length;
    if (offset < length) {
      const range = document.createRange();
      range.setStart(node, offset);
      range.setEnd(node, offset + 1);
      const rect = range.getBoundingClientRect();
      const bounds = panel.getBoundingClientRect();
      const y = Math.max(0, Math.min(mark.y, Math.floor(bounds.height - rect.height)));
      panel.scrollTop += rect.top - bounds.top - y;
      return;
    }
    offset -= length;
  }
}

function Chat({ chat, hidden, mobile }: { chat: Conversation; hidden: boolean; mobile: boolean }) {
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
    else if (narrow && mark.current && (contentChanged || width.current !== node.clientWidth)) restore(node, mark.current);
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
  const messages = chat.messages.map(({ role, text }, index) => <div key={index} data-message=""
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
function Deadline({ until }: { until: number }) {
  const date = new Date(until);
  return <span className="text-xs text-muted-foreground">Control until <time dateTime={date.toISOString()}>{date.toLocaleString()}</time></span>;
}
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
    <label className="block"><span className={mobile ? "sr-only" : undefined}>{running ? "Steer Pi on the next turn" : "Prompt Pi"}</span>
      <textarea value={draft} onChange={event => change({ grant: control.id, text: event.target.value })} rows={mobile ? 1 : 3}
        placeholder={mobile ? (running ? "Steer Pi…" : "Prompt Pi…") : undefined}
        className="block w-full rounded-md border bg-background p-2 text-base md:mt-1" />
    </label>
    {!!draft.trim() && !validText(draft) && <p>Use a shorter prompt without control characters.</p>}
    <div className={mobile ? "contents" : "flex flex-wrap items-center gap-2"}>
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
    {current && <div ref={viewport} className={nav ? "mobile-chat" : "space-y-1"} hidden={hidden} {...(nav && !reading ? swipe : {})}>
      {nav && <MobileChatHeader computer={computer} current={current} open={nav.open} back={reading ? () => setOpened(undefined) : undefined} />}
      {current.conversation ? <Chat chat={current.conversation} hidden={hidden || reading} mobile={!!nav} /> : <p role="status">Chat unavailable. Check Pi and the helper.</p>}
      {nav && form && !reading && <Button className="mx-4 my-2 h-11" onClick={() => setOpened(form.id)}>View questions</Button>}
      {form && <Questions key={`${form.id}:${control?.id}`} form={form} hidden={!!nav && !reading}
        locked={!control || !!control.pending || result === "sending" || accepted}
        respond={control && submit ? response => void submit(control, { action: "answer", questionnaire: form.id, response }) : undefined} />}
      {form && control && <>
        <Deadline until={control.until} />
        {result && <p role="status">{result === "answered" && !accepted
          ? "Pi accepted the previous response." : outcome(result, action, control.pending)}</p>}
      </>}
      {!form && current?.control && submit && <Controls key={current.control.id} mobile={!!nav} share={current} submit={submit} result={result} action={action}
        value={draft?.grant === current.control.id ? draft : undefined} change={setDraft} />}
    </div>}
  </section>;
}
