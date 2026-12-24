# One Inky Bridge per origin

The bridge accepts connections from local Pi sessions and maintains one WebSocket connection to the Inky relay.
This plan has two separate changes: the fix, then the rename. Put each in its own commit.

## Problem

Today, all Pi sessions for one OS user share a single socket and lock.
A helper on the old Railway origin rejects sessions that use `https://piinky.dev`.
After eight seconds, `/inky pair` shows **Helper unavailable**.

Most users have one origin. A second one appears when:

- The server address changes while an old Pi session stays open. This caused the bug.
- A developer uses `http://localhost:3000` and `https://piinky.dev` at the same time.
- A user sets `INKY_ORIGIN` to their own server in only some terminals.

## Fix: one bridge per origin

Give each origin its own bridge, Unix socket and lock under `~/.inky`, just as each origin has its own device profile.
Pi sessions with the same origin share one bridge. Each bridge exits when its last session closes.

- **File names:** Use `<hash>.sock` and `<hash>.lock`, where `<hash>` is the first 16 hex characters of the
  origin's SHA-256. The full 64 characters would exceed the 103-byte socket path limit for home paths longer
  than 27 bytes.
- **Upgrade:** Add a changelog line: "Close all Pi sessions before you update." Otherwise an old helper and a
  new bridge on the same origin share one device profile. The relay allows one connection per computer, so they
  disconnect each other in a loop, and both can write the profile.

**Scale:** The number of processes follows the number of origins, not Pi sessions. Fifty sessions on one origin
use one bridge. An idle helper uses about 24 MB on macOS.

**Rejected:** One bridge for many origins. It saves a process only in the rare case of two origins, but needs
separate phones, shares, retries and commands for each. A fault in one origin could affect the others.

## Rename: helper to Inky Bridge

"Helper" is too generic. Rename the local helper to **Inky Bridge** and `helper.ts` to `bridge.ts`. Also update:

- **User messages:** "Helper unavailable" and "Check the Inky helper" in `devices.ts` and `index.ts`.
- **CI:** `dist/helper.js` in `npm-publish.yml`. The fix also changes its `pi.sock` check.
- **Tests:** `test/helper.mjs` and its users, and the message match in `terminal.mjs`.
  The fix also changes the `pi.sock` path in `runtime.test.mjs`.
- **Docs:** `architecture.md`, `overview.md` and `device-pairing.md`. Replace "one helper per OS user" with
  "one bridge per origin".

## Acceptance

- Two origins under one home directory connect at the same time.
- Two sessions on one origin share one bridge.
- Each bridge exits when its own last session closes, and the other bridge stays online.

## Not in this plan

- **Version mismatch:** After an update, new sessions can still join an old bridge on the same origin. Add a
  protocol version to the socket name when the socket messages first change.
- **Share limit:** Each bridge allows 16 shared terminals. The next one sees only "Sharing stopped".
