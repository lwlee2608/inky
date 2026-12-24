# Pair a phone with Pi locally

Inky shows whether Pi is running on a paired computer. **Online** does not mean anyone can see or control a terminal.
To [share and control a terminal](overview.md#link-once-then-share-a-terminal), run `/inky` and choose **Share this terminal**.
[Pi Remote](https://github.com/lwlee2608/pi-extensions/tree/main/packages/remote) is a separate tool for sharing live
sessions. Inky does not start it, use its credentials or import its links.

## Try the automated demo first

Use macOS or Linux with Go 1.25.7 or later, Make, Node 22.19 or later, pnpm 11.15.1, tmux and Google Chrome.
Use a clean checkout with no `.env*` files in `services/inky-web`. Run from the repository root:

```sh
pnpm -C services/inky-pi install --frozen-lockfile
pnpm -C services/inky-web install --frozen-lockfile
make -C services/inky-server test-scan
```

The check starts a local server and web proxy on temporary ports. It uses simulated GitHub accounts, a temporary
SQLite database, isolated Pi homes and Chrome profiles, and owner-only test files instead of the OS keychain.
A test camera reads the QR rendered by the installed Pi dependency. No phone, GitHub credentials or Pi API key required.

Look for one connection with two Pi sessions, automatic recovery after network loss, and denial after removal and restart.
The check also covers both approvals, account isolation, expiry, interrupted pairing and forgetting a phone.

## Local setup outside the demo

Pairing is off by default. For an existing private development setup, follow the
[local sign-in instructions](../services/inky-web/README.md#local-github-sign-in). Set `pairing: true` under
`http` in the server's local `application.yml` and restart it. Use `pnpm -C services/inky-web dev` for the web proxy.
Keep the server private. A physical phone needs a trusted HTTPS web origin reachable by both devices, including
WebSocket upgrades. `localhost` on the phone is not the computer. Use the same origin for `AUTH_WEBORIGIN`, the
GitHub callback base and `INKY_ORIGIN`. Do not disable certificate validation.

Load the extension on each Pi launch. For the same-machine localhost setup, run:

```sh
INKY_ORIGIN=http://localhost:3000 pnpm -C services/inky-pi exec pi -e ./src/index.ts
```

1. Sign in to Inky on your phone. Check the account. On iPhone, pair Safari and the home-screen app separately.
2. In Pi, run `/inky` and choose **Link a phone**. On the phone, tap **Scan QR code**.
   Scan only your own terminal. Do not share or record the QR. It works once and expires after two minutes.
3. Compare the GitHub account, both device IDs and all eight digits. If they match, tap **Link this computer**
   on the phone. **Press Enter in Pi** to finish the link. If anything differs, press Esc.
4. At **Phone linked**, press Enter to choose access or Esc to close without a new share.
   If you already share this terminal, the new phone has read access.
5. Check **Account devices**. **Linked to this browser** identifies this browser's verified links. Other signed-in
   browsers on the account can see status and remove devices, but they do not inherit those links.
   Pi shares its hostname only with linked browsers, even when no terminal is shared. Inky shows the short ID
   if the computer is offline, the hostname is unavailable or two computers have the same name.

## Reconnect or remove a device

- Start Pi with the same extension, OS profile and origin. These sessions share one private bridge in `~/.inky`.
  Close the last session to go offline. No login service or manual bridge start is needed.
- The app refreshes status every few seconds. **Status unavailable** means the browser could not check.
  A dead computer connection normally expires within ten seconds. Restore the network and allow about half a minute
  for a retry. Unlock the OS credential store if needed. Keep the profile directory private and intact.
- After sign-out, 24 hours or a server restart, sign in again. Keep the same browser storage and SQLite database;
  no new scan is needed. If pairing was interrupted, check the device list before you try again.
- In `/inky`, choose **Forget a phone** to unlink it from this computer. To revoke a lost device across the
  account, select **Remove** next to its name, then **Remove device**. This also ends its Inky sessions.
  Removing a computer disconnects it and blocks its old key. To link again, choose **Link a phone** and approve
  on both devices.
