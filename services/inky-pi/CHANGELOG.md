# Changelog

## [Unreleased]

- Fix `/inky` when another Pi session uses a different Inky server. Each server address now has its own connection.
- Rename the local helper to Inky Bridge.
- Close all Pi sessions before you update. Old and new sessions cannot share a connection.

## [0.1.2]

- Rewrite the README with screenshots, clearer privacy details and the Pi version that phone control needs.

## [0.1.1]

- Connect to Inky at https://piinky.dev. Sign in and link your phone again at the new address.

## [0.1.0]

- Link a phone to Pi with a QR code and choose which terminals to share.
- Follow live replies and tool activity from a phone browser.
- Approve one phone to send prompts, steer Pi, answer supported questions or stop a run.
