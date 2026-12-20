export type Action = "prompt" | "steer" | "stop" | "answer";
export type Receipt = { id: string; action?: Action; questionnaire?: string; status: "answered" | "started" | "steered" | "stopped" | "rejected" | "uncertain" };
export type Outcome = Receipt["status"] | "unsent" | "sending" | "other" | "previous";

// The helper has one replaceable receipt per grant, not a command history.
// Only the submitting tab can attribute that receipt to its own command.
// The origin scopes sessionStorage. The random view and invitation identify
// the sign-in and the exact pair of device keys. Never store text or a token
// that could confirm a command.
export function promptResult(view: string, invitation: string, share: string, grant: string) {
  const key = "inky:prompt:" + JSON.stringify([view, invitation, share, grant]);
  let owner: string | undefined;
  try { owner = sessionStorage.getItem(key) ?? undefined; }
  catch { /* No attribution without a local request ID. */ }
  function clear(id: string) {
    try {
      if (sessionStorage.getItem(key) === id) sessionStorage.removeItem(key);
    } catch { /* A stale ID still cannot match a different receipt. */ }
  }
  let settled = false;
  return {
    grant,
    // Do not dispatch until a reload can identify this exact attempt.
    dispatch(id: string, send: () => void) {
      // A synchronous send failure must not erase an earlier unresolved ID.
      if (settled) owner = undefined;
      settled = false;
      sessionStorage.setItem(key, id);
      try { send(); }
      catch (error) {
        if (owner) sessionStorage.setItem(key, owner);
        else clear(id);
        throw error;
      }
      owner = id;
    },
    read(pending?: string, receipt?: Receipt): Outcome | undefined {
      if (pending && pending === owner) return "sending";
      if (owner && !pending && receipt?.id === owner) {
        if (!settled) clear(owner);
        settled = true;
        return receipt.status;
      }
      if (owner && !settled) return "uncertain";
      if (pending) return "other";
      if (receipt?.status === "uncertain") return "previous";
    },
  };
}
