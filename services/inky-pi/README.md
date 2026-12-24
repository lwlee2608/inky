# Inky: remote control for Pi from your phone

Leave your desk without leaving your [Pi](https://pi.dev) session. Scan a QR code, then follow live replies,
send prompts, and steer or stop the Pi coding agent from your phone browser. Pi stays on your computer.

![A Pi session in a terminal and the same live session on a phone](https://raw.githubusercontent.com/lwlee2608/inky/main/services/inky-pi/assets/preview.png)

- **Nothing to host.** No server, VPN or tunnel to set up, and no app to install on your phone.
- **Your real session.** Inky follows the Pi terminal you already have open, with the same chat, files and tools.
- **End-to-end encrypted.** The relay cannot read your chat or commands. See [Privacy](#privacy) for the limits.
- **Private by default.** You choose which terminals to share.
- **You approve control at your desk.** It goes to one phone for up to 12 hours. Press **F6** to withdraw it.
  Control currently needs Pi 1.10.0. See [Install](#install).

## Install

```sh
pi install npm:@lwlee2608/pi-inky
```

Start Pi or run `/reload` in an open session. Keep Pi open and your computer awake.

You need macOS or Linux, Node.js 22.19 or later and a GitHub account to sign in.
**Phone control works only on Pi 1.10.0 for now.** On other versions, including the newer 1.11.0, phones can read
but not prompt, steer or stop. If you installed Pi with npm, you can switch to 1.10.0:

```sh
npm install -g @earendil-works/pi-coding-agent@1.10.0
```

Then quit and restart Pi. `/reload` does not change the version.

## Get started

![Link your phone, pick a terminal, then steer or stop Pi](https://raw.githubusercontent.com/lwlee2608/inky/main/services/inky-pi/assets/steps.png)

### 1. Link your phone

1. On your phone, open [piinky.dev/app](https://piinky.dev/app) and sign in with GitHub.
2. In Pi, run `/inky` and choose **Link a phone**.
3. In Inky, tap **Scan QR code** and scan your terminal. The code expires after two minutes. Keep it private.
4. Compare the GitHub account, both device IDs and all eight digits. If they match, tap **Link this computer**
   on your phone, then press **Enter** in Pi. If anything differs, press **Esc**.

### 2. Share a terminal

1. Press **Enter** at **Phone linked**, or run `/inky` and choose **Share this terminal**.
2. Choose **Read-only** for your first share. To grant control, open **Account devices** on your phone, match the ID
   next to **This browser** to the phone ID in Pi, and approve that phone for up to 12 hours.
3. On your phone, open **Shared terminals** and select the terminal. If it says **Untitled**, run
   `/name Release checklist` in Pi to give it a name.

**Online** means your computer is connected, not that a terminal is shared.

### 3. Prompt, steer or stop

> **A phone with control can ask Pi to run commands and change files with your permissions.**
> Approve only a phone you trust. Press **F6** in Pi to withdraw control and keep read access.
> Run `/inky unshare` to stop all access to this terminal.

These actions need control. If you chose **Read-only**, run `/inky share` and approve your phone first.

Send a prompt while Pi is idle, or steer it during a run. Tap **Stop** to interrupt the run.
Stop does not undo changes.

Dialogs and questions from other extensions stay at your desk. The current npm release of
`@lwlee2608/pi-ask-user` (0.5.0) does not support answers from the phone yet.

Inky does not send notifications. To get an alert when Pi needs you, add
[pi-notify](https://pi.dev/packages/@lwlee2608/pi-notify).

## Commands

| In Pi | Action |
| --- | --- |
| `/inky` | Open the menu and check access. |
| `/inky pair` | Link a phone browser. |
| `/inky share` | Share this terminal or change access. |
| `/inky unshare` | Stop access without a new scan next time. |
| `/inky forget` | Unlink a phone from this computer. |

## Privacy

- **All linked phones can read a shared terminal,** including phones you link later. They can see up to 24 recent
  messages, even from before the share, plus tool status, supported questions and previews. Check for sensitive
  text first.
- **Never sent to a phone:** model reasoning, raw tool arguments and tool results.
- **The Inky server stores** your GitHub username and ID, device IDs and links, sign-up date, last visit and number
  of active days. The service operator can see these.
- **Server logs record** IP addresses, browser versions and request times.
- **The relay can see** traffic sizes and times, but not chat, commands or computer names.
- **The web app can read decrypted messages** in your phone browser. Use only a web app you trust.
- **On your computer,** Inky stores device data in `~/.inky` and uses the OS credential store when available.
  Linked browsers can see your computer name even when no terminal is shared.

## Troubleshooting

- **No terminal on the phone:** Run `/inky share` in the right terminal. Reload, exit and session changes end a share.
- **No camera or expired code:** Allow camera access in your phone browser and run `/inky pair` again.
- **Phone no longer linked:** Use the same browser as before. On iPhone, Safari and the home-screen app need separate links.
- **Connection lost:** Check chat before you resend a prompt. Pi may already have acted on it.
- **Lost phone:** Use **Account devices → Remove** from another browser. Sign-out alone does not revoke access.

To use another trusted Inky server, set `INKY_ORIGIN` to its HTTPS origin without a path or trailing slash.
Restart Pi in each terminal that needs it and open the same address on your phone. Other sessions can stay open.

To uninstall, run `pi remove npm:@lwlee2608/pi-inky`.
