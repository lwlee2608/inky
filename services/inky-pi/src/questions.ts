import { randomUUID } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export type Questionnaire = {
  id: string;
  questions: { header?: string; question: string; multiSelect?: boolean;
    options: { label: string; description?: string; preview?: string }[] }[];
};
type Form = { questions: Questionnaire["questions"]; respond(response: unknown): boolean };

// The bus is shared by extensions. Accept the full Ask User contract only,
// never infer a question from a tool call, old single-choice event or dialog.
function snapshot(form: Form): Questionnaire | undefined {
  if (typeof form?.respond !== "function" || !Array.isArray(form.questions) ||
      !form.questions.length || form.questions.length > 8) return;
  const text = (s: unknown) => typeof s === "string" && s.length <= 10000;
  const optional = (s: unknown) => s === undefined || text(s);
  for (const q of form.questions) {
    if (!text(q?.question) || !q.question.trim() || !optional(q.header) ||
        (q.multiSelect !== undefined && typeof q.multiSelect !== "boolean") ||
        !Array.isArray(q.options) || q.options.length < 2 || q.options.length > 8 ||
        Object.keys(q).some(k => !["question", "header", "multiSelect", "options"].includes(k))) return;
    const labels = new Set<string>();
    for (const o of q.options) {
      if (!text(o?.label) || !o.label.trim() || labels.has(o.label.trim()) || !optional(o.description) ||
          !optional(o.preview) || Object.keys(o).some(k => !["label", "description", "preview"].includes(k))) return;
      labels.add(o.label.trim());
    }
  }
  const view = JSON.stringify({ id: randomUUID(), questions: form.questions });
  if (Buffer.byteLength(view) <= 10000) return JSON.parse(view);
}

// Ported from Pi Remote. Only the local tool owns the callback and decides
// whether a complete response won the race with the desk.
export function questions(pi: ExtensionAPI, changed: () => void) {
  let pending: { form: Form; view: Questionnaire } | undefined;
  const open = pi.events.on("ask-user:questionnaire:open", data => {
    pending = undefined;
    const form = data as Form;
    const view = snapshot(form);
    if (view) pending = { form, view };
    changed();
  });
  const close = pi.events.on("ask-user:questionnaire:close", data => {
    if (pending && data === pending.form) { pending = undefined; changed(); }
  });
  return {
    get view() { return pending?.view; },
    respond(id: string, response: unknown) {
      if (!pending || pending.view.id !== id) return false;
      const current = pending;
      if (current.form.respond(response) !== true) return false;
      if (pending === current) { pending = undefined; changed(); }
      return true;
    },
    dispose() { open(); close(); pending = undefined; },
  };
}
