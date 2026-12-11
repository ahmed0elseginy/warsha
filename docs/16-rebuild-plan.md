# 16. Rebuild plan

This document turns the findings in docs 02 to 15 into a plan. The facts it rests on are in
those docs; the architecture and ordering here are recommendations.

## 1. Decisions to make before any code

These set the name, the art, the licence and the scope, so they come first.

| # | Decision | Why it cannot wait | Recommendation |
|---|---|---|---|
| 1 | Name, cast and icon | The current name is a letter-swap of Dunder Mifflin, the 15 cast members match *The Office*, and one file ships catchphrases. Cover is a parody disclaimer only ([13](13-office-scene-and-design-system.md)) | Decided by the owner on 2026-12-11: the product is **Warsha — ورشة**, with robots named after animals from Arabic heritage. Name checks (trademark, domain, package names) are still to run |
| 2 | Tile art | The LimeZu licence forbids redistribution, yet the raw PNGs are in a public repo, and the required credit is in no in-app surface | Commission or draw original tiles, or use art whose licence allows redistribution |
| 3 | Fork or clean start | The code is MIT, so reuse is allowed with the copyright notice kept. Two ported files lack upstream notices | Clean start. Lift only the small pure modules listed in section 5, with notices |
| 4 | Shell | Decided by the owner on 2026-12-11: web first, desktop later, other systems over time | The core is a headless service from day one and the UI is a web app it serves. A desktop shell wraps the same web app later (section 3.11) |
| 5 | Which engines at launch | 13 are listed; only Claude Code and Codex have full support (hooks, usage, model detection) | Launch with two or three engines done properly. Add others through the adapter interface |
| 6 | Distribution | Signing, notarisation and auto-update were built, repeatedly fixed, then removed ([15](15-history-and-lessons.md)) | Signed installers with auto-update from the first release. Build-from-source limits the audience to developers |
| 7 | Editions | Classic and Pro became two version lines with a manual backport | One codebase. If there is a paid tier, gate it by licence check, not by a second repo |
| 8 | Keep the office floor? | It is the product's identity, and also 2,000 lines competing with terminals for WebGL contexts | Keep it, as an isolated module that only reads state (section 3.8) |
| 9 | Remote access | Decided by the owner on 2026-12-11: same-network access first, relay later | Stage 8 ships without a server. The relay is stage 9 and must not require rework of pairing or the API (section 3.11) |
| 10 | Who designs the UI | Decided by the owner on 2026-12-11: the identity and the front end are made in Claude Design | Code implements those designs. [17](17-identity-brief.md) is the brief and the screen list. The art direction was adopted on 2026-12-11: the factory floor is the home screen, and [design-proposal/design-system.html](../design/design-system.html) with `system.css` is the design system every screen follows |

## 2. What is wrong today, in one page

Four root causes account for most of the recurring bugs.

1. **Messages are delivered by typing into a terminal UI and guessing the result.** Idle is
   "12 s of silence". Submitted is inferred from hooks, then activity, then screen text. About
   1,600 lines and 14 hold conditions exist for this, and delivery was the second-largest bug
   class in the changelog.
2. **The renderer is the control loop.** Spawning the orchestrator, agent status, inbox wake,
   queue delivery and compaction policy run in React effects. Nothing happens without an open
   window, and a reload erases in-flight state.
3. **There is no security boundary between agents, or between renderer and main.** Any agent
   can write anywhere in the hive and impersonate the orchestrator. Agents can open a public
   webhook without approval. The renderer can read and overwrite any path and patch any
   config key.
4. **Failures are silent.** 13 of 108 changelog fixes were features that were dead while
   nothing errored. Errors are caught and dropped, hooks fail open, and no test runs in CI.

Around those: two god files (8,421 and 5,595 lines), fifteen or more polling loops doing
synchronous file work on the main thread, engine special cases spread over a dozen files,
and state that lives only in memory.

## 3. Target architecture

### 3.1 Processes

```
UI (renderer)            view only: renders state, sends commands
     |  typed RPC + event stream (one schema)
Core service             owns everything else; runs with no window
     |
     +-- Engine adapters  one per engine, behind one interface
     +-- Agent sandboxes  each agent's process, folder and credentials
```

- The core is a headless service (a "node") started from the command line. It serves the web
  UI and a WebSocket API. Agents keep working with no browser open. It never imports a
  desktop framework, so the desktop shell and the mobile app are clients like any other.
- One core serves any number of projects (called offices in the old app, and in the rest of
  this document). An office is a value passed to services, not a
  process-global. This removes floors, the lock file and the second Electron process.
- CPU-heavy or blocking work (transcript parsing, indexing, git) goes to worker threads.

### 3.2 State: one event log in SQLite

Replace the mix of `config.json`, `roster.json`, the hive files, localStorage and in-memory
maps with one SQLite database per office.

- An append-only `events` table is the record: message sent, delivered, read; task changed;
  agent state changed; question asked and answered; trigger fired.
- Tables for agents, messages, tasks, questions, triggers and usage are derived from it.
- The UI subscribes to changes. Nothing polls.
- Restart recovers everything, because delivery state and latches are rows.
- This gives audit and undo, which is what git was meant to provide. Drop git for the hive.
- Keep the user-visible promise of plain files by exporting: memory and task boards as
  markdown in the office folder, written by the core.

Settings stay in a small versioned config file with a schema and explicit migrations.
Secrets never go in it.

### 3.3 Messaging: a protocol, not keystrokes

- Agents send and receive through a tool, not by writing files: an MCP server (or a small
  CLI where an engine has no MCP) exposed by the core, with `send_message`, `read_inbox`,
  `ack`, `update_task`, `ask_human`, `search_memory`.
- Each agent's connection carries its own token, so identity is authenticated and the core
  can enforce who may do what. "Orchestrator only" becomes a permission check.
- Messages are validated against a schema, have deadlines, and are acked explicitly.
- Waking an idle agent still needs a prompt. Do it through the engine's own non-terminal
  interface where one exists (Claude Code's stream-JSON/SDK mode, Codex's app-server). Typing
  into the terminal becomes the fallback for engines with nothing better, in one module.
- Loop protection counts agent-to-agent exchanges per thread, with backoff and escalation to
  the human.

### 3.4 Engine adapters

One interface, one folder per engine, no `provider === 'claude'` branches elsewhere.
[05](05-agent-runtime-and-engines.md) section 13.3 lists the methods the current code needs.
In outline:

- `detect()`, `install()`, `signInStatus()`
- `capabilities`: hooks, usage, resume, permission modes, model list, MCP, skills, headless
  prompt delivery, turn-end signal
- `prepareHome(agent)`: write config into a per-agent home, never the user's real config
- `launch(agent, options)`: returns argv as an array, never a command string
- `deliver(prompt)`, `interrupt()`, `compact()`, `resume(sessionId)`
- `events()`: a normalised stream (turn start, tool call, permission request, turn end)
- `usage()`: tokens and cost, or an explicit "not available"

The UI reads `capabilities` and hides or labels what an engine cannot do, so a token cap is
not offered for an engine with no usage reader.

### 3.5 Agent status

One reducer in the core, fed by adapter events, with an enumerated state type and a single
writer. Keep a headless terminal emulator in the core so screen state does not depend on a
window. The UI's xterm becomes a mirror that can re-attach and replay scrollback.

### 3.6 Security

- Each agent gets its own credentials and an explicit grant list: which integrations, which
  secrets, which folders. Default is none.
- Anything that widens exposure needs human approval in the UI: opening a webhook, changing
  Slack credentials, changing receivers, hiring.
- All secrets go in the sealed store, including Slack and webhook secrets. The UI gets
  "is set" flags, never values.
- Servers bind `127.0.0.1` unless the user turns on external access. Slack has a sender
  allow-list.
- Hooks fail closed where the engine allows it. Where an engine cannot be gated, the UI
  says so.
- The RPC layer validates every payload and the sender. File and git operations take an
  agent id or office id, and the core resolves the root. The renderer never passes a path
  root.
- Run each agent in an OS sandbox where the engine supports one, scoped to its folder.
- Replace the tunnel with something stable (a named tunnel the user owns, or a relay), so
  webhook URLs survive a restart.
- No runtime fetches from a repository branch. Model catalogs ship with releases or come
  from a versioned, signed endpoint.

### 3.7 Scheduler and health

- One scheduler for all timed work, aware of system sleep, with per-job dedup.
- Every background service reports health (ok, degraded with reason, off), shown on one
  status screen. No error-discarding `catch`.
- A first-run self-test: spawn an agent, deliver a message, receive a reply, read usage.

### 3.8 UI

- A router and one overlay manager. No fixed z-index numbers.
- Global features get their own places: Tasks, Ask Me, Triggers, Memory and Integrations do
  not depend on which agent is selected. Pending questions show a badge.
- One agent form for add and edit. Structured launch options, with the command line shown as
  a read-only preview.
- One settings save model.
- Components stay small and hold no process control.
- The office floor is a module that takes state and emits clicks. It reads theme tokens, and
  terminals use a shared renderer budget so the floor is not evicted from WebGL.
- Accessibility from the start: dialog roles, focus traps, keyboard access to tabs, menus
  and reordering. All copy through i18n, logical CSS properties for RTL.
- Design tokens generated from one source for CSS and TypeScript.

### 3.9 Memory

- Notes are records with a kind (rule, fact, decision), an author and a time, stored in
  SQLite and exported to markdown.
- Search is embedded: SQLite FTS for text, and an in-process vector index for meaning if
  wanted. No external Python CLI.
- Memory is scoped per agent with explicit sharing, and redacted for secrets before indexing.

### 3.10 Engineering baseline

- CI runs typecheck, lint and tests on macOS, Windows and Linux, and nothing is
  `continue-on-error`.
- A fake engine CLI for PTY and delivery tests. Component tests. A packaged-app smoke test.
- The RPC schema is one definition that generates the client, the handlers' types and
  validation, so a method without a handler cannot ship.
- The app repo holds the app. The site, blog and video tooling move out.

### 3.11 Devices, projects, remote access and previews

Added on 2026-12-11 at the owner's request. None of this exists in the current app.

```
Phone / browser / desktop shell        clients: the same web app
        |  encrypted session
Relay (optional, run by the owner)     forwards bytes, cannot read them
        |  outbound connection from each node
Node on device A      Node on device B      Node on a server
  projects, agents      projects, agents      projects, agents
```

**Projects.** One node holds many projects. A project is a folder plus its own agents, tasks,
memory, triggers and event log. Every row and every API call carries a project id from the
first stage, because adding it later touches everything.

**Devices.** Each machine runs one node. A client lists every node it is paired with and
shows their projects in one view. Pairing is a one-time code or QR shown by the node; the
result is a key pair per client, which the node can revoke.

**Reaching a node.** Three ways, in the order they should be built:

1. Same machine: `localhost`, no setup.
2. Same network: direct connection to the node's address, paired by QR.
3. Anywhere: each node keeps an outbound connection to a relay, and clients connect to the
   relay. The relay is a small service the owner hosts; traffic is encrypted between client
   and node, so the relay sees only sizes and timing.

A phone cannot reach a computer behind a home router without something in the middle. "No
third party" therefore means the relay is the product's own, self-hostable, and not that
there is no relay.

**Previews (the ngrok replacement).** The node forwards a local port through the session the
client already has, so a dev server on `localhost:3000` of device A opens on the phone at a
preview address. Rules:

- Private by default: only paired clients can open a preview.
- A share link is opt-in per port, expires, and can be revoked.
- Each preview gets its own origin, so a previewed page cannot read the app's own session.
- Agents can list and request previews through the tool server; opening one to the public
  needs human approval.

**Agent browser view.** When an agent drives a browser, the node streams that browser's
screen to the client (frames from the browser's debugging protocol) with optional take-over
of mouse and keyboard. This is separate from port previews: one shows the site, the other
shows what the agent is doing in it.

**What this adds to security (section 3.6).**

- The node binds to loopback until the user turns on network access.
- Every connection is authenticated; there is no unauthenticated local API.
- Per-client permissions: a phone can be limited to viewing, answering questions and
  approving.
- All remote sessions are recorded in the event log.

**Clients over time.** Web app first, laid out to work at phone width. Then a desktop shell
for the things a browser cannot do (tray, notifications when closed, auto-start of the
node). Then a mobile app; until it exists the web app installs to the home screen and
receives push notifications.

### 3.12 Additions proposed during planning

Not requested by the owner; each is optional.

| Addition | What it gives | Depends on |
|---|---|---|
| Approve from the phone | Push notification for agent questions and permission requests, answered in one tap | Remote access |
| Review before merge | Each task's changes sit in a worktree; the user sees the diff and accepts or rejects | Worktrees |
| Session timeline | Scrub through what an agent did, from the event log | Event log |
| Budgets per project | A spend limit that pauses the project's agents, with the reason shown | Usage readers |
| Team templates | Export and import a set of agents, roles and skills | Agents |
| Run on a server | Install the node on a remote machine and use it like any other device | Remote access |
| Project backup | Export and restore one project as one file | Event log |
| Command-line client | Script the node: start agents, send messages, read status | API |

## 4. What to drop

| Drop | Reason |
|---|---|
| Git as the hive store | Mail, memory and logs are already git-ignored; it needed heavy guarding after 7.5 GB and 200 GB incidents |
| Floors as separate processes | Only exist because services are process-global |
| `mempalace` dependency | External Python process per query, three vendor-bug workarounds |
| Tunnelmole with patched internals | URL changes on every start and about every 12 hours |
| Three Slack transports | Keep Socket Mode; add Events API only if the tunnel story is solved |
| Second editor (CodeMirror) | Its host screen is never mounted |
| Editing the user's real CLI config | Use per-agent homes for every engine that allows it |
| Unused dependencies | `libsodium-wrappers` and `localtunnel` are reported unused (grep only; confirm) |
| Dead code listed in [11](11-renderer-state-and-terminal.md), [12](12-ui-screens-and-flows.md), [13](13-office-scene-and-design-system.md) | Mock loop, `CommandBar`, `TerminalView`, `FilesTab`, `ToolBubble` and others |
| The stale specs | `SPEC.md` (tmux design), root `DESIGN.md`, `MEMORY_GRAPH_SPEC.md`, parts of `HIVE.md` |

## 5. What to keep or lift

These are sound and expensive to rediscover. Code is MIT; keep the notice.

| Keep | Where | Why |
|---|---|---|
| The product shape | [01](01-product-overview.md) | One orchestrator, real CLIs on the user's subscriptions, local data, visible office |
| PTY handling knowledge | [05](05-agent-runtime-and-engines.md) sections 1 and 9 | Output coalescing, the macOS fd-leak workaround, ConPTY patch, Windows shim handling, PATH resolution |
| Per-engine facts | [05](05-agent-runtime-and-engines.md) matrix | Flags, config files, hook formats, resume forms for 13 CLIs |
| Submit encodings | [05](05-agent-runtime-and-engines.md) section 7 | Needed for the fallback path |
| `safeGit` design | [09](09-config-fs-git-skills-updates.md) | Command allow-list, filtered config, scrubbed environment |
| `safeResolve` | [09](09-config-fs-git-skills-updates.md) | Symlink-aware containment; pair it with main-owned roots |
| Sealed store | [08](08-integrations-triggers-secrets.md) | AES-256-GCM envelopes bound to ref and use, key wrapped by safeStorage |
| Integration broker pattern | [08](08-integrations-triggers-secrets.md) | Agents call a loopback broker and never see the key |
| Memory archive move | [06](06-memory.md) | Backup, append, verify, atomic swap; aborts leave the source untouched |
| Webhook signature checks | [08](08-integrations-triggers-secrets.md) | GitHub, Linear, Telegram formats |
| Terminal details | [11](11-renderer-state-and-terminal.md) sections 6-10 | WebGL lease and release, resize coalescing, OSC replies, Arabic and IME handling |
| Character recipes and pathfinding | [13](13-office-scene-and-design-system.md) | Procedural sprites need no image files; replace the cast data |
| Renderer recovery | [02](02-main-process.md) | Auto-reload limits, hang dialog, orphan sweep, damaged-file handling |
| The pure-logic tests | [14](14-build-test-release.md) | About 1,100 test calls document edge cases worth porting as cases |

## 6. Build order

Revised on 2026-12-11 for web first, many devices and previews. Each stage ends with
something that runs and is tested.

1. **Foundation.** Repo, CI on three OSes, headless node, typed contracts package, authenticated
   API over WebSocket, pairing with scoped device permissions, SQLite event store with
   project and owner ids, commands with receipts so a retry after a reconnect is safe, config
   with migrations, health reporting.
2. **One agent, one engine.** PTY manager, Claude Code adapter with per-agent home, hooks,
   threads that outlive the engine process, status reducer in the core, headless terminal,
   fake CLI for tests.
3. **Git and isolation.** One worktree per task, checkpoints as hidden refs, diff per turn
   and against the base branch, commit, push and pull request from the node. This is what
   makes parallel agents on one repo safe, so it comes before many agents.
4. **Messaging.** Agent tool server with per-agent tokens, message and task model, explicit
   ack, orchestrator role, Ask Me.
5. **Second engine.** Codex adapter. This is the test of the adapter interface.
6. **Web UI with the factory floor.** Built from the approved design system: factory floor
   as home, roster, agent details and terminal, tasks, review gate with the diff, Ask Me,
   add and edit agent, settings, onboarding. Works at phone width. The floor only draws
   state the node reports.
7. **Guard rails.** Usage readers, token caps, breaker with real enforcement, permission
   modes with Supervised as the default, OS sandbox per agent, approval flow.
8. **Same-network access.** QR pairing, port previews on the local network, home-screen
   install and push notifications.
9. **Relay and many devices.** Self-hostable relay, end-to-end encryption, device list,
   previews and share links from anywhere, agent browser view.
10. **Memory.** Notes, search, archive, markdown export.
11. **Triggers and integrations.** Scheduler, sealed store, broker with grants, webhooks
    (which can now use the relay for a stable address), Slack.
12. **Desktop shell.** Installers, signing, auto-update, tray, node auto-start.
13. **Mobile app.** Uses the same client runtime package as the web app.
14. **Extras.** Files view, skills and MCP catalog, more engines, voice, more locales,
    team accounts and roles, items from section 3.12.

Order revised again on 2026-12-11 after the owner's direction in
[18](18-product-direction.md): Git and worktrees moved from Extras to stage 3, and the
factory floor ships with the web UI instead of after it.

Stages 1 to 7 are the product on one machine. Stages 8 and 9 are what the current app does
not have.

## 7. Risks

- **Engine CLIs change without notice.** Pin tested versions per adapter, detect the
  installed version, and show "untested version" instead of breaking silently.
- **Headless interfaces differ per engine and some have none.** The terminal fallback stays
  necessary; keep it isolated and measured.
- **Subscription terms.** Driving a subscription CLI from another program may be restricted
  by a provider's terms. Check each engine's terms before launch; this was not reviewed here.
- **Windows.** The changelog shows it as a steady source of bugs and about half of downloads.
  Test on it from stage 2.
- **Remote access widens the attack surface.** The node runs agents that can execute code,
  so anyone who reaches it controls the machine. Pairing, encryption and per-client
  permissions are part of stage 1, not a later hardening pass, and need an outside review
  before the relay is public.
- **Running a relay is an ongoing cost.** It needs hosting, uptime and abuse handling for
  share links. Self-hosting must stay possible so the product works without the owner's
  relay.
- **Scope.** The current app has about 20 feature areas. Rebuilding all of them at once
  repeats its history.

## 8. Open items from the scan

- The full test suite did not finish in 9 minutes here and at least 11 test files report
  failures; causes not investigated ([00](00-README.md)).
- Git history and the 0.5.x changelog are missing, so the reasons behind some design choices
  are known only from code comments.
- Items marked "unverified" in each doc.
- The three published Pro price lists disagree ([15](15-history-and-lessons.md)).
