# Follow and control Pi from a phone

Use Inky to leave a run at your desk, answer Pi on your phone and return to the same conversation. Keep Pi running
and the computer awake. Inky does not start a new Pi session or provide a remote shell.

**Control lets the phone direct Pi to run commands and read or change files with your permissions.** Only approve a
phone you trust. Anyone with a GitHub account can sign in. Each account sees only its own linked computers.

## Try it without credentials

Use the [local demo prerequisites](device-pairing.md#try-the-automated-demo-first). From this repository's root:

```sh
pnpm -C services/inky-pi install --frozen-lockfile
pnpm -C services/inky-web install --frozen-lockfile
make -C services/inky-server test-remote
```

The check uses temporary Pi homes, simulated GitHub sign-in, mobile Chrome profiles and an offline test model.
Use `CASE=demo` for just the combined workflow or `CASE=questions` for the Ask User races. Both load the real
Ask User extension. The demo follows a reply, sends a prompt, loses the connection before the receipt, reconnects
without a duplicate, steers, answers and stops. It keeps another terminal private and checks that the forgotten
phone cannot reconnect.

## Link once, then share a terminal

1. [Set up Inky and pair the browser](device-pairing.md#local-setup-outside-the-demo). Run `/inky` and choose **Link a phone**.
   Scan the QR. If the account, device IDs and eight digits match, tap **Link this computer** on your phone,
   then press **Enter in Pi**. Use the same trusted HTTPS web origin on both devices. **Online** alone gives no terminal access.
2. Start interactive Pi with Inky in the project you want to work on. For control, use Pi 1.10.0, the version
   installed above. Other versions get read-only sharing. To include optional
   [Ask User](https://github.com/lwlee2608/pi-extensions/tree/11cd173dbdceda6efeda663d333381b1d32908c7/packages/ask-user)
   forms, load the pinned extension alongside Inky. For example, from your project directory, set `INKY` to
   the absolute path of this checkout and use your own `INKY_ORIGIN`:

   ```sh
   export INKY_ORIGIN=https://inky.example.com
   "$INKY/services/inky-pi/node_modules/.bin/pi" \
     -e "$INKY/services/inky-pi/src/index.ts" \
     -e "$INKY/services/inky-pi/node_modules/pi-extensions/packages/ask-user/src/index.ts"
   ```

   Omit the second `-e` if you don't need questions or already load a compatible Ask User. Don't load two copies.
   The npm release `@lwlee2608/pi-ask-user@0.5.0` lacks the full questionnaire events and stays desk-only.
3. Every terminal starts private. Optionally use `/name` to name this one. Run `/inky` and choose
   **Share this terminal**, or press Enter at **Phone linked**. Select **Read-only**
   or match the phone ID to **This browser** under **Account devices** in Inky and confirm control for up to 12 hours.
   The phone can be offline when you approve it. Check the terminal's share ID, controller and deadline before leaving.
4. On the phone, open **Shared terminals**. Tap a terminal under the computer’s hostname. If two computers share
   a hostname, use the short device ID. If terminal names repeat, match the `#` ID. Tap another share to switch.
   **Every signed-in phone linked to this computer** can read this share, even if you link it later.
   Only the approved phone can act.

Use ↑ and ↓ to move, Enter to select and Esc to cancel. The shortcuts `/inky pair`, `/inky share`,
`/inky unshare` and `/inky forget` also work.

## Follow and direct a run

- **Read:** See live replies, up to 24 recent user and assistant messages on the active branch, including text from
  before sharing, and the last eight tool statuses. A line below the phone chat shows when Pi is
  **Working**, **Thinking** or **Compacting**.
  Inky marks shortened history. It omits model reasoning, skill expansions, raw tool arguments and results.
  Check chat and previews for sensitive information before sharing.
- **Prompt:** While Pi is idle, enter text and tap **↑**. Pi sends it to the model as user input, not as
  a slash command. Phone prompts bypass desk input hooks. A virtual model router may treat one as a continuation.
- **Steer:** While Pi runs, enter a change of direction and tap **↑**. Wait for **Steer accepted** at the next turn boundary.
  If Pi cannot take it in time, check the run before trying again.
- **Stop:** Tap **■** to interrupt the current run. This does not undo work. Inky can refuse a command during compaction,
  a blocking dialog, or when desk drafts or queued text are at risk. After a desk steer or follow-up, use Escape
  at the desk instead. Pi does not expose all queued extension messages. Let Pi process them before using Stop.
  Use one device at a time to start a run and wait for desk commands and cleanup to finish. See the
  [Pi compatibility notes](plans/remote-control.md#slice-3--start-a-run-from-the-phone).

## Answer Ask User

A supported live form replaces the phone's prompt controls. Linked readers can also see questions and previews,
not your draft answers. Expand **Preview** to read the option's text. For each question choose one option or type
an answer. With checkboxes you can select several options and add custom text. Add optional question notes or a
batch-wide global note. Tap **Submit answers** for the whole form, or **Cancel questionnaire** to cancel it for
both devices. Cancellation tells Pi you cancelled; it does not stop the run.

You can still answer or cancel at the desk. **The first valid submission wins.** Ask User does not combine partial
answers from different devices. Closed forms disappear, and a late response cannot answer even an identical next
question. Pi receives the result as tool output. It is not copied into Inky chat, but Pi may discuss it in a reply.

Use the desk for other dialogs, unsupported forms and forms larger than 10,000 encoded bytes including previews.
If Inky asks you to shorten a response, use less text or answer locally. Each response is limited to 1,000 encoded
bytes including selections and notes. Prompt and steer text have the same byte limit. Inky never cuts an answer to fit.

## Recover or end access

- **Connection lost:** Inky rechecks access and refreshes from live Pi. It does not queue commands offline or
  replay an uncertain command. An uncertain result can mean Pi already acted. Check chat or the desk first.
  Unsent form entries do not survive a disconnect. Reconnecting never extends approval.
- **Sign-out or login expiry:** Reads and commands stop. Signing back in on the same linked browser can restore
  control until the original deadline. Sign-out does **not** revoke a phone.
- **Withdraw control:** Press **F6** in Pi, even while Ask User owns the editor. This keeps read access and the
  desk form open. In `/inky`, choose **Withdraw control** or use **Change access** to renew or replace approval.
- **Stop sharing:** Choose **Stop sharing** in `/inky`. A session switch, reload, exit or loss of the local helper
  also ends the share. A new share needs new approval.
- **Lost phone:** Choose **Forget a phone** in `/inky` to unlink it from this computer, or
  [remove the device from the account](device-pairing.md#reconnect-or-remove-a-device).
  Linking it again does not restore approval. Revocation cannot erase information already received.

## What stays private

The original Pi process keeps the session, files, tools and model credentials. One local helper per OS user
connects the terminals to the Go relay through one outbound connection. The helper uses `~/.inky` and the OS
credential store where available. The browser keeps its private device key in IndexedDB. Keep both profiles safe.

The browser and helper authenticate fresh encryption keys with their device keys and confirmed link. The relay
can see account and device identities, traffic timing and sizes. It cannot see hostnames, terminal names, chat,
questions or commands. The server stores GitHub usernames and IDs, device links, sign-up dates, last visits and
active days. Admins can list usernames and visit data. Server logs record IP addresses, browser user agents and
request times.
**Trust the web app host:** its JavaScript can read decrypted text and use the browser's keys. Inky keeps no
additional chat history. The browser tab stores an outstanding request ID to match a receipt, not command text.
