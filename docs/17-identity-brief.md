# 17 — Identity brief

What has to be created to replace the current name, cast, icon and art, with the size and format of each piece, a proposed look, and the inputs needed from the owner.

Facts about the current app come from [13](13-office-scene-and-design-system.md). The look in section 3 is a proposal, not something found in the code.

---

## 1. What "identity" covers

Nine things carry the current identity. All nine are replaceable data or files; none needs engine work.

| # | Piece | Today | Why it must change |
|---|---|---|---|
| 1 | Product name and domain | "Munder Difflin", `munderdiffl.in` | Letter-swap of a trademarked name |
| 2 | App mark | Portrait of the character Michael on a yellow tile | Likeness of a TV character |
| 3 | Cast | 15 characters named and drawn after the show | Names, blurbs and likenesses |
| 4 | Orchestrator persona | "Michael" at `desk-ceo`, called the "god" agent | Same |
| 5 | Idle chatter | One file of show catchphrases | Quotes from the show and other properties |
| 6 | Tile art | 3 LimeZu sheets | Licence forbids redistribution |
| 7 | Map | Layout derived from another project, described as "show-accurate" | Derivative, and tied to the show |
| 8 | Colours and type | Cream and ink, Press Start 2P + Inter + JetBrains Mono | Free to keep; worth revisiting (section 3) |
| 9 | Vocabulary | hive, floor, god, cast | "god" and the cast names need new words |

---

## 2. What to create, with specs

### 2.1 Name

- One or two words, easy to say and type, not a reference to any show, film or company.
- It will appear as: window title, installer name, app ID (`com.<owner>.<name>`), the config folder in the user's home, the CLI or package name, the domain, the GitHub repo, and the prefix for design tokens (today `cth-`).
- Checks before committing: trademark search in software classes, domain, GitHub org or repo, npm package name, and the app stores if those are planned. These checks need a person; a search by me is not clearance.
- Bring one first choice and two backups.

### 2.2 Wordmark and app mark

| Output | Size | Format | Used for |
|---|---|---|---|
| Master mark | vector | SVG | Source of truth |
| App icon | 1024 x 1024 | PNG | Linux, source for the others |
| Windows icon | 16 to 256 multi-size | ICO | Installer, taskbar |
| macOS icon | 16 to 1024 multi-size | ICNS | Dock, Finder |
| README logo | 512 x 512, light and dark | PNG | Repo header |
| Favicon | 32 x 32 | PNG | Website |
| Touch icon | 180 x 180 | PNG | Website |
| Social card | 1200 x 630 | PNG | Link previews |
| Wordmark | vector | SVG | Title bar, About, website |

Rules for the mark: it must read at 16 px, work in one solid colour, and must not be a character portrait. The current build generates every size from one script (`tools/make-logo.cjs`); the rebuild should do the same from the master SVG.

### 2.3 Colour

One token file (JSON) that generates both the CSS and the canvas palette. Role names, not colour names (`surface-1`, not `cream-100`).

| Group | Tokens needed | Light and dark |
|---|---|---|
| Surfaces | 4 steps (page, panel, raised, inset) | both |
| Text | 3 roles (primary, secondary, muted) | both |
| Border | 1 hairline, 1 strong | both |
| Accent | base, hover, text-on-accent, soft fill, line | both |
| Status | one colour per agent status, plus a tint of each | both |
| Meaning | success, warning, error | both |
| Terminal | 16 ANSI colours, background, foreground, cursor, selection | both |
| Floor | palette for tiles, name tags, bubbles, derived from the tokens above | both |

Text on the accent must reach 4.5:1 contrast. Add a "follow system" theme option; today there are only light and dark.

### 2.4 Type

| Role | Today | Needed |
|---|---|---|
| Interface | Inter | One family, weights 400 to 600 |
| Mono | JetBrains Mono | Terminals, figures, IDs |
| Display | Press Start 2P (8 to 16 px) | Optional. Hard to read at 8 px and has no Arabic |
| On-canvas text | OS default `monospace` | A bundled face, so name tags look the same on every OS |

Requirements: licence that allows bundling (SIL OFL or similar), self-hosted WOFF2 (the app blocks font CDNs), licence text shipped with the app. If Arabic is a launch language, the interface family needs an Arabic companion, and the layout needs right-to-left support from the first screen.

### 2.5 Icons

- Interface icons: 24 today on a 16 px grid (gear, plus, x, check, arrow-right, pause, play, bell, folder, terminal, code, web, mcp, sparkle, expand, minimize, clock, mic, ledger, info, sidebar, image, edit, git).
- Role glyphs: 10 (orchestrator, engineering, design, metrics, finance, growth, community, unassigned, generic, correspondence) and 5 navigation glyphs (new, dashboard, inbox, check, alert).
- Cheapest route: adopt one open set (Lucide, ISC licence) for the interface and draw only the role glyphs.
- Engine and service logos (Claude, OpenAI, Gemini, Slack and others) are other companies' trademarks. Use each brand's official file under its guidelines, or use plain text labels.

### 2.6 Cast

Characters are painted by code from a recipe, so a cast is a data file, not image files.

| Item | Spec |
|---|---|
| Count | 15 today. 8 to 12 is enough; presets and custom avatars cover the rest |
| Per character | id, display name, one-line blurb, shirt colour, recipe |
| Recipe fields | skin (6 ramps), face shape (6), eyes (6), brows (6), nose (4), mouth (6), facial hair (4), hair style (13) and colour (15), clothing (20 garments, 20 colours), tie (7), glasses, build |
| Portrait | 18 x 28 px |
| Floor frame | 18 x 32 px, sheet of 3 rows (down, up, side) x 7 columns (3 walk, 2 type, 2 read) |
| Orchestrator | one character, a default name, a role title to replace "god" |
| Default | which character a new agent gets |

Two rules: no character may resemble a real person or a fictional one, and names should be plain first names or role names chosen fresh. The current painter has no side view and no typing or reading frames; decide whether to paint them or shrink the sheet.

### 2.7 Chatter lines

One file of short lines the characters say when idle. Write new ones (100 to 200 is plenty), in the product's own voice, with no quotes from any show. Keep them in a translatable file.

### 2.8 Tiles and map

| Item | Spec |
|---|---|
| Tile size | 16 x 16 px |
| Sheet | PNG, 16 columns, nearest-neighbour scaling |
| Tiles needed | about 150 original tiles cover the current office |
| Must include | floor (2 to 4 variants), wall pieces with corners, desk, chair, monitor off and on (2 x 2 tiles each), meeting table, break-area items, door, plants and small props |
| Map | 34 x 22 tiles (544 x 352 px), Tiled JSON |
| Layers | floor, walls, furniture below, furniture above, collision |
| Named points | 24 today: 1 orchestrator desk, 16 agent desks, 1 meeting seat, 1 entrance, 4 break seats, 2 standing spots |
| Zones | 2: meeting room, break area |

The art must be allowed in a public repo: drawn by the owner, commissioned with the rights assigned in writing, or under CC0 or CC BY. Draw a new layout; do not trace the current one.

### 2.9 Voice and vocabulary

- Three tone words and a short list of words the product never uses.
- New terms for: the orchestrator ("god"), the shared folder ("hive"), the scene ("floor"), a worker ("agent"), the roster ("cast").
- Rules for interface text: sentence case, no exclamation marks, numbers in one format.

### 2.10 Legal and credits

- An About screen listing fonts, icon set, art and code credits.
- A licence file for assets, separate from the code licence.
- No parody disclaimer should be needed once pieces 1 to 7 are replaced.

---

## 3. Proposed look

> **Adopted on 2026-12-11 as the official visual direction and art direction.** The product is a
> living factory: each project is its own factory, each agent is a robot at a station on a
> production line, tasks are crates on a conveyor, and the owner is the manager. Sections 3.1 to
> 3.4 below describe an earlier idea and are kept only as a record.
>
> The source of truth is now in `../design/`:
>
> | File | What it is |
> |---|---|
> | [design-system.html](../design/design-system.html) | The design system: art direction, colour, type, space, components, status language, factory art kit, behaviour, motion, layout, scale, mobile, accessibility, voice |
> | [system.css](../design/system.css) | Tokens for light and dark, and the component styles |
> | [factory.html](../design/factory.html) | Working simulation: three factories of 6, 11 and 50 agents, five agent states, zoom and pan, agent details, phone layout |
> | [screens.html](../design/screens.html) | Mock-ups of every screen (all Settings sections, all first-run steps, command search and one Arabic right-to-left screen were added on 2026-12-12) at desktop and phone width, in light and dark: Home, Chat, Agents, Agent and terminal, Tasks, Review gate, Questions, Previews, Devices, Usage, Memory, Settings, First run, Add an agent, States. Navigation is the sidebar on desktop and a five-item tab bar on a phone. **Approved by the owner on 2026-12-11** |
> | [brand.html](../design/brand.html) | The identity: the mark (a robot face, "the lit screen"), Latin and Arabic lockups, app icons per platform, the cast of six robots, empty-state illustrations, a social card, the state animations, and the file list. **Adopted on 2026-12-12**: the owner left the decision to me |
> | [assets/](../design/assets) | 36 exported logo and icon files (SVG, PNG, ICO), written by `export_assets.py` from the drawings in brand.html. Run it again after changing the mark |
> | [proposal.html](../design/proposal.html) | The original proposal and the first screen mock-ups, including Home |
> | [index.html](../design/index.html) | One page with tabs that embeds the five pages above. Built by `build.py`; run it after editing any of them |
>
> Set-aside alternatives are in `../design/archive/`: `kuttab.html`, `flat-robots.html`,
> `crew-glossy.html`. English is the main language and Arabic can be added.
>
> **Product name, set by the owner on 2026-12-11: Warsha — ورشة** (Arabic for "workshop"). The
> checks in section 2 (trademark, domain, GitHub, npm, app stores) have not been run.
>
> **Design system approved by the owner on 2026-12-11** as the base for designing the remaining
> screens.

### 3.0 Agent names (decided 2026-12-11)

The owner asked that no agent carry a human name. Agents are named after animals from Arabic
heritage, matched to the job. Proposed set, not yet confirmed name by name:

| Role | Name | Arabic | Animal and reason |
|---|---|---|---|
| Lead | Uqab | عُقاب | Eagle: sees the whole field from above |
| Backend | Naml | نمل | Ant: builds and carries without stopping |
| Frontend | Ankabut | عنكبوت | Spider: weaves the web |
| Tests | Saluqi | سلوقي | The Arabian hunting hound: hunts bugs |
| Docs and memory | Fil | فيل | Elephant: remembers |
| Courier drone | Hudhud | هدهد | Hoopoe: the messenger bird of Arabic tradition |
| Research (spare) | Qata | قطا | Sandgrouse: proverbial for never losing its way |
| Security (spare) | Qunfudh | قنفذ | Hedgehog: armoured |
| Deploy (spare) | Naqa | ناقة | She-camel: carries the load across |

Some of these words are occasionally used as personal or family names; that was not checked.

### 3.1 Direction

The owner chose a generic office as the world (decided 2026-12-11).

- **Product:** a desktop control room where one person runs a team of coding agents and watches them work.
- **Character:** watchful, exact, dry-humoured.
- **World:** an ordinary present-day office: desks, monitors, a meeting room, a break area, plants, sticky notes. It belongs to no particular company and no show.
- **Moments:** the floor is the one rich, coloured thing on screen. The second is a desk coming alive: the monitor lights up when its agent starts working and goes dark when it stops.
- **Signature:** the lit screen. A small monitor shape, on or off, used for agent status in lists and tabs, and as the app mark.

### 3.2 What that means in practice

| Area | Proposal |
|---|---|
| Chrome | Quiet neutral greys with a slight warm tint. Panels, sidebars and terminals carry no colour of their own, because people look at them for hours |
| Accent | One colour, taken from the world: sticky-note yellow with dark text on it. Used for the primary action, the selection and unread mail only |
| Floor | Pixel art at 16 px, integer scaling only (today's 1.08 scale blurs it). It reads the theme, so it has a day and a night palette; at night the lit monitors are the brightest things in the room |
| Layout of the office | A new floor plan: open desks, one corner desk for the orchestrator, a meeting room, a break area. Not traced from the current map |
| Type | One readable family for the interface and one mono. Pixel lettering only on the floor, never for interface labels |
| Mark | The lit screen, one solid colour on a plain tile. No character face |
| Cast | Original characters with fresh first names and job titles (lead, engineer, designer, analyst and so on), each with one clear visual hook (hair, glasses, garment colour) |
| Motion | Only motion that reports state: a walking agent, a screen switching on, an envelope passing between desks. Nothing loops for decoration |
| Panels | Keep the hard-edged pixel panel only if the whole interface stays pixel-styled. Otherwise hairline borders and small radii, and let the floor be the only pixel surface |

A generic office is the setting most products of this kind use, so the name, the mark and the cast have to do the work of making it recognisable. Those three are where to spend the effort.

### 3.3 What to keep from the current look

- The idea of a floor you can watch. It is what people remember.
- The procedural character painter and custom avatars.
- Self-hosted fonts and the light and dark pair.

### 3.4 What to leave behind

- Colour names baked into tokens, and the hand-copied second token file.
- Press Start 2P for interface text.
- `image-rendering: pixelated` on every image, which damages brand logos.
- The Halloween season layer, until the base theme is finished.

---

## 4. What is needed from the owner

| # | Input | Options or format |
|---|---|---|
| 1 | Name | First choice and two backups, checked for trademark and domain |
| 2 | World | Decided: generic office |
| 3 | Three character words | Accept "watchful, exact, dry-humoured" or replace |
| 4 | Accent colour | Sticky-note yellow (proposed), or a hex value |
| 5 | Pixel style | Floor only (proposed), or the whole interface |
| 6 | Cast | Count, and either the names and hooks, or "write them" |
| 7 | Orchestrator | Name and role title |
| 8 | Tile art source | Draw it, commission it, use a CC0 pack, or have it generated in code |
| 9 | Languages at launch | English only, or English and Arabic (changes the font and layout work) |
| 10 | Default theme | Light, dark, or follow system |
| 11 | Existing brand assets | Any logo, colour or typeface already owned |

With inputs 1 to 5 the tokens, mark, wordmark and a styled mock of the main screen can be produced. Inputs 6 to 8 unlock the cast file, the chatter lines and the floor.

---

## 5. Handoff to Claude Design

Decided by the owner on 2026-12-11: the identity and the front end are designed in Claude
Design, for the web first. Section 3 is therefore input to that work, not the final look.

What to give Claude Design: sections 2 and 3 of this file, the product description in
[01](01-product-overview.md), and the screen list below. Flows and states for each screen in
the current app are in [12](12-ui-screens-and-flows.md).

Screens for the first web release, each at desktop and phone width, light and dark:

| # | Screen | Must show |
|---|---|---|
| 1 | Pair a device | Code or QR, device name, what this client may do |
| 2 | Devices and projects | Every paired device, online or offline, its projects, agents running in each |
| 3 | Project home | Agent list with status, the office floor (later stage), unread questions |
| 4 | Agent | Terminal, composer with queue, status, usage and context gauge |
| 5 | Task board | To do, doing, blocked, done; a card; a card with a question |
| 6 | Ask Me and approvals | Question with choices, permission request, answer from the phone |
| 7 | Add and edit agent | Engine, model, role, character, folder, permissions |
| 8 | Previews | Ports open on a device, open on phone, share link with expiry |
| 9 | Agent browser view | Live view of the agent's browser, take-over control |
| 10 | Usage and limits | Per agent and per project, caps, what happens at the limit |
| 11 | Settings | Engines and sign-in, devices and clients, theme, language |
| 12 | Onboarding | Install the node, add the first engine, create the first project |

States every screen needs: empty, loading, error, offline device, and a stopped or blocked
agent.

What is needed back from Claude Design so the code can follow it:

- Colour, type, spacing and radius as tokens (section 2.3 lists the roles), light and dark.
- The mark and wordmark as SVG.
- Components: button, input, panel, list row, tab, badge, dialog, toast, status indicator.
- One finished design per screen above, at both widths.
- The decision on pixel style: floor only, or the whole interface.

## 6. Order of work

1. Name, world and character words.
2. Colour tokens and type, light and dark.
3. Mark and wordmark, then every icon size from one script.
4. Cast data and orchestrator persona.
5. Tile set and new map.
6. Chatter lines and vocabulary.
7. About screen, asset licence file, README and website art.
