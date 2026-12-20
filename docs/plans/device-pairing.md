# Pair a phone and computer

**The Job** — Run `/inky`, scan a QR code with a signed-in phone, compare codes, tap **Link this computer**, then confirm in Pi.
**The Why** — Pair once without a second GitHub login, a manual helper start or a code to type. Reconnect without another setup.
**The Guardrail** — A GitHub login or QR alone must not establish device trust. Pairing grants no terminal access.
**Done means** — The phone sees the computer online. After restart it reconnects without another scan. Other accounts cannot see it.

## Decisions
- **Interview depth** — Key decisions only.
- **Build mode** — Orchestrator. Workers and reviewers: `velocirouter/gpt-6.3-astra-fast`, high effort.
- **Scope** — Pairing and automatic reconnect. No terminal sharing, chat or control.
- **Phone entry** — Scan inside Inky in a browser or installed app. No install required. Explain that iPhone Safari and the home-screen app need separate pairings.
- **Confirmation** — Show the account, computer and matching digits on both devices. Require **Link this computer** on the phone before approval in Pi. No code entry.
- **Helper lifetime** — Reconnect when Pi starts. Go offline when the last Pi session closes. No OS login service.
- **Revocation** — The account owner can remove a lost phone or computer from Inky. Pi can forget a phone locally. Require fresh pairing to restore trust.
- **Device scope** — Multiple phones and computers. Scan once per pair. One account per computer profile. Never extend trust to a new phone through the account.
- **Browser login** — Keep the 24-hour GitHub session. Sign in again after expiry, sign-out or a server restart, without another scan.
- **Deployment** — Local only. Off by default. No merge to main or deploy.
- **Scan safety** — Use a dedicated scanner. Before scan, identify the account and warn: only scan a QR from your own Pi. Stop the camera after a scan or exit. Generate device names with distinct short IDs. `agent`
- **Trust** — Trust the Inky web build and server for account identity and revocation. Use established libraries for authenticated device pairing. Bind both device keys, account ID, service origin and a fresh invitation to the comparison. Never accept keys from the server alone. `agent`
- **Invites** — One use, two minutes. Keep the QR secret off the server, URLs and logs. Reject stale sessions and competing claims. Bound anonymous requests and connections. `agent`
- **Credentials** — Keep private keys on devices: non-exportable browser key and OS keychain on the computer where available, with owner-only local storage otherwise. Use SQLite for public device records and revocations. A computer can manage only its own links and presence. It cannot act as the user. `agent`
- **Access** — Check the original phone session, numeric GitHub ID, origin, expiry and both approvals at commit. Reject cross-account relinks. A revoked phone loses its links and associated Inky sessions, not its owner’s GitHub account. Never restore trust from a prior session or key alone. `agent`
- **Runtime** — One private TypeScript helper per OS user on macOS and Linux. Use the Go server and web origin, including the local proxy. Leave pi-extensions unchanged. `agent`

## Progress
Active: none · 8/8 tasks

### Slice 1 — Scan and verify the computer
This preview cannot grant trust.

**Blocked by:** none
- [x] Add `/inky` and a private helper that shows a fresh QR and closes expired or cancelled attempts (services/inky-pi).
- [x] Connect the two devices through a bounded, opt-in invitation service. Add the local browser and Pi fixture (services/inky-server, services/inky-web, services/inky-pi).
- [x] Add the scanner, camera permission recovery and account-bound comparison on both screens. Support home-screen launch (services/inky-web, services/inky-pi).

**Verify:** In the local scan check, run `/inky` and scan as A. Match the account and digits. Cancel and rescan. Separately, advance the clock two minutes before a fresh QR’s first scan. Both fail. Alter a device key and verify the comparison fails.

### Slice 2 — Link devices and remove lost ones

**Blocked by:** 1
- [x] Require both approvals for the exact pair. Save trust and reconcile interrupted completion without duplicate or partial access (services/inky-pi, services/inky-web, services/inky-server).
- [x] List devices by account and distinguish this browser’s links. Revoke a device across the account from Inky or forget one phone on this computer in Pi (services/inky-web, services/inky-server, services/inky-pi).

**Verify:** In separate local checks, omit either approval or switch accounts before Pi confirms. Expect no link. Interrupt a valid approval and retry: at most one complete link. Pair two phones to two computers as A. B cannot list or remove A’s devices. Forget one pair in Pi, then revoke a phone from another browser. Verify the phone loses its sessions and links, other pairs survive and stale approvals fail.

**Deferred (review 5):** If Pi stops after writing a new keychain entry but before saving its ID, the unused entry can remain. Track pending IDs for cleanup later. This grants no trust.

**Deferred (review 9):** [Recover from permanent computer key loss](https://github.com/lwlee2608/inky/issues/9). Keep temporary errors distinct from a lost key.

### Slice 3 — See the computer online whenever Pi runs

**Blocked by:** 2
- [x] Start or reuse one helper on Pi launch. Authenticate the computer, recover from network loss and stop after the last session exits (services/inky-pi).
- [x] Show live account-scoped presence. Expire dead connections, disconnect revoked computers and refuse revoked credentials on reconnect (services/inky-server, services/inky-web).
- [x] Complete the automated demo and document local setup, recovery and the difference from Pi Remote (services/inky-pi, docs).

**Verify:** In the local presence check, start two Pi sessions without a scan. Observe without page reloads. Expect one online computer. Close one, then the last. Expect online, then offline. Restart Pi and interrupt the connection. Expect offline then automatic recovery. Revoke the computer and restart Pi. Expect no reconnect.

**Deferred (review 2):** An unanswered keychain prompt can block later `/inky` commands. Resolve the prompt or close all Pi sessions. A safe timeout must prevent concurrent profile writes.

## Demo
Run the automated local check after each slice for the flow available so far. Use isolated profiles, temporary storage, simulated GitHub accounts, real Pi, Chrome and a test camera. Scan the terminal QR as A, compare, tap and confirm. Verify B sees nothing. Restart Pi and the server, sign back in without a new scan, then revoke and verify denial after restart. No personal credentials or deployment.
