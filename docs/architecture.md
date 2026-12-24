# How Pi communicates with the mobile app

**Pi runs on your computer.** The phone displays the same session. The relay passes encrypted messages between them.

```text
  Your computer                   Inky server             Your phone
┌──────────────────────┐        ┌─────────────┐        ┌─────────────┐
│ Pi A ──┐             │        │             │        │             │
│        ├──► Helper ──┼──WSS──►│    Relay    │◄──WSS──┼── Web app   │
│ Pi B ──┘      ▲      │        │             │        │      ▲      │
└───────────────┼──────┘        └─────────────┘        └──────┼──────┘
                │                                             │
                └─────────── End-to-end encrypted ────────────┘
```

Arrows show who opens each secure WebSocket (WSS). Both connections carry traffic in both directions.
The phone needs no direct access to your computer.

## All components

```text
    ┌─ Computer ──────────────────────────────────────────┐
    │ ┌─ Pi session (one or more) ──────────────────────┐ │
    │ │ ┌─────────────┐             ┌─────────────────┐ │ │       ┌───────────┐
    │ │ │  Extension  │◄───────────►│        Pi       ├─┼─┼──────►│ Model API │
    │ │ └──────┬──────┘             └─────────────────┘ │ │       └───────────┘
    │ └────────┼────────────────────────────────────────┘ │
    │          │ Unix socket                              │
    │   ┌──────▼──────┐             ┌─────────────────┐   │
┌───┼──►│    Helper   │◄───────────►│    Key store    │   │
│   │   └──────┬──────┘             └─────────────────┘   │
│   └──────────┼──────────────────────────────────────────┘
│              │ WSS
│   ┌─ Server ─┼──────────────────────────────────────────┐
│   │   ┌──────▼──────┐             ┌─ Go server ─────┐   │       ┌───────────┐
│   │   │    nginx    ├────────────►│       Auth      ├───┼──────►│   GitHub  │
│   │   └──────▲──────┘             │     Pairing     │   │       └───────────┘
│   │          │                    │     Presence    │   │
│   │          │                    │      Relay      │   │
│   │          │                    └────────┬────────┘   │
│   │          │                             │            │
│   │          │                    ┌────────▼────────┐   │
│   │          │                    │      SQLite     │   │
│   │          │                    └─────────────────┘   │
│   └──────────┼──────────────────────────────────────────┘
│ HPKE         │ HTTPS + WSS
│   ┌─ Phone ──┼──────────────────────────────────────────┐
│   │   ┌──────┴──────┐             ┌─────────────────┐   │
└───┼──►│   Web app   │◄───────────►│ Browser storage │   │
    │   └─────────────┘             └─────────────────┘   │
    └─────────────────────────────────────────────────────┘
```

The HPKE line on the left is the end-to-end encryption. The server forwards this traffic but cannot read it.

| Part            | Job                                                              |
| --------------- | ---------------------------------------------------------------- |
| Extension       | Shows the `/inky` menu, reads chat, runs approved commands       |
| Pi              | Runs the session and tools. Works without Inky                   |
| Model API       | Answers the model calls that Pi makes                            |
| Helper          | Tracks shares and grants, encrypts snapshots, decrypts commands  |
| Key store       | Keeps the device key of the computer                             |
| nginx           | Serves the web app and forwards `/api` to the Go server          |
| Auth            | Handles GitHub sign-in and sessions                              |
| Pairing         | Links and removes devices                                        |
| Presence        | Tracks which computers are online                                |
| Relay           | Forwards encrypted frames between helper and phone               |
| SQLite          | Stores users, devices and links                                  |
| Web app         | Shows terminals, decrypts snapshots, encrypts commands           |
| Browser storage | Keeps the device key of the phone and the outstanding request ID |

Both network connections start from the devices. nginx passes both WebSockets to the Go server, where the relay joins them.
All endpoints below start with `/api/v1`.

| Endpoint              | Opened by | Purpose                                       |
| --------------------- | --------- | --------------------------------------------- |
| `WSS /pair/presence`  | Helper    | Online status and all encrypted phone traffic |
| `WSS /pair/computer`  | Helper    | Link a phone, or manage links                 |
| `WSS /pair/phone`     | Phone     | Link this browser after the QR scan           |
| `WSS /pair/remote`    | Phone     | View one computer and send commands           |
| `POST /pair/confirm`  | Phone     | Confirm the link                              |
| `POST /pair/presence` | Phone     | List online computers                         |
| `POST /pair/devices`  | Phone     | List or remove devices                        |
| `/auth/*`             | Phone     | GitHub sign-in, session and sign-out          |

## One helper per origin

Pi sessions that use the same `INKY_ORIGIN` share one helper. It exits when its last session closes.

```text
┌─ Terminal A ─────┐
│ Pi + extension   ├──┐
└──────────────────┘  │ ~/.inky/<hash>.sock ┌──────────┐   One WebSocket
                      ├────────────────────►│  Helper  ├──────────────────► Relay
┌─ Terminal B ─────┐  │     Unix socket     └──────────┘
│ Pi + extension   ├──┘
└──────────────────┘
```

| Component                | What it keeps                                   |
| ------------------------ | ----------------------------------------------- |
| Pi process               | Session, files, tools, model credentials        |
| Helper (one per origin)  | Active shares and control grants                |
| Relay                    | Account and device links, no chat history       |
| Browser                  | Current view in memory, device key in IndexedDB |

The helper uses the OS credential store where available.
The extensions and helper exchange newline-delimited JSON through a private Unix socket.

## Who can see or control a terminal?

```text
Link phone ───► Private ───► Read-only ───► Control
                                 ▲             │
                                 └─────────────┘
                                 F6 or 12 hours
```

- **Link phone:** Scan the QR code, match the account, device IDs and eight digits, then confirm on both devices.
- **Private:** No phone can see the terminal, even when the computer is online.
- **Read-only:** After you share from Pi, all linked, signed-in phones can read.
- **Control:** One phone that you approve can also send commands.

**Control lets the phone direct Pi to run commands and change files with your permissions.**
Control requires Pi 1.10.0. Other versions allow read-only sharing.
See [Device setup](device-pairing.md) and [Terminal access](overview.md).

## How the devices connect

```text
  Helper                         Relay                         Browser
     │                             │                              │
     │──── Open /presence ────────►│                              │
     │◄─── Random challenge ───────│                              │
     │──── Signed challenge ──────►│ Verify device                │
     │◄─── Online ─────────────────│                              │
     │                             │◄──── Open /remote ───────────│
     │◄─── Request a view ─────────│◄──── Select computer ────────│
     │                             │                              │
     │◄─────── Authenticate fresh keys through the relay ────────►│
     │──── Encrypted snapshot ────►│──── Encrypted snapshot ─────►│
     │◄─── Encrypted command ──────│◄─── Encrypted command ───────│
```

These paths use the prefix `/api/v1/pair`. The helper uses `/computer` to link and manage devices.
The Pi extension shows the QR code and collects the approval.
The helper signs the challenge, origin, account and computer ID.

### What can the relay read?

```text
Helper                      Relay                       Browser
  │◄──── TLS connection ─────►│◄──── TLS connection ──────►│
  │                           │                            │
  │◄──────────── End-to-end encryption (HPKE) ────────────►│
  │   Encrypt                 │ Forward           Decrypt  │
```

- **Visible to the relay:** Account and device IDs, message sizes and times.
- **Private to the endpoints:** Hostnames, terminal names, chat, questions and commands.

The helper and browser use device keys and the confirmed link to authenticate fresh P-256 ECDH keys.
Hybrid Public Key Encryption (HPKE) protects message content. Trust the web app host: its JavaScript can read decrypted text.

## How a reply reaches the phone

**The phone gets a snapshot, not a copy of the terminal screen.**

```text
Pi ────► Extension ────► Helper ────► Relay ────► Phone
events   collect         encrypt      forward     decrypt
```

The extension collects chat text from `message_update` and `message_end`.
It collects tool status from `tool_execution_start` and `tool_execution_end`.

| Snapshot includes                             | Snapshot omits                       |
| --------------------------------------------- | ------------------------------------ |
| Up to 24 recent messages on the active branch | Model reasoning and skill expansions |
| Last eight tool statuses                      | Raw tool arguments and results       |
| Run status, questions and controls            | Terminal pixels and escape sequences |

The phone can see messages from before you shared the terminal.
Chat and any open question share about 10 KB, so Inky can shorten long messages or show fewer than 24.

## How a phone command reaches Pi

```text
Phone               Helper             Extension
  │── Command ────────►│── Command ───────►│
  │◄─ Challenge ───────│◄─ Ready ──────────│
  │── Confirm ────────►│── Confirmed ─────►│ Act
  │◄─ Receipt ─────────│◄─ Result ─────────│
```

The helper checks the control grant, request ID, deadline and run. The extension checks the state of Pi.

The challenge proves that the same phone connection is still live just before Pi acts.
If a check fails, Pi does not act. The receipt says `rejected`, or `uncertain` if the connection was lost.

**Accepted does not mean complete.** The receipt confirms the command. Later snapshots show the result.

| Action | Effect in Pi                                                     |
| ------ | ---------------------------------------------------------------- |
| Prompt | Start a run with `pi.sendMessage()`. Desk input hooks do not run |
| Steer  | Apply instructions at a turn boundary                            |
| Stop   | Call `ctx.abort()` without undoing prior work                    |
| Answer | Submit a response to the Ask User extension                      |

## What happens after a disconnect?

- **Pi** continues on your computer.
- **The phone** reconnects, passes the access check, agrees fresh keys and gets the current snapshot. Inky does not replay events.
- **If a receipt is missing,** check the conversation before you retry. Pi may have acted already.

The browser tab retains the outstanding request ID, not the command text.
Inky does not queue offline commands, resend uncertain commands or extend control after a reconnect.

| Helper connection   | Limit                           |
| ------------------- | ------------------------------- |
| WebSocket handshake | 5 seconds                       |
| No ping from relay  | Close after 15 seconds          |
| Retry delay         | 1, 2, 4, 8, 16, then 30 seconds |
| Random extra delay  | Up to 500 ms per attempt        |

| Phone connection | Limit                       |
| ---------------- | --------------------------- |
| Helper heartbeat | Every 4 seconds             |
| No valid update  | Reconnect after 10 seconds  |
| Retry delay      | 1, 2, 4, 8, then 10 seconds |

A session switch, reload, Pi exit or loss of the helper ends the share. A new share requires approval.
The phone cannot run Pi if your computer sleeps.
