# 16. Rebuild plan

This document turns the findings in docs 02 to 15 into a plan. The facts it rests on are in
those docs; the architecture and ordering here are recommendations.

## 1. Decisions to make before any code

These set the name, the art, the licence and the scope, so they come first.

| # | Decision | Why it cannot wait | Recommendation |
|---|---|---|---|
| 1 | Name, cast and icon | The current name is a letter-swap of Dunder Mifflin, the 15 cast members match *The Office*, and one file ships catchphrases. Cover is a parody disclaimer only ([13](13-office-scene-and-design-system.md)) | Decided by the owner on 2026-12-11: the product is **Warsha — ورشة**, with robots named after animals from Arabic heritage. Name checks (trademark, domain, package names) are still to run. On 2026-12-12 the owner said a domain cannot be bought yet, so nothing in the product may depend on a specific domain until one is chosen |
| 2 | Tile art | The LimeZu licence forbids redistribution, yet the raw PNGs are in a public repo, and the required credit is in no in-app surface | Commission or draw original tiles, or use art whose licence allows redistribution |
| 3 | Fork or clean start | The code is MIT, so reuse is allowed with the copyright notice kept. Two ported files lack upstream notices | Clean start. Lift only the small pure modules listed in section 5, with notices |
| 4 | Shell | Decided by the owner on 2026-12-11: web first, desktop later, other systems over time | The core is a headless service from day one and the UI is a web app it serves. A desktop shell wraps the same web app later (section 3.11) |
| 5 | Which engines at launch | 13 are listed; only Claude Code and Codex have full support (hooks, usage, model detection) | Launch with two or three engines done properly. Add others through the adapter interface |
| 6 | Distribution | Signing, notarisation and auto-update were built, repeatedly fixed, then removed ([15](15-history-and-lessons.md)) | Signed installers with auto-update from the first release. Build-from-source limits the audience to developers |
| 7 | Editions | Classic and Pro became two version lines with a manual backport | One codebase. If there is a paid tier, gate it by licence check, not by a second repo |
| 8 | Keep a visual floor? | In the old app the office floor was the identity, and also 2,000 lines competing with terminals for WebGL contexts | Decided by the owner on 2026-12-11: the factory floor is the home screen. It is an isolated module that only reads state (section 3.8) |
| 9 | Remote access | Decided by the owner on 2026-12-11: same-network access first, relay later | Stage 8 ships without a server. The relay is stage 9 and must not require rework of pairing or the API (section 3.11) |
| 10 | Who designs the UI | Decided by the owner on 2026-12-11: the identity and the front end are made in Claude Design | Code implements those designs. [17](17-identity-brief.md) is the brief and the screen list. The art direction was adopted on 2026-12-11: the factory floor is the home screen, and [design-system.html](../design/design-system.html) with `system.css` is the design system every screen follows |
| 11 | Technology | Stage 1 cannot start without it | Decided by the owner on 2026-12-12: TypeScript everywhere; the node runs on Node.js with SQLite; the web app is React with Vite, TanStack Router, a small store fed by the shared client runtime, plain CSS from `system.css`, xterm.js for terminals, and the factory floor on Canvas 2D outside React; no Next.js; i18n from the first screen; one monorepo in the Warsha repository. Section 3.15 |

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

Rewritten on 2026-12-12 for Warsha, after the owner's direction and the T3 Code lessons in
[18](18-product-direction.md). Sections 3.1, 3.8, 3.11 and 3.12 keep their numbers because
other documents point at them. Sections 3.13 to 3.15 are new.

### 3.0 Vocabulary

One word per thing, used the same way in code, API and interface.

| Term | Meaning | On the factory floor |
|---|---|---|
| Node | The headless core running on one machine. It owns all state and all processes | A device |
| Client | A web page, desktop shell or mobile app connected to a node. It only views and sends commands | Not shown |
| Project | A folder with its own agents, tasks, memory and event log | A factory |
| Agent | A configured worker: role, engine, permission mode, instructions | A robot |
| Lead | The agent that splits goals into tasks and assigns them | The lead robot |
| Thread | The durable conversation and history of one agent on one task. Owned by the node | The robot's work on a crate |
| Session | One running engine process attached to a thread. It can stop, crash and resume | The robot being switched on |
| Turn | One cycle: a prompt goes in, the agent works, it stops | One burst of work |
| Task | A unit of work with a key, a branch and a worktree | A crate |
| Stage | A step a task passes through. Each project defines its own list | A station |
| Checkpoint | The workspace as it was at the end of a turn, kept as a hidden Git ref | Not shown |
| Review gate | The last stage, where the human reads the diff and approves or sends back | The gate before shipping |

"Office", "floor" in its old sense, "hive", "god" and "temp" from the old app are not used.

### 3.1 Processes and packages

```
Clients (web, desktop shell, mobile)   view state, send commands, hold no truth
     |  typed commands + event stream over one authenticated WebSocket
Node (headless core)                   owns state, Git, processes, orchestration
     |
     +-- Engine adapters    one per engine, behind one interface
     +-- Sessions           one engine process per active thread, in its worktree
     +-- Tool server        what agents call to message, update tasks and ask the human
```

- The node is a service started from the command line or as a background service. It serves
  the web client and the API. Closing every client stops nothing.
- The node never imports a desktop framework. The desktop shell and the mobile app are
  clients like any other.
- One node serves any number of projects. A project is a value passed to services, never a
  process-global.
- Orchestration (who gets which task, when an agent is woken, when a task moves stage) runs
  in the node. A client never decides any of it.
- CPU-heavy or blocking work (transcript parsing, indexing, Git) goes to worker threads.

**Packages.** Split from the first commit, because adding the boundaries later touches
everything:

| Package | Holds | Used by |
|---|---|---|
| `contracts` | The schemas of every command, event and read model. No logic | Everything |
| `node` | The core: event store, orchestration, Git, sessions, tool server | The node binary |
| `adapters/<engine>` | One engine each, implementing the adapter interface | `node` |
| `client-runtime` | Connection, reconnection, command sending and the client-side state store | Web, desktop, mobile |
| `web` | The interface and the factory floor | Browser, desktop shell |

A command with no handler, or an event the client does not know, is a type error at build
time, because both sides are generated from `contracts`.

### 3.2 State: one event log in SQLite

One SQLite database per project replaces the old mix of `config.json`, `roster.json`, hive
files, localStorage and in-memory maps.

- **Events are the record.** An append-only `events` table: message sent, delivered, read;
  task created, moved, sent back; session started, stopped; turn started, ended; question
  asked, answered; checkpoint saved; permission requested, granted, denied.
- **Read models are derived.** Tables for agents, threads, tasks, questions, the floor and
  usage are projections of the events and can be rebuilt from them.
- **Commands carry an id and leave a receipt.** A client that reconnects and sends the same
  command again gets the stored result; the command does not run twice.
- **Side effects go through an outbox.** Starting a process, sending a notification or
  calling Git is written as a row and run after the commit.
- **One transaction** writes the events, the projections, the receipt and the outbox rows.
  Either all of it happened or none of it did. This is the cure for the stuck and
  duplicated states listed in [15](15-history-and-lessons.md).
- Clients subscribe to changes. Nothing polls.
- A restart recovers everything, because delivery state, pending questions and queued
  effects are rows.
- Every row carries a project id and an owner id from the first stage, so many projects
  and, later, teams do not need a migration of every table.

The node does not use Git for its own state. Git is for the user's work only (section 3.13).
The promise of plain files is kept by export: memory and task boards as markdown in the
project folder, written by the node.

Settings stay in a small versioned config file with a schema and explicit migrations.
Secrets never go in it.

### 3.3 Messaging: a protocol, not keystrokes

- Agents send and receive through a tool, not by writing files: an MCP server (or a small
  CLI where an engine has no MCP) exposed by the node, with `send_message`, `read_inbox`,
  `ack`, `update_task`, `ask_human`, `search_memory`, `request_preview`.
- Each agent's connection carries its own token, so identity is authenticated and the node
  enforces who may do what. "Lead only" is a permission check.
- Messages are validated against a schema, have deadlines, and are acked explicitly.
- Waking an idle agent still needs a prompt. It goes through the engine's own non-terminal
  interface where one exists (Claude Code's stream-JSON or SDK mode, Codex's app-server).
  Typing into a terminal is the fallback for engines with nothing better, in one module.
- Loop protection counts agent-to-agent exchanges per thread, with backoff and escalation
  to the human.
- Every message between agents is an event, which is what the Chat screen lists and what
  the courier on the floor draws.

### 3.4 Engine adapters

One interface, one package per engine, no `engine === 'claude'` branches anywhere else.
[05](05-agent-runtime-and-engines.md) section 13.3 lists the methods the old code needed.
In outline:

- `detect()`, `install()`, `signInStatus()`
- `capabilities`: hooks, usage, resume, rollback, permission modes, sandbox, model list,
  MCP, headless prompt delivery, turn-end signal
- `prepareHome(agent)`: write config into a per-agent home, never the user's real config
- `launch(thread, options)`: returns argv as an array, never a command string
- `deliver(prompt)`, `interrupt()`, `compact()`, `resume(sessionRef)`
- `events()`: a normalised stream (turn start, tool call, permission request, turn end)
- `usage()`: tokens and cost, or an explicit "not available"

The node asks what an engine can do, never which engine it is. The interface reads
`capabilities` and hides or labels what an engine cannot do: a token cap is not offered for
an engine with no usage reader, and an engine with no sandbox is labelled "Not sandboxed".

Launch with Claude Code, then Codex. The second adapter is the test of the interface.

### 3.5 Threads, sessions and agent status

- **The thread belongs to the node.** Its messages, turns, tool calls and checkpoints are
  events in the project database. It does not live inside the engine's own transcript.
- **A session is disposable.** It is one engine process attached to a thread, running in the
  task's worktree. If it crashes or the machine restarts, the node starts a new session and
  resumes the thread, using the engine's own resume where it has one and a replayed summary
  where it does not.
- **One agent can have several threads**, one per task it has worked on. At most one
  session per thread runs at a time.
- **Status has one writer.** A reducer in the node, fed by adapter events, produces an
  enumerated state per agent: working, waiting, failed, idle, done. Nothing else may set it.
- The node keeps a headless terminal emulator per session, so screen state does not depend
  on a window. The terminal in a client is a mirror that can re-attach and replay
  scrollback.

### 3.6 Security

**Agent permission modes.** Four, enforced in the node and set per agent:

| Mode | The agent may, without asking |
|---|---|
| Supervised (default) | Read. Everything else asks: commands, and file changes outside its worktree |
| Accept edits | Edit files inside its worktree. Commands still ask |
| Auto | Also run commands on an allow list. Anything else asks |
| Full access | Everything. Offered only with a warning, and intended for a sandbox |

The default is Supervised. A wider mode is a deliberate choice per agent, and it shows on
the agent's row.

**Sandbox.** Each session runs in an operating-system sandbox where the engine and the
system support one, scoped to the task's worktree and a network allow list. Where there is
none, the interface says "Not sandboxed" on the agent and in Settings. It never implies
protection that is not there.

**Client scopes.** A paired client holds one scope, enforced in the node (section 3.11):

| Scope | May |
|---|---|
| View | See everything, change nothing |
| Answer | Also answer questions and approve or deny permission requests |
| Operate | Also use terminals, edit files, change agents and settings |

**Rules**

- Each agent gets its own credentials and an explicit grant list: which integrations, which
  secrets, which folders. The default is none.
- Anything that widens exposure needs human approval: opening a webhook, making a preview
  public, changing receivers, adding an agent, widening a permission mode.
- All secrets go in a sealed store. Clients get "is set" flags, never values.
- The node binds to loopback until the user turns on network access. There is no
  unauthenticated API, including on loopback.
- Hooks fail closed where the engine allows it. Where an engine cannot be gated, the
  interface says so.
- Every payload and its sender are validated. File and Git operations take a task id or an
  agent id, and the node resolves the folder. A client never passes a path root.
- No runtime fetches from a repository branch. Model catalogs ship with releases or come
  from a versioned, signed endpoint.
- Every remote session and every approval is an event in the log.

### 3.7 Scheduler and health

- One scheduler for all timed work, aware of system sleep, with per-job dedup.
- Every background service reports health (ok, degraded with a reason, off), shown on one
  status screen. No `catch` that discards an error.
- A first-run self-test: start a session, deliver a message, receive a reply, read usage,
  create and remove a worktree.

### 3.8 UI and the factory floor

The approved design is in [../design/](../design/index.html). The interface implements it.

- A router and one overlay manager. No fixed z-index numbers.
- The sections of the sidebar are global to a project and do not depend on which agent is
  selected: Home, Chat, Agents, Tasks, Review, Questions, Previews, Usage, Memory.
- One agent form for add and edit. Structured launch options, with the command line shown
  as a read-only preview.
- One settings save model.
- Components stay small and hold no process control.
- Accessibility from the start: dialog roles, focus traps, keyboard access to tabs, menus
  and reordering. All copy goes through i18n and layout uses logical CSS properties, so
  Arabic right-to-left is a translation and not a rebuild.
- Design tokens are generated from one source (`system.css`) for CSS and TypeScript.

**The factory floor is a read model.**

- The floor module takes a floor state and emits clicks. It has no write access to
  anything and no timers that invent state.
- The node computes the floor state from events: which robot is at which station, what it
  is doing, where each crate is, who is talking to whom. A projection called `floor` holds
  it, like any other read model.
- Animation only interpolates between two reported states: a crate slides from the station
  it left to the one it reached. Nothing moves to look busy. An idle agent stands still.
- When the connection to a node drops, the floor dims, stops, and says how old the picture
  is. It does not keep moving on old data.
- The floor is drawn on a 2D canvas, as in the simulation, with a level of detail that
  drops labels and small parts when zoomed out. It shares no rendering budget with
  terminals.
- Stations are generated from the project's stages (section 3.14), not drawn by hand.

### 3.9 Memory

- Notes are records with a kind (rule from the human, or something an agent learned), an
  author, a source task and a time, stored in SQLite and exported to markdown.
- Each use of a note by an agent is an event, which is what the Memory screen lists under
  "Where it was used".
- Search is embedded: SQLite full-text search, and an in-process vector index for meaning
  if wanted. No external tool.
- Notes are scoped to a project, readable and editable by the human, and redacted for
  secrets before indexing. Forgetting a note stops its use from the next turn.

### 3.10 Engineering baseline

- CI runs typecheck, lint and tests on macOS, Windows and Linux, and nothing is
  `continue-on-error`.
- A fake engine CLI for session, delivery and resume tests. Component tests. A smoke test
  of the packaged node.
- Tests for the event store cover replay, a repeated command, and a crash between commit
  and side effect.
- The repository holds the product. A site, blog or video tooling lives elsewhere.

### 3.11 Devices, projects, remote access and previews

Added on 2026-12-11 at the owner's request. None of this exists in the old app.

```
Phone / browser / desktop shell        clients: the same web app
        |  encrypted session
Relay (optional, run by the owner)     forwards bytes, cannot read them
        |  outbound connection from each node
Node on device A      Node on device B      Node on a server
  projects, agents      projects, agents      projects, agents
```

**Projects.** One node holds many projects. Every row and every API call carries a project
id from the first stage.

**Devices.** Each machine runs one node. A client lists every node it is paired with and
shows their projects in one view, grouped by device.

**Pairing.** The node shows a one-time QR code and a short code that expire in minutes.
The result is a key pair for that client and a scope (View, Answer or Operate, section
3.6). The node can revoke a client at any time, and a client unused for 30 days must pair
again.

**Reaching a node.** Three ways, in the order they are built:

1. Same machine: `localhost`, no setup.
2. Same network: a direct connection to the node's address, paired by QR.
3. Anywhere: each node keeps an outbound connection to a relay, and clients connect to the
   relay. The relay is a small service the owner hosts. Traffic is encrypted between client
   and node, so the relay sees only sizes and timing.

A phone cannot reach a computer behind a home router without something in the middle. "No
third party" therefore means the relay is the product's own and self-hostable, not that
there is no relay. Pairing and the API are the same for all three, so adding the relay in
stage 9 changes no earlier code.

**Previews.** The node forwards a local port through the session the client already has,
so a dev server on `localhost:3000` of device A opens on the phone at a preview address.

- Private by default: only paired clients can open a preview.
- A share link is opt-in per port, expires, and can be revoked.
- Each preview gets its own origin, so a previewed page cannot read the app's own session.
- Database ports are never forwarded.
- Agents can list and request previews through the tool server. Making one public needs
  human approval.

**Agent browser view.** When an agent drives a browser, the node streams that browser's
screen to the client, with optional take-over of mouse and keyboard. This is separate from
port previews: one shows the site, the other shows what the agent is doing in it.

**Clients over time.** The web app first, laid out to work at phone width. Then a desktop
shell for what a browser cannot do (tray, notifications when closed, starting the node at
login). Then a mobile app built on the same `client-runtime`; until it exists, the web app
installs to the home screen and receives push notifications.

### 3.12 Additions proposed during planning

Not requested by the owner; each is optional. "Review before merge" and "Approve from the
phone" were on this list and are now part of the core design (sections 3.13 and 3.6).

| Addition | What it gives | Depends on |
|---|---|---|
| Session timeline | Scrub through what an agent did, from the event log | Event log |
| Team templates | Export and import a set of agents, roles and instructions | Agents |
| Run on a server | Install the node on a remote machine and use it like any other device | Remote access |
| Project backup | Export and restore one project as one file | Event log |
| Command-line client | Script the node: start agents, send messages, read status | API |

### 3.13 Git, worktrees, checkpoints and the review gate

Git is how work is isolated, reviewed and shipped. It is in the core, not an extra.

- **One worktree per task.** When a task leaves the backlog, the node creates a branch
  (`warsha/<task-key>`) and a worktree for it. Every session working on that task runs in
  that worktree. Two agents never write to the same folder, which is what makes running
  many agents on one repository safe.
- **Checkpoints.** At the end of every turn the node saves the worktree as a hidden Git ref
  (`refs/warsha/checkpoints/<task>/<turn>`). Checkpoints never add commits to the task's
  branch or to the user's branches. Restoring one puts the worktree back to that turn and
  records an event.
- **Diffs.** The node can show the change of one turn (between two checkpoints) or of the
  whole task (against the base branch).
- **The review gate is the Git moment.** A task at the gate is a branch with a diff and the
  results of its checks. Approving commits what is pending, pushes the branch and opens the
  pull request. Sending back returns the task to a chosen stage with the human's reason.
- **Shipped means merged.** The node watches the pull request and moves the task to Shipped
  when it merges. Then it removes the worktree and its checkpoints.
- **The base branch is protected by default.** Agents cannot push to it; the only path into
  it is the gate.
- The node runs Git itself, with arguments as arrays. Agents may use Git inside their
  worktree within their permission mode, but branch, push and pull request go through the
  node.
- A project that is not a Git repository still works, without the gate's diff, and the
  interface says what is missing.

### 3.14 Tasks, stages and the line

- **A task is the crate.** It has a key, a title, an owner agent per stage, a branch, a
  worktree and a current stage.
- **Stages come from the project.** Each project stores an ordered list of stages. The
  default is Planning, Build, Test, Docs, Review. The board columns and the stations on the
  floor are both generated from this list, so they always agree.
- **Each stage names a role and how many agents staff it.** That is what sets how many
  stations the floor draws and how many production lines run in parallel.
- **Tasks move forward on an event**, when the agent at a stage reports it done and the
  stage's checks pass. The lead assigns the next agent.
- **Tasks can move backward.** A failed test or a "send back" at the gate returns the task
  to an earlier stage with the reason attached. The board marks it "Sent back", and the
  floor shows the crate travelling back along the belt. A floor that only moves forward
  would hide rework.
- **No overtaking inside a line**, so the picture stays readable; a blocked task is shown
  as blocked, with which agent or question it waits for.
- **Budgets stop assignment.** When a project reaches its daily budget, the lead stops
  assigning tasks and the floor says why.

### 3.15 Technology

Decided by the owner on 2026-12-12, on the designer's recommendation. No alternative was
benchmarked; the choice follows from what the plan needs.

| Part | Choice | Reason |
|---|---|---|
| Language | TypeScript, in every package | One language, so the types in `contracts` are shared for real |
| Node runtime | Node.js | Claude Code's SDK is a TypeScript library, and terminal handling is mature there |
| Storage | SQLite, one file per project | No server to install |
| Web build | Vite, plain React app | The node serves the built files. No Next.js: there are no public pages and the node is already the server |
| Routing | TanStack Router | Typed routes |
| Client state | `client-runtime` with a small store (Zustand) | State comes from the node's event stream; the interface holds almost none |
| Styling | Plain CSS with the tokens in `system.css` | The design system is already written this way |
| Terminal view | xterm.js | The standard |
| Factory floor | Canvas 2D, outside React | React only mounts it and passes state; 50 animated robots must not re-render a component tree |
| Languages | An i18n library from the first screen | Arabic becomes a translation, not a rebuild |
| Mobile, later | React Native on the same `client-runtime` | The reason to prefer React over lighter frameworks |
| Repository | One monorepo in the Warsha repository | Docs, design and code stay together |

Known costs, and the answer to each:

- Node.js is slow at heavy computation: transcript parsing and indexing go to worker threads.
- Terminals and SQLite need native add-ons per operating system: CI builds and tests on
  macOS, Windows and Linux from stage 1.
- Types disappear at runtime: every message crossing a boundary is validated against
  `contracts`.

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
   ack, the lead role, questions to the human.
5. **Second engine.** Codex adapter. This is the test of the adapter interface.
6. **Web UI with the factory floor.** Built from the approved design system: factory floor
   as home, chat, agents, agent details and terminal, tasks, review gate with the diff,
   questions, add and edit agent, settings, onboarding. Works at phone width. The floor only draws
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
