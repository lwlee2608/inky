import assert from "node:assert/strict";
import test from "node:test";
import { questions } from "../src/questions.ts";

function fixture() {
  const listeners = new Map();
  const bus = { on(name, handler) { listeners.set(name, handler); return () => listeners.delete(name); } };
  const ask = questions({ events: bus }, () => {});
  return { ask, listeners, open: form => listeners.get("ask-user:questionnaire:open")(form),
    close: form => listeners.get("ask-user:questionnaire:close")(form) };
}
const question = { question: "Choose", options: [{ label: "A" }, { label: "B" }] };

test("Ask User controls validity and close identity, including an immediate next form", () => {
  const { ask, listeners, open, close } = fixture();
  let accepted = 0;
  const next = { questions: [question], respond: () => true };
  const form = { questions: [question], respond(value) {
    if (value !== "valid") return false;
    accepted++;
    open(next);
    return true;
  } };
  open(form);
  const first = ask.view.id;
  assert(!ask.respond(first, "invalid"));
  assert(ask.respond(first, "valid"));
  close(form);
  assert.notEqual(ask.view.id, first);
  assert(!ask.respond(first, "valid"));
  assert.equal(accepted, 1);
  assert(ask.respond(ask.view.id, { cancelled: true }));
  assert.equal(ask.view, undefined);
  open(next);
  close(next);
  assert.equal(ask.view, undefined);
  open(next);
  ask.dispose();
  assert.equal(listeners.size, 0);
  assert.equal(ask.view, undefined);
});

test("unsupported, incomplete and oversized forms stay at the desk without truncation", () => {
  const { ask, open } = fixture();
  const form = { questions: [question], respond: () => true };
  for (const q of [null, { ...question, secret: true }, { ...question, multiSelect: 1 },
    { ...question, options: [{ label: "A" }] }, { ...question, options: [{ label: "A" }, { label: " A" }] },
    { ...question, options: [{ label: "A" }, { label: "B", preview: "🦊".repeat(2500) }] }]) {
    open(form);
    assert(ask.view);
    open({ ...form, questions: [q] });
    assert.equal(ask.view, undefined);
  }
  open({ ...form, questions: Array(9).fill(question) });
  assert.equal(ask.view, undefined);
  open({ questions: [question] });
  assert.equal(ask.view, undefined);
});
