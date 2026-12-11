# 07 - Usage, cost and observability

Scope: how the app measures tokens and dollars per agent, reads subscription limits, enforces caps, trips the circuit breaker, gates agents by operator control, stores durable state (JSONL ledgers and SQLite), serves the History tab, reports integration activity, sends product analytics, draws the context gauge, and redacts secrets.

All paths are relative to the repo root. `file:line` references are to the tree at app version 0.6.0 (`package.json:3`). Anything not confirmed by reading code is marked "unverified".

Vocabulary used below:

- **Agent**: one CLI process in a node-pty, identified by an agent id from the hive registry (`<hive>/registry.json`).
- **Hive root** (`<hive>`): the on-disk coordination folder (`hive.root()`).
- **userData**: `officePaths().userData()`; in the Electron app `app.getPath('userData')`.
- **Beat**: a `setInterval` tick in the Electron main process.
- **Work tokens**: `input + output + cacheCreation` (cache reads excluded), `src/main/tokenUsage.ts:39-42`.

---

## 0. Map of the subsystem

| Concern | Module | Process |
| --- | --- | --- |
| Claude transcript parsing (offline usage, context size) | `src/main/transcript.ts` | main |
| Loopback OTLP collector, usage provider, tool span ring | `src/main/telemetry.ts` | main |
| Usage provider interface, ledger duplicate gate | `src/main/usage.ts` | main |
| Codex rollout usage reader + scheduler | `src/main/codexUsage.ts` | main |
| Antigravity (agy) usage reader + scheduler | `src/main/agyUsage.ts` | main |
| Per-agent tokens by quarter hour | `src/main/tokenUsage.ts` | main |
| Fallback price table | `src/main/pricing.ts` | main |
| Realtime voice pricing | `src/shared/realtimePricing.ts` | shared |
| Subscription limits store + CLI askers | `src/main/usageLimits.ts`, `src/shared/usageLimits.ts` | main / shared |
| Limits as text, `md-limits` script | `src/shared/limitsText.ts`, `src/shared/mdLimitsScript.ts` | shared |
| Token limits per period, agent cap constant | `src/shared/tokenLimits.ts`, `src/shared/tokenCaps.ts` | shared |
| Circuit breaker policy | `src/main/breaker.ts` | main |
| Operator control registry | `src/main/control.ts` | main |
| Lifetime cost fold | `src/main/costLifetime.ts` | main |
| SQLite store | `src/main/db.ts` | main |
| History tab backend | `src/main/historyService.ts`, `historyNormalize.ts`, `historyTail.ts`, `src/shared/history.ts` | main |
| Generic tail reader | `src/main/tailLines.ts` | main |
| Integration activity | `src/main/integrationActivity.ts`, `src/shared/integrationActivity.ts` | main |
| Product analytics | `src/main/analytics.ts` | main |
| Compaction bar / context window | `src/shared/contextBar.ts` | shared |
| Secret redaction, terminal report filter | `src/shared/redactSecrets.ts`, `src/shared/terminalReport.ts` | shared |

Wiring lives in `src/main/index.ts` (8,421 lines). The singletons are created at `index.ts:759-859`: `control`, `telemetry`, `engineUsage` (a `Map<string, AgentUsageSample>`), `usageProvider`, `ledgerGate`, `breaker`, `liveCount`, `tokenUsage`, `usageLimits`, `codexUsage`, `agyUsage`, then `hookServer`.

Two always-on timers drive most of this (`index.ts:8104-8109`):

- `writeFleetSnapshot` every **8,000 ms**: writes `<hive>/fleet.json` and triggers the incremental lifetime-cost fold.
- `runBreakerBeat(300_000)` every **30,000 ms**: pulls a usage sample per agent, appends the cost ledger, records token usage, evaluates token limits, ticks the breaker and enforces its actions.

Both are re-armed on power resume because `setInterval` freezes during system sleep (`index.ts:8099-8103`).

---

## 1. How tokens and cost are measured per engine

### 1.1 The single sample shape

Every source is normalised to one cumulative snapshot. Two declarations exist and differ slightly:

```ts
// src/main/telemetry.ts:43-56
export interface AgentUsageSample {
  agentId: string;
  sessionId: string;      // '' on the Claude transcript fallback
  ts: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  model: string;          // normalized, no "[1m]" suffix
  usd: number;
}

// src/main/usage.ts:39-53 (same fields, but nullable)
export interface AgentUsageSample {
  agentId: string;
  sessionId: string | null;
  ts: number;
  input: number; output: number; cacheRead: number; cacheCreation: number;
  model: string | null;
  usd: number;
}
```

A third copy is redeclared by hand in the renderer (`src/renderer/src/hooks/useTelemetry.ts:16-26`).

Invariants stated in `src/main/usage.ts:15-19`: samples are **cumulative** running totals (velocity is the difference of two consecutive pulls), and `model` arrives normalised.

The provider that everything pulls from (`index.ts:778-781`):

```ts
const engineUsage = new Map<string, AgentUsageSample>();
const usageProvider: UsageProvider = {
  getAgentUsage: (agentId) => telemetry.getAgentUsage(agentId) ?? engineUsage.get(agentId) ?? null
};
```

`telemetry.getAgentUsage` (`telemetry.ts:191-199`) tries, in order: live OTel aggregate, Grok `usage.json`, Claude transcript fallback. `engineUsage` holds the newest Codex or agy sample.

`StubUsageProvider` (`usage.ts:83-103`) is dead code in the app: it is not constructed anywhere in `index.ts` (only `CumulativeSampleGate` and the types are imported, `index.ts:58`). It calls `readAgentUsage(cwd)` with no session filter.

### 1.2 Source matrix

| Engine (provider id) | Token source | Dollar source | Session id on sample | Reaches cost ledger |
| --- | --- | --- | --- | --- |
| Claude Code (`claude`) live | OTLP metric `claude_code.token.usage` pushed to the loopback collector | OTLP metric `claude_code.cost.usage` (Claude's own figure) | real | yes |
| Claude Code fallback | `~/.claude/projects/<key>/<sessionId>.jsonl` | `pricing.ts` estimate per record | `''` (deliberately) | no |
| Codex (`codex`) | newest `token_count` row in the rollout JSONL named by the hook's `transcript_path` | **always 0** (`codexUsage.ts:182`) | hook `session_id` | yes, with `usd: 0` |
| Antigravity (`antigravity`, CLI `agy`) | sum of `PLANNER_RESPONSE` rows in `transcript_full.jsonl` | **always 0** (`agyUsage.ts:181`) | hook `session_id` (conversation id) | yes, with `usd: 0` |
| Grok (`grok`) | `~/.grok/sessions/<encodeURIComponent(cwd)>/<sessionId>/usage.json` | `costUsdTicks / 1e10` from the same file | real | yes |
| qwen via proxy-bridge sidecar | `CostSample` hook event carrying `input`, `output`, `cache_read`, `cache_creation` | `estimateCostUsd(liveModel, ...)` | synthesized `session_id` | yes, written directly by the hook server (`src/core/hookServer.ts:671-695`) |
| kimi, gemini, opencode, crush, pi, copilot, cursor, custom | none | none | - | no |

The provider enum is at `src/shared/agentProvider.ts:24-37`. For the last row no reader exists in the scoped files, so those agents read as zero tokens and $0 to the breaker, the ledger and every cap.

Note on the comments in `codexUsage.ts:128,140` and `agyUsage.ts:12,33,147`: they say samples go to `telemetry.ingestAgentUsage`. No such method exists in `telemetry.ts`; the real sink is `engineUsage.set(sample.agentId, sample)` (`index.ts:850,858`).

### 1.3 Claude Code transcripts (`src/main/transcript.ts`)

#### Locating the directory

Root: `~/.claude/projects` (`transcript.ts:45-47`). `CLAUDE_CONFIG_DIR` is **not** honoured here (it is honoured only by the History service, `historyService.ts:95-100`).

Project key rule (`transcript.ts:15-17`): the absolute cwd with every character outside `[a-zA-Z0-9]` replaced by `-`.

```
/Users/me/app        -> -Users-me-app
/Users/me/MDv0.3.0   -> -Users-me-MDv0-3-0
C:\Users\me\app      -> C--Users-me-app
```

Legacy POSIX key (`transcript.ts:22-26`): leading `/` dropped, only `/` replaced by `-`, dots kept (`Users-me-MDv0.3.0`). On Windows the legacy key equals the current key.

`projectDir(cwd)` (`transcript.ts:49-62`):

1. If `<root>/<currentKey>` exists, return it.
2. Else compute the legacy key. If it is the empty string (cwd is `/`), return the current path. The comment at `transcript.ts:53-57` explains: `path.join(root, '')` collapses to the projects root, which always exists, so the fallback would return a directory holding every project.
3. Else return the legacy directory if it exists, otherwise the current path.

The comment at `transcript.ts:31-44` records why: emitting the legacy key unconditionally stopped matching once Claude Code changed its key rule; nothing errored because a missing directory reads as "no transcripts yet", which caused months of dead memory condensation and a usage reader that read nothing. Current-first order matters because the app itself created legacy-named directories by copying transcripts into them.

Related helpers in the same file:

- `seedSessionTranscript(cwd, sessionId)` (`transcript.ts:81-100`): copies `<sessionId>.jsonl` from any other project dir into this cwd's project dir so `claude --resume` finds it. Session ids must match `/^[A-Za-z0-9_-]+$/` (`transcript.ts:79`) because renderer-supplied ids flow into `path.join`.
- `resolveSessionCwd(sessionId)` (`transcript.ts:109-134`): finds the newest `<sessionId>.jsonl` across all project dirs and returns the first record's `cwd` field, read with `firstLineMatch` in 64 KiB chunks (`transcript.ts:136-162`). It reads the cwd from a record, not by un-dashing the directory name, because un-dashing is lossy.

#### Which records are summed

`parseUsageLine` (`transcript.ts:272-317`). A line contributes only when all hold:

- it parses as JSON;
- `rec.type === 'assistant'`;
- `rec.message.usage` is truthy.

Fields read (each via `num()`: finite number, else 0, `transcript.ts:515-517`):

| JSON field | Accumulator |
| --- | --- |
| `message.usage.input_tokens` | `inputTokens` |
| `message.usage.output_tokens` | `outputTokens` |
| `message.usage.cache_creation_input_tokens` | `cacheWriteTokens` |
| `message.usage.cache_read_input_tokens` | `cacheReadTokens` |
| `message.model` | `model` (after `normalizeModel`), last one seen wins |
| `sessionId` (top level) | selects the per-session bucket |

Each record is priced by its own model with `estimateCostUsd` and the cost is accumulated (`transcript.ts:292-299`), so a mixed-model session is costed per record.

Result shape:

```ts
// src/main/transcript.ts:164-178
export interface AgentUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  estimatedCostUsd: number;
  model?: string;
  asOf?: number;   // epoch ms when these totals last covered every byte
}
```

#### Dedup rules

There is **no deduplication by message id or request id**. Every assistant line with a `usage` object is added. If Claude Code writes several assistant lines for one API response (one per content block, each repeating the same `usage`), this reader counts the usage once per line. Whether current Claude Code versions do that is unverified in this repo; the code has no guard either way.

The only double-count protection is structural: totals are keyed per physical file, and a session filter restricts the sum to one session (see below).

#### Subagents and sidechains

- `readdirSync(dir)` is non-recursive and filters on `.jsonl` (`transcript.ts:486`), so `<session>/subagents/*.jsonl` is never read. Subagent usage is therefore **excluded** from the transcript fallback.
- `isSidechain` is not inspected by the usage parser. A sidechain assistant record written into the top-level file would be counted.
- Comment at `transcript.ts:209-217`: across 2,172 top-level transcripts each held exactly one `sessionId` equal to the filename stem; subagent transcripts can carry two.

#### Incremental reading and the cache

One cache entry per physical file, keyed `"<dir>|<file>"` (`transcript.ts:221, 397`):

```ts
// src/main/transcript.ts:200-219
interface FileUsageEntry {
  size: number;
  mtimeMs: number;
  offset: number;        // bytes parsed so far; always on a newline boundary
  checkedAt: number;     // epoch ms of the stat when totals covered the whole file
  all: AgentUsage;                       // unfiltered sum
  perSession: Map<string, AgentUsage>;   // per record sessionId
}
```

`readFileUsage(dir, file)` (`transcript.ts:396-444`):

1. If a background read is in flight for the key, return its base entry, or the `PENDING` symbol when there is none.
2. `statSync`. On failure drop the cache entry and return `null`.
3. Same `size` and `mtimeMs` as cached: cache hit. Refresh `checkedAt`, re-insert the key so `Map` iteration order is least-recently-used first.
4. Otherwise build the next entry: a copy of the cached entry (deep-copying `perSession`), or a fresh zero entry when there is no cache or `st.size < cached.offset` (file shrank, so re-parse from 0).
5. If unread bytes exceed **1 MiB** (`DEFAULT_ASYNC_READ_BYTES`, `transcript.ts:322`), start `startChunkedRead` and return the base entry (or `PENDING`). A shrunk file's old entry is deleted first (`transcript.ts:416`).
6. Else read `[offset, size)` synchronously, parse only up to the last `\n`, advance `offset` by that many bytes. A torn trailing line stays unparsed until the writer completes it, then is counted exactly once (`transcript.ts:427-434`).

`startChunkedRead` (`transcript.ts:351-381`) reads in **1 MiB** chunks (`READ_CHUNK_BYTES`) through `fs/promises`, carrying the partial trailing line between chunks, and publishes the entry only when the whole range is parsed. Comment `transcript.ts:319-321`: a whole-file sync read of a 276 MiB transcript froze main for 1.2 to 1.9 s and peaked near 800 MB. Comment `transcript.ts:387-391`: a partial sum is never returned because the breaker would read it as a burn spike.

Fast path in the parser (`transcript.ts:244-270`): the buffer is searched for the literal bytes `"usage"`; only lines containing it are decoded and JSON-parsed. Most of a transcript is tool output on user records.

Cache bound: `USAGE_CACHE_MAX = 2048` entries (`transcript.ts:228`). `pruneUsageCache(keepDir)` drops least-recently-used entries **from other directories** until the size is `USAGE_CACHE_MAX / 2` or only the current directory's entries remain (`transcript.ts:232-242`). The current directory is never evicted because a home with 3,025 transcripts would evict its own head while reading its tail.

`readAgentUsage(cwd, { sessionId? })` (`transcript.ts:461-513`):

- Missing project dir: zeros.
- With `sessionId`: reads only `<sessionId>.jsonl`. If the id fails the charset test or the file is missing, returns zeros with `asOf = now` without walking the directory (`transcript.ts:478-484`). Totals come from `entry.perSession.get(sessionId)`.
- Without `sessionId`: sums `entry.all` across every `.jsonl` in the directory.
- Returns `null` when any needed file is on its first background read.
- `asOf` is the minimum `checkedAt` across the files used.
- Any exception returns zeros.

Callers:

- `TelemetryCollector.transcriptFallback` (session-filtered).
- IPC `hive:agentUsage` (`index.ts:5649`): `readAgentUsage(cwd)` **unfiltered**, the legacy whole-directory sum.
- `StubUsageProvider` (unused).

#### Context size from the transcript

`readContextTokens(transcriptPath)` (`transcript.ts:527-564`): opens the file with `openGuarded` (no symlink follow, regular file only), reads the last **256 KiB** (`CONTEXT_TAIL_BYTES`), scans lines from the end, and for the last `assistant` record with a `usage` returns

```
input_tokens + output_tokens + cache_creation_input_tokens + cache_read_input_tokens
```

Returns `null` when missing, unreadable, or no assistant record in the tail. Used by IPC `hive:agentContext` (`index.ts:5650-5655`), which maps `null` to `0`.

### 1.4 The loopback OTLP collector (`src/main/telemetry.ts`)

#### Transport

- Plain Node `http.createServer`, bound to **`127.0.0.1`**, port **0** (OS-assigned ephemeral port; chosen to avoid clashing with a user's collector on 4318), `telemetry.ts:152-158, 254-267`.
- Started at boot before any agent spawns: `telemetry.start()` then `hive.setOtelEndpoint(endpoint)` (`index.ts:7935-7938`). A bind failure only logs; agents then spawn without telemetry env.
- Protocol: **OTLP/HTTP with JSON bodies** only (no protobuf).
- Request handling (`telemetry.ts:269-301`):
  - Non-POST: `405`.
  - Body cap `MAX_BODY_BYTES = 8 * 1024 * 1024`; over it: `413` and the request is destroyed.
  - Routing by substring: URL contains `/v1/metrics` -> metrics; contains `/v1/logs` -> logs. Anything else (for example `/v1/traces`) is accepted and ignored.
  - Always answers `200` with `content-type: application/json` and body `{}`, including for malformed JSON.
- **No authentication.** The header comment calls the loopback bind the security boundary (`telemetry.ts:25-27`).

#### Environment injected into Claude agents

`src/main/hive.ts:1879-1888`, only when the provider is Claude and the collector endpoint is known:

```
CLAUDE_CODE_ENABLE_TELEMETRY=1
OTEL_METRICS_EXPORTER=otlp
OTEL_LOGS_EXPORTER=otlp
OTEL_EXPORTER_OTLP_PROTOCOL=http/json
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:<port>
OTEL_METRIC_EXPORT_INTERVAL=5000
OTEL_LOGS_EXPORT_INTERVAL=2000
OTEL_RESOURCE_ATTRIBUTES=agent.id=<agent id>,agent.name=<agent name>
```

No metric temporality preference is set. The collector assumes delta temporality.

`agent.name` is interpolated raw into `OTEL_RESOURCE_ATTRIBUTES`; a name containing `,` or `=` would corrupt the attribute list (unverified whether names are constrained elsewhere).

#### Attribute allowlist

Only these attribute keys are ever read (`telemetry.ts:545-548`):

```
agent.id, agent.name, session.id, model, type,
tool_name, success, duration_ms, decision, event.name, error, message
```

`flattenAttrs` (`telemetry.ts:551-564`) keeps `stringValue`, `intValue` (as `Number`), `doubleValue`, `boolValue`. Raw records carry `user.email`, `user.account_id`, `user.account_uuid`, `organization.id`, `user.id`; these are dropped by the allowlist and no raw record is stored (`telemetry.ts:18-23`). `agent.name` is allowlisted but never used.

#### Metrics consumed

`ingestMetrics` (`telemetry.ts:305-341`) walks `resourceMetrics[].scopeMetrics[].metrics[]` and takes data points from `metric.sum.dataPoints` or `metric.gauge.dataPoints`. For each point:

- `agentId` = point attribute `agent.id`, else resource attribute `agent.id`.
- `sessionId` = point attribute `session.id`.
- Skip when either is empty.
- `model` = `normalizeModel(attrs.model)`; if non-empty it overwrites the session's model.
- value = `Number(asInt)` or `asDouble` (`telemetry.ts:567-571`).

| Metric name | Attribute `type` | Effect on the session accumulator |
| --- | --- | --- |
| `claude_code.token.usage` | `input` | `input += value` |
| `claude_code.token.usage` | `output` | `output += value` |
| `claude_code.token.usage` | `cacheRead` | `cacheRead += value` |
| `claude_code.token.usage` | `cacheCreation` | `cacheCreation += value` |
| `claude_code.cost.usage` | any | `usd += value` |

Every data point is **added** (treated as a delta, comment `telemetry.ts:95-96`). `accum.ts` is set to `Date.now()` for every point that has both ids, including points of other metrics. After the batch, `publishUsage` runs once per touched agent.

#### Log events consumed

`ingestLogs` (`telemetry.ts:343-380`). Event name = attribute `event.name`, else `body.stringValue`. Requires `agent.id`.

| Event | Handling |
| --- | --- |
| `tool_result` | Builds a `ToolSpan` with `tool = attrs.tool_name || 'tool'`, `success = truthy(attrs.success)`, `durationMs = Number(attrs.duration_ms)`, `ts = Date.now()`. Pushed to the agent's ring and emitted on `telemetry:event`. |
| `tool_decision` | Sets `decision` (`'reject'` if the attribute equals `reject`, else `'accept'`) on the **most recent span in the ring**. Nothing is emitted. |
| `api_error`, or any name containing the substring `error` | Calls every `onApiError` subscriber with the agent id, emits `{kind:'api_error', agentId, sessionId, ts, error}` where `error = attrs.error || attrs.message || name`. |

`truthy` accepts `true`, `'true'`, `1`, `'1'` (`telemetry.ts:580-582`).

```ts
// src/main/telemetry.ts:72-81
export interface ToolSpan {
  agentId: string;
  sessionId: string;
  ts: number;
  tool: string;
  success: boolean;
  durationMs: number;
  decision?: 'accept' | 'reject';
  error?: string;       // declared, never populated
}
```

Ring size `SPAN_RING_CAP = 200` spans per agent, in memory only (`telemetry.ts:109, 396-401`).

#### Mapping to agents and aggregation

State (`telemetry.ts:140-150`):

- `sessions: Map<sessionId, SessionAccum>`; the accumulator's `agentId` is set once at creation.
- `agentSessions: Map<agentId, Set<sessionId>>`.
- `spans: Map<agentId, ToolSpan[]>`.

`aggregateLive(agentId)` (`telemetry.ts:405-422`) sums every session in the agent's set and reports `sessionId` and `model` of the session with the newest `ts`. Any child process that inherits the telemetry environment reports under the parent's `agent.id` with its own `session.id` and is summed into the parent (comment `index.ts:2596-2599` records a child with zero tokens sitting in the registry as the resume key for two days).

`forgetAgent(agentId)` (`telemetry.ts:226-233`) deletes the agent's sessions, session set and span ring. Called from PTY teardown (`index.ts:1483`). Known edge (comment `telemetry.ts:222-225`): a batch already in flight can recreate the dead session's entries; left unguarded.

All of this state is in memory. An app restart empties it, and a resumed agent's counter restarts near 0 under the same session id. Section 7 covers how lifetime cost survives that.

#### Renderer feed

```ts
// src/main/telemetry.ts:84-93
export type TelemetryEvent =
  | { kind: 'usage'; sample: AgentUsageSample }
  | { kind: 'tool_result'; span: ToolSpan }
  | { kind: 'api_error'; agentId: string; sessionId: string; ts: number; error: string };

export interface TelemetrySnapshot {
  usage: AgentUsageSample[];
  spans: Record<string, ToolSpan[]>;
}
```

IPC (`index.ts:5759-5761`, preload `src/preload/index.ts:1472-1483`):

| Channel | Direction | Payload |
| --- | --- | --- |
| `telemetry:event` | main -> live window | `TelemetryEvent` |
| `telemetry:usage` | invoke(agentId) | `usageProvider.getAgentUsage(agentId)` |
| `telemetry:spans` | invoke(agentId) | `ToolSpan[]` oldest first |
| `telemetry:snapshot` | invoke() | `TelemetrySnapshot` (OTel-live agents only) |

Events go to `liveWebContents()` only (the main window, else any live window, `index.ts:2745-2754`), not to every floor window.

#### Claude transcript fallback

`transcriptFallback` (`telemetry.ts:439-457`): needs both `resolveCwd(agentId)` (registry cwd) and `resolveSessionId(agentId)` (`hive.lastSession`). With no session id it returns `null` rather than the directory sum. Returns `null` when all four token counts are 0. The returned sample has `sessionId: ''` on purpose so the ledger gate `if (sample?.sessionId)` rejects it.

Background (comment `telemetry.ts:424-438`, "D11"): cwds are shared by many agents; an unfiltered read once attributed 143,369,766 tokens to a probe worker with zero LLM calls and it was reaped.

#### Live-count guard

`src/main/liveCount.ts` (outside the listed sources, but it decides whether the fallback is ever relied on): for Claude agents, if no live OTel session has been seen within `LIVE_WAIT_MS = 2 * 60_000` of the first finished turn of the run, the agent is **stopped** (`index.ts:2603-2611`). The stop happens only when the collector is up (`hive.otelEndpoint()` truthy). `stopUncounted` kills the PTY, emits a degraded notice with reason `telemetry-off`, and shows a toast telling the person to remove `CLAUDE_CODE_ENABLE_TELEMETRY` and `OTEL_` settings from `~/.claude/settings.json` (`index.ts:2548-2554`). Consequence: when the collector is running, the transcript fallback is a short bridge, not a steady-state source.

### 1.5 Codex (`src/main/codexUsage.ts`)

Trigger: the hook server calls the usage observer on `PostToolUse`, `Stop` and `PostCompact` when the payload has `agent_id`, `transcript_path` and `session_id` (`src/core/hookServer.ts:596-608`). `index.ts:933-936` forwards to both schedulers.

`CodexUsageScheduler.schedule(agentId, transcriptPath, sessionId, model)` (`codexUsage.ts:164-189`):

- Rejects an agent id that is not a plain basename.
- Requires the file basename to match `/^rollout-.*\.jsonl$/i`.
- Debounce **2,000 ms** per agent (`delayMs`), last call wins via a revision counter.
- On fire: asks `codexHomeFor(agentId)`, which returns `<hive>/agents/<agentId>/.codex` only when the registry says the provider is `codex` (`index.ts:845-849`).
- Reads usage, then (if a `limits` sink is configured) reads rate limits from the same file (two separate reads of the tail).
- `forget(agentId)` cancels the timer and bumps a per-agent epoch; a read that completes after the epoch changed is dropped (comment `codexUsage.ts:152-157`, bug #571: a late read handed the respawned run the dead run's totals).

`readCodexTail` (`codexUsage.ts:84-123`), the guarded read:

1. `realpath` the given path; extension must be `.jsonl`.
2. `realpath(<agentCodexHome>/sessions)`; the file must be strictly inside it. The agent's `sessions` dir is a link into `~/.codex/sessions`; resolving both sides keeps the check valid.
3. Open with `READ_FLAGS` from `src/core/guardedFile.ts`, `fstat`, require `guardHolds` (regular file; a named pipe would block forever).
4. Read backwards in **64 KiB** blocks (`READ_BLOCK_BYTES`), at most the final **1 MiB** (`MAX_TAIL_BYTES`). After each block, drop the first (possibly partial) line unless position is 0 and run the parser; stop at the first hit.

`parseCodexUsageTail` (`codexUsage.ts:37-66`) scans lines newest first for:

```json
{ "timestamp": "<ISO>", "type": "event_msg",
  "payload": { "type": "token_count",
               "info": { "total_token_usage": {
                 "input_tokens": N, "cached_input_tokens": N,
                 "output_tokens": N, "cache_write_input_tokens": N } } } }
```

Validation: all counts non-negative integers (`cache_write_input_tokens` defaults to 0), `cached_input_tokens <= input_tokens`, timestamp parses. Mapping:

| Sample field | Value |
| --- | --- |
| `input` | `input_tokens - cached_input_tokens` |
| `cacheRead` | `cached_input_tokens` |
| `output` | `output_tokens` |
| `cacheCreation` | `cache_write_input_tokens ?? 0` |
| `ts` | `Date.parse(timestamp)` |
| `usd` | `0` |
| `model` | the hook payload's `model` string, or `''` |

The totals are Codex's own cumulative figures, so no summation is needed. Because `usd` is 0, a Codex agent never contributes to the dollar cost cap or lifetime cost, even though `pricing.ts` has a `GPT_6_1_SOL` row.

### 1.6 Antigravity / agy (`src/main/agyUsage.ts`)

File: `~/.gemini/antigravity-cli/brain/<conversationId>/.system_generated/logs/transcript_full.jsonl` (`agyUsage.ts:42, 94-97`). Conversation id = the hook's `session_id`, must match `/^[0-9A-Za-z-]{8,64}$/`.

Scheduler: same debounce (2,000 ms), revision and epoch scheme as Codex (`agyUsage.ts:158-199`). The check "is this an agy agent" runs when the timer fires (`registry.agents[id].provider === 'antigravity'`, `index.ts:857`).

`AgyUsageReader.read` (`agyUsage.ts:99-137`) is incremental per agent:

```ts
interface ReadState { file: string; ino: number; offset: number; rest: string; totals: AgyUsageTotals; any: boolean }
```

- `realpath` the file; must be inside `realpath(brainDir)`; opened with `READ_FLAGS`; `guardHolds` required.
- State resets to offset 0 when the resolved file path changed, the inode changed, or the file shrank.
- Reads forward in **256 KiB** blocks, splits on `\n`, keeps the trailing partial line in `rest`. If `rest` grows past **64 MiB** (`MAX_LINE_BYTES`, compared against string length) it is discarded.
- Returns `null` until at least one model turn has been counted.

`addAgyStep` (`agyUsage.ts:53-70`): cheap substring test (`PLANNER_RESPONSE` and `_tokens`), then JSON parse; row `type` must be `PLANNER_RESPONSE` and it must have `input_tokens` or `output_tokens`.

| Sample field | Added per row |
| --- | --- |
| `input` | `input_tokens` |
| `output` | `output_tokens + thinking_tokens` |
| `cacheRead` | `cache_read_tokens` |
| `cacheCreation` | never set (stays 0) |
| `ts` | max of `Date.parse(created_at)`; falls back to `Date.now()` |

Comment `agyUsage.ts:63-64`: the `thinking_tokens` field name is taken from the run total; the sample run had none, so the per-step name is unverified. Verified against one agy 1.4.4 run only (`agyUsage.ts:9-11`).

### 1.7 Grok (`telemetry.ts:485-517`)

Path: `~/.grok/sessions/<encodeURIComponent(cwd)>/<sessionId>/usage.json`. Read synchronously with `readFileSync` on every `getAgentUsage` call that has no live OTel (so at least every 30 s per agent, plus every `telemetry:usage` IPC). For a non-Grok agent the path does not exist and the read throws, which is caught and returns `null`.

Expected JSON:

```json
{ "updatedAt": "<ISO>",
  "session": { "inputTokens": N, "outputTokens": N, "cachedReadTokens": N,
               "cacheCreationTokens": N, "primaryModelId": "...", "costUsdTicks": N } }
```

Mapping: `input`, `output`, `cacheRead = cachedReadTokens`, `cacheCreation = cacheCreationTokens`, `model = normalizeModel(primaryModelId)`, `usd = costUsdTicks / 1e10` (ticks are 10^10 to the dollar per Grok's own docs), `ts = Date.parse(updatedAt)` else now. The real session id is returned so the row enters the ledger; the duplicate gate ignores `ts` for Grok (section 7).

`GROK_HOME` is honoured by the limits reader (`usageLimits.ts:180`) but **not** here: this path always uses `os.homedir()`.

The claim that the Grok hook bridge normalises its payload to `session_id` is from a comment (`telemetry.ts:470-472`); the shim itself was not read (unverified).

### 1.8 qwen proxy bridge

`src/core/hookServer.ts:671-695`: a synthetic hook event `CostSample` with `input`, `output`, `cache_read`, `cache_creation`, `session_id`. The hook server appends a ledger row directly with `usd = estimateCostUsd(liveModel, ...)` and returns `{}` early. This path bypasses `usageProvider`, the duplicate gate, `tokenUsage` and the breaker. Whether the sidecar sends cumulative or per-response numbers is unverified; the lifetime fold assumes cumulative.

### 1.9 Tokens per agent by quarter hour (`src/main/tokenUsage.ts`)

Purpose: answer "how many work tokens did this agent use this period", which neither the cumulative samples (reset on restart) nor the trimmed ledger can.

File: `<hive>/token-usage.json` (`index.ts:800`), excluded from the hive's git history (`src/shared/hiveRepo.ts:153-155`).

```ts
// src/main/tokenUsage.ts:31-36
interface State {
  v: 1;
  last: Record<string, { session: string; value: number }>;     // per agent
  buckets: Record<string, Record<string, number>>;              // agent -> quarter start ms (string) -> tokens
}
```

Constants: `QUARTER = 15 * 60_000`, `KEEP_MS = 33 * 24 * 3600_000`, `WRITE_EVERY_MS = 60_000`.

`record(sample, now)` (`tokenUsage.ts:68-86`), called from the breaker beat only for samples with a truthy `sessionId`:

| Case | Tokens added |
| --- | --- |
| never seen this agent | 0 (the first sample is the baseline) |
| same session, higher value | the difference |
| same session, lower value | the whole new value (counter restarted with the app) |
| different session | the whole new value |

The amount is added to the bucket keyed `floor(now / QUARTER) * QUARTER`.

`usedSince(agentId, start)` sums buckets whose key is `>= floor(start / QUARTER) * QUARTER`, so the quarter containing `start` counts in full.

`flush(now, force)` writes when dirty and at least 60 s since the last write (or forced), first deleting buckets older than 33 days; write is temp file plus rename, synchronous. Called every beat (`index.ts:2643`) and forced on `will-quit` (`index.ts:6465`). Loading is `readFileSync` on first use.

---

## 2. Pricing tables

### 2.1 Fallback model prices (`src/main/pricing.ts`)

Used only by the Claude transcript reader and the qwen `CostSample` path. The live Claude path uses Claude's own cost; Grok uses its own ticks.

USD per million tokens, verbatim (`pricing.ts:27-43`):

| Constant | inputPerM | outputPerM | cacheReadPerM | cacheWritePerM | Comment in code |
| --- | --- | --- | --- | --- | --- |
| `OPUS` | 15 | 75 | 1.5 | 18.75 | Anthropic list prices, approximate |
| `SONNET` | 3 | 15 | 0.3 | 3.75 | |
| `HAIKU` | 0.8 | 4 | 0.08 | 1.0 | |
| `SONNET_5_5` | 2 | 10 | 0.2 | 2.5 | "Sonnet 5.5 (28 Sep 2026)"; cache read is Claude Code 2.1.284's own costUSD; cache write is 1.25x input |
| `FABLE_5_2` | 8 | 40 | 0.2 | 10 | "Fable 5.2 (10 Nov 2026)"; cache read 0.025x input; 5-minute cache write; a 1-hour write lists at $16 |
| `GPT_6_1_SOL` | 2 | 10 | 0.1 | 2 | "GPT-6.1 Sol (OpenAI, Codex; 10 Nov 2026)"; OpenAI charges nothing extra to write a cache, so a write is priced as input |

`DEFAULT_PRICE = SONNET` (`pricing.ts:46`).

Multipliers implied by the rows: for Opus, Sonnet and Haiku, cache read = 0.1 x input and cache write = 1.25 x input. Only one cache-write rate exists per row (the 5-minute rate); 1-hour writes are under-priced.

### 2.2 Matching

`normalizeModel(model)` (`pricing.ts:54-56`): trim, then strip one trailing bracket suffix with `/\[[^\]]*\]\s*$/` (so `claude-opus-4-8[1m]` -> `claude-opus-4-8`). Case is preserved.

`priceFor(model)` (`pricing.ts:59-68`), on the lower-cased normalised id, first match wins:

1. contains `opus` -> `OPUS`
2. contains `haiku` -> `HAIKU`
3. matches `/sonnet-5-5(?![0-9])/` -> `SONNET_5_5`
4. matches `/fable-5-2(?![0-9])/` -> `FABLE_5_2`
5. matches `/gpt-6\.1-sol(?![0-9])/` -> `GPT_6_1_SOL`
6. contains `sonnet` -> `SONNET`
7. otherwise `DEFAULT_PRICE` (Sonnet)

Consequences: every Opus version gets the same row; any unknown model (other GPT ids, Gemini, Grok, local models) is priced as Sonnet.

A second, slightly different `normalizeModel` exists in `usage.ts:72-75` (regex without `\s*`, returns `null` for empty).

### 2.3 Formula

```ts
// src/main/pricing.ts:82-90
(inputTokens      / 1_000_000) * p.inputPerM +
(outputTokens     / 1_000_000) * p.outputPerM +
(cacheReadTokens  / 1_000_000) * p.cacheReadPerM +
(cacheWriteTokens / 1_000_000) * p.cacheWritePerM
```

No tiered pricing (for example long-context surcharges), no batch discount, no currency handling.

### 2.4 Realtime voice pricing (`src/shared/realtimePricing.ts`)

- `REALTIME_MODEL = 'gpt-realtime-2.1'` (`realtimePricing.ts:24`).
- `REALTIME_AUDIO_INPUT_PER_MTOK = 32`, `REALTIME_AUDIO_OUTPUT_PER_MTOK = 64` (`realtimePricing.ts:27-28`). The constant comments say these are `gpt-realtime-2` audio prices while the model constant says `2.1`.
- `normalizeRealtimeUsage` accepts camelCase or snake_case fields and treats non-finite or non-positive as 0.
- `computeRealtimeUsd(u) = input/1e6*32 + output/1e6*64`. Every token is priced at the audio rate on purpose: a conservative upper bound for a cost guard (`realtimePricing.ts:8-14`).
- `formatUsd(n)`: `'$0.00'` for non-finite or `<= 0`, `'<$0.01'` under a cent, else two decimals.

The file header names `src/main/realtimeCost.ts` as a consumer; that file does not exist. The only importer is `src/renderer/src/realtime/costStore.ts`. Realtime cost is not written to the cost ledger (unverified beyond that import check).

---

## 3. Subscription usage limits

### 3.1 Principle

The app never calls a vendor HTTP API and never opens a credentials file for limits. Each engine reports its own limits and the app keeps only a small normalised shape in memory (`src/shared/usageLimits.ts:1-16`, `src/main/usageLimits.ts:1-22`). Nothing is persisted; a restart starts with no readings.

### 3.2 Normalised shape (`src/shared/usageLimits.ts:18-77`)

```ts
export type LimitEngine = 'claude' | 'codex' | 'antigravity' | 'grok' | 'opencode';
export const LIMIT_ENGINES = ['claude', 'codex', 'antigravity', 'grok', 'opencode'];
export type LimitWindowKind = '5h' | 'weekly' | 'other';

export interface LimitWindow {
  kind: LimitWindowKind;
  usedPercent: number;          // 0..100 as the engine gave it
  resetsAt: number | null;      // epoch ms
  group?: string;               // Antigravity model group
  name?: string;                // only for kind 'other'
}

export type EngineLimitsState = 'ok' | 'no-reading' | 'not-available' | 'not-installed';
export type LimitSource = 'status-line' | 'session-file' | 'codex-app-server' | 'agy-usage' | 'grok-log';

export interface EngineLimits {
  engine: LimitEngine;
  state: EngineLimitsState;
  windows: LimitWindow[];
  asOf: number | null;
  plan: string | null;
  apiKey: boolean;
  fromAgent: string | null;
  source: LimitSource | null;
  failed: boolean;
}

export interface UsageLimitsSnapshot { engines: EngineLimits[]; readAt: number }
export interface UsageLimitsReadOptions { fresh?: boolean }
```

Helpers: `limitsView` / `engineView` filter `HIDDEN_WINDOWS` (currently an empty list) and turn an `ok` engine with no windows into `not-available` (`usageLimits.ts:85-96`); `windowGroups` groups by `group` and orders 5h, weekly, other (`usageLimits.ts:104-114`); `limitWindowName` gives `'5 hour'`, `'weekly'`, or the window's `name`.

### 3.3 Sources per engine

| Engine | Windows from | Plan / account from | When |
| --- | --- | --- | --- |
| Claude Code | status line JSON field `rate_limits`, forwarded by the hook shim in `--status` mode | `claude auth status --json` | Windows: after every agent reply. Account: at most once per 5 min on any read. |
| Codex | (a) `rate_limits` on the newest `token_count` row of the rollout file; (b) `codex app-server` JSON-RPC | `account/read` on app-server | (a) on Codex hooks, debounced 2 s. (b) on a fresh read past cooldown. |
| Antigravity | `agy -p "/usage" --output-format json` | none | Fresh read past cooldown. |
| Grok Build | newest row with `msg == "billing: fetched credits config"` in `<grokHome>/logs/unified.jsonl` (last 1 MiB) | `<grokHome>/settings_cache.json` | Every read while `grok` is installed, skipped when both files' `mtimeMs:size` are unchanged. |
| OpenCode | none (always `not-available`) | `opencode auth list` (API-key flag only) | Account: at most once per 5 min. |

Binary names: `claude`, `codex`, `agy`, `grok`, `opencode` (`usageLimits.ts:42-44`). Presence is decided by `ptyManager.commandPath(command)`; absent means `not-installed`.

#### Claude status line

The app installs `statusLine: { type: 'command', command: '<shim> --status', padding: 0 }` in the agent's settings (`hive.ts:2358`). In status mode the shim (`hive.ts:4975-4998`) sets `hook_event_name = 'Status'`, prints `ctx <used/1000>k/<size/1000>k (<pct>%)` to stdout immediately, then forwards the payload to the hive socket fire-and-forget with a 1,500 ms exit timer.

The hook server's `Status` branch (`hookServer.ts:630-651`) passes `p.rate_limits` to `usageLimits.noteClaudeStatus(agentId, raw)` and returns `{}` early.

`parseClaudeRateLimits` (`shared/usageLimits.ts:144-163`): expects

```json
{ "five_hour": { "used_percentage": N, "resets_at": <epoch seconds> },
  "seven_day": { "used_percentage": N, "resets_at": <epoch seconds> },
  "<other_key>": { "used_percentage": N, "resets_at": ... },
  "spend_limit": { ... } }
```

- `five_hour` -> kind `5h`; `seven_day` -> kind `weekly`.
- Any other key except `spend_limit` whose value has a valid `used_percentage` and whose name matches `/^[A-Za-z0-9][A-Za-z0-9 _-]{0,31}$/` becomes kind `other` with `name` = key with `_` replaced by spaces.
- `used_percentage` must be a finite number `>= 0`. `resets_at` seconds -> ms (`Math.round(v * 1000)`), else `null`.
- `spend_limit` is skipped (a gateway budget, not a window).

`noteClaudeStatus` ignores a payload with zero windows; otherwise stores `{windows, plan: null, asOf: now, fromAgent, source: 'status-line'}` (`main/usageLimits.ts:92-96`). The newest agent's reading wins regardless of which account it is signed in to.

`claude auth status --json` -> `parseClaudeAccount` (`shared/usageLimits.ts:213-220`): requires boolean `loggedIn`; keeps `plan = subscriptionType` and `apiKey = (authMethod === 'api_key')`. The command also prints email and organisation; they are discarded.

#### Codex

Session file: `parseCodexRateLimitsTail` (`shared/usageLimits.ts:188-204`) scans the tail newest first for a line containing `"rate_limits"`, with `type == 'event_msg'`, `payload.type == 'token_count'`, parses `payload.rate_limits` and `timestamp`.

`parseCodexRateLimits` (`shared/usageLimits.ts:170-185`) accepts both spellings:

| Meaning | Session file | app-server |
| --- | --- | --- |
| percent used | `primary.used_percent` | `primary.usedPercent` |
| window length (minutes) | `window_minutes` | `windowDurationMins` |
| reset (epoch seconds) | `resets_at` | `resetsAt` |
| plan | `plan_type` | `planType` |

Keys read: `primary` and `secondary`. Window kind by length: `300 -> '5h'`, `10080 -> 'weekly'`; any other positive integer becomes `other` with a name from `lengthName` (`"30 day"`, `"12 hour"`, `"45 minute"`).

`noteCodexSession` drops a row older than or equal to the kept reading (`main/usageLimits.ts:99-104`).

`codex app-server` (`main/usageLimits.ts:277-329`), newline-delimited JSON over stdio. Requests written, in order:

```json
{"id":1,"method":"initialize","params":{"clientInfo":{"name":"munder-difflin","version":"1"}}}
{"method":"initialized"}
{"id":2,"method":"account/rateLimits/read"}
{"id":3,"method":"account/read","params":{}}
```

- Response `id 2`: `result` object (or `null` on error) is the limits; starts a **2,000 ms** grace timer (`CODEX_ACCOUNT_GRACE_MS`) for the account.
- Response `id 3`: `result.account` reduced to `{type, planType}`; the email goes no further.
- Finishes when both answered, on grace expiry, on process error/close, after **30,000 ms** (`RUN_TIMEOUT_MS`), or when stdout exceeds **1 MiB** (`MAX_OUTPUT_BYTES`). The process is then killed.
- Returned value is `{...limitsResult, account}`; the caller reads `answer.rateLimits` and `answer.account` (`main/usageLimits.ts:198-210`).
- `parseCodexAccount`: `apiKey = (type === 'apiKey')`, `plan = planType`. No limits plus an API-key account counts as a successful ask.

#### Antigravity

`agy -p /usage --output-format json`, exit code must be 0 (`main/usageLimits.ts:332-334, 347-371`). `parseAgyUsage` (`shared/usageLimits.ts:283-305`) expects:

```json
{ "status": "SUCCESS",
  "command": { "data": { "groups": [
    { "name": "Gemini Models",
      "buckets": [ { "window": "5h" | "weekly" | "<word>", "remaining_fraction": 0..1, "reset_time": "<ISO>" } ] } ] } } }
```

`usedPercent = Math.round((1 - remaining_fraction) * 1000) / 10`; `group = group.name`; other window names must pass the window-name regex.

#### Grok Build

`grokHome = env.GROK_HOME || <HOME or USERPROFILE or cwd>/.grok` (`main/usageLimits.ts:180`). `auth.json` is never opened.

`parseGrokCreditsTail` (`shared/usageLimits.ts:244-268`), newest matching row:

```json
{ "ts": "<ISO>", "msg": "billing: fetched credits config",
  "ctx": { "subscriptionTier": "...",
           "config": { "creditUsagePercent": N,
                       "currentPeriod": { "type": "USAGE_PERIOD_TYPE_WEEKLY", "end": "<ISO>" } } } }
```

- Period type must match `/^USAGE_PERIOD_TYPE_([A-Z_]{1,20})$/`; `WEEKLY` -> kind `weekly`, anything else -> `other` named by the lower-cased suffix.
- Missing or bad `ts`, `end` or type -> the string `'unrecognised'`, and the engine shows `not-available`.
- A row with no `creditUsagePercent` yet is skipped and an older row is looked for.
- One window only, `resetsAt = Date.parse(period.end)`.

`parseGrokSettingsTier`: `JSON.parse(doc.payload).settings.subscription_tier_display` (the file wraps a JSON string in `payload`).

This is an undocumented log format (comment `shared/usageLimits.ts:240-243`).

#### OpenCode

`opencode auth list` -> `parseOpencodeAccount` (`shared/usageLimits.ts:231-236`): strips ANSI colour codes, takes lines containing `●` (U+25CF), reads the last whitespace-separated word of each; `apiKey` is true when every one is `api`. Screen-scraping of a human-readable table.

### 3.4 Asking, cooldowns and state

`UsageLimits.read(opts)` (`main/usageLimits.ts:107-123`):

1. Await `deps.ready()` (login shell PATH).
2. Resolve each engine's binary.
3. If `grok` is installed, `readGrok()`.
4. Start account asks for `claude` and `opencode` (not awaited unless `fresh`).
5. If `opts.fresh`: await the account asks plus `askOnce('codex')` and `askOnce('antigravity')`.
6. Return `{ engines: LIMIT_ENGINES.map(view), readAt: now }`.

`askOnce` (`main/usageLimits.ts:143-157`) skips when the kept reading is younger than **`LIMITS_COOLDOWN_MS = 5 * 60_000`**, returns the in-flight promise if one exists, and skips when the last ask (successful or not) was within the cooldown. One ask per engine at a time.

`askAccount` (`main/usageLimits.ts:160-174`): same cooldown and in-flight rule; a failed ask keeps the previous account.

`view(engine, bin)` (`main/usageLimits.ts:125-140`) decision order:

1. no binary -> `not-installed`
2. `opencode` -> `not-available` (carrying `apiKey`)
3. `grok` with an unrecognised log -> `not-available`
4. no reading and API key -> `not-available`
5. no reading -> `no-reading` (carrying `failed`)
6. else `ok` if windows exist, otherwise `not-available`

`plan = account.plan ?? reading.plan`.

Child process environment (`engineEnv`, `main/usageLimits.ts:238-251`): only these names are copied from the PTY child env:

```
PATH HOME USER LOGNAME SHELL LANG LC_ALL TMPDIR CODEX_HOME GROK_HOME
HTTPS_PROXY HTTP_PROXY NO_PROXY https_proxy http_proxy no_proxy
SystemRoot USERPROFILE APPDATA LOCALAPPDATA PATHEXT TEMP TMP
```

cwd is the home directory (`index.ts:834`). On Windows a `.cmd`/`.bat` shim is started through a shell with the path quoted and is killed by tree (`main/usageLimits.ts:257-271`). Every argument is a fixed word.

### 3.5 Consumers and cadence

| Consumer | Call | Cadence |
| --- | --- | --- |
| Renderer chip/panel (`src/renderer/src/components/limits/LimitsChip.tsx:42-78`) | `window.cth.usageLimits({fresh})` -> IPC `telemetry:usageLimits` (`index.ts:5762-5763`) | On mount: one kept read, then one fresh read. Then a kept read every `POLL_MS = 60_000`. Opening the panel or "Check now" requests fresh. The panel's clock re-renders every 30 s. |
| God's roster line | `hive.setUsageLimits(() => usageLimits.read())` (`index.ts:939`) -> `limitsSummary` | When the roster is injected (SessionStart and every UserPromptSubmit of the orchestrator). Never fresh. |
| Agents (`md-limits`) | integration broker `GET /limits` -> `limitsAnswer(await usageLimits.read(), 'this computer', nameOf)` (`index.ts:1355`) | On demand. Never fresh. |

The IPC handler casts the renderer's options object without validating it (`index.ts:5762-5763`).

Renderer presentation constants (`src/renderer/src/components/limits/limitsView.ts`): `LIMIT_HOT = 80` (amber, never red); status `reached` at whole percent `>= 100`, `near` at `>= 80`; `wholePct` maps `(0,1)` to 1 and `(99,100)` to 99; a window whose `resetsAt` has passed is not "live" and is ignored for status; Codex bar has `CODEX_BLOCKS = 20`; `AGE_TAG_MINUTES = 15`; `TIME_AT_END_FROM = 4`; preferences in `localStorage` key `cth.limits.prefs` as `{ engines: LimitEngine[], look: 'all' | 'closest' | 'icon' }`, default engines `claude, codex, antigravity, grok`.

### 3.6 Text rendering (`src/shared/limitsText.ts`)

`LIMIT_NEAR_PERCENT = 80`. A window is "near" when `wholePct(usedPercent) >= 80` and its reset has not passed (`limitsText.ts:59-61`).

`span(ms)` (`limitsText.ts:30-38`): under 90 s -> `"<s>s"`; under 90 min -> `"<m>m"`; under 48 h -> `"<h>h <m>m"`; else `"<d>d <h>h"`.

`limitsText(snap, where, now, nameOf)` output:

```
Usage limits on <where>. Each engine's own numbers as last seen here; nothing is guessed.
<Engine>[ (as of <span> ago, plan <plan>, from <agent name>)]:
  [<group>, ]<window name>  <pct>% used  resets in <span>  [NEAR LIMIT]
<Engine>: no reading yet (Claude Code reports after an agent's reply)
<Engine>: not available (reports no limits)
<Engine>: not installed here
<Engine>: could not read it just now.
<Engine>: could not read it just now. The last figures were <span> ago (...):
At 80% or more a window is near its limit: give new work to an agent on another engine, or wait for the reset.
```

Engine display names: `Claude Code`, `Codex`, `Antigravity`, `Grok Build`, `OpenCode`. A passed reset prints `reset since this reading`. Percent prints `<1%` for values in `(0,1)`.

`limitsSummary(snap, now)` returns one line or `null`:

```
[LIMITS] Claude Code 5h 42% wk 81% NEAR LIMIT (3m ago); Codex ...; ... . Give new work on a NEAR LIMIT engine to an agent on another engine. `md-limits` shows resets and detail.
```

Not-installed engines are omitted; the "Give new work" sentence appears only when some window is near.

`limitsAnswer(snap, where, nameOf)` = `{ ...limitsView(snap), where, text }`.

### 3.7 The `md-limits` script (`src/shared/mdLimitsScript.ts`)

Written to `<hive>/bin/md-limits.cjs` at each bootstrap with a launcher on every agent's PATH (per the header comment; the writer `HiveManager.writeBrokerTools` is outside this scope). The same generator produces `md-models` (route `/models`).

Behaviour of the generated Node script:

- Usage: `md-limits [--json]`; `-h`/`--help` prints usage; any other argument fails with exit 1.
- Credentials: first `MD_BROKER_URL` + `MD_BROKER_TOKEN` from env, else `$AGENT_DIR/.broker` JSON `{url, token}`.
- The URL must be `http:` with hostname `127.0.0.1`, `localhost` or `[::1]` and an explicit port; otherwise it is rejected, so the token is only ever sent to loopback.
- Request: `GET /limits`, header `x-md-broker-token: <token>`, timeout `REQUEST_TIMEOUT_MS = 15000`.
- Sandbox: on Linux with `SANDBOX_RUNTIME=1` and `HTTP_PROXY`/`http_proxy` set, the request is sent to the proxy with an absolute-URL path, a `host` header for the target, and `proxy-authorization: Basic ...` when the proxy URL carries credentials.
- Stale handling: on `ECONNREFUSED`, `ECONNRESET`, `EPIPE`, `EHOSTUNREACH`, `ENOTFOUND`, `EADDRNOTAVAIL`, or HTTP 401 / 502, it re-reads `.broker` and retries once if the credentials differ (the app restarted).
- HTTP 404 -> "this app or office does not report usage limits yet (it needs 0.5.9 or later)."
- Success requires status 200 and `body.engines` to be an array. `--json` prints `{engines, readAt, where}` pretty-printed; otherwise prints `body.text`.

---

## 4. Token limits and caps per agent

Four separate mechanisms exist. They use different token definitions.

| Mechanism | Config key | Token definition | Enforced by | Effect |
| --- | --- | --- | --- | --- |
| Token limit per period (office and per agent) | `tokenLimits` | work tokens (no cache reads), from `token-usage.json` buckets | breaker beat -> breaker ladder | steer, constrain, stop only with `hardStop` |
| Per-agent cap, no period | `agentTokenCaps[agentId]` | work tokens of the **current cumulative sample** | breaker `evaluate` | same ladder |
| Floor dollar cap (deprecated, config-file only) | `costCapUsd` | sum of sample `usd` | breaker `tick` | same ladder, blames the top spender |
| Temp-worker token cap | spawn request `tokenCap`, default `defaultWorkerTokenCap` (0 = unlimited) | **all four kinds including cache reads** | worker tick | kill and tear down the worker |

### 4.1 Token limits per period (`src/shared/tokenLimits.ts`)

```ts
export type TokenPeriod = '5h' | 'day' | 'week' | 'month';
export interface TokenLimit { period: TokenPeriod; cap: number }   // cap: integer > 0
export interface TokenLimits { office?: TokenLimit; agents?: Record<string, TokenLimit> }
export const MAX_TOKEN_LIMIT = 1_000_000_000_000;
```

`normalizeTokenLimit` rejects anything that is not `{period in TOKEN_PERIODS, cap integer in (0, 1e12]}`.

`periodStart(period, now)` (`tokenLimits.ts:57-66`), local time:

- `5h`: `now - 5h` (rolling)
- `day`: local midnight today
- `week`: local Monday 00:00 (`(getDay() + 6) % 7` days back)
- `month`: the 1st at 00:00

`overLimits({limits, managed, counted, used})` (`tokenLimits.ts:79-110`) returns `Map<agentId, reason>`:

- For each managed agent with its own limit: if `used > cap`, reason `token limit: <used> tokens <phrase>, over this agent's limit of <cap>`.
- Office limit: `total = sum over counted`. If `total > cap`, the **managed** agent with the highest usage in the period (and `> 0`, and not already flagged) gets `office token limit: <total> tokens <phrase> across the office, over its limit of <cap> (this agent used the most, <most>)`.
- Phrases: `in the last 5 hours`, `today`, `this week`, `this month`. Numbers use `en-US` grouping.

Beat wiring (`index.ts:2631-2642`): `managed` = agents that produced a breaker input (the orchestrator and assistants are excluded), `counted` = every registry agent id (orchestrator included, archived agents included), `used = tokenUsage.usedSince(id, periodStart(period, now))`. The reason is set on `BreakerInput.limitReason`.

Because quarter-hour buckets are used, a rolling 5 h window actually covers between 5 h and 5 h 15 min.

A limit clears by itself when the period moves on. Agents whose samples have no session id (Claude transcript fallback, engines with no reader) accrue nothing.

View types for screens exist (`TokenLimitRow`, `TokenLimitsView`, `tokenLimits.ts:113-124`) but no producer was found in `src/` (unverified whether the UI computes its own).

### 4.2 Per-agent cap (`src/shared/tokenCaps.ts`, `src/main/config.ts:1088-1099`)

`MAX_AGENT_TOKEN_CAP = 10_000_000_000`.

`setAgentTokenCap(agentId, tokenCap)` validates: non-empty agent id; `tokenCap` undefined (clear) or an integer in `(0, MAX_AGENT_TOKEN_CAP]`, otherwise throws `invalid agent token cap`. It re-reads the whole config from disk and merges the one key (read-modify-write in main, because the renderer holds a stale snapshot). IPC `config:setAgentTokenCap` (`src/preload/index.ts:917-918`).

Breaker check (`breaker.ts:399-405`): `workTokens(sample) > cap` -> trip with `token limit: <work> work tokens over the agent cap of <cap>`. The sample is cumulative since the collector's state was created, so an app restart or respawn resets the count toward zero and the cap effectively becomes "per app run / per agent run".

### 4.3 Temp-worker cap (`index.ts:7556-7576`)

`workerTokensUsed(workerId) = input + output + cacheRead + cacheCreation` (`index.ts:7415-7418`). When `used > tokenCap` the worker is marked `releasing`, result `token-cap`, the asker is informed, and the PTY is killed and torn down. Checked in the worker tick (about every 1.5 s per the surrounding comments). `defaultWorkerTokenCap` defaults to `0` = unlimited (`config.ts:565`).

---

## 5. The circuit breaker (`src/main/breaker.ts`)

### 5.1 Role

Policy only: it reads signals and returns decisions; `runBreakerBeat` enforces them. Purpose (header, `breaker.ts:4-5`): Claude Code has `--max-turns` but no dollar ceiling.

### 5.2 Constants and config

Defaults (`breaker.ts:86-92`):

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | master switch |
| `hardStop` | `false` | allow the `stopped` level; when false the ladder caps at `constrained` |
| `repeatedToolLimit` | `8` | consecutive identical tool calls |
| `errorStormLimit` | `5` | consecutive API errors |
| `tokenVelocityPerMin` | `60_000` | output tokens per minute |

Config type `CircuitBreakerConfig` (`config.ts:158-170`) plus `costCapUsd` and `agentTokenCaps` merged in at construction (`index.ts:791-794`). Config is read on every tick, so a settings change applies on the next beat.

Fixed constants (`breaker.ts:94-115`):

| Constant | Value | Purpose |
| --- | --- | --- |
| `COMPACT_GRACE_MS` | `5 * 60_000` | max exemption after PreCompact if PostCompact never arrives |
| `POST_COMPACT_GRACE_MS` | `90_000` | trailing exemption after PostCompact (the burst lands in the next beat's diff) |
| `PROGRESS_TOOL_WINDOW_MS` | `300_000` | how recent a distinct tool call, workspace change or human prompt must be to count as progress |
| `NO_PROGRESS_BEATS` | `2` | consecutive beats before the no-progress arm fires |
| `STALE_EVIDENCE_MS` | `300_000` | how long a quiet loop or error storm holds the level |
| `RESEND_COOLDOWN_MS` | `10 * 60_000` | minimum gap between two steer messages, and between two constrain messages, to one agent |

Beat period 30 s; progress window passed by the beat 300,000 ms (`index.ts:8109`).

### 5.3 Types

```ts
export type BreakerLevel = 'healthy' | 'steering' | 'constrained' | 'stopped';
export type BreakerCause = 'no_progress' | 'repeat_loop' | 'spend' | 'other';
export type BreakerAction = 'none' | 'steer' | 'constrain' | 'stop';

export interface BreakerState {
  agentId: string; level: BreakerLevel; reason: string; ts: number;
  cause?: BreakerCause;     // only while tripping
}
export interface BreakerDecision { state: BreakerState; action: BreakerAction; changed: boolean }
export interface BreakerInput {
  agentId: string;
  sample: AgentUsageSample | null;
  progressing: boolean;
  lastWorkAt?: number;
  limitReason?: string;
}
```

A second, older `BreakerState` without `cause` is declared in `telemetry.ts:61-66` and again in the renderer.

### 5.4 Inputs

Event-driven, from the hook server (`hookServer.ts:697-720`) and the collector:

| Call | Trigger | Effect |
| --- | --- | --- |
| `recordToolUse(agentId, toolName, toolInput)` | `PostToolUse` hook | Same key as last: `repeatCount += 1`. New key: `repeatCount = 1`, clears `loopJudged`, `errorCount`, `errorJudged`, stamps `lastDistinctToolAt`. Always stamps `lastRepeatAt`. |
| `recordError(agentId)` | collector `api_error` (`index.ts:808`) | `errorCount += 1`, stamps `lastErrorAt` |
| `recordUserPrompt(agentId)` | `UserPromptSubmit` hook | stamps `lastUserPromptAt` |
| `recordCompactStart(agentId)` | `PreCompact` hook | `compactingUntil = now + 5 min` |
| `recordCompactEnd(agentId)` | `PostCompact` or any `SessionStart` | if a compaction is in flight, `compactingUntil = now + 90 s`; otherwise no-op |

Tool key (`breaker.ts:261-283`): `"<toolName or ?>:" + sha256(JSON.stringify(toolInput, replacer))` where the replacer truncates any string longer than **4096** characters. Reasons recorded in the comment: serialising a whole Write body on every PostToolUse was a multi-MB allocation; an earlier `slice(0, 200)` key collided on Bash commands sharing a long preamble (#377) and constrained an agent that ran nine different measurements.

Per-beat inputs (`index.ts:2556-2630`). An agent gets a `BreakerInput` only when it is live, not an assistant, has a live PTY, and is **not the orchestrator** (the orchestrator still gets ledger rows but is skipped by the breaker, `index.ts:2612`).

- `sample = usageProvider.getAgentUsage(id)`.
- `progressing = (now - lastCoordinationAt(id) < 300 s) || (now - lastSpanAt < 300 s)`.
  - `lastCoordinationAt` = newest mtime of `<hive>/agents/<id>/inbox`, `inbox/.done`, `outbox`, `outbox/.sent`, `memory.md` (`index.ts:2401-2413`).
  - `lastSpanAt` = `ts` of the newest OTel tool span. This covers subagent tool calls that never reach the parent's PostToolUse hook.
- `lastWorkAt` = newest mtime of the agent's cwd and of `.git/index`, `.git/logs/HEAD`, `.git/FETCH_HEAD`, `.git/refs/remotes`, `.git/packed-refs` (`index.ts:2441-2454`).
- `limitReason` from `overLimits` (section 4.1).

### 5.5 Trip evaluation

`evaluate` (`breaker.ts:361-467`) checks arms in this order and returns at the first trip:

1. **Repeat loop** (`cause: 'repeat_loop'`). If `repeatCount >= repeatedToolLimit`:
   - `repeatCount > loopJudged`: set `loopJudged = repeatCount`, trip with `looping: <n>× identical tool call (<toolName>)`.
   - else if `now - lastRepeatAt < 300 s`: `holding = true`.
   - else reset `repeatCount` and `loopJudged` to 0.

   The arm trips only on a **new** identical call. Reason (`breaker.ts:146-153`): the count stays true while the agent does nothing, so an agent that obeyed a steer by stopping was constrained 30 s later and stayed pinned.
2. **Error storm** (`cause: 'other'`). Same three-way rule on `errorCount`, `errorJudged`, `lastErrorAt`. Reason `error storm: <n> consecutive api errors/retries`.
3. **Token limit for a period** (`cause: 'spend'`): `input.limitReason` present.
4. **Per-agent cap** (`cause: 'spend'`): section 4.2.
5. **Cost cap** (`cause: 'spend'`): this agent is the floor's top spender and the floor total is over `costCapUsd`. Reason `cost cap: floor total over $<cap> (top spender $<usd>)`. The top spender is computed in `tick` over the inputs' `sample.usd` (`breaker.ts:304-315`); only one agent is blamed per beat.
6. **Token velocity** (`cause: 'spend'`), only when a sample, a previous sample and `now >= compactingUntil`:
   - `dOut = sample.output - lastSample.output`
   - `dMin = max(sample.ts - lastSample.ts, nowMs - lastSampleAt) / 60_000`
   - if `dOut > 0 && dMin > 0` and `dOut / dMin > tokenVelocityPerMin`: trip with `token velocity <v>/min > <limit>/min`.

   The `max` exists because a sample's `ts` is when its last usage report landed; two reports seconds apart on either side of a beat made an ordinary turn read as several times its real rate (`breaker.ts:417-420`).
7. **No progress** (`cause: 'no_progress'`), evaluated only inside the same block and only when `dOut > 0 && dMin > 0` (the agent is producing output). Progress is any of: `input.progressing`, a distinct tool call within 300 s, `lastWorkAt` within 300 s, a human prompt within 300 s. Without any of them: if the previous no-progress beat was more than 300 s ago the counter is reset; then `noProgressBeats += 1`; at `>= 2` trip with `no-progress: generating tokens without coordinating (stale log/files)`. With progress the counter resets to 0.

If nothing tripped, the result is `{tripping: false, holding}`.

After evaluation, `tick` stores the sample as the next baseline (`lastSample`, `lastSampleAt`).

### 5.6 State machine

Per agent, in memory (`AgentBreakerState`, `breaker.ts:117-163`). `tick` (`breaker.ts:290-358`):

```
ceiling = hardStop ? 'stopped' : 'constrained'
if tripping:        target = min(level + 1, ceiling)      # one level per beat
else if !holding:   target = max(level - 1, 'healthy')    # recover one level per beat
else:               target = level                        # hold
```

- `changed = target !== level`.
- `reason`: the trip reason while tripping; `recovering — signals cleared` on a recovery step; otherwise the previous reason.
- `action` fires only on escalation: `steering -> 'steer'`, `constrained -> 'constrain'`, `stopped -> 'stop'`.
- Cooldown: a `steer` within 10 min of the last steer to that agent becomes `none`; likewise `constrain`. The **level still moves**. A `stop` is never suppressed. `lastSteerAt`/`lastConstrainAt` start at negative infinity.
- `state.cause` is included only while tripping.

Timeline for a continuous trip at 30 s beats: beat 1 healthy -> steering (steer message), beat 2 steering -> constrained (constrain message + toast), beat 3 constrained -> stopped (kill) only when `hardStop` is on.

With the breaker disabled every agent is reported `healthy` with action `none` (`breaker.ts:293-302`).

`levelFor(agentId)` feeds `fleet.json` and the agent directory.

### 5.7 What each action does (`index.ts:2644-2663`)

Every decision's `state` is sent to the live window on `control:breakerState`, every beat.

| Action | Effect on the agent |
| --- | --- |
| `steer` | `hive.send({ to: agentId, act: 'request', subject: 'Circuit breaker: steer', body }, 'breaker')`. Body: `Automated guardrail: <reason>. Re-check your approach — if you're looping or stuck, STOP repeating, summarize what you've tried, and ask god for direction.` It is an inbox message; delivery waits for the normal idle-only inbox wake. No toast. |
| `constrain` | Same mechanism, subject `Circuit breaker: constrain`, body `Automated guardrail escalated: <reason>. Stop active work now: switch to read-only/plan, write a short plan of your next step, and send it to god for sign-off BEFORE running more tools.` Plus a native toast `<name> constrained` (only when `notifications` is on). **Nothing is technically restricted**: no tool is gated, the agent is not paused, permission mode is unchanged. |
| `stop` | `ptyManager.kill(ptyId)` then `teardownPty(ptyId, 'guardrail')`, plus toast `<name> stopped by circuit breaker`. Teardown calls `breaker.forget(agentId)` (`index.ts:1481`), so the agent's breaker state is discarded and a respawn starts `healthy`. |

The sender id `breaker` is in `SYSTEM_SENDERS` (`index.ts:2512`), so breaker mail does not count as actionable mail for the orchestrator.

Renderer reaction (`src/renderer/src/hooks/useHive.ts:759-773`): `constrained` or `stopped` pins the agent's status to `looping` with the reason as its action text; `healthy` or `steering` clears the pin.

IPC `control:setBreakerState` (`index.ts:5765-5768`) lets any renderer rebroadcast an arbitrary state object on `control:breakerState`. It is a leftover from an interim design and is not validated.

### 5.8 Resets and persistence

- No persistence. All breaker state is lost on app restart.
- `forget(agentId)` on PTY teardown.
- Loop and error counters reset on a distinct tool call, or after 300 s of quiet once over the limit.
- No-progress counter resets on any progress beat or after a 300 s gap.

### 5.9 Stale documentation in code

- `config.ts:152-153` says the breaker "runs inside the heartbeat beat, so it only ticks when the heartbeat is enabled". It runs on its own always-on 30 s timer (`index.ts:8109`). The comment at `index.ts:7933-7934` repeats the stale claim.
- `test/breaker.test.cjs:201-207` configures `costCapTokens` and expects a reason starting `token cap: floor total`; neither exists in `breaker.ts`. Several test blocks in that file are duplicated (lines 209-330 and 395-440). Tests were not run for this document; whether the suite passes is unverified.

---

## 6. The human-in-the-loop control gate (`src/main/control.ts`)

### 6.1 What it is

An in-memory registry of per-agent operator flags that the hook server consults when answering a hook. Control rides the CLI's own hook-return protocol instead of typing into the PTY.

```ts
interface AgentControl {
  paused: boolean;
  halted: boolean;
  autoDeliveryPaused: boolean;
  gatedTools: Set<string>;
  steerQueue: string[];
}
export interface AgentControlSnapshot {
  paused: boolean; halted: boolean; autoDeliveryPaused: boolean;
  gatedTools: string[]; pendingSteers: number;
}
```

Defaults: everything false / empty. `MAX_PENDING_STEERS = 20`; when full the **oldest** note is dropped and a warning is logged. Each note is trimmed, ignored if empty, and cut to **10,000** characters (`control.ts:78-90`).

### 6.2 What each flag gates

| Flag | Hook boundary | Hook reply | Code |
| --- | --- | --- | --- |
| `halted` | **any** real hook (checked before everything except `Status`) | `{ "continue": false, "stopReason": "Halted by the operator from the floor." }` | `hookServer.ts:656-659` |
| `paused` | `PreToolUse` | `{ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Paused by operator — resume from the floor to continue.' } }` | `hookServer.ts:738-751`, `control.ts:112-118` |
| `gatedTools` has the tool | `PreToolUse` | same shape, reason `Tool <tool> is gated by the operator.` | same |
| `steerQueue` non-empty | `UserPromptSubmit` or `PostToolUse` | one note dequeued and placed last in `hookSpecificOutput.additionalContext` (order: style, identity, roster, goal, steer, joined by blank lines) | `hookServer.ts:757-761, 839-857` |
| `autoDeliveryPaused` | not a hook gate; read by queue/inbox delivery logic | - | `control.ts:107-109`, `useHive.ts:1088` |

Details:

- On a deny, the hook server also sends `control:approvalRequest` `{agentId, tool, reason}` to the renderer (`hookServer.ts:898-900`). Despite the name there is no approval round-trip; slow human approval is left to the CLI's native permission prompt (`control.ts:8-11`).
- `halted` is **not cleared** when it fires. Every later hook for that agent keeps returning `continue: false` until `resume()` or `unhalt()`.
- Steer delivery proof: the note is remembered against the payload; if the socket or response is already destroyed the note is put back at the front with `returnSteer` (`hookServer.ts:560-562`); when the reply has been written, `steerLanded` appends a log line `{kind:'pty-submit', source:'steer', chars, event, proof:'hook', outcome:'submitted'}` and sends `hive:steerLanded` `{agentId, tail}` (`hookServer.ts:904-907`).
- `resume(id)` clears `paused` and `halted`, keeps gates and steers. `unhalt(id)` clears only `halted`. `clearSteers(id)` empties the queue.
- `Status` (status line) payloads never hit the halt gate or the breaker (`hookServer.ts:610-651`).

Only engines whose hooks reach the hook server and that honour these reply shapes are controlled. Engines with no hook bridge (the code names cursor and copilot, `hookServer.ts:808-809`) cannot be paused, gated, steered or halted this way.

### 6.3 IPC surface (`index.ts:5769-5809`, preload `src/preload/index.ts:1490-1526`)

| Channel | Args | Returns |
| --- | --- | --- |
| `control:pause` | `agentId, on` | snapshot |
| `control:autoDelivery` | `agentId, paused` | snapshot; also persists the sorted id list to config `autoDeliveryPausedAgents` |
| `control:resume` | `agentId` | snapshot |
| `control:gateTool` | `agentId, tool, on` | snapshot |
| `control:steer` | `agentId, text` | snapshot; also fires analytics `message_sent` with surface `steer` |
| `control:halt` | `agentId` | snapshot |
| `control:unhalt` | `agentId` | snapshot |
| `control:snapshot` | `agentId` | snapshot or `null` |
| `control:approvalRequest` | event to renderer | `{agentId, tool, reason}` |
| `control:breakerState` | event to renderer | `BreakerState` |

Non-string agent ids return `null`. The voice/realtime layer calls the same registry directly (`index.ts:6718-6779`).

### 6.4 Transport and timeouts

`control.ts` has no timers. The relevant limits are in the hook path:

- Hook shim -> hive Unix socket (`HIVE_SOCK`), newline-delimited JSON, one frame per hook, frame limit `MAX_HOOK_FRAME_BYTES = 256 * 1024` (`hookServer.ts:41`). The shim trims its payload to stay under 200 KiB (`hive.ts:4950, 4960-4967`).
- Shim timeout: **5,000 ms** for a normal hook (then exits 0, which the CLI reads as "no decision"), **1,500 ms** for the status line (`hive.ts:4996, 5006`). A hook that times out therefore fails **open**: a paused agent's tool call proceeds.
- The hook server also has an HTTP listener (`hookServer.ts:560-565`); details are outside this scope.

### 6.5 Persistence

In memory only, except `autoDeliveryPaused`, which is restored at boot with `control.replaceAutoDeliveryPauses(readConfig().autoDeliveryPausedAgents ?? [])` (`index.ts:7835`). Pause, halt, gates and queued steers are lost on restart. Nothing removes a registry entry when an agent is archived (no `forget`), so the map grows by one small record per agent id ever touched.

---

## 7. Lifetime cost ledger

### 7.1 File and format

Path: `<hive>/cost-ledger.jsonl`. Written by `HiveManager.appendCostLedger` (`hive.ts:4434-4452`) with `appendFileSync`, one JSON object per line, errors swallowed:

```json
{"agent_id":"...","session_id":"...","ts":1765432100000,"input":0,"output":0,"cache_read":0,"cache_creation":0,"model":"claude-opus-4-8","usd":1.2345}
```

Each row is a **cumulative snapshot**, not an increment. The snake_case keys were chosen to match a reserved SQLite table (section 8.4). The file is at the hive root so per-agent memory mining never ingests it. It is committed with the hive's history as an append-only log (`src/shared/hiveRepo.ts:11, 75, 96`).

### 7.2 When a row is written

From the 30 s breaker beat (`index.ts:2573-2588`), for every live, non-assistant agent (the orchestrator included):

1. `sample = usageProvider.getAgentUsage(id)`.
2. Only when `sample.sessionId` is truthy. This excludes the Claude transcript fallback (which reports `''`). Reason (#56): a dead agent with a frozen transcript re-appended the identical row every 30 s; 2,417 duplicates were observed.
3. Only when `ledgerGate.admits(sample, { ignoreTs: provider === 'grok' })`.

`CumulativeSampleGate` (`usage.ts:128-147`) keeps, per agent, the signature of the last admitted sample:

```
[sessionId, input, output, cacheRead, cacheCreation, model, usd, ignoreTs ? '' : ts].join('|')
```

A sample whose signature equals the last one is dropped. Reason (`usage.ts:114-116`): an idle agent's aggregate is identical beat after beat; the ledger held 20,056 rows of which 688 were distinct. `ts` is part of the signature because on the OTel path it is the time of the last metric, so an identical row is byte-identical; Grok's `ts` is the file's write time and is ignored. `ledgerGate.forget(agentId)` runs on PTY teardown so a respawn's first sample is admitted.

The qwen `CostSample` path writes rows directly without the gate (section 1.8).

### 7.3 Why last-value is wrong, and the fold

`usd` on a sample is cumulative since the collector's in-memory state was created. An app restart empties the collector; the resumed agent keeps the **same session id** and its counter restarts near zero. Reading the last row therefore understates spend; on one live ledger the last value hid 59% of real spend (`costLifetime.ts:6-15`).

`CostLedgerTotals` (`costLifetime.ts:60-197`) recovers lifetime spend:

- State per key `"<agent_id>\t<session_id or ''>"`: `{ committed, peak }`.
- For each row with numeric `usd` (non-numeric counts as 0):
  - `usd < peak - EPS` (`EPS = 1e-9`): a reset. `committed += peak; peak = usd`.
  - `usd > peak`: `peak = usd`.
- Lifetime per agent = sum over that agent's keys of `committed + peak`.

Any decrease is a reset; a dollar threshold was rejected because real restarts drop from well under a dollar to zero (`costLifetime.ts:25-29`).

Incremental reading:

- `refresh(path)` returns immediately if a fold is running. Otherwise `fold`: `statSync` size; if `size < offset` the file was truncated or rotated, so all state is reset; if `size === offset` mark warm and return; else stream `[offset, min(size, offset + 8 MiB) - 1]` with `createReadStream` (`MAX_BYTES_PER_PASS = 8 * 1024 * 1024`).
- The trailing partial line is kept as bytes so a multi-byte character is never split.
- `warm` becomes true only when the offset has reached the file size. `usdFor(agentId)` returns `null` until warm, then the total or `0`.
- `refreshFully` loops up to 4096 passes.
- `lifetimeUsdFromLedger(text)` is a one-shot fold through the same private methods (used by tests).

Caller: `writeFleet` every 8 s (`src/core/fleet.ts:42`), fire-and-forget. `fleet.json` publishes per agent `usd` = lifetime when warm, else the session figure, and `sessionUsd` separately (`fleet.ts:49-67`).

The IPC `hive:agentDirectory` reports `usd` from the live sample only, not lifetime (`index.ts:5687`), so two surfaces disagree after a restart.

### 7.4 Retention and carry lines

The header of `costLifetime.ts` says the ledger "grows without bound"; that is no longer true. `src/shared/retention.ts:67-72` sets a policy `costLedger`: kind `bytes`, `max = 4 * 1024 * 1024`. `src/main/retention.ts:335-391, 523` trims it:

1. If the file is over 4 MiB, scan the last `2 * max` bytes for line boundaries and plan a cut so about the newest 4 MiB of whole lines are kept.
2. Collect the set of `(agent, session)` keys still present after the cut.
3. Fold the dropped region with `CostCarryFold` (`shared/retention.ts:342-411`), the same segment logic as the lifetime fold.
4. Write at the head of the new file one **carry line** per agent, then the last dropped line of every key that straddles the cut:

```json
{"agent_id":"<id>","session_id":"retention_carry","ts":<now>,"input":0,"output":0,"cache_read":0,"cache_creation":0,"model":"retention_carry","usd":<carried total>}
```

   For a straddling key only `committed` is carried (its open peak continues in the kept rows); for a key that ended in the dropped region `committed + peak` is carried. A previous carry line in the dropped region folds into the new one, so one agent never has two.
5. Rewrite through `<path>.retention-tmp`, append anything written during the trim (bounded by `MAX_CATCHUP_BYTES`), rename, restore atime/mtime. If the ledger shrank underneath, abort.

The 4 MiB cap is below the 8 MiB fold pass on purpose: after a trim the fold's saved offset is past the end, so it resets and refolds from zero instead of reading shifted bytes (policy `why`, `shared/retention.ts:71`). The sweep schedule is outside this scope (unverified).

### 7.5 How double counting is avoided, summarised

| Risk | Guard |
| --- | --- |
| Two agents share a cwd | transcript totals filtered by session id; OTel keyed by `agent.id` + `session.id` |
| Idle agent repeats its cumulative row | `CumulativeSampleGate` |
| Dead agent with a frozen transcript | fallback sample has `sessionId: ''`, rejected by the ledger gate |
| App restart resets the counter under the same session | reset-aware fold (`committed + peak`) |
| Ledger trimmed | carry lines under session id `retention_carry` |
| Torn last line | parsers consume only up to the last newline |
| Respawn under the same agent id | `telemetry.forgetAgent`, `engineUsage.delete`, scheduler epochs, `ledgerGate.forget` on teardown |
| Late async read after teardown | epoch check in the Codex and agy schedulers |

Not guarded: repeated `usage` on multiple transcript lines for one API response (section 1.3); a forged or cumulative-temporality OTLP export (section 14).

---

## 8. SQLite (`src/main/db.ts`)

### 8.1 Library, file, pragmas

- Library: **better-sqlite3** `^11.10.0` (`package.json:48`), synchronous, main process only.
- File: `<userData>/harness.db` (`db.ts:84`), next to `config.json`. A test may pass another path to the constructor.
- Opened at boot inside a try/catch: `persist.open()` (`index.ts:8284`); a failure is logged and every method becomes a no-op because `this.db` stays `null`. Closed on quit and on reset (`index.ts:6090, 6137`).
- Pragmas, in order (`db.ts:86-89`):

```
journal_mode = WAL
synchronous = NORMAL
busy_timeout = 5000
foreign_keys = ON
```

### 8.2 Schema (complete)

One migration exists. The literal SQL (`db.ts:55-69`):

```sql
CREATE TABLE IF NOT EXISTS kv (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,     -- JSON-encoded
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS command_history (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT NOT NULL,
  cwd      TEXT,
  text     TEXT NOT NULL,
  ts       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ch_agent_ts ON command_history(agent_id, ts DESC);
```

No other table, index, trigger or view exists. `sqlite_sequence` is created implicitly by `AUTOINCREMENT`. `foreign_keys = ON` has no effect because no foreign key is declared.

### 8.3 Migrations

`MIGRATIONS` is an ordered array; index N takes `PRAGMA user_version` from N to N+1. `migrate` (`db.ts:117-128`) runs each pending migration and its `user_version` bump inside one transaction. Rule stated in the header: never edit a shipped migration, only append. Current `user_version` after migration: **1**.

### 8.4 Reserved, not built

The comment at `db.ts:39-51` reserves future tables: `agents` and `message_queue` mirrors of renderer state, and

```
cost_ledger(id, agent_id, session_id TEXT, ts, input, output, cache_read, cache_creation, model TEXT, usd REAL)
```

with an index on `(agent_id, session_id, ts)`. None of this exists. Cost, tokens, telemetry, limits and history pages are **not** in SQLite.

### 8.5 Readers and writers

| Table | Statement | Caller |
| --- | --- | --- |
| `kv` | `SELECT value FROM kv WHERE key = ?` | `getKv` |
| `kv` | `INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at` | `setKv` |
| `command_history` | `INSERT INTO command_history (agent_id, cwd, text, ts) VALUES (?, ?, ?, ?)` | `addHistory` |
| `command_history` | `SELECT id, agent_id AS agentId, cwd, text, ts FROM command_history WHERE agent_id = ? ORDER BY ts DESC, id DESC LIMIT ?` (and the same without the `WHERE`) | `listHistory` |
| `command_history` | `SELECT id, agent_id AS agentId, cwd, text, ts FROM command_history WHERE text LIKE ? ESCAPE '\' ORDER BY ts DESC, id DESC LIMIT ?` | `searchHistory` |
| `command_history` | `DELETE FROM command_history WHERE id <= (SELECT id FROM command_history ORDER BY id DESC LIMIT 1 OFFSET ?)` | `trimHistory` |

`kv` keys in use:

| Key | Value | Where |
| --- | --- | --- |
| `window.bounds` | Electron `getBounds()` object | `index.ts:4227, 4333, 4339` |
| `triggers.context.lastRun` | `Record<string, number>` | `index.ts:2175, 2199-2200` |
| `triggers.webhook.heldTokens` | `Record<string, string>` | `index.ts:3560-3573` |

`getKv` returns `undefined` for a missing key or unparseable JSON.

`command_history` holds every prompt the person submits to an agent. IPC:

| Channel | Args | Behaviour |
| --- | --- | --- |
| `history:add` | `{agentId, cwd?, text}` | validates strings; trims text; ignores empty text or missing agent id; returns `{ok}` or `{ok:false, error}` |
| `history:list` | `agentId?, limit?` | newest first; default limit 100 |
| `history:search` | `query, limit?` | substring `LIKE` with `%`, `_`, `\` escaped; default limit 50 |

Limits are clamped to `[1, 1000]` (`db.ts:202-206`). Renderer writers: `store.ts:767`, `AgentDetailPanel.tsx:265`, `CommandCenterPanel.tsx:300`, `FullscreenTerminal.tsx:629`.

Row type returned:

```ts
export interface CommandHistoryRow { id: number; agentId: string; cwd: string | null; text: string; ts: number }
```

### 8.6 Retention

`COMMAND_HISTORY_LIMIT = 5000` rows (`shared/retention.ts:128-139`; five times the deepest page of 1000). `trimHistory` runs on open (to clear a backlog from before the cap existed) and after every insert. It trims by `id`, not `ts`, so a clock that stepped backwards cannot delete newer rows. `kv` has no retention.

Prompt text is stored **unredacted**, in plain text, with the cwd.

---

## 9. History service

Purpose: the per-agent History tab reads the CLI's own transcript file rather than terminal scrollback (which contains repaint and replay frames). Ported from `Prozzta/guppyos` commit `02d0d50b` (MIT), per the file headers.

### 9.1 Sources and file resolution (`src/main/historyService.ts`)

Supported providers: `claude`, `codex`, `antigravity`; a missing provider defaults to `claude`; anything else is `unsupported-provider` (`historyService.ts:146-149`).

Inputs are injected (`index.ts:6169-6182`):

```ts
export interface HistoryDeps {
  agent(agentId: string): { provider?: string; cwd?: string; sessionId?: string } | null;   // registry, own keys only
  transcriptPath(agentId: string): string | undefined;   // hook server's last transcript_path
  codexHomeFor(agentId: string): string | null;          // <hive>/agents/<id>/.codex for codex agents
  geminiHome(): string;
  redact?(text: string): string;                         // redactSecrets
}
```

Validation: agent id `/^[A-Za-z0-9_.-]{1,128}$/`; session id `/^[A-Za-z0-9_-]{1,128}$/`.

Every candidate path is used only when its `realpath` is inside the provider's own store (`realInside`, `historyService.ts:77-81`):

| Provider | Trusted roots | Lookup order |
| --- | --- | --- |
| Claude | `~/.claude/projects`, plus `$CLAUDE_CONFIG_DIR/projects` when set | 1. hook `transcript_path` (must end `.jsonl`, be a file, resolve inside a root). 2. `projectDir(cwd)/<sessionId>.jsonl` when cwd is absolute. |
| Codex | the agent's CODEX_HOME, plus the real paths of its `sessions` and `archived_sessions` | 1. rollout whose name ends `-<sessionId>.jsonl`. 2. hook path. 3. only when the agent has **no** session id: the newest rollout, flagged as a guess. |
| Antigravity | `<gemini home>/antigravity-cli/brain` | 1. hook path whose basename is `transcript.jsonl`. 2. `<brain>/<sessionId>/.system_generated/logs/transcript.jsonl`. |

`findCodexRollout(home, sessionId?)` walks exactly three directory levels (`sessions/YYYY/MM/DD`) and picks the matching `rollout-*.jsonl` with the newest mtime (`historyService.ts:116-144`).

History reads `transcript.jsonl` for Antigravity while the usage reader reads `transcript_full.jsonl`.

Cache: per agent `{ key, file, until? }` with `key = "<provider>|<sid>|<hookPath>|<cwd>"`. A file found by session id or hook path is kept until the key changes or the file disappears; a guess or a miss is kept **3,000 ms** (`NEWEST_GUESS_MS`).

### 9.2 Bounded line reader (`src/main/historyTail.ts`)

Defaults:

| Constant | Value |
| --- | --- |
| `HISTORY_CHUNK_BYTES` | 64 KiB |
| `HISTORY_BUDGET_BYTES` | 4 MiB read per request before stopping at the next line boundary |
| `HISTORY_MAX_LINE_BYTES` | 1 MiB; longer lines are skipped, never assembled or parsed |
| `HISTORY_SKIP_MAX_BYTES` | 64 MiB extra allowed to find the end of an oversized line |

```ts
export interface LineRef { offset: number; text: string }       // byte offset of the line start
export interface ScanResult { lines: LineRef[]; start: number; end: number; size: number; skipped: number; bytesRead: number }
```

Rules:

- Cursors are **byte offsets of line starts**. Lines split at `0x0A`; a trailing `\r` is dropped.
- An unterminated last line is never returned; the window's `end` stops before it.
- Growth is detected by **size**, not mtime (a Codex rollout's mtime can stay at creation time on Windows).
- `readLinesBackward(file, from, enough, limits)`: reads chunks backwards from `from` (or EOF), calls `enough(newestFirst)` after each completed line, stops when it returns true or the budget is spent.
- `readLinesForward(file, after, limits)`: one `fstat` and no read when the file has not grown.
- Resync: if a line is longer than `budget + skipMax`, the reader returns a cursor **inside** that line (the furthest byte scanned). A cursor whose preceding byte is not `0x0A` can only be such a cursor, so the next read starts in skip mode (`historyTail.ts:26-33, 78-84`).

All reads are synchronous (`openSync`/`readSync`) on the main thread.

`tailLines(path, n)` (`src/main/tailLines.ts`) is a separate, simpler helper: reads 64 KiB chunks backwards until it has seen `n + 2` newlines, drops a cut first line, returns the last `n` non-empty lines oldest first, `[]` on any error. It was added because `logTail` read the whole 2.3 MB `log.jsonl` every 3 to 5 seconds.

### 9.3 Normalisation (`src/main/historyNormalize.ts`)

Kept: user text, assistant text, and each tool **call** as one line. Dropped: tool output, thinking, token counts, snapshots, injected context.

Caps: message text `HISTORY_TEXT_MAX = 4000` characters (trimmed, then cut and suffixed with ` …`); tool line `HISTORY_TOOL_MAX = 240` (whitespace collapsed, cut to 239 plus `…`). Empty text produces no item. Item id = `"<line byte offset>.<index within line>"`.

Timestamps: a number above `1e12` is ms, otherwise seconds; a string goes through `Date.parse`.

Tool summary (`toolSummary`, `historyNormalize.ts:70-94`): `"<name>: <value>"` using the first non-empty of these argument keys, in order:

```
command, cmd, CommandLine, file_path, filePath, AbsolutePath, TargetFile, path,
notebook_path, pattern, Query, query, SearchPath, url, Url, skill, description,
prompt, subject, to, toolSummary
```

Arguments may be an object, a JSON string (Codex), or have JSON-encoded string values (agy; one level is unwrapped). A string array is joined with spaces. With no key match the whole JSON is used.

Claude (`normalizeClaude`, timestamp field `timestamp`):

| Record | Output |
| --- | --- |
| `type: 'system'`, `subtype: 'compact_boundary'` | system item `Conversation compacted` |
| `isSidechain`, `isMeta` or `isCompactSummary` true | nothing |
| `type: 'user'` | each text (string content, or `text` blocks) after removing `<system-reminder>...</system-reminder>`; text starting `<command-name>X</command-name>` becomes a system item `X`; text starting `<local-command-` is dropped; `tool_result` blocks are dropped |
| `type: 'assistant'` | `text` blocks -> assistant items; `tool_use` blocks -> tool items; thinking dropped |

Codex (`normalizeCodex`, timestamp `timestamp`, payload in `payload`):

| Record | Output |
| --- | --- |
| `event_msg` / `item_completed`, item `UserMessage` / `AgentMessage` | user / assistant item (content texts joined by newline) |
| item `CommandExecution` | tool `shell: <cmd>[ (exit N)]`; cmd = `parsed_cmd[].cmd` joined by ` ; `, else last argv element |
| item `FileChange` | tool `edit: <file keys>` |
| item `McpToolCall` | tool summary named `<server>.<tool>` |
| item `Extension` | `web search: <query>` when `kind == 'web.search'`, else the kind |
| item `ContextCompaction` | system `Context compacted` |
| `event_msg` / `user_message`, `agent_message` (legacy) | user / assistant item from `message` |
| `response_item` / `function_call` | tool summary |
| `response_item` / `local_shell_call` | tool `shell: <argv joined>` |
| `response_item` / `message`, reasoning, unknown | nothing |

Antigravity (`normalizeAgy`, timestamp `created_at`):

| Record `type` | Output |
| --- | --- |
| `USER_INPUT` | user item: content of `<USER_REQUEST>...</USER_REQUEST>` if present, else content with `<ADDITIONAL_METADATA>` and `<USER_SETTINGS_CHANGE>` blocks removed |
| `PLANNER_RESPONSE` | assistant item from `content` (system-reminder stripped); one tool item per `tool_calls[]` entry (`name`, `args`) |
| `CHECKPOINT` | system `Context checkpoint` |
| `GENERIC`, `SYSTEM_MESSAGE` | nothing |

### 9.4 Wire shape (`src/shared/history.ts`)

```ts
export type HistoryProvider = 'claude' | 'codex' | 'antigravity';
export type HistoryItemKind = 'user' | 'assistant' | 'tool' | 'system';

export interface HistoryItem {
  id: string; kind: HistoryItemKind; at: number | null;
  text: string; truncated?: boolean; offset: number;
}
export interface HistoryRequest { agentId: string; before?: number; after?: number; limit?: number }
export type HistoryUnavailableReason = 'no-agent' | 'unsupported-provider' | 'no-transcript' | 'unreadable';

export type HistoryPage =
  | { ok: true; provider: HistoryProvider; fileId: string; fileName: string;
      items: HistoryItem[]; start: number; end: number; atStart: boolean; size: number; reset?: boolean }
  | { ok: false; reason: HistoryUnavailableReason };

export const HISTORY_PAGE_DEFAULT = 150;
export const HISTORY_PAGE_MAX = 400;
export const HISTORY_TEXT_MAX = 4000;
export const HISTORY_TOOL_MAX = 240;
export const HISTORY_RETAIN_MAX = 600;
```

`fileId` = first 12 hex characters of `sha1(path.resolve(file))`. `fileName` is the basename only; the full path never reaches the renderer.

### 9.5 IPC and paging

One channel: `hive:history` (`index.ts:5648`) -> `historyService.page(req)`; never throws.

- `limit` clamped to `[1, 400]`, default 150. It counts **items**, not lines.
- `after` given (follow): if the file is smaller than `after`, answer `{items: [], start: 0, end: 0, atStart: false, size, reset: true}`; else `readLinesForward`.
- Otherwise (tail or older page): `readLinesBackward(file, before ?? null, ...)`, normalising each line as it is met and stopping once the item count reaches the limit.
- Every item's text passes through `redactSecrets` before leaving main.
- `atStart = (start === 0)`.

`historyService.resolve` is also used by main to stat the session file's mtime and to check for an open Claude turn (`index.ts:4932-4944`).

### 9.6 Renderer (`HistoryView.tsx`, `historyModel.ts`)

State is one contiguous byte window:

```ts
export interface HistoryWindow {
  fileId: string | null; provider: HistoryProvider | null; fileName: string;
  items: HistoryItem[]; start: number; end: number; atStart: boolean;
  live: boolean;                         // `end` is the file's live end
  unavailable: HistoryUnavailableReason | null;
}
```

- `applyTail(page)`: replaces everything, `live = true`, trimmed to 600 items from the oldest side.
- `applyOlder(w, page)`: valid only when `page.fileId === w.fileId && page.end === w.start`; prepends, then trims the **newest** items past 600 and sets `live = false` (following pauses until "Jump to latest" reloads the tail). Otherwise returns `'reload'`.
- `applyNewer(w, page)`: valid only when not `reset`, same `fileId`, and `page.start === w.end`; appends, trims the oldest. Otherwise `'reload'`.
- Trimming cuts at a **line** boundary (items sharing an `offset` stay together), so the next page neither repeats nor skips.
- Follow poll: every `POLL_MS = 2000` while mounted; skipped when a request is in flight or the window is not live; with no file yet it retries the tail (`HistoryView.tsx:33, 236-252`).
- `visibleRange(heights, scrollTop, viewport, overscan = 400)` virtualises the list.
- `clockOf(at)` prints local `HH:MM:SS`.
- Empty-state keys: `history.empty`, `history.unsupported`, `history.readFailed`.

### 9.7 Tool waterfall (`ToolWaterfall.tsx`, `hooks/useTelemetry.ts`)

Data: `ToolSpan[]` from `telemetry:spans` plus live `telemetry:event` pushes, and the agent's `AgentUsageSample`.

- Shows the last **60** spans. Bar width = `max(2, round(durationMs / maxDurationOfAllSpans * 100))` percent. Colour mint when `success && tool !== 'api_error'`, else coral.
- Header: `$<usd to 2 dp>`, fresh tokens = `input + cacheCreation`, cache tokens = `cacheRead` with `cacheFraction = cacheRead / (input + output + cacheRead + cacheCreation)`, model, total tokens.
- `useFleetTelemetry` keeps a sparkline of the last `SPARK_LEN = 14` total-token deltas and a tokens/min rate computed from the first sample seen to the latest (a session-long average, not a recent rate).

Spans exist only for Claude agents with live OTel. `ToolSpan.error` is never set by the collector, and no span ever has `tool === 'api_error'`, so those renderer branches are dead.

---

## 10. Integration activity (`src/main/integrationActivity.ts`)

Source of truth: the hive event log `<hive>/log.jsonl` (lines `{ts, ...event}` appended by `hive.appendLog`, `hive.ts:4411-4416`). There is no separate activity store.

IPC `integrations:activity` (`index.ts:5257-5264`): takes one key, returns up to `ACTIVITY_LIMIT = 50` items newest first. Key grammar (`src/shared/integrationActivity.ts:41`):

```
^(slack|webhook:[A-Za-z0-9._-]{1,80}|conn:[a-z0-9][a-z0-9-]{0,63}|secret:[A-Z0-9_]{1,64})$
```

Any other key returns `[]`.

Algorithm:

1. `readLogTail(path, ACTIVITY_TAIL_BYTES = 4 MiB)`: async read of the last 4 MiB, dropping the cut first line. Missing or unreadable -> `''`.
2. Needle prefilter: `"slack` for the slack key, otherwise `"<id>"` (the part after the colon). Lines without the needle are skipped before parsing.
3. Walk lines from the end; parse; `activityItemFor(raw, key, nameOf)` (in the shared module) decides whether the line belongs and builds the item; stop at 50.
4. Sort by `at` descending (corrects a clock that stepped back).

```ts
export interface IntegrationActivityItem {
  at: number;
  kind: 'in' | 'out' | 'error' | 'info';
  event: string;                              // locale key integrationActivity.<event>
  params?: Record<string, string | number>;
  agentId?: string;
}
```

Event codes and their params are enumerated in `ACTIVITY_EVENT_PARAMS` (`shared/integrationActivity.ts:53-104`): 17 Slack codes (`slackIn`, `slackInDm`, `slackInAnon`, `slackOut`, `slackOutFailed`, `slackStartedPolling`, `slackStartedSocket`, `slackStartedWebhook`, `slackFailed`, `slackRefused`, `slackStopped`, `slackTempNotQueued`, `slackConnected`, `slackDisconnected`, `slackRateLimited`, `slackNote`, `slackSetByAgent`), `agentChangeFailed`, 16 webhook codes (`webhookIn`, `webhookInTemp`, `webhookHeld`, `webhookApproved`, `webhookApprovedTemp`, `webhookDeclined`, `webhookDone`, `webhookRefusedAuth`, `webhookRefusedBody`, `webhookRefusedSize`, `webhookRefusedRate`, `webhookError`, `webhookAddedByAgent`, `webhookEditedByAgent`, `webhookSecretRotatedByAgent`, `webhookRemovedByAgent`), 10 connection codes (`connCall`, `connCallFailed`, `connUnreachable`, `connDenied`, `connNoKey`, `connBadRequest`, `connCallCut`, `connTestOk`, `connTestFailed`, `connTestUnreachable`), and `secretRead`, `secretMissing`.

Value sanitisation in the shared module: Slack ids `/^[A-Z0-9]{2,32}$/`, agent ids `/^[A-Za-z0-9._:-]{1,80}$/`, error codes `/^[A-Za-z0-9_ .:/-]{1,80}$/` else `unknown`, HTTP methods `/^[A-Z]{1,10}$/` else `OTHER`, status integer 100..999, agent display names stripped of control characters and cut to 60. An item never carries a key value, token, message body or URL with a query.

`refusalGate(windowMs = 10_000, max = 256)` (`integrationActivity.ts:104-119`): returns a function `(webhookId, status, now) => boolean` that allows at most one "refused" log line per webhook and status per 10 s, with an LRU map of at most 256 entries. Used as `webhookRefusalGate` (`index.ts:3724`) so a caller hammering a webhook with a wrong secret cannot grow the log by one line per request.

Limitation: only the last 4 MiB of the log is searched, and the log itself is trimmed to 4 MiB by retention (`shared/retention.ts`, policy `hiveLog`), so a quiet integration's history disappears when other events fill the log.

---

## 11. Product analytics (PostHog) (`src/main/analytics.ts`)

### 11.1 Client

- Library: `posthog-node` `^5.48.2` (`package.json:57`).
- Key and host are compile-time constants injected by electron-vite `define` (`electron.vite.config.ts:18-19`):

```ts
__POSTHOG_KEY__:  JSON.stringify(process.env.POSTHOG_KEY ?? ''),
__POSTHOG_HOST__: JSON.stringify(process.env.POSTHOG_HOST ?? 'https://us.i.posthog.com')
```

- Runtime host: `__POSTHOG_HOST__ || 'https://us.i.posthog.com'` (`analytics.ts:195`).
- Client options: `flushAt: 1`, `flushInterval: 10_000`, `disableGeoip: true`.
- With an empty key, or `DO_NOT_TRACK` set, `init` returns before creating a client or any file.

`init` is called once at app ready (`index.ts:8260-8264`) with `stateDir = app.getPath('userData')`, `appVersion = app.getVersion()`, `enabled = readConfig().telemetryEnabled !== false`. Config default is `telemetryEnabled: true` (`config.ts:573`).

### 11.2 Identity and local files

| File (in userData) | Content | Purpose |
| --- | --- | --- |
| `telemetry-install-id` | a `randomUUID()` plus newline | the PostHog `distinctId`; minted on first run |
| `telemetry-last-version` | the app version last run | detects a version change for `update_applied` |
| `updater.log` | the app's updater log (read only, last 128 KiB) | derives `via` |

If the state dir is unwritable, an ephemeral UUID is used for the session and `idPersisted` stays false, which suppresses `update_applied` (it would otherwise fire on every boot, `analytics.ts:170-174`).

### 11.3 Properties on every event

`track` (`analytics.ts:243-264`) builds:

```
app_version, os (process.platform), arch (process.arch),
$process_person_profile: false,
$ip: null,
+ allowlisted string properties for the event
```

`$ip: null` is sent because PostHog fills the IP from the connection only when the event does not carry one. The `posthog-node` library adds its own fields (the built files reference `$lib`, `$lib_version`, `$geoip_disable`); exactly which are attached per event is unverified.

Sanitisation: unknown event names are dropped; property keys not in the event's allowlist are dropped; non-string values are dropped. **Property values are not validated** in `track` (comment `analytics.ts:140-143` says so); closed enums are enforced at call sites or by TypeScript types.

`track` sends nothing when: no client, `enabled` false, `DO_NOT_TRACK` set (re-checked on every send), or the session has ended.

### 11.4 Every event

Found by grepping every call of `analytics.track`, `trackFeature` and `trackMessageSent` across `src/`.

| Event | Properties | Fires at |
| --- | --- | --- |
| `first_run` | none | `analytics.ts:228`, in `init`, when the install id was just minted |
| `update_applied` | `from_version`, `to_version`, `via` | `analytics.ts:229-232`, in `init`, once per version change |
| `app_launched` | none | `analytics.ts:233`, every `init` |
| `agent_spawn_attempted` | `provider` | `src/core/spawnAgent.ts:210`, every spawn request except the re-entry after an auto-install (`!opts.noAutoInstall`) |
| `agent_spawned` | `provider` | `src/core/spawnAgent.ts:796`, spawn succeeded |
| `agent_spawn_failed` | `provider`, `reason` | `src/core/spawnAgent.ts:265` and `:304` (`cli_missing`), `:307` and `:797` (`spawnFailReason(error)`) |
| `agent_install_started` | `provider`, `rung` | `src/core/spawnAgent.ts:299` |
| `agent_install_finished` | `provider`, `rung`, `outcome` | `index.ts:1871` (`agent_launched`: installer exit 0 and the binary is now available), `index.ts:1897` (`install_failed`) |
| `onboarding_completed` | `provider` | `index.ts:5356-5358`, in the config write handler when `onboardingComplete` goes false -> true; `provider = next.godProvider ?? 'claude'` |
| `message_sent` | `surface` | `index.ts:5035` (IPC `analytics:messageSent`, surfaces `terminal` and `composer` only), `index.ts:5591` (`hive:send` when `from === 'human'`, surface `hive`), `index.ts:5796` (`control:steer`, surface `steer`) |
| `feature_used` | `feature` | `index.ts:3042` and `:3398` (`slack_trigger`), `:3954` (`webhook_trigger`), `:4075` (`hire_install`) |
| `session_ended` | `duration_bucket` | `analytics.ts:285`, from `endSession()` at quit (`index.ts:8415`) |

Enums:

- `via`: `auto | manual | unknown`.
- `reason`: `cli_missing | cwd_missing | already_running | spawn_error`.
- `rung`: `npm | node-then-npm | native`.
- `outcome`: `agent_launched | install_failed`.
- `surface`: `terminal | composer | steer | hive`.
- `feature`: `slack_trigger | webhook_trigger | hire_install | voice_dictation`.
- `duration_bucket`: `<5m` (under 5 min), `5-30m`, `30m-2h`, `2-8h`, `8h+` (`analytics.ts:509-516`).
- `provider`: the value of `inferAgentProvider(...)`, the provider enum in `src/shared/agentProvider.ts:24-37`.

Renderer origin of the two renderer surfaces: `src/renderer/src/components/terminalPool.ts:519` (`submitted && !pasted`, at the Enter submit boundary, not per keystroke) and `MessageQueueComposer.tsx:142`. Preload exposes `trackMessageSent(surface: 'terminal' | 'composer')` (`src/preload/index.ts:666-667`), swallowing errors. Main re-validates with `isRendererMessageSurface` so the renderer cannot name `steer` or `hive` (which main counts itself) and cannot name an event.

`feature_used` is deduplicated per feature per process (`featuresSeen`). `message_sent` is not deduplicated.

### 11.5 `update_applied` details

`updateTransition(previous, current, firstRun)` (`analytics.ts:350-362`):

- `firstRun` -> no event.
- `current` must match `VERSION_RE = /^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}(?:-[0-9A-Za-z.]{1,32})?$/`.
- `previous === current` -> no event.
- Otherwise `{ from_version: previous if it matches VERSION_RE else 'unknown', to_version: current }`. A downgrade is reported as is.

The stamp is written **before** the event is sent (at-most-once). It is refreshed even when the user has opted out in the app, so turning analytics back on never back-fills a transition; it is not written under `DO_NOT_TRACK` or without a key.

`updateVia(logText, toVersion)` (`analytics.ts:439-485`): `unknown` when there is no log. Otherwise find the last line matching `update downloaded: <toVersion>` (not followed by a digit, dot or dash); none -> `manual`. Then the last later line containing `quitAndInstall requested by the user`; none -> `manual`. If the next line contains `quitAndInstall failed:` -> `manual`. If any later line contains `quitAndInstall cancelled by the user at the quit warning`, or a `native updater ready (current v<X>)` line names a version other than `toVersion` -> `manual`. Else `auto`. Since 0.6.0 the updater only notifies and no longer writes these lines, so every new transition reads `manual` (`analytics.ts:416-418`).

### 11.6 Opt-out

| Mechanism | Effect |
| --- | --- |
| Config `telemetryEnabled: false` | `track` sends nothing. Toggled live through the config write handler: `analytics.setEnabled(patch.telemetryEnabled)` (`index.ts:5352`). UI: Settings, General tab (`SettingsModal.tsx:424-428, 804-808`); onboarding checkbox writes `telemetryEnabled: shareStats` (`OnboardingWizard.tsx:244`). |
| Env `DO_NOT_TRACK` set to anything except `''` or `'0'` | No client, no id file, and re-checked at every send. |
| Build without `POSTHOG_KEY` | The module is a no-op. |

### 11.7 Quit

`endSession()` tracks `session_ended`, sets `sessionEnded`, awaits `client.shutdown()`. At quit it is raced against a **1,200 ms** timer (`index.ts:8413-8417`), so the final event can be lost.

### 11.8 What is never sent (by construction)

Prompts, transcripts, agent output, file paths, repo or branch names, hostnames, emails, account ids, API keys, raw durations, message text or length. This holds for the property **keys**; see 11.9 for value caveats.

### 11.9 Reconciliation with TELEMETRY.md

Each claim in `TELEMETRY.md` was checked.

| TELEMETRY.md claim | Code | Verdict |
| --- | --- | --- |
| Common properties are `app_version`, `os`, `arch` only | also `$process_person_profile: false` and `$ip: null` (both described in prose), plus whatever `posthog-node` adds (`$lib`, `$lib_version`, `$geoip_disable`, a timestamp, the distinct id) | Partial mismatch: the table says "only these"; SDK-added fields are not listed. |
| The 12 events and their properties | identical list in `EVENTS` (`analytics.ts:47-94`) | Match. A test also asserts the two lists are equal (`test/telemetry-message-count.test.cjs:269-286`). |
| `feature_used.feature` includes `voice_dictation` | declared in the type, **never fired**: no `trackFeature('voice_dictation')` call exists in `src/` | Mismatch (documented but dead). |
| `agent_spawn_attempted`: "Every time an agent spawn is requested" | skipped on the post-install relaunch | Minor wording mismatch; intended. |
| "Settings -> General -> Anonymous usage stats" | the toggle is in the General tab | Match. The comment in `analytics.ts:28` and `index.ts:5351` says "Settings -> Privacy", which is stale. |
| Opt-out "Takes effect immediately" / uncheck during onboarding | `init` runs at app ready with the default `true`, **before** the onboarding wizard is shown, so `first_run` and `app_launched` are already sent on a fresh install with an official key | Mismatch: an onboarding opt-out cannot stop the first two events. |
| "the property allowlist drops anything not in the tables" / "Nothing free-form" | keys are allowlisted; values are any string. `provider` is a closed enum in practice; `from_version` is regex-validated; `to_version` is `app.getVersion()` validated by regex | Holds in practice, not enforced centrally. |
| Random UUID in `telemetry-install-id`; deleted with app data | yes | Match. |
| `telemetry-last-version` stored | yes | Match. |
| `via` derived from `updater.log`, only one word leaves | yes | Match. |
| `$ip: null` and GeoIP disabled | yes | Match. |
| `DO_NOT_TRACK` any value other than `0` | also treats the empty string as unset | Match in substance. |
| Key injected only in release CI; forks are no-ops | key comes from the `POSTHOG_KEY` build env; whether release CI sets it was not checked | Mechanism matches; CI claim unverified. |
| `POSTHOG_HOST` build-time setting, default US cloud | yes | Match. |
| `session_ended` "On quit" | best effort, 1.2 s race | Match with a caveat. |
| "the code and this file are kept in lockstep ... hard allowlist" | true for event names and keys | Match. |

---

## 12. The context-window gauge

Two separate things share the word "context": the per-agent gauge on screen, and the compaction bar that decides when to compact.

### 12.1 Where the numbers come from

Primary (Claude only): the status line JSON, forwarded by the hook shim as a `Status` event (`hookServer.ts:634-649`):

```
tokens = context_window.total_input_tokens
limit  = context_window.context_window_size      (must be > 0)
```

Main stores `{tokens, limit, ts}` per agent (`contextById`) and sends `hive:contextUpdate` `{agentId, tokens, limit}` to the renderer. `total_input_tokens` is used as given; output tokens of the last turn are not added on this path.

Backfill (`useHive.ts:776-805`): first at 3 s, then every **15 s**, for each agent with a PTY whose `contextLimit` is still unknown:

- `ctx = hive:agentContext(agentId)` = `readContextTokens(lastHookTranscriptPath) ?? 0` (section 1.3; this formula adds output and both cache kinds).
- `known = hive:agentContextLimit(agentId)` = the last limit main saw.
- `hinted = /1m/i.test(model) ? 1_000_000 : 200_000`.
- `limit = known ?? max(hinted, ctx > 200_000 ? 1_000_000 : 0)`.
- A guessed limit is used only to compute `progress`; it is never stored (a stored 200k guess would misread a 1M window).

The two paths use different formulas for "context tokens" (status line input total vs. last-message input + output + cache). For engines other than Claude the status line does not exist; whether their hook payloads populate `transcriptPath` in a format `readContextTokens` understands is engine-dependent (it only understands Claude's record shape), so in practice the gauge is Claude-only.

`contextTokens` / `contextLimit` are not persisted in the renderer store (`store.ts:480-482`).

### 12.2 Formulas and thresholds on screen

`src/renderer/src/components/agentRow/ContextGauge.tsx`:

```ts
export const GAUGE_SEGMENTS = 8;
contextPercent(tokens, limit) = limit && tokens !== undefined ? Math.min(100, Math.round(tokens / limit * 100)) : null;
segmentsOf(pct)   = clamp(Math.round(pct / 100 * 8), 0, 8);
progress (store)  = clamp(Math.round(tokens / limit * 8), 0, 8);
```

| Element | Rule | Colour token |
| --- | --- | --- |
| Lit segments | `segments >= 7` | `--cth-coral` |
| Lit segments | `segments >= 6` | `--cth-lemon` |
| Lit segments | otherwise | the agent's accent `--cth-<accent>` |
| Unlit segments | - | `--cth-ink-100` |
| Percent text | `pct >= 88` | `--cth-coral` |
| Percent text | `pct >= 75` | `--cth-lemon` |
| Percent text | otherwise | `--cth-ink-500` |

The Command Center uses the same 88 / 75 thresholds on a continuous bar (`CommandCenterPanel.tsx:801-803`). With no session (`pct === null`) the card falls back to the stored 0..8 `progress`. In segment terms, lemon starts at about 69% (5.5 of 8) and coral at about 81% (6.5 of 8), which does not line up with the 75 / 88 text thresholds.

Other consumers: `fleet.json` and `hive:agentDirectory` publish `contextTokens`, `contextLimit`, `contextPct = round(tokens / limit * 100)` (`fleet.ts:72-74`, `index.ts:5690-5692`); the orchestrator's roster line carries `ctx NN%` per agent (`hookServer.ts:771-776`); the voice layer flags agents at `contextPct >= 70` (`src/renderer/src/realtime/tools.ts:622`); the shim prints `ctx <k>/<k> (<pct>%)` inside the CLI's own status line.

### 12.3 The compaction bar (`src/shared/contextBar.ts`)

```ts
export interface ContextReading { contextTokens?: number; contextLimit?: number; model?: string }
export const SMALL_WINDOW_TOKENS  = 200_000;
export const LARGE_WINDOW_TOKENS  = 1_000_000;
export const LARGE_CONTEXT_WINDOW = 500_000;   // at or above this, use the large-window bar
```

- `windowTokens(a)`: the reported `contextLimit` when finite and `> 0`; else `1_000_000` when the model name matches `/1m/i`; else `200_000`. These are the only two window sizes the app assumes; there is no per-model table.
- `barPctForWindow(size, rule)`: `size >= 500_000 ? rule.minContextPctLargeWindow : rule.minContextPct`.
- `pctToTokens(pct, size)`: `0` when `pct <= 0` or `size <= 0`, else `Math.round(pct * size / 100)`.
- `barTokens(a, rule) = pctToTokens(barPctForWindow(windowTokens(a), rule), windowTokens(a))`.
- `ruleBarTokens(rule) = { small: pct of 200k, large: pct of 1M }` for settings screens.
- `hasTokenReading(a)`: `contextTokens` is a finite number (0 counts).
- `compactsAtTurnEnd(a, rule)`: has a reading and `barTokens > 0`. Such an agent is checked when its turn ends; an agent without a reading stays on a timer.
- `atOrOverBar(a, rule)`: `barTokens > 0 && hasTokenReading && contextTokens >= bar`.

Default rules (`src/shared/triggers.ts:198-208`): compaction `minContextPct: 50`, `minContextPctLargeWindow: 30`, `everyMs: 2_400_000` (40 min, the fallback for engines with no count); clear rule disabled by default with `90` / `80` and `everyMs: 7_200_000`. So by default compaction is queued at 100,000 tokens on a 200k window and 300,000 tokens on a 1M window.

When `hive:contextUpdate` arrives the renderer re-checks the bar, because the count can land just after the Stop hook (`useHive.ts:857-859`).

---

## 13. Secret redaction and terminal reports

### 13.1 `redactSecrets(text)` (`src/shared/redactSecrets.ts`)

Non-strings return `''`; the empty string returns itself. Six passes, in order, each replacing with `[redacted]`:

1. PEM private keys:
   `/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g`
2. JWTs:
   `/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g`
3. Known prefixes:
   `/(?:sk-(?:ant-)?[A-Za-z0-9_-]{16,}|xox[bpaors]-[A-Za-z0-9-]{10,}|xapp-[A-Za-z0-9-]{10,}|gh[posru]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|AIza[A-Za-z0-9_-]{20,})/g`
4. Bearer tokens (label kept, replacement `$1 [redacted]`):
   `/\b(bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi`
5. Sensitive assignments (replacement `<key>=[redacted]`):
   `/\b((?:[a-z0-9]+[_-])*(?:api[_-]?key|secret[_-]?access[_-]?key|secret|token|password|passwd|pwd|access[_-]?token|refresh[_-]?token|client[_-]?secret|signing[_-]?secret|webhook[_-]?secret|auth[_-]?token|bot[_-]?token|private[_-]?key))["']?(\s*[:=]\s*)(["']?)[^\s"',}]{6,}\3/gi`
   The optional `prefix_` run lets `aws_secret_access_key=...` match; the optional quote after the key handles JSON (`"token":"..."`).
6. A known prefix cut off at the very end of the string (a truncated subject or preview):
   `/(?<![A-Za-z0-9_-])(?:sk-(?:ant-)?|xox[bpaors]-|xapp-|gh[posru]_|github_pat_|AKIA|AIza|eyJ)[A-Za-z0-9_-]{4,}$/`

Design stance (header): match credential **shapes**, never blanket-redact on entropy, so git SHAs, agent ids and paths survive; over-redaction is acceptable, leaking is not.

Not covered: Stripe keys (`sk_live_`, underscore), Google OAuth tokens (`ya29.`), GitLab (`glpat-`), npm (`npm_`), Hugging Face (`hf_`), Azure/GCP service-account JSON beyond the `private_key` field, connection strings with inline passwords (`postgres://user:pass@host`), basic-auth URLs, generic high-entropy strings, and values shorter than 6 characters.

Where applied: hive messages on their way to the voice layer (`hive.ts:3607`), every History item text (`historyService.ts:253`), and once in the renderer for the inbox "thinking" row (header comment). Not applied to: `command_history` rows, the hive `log.jsonl`, the cost ledger (which holds no free text), or OTel-derived data.

The regex battery is copied by hand into `test/voice-messages.test.cjs` because a `.cjs` test cannot import the TypeScript module (header "LOCKSTEP" note).

### 13.2 `isTerminalReport(data)` (`src/shared/terminalReport.ts`)

One function, one regex, anchored to the whole string:

```
/^(?:\x1b\[(?:[?>=]?[0-9;:]*[cn]|[0-9]+;[0-9]+R|\?[0-9;]*u|[IO])|\x1b\](?:4|10|11);[^\x07]*(?:\x07|\x1b\\))$/
```

It recognises replies a terminal emulator generates by itself while repainting a saved screen:

| Alternative | Sequence |
| --- | --- |
| `ESC [ [?>=]? digits c` | device attributes replies (DA1/DA2/DA3) |
| `ESC [ ... n` | device status report replies |
| `ESC [ row ; col R` | cursor position report |
| `ESC [ ? ... u` | kitty keyboard protocol flags reply |
| `ESC [ I` / `ESC [ O` | focus in / focus out |
| `ESC ] 4 / 10 / 11 ; ... BEL or ST` | OSC colour query replies (palette, foreground, background) |

Purpose (comment): such data is not a person's input and must never start a sleeping engine. The callers are in the PTY input path, outside this scope. Only a chunk consisting of exactly one report matches; two reports concatenated in one chunk do not.

---

## Problems and rebuild notes

### Measurement accuracy

1. **Codex and Antigravity cost is always $0.** Both schedulers ingest `usd: 0` (`codexUsage.ts:182`, `agyUsage.ts:181`), although `pricing.ts` has a Codex row. Ledger rows, lifetime cost, `fleet.json` and the dollar cap all under-report. Rebuild: price every engine's tokens in one place, or mark cost as "unknown" instead of zero.
2. **Seven providers have no usage reader at all** (kimi, gemini, opencode, crush, pi, copilot, cursor, custom). Caps and the breaker's spend arms silently do nothing for them. Rebuild: an explicit per-engine capability table (`tokens: live | file | none`, `cost: vendor | estimated | none`) that the UI and the breaker read, so "not measured" is visible.
3. **No dedup in the Claude transcript reader.** Usage is added per assistant line with no message or request id check (`transcript.ts:272-317`). Rebuild: key on `message.id` plus `requestId` and take the last value per key.
4. **Subagent usage differs by path.** The transcript fallback never reads `<session>/subagents/`; the OTel path sums any process that inherits the env. The two sources can disagree for the same agent.
5. **The collector assumes delta temporality** and adds every data point. Nothing sets a temporality preference in the injected env. A CLI or SDK change to cumulative export would multiply totals. Rebuild: set the preference explicitly and handle both, using `startTimeUnixNano` to detect resets.
6. **Stale, hard-coded price table.** One row per family, substring matching, every unknown model priced as Sonnet, one cache-write rate, no long-context tier (`pricing.ts`). Rebuild: a versioned, dated price file with exact model ids, an "unknown model" result instead of a default, and a visible "estimated" flag.
7. **Three definitions of "tokens"** are in use: all four kinds (temp-worker cap, fleet `tokens`), work tokens (period limits, per-agent cap), output only (velocity). The per-agent cap compares against a counter that resets on every app restart. Rebuild: one named metric per rule, with period accounting from a durable store.
8. **Context tokens have two formulas** (status line `total_input_tokens` vs. last-message input + output + cache) and window size is guessed from `/1m/i` in the model name when unknown.

### Robustness and performance

9. **Synchronous I/O on the Electron main thread**: transcript reads up to 1 MiB per file per beat, `statSync` storms for progress detection (11 paths per agent per beat), Grok `readFileSync` per agent per beat and per IPC call, the whole History reader (up to 4 MiB sync per request, polled every 2 s per open tab), `appendFileSync` for both ledgers, `better-sqlite3`, and `tokenUsage` load and flush. Rebuild: move file parsing to a worker thread or a sidecar process with an async API.
10. **Vendor internals as interfaces.** The app depends on Claude's project-key rule (already broke once, `transcript.ts:31-44`), Claude's status line `rate_limits` shape, Codex rollout `token_count` rows and the `codex app-server` JSON-RPC methods, agy's `transcript_full.jsonl` (verified on one 1.4.4 run), Grok's undocumented `unified.jsonl` log row and `usage.json`, and screen-scraping `opencode auth list`. Rebuild: isolate each in a versioned adapter with fixture tests per CLI version, and surface "format not recognised" to the user instead of reading zero.
11. **Everything live is in memory.** Collector totals, breaker state, control flags, usage-limit readings and `engineUsage` vanish on restart. The lifetime fold exists only to repair the counter reset. Rebuild: persist increments (not cumulative snapshots) to a database keyed by `(agent, session, source)` so lifetime, per-period and velocity queries are simple sums.
12. **Races around agent teardown.** A late OTLP batch can resurrect a dead session (`telemetry.ts:222-225`); Codex and agy need epoch counters to drop late reads. Rebuild: give each agent run a run id and attribute samples to runs, not to reusable agent ids.
13. **`tool_decision` is attached to the last span in the ring**, which is the previous tool call if the decision arrives before the result. `ToolSpan.error` is never set. Any log event whose name contains `error` counts toward the error storm.
14. **Duplicated logic and types**: three `AgentUsageSample` declarations, two `BreakerState`, two `normalizeModel`, two tail readers plus three more ad hoc tail reads (`usageLimits.readTail`, `integrationActivity.readLogTail`, `analytics.readUpdaterLogTail`), two cost folds (`costLifetime.ts` and `shared/retention.ts`), the same percent helpers in `limitsText.ts` and `limitsView.ts`, and the redaction regexes copied into a test. Stale comments refer to `telemetry.ingestAgentUsage`, `realtimeCost.ts`, "Settings -> Privacy", and a breaker that "only ticks when the heartbeat is enabled". `StubUsageProvider` is dead code. `test/breaker.test.cjs` references a removed `costCapTokens` option.
15. **Codex rollout tail is read twice per hook burst** (usage, then rate limits) and the Codex limits freshness check mixes file timestamps with wall-clock time.

### Safety and enforcement

16. **The breaker's `constrain` level enforces nothing.** It is an inbox message asking the agent to switch to read-only; no tool is gated and the agent is not paused, even though `ControlRegistry` could do both. `steer` is also inbox mail delivered only when the agent is idle, which is the opposite of when a looping agent needs it. Rebuild: route steer through the hook `additionalContext` path and make constrain a real tool gate.
17. **Hook-based control fails open.** The shim exits 0 after 5 s; a slow main process lets a paused agent's tool call through. `halted` is never auto-cleared. Engines without a hook bridge cannot be controlled at all. Control state is not cleaned up on archive.
18. **The orchestrator is exempt from the breaker** (`index.ts:2612`), and the office limit can only blame a managed agent, so an orchestrator that burns the budget causes some other agent to be steered.
19. **The loopback collector is unauthenticated.** Any local process can POST forged metrics for any `agent.id`, which can inflate cost, trip the breaker, and with `hardStop` kill an agent; forged `tool_result` logs can fake progress. Rebuild: a per-agent bearer token in `OTEL_EXPORTER_OTLP_HEADERS`, checked by the collector.
20. **`control:setBreakerState` and `telemetry:usageLimits` accept unvalidated renderer input.** `hive:agentUsage` still exposes the unfiltered whole-directory sum that caused the D11 misattribution.
21. **The live-count guard kills Claude agents** when the user's own Claude settings redirect or disable OTel. This couples "the agent may run" to "our collector receives its metrics". Rebuild: degrade to the transcript reader with a visible warning instead of stopping work.

### Privacy

22. **Analytics opt-out cannot precede the first events.** `first_run` and `app_launched` are sent at app ready, before onboarding shows the checkbox (`index.ts:8260-8264`). Rebuild: do not initialise the client until onboarding has recorded a choice.
23. **Property values are not centrally validated**, only keys. `voice_dictation` is documented but never fired. SDK-added properties are not listed in `TELEMETRY.md`. `session_ended` races a 1.2 s timer.
24. **Prompts are stored in plain text** in `command_history` with their cwd, unredacted, up to 5,000 rows, with no user-facing clear action found in the scoped code. The cost ledger and `token-usage.json` live in the hive folder; the ledger is committed to the hive's git history, so agent ids, session ids, models and spend travel with any hive that is shared.
25. **Redaction is shape-based and narrow** (section 13.1 lists the gaps) and is applied on only two paths. History text is redacted; the same transcripts' tool-call one-liners can still carry secrets in forms the patterns miss (for example a password inside a URL in a `command`).
26. **Limits attribution across accounts.** The newest Claude status-line reading wins for the whole app; with agents signed in to different accounts the chip shows one account's limits labelled only by `fromAgent`.

### What a rebuild should do differently, in short

- One usage pipeline: per-engine adapters emit **increments** with `(runId, agentId, sessionId, source, model, tokens by kind, cost, costKind)` into a single SQLite table; lifetime, per-period, velocity and per-run views are queries. Drop the JSONL ledger, the carry-line trim, the quarter-hour JSON file and the reset-detecting fold.
- One shared type package for samples, spans, breaker state and limits, imported by main, preload and renderer.
- A capability matrix per engine that drives both enforcement and UI, so unmeasured engines are labelled, not zero.
- Authenticated loopback ingestion; explicit OTLP temporality.
- File parsing off the main thread; a single tail-reader utility.
- A breaker whose levels map to real controls (context injection, tool gate, pause, kill), persisted across restarts, with the orchestrator included under separate thresholds.
- A dated, exact-id price table with an explicit "estimated" marker and an "unknown" outcome.
- Analytics initialised only after consent is recorded, with value-level validation in `track`.
