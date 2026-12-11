# 01. Product overview

## What it is

Munder Difflin is a desktop app (Electron, macOS/Windows/Linux) that runs a team of AI agents
on the user's own machine. Each agent is a real command-line AI tool (Claude Code, Codex and
others) running in its own terminal, signed in with the user's own subscription. The app does
not sell or proxy model access.

The user talks to one orchestrator agent, shown as "Michael". Michael splits work between the
other agents, and asks the user only for decisions that need a human. Agents coordinate through
plain files in a folder the user chooses. The whole thing is presented as a pixel-art office
where each agent is a character at a desk.

This repository is the MIT-licensed "Classic" edition, version 0.6.0, shipped as source only.
A closed "Pro" edition exists separately (see [15](15-history-and-lessons.md)).

## Vocabulary

The code uses these words in specific ways. Some have more than one meaning in the code; the
rebuild should pick one.

| Term | Meaning |
|---|---|
| Agent | One CLI process in a PTY, with a folder, memory file, inbox and outbox, and a character on the floor |
| Engine / provider | The CLI an agent runs: 12 named engines plus a custom command |
| God / Michael | The orchestrator agent. Internal id `god`; the display name is configurable |
| Worker | Any non-orchestrator agent |
| Temp | A short-lived worker (`worker-<id>`) that the orchestrator requests, with its own git worktree, removed when done |
| Hire | A `*.hire.json` template that pre-fills the Add Agent form |
| Hive | The folder of plain files agents coordinate through: `<harnessHome>/hive/` |
| Harness home | The office folder that holds `hive/`, `palace/`, `roster.json` and `worktrees/` |
| Floor | A second office: a separate OS process of the app on another harness home. The word has three other uses in the code |
| Palace | The store of the external semantic-memory tool `mempalace` |
| Ask Me | The list of questions agents have put to the human |
| Mission | A scheduled trigger |
| Hook | A lifecycle event an engine sends to the app (turn started, tool about to run, turn ended) |
| Submit | The app typing a message into an agent's terminal and pressing Enter |
| Breaker | The circuit breaker that watches for loops, error storms and runaway spend |
| `window.cth` | The bridge object the renderer uses to call the main process |

## Feature inventory

| Area | What the user gets | Doc |
|---|---|---|
| Agents | Add, edit, archive, restart; pick engine, model, character, role; per-agent folder | [12](12-ui-screens-and-flows.md), [05](05-agent-runtime-and-engines.md) |
| Engines | Claude Code, Codex, Gemini CLI, Antigravity, Grok, Kimi, Qwen, OpenCode, Crush, Pi, Copilot, Cursor, custom command. Support depth differs a lot between them | [05](05-agent-runtime-and-engines.md) |
| Engine setup | Detect, install and sign in to a CLI from inside the app; API keys and local models (Ollama, LM Studio, vLLM) | [05](05-agent-runtime-and-engines.md) |
| Orchestration | Michael routes work; agents message each other; temps for parallel work | [04](04-hive.md) |
| Terminals | Live terminal per agent, focus mode, a composer that queues messages for a busy agent | [11](11-renderer-state-and-terminal.md) |
| Task board | Kanban with to do, doing, blocked, done; ticket keys; human questions on cards | [04](04-hive.md), [12](12-ui-screens-and-flows.md) |
| Ask Me | Agent questions to the human, with choices | [04](04-hive.md), [12](12-ui-screens-and-flows.md) |
| Memory | Per-agent memory file, archive, optional semantic search, optional knowledge store, graph view | [06](06-memory.md) |
| Triggers | Schedules, inbound webhooks (GitHub, Linear, Telegram, custom), Slack, context triggers | [08](08-integrations-triggers-secrets.md) |
| Integrations | 11 pasted-key service templates reached through a local broker; encrypted key store | [08](08-integrations-triggers-secrets.md) |
| Guard rails | Circuit breaker, per-agent token caps, ask-first vs autonomous, block tools, stop after this step | [07](07-usage-cost-observability.md) |
| Usage | Tokens, cost and context gauge per agent; subscription limit chip | [07](07-usage-cost-observability.md) |
| Files, IDE, git | File tree, Monaco editor, search, read-only git view, per-agent worktrees | [09](09-config-fs-git-skills-updates.md), [12](12-ui-screens-and-flows.md) |
| Skills and MCP | Bundled and catalog skills; MCP server catalog and per-agent grants | [09](09-config-fs-git-skills-updates.md), [05](05-agent-runtime-and-engines.md) |
| Voice | Talk to Michael through OpenAI Realtime, with 37 tools | [10](10-realtime-voice.md) |
| Office floor | Pixi scene with characters, idle behaviour, seasonal layer | [13](13-office-scene-and-design-system.md) |
| Multiple offices | Hive picker and extra floors | [02](02-main-process.md) |
| Languages | 11 locales, Arabic RTL | [12](12-ui-screens-and-flows.md) |
| Updates | Notification of a newer release, release notes "drop" | [09](09-config-fs-git-skills-updates.md) |

Several of these do less than their name or the README says. The ones that matter most:

- Per-agent token caps set in the UI are not saved (the IPC handler is missing).
- Cost is recorded as $0 for Codex and Antigravity, and seven engines have no usage reader, so
  caps and spend limits do nothing for them.
- The breaker's "constrain" level enforces nothing, and the orchestrator is exempt.
- The "knowledge graph" is a flat document store with keyword search, off by default.
- The memory "reflector" makes no model call; it moves old text to an archive.
- The updater only notifies.
- MCP grants reach Claude Code only.

## How the parts fit

```
Renderer (React, zustand, xterm.js, Pixi)
  UI, and today also the control loop: spawns the orchestrator, derives agent status,
  polls inboxes, decides when to deliver queued messages, runs compaction policy
        |
        |  window.cth  (280 IPC channels)
        v
Main process (one per office)
  PTY manager ......... one node-pty child per agent
  Submitter ........... types messages into agent terminals
  Hook server ......... receives lifecycle events from engines (socket + loopback HTTP)
  Hive router ......... polls agent outboxes every 1.5 s, writes to inboxes
  Memory job .......... archives old memory, mines into the semantic store
  Usage and breaker ... transcript parsing, OTel collector, limits, circuit breaker
  Triggers ............ scheduler, webhook server + tunnel, Slack transports
  Broker and secrets .. loopback integration broker, sealed key store
  FS and git bridges .. for the files, IDE and git views
        |
        v
Engine CLIs in PTYs  <---->  Hive folder (plain files, local git repo)
```

One request, end to end:

1. The user types to Michael in the composer under his terminal.
2. The renderer queues the message and, when Michael looks idle, asks main to type it in.
3. Michael's CLI works. To hand off, it writes a JSON file into its own `outbox/`.
4. The router finds the file within 1.5 s, normalises it and writes it to the recipient's
   `inbox/`.
5. A poll notices the inbox. When the recipient's terminal has been silent for 12 s, the app
   types the message text into it.
6. The recipient works and replies the same way. When its turn ends, the app marks the
   delivered messages as done.
7. Questions for the human land on a task card and show in Ask Me.

## State and where it lives

| State | Location | Notes |
|---|---|---|
| App settings, triggers, Slack and webhook config | `config.json` in Electron `userData` | About 100 keys; also used as a runtime store |
| Team roster | `roster.json` plus renderer localStorage | Overlaps the hive registry |
| Agent registry, mail, tasks, event log | The hive folder | Plain JSON and markdown |
| Agent memory | `memory.md`, `handoff.md`, archives per agent | Markdown |
| Semantic memory | `<home>/palace` | Owned by the external `mempalace` CLI |
| Keys | Sealed store (AES-256-GCM, key wrapped by Electron safeStorage) | Slack and webhook secrets are not in it |
| Window bounds, command history, cost ledger | SQLite (`kv`, `command_history`) | |
| Trigger history | `trigger-history.json` in `userData` | Capped at 500 |
| Live usage, breaker state, delivery state, compact latches | Memory only | Lost on restart or renderer reload |
| Terminal scrollback | Renderer xterm only | Main keeps an 8 KB tail |

## Size of the current code

About 125,000 lines of TypeScript in `src/` excluding locale files. The largest files are
`src/main/index.ts` (8,421), `src/main/hive.ts` (5,595), `OfficeFloor.tsx` (2,002),
`src/preload/index.ts` (1,925) and `useHive.ts` (1,735).
