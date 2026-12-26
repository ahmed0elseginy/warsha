<div align="center">

<img src="design/assets/mark.svg" width="88" alt="Warsha logo">

# Warsha · ورشة

**Run a team of coding agents as a workshop you can see.**

Each project is a factory, each agent a robot at its station, each task a crate moving down
the line from planning to shipped. Everything runs on your own computer, and you can follow
along from your phone.

[![CI](https://github.com/ahmed0elseginy/warsha/actions/workflows/ci.yml/badge.svg)](https://github.com/ahmed0elseginy/warsha/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-blue.svg)](LICENSE)
![Node.js 22.22+](https://img.shields.io/badge/node-22.22%2B-3c873a.svg)
![Status: pre-release](https://img.shields.io/badge/status-pre--release-c98a1b.svg)
![English and Arabic](https://img.shields.io/badge/i18n-English%20%C2%B7%20%D8%A7%D9%84%D8%B9%D8%B1%D8%A8%D9%8A%D8%A9-555.svg)

[Download](#download) · [What it does](#what-it-does) · [How it works](#how-it-works) ·
[Status](#status) · [Contributing](#contributing)

<br>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/home-light.png">
  <img src="docs/screenshots/home-dark.png" alt="Warsha's home screen: the factory floor with six agents at their stations, the agent list, and a question from the planner waiting for an answer" width="900">
</picture>

</div>

## Why Warsha

Running several coding agents at once is easy to start and hard to follow. Terminals pile
up, agents step on each other's files, and a question an agent asked an hour ago sits
unanswered. Warsha puts them in one workshop:

- **You see the work.** The factory floor draws only what the node reports: who is working,
  who is stuck, and what is waiting for you. A robot never looks busy when it isn't.
- **Agents can't collide.** Each task gets its own Git branch and folder, with checkpoints
  after every turn.
- **You stay in charge.** Agents start in *Supervised* mode. Risky commands wait for your
  approval, spending has caps, and a breaker stops an agent that runs away.
- **It's yours.** The node runs on your machine. Phones connect over your Wi-Fi, or from
  anywhere through a relay you host yourself, encrypted end to end.

## What it does

| | |
|---|---|
| **Real engines** | Claude Code, Codex and OpenCode, each agent with its own home and threads that survive restarts. A Demo engine lets you try everything without an AI account |
| **A production line** | Planning → Build → Test → Docs → Review → Shipped. The lead hands out work, agents message each other, and you approve before anything ships |
| **Review with the diff** | Read the change per turn or against the base branch, then merge, mark as shipped or open a pull request |
| **Questions and approvals** | Agents ask you when they need a decision, and every risky call waits in one place |
| **Guard rails** | Token caps, a breaker, permission modes, and an operating-system sandbox per agent on Linux |
| **Phones** | Pair with a QR code. Push notices, live previews of dev servers, and share links. An Android app pairs with the camera and shows notices while it is closed |
| **Memory** | Notes each project's agents keep, which you can read, correct and search. Secrets are removed before anything is saved |
| **Triggers** | Schedules and signed webhooks start work. Agents can call GitHub, Linear or any HTTPS API through Warsha without ever seeing the key |
| **Desktop app** | Keeps Warsha running in the tray, shows what is waiting, and asks before quitting while agents work |
| **Teams** | Invite someone with a one-time link. Each person gets a role (Viewer, Reviewer or Member) and only the projects you choose, and every message and decision says who made it |
| **Two languages** | English and Arabic, with a full right-to-left layout |

<table>
  <tr>
    <td width="28%" valign="top"><img src="docs/screenshots/phone.png" alt="Warsha on a phone: the factory floor and agent list with a tab bar"></td>
    <td valign="top"><img src="docs/screenshots/arabic.png" alt="Warsha in Arabic with the right-to-left layout"></td>
  </tr>
  <tr>
    <td align="center"><sub>At phone width</sub></td>
    <td align="center"><sub>In Arabic, right to left</sub></td>
  </tr>
</table>

## Download

Get Warsha for your system from the [latest release](https://github.com/ahmed0elseginy/warsha/releases/latest):

| System | File | Updates |
|---|---|---|
| Windows | `Warsha-Setup-<version>.exe` | Installs itself on restart |
| macOS, Apple silicon | `Warsha-<version>-arm64.dmg` | Tells you, and offers the download |
| macOS, Intel | `Warsha-<version>-x64.dmg` | Tells you, and offers the download |
| Linux | `Warsha-<version>-x86_64.AppImage` | Installs itself on restart |
| Debian, Ubuntu | `Warsha-<version>-amd64.deb` | Tells you, and offers the download |
| Android 10 and newer | `Warsha-<version>.apk` | Download the new file and open it |

Open it, and Warsha starts, pairs its own window and keeps running in the tray. The first-run
steps ask for a project folder, an engine and a crew. Pick **Demo** to try it without an AI
account. You need Git, and the engines you want to use (Claude Code, Codex or OpenCode), installed on
the computer.

**The first time you open it.** These builds are not signed yet, since signing needs paid Apple and
Microsoft developer accounts, so your system asks before running them:

- **Windows** says "Windows protected your PC". Click **More info**, then **Run anyway**.
- **macOS** says it cannot check the app. Open **System Settings → Privacy & Security**, scroll
  down and click **Open Anyway** next to Warsha. This is needed once.
- **Linux**: make the AppImage runnable (`chmod +x Warsha-*.AppImage`) and open it. AppImages
  need FUSE 2, which newer systems no longer install. If it says "AppImages require FUSE to
  run", install it once and open the AppImage again:
  - Fedora: `sudo dnf install fuse-libs`
  - Ubuntu 24.04 and newer: `sudo apt install libfuse2t64`
  - Ubuntu 22.04, Debian: `sudo apt install libfuse2`
  - Arch: `sudo pacman -S fuse2`

  Without FUSE, `APPIMAGE_EXTRACT_AND_RUN=1 ./Warsha-*.AppImage` also works: it unpacks
  itself into a temporary folder each time it starts, so it starts more slowly. On Debian and
  Ubuntu, the `.deb` needs no FUSE at all.

**On Android.** Open the `.apk` on the phone and allow your browser to install apps when
Android asks. Then open Warsha on the computer, go to **Devices**, and scan the code with the
app. For notices while the app is closed, install a
[UnifiedPush](https://unifiedpush.org) distributor such as ntfy; nothing goes through Google.
Every release is signed with one key, whose SHA-256 fingerprint is kept in
`packages/android/signing.sha256`.

## Run from source

You need **Node.js 22.22.2 or newer** (on the 24 line, 24.15 or newer) and Git.

```bash
git clone https://github.com/ahmed0elseginy/warsha.git
cd warsha
npm install
npm run build
```

Start the node:

```bash
npm run warsha -- serve
```

In a second terminal, ask for a one-time link and open it in a browser on the same computer:

```bash
npm run warsha -- open
```

`npm run warsha -- --help` lists every command. To run the desktop app from source instead:

```bash
npm run desktop
```

To make the installers for the system you are on, run `npm run build`, then
`npm run dist -w @warsha/desktop`. They land in `packages/desktop/release`. No C++ compiler is
needed: the database module comes with its binaries.

The Android app needs a JDK and the Android SDK. `npm run apk:debug -w @warsha/android`
builds one you can install on your own phone. [HANDOFF.md](HANDOFF.md), section 18, covers
signed releases.

## How it works

```mermaid
flowchart LR
  subgraph computer["Your computer"]
    node["Warsha node<br/><sub>events in SQLite · Git worktrees · guard rails</sub>"]
    engines["Claude Code · Codex · OpenCode · Demo"]
    node <--> engines
  end
  web["Web app"] <-->|"WebSocket, signed"| node
  desktop["Desktop app"] --> node
  phone["Phone"] <-->|"same Wi-Fi"| node
  phone <-->|"end to end encrypted"| relay["Your relay"] <--> node
```

- **The node is the only thing that decides.** It keeps an event log per project and turns it
  into state. Every app, the factory floor included, only draws that state and sends
  commands. Nothing in a client orchestrates.
- **Every device is paired**, with its own key and a scope: watch, or operate.
- **Nothing depends on a hosted service.** The relay is a small program you run yourself, and
  it only ever sees encrypted traffic.

## Status

Warsha is a ground-up rebuild, done in 14 stages. Each stage ends with something that runs
and is tested on Linux, macOS and Windows.

| Stage | | |
|---|---|---|
| 1–7 | Foundation, engines, Git isolation, messaging, web app with the factory floor, guard rails | Done |
| 8–9 | Same-network access, relay and many devices | Done |
| 10 | Memory | Done |
| 11 | Triggers and integrations | Done |
| 12 | Desktop app, installers and updates | Done, unsigned for now |
| 13 | Mobile app | Android released in 0.1.1, now 0.1.3. iPhone waits |
| 14 | Extras: more engines, backup and the command line, files view, skills, voice, teams | In progress: OpenCode, backup, the command line, Files, skills, tool servers and teams are built. Voice, more languages and running on a server wait |

[HANDOFF.md](HANDOFF.md) records every decision and lists what each stage does and its limits.
[docs/16-rebuild-plan.md](docs/16-rebuild-plan.md) is the full plan.

## Repository layout

| Path | What is in it |
|---|---|
| [`packages/contracts`](packages/contracts) | The shared schemas: every command, event and message |
| [`packages/model`](packages/model) | How events become state |
| [`packages/node`](packages/node) | The headless core, the engines and the `warsha` command |
| [`packages/client-runtime`](packages/client-runtime) | Connection and state for every client |
| [`packages/web`](packages/web) | The web app: React, Vite and plain CSS |
| [`packages/relay`](packages/relay) | The self-hosted relay |
| [`packages/desktop`](packages/desktop) | The Electron shell |
| [`packages/android`](packages/android) | The Android app |
| [`design/`](design) | Every screen's mock-up, the design system, the identity and the factory simulation |
| [`docs/`](docs/00-README.md) | The rebuild plan, the identity brief, the product direction, and notes on the app this replaces |

## Development

```bash
npm run check
```

This runs the type checker, the linter and all the tests, the same as CI.

The design lives in [`design/`](design). Open [design/index.html](design/index.html) in a
browser to see every screen at desktop and phone width, in light and dark, along with the
design system, the identity and a factory simulation with up to 50 agents. To change it, edit a page
in `design/` or `system.css`, then run `python3 build.py` there to rebuild `index.html`.
Code follows those mock-ups: a new screen is drawn and agreed on first.

## Contributing

Issues and pull requests are welcome. Before you start something large, open an issue so we
can agree on the shape first. Read [HANDOFF.md](HANDOFF.md) for the rules the code follows,
and run `npm run check` before you push.

## License

[Apache License 2.0](LICENSE).
