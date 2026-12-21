/// <reference lib="es2024.promise" />
import { randomUUID } from "node:crypto";
import type { questions } from "./questions.ts";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";

export const commandLifetime = 25000;
export const controlLifetime = 12 * 60 * 60 * 1000;
export type Phone = { phone: string; invitation: string };
export type Grant = Phone & { id: string; until: number };
export type Command = { id: string; share: string; grant: string; run: string; issued: number } &
  ({ action?: "prompt" | "steer"; text: string } | { action: "stop"; text?: never } |
    { action: "answer"; questionnaire: string; response: unknown; text?: never });
export type Receipt = { id: string; action?: Command["action"]; questionnaire?: string; status: "answered" | "started" | "steered" | "stopped" | "rejected" | "uncertain" };
export const uuid = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(s);
export function validCommand(p: Command, share: string, run: string, grant: Grant) {
  const now = Date.now();
  if (!uuid(p.id) || p.share !== share || p.grant !== grant.id || p.run !== run || !(now < grant.until) ||
      !Number.isSafeInteger(p.issued) || p.issued > now || now - p.issued >= commandLifetime) return false;
  if (p.action === "answer") return p.text === undefined && uuid(p.questionnaire) && !!p.response &&
    typeof p.response === "object" && Buffer.byteLength(JSON.stringify(p.response)) <= 1000;
  if (p.action === "stop") return p.text === undefined;
  return (p.action === undefined || p.action === "prompt" || p.action === "steer") &&
    typeof p.text === "string" && !!p.text.trim() && !/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(p.text) &&
    Buffer.byteLength(JSON.stringify(p.text)) <= 1000;
}

export const promptType = "inky-prompt", steerType = "inky-steer";
const next = { sent: "prepared", prepared: "starting", starting: "message", message: "done" } as const;
type Submission = { ticket: string; phase: keyof typeof next | "done"; signal?: AbortSignal };
function advance(source: Submission | undefined, phase: keyof typeof next) {
  if (source?.phase !== phase) return;
  source.phase = next[phase];
  return source;
}
const cancelled = "[Remote prompt cancelled]";

// Adapted from Pi Remote: start with an opaque ticket. Release the phone
// text once, after live confirmation at message_end.
export function control(pi: ExtensionAPI, send: (frame: object) => boolean, ask?: () => ReturnType<typeof questions> | undefined) {
  let share: string | undefined, grant: Grant | undefined;
  let run = randomUUID();
  let waiting = false, compacting = false;
  let signal: AbortSignal | undefined;
  let deskInput = false;
  type Pending = { command: Command; source?: Submission; timer: NodeJS.Timeout; deadline: number;
    dequeue?: () => void; unwatch?: () => void; competing?: boolean; stopping?: boolean; confirm?: (ok: boolean) => void };
  let input: Pending | undefined;
  const seen = new Set<string>();
  function finish(status: Receipt["status"]) {
    if (!input) return;
    const { command, timer, confirm, unwatch, dequeue, stopping } = input;
    input = undefined;
    dequeue?.();
    unwatch?.();
    clearTimeout(timer);
    confirm?.(false);
    if (stopping && status !== "stopped") status = "uncertain";
    send({ receipt: { id: command.id, status }, grant: command.grant });
  }
  function safe(ctx: ExtensionContext) {
    return !waiting && !compacting && !ctx.hasPendingMessages() && ctx.ui.getEditorText() === "";
  }
  function valid(request: Command, ctx: ExtensionContext) {
    if (request.action === "stop" && deskInput) return false;
    if (input?.competing || !share || !grant || !validCommand(request, share, run, grant)) return false;
    // Answer the waiting tool in place. Never submit editor or queued text.
    if (request.action === "answer") return waiting && !compacting && !!signal && !signal.aborted &&
      signal === ctx.signal && !ctx.isIdle() && ask?.()?.view?.id === request.questionnaire;
    return safe(ctx);
  }
  function active(ctx: ExtensionContext) {
    return !!signal && !signal.aborted && signal === ctx.signal && !ctx.isIdle() && !cycle?.startup && !compacting && !waiting;
  }
  async function confirm(request: Pending, owner: AbortSignal | undefined) {
    if (!owner) return false;
    // A steer may wait for the turn, but never hold the boundary longer
    // than a prompt's delivery window.
    if (request.command.action === "steer") {
      request.deadline = Math.min(request.deadline, Date.now() + 10000);
      clearTimeout(request.timer);
      request.timer = setTimeout(() => finish("rejected"), request.deadline - Date.now()).unref();
    }
    const { promise, resolve } = Promise.withResolvers<boolean>();
    request.confirm = resolve;
    const cancel = () => {
      if (request.source) cancelledRun = owner;
      resolve(false);
    };
    owner.addEventListener("abort", cancel, { once: true });
    if (owner.aborted || !send({ check: request.command.id, grant: request.command.grant })) resolve(false);
    const ok = await promise;
    owner.removeEventListener("abort", cancel);
    return ok;
  }
  // Pi 1.10.0 clears busy before settlement hooks. Register the idle wait
  // while busy to cover those hooks, deferred work and failed preparation.
  let command: ExtensionCommandContext | undefined;
  type Cycle = { idle: Promise<void>; release: () => void; startup?: Submission; stopping?: boolean };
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
    const { promise: idle, resolve: release } = Promise.withResolvers<void>();
    const current = cycle = { idle, release, startup };
    void done.then(() => complete(current));
  }
  function available(ctx: ExtensionCommandContext) { return ctx.isIdle() && !cycle; }
  // Like Pi Remote, hold a steer outside Pi's queue until the turn ends.
  // Pi 1.10 can append the user-role message and request the next turn
  // together, so a cancelled steer never leaves a ticket in the session.
  function steer(request: Pending, text: string) {
    request.dequeue = pi.on("turn_end", async (event, ctx) => {
      if (input !== request) return;
      if (event.outcome !== "completed" || event.context.pendingMessages.length || !ready(request, ctx) ||
          !await confirm(request, signal) || !ready(request, ctx)) {
        if (input === request) finish("rejected");
        return;
      }
      finish("steered");
      return { entries: [...event.entries, { type: "custom_message", customType: steerType,
        content: text, display: true, details: "accepted" }], continue: true };
    });
  }
  function ready(request: Pending, ctx: ExtensionContext) {
    return input === request && Date.now() < request.deadline && active(ctx) && valid(request.command, ctx);
  }
  async function stop(request: Pending, ctx: ExtensionContext) {
    if (!await confirm(request, signal) || !ready(request, ctx) || !cycle) {
      if (input === request) finish("rejected");
      return;
    }
    // Abort restores queued text but skips new submissions during cleanup.
    // Protect desk input until idle, even if the phone receipt expires.
    cycle.stopping = request.stopping = true;
    try {
      ctx.abort();
      if (!signal?.aborted) finish("uncertain");
    } catch { finish("uncertain"); }
  }
  async function execute(prompt: Command, ctx: ExtensionCommandContext, deskReady: () => Promise<boolean>) {
    const running = prompt.action === "steer" || prompt.action === "stop";
    if (input || (prompt.action !== "answer" && !(running ? active(ctx) : available(ctx))) ||
        !valid(prompt, ctx) || seen.has(prompt.id) || seen.size >= 4096) {
      send({ receipt: { id: prompt.id, status: "rejected" }, grant: prompt.grant });
      return;
    }
    seen.add(prompt.id);
    const deadline = prompt.action === "steer" ? prompt.issued + commandLifetime : Date.now() + 10000;
    input = { command: prompt, deadline, timer: setTimeout(() => finish("rejected"), deadline - Date.now()).unref() };
    if (prompt.action === "answer") {
      const request = input;
      const ok = await confirm(request, signal);
      if (input !== request) return;
      const accepted = ok && Date.now() < deadline && valid(prompt, ctx) && ask?.()?.respond(prompt.questionnaire, prompt.response);
      return finish(accepted ? "answered" : "rejected");
    }
    if (prompt.action === "steer") return steer(input, prompt.text);
    if (prompt.action === "stop") return stop(input, ctx);
    const source: Submission = { ticket: randomUUID(), phase: "sent" };
    input.source = source;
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
      // triggerTurn normally claims the idle run before input hooks can race it.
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
    if (event.source !== "interactive" || !event.streamingBehavior) return;
    // Later input hooks can still be preparing text after the editor clears.
    // Pi gives no completion signal, so refuse Stop for the rest of this run.
    deskInput = true;
    if (cycle?.stopping) return cycle.idle;
    if (!cycle?.startup) return;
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
        if (ok && live && Date.now() < input.deadline && valid(input.command, ctx)) return input;
        finish("rejected");
      }
      // Limit abort to the same startup. Pi can restore queued text into the editor.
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
    if (source?.ticket !== event.message.details || !advance(source, "sent")) ctx.abort();
  });
  pi.on("agent_start", (_, ctx) => {
    trackRun();
    // Deferred actions can start a new run before the old idle wait resolves.
    if (cycle) cycle.stopping = false;
    signal = ctx.signal;
    const source = advance(cycle?.startup, "prepared");
    if (source) {
      source.signal = ctx.signal;
      startup(source, ctx);
    } else {
      run = randomUUID();
      finish("rejected");
    }
  });
  pi.on("message_start", ({ message }, ctx) => {
    if (message.role !== "custom" || message.customType !== promptType) return;
    const source = advance(cycle?.startup, "starting");
    if (!source) {
      // A reload between preparation and agent_start left an orphan ticket.
      if (uuid(message.details) && !ctx.signal?.aborted) ctx.abort();
      message.content = cancelled;
      return;
    }
    if (!startup(source, ctx, message.details === source.ticket)) message.content = cancelled;
  });
  pi.on("message_end", async ({ message }, ctx) => {
    if (message.role !== "custom" || message.customType !== promptType) return;
    const source = advance(cycle?.startup, "message");
    const ticket = source?.ticket ?? message.details;
    const owner = ctx.signal;
    const request = source && startup(source, ctx, message.details === ticket && message.content === "[Remote prompt]");
    if (request && owner && source && request.command.text !== undefined) {
      // Reconfirm on the original phone connection after Pi's async startup.
      const ok = await confirm(request, owner);
      if (startup(source, ctx, ok)) {
        run = randomUUID();
        const text = request.command.text;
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
  function reset() { signal = undefined; run = randomUUID(); finish("rejected"); }
  pi.on("agent_end", (_, ctx) => {
    discard();
    if (cancelledRun && ctx.signal === cancelledRun && ctx.hasPendingMessages()) ctx.abort();
    if (input?.stopping) signal = undefined;
    else reset();
  });
  pi.on("agent_settled", ({ aborted }) => {
    // Desk input can precede agent_start and span low-level retries.
    deskInput = false;
    if (input?.stopping) finish(aborted ? "stopped" : "uncertain");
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
  pi.on("ui_prompt_end", () => {
    waiting = false;
    if (input?.command.action === "answer") finish("rejected");
  });
  pi.on("session_before_compact", () => { compacting = true; finish("rejected"); });
  pi.on("session_compact", () => { compacting = false; });
  pi.on("session_compact_failed", () => { compacting = false; });
  return {
    get run() { return run; }, active, available, execute,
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
      if (!input || input.command.id !== id || input.command.grant !== approval) return;
      if (!ok) finish("uncertain");
      else input.confirm?.(true);
    },
  };
}
