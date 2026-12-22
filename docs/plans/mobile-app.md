# Inky mobile chat

**The Job** — Give mobile `/app` a full-screen Pi conversation and a terminal drawer.

**The Why** — Phone users want to resume Pi, switch between live terminals and use familiar chat controls without a trip through account settings.

**The Guardrail** — Pi controls access. Hide private content on blur or disconnect. Recheck access before display.
Never move drafts between terminals or grants. Never queue offline actions or resend uncertain commands.
Keep the first valid Ask User response final.

**Done means** — A phone user can link a computer, find a share, read replies, act with approval and switch terminals without losing the chat to account controls.

## Decisions

- **Interview depth** — Key decisions only.
- **Build mode** — Orchestrator. Workers and reviewers use `velocirouter/gpt-6.3-astra` at high effort.
- **Scope** — Mobile `/app` only. Keep the desktop dashboard and other routes unchanged.
- **Reference** — Follow Claude Mobile for navigation, chat layout and gestures. Keep Inky’s dark theme, cyan, type, pixel art and component style.
- **Design review** — Compare full screens before and after with identical sample data. Include desktop for parity.
- **Return** — Save explicit choices at any width, never on resize. Only mobile restores the last share after reload or restart. Scope it to the account and link. Never persist chat or drafts.
- **First visit** — Show Pair a computer without a link. Otherwise, show the terminal list with `/inky` instructions if no terminal is shared.
- **Pairing** — Reuse the [device pairing flow](device-pairing.md) in full screen. A link alone grants no terminal access.
- **Reset** — Restore only after fresh checks of the same sign-in, link and live share. Never open another share as a fallback. `agent`
- **Navigation** — Use a menu button and swipe drawer. Group shares by computer. Keep Account devices → Shared terminals reachable. `agent`
- **Chat** — Use one scroll area. Treat Markdown as untrusted text. Block raw HTML and automatic remote loads. `agent`
- **Reading position** — Pi keeps the same message ID from the first live update through save. On mobile, use the visible message ID and its vertical offset. Older Pi versions can omit IDs.

## Mobile layouts

### Pair a computer

Show this screen when the phone has no link. For another computer, choose **Pair a computer** in the drawer.

```text
┌────────────────────────────────┐
│ Pair a computer                │
├────────────────────────────────┤
│ Signed in as @alex             │
│                                │
│ In Pi, run /inky and choose    │
│ Link a phone.                  │
│                                │
│ Only scan a QR code from       │
│ your own Pi.                   │
│                                │
│         [Scan QR code]         │
├────────────────────────────────┤
│ Account devices              › │
│ Sign out                       │
└────────────────────────────────┘
```

**Account recovery** — No link or camera access is required to remove a lost device or sign out.
If the browser key is invalid, direct the user to **Account devices → Reset browser key and sign out**.
After reset, sign in and pair again. Other devices keep their links.

**Scan** — Ask for camera access only after the tap. Stop the camera after a scan, on exit or on blur.

```text
┌────────────────────────────────┐
│ ‹ Back       Scan QR code      │
├────────────────────────────────┤
│                                │
│       ┌──            ──┐       │
│                                │
│          Camera view           │
│                                │
│       └──            ──┘       │
│                                │
│ Fit the code inside the frame. │
└────────────────────────────────┘
```

**Verify** — Compare the account, both device IDs and all eight digits with Pi. Cancel if any value differs.

```text
┌────────────────────────────────┐
│ Compare with Pi                │
├────────────────────────────────┤
│ Account          @alex (#1234) │
│ Computer              a18c74b2 │
│ Phone                 c035a98d │
│                                │
│            48271963            │
│                                │
│ Do all details match Pi?       │
├────────────────────────────────┤
│      [Link this computer]      │
│            [Cancel]            │
└────────────────────────────────┘
```

- **Confirm in Pi:** After phone approval, replace the link button with “On your computer, press the key shown in Pi.” Keep Cancel available.
- **Linked:** Return to the terminal list. If the computer has no shares, show how to share a terminal with `/inky`.
- **Retry:** If the camera is blocked, explain how to allow access and retry. For an expired code, request a new QR code from Pi.

### Terminals and chat

**Terminal drawer** — Tap Menu or swipe to open. Tap a live terminal to switch chats.
Close the drawer to keep the current chat.

```text
┌────────────────────────────────┐
│ Shared terminals       [Close] │
├────────────────────────────────┤
│ Laptop                         │
│   A12   ● Live       ✓ Current │
│   B34   ● Live                 │
│                                │
│ Desktop              ○ Offline │
├────────────────────────────────┤
│ Pair a computer              › │
│ Account devices              › │
│ Sign out                       │
└────────────────────────────────┘
```

**Full-screen chat** — Only the conversation scrolls. Keep the access state and controls above the keyboard.

```text
┌────────────────────────────────┐
│ [Menu]    Laptop / A12  ● Live │
│            Control until 21:00 │
├────────────────────────────────┤
│             You: Run the tests │
│                                │
│ Pi                             │
│ ▸ Tool details                 │
│ All 12 tests passed.           │
│                                │
├────────────────────────────────┤
│ (Prompt Pi…                 ↑) │
└────────────────────────────────┘
```

- **Pi at work:** Show **■** to stop. Show **↑** to steer once there is text.
- **Ask User:** Replace the prompt with **View questions**. Open the questionnaire in a full-screen view.
- **Read-only:** Let readers view questions and previews, but not edit, submit or cancel.

**Questionnaire** — The form scrolls instead of the chat. Support up to eight questions, single or multiple choices,
previews, custom answers, per-question notes and a global note. Keep the focused field, **Submit answers** and
**Cancel questionnaire** reachable with the keyboard open. **Back** returns to chat without a response.
Only **Cancel questionnaire** sends a cancellation to Pi.

## Progress

Active: none · 8/8 tasks

### Slice 1 — Find, switch and resume terminals

The selected chat fills the phone screen. Account controls stay out of the conversation.

**Blocked by:** none

- [x] Adapt the scanner for full-screen use on first visit and from the drawer. Keep both approvals and retry options (services/inky-web).
- [x] Add the drawer with terminal IDs, live status and account actions. Keep device removal, key reset and sign-out accessible before pairing. Retain admin access (services/inky-web).
- [x] Show one active chat with all controls. Keep it active when the drawer closes or the layout changes (services/inky-web).
- [x] Restore the last valid choice. Handle first use, offline computers, removed shares and sign-in changes (services/inky-web).

**Verify:** Extend and run `make -C services/inky-server test-remote CASE=chat` locally.
Without a link or camera permission, remove a lost device and sign out. Test reset with an invalid browser key.
Test camera denial, cancellation and an expired QR code. Retry and approve on both devices.
Check that the list shows no private terminals. Start a second link from the drawer.
Switch terminals, close the drawer and reload. Only the last chat returns and still receives replies.
A new sign-in or removal of the share restores the list. Check the desktop dashboard at full width.

### Slice 2 — Read and direct Pi with one hand

The latest reply, access state and available actions stay in view as Pi works.

**Blocked by:** 1

- [x] Format Pi replies as Markdown with highlighted code. Distinguish user text and fold tool details. Follow new text only at the bottom (services/inky-web).
- [x] Keep the access state and prompt visible above the keyboard. Show Steer or Stop when available (services/inky-web).
- [x] Open Ask User in a scrollable full-screen form. Keep Back separate from cancellation (services/inky-web).
- [x] Compare full screens before and after at phone and desktop widths with the same local sample data (services/inky-web).

**Verify:** Extend the local mobile checks. Run `make -C services/inky-server test-remote`.
At phone width, reduce the viewport height. The prompt or **View questions** stays visible.
With no new messages, open the keyboard or approve control so the conversation panel shrinks.
If already at the bottom, the latest reply stays visible. If scrolled back, the reading position stays put.
With the keyboard open, expand a preview and reach the last note in an eight-question form.
Use Back and reopen the form. Pi must receive no response. Test submit and cancel on separate forms.
Verify that readers cannot act and that the first valid response closes the form on all devices.
Scroll back during a reply. Text stays in place. Expand tool activity. Check that code stays within the screen.

**Limitation:** If history cuts off an opening code fence, Markdown can misformat the rest of the reply because Pi does not mark individual messages as truncated.

**Limitation:** If the start of one very long reply falls out of history, the reading position within that reply can shift.

## Demo

After final verification, the agent runs `make -C services/inky-server test-remote CASE=demo` locally.
Use mobile Chrome, simulated login and an offline model. Link, send, reconnect, steer, answer, stop and revoke.
Keep a second terminal private. No deploy.
