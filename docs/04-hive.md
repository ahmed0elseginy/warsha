# 04 — The hive (multi-agent coordination layer)

Scope: how agents exchange messages, share a task board, get woken, get compacted/cleared/resumed, and how all of it is persisted and committed. Source of truth is the code as of this checkout; `HIVE.md` is the old design doc and is partly stale (see section 14).

How this document was produced: `src/main/hive.ts` was read directly for the hive core (types, `ensureHive`, `ensureAgent`, registry mutations, prompt builder, router, ledger, mail scans, commit plumbing, generated docs, the Claude hook shim) and `src/main/hiveCommitQueue.ts` in full. The provider-specific installers inside `hive.ts` (lines ~880-1430 node launcher and Windows hook wrappers, ~2411-2570 MCP/skills/proxy bridge, ~3627-4157 Antigravity/Gemini/Codex/Pi/OpenCode/Crush/Grok hook installers, ~5066-5595 the other shims) were only skimmed: they belong to the provider/hook subsystem. The remaining files in scope were read by three research passes and their facts are cited with file:line; anything not traced to a line is marked **unverified**.

Paths are relative to the repo root. `hive.ts` means `src/main/hive.ts`; `index.ts` means `src/main/index.ts`.

---

## 1. Model in one page

- A hive is a directory `<harnessHome>/hive/` (`hive.ts:844-847`). It is a local git repo. Only the app's main process runs git in it.
- Each agent is a real CLI process in a pty. It has a private folder `hive/agents/<id>/` with `inbox/`, `outbox/`, `memory.md`, `handoff.md`, `identity.md`.
- An agent sends a message by writing one JSON file into its own `outbox/`. A router in the main process polls every outbox every 1.5 s, normalizes the message, writes it into the recipient's `inbox/` and archives the original under `outbox/.sent/`.
- Nothing in the recipient's process notices the new file. The app wakes the recipient by **typing a text block into its terminal** when it looks idle. Since 0.5.6 that text contains the messages themselves, and the app moves those inbox files to `inbox/.done/` when the turn ends.
- The orchestrator ("god", displayed as "Michael") is an ordinary agent with id `god`, a longer system prompt, sole write authority over `board.md`, and the ability to request temps, compacts and clears by writing JSON request files into folders the app polls.
- The shared plan is `board.md` (freeform) plus `tasks.json` (kanban). Agents edit `tasks.json` by hand; the app also edits it; the app re-keys and time-stamps whatever it finds.
- Every state change calls `hive.commit(msg)`, which only marks the repo dirty. A background queue runs `git add -A && git commit` at most once per 5 minutes.

---

## 2. On-disk layout

### 2.1 Hive root

`A` = agents (LLM processes), `M` = main process, `R` = renderer (through IPC to M), `G` = git-tracked, `I` = git-ignored.

```
<harnessHome>/
  roster.json                 UI floor snapshot (NOT in the hive; section 2.5)
  roster-backups/
  hive/
    .git/                     M only. Created by ensureHive (hive.ts:1517-1520)
    .gitignore                M merges HIVE_IGNORE_LINES append-only (hive.ts:1478-1491)
    PROTOCOL.md           G   M writes; A reads. Rewritten on every app start (hive.ts:1429-1435)
    COMMANDS.md           G   M writes; A (god) reads. Same refresh policy
    registry.json         G   M writes (atomic); A reads (god told to); hooks read
    board.md              G   god writes; everyone reads; M reads for size check
    board-archive.md      G   M appends full board copies before asking god to condense (hive.ts:3257-3265)
    tasks.json            G   A (god mainly) hand-edits; M merges/keys/stamps; R via IPC
    tasks-archive.json    G   M writes (hourly hygiene); R reads
    hygiene.json          G   M: {"boardAskedAt": <epoch ms>|null} (hive.ts:3270-3281)
    log.jsonl             I   M appends; A reads (told to); R reads tail of 200
    cost-ledger.jsonl     I   M appends one row per usage sample (hive.ts:4434-4452)
    fleet.json            I   M rewrites every 8 s; god reads; hook server reads for roster line
    token-usage.json      I   M (not traced)
    memory-index.md       ?   M writes when a temp starts; A reads (hive.ts:2661; writer in memoryIndex.ts, not read)
    hooks.sock            I   M listens (POSIX). Windows: named pipe \\.\pipe\munder-difflin-<sha1(root)[0:12]> (hive.ts:868-878)
    .floor-lock           I   M (single-instance floor lock; not traced)
    crashes/              I   M: <ISO stamp>-<agentId>.log, mode 0600, capped at 50 files (hive.ts:477, 4361-4408)
    bin/                  G   M writes on every ensureHive:
      cth-hook.cjs              Claude/Codex hook shim (HOOK_SHIM, hive.ts:4945-5006)
      proxy bridge shim         for hookless CLIs (PROXY_BRIDGE_SHIM)
      hive-compact.cjs          history-rewrite tool for the user, mode 0755 (hive.ts:1502-1505)
      md-limits, md-models      usage-limit and engine listings for agents (writeBrokerTools)
      node launcher + runtime/  bundled-node wrapper so shims run without `node` on PATH
    spawn-requests/       G   god writes <id>.json; M polls every 1.5 s; M moves to .done/ or .failed/
    compact-requests/     G   any agent writes <agent id>.json; M polls every 15 s; .done/ .failed/
    clear-requests/       G   god writes <agent id>.json; M polls every 15 s; .done/ .failed/
    hire-requests/        ?   god writes; M handles (referenced src/shared/hire.ts:10-15; handler not found in src/core — unverified)
    connections/README.md ?   M writes; A reads to request webhooks/schedules (hive.ts:2788; not traced)
    projects/<name>/      I   M or god creates; each is its own git repo (src/core/hiveProjects.ts)
    backups/, sync.git/   I   other subsystems
    agents/<id>/              section 2.2
```

`HIVE_IGNORE_LINES` verbatim (`src/shared/hiveRepo.ts:87-156`): `fleet.json`, `/projects/`, `hooks.sock`, `.floor-lock`, `cost-ledger.jsonl`, `log.jsonl`, `.DS_Store`, `crashes/`, `node_modules/`, `.npm-cache/`, `.yarn/cache/`, `.pnpm-store/`, `.venv/`, `__pycache__/`, `.pytest_cache/`, `.turbo/`, `.next/`, `.gradle/`, `.remotion/`, `/agents/*/memory.md`, `/agents/*/memory-archive.md`, `/agents/*/memory-archive-raw*.md`, `/agents/*/memory-archive-laptop.md`, `/agents/*/memory-archive-cloud.md`, `/agents/*/**/.sync-*.tmp`, `/sync.git/`, `/agents/*/handoff.md`, `/agents/*/codex-memory.md`, `/backups/`, `/bin/runtime/md-hook-*.cmd`, `facts.db-shm`, `facts.db-wal`, `/mtime-test-*/`, `/.palace-stage/`, `/token-usage.json`.

Consequence worth knowing before a rebuild: **memory, handoff, inbox, outbox, the event log and the cost ledger are all git-ignored.** What git actually versions is `registry.json`, `tasks.json`, `tasks-archive.json`, `board.md`, `board-archive.md`, `hygiene.json`, the generated docs, `bin/`, `identity.md`, and the request folders. The "git as audit layer" idea in `HIVE.md` no longer covers messages or memory.

### 2.2 Agent folder `hive/agents/<id>/`

```
identity.md          G  M rewrites on every spawn and on role change (hive.ts:1607-1608, 1939)
memory.md            I  A appends; M seeds once; M's reflect job moves old notes out (other subsystem)
memory-archive*.md   I  M writes (index + raw word-for-word archives)
handoff.md           I  A writes; M seeds once and trims every 10 min
last-session.md      ?  M writes before an app-initiated clear (not on either ignore list; so tracked)
cursor.json          I  M writes {"lastProcessed": null} once (hive.ts:1625-1626). NOTHING READS IT (grep: only hive.ts and the ignore list)
settings.json        I  M writes per spawn: Claude Code --settings file with hooks, sandbox, MCP (hive.ts:1913-1916)
.gitignore              M merges AGENT_IGNORE_LINES; also read by MemPalace mining (hive.ts:364-371)
inbox/               I  M writes <message id>.json; A reads only when a wake gives a path
inbox/.done/         I  M moves handled mail here (turn-end filing); A moves "yours to file" mail here
outbox/              I  A writes any *.json; M drains
outbox/.sent/        I  M moves routed files here, rewritten as routed; bad-<name> = quarantined
spawn-requests/      G  A writes <id>.json to start its own temp; M polls; .done/ .failed/
queued-messages/        M writes <sha256>.txt for long Antigravity submits (src/main/submitMessageFile.ts:11-26), dir 0700, file 0600
sleep-screen.ansi/.json I  M writes when an idle agent is put to sleep
.claude/skills/         M copies bundled skills per spawn (hive.ts:1614)
.codex/              I  Codex's private CODEX_HOME (per agent)
.broker, .cloud      I  M: current broker url/token pair; cloud state
<HIVE_IDENTITY_FILE>    M writes for non-Claude engines so identity survives a clear (hive.ts:1732-1736)
```

`AGENT_IGNORE_LINES` verbatim (`hiveRepo.ts:160-172`): `sleep-screen.ansi`, `sleep-screen.json`, `settings.json`, `cursor.json`, `inbox/`, `outbox/`, `.codex/`, `.broker`, `.cloud`.

Historical reason for `.codex/` being ignored: twenty Codex agents grew the hive `.git` to 7.5 GB and git's auto-gc then used 22 GB of RAM (`hive.ts:346-355`).

### 2.3 File schemas

#### Message (`HiveMessage`, `hive.ts:119-136`)

```ts
interface HiveMessage {
  id: string;            // harness-assigned on the outbox path: "<ISO with :. -> ->-<6 hex>", e.g. 2026-05-30T14-03-11-123Z-a1b2c3
  conversation: string;  // default "conv-<6 hex>"
  in_reply_to: string | null;
  from: string;          // outbox path: forced to the owning folder name
  to: string;            // agent id | "god" | "human" | "broadcast"
  act: 'request'|'inform'|'propose'|'query'|'agree'|'refuse'|'done'|'note';
  subject: string;
  body: string;
  hops: number;          // 0..12, harness-owned
  requires_reply: boolean;
  needs_human: boolean;  // carried, cosmetic only
  created_at: string;    // ISO; replaced by routing time if unparseable
  work?: string;         // optional work id, one line, max 64 chars
}
```

What an agent writes (from `PROTOCOL.md`, `hive.ts:4743-4753`):

```json
{
  "to": "pam",
  "act": "request",
  "subject": "Review the auth diff",
  "body": "Branch feat/auth, 3 files. Check token expiry handling.",
  "work": "V53-299"
}
```

What lands in `agents/pam/inbox/2026-12-11T09-14-02-551Z-9f3a1c.json` after routing:

```json
{
  "id": "2026-12-11T09-14-02-551Z-9f3a1c",
  "conversation": "conv-4be210",
  "in_reply_to": null,
  "from": "ryan",
  "to": "pam",
  "act": "request",
  "subject": "Review the auth diff",
  "body": "Branch feat/auth, 3 files. Check token expiry handling.",
  "hops": 0,
  "requires_reply": true,
  "needs_human": false,
  "created_at": "2026-12-11T09:14:02.551Z",
  "work": "V53-299"
}
```

(Example constructed from `normalize`, `hive.ts:2803-2830`; values illustrative.)

#### `registry.json` (`Registry`, `hive.ts:236-291`)

```json
{
  "godId": "god",
  "archivedMeaning": "person",
  "agents": {
    "god": {
      "id": "god", "name": "Michael", "provider": "claude",
      "role": "orchestrator (god)", "capabilities": [], "cwd": "/Users/x/office",
      "isGod": true, "status": "idle", "sleeping": false,
      "archived": false, "stopped": false, "cwdValid": true,
      "lastSeen": 1765444442551,
      "sessionId": "4bee2d68-...", "sessionHistory": ["..."], "refusedSessions": []
    }
  }
}
```

Fields per agent: `id, name, provider?, role?, capabilities?, cwd, isGod?, isAssistant?, status ('idle'|'working'|'blocked'|'gone'), sleeping?, lastSeen, archived?, stopped?, quickExits?, restoreHold?, onHold?, sessionId?, sessionHistory? (max 8), refusedSessions? (max 8), cwdValid?, goal?, character?, accent?`.

- `status` is written as `'idle'` at every spawn (`hive.ts:1643`) and set to `'idle'` on sleep; no code path in `hive.ts` sets `working`/`blocked`/`gone`. Live status lives in the hook server and `fleet.json`. Treat `status` here as dead.
- `archived` = a person closed it. `stopped` = no terminal and nobody chose that (crash, quit). "Live" = `!archived && !stopped` (`src/shared/agentLive.ts:33-35`).
- `onHold` = the human has it 1:1; orchestrator must not dispatch to it; broadcasts skip it.

#### `tasks.json`

```json
{
  "ticket": { "prefix": "V53", "next": 300, "aliases": { "auth-fix": "V53-299" } },
  "tasks": [
    {
      "id": "V53-299", "alias": "auth-fix",
      "title": "Fix token expiry", "description": "…",
      "assignee": "ryan", "status": "blocked",
      "dependsOn": [], "priority": 1,
      "createdAt": "2026-12-10T08:00:00.000Z",
      "startedAt": "2026-12-10T08:05:00.000Z", "updatedAt": "2026-12-11T09:00:00.000Z",
      "humanQA": [
        { "q": "**Which expiry?**", "askedAt": "2026-12-11T09:00:00.000Z", "from": "ryan",
          "options": [{ "label": "15 min" }, { "label": "1 h", "detail": "matches the old app" }],
          "recommended": 1 }
      ],
      "result": "…", "slack": { "channel": "C…", "thread_ts": "…" },
      "webhook": { "tokenHash": "<sha256>", "endpointId": "…" }
    }
  ]
}
```

Typed fields: `HiveTask` (`hive.ts:191-220`) and `HumanQA` (`hive.ts:165-181`). The file is deliberately open: god writes unmodelled fields (`result, repo, scope, origin, deliverable, commit, blockedOn, notes`) and every write path preserves unknown fields (`src/shared/taskLedger.ts:4-11`). Any other top-level key an agent adds is also preserved (`hive.ts:795-803`).

`tasks-archive.json`: `{ "tasks": [...] }`, same card shape plus `archivedAt`, `archiveReason` (`'done'|'stale'`), `archiveNote`; newest first.

#### `log.jsonl`

One JSON object per line, `{ "ts": <epoch ms>, "kind": "<kind>", ...fields }` (`hive.ts:4411-4416`). Append-only, never rotated by this code, git-ignored. Kinds emitted from `hive.ts`:

| kind | fields | where |
|---|---|---|
| `spawn` | agentId, name, isGod | 1656 |
| `cwd_invalid` | agentId, cwd, issue | 1659 |
| `message` | from, to, act, subject, id, delivered[] | 2985 |
| `drop` | reason (`hop-cap`/`no-inbox`/`malformed-json`/`delivery-failed`), from, to/file, id | 2859, 2980, 3102, 3143 |
| `outbox-repair` | from, file, repair | 3113 |
| `archived-recipient` | from, to, id, act, noSession?/stopped? | 2925 |
| `terminal-handoff` | from, to, act, subject, id, delivered | 3056 |
| `broadcast-skip-held` | id, skipped[] | 2891 |
| `inbox-settled` | agentId, count, why? | 2113 |
| `tasks`, `tasks-keyed`, `tasks-hygiene`, `tasks-write-refused` | counts / reason | 3315, 837, 3249, 3332 |
| `session`, `session-refused` | agentId, sessionId | 2231, 2270 |
| `archive`, `stopped`, `restore-hold`, `agent-sleep`, `agent-hold`, `rename`, `role` | agentId + flag | 1979, 2001, 2025, 1964, 2162, 2202, 1940 |
| `agent-exit` | agentId, exitCode, signal, abnormal, tailPath | 4400 |
| `hive-file-damaged`, `hive-repo-untracked`, `hive-repo-large`, `proxy-degraded`, `hook-transport`, `archived-meaning-migrated` | — | 660, 4598, 4608, 1850, 1911, 2047 |

Other modules append more kinds (`heartbeat`, `wake-retry`, `handoff-trim`, `last-session-saved`, `clear-requested`, `compact-requested`, `app` start/quit, …). Note `message` lines include the subject in clear text; bodies are not logged.

#### `cost-ledger.jsonl`

`{agent_id, session_id, ts, input, output, cache_read, cache_creation, model, usd}` per line (`hive.ts:4440-4451`).

#### `fleet.json` (`src/core/fleet.ts:32-80`)

`{ ts, floor, hooks, agents: [{ id, sleeping, status, name, role, cwd, isGod, breaker, tokens, usd, sessionUsd, lastTool, lastActiveSecAgo, inboxBacklog, onHold, contextTokens, contextLimit, contextPct }] }`. Rewritten every 8 s (`index.ts:8107`). Only live or sleeping agents are listed.

#### `identity.md` (`hive.ts:2577-2589`)

```
# Pam (pam)
- Role: designer
- Capabilities: figma, css
- Working directory: /Users/x/site
```
God gets two extra bullets (orchestrator statement; "monitor with fleet.json… `claude agents` does NOT list your hive siblings").

#### `memory.md`

Seed (`hive.ts:1618`): `# Memory — <name> (<id>)\n\n_Append durable facts, decisions, and context below._\n`. Convention taught to agents: a `## 📏 Rules (never moved)` heading (constant `RULES_HEADING`, `src/shared/memoryShape.ts`) whose content is never archived; everything else is "pinned notes" that the app moves word-for-word to `memory-archive-raw*.md` once over a cap, with `memory-archive.md` as an index. Caps (`RULES_CAP_BYTES`, `PINNED_NOTES_CAP_BYTES`) live in `memoryShape.ts`, not read here — **unverified values**.

#### `handoff.md` (`src/shared/handoff.ts`)

Seed (`:31`): `# Handoff: <name>\n\n_One section per piece of work. The app keeps the newest 12._\n`. Section shape:

```
## V53-299 | Fix token expiry
_touched: 2026-12-11T09:14:00Z_
State: …
Next: …
Files: …
Open: …
```

Limits: `HANDOFF_MAX_SECTIONS = 12` (`:24`), `HANDOFF_MAX_BYTES = 200_000` (`:26`). `HandoffJob` runs every 10 min (`src/main/handoffJob.ts:20`), no immediate run at start, moves the oldest sections beyond 12 (or while over the byte cap; the newest never leaves) into the raw memory archive, then swaps the file atomically and aborts if the agent edited it meanwhile.

#### `last-session.md` (`src/shared/lastSession.ts:112`)

Written before an app-initiated clear. Format:

```
# Last session before the clear

_Cleared <ISO> because <reason>. Work: "<work>"._

- Full conversation: <transcript path>
  Search it for a phrase when you need exact words. It can be very large: never read it whole.
- To reopen it, type /resume in your terminal.

## Earlier sessions
- <path>            (max 10)

## Summary
<latest compaction summary found in the transcript, max 512 KiB>
```
Reasons: `your next work was different` / `your conversation file was too large` / `the orchestrator asked for it`.

#### Request files

- Spawn request (`index.ts:6858-6902`, `PROTOCOL.md` at `hive.ts:4849-4863`): `{objective (req), cwd (req), cloneOf?, name?, command?, provider?, model?, isolate? (default true), tokenCap?, slack?: {channel, thread_ts}, character?, accent?}`. App-written requests add `origin`, `source`, `fallback`, `taskId`, `queuedAt`.
- Compact / clear request: `{"agent": "<id>", "reason": "…"}`; agent defaults to the file name; max 64 KiB; reason cut to 300 chars (`src/shared/askedClear.ts:24-38`). On filing the app adds `acceptedAt` or `error` and renames to `<Date.now()>-<name>` under `.done/` or `.failed/`.

### 2.4 Generated docs given to agents

- `PROTOCOL.md` — constant `PROTOCOL_MD`, `hive.ts:4711-4934`. Sections: workspace, sending a message, rules of the road, board vs tasks, compacting an agent, ASK ME card, guardrails, fleet monitoring, starting a temp (orchestrator / any agent), capabilities, `md-models`, `md-limits`, semantic memory.
- `COMMANDS.md` — `renderCommandsMd()`, `hive.ts:4685-4709`, rendered from the same `COMMAND_GROUPS` as the UI commands tab.
- Both start with `<!-- Generated and managed by Munder Difflin. Local edits are replaced when the app starts. -->`. Created if missing by `ensureHive`; force-rewritten once per app start by `refreshGeneratedDocs` (public #474: `ensureHive` used to rewrite them on every task write).

### 2.5 `roster.json` (outside the hive)

`<harnessHome>/roster.json`, `RosterSnapshot {version: 1, savedAt, agents[], archived[], restorable[], queues: Record<string, unknown[]>, selectedId}` (`src/main/roster.ts:48-56`). It is the renderer's floor state (cards, notes, worktree paths, parked message queues) mirrored to disk, because localStorage differs between dev and packaged origins. Main treats entries as opaque. Writes are debounced 500 ms in the renderer, atomic, backed up to `roster-backups/` on every write (retention: newest 50 plus one per day for 30 days). An empty first write of a run over a non-empty file is refused (`roster.ts:151-158`; a reload once flattened the floor, 2026-08-16).

There are therefore **two rosters** with overlapping content: `registry.json` (hive identity, what agents read) and `roster.json` (UI). The rule "roster `description` must equal registry `role`" is maintained by convention (`roster.ts:6-9`).

---

## 3. Message lifecycle

### 3.1 Send

Three entry points:

1. **Agent outbox** — agent writes any `*.json` into `agents/<id>/outbox/`.
2. **`hive.send(partial, from)`** (`hive.ts:2866-2871`) — used by main for system mail: senders seen are `'system'`, `'temps'`, `'scheduler'`, `'heartbeat'`, the breaker, webhooks, and the renderer via the `hive:send` IPC (`index.ts:5590`) for the human (`from: 'human'`).
3. **Terminal typing** — the human typing in an agent's terminal is not a hive message at all.

### 3.2 Router (`routeOnce`, `hive.ts:3081-3150`)

`startRouter(1500)` sets a `setInterval`; each tick is synchronous on the main thread:

1. `keyAgentTasks()` (ticket keys and time stamps for hand-edited `tasks.json`).
2. `readdirSync(agents)`; for each agent, `readdirSync(outbox)`; for each `*.json`:
   - Read and `JSON.parse`. On failure, try `repairLiteralLineBreaksInJsonStrings` (escapes raw CR/LF inside string literals; `hive.ts:386-433`). If repair changed nothing or still fails: log `drop/malformed-json`, rename to `outbox/.sent/bad-<file>`. If repaired: log `outbox-repair`.
   - `normalize(partial, id, {harnessId: true})`, then force `msg.from = id` ("sender is authoritative — the owning directory").
   - If `act === 'note'` and the sender is a temp or the sender's current turn began with a person's words: rewrite to `inform` (`hive.ts:3129`).
   - `routeMessage(msg)`.
   - Rename the file into `outbox/.sent/` and overwrite it with the routed message (so the archive carries the harness id).
   - Any exception in the above: log `drop/delivery-failed` and quarantine as `bad-<file>`.
3. If anything routed: `commit("hive: routed N message(s)")`.

There is no read-stability check: a file that parses mid-write is taken as-is; one that does not parse and is not line-break-repairable is quarantined immediately, not retried.

### 3.3 Normalization and validation (`normalize`, `hive.ts:2803-2830`)

| field | rule |
|---|---|
| `id` | Outbox path: always replaced by `<stamp>-<6 hex>`. Other callers keep theirs only if it matches `/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/` (public #566: a sender id used to become a path; duplicates overwrote mail and `../` escaped the hive). |
| `act` | Default `inform`. **Not validated against the enum** — any string passes through. |
| `to` | Default `god`. |
| `hops` | Agent value floored and clamped to `0..12`; non-number → 0 (public #563). |
| `requires_reply` | `note` → always false; else the given value, else true for `request/query/propose`. |
| `created_at` | Kept only if `Date.parse` succeeds, re-serialized as ISO; else now (PR 856: a bad value blanked the orchestrator screen). |
| `work` | Control chars → space, whitespace collapsed, max 64 chars (`src/shared/workId.ts`). |
| `subject`, `body` | Default `''`. No length limit. Not type-checked. |

### 3.4 Delivery decisions (`routeMessage`, `hive.ts:2873-2987`)

Targets: `broadcast` → `selectBroadcastTargets` (everyone except the sender, the prep assistant, non-live agents, and on-hold agents; held skips are logged, not queued; `src/shared/broadcast.ts:45-75`). Otherwise `to`, with `human` and `god` both resolved to `godId`, and the sender filtered out (no self-delivery).

For each target, in order:

1. **Prep assistant** (`isAssistant`) → bounce to god with subject prefix `[bounced — "<t>" is the send-only prep assistant; route work to a real agent]`.
2. **Not live, or live with no terminal** (and not demand-delivered, not god): the message is still written to the inbox, `archived-recipient` is logged, and if `requires_reply` and the sender is live, a system `inform` is routed back: subject `[no one is there to answer — "<t>" is archived|stopped] …` or `[no one is there to answer: "<t>" has no session] …`, `hops + 1`, `requires_reply: false` (public #512; "god kept mailing dead agents for hours"). "No terminal" uses a callback from main plus a 60 s grace after `lastSeen` (`NO_SESSION_GRACE_MS`, F27).
3. **Provider cannot receive inbox** (`canReceiveInbox(provider)` false, hookless custom CLI) → emit `hive:terminalHandoff` to the renderer, which queues the mail as a typed work order; if no renderer answered, bounce to god with `[undeliverable — "<t>" runs <provider> and the terminal handoff failed (renderer unavailable); relay this to it]`.
4. **Proxy-tier provider with `inboxDelivery: 'terminal'`** → same terminal handoff path.
5. **Quiet done**: a `done` to god from a sender main marks as quiet (a temp started for an inbound message) is delivered as a `note` with `requires_reply: false` (0.5.6).
6. **`deliver`** (`hive.ts:2835-2847`): atomic write (`<file>.tmp-<hex>` then rename) of `inbox/<id>.json`; then, unless the target is a temp, call `demandWake(id)` to start a sleeping agent's terminal.
7. **No inbox folder** → log `drop/no-inbox`; bounce to god with `[undeliverable — no agent "<t>" on this floor; check the id against the roster]`.

"Demand delivery" (`demandWake` set and the target is a registered non-temp) skips branches 2-4: mail to a sleeping/stopped lasting agent is filed and the agent is started.

Finally log one `message` line with the list of targets that actually took delivery, and emit `hive:message` to the renderer (drives the envelope animation).

### 3.5 Hop cap

`HOP_CAP = 12` (`hive.ts:308`). `hops` only increases through harness bounces (`bounceToGod`, `hive.ts:2854-2863`) and the "no one is there" notice. A bounce that would exceed 12 is dropped with `drop/hop-cap`. Replies between agents do **not** increment hops (the harness does not look at `in_reply_to`), so the cap does not stop two agents ping-ponging; it only stops a bounce loop. The anti-ping-pong defence is purely prompt text ("never send a message that only acknowledges"). `HIVE.md` section 4 ("every reply increments hops") is wrong.

### 3.6 Wake / nudge of the recipient

There are two independent drivers that type the same text. Both obtain it from main through `inboxWakeFor(id)` (`index.ts:924-932`).

**Renderer path** (`src/renderer/src/hooks/useHive.ts:959-1010`): a 4 s poll per agent with a pty. Fresh ids (not in a per-agent seen set) that pass `wakesReceiver` cause one "inbox nudge" to be enqueued on the agent's message queue with precondition `inbox-nonempty`; a second nudge is dropped while one is queued. The queue only types into an agent whose status is `idle`/`sleeping`, or `looping`/`compacting` with ≥12 s of pty silence; never into `waiting`/`blocked`/`working`/`thinking`, never while a question menu is open (`canDeliverToAgent`, `src/shared/contextTriggerDecide.ts:70`). At drain time the text is re-fetched; null drops the nudge.

**Main watchdog** (`WorkerWakeWatchdog`, `src/main/workerWake.ts`; beat `runWorkerWakeBeat`, `index.ts:8011-8097`, every 15 s): exists because Chromium throttles the renderer's timers when the window is hidden (#151). It covers every live non-god agent with a pty. Decision order (`explain`, `workerWake.ts:321-347`); first match holds:

| # | condition | hold |
|---|---|---|
| 1 | no waking mail | `no-mail` |
| 2 | is god | `god` |
| 3 | no pty | `no-pty` |
| 4-7 | auto-delivery paused / agent paused / halted / on hold | `delivery-paused` … `on-hold` |
| 8 | (compute `stalled`, below) | |
| 9 | no pty output ever, not stalled | `booting` |
| 10 | pty output < 12 s ago, not stalled | `mid-turn` |
| 11 | spawned < 35 s ago | `boot-grace` |
| 12 | permission-type Notification < 5 min ago | `hitl` |
| 13 | AskUserQuestion / ExitPlanMode menu open | `question` (never expires) |
| 14 | every pending id already announced, not stalled | `announced` |
| 15 | last nudge < 60 s ago | `cooldown` |
| 16 | — | nudge |

God is excluded from the main watchdog; god is woken only by the renderer path. **If the renderer is throttled or closed, the orchestrator is not woken** (unverified whether another path covers this; none found).

Typing goes through `ptySubmitter.submit({source: 'nudge'})`. If the last nudge is "stuck in the input box" with no hook activity since, the next passes only press Enter, up to `NUDGE_MAX_PRESS_ONLY = 3`, then wait for a person (`src/main/ptySubmit.ts:768-780`).

**Wake text** (`buildInboxWake`, `src/shared/hiveNudge.ts:157-216`). Example for one message:

```
You have new hive inbox message(s): 1, printed below.

[1 of 1]
id: 2026-12-11T09-14-02-551Z-9f3a1c
from: ryan
type: request (reply expected)
work: V53-299
subject: Review the auth diff
body:
> Branch feat/auth, 3 files. Check token expiry handling.

These messages are filed for you when your turn ends: 2026-12-11T09-14-02-551Z-9f3a1c. Do not open or move the inbox files for them. Open a file only where a path is given. Do not send a reply that only acknowledges. Act autonomously; only message god if you genuinely need a decision.
```

Rules: body max 4,000 chars per message (`WAKE_BODY_MAX`), 12,000 for the whole wake (`WAKE_TOTAL_MAX`), subject max 300. A message that does not fit is listed as `body: not printed, <why>. Read <inbox>/<id>.json` and its id goes into a `Yours to file: … Move each of those files from your inbox to inbox/.done/ when handled.` line instead. For terminals that cannot take newlines (`oneLine`) the joiners are ` | ` and ` || `. Engines without turn-end hooks (`selfFile`) are told to file everything themselves and are given `Your inbox is <path>.` Mail from `human` adds `who: the person, who reads your screen. Write your answer to them in full here on your screen, and send it to them by mail as well.` The text is sanitized by `typeable()` (control chars stripped, tabs → two spaces).

`wakesReceiver` (`hiveNudge.ts:127-131`): everything wakes except a `note` from `temps` or from a temp id, which wakes only after 30 min (`NOTE_HOLD_MS`).

The legacy string `WORKER_WAKE_NUDGE` (`workerWake.ts:47-48`) is no longer typed by anything; only a test references it.

### 3.7 Read / ack / archive

There is no ack message and no read receipt. "Read" is inferred:

- `WakeFiling` (`src/main/wakeFiling.ts`) remembers, per typed wake, the ids printed in full. It parses them back out of the typed text with `wakeIds()` (which requires the exact head and tail strings, so a sender cannot inject ids).
- A wake is "proved" when the submitter confirmed submission or a `UserPromptSubmit` hook carries the wake's tail text.
- On the agent's `Stop` hook (or `PostInvocation` for Antigravity), proved ids are filed: `hive.settleInbox(agentId, +Infinity, ids)` renames `inbox/<id>.json` → `inbox/.done/<id>.json`, logs `inbox-settled {why: 'turn-end'}` and marks a commit.
- Fallback when no Stop hook arrives: on the 15 s beat, if all wakes are proved, the pty has been quiet ≥ 12 s, the wake was typed ≥ 12 s ago, and the last hook is not a `StopFailure` and is older than 15 min (or absent), release anyway (`noteQuiet`, `wakeFiling.ts:238-251`).
- Unproved wakes go to a `doubt`/`dropped` set; their ids are not re-announced, and the UI shows them as unconfirmed with a manual retry (`hive:wakeRetry`).
- "Yours to file" ids are left for the agent to move.

All of this state is in main-process memory. After an app restart nothing is known about which wakes were typed; pending inbox files are simply announced again.

`cursor.json` is a leftover: created, never read.

### 3.8 What used to happen at Stop

`HIVE.md` describes a Stop hook that returns `{"decision":"block","reason": <messages>}` to force the agent to drain its inbox. That path is gone. `src/core/hookServer.ts:722-732`: on `Stop`/`SubagentStop` the server returns `{}` and the comment says the old path "bypassed terminal-draft/HITL safety and could spend credits while a user was answering a question". Delivery is now only by typing into the idle terminal.

### 3.9 Threads

`conversation` and `in_reply_to` are carried but not interpreted by the router. `work` (falling back to `conversation`, then `id`; `workIdOf`, `src/shared/workId.ts:24-30`) is the grouping key shown in wakes and used for switch-clear. The Inbox screen builds threads in the renderer (`src/shared/inboxThread.ts`): `SendStatus = queued|sent|delivered|failed|dropped`, terminal-typed lines within 15 s of an identical sent line are merged (`SAME_SEND_MS`), and `from === 'human'` identifies the person.

### 3.10 Broadcast

`to: "broadcast"` fans out one copy (same id) into every eligible inbox. No per-recipient state; on-hold agents never get it later.

### 3.11 Human questions ("Ask Me")

Not a message type. An ask is an entry in a card's `humanQA[]` in `tasks.json`, written by an agent (god by instruction):

```json
{ "q": "…markdown…", "askedAt": "<iso>", "from": "<agent id>",
  "options": [{"label": "…", "detail": "…"}], "recommended": 0, "multi": false }
```

- Open = newest entry with a string `q` that has neither a non-empty string `a` nor a non-empty string `dismissedAt`, on a card whose status is not `done` (`src/shared/humanAsk.ts:25-51`). Status need not be `blocked` (public #454).
- Options: at most 8 shown, 64 read, label ≤ 200, detail ≤ 2000 chars (`src/shared/askOptions.ts:15-19`). `recommended`/`chosen` are raw 0-based positions.
- The UI answers through `hive.answerQuestions` (`hive.ts:3402-3447`): one read/write/commit for a batch; sets `a`, `answeredAt`, `chosen`, or `dismissedAt`; returns `gone` if the card/entry vanished or the option labels changed, `invalid` for a bad `chosen`.
- The answer is also sent as an inbox message to the entry's `from` agent, else the card's assignee, else god (stated in the prompt, `hive.ts:2699`; the sender is in the renderer — **not traced**).
- Separate from this, the terminal-level tracker `OpenQuestionTracker` (`src/shared/openQuestion.ts`) watches `PreToolUse`/`PostToolUse` of `AskUserQuestion` and `ExitPlanMode` so nothing is typed into an open menu (0.5.3 bug 19: a nudge's Enter used to pick an option).

### 3.12 Handoffs

"Handoff" means two things in the code:

1. **Terminal handoff** — delivery of mail by typing for engines that cannot read an inbox (3.4 step 3).
2. **Handoff file / handoff request** — the agent's own `handoff.md` and the typed request "Hand off now: …" that precedes an app-initiated clear (section 8.4).

---

## 4. The orchestrator (god / "Michael")

### 4.1 Identity and boot

- Hive id `god`, pty id `pty-god`, default display name `Michael` (`src/shared/godIdentity.ts:3`; a rename persists in the registry and is resolved with `resolveGodName`). `registry.godId` is set when an agent with `isGod` is registered (`hive.ts:1653`).
- Spawned by the **renderer** (`useHive.ts:500-633`), 1.2 s after onboarding is complete and a hive is selected, with `cwd = harnessHome`, role `orchestrator (god)`, 100x30, `resume: true`. If the pty listing fails the state is `unknown` and nothing is spawned or removed (`src/shared/godBoot.ts:5-21`; a failed listing used to read as an empty floor and produce a duplicate spawn).
- For provider `claude` the app types `/remote-control <name>` after boot (best effort), then, only on a fresh (not resumed) session, the boot prompt (`useHive.ts:115-122`):

> You're online as Michael, the orchestrator of the hive. Get oriented, then start running the floor:
> 1. Read your memory.md and drain every message in your inbox.
> 2. Review board.md + tasks.json and the current roster of agents (active vs archived).
> 3. Check fleet health: read fleet.json in the hive root for every agent's live tokens, cost, status, breaker level, and inbox backlog (`claude agents` will NOT show your hive's agents). Flag anyone stalled, over-budget, or breaker-armed.
> 4. Skim COMMANDS.md (hive root) for the Claude Code commands you can use.
> Then begin orchestrating: triage requests, delegate work to the team, and keep everyone unblocked. You are fully autonomous — there is no approval queue, so handle tool-permission prompts in this session yourself (the human can approve them remotely from their phone).

  This prompt hardcodes "Michael" and tells god to read memory.md and drain the inbox, which contradicts the 0.5.6 protocol rules in the system prompt ("Never read all of memory.md", "the wake prints your new messages").
- The command line is `config.godCommand` if set and not in conflict with the chosen engine (`src/shared/godCommand.ts:18-48`), else derived by `buildSpawnCommand` (not read).

### 4.2 How god differs from a worker

| | god | lasting agent | temp |
|---|---|---|---|
| id | `god` | slug-stamp | `worker-<reqId>` |
| system prompt | + 9 numbered orchestrator rules, temp/compact/clear/limits/roster instructions | + `For anything ambiguous… message "god"` + own-temp line | + `YOU ARE A TEMP: one job, then done…` |
| `to: "human"` / `"god"` | routes to god | | |
| live roster injected each turn | yes (`rosterContext`, as hook `additionalContext` on SessionStart and UserPromptSubmit) | no | no |
| writes `board.md` | sole writer (by instruction only; no enforcement) | no | no |
| spawn-requests folder | `hive/spawn-requests/` | `agents/<id>/spawn-requests/` | none; a temp cannot start a temp |
| may request a clear | yes, never of itself | no | no |
| woken by main watchdog | no (renderer only) | yes | yes |
| put to sleep when idle | never | after 60 min idle (default) | never (reaped instead) |
| heartbeat, breaker reports, bounces, hygiene asks | recipient | — | — |
| can be cloned | no | yes | no |

The live roster line (`hive.ts:4254-4270`) is built from `fleet.json`: `[LIVE ROSTER — auto-injected from <path>, snapshot Ns ago] N ACTIVE agent(s): id "Name" (role, active 12s ago, 45k tok, $0.31, inbox 2, breaker steer, ctx 41%); …`, capped at 24 agents (`+N more`), followed by a statement that it supersedes any earlier roster, the on-hold rule if any agent is held, and an optional `[LIMITS]` line (refreshed at most every 20 s, `LIMITS_ROSTER_MAX_AGE_MS`). Reason given: after a restart god resumes a transcript describing the old floor and mails agents that no longer exist.

Two system missions target god: the **Heartbeat** (`HEARTBEAT_MISSION`, `src/main/config.ts:95-107`: every 120 s when the floor has been quiet 300 s, disabled by default; sends a `request` with subject `Heartbeat` and a digest body, `index.ts:2536`) and the hourly board-size ask (section 6.4).

There is also a **prep assistant** (`isAssistant`): a send-only agent that turns short "ENRICH TASK:" instructions into a full prompt and sends it to god. It never receives mail (bounced) and is excluded from broadcasts.

### 4.3 Temps

A temp is a short-lived agent for one job. Vocabulary note: code says "worker"/"ephemeral worker", prompts and UI say "temp" (founder decision 6 Sep 2026).

Lifecycle (`index.ts:6842-7500`, summarized; the watcher belongs partly to another subsystem):

1. Someone writes `<id>.json` into a spawn-requests folder: god into `hive/spawn-requests/`, a lasting agent into its own folder, or main itself for an inbound Slack/webhook/scheduled message (`queueInboundTemp`, `src/main/inboundTemp.ts:134-173`). Who asked is the folder, never a field in the file.
2. Watcher tick every 1.5 s (`WORKER_TICK_MS`, re-entrancy guarded). A request id may be used once ever: if `worker-<id>` is running or the id is already under `.done`/`.failed` in any queue, it is rejected.
3. Gates: the `orchestratorMaySpawn` switch (default on; while off, god's requests wait in place and are neither failed nor deleted; app-written `slack`/`inbound` requests ignore the switch); `maxConcurrentWorkers` (default 4, min 1, `index.ts:7490`); temps per agent (default 2, range 0-4, `src/shared/responder.ts:64-65`).
4. Launch: command resolution in `buildWorkerLaunch` (`src/main/workerLaunch.ts:110-174`): request command → provider default → config default → `claude`; auto-mode flag appended unless a stance flag is present; `--model` added if absent. `isolate` (default true) gives it its own git worktree. A `cloneOf` temp copies the source agent's engine/model and gets a `[CLONE] You are a temp cloned from <name> (<id>)… Read the Rules part of <memoryPath> first.` brief.
5. Dispatch: the objective is sent as a normal `request` message to `worker-<reqId>` with conversation `worker-<reqId>` (`index.ts:7403`), plus the memory index and reply rules. The request file moves to `.done/`.
6. End conditions, checked each tick (`index.ts:7485-7510`):
   - the temp sent `act: "done"` → `hive.settleInbox(workerId, doneAt)` files all mail created at or before the done signal to `.done/` (later mail stays pending); unanswered `request`/`query` senders are told `[worker released — mail filed unread] <id>`; pty killed and torn down;
   - tokens > cap (default 0 = unlimited) → `[worker reaped — token cap]`;
   - pty idle > `workerIdleTimeoutMinutes` (default 20) → `[worker reaped — idle]`.
   Neither reap settles the inbox.
7. Teardown commits whatever the worktree holds to its branch, removes the folder, keeps the branch if it has work. A row is appended to `<userData>/worker-history.jsonl` (max 500 rows, newest first, whole file rewritten each time; `WorkerHistoryEntry`, `src/shared/workerHistory.ts:27-51`; `result ∈ done|token-cap|idle|stopped|exited`).
8. Inbound temps that find no free slot within 120 s (`INBOUND_TEMP_WAIT_MS`) fall back to a message to god.

Because temp ids are derived from request names and can recur, `settleInbox` exists: "13 of 30 worker inboxes" held stale orders that each new incarnation re-triaged (#472, 2026-09-07).

### 4.4 Projects

`hive/projects/<name>/` (`src/core/hiveProjects.ts`): project folders inside the hive so a fresh install with no registered repos can still give a temp a `cwd`. Name sanitized to `[a-z0-9._-]`, max 64, default `project`. On creation each top-level project gets its own git repo with one empty commit (`Project folder made by Munder Difflin`, user `Munder Difflin <hive@local>`). `/projects/` is ignored by the hive repo. A spawn request whose `cwd` is inside `projects/` gets the folder made; one with no cwd and no registered repos gets `projects/<worker id>`. The Projects view's agent cards are built by `projectAgentCards` (`src/shared/projectAgents.ts:70-123`) from git worktrees and agent cwds.

### 4.5 Hiring

A "hire" is a portable role template (`*.hire.json`, spec tag `munder-difflin/hire@1`), validated by `validateHireManifest` (`src/shared/hire.ts:176-329`).

| field | req | rule |
|---|---|---|
| `spec` | yes | exactly `munder-difflin/hire@1` |
| `name` | yes | 1-40 chars |
| `description` | | ≤ 200 |
| `goal` | | ≤ 4000 (the standing briefing) |
| `character`, `accent` | | ≤ 24, lowercased |
| `provider` | | `claude`, `antigravity` (`agy` alias), `codex`, `cursor`; `custom` rejected |
| `model` | | ≤ 80, `/^[A-Za-z0-9 ._()[\]\/:@+-]{1,80}$/` |
| `commandFlags` | | ≤ 16 tokens; only `--model`, `--max-turns`, `--output-format`, `--verbose`, each with at most one value |
| `capabilities` | | ≤ 12, each ≤ 40 |
| `isolate` | | boolean |
| `tokenCap` | | positive int ≤ 1e10; read but no longer applied (caps removed 16 Oct 2026) |
| `skills` | | ≤ 8 of `md-hive-sync`, `md-fetch-summarize`, `md-audit` |
| `mcpServers` | | ≤ 8 catalog ids; non-`safe-readonly` ones go to `consentRequired` and are never auto-enabled |
| `author`, `homepage` | | ≤ 80; ≤ 300 and `https://` |

Max file size 64 KiB. Real sample (`docs/hires/manifests/dwight-qa.hire.json`, goal shortened):

```json
{"spec":"munder-difflin/hire@1","name":"Dwight","description":"QA enforcer: reproduce, write a failing test, then fix",
 "goal":"Run QA like it's a profession… FACT: untested code is broken code.","character":"dwight","accent":"lemon",
 "provider":"claude","model":"claude-sonnet-4-6","commandFlags":["--max-turns","120"],
 "capabilities":["testing","qa","ci","debugging"],"isolate":true,"tokenCap":3000000,
 "author":"Agent Gallery","homepage":"https://github.com/chaitanyagiri/munder-difflin"}
```

Import paths (`src/main/hire.ts`): deep link `munderdifflin://hire?src=<url>` → fetch with 10 s timeout, manual redirects (max 5, https only), SSRF blocklist on every hop, 64 KiB cap; or a multi-select file picker. Import **never spawns**: manifests go into a renderer-only review queue (`HireReviewQueue {pending, reviewed}`, `src/shared/hireQueue.ts`), each pre-fills the Add Agent dialog, the human confirms or skips. Closing the review clears the queue. The one exception — the orchestrator writing into `hive/hire-requests/` to add a lasting agent when the setting allows — is referenced in `src/shared/hire.ts:10-15` but its handler was not located: **unverified**.

`docs/hires/` is a static gallery site (`index.html`, `app.js`, `validator.js`) with 20 manifests listed in `manifests/index.json`; `scripts/build-data.py` regenerates per-provider variants. `docs/hires/spec/hire.schema.json` is stricter than the runtime (`additionalProperties: false`) and its `tokenCap` description is stale.

A newly added lasting agent's id is `namedAgentId(name, stamp)` = slug-stamp, prefixed `agent-` if it would start with `worker-` (`src/shared/tempAgent.ts:21-24`).

---

## 5. Agent registration and spawn injection (`ensureAgent`, `hive.ts:1547-1922`)

Called before every pty spawn. Steps:

1. `ensureHive()` (creates skeleton, rewrites all `bin/` shims every time, merges `.gitignore`, `git init` + first commit if no `.git`).
2. `mkdir inbox/.done`, `outbox/.sent`.
3. Resolve role: the durable hire role wins over a status caption coming from the floor roster (`preferredAgentRole`).
4. Rewrite `identity.md`; copy bundled skills; seed `memory.md`, `handoff.md`, `cursor.json` if missing; merge the agent `.gitignore`.
5. Upsert the registry entry as `{...prev, ...meta, status: 'idle', archived: false, stopped: false, sleeping: false, restoreHold: undefined, cwdValid, lastSeen: now}`. Spreading `prev` first is a fix: without it every respawn wiped `sessionId` and nothing ever resumed (`hive.ts:1628-1632`).
6. Log `spawn`, mark commit `hive: register <id>`.
7. Return env `AGENT_ID, AGENT_NAME, HIVE_ROOT, AGENT_DIR, HIVE_NODE` (+ `HIVE_SOCK`, theme and telemetry vars) and args:
   - Claude: `--append-system-prompt <injectedPrompt>`, `--settings <agentDir>/settings.json`, and `--mcp-config=<same file>` when MCP servers are present.
   - Other engines: the same prompt as the session's initial prompt (flag, positional, or returned as `seedPrompt` to be typed into the TUI), plus a per-engine hook bridge.

The Claude `settings.json` registers hooks for `Stop, SubagentStop, PreToolUse(*), PostToolUse(*), UserPromptSubmit, Notification, SessionStart, PreCompact, PostCompact` and a `statusLine` command (`hive.ts:2387-2399`), each either an HTTP POST to the hook server or `node cth-hook.cjs`. The shim (`hive.ts:4945-5006`) reads stdin JSON, adds `agent_id` from env, strips `tool_response`, trims frames over 200 KiB, writes one line to the socket, relays the response, and exits 0 on any error or after 5 s (1.5 s in status mode). It never blocks the agent.

---

## 6. Task board

### 6.1 Model

Statuses: `todo | doing | blocked | done` (typed). The time-stamper accepts synonyms: doing = `doing, in-progress, in_progress, inprogress, active, wip`; done = `done, complete, completed, closed` (`src/shared/taskTimes.ts:15-16`). There is **no state machine**: any writer can set any status; no transition is rejected; `dependsOn` is not enforced anywhere in the scoped code.

Writers: god and other agents by editing the file; the renderer kanban; Slack; webhooks; voice; the hygiene sweep. No per-field permissions.

### 6.2 Write paths (`hive.ts:3299-3458`)

- `writeTasks(list)`: read on-disk ledger (throws if it exists but is unparseable — public #562, a webhook `addTask` once wiped the board), map incoming ids that match an on-disk `alias` to the key, `mergeTaskLedger` (membership and order from incoming; per card `{...prior, ...entry}`; explicit `null` clears; absent card = deleted; `src/shared/taskLedger.ts:53-67`), then `writeLedger`, log `tasks`, mark commit.
- `addTask` (idempotent by id/alias), `patchTask`, `patchTasks` (one read/write/commit for many), `deleteTask`, `answerQuestions` — all re-read the latest ledger first and end in `writeTasks`.
- `writeLedger` (`hive.ts:795-803`): `assignTicketKeys` → `stampTaskTimes` → one atomic write of `{...otherTopLevel, tasks, ticket}`.
- `keyAgentTasks` (`hive.ts:817-841`): each router tick, if `tasks.json` mtime changed since last seen, parse (skip silently if mid-write), key and stamp against the last-seen board, write back, log `tasks-keyed`. The first look after app start only memorizes the board.

Read path: `tasks()` caches the parse keyed by file identity (size/mtime, `fileIdentity`), deep-frozen, re-read in full at least every 3 min (`TASKS_REREAD_MS`); `tasksSince(stamp)` lets the renderer skip an unchanged board (the board can be 764 KB and was requested every 15 s, `hive.ts:3176`).

Damage handling (`DamagedFiles`, `src/main/damagedFile.ts`, not read): a `registry.json` or `tasks.json` that exists but does not parse is copied aside, logged as `hive-file-damaged`, shown in a banner, and **all writes to it are skipped** until it parses again (`atomicWriteJson`, `hive.ts:4472-4490`). Registry reads fall back to the last good in-memory copy for transient read errors.

### 6.3 Ticket keys (`src/shared/ticketKeys.ts`)

Format `/^[A-Z][A-Z0-9]{2}-\d+$/`, e.g. `V53-299`. Prefix: Settings override, else the one stored in `tasks.json`, else derived from `basename(harnessHome)` (two+ digits → first letter + last two digits, e.g. `v053` → `V53`; else initials/consonants padded with `X`; fallback `TSK`). Counter `next` never goes backwards and accounts for the archive. A card without a key gets one; its old id moves to `alias`; up to 500 old-id→key aliases are remembered so stale writers still resolve (`resolveTask`).

### 6.4 Time stamps (`stampTaskTimes`, `src/shared/taskTimes.ts:34-65`)

`createdAt` set on first sight (or from `created_at`); `startedAt` on first move into a doing status; `doneAt` on first move into done (never overwritten); `reopenedAt` when a done card leaves done; `updatedAt` when anything else in the card body changes. Dropped timestamps are restored from the previous version.

### 6.5 Task hygiene (`src/shared/taskHygiene.ts`, `src/main/taskHygiene.ts`)

Runs once at start then every hour (`TASK_HYGIENE_INTERVAL_MS = 3_600_000`). Defaults (`config.taskHygiene`): `doneArchiveDays 2`, `staleFlagDays 14`, `staleArchiveDays 21`, `askNagDays 7`, `boardTokenCap 50000` (was 6000 until 0.4.11).

- `done` card with `doneAt` ≥ 2 days old → moved to `tasks-archive.json` with `archiveReason: 'done'`.
- `done` card with no done timestamp → stamped now (clock starts at first sighting).
- `todo`/`blocked` card with no open ask, untouched ≥ 21 days → archived as `stale`. `doing` cards are never touched; a card with an open ask is never archived; a card with no dates is left alone.
- `stale` (≥ 14 days) and ask-nag (≥ 7 days) lists are computed for the UI only.
- Board: tokens estimated as `ceil(chars / 4)`. On crossing the cap, the full `board.md` is appended to `board-archive.md` first, then god gets one `request`: `Board over its size cap: condense board.md (about N tokens, cap C)`. A latch in `hygiene.json` makes it one ask per crossing.

---

## 7. Idle, sleep, stall

- **Idle** for delivery purposes = 12 s without pty output (`WORKER_WAKE_IDLE_MS`, renderer `QUIESCE_IDLE_MS`) plus hook-derived status. This is terminal-silence heuristics; the open-question tracker and the HITL notice window exist because silence was repeatedly misread.
- **Open turn** = last turn hook is not `Stop`/`StopFailure` and is < 15 min old (`WORKER_WAKE_OPEN_TURN_MS`). For Claude the submitter can also read the last 2 MiB of the session transcript to decide whether a turn is open when hooks were lost (`src/main/sessionTurn.ts`).
- **Stalled** (#455; "a worker sat 17 minutes with 0 tokens", 2026-09-06): mail older than 90 s (`WORKER_WAKE_STALL_MS`) and no activity evidence since it arrived (telemetry sample with input+output > 0, a tool span, or a turn hook), provided the agent is observable at all (has telemetry or has ever sent a hook) and has no open turn. A stalled agent bypasses the `booting`, `mid-turn` and `announced` holds only. Result: it is re-nudged every 60 s forever. There is no backoff, no escalation to god or the human, and no restart. Holds older than 60 s are written to the console log once per minute.
- **Sleep** (`AgentDemand`, `src/core/agentDemand.ts`): a lasting agent idle ≥ `agentIdleMinutes` (default 60, min 1) with nothing pending has its terminal killed (screen saved to `sleep-screen.ansi`), `sleeping: true` in the registry. Exempt: god, assistant, temps. Busy signals that prevent sleep: waiting on a person, inbox backlog, open sub-agent work, open turn, pty output within 15 s. Any delivered mail or a `pty:submit` wakes it by respawning with `resume: true`. Checked on the 15 s beat.
- **Crash loop**: consecutive quick exits increment `quickExits`; past a threshold (`QUICK_EXITS_TO_HOLD`, in `src/shared/agentLive.ts`, value not read) the agent gets `restoreHold: 'crash-loop'` and is not auto-restored (`hive.ts:2012-2028`).

---

## 8. Context management: compact, clear, resume

### 8.1 Scheduled compact/clear (context trigger)

`createContextTriggerTimer` (`src/core/contextTriggerTimer.ts`) is a per-action clock persisted in kv key `triggers.context.lastRun`; on fire it sends IPC `trigger:context` to the renderer, which runs `decideContextTrigger` (`src/shared/contextTriggerDecide.ts:206`) and enqueues a slash command on each eligible agent's queue.

Defaults (`src/shared/triggers.ts:185-211`):

| | enabled | every | bar (≤200k window) | bar (≥500k window) | text |
|---|---|---|---|---|---|
| compact | yes | 40 min | 50% | 30% | `Keep the current task, recent decisions, open questions, and file paths in play. Drop resolved tangents.` |
| clear | no | 2 h | 90% | 80% | — |

Command typed (`src/shared/providerAutomation.ts`): `/compact [message]` for claude/kimi/pi (message appended), `/compact` for codex/grok/opencode, `/compress` for gemini/qwen, none for antigravity; clear is `/clear` or `/new` (grok, opencode, pi).

Skip rules, in order: no pty; sleeping; compact held because a switch clear is queued; compact already pending; on the timer road when the engine reports tokens (the turn-end road owns it); not deliverable (not idle / question open); below the bar (no reading = pass, fail-open); the queue already holds the same verb; compact latch (`lastCompactUsed === contextTokens`, added after an agent was compacted hourly for 15 hours at exactly 400,958 tokens). Other constants: `COMPACT_AWAIT_MAX_MS 30 min`, `TURN_END_READING_MS 10 s`, `FORCE_COMPACT_AFTER_MS 60 s` (Claude only; interrupts the turn, then types `The app stopped your last turn to compact your context (Force compact is on). Carry on with the work you were doing.`).

### 8.2 Requested compact (any agent)

Write `hive/compact-requests/<agent id>.json`. Polled every 15 s (`index.ts:1080-1136`). Refusals (file moved to `.failed/` with `error`): unknown id, no terminal, engine has no compact command, one already waiting, compacted on an ask < 10 min ago (`ASKED_COMPACT_GAP_MS`), sleeping. Accepted asks bypass the bar check.

### 8.3 Requested clear (god only, "last resort")

Write `hive/clear-requests/<agent id>.json`. Same 15 s beat (`index.ts:1012-1069`). Refusals: `You cannot clear yourself.`, unknown, no terminal, engine cannot be cleared, already waiting, cleared on an ask < 30 min ago (`ASKED_CLEAR_GAP_MS`), sleeping. Then the handoff-then-clear sequence below runs with the "asked" wording.

### 8.4 Handoff-then-clear sequence (`src/shared/switchClear.ts`)

Used for three reasons: switch of work (off by default: `DEFAULT_SWITCH_CLEAR = {enabled: false, minSessionMs: 1 h}`), conversation file too large, orchestrator asked. Per-agent phase `none → asked → cleared`, held in main memory.

1. When the next wake is due and a clear is warranted (`shouldSwitch`: rule enabled, engine clearable, current work id ≠ next mail's work id, no open sub-agents, session older than `minSessionMs`), `inboxWakeFor` returns a handoff request instead of the mail:
   `Hand off now: your next work is different and your context will be cleared. Update the section for "<work>" in <handoff path> now (State, Next, Files, Open, and any command still running in the background and where its output goes), and the section of any other work you still hold, append any durable fact to memory.md, then stop. Do not start new work.`
   (heads for the other reasons: `…your conversation file is too large…`, `…the orchestrator is clearing your context because it has grown too large.`)
2. Typed → phase `asked`; the transcript path is captured.
3. Renderer queues the engine's clear command behind it (not traced in detail). `clearGate`: `drop` if phase is no longer `asked`, `hold` while sub-agents are open, else `go`.
4. When the clear is typed, main writes `last-session.md` from the transcript's last compaction summary.
5. Agent's next `SessionStart` (source ≠ `compact`) → phase `cleared`. The next wake is prefixed: `Your context was cleared for new work. Read <handoff> and the Rules part of your memory.md first. What you knew before the clear is kept in <last-session path>: open it when asked about earlier work.`
6. If a plain wake was typed while `asked`, the switch is abandoned so a clear never lands after a wake.

Open sub-agent work is counted from hooks (`BackgroundWork`: `PreToolUse`/`PostToolUse` of `Task`/`Agent`, `SubagentStart`/`SubagentStop`); background Bash is not counted because no hook reports its exit.

### 8.5 Session resume

- Every hook payload with a `session_id` and every telemetry sample that proves a conversation (tokens > 0) calls `recordSession` (`hive.ts:2217-2234`): previous id pushed onto `sessionHistory` (max 8), registry rewritten, commit `hive: session <id>`. Ids are rejected if the engine would refuse them on sight (OpenCode needs `ses_…`; a Claude child process's hook once put a Claude id on an OpenCode agent).
- History exists because child processes inheriting the telemetry env flipped the key A, B, A and an agent pointed for two days at an empty session (0.5.3 bug 1).
- On spawn with `resume: true` (`src/core/spawnAgent.ts:553-679`): candidates = current id then history, minus `refusedSessions`. Claude: first one whose transcript file can be found/copied for the target cwd gets `--resume <sid>`; none → fresh start with a warning. Other engines: check the engine's own session store when its layout is known (`src/shared/resumeStore.ts`: kimi, grok, qwen, pi, cursor), else attach the first candidate unchecked; Codex uses `resume <sid>` as a subcommand.
- A resumed process that exits non-zero within 20 s (`RESUME_FAIL_WINDOW_MS`) or prints one of 13 known refusal phrases in its last 12 lines (`src/shared/resumeRetry.ts:35-72`) is relaunched once without resume; the session id goes to `refusedSessions` (max 8) and is never offered again (crash loop of 8 Nov 2026).

---

## 9. Git usage

- **Who commits**: only the main process. Agents are told never to run git in the hive. Author `Hive <hive@local>`, `commit.gpgsign=false`, `gc.autoDetach=false` (`hive.ts:4506`). Each git call runs through `safeGit` on a private copy of the repo config with allow-listed keys, because an agent can write `.git/config` (`hiveCommitQueue.ts:111-123`).
- **`commit(message)`** (`hive.ts:4615-4619`) only marks the repo dirty and records the message.
- **Queue** (`HiveCommitQueue`): one job at a time on a promise chain. A scan starts immediately if the last scan started ≥ 5 min ago (`HIVE_COMMIT_WINDOW_MS`), else at the end of the window; all marks in a window become one commit. Message: the single event's own text, or `hive: N events` with the first 20 messages in the body.
- **Job**: once per launch `prepareRepo` (bound gc memory: `pack.windowMemory=128m`, `pack.packSizeLimit=1g`, `pack.threads=1`; refresh every agent's `.gitignore`; `git rm --cached` everything the ignore rules now cover; warn if packed size > 2 GiB and point at `bin/hive-compact.cjs`). Then `git status --porcelain -z` (nothing → done); size guard (untracked files > 10 MiB get an anchored ignore line); up to 5 tries of `add -A` + `commit -q -m` with `gc.auto=0`, clearing `index.lock`/`HEAD.lock` older than 10 s between tries, sleeping `50 ms × attempt` on lock errors; then `gc --auto --quiet` as its own step with a 30 min limit.
- **Timeouts**: 8 s per status/add/commit step (`GIT_STEP_TIMEOUT_MS`). On timeout or abort the whole process group gets SIGTERM, SIGKILL after 2 s; the promise settles only when the group is empty.
- **Failure handling**: timed-out or still-locked batches are put back in order for the next window; a commit failing for another reason is logged and dropped (files stay on disk; the next scan picks them up anyway since it is `add -A`). Start and quit scans run with the untracked cache off. Quit waits at most 5 s (`QUIT_DRAIN_MS`), a hive move waits 10 s (`FLUSH_MS`).
- **History**: until 0.5.4 every event ran `spawnSync git add -A && git commit` on the main thread, 0.2-0.6 s each, 100-350 times a day. Repo-size incidents recorded in comments: `log.jsonl` tracked at 190 MB despite being ignored; 29,155 `node_modules` files; a 200 GB hive.
- With a 5-minute batch and most hot files ignored, git is now a coarse periodic snapshot of the registry and board, not an audit log of messages.

---

## 10. Timers, limits, constants

| constant | value | where |
|---|---|---|
| Router poll | 1500 ms | `hive.ts:3071` |
| Spawn-request watcher | 1500 ms | `index.ts:6904` |
| Renderer inbox poll | 4000 ms | `useHive.ts:959` |
| Main wake / demand / request beat | 15 000 ms | `index.ts:7951`, `956` |
| Fleet snapshot | 8000 ms | `index.ts:8107` |
| Breaker beat | 30 000 ms | `index.ts:8109` |
| Idle (pty quiet) | 12 000 ms | `workerWake.ts:51`, `wakeFiling.ts:38` |
| Boot grace | 35 000 ms | `workerWake.ts:53` |
| Nudge cooldown | 60 000 ms | `workerWake.ts:55` |
| HITL hold | 5 min | `workerWake.ts:57` |
| Stall | 90 000 ms | `workerWake.ts:74` |
| Open turn | 15 min | `workerWake.ts:81` |
| Press-only retries | 3 | `ptySubmit.ts:768` |
| Note hold (temp/app notes) | 30 min | `hiveNudge.ts:31` |
| Wake body / total | 4000 / 12 000 chars | `hiveNudge.ts:26-28` |
| Hop cap | 12 | `hive.ts:308` |
| Message id | ≤ 128 chars, `[A-Za-z0-9._-]` | `hive.ts:337` |
| Work id | 64 chars | `workId.ts:12` |
| No-session grace | 60 s | `hive.ts:310` |
| Tasks full re-read | 3 min | `hive.ts:314` |
| Mail scan slice | 8 ms | `hive.ts:492` |
| Mail list limit | default 12, max 200 | `hive.ts:3599-3601` |
| Roster line cap | 24 agents | `hive.ts:4222` |
| Limits line refresh | 20 s | `hive.ts:609` |
| Crash logs kept | 50 | `hive.ts:477` |
| Stale git lock | 10 s | `hive.ts:4666` |
| Commit window | 5 min | `hiveCommitQueue.ts:42` |
| Git step / gc timeout | 8 s / 30 min | `hiveCommitQueue.ts:44-47` |
| Quit drain / flush | 5 s / 10 s | `hiveCommitQueue.ts:49-51` |
| Lock tries | 5 | `hiveCommitQueue.ts:52` |
| Oversize untracked file | 10 MiB | `hiveRepo.ts:178` |
| Repo size warning | 2 GiB | `hiveRepo.ts:288` |
| Task hygiene | hourly; 2 / 14 / 21 / 7 days; 50 000 tokens | `taskHygiene.ts` |
| Handoff trim | 10 min; 12 sections; 200 000 bytes | `handoffJob.ts:20`, `handoff.ts:24-26` |
| Session history / refused | 8 / 8 | `resumeKey.ts:19,55` |
| Resume fail window | 20 s | `resumeRetry.ts:25` |
| Compact / clear ask gap | 10 min / 30 min | `askedCompact.ts:26`, `askedClear.ts:27` |
| Request file max | 64 KiB | `askedClear.ts:30` |
| Context compact | 40 min, 50% / 30% | `triggers.ts:185-211` |
| Agent sleep | 60 min idle | `agentDemand.ts:3` |
| Max temps | 4 total; 2 per agent (0-4) | `index.ts:7490`, `responder.ts:64-65` |
| Temp idle reap | 20 min | `index.ts:7491` |
| Inbound temp wait | 120 s | `responder.ts:24` |
| Worker history | 500 rows | `workerHistory.ts:54` |
| Heartbeat | 120 s, quiet 300 s, off by default | `config.ts:95-107` |
| Hook shim timeout | 5 s (1.5 s status) | `hive.ts:4993,5004` |
| Hook frame | 200 KiB trimmed, 256 KiB hard | `hive.ts:4950` |
| Hire manifest | 64 KiB; fetch 10 s; 5 redirects | `hire.ts` |
| Ask options | 8 shown | `askOptions.ts:15` |
| Ticket alias memory | 500 | `ticketKeys.ts:30` |

---

## 11. What the agent is told

All agent-facing protocol text comes from four places.

**(a) System prompt** — `injectedPrompt`, `hive.ts:2621-2791`. Passed with `--append-system-prompt` for Claude, as the initial prompt for other engines. Must contain no volatile values (prompt-cache invariant, `hive.ts:2602-2608`) and no shell variable syntax (Windows). Core passages, verbatim:

> You are "<name>" (<id>), an autonomous agent in a collaborating office of AI agents.
> Your private workspace is <dir>. The shared hive is <root>. Full protocol: <root>/PROTOCOL.md.
> WORDS: an "agent" is a member of this office with a lasting session. A "temp" is a short lived agent the orchestrator or an agent starts for one job; it does the job, reports done, and is torn down. The orchestrator's address is "god".
> HIVE PROTOCOL, follow it every task:
> 1. START of a session and after a clear: read your handoff.md and the Rules part of your memory.md (no Rules heading yet: read memory.md once and move its rules under one). Search the rest with `md-memory search` or open the one section you need. Never read all of memory.md.
> 2. The wake prints your new messages and the app files them when your turn ends. Open an inbox file only when the wake gives a path.
> 3. To message an agent, write ONE JSON file into <dir>/outbox (schema in PROTOCOL.md), NEVER into another agent's folder. Put the work id (card, pull request or name) in "work". "act":"note" is information only, never a person's request. Never send a message that only acknowledges or thanks.
> 4. handoff.md: a section per piece of work: `## <work id> | <title>`, a `_touched: <ISO time>_` line, then State, Next, Files, Open. Update the section for your current work before you stop and when the app asks you to hand off. The app keeps the newest 12.
> 5. Durable facts go to memory.md, rules under "<RULES_HEADING>". When notes pass the cap the oldest move word for word to memory-archive-raw*.md; memory-archive.md indexes what moved.
> GUARDRAILS: a circuit breaker watches the floor. A "Circuit breaker: steer" or "constrain" message means you are looping or overspending: stop repeating, summarize what you tried, and follow it. Be token frugal; a floor wide or per agent budget can pause you. The shared plan has two parts: board.md (freeform; god is its only writer) and tasks.json (a kanban: todo, doing, blocked, done).

Followed by optional lines: semantic memory, shared memory index, knowledge graph, capabilities/broker/secrets, live integrations, automations, running build; then the role block:

- God: `YOU ARE THE ORCHESTRATOR (address "god"). You run the office; you do not do the work yourself.` and nine rules (know the floor; delegate and prefer an existing agent; own only the important; no approval queue; dispatch as a contract with OBJECTIVE / OUTPUT / TOOLS / BOUNDARIES; monitor with fleet.json; tasks.json assignee and ticket keys; asking the human via `humanQA`; steward the token budget), then PROJECT FOLDERS, STARTING A TEMP, THE SWITCH, WHEN THE HUMAN ASKS FOR TEMPS, LIVE ROSTER, USAGE LIMITS, COMPACTING AN AGENT, CLEARING AN AGENT (`hive.ts:2690-2720`).
- Temp: `YOU ARE A TEMP: one job, then done. Your dispatch carries the job, the memory index and your reply rules. When finished send ONE outbox message with "act":"done" and a short result to whoever sent the dispatch (god unless it names another); that releases you. Do not push to any remote; the sender merges your branch.`
- Lasting agent: `For anything ambiguous, cross cutting, or needing sign off, message "god".` plus the TEMPS line for starting its own temp.

Then CONTACTING THE USER (external channels are opt-in), SLACK, CONNECTIONS, and `Env vars available to you: AGENT_ID, AGENT_NAME, HIVE_ROOT, AGENT_DIR.`

Daily at most, extra one-off lines are added when the agent's memory file is over its limits (`YOUR RULES LIST IS TOO LONG…`, `SORT YOUR PINNED NOTES…`), which does make the prefix vary between spawns despite the cache invariant.

**(b) `PROTOCOL.md`** — section 2.4. Key rule text: "Only `request`, `query`, and `propose` expect a reply. `inform`, `note` and `done` are terminal: don't reply to them, or two agents will loop forever."; "Before you send, ask: will they do anything differently because of this? Yes: request or inform. No: note."; "**Never write into another agent's folder.**"

**(c) Typed text at runtime** — the wake (3.6), the handoff request and cleared lead (8.4), the god boot prompt (4.1), circuit-breaker requests, heartbeat digest, temp dispatch and clone brief.

**(d) Hook `additionalContext`** — god's live roster line and each agent's standing goal (from the roster's hire briefing), injected at `SessionStart` and `UserPromptSubmit` by the hook server.

---

## 12. Behaviours that are patches on earlier failures

Listed because a rebuild should design these in rather than re-discover them.

| behaviour | cause (as recorded in comments) |
|---|---|
| Harness owns message `id`; safe-id regex | agent ids became file paths; duplicates overwrote mail; `../` wrote outside the hive (#566) |
| `hops` clamped; only bounces increment | a forwarded `hops: 13` read as a runaway loop (#563) |
| `created_at` re-validated | bad value blanked the orchestrator screen (PR 856) |
| JSON line-break repair | agents write multi-line bodies with shell heredocs |
| "no one is there" notices; `no-inbox` bounce | god mailed dead agents for hours; mail to unknown ids vanished unlogged (#512) |
| Assistant bounce | task briefs sat unread for hours in a send-only agent's inbox |
| Stop-hook drain removed | forced continuation spent credits and typed over HITL prompts |
| Open-question tracker | nudge's Enter selected a menu option (0.5.3 bug 19) |
| Main-process wake watchdog | Chromium throttled the renderer poll (#151) |
| Stall detection | worker idle 17 min with unread mail, 0 tokens (#455) |
| Wake carries the mail; app files it | agents spent turns reading/moving inbox files; rarely filed their own orders |
| `settleInbox` on temp release | reused temp ids booted into predecessors' stale orders (#472) |
| Note → inform for temps / person-started turns | "a note god sent Andy waited and was never read" (26 Oct 2026) |
| Live roster injected every turn | resumed god described the pre-restart floor |
| Merge-not-clobber ledger writes; refuse on unparseable | a UI edit deleted god's unmodelled fields on every card; a webhook wiped the board (#562) |
| Damaged-file write lock | a torn `registry.json` read as empty and was written back empty (#529) |
| `prev` spread in registry upsert | every respawn lost `sessionId`; nothing resumed |
| Session history / refused sessions / resume retry | key flapping; crash loop on an unopenable session (8 Nov 2026) |
| Compact latch | agent compacted hourly for 15 h at the same token count |
| Commit queue, ignore lists, size guard, untrack pass, gc bounds, `hive-compact.cjs` | main thread blocked on git; 7.5 GB / 200 GB repos; 22 GB gc |
| Generated docs refreshed once per start | hives never saw protocol changes; then rewriting on every task write was churn (#474) |
| Empty-roster write guard | reload flattened the floor (2026-08-16) |
| `migrateArchivedMeaning` | 0.5.7 → 0.5.8 changed what `archived` means |

---

## 13. Tests in scope (what they pin)

`test/hive-hop-cap`, `hive-malformed-outbox`, `hive-unknown-recipient`, `hive-archived-recipient` (router rules in 3.2-3.5); `hive-task-mutation`, `task-ledger` (merge semantics, concurrent webhook add survives a stale UI patch); `hive-generated-docs`; `hive-nudge` (appears stale against the 0.5.6 wake text — it expects `/authoritative/`; not run, **unverified**); `worker-wake`, `worker-wake-stall` (hold table in 3.6, stall rules); `worker-inbox-settle`; `worker-launch`; `queue-delivery` (ack only after delivery; deliverability by status); `roster`, `roster-source`; `hire-import`, `hire-queue`, `hire-validator-parity`. Several tests assert on source text of renderer files rather than behaviour.

---

## 14. Where `HIVE.md` is stale

| HIVE.md says | code does |
|---|---|
| Stop hook returns `decision: block` to drain the inbox (§2.5, §5, phase 1) | Removed; Stop returns `{}`; delivery is typed wakes (`hookServer.ts:722-732`) |
| `cursor.json` prevents reprocessing (§3, §8) | Written once, never read |
| Every reply increments `hops`; past the cap god escalates (§4) | Only harness bounces increment; over the cap the message is dropped and logged |
| `to` is `agent | god | broadcast`; 7 acts | also `human`; 8 acts (`note`); `work` field added; `id` is harness-assigned |
| Git is the audit layer for everything (§2.1) | mail, memory, handoff, log and cost ledger are ignored; commits are 5-minute batches |
| Layout lists 5 root files and 5 per-agent entries | see section 2 (request folders, archives, handoff, last-session, projects, fleet, bin…) |
| `inbox/.done` filled by the agent | filled by the app at turn end; agent only for "yours to file" |
| Hooks written to `<cwd>/.claude/settings.local.json` (§8) | per-agent `agents/<id>/settings.json` passed with `--settings` |
| `registry.json` owned by god (§6) | written only by main; god reads it |
| `needs_human` may be flipped by router/god | carried untouched; cosmetic |
| SQLite FTS index for memory | not in this layer (MemPalace CLI wrapper instead) |
| God "auto-spawns" from main | spawned by the renderer |

---

## 15. Problems and rebuild notes

### 15.1 Structural

1. **God file.** `hive.ts` is 5,595 lines holding: types, registry, router, task ledger, mail cache, prompt text, generated docs, six providers' hook installers, Windows `.cmd` wrappers, node launcher, proxy sidecar source, git plumbing. The prompt builder reads memory files and keeps a notice clock. Split into: store (registry/ledger/mail), router, prompt/doc templates, provider adapters, repo maintenance.
2. **State split across three processes' memory and two roster files.** Wake filing, switch-clear phase, nudge state, announced sets, compact latches, founder-turn tracking, question tracking are all in-memory in main; the "seen" set and message queues are in the renderer; `registry.json` and `roster.json` overlap. An app restart forgets every in-flight delivery and re-announces. One durable store with explicit per-message delivery state (`queued → delivered → presented → acked`) would remove most of `wakeFiling.ts`.
3. **The renderer is on the critical path.** It spawns god, runs the primary inbox poll, owns the delivery queue, decides compaction, and is the only waker for god. Main has a second watchdog because the renderer gets throttled. A rebuild should put all coordination in one headless service and make the window a client.

### 15.2 File protocol

4. **Polling everywhere.** 1.5 s outbox scan with synchronous `readdirSync`/`readFileSync` across every agent on the main thread, 1.5 s spawn scan, 4 s renderer poll, 15 s beats, 8 s fleet rewrite. Latency floor for a message is roughly 1.5 s routing + up to 4-15 s wake + 12 s idle threshold. Cost scales with agent count regardless of traffic.
5. **No write-completion protocol for agent-written files.** Agents are told to write "ONE JSON file"; nothing requires temp-then-rename. A partial file that parses is delivered truncated; one that does not parse is quarantined permanently as `bad-*` after one look, with only a log line — the sender is never told. `tasks.json` hand edits race `keyAgentTasks` and UI writes (last writer wins between read and rename; the mtime check narrows but does not close the window).
6. **No schema validation.** `act` is unchecked, `subject`/`body` are unbounded and untyped (a non-string body flows through), `to` typos become `no-inbox` bounces to god. Agents author JSON by shell; the line-break repair exists because that fails regularly. Give agents a CLI or tool call (`hive send --to … --act …`) backed by a local API and reject bad input synchronously with an error the agent can read.
7. **No authentication or isolation between agents.** Identity is "which folder the file was in". Any agent can write another's outbox (impersonation), inbox, `memory.md`, `registry.json`, `tasks.json`, `clear-requests/` (the "god only" rule is prompt text), or `.git/config` (hence the private-config git wrapper). The sandbox's writable set includes the whole hive root. A rebuild should issue per-agent tokens to a broker and stop sharing a writable directory.
8. **Delivery by typing into a TUI.** Everything in 3.6-3.7 exists to guess whether a terminal is idle, whether a typed block was submitted, and whether the turn ended: 12 s silence heuristics, 14 hold reasons, press-only retries, tail matching to prove a prompt, menu tracking. Text is truncated (4,000/12,000 chars) and sanitized, and message bodies are effectively injected prompts from other agents. Where an engine has a programmatic input channel (SDK, stream-JSON stdin, hooks that can inject context), use it; keep typing as the fallback adapter only.
9. **No acknowledgement semantics.** "Filed at turn end" means the text was shown, not that the agent acted. A `request` has no deadline, no reminder, no "unanswered" view; `requires_reply` is only consulted for the dead-recipient notice. Threads (`in_reply_to`, `conversation`) are not interpreted server-side.
10. **Broadcast and holds lose mail by design.** On-hold agents are skipped, not queued; reaped temps (token cap, idle) do not get their inbox settled or their requesters told.

### 15.3 Loops, stalls, scale

11. **Loop protection is nominal.** The hop cap only counts harness bounces. Two agents exchanging `inform`s are limited only by prompt wording and the separate circuit breaker (token/tool-repeat based).
12. **Stall handling is retry-forever.** A stalled agent is re-nudged every 60 s with no backoff, no cap, no escalation message to god or the human, no restart. The hold reason is only written to the console.
13. **Unbounded growth.** `inbox/.done`, `outbox/.sent`, `log.jsonl`, `cost-ledger.jsonl`, `tasks-archive.json`, `board-archive.md`, request `.done/.failed` folders are never pruned by the scoped code (a separate retention module exists; not read). The floor mail scan walks every one of those folders (5,790 files / 15.7 MB on the reference floor) and needed a stat cache plus 8 ms time-slicing. `tasks.json` reached 764 KB and is rewritten whole on every change. Whole-file JSON for the registry means every session-id change rewrites and commits it.
14. **Single orchestrator, roster capped at 24 in context.** All ambiguity, bounces, breaker reports, hygiene asks, heartbeat, inbound requests and `human`-addressed mail converge on one agent's context window. God is never slept, has no main-side wake, and its boot prompt contradicts the current protocol.
15. **Temp id reuse.** `worker-<request name>` recurs across hires, so identity, inbox and memory folder are shared between unrelated jobs; `settleInbox` and the "id used once" check are compensations. Use unique ids and an explicit "role name".

### 15.4 Tasks and humans

16. **The board is an untyped shared file.** No state machine, no enforced `dependsOn`, no ownership, status synonyms tolerated, unknown fields preserved forever. Human questions are embedded in cards and matched back by question text + `askedAt` or ordinal (`nth`), which is why `answerQuestions` needs "gone" and label-drift handling. Model asks as first-class records with ids.
17. **Two human channels.** Card-embedded asks (app-mediated) and in-terminal permission prompts/menus (engine-native, approved via `/remote-control`). The app can only detect the second kind heuristically (Notification text matching on words like "permission", "approve", "confirm").

### 15.5 Git

18. **Git no longer earns its place here.** With mail, memory, logs and costs ignored and commits batched to 5 minutes, it is a slow periodic snapshot of two JSON files and some markdown, and it has required: a queue, process-group kill logic, stale-lock removal, gc memory bounds, an untrack pass, a size guard, a history-rewrite tool and a private-config wrapper. If the requirement is audit and undo, an append-only event store (SQLite) with snapshots does it with none of those; if the requirement is user-visible history of the board, version just that.

### 15.6 Smaller defects seen while reading

- `registry.status` is never updated after spawn; `cursor.json` and `WORKER_WAKE_NUDGE` are dead; `orchestratorMaySpawn()` on `HiveManager` is documented as read by nothing (`hive.ts:727-731`).
- `setAgentHold` and `renameAgent` write the registry but `setAgentHold` and `setSleeping` do not mark a commit, while `setArchived`/`setStopped` do; `refuseSession` does not commit either. Inconsistent, and harmless only because the next batch uses `add -A`.
- The daily memory-limit notices make the supposedly volatile-free system prompt differ between spawns.
- `buildWorkerLaunch` detects only an exact `--model` token, so a command containing `--model=x` may get a second `--model` (**unverified** whether the tokenizer normalizes).
- `index.ts:2076` and `:3129` call `resolveResponder` with an empty active list, which always resolves to god (**unverified** intent).
- The hire JSON schema and runtime validator disagree on unknown fields; `tokenCap` is validated but unused.
- The HITL hold in the watchdog (`hitl`, step 12) is not cancelled by a later turn event, while `holdsInput` for the same condition is — two different rules for the same fact.

### 15.7 What to keep

- One writer per file and atomic temp-then-rename for everything the app writes.
- Harness-owned message ids, sender derived from the channel rather than the payload, and "report what was actually delivered" in the event log.
- Telling the sender immediately when the recipient cannot answer.
- The work id as the unit that ties messages, handoff sections and cards together.
- `handoff.md` + `last-session.md` as the survival kit across a context clear, and the rule that a clear is always preceded by a handoff request.
- Refuse-on-damage for authority files instead of reading them as empty.
- Session history with a refused list, and one automatic fresh restart after a failed resume.
- Merge-by-id task writes that preserve fields the writer does not know about (if the board stays schemaless).
- Injecting the live roster into the orchestrator each turn rather than trusting it to re-read a file.
