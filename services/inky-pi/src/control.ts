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
type Submission = { ticket: string; phase: "sent" | "prepared" | "starting" | "message" | "done"; signal?: AbortSignal };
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
  // Pi 1.10.0: _startRun claims the session before _prepareRun awaits.
  // _emitAgentSettled clears the busy flag BEFORE the first handler. Only a
  // wait registered while busy covers later handlers, deferred actions and
  // preparation failure (which emits no agent events). Both gates use it.
  let command: ExtensionCommandContext | undefined;
  type Cycle = { idle: Promise<void>; release: () => void; startup?: Submission };
  let cycle: Cycle | undefined;
  function complete(current: Cycle) {
    if (cycle !== current) return;
    cycle = undefined;
    current.release();
    if (current.startup && input?.source === current.startup) finish("rejected");
  }
  function trackRun(ctx = command, startup?: Submission) {
    if (cycle || !ctx || ctx.isIdle()) return;
    const done = ctx.waitForIdle();
    let release!: () => void;
    const idle = new Promise<void>(resolve => { release = resolve; });
    const current = { idle, release, startup };
    cycle = current;
    void done.then(() => complete(current));
  }
  function available(ctx: ExtensionCommandContext) { return ctx.isIdle() && !cycle; }
  async function execute(prompt: Prompt, ctx: ExtensionCommandContext, deskReady: () => Promise<boolean>) {
    if (!available(ctx) || input || !valid(prompt, ctx) || seen.has(prompt.id) || seen.size >= 4096) {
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
      if (!ready || !available(ctx) || !valid(prompt, ctx) || Date.now() >= input.deadline) return finish("rejected");
      // Unlike sendUserMessage, triggerTurn claims the idle run synchronously
      // before any hooks. A later desk submission always has a queue mode.
      pi.sendMessage({
        customType: promptType, display: false, content: "[Remote prompt]", details: source.ticket,
      }, { triggerTurn: true });
      trackRun(ctx, source);
      if (!cycle && input?.source === source) finish("rejected");
    } catch {
      if (input?.source === source) finish("rejected");
    }
  }
  let cancelledRun: AbortSignal | undefined;
  let omit: (() => void) | undefined;
  pi.on("input", event => {
    if (input) input.competing = true;
    // Hold the original submission before later input hooks can yield into
    // the cancelled run. Never wait on extension input from Pi's own hooks.
    if (event.source !== "interactive" || !event.streamingBehavior || !cycle?.startup) return;
    const { idle } = cycle;
    finish("rejected"); // unblock confirmation before waiting for settlement
    return idle;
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
    // The first before_agent_start hook can run synchronously inside
    // sendMessage. Bind the exact ticket, then the actual agent signal.
    const source = cycle?.startup ?? input?.source;
    if (source?.phase !== "sent" || source.ticket !== event.message.details) return ctx.abort();
    source.phase = "prepared";
  });
  pi.on("agent_start", (_, ctx) => {
    trackRun();
    const source = cycle?.startup;
    if (source?.phase === "prepared") {
      source.phase = "starting";
      source.signal = ctx.signal;
      startup(source, ctx);
    } else {
      run = randomUUID();
      finish("rejected");
    }
  });
  pi.on("message_start", ({ message }, ctx) => {
    if (message.role !== "custom" || message.customType !== promptType) return;
    const source = cycle?.startup;
    if (source?.phase !== "starting") {
      // A reload between preparation and agent_start left an orphan ticket.
      if (uuid(message.details) && !ctx.signal?.aborted) ctx.abort();
      message.content = cancelled;
      return;
    }
    source.phase = "message";
    if (!startup(source, ctx, message.details === source.ticket)) message.content = cancelled;
  });
  pi.on("message_end", async ({ message }, ctx) => {
    if (message.role !== "custom" || message.customType !== promptType) return;
    const source = cycle?.startup;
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
        if (cycle) cycle.startup = undefined; // normal Pi queue rules from here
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
  pi.on("agent_settled", () => {
    discard();
    cancelledRun = undefined;
    reset();
  });
  pi.on("session_shutdown", () => {
    command = undefined;
    if (cycle) complete(cycle);
    discard();
    cancelledRun = undefined;
    reset();
  });
  pi.on("session_tree", reset);
  pi.on("ui_prompt_start", () => { waiting = true; finish("rejected"); });
  pi.on("ui_prompt_end", () => { waiting = false; });
  pi.on("session_before_compact", () => { compacting = true; finish("rejected"); });
  pi.on("session_compact", () => { compacting = false; });
  pi.on("session_compact_failed", () => { compacting = false; });
  return {
    get run() { return run; }, available, execute,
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
