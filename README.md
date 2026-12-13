# Warsha — ورشة

Warsha ("workshop") is a planned app for running a team of coding agents as a living factory:
each project is a factory, each agent is a robot at a station, and each task is a crate that
moves along a production line. It is a rebuild from scratch that takes the idea of Munder
Difflin, the architecture lessons of T3 Code, and its own identity.

**Status on 2026-12-13: design finished, stages 1 to 11 of 14 built, stage 12 under way.** There is a node, agents
on real engines, a branch and folder per task, a line of stages, and a web app with the
factory floor, with token caps, a breaker and a sandbox for agents on Linux. Phones pair by
QR code, on the same Wi-Fi or from anywhere through a relay the owner runs, end to end
encrypted; they get push notices, preview dev servers and share them by link. Agents keep a
memory per project that the owner can read, correct and search, schedules and webhooks send work to
them, and they can use GitHub, Linear or another API through Warsha without
ever seeing its key. A desktop app keeps Warsha running in the tray.
[HANDOFF.md](HANDOFF.md) sections 7 to 16 list what exists and its limits.

## Run it

Needs Node.js 22.12 or newer.

```bash
npm install
```

```bash
npm run build
```

```bash
npm run warsha -- serve
```

In a second terminal, ask for a link and open it in a browser on the same computer:

```bash
npm run warsha -- open
```

The first-run steps ask for a project folder, an engine and a crew. The Demo engine needs no
AI account. `npm run warsha -- --help` lists the other commands.

Or run the desktop app, which starts Warsha itself, pairs its own window and keeps working in
the tray when the window is closed:

```bash
npm run desktop
```

There are no installers yet; they come with the second half of stage 12.

## Open the design

Open [design/index.html](design/index.html) in a browser. It is one file with five tabs:

| Tab | What it is |
|---|---|
| Screens | Mock-ups of every screen at desktop and phone width, in light and dark, plus the phone menu, project switcher, notification, command search and an Arabic right-to-left screen |
| Factory simulation | A working simulation with up to 50 agents: zoom, pan, click a robot |
| Design system | Colours, type, components, the factory art kit, motion and layout rules |
| Identity | Logo, app icons, the six robots, illustrations and animations |
| Proposal | The original proposal, kept as a record |

The pages load three fonts from Google Fonts. Without a connection they still work and fall
back to system fonts.

## What is in this repository

| Path | Contents |
|---|---|
| [HANDOFF.md](HANDOFF.md) | Every decision made so far, the rules for continuing, and what is left. Read this first when picking the work up again |
| [docs/](docs/00-README.md) | 19 documents. 01 to 15 describe Munder Difflin (a separate repository, `HarnessMD/munder-difflin`) as it is. 16 is the rebuild plan, 17 the identity brief, 18 the product direction and competitor comparison |
| [packages/](packages/) | The code: `contracts` (the shared schemas), `model` (how events become state), `node` (the headless core, the engines and the `warsha` command), `client-runtime` (connection and state for every client), `web` (the app), `relay` (the self-hosted relay) and `desktop` (the Electron shell) |
| [design/](design/) | The design pages, `system.css` (the design tokens), and two scripts |
| [design/assets/](design/assets/) | 36 exported logo and icon files: SVG, PNG and ICO |
| [design/archive/](design/archive/) | Three earlier looks that were set aside |

## Changing the design

- Edit a page in `design/` (`screens.html`, `factory.html`, `design-system.html`, `brand.html`,
  `proposal.html`) or `system.css`.
- Run `python3 build.py` in `design/` to rebuild `index.html` from them.
- Run `python3 export_assets.py` in `design/` after changing the logo. It needs Node,
  Google Chrome and the Pillow library.
