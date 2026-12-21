import { useState } from "react";
import { Button } from "@/components/ui/button";
import { fitsResponse, type Questionnaire, type Response } from "@/lib/remote";

const field = "mt-1 block w-full rounded-md border bg-background p-2 text-base";

export default function Questions({ form, hidden, locked, respond }: {
  form: Questionnaire; hidden: boolean; locked: boolean; respond?: (response: Response) => void;
}) {
  const [answers, setAnswers] = useState(() => form.questions.map(() => ({ selected: [] as number[], custom: "", notes: "" })));
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  function send() {
    const missing = answers.findIndex(a => !a.selected.length && !a.custom.trim());
    if (missing >= 0) return setError(`Answer question ${missing + 1} before submitting.`);
    const response = { answers: answers.map(({ selected, custom, notes }) => ({
      selected, custom: custom.trim() || undefined, notes: notes.trim() || undefined,
    })), globalNote: note.trim() || undefined };
    if (!fitsResponse(response)) return setError("Shorten your answers or remove control characters. You can also answer at the desk.");
    setError("");
    respond?.(response);
  }
  return <section aria-label="Ask User" hidden={hidden} className="space-y-3 pt-3 wrap-anywhere">
    <h4 className="font-semibold text-primary">Ask User</h4>
    {form.questions.map((q, i) => {
      const answer = answers[i];
      const update = (change: Partial<typeof answer>) => setAnswers(old => old.map((a, j) => j === i ? { ...a, ...change } : a));
      return <fieldset key={i} disabled={locked} className="min-w-0 space-y-2 rounded-md border p-3">
        <legend className="max-w-full px-1 font-medium whitespace-pre-wrap">{i + 1}. {q.header && <bdi>{q.header} · </bdi>}<bdi>{q.question}</bdi></legend>
        <p className="text-xs text-muted-foreground">{q.multiSelect ? "Choose one or more" : "Choose one"}</p>
        {q.options.map((option, j) => <div key={j}>
          <label className="flex min-h-11 items-center gap-2">
            <input className="size-5 shrink-0" type={q.multiSelect ? "checkbox" : "radio"} name={`${form.id}-${i}`}
              checked={answer.selected.includes(j)} onChange={event => update(q.multiSelect ? {
                selected: event.target.checked ? [...answer.selected, j] : answer.selected.filter(n => n !== j),
              } : { selected: [j], custom: "" })} />
            <span className="whitespace-pre-wrap"><bdi>{option.label}</bdi>
              {option.description && <bdi className="block text-xs text-muted-foreground">{option.description}</bdi>}
            </span>
          </label>
          {option.preview && <details className="ml-7">
            <summary className="cursor-pointer py-2 text-primary">Preview</summary>
            <pre className="rounded-md bg-muted p-2 text-xs whitespace-pre-wrap" dir="auto">{option.preview}</pre>
          </details>}
        </div>)}
        {respond && <>
          <label className="block">Custom answer
            <input className={field} autoComplete="off" value={answer.custom} onChange={({ target: { value } }) =>
              update({ custom: value, ...(!q.multiSelect && value.trim() && { selected: [] }) })} />
          </label>
          <label className="block">Question note (optional)
            <textarea rows={2} className={field} autoComplete="off" value={answer.notes} onChange={e => update({ notes: e.target.value })} />
          </label>
        </>}
      </fieldset>;
    })}
    {respond ? <>
      {form.questions.length > 1 && <label className="block">Global note (optional)
        <textarea rows={2} disabled={locked} className={field} autoComplete="off" value={note} onChange={e => setNote(e.target.value)} />
      </label>}
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={locked} onClick={send}>Submit answers</Button>
        <Button type="button" variant="outline" disabled={locked} onClick={() => respond({ cancelled: true })}>Cancel questionnaire</Button>
      </div>
    </> : <p>Read-only. Answer at the desk or on the approved phone.</p>}
  </section>;
}
