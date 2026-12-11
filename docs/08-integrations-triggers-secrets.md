# 08. External integrations, triggers and secret handling

Scope: how the outside world reaches the office (schedules, webhooks, Slack, context triggers), how agents reach outside services (integration broker, `gh`), and how credentials are stored and handed out.

Conventions used here:

- `file:line` references are to the tree as read on 2026-12-11. Line numbers in `src/main/index.ts` (about 8,400 lines) drift quickly; treat them as "near".
- `<userData>` is Electron's `app.getPath('userData')`. `<hive>` is the on-disk hive root. `god` is the orchestrator's mailbox id.
- "Unverified" marks a claim I could not confirm in code.
- No secret values appear in this document, only formats.

Two corrections to assumptions that may be circulating:

1. The secret store does **not** use libsodium. It uses AES-256-GCM from `node:crypto`, with the store key wrapped by Electron `safeStorage`. `libsodium-wrappers` and `localtunnel` are listed in `package.json` (lines 52-53) but nothing under `src/` or `resources/` imports them.
2. There is no Slack SDK (no bolt). All three Slack transports are hand-written on `node:http`, `node:https` and a WebSocket.

---

## 1. Map of the subsystem

| Concern | Main files |
|---|---|
| Trigger contract and modes | `src/shared/triggers.ts`, `src/shared/webhookTrigger.ts`, `src/shared/inboundWebhook.ts` |
| Schedules | `src/main/automationArming.ts`, `src/shared/weeklySchedule.ts`, `src/main/config.ts` (`ScheduledMission`), `src/main/index.ts` ~2030-2215 |
| Inbound webhook server | `src/main/webhook.ts`, `src/main/serviceWebhooks.ts`, `src/main/tunnel.ts`, `src/main/index.ts` ~3517-3992, 6467-6660 |
| Trigger ledger | `src/main/triggerHistory.ts` |
| Slack | `src/main/slack.ts`, `slackPoller.ts`, `slackSocket.ts`, `slackInbound.ts`, `slackStartRetry.ts`, `slackHistory.ts`, `slack-trigger.cjs`, `slack-poll.cjs`, `src/core/slackFiles.ts`, `src/shared/slack*.ts`, `resources/md-slack-reply.cjs`, `src/main/index.ts` ~2767-3515, 6233-6354 |
| Receiver selection | `src/shared/responder.ts`, `src/main/inboundTemp.ts` |
| Integration catalogue and broker | `src/shared/integrations.ts`, `src/shared/integrationList.ts`, `src/main/integrations.ts`, `integrationBroker.ts`, `integrationIpc.ts`, `brokerAccess.ts`, `src/core/integrationTest.ts` |
| Agent self-service | `src/main/connectionRequests.ts` |
| Secrets | `src/core/secrets.ts`, `src/core/sealedSecrets.ts`, `src/main/sealedStore.ts`, `src/main/agentSecrets.ts`, `src/main/keyCheck.ts`, `src/shared/customSecrets.ts`, `src/shared/redactSecrets.ts`, `resources/md-secret.cjs` |
| GitHub | `src/main/github.ts`, `src/shared/githubToken.ts`, `src/shared/gitConnection.ts` |
| Activity log view | `src/shared/integrationActivity.ts` |

Everything runs in the Electron main process. The renderer only calls IPC.

---

## 2. Triggers

A trigger is anything that produces work without a person typing into a terminal. There are four live kinds plus one removed kind:

| Kind | Source | Becomes |
|---|---|---|
| Schedule ("mission") | timer in main | a hive `request` message, a temp spawn request, a heartbeat, or a compact signal |
| Webhook | HTTP POST on the webhook server | a kanban card plus a hive `request` (or temp), possibly after human approval |
| Slack | one of three transports | a renderer-queued prompt for god or an agent, or a temp spawn request |
| Context | timer in main plus pressure gate in renderer | `/compact` or `/clear` behaviour in live terminals |
| Org (removed in 0.5.3) | n/a | `TriggerHistoryEntry.source` still allows `'org'` and `dispatchWebhookWork` still has an `origin: 'org'` branch (`triggers.ts:384-386`, `index.ts:3620`). Dead code path. |

### 2.1 Trigger modes (webhooks only)

`src/shared/triggers.ts:30-52`

```ts
type TriggerMode = 'strict' | 'allow-all' | 'communication-only';
const DEFAULT_TRIGGER_MODE = 'strict';
type InboundKind = 'communication' | 'directive';
isAutoAllowed(mode, kind): boolean
//  allow-all           -> true
//  communication-only  -> kind === 'communication'
//  strict              -> false (every message waits for a person)
```

`kind` is whatever the caller put in the JSON body, else `classifyInboundKind(message)` (`triggers.ts:62-70`): a regex heuristic that returns `communication` only when the text starts with a question word, ends with `?` and contains no imperative verb; otherwise `directive`. Because the caller's own declaration wins (`index.ts:3753`), `communication-only` is advisory, not a control: any caller holding the endpoint secret can send `"kind":"communication"` with a directive body and be auto-allowed.

An endpoint that vanished between request and lookup falls back to `strict` (`index.ts:3750`).

### 2.2 Schedules (missions)

Schema, `src/main/config.ts:39-76`, stored in `config.json` under `missions`:

```ts
interface ScheduledMission {
  id: string;
  label: string;
  intervalMs: number;                 // kept even when weekly is set
  weekly?: { days: number[]; minute: number; zone?: string };
  to: string;                         // agent id, 'god', 'temp', or 'temp:<agent id>'
  body: string;
  enabled: boolean;
  autoCompact?: boolean;
  lastFiredAt?: number;               // owned by the scheduler
  kind?: 'dispatch' | 'heartbeat' | 'compact';   // absent = dispatch
  quietThresholdMs?: number;          // heartbeat only
  createdBy?: string;                 // agent that created it via a connection request
}
```

Built-ins (`config.ts:95-133`):

- `heartbeat`: label "Floor heartbeat", `intervalMs` 120_000, `to: 'god'`, `quietThresholdMs` 300_000, shipped disabled.
- `compact-maintenance`: `kind: 'compact'`, `intervalMs` = `DEFAULT_CONTEXT_TRIGGER.compact.everyMs` (2_400_000 = 40 min), empty `to`/`body`, shipped disabled, reappears disabled if deleted.
- The hourly `ops-standup` mission is no longer seeded since 0.5.6; default `missions: []` (`config.ts:568`).

Weekly format, `src/shared/weeklySchedule.ts:30-37`:

```ts
interface WeeklySchedule {
  days: number[];   // 0..6, 0 = Sunday
  minute: number;   // minute of day, 0..1439
  zone?: string;    // IANA zone; absent = this computer's zone
}
```

- `normalizeWeekly` dedupes and range-checks (104-116).
- `nextWeeklyFireMs` / `previousWeeklyFireMs` / `weeklyDelayMs` (165-207) compute slots through `Intl` so DST is handled per zone.
- `WEEKLY_CATCHUP_MS` = 6 h (54): a slot missed by less than this (sleep, app closed) fires once on arm.
- `WEEKLY_EARLY_WAKE_MS` = 5_000 (61): tolerance for a timer that wakes slightly early.

Arming, `src/main/automationArming.ts`:

- `createMissionScheduler().sync()` clears every timer, then arms each enabled mission.
- `kind: 'heartbeat'` goes to a separate adaptive beat (documented with the runtime, out of scope here).
- Weekly: `setTimeout` to the next slot, fire, re-arm; a `justFired` guard prevents a tight loop when the clock lands exactly on the slot (171-180).
- Interval: first delay is `intervalMs − (now − lastFiredAt)` clamped at 0, then `setInterval(intervalMs)` (185-190). So a mission that was due while the app was closed fires once at start.
- `missionsArmingKey` (70-76) is a digest of the arming-relevant fields and deliberately excludes `lastFiredAt`, so stamping a fire does not re-arm.
- `mergeSavedMissions` (88-96): a save coming from the renderer keeps the newer `lastFiredAt` of the two copies.
- `startArmingWatch` (205-293): re-checks on every config write, on a 2_000 ms stat poll of `config.json` (`ARMING_POLL_MS`), and whenever a list IPC is read. The same check calls `reconcileWebhookServer`. The poll exists because another process (a second "floor" window process, or an agent's connection request) can rewrite `config.json`.
- On power resume and screen unlock, schedules are re-armed and missed missions catch up once (`index.ts` ~8294-8300).

Firing, `fireMission` (`index.ts` ~2090-2129):

1. `kind: 'compact'` → only `emitContextTrigger('compact', rule)`; no message.
2. Otherwise resolve `to`. A temp value (`temp` or `temp:<id>`) → `queueTempFor({ source: 'mission', id, title: label, message: body, cloneOf })`.
3. Otherwise `hive.send({ to, act: 'request', subject: m.label, body: m.body }, 'scheduler')`. The sender id is the literal string `scheduler`.
4. If `autoCompact` is set, also emit the compact signal.
5. Stamp `lastFiredAt`, write config, send `missions:updated` to the renderer.

IPC: `missions:list`, `missions:save` (`index.ts:5811-5815`). Both the UI and agents save through `storeMissions` (`index.ts:6189`).

Missions are not written to the trigger history ledger. The only record of a fire is the hive message and `lastFiredAt`.

### 2.3 Context triggers

`src/shared/triggers.ts:90-211`

```ts
interface ContextRule {
  enabled: boolean;
  everyMs: number;                    // clamped 60_000 .. 86_400_000 on save
  minContextPct: number;              // 0..100, normal windows
  minContextPctLargeWindow: number;   // 0..100, ~1M-token windows
  message: string;                    // max 4000 chars (CONTEXT_MESSAGE_MAX)
  force?: boolean;
}
interface ContextTriggerConfig { compact: ContextRule; clear: ContextRule; switchClear: ... }
```

Defaults: compact enabled, every 2_400_000 ms, 50% / 30%; clear disabled, every 7_200_000 ms, 90% / 80%.

Division of labour: main owns the cadence (`createContextTriggerTimer` in `src/core/contextTriggerTimer.ts`, last-run times persisted in the kv store under `triggers.context.lastRun`), and sends `trigger:context { action, rule }` to the renderer. The renderer applies the pressure gate per agent (it is the side that knows each terminal's context fill) and types the command. A compact mission and the context timer both go through `emitContextTrigger` (`index.ts:2193`).

Bug history worth keeping: an older parameterless `mission:autoCompact` event was sent alongside and ran with the default rule, so agents under the user's threshold but over the default were compacted anyway (`index.ts:2189-2192`). One path only.

IPC: `triggers:getContext`, `triggers:setContext` (`index.ts:6426-6436`). A message over the cap is refused, not truncated.

### 2.4 Receiver selection

`src/shared/responder.ts`

```ts
type Receiver = { kind: 'agent'; id: string } | { kind: 'temp'; cloneOf?: string };
resolveReceiver(configured, activeIds, cloneableIds, godId): Receiver
resolveWebhookReceiver(endpointTo, webhookDefault, activeIds, cloneableIds, godId): Receiver
```

- Configured value forms: empty (orchestrator), an agent id, `temp`, or `temp:<agent id>` (a temp cloned from that agent).
- An agent id that is not currently able to take mail falls back to `god`. A `temp:<id>` whose source is not cloneable becomes a plain temp (unverified detail; see lines 47-53).
- Cloneable = registered, not archived, not god, not the assistant, not itself a temp (`cloneableIdsOf`, line 72).
- `INBOUND_TEMP_WAIT_MS` = 120_000: how long a queued temp request waits for a free temp slot before its `fallback` mail is sent to the orchestrator. `MAX_TEMPS_PER_AGENT_DEFAULT` 2, max 4.

Three settings feed this:

| Setting (config.json) | Used by |
|---|---|
| `responder` | Slack (and nominally "every inbound channel") |
| `webhookResponder` | webhook endpoints with no `to` of their own |
| `webhookTriggers[].to` | that endpoint |
| `missions[].to` | that mission |

Temp path, `src/main/inboundTemp.ts`: writes `<hive>/spawn-requests/<requestId>.json` (tmp + rename):

```ts
interface InboundSpawnRequest {
  id: string;                 // '<source>-<sanitised id>', max 64 chars
  origin: 'inbound';
  source: 'slack' | 'webhook' | 'mission';
  objective: string;          // subject + blank line + body
  cwd: string;
  name: string;               // '<Label>: first words', max 28 chars
  cloneOf?: string;
  slack?: { channel: string; thread_ts: string };
  taskId?: string;
  fallback: { subject: string; body: string };
  isolate: true;              // gets its own git worktree when cwd is a repo
  queuedAt: string;
}
```

Worker id is `worker-<requestId>`. A request id already present in the folder, `.done/` or `.failed/` is not queued again. The spawn-request watcher (other document) polls the folder.

Temp working folder: the clone source's cwd if it exists; else `slackTempCwd` from config; else the newest live non-god agent's cwd; else `harnessHome`; else the OS home directory (`index.ts:3216-3263`).

### 2.5 Trigger history ledger

`src/main/triggerHistory.ts:43-153`, file `<userData>/trigger-history.json`.

```ts
interface TriggerHistoryEntry {          // shared/triggers.ts:395-413
  id: string;
  at: number;
  source: 'webhook' | 'org';
  sourceId: string;                      // endpoint id
  sourceName?: string;
  direction: 'inbound' | 'outbound';
  peer: string;                          // body.from, else endpoint name, else id
  title?: string;
  body: string;                          // full message text
  kind: 'communication' | 'directive';
  decision?: 'auto-allowed' | 'pending' | 'approved' | 'rejected';
  taskId?: string;
  correlationId?: string;                // 16 hex chars, pairs request and reply rows
}
```

- Newest first, capped at `TRIGGER_HISTORY_LIMIT` = 500, whole file rewritten on every append.
- Plain JSON, no explicit file mode, bodies stored in full. No secret or token is written; the capability token is stored only as a SHA-256 digest elsewhere (see 3.5).
- Patchable fields: `decision`, `taskId`, `correlationId`, `title`. `clear(source?)`.
- Outbound rows are written by a 5 s poll of the kanban (`pollWebhookDoneTasks`, `index.ts:3850-3887`): any `done` card with a `webhook` stamp or a `webhook-` id that has an inbound row and no outbound row gets one, with `body` = the card's `result` or `(finished with no result recorded)`. Seeded from the ledger at start, so a card finished while the app was closed is still paired.

IPC: `triggerHistory:list`, `triggerHistory:clear`, `triggerHistory:decide`; event `triggerHistory:updated`.

Only webhooks write this ledger. Slack has its own (`slack-history.json`), schedules have none.

---

## 3. Inbound webhooks

### 3.1 Endpoint config

`src/shared/triggers.ts:222-283`, stored in `config.json` under `webhookTriggers`:

```ts
interface WebhookTrigger {
  id: string;            // URL path segment, ^[A-Za-z0-9._-]{1,64}$
  name: string;
  secret: string;        // stored in config.json in plain text
  enabled: boolean;
  mode: TriggerMode;
  schema: string;        // JSON Schema text for the body
  createdAt: number;
  prompt?: string;       // standing instruction, max 2000 chars
  guardrails?: boolean;  // prepend the default guardrail text
  source?: 'custom' | 'github' | 'linear' | 'telegram';
  events?: ('pull_request' | 'issues' | 'checks_failed' | 'push')[];  // github only
  to?: string;           // ^(temp:)?[A-Za-z0-9._-]{1,80}$
  description?: string;  // max 200 chars
  auth?: 'header' | 'bearer' | 'hmac';   // custom only; absent = header
}
```

`sanitizeWebhookTrigger` (`src/shared/webhookTrigger.ts`): blank fields fall back to the previous record, an endpoint with no secret cannot be enabled, duplicate ids are dropped (`storeWebhooks`, `index.ts:6476-6489`). Secrets are minted as `randomBytes(32).toString('hex')` (64 hex chars) by `webhooks:generateSecret`. Agent-created ids look like `wh-<base36 time>-<6 hex>`.

Default schema (`triggers.ts:367-382`): object, `required: ['message']`, properties `message`, `title`, `kind`, `from`. `validateAgainstSchema` (427-477) supports only `type`, `required`, `properties`, `enum`; a schema that does not parse or uses anything else is treated as "accept".

A legacy single-endpoint shape (`webhookEnabled`, `webhookSecret`, `webhookPort`) is migrated to an endpoint with id `legacy` named "Default webhook"; the legacy IPC channels (`webhook:start/stop/status/generateSecret/setConfig`) are shims over it (`index.ts:6608-6660`, `config.ts:762-790`).

### 3.2 Server

`src/main/webhook.ts`. One `node:http` server and one tunnel serve every enabled endpoint.

- Port: `config.webhookPort` if > 0, else `WEBHOOK_DEFAULT_PORT` = 3849 (`index.ts:3535`).
- `server.listen(port, cb)` is called with no host (`webhook.ts:331`), so it binds every interface, not loopback.
- `EADDRINUSE` → retry on port 0 (OS-assigned) and report `movedFrom` (278-314). A local caller using the configured port breaks for that session; tunnel callers are unaffected.
- Only endpoints with `enabled && secret` are loaded into the server (`enabledWebhookEndpoints`, `index.ts:3540`). `setEndpoints` swaps the set live without a restart, so adding or revoking one endpoint never changes the tunnel URL (233-246).
- `start()` returns `ok:false` both when the port never bound and when the port bound but the tunnel failed. In the second case the server stays up and must stay referenced so it can be stopped (`index.ts:3944-3947`). The Slack server had exactly this bug: the instance was dropped, kept the port, and every later start failed with `EADDRINUSE` until restart (`index.ts:3027-3033`).

Routes:

| Method and path | Meaning |
|---|---|
| `POST /<id>` | deliver a message to endpoint `<id>` |
| `POST /` | deliver to endpoint `legacy` |
| `GET /<id>` (or `GET /`) | poll status with a capability token, in header `x-md-webhook-token` or query `?token=` |
| any nested path | 404 |
| any other method | 405 |

Limits and constants (`webhook.ts:154-183`):

| Constant | Value |
|---|---|
| `MAX_BODY_BYTES` | 1 MB |
| `TUNNEL_START_TIMEOUT_MS` | 10_000 |
| `RATE_LIMIT` | 120 requests per minute, whole server |
| `PER_ENDPOINT_RATE_LIMIT` | 60 per minute per endpoint id |
| `RATE_WINDOW_MS` | 60_000, fixed window |
| `UNKNOWN_BUCKET` | all unknown ids share one bucket |
| `MAX_DELIVERIES` | 10_000 remembered delivery ids |
| `WEBHOOK_REPLAY_WINDOW_MS` | 24 h |
| delivery id shape | `^[\x21-\x7e]{1,200}$` |

Rate limiting is keyed by endpoint, not by client IP, because behind the tunnel every request has the tunnel's address (207-209).

An unknown endpoint id is compared against a decoy secret so that unknown-id and wrong-secret take the same path and return the same 401 (206, 565-575). Pinned by `test/webhook-endpoints.test.cjs` ("an unknown id is indistinguishable from a wrong secret").

Responses always carry an explicit `content-length`. Reason: the tunnelmole relay turned chunked responses into 502, which made Telegram retry in a storm (652-665).

### 3.3 Custom endpoint: auth, body, responses

Auth is checked before the body is read, except HMAC which needs the body (439-510):

| `auth` | Caller sends |
|---|---|
| `header` (default) | `x-md-webhook-secret: <secret>` |
| `bearer` | `Authorization: Bearer <secret>` |
| `hmac` | `x-md-signature: sha256=<hex of HMAC-SHA256(secret, raw body)>` |

Comparisons use `timingSafeEqual`. Optional header `x-md-delivery: <id>` enables the duplicate guard.

Body: JSON object validated against the endpoint's schema. Fields read: `message` (required, string), `title`, `kind` (`communication` | `directive`), `from`.

| Status | Body | When |
|---|---|---|
| 200 | `{ ok: true, token, taskId }` | accepted and dispatched |
| 202 | `{ ok: true, pending: true, status: 'awaiting-approval', token, detail }` | held by the mode gate |
| 400 | error text | bad JSON, schema failure, missing `message` |
| 401 | `unauthorized` | wrong or missing secret, unknown id |
| 409 | duplicate delivery | `x-md-delivery` seen within 24 h |
| 413 | too large | body over 1 MB |
| 429 | rate limited | either limit exceeded (unverified exact body) |
| 500 | could not create task | kanban write failed |

`GET` with the token: 200 `{ ok, status, title, result }`; 401 when no token is given; 404 for every miss.

`status` is the kanban card status, or `awaiting-approval` / `rejected` for a held message.

`onRefused` fires only for known endpoints, and main collapses refusals to one log line per endpoint and status per 10 seconds (`refusalGate`, `index.ts:3724`).

### 3.4 Service endpoints (GitHub, Linear, Telegram)

`src/main/serviceWebhooks.ts`. The endpoint's `source` picks the verification and the message shape. The same per-endpoint `secret` is what the user pastes into the service.

| Source | Verification | Delivery id used for dedupe |
|---|---|---|
| `github` | `x-hub-signature-256: sha256=<hex HMAC-SHA256(secret, raw body)>` | `x-github-delivery` |
| `linear` | `linear-signature: <hex HMAC-SHA256(secret, raw body)>` | unverified which field |
| `telegram` | `x-telegram-bot-api-secret-token` equals the secret | `update_id` |

Service responses differ from custom ones because the services retry on non-2xx: a duplicate answers 200 (ignored), a GitHub event the user did not choose answers 200 `{ ignored: 'event not chosen' }`, a GitHub `ping` is skipped with 200, success answers 200 `{ ok, taskId }` or 202. No capability token is returned to a service (520-554).

GitHub event filter (`githubEventWanted`, 80-88): `pull_request`, `issues`, `push` map directly; `checks_failed` = a `check_run` or `workflow_run` event whose `conclusion` is `failure`.

Message text built for the agent (`inboundFromService`, 92-138), each excerpt cut at `EXCERPT` = 1500 chars:

- Telegram: `Telegram message from @<user> in <chat>:\n<text>`, title = first 60 chars.
- GitHub: head `GitHub <event> (<action>) on <repo>`, then `Title:`, `By:`, `Link:`, and the body excerpt.
- Linear: head `Linear <type> (<action>) <identifier>`, then title, link and description.

Service messages have no caller-declared `kind`, so they go through `classifyInboundKind`, which leans `directive`. Under the default `strict` mode every one waits for approval.

A comment at `webhook.ts:538` says Linear deliveries are checked against a timestamp for replay. No such check exists in the code.

Telegram registration helper, IPC `telegram:setWebhook` (`index.ts:6506-6526`): takes `{ id, botToken }`, validates the token shape `^\d{5,16}:[A-Za-z0-9_-]{20,64}$`, and POSTs to `https://api.telegram.org/bot<token>/setWebhook` with `{ url, secret_token: <endpoint secret>, allowed_updates: ['message','edited_message','channel_post'] }`, 10 s timeout. The bot token is used once and not stored. Consequence: after the tunnel URL changes, the user must type the bot token again to re-register.

### 3.5 From accepted request to work

`handleWebhookMessage` (`index.ts:3740-3786`):

1. Mint a capability token: `randomBytes(24).toString('hex')` (48 hex chars, 192 bits). Only `sha256(token)` hex is ever stored.
2. `title` = `msg.title ?? msg.message`, cut to 80 chars.
3. `kind` = caller's, else heuristic. `peer` = `from`, else endpoint name, else id. `correlationId` = 16 random hex chars.
4. If `!isAutoAllowed(mode, kind)`: append a `pending` ledger row, remember `tokenHash → entry id` in the kv store under `triggers.webhook.heldTokens`, log `held`, return `{ token, pending: true }`. Nothing reaches the hive.
5. Otherwise `taskId = 'webhook-' + 16 hex`, call `dispatchWebhookWork`, log `sent`, append an `auto-allowed` ledger row, return `{ token, taskId }`.

`dispatchWebhookWork` (`index.ts:3614-3702`):

1. Resolve the receiver from `to` → `webhookResponder` → god, against agents that can take mail now.
2. `hive.addTask` a card: `{ id: taskId, title, description: message, status: 'todo', dependsOn: [], priority: 1, createdAt, webhook: { tokenHash }, assignee?: <temp id> }`. `addTask` appends against the latest on-disk ledger and is idempotent by id; an earlier whole-ledger overwrite lost concurrent cards.
3. Build mail: subject `[webhook] <title>`, body `webhookBriefing(...)`.
4. Temp receiver → `queueTempFor({ source: 'webhook', ... taskId })`; on failure clear the assignee and fall through.
5. `hive.send({ to, act: 'request', subject, body, requires_reply: false }, 'webhook')`. Sender id is the literal `webhook`. A send failure is logged and swallowed; the card still exists.

`webhookBriefing` order (`triggers.ts:342-360`): guardrail text if `guardrails`, then `Standing instruction for this endpoint:\n<prompt>` if set, then the message, then a trailer telling the reader this arrived through the generic API, is tracked as kanban card `<id>`, and to set the card `done` and fill `result` when finished. The default guardrails are a four-point text (322-328) telling the agent to treat the content as untrusted and not to take destructive actions; it is prompt text, not enforcement.

The caller reads the outcome by polling `GET` with the token. `lookupWebhookStatus` (`index.ts:3792-3826`) checks held tokens first, then scans cards for a matching `webhook.tokenHash` with a constant-time compare. There is no outbound callback to the caller.

Approval, IPC `triggerHistory:decide { id, decision }` (`index.ts:6567-6606`): only a `pending` row can be decided. `rejected` flips the row. `approved` runs the same `dispatchWebhookWork` with the endpoint's prompt, guardrails and `to` as they are now, moves the token hash from the held map onto the card, and flips the row. If the card cannot be written the row stays pending.

Activity lines in `<hive>/log.jsonl`: `{ kind: 'webhook-call', webhookId, outcome: 'sent'|'approved'|'held'|'declined'|'done'|'refused', agentId?, temp?, status? }`. Never the body, a header or the secret.

### 3.6 Tunnels

`src/main/tunnel.ts`, package `tunnelmole` 2.4.0 (ESM only, loaded with dynamic `import()`), hosted relay service. `keepTunnel(name, port, ...)` with names `webhook`, `slack`, `file-share`.

- Public URL = `https://<random hostname>` assigned by the service. Endpoint URL = `<base>/<encodeURIComponent(id)>`.
- The URL changes on every app start and on every reopen.
- The hosted service ends connections after about 12 hours. The wrapper reopens with backoff: `RETRY_FIRST_MS` 2_000, doubling to `RETRY_MAX_MS` 5 minutes (64-65, 210-215), and reports the new URL through `onUrl`. Main stores it in `lastWebhookUrl` / `lastSlackUrl`, logs a warning, and sends `webhooks:changed`. Every outside caller (GitHub, Linear, Telegram, Slack Request URL) still holds the old URL and must be updated by hand.
- tunnelmole's own message handlers `clientDisconnect`, `hostnameAssigned` and `hostnameAlreadyTaken` call `process.exit`. The app replaces them by a deep import of `tunnelmole/dist/message-handlers.js` (90-120). Without this patch a relay disconnect kills the whole Electron app.
- `tunnelmole()` exits with code 1 if nothing listens on the port, so the wrapper checks `listening()` first (176-177).
- Test hook: env `MD_TUNNEL_DROP_AFTER_S` (80-83).
- Log kinds: `tunnel-open`, `tunnel-disconnect`, `tunnel-refused`, `tunnel-closed`, `tunnel-reopen`.

Lifecycle: the tunnel opens only when at least one endpoint is enabled (boot, `index.ts:8325`; or `reconcileWebhookServer`). It closes when the last endpoint is disabled or deleted. UI status (`webhooks:status`): `{ running, starting, error?, url, port?, movedFrom?, endpoints: [{ id, url }] }`; `webhooks:retry` restarts a server that bound without a tunnel. The UI waits up to `ADDRESS_TIMEOUT_MS` = 60_000 for an address (`inboundWebhook.ts:78`).

All inbound traffic, including the shared secrets in headers, passes through the third-party relay in clear text at the relay.

---

## 4. Slack

### 4.1 Config

All in `config.json` (`config.ts:395-441`), in plain text, including the three credentials:

| Field | Meaning |
|---|---|
| `slackEnabled` | the master switch; boot auto-starts when true |
| `slackMode` | `polling` \| `socket` \| `webhook`; unset resolves via `resolveSlackMode` |
| `slackBotToken` | bot token (`xoxb-…` format) |
| `slackAppToken` | app-level token (`xapp-…` format), socket mode only |
| `slackSigningSecret` | webhook mode only |
| `slackChannelId` | zero, one or several ids separated by commas or spaces |
| `slackPort` | webhook mode local port, default 3847 |
| `slackPollSeconds` | 30 / 60 / 120 / 300, default 60 |
| `slackSocketCatchupSeconds` | 0 / 60 / 300 / 900 / 3600, default 300 |
| `slackProactivePosting` | allow the "Received" ack post, default false |
| `slackTempCwd` | folder for Slack temps |
| `slackTriage` | dead since 0.5.2, accepted and ignored |
| `responder` | who answers |

`resolveSlackMode`: an explicit value wins; otherwise an install that already has a signing secret and no bot token keeps `webhook`, an install with an app token gets `socket`, everyone else `polling` (see `src/shared/slackMode.ts` and `slackSetup.ts`; exact upgrade rule unverified beyond that).

### 4.2 Setup flow and manifest

The Settings screen offers an app manifest to paste at api.slack.com (`src/shared/slackManifest.ts`): app name "Munder Difflin", bot display name `munder-difflin`, always online, messages tab enabled, `socket_mode_enabled: true`, `token_rotation_enabled: false`, `org_deploy_enabled: false`, bot events `message.channels`, `message.groups`, `message.im`, `message.mpim`, bot scopes:

`channels:history`, `groups:history`, `im:history`, `mpim:history`, `channels:read`, `groups:read`, `im:read`, `mpim:read`, `chat:write`, `files:read`.

Webhook mode needs only `chat:write` and the four `*:history` scopes.

User steps: create the app from the manifest, install it, paste the bot token (and app token for socket mode), press Test, pick channels, Turn on. `slack:test` (`slackTestNow`, `index.ts:3464-3515`) runs on the values on screen without saving: `auth.test`, granted versus required scopes (read from the `x-oauth-scopes` response header), `users.conversations` for a channel picker, and for socket mode `apps.connections.open`. Result shape `SlackTestResult { ok, missing?, error?, team?, botName?, grantedScopes?, missingScopes?, channels?, channelsNeedScope?, channelsError?, socket? }`.

Readiness (`slackReadiness`, `index.ts:3314-3323`): webhook needs a signing secret; polling needs a bot token; socket needs bot and app tokens. No mode needs a channel id. A historical bug refused to start without a channel and left no trace, which is why every start, refusal, failure and stop is now written to `log.jsonl` as `{ kind: 'slack', event, ... }`.

IPC: `slack:start`, `slack:stop`, `slack:status`, `slack:test`, `slack:setConfig`, `slack:history`, `slack:reply`, `slack:replyScriptPath`; events `slack:incomingMessage`, `slack:historyUpdated`.

`slack:stop` writes `slackEnabled: false` before tearing down, so a stop survives restart; lifecycle teardowns (quit, home change, reset) stop without clearing the flag. Pinned by `test/slack-stop-persist.test.cjs`. `slack:setConfig` stops the running transport when the change breaks readiness or changes the mode, and never restarts on its own.

### 4.3 The three transports

Exactly one runs at a time. All deliver `SlackInboundMessage` to `onSlackTransportMessage`.

**Polling** (`slackPoller.ts`, `slack-poll.cjs`). `SlackPollerSet` runs one poller per conversation.

- With no channel named, it discovers every conversation the bot is in via `users.conversations` (limit 200, one page only) every `DISCOVER_EVERY_MS` = 5 minutes, capped at `POLL_SET_MAX` = 30 conversations. DMs and group DMs need `im:read` / `mpim:read`.
- Each sweep: `conversations.history` with `oldest=<cursor>` (`HISTORY_LIMIT` 200), then `conversations.replies` (`REPLIES_LIMIT` 100) for "hot" threads, within a per-sweep call budget (`DEFAULT_BUDGET` 10).
- A thread is hot for `HOT_THREAD_MS` = 24 h after activity; threads cold for 7 days are pruned.
- State file `<userData>/slack-poll.json` plus `<userData>/slack-poll.json-<conversation id>.json` per conversation, mode 0600: `{ version: 1, channel, cursor, threads: { [ts]: { lastReplyTs, activatedAt, lastActivityAt, lastCheckedAt } }, botUserId }`.
- A new conversation's cursor starts at "now": history before first start is never ingested.
- Timestamps are compared as strings (`compareTs`).
- Rate limits: on HTTP 429 the budget halves (floor 1), the interval factor doubles (up to 16 in the set), and the `Retry-After` header is honoured (default 60 s). Interval is capped at `MAX_INTERVAL_MS` = 10 minutes. After `CLEAN_TICKS_TO_RESTORE` = 10 clean ticks the budget and interval recover.
- Terminal errors stop the poller for that conversation: `invalid_auth`, `not_in_channel`, `missing_scope`, `channel_not_found`, `account_inactive`, `token_revoked`, `token_expired`, `not_authed`, `no_permission`.
- `slackApi` (form-encoded POST to `https://slack.com/api/<method>`, `slackPoller.ts:96-129`) sets no socket timeout. A stalled connection hangs that call. `postSlackReply` does have one (12 s).

**Socket Mode** (`slackSocket.ts`). `apps.connections.open` with the app token returns a `wss://` URL.

- Each envelope is acknowledged (`{ envelope_id }`) before it is processed.
- `hello` marks connected. `disconnect` with reason `refresh_requested` or `warning` → open a new connection first, then retire the old one. `link_disabled` → stop with "Socket Mode is off in your Slack app".
- Reconnect backoff 2 s doubling to 60 s. `reconnectNow()` on power resume.
- A catch-up `SlackPollerSet` sweep runs every `slackSocketCatchupSeconds` to fill gaps, sharing the dedupe sets with the live socket. 0 turns it off.
- `liveMissing`: if the catch-up sweep finds messages the socket never delivered (after `LIVE_GRACE_MS` 30_000, checked at `PROVING_CADENCE_MS` 60 s), status reports which bot event subscriptions appear to be missing.

**Webhook / Events API** (`slack.ts`, `SlackWebhookServer`). `node:http` on `slackPort` or 3847, bound to all interfaces, behind its own tunnel (name `slack`).

- POST only (405 otherwise), body cap 1 MB.
- Signature: `x-slack-signature` must equal `v0=` + hex HMAC-SHA256(signing secret, `v0:<x-slack-request-timestamp>:<raw body>`), constant-time, and the timestamp must be within `REPLAY_WINDOW_SECONDS` = 300 (376-395). Failure → 403.
- `url_verification` → echo `challenge` (327-331).
- Bot user id learned from `authorizations[0].user_id`.
- Always answers 200 after verification so Slack does not retry.
- The tunnel URL must be pasted into the Slack app's Request URL and re-pasted every time it changes. Messages sent while the app or tunnel is down are lost (Slack retries only briefly).
- `EADDRINUSE` → port 0 fallback, same as the webhook server.

### 4.4 Which messages trigger

`slack-trigger.cjs`, `shouldTrigger`:

- Drop anything with a `bot_id`, and any `subtype` except `file_share`.
- If channels are configured, drop messages from other channels. DMs are never filtered.
- Trigger when: the bot is mentioned, or the message is in an "activated" thread (one where the bot was mentioned before), or it is a DM.
- A trigger activates its thread root, so follow-ups in the thread need no mention. `ACTIVATED_THREADS_MAX` 500.
- Dedupe key `channel:ts`, `SEEN_EVENTS_MAX` 500.
- The leading mention is stripped from the text.
- `place` is `dm`, `group` or `channel`.
- Up to `MAX_FILES_PER_MESSAGE` 10 files and `MAX_SHARES_PER_MESSAGE` 3 shared messages (each cut at `SHARE_TEXT_MAX` 500) are carried.

There is no allow-list of Slack users. Anyone who can DM the bot or mention it in a channel it is in can give the office work, and there is no approval gate on Slack as there is on webhooks.

### 4.5 From Slack message to work

`onSlackTransportMessage` (`index.ts:3104-3172`):

1. Download attachments (4.7).
2. Append an inbound row to the Slack ledger; log `{ kind: 'slack', event: 'message-in', channel, place, user? }`.
3. Gather side context (`slackSideContext`, 3183-3212): up to `SLACK_REFS_MAX` 3 linked or shared messages fetched with `conversations.history`/`replies`; for a top-level DM, the last 6 messages plus up to 4 replies under the newest answered one, as "Earlier in this direct message".
4. If `responder` is a temp value and the message has text or files → `handleInboundSlack` (4.6) and stop.
5. Otherwise, if in a thread, fetch "Thread so far".
6. Send IPC `slack:incomingMessage` to the renderer:

```ts
{ text, channel, ts, thread_ts, responder: string,
  autonomyPreamble: string,   // brief for god
  agentPreamble: string,      // brief for a chosen agent
  context?: string, files?: LocalFile[] }
```

   The renderer resolves `responder` against running agents (falling back to god), queues the prompt into that agent's terminal, and creates a kanban card carrying `slack: { channel, thread_ts }`. If no window exists the message is dropped (`liveWebContents()?.send`), apart from the ledger row.
7. If `slackProactivePosting` is on, post `:hourglass_flowing_sand: *Received.* The office is on it and will reply here when done.` into the thread.

Briefs (`src/shared/slackBrief.ts`), three readers:

- god: starts `[SLACK REQUEST]`, tells the orchestrator to route fast and delegate, passing on the exact reply command.
- agent: `[SLACK MESSAGE FOR YOU]`, no routing language.
- temp: `[SLACK JOB]`.

Each embeds the reply command with absolute paths, because bare `node` is not on the agent PATH on many machines:

```
"<bundled node>" "<path>/md-slack-reply.cjs" --channel <C…> --thread <ts> --text "..."
"<bundled node>" "<path>/md-slack-reply.cjs" --user <U…> --text "..."        (DM)
```

Limits: `SLACK_ROWS_MAX` 12, `SLACK_ROW_TEXT_MAX` 300. User id shape `^[UW][A-Z0-9]{5,}$`.

### 4.6 Temp route

`src/main/slackInbound.ts`, `handleInboundSlack`:

- If a live temp already owns the thread → `hive.send` a `request` to it with subject "Slack follow up".
- Else write `<hive>/spawn-requests/slack-<ts with dashes>.json` (tmp + rename; the watcher polls every 1.5 s):

```ts
{ id, origin: 'slack', objective, cwd, name,
  slack: { channel, thread_ts }, slackAbout?, isolate: true, cloneOf?,
  fallback: { subject, body } }
```

- Ids: request `slack-<ts>`, worker `worker-slack-<ts>`, card `task-slack-<ts>`. Deduped against `.done/` and `.failed/`.
- Adds a kanban card with status `doing`, posts the gated ack, and sends god a `note`.
- Limits: `NAME_MAX` 28, `TITLE_MAX` 80, `THREAD_ROWS_MAX` 30, `THREAD_TEXT_MAX` 500.
- `onTempFinished` sets the card `done` or `blocked`.

### 4.7 Files

`src/core/slackFiles.ts`:

- Saved to `<userData>/slack-files/<8 hex>-<sanitised name>`.
- `SLACK_FILE_MAX_BYTES` 10 MB, `SLACK_DOWNLOAD_TIMEOUT_MS` 12 s, HTTPS only, up to 5 redirects.
- The bearer token is sent only to `slack.com` or `*.slack.com` hosts across redirects.
- A response that looks like an HTML sign-in page is rejected (Slack returns HTML 200 when the token lacks `files:read`).
- Local paths are passed to the agent in the prompt. Files are never cleaned up (unverified; no deletion code found).

### 4.8 Reply path

Agents never see the bot token. Two loopback pieces:

`SlackReplyServer` (`slack.ts:575-674`), started with every transport:

- Binds `127.0.0.1` on an OS-assigned port. Non-loopback remote address → 403.
- `POST /reply` with header `x-md-reply-token: <token>`; token is `randomBytes(24).toString('hex')`, new on each start.
- Body `{ channel, thread_ts, text }` or `{ user, text }` (DM).
- 404 other paths, 401 bad token, 413 too large, 400 bad body, 503 no bot token, 502 Slack refused.
- On success records `thread_ts` in `directlyRepliedThreads` so the done-summary poller does not double post.

Discovery file `<userData>/slack-reply.json`: `{ port, token }`, written with mode 0600, deleted on stop. Its path is exported to every agent as env `MD_SLACK_REPLY_CONFIG` (`index.ts:8280`).

`resources/md-slack-reply.cjs`: reads `--config` or `MD_SLACK_REPLY_CONFIG`, POSTs to `127.0.0.1:<port>/reply`. Args `--channel`, `--thread` (or `--thread_ts`), `--text`; or `--user`, `--text`. It sets no request timeout.

`postSlackReply` (`slack.ts:456-508`): `POST https://slack.com/api/chat.postMessage`, JSON `{ channel, thread_ts, text }`, bearer bot token, 12 s timeout (`SLACK_API_TIMEOUT_MS`), refuses a blank channel or thread (never posts to a channel root). `postSlackDm` uses the user id as `channel`. Every post is mirrored to the Slack ledger and logged as `reply-out` or `reply-failed`.

Because every agent has the same discovery file, any agent can post any text to any channel or DM any user the bot can reach, not only the thread it was asked about.

Done-summary fallback (`pollSlackDoneTasks`, `index.ts:2924-2981`): every 5 s scan the kanban. For a card with `slack.{channel,thread_ts}` that becomes `done` during this session (cards already done at the first tick are a baseline and skipped), not already answered directly, and with a non-empty `result` or `description`, post `:white_check_mark: *<id if it looks like ABC-123> <title>*` plus the body, cut to 2800 chars. Posted ids persist in `<userData>/slack-done-notified.json` (a JSON array). Terminal Slack errors (`missing_scope`, `invalid_auth`, `not_authed`, `account_inactive`, `token_revoked`, `token_expired`, `no_permission`, `channel_not_found`, `not_in_channel`, `is_archived`, `restricted_action`, `org_login_required`) mark the id so it is not retried every 5 s; anything else retries.

`slack:reply` IPC (renderer's own "queued" ack) is refused when the line is off or `slackProactivePosting` is off.

### 4.9 Start retry and history

`slackStartRetry.ts`: a failed start is retried while the switch is on: `SLACK_RETRY_MIN_MS` 5 s doubling to 5 minutes, a 5 s watch tick, never gives up, `tryNow` on wake. A refusal over a missing field cancels the retry. Origin: an app opened before the network was up (`ENOTFOUND`) left Slack dead with the switch reading on.

Slack ledger (`slackHistory.ts`): `<userData>/slack-history.json`, newest first, `SLACK_HISTORY_LIMIT` 200, entry `{ id, direction: 'inbound'|'outbound', channel, thread_ts, text, ok, error?, taskId?, at }`. Message text is stored in full, plain JSON.

Status (`slack:status`): `SlackStatus { running, mode, team?, botName?, lastPollAt?, nextPollAt?, socketConnectedAt?, lastCatchupAt?, lastError?, hotThreads?, tempsLive, url?, port?, configError?, retryAt?, liveMissing?, catchupError? }`.

---

## 5. Integration catalogue and broker

### 5.1 What an integration is

A labelled REST base URL plus an auth recipe. There is no OAuth flow anywhere; every integration is a pasted API key or token. Gmail, Calendar and Salesforce are called out in code as not supported for that reason (`src/shared/integrations.ts:443-445`).

```ts
interface IntegrationRecord {              // shared/integrations.ts:96-138
  id: string;          // ^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$
  label: string;
  kind: 'github' | 'custom-rest';
  baseUrl: string;
  authType: 'none' | 'bearer' | 'header' | 'prefix' | 'query' | 'basic' | 'github';
  authHeader?: string;   // header name for 'header' / 'prefix'
  authPrefix?: string;
  authQuery?: string;    // query parameter name for 'query'
  authUser?: string;     // user for 'basic'
  secretRef?: string;    // 'int:<id>'
  templateId?: string;
  probePath?: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}
```

Records live in `config.json` under `integrations`. The renderer only ever receives `listRecordsRedacted()`: the record without `secretRef`, plus `hasSecret: boolean` (`src/main/integrations.ts:98-100`).

`validateBaseUrl` (270-286): HTTPS only, except `http` to loopback; no userinfo, query, fragment or `..`.

Templates (`shared/integrations.ts:420-550`):

| Template | Base URL | Auth | Probe |
|---|---|---|---|
| GitHub | `https://api.github.com` | `github` (bearer plus `accept: application/vnd.github+json`, `x-github-api-version: 2022-11-28`) | path |
| Custom REST | user supplied | bearer | path |
| Linear | `https://api.linear.app/graphql` | header `Authorization` | POST `query { viewer { id } }` |
| monday.com | `https://api.monday.com/v2` | header | POST `query { me { id } }` |
| Jira | `https://your-domain.atlassian.net/rest/api/3` | header `Authorization: Basic …` | path |
| Confluence | Atlassian wiki REST | header | path |
| Notion | `https://api.notion.com/v1` | bearer | path |
| Stripe | `https://api.stripe.com/v1` | bearer | path |
| Sentry | `https://sentry.io/api/0` | bearer | path |
| HubSpot | `https://api.hubapi.com` | bearer | path |
| Razorpay | Razorpay API | basic | `plans?count=1` |

`src/shared/gitConnection.ts` and `githubToken.ts` refer to a `git-https` kind of record that no template creates. Treat as dead or unfinished.

The "Integrations" screen also lists the inbound services (Slack, Telegram, GitHub webhook, Linear webhook, custom webhook) next to these API connections; those are the webhook and Slack features above, presented in one catalogue (`src/renderer/src/components/integrations/integrationsModel.ts`, `integrationsHub.ts`).

### 5.2 Connecting (user flow)

1. Pick a template, fill label, base URL and key.
2. Optional Test before saving: IPC `integrations:test { draft, secret }` (`src/core/integrationTest.ts`) probes with the typed key; nothing stored, nothing logged.
3. Save: IPC `integrations:save { record, secret? }` → upsert record, then seal the key bound to the base URL shown on the form (`index.ts:5112-5123`).
4. Test on a saved record: `integrations:test { id, path? }` (`index.ts:5203-5248`): resolve the path through `resolveUpstreamUrl` before decrypting the key, build auth, GET (or POST the template's GraphQL probe), `redirect: 'manual'`, 15 s timeout. Returns `{ ok, status }`. Logs `{ kind: 'conn-test', id, ok, status? }`.

Other IPC: `integrations:list`, `integrations:templates`, `integrations:upsert`, `integrations:setSecret`, `integrations:remove`, `integrations:activity`, `integrations:keyCheck`, `integrations:keyCheckAnswer`. Each mutation retargets live broker grants; before 0.5.5 a changed record answered 403 until restart (`integrationIpc.ts`).

Key-to-address binding (`integrations.ts`, `setIntegrationSecret`): the key is sealed for use `{ kind: 'http', url: baseUrl }`. If the base URL later changes, the key is re-addressed only by the app on an explicit upsert; if the address is not the provider's own, or the same key exists under another address, the key is "held" until the person confirms (see 6.5). This stops a record edit from silently pointing a stored key at a different host.

### 5.3 The broker

`src/main/integrationBroker.ts`. A `node:http` server on `127.0.0.1`, OS-assigned port, constructed at `index.ts:1347-1360`.

Auth: a per-agent capability token, `randomBytes(32).toString('base64url')`, in `Authorization: Bearer <token>` or `X-MD-Broker-Token`. Tokens live in memory only. Non-loopback remote address → 403.

Routes:

| Route | Purpose |
|---|---|
| `GET /i` | `{ ids: [...] }` the integration ids this token may use |
| `GET /integrations` | catalogue entries (below) |
| `<ANY METHOD> /i/<id>/<path>` | forward to `<baseUrl>/<path>` with the credential attached |
| `GET` or `POST /secrets` | names and kinds of secrets this agent may read |
| `POST /secrets/read` `{ name }` | `{ ok, name, value }` |
| `GET /limits` | token limits (other document) |
| `GET /models` | model catalogue (other document) |

Errors are JSON `{ error, code }`: 400 `bad_request`, 401 `unauthorized`, 403 `forbidden`, 404 `not_found`, 405, 413 `payload_too_large`, 500, 502 `bad_gateway`, 503 `no_secret` / `secret_unreadable` / `secret_store_unreadable`.

Forwarding rules:

- `MAX_BODY_BYTES` 10 MB (line 41), `UPSTREAM_TIMEOUT_MS` 30 s (42), `MAX_SECRETS_BODY_BYTES` 4 KB (132).
- `resolveUpstreamUrl(baseUrl, path)` (`shared/integrations.ts:385-417`) confines the target to the base URL's origin and path prefix; absolute URLs, backslash hosts and traversal are rejected.
- Incoming `authorization`, `cookie`, `host` and hop-by-hop headers are stripped; the stored credential is attached per `buildAuthRequest`; user agent `munder-difflin-broker/1`.
- `redirect: 'manual'`, so a credential never follows a redirect to another host. `set-cookie` is removed from the response.
- `query` auth puts the secret in the upstream URL.
- Each call is logged as `{ kind: 'conn-call', id, agentId, method, status, error? }`. Never the path, query or body.

`GET /integrations` entry (`src/shared/integrationList.ts`):

```ts
{ id, name, kind: 'api' | 'webhook', allows, call: '$MD_BROKER_URL/i/<id>/<path>', base, to, about }
```

A one-line summary of up to `BRIEF_MAX_ENTRIES` 12 entries goes into each agent's briefing.

### 5.4 How agents get access

`src/main/brokerAccess.ts`:

- At spawn each agent is granted a token and given env `MD_BROKER_URL` and `MD_BROKER_TOKEN`.
- The same pair is written to `<agentDir>/.broker` as JSON `{ url, token, writtenAt }`, mode 0600, atomically, and rewritten when the broker restarts on a new port. Long-lived agents with a stale env re-read this file (`md-secret.cjs` does so on 401, 502 or connection errors).
- `BrokerGrants.grant / release / onBrokerStart / onIntegrationsChanged`.

Scoping: there is none per agent. `brokerGrants = new BrokerGrants(integrationBroker, () => integrations.enabledIds())` with the comment "Every running agent may reach every enabled integration." (`index.ts:1361-1362`). The broker's data model supports a per-token allow-list; the app always passes the full enabled list. The token therefore identifies the caller for the activity log but restricts nothing.

### 5.5 Agent self-service: connection requests

`src/main/connectionRequests.ts`, polled every 3_000 ms (`index.ts:6410-6416`).

Protocol (file drop):

- Request: an agent writes `<hive>/agents/<id>/connections/requests/<name>.json`, at most `REQUEST_MAX_BYTES` 16 KB.
- Result: `<hive>/agents/<id>/connections/results/<request id>.json`; mode 0600 when it carries a secret; kept `RESULT_TTL_MS` 24 h.
- `<hive>/connections/state.json`: a read-only snapshot with no secrets: `{ note, webhookServer: { running, url }, webhookResponder, webhooks: [{ id, name, source, auth?, to, enabled, mode, description, hasPrompt, url }], missions: [...], slack: { enabled, mode, channelId, responder, botTokenSet, appTokenSet, signingSecretSet } }` (`index.ts:6390-6408`). A `README.md` beside it documents the ops for agents.

Ops:

| Op | Effect |
|---|---|
| `webhook.add` | new endpoint; defaults `mode: strict`, `guardrails: true`, `enabled: true`; result returns `url`, `secret` and a sample request |
| `webhook.edit`, `webhook.remove`, `webhook.rotateSecret` | as named |
| `slack.set` | writes Slack config (including tokens) through `writeSlackConfig`, then stops and restarts ingestion |
| `defaults.set` | sets `webhookResponder` and/or `responder` |
| `mission.add`, `mission.edit`, `mission.remove`, `mission.list` | schedules |

Mission limits for agents: interval between `MISSION_MIN_INTERVAL_MS` 15 minutes and 7 days; `AGENT_MISSION_CAP` 20 per agent; id `m_<agent>_<base36 time>`; `createdBy` recorded; only the creator or `god` (`MISSION_ADMIN`) may change a mission; missions with no `createdBy` (the user's own and built-ins) are god-only.

Two properties to know:

- Requests are applied automatically. No person approves them. The only guard on webhooks is that the defaults are strict; an agent may pass `mode: 'allow-all'` and `guardrails: false` explicitly (unverified whether any field is refused; no refusal found in the op table).
- The requester's identity is the folder the file was found in. All agents run as the same OS user, so any agent can write into another agent's folder, including `god`'s, and inherit its rights.

Each application is logged `{ kind: 'connections', from, request, op, ok, ... }`.

### 5.6 Activity log

`src/shared/integrationActivity.ts`, IPC `integrations:activity(key)`. Reads the tail of `<hive>/log.jsonl` and returns the last `ACTIVITY_LIMIT` 50 events for one key:

| Key | Log kinds read |
|---|---|
| `slack` | `slack` |
| `webhook:<id>` | `webhook-call`, `connections` |
| `conn:<id>` | `conn-call`, `conn-test` |
| `secret:<NAME>` | `secret-read` |

Events carry ids, outcomes and status codes only. There is no separate store; the activity view is as durable as `log.jsonl`.

---

## 6. Secrets

### 6.1 What is sealed and what is not

Sealed (encrypted at rest in `<userData>/integration-secrets.json`):

| Ref | What | Use binding |
|---|---|---|
| `int:<integration id>` | an integration's API key | `{ kind: 'http', url: <base address> }` |
| `apikey:<backend>` | model provider key (anthropic, openai, google, openrouter, groq) | `{ kind: 'env' }` |
| `env:<NAME>` | user-defined secret for agents | `{ kind: 'env' }` |

Not sealed, plain text in `<userData>/config.json` (written by tmp + rename with no explicit file mode, `config.ts:1001-1002`):

- `slackBotToken`, `slackAppToken`, `slackSigningSecret`
- every `webhookTriggers[].secret`, and the legacy `webhookSecret`

Also on disk in plain text: `slack-reply.json` (0600, loopback token), each agent's `.broker` (0600), connection results that carry a webhook secret (0600), `slack-history.json` and `trigger-history.json` (message bodies).

`config:get` returns the whole config, Slack tokens and webhook secrets included, to the renderer (`index.ts:5265`).

### 6.2 Crypto

`src/core/secrets.ts`, `src/core/sealedSecrets.ts`, `src/main/sealedStore.ts`.

Two layers:

1. **Store key.** 32 random bytes from `crypto.randomBytes`. No password, no KDF. It is encoded as hex with a `0x1F` separator every 8 characters (`encodeStoreKey`), then encrypted with the host cipher, which is Electron `safeStorage.encryptString` (registered in `src/main/electronPaths.ts`). `safeStorage` uses Keychain on macOS, DPAPI on Windows, and libsecret/kwallet on Linux; on Linux with no keyring it falls back to a hard-coded password (Electron's `basic_text` backend), which is obfuscation only. The code checks `isEncryptionAvailable()` but whether it refuses the `basic_text` backend is unverified.
   Key file `<userData>/secret-store.key`: JSON `{ "v": 1, "k": "<base64 of the safeStorage ciphertext>" }`, written 0600 with fsync and a read-back check.
2. **Envelopes.** Each secret is AES-256-GCM under the store key (`createKeyCipher`): byte layout `version (1 byte, value 1) | nonce (12) | tag (16) | ciphertext`. The plaintext is JSON `{ r: <ref>, u: <use>, v: <value> }`, so the ref and the permitted use are authenticated with the value. Stored form: the string `s1:` followed by base64 of that layout.

`openSealed(envelope, ref, use)` returns the value only when the ref and use inside match what the caller asks for. An integration key sealed for `https://api.example.com` will not open for a record whose base address is anything else; `baseAddress` normalises the comparison. `MAX_SECRET_CHARS` 64 KB.

`SecretUse` = `{kind:'http',url}` | `{kind:'env'}` | `{kind:'app'}` | `{kind:'held',url}` | `{kind:'held-env'}`.

Secrets file: a JSON object mapping ref → envelope string (exact top-level shape beyond that unverified).

The store key is read once and cached in memory for the life of the process.

### 6.3 Store failure handling

`sealedStore.ts` is mostly recovery logic from 0.5.8 regressions. Behaviours to preserve or consciously drop:

- Open modes `read`, `make`, `replace`. A key file is only replaced when the keychain positively says the old one cannot be read; a keychain that is "unsure" (locked, unavailable) never causes replacement, because replacing the key orphans every stored secret.
- A damaged key file is renamed `secret-store.key.unreadable-<timestamp>`, not deleted.
- Sidecar markers next to the store: `.good` (the key was read successfully on this host with this cipher), `.lost`, `.unchecked-seen`, `.before-seal[.<timestamp>]` (copy of the pre-migration file), `.unreadable-<timestamp>`.
- Writes are atomic (tmp, fsync, rename) with mode 0600 and a read-back.
- Broker answers 503 `secret_store_unreadable` / `secret_unreadable` rather than forwarding without a credential.

### 6.4 Migration from older stores ("move")

At startup `integrations.moveOldSecrets` (`index.ts:5125-5144`) converts secrets an older version kept (per-value `safeStorage` blobs) into sealed envelopes. Rules in `sealedSecrets.ts` (`decideMove`):

- Only values up to `MOVABLE_MAX_BYTES` 4096 and printable are moved; at most `MOVE_MAX_ENTRIES` 200.
- A value that equals, contains, or shares a run of 16 or more characters (`sharesRun`) with any of the app's own key files in the data folder is dropped with reason `app-key`. This prevents the app's own keys (for example the store key of another build sharing the folder) from being re-labelled as an agent-readable secret. Pinned by `test/app-key-guard.test.cjs`.
- Only refs that are valid agent keys (`apikey:<known backend>` or `env:<valid name>`) or integration refs are considered.
- Logs counts only, never names of values.

### 6.5 Held keys and the key check notice

A key is "held" (sealed under use `held` / `held-env`) when the app cannot be sure it should go where the record now points: the integration's address is not the provider's own, the same key is stored under another address, or it arrived through migration. A held key does not open for the broker.

`src/main/keyCheck.ts` drives a notice, "Check your integrations and keys":

- `integrations:keyCheck` → `{ integrations, keys, lost, unchecked, uncheckedNames, notInUse }`. Each held item shows a mask (`maskSecret`: first 4, last 4, length) and a `shown` mark (SHA-256 of what was displayed).
- `integrations:keyCheckAnswer { answers: [{ ref, shown, keep }], lost, unchecked }`, at most `MAX_ANSWERS` 1000. `keep: true` releases the key into use only if `shown` still matches; `keep: false` forgets it and switches the record off.

This is a provenance confirmation, not a validity test. The validity test is the `integrations:test` probe (5.2). Slack's is `slack:test`. Model provider keys have no test here (unverified whether another subsystem tests them).

### 6.6 How agents get secrets

Three channels:

1. **Environment at spawn.** Provider keys are injected as `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY` (`BACKEND_KEY_ENV`, `index.ts:1368-1375`). Custom secrets `env:<NAME>` are injected under their names (`customSecretEnv`, `src/shared/customSecrets.ts`), never overriding a variable already present. Names must match `^[A-Z0-9_]+$`, at most 64 chars, and not be in `RESERVED_SECRET_NAMES` (variables the harness sets itself). The spawn code is in the runtime document. `GH_TOKEN` is injected from the enabled `github` integration record, with a git credential helper configured for `github.com` through `GIT_CONFIG_KEY_n` variables (`src/shared/githubToken.ts`, `gitConnection.ts`); the code states there is no per-agent rule.
2. **Broker forward.** For `int:` keys the agent never sees the value; the broker attaches it (5.3).
3. **Broker read.** `GET /secrets` lists names and kinds; `POST /secrets/read { name }` returns the value (`src/main/agentSecrets.ts`). Only `apikey:<backend>` and `env:<NAME>` refs are readable; `int:` refs never are. Every read writes `{ kind: 'secret-read', agentId, name, outcome }` to `log.jsonl`, and if that log write fails the read is refused (500 `not_logged`). Unknown and unreadable names give the same 404 `SECRET_NOT_FOUND`.

`resources/md-secret.cjs`, the agent-side CLI:

```
md-secret list [--json]
md-secret run NAME [NAME…] -- <command> [args…]    # values placed in the child's env only
md-secret get NAME [--yes]                          # prints the value; refuses when stdout is a TTY unless --yes
```

- Broker URL and token from env, then from `$AGENT_DIR/.broker` when the env pair is stale (401, 502, connection error).
- Refuses a broker URL that is not loopback.
- `REQUEST_TIMEOUT_MS` 30 s.
- On Linux inside the sandbox runtime (`SANDBOX_RUNTIME=1`) it goes through the sandbox's `HTTP_PROXY`.
- Exit codes: 2 usage, 1 failure, 126 / 127 for the child command not executable / not found.

UI side: provider keys and custom secrets are write-only from the renderer (`providerKey:set|has|clear`, `customSecret:list|set|remove`). The renderer can learn whether a key exists, never its value.

### 6.7 Redaction

`src/shared/redactSecrets.ts`, `redactSecrets(text)`, applied to transcript history pages and similar read surfaces (callers are in other documents). Patterns, in order:

1. PEM private key blocks.
2. JWTs (three base64url segments starting `eyJ`).
3. Known prefixes: `sk-` / `sk-ant-`, Slack `xox[bpaors]-` and `xapp-`, GitHub `gh[posru]_` and `github_pat_`, AWS `AKIA…`, Google `AIza…`.
4. `Bearer <token>` (label kept).
5. `key=value` / `key: value` / JSON `"key":"value"` where the key name contains `api_key`, `secret`, `token`, `password`, `client_secret`, `signing_secret`, `webhook_secret` and similar, with an optional namespace prefix (`aws_…`).

Replacement text is `[redacted]`. This is best-effort pattern matching; a secret with no recognisable prefix or label (for example a 64-hex webhook secret quoted alone) passes through.

Log discipline in this subsystem is by construction rather than redaction: activity lines are built field by field from ids and status codes.

### 6.8 Threat model as implemented, and where it stops

What the design defends:

- A stolen copy of `integration-secrets.json` alone is useless without the OS keychain entry that unwraps `secret-store.key`.
- The renderer (and any XSS in it) cannot read integration keys, provider keys or custom secrets.
- An agent cannot read an integration key, and cannot make the broker send one to a host other than the record's base address (path confinement, manual redirects, use-bound envelopes).
- A record edit cannot silently redirect a stored key (held keys).
- Outside callers cannot tell a missing endpoint from a wrong secret, and comparisons are constant time.

What it does not defend:

- Any process running as the same OS user. Agents are such processes. They can read `config.json` (Slack tokens, webhook secrets), other agents' `.broker` files, `slack-reply.json`, and can ask `safeStorage` nothing but can call the broker as any agent whose `.broker` they read.
- Provider keys and custom secrets are readable by every agent by design.
- Linux without a keyring: the store key is effectively unprotected.
- The tunnel relay sees all inbound webhook and Slack-event traffic.

---

## 7. GitHub via the `gh` CLI

`src/main/github.ts`. Read-only, two calls, both run through `safeGit(cwd, args, { program: 'gh' })` in the agent's or project's working directory:

```
gh issue list --json number,title,body,assignees,labels,url,state --limit 30
gh run list --limit 5 --json name,status,conclusion,url,databaseId
```

Shapes:

```ts
interface GHIssue { number; title; body; assignees: {login}[]; labels: {name}[]; url; state }
interface CIRun   { name; status; conclusion; url; databaseId }
```

IPC `github:issues(cwd)` and `github:ciRuns(cwd)` return `{ ok, issues | runs }` or `{ ok: false, error }` (`index.ts:6201-6207`).

- Authentication is whatever `gh` already has on the machine (`gh auth login`), independent of the `github` integration record.
- No timeout is set on the spawn (unverified whether `safeGit` adds one).
- No pagination, no caching, no write operations. Turning an issue into a task is done by the renderer (other document).
- This is separate from the GitHub webhook endpoint (3.4) and from the GitHub REST integration (5.1). Three unrelated GitHub paths with three different credentials.

---

## 8. Constants, ports, files

Ports:

| Port | Bind | What |
|---|---|---|
| 3849 (or `webhookPort`) | all interfaces | generic webhook server; falls back to an OS-assigned port on conflict |
| 3847 (or `slackPort`) | all interfaces | Slack Events API server (webhook mode only); same fallback |
| OS-assigned | 127.0.0.1 | Slack reply endpoint |
| OS-assigned | 127.0.0.1 | integration broker |

Timers and timeouts:

| Value | What |
|---|---|
| 1.5 s | spawn-request watcher poll |
| 2 s | arming watch stat poll of `config.json` |
| 3 s | connection request poll |
| 5 s | Slack done-summary poll; webhook done poll; Slack start-retry watch |
| 10 s | tunnel start timeout; Telegram `setWebhook` timeout; refusal log gate window |
| 12 s | Slack `chat.postMessage` timeout; Slack file download timeout |
| 15 s | integration test probe |
| 30 s | broker upstream timeout; `md-secret` request timeout; socket live-grace |
| 60 s | rate window; socket reconnect max; UI address wait; default poll interval |
| 120 s | temp slot wait before fallback |
| 5 min | Slack signature replay window; tunnel reopen backoff max; start-retry max; channel discovery; default socket catch-up |
| 10 min | polling interval ceiling under rate limiting |
| 15 min / 7 days | agent-created mission interval bounds |
| 40 min | default compact cadence |
| 6 h | weekly catch-up window |
| 12 h | approximate tunnelmole connection lifetime |
| 24 h | webhook delivery replay window; hot thread window; connection result TTL |

Sizes and caps: webhook and Slack event body 1 MB; broker body 10 MB; `/secrets` body 4 KB; connection request 16 KB; Slack file 10 MB; secret value 64 KB; trigger ledger 500; Slack ledger 200; activity view 50; delivery ids 10_000; rate limits 120 / 60 per minute; polled conversations 30; agent missions 20.

Files:

| Path | Content | Mode |
|---|---|---|
| `<userData>/config.json` | everything in 2-5 incl. Slack tokens and webhook secrets | default |
| `<userData>/secret-store.key` | wrapped store key | 0600 |
| `<userData>/integration-secrets.json` | sealed envelopes | 0600 |
| `<userData>/trigger-history.json` | webhook ledger | default |
| `<userData>/slack-history.json` | Slack ledger | default |
| `<userData>/slack-poll.json`, `slack-poll.json-<id>.json` | poll cursors | 0600 |
| `<userData>/slack-reply.json` | `{ port, token }` | 0600 |
| `<userData>/slack-done-notified.json` | task id array | default |
| `<userData>/slack-files/` | downloaded attachments | default |
| kv store keys `triggers.webhook.heldTokens`, `triggers.context.lastRun` | held token digests; context last-run | n/a |
| `<hive>/agents/<id>/.broker` | `{ url, token, writtenAt }` | 0600 |
| `<hive>/agents/<id>/connections/{requests,results}/` | self-service protocol | results 0600 when secret |
| `<hive>/connections/state.json`, `README.md` | snapshot for agents | default |
| `<hive>/spawn-requests/*.json` | temp requests | default |
| `<hive>/log.jsonl` | activity lines | default |

Environment variables: `MD_BROKER_URL`, `MD_BROKER_TOKEN`, `MD_SLACK_REPLY_CONFIG`, provider key variables, custom secret names, `GH_TOKEN` and `GIT_CONFIG_*` for git, `MD_TUNNEL_DROP_AFTER_S` (test).

Tests that pin behaviour in this area (directory `test/`): `webhook-endpoints.test.cjs` (per-endpoint secrets, unknown id equals wrong secret, legacy `/`, nested path 404, live revoke, per-endpoint schema, 202 for held, token-scoped GET with uniform 404, `?token=` fallback, per-endpoint rate limit, secretless endpoint never served), `slack.test.cjs`, `slack-timeout.test.cjs` (post settles against a stalled connection, download arms a socket timeout), `slack-stop-persist.test.cjs`, `weekly-schedule.test.cjs`, `app-key-guard.test.cjs`. Several are source-text regex checks against `index.ts`, not behavioural tests.

---

## 9. Problems and rebuild notes

### Security

1. **Agents can reconfigure the office's external surface with no approval.** Connection requests (`webhook.add/edit`, `slack.set`, `defaults.set`, `mission.*`) are applied automatically. An agent that has been prompt-injected through a webhook or Slack message can open a new public endpoint with `allow-all`, replace Slack tokens, or redirect all inbound work to itself. Rebuild: every op that widens exposure or changes credentials needs a human confirmation, and the result file should not carry the secret.
2. **Requester identity is a folder name.** All agents share one OS user, so any agent can drop a request into `god`'s folder and gain admin rights over missions. Rebuild: authenticate requests with the per-agent broker token over the loopback broker instead of file drops.
3. **No per-agent scoping.** Every agent gets every enabled integration, every provider key, every custom secret and `GH_TOKEN`. The broker supports allow-lists; the app passes the full list. Rebuild: grants per agent (or per role), default deny.
4. **Slack tokens and webhook secrets are plain text in `config.json`**, with no restrictive file mode, readable by every agent process, and returned whole to the renderer by `config:get`. Rebuild: put them in the sealed store and keep them main-only.
5. **Public HTTP servers bind all interfaces.** The webhook (3849) and Slack event (3847) servers call `listen(port)` with no host, so they are reachable from the LAN directly, bypassing the tunnel. Only the shared secret protects them. Rebuild: bind 127.0.0.1; the tunnel client connects locally.
6. **Slack has no sender allow-list and no approval gate.** Anyone who can DM or mention the bot can direct agents, which may run with permission bypass. Webhooks have `strict` mode; Slack has nothing comparable. Rebuild: allowed users/channels list and the same mode gate.
7. **The reply endpoint lets any agent post anywhere the bot can.** The loopback token is shared through one file; channel and user are caller-chosen. Rebuild: issue per-job reply capabilities bound to one channel and thread.
8. **`communication-only` mode is bypassable** by a caller setting `kind: "communication"`, and the fallback classifier is a regex. Either remove the mode or classify server-side only.
9. **Schema validation fails open.** An unparsable or unsupported endpoint schema accepts every body. Use a real JSON Schema validator and fail closed.
10. **Replay protection is thin.** Custom endpoints only dedupe when the caller sends `x-md-delivery`; there is no timestamp in the HMAC scheme; the delivery map is in memory and lost on restart; the Linear timestamp check named in a comment does not exist.
11. **Secrets in URLs.** `?token=` on the status GET and `query`-type integration auth put credentials where relays and logs see them. Header only.
12. **All inbound traffic crosses a third-party relay** (tunnelmole) that can read bodies and shared-secret headers. HMAC-only auth would at least keep the secret off the wire.
13. **Linux without a keyring**: `safeStorage` degrades to a fixed password; the sealed store then offers no real protection. Detect the backend and warn or refuse.
14. **Guardrails are prompt text.** The four-point guardrail and the "untrusted content" framing are the only barrier between webhook text and an agent with shell access.
15. **Plain-text ledgers.** `trigger-history.json` and `slack-history.json` store full message bodies with default permissions; Slack attachments are never deleted.

### Reliability

16. **The tunnel URL is ephemeral.** It changes on every start and roughly every 12 hours. GitHub, Linear, Telegram and Slack's Request URL must be re-registered by hand each time; Telegram needs the bot token retyped. In practice inbound webhooks stop working silently within a day. Rebuild: a stable address (reserved subdomain, user-supplied tunnel, or a small hosted relay with a durable queue).
17. **tunnelmole is monkey-patched** through a deep import of its internals to stop it calling `process.exit`. Any upgrade can break the patch and take the app down with a relay hiccup. Run the tunnel client in a child process.
18. **Slack webhook mode loses messages** whenever the app or tunnel is down. Polling and socket modes exist for this reason; consider keeping only socket mode plus catch-up.
19. **Slack messages are dropped when no window is open** on the god/agent route, because delivery is an IPC send to the renderer, which owns the prompt queue. Inbound dispatch should not depend on the renderer.
20. **`slackApi` has no timeout**; a stalled connection hangs a poll or a test. `md-slack-reply.cjs` has none either. `gh` calls have none (unverified).
21. **Polling limits**: channel discovery reads one page of 200; at most 30 conversations; history before first start is skipped; string comparison of timestamps.
22. **Whole-file JSON rewrites** for both ledgers, the done-notified list and `config.json`. Several processes write `config.json` (hence the 2 s stat poll). Use a database with transactions.
23. **Port fallback is silent to local callers.** On `EADDRINUSE` the server moves to a random port; anything pointed at 3849 or 3847 locally fails for that session.
24. **Done detection is 5 s polling of the kanban**, in two separate loops (Slack and webhook) with different exactly-once strategies (baseline plus id file versus ledger seeding). Emit an event when a card changes state.
25. **Schedules leave no history.** A mission fire is visible only as a hive message; there is no record of missed, skipped or failed fires.
26. **Webhook callers must poll.** There is no callback or outbound delivery of results.

### Design

27. **Three unrelated inbound pipelines.** Slack goes renderer-queue or temp, webhooks go card plus hive mail or temp, missions go hive mail or temp, each with its own receiver setting (`responder`, `webhookResponder`, per-endpoint `to`, per-mission `to`), ledger and done-detection. A rebuild should have one inbound-event type, one gate, one dispatcher, one ledger.
28. **Three Slack transports** with shared dedupe state is a large surface for one feature. Socket Mode alone covers the need without a public URL.
29. **Dead and vestigial parts**: `org` trigger source, `slackTriage`, legacy single-webhook fields and IPC shims, the `git-https` record kind, unused `libsodium-wrappers` and `localtunnel` dependencies, the unimplemented Linear replay comment.
30. **`sealedStore.ts` is dominated by migration and recovery code** for 0.5.8 regressions (move, held, lost, unchecked, sidecar markers). A fresh build needs only: wrapped random store key, AEAD envelopes bound to ref and use, atomic writes, and "never replace the key unless the keychain positively fails". Keep the use-binding and the app-key guard idea; drop the rest unless migrating existing installs.
31. **Three GitHub paths** (`gh` CLI read, REST integration through the broker, inbound webhook) with three credentials and no shared model.
32. **`index.ts` holds most of the wiring** for this subsystem (Slack door, webhook dispatch, approval, IPC, boot). The modules under `src/main/` are reasonably isolated; the orchestration between them is not, and many tests assert on its source text with regexes.
33. **No OAuth.** Every integration is a pasted long-lived key. That rules out Google, Microsoft and Salesforce and pushes users toward over-scoped personal tokens.
