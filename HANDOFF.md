# Handoff: decisions, rules and what is left

Written on 2026-12-12. This file replaces the memory of the conversations in which Warsha was
designed. Anyone, or any assistant, can continue from it.

## 1. The product in one paragraph

Warsha (ورشة, "workshop") runs a team of coding agents on the owner's own machines and shows
them as an isometric pixel-art factory. A project is a factory. An agent is a robot at a
station. A task is a crate that passes through stations (plan, build, test, docs) to a review
gate and then ships. The owner acts as the factory manager: watches the floor, answers
questions, approves work. The formula given by the owner: T3 Code's architecture, Munder
Difflin's experience, Warsha's own identity. It must not read as a clone of Munder Difflin.

## 2. Decisions, in order

| Date | Decision | Who decided |
|---|---|---|
| 2026-12-11 | Rebuild from scratch with a new style; take only the idea from Munder Difflin | Owner |
| 2026-12-11 | Scope: many devices and projects; web first, then desktop, then mobile; a built-in preview feature; Claude Code first and Codex second; English first, Arabic addable | Owner |
| 2026-12-11 | Look: a factory floor in 2:1 isometric pixel art on warm cream, with a quiet paper-and-ink interface around it | Owner approved |
| 2026-12-11 | Agents are not given human names. They are named after animals from Arabic heritage: Uqab (eagle, lead), Nahl (bee, planner), Naml (ant, backend), Ankabut (spider, frontend), Saluqi (hound, tests), Fil (elephant, docs), Hudhud (hoopoe, the courier) | Owner asked, names proposed and accepted |
| 2026-12-11 | The factory simulation is the official art direction; a full design system comes before any screen | Owner |
| 2026-12-11 | Design system approved | Owner |
| 2026-12-11 | Product name: Warsha — ورشة | Owner |
| 2026-12-11 | A task is the crate and stations are the stages | Owner left the choice to the designer |
| 2026-12-11 | Fifteen screens approved, with the sidebar from the Home screen on desktop and a five-item tab bar on a phone | Owner |
| 2026-12-11 | A Chat screen was added at the owner's request | Owner |
| 2026-12-12 | Identity adopted: the mark is a robot face ("the lit screen"), with Latin and Arabic lockups and app icons | Owner left the choice to the designer |
| 2026-12-12 | Warsha lives in its own repository, separate from Munder Difflin. Commits do not credit an AI assistant, for now | Owner |
| 2026-12-12 | A domain cannot be bought yet. Nothing in the product may depend on a specific domain until one is chosen | Owner |
| 2026-12-12 | The owner said "let's start": the architecture section was rewritten as the first step toward stage 1 | Owner |
| 2026-12-12 | Technology: TypeScript everywhere, Node.js and SQLite for the node, React with Vite for the web app, the floor on Canvas 2D, one monorepo in this repository (plan section 3.15) | Owner, on the designer's recommendation |

## 3. Rules the owner set

- **No app screen is implemented without the owner's explicit approval.** The design is
  approved; building has not been approved yet.
- Animations never stand in for real execution state. Nothing on the floor moves unless the
  work did.
- The front end never orchestrates agents. A headless core does, and keeps running when the
  interface is closed.
- Reliability comes before the number of engines.
- Sandboxing and security are engineering requirements, not marketing.
- Design for extension, many machines and, later, teams.
- The default permission for a new agent is Supervised, not full access.

## 4. Where things are

| Need | File |
|---|---|
| The whole design in one page | `design/index.html` |
| Design tokens (colours, type, components) | `design/system.css` |
| Screen mock-ups | `design/screens.html` |
| The factory simulation and its drawing code | `design/factory.html` |
| Logo, icons, robots, animations | `design/brand.html`, files in `design/assets/` |
| Build order in 14 stages | `docs/16-rebuild-plan.md` |
| Identity brief | `docs/17-identity-brief.md` |
| Direction, T3 Code lessons, comparison with both competitors | `docs/18-product-direction.md` |
| How Munder Difflin works today, and its recurring bugs | `docs/01` to `docs/15` |

## 5. What is left

**Before anything is public**
- The name "Warsha" was searched on 2026-12-12. Results:
  - npm: `warsha`, `warsha-cli` and the `@warsha` scope returned "not found", so they look free.
  - GitHub: the account name `warsha` is taken by a user with no repositories. No known
    software project uses the name.
  - Domains: `warsha.com`, `.dev`, `.app`, `.io` and `.ai` already point somewhere, so they
    are taken. `warsha.sh`, `warsha.tools` and `warsha.work` did not resolve, which suggests
    they are free but does not prove it; a registrar must confirm.
  - App stores: an iPhone app called "ورشة Warsha" exists, a marketplace for home
    maintenance services (seller: Earthlink Telecommunications, copyright "Warsha 2024").
    It is a different field, but the same name in both scripts.
  - AI coding tools: none found with this name.
  - Not done: trademark registers were not searched. That needs a search in the registers
    of the countries where Warsha will be sold, or a lawyer.

**Before stage 1 of the build**
- The owner's go-ahead to start writing code. The design, the architecture (plan section 3)
  and the technology (section 3.15) are decided; building itself has not been approved.

**Design leftovers, each needed only when its stage arrives**
- The simulation page does not have the sidebar that the screens have.
- Tasks sent back from review are not shown moving backward on the floor.
- Arabic right-to-left: one screen (Questions) is designed and sets the rules. The other
  screens are not drawn in Arabic; they follow the same rules.
- Logo files that include the wordmark (the fonts must be converted to outlines), the macOS
  `.icns` bundle, separate Android layers, tray icons, the social card as a PNG.

**Never verified**
- The animations were checked as still frames only, not in motion.
- Real pointer input in the simulation (drag, pinch, wheel) was not tested by hand.
- The small icon sizes were not checked in a real browser tab or dock.
- The T3 Code facts come from its public documents, not its source code.

## 6. How to continue with a new assistant

Give it this repository and say: "Read `HANDOFF.md`, then `docs/16-rebuild-plan.md` and
`docs/18-product-direction.md`." That is enough context to continue. The next step
is stage 1, the foundation, once the owner says to start building.
