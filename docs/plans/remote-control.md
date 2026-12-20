# Remote control

**The Job** — Follow and direct an existing interactive Pi session from a linked phone through Inky.
**The Why** — The user needs to keep Pi moving away from the desk, even when it needs an answer or a change of direction.
**The Guardrail** — Pi stays at the desk. Account access or online status alone must not expose a terminal or authorize commands.
**Done means** — From a phone, follow a shared run, send a prompt, steer, stop and answer a question. Return to the same session at the desk. End access from Pi.

## Decisions

- **Build mode** — Orchestrator. Worker and reviewer: `velocirouter/gpt-6.3-astra`, high effort.
- **Interview depth** — Key decisions only.
- **Scope** — Full control with local approval, not just read-only access or a local extension prototype.
- **Read access** — Each terminal starts private. All signed-in phones linked to this computer can read a shared terminal, including newly linked phones.
- **Control approval** — At /inky share, choose read-only or approve one linked phone for up to 12 hours. No need to open the phone first. Approval covers prompts, steer, stop and answers.
- **Phone prompts** — Use a separate Inky message to reserve the run before asynchronous input hooks can race desk submissions. Pi sends the accepted text to the model as user input and Inky shows it in chat. Phone prompts bypass desk input hooks. Virtual model routers may treat them as continuations. This tradeoff protects desk input.
- **History** — Include up to 24 recent user and assistant messages on the active branch, even from before the share, plus the latest eight tool statuses and live updates. Exclude raw tool data and reasoning.
- **Questions** — Use the optional Ask User extension for full forms, previews and custom answers. Leave other dialogs at the desk.
- **Sign-out** — Block reads and commands on sign-out or login expiry. The same linked phone can resume control after sign-in until the original deadline. Sign-out is not revocation.
- **Recovery** — After network loss recheck access and refresh from live Pi. Retain valid approval without extending it. Never replay uncertain commands.
- **Reuse** — Port Pi Remote’s session logic and tests, not its service or identities. Keep Inky’s pairing, presence and one helper connection per computer. No new scan. `agent`
- **Privacy** — Authenticate fresh end-to-end encryption keys with the existing device keys and confirmed link. Bind traffic to the origin, account, link, live connection and direction. Reject replay. The relay must not see terminal data, even names. Keep no extra history or payload logs. `agent`
- **Lifecycle** — Show shared status at the desk. End the share on /inky unshare, session switch, reload, exit or loss of the local helper. Forget or removal cuts affected access and cancels approval; a new link never inherits control. `agent`
- **Approval** — Warn about command and file access. Show phone ID and expiry. Allow local replacement, renewal or withdrawal without ending read access. Bind approval to the exact link and share. A fresh login needs fresh proof, not a new approval. `agent`
- **Delivery** — No offline queue. Recheck the live connection, approval and run at delivery. Cancel pending actions on disconnect or access loss. Reject duplicate or stale input and protect desk drafts. Show uncertain outcomes. First valid Ask User response wins. `agent`

## Progress

Active: 5 · 11/13 tasks

### Slice 1 — See which terminals are shared

A linked phone sees live terminal names and busy status, not private terminals.

**Blocked by:** none

- [x] Add /inky share and /inky unshare with a visible read-only indicator and automatic teardown. Preserve /inky and /inky forget (services/inky-pi).
- [x] Route bounded encrypted traffic only for live sign-ins and confirmed links. Cut off stale connections on logout, expiry, unlink or removal. Preserve presence for existing clients (services/inky-server).
- [x] Verify both devices against current local approvals and committed links. Update access on link changes even if the helper stays online. List shares, clear stale views and refresh on reconnect (services/inky-pi, services/inky-web).
- [x] Add the local test-remote target to the pairing fixture. Each slice adds its own CASE check. Fail if no check runs (services/inky-server, services/inky-web).

**Verify:** `make -C services/inky-server test-remote CASE=list` — Share one of two terminals. Only linked profiles see its name and status. Unshare removes it. Disconnect only the phone. Forget it from Pi. After reconnect, only the other linked phone sees a new share.

**Follow-up (slice 1 review, medium effort):** Distinguish presence-only helpers from temporary disconnects so linked phones keep showing Online without retrying unsupported terminal lists. Preserve the existing presence response for older clients.

### Slice 2 — Follow a live conversation

Switch between shared terminals and see recent chat, live replies, tool status and when Pi needs input.

**Blocked by:** 1

- [x] Port Pi Remote’s bounded conversation snapshots and tests. Omit skill expansions, reasoning, tool arguments and outputs. Keep slow readers off Pi’s execution path (services/inky-pi).
- [x] Show the selected terminal’s chat, activity and truncation. Refresh from Pi after a disconnect (services/inky-web).

**Verify:** `make -C services/inky-server test-remote CASE=chat` — Switch between two shares during a streamed response. Check the recent branch, partial reply and tool status. After reconnect the final reply appears once, without private fixture text.

**Known limitation (slice 2 review, round 4):** If nested calls from different runs overlap, reuse the same ID and name, and finish out of order, the phone can show an incorrect or duplicate tool status.

### Slice 3 — Start a run from the phone

Approve one phone at the desk before departure. Only that phone can send prompts to this idle terminal.

**Blocked by:** 2

- [x] Offer read-only or explicit device approval at share time. Show and manage the controller and deadline locally (services/inky-pi).
- [x] Port prompt safeguards and tests. Enforce delivery rules at the helper and Pi (services/inky-pi).
- [x] Show prompt controls and confirmed, rejected or uncertain results only to the controller (services/inky-web).

**Verify:** `make -C services/inky-server test-remote CASE=prompt` — Approve before the phone connects. A prompt starts once in the right terminal. Reject a second phone’s command. Sign out, then sign in again. Control resumes until the original simulated deadline. Forget and relink an approved phone: it can only read.

**Pi compatibility:** Phone prompts require Pi 1.10.0. Its idle flag omits desk input preparation. Inky checks Pi’s navigation guard with a missing entry ID before admission. The check never changes the branch. Other versions keep read-only sharing until the guard is verified.

**Prompt cancellation:** Inky rejects phone prompts if Pi reports a desk draft or queued input. If desk input interrupts phone startup, Inky cancels the phone prompt. It does not replay desk input or clear a separate draft.

**Known issues (Pi 1.10.0):** Use one device at a time when you start a run.

- **Desk commands:** Pi can hold a desk prompt in a queue that Inky cannot see while an extension command runs. A phone prompt can start first. Pi may then skip the desk prompt. Check chat and recall the text from editor history if necessary.
- **Manual compaction:** The `/compact` command can release Pi’s idle wait before other extensions finish cleanup. Desk or phone input can resume too soon. Wait for cleanup to finish before you use `/compact`.

**Receipt ownership:** The helper keeps only the latest result. The tab records the outstanding request ID before dispatch, scoped to the sign-in, link, share and approval. A reload can match that ID but cannot confirm or replay a prompt. An absent or different receipt leaves the outcome uncertain. If the tab cannot save the ID, Inky does not send the prompt.

### Slice 4 — Redirect or stop a run

Steer at the next turn boundary or stop the current run without loss of desk input.

**Blocked by:** 3

- [x] Port steer and stop guards and tests. Restore accepted steers in chat. Reject unsafe actions during compaction, queued input, a blocking dialog or a change of run (services/inky-pi).
- [x] Expose steer and stop for the active run and show the result (services/inky-web).

**Verify:** `make -C services/inky-server test-remote CASE=run` — Observe a steer on the next turn. Stop a clean run. With queued input and a desk draft, Stop must refuse and preserve both.

**Stop and desk input (Pi 1.10.0):** Once Inky sees a desk steer or follow-up, it refuses Stop for the rest of that run. Pi does not tell Inky when all input hooks finish, so an empty queue does not prove the submission is safe to interrupt. Use Escape at the desk instead.

**Known limitation (Pi 1.10.0):** Pi reports queued user text to Inky, but not custom messages that extensions queue with `pi.sendMessage()` during a run. Stop can discard those messages without restoring them to the editor. Wait for Pi to take an extension’s queued message before using Stop.

### Slice 5 — Answer Pi away from the desk

Answer or cancel a live Ask User form from the approved phone or the desk.

**Blocked by:** 4

- [ ] Port the optional Ask User integration. Keep unsupported or oversized forms at the desk. Preserve local control withdrawal even when a form owns the editor (services/inky-pi).
- [ ] Support batches, multiple selections, previews, custom answers, notes and cancellation. Clear closed forms and document the full workflow (services/inky-web, docs).

**Verify:** `make -C services/inky-server test-remote CASE=questions` — Answer a multi-select form from the phone. Answer the next one at the desk first. Pi receives one result per form. A late phone response cannot answer the next form.

## Demo

The agent runs one local end-to-end check after all slices merge. Use two Pi terminals, the optional Ask User extension, a test model, simulated login and isolated mobile Chrome profiles. No deploy or personal credentials.

Run `make -C services/inky-server test-remote` without a filter. Follow a live reply, prompt, steer, answer and stop on one terminal. Check the other stays private. Interrupt the network mid-command, confirm no duplicate action, then revoke the phone and verify reconnect fails.
