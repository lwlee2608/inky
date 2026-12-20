import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";

export const commandLifetime = 25000;
export const controlLifetime = 12 * 60 * 60 * 1000;
export type Phone = { phone: string; invitation: string };
export type Grant = Phone & { id: string; until: number };
export type Prompt = { id: string; share: string; grant: string; run: string; issued: number; text: string };
export type Receipt = { id: string; status: "started" | "rejected" | "uncertain" };
export const uuid = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(s);
export function validPrompt(p: Prompt, share: string, run: string, grant: Grant) {
  const now = Date.now();
  return uuid(p.id) && p.share === share && p.grant === grant.id && p.run === run && now < grant.until &&
    Number.isSafeInteger(p.issued) && p.issued <= now && now - p.issued < commandLifetime &&
    typeof p.text === "string" && !!p.text.trim() && !/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(p.text) &&
    Buffer.byteLength(JSON.stringify(p.text)) <= 1000;
}

export const promptType = "inky-prompt";
type Submission = { ticket: string; phase: "sent" | "starting" | "message" | "done"; signal?: AbortSignal };
// Pi can resume an old before_agent_start after reload. Share only the async
// identity carrier across instances, never grants, prompts or callbacks.
const key = Symbol.for("inky/submission/v1");
const runtime = globalThis as typeof globalThis & { [key]?: AsyncLocalStorage<Submission> };
const submission = runtime[key] ??= new AsyncLocalStorage<Submission>();
const cancelled = "[Remote prompt cancelled]";

// Adapted from Pi Remote: start with an opaque ticket. Release the phone
// text once, after live confirmation at message_end.
export function control(pi: ExtensionAPI, send: (frame: object) => boolean) {
  let share: string | undefined, grant: Grant | undefined;
  let run = randomUUID();
  let waiting = false, compacting = false;
  let input: { prompt: Prompt; source: Submission; timer: NodeJS.Timeout; deadline: number;
    unwatch?: () => void; competing?: boolean; confirm?: (ok: boolean) => void } | undefined;
  const seen = new Set<string>();
  function finish(status: Receipt["status"]) {
    if (!input) return;
    const { prompt, timer, confirm, unwatch } = input;
    input = undefined;
    unwatch?.();
    clearTimeout(timer);
    confirm?.(false);
    send({ receipt: { id: prompt.id, status }, grant: prompt.grant });
  }
  function safe(ctx: ExtensionContext) {
    return !waiting && !compacting && !ctx.hasPendingMessages() && ctx.ui.getEditorText() === "";
  }
  function valid(prompt: Prompt, ctx: ExtensionContext) {
    return !input?.competing && !!share && !!grant && validPrompt(prompt, share, run, grant) && safe(ctx);
  }
  // The reservation outlives the phone request on cancellation. Pi's idle
  // promise also resolves if preparation fails without agent_settled.
  function reserve(ticket: string) {
    let release!: () => void;
    const settled = new Promise<void>(resolve => { release = resolve; });
    return { ticket, settled, release };
  }
  let reservation: ReturnType<typeof reserve> | undefined;
  function releaseDesk() {
    reservation?.release();
    reservation = undefined;
  }
  // Pi sets isIdle before it calls agent_settled handlers, and defers any
  // trigger sent inside them. Register waitForIdle while still busy: that
  // promise resolves only after those handlers and deferred actions return.
  let command: ExtensionCommandContext | undefined;
  let settling: Promise<void> | undefined;
  function trackRun() {
    if (!command || settling || command.isIdle()) return settling;
    const done = settling = command.waitForIdle();
    void done.then(() => { if (settling === done) settling = undefined; });
    return done;
  }
  async function execute(prompt: Prompt, ctx: ExtensionCommandContext, deskReady: () => Promise<boolean>) {
    if (settling || input || !valid(prompt, ctx) || !ctx.isIdle() || seen.has(prompt.id) || seen.size >= 4096) {
      send({ receipt: { id: prompt.id, status: "rejected" }, grant: prompt.grant });
      return;
    }
    seen.add(prompt.id);
    const source: Submission = { ticket: randomUUID(), phase: "sent" };
    input = { prompt, source, deadline: Date.now() + 10000, timer: setTimeout(() => finish("rejected"), 10000).unref() };
    // Reserve first so a cancellation during admission cannot be lost.
    try {
      // The TUI clears the editor before async input hooks. Yield to any
      // desk activity before that gap without consuming or storing keystrokes.
      input.unwatch = ctx.ui.onTerminalInput(() => {
        if (input?.source === source) input.competing = true;
        return undefined;
      });
      const ready = await deskReady();
      if (input?.source !== source) return;
      if (!ready || settling || !valid(prompt, ctx) || !ctx.isIdle() || Date.now() >= input.deadline) return finish("rejected");
      // Unlike sendUserMessage, triggerTurn claims the idle run synchronously
      // before any hooks. A later desk submission always has a queue mode.
      const claim = reservation = reserve(source.ticket);
      submission.run(source, () => pi.sendMessage({
        customType: promptType, display: false, content: "[Remote prompt]", details: source.ticket,
      }, { triggerTurn: true }));
      if (ctx.isIdle()) {
        releaseDesk();
        if (input?.source === source) finish("rejected"); // deferred by agent_settled
      } else {
        command = ctx;
        void trackRun()?.then(() => {
          if (reservation === claim) releaseDesk();
          if (input?.source === source) finish("rejected");
        });
      }
    } catch {
      if (reservation?.ticket === source.ticket) releaseDesk();
      if (input?.source === source) finish("rejected");
    }
  }
  let cancelledRun: AbortSignal | undefined;
  let omit: (() => void) | undefined;
  pi.on("input", event => {
    if (input) input.competing = true;
    // Hold the original submission before later input hooks can yield into
    // the cancelled run. Never wait on extension input from Pi's own hooks.
    if (event.source !== "interactive" || !event.streamingBehavior || !reservation) return;
    finish("rejected"); // unblock confirmation before waiting for settlement
    return reservation.settled;
  });
  // Hidden custom messages still become user messages in Pi's model context.
  // Also filter old sessions and branches that predate cancellation cleanup.
  pi.on("context", ({ messages }) => {
    const filtered = messages.filter(m => m.role !== "custom" || m.customType !== promptType || m.details === "accepted");
    if (filtered.length !== messages.length) return { messages: filtered };
  });
  function discard() { omit?.(); omit = undefined; }
  function startup(source: Submission, ctx: ExtensionContext, ok = true) {
    try {
      const owner = source.signal && source.signal === ctx.signal ? source.signal : undefined;
      const live = owner && !owner.aborted;
      if (source === input?.source) {
        if (ok && live && Date.now() < input.deadline && valid(input.prompt, ctx)) return input;
        finish("rejected");
      }
      // Only our own startup can be aborted. Pre-existing input failed
      // admission; Pi restores racing queued text ahead of the current draft.
      if (owner) {
        cancelledRun = owner;
        if (live || ctx.hasPendingMessages()) ctx.abort();
      }
    } catch { /* Reload invalidated the runner. Keep the ticket redacted. */ }
  }
  pi.on("before_agent_start", (event, ctx) => {
    if (event.messageType !== "custom" || event.message.customType !== promptType) return;
    // Never release an orphaned ticket (for example after a reload).
    const source = submission.getStore();
    if (source?.phase !== "sent" || source.ticket !== event.message.details) ctx.abort();
  });
  pi.on("agent_start", (_, ctx) => {
    trackRun();
    const source = submission.getStore();
    if (source?.phase === "sent") {
      source.phase = "starting";
      source.signal = ctx.signal;
      startup(source, ctx);
    } else {
      run = randomUUID();
      finish("rejected");
    }
  });
  pi.on("message_start", ({ message }, ctx) => {
    const source = submission.getStore();
    if (message.role !== "custom" || message.customType !== promptType) return;
    if (source?.phase !== "starting") {
      message.content = cancelled;
      return;
    }
    source.phase = "message";
    if (!startup(source, ctx, message.details === source.ticket)) message.content = cancelled;
  });
  pi.on("message_end", async ({ message }, ctx) => {
    const source = submission.getStore();
    if (message.role !== "custom" || message.customType !== promptType) return;
    const ticket = source?.phase === "message" ? source.ticket : message.details;
    const owner = ctx.signal;
    const request = source?.phase === "message" && startup(source, ctx, message.details === source.ticket && message.content === "[Remote prompt]");
    if (source?.phase === "message") source.phase = "done";
    if (request && source) {
      // Require a fresh encrypted reply on the *same* phone connection after
      // Pi's async startup. Logout, loss of either socket or timeout fails closed.
      const signal = source.signal!;
      const cancel = () => {
        cancelledRun = signal;
        request.confirm?.(false);
      };
      const ok = await new Promise<boolean>(resolve => {
        request.confirm = resolve;
        signal.addEventListener("abort", cancel, { once: true });
        if (signal.aborted || !send({ check: request.prompt.id, grant: request.prompt.grant })) resolve(false);
      });
      signal.removeEventListener("abort", cancel);
      if (startup(source, ctx, ok)) {
        run = randomUUID();
        const text = request.prompt.text;
        try { ctx.ui.notify(`Phone: ${text}`, "info"); }
        catch { /* A failed notification must not change the receipt. */ }
        releaseDesk();
        finish("started");
        return { message: { ...message, content: text, details: "accepted", display: true } };
      }
    }
    // Persist the omission on this branch as well, so later compactions
    // and sessions without Inky do not inherit a synthetic user prompt.
    discard();
    omit = pi.on("turn_end", ({ entries, context }, current) => {
      discard();
      if (!owner || current.signal !== owner || !uuid(ticket)) return;
      const target = context.contextEntries.findLast(({ sourceEntry: entry }) =>
        entry.type === "custom_message" && entry.customType === promptType && entry.details === ticket);
      if (target) return { entries: [...entries, { type: "context_edit", targetId: target.sourceEntry.id, replacement: null }] };
    });
    return { message: { ...message, content: cancelled, details: ticket } };
  });
  function reset() { run = randomUUID(); finish("rejected"); }
  pi.on("agent_end", (_, ctx) => {
    discard();
    if (cancelledRun && ctx.signal === cancelledRun && ctx.hasPendingMessages()) ctx.abort();
    reset();
  });
  function settled() {
    discard();
    cancelledRun = undefined;
    releaseDesk();
    reset();
  }
  pi.on("agent_settled", settled);
  pi.on("session_shutdown", () => { command = undefined; settling = undefined; settled(); });
  pi.on("session_tree", reset);
  pi.on("ui_prompt_start", () => { waiting = true; finish("rejected"); });
  pi.on("ui_prompt_end", () => { waiting = false; });
  pi.on("session_before_compact", () => { compacting = true; finish("rejected"); });
  pi.on("session_compact", () => { compacting = false; });
  pi.on("session_compact_failed", () => { compacting = false; });
  return {
    get run() { return run; }, execute,
    observe(ctx: ExtensionCommandContext) {
      command = ctx;
      trackRun();
    },
    bind(id?: string, approval?: Grant) {
      finish("uncertain");
      share = id;
      grant = approval;
      seen.clear();
    },
    reply(id: unknown, approval: unknown, ok: boolean) {
      if (!input || input.prompt.id !== id || input.prompt.grant !== approval) return;
      if (!ok) finish("uncertain");
      else input.confirm?.(true);
    },
  };
}
