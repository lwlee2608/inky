import { randomUUID } from "node:crypto";
import { parseSkillBlock, type ExtensionAPI, type ExtensionContext, type MessageUpdateEvent } from "@earendil-works/pi-coding-agent";
import { promptType, steerType } from "./control.ts";
import type { Questionnaire } from "./questions.ts";

export interface Conversation {
  questionnaire?: Questionnaire;
  messages: { id: string; role: "user" | "assistant"; text: string }[];
  tools: { name: string; status: "Running" | "Done" | "Failed" | "Unfinished" }[];
  waiting: boolean;
  activity?: "Thinking" | "Compacting";
  truncated: boolean;
}

type Message = MessageUpdateEvent["message"];
const historyLimit = 256;
type Tool = Conversation["tools"][number];
type LiveTool = { id: string; nested: boolean; before: string | null; tool: Tool };
type PendingResult = { record: WeakRef<object>; execution: LiveTool };

// Restoring a queue joins expanded skills, plain prompts and the editor draft.
// Scan before truncation and hide the whole message if boundaries are unclear.
function redactSkills(text: string) {
  const hidden = "[Skill invocation]";
  let start: number | undefined, cursor = 0, result = "";
  for (const match of text.matchAll(/<\/?skill(?=[\s/>]|$)/g)) {
    if (match[0] === "<skill") {
      if (start !== undefined) return hidden;
      start = match.index;
      continue;
    }
    if (start === undefined || !text.startsWith("</skill>", match.index)) return hidden;
    const end = match.index + "</skill>".length;
    const skill = parseSkillBlock(text.slice(start, end));
    if (!skill || skill.userMessage) return hidden;
    result += text.slice(cursor, start) + `/skill:${skill.name}`;
    cursor = end;
    if (text.startsWith("\n\n", cursor)) { result += " "; cursor += 2; }
    start = undefined;
  }
  return start === undefined ? result + text.slice(cursor) : hidden;
}

// Walk back from the leaf, never through sibling branches. Budget escaped UTF-8,
// not characters: even one pasted message can exceed the entire relay frame.
function recent(ctx: ExtensionContext, live: LiveTool[], pending: PendingResult[], remaining: number,
  messageId: (source: object) => string, partial?: { id: string; message: Message }) {
  const messages: Conversation["messages"] = [];
  const tools = live.map(item => item.tool);
  // A call ID can recur. Match each execution once, only against results
  // appended after it started. A parent can persist before its child ends.
  let overlap = live.filter(execution => !pending.some(item => item.execution === execution));
  function persisted(id: string, nested: boolean, name: string, status: Tool["status"]) {
    if (typeof name !== "string") return;
    const label = name.slice(0, 40);
    const match = overlap.findIndex(item => item.id === id && item.nested === nested && item.tool.name === label &&
      (item.tool.status !== "Running" || status === "Unfinished"));
    if (match >= 0) overlap.splice(match, 1);
    else tools.push({ name: label, status });
  }
  let scan = 512 * 1024;
  let truncated = false;
  function add(message: Message, id: string) {
    const { role } = message;
    // Raw legacy entries can lack content before Pi normalizes the transcript.
    if ((role !== "user" && role !== "assistant") || message.content == null) return;
    let text = "";
    if (role === "user") {
      const content = message.content;
      // Never show a suffix if we can't check all skill boundaries first.
      if (typeof content === "string") text = content;
      else {
        if (content.length > 256) { truncated = true; return; }
        for (const block of content) {
          if (block.type === "text") text += block.text;
          if (text.length > scan) break;
        }
      }
      if (text.length > scan) { truncated = true; return; }
      scan -= text.length;
      text = redactSkills(text);
    } else {
      const content = message.content;
      for (let i = content.length - 1; i >= 0 && i >= content.length - 256; i--) {
        const block = content[i];
        if (block.type !== "text") continue;
        text = block.text.slice(-remaining - 1) + (text ? "\n" + text : "");
        if (text.length > remaining) break;
      }
      if (content.length > 256) truncated = true;
    }
    if (!text) return;
    const size = (length: number) => Buffer.byteLength(JSON.stringify({ id, role, text: text.slice(text.length - length) })) + 1;
    let length = Math.min(remaining, text.length);
    if (size(length) > remaining) {
      let low = 0, high = length;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (size(mid) <= remaining) low = mid;
        else high = mid - 1;
      }
      length = low;
    }
    if (length < text.length) truncated = true;
    if (length > 0) {
      remaining -= size(length);
      messages.push({ id, role, text: text.slice(-length).replace(/^[\uDC00-\uDFFF]/, "�") });
    } else remaining = 0;
  }
  if (partial) add(partial.message, partial.id);
  const session = ctx.sessionManager;
  let entry = session.getLeafEntry();
  for (let i = 0; entry && i < historyLimit; i++) {
    const { id } = entry;
    if (overlap.length) overlap = overlap.filter(item => item.before !== id);
    if (entry.type === "custom_message" && (entry.customType === promptType || entry.customType === steerType) && entry.details === "accepted" &&
        entry.display && typeof entry.content === "string") {
      if (remaining > 40 && messages.length < 24) add({ role: "user", content: entry.content, timestamp: 0 }, messageId(entry));
      else truncated = true;
    } else if (entry.type === "message") {
      const { message } = entry;
      if (message.role === "toolResult" && tools.length < 8) {
        persisted(message.toolCallId, false, message.toolName, message.isError ? "Failed" : "Done");
        const calls = message.nestedCalls?.calls ?? [];
        for (let j = calls.length - 1; j >= 0 && j >= calls.length - 256 && tools.length < 8; j--) {
          const call = calls[j];
          const execution = call.status === "unfinished" && pending.find(item => item.record.deref() === call)?.execution;
          if (!execution) {
            persisted(call.id, true, call.name, call.status === "ok" ? "Done" : call.status === "error" ? "Failed" : "Unfinished");
          } else if (!live.includes(execution)) {
            // The same execution may already be visible as a live row.
            const { name, status } = execution.tool;
            tools.push({ name, status: status === "Running" ? "Unfinished" : status });
          }
        }
      } else if (message.role === "user" || message.role === "assistant") {
        if (remaining > 40 && messages.length < 24) add(message, messageId(message));
        else {
          truncated = true;
          if (tools.length === 8) break;
        }
      }
    }
    entry = entry.parentId ? session.getEntry(entry.parentId) : undefined;
  }
  return { messages: messages.reverse(), tools: tools.reverse(), truncated: truncated || !!entry };
}

export function conversation(pi: ExtensionAPI, changed: () => void) {
  // Keep session and provider identifiers private. Weak keys don't retain history.
  const ids = new WeakMap<object, string>();
  function messageId(source: object) {
    const id = ids.get(source);
    if (id) return id;
    const next = randomUUID();
    ids.set(source, next);
    return next;
  }
  let partial: { id: string; message: Message } | undefined;
  let waiting = false, thinking = false, compacting = false;
  let tools: LiveTool[] = [];
  // Children can outlive settlement or the eight visible rows. Keep bounded
  // start markers (not arguments or results) until completion or a branch switch.
  const children: LiveTool[] = [];
  // Pi freezes nested statuses at message_start and appends those records
  // unchanged. Bind before persistence, even if nobody is watching yet.
  const pendingResults: PendingResult[] = [];
  pi.on("message_start", ({ message }) => {
    partial = undefined;
    if (message.role !== "toolResult") return;
    for (const call of message.nestedCalls?.calls ?? []) {
      if (call.status !== "unfinished") continue;
      const execution = children.findLast(child => child.id === call.id && child.tool.name === call.name.slice(0, 40));
      if (!execution) continue;
      pendingResults.push({ record: new WeakRef(call), execution });
      if (pendingResults.length > 8) pendingResults.shift();
    }
  });
  // Thinking can stream many deltas. Only a change of state needs a flush.
  function think(next: boolean) {
    if (thinking === next) return;
    thinking = next;
    changed();
  }
  function clear() {
    tools = [];
    thinking = false;
    partial = undefined;
    changed();
  }
  function tool(event: { toolCallId: string; toolName: string; parentToolCallId?: string }, status: Tool["status"], ctx: ExtensionContext) {
    const id = event.toolCallId, nested = event.parentToolCallId !== undefined;
    const name = event.toolName.slice(0, 40);
    let item = { id, nested, before: ctx.sessionManager.getLeafId(), tool: { name, status } };
    if (status === "Running") {
      if (nested) {
        children.push(item);
        if (children.length > 256) children.shift();
      }
    } else {
      const pending = nested ? children : tools;
      const running = pending.findIndex(call => call.id === id && call.nested === nested &&
        call.tool.name === name && call.tool.status === "Running");
      if (nested && running < 0) return;
      if (running >= 0) {
        const [start] = pending.splice(running, 1);
        item = start;
        item.tool = { name, status };
        if (nested) tools = tools.filter(call => call !== start);
      }
    }
    tools.unshift(item);
    if (tools.length > 8) tools.pop();
    changed();
  }
  pi.on("agent_start", clear);
  pi.on("session_tree", () => { children.length = 0; pendingResults.length = 0; clear(); });
  pi.on("agent_settled", () => {
    partial = undefined;
    thinking = false;
    tools = tools.filter(item => item.tool.status !== "Running");
    changed();
  });
  pi.on("message_update", ({ message, assistantMessageEvent: event }) => {
    if (message.role !== "assistant") return;
    think(event.type === "thinking_start" || event.type === "thinking_delta");
    if (event.type !== "text_delta" && event.type !== "text_end") return;
    partial = { id: partial && !ids.has(partial.message) ? partial.id : randomUUID(), message };
    changed();
  });
  pi.on("message_end", ({ message }) => {
    if (message.role === "assistant") {
      think(false);
      if (!partial && !message.content?.some(block => block.type === "text")) return;
      // Later hooks may delay persistence. Keep the final object visible once,
      // even if a snapshot runs before Pi appends that same object to history.
      if (partial) {
        ids.set(message, partial.id);
        partial.message = message;
      }
    } else if (message.role !== "user" && !(message.role === "custom" && message.customType === promptType)) return;
    // Pi persists the finalized message after this hook; read it on the next flush.
    changed();
  });
  pi.on("tool_execution_start", (event, ctx) => tool(event, "Running", ctx));
  pi.on("tool_execution_end", (event, ctx) => tool(event, event.isError ? "Failed" : "Done", ctx));
  pi.on("ui_prompt_start", () => { waiting = true; changed(); });
  pi.on("ui_prompt_end", () => { waiting = false; changed(); });
  pi.on("session_before_compact", () => { compacting = true; changed(); });
  pi.on("session_compact", () => { compacting = false; changed(); });
  pi.on("session_compact_failed", () => { compacting = false; changed(); });
  pi.on("session_info_changed", changed);
  return (ctx: ExtensionContext, questionnaire?: Questionnaire): Conversation => {
    // Once saved, read the reply in branch order: a steer may already follow it.
    if (partial && ids.has(partial.message)) {
      const session = ctx.sessionManager;
      let entry = session.getLeafEntry();
      for (let i = 0; entry && i < historyLimit; i++) {
        if (entry.type === "message" && entry.message === partial.message) {
          partial = undefined;
          break;
        }
        entry = entry.parentId ? session.getEntry(entry.parentId) : undefined;
      }
    }
    // Reserve space for the entire live form, including previews, before chat.
    const form = waiting && questionnaire ? { questionnaire } : undefined;
    const remaining = 10300 - (form ? Buffer.byteLength(JSON.stringify(form)) : 0);
    const activity = compacting ? "Compacting" : thinking ? "Thinking" : undefined;
    return { ...recent(ctx, tools, pendingResults, remaining, messageId, partial), waiting, ...(activity && { activity }), ...form };
  };
}
