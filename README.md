# Warsha — ورشة

Warsha ("workshop") is a planned app for running a team of coding agents as a living factory:
each project is a factory, each agent is a robot at a station, and each task is a crate that
moves along a production line. It is a rebuild from scratch that takes the idea of Munder
Difflin, the architecture lessons of T3 Code, and its own identity.

**Status on 2026-12-12: design finished, stage 1 of 14 built.** Stage 1 is the foundation: a
headless node with an authenticated API, device pairing and an event store. There is no
interface yet. [HANDOFF.md](HANDOFF.md) section 7 lists what exists and its limits.

## Run the node

Needs Node.js 22.12 or newer.

```bash
npm install
```

```bash
npm run check
```

```bash
node packages/node/dist/cli.js serve
```

In a second terminal, `node packages/node/dist/cli.js status` shows its health and
`node packages/node/dist/cli.js --help` lists the other commands.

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
| [packages/](packages/) | The code: `contracts` (the shared schemas), `node` (the headless core and the `warsha` command) and `client-runtime` (connection and state for every client) |
| [design/](design/) | The design pages, `system.css` (the design tokens), and two scripts |
| [design/assets/](design/assets/) | 36 exported logo and icon files: SVG, PNG and ICO |
| [design/archive/](design/archive/) | Three earlier looks that were set aside |

## Changing the design

- Edit a page in `design/` (`screens.html`, `factory.html`, `design-system.html`, `brand.html`,
  `proposal.html`) or `system.css`.
- Run `python3 build.py` in `design/` to rebuild `index.html` from them.
- Run `python3 export_assets.py` in `design/` after changing the logo. It needs Node,
  Google Chrome and the Pillow library.
