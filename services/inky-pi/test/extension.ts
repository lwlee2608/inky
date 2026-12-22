import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream, type AssistantMessage, type ToolCall } from "@earendil-works/pi-ai";
import { isDeepStrictEqual } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import { Type } from "typebox";
import { deskReady, registerInky } from "../src/index.ts";

export default function fixture(pi: ExtensionAPI) {
  pi.registerCommand("fixture-expire", {
    description: "Advance only this disposable terminal past its approval deadline",
    async handler(_, ctx) {
      const now = Date.now;
      Date.now = () => now() + 12 * 60 * 60 * 1000;
      try { await sleep(1000); } finally { Date.now = now; }
      ctx.ui.notify("Fixture clock restored");
    },
  });
  let delay = false, race = false;
  pi.registerCommand("fixture-race", {
    description: "Hold phone startup while a desk input handler runs",
    async handler(_, ctx) { race = true; ctx.ui.notify("Startup race ready"); },
  });
  pi.registerCommand("fixture-delay", {
    description: "Pause the next prompt before it starts",
    async handler(_, ctx) { delay = true; ctx.ui.notify("Fixture delay ready"); },
  });
  pi.on("before_agent_start", async (_, ctx) => {
    if (!delay) return;
    delay = false;
    ctx.ui.notify("Waiting before startup");
    await sleep(1500);
  });
  pi.registerCommand("fixture-branch", {
    description: "Return to the first reply",
    async handler(_, ctx) {
      const root = ctx.sessionManager.getBranch().find(e => e.type === "message" && e.message.role === "assistant");
      await ctx.navigateTree(root!.id, { summarize: false });
      ctx.ui.notify("Fixture branch ready");
    },
  });
  pi.registerTool({
    name: "local_check", label: "Local check", description: "Wait at the desk", parameters: Type.Object({ data: Type.String() }),
    async execute(_id, _args, signal, _update, ctx) {
      await ctx.ui.input("Private desk question", undefined, { signal });
      return { content: [{ type: "text", text: "Private tool output" }], details: undefined };
    },
  });
  let requests = 0, settled = 0;
  let release: (() => void) | undefined;
  pi.on("session_start", (_, ctx) => {
    ctx.ui.onTerminalInput(key => {
      if (key !== "~" || !release) return;
      release();
      return { consume: true };
    });
  });
  pi.on("agent_settled", ({ aborted }, ctx) => {
    ctx.ui.setStatus("models", `Settled ${++settled} · Model requests ${requests}${aborted ? " · Aborted" : ""}`);
    const prompts = ctx.sessionManager.buildSessionProjection().messages.filter(m => m.role === "custom" && m.customType === "inky-prompt");
    ctx.ui.setStatus("projection", prompts.length && prompts.every(m => m.role === "custom" && m.details === "accepted")
      ? "Only accepted prompts" : undefined);
  });
  const single = { question: "Which environment?", options: [{ label: "Sandbox" }, { label: "Staging" }] };
  const batch = [
    { question: "Which database?", header: "Storage", options: [
      { label: "SQLite", description: "Local only", preview: "Private preview <img src=x>" }, { label: "PostgreSQL" },
    ] },
    ...Array.from({ length: 6 }, (_, i) => ({ ...single, question: `Environment for worker ${i + 1}?` })),
    { question: "Which features?", multiSelect: true, options: [{ label: "Export" }, { label: "Search" }] },
  ];
  const expected = [
    { cancelled: false, globalNote: "Ship soon", answers: [
      { questionIndex: 1, selected: ["SQLite"], notes: "Local data" },
      ...Array.from({ length: 6 }, (_, i) => ({ questionIndex: i + 2, selected: ["Sandbox"] })),
      { questionIndex: 8, selected: ["Export", "Search"], custom: "Offline support", notes: "Prioritize search" },
    ] },
    { cancelled: false, answers: [{ questionIndex: 1, selected: ["Sandbox"] }] },
    { cancelled: true, answers: [] },
  ];
  pi.registerProvider("offline", {
    api: "offline", apiKey: "test-only",
    models: [{ id: "fixture", name: "Offline", baseUrl: "https://invalid.invalid", reasoning: false, input: ["text"],
      contextWindow: 128000, maxTokens: 1024, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    streamSimple(model, context, options) {
      requests++;
      const stream = createAssistantMessageEventStream();
      const message: AssistantMessage = {
        role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
        timestamp: Date.now(), stopReason: "pending", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      };
      queueMicrotask(async () => {
        const last = context.messages.at(-1);
        const prompt = last?.role === "user" ? JSON.stringify(last.content) : "";
        const check = prompt.includes("Check Alpha");
        const exact = last?.role === "user" && Array.isArray(last.content) && last.content.length === 1 &&
          last.content[0].type === "text" && last.content[0].text === "First phone prompt";
        const history = context.messages.filter(m => m.role === "user").map(m => JSON.stringify(m.content));
        const clean = history.some(text => text.includes("First phone prompt")) && !history.some(text => text.includes("[Remote prompt"));
        const demo = history.some(text => text.includes("Demo prompt"));
        const results = context.messages.filter(m => m.role === "toolResult" && m.toolName === "ask_user_question");
        const answered = last?.role === "toolResult" && last.toolName === "ask_user_question";
        const match = answered && last.content[0].type === "text" && isDeepStrictEqual(JSON.parse(last.content[0].text),
          demo ? expected[1] : expected[results.length - 1]);
        const questions = prompt.includes("Ask batch") ? batch : prompt.includes("Oversized form") ?
          [{ ...single, question: "Tall question: " + "x".repeat(11000) }] : prompt.includes("Ask environment") ||
          (!demo && match && results.length < 3) ? [single] : undefined;
        const hold = prompt.includes("Hold run") || (demo && match);
        const reply = answered ? !match ? ["Unexpected result"] : demo ? ["Sandbox selected", ", continuing"] : [`Result ${results.length} verified`]
          : prompt.includes("Prepare questions") ? ["x".repeat(7900)]
          : prompt.includes("Ask batch") ? [Array.from({ length: 40 }, (_, i) => `Before the questions, step ${i}.`).join("\n\n")]
          : prompt.includes("Hold run Markdown") ? ["m".repeat(3000) + "\n\nRead [this passage](https://invalid.invalid/link) before the formatting changes.\n\n" +
            "A later paragraph with an unfinished span. **" + "word ".repeat(24) + "end", "**"]
          : prompt.includes("Hold run rollover") ? [Array.from({ length: 450 }, (_, i) => `Paragraph ${i} of the streamed reply.`).join("\n\n"),
            Array.from({ length: 30 }, (_, i) => `\n\nParagraph ${450 + i} of the streamed reply.`).join("")]
          : hold ? ["Holding turn", " until released"]
          : prompt.includes("Change direction") && history.filter(text => text.includes("Change direction")).length === 1 ? ["New direction taken"]
          : prompt.includes("After Escape") ? [clean ? "Clean model history" : "Unexpected model history"]
          : exact ? ["Received exact phone text"] : check ? ["First fragment", " and second fragment"] : last?.role === "toolResult" ? ["Alpha complete"]
          : prompt.includes("Run the tests") ? ["**All 12 tests passed.**\n\nI checked the new `search` command:\n\n- Exact matches\n- Empty results\n- Case sensitivity\n\n```js\nconst hits = search(\"inky\");\nconsole.log(hits.length);\n```\n\nNo changes needed."]
          : prompt.includes("Nested quote") ? [">".repeat(80) + " Quoted <img src=x>"]
          : prompt.includes("Replace history") ? ["z".repeat(12000)]
          : prompt.includes("Roll past first reply") ? ["More text here.\n\n".repeat(514)]
          : prompt.includes("Long history") ? [Array.from({ length: 2000 }, (_, i) => `item${i}`).join(" ") +
            "\n\n```js\nconst line = '" + Array.from({ length: 100 }, (_, i) => `code${i}`).join("") + "';\n```\n\n" +
            '<img src="https://invalid.invalid/html">\n\n![image](https://invalid.invalid/markdown) [link](javascript:alert)\n\nHistory ends'] : ["Done"];
        stream.push({ type: "start", partial: message });
        const thinking = { type: "thinking" as const, thinking: "Private thinking" };
        message.content.push(thinking);
        stream.push({ type: "thinking_start", contentIndex: 0, partial: message });
        if (prompt.includes("Hold thinking")) {
          await new Promise<void>(resolve => { release = resolve; });
          release = undefined;
        }
        stream.push({ type: "thinking_end", contentIndex: 0, content: thinking.thinking, partial: message });
        const text = { type: "text" as const, text: "" };
        message.content.push(text);
        stream.push({ type: "text_start", contentIndex: 1, partial: message });
        for (const delta of reply) {
          if (text.text || prompt.includes("Desk activity")) {
            try {
              if (hold) {
                const gate = Promise.withResolvers<void>();
                release = gate.resolve;
                options?.signal?.addEventListener("abort", release, { once: true });
                if (!options?.signal?.aborted) await gate.promise;
                options?.signal?.removeEventListener("abort", release);
                release = undefined;
                options?.signal?.throwIfAborted();
              } else await sleep(check ? 4000 : 2000, undefined, { signal: options?.signal });
            }
            catch {
              message.stopReason = "aborted";
              message.errorMessage = "Operation aborted";
              stream.push({ type: "error", reason: "aborted", error: message });
              stream.end();
              return;
            }
          }
          text.text += delta;
          stream.push({ type: "text_delta", contentIndex: 1, delta, partial: message });
        }
        stream.push({ type: "text_end", contentIndex: 1, content: text.text, partial: message });
        if (check || questions) {
          const toolCall: ToolCall = questions ? { type: "toolCall", id: `ask-${requests}`, name: "ask_user_question", arguments: { questions } }
            : { type: "toolCall", id: "check", name: "local_check", arguments: { data: "Private arguments" } };
          message.content.push(toolCall);
          stream.push({ type: "toolcall_start", contentIndex: 2, partial: message });
          stream.push({ type: "toolcall_end", contentIndex: 2, toolCall, partial: message });
        }
        message.stopReason = check || questions ? "toolUse" : "stop";
        stream.push({ type: "done", reason: message.stopReason, message });
        stream.end();
      });
      return stream;
    },
  });
  let navigations = 0;
  pi.on("session_before_tree", () => { navigations++; });
  pi.registerCommand("fixture-admission", {
    description: "Check that the preflight guard does not navigate or edit Pi",
    async handler(_, ctx) {
      const state = () => JSON.stringify([navigations, ctx.sessionManager.getLeafId(), ctx.sessionManager.getEntries(), ctx.ui.getEditorText()]);
      const before = state();
      if (await deskReady(ctx) && before === state()) ctx.ui.notify("Admission left Pi unchanged");
    },
  });
  let testEscape = false, defer = false, settlementProbe = false;
  let checkCleanup = false, cleanupDone = false;
  // Register before Inky: an earlier input handler can be awaiting work
  // while the terminal is apparently idle and the core editor is empty.
  pi.on("input", async (event, ctx) => {
    if (event.text === "After Escape") ctx.ui.notify("Input after Escape");
    if (event.text === "During Stop" && event.streamingBehavior) ctx.ui.notify("Desk submission during Stop");
    if (event.text === "Combined desk submission") {
      checkCleanup = true;
      ctx.ui.setStatus("combined", "Combined input started");
    }
    if (event.source !== "interactive" || !["Prepare at desk", "Desk during confirmation"].includes(event.text)) return;
    await pause(ctx, event.text === "Prepare at desk" ? "Preparing desk input" : "Desk preflight during confirmation");
  });
  // The driver releases each hook only after it observes the required state.
  async function pause(ctx: ExtensionContext, phase: string, key = "~") {
    await new Promise<void>(resolve => {
      const off = ctx.ui.onTerminalInput(data => {
        if (data !== key) return;
        off();
        resolve();
        if (key !== "\x1b") return { consume: true };
      });
      ctx.ui.notify(phase);
    });
  }
  pi.registerCommand("fixture-cleanup", {
    description: "Wait for the test driver after the last settlement handler",
    async handler(_, ctx) {
      await pause(ctx, "Deferred cleanup");
      cleanupDone = true;
    },
  });
  pi.on("before_agent_start", async (event, ctx) => {
    if (!settlementProbe) return;
    settlementProbe = false;
    ctx.ui.notify(event.messageType === "custom" ? "Unexpected deferred trigger" : "Preparing regular desk run");
    await sleep(900);
  });
  pi.registerCommand("fixture-defer", {
    description: "Let the phone submit inside settlement",
    async handler(_, ctx) { defer = true; ctx.ui.notify("Settlement test ready"); },
  });
  pi.registerCommand("fixture-escape", {
    description: "Hold cancellation cleanup so late input arrives before settlement",
    async handler(_, ctx) { testEscape = true; ctx.ui.notify("Escape test ready"); },
  });
  registerInky(pi, new URL("./helper.mjs", import.meta.url));
  pi.on("session_before_compact", async (_, ctx) => {
    await pause(ctx, "Holding compaction");
    return { cancel: true };
  });
  pi.on("agent_settled", async (_, ctx) => {
    if (checkCleanup) {
      checkCleanup = false;
      pi.sendUserMessage("/fixture-cleanup", { expandPromptTemplates: true });
      await pause(ctx, "Later settlement hook");
    }
    if (!defer) return;
    defer = false;
    await pause(ctx, "Holding settlement");
    settlementProbe = true;
    ctx.ui.notify("Leaving settlement");
  });
  pi.on("message_end", async ({ message }, ctx) => {
    if (message.role === "assistant" && message.stopReason === "aborted" && message.content.some(block => block.type === "text" && block.text === "Holding turn")) {
      await pause(ctx, "Holding Stop cleanup");
    }
    if (!testEscape || message.role !== "custom" || message.customType !== "inky-prompt" || !ctx.signal?.aborted) return;
    testEscape = false;
    if (checkCleanup) await pause(ctx, "Combined cancellation", "\x1b");
    else await pause(ctx, "Finishing cancelled startup");
  });
  // These handlers run *after* Inky. Phone messages must skip the first
  // hook and reserve their run before entering the slow startup hook.
  pi.on("input", async (event, ctx) => {
    if (event.text === "Preparing desk steer") await pause(ctx, "Preparing after Inky", "^");
    if (race && event.source === "extension") {
      ctx.ui.notify("Unexpected phone input hook");
      await sleep(800);
    }
    if (event.source === "interactive" && ["Keep desk submission", "Combined desk submission", "During Stop"].includes(event.text)) {
      ctx.ui.setStatus("combined", undefined);
      const ready = event.text !== "Combined desk submission" || cleanupDone;
      ctx.ui.notify(ready && ctx.isIdle() && event.streamingBehavior ? `Resumed safely: ${event.text}` : "Desk resumed too soon");
      await sleep(500);
    }
    if (event.source === "interactive" && event.text === "Handle locally") {
      ctx.ui.notify("Desk input handled without run");
      return { action: "handled" };
    }
  });
  pi.on("before_agent_start", async (event, ctx) => {
    if (!race || event.messageType !== "custom" || event.message.customType !== "inky-prompt") return;
    await pause(ctx, "Holding Inky startup");
    race = false;
  });
  pi.on("session_start", (_, ctx) => ctx.ui.setStatus("fixture", "Fixture ready"));
}
