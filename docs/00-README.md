# Rebuild docs: index

> These documents are part of the Warsha repository. Start at [../README.md](../README.md), and read
> [../HANDOFF.md](../HANDOFF.md) for the decisions and the current status.

These documents describe Munder Difflin Classic 0.6.0 as it existed in its own repository
(`HarnessMD/munder-difflin`, MIT licence) on 2026-12-11, written so a team can build a replacement without reading the old code. Each
subsystem doc states what the code does, with `file:line` references, and ends with a
"Problems and rebuild notes" section.

Start with 01 and 16. Read the numbered subsystem docs when you reach that part of the build.

| # | Document | Covers |
|---|---|---|
| 01 | [Product overview](01-product-overview.md) | What the product is, concepts and vocabulary, feature inventory, how the parts fit |
| 02 | [Main process](02-main-process.md) | Startup, windows and floors, quit, timers, security posture, recovery |
| 03 | [IPC API](03-ipc-api.md) | Every IPC channel and `window.cth` method, with mismatches |
| 04 | [Hive](04-hive.md) | On-disk layout, message lifecycle, orchestrator, tasks, wake logic, git use |
| 05 | [Agent runtime and engines](05-agent-runtime-and-engines.md) | PTY manager, launch per engine, hook server, submit, installs, models, MCP |
| 06 | [Memory](06-memory.md) | Memory files, semantic memory CLI, knowledge store, archiving, retention |
| 07 | [Usage, cost, observability](07-usage-cost-observability.md) | Token and cost measurement, limits, breaker, SQLite, history, analytics |
| 08 | [Integrations, triggers, secrets](08-integrations-triggers-secrets.md) | Schedules, webhooks, tunnel, Slack, integration broker, sealed store |
| 09 | [Config, FS, git, skills, updates](09-config-fs-git-skills-updates.md) | `config.json` schema, file and git bridges, worktrees, skills, updater |
| 10 | [Realtime voice](10-realtime-voice.md) | OpenAI Realtime session, the 37 voice tools, confirmation, cost |
| 11 | [Renderer state and terminal](11-renderer-state-and-terminal.md) | Boot, store, status machine, hooks, xterm pool, message queue |
| 12 | [UI screens and flows](12-ui-screens-and-flows.md) | Screen map, user journeys, every form and setting, IDE, i18n, accessibility |
| 13 | [Office scene and design system](13-office-scene-and-design-system.md) | Tokens, primitives, Pixi scene, characters, assets and licences |
| 14 | [Build, test, release](14-build-test-release.md) | Toolchain, packaging, CI, test coverage map, repo inventory |
| 15 | [History and lessons](15-history-and-lessons.md) | Version timeline, recurring bug classes, positioning |
| 16 | [Rebuild plan](16-rebuild-plan.md) | Decisions to make first, target architecture, what to keep and drop, build order |
| 17 | [Identity brief](17-identity-brief.md) | What to create for a new name, mark, cast and art, with specs, a proposed look, and inputs needed |
| 18 | [Product direction](18-product-direction.md) | The owner's direction for Warsha, what T3 Code does, the lessons taken, and what changed in the plan |

## How these were produced, and how far to trust them

Ten readers each took one subsystem and wrote its doc from the source. Docs 01, 16 and this
index were written afterwards from their reports and from direct checks.

- **Not every file was read line by line.** Each doc says in its own text which files were
  skimmed. Several docs contain sections drafted by a sub-reader and only spot-checked by the
  reader that assembled them: 05 (sections 9-11), 07 (whole doc), 10 (whole doc), 11 (sections
  6-10), 12 (parts 4-9).
- **Items marked "unverified" are unconfirmed.** Search each doc for that word before relying
  on a detail.
- **Line references drift.** They were correct against commit `0589069b3`; references into
  `src/main/index.ts` in doc 08 are approximate.
- **The app was not run.** Everything is from source, tests, the changelog and screenshots.
- **Git history is not available.** This clone is shallow (3 commits), and `CHANGELOG.md` has
  no entries for 0.5.x.

### Claims re-checked directly on 2026-12-11

| Claim | Result |
|---|---|
| Three bridge methods have no main handler: `config:setAgentTokenCap`, `hive:textSearch`, `voice:terminal` | Confirmed: each appears once in `src/preload/index.ts` and nowhere in `src/main` |
| Webhook and Slack event servers bind all interfaces | Confirmed: `server.listen(port, cb)` with no host at `src/main/webhook.ts:331` and `src/main/slack.ts:260` |
| `fs:statAbs` is not confined to a root | Confirmed at `src/main/index.ts:5834` |
| `fs:search` takes its root from the renderer | Confirmed at `src/main/index.ts:5838` |
| Tests fail today | Confirmed for the six files run one at a time, below |

Test files run individually with `node --test`:

| File | Result |
|---|---|
| `test/codex-remote.test.cjs` | 1 of 4 fails |
| `test/auto-mode-sandbox.test.cjs` | 1 of 2 fails |
| `test/engine-availability.test.cjs` | 1 of 5 fails |
| `test/model-catalog-remote.test.cjs` | 4 of 18 fail |
| `test/compact-latch.test.cjs` | 1 of 6 fails |
| `test/hive-nudge.test.cjs` | 2 of 6 fail |

A run of the whole suite (`node --test test/*.test.cjs`) did not finish within 9 minutes and
was stopped, so there is no total. Before it stopped it also reported failures in
`agent-provider`, `breaker`, `config-write-notify`, `slack-stop-persist` and
`transcript-usage`. Some of these may depend on this machine (for example which CLIs are
installed); that was not investigated.
