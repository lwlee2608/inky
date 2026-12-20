import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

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

type Submission = { ticket: string; phase: "sent" | "input" | "starting" | "message" | "done"; signal?: AbortSignal };
// Pi can resume an old before_agent_start after reload. Share only the async
// identity carrier across instances, never grants, prompts or callbacks.
const key = Symbol.for("inky/submission/v1");
const runtime = globalThis as typeof globalThis & { [key]?: AsyncLocalStorage<Submission> };
const submission = runtime[key] ??= new AsyncLocalStorage<Submission>();
const prefix = "[inky-prompt:";
const cancelled = "[Remote prompt cancelled]";

// Adapted from Pi Remote: submit an opaque ticket, never phone text, to Pi's
// non-cancellable asynchronous input path. Release once at message_end only.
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
  async function execute(prompt: Prompt, ctx: ExtensionContext, deskReady: () => Promise<boolean>) {
    if (input || !valid(prompt, ctx) || !ctx.isIdle() || seen.has(prompt.id) || seen.size >= 4096) {
      send({ receipt: { id: prompt.id, status: "rejected" }, grant: prompt.grant });
      return;
    }
    seen.add(prompt.id);
    const source: Submission = { ticket: `${prefix}${randomUUID()}]`, phase: "sent" };
    input = { prompt, source, deadline: Date.now() + 10000, timer: setTimeout(() => finish("uncertain"), 10000).unref() };
    // Reserve first so a cancellation during admission cannot be lost. No
    // await between the last check and entering Pi's own prompt preflight.
    try {
      // The TUI clears the editor before async input hooks. Yield to any
      // desk activity before that gap without consuming or storing keystrokes.
      input.unwatch = ctx.ui.onTerminalInput(() => {
        if (input?.source === source) input.competing = true;
        return undefined;
      });
      const ready = await deskReady();
      if (input?.source !== source) return;
      if (!ready || !valid(prompt, ctx) || !ctx.isIdle() || Date.now() >= input.deadline) return finish("rejected");
      submission.run(source, () => pi.sendUserMessage(source.ticket));
    } catch { if (input?.source === source) finish("uncertain"); }
  }
  pi.on("input", (event, ctx) => {
    const source = submission.getStore();
    if (event.source === "extension" && source?.phase === "sent") {
      source.phase = "done";
      if (source === input?.source) {
        if (event.text === source.ticket && valid(input.prompt, ctx) && ctx.isIdle()) {
          source.phase = "input";
          return { action: "continue" };
        }
        finish("rejected");
      }
      return { action: "handled" };
    }
    if (event.source === "extension" && event.text.startsWith(prefix)) {
      if (event.text === input?.source.ticket) finish("rejected");
      return { action: "handled" };
    }
    // Pi queues the desk message *after* input handlers return. Invalidate
    // immediately, but let it reach the queue before unwinding confirmation.
    if (input?.confirm && event.streamingBehavior) input.competing = true;
    else finish("uncertain");
  });
  function startup(source: Submission, ctx: ExtensionContext, ok = true) {
    try {
      const live = source.signal && source.signal === ctx.signal && !source.signal.aborted;
      if (source === input?.source) {
        if (ok && live && Date.now() < input.deadline && valid(input.prompt, ctx)) return input;
        finish("rejected");
      }
      // Only our own startup can be aborted. Pre-existing input failed
      // admission; Pi restores racing queued text ahead of the current draft.
      if (live) ctx.abort();
    } catch { /* Reload invalidated the runner. Keep the ticket redacted. */ }
  }
  pi.on("agent_start", (_, ctx) => {
    const source = submission.getStore();
    if (source?.phase === "input") {
      source.phase = "starting";
      source.signal = ctx.signal;
      startup(source, ctx);
    } else {
      run = randomUUID();
      finish("uncertain");
    }
  });
  pi.on("message_start", ({ message }, ctx) => {
    const source = submission.getStore();
    if (message.role !== "user" || source?.phase !== "starting") return;
    source.phase = "message";
    const content = message.content;
    const text = typeof content === "string" ? content : content.length === 1 && content[0].type === "text" && content[0].text;
    message.content = startup(source, ctx, text === source.ticket) ? "[Remote prompt]" : cancelled;
  });
  pi.on("message_end", async ({ message }, ctx) => {
    const source = submission.getStore();
    if (message.role !== "user" || source?.phase !== "message") return;
    source.phase = "done";
    const request = startup(source, ctx, message.content === "[Remote prompt]");
    if (request) {
      // Require a fresh encrypted reply on the *same* phone connection after
      // Pi's async startup. Logout, loss of either socket or timeout fails closed.
      const ok = await new Promise<boolean>(resolve => {
        request.confirm = resolve;
        if (!send({ check: request.prompt.id, grant: request.prompt.grant })) resolve(false);
      });
      if (startup(source, ctx, ok)) {
        run = randomUUID();
        const text = request.prompt.text;
        try { ctx.ui.notify(`Phone: ${text}`, "info"); }
        catch { /* A failed notification must not change the receipt. */ }
        finish("started");
        return { message: { ...message, content: text } };
      }
    }
    return { message: { ...message, content: cancelled } };
  });
  function reset() { run = randomUUID(); finish("uncertain"); }
  pi.on("agent_end", reset);
  pi.on("agent_settled", reset);
  pi.on("session_tree", reset);
  pi.on("ui_prompt_start", () => { waiting = true; finish("rejected"); });
  pi.on("ui_prompt_end", () => { waiting = false; });
  pi.on("session_before_compact", () => { compacting = true; finish("rejected"); });
  pi.on("session_compact", () => { compacting = false; });
  pi.on("session_compact_failed", () => { compacting = false; });
  return {
    get run() { return run; }, execute,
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
