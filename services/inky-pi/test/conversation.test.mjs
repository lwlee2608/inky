import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { conversation } from "../src/conversation.ts";

function fixture() {
  const entries = new Map();
  let leaf = null;
  const events = new EventEmitter();
  const ctx = { sessionManager: {
    getLeafId: () => leaf,
    getLeafEntry: () => leaf && entries.get(leaf),
    getEntry: id => entries.get(id),
  } };
  let changes = 0;
  const snapshot = conversation(events, () => { changes++; });
  return {
    get changes() { return changes; },
    add(message, parentId = leaf) {
      const id = String(entries.size);
      entries.set(id, { id, type: "message", message, parentId });
      leaf = id;
      return id;
    },
    custom(content, details = "accepted", customType = "inky-prompt", display = true) {
      const id = String(entries.size);
      entries.set(id, { id, type: "custom_message", customType, details, content, display, parentId: leaf });
      leaf = id;
    },
    emit: (name, event = {}) => events.emit(name, event, ctx),
    read: form => snapshot(ctx, form),
  };
}

test("active path and streamed text exclude non-chat content and keep distinct identical messages", () => {
  const f = fixture();
  const text = { type: "text", text: "same", textSignature: "private" };
  const root = f.add({ role: "user", content: [text, { type: "image", data: "private" }] });
  f.add({ role: "assistant", content: [{ type: "text", text: "old branch" }] });
  f.emit("tool_execution_start", { toolCallId: "1", toolName: "bash", args: "private" });
  assert.equal(f.read().tools[0].status, "Running");
  f.emit("tool_execution_end", { toolCallId: "1", toolName: "bash", result: "private", isError: true });
  assert.deepEqual(f.read().tools, [{ name: "bash", status: "Failed" }]);
  f.add({ role: "user", content: "same" }, root);
  f.emit("session_tree");
  for (const role of ["system", "toolResult", "custom", "bashExecution"]) f.add({ role, content: "private" });
  const message = { role: "assistant", content: [
    { type: "thinking", thinking: "private" }, text, { type: "toolCall", arguments: "private" },
  ] };
  f.emit("message_update", { message, assistantMessageEvent: { type: "text_delta" } });
  const live = f.read();
  const ids = live.messages.map(m => m.id);
  assert.equal(new Set(ids).size, 3);
  for (const id of ids) assert.match(id, /^[\da-f-]{36}$/);
  assert.deepEqual({ ...live, messages: live.messages.map(({ role, text }) => ({ role, text })) }, { tools: [], waiting: false, truncated: false, messages: [
    { role: "user", text: "same" }, { role: "user", text: "same" }, { role: "assistant", text: "same" },
  ] });
  f.emit("message_update", { message: structuredClone(message), assistantMessageEvent: { type: "text_end" } });
  assert.deepEqual(f.read(), live);
  const final = structuredClone(message);
  f.emit("message_end", { message: final });
  f.add(final);
  f.emit("agent_settled");
  assert.deepEqual(f.read(), live);
});

test("a delayed message_end keeps exactly one reply through persistence, never across a branch reset", () => {
  const f = fixture();
  const reply = text => ({ role: "assistant", content: [{ type: "text", text }] });
  const stream = text => f.emit("message_update", { message: reply(text), assistantMessageEvent: { type: "text_delta" } });
  stream("Partial");
  const [{ id }] = f.read().messages;
  const final = reply("Final");
  f.emit("message_end", { message: final });
  const expected = [{ id, role: "assistant", text: "Final" }];
  assert.deepEqual(f.read().messages, expected);
  f.add(final);
  f.add({ role: "toolResult", toolName: "read", toolCallId: "private" });
  f.custom("Steer", "accepted", "inky-steer");
  const saved = f.read().messages;
  assert.deepEqual(saved.map(m => m.text), ["Final", "Steer"]);
  assert.deepEqual(saved[0], expected[0]);
  stream("Later");
  const rows = f.read().messages;
  assert.notEqual(rows[2].id, id);
  assert.deepEqual(rows.map(m => m.text), ["Final", "Steer", "Later"]);
  f.emit("message_end", { message: reply("Old branch") });
  f.add({ role: "user", content: "New branch" }, null);
  f.emit("session_tree");
  assert.deepEqual(f.read().messages.map(m => m.text), ["New branch"]);
});

test("only accepted Inky prompts and steers join bounded user history", () => {
  const f = fixture();
  f.custom("private", "cancelled");
  f.custom("private", "accepted", "other");
  f.custom("private", "accepted", "inky-prompt", false);
  f.custom("[Remote prompt]", crypto.randomUUID());
  f.custom("actual phone prompt");
  f.custom("private", "cancelled", "inky-steer");
  f.custom("private", "accepted", "inky-steer", false);
  f.custom("change direction", "accepted", "inky-steer");
  const accepted = f.read().messages;
  assert.deepEqual(accepted.map(({ role, text }) => ({ role, text })), [{ role: "user", text: "actual phone prompt" }, { role: "user", text: "change direction" }]);
  assert.notEqual(accepted[0].id, accepted[1].id);
  assert.deepEqual(f.read().messages, accepted);
  for (let i = 0; i < 24; i++) f.custom(String(i));
  assert.equal(f.read().messages.length, 24);
  assert.equal(f.read().truncated, true);
});

test("legacy user and assistant entries with absent or null content do not interrupt chat", () => {
  const f = fixture();
  f.add({ role: "user", content: "Before" });
  for (const role of ["user", "assistant"]) {
    for (const message of [{ role }, { role, content: null }]) {
      f.add(message);
      if (role === "assistant") f.emit("message_end", { message });
    }
  }
  f.add({ role: "assistant", content: [{ type: "text", text: "After" }] });
  assert.deepEqual(f.read().messages.map(({ role, text }) => ({ role, text })), [{ role: "user", text: "Before" }, { role: "assistant", text: "After" }]);
});

test("skill history shows only invocations, even when the expanded body exceeds the chat budget", () => {
  const f = fixture();
  const skill = `<skill name="demo" location="/private/demo/SKILL.md">\n${"private".repeat(5000)}\n</skill>`;
  f.add({ role: "user", content: skill });
  f.add({ role: "user", content: [{ type: "text", text: skill + "\n\nexplain" }, { type: "text", text: " this" }] });
  f.add({ role: "user", content: skill.replace("\n</skill>", "\n</skill>\n\nprivate instructions\n</skill>") });
  f.add({ role: "user", content: `first prompt\n\n${skill}\n\nexplain\n\n${skill}\n\nlast prompt` });
  f.add({ role: "user", content: [{ type: "text", text: "draft <ski" }, { type: "text", text: skill.slice(4) }] });
  f.add({ role: "user", content: `draft\n\n${skill.slice(0, -8)}` });
  f.add({ role: "user", content: `prefix ${skill.replace("private", skill)}` });
  assert.deepEqual(f.read().messages.map(m => m.text), [
    "/skill:demo", "/skill:demo explain this", "[Skill invocation]",
    "first prompt\n\n/skill:demo explain\n\n/skill:demo last prompt", "draft /skill:demo",
    "[Skill invocation]", "[Skill invocation]",
  ]);
});

test("skill-like placeholders remain visible but malformed skill tags stay private", () => {
  const f = fixture();
  const prompt = "Replace <skill-name> with demo";
  const skill = '<skill name="demo" location="/private/SKILL.md">\nprivate instructions\n</skill>';
  f.add({ role: "user", content: prompt });
  f.add({ role: "user", content: `${prompt}\n\n${skill}\n\nedit <skill-name>` });
  for (const tag of ["<skill>", "<skill/>", "<skill\tname=", "</skill", "<skill"]) {
    f.add({ role: "user", content: `private ${tag}` });
  }
  const messages = f.read().messages.map(m => m.text);
  assert.deepEqual(messages.slice(0, 2), [prompt, `${prompt}\n\n/skill:demo edit <skill-name>`]);
  assert.deepEqual(messages.slice(2), Array(5).fill("[Skill invocation]"));
});

test("hidden message events schedule work only when thinking starts or ends", () => {
  const f = fixture();
  const message = { role: "assistant", content: [{ type: "thinking", thinking: "private" }] };
  const update = type => f.emit("message_update", { assistantMessageEvent: { type }, message });
  for (const type of ["thinking_start", "thinking_delta", "thinking_delta"]) update(type);
  assert.equal(f.changes, 1);
  assert.equal(f.read().activity, "Thinking");
  assert(!JSON.stringify(f.read()).includes("private"));
  for (const type of ["thinking_end", "toolcall_start", "toolcall_delta", "toolcall_end"]) update(type);
  assert.equal(f.read().activity, undefined);
  f.emit("message_end", { message });
  f.emit("message_end", { message: { role: "toolResult" } });
  assert.equal(f.changes, 2);
  f.emit("message_update", { assistantMessageEvent: { type: "text_delta" }, message: { role: "assistant", content: [{ type: "text", text: "Hi" }] } });
  assert.equal(f.changes, 3);
});

test("activity clears after an interrupted thought and after compaction succeeds or fails", () => {
  const f = fixture();
  const message = { role: "assistant", content: [] };
  const think = () => f.emit("message_update", { assistantMessageEvent: { type: "thinking_start" }, message });
  for (const [name, event] of [["message_end", { message }], ["agent_settled"], ["agent_start"], ["session_tree"]]) {
    think();
    assert.equal(f.read().activity, "Thinking");
    f.emit(name, event);
    assert.equal(f.read().activity, undefined);
  }
  for (const end of ["session_compact", "session_compact_failed"]) {
    f.emit("session_before_compact");
    assert.equal(f.read().activity, "Compacting");
    f.emit(end);
    assert.equal(f.read().activity, undefined);
  }
});

test("recent tool statuses survive runs and follow the active branch without raw tool or prompt data", () => {
  const f = fixture();
  const root = f.add({ role: "user", content: "Check" });
  for (let i = 0; i < 9; i++) f.add({ role: "toolResult", toolName: `tool${i}`, toolCallId: String(i), content: "private" });
  f.emit("agent_start");
  f.emit("tool_execution_start", { toolCallId: "9", toolName: "read" });
  f.emit("ui_prompt_start", { title: "private" });
  assert.equal(f.read().waiting, true);
  assert.deepEqual(f.read().tools.map(t => t.name), ["tool2", "tool3", "tool4", "tool5", "tool6", "tool7", "tool8", "read"]);
  assert(!JSON.stringify(f.read()).includes("private"));
  f.emit("ui_prompt_end");
  f.emit("tool_execution_end", { toolCallId: "9", toolName: "read" });
  f.add({ role: "toolResult", toolName: "read", toolCallId: "9", content: "private" });
  f.emit("agent_settled");
  assert.equal(f.read().waiting, false);
  assert.equal(f.read().tools.filter(t => t.name === "read").length, 1);
  f.add({ role: "user", content: "Different" }, root);
  f.emit("session_tree");
  assert.deepEqual(f.read().tools, []);
});

test("nested history shows only names and states, bounded across existing and new runs", () => {
  const f = fixture();
  const calls = Array.from({ length: 10 }, (_, i) => ({
    id: `private/${i}`, name: `task${i}`, status: i === 8 ? "error" : i === 9 ? "unfinished" : "ok",
    arguments: { path: "private file" }, error: "private error",
  }));
  f.add({ role: "toolResult", toolCallId: "private", toolName: "parent", content: "private result",
    nestedCalls: { calls, complete: false } });
  const expected = [
    ...[3, 4, 5, 6, 7].map(i => ({ name: `task${i}`, status: "Done" })),
    { name: "task8", status: "Failed" }, { name: "task9", status: "Unfinished" }, { name: "parent", status: "Done" },
  ];
  assert.deepEqual(f.read().tools, expected);
  f.emit("agent_start");
  assert.deepEqual(f.read().tools, expected);
  assert(!JSON.stringify(f.read()).includes("private"));
});

test("reused parent and nested IDs match only the current executions as results persist", () => {
  const f = fixture();
  const parent = { toolName: "check", toolCallId: "private" };
  const child = { toolName: "read", toolCallId: "private/1", parentToolCallId: "private" };
  const result = { role: "toolResult", ...parent, content: "private", nestedCalls: { complete: true, calls: [
    { id: child.toolCallId, name: child.toolName, status: "error", error: "private", arguments: { data: "private" } },
  ] } };
  const pair = [{ name: "read", status: "Failed" }, { name: "check", status: "Done" }];
  f.add(result);
  f.add(result);
  const previous = [...pair, ...pair];
  assert.deepEqual(f.read().tools, previous);
  for (let i = 0; i < 2; i++) {
    f.emit("tool_execution_start", parent);
    f.emit("tool_execution_start", child);
    assert.deepEqual(f.read().tools, [...previous, { name: "check", status: "Running" }, { name: "read", status: "Running" }]);
    f.emit("tool_execution_end", { ...child, isError: true, result: "private" });
    f.emit("tool_execution_end", parent);
    previous.push(...pair);
    assert.deepEqual(f.read().tools, previous);
    f.add(result);
    assert.deepEqual(f.read().tools, previous);
  }
  f.emit("agent_settled");
  f.emit("agent_start");
  assert.deepEqual(f.read().tools, previous);
  assert(!JSON.stringify(f.read()).includes("private"));
});

test("a late child replaces its unfinished record even across settlement, but not an older use of its ID", () => {
  for (const timing of ["live", "settled", "next run"]) {
    const f = fixture();
    const parent = { toolName: "script", toolCallId: "private" };
    const child = { toolName: "read", toolCallId: "private/1", parentToolCallId: "private" };
    const result = { role: "toolResult", ...parent, nestedCalls: { complete: false, calls: [
      { id: child.toolCallId, name: child.toolName, status: "unfinished", arguments: { data: "private" } },
    ] } };
    f.add(result);
    f.emit("tool_execution_start", parent);
    f.emit("tool_execution_start", child);
    f.emit("tool_execution_end", parent);
    const current = structuredClone(result);
    f.emit("message_start", { message: current });
    f.add(current);
    const statuses = () => f.read().tools.filter(t => t.name === "read").map(t => t.status);
    assert.deepEqual(statuses(), ["Unfinished", "Running"]);
    if (timing !== "live") {
      f.emit("agent_settled");
      assert.deepEqual(statuses(), ["Unfinished", "Unfinished"]);
    }
    if (timing === "next run") f.emit("agent_start");
    f.add({ role: "assistant", content: [{ type: "text", text: "Reply" }] });
    f.emit("tool_execution_end", { ...child, isError: timing === "live", result: "private" });
    const final = timing === "live" ? "Failed" : "Done";
    if (timing !== "settled") assert.deepEqual(statuses(), ["Unfinished", final]);
    f.emit("agent_start");
    f.add(structuredClone(result));
    assert.deepEqual(statuses(), ["Unfinished", final, "Unfinished"]);
    f.emit("agent_start");
    assert.deepEqual(statuses(), ["Unfinished", final, "Unfinished"]);
    assert(!JSON.stringify(f.read()).includes("private"));
    f.emit("session_tree");
    assert.deepEqual(statuses(), ["Unfinished", "Unfinished", "Unfinished"]);
  }
});

test("corrections bind at result start, survive a run without a flush, and leave with the latest eight statuses", () => {
  const f = fixture();
  for (let i = 0; i < 12; i++) {
    const child = { toolName: "read", toolCallId: "1/1", parentToolCallId: "1" };
    const message = { role: "toolResult", toolName: "script", toolCallId: "1", nestedCalls: { calls: [
      { id: child.toolCallId, name: child.toolName, status: "unfinished" },
    ] } };
    f.emit("tool_execution_start", child);
    f.emit("message_start", { message });
    f.emit("tool_execution_end", { ...child, isError: i % 2 === 1 });
    f.add(message);
    f.emit("agent_start");
  }
  assert.deepEqual(f.read().tools.map(t => t.status), ["Done", "Done", "Failed", "Done", "Done", "Done", "Failed", "Done"]);
  for (let i = 0; i < 8; i++) f.add({ role: "toolResult", toolName: "other", toolCallId: "1" });
  assert(f.read().tools.every(t => t.name === "other"));
});

test("a child completing after navigation cannot appear on another branch", () => {
  const f = fixture();
  const child = { toolName: "private", toolCallId: "1/1", parentToolCallId: "1" };
  f.emit("tool_execution_start", child);
  f.emit("session_tree");
  f.emit("tool_execution_end", child);
  assert.deepEqual(f.read().tools, []);
});

test("only a waiting chat reserves room for the entire live questionnaire", () => {
  const f = fixture();
  const preview = "🦊".repeat(2400);
  const form = { id: crypto.randomUUID(), questions: [{ question: "Which?", options: [{ label: "A", preview }, { label: "B" }] }] };
  f.add({ role: "user", content: "x".repeat(11000) });
  for (let i = 0; i < 8; i++) f.emit("tool_execution_start", { toolCallId: String(i), toolName: "\0".repeat(40) });
  f.emit("ui_prompt_start");
  const chat = f.read(form);
  assert.deepEqual(chat.questionnaire, form);
  assert(chat.truncated);
  assert(Buffer.byteLength(JSON.stringify(chat)) <= 12800);
  f.emit("ui_prompt_end");
  assert.equal(f.read(form).questionnaire, undefined);
  assert(f.read().messages[0].text.length > 10000);
});

test("oversized text and tool names stay bounded and preserve the latest reply", () => {
  const f = fixture();
  for (let i = 0; i < 100; i++) f.add({ role: "user", content: String(i) });
  assert.equal(f.read().messages.length, 24);
  for (let i = 0; i < 20; i++) f.emit("tool_execution_start", { toolCallId: String(i), toolName: "\0".repeat(200) });
  for (const value of ["a", "界", "🦊", "\0", "\n"]) {
    f.emit("message_update", { assistantMessageEvent: { type: "text_delta" },
      message: { role: "assistant", content: [{ type: "text", text: value.repeat(100000) + "end" }] } });
    const result = f.read();
    assert(result.truncated);
    assert.equal(result.tools.length, 8);
    assert.equal(result.messages.length, 1);
    assert(Buffer.byteLength(JSON.stringify(result.messages)) <= 10301);
    assert(result.messages[0].text.endsWith("end"));
    assert(Buffer.byteLength(JSON.stringify(result)) <= 12800);
  }
});
