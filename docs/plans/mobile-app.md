# Inky mobile chat

**The Job** — Give mobile `/app` a full-screen Pi conversation and a terminal drawer.

**The Why** — Phone users want to resume Pi, switch between live terminals and use familiar chat controls without a trip through account settings.

**The Guardrail** — Pi controls access. Hide private content on blur or disconnect. Recheck access before display.
Never move drafts between terminals or grants. Never queue offline actions or resend uncertain commands.
Keep the first valid Ask User response final.

**Done means** — A phone user can link a computer, find a share, read replies, act with approval and switch terminals without losing the chat to account controls.

## Decisions

- **Interview depth** — Key decisions only.
- **Scope** — Mobile `/app` only. Keep the desktop dashboard and other routes unchanged.
- **Reference** — Follow Claude Mobile for navigation, chat layout and gestures. Keep Inky’s dark theme, cyan, type, pixel art and component style.
- **Design review** — Compare full screens before and after with identical sample data. Include desktop for parity.
- **Return** — Remember the last share ID across reloads and browser restarts. Scope it to the account and link. Never persist chat or drafts.
- **First visit** — Show the terminal list. Offer Scan QR code without a link, or `/inky` instructions without a share. `agent`
- **Reset** — Restore only after fresh checks of the same sign-in, link and live share. Never open another share as a fallback. `agent`
- **Navigation** — Use a menu button and swipe drawer. Group shares by computer. Keep Account devices → Shared terminals reachable. `agent`
- **Chat** — Use one scroll area. Treat Markdown as untrusted text. Block raw HTML and automatic remote loads. `agent`

## Mobile layouts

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
│ Account devices              › │
│ Sign out                       │
└────────────────────────────────┘
```

**Full-screen chat** — Only the conversation scrolls. Keep the access state and controls above the keyboard.

```text
┌────────────────────────────────┐
│ [Menu]    Laptop / A12  ● Live │
├────────────────────────────────┤
│             You: Run the tests │
│                                │
│ Pi                             │
│ ▸ Tool details                 │
│ All 12 tests passed.           │
│                                │
├────────────────────────────────┤
│ ✓ Control approved             │
│ [Prompt Pi…]     [Send prompt] │
└────────────────────────────────┘
```

- **Pi at work:** Replace Send prompt with Steer and Stop.
- **Ask User:** Replace the prompt with the question, choices and Answer button.
- **Read-only:** Show the access state without action controls.

## Progress

Active: 1 · 0/6 tasks

### Slice 1 — Find, switch and resume terminals

The selected chat fills the phone screen. Account controls stay out of the conversation.

**Blocked by:** none

- [ ] Add the drawer with terminal IDs, live status, device links and account actions. Retain admin access (services/inky-web).
- [ ] Show one active chat with all controls. Keep it active when the drawer closes or the layout changes (services/inky-web).
- [ ] Restore the last valid choice. Handle first use, offline computers, removed shares and sign-in changes (services/inky-web).

**Verify:** Extend and run `make -C services/inky-server test-remote CASE=chat` locally.
Switch terminals, close the drawer and reload. Only the last chat returns and still receives replies.
A new sign-in or removal of the share restores the list. Check the desktop dashboard at full width.

### Slice 2 — Read and direct Pi with one hand

The latest reply, access state and available actions stay in view as Pi works.

**Blocked by:** 1

- [ ] Format Pi replies as Markdown with highlighted code. Distinguish user text and fold tool details. Follow new text only at the bottom (services/inky-web).
- [ ] Keep the access state and prompt visible above the keyboard. Show Steer, Stop or Ask User when available (services/inky-web).
- [ ] Compare full screens before and after at phone and desktop widths with the same local sample data (services/inky-web).

**Verify:** Extend the local mobile checks. Run `make -C services/inky-server test-remote`.
At phone width, reduce the viewport height. The prompt stays visible. Ask User replaces it. Readers cannot act.
Scroll back during a reply. Text stays in place. Expand tool activity. Check that code stays within the screen.

## Demo

After final verification, the agent runs `make -C services/inky-server test-remote CASE=demo` locally.
Use mobile Chrome, simulated login and an offline model. Link, send, reconnect, steer, answer, stop and revoke.
Keep a second terminal private. No deploy.
