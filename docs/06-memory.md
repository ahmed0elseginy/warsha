# 06 - Memory

Scope: per-agent memory files, shared memory, the external semantic-memory CLI (MemPalace), mining, the knowledge graph, the memory job ("reflector"), retention and compaction, and the memory graph UI data shape.

All paths are relative to the repo root. `file:line` references are to the code as read on 2026-12-11. Anything not confirmed in code is marked **unverified**.

Terms used below:

- **harness home**: the user-chosen folder from `config.harnessHome`.
- **hive root**: `<harnessHome>/hive`.
- **agent dir**: `<hive>/agents/<agentId>/`.
- **palace** or **store**: the MemPalace (ChromaDB-backed) vector store at `<harnessHome>/palace`.

---

## 0. Map of the subsystem

| Layer | What it is | Code |
|---|---|---|
| Markdown memory | `memory.md` per agent, plain text the agent appends to | seeded in `src/main/hive.ts:1616-1619`; shape in `src/shared/memoryShape.ts` |
| Handoff file | `handoff.md` per agent, one section per piece of work | `src/shared/handoff.ts` (job itself is outside this scope) |
| Archives | `memory-archive.md` (index) and `memory-archive-raw*.md` (verbatim) per agent | `src/main/reflect.ts`, `src/shared/memoryShape.ts` |
| Memory job ("reflector") | In-process timer that moves old text out of `memory.md`, no model call | `src/main/reflect.ts` |
| Semantic memory | External `mempalace` CLI; app mines memory files into one shared palace | `src/main/memory.ts`, `palaceScope.ts`, `palaceReap.ts`, `memoryGate.ts`, `mempalaceVersion.ts` |
| Codex memory copy | Optional copy of Codex CLI's own memories into `codex-memory.md` | `src/main/codexMemory.ts`, `src/shared/codexMemory.ts` |
| Memory index | `<hive>/memory-index.md`, written when a temp agent is spawned | `src/main/memoryIndex.ts` |
| Knowledge graph | File-backed keyword-search document store, off by default | `src/main/kg-core.cjs`, `src/main/knowledge.ts`, `resources/kg.cjs` |
| Retention | Hourly sweep that bounds eight on-disk stores, including memory backups | `src/main/retention.ts`, `src/shared/retention.ts` |
| Hive repo compaction | A script the user runs to rewrite the hive's git history | `src/shared/hiveCompact.ts` |
| Memory graph UI | SVG graph of agents, messages and shared topics | `src/renderer/src/components/MemoryGraphPanel.tsx`, `memoryGraph/*` |

Wiring in the main process (`src/main/index.ts`):

- `MemoryManager` is constructed at `index.ts:1170-1175` with `getHome = readConfig().harnessHome`, settings `{ enabled: c.semanticMemory !== false, model: c.embeddingModel ?? 'minilm' }`, and a Codex hook `{ on: codexMemoryOn, open: path => new Database(path, { fileMustExist: true }) }` (better-sqlite3).
- `KnowledgeManager` at `index.ts:1177`.
- `MemoryReflector` at `index.ts:1194-1198`; its log sink is `hive.appendLog` (the hive `log.jsonl`).
- Boot order (`index.ts:7939-7944`): after the login-shell PATH is resolved, `memory.refresh()`; then `adoptArchiveSide('laptop', <home>/sync.git)`; then `reflector.start()`; then `handoffJob.start()`. `startRetention(...)` is armed at `index.ts:7873`.
- `reflector.stop()` is called on home change (`index.ts:5451`), quit (`6087`) and reset (`6134`).

IPC channels in scope:

| Channel | Handler | Line |
|---|---|---|
| `hive:memory` (id) | `hive.memory(id)`: raw text of `agents/<id>/memory.md`, `''` if missing | `index.ts:5582`, `hive.ts:3459-3462` |
| `hive:memoryStatus` | `memory.refresh()` returns `MemoryStatus` | `index.ts:5714` |
| `hive:searchMemory` (query, wing?) | `memory.search`; empty query returns `{ok:false, output:'', error:'empty query'}` | `index.ts:5715-5718` |
| `hive:memoryWakeUp` (wing?) | `memory.wakeUp` | `index.ts:5719` |
| `hive:mineNow` | fires `memory.mineNow()` without awaiting, returns `{ok:true}` | `index.ts:5720` |
| `memory:reflectNow` (id?) | `reflector.reflectNow(id)` returns `ReflectResult[]` | `index.ts:5721` |
| `kg:status`, `kg:list`, `kg:search`, `kg:get`, `kg:remove`, `kg:ingestFiles`, `kg:addFiles` | `KnowledgeManager` | `index.ts:5723-5744`, `5981` |

Config keys and defaults (`src/main/config.ts`):

| Key | Default | Line |
|---|---|---|
| `semanticMemory` | `true` | 566 |
| `embeddingModel` | `'minilm'` (other value: `'embeddinggemma'`) | 567 |
| `reflectEnabled` | `true` | 604 |
| `reflectIntervalMs` | `1_800_000` (30 min) | 605 |
| `reflectByteTriggerPct` | `50` | 606 |
| `reflectSectionTrigger` | `50` | 607 |
| `reflectRecentKeep` | `12` | 608 |
| `reflectMinBytes` | `16_384` | 609 |
| `knowledgeGraph` | `{ enabled: false }`, optional `rootPath` | 614 |
| `agentCodexMemoryOn` | list of agent ids, off by default | read at `index.ts:1167` |

---

## 1. Per-agent memory files

### 1.1 Files in an agent dir

| File | Writer | Read at task start? | Indexed by MemPalace? | In hive git history? |
|---|---|---|---|---|
| `memory.md` | the agent (append), the memory job (remove lines only) | Rules region only | yes | no (`/agents/*/memory.md` in `HIVE_IGNORE_LINES`, `src/shared/hiveRepo.ts:120`) |
| `handoff.md` | the agent; trimmed by the handoff job | yes | yes | not checked (**unverified**) |
| `memory-archive.md` (or `memory-archive-laptop.md` / `-cloud.md`) | the memory job | no | yes | no (`hiveRepo.ts:123-129`) |
| `memory-archive-raw.md`, `memory-archive-raw-2.md`, ... (or `memory-archive-raw-<side>-<n>.md`) | the memory job, append only | no | yes | no (`hiveRepo.ts:124`) |
| `codex-memory.md` | the app, rewritten every mine pass, only for opted-in Codex agents | no | yes | no (per comment in `shared/codexMemory.ts`) |

`memory.md` seed, written only when the file does not exist (`hive.ts:1616-1619`):

```
# Memory — <name> (<id>)

_Append durable facts, decisions, and context below._
```

`handoff.md` seed (`shared/handoff.ts:30-32`):

```
# Handoff: <name>

_One section per piece of work. The app keeps the newest 12._
```

Handoff limits: `HANDOFF_MAX_SECTIONS = 12`, `HANDOFF_MAX_BYTES = 200_000` (`shared/handoff.ts:24-26`). Section shape taught to agents: `## <work id> | <title>`, a `_touched: <ISO time>_` line, then State, Next, Files, Open (`hive.ts:4728-4730`). The handoff job moves older sections word for word to the same raw archive.

An agent "has memory" when `memory.md` trimmed is longer than 200 characters (`hive.ts:3469-3477`); the seed is about 90.

### 1.2 The shape of `memory.md`

Defined in `src/shared/memoryShape.ts` (no imports, shared by the prompt builder and the job). Regions are identified by heading prefix, so an agent can change the rest of the heading text:

| Region | Canonical heading | Prefix constant | Behaviour |
|---|---|---|---|
| Rules | `## 📏 Rules (never moved)` (`RULES_HEADING`, line 34) | `RULES_HEADING_PREFIX = '## 📏'` (36) | Never moved. Limit `RULES_CAP_BYTES = 16 * 1024` (40). Over it the agent is told to trim. |
| Pinned notes | any heading starting `## 📌` | `PINNED_HEADING_PREFIX` (72) | Cap `PINNED_NOTES_CAP_BYTES = 48 * 1024` (42). Over it the oldest (top) lines move to the raw archive. |
| Condensed history (legacy) | any heading starting `## 🗜` | `CONDENSED_HEADING_PREFIX` (77) | A summary a model wrote before 0.5.6. Moved to the raw archive once, then gone. |
| Recent divider | exactly `## Recent` | `RECENT_HEADING` (`reflect.ts:67`) | Heading line never moves. Not itself a section unless text sits directly under it. |
| Recent sections | every other `## ` heading | - | Newest kept verbatim; older ones move out. |

Other constants (`memoryShape.ts`):

| Constant | Value | Line | Meaning |
|---|---|---|---|
| `ARCHIVE_CAP_BYTES` | 32 KiB | 45 | Index entries total; past it the oldest entries move to the raw archive |
| `ARCHIVE_DRAIN_TO_BYTES` | 16 KiB | 46 | Drain target for the index |
| `MOVE_STEP_BYTES` | 32 KiB | 49 | Max bytes per batch (one index line) |
| `BATCH_SECTIONS_MAX` | 12 | 52 | Max whole sections per batch |
| `RAW_PART_BYTES` | 256 KiB | 55 | A raw archive part closes when the next batch would exceed this |
| `KEPT_SECTIONS_CAP_BYTES` | 40 KiB | 59 | Byte cap for the kept newest sections together |
| `KEPT_SECTIONS_MIN` | 3 | 62 | Never fewer kept sections than this |
| `SECTION_TRIM_TO_BYTES` | 20 KiB | 66 | A single section over 40 KiB loses oldest lines until under this |
| `MEMORY_NOTICE_WINDOW_MS` | 86 400 000 | 69 | One notice per agent per day |
| `PINNED_PLACEHOLDER` | `_(none yet)_` | 74 | Legacy filler line; not counted as a note |
| `ARCHIVE_FILE` | `memory-archive.md` | 79 | |
| `RAW_ARCHIVE_BASE` | `memory-archive-raw` | 80 | |
| `BUDGET_BYTES` | 131 072 | `reflect.ts:47` | Total `memory.md` budget; comment says it mirrors a janitor constant `CONTEXT_BUDGET_BYTES`, which no longer exists anywhere in `src` (grep finds only this comment) |

Why `RAW_PART_BYTES` is 256 KiB: MemPalace's miner skips a file of more than 500 chunks (800 chars each, 100 overlap, about 350 KB), per comments at `memoryShape.ts:23-25, 53-54`.

Region measurement helpers:

- `rulesBodyOf(text)` (`memoryShape.ts:142`): merges the body under every heading with the Rules prefix, in file order, or `null` if there is no such heading. Leading blank lines of a body are skipped. A region heading can appear twice; both bodies count (`mergeBodies`, line 149). Before this, a later heading replaced the earlier body and lines were lost (comment at `reflect.ts:486-487`).
- `pinnedNotesBytesOf(text)` (172): UTF-8 size of the pinned body's non-empty trimmed lines joined by `\n`, excluding the placeholder.
- `pinnedNeedsSort(text)` (180): no Rules region and pinned notes over the cap.
- `utf8Bytes` (200): byte length without `Buffer`, so the module can load in the renderer.

### 1.3 Archive file formats

**Index** (`memory-archive.md`). First line is `# Memory archive index` (`ARCHIVE_INDEX_HEADING`, line 84). A file that does not start with that line is treated as a pre-0.5.6 model-written summary (`isArchiveIndex`, 89). A fresh index is:

```
# Memory archive index

_One line for each batch the app moved out of memory.md, oldest first: its dates | what moved | the raw file that holds it word for word | the batch id to search that file for._

- <dates> | <what> | <raw file name> | batch <sha16>
```

Entry line format: `- ${dates} | ${what} | ${rawFile} | batch ${sha}` (`archiveIndexLine`, 94). `dates` (`indexDates`, 100) is the single date, or `<first> to <last>`, taken from the moved text; with none it is `moved YYYY-MM-DD`. `what` is one of:

- `pinned notes: N line(s)`
- `sections: <heading>; <heading>; ...` (each heading stripped of `## `, whitespace collapsed, `|` replaced by `/`, cut to 60 chars with `...`; `reflect.ts:691-694`)
- `lines of: <heading>`
- `condensed history, a summary a model wrote (moved once)`
- `the old memory-archive.md, a summary a model wrote (moved once)`
- `<k> older lines of this index`

**Raw archive part**. Each batch is appended as (`rawBatch`, `reflect.ts:913-918`):

```
<!-- moved from memory.md (<source>) <ISO time> batch <sha16> (<n> lines) -->
<line 1>
...
<line n>
```

`sha16` is the first 16 hex chars of sha256 over the lines joined with `\n`. `source` is optional and is one of: `older sections`, `an older section, in parts`, `the oldest lines of one section`, `its condensed history, a summary a model wrote`, `its old summary in memory-archive.md, written by a model`, `the oldest lines of the memory-archive.md index`.

**Part naming** (`rawPartName`, `rawPartNumber`, `memoryShape.ts:121-138`):

- Default: part 1 is `memory-archive-raw.md`, then `memory-archive-raw-2.md`, `-3`, ...
- When an "archive side" is set: index is `memory-archive-<side>.md`, parts are `memory-archive-raw-<side>-1.md`, `-2`, ... `side` is `'laptop' | 'cloud'`. It is module-level mutable state set by `setArchiveSide` (111). At boot the app calls `adoptArchiveSide('laptop', <home>/sync.git)`, which sets the side only if `<home>/sync.git/HEAD` exists (`src/core/archiveSide.ts:13`). This exists so a hive that an earlier build synced keeps appending to the archive it already has.

### 1.4 What agents are told

The spawn prompt (`hive.ts:2648-2766`) includes:

- Protocol rule 1: at session start and after a clear, read `handoff.md` and the Rules part of `memory.md`; with no Rules heading, read `memory.md` once and move its rules under one; search the rest with `md-memory search` or open one section; never read all of `memory.md` (`hive.ts:2766`).
- Protocol rule 5 (`memoryShapeLine`, 2745): durable facts go to `memory.md`, rules under `## 📏 Rules (never moved)`; when notes pass the cap the oldest move word for word to `memory-archive-raw*.md`; the archive file indexes what moved.
- When semantic memory is active: a `SEMANTIC MEMORY:` line telling the agent to run `md-memory search "<query>"` on demand, not routinely, and that `memory.md` is mined automatically (2656).
- Always: a `Shared memory:` line naming `<hive>/agents/<id>/memory.md` and `<hive>/memory-index.md`, read-only for other agents' files (2661).
- Conditional daily notices, each at most once per `MEMORY_NOTICE_WINDOW_MS` per agent, tracked in an in-memory map keyed `<id>:rules` and `<id>:sort` (`hive.ts:2568-2575`):
  - `YOUR RULES LIST IS TOO LONG` when the Rules body is over 16 KB (2756).
  - `SORT YOUR PINNED NOTES` when pinned notes are over 48 KB and there is no Rules heading (2750), or when whole sections are waiting for a Rules heading (2755). The text defines a rule: "A line is a rule when it says what to do or never do, and breaking it causes harm that is hard to undo or goes against the person's word; in doubt it is a rule."

`PROTOCOL.md` (generated into the hive, `hive.ts:4720-4733, 4921-4934`) repeats the workspace file list and the semantic memory section.

### 1.5 Shared memory and the memory index

There is no separate shared memory file. "Shared memory" is: every agent's `memory.md` is readable by every other agent (the hive root is on their allowed directories), plus the shared palace, plus the optional knowledge graph.

`<hive>/memory-index.md` (`MEMORY_INDEX_FILE`, `memoryIndex.ts:37`) is written every time a temporary worker is spawned (`index.ts:7373`). Rows come from `hive.memoryIndexRows()` (`hive.ts:3483-3510`), one per registered agent, active or archived:

```ts
interface MemoryIndexRow {
  id: string; name: string; role?: string; cwd?: string;
  path: string;        // absolute path of memory.md, listed even if missing
  bytes: number;       // stat size, 0 if never written
  updatedAt?: string;  // stat mtime as ISO
  empty: boolean;      // !hasMemory(id)
  archived: boolean;
}
```

Ordering (`memoryIndex.ts:41-50`): non-empty first, active before archived, newest `updatedAt` first, then name.

File layout (`writeMemoryIndex`, 70-95), written to `<path>.<pid>.tmp` then renamed:

```
# Memory index

Written <ISO> by the harness when a temp was spawned. N agent(s) have been on this floor, M with notes worth reading.
Each entry is one agent: id, display name, role in brackets, state, size and last update on the first line, the absolute path of its memory file on the second.
Read the memory of every agent your task names and of every agent whose role matches it. An entry marked empty holds only the seed header. Read only: you write to your own memory.md alone.

<id>  <name> (<role>)  <empty|archived|active>  <size>  <updated YYYY-MM-DD HH:MM UTC | never written | unknown>
  <absolute path>

```

Sizes: `N B`, rounded `N KB`, or one-decimal `N.N MB`. With no agents: `No agent has been registered on this floor yet.`

The temp's brief starts with a `[CONTEXT]` block (`memoryContextBlock`, 101-113) with numbered steps: read the index; read the `memory.md` of every agent the request names or whose role matches; if the palace is active, run `md-memory search "<the request in a few words>"`; if the knowledge graph is on, run `"<node>" "<KG_CLI>" search "<the request in a few words>"` (command built at `index.ts:7374-7376`); then start. A failure to write the index is logged and does not block the spawn.

---

## 2. The memory job ("reflector")

File: `src/main/reflect.ts`. Class `MemoryReflector`.

### 2.1 What it is now, and what it was

Until 0.5.6 a hidden Claude session summarised the oldest notes into a `## 🗜 Condensed history` region and into `memory-archive.md`. That cost tokens every run and could not shrink a file whose weight sat in one section, because agents append under the last `## ` heading, whole sections were the only unit, and the newest three always stayed (`reflect.ts:5-8`).

Since 0.5.6 there is **no model call and no prompt**. The job is plain file work on a timer: it moves the oldest text, word for word, out of `memory.md` into the raw archive and writes one index line per batch. The names "reflector", "condense" and the abort reason `changed-during-condense` are leftovers. The six `reflect*` config keys keep their names so an older config loads unchanged (`config.ts:496-498`).

It runs in the Electron main process rather than under launchd because launchd-spawned shells are blocked by macOS TCC from `~/Documents`; only the app process has the folder grant (`reflect.ts:18-20`).

### 2.2 When it runs

- `start()` (166-175): no-op if already started, if `reflectEnabled` is false, or if there is no harness home. Sets a `setInterval` of `max(60_000, intervalMs)`. The first scan is one interval after boot, not at boot, so launch is not competing with file work and a freshly restored home is not trimmed before it is mined.
- `reflectNow(onlyId?)` (187-212): manual entry from IPC and tests. Returns `[]` if a pass is already in flight (`reflecting` flag). Iterates `readdirSync(<hive>/agents)`, one agent at a time; after any agent that produced a result it yields with `setImmediate`.
- Settings are re-read each tick, but the interval itself is fixed at `start()`; changing `reflectIntervalMs` needs a stop/start (which only happens on home change, quit, reset).

### 2.3 Per-agent gates (`reflectOne`, 217-286)

In order, for the automatic loop (`manual` skips the first two and the trigger):

1. **Size gate**: `statSync(memory.md)`. If the agent has already been checked once for legacy summaries this run (`summariesLooked`) and `size <= RULES_CAP_BYTES` (16 KiB) and `size < minBytes` (16 384), the file is not read.
2. **Quiet gate**: if a previous tick found nothing to do and the file's `(size, mtimeMs)` is unchanged and less than 24 h have passed, the file is not read. The entry is recorded only when the tick wrote nothing to the file. The stat is taken before the read so a write after it is picked up next tick. The 24 h expiry exists so the daily log lines still fire.
3. Read the file.
4. If the Rules body is over 16 KiB, log `rules-over-limit` (once per agent per `RULES_WARN_WINDOW_MS = 86_400_000`, line 49). Nothing moves from Rules.
5. If `MOVE_NEEDS_RULES_REGION` (`true`, line 64) and `pinnedNeedsSort(text)`, log `pinned-needs-sort` (once per day).
6. **Legacy summaries step** (once per agent per app run), see 2.5.
7. **Pinned step**, see 2.6. No trigger; the cap is a hard limit.
8. **Trigger for the recent region** (`overBudget`, 600-605), automatic loop only:
   - false if `bytes < minBytes`;
   - `shrinkable = bytes - rulesBytes - pinnedBytes`; true if `shrinkable > BUDGET_BYTES * byteTriggerPct / 100` (defaults: 65 536 bytes);
   - otherwise true if the count of `^##\s` headings exceeds `sectionTrigger` (50).
   - Note `pinnedBytesOf` here (`reflect.ts:498`) measures the raw pinned body via `parseMemory`, while the pinned cap uses `pinnedNotesBytesOf` (trimmed lines). Two slightly different measures of the same region.
9. **Recent step**, see 2.7. If over the trigger but nothing may move, the result is `{moved:false, reason:'nothing-to-move'}`.

A step that fails or moves text ends that agent's turn for the summaries and pinned steps only if it failed or the re-read failed; after a successful move the text is re-read and the next step runs in the same tick.

### 2.4 The lossless move (`applyMove`, 381-421)

Order of operations, each of which can abort with `memory.md` byte-for-byte unchanged:

1. **Backup**: copy `memory.md` to `<hive>/backups/<utcStamp>/<agentId>/memory.md`. `utcStamp` is `YYYYMMDDTHHMMSSZ` (549-551). `backupCopy` (536-546) uses `COPYFILE_EXCL`; a taken name gets `.2`, `.3` ... before the extension, up to 999. Failure: `backup-failed`.
2. **Archive**: `archiveBatches` (990-1016) appends every batch to the raw archive via `putRawBatch` (949-978), then reads each touched part back from disk once and counts whole occurrences of each batch (`countBatch`, 923-932: the batch marker `batch <sha> (` followed on the next line by the exact lines). Failures: `raw-write-failed`, `raw-verify-failed`.
   - Dedup on retry: before writing, every existing part is scanned for the batch; if the archive already holds it the required number of times, nothing is written and `already: true` is returned.
   - Copies: a plan can carry the same lines twice (an agent that wrote one line a thousand times). The archive must hold a batch as many times as the plan carries it.
   - Part rollover: if the current last part is non-empty and `size + batchBytes > RAW_PART_BYTES`, a new part is started. A leading `\n` is added if the existing part does not end in one. The write is `appendFileSync` followed by best-effort `fsync`, then a full read-back that must `include` the batch text.
3. **Gate** (`verifyMove`, 509-528): walking `before` and `after` line by line, `after` must be `before` with whole lines removed; each removed line must be in `held` (the lines read back from the archive), with multiplicity; at least one line must be removed; and the Rules body must be identical. Reasons: `removed-line-not-archived`, `text-altered`, `nothing-removed`, `rules-altered`.
4. **Index**: `writeIndex` (1028-1073), see 2.8. Failure: `index-write-failed`.
5. **Swap** (`swapOver`, 566-581): re-read `memory.md`. If unchanged, atomic write. If it only grew (current starts with the text this run read), write `after` plus the appended tail (inserting a `\n` between if neither side has one). Anything else: `changed-during-condense`, nothing written, next tick retries. Atomic write is temp sibling `<path>.tmp-<random8>`, best-effort fsync, rename (584-592). The remaining race window is between this re-read and the rename.
6. **Log** a `memory-move` event.

Log event shapes appended to the hive `log.jsonl`:

```jsonc
{ "kind": "memory-move", "agentId": "...", "what": "summaries" | "pinned" | "sections",
  "batches": 2, "lines": 140, "movedBytes": 31234, "rawParts": ["memory-archive-raw.md"],
  "rawAlreadyThere": true,              // only when a batch was found from a failed earlier run
  "oldBytes": 90000, "newBytes": 58766, "backup": "<path>",
  "appendedDuringRun": 120,             // only when the agent appended during the run
  // pinned: "pinnedBytesBefore", "pinnedBytesAfter"; sections: "sections", "trimmed"
  // summaries from the archive file: "from": "memory-archive.md"
}
{ "kind": "memory-move-abort", "agentId": "...", "what": "...", "reason": "...", "detail": "...", "oldBytes": 0, "batches": 0 }
{ "kind": "rules-over-limit", "agentId": "...", "rulesBytes": 20000, "limitBytes": 16384 }
{ "kind": "pinned-needs-sort", "agentId": "...", "pinnedBytes": 60000, "limitBytes": 49152, "sectionsWait": true }
```

Result returned to IPC callers:

```ts
interface ReflectResult { id: string; moved: boolean; what?: 'summaries'|'pinned'|'sections'; reason: string; oldBytes?: number; newBytes?: number }
```

### 2.5 Legacy summaries step (`moveSummaries`, 296-335)

Runs once per agent per app run regardless of file size. Two things leave:

- If `memory-archive.md` exists, is non-empty and is not the index: back it up, cut its lines into `MOVE_STEP_BYTES` chunks, archive them, and write a fresh index over it (`writeIndex(..., afresh = true)`).
- Every `## 🗜` region in `memory.md`, heading and body (`planSummaryMove`, 700-715), via `applyMove`.

Returns `null` when the agent has neither, which is every run after the first.

### 2.6 Pinned step (`planPinnedMove`, 868-909)

- Returns `null` if `needsRules` and the file has no Rules region (the "wait for sort" rule: until an agent has sorted its rules under the Rules heading, its oldest pinned lines include its oldest rules, and moving them would take them out of what it reads at task start; `reflect.ts:51-63`).
- Collects non-empty, non-placeholder lines under every pinned heading in file order.
- If their joined size is within the cap, `null`.
- Takes lines from the top until the remainder is within the cap, at most `MOVE_STEP_BYTES` per step, always at least one line. So a large backlog drains over several ticks.
- `after` is the file with exactly those line indexes removed.

### 2.7 Recent step (`planRecentMove`, 763-833)

Inputs: `keepCount = max(1, recentKeep)` (12), `capBytes` 40 KiB, `minKeep` 3, `trimTo` 20 KiB, `batchBytes` 32 KiB.

1. Split the file into `## ` section spans (`sectionSpans`, 641-650). Text after a final newline is not part of any section and never moves.
2. Recent sections are all spans except Rules and pinned. The `## Recent` divider counts only if it has non-blank text under it; its own heading line never moves.
3. **Oversize cut** (`oversizeCut`, 724-734): a section whose text is over `capBytes` alone loses lines from the top until under `trimTo`; the cut is advanced to the start of a note (not a blank or indented line); the newest non-blank line always stays.
4. **Whole-section eviction** (`splitRecent`, 619-634) on the post-cut sizes: keep the newest run of sections up to `keepCount` and up to `capBytes` together, never fewer than `min(minKeep, keepCount)`. Skipped entirely (zero evicted) when `needsRules` and the file has no Rules region; the oversize cut still applies.
5. Batching: whole sections that fit are grouped into runs of at most `BATCH_SECTIONS_MAX` and `batchBytes`. A section that is cut, or a whole section larger than `batchBytes`, is chunked by lines; each chunk after the first (and every chunk of a trimmed section) is prefixed with a copy of the section heading so it reads alone in the archive. Batch dates come from `datesOf` (680-687): a date `20YY-MM-DD` anywhere in a heading, or at the start of a line after an optional bullet and emphasis marks.

`sectionsNeedSort(text, keepCount = 12)` (843-847): true when the file has no Rules region and the plan without the wait would remove more than the plan with it. The prompt builder calls it with the default 12, not the configured `recentKeep`.

### 2.8 Index maintenance (`writeIndex`, 1028-1073)

- Refuses if the existing file is non-empty and not the index (unless `afresh`).
- Adds one entry line per batch unless a line ending `| batch <sha>` already exists.
- If the entry lines total more than `ARCHIVE_CAP_BYTES`, the oldest entries are removed until the rest is under `ARCHIVE_DRAIN_TO_BYTES` (the newest always stays). The removed lines are themselves archived as a batch in the raw archive (after backing up the index), and a single pointer line replaces them in the index.
- Written atomically.

### 2.9 Re-arm

"Re-arm" in this codebase refers to the mine loop, not the reflector; see 3.4. The reflector has no re-arm: if `reflectEnabled` is off at boot or there is no home, `start()` returns and nothing calls it again until the next launch (home change calls `stop()`; whether it restarts the reflector afterwards was not traced, **unverified**).

---

## 3. Semantic memory: the MemPalace CLI

File: `src/main/memory.ts`. Class `MemoryManager`. MemPalace is an external Python CLI (`mempalace`) backed by ChromaDB. The app never bundles or installs it. Integration is CLI-only, no MCP.

### 3.1 Detection (`bin()`, 176-223)

1. Cache: a found path is reused while the file still exists and the shell-PATH generation (`shellPathGeneration()`) is unchanged. "Not found" is cached only on Windows (where looking again spawns a process); elsewhere each call re-checks, so an install made while the app runs is seen.
2. Windows: `spawnSync('where', ['mempalace'], {timeout: 3000})`, first line. Elsewhere: `findCommandOnPath('mempalace', userShellPath())`, a walk of the login shell's PATH folders with no shell started. (Before 0.5.5, `$SHELL -ilc which mempalace` blocked the main process 1.5 s at launch and on every status request.)
3. Fallback probes with `existsSync` only: POSIX `~/.local/bin/mempalace`, `/opt/homebrew/bin/mempalace`, `/usr/local/bin/mempalace`; Windows `~\.local\bin\mempalace.exe`, `%LOCALAPPDATA%\Programs\Python\Scripts\mempalace.exe`.

Status shape:

```ts
interface MemoryStatus {
  available: boolean;    // CLI found
  enabled: boolean;      // config.semanticMemory
  active: boolean;       // available && enabled && harness home set
  initialized: boolean;  // <home>/palace exists
  palacePath: string | null;
  model: 'minilm' | 'embeddinggemma';
  bin: string | null;
}
```

### 3.2 Versioning (`src/main/mempalaceVersion.ts`, `src/shared/toolCatalog.ts`)

- Pin: `MEMPALACE_PIN = { version: '3.3.5', python: '3.10' }` (`toolCatalog.ts:36`). Install command shown to the user: `uv tool install mempalace==3.3.5 --python 3.10`; switch command (shown, never run): the same with `--force`.
- Reason for the pin: unpinned installs gave new users 3.10.0, the version in a Windows freeze report.
- The app never installs, upgrades or downgrades. A different installed version produces a notice row in the setup panel (`src/main/toolsStatus.ts:42-52`, `ToolVersionNotice.tsx`).
- Reading the installed version without blocking: resolve the binary's real path, take `dirname(dirname(real))` as the tool dir, list `Lib/site-packages` and `lib/python*/site-packages`, match `^mempalace-(\d+\.\d+\.\d+[0-9A-Za-z.+-]*)\.dist-info$`. Only if that fails, run `mempalace --version` via `execFile` with a 5000 ms timeout, cached once per binary per launch (it starts Python and took 1.1 to 3.0 s).

### 3.3 Environment and scoping

One shared palace for the whole office at `<harnessHome>/palace`. Each agent gets its own **wing**, named by its agent id.

Env merged into every agent spawn when active (`env()`, 254-266; merged at `src/core/spawnAgent.ts:472`):

| Variable | Value |
|---|---|
| `MEMPALACE_PALACE_PATH` | `<home>/palace` |
| `MEMPALACE_EMBEDDING_MODEL` | `minilm` or `embeddinggemma` |
| `MEMPALACE_EMBEDDING_DEVICE` | `cpu`, only on macOS and only when the user has not exported the variable themselves |

The palace path is also added to the agent's extra writable dirs for sandboxed engines (`spawnAgent.ts:460`).

**Bug workaround, device pin** (`memory.ts:108-138`): MemPalace's device `auto` picks CoreML on Apple Silicon. CoreML runs the quantized embeddinggemma ONNX graph partially (330 of 1647 nodes) with fp16 partitions that overflow, so every vector is NaN and Chroma rejects every upsert ("Embeddings must not contain NaN or Infinity values"). Pinning `cpu` on all of macOS costs minilm nothing because chromadb's minilm path already removes the CoreML provider. A user-set `MEMPALACE_EMBEDDING_DEVICE` always wins. Covered by `test/mempalace-device.test.cjs`.

Shims written into `<hive>/bin/runtime/` (a dir that is last on every agent's PATH), at agent setup when semantic memory is on (`hive.ts:1593-1594`):

- `mempalace` (or `mempalace.cmd`): `exec "<resolved bin>" "$@"`. Needed because a packaged app's PATH lacks `~/.local/bin` and agents got "command not found" (`hive.ts:1107-1131`).
- `md-memory`, `md-memory-gate.py`, `md-memory.cmd` (Windows), and `md-memory.lock`: the gated wrapper, see 3.6. A new name is needed because this dir is last on PATH, so a user's own `mempalace` earlier on PATH would bypass a shim of the same name.

### 3.4 Lifecycle, degradation and re-arm

- `start()` (298-309): returns unless active, and only once (`initStarted`). Runs one `reapPalace()` sweep and then starts the mine loop.
- `mempalace init` is deliberately never run: it ends in an interactive "Mine now? [Y/n]" prompt that `--yes` does not cover, so a spawned child would hang. The first `mempalace mine` creates the palace and lazily downloads the embedding model.
- **Degradation to no-op**: when the CLI is missing, the setting is off, or there is no home, `active()` is false, so `env()` returns `{}`, `start()` and `mineNow()` return immediately, search and wake-up resolve `{ok:false, output:'', error:'semantic memory not active'}`, the prompt omits the semantic memory line, and the shims are not written. Markdown memory keeps working.
- **Re-arm** (`refresh()`, 333-339): called by the `hive:memoryStatus` poll and at boot. If nothing was found before, the bin cache is reset and resolution runs again; then `start()` (idempotent). This fixes: user installs mempalace after boot, `available` flips true but the mine loop never ran, the palace never appeared, and the status pill read "On - getting ready..." until restart. Covered by `test/memory-rearm.test.cjs` (four cases: poll before install arms nothing; poll after install arms the loop; repeated polls never start a second loop; setting off stays off).
- `stop()`: sets `mineStopped` and clears the timer. There is no way to restart a stopped manager; `initStarted` stays true.

### 3.5 Mining (indexing)

Constants (`memory.ts:96-107`):

| Constant | Value | Meaning |
|---|---|---|
| `MINE_INTERVAL_MS` | 600 000 | Base gap between passes (raised from 3 min to reduce how often MemPalace's quarantine gate runs) |
| `MINE_BACKOFF_MAX_MS` | 1 800 000 | Ceiling for the quarantine backoff |
| `MINE_TIMEOUT_MS` | 600 000 | Hard cap per mine, counted after the lock wait |
| `MINE_LOCK_WAIT_MS` | 300 000 | How long a mine waits for the machine-wide lock |

Loop (`startMineLoop`, 343-358): self-scheduling `setTimeout`, first tick at 0 ms, timer `unref`'d. The timer handle is set synchronously so `refresh()` can report the loop as running immediately.

One pass (`mineNow`, 366-409):

1. Return if inactive or a pass is in flight (`mining` flag). The palace allows a single writer; concurrent mines fail with "held by another writer".
2. `rebuildOnce()` (once per app run, see 3.8).
3. For each entry of `<hive>/agents`:
   1. `syncCodex(id, agentDir)`: write or remove `codex-memory.md` (see 3.9).
   2. `memoryFilesOf(agentDir)` (`palaceScope.ts:58-70`): top-level regular files (via `lstat`, so links and folders are excluded) whose name matches
      `^(?:memory|memory-archive|memory-archive-(?:laptop|cloud)|memory-archive-raw[^/\\]*|handoff|codex-memory)\.md$`.
   3. Stamp = `name:size:mtimeMs` joined with `|`. If equal to the last mined stamp, skip (no model load).
   4. `syncMineStage(agentDir, <hive>/.palace-stage/<id>, files)`: copy new or changed files into the stage folder, remove staged files that are no longer memory files. A copy is current if size matches and mtime differs by less than 1 ms; each copy is given the source's mtime (`utimesSync`), because the miner skips a file whose mtime it already filed. A stage path that is a symlink or file is unlinked and replaced by a real folder. Throws on copy failure so a half-filled folder is not mined; the agent's stamp is cleared so the next pass retries.
   5. If nothing staged, skip.
   6. `ensureMineIgnore(agentDir)`: append missing `AGENT_IGNORE_LINES` to the agent's `.gitignore`. Since 0.5.6 this is for the hive's git history only; the miner no longer reads the agent dir.
   7. `mineAgent(stageDir, id)`: spawn `mempalace mine <stageDir> --wing <id> --agent <id>` under the gate with `waitSeconds = 300`, `limitSeconds = 0` (no limit), `busyExit = 75`. stdin and stdout ignored, stderr captured. Kill (`SIGTERM` then `ensureKilled`) after `MINE_TIMEOUT_MS + mineLockWaitMs`. Exit code 75: lock stayed busy, stamp cleared, retried later. Any other non-zero: logged with the last 300 chars of stderr, stamp cleared.
4. `pruneMineStage(stageRoot, ids)`: remove stage folders of agents whose own folder is gone.
5. `reapPalace()` then compute the next delay.

`AGENT_IGNORE_LINES` (`src/shared/hiveRepo.ts:160-172`): `sleep-screen.ansi`, `sleep-screen.json`, `settings.json`, `cursor.json`, `inbox/`, `outbox/`, `.codex/`, `.broker`, `.cloud`.

Why a staging folder (`palaceScope.ts:1-24`): before 0.5.6 the miner was pointed at the whole agent dir. One real store reached 3.2 GB, 385 956 chunks from 28 324 files, of which memory files were 2 percent (session logs of other engines, code checkouts, a Python environment). `mempalace mine` takes a folder and has no option to name files. An allow-list `.gitignore` in the agent dir would also drop every other agent file from the hive's git history. Copies rather than links because the miner skips symlinks and a hard link would let a write to the staged name change the agent's notes. `.palace-stage` is on `HIVE_IGNORE_LINES`.

Search output is unchanged by staging because MemPalace prints the wing and file name, never the folder.

### 3.6 The machine-wide gate (`src/main/memoryGate.ts`)

Problem: every `mempalace search` and `mempalace mine` is a new Python process that loads the store and the embedding model, 270 MB to 1.5 GB each. A burst of agents could start several at once and fill an 8 GB Mac.

Solution: a stdlib-only Python script (`MEMORY_GATE_SCRIPT`, lines 39-193) run by MemPalace's own interpreter with `-I -S` (nothing imported from the agent's folder or environment). It:

1. Computes the lock path: `<MEMPALACE_PALACE_PATH stripped of trailing slashes>.lock` if the env var is set, else the fallback path given as argv[1]. The lock sits beside the palace, not inside, because the palace is renamed aside once (3.8) and a lock inside would move with it.
2. Opens it `O_RDWR|O_CREAT`, falling back to `O_RDONLY` (a sandboxed agent can read the app-made lock file but not create one).
3. Takes a non-blocking exclusive kernel lock: `fcntl.flock(LOCK_EX|LOCK_NB)`, or `msvcrt.locking(LK_NBLCK, 1)` on Windows. Polls every 0.2 s until `MD_MEMORY_WAIT_SECONDS` (default 60).
4. On timeout: prints `MemPalace is busy with another search. Carry on without it, or try again in a minute.` to stdout and exits with `MD_MEMORY_BUSY_EXIT` (default 0, so an agent's command "succeeds").
5. If the lock is held, or locking is not supported at all (`try_lock` returns `None`), runs the real `mempalace` with the given args, passing stdio through. Polls the child every 0.25 s. After `MD_MEMORY_LIMIT_SECONDS` (default 180; 0 means no limit) it terminates the child (terminate, 3 s, kill), writes a line to stderr, and exits 124.
6. Forwards SIGTERM, SIGINT, SIGHUP to the child; exits `128 + signum`. A child killed by a signal maps to `128 - code`.
7. The kernel drops the lock when the gate process ends for any reason, so it never goes stale.

Exit codes: 2 (bad argv), 127 (could not start mempalace), 124 (limit), 75 (`MEMORY_GATE_BUSY_EXIT`, used only by the app's mines).

Finding the interpreter (`gatePython`, 247-275): POSIX reads the first 2048 bytes of the `mempalace` script and parses the shebang (plain absolute path; `/usr/bin/env python3`; or the `/bin/sh` launcher with `'''exec' "<python>" "$0" "$@"` that pip and uv write for long paths), else `python3` or `python` beside the real file. Windows tries `python.exe` in the bin's dir, its realpath dir, `%UV_TOOL_DIR%\mempalace\Scripts`, `%APPDATA%\uv\data\tools\mempalace\Scripts`, `%APPDATA%\uv\tools\mempalace\Scripts`, and one dir up. If no Python is found the wrapper runs `mempalace` directly, ungated.

How it is invoked:

- **Agents** run `md-memory <args>`: a `#!/bin/sh` file that execs `<python> -I -S <dir>/md-memory-gate.py <dir>/md-memory.lock <mempalace bin> "$@"` (`memoryGateFiles`, 313-341). Windows also gets `md-memory.cmd`; the `sh` variant uses forward slashes for Git Bash. Files are rewritten only when content changes.
- **The app** (`gatedSpawn`, `memory.ts:283-290`) passes the script inline: `<python> -I -S -c <script> <lock> <bin> <args>` with `MD_MEMORY_*` env from `gateEnv`. Search and wake-up use the defaults (60 s wait, 180 s limit, busy exit 0, so a busy lock returns the busy line as output with `ok: true`). Mines use 300 s wait, no limit, exit 75.

`ensureLockFile` (203-207) creates `<palace>.lock` from the app before an agent starts, because a sandboxed agent may write the store folder but not its parent.

### 3.7 Recall (`runCli`, `search`, `wakeUp`; `memory.ts:545-599`)

- `search(query, {wing?, results?})`: `mempalace search <query> --results <N> [--wing <id>]`, default N = 8 (raised from 5 in 0.5.2 because notes sat behind code hits on stores that held mined source).
- `wakeUp(wing?)`: `mempalace wake-up [--wing <id>]`, a session-start digest of about 600 to 900 tokens.
- Both are async spawns with a 120 s timer, returning `{ok, output, error?}` where `output` is the CLI's raw stdout text. No parsing. Previously `spawnSync` with a 120 s timeout blocked the Electron main process for up to two minutes on a cold model load.

The renderer's `MemoryPanel.tsx` uses `memoryStatus`, `updateConfig({embeddingModel})`, `updateConfig({semanticMemory})` and `searchMemory(query)` (lines 42-60) and shows the raw text.

### 3.8 One-time rebuild (`rebuildPalaceOnce`, `palaceScope.ts:199-233`)

Purpose: move the pre-0.5.6 store (which indexed whole agent folders) aside so the miner fills a new one from memory files only.

- Marker file: `<palace>.rebuilt-056` (`PALACE_REBUILT_SUFFIX`). Aside name: `<palace>.pre-056` (`PALACE_ASIDE_SUFFIX`). Both sit beside the store, outside the hive, so each home gets its own rebuild.
- States: `done` (marker exists), `aside-exists` (aside name taken; nothing renamed), `no-store` (no palace yet), `renamed`, `failed` (rename threw; no marker; retried next launch).
- The marker is written in every case except `failed`. Its text names the store, what happened, and says "Keep this file. Without it the app sets the store aside again at its next start."
- On `renamed`, all mined stamps are cleared so every agent is mined again.
- The app never deletes the aside folder; release notes tell the user they can.
- Called at the head of a mine pass with `mining` set, once per app run. For the seconds between the rename and the first mine, `mempalace search` reports no palace.

### 3.9 Quarantine reaping and backoff (`src/main/palaceReap.ts`, `memory.ts:438-464`)

**Bug workaround for upstream MemPalace** (versions read: 3.3.5 through 3.7.1). MemPalace recovers from a suspect ChromaDB HNSW segment by renaming the segment directory to `<uuid>.drift-<stamp>` or `<uuid>.corrupt-<stamp>` and letting Chroma rebuild, and never deletes the copy. On a small palace the drawers segment is one 100-vector batch (167 600 bytes at 384 dims) that never reaches Chroma's sync threshold of 1000, so `index_metadata.pickle` is never written, the health gate fails and quarantines again, byte-identical, every few minutes. One user passed 100 GB in 8 hours.

Containment:

- Pattern (anchored): `\.(?:drift|corrupt)-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$`. The stamp is parsed as local time (it comes from Python `datetime.now()` on the same machine). Directory mtime is not used because a rename does not change it.
- `quarantineDirsToReap(entries, now, {keep = 2, minAgeMs = 600_000})`: sort newest first (ties by name), keep the newest 2 for diagnosis, delete the rest that are at least 10 minutes old.
- `reapPalace()` runs at boot (before the first mine, which also seeds `lastQuarantineTs` so a backlog is not read as "just quarantined") and after every mine pass. It returns whether a newer quarantine stamp appeared since the last look.
- `nextMineDelayMs(current, base, max, quarantined)`: a clean pass returns to `base` (10 min); a pass that saw a fresh quarantine doubles the delay up to `max` (30 min).

Covered by `test/palace-reap.test.cjs`.

### 3.10 Codex memory copy (`src/main/codexMemory.ts`, `src/shared/codexMemory.ts`)

Opt-in per agent (`config.agentCodexMemoryOn`), only for agents whose registry `provider` is `codex`. Off by default because a Codex memory can hold personal or customer details that `memory.md`'s rules keep out.

- Source: `<agentDir>/.codex/memories_1.sqlite` (Codex CLI 0.164), table `stage1_outputs`, column `raw_memory` with the session date (`source_updated_at`). The database and its WAL are copied into a private temp folder and read there; the original is never opened (it is in WAL mode and cannot be opened read-only when the agent is not running).
- Output: `<agentDir>/codex-memory.md`, rewritten every mine pass, passed through `redactSecrets`:

```
# Codex memories of <agentId>

Copied by Munder Difflin from this agent's Codex built in memory (the raw_memory of each session in .codex/memories_1.sqlite).
Written again on every mine pass, so an edit here is lost. Turned on per agent in Settings, Memory and Knowledge.

## <YYYY-MM-DD | Undated>, session <threadId | unknown>

<text>
```

- Limits: newest 200 rows (`CODEX_MEMORY_MAX_ROWS`), 4000 chars per memory (`CODEX_MEMORY_MAX_CHARS`, with a `(cut at 4000 characters)` suffix), 256 KiB whole file (`CODEX_MEMORY_MAX_FILE_CHARS`).
- When off, any leftover copy is removed. A read failure leaves the last copy in place and never stops the pass.

The exact SQL was not read (**unverified**).

---

## 4. Knowledge graph

Despite the name, this is a flat document store with keyword search. There are no entities, no edges and no embeddings. It is off by default (`knowledgeGraph.enabled`).

### 4.1 Storage format (`src/main/kg-core.cjs`)

Pure CommonJS using only `node:fs`, `node:path`, `node:crypto`, and `child_process.spawnSync` for `pdftotext`. It must load both in Electron main and under plain `node` from an agent's shell, which is why it avoids better-sqlite3.

Root: `config.knowledgeGraph.rootPath` if set, else `<userData>/knowledge` (`knowledge.ts:59-63`). Directories are created mode `0o700`, files `0o600`.

```
<KG_ROOT>/
  index.jsonl              one JSON line per chunk
  docs/<docId>/
    meta.json              pretty-printed metadata
    original.<ext>         verbatim copy of the source file (if ingested from a path)
    text.md                full extracted text
```

Index line:

```json
{"docId":"<id>","title":"...","source":"...","modality":"text","chunkIdx":0,"text":"<chunk>"}
```

`meta.json`:

```ts
{ id, title, source, modality: 'text'|'code'|'sheet'|'image'|'pdf',
  mime: string|null, origExt: string, bytes: number, tags: string[],
  caption: string|null, chunkCount: number, addedAt: string /* ISO */,
  extractor: 'inline@1'|'image-meta@1'|'pdftotext@1'|'pdf-pending@1'|'text-utf8@1'|'empty@1',
  truncated: boolean }
```

Constants:

| Constant | Value | Line |
|---|---|---|
| `DEFAULT_CHUNK_SIZE` | 1200 chars | 27 |
| `DEFAULT_CHUNK_OVERLAP` | 150 chars | 28 |
| `MAX_INDEX_BYTES` | 5 MiB of text indexed per doc (compared against string length, not bytes) | 29 |
| `DEFAULT_SEARCH_LIMIT` | 8, clamped to 1..100 | 30, 76-80 |
| `SNIPPET_RADIUS` | 160 chars each side | 31 |
| `MAX_INGEST_BYTES` | 50 MiB | 73 |
| `SAFE_DOC_ID` | `^[A-Za-z0-9_-]{1,128}$` | 69 |

Generated ids are 16 hex chars (`crypto.randomBytes(8)`).

Modality by extension (42-47, 83-91): image (`png jpg jpeg gif webp svg bmp tif tiff heic`), pdf, sheet (`csv tsv`), code (`ts tsx js jsx mjs cjs py go rs java rb c h cc cpp hpp cs php swift kt scala sh bash zsh sql`), text (`md markdown mdx txt text rst json jsonl yaml yml toml ini log html htm css xml env`); unknown extensions are treated as text.

### 4.2 Operations

- **`ingest(kgRoot, input)`** (237-298). Input `{ srcPath?, text?/inlineText?, title?, tags?, caption?, modality?, source?, id? }`. Checks first: source must be a regular file (a missing path or folder used to go in as an empty document; a named pipe hung the process) and at most 50 MB; a caller id must match `SAFE_DOC_ID`. Copies the original, extracts text, writes `text.md`, chunks, appends index lines, writes `meta.json`. Returns `{ docId, chunkCount, meta }`. If there are no chunks (image with no metadata, empty file) the title is indexed as the single chunk.
- **Extraction** (187-219): inline text verbatim; images are metadata only (title, caption, tags, source; no OCR); PDF via `pdftotext -q <file> -` if on PATH (20 s timeout, 32 MiB buffer), else metadata with extractor `pdf-pending@1`; everything else read as UTF-8.
- **Chunking** (117-138): if text is at most `size`, one chunk. Otherwise take `size` chars, break at the last `\n\n`, `\n` or space if that is beyond 60 percent of the window, advance by `end - overlap` (at least 1).
- **`search(kgRoot, query, {limit})`** (301-328). Reads the whole `index.jsonl` synchronously and scores each line. Tokenizer: lowercase `[a-z0-9]+`, drop 1-char tokens and a small English stop list (35-40). Score per chunk (`scoreChunk`, 145-163): for each query term, `1 + ln(1 + tf)` if present in the chunk, `+2` if the term is a substring of the title; `+0.5` per distinct matched term; `+5` if the raw query (3 or more chars) appears verbatim; 0 if no term matched in the text. Sorted by score desc, then docId, then chunkIdx. Returns `{ docId, title, source, modality, chunkIdx, score (3 decimals), snippet }`.
- **`list`**: every `meta.json`, newest `addedAt` first.
- **`getDoc`**: `{ meta, text }` or `null`.
- **`removeDoc`**: validates the id, `lstat`s the folder (a symlink under `docs/` is not followed), removes it, rewrites `index.jsonl` without that doc's lines (non-atomic `writeFileSync`).
- **`stats`**: `{ docCount, chunkCount, byModality }`.

Security fix recorded in comments (65-68): an unchecked id like `../../x` let `remove` delete a folder outside the store and `get` read one.

### 4.3 In-app facade (`src/main/knowledge.ts`)

`KnowledgeManager` mirrors `MemoryManager`: `active()`, `root()`, `env()`, `status()`, `ingestFile`, `ingestText`, `search`, `list`, `get`, `remove`. `status()` returns `{ enabled, root, docCount, chunkCount, byModality }`. `kg:ingestFiles` takes `{ paths: string[], tags?: string[] }` and returns `{ results: [{ ok, srcPath, docId?, chunkCount?, error? }] }` (`index.ts:5731-5744`). `kg:addFiles` opens a file dialog (**body not read, unverified**).

Note that `search`, `list`, `get`, `remove` and the ingest methods do not check `active()`; only `env()` and `status()` do.

### 4.4 How agents call it (`resources/kg.cjs`)

Env injected into each agent when the feature is on (`knowledge.ts:77-80`): `KG_ROOT`, `KG_CLI` (absolute path to the bundled `kg.cjs`), `KG_CORE` (absolute path to `kg-core.cjs`). The prompt bakes in the absolute CLI path rather than `$KG_CLI`, because `$VAR` expands to nothing under cmd.exe (`hive.ts:1554-1556, 2613, 2639`).

Commands, run as `node "<KG_CLI>" ...` (the hive supplies a `node` shim that runs Electron as Node):

| Command | Output |
|---|---|
| `search "<query>" [--limit N] [--json]` | Numbered list: `N. <title>  [<modality>]  (id: <docId>)`, `source: ...`, snippet; footer "Use `kg get <id>` for the full document." Or JSON array. No match: `No knowledge matched "<query>".` |
| `list [--json]` | `• <title>  [<modality>]  (id: <id>)  #tag #tag` |
| `get <docId> [--json]` | `# <title>  [<modality>]`, `source: ...`, blank, full text |
| `stats [--json]` | `Knowledge base: N document(s), M chunk(s).` |
| anything else | usage text; exit 1 if a command was given, 0 if none |

Degradation: with `KG_ROOT` unset it writes `kg: Knowledge Graph is not configured (KG_ROOT unset). It is off or unavailable.` to stderr and exits 0. A missing doc id also exits 0. The core module is located by trying `KG_CORE`, then `kg-core.cjs` beside the CLI, then `../src/main/`, `../main/`, `./main/` (`kg.cjs:22-34`). The CLI is read-only; agents cannot ingest.

Covered by `test/kg-core.test.cjs` (tokenize, modality, chunking, scoring, ingest/search/list/get/remove, CLI text and JSON output, CLI with `KG_ROOT` unset).

---

## 5. Retention

Files: `src/shared/retention.ts` (pure decisions), `src/main/retention.ts` (filesystem). Stated as the only place in the app that deletes user data.

### 5.1 Schedule

`startRetention(getRoots)` (`main/retention.ts:586-609`): first pass after `RETENTION_FIRST_DELAY_MS = 90_000`, then every `RETENTION_INTERVAL_MS = 3_600_000`. A pass still running blocks the next. The 90 s delay lets the lifetime-cost fold reach end of file before the ledger is trimmed underneath it (see doc 07).

### 5.2 Policy table (`shared/retention.ts:66-135`)

Bounds are counts or bytes, never age. Age appears only as `minAgeMs = 60_000`, a safety floor against racing a writer.

| id | Store | Kind | Max | Extras |
|---|---|---|---|---|
| `costLedger` | `<hive>/cost-ledger.jsonl` | bytes | 4 MiB | carry lines preserve lifetime spend |
| `hiveLog` | `<hive>/log.jsonl` | bytes | 4 MiB | mtime restored after trim |
| `rosterBackups` | `<home>/roster-backups/` | count | 50 | plus newest per day for 30 days; min age 60 s |
| `messageArchive` | `agents/<id>/inbox/.done/`, `agents/<id>/outbox/.sent/` | count | 500 per folder | min age 60 s |
| `spawnRequests` | `<hive>/spawn-requests/{.done,.failed}` and `agents/<id>/spawn-requests/{.done,.failed}` | count | 200 | min age 60 s |
| `tasksArchive` | `<hive>/tasks-archive.json` | count | 1000 cards | |
| `boardArchive` | `<hive>/board-archive.md` | bytes | 2 MiB | cut at a `## Archived ` heading |
| `memoryBackups` | `<hive>/backups/<stamp>/` | count | 50 stamp folders | min age 60 s |
| `commandHistory` | SQLite table (doc 07) | count | 5000 | enforced in `db.ts`, not by this sweep |

Memory-specific: the memory job's backup folders match `^\d{8}T\d{6}Z$` (`MEMORY_BACKUP_STAMP`, `main/retention.ts:74`) and the newest 50 are kept. Nothing in retention touches `memory.md`, the archives, or the palace. The raw archive grows without bound.

### 5.3 Safety gates (`main/retention.ts:10-30`)

1. **Root**: the sweep refuses to run unless the hive root's basename is `hive`, it lies inside the harness home, and both are real directories (`verifyRoots`, 490-500). Every path is built from the roots.
2. **Shape**: each entry must match an anchored pattern copied from the writer: `ROSTER_BACKUP`, `MESSAGE_FILE = ^(?:bad-)?[A-Za-z0-9][A-Za-z0-9_-]*\.json$`, `SPAWN_FILE`, `MEMORY_BACKUP_STAMP`, `AGENT_DIR = ^[A-Za-z0-9][A-Za-z0-9_-]*$` (67-76).
3. **Link**: everything is `lstat`'d; symlinks are never followed or deleted.
4. **Floor**: `planReap` refuses a total wipe; `planTrim` always keeps at least one line.

### 5.4 Algorithms

- `planReap(files, policy, now)` (`shared/retention.ts:234-265`): sort newest mtime first (ties by name desc); keep the newest `max`; keep anything younger than `minAgeMs`; keep the newest file of each of the next `keepDailyDays` distinct local calendar days; drop the rest. If nothing would be kept, keep everything.
- `planTrim(lines, policy)` (169-190): keep the newest lines that fit `max` bytes; a single line larger than the budget is still kept.
- `trimLedger` (`main/retention.ts:330-392`): streamed. Scan the last `2 * max` bytes for line lengths, plan the cut, optionally fold the dropped region into carry lines (cost ledger only), write `<path>.retention-tmp` with head plus kept range, top up anything appended during the trim (abort if the file shrank or more than `MAX_CATCHUP_BYTES = 16 MiB` was appended), rename, restore the original atime/mtime (the heartbeat reads `log.jsonl` mtime to decide whether the floor is quiet).
- Cost carry (`CostCarryFold`, `shared/retention.ts:342-410`): for each `(agent_id, session_id)` key in the dropped region, track committed peaks and the open peak (a decrease means an app restart). Keys that still have rows after the cut leave their last dropped line verbatim; one carry line per agent holds the sum of closed peaks under the reserved session id `retention_carry` with `model: 'retention_carry'`. See doc 07 for the ledger.
- `trimBoardArchive` (403-446): keeps the header block (first 8192 bytes are probed for the first `## Archived ` heading), cuts at the first entry heading inside the last `max` bytes, inserts the note `Older copies past this file size cap were removed by the retention sweep.`
- `capTasksArchive` (456-485): synchronous on purpose so it cannot interleave with the hourly hygiene sweep that writes the same file; keeps `tasks.slice(0, max)` (the writer keeps newest first).
- `reapRosterBackups(home)` (236-239) is also called by the roster writer on every write.

Outcome shape and user-visible copy: `RetentionOutcome { id, label, removed, freedBytes, refused? }`; `retentionLine` and `retentionSummary` (`shared/retention.ts:438-452`). Results go to the console only.

---

## 6. Hive repo compaction (`src/shared/hiveCompact.ts`)

Not memory compaction. It is a Node script (`HIVE_COMPACT_SCRIPT`) written to `<hive>/bin/hive-compact.cjs` (`hive.ts:1503-1504`) that the user runs with the app closed to reclaim git history. It matters to memory because 0.5.5 stopped tracking `memory.md` and the old backup folders, and their past revisions remain in the pack.

- `node <hive>/bin/hive-compact.cjs` reports only; `--yes` rewrites.
- Refuses if the app is running: it tries to connect to `<hive>/hooks.sock` and to `md-hive-<sha256(ROOT)[0:16]>/hooks.sock` under the OS temp dir and `/tmp` (1.5 s connect timeout).
- Finds every path that ever had a blob (`git rev-list --objects --all` piped to `cat-file --batch-check`), subtracts currently tracked paths (`git ls-files -z`), prints the top 15 by packed size.
- With `--yes`: `git filter-branch -f --index-filter 'git rm --cached -q --ignore-unmatch --pathspec-from-file=<list> --pathspec-file-nul' --prune-empty --tag-name-filter cat -- --all`, removes `.git/refs/original`, expires reflogs, then `git -c pack.windowMemory=128m -c pack.packSizeLimit=1g -c pack.threads=1 gc --prune=now`. The bounds exist because an unbounded repack of a large hive took 22 GB of RAM.
- Git is run with a sanitized environment: all `GIT_*` vars stripped, a private copy of `.git/config` holding only allow-listed keys (`GIT_CONFIG_ALLOW` from `src/shared/gitConfigAllow.ts`), hooks disabled, protocols disabled, objects and refs linked into a private folder at `<hive>/../.md-git-private` (or `MD_GIT_PRIVATE_ROOT`). The reason: an agent can write the hive's `.git/config`.
- Only history of paths the hive no longer tracks is dropped. Working tree files are untouched.

---

## 7. Markdown outline (`src/shared/markdownOutline.ts`)

A pure helper used by the IDE's markdown review view (the consumer is outside this scope). It is not part of the memory pipeline; memory parsing uses its own `^##\s` regex.

```ts
interface OutlineEntry { level: number /* 1-6 */; text: string; line: number /* 1-based */; index: number; id: string /* GitHub-style slug, deduped with -N */ }
interface MarkdownReview { words: number; headings: number; codeBlocks: number; tasksDone: number; tasksTotal: number; readingMinutes: number }
```

- `markdownOutline(source)`: skips YAML front matter only when `---` is on line 1; skips fenced code (`` ``` `` or `~~~`, 3 or more, up to 3 leading spaces); counts ATX headings (including inside blockquotes, closing hashes stripped) and setext headings (the heading line is the text line, not the underline; lines that are list items, quotes, headings, rules or table rows cannot be setext text).
- `markdownReview(source)`: reading time at 220 words per minute, rounded, minimum 1 for any words; task items matched by `^ {0,8}[-*+][ \t]+\[([ xX])\][ \t]`.

---

## 8. Memory graph UI data shape

Files: `src/renderer/src/components/MemoryGraphPanel.tsx`, `memoryGraph/buildGraph.ts`, `extractTopics.ts`, `forceLayout.ts`. All client-side; no dedicated IPC.

### 8.1 Inputs

| Input | Source | Cadence |
|---|---|---|
| Agents | renderer store `s.agents` | reactive |
| Message log | `window.cth.hiveLog(200)`; only entries with `kind === 'message'` are used | every 5000 ms (`MemoryGraphPanel.tsx:40-44`) |
| Memory text | `window.cth.hiveMemory(id)` per agent, cached by id | on hover, and for all agents when the topic layer is on (lines 51, 61) |

### 8.2 Model (`buildGraph.ts`)

```ts
type GraphNode =
  | { kind: 'agent';  id: string; label: string; accent: AccentColorName; status: StatusKind; isGod: boolean; degree: number }
  | { kind: 'topic';  id: string /* "topic:<normalised>" */; label: string; weight: number /* agents sharing it */ }
  | { kind: 'task';   id: string /* "task:<ledger id>" */; taskId: string; label: string; status: string; weight: number }
  | { kind: 'pseudo'; id: 'broadcast' | 'human'; label: string };

interface GraphEdge {
  id: string;                               // "message:<a>\0<b>" or "topic:<agentId>\0<topicId>"
  kind: 'message' | 'topic' | 'task' | 'mention';
  source: string; target: string;
  weight: number;                           // message: count on the pair; others: 1
  dir?: 'fwd' | 'bwd' | 'both';             // message only
  lastAct?: MessageAct; lastSubject?: string;
}

interface GraphData { nodes: GraphNode[]; edges: GraphEdge[]; topicShown: number; topicTotal: number; taskShown?: number; taskTotal?: number }
```

Rules (`buildGraph`, 119-217):

- Every roster agent becomes a node, even with degree 0.
- `from`/`to` resolve to an agent id, or to the pseudo nodes `broadcast` and `human`; unknown ids are skipped silently. Self-loops are dropped.
- Message edges are aggregated per **unordered** pair, keyed by the sorted ids joined with `\0`. `fwd` counts messages from the lexically smaller id to the larger. The latest message (by `ts`, falling back to log index) supplies `lastAct` and `lastSubject`.
- `degree` counts messages touching an agent (pseudo nodes are not sized).
- Topic layer only when `showTopics` and `memories` are given; default cap 24.
- `task` nodes and `task`/`mention` edges are not produced by `buildGraph`; a caller adds them from `src/shared/memoryGraphModel.ts`, which was not read (**unverified**).

### 8.3 Topic extraction (`extractTopics.ts`)

1. Candidates per memory file: the tail of every `#{2,4}` heading and every `**bold**` span, with a leading `YYYY-MM-DD` and separator stripped.
2. Normalise: remove `` ` * _ ~ ``, remove parentheticals, strip trailing `#:.,;!?`, collapse whitespace, lowercase.
3. Usable if length is 3 to 40, not in the stop set (`update, updates, done, note, notes, next, open, todo, todos, fixed, resolved, wip, status, context, memory, summary, decision, decisions, plan, plans, task, tasks, phase 1, phase 2, phase, why, how, what, gap, gaps, needed, open / next, important, fact, facts`), not purely digits/dashes, and contains a letter.
4. Keep topics mentioned by at least 2 distinct agents. Sort by agent count desc, then label. Return the top `max` and the total before the cap.

```ts
interface Topic { id: string; label: string /* first-seen casing */; agentIds: string[]; weight: number }
interface TopicResult { topics: Topic[]; total: number }
```

### 8.4 Layout (`forceLayout.ts`)

Hand-rolled, deterministic. Inputs `LayoutNode { id, gravityBias? }`, `LayoutEdge { source, target, strength? }`, `LayoutOpts { width, height, pinned?, iterations = 320, padding = 28 }`; output `Map<id, {x, y}>`. Seeding is a phyllotaxis spiral (`GOLDEN_ANGLE = 2.399963229728653`) with radius `max(40, min(w, h)/2 - padding)`, so positions do not jump between refreshes. Dragged nodes are pinned. The force constants in the body were not read line by line (**unverified**).

Hover tooltip for an agent shows the first 3 lines of its memory truncated to 200 chars (`MemoryGraphPanel.tsx:527`).

### 8.5 `MEMORY_GRAPH_SPEC.md` versus code

The spec is a pre-implementation proposal ("No component code is written yet"). Differences found:

| Spec | Code |
|---|---|
| One edge per ordered `(from, to)` pair; reciprocal pairs merged at render | One edge per unordered pair with `dir: 'fwd' | 'bwd' | 'both'` |
| `GraphEdge` has no `id`, kinds `message` and `topic` only | `id` field; kinds also `task` and `mention`; a `TaskNode` kind exists (added 0.4.10) |
| Topic candidates from `##` / `###` headings | Regex is `#{2,4}` |
| Unknown ids "logged to console once" | Skipped silently |
| Layout "~50 lines" | 144-line file, 320 iterations default |
| No new main-process code | True for the graph itself |
| Status "awaiting god sign-off" | Stale; the feature shipped |

The 5 s poll, the 200-entry log window, the 24-topic cap with a "showing N of M" count, pseudo nodes, default-off topics and deterministic seeding all match.

---

## 9. Tests in scope

| Test | What it pins |
|---|---|
| `test/kg-core.test.cjs` | Tokenizer, modality, chunking, scoring, store operations, agent CLI text/JSON output, CLI with `KG_ROOT` unset |
| `test/memory-rearm.test.cjs` | The four re-arm cases in 3.4 |
| `test/mempalace-device.test.cjs` | `mempalaceDevice(platform, envOverride)` branches |
| `test/palace-reap.test.cjs` | Quarantine pattern, keep/min-age rules, backoff |
| `test/mine-ignore-sync.test.cjs` | Titled "MINE_IGNORE_LINES is identical in hive.ts and memory.ts". The code now has one list in `shared/hiveRepo.ts`; whether this test still reflects the code was not checked by running it (**unverified**, tests were not run) |

Other tests referenced by comments but outside the listed scope: `test/v056-palace-memory-only.test.cjs`, `test/retention.test.cjs`.

---

## Problems and rebuild notes

1. **Semantic memory depends on an external Python CLI the app neither ships nor controls.** Detection is a PATH walk plus five hard-coded locations; version is a notice only; a different version may behave differently (3.10.0 froze on Windows). Each call starts a Python process that loads 270 MB to 1.5 GB. Rebuild: embed the vector index in the app (one long-lived worker process or an in-process library) with a pinned embedding model, so there is no install step, no per-call model load and no version drift.

2. **Three upstream-bug workarounds are load-bearing.** The CoreML NaN pin (3.3), the quarantine reaper and backoff (3.9), and never calling `mempalace init` because of an interactive prompt (3.4). Each is tied to observed behaviour of specific MemPalace/Chroma versions. A rebuild that keeps MemPalace must carry all three and re-verify them per version; one that replaces it can drop them.

3. **The concurrency gate is a workaround for process-per-query.** An inline Python script, shebang parsing to find the interpreter, kernel file locks, a 60 s wait that then returns a "busy" line with exit 0. If no Python is found the gate is silently skipped. An agent that gets the busy line simply works without memory. A single owning service with a queue removes all of it.

4. **Search results are opaque text.** `search` and `wakeUp` return the CLI's stdout. The app cannot rank, filter, cite, deduplicate, or show provenance, and a busy-lock response is indistinguishable from a result (`ok: true`). Rebuild: structured results `{ agentId, file, section, score, text }`.

5. **Indexing lag and staging copies.** A note is searchable up to 10 minutes after it is written (30 with backoff). Every memory file is duplicated under `.palace-stage`. Change detection is `(size, mtime)`. `stop()` cannot be undone without a restart, and `lastMined` is in memory, so every launch re-stages and re-mines every agent (MemPalace dedups, but the model still loads per agent).

6. **`memory.md` structure is enforced by emoji heading prefixes and prompt text.** Regions are found by `## 📏`, `## 📌`, `## 🗜`. Agents must sort their own rules under the Rules heading before anything moves (`MOVE_NEEDS_RULES_REGION`), so an agent that never does it has a file that grows without bound, with only a daily nag. "Oldest" means "top of file", which assumes agents only append. Rebuild: store memory as records (kind: rule, fact, note; created time; source) in a database, render markdown for the agent, and make "rule" an explicit field rather than a position in a file.

7. **The memory job runs synchronous file I/O on the Electron main thread**, including reading every raw archive part in full to dedup a batch (`putRawBatch` reads all parts; `archiveBatches` reads them again), and `countBatch` is a substring scan. Raw archives grow forever; cost grows with them. There is no retention for `memory-archive-raw*.md`.

8. **The move protocol is careful but not transactional.** Backup, append, read back, verify, index, swap is good defence, yet a crash between archive append and swap leaves text in both places (handled by sha dedup on retry only if the same batch is planned again; if the file changed, the batch boundaries change and the text is archived twice). The swap still has a read-then-rename race with an agent appending. Two different byte measures are used for the pinned region (2.3 step 8). Rebuild with a real store and transactions.

9. **Leftover names and dead references.** "Reflector", `reflect*` config keys, `changed-during-condense`, `BUDGET_BYTES` "mirrors the janitor's CONTEXT_BUDGET_BYTES" (no such constant exists), `ensureMineIgnore` duplicated in `memory.ts:60` and `hive.ts:364`, a test named for a constant that no longer exists. The interval is read once at start although settings are documented as "read each tick".

10. **Archive naming depends on module-level mutable state** (`setArchiveSide`) set at boot from the presence of `<home>/sync.git/HEAD`. Any code path that runs before it, or a test that forgets to reset it, writes to differently named files. Rebuild: pass the naming scheme explicitly.

11. **The "knowledge graph" is not a graph.** It is a JSONL keyword index read in full on every search, scored with an ad hoc TF formula, English-only tokenizer (`[a-z0-9]+` drops all non-Latin text, so Arabic or CJK documents are unsearchable), no OCR, PDF only if `pdftotext` happens to be installed, `MAX_INDEX_BYTES` compared against characters. `removeDoc` and `ingest` rewrite or append `index.jsonl` without locking, and agents read it concurrently from other processes. `KnowledgeManager` methods other than `env()`/`status()` ignore the feature flag. Rebuild: either name it a document store and back it with SQLite FTS5 (or the same vector index as memory), or build real entity/relation extraction if a graph is wanted.

12. **Two unrelated retrieval systems, plus raw files.** An agent is told to read `handoff.md`, the Rules region, `memory-index.md`, other agents' `memory.md`, run `md-memory search`, and run `kg search`. There is no single query surface and no shared ranking. Rebuild: one retrieval API over notes, archives, handoffs and documents, with scope filters (agent, kind, time).

13. **Privacy and access.** Every agent can read every other agent's `memory.md` and search the whole palace; there is no per-agent or per-project scoping beyond the optional `--wing`. Secret redaction is applied only to the Codex memory copy, not to `memory.md` before mining. The Codex copy reads another tool's private SQLite by copying the database and WAL to the OS temp folder.

14. **Memory graph topics are heuristic and expensive.** Topic extraction fetches every agent's full `memory.md` over IPC and regex-scans headings and bold spans; the message layer sees only the last 200 log entries, so the graph forgets older collaboration. The spec file is stale relative to the code. Rebuild from stored relations (messages, shared tasks, cited notes) queried from a database rather than re-derived in the renderer every 5 s.

15. **Retention deletes with good gates but reports only to the console.** Users are not told what was trimmed. The hard-coded path convention (`basename(hive) === 'hive'`) is a correctness dependency. With a database most of these stores become tables with simple `DELETE ... ORDER BY ... LIMIT` retention and the streaming trim code, carry lines and mtime restoration are unnecessary.

16. **Hive git history as a liability.** `hive-compact.cjs` exists because the hive repo once versioned transcripts, SQLite logs and memory files (7.5 GB to 200 GB reported). It requires the user to run `filter-branch` by hand with the app closed. Rebuild: do not put a git repo around a folder that tools write large binary state into; version only the small files that benefit from history, explicitly.
