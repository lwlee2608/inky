# Shellfinch overview

Shellfinch gives you access to the Pi sessions you already use at your desk. For example, you can start a refactor, leave the desk, and answer Pi’s next question from your phone. The original Pi process owns the conversation, files, tools, and model credentials.

## Project status

This repository holds the design for Shellfinch. The working implementation is [Pi Remote in pi-extensions](https://github.com/lwlee2608/pi-extensions/tree/main/packages/remote). We will use it first and let daily use guide the move to this repository.

Keep Shellfinch private during this trial. The first release targets a self-hosted service, not a public deployment. A private GitHub repository does **not** restrict who can sign in to a deployed relay.

## How access works

GitHub identifies the user. The computer decides which phones and terminals can communicate. Each step grants a different level of access.

1. **Sign in.** Use the same GitHub account on the computer and phone. The phone can see that account’s online computers, but no terminal names or chat.
2. **Pair once per computer.** Install the web app on the home screen first. Run `/remote pair` in Pi and give the phone a label. Scan the QR code inside the app or enter the one-time code. Enter the phone’s eight digits in Pi to confirm. An invitation expires after two minutes or five failed attempts.
3. **Share a terminal.** Run `/remote share` in each terminal you want to expose. Every paired phone for that account and computer can read the share. This includes recent chat from before you shared it. Other terminals stay private.
4. **Approve control.** Select the share on the phone. Run `/remote control` in that terminal, check the phone ID, and confirm. Only one phone can control that share at a time. Approval lasts at most 12 hours. Only local approval can renew it.

**Control lets the phone direct Pi to run shell commands and change files with your permissions.** It does not provide a general-purpose terminal or remote desktop.

### End access

- **Stop control:** Sign out or let approval expire. Expiry returns the phone to read-only access. Reconnects do not extend approval.
- **Stop one share:** Run `/remote unshare`. A session switch, extension reload, terminal exit, or loss of the helper also ends the share.
- **Lost phone:** Run `/remote revoke` from any Pi terminal with Remote on each affected computer. Choose the phone by label, date, and ID, or revoke all phones. This cuts off active connections. It cannot erase data the phone already received.

Sign-out does not revoke device trust. A lost phone can read shared sessions again after login until you revoke it. Remote revocation is outside the first release.

## What the phone can do

- **Follow a conversation.** See live replies, up to 24 recent user and assistant messages on the active branch, and the latest eight tool statuses. Size limits also apply. The app omits model reasoning, raw tool output, and tool arguments.
- **Direct a run.** Send a prompt while Pi is idle. Steer an active run at the next turn boundary. Stop refuses to interrupt Pi if queued text could replace or alter a desktop draft.
- **Answer questions.** The optional [Ask User extension](https://github.com/lwlee2608/pi-extensions/tree/main/packages/ask-user) supports batches, multiple selections, custom text, previews, notes, and cancellation. The first valid response wins. The existing Telegram integration still handles single-choice questions. Other Pi dialogs stay at the desk.
- **Recover after a disconnect.** The phone refreshes from the live terminal. It never queues offline commands or retries an uncertain command. Check the chat before you resend anything.

The first release does not start new sessions, switch models, or send push notifications. Pi Remote works without Ask User or Session Board.

## Architecture

The phone and the computer each open an outbound secure WebSocket to the relay. The computer needs no VPN, public IP address, or inbound port. It must stay awake and online.

| Component | Current implementation | Responsibility |
|---|---|---|
| Mobile app | JavaScript PWA | Chat, device keys, and controls |
| Hosted relay | Node.js and TypeScript | GitHub login, presence, and message delivery |
| Local helper | TypeScript | Device trust, permissions, and connections |
| Pi extension | TypeScript | Live session events and actions |

One helper runs per OS user on macOS or Linux. It connects to Pi extensions through a private Unix domain socket. All shared terminals on the computer use one relay connection. Pi’s extension API gives access to the original interactive session. Pi’s RPC mode would start a separate process instead.

For a prompt, the phone encrypts the text and sends it through the relay. The helper and extension check the device, share, approval, and run before Pi acts. The response follows the reverse path. The relay never runs Pi or calls the model provider.

## GitHub sign-in

The operator registers one GitHub OAuth App for the service. Anyone with a GitHub account can sign in. The service requests no repository permissions. It uses the numeric GitHub ID to separate accounts, not the username.

- **Phone:** GitHub redirects the browser to the relay. The relay exchanges the authorization code with GitHub and reads the user ID and username. It does not retain the GitHub access token. The browser receives a session cookie that expires after 24 hours.
- **Computer:** The helper prints a login URL. After GitHub sign-in, the browser shows a one-time code. Paste it into the original terminal within two minutes. The helper uses it to open its relay connection.

The OAuth client secret stays on the server. The phone needs no GitHub developer credentials or model API keys.

## Trust and storage

The phone and helper use authenticated HPKE for end-to-end encryption. The relay forwards encrypted session lists, messages, questions, and commands. It can see account identities, connection IDs, public keys, traffic times, and message sizes. It can interrupt service.

**The web app host is trusted.** Its JavaScript can read decrypted chat and use the phone’s keys. The current server serves both the app and relay. Separate hostnames alone do not protect against a compromise of that server.

| Location | Data |
|---|---|
| Computer | Pi history, files, and model credentials |
| Helper | Device key and approvals under `~/.pi-remote` |
| Phone | Non-exportable private key in IndexedDB |
| Relay memory | Logins, active connections, and rate limits |

Install the PWA before you pair it. On iPhone, Safari and the home-screen app have separate storage. If either device loses its key, pair again. GitHub sign-in cannot restore that trust.

## Self-hosting and limits

Start with one Node.js process behind a TLS reverse proxy such as Caddy. Use two HTTPS hostnames under the same registrable domain so the relay cookies work.

| Public address | Private upstream |
|---|---|
| `https://pi.example.com` | `127.0.0.1:8788` |
| `https://relay.example.com` | `127.0.0.1:8787` |

Use `https://relay.example.com/callback` as the GitHub OAuth callback. The relay requires no database, Redis, or message queue. A restart ends logins and live shares, but preserves device trust. If the helper disconnects, sign in again and share the terminals again.

The current relay supports eight online computers and eight browser sessions per account. Each computer supports 16 paired phones and 16 shares. The relay caps total WebSockets at 1,024 and limits traffic per IP, account, and computer. These are configured limits, not measured capacity.

See the [self-host guide](https://github.com/lwlee2608/pi-extensions/tree/main/packages/remote#self-host) for TLS, GitHub credentials, and proxy settings. Never expose the local test service to the internet.

## Trial and migration

Run the demo from a checkout of **pi-extensions**, not this repository. It requires Node.js 22.19 or later, npm, Chrome, and tmux.

```sh
npm ci
npm run demo -w packages/remote
```

The demo uses two interactive Pi terminals, a test identity provider, a local model, and a mobile browser viewport. It checks that only the approved terminal receives commands and that revocation ends access.

Before public use, verify real GitHub sign-in and sign-out on both devices. On an iPhone, check installation, trust after restart, Safari isolation, and local revocation.

Keep the current implementation during the trial. When we move it here, preserve the protocol and end-to-end tests. The proposed port starts with React and TypeScript for the web app, then Go for the relay. Keep the helper and Pi extension in TypeScript. Ask User stays in pi-extensions as an optional integration. Native iOS and Android clients can use the same protocol later.
