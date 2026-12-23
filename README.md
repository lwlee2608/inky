# Inky

[![npm](https://img.shields.io/npm/v/@lwlee2608/pi-inky)](https://www.npmjs.com/package/@lwlee2608/pi-inky)
[![CI](https://github.com/lwlee2608/inky/actions/workflows/npm-publish.yml/badge.svg?branch=main)](https://github.com/lwlee2608/inky/actions/workflows/npm-publish.yml)
[![MIT license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**Leave your desk without leaving your [Pi](https://pi.dev) session.** Inky puts the Pi coding agent on your phone.
Follow live replies, send prompts, and steer or stop a run from your phone browser. Pi stays on your computer.

![A Pi session in a terminal and the same live session on a phone](services/inky-pi/assets/preview.png)

- **Nothing to host.** Use [piinky.dev](https://piinky.dev) in your phone browser. No VPN, tunnel or app to install.
- **End-to-end encrypted.** The relay cannot read your chat or commands.
- **Private by default.** You choose which terminals to share, and you approve control at your desk.

## Quick start

You need Pi on macOS or Linux, Node.js 22.19 or later and a GitHub account.

1. Install the extension on your computer:

   ```sh
   pi install npm:@lwlee2608/pi-inky
   ```

2. Start Pi, run `/inky` and choose **Link a phone**.
3. On your phone, open [piinky.dev/app](https://piinky.dev/app), sign in with GitHub and scan the QR code.
4. Check that the details match on both screens, then confirm on your phone and in Pi.
5. In Pi, choose **Share this terminal**. Your session appears on your phone.

![Link your phone, pick a terminal, then steer or stop Pi](services/inky-pi/assets/steps.png)

**Phone control works only on Pi 1.10.0 for now.** On other versions, you can read but not prompt, steer or stop.
The [extension guide](services/inky-pi/README.md) shows how to switch versions, and covers commands, privacy and
troubleshooting.

> **A phone with control can ask Pi to run commands and change files with your permissions.**
> Approve only a phone you trust. Press **F6** in Pi to withdraw control.

## How it works

Pi runs on your computer, and your phone shows the same session. A relay passes encrypted messages between them. The
web app decrypts the messages in your phone browser, so use only a web app you trust.

See the [architecture](docs/architecture.md) for diagrams and what the relay can read.

## Learn more

- [Extension guide](services/inky-pi/README.md): setup, commands, privacy and troubleshooting.
- [Overview](docs/overview.md): everything that you can do from your phone, and its limits.

Found a bug or have an idea? [Open an issue](https://github.com/lwlee2608/inky/issues). For a security problem, use
[a private report](https://github.com/lwlee2608/inky/security/advisories/new).

## License

[MIT](LICENSE)
