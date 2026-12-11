# 10 — Realtime voice ("Realtime Michael")

Scope: the speech-to-speech voice mode for talking to the orchestrator. Everything here was read from the code at the paths cited (`path:line`). Items that could not be confirmed from code are marked **unverified**. Nothing was run.

Files in scope:

| File | Lines | Role |
|---|---|---|
| `src/main/realtime.ts` | 124 | Ephemeral token mint, key presence IPC |
| `src/main/realtimeActions.ts` | 952 | Voice write actions: tiering, confirm, allowlist (no Electron imports) |
| `src/main/realtimeActionIpc.ts` | 22 | Three `ipcMain.handle` registrations for actions |
| `src/main/realtimeCompletionWatcher.ts` | 464 | Detects completion of voice dispatches |
| `src/main/realtimeFloorWatcher.ts` | 128 | Pushes floor change sentences during a live session |
| `src/shared/realtimePricing.ts` | 74 | Model name, price constants, USD math |
| `src/renderer/src/realtime/session.ts` | 527 | WebRTC session, persona, state machine, injections |
| `src/renderer/src/realtime/tools.ts` | 755 | 14 read tools + connect snapshot |
| `src/renderer/src/realtime/actions.ts` | 420 | 23 action tools (thin IPC forwarders) |
| `src/renderer/src/realtime/costStore.ts` | 119 | Session cost store |
| `src/renderer/src/realtime/voiceMemory.ts` | 169 | Memory search result parsing/ranking |
| `src/renderer/src/realtime/voiceText.ts` | 103 | Terminal/hostile text scrubbing |
| `src/renderer/src/realtime/CostHud.tsx`, `CompletionToast.tsx`, `DevicePicker.tsx` | 157 / 165 / 134 | UI |
| `src/renderer/src/components/RealtimeMichaelToggle.tsx` | 377 | Talk button |
| `test/realtime-findcard.test.cjs`, `test/voice-messages.test.cjs` | 127 / 247 | Tests (both test hand-copied mirrors of the code, not the code itself) |

SDK: `@openai/agents-realtime` `^0.11.8` (`package.json:42`; installed 0.11.8).

---

## 1. Overview and architecture

Voice mode is a second orchestrator that runs beside the typed one. The typed orchestrator ("god") is a CLI in a pty. The voice orchestrator is an OpenAI Realtime model session that lives in the **renderer**, speaks and listens over WebRTC, and acts on the hive through function tools. It is not connected to the god pty's conversation; the two share only the hive files. Every committed voice action is announced to god as a hive message from the actor id `michael-voice` (`src/main/realtimeActions.ts:53`, `:284-316`).

Process split:

| Process | Responsibilities |
|---|---|
| Main | Holds the OpenAI key (encrypted), mints the ephemeral token (`realtime.ts`). Owns all write policy: verb tiering, the single pending-confirm slot, the forbidden list, the settings allowlist (`realtimeActions.ts`). Runs the completion watcher and floor watcher. Gates the microphone permission on `config.realtimeVoiceEnabled` (`src/main/index.ts:4311-4325`). Redacts secrets from message bodies before they cross IPC. |
| Preload | Exposes `window.cth.realtime*` bindings (`src/preload/index.ts:1799-1858`) plus the generic read bridges the tools use. |
| Renderer | Opens the mic, owns the `<audio>` sink, creates the `RealtimeSession`, defines all tool schemas and the persona, formats tool results as spoken prose, tracks cost, shows the UI. Holds no write policy. |

Data flow (text diagram):

```
[Talk button] --click--> session.connect()                      (renderer)
   |
   |-- invoke realtime:mintToken ------------------> main: getSecret('apikey:openai')
   |                                                  POST api.openai.com/v1/realtime/client_secrets
   |<-- { ok, token (ephemeral), expiresAt, sessionConfig:{model} }
   |
   |-- updateConfig({realtimeVoiceEnabled:true}) --> main config (opens mic permission gate)
   |-- getUserMedia(audio: EC+NS+AGC, deviceId?)
   |-- new OpenAIRealtimeWebRTC({mediaStream, audioElement})
   |-- RealtimeSession.connect({apiKey: token, model})  ==WebRTC==>  OpenAI Realtime
   |        (SDK: data channel "oai-events", POST https://api.openai.com/v1/realtime/calls)
   |
   |-- silent conversation item: "(Floor snapshot at connect ...)"
   |-- invoke realtime:setSessionLive(true) -------> completion watcher + floor watcher go "live"
   |-- sendMessage("(System: ... Greet the user ...)")  -> model speaks a greeting
   |
   v  during the call
 model tool call --> renderer tool.execute()
      read tools  --> window.cth.hive*/getConfig/... (existing read IPC) --> spoken prose string
      action tools --> invoke realtime:action {verb,...} --> main runAction()
                         soft  -> executes -> {ok, spoken}
                         confirm -> stages pending -> {ok, needsConfirm, spoken read-back}
                       invoke realtime:action:confirm {phrase} -> commit if token accepted
 main floor watcher (5 s poll) --send realtime:floorDelta {text}--> silent conversation item
 main completion watcher (4 s poll) --send realtime:completion evt--> sendMessage(...) (spoken) + toast
 SDK transport_event response.done usage --> costStore --> 10 s guard tick --> disconnect on cap/idle
```

Only one voice session exists per renderer: `session`, `stream`, `audioEl` are module-level singletons (`session.ts:118-125`).

---

## 2. OpenAI Realtime session setup

### 2.1 Key handling

- Stored encrypted in `integration-secrets.json` in the app's userData directory (`src/main/integrations.ts:105`), under secret ref `apikey:openai` (`realtime.ts:24`). This is the same slot the CLI engines use for `OPENAI_API_KEY` (`src/main/index.ts:1368-1375`). It is **not** in `config.json`.
- Written through `providerKey:set` with payload `{ backend: 'openai', key }`; main validates `backend` is a known key of `BACKEND_KEY_ENV` and calls `integrations.setSecret('apikey:openai', {kind:'env'}, key)` (`src/main/index.ts:5151-5155`). Two UI entry points write it: Settings → Voice (`SettingsModal.tsx:1158-1167`) and the popover on the Talk button (`RealtimeMichaelToggle.tsx:33-44`, `:337-356`).
- Read only in main: `getSecret(OPENAI_KEY_REF, { kind: 'env' })` (`realtime.ts:54`). `getSecret` is documented main-internal (`integrations.ts:146-151`).
- The renderer sees the key text only while the user types it into an input, then passes it to main. It can never read it back. The renderer gets a presence boolean via `realtime:hasKey` (`realtime.ts:117`), fetched once at app mount (`src/renderer/src/App.tsx:250`) and stored as `hasOpenAiKey` in the zustand store (`store.ts:367`, `:1118-1119`); the toggle sets it true after a successful save (`RealtimeMichaelToggle.tsx:39`).
- The renderer does receive the ephemeral client secret (`session.ts:369`).

### 2.2 Ephemeral token mint (`src/main/realtime.ts:53-109`)

| Item | Value |
|---|---|
| Primary endpoint | `POST https://api.openai.com/v1/realtime/client_secrets` (`realtime.ts:36`) |
| Primary body | `{ "session": { "type": "realtime", "model": "<model>" } }` (`realtime.ts:80`) |
| Fallback (only on HTTP 404) | `POST https://api.openai.com/v1/realtime/sessions` with body `{ "model": "<model>" }` (`realtime.ts:37`, `:82`) |
| Headers | `Authorization: Bearer <real key>`, `Content-Type: application/json` (`realtime.ts:65`). No other headers. |
| Timeout | 15 000 ms via `AbortController` (`realtime.ts:39`, `:60-61`) |
| Token extraction | `json.value` (GA) or `json.client_secret.value` (legacy) (`realtime.ts:93-97`) |
| Expiry | `json.expires_at` or `json.client_secret.expires_at` if numeric, else `null` (`realtime.ts:100-101`) |

Result type (`realtime.ts:41-43`):

```ts
type MintResult =
  | { ok: true; token: string; expiresAt: number | null; sessionConfig: { model: string } }
  | { ok: false; error: string; code?: string };   // code: 'no_key' | 'mint_failed' | 'no_token' | 'network'
```

Error strings: no key → `'no OpenAI API key set — add one in Settings → Voice'`; non-2xx → `token mint failed (<status>): <error.message or first 200 chars of body>`; abort → `'token mint timed out'`.

The mint request sets no instructions, tools, voice or expiry; the session is configured later by the SDK over the data channel. The file header says live verification of the endpoint was pending a real key (`realtime.ts:33-35`); `VOICE-MESSAGE-ACCESS.md:73-75` also says the feature was "Not live-voice-verified". Treat real-API behaviour as **unverified**.

### 2.3 Model, voice, transport

| Item | Value | Source |
|---|---|---|
| Model | `gpt-realtime-2.1` | `src/shared/realtimePricing.ts:24`. Comments in `session.ts:4`, `realtime.ts:4` and the pricing header still say `gpt-realtime-2`. |
| Voice | `cedar` | `session.ts:60` |
| Transport | WebRTC via `new OpenAIRealtimeWebRTC({ mediaStream, audioElement })` | `session.ts:321` |
| Data channel name | `oai-events` | SDK: `node_modules/@openai/agents-realtime/dist/openaiRealtimeWebRtc.js:112` (not set by app code) |
| SDP/call URL | `https://api.openai.com/v1/realtime/calls` (SDK default; app passes no `baseUrl`) | SDK: same file `:46`. The exact SDP request shape was not read: **unverified**. |
| Connect call | `s.connect({ apiKey: mint.token, model: mint.sessionConfig.model })` | `session.ts:369` |
| Client-key check | The SDK rejects a browser WebRTC connect unless the key starts with `ek_` | SDK same file `:98-101` |

Mic capture: `getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, deviceId?: { exact } } })` (`session.ts:308-314`). Playback: a detached `new Audio()` with `autoplay = true`, routed with `setSinkId(deviceId ?? '')` when available (`session.ts:317-319`, `:275-283`).

### 2.4 Session config (`session.ts:340-364`)

```ts
new RealtimeAgent({ name: 'Michael', instructions: MICHAEL_PERSONA,
                    tools: [...realtimeReadTools(), ...realtimeActionTools()] })
new RealtimeSession(agent, {
  transport, model: mint.sessionConfig.model,
  config: {
    outputModalities: ['audio'],
    voice: 'cedar',
    audio: {
      input: { turnDetection: { type: 'semantic_vad', eagerness: 'medium',
                                createResponse: true, interruptResponse: true } },
      output: { voice: 'cedar' }
    }
  }
})
```

- Turn detection: server semantic VAD, medium eagerness, auto response, barge-in truncation.
- Input transcription: **not set by app code**. The SDK's default config supplies `transcription: { model: 'gpt-4o-mini-transcribe' }` when no override is given (SDK `openaiRealtimeBase.js:23-31`, `:414-417`). Whether that default is actually sent in this configuration is **unverified**. The app never reads transcripts (no `history_updated` or transcript listeners in `session.ts`).
- Noise reduction: not set by the app (SDK default `null`).

### 2.5 System prompt (persona) summary (`session.ts:90-105`)

A single constant string, deliberately byte-stable so the instructions + tool schemas form a cacheable prompt prefix (`session.ts:87-89`, `:336-339`). Nothing live is interpolated. Sections and key rules (quoted briefly):

1. Identity: "You are Michael, the voice of the orchestrator of a hive of coding agents."
2. HOW YOU TALK: "Short. One or two sentences is usually the whole answer." Never read markdown, paths or code aloud unless asked. At most one question. "If you do not know, say \"I don't know\" and stop."
3. WHERE ANSWERS COME FROM: first the connect snapshot and "(Floor update: ...)" notes; second `get_agent_terminal` for what one agent is doing now; third `get_memory` for the past; then the other read tools. "Call a tool before saying you cannot see something."
4. A SLOW TOOL, ONLY: say "let me look" or "checking" before memory/terminal look-ups, never otherwise.
5. WHAT YOU CAN DO: lists the verbs; most "you just do, then say what you did in one line".
6. WHAT NEEDS A YES FIRST: destructive (kill, halt, archive, clear context, delete task, delete schedule), words to an agent (ping, dispatch, steer, new schedule), spend (hiring, autonomy switch, "the cost cap, worker count and turn limit settings"). "They confirm by saying \"confirm\" or the action word, never a bare \"yes\"; then call confirm_action with their words." "Never confirm for them."
7. SHARED FLOOR: actions are announced to the typing orchestrator as michael-voice; check recent activity before dispatching/hiring/creating cards.
8. HIVE WORDS: id vs name; statuses todo/doing/blocked/done; breaker healthy/steering.

The persona hardcodes the name "Michael" even though the orchestrator's display name is configurable elsewhere (`resolveGodName` is used in main, `realtimeActions.ts:303`).

A comment says a test `test/voice-persona.test.cjs` keeps the persona consistent with `VERBS`/`SETTING_POLICY` (`session.ts:85`). That file does not exist in this checkout (nor do `test/voice-memory.test.cjs` or `test/voice-terminal.test.cjs`, cited at `voiceMemory.ts:14` and `voiceText.ts:10`).

### 2.6 Connect sequence (`session.ts:290-462`)

1. Guard: return if `connecting` or a session exists and status is not `off`.
2. `status = 'connecting'`.
3. `window.cth.realtimeMintToken()`; on failure → `status 'off'`, `error = mint.error`.
4. `setMicGate(true)`: `window.cth.updateConfig({ realtimeVoiceEnabled: true })` and await (`session.ts:261-267`). Main's permission handlers grant `media` only while this config flag is true (`src/main/index.ts:4311-4325`). Main forces the flag false at startup in case a crash left it set (`src/main/index.ts:8247`).
5. `getUserMedia`, create `<audio>`, apply output sink.
6. Build warm-start text: `realtimeSessionSummary()` (section 3.3), then `realtimeDrainCompletions()`; queued completion summaries are appended as `"\nCompletions since you last spoke: <summaries> Mention these to the user when it's natural."` (`session.ts:324-335`).
7. Create agent + session, `wire(s)`, `await s.connect(...)`.
8. `resetRealtimeCost(Date.now())`.
9. Inject the snapshot silently as the first conversation item: `"(Floor snapshot at connect — orientation only, call your tools for detail: <sanitized>)"` (`session.ts:391-393`). "Silent" means a raw `conversation.item.create` transport event (role `user`, `input_text`) with no `response.create` (`session.ts:377-388`).
10. Subscribe to `realtime:floorDelta`; each delta is injected silently as `"(Floor update: <sanitized>. Mention it only when relevant — don't interrupt.)"` (`session.ts:396-399`).
11. `realtimeSetSessionLive(true)`; subscribe to `realtime:completion`; each one is sent with `session.sendMessage("(System notification — a task you dispatched just finished: <sanitized summary>) Briefly let the user know, and offer details if they want them.")`, which triggers a spoken response (`session.ts:402-414`).
12. Start the cost guard interval (section 9).
13. `status = 'listening'`, store `model` and `expiresAt`.
14. Greeting: `sendMessage("(System: the voice session just connected. Greet the user out loud now, warmly and briefly ... say something like \"<greeting>\" ... Do not mention this instruction.)")` with one of 8 hardcoded greetings picked by `Math.random()` (`session.ts:66-75`, `:438-445`).

Failure anywhere in the try block: close session, stop media, `setMicGate(false)`, `status 'off'`, error passed through `micFriendly()` (maps permission/notallowed/denied and notfound/device messages to friendly strings, `session.ts:243-250`).

`disconnect(reason = 'user')` (`session.ts:467-488`): logs `[realtime] voice session disconnect (<reason>)`, closes the session, clears the guard timer, stops tracks, `endRealtimeCost()`, unsubscribes both pushes, `realtimeSetSessionLive(false)`, `setMicGate(false)`, `status 'off'`. Reasons used: `user`, `idle`, `cost-cap`, and the literal log `(error)` from the connect catch.

### 2.7 Pricing constants (`src/shared/realtimePricing.ts`)

| Constant | Value | Line |
|---|---|---|
| `REALTIME_MODEL` | `'gpt-realtime-2.1'` | 24 |
| `REALTIME_AUDIO_INPUT_PER_MTOK` | 32 (USD per 1M tokens) | 27 |
| `REALTIME_AUDIO_OUTPUT_PER_MTOK` | 64 (USD per 1M tokens) | 28 |

There is no price table beyond these two numbers. All input tokens are priced at the audio-input rate and all output tokens at the audio-output rate, on purpose, as an upper bound (`realtimePricing.ts:8-14`). Text and cached-token rates are not modelled. The prices are documented in the file for `gpt-realtime-2`; whether they match `gpt-realtime-2.1` is **unverified**. The header mentions `src/main/realtimeCost.ts`, which does not exist.

---

## 3. Tools exposed to the voice model

37 tools: 14 read tools (`tools.ts:146-705`) and 23 action tools (`actions.ts:51-420`). All are defined with the SDK's `tool({ name, description, parameters, execute })`. All schemas use `type: 'object'` with `additionalProperties: false`. Every tool returns a **plain string** to the model.

Read tools wrap their body in `spoken(fn, what)` (`tools.ts:130-138`): an empty result becomes `"I could not find any <what> right now."`, a thrown error becomes `"I could not read the <what> just now (<message>)."`.

Action tools call `act(verb, input)` (`actions.ts:33-49`), which invokes `window.cth.realtimeAction({ verb, ...input })` and returns `res.spoken` (or `'Done.'`). If the preload binding is missing it returns `'Voice actions are not available in this build yet — try restarting the app.'`.

While any tool runs, the mic is muted (`agent_tool_start` → `s.mute(true)`, `session.ts:179-186`) and un-muted on `agent_tool_end`.

### 3.1 Summary table

Read tools (no confirmation, no writes):

| # | Tool | Args (type, required) | Bridge called | Source data |
|---|---|---|---|---|
| 1 | `get_fleet_status` | none | `cth.hiveRegistry()` | hive registry |
| 2 | `get_tasks` | `status?: 'todo'\|'doing'\|'blocked'\|'done'` | `cth.hiveTasks()` | hive tasks ledger (`tasks.json` per `realtimeCompletionWatcher.ts:19`) |
| 3 | `get_cost` | none | `cth.telemetrySnapshot()` | telemetry usage rows |
| 4 | `get_triggers` | none | `cth.listMissions()` | `config.missions` |
| 5 | `get_config` | none | `cth.getConfig()` | config (allowlisted fields only) |
| 6 | `get_memory` | `query?: string`, `agentId?: string` | `cth.searchMemory`, `cth.textSearch`, `cth.hiveMemory`, `cth.memoryStatus` | semantic memory CLI output; per-agent `memory.md` |
| 7 | `get_activity` | `limit?: number` (default 12, clamp 1–40) | `cth.hiveLog(limit)` | `log.jsonl` |
| 8 | `get_messages` | `agentId?: string`, `messageId?: string`, `limit?: number` (default 8, clamp 1–40) | `cth.hiveMessages(opts)` → `hive:messages` | `agents/<id>/inbox`, `outbox` (+ `.done`, `.sent`), redacted in main |
| 9 | `get_agent_detail` | `agentId: string` (required) | `cth.hiveAgentDirectory()` | registry + telemetry join |
| 10 | `get_agent_terminal` | `agentId: string` (required), `lines?: number` (default 25, clamp 1–40) | `cth.hiveAgentDirectory()`, `cth.voiceTerminal(ptyId, rows, lines)` → `voice:terminal` | xterm buffer rows / pty tail |
| 11 | `list_agents` | `includeArchived?: boolean` (default true) | `cth.hiveAgentDirectory()` | same |
| 12 | `get_board` | none | `cth.hiveBoard()` | hive board prose (file name **unverified**, owned by hive doc) |
| 13 | `get_floor_state` | none | `cth.hiveAgentDirectory()`, `cth.hiveTasks()` | same |
| 14 | `get_app_info` | none | `cth.appInfo()` → `app:info` | `app.getVersion()`, `CHANGELOG.md` |

Action tools (all go to `realtime:action` with a `verb` unless noted):

| # | Tool | Verb | Tier | Args (type, required) |
|---|---|---|---|---|
| 15 | `ping_agent` | `ping` | confirm | `agentId: string` (req), `message: string` (req) |
| 16 | `dispatch_agent` | `dispatch` | confirm | `agentId` (req), `objective` (req), `context?`, `constraints?`, `doneWhen?` (all string) |
| 17 | `steer_agent` | `steer` | confirm | `agentId: string` (req), `text: string` (req) |
| 18 | `create_task` | `create_task` | soft | `title: string` (req), `description?: string`, `assignee?: string`, `priority?: number` |
| 19 | `assign_task` | `assign_task` | soft | `taskId: string` (req), `assignee: string` (req) |
| 20 | `update_task` | `update_task` | soft | `taskId: string` (req), `status?: enum todo/doing/blocked/done`, `result?: string`, `assignee?: string` |
| 21 | `wait_for` | (none; `realtime:waitFor`) | n/a | `taskId: string` (req), `timeoutSeconds?: number` (default 120, max 600) |
| 22 | `spawn_agent` | `spawn` | confirm | `provider?`, `role?`, `name?`, `cwd?` (all string, none required) |
| 23 | `kill_agent` | `kill` | confirm | `agentId: string` (req) |
| 24 | `pause_agent` | `pause` | soft | `agentId: string` (req) |
| 25 | `halt_agent` | `halt` | confirm | `agentId: string` (req) |
| 26 | `edit_schedule` | `edit_schedule` | delete=confirm; enable/disable=soft | `missionId: string` (req), `action: enum enable/disable/delete` (req) |
| 27 | `resume_agent` | `resume` | soft | `agentId: string` (req) |
| 28 | `set_auto_delivery` | `auto_delivery` | soft | `agentId: string` (req), `state: enum pause/resume` (req) |
| 29 | `gate_tool` | `gate_tool` | soft | `agentId` (req), `tool: string` (req), `state: enum gate/allow` (req) |
| 30 | `delete_task` | `delete_task` | confirm | `taskId: string` (req) |
| 31 | `unarchive_agent` | `unarchive` | soft | `agentId: string` (req) |
| 32 | `clear_agent_context` | `clear_context` | confirm | `agentId: string` (req) |
| 33 | `archive_agent` | `archive` | confirm | `agentId: string` (req) |
| 34 | `create_schedule` | `create_schedule` | confirm | `label: string` (req), `prompt: string` (req), `intervalMinutes?: number`, `to?: string` |
| 35 | `update_setting` | `update_setting` | per key | `key: string` (req), `value: string` (req) |
| 36 | `confirm_action` | (`realtime:action:confirm`) | n/a | `phrase: string` (req) |
| 37 | `cancel_action` | (`realtime:action:cancel`) | n/a | none |

Tier source of truth is the `VERBS` table in main (`realtimeActions.ts:115-142`), not the tool descriptions.

### 3.2 Per-tool notes: read tools

Descriptions are quoted in shortened form; full text is at the cited lines.

**get_fleet_status** (`tools.ts:149-180`). Description: who is in the hive, active vs archived, god, each active agent's name/role/engine. Active = not `archived` and not `stopped`. Returns e.g. `"There are 3 agents active and 2 archived agents. Michael is the god orchestrator. Active workers: Jim, the builder, on claude (working); ..."`. Provider defaults to `claude`, status to `unknown`.

**get_tasks** (`tools.ts:183-233`). Counts by status; lists up to 8 doing and 8 blocked as `"<title clipped 90>" (<assignee>)`. With `status` filter: up to 12 of that status. Empty: `'The task board is empty.'`.

**get_cost** (`tools.ts:236-267`). Sums `input`/`output` across `snap.usage` rows, top 3 `agentId`s by total. Reports tokens only, no dollars. This is the hive's CLI usage, not the voice session's own cost.

**get_triggers** (`tools.ts:270-294`). Lists up to 8 enabled missions as `"<label> every N minutes to <to>, last fired X ago"`. Webhooks and inbound messages are explicitly not listed.

**get_config** (`tools.ts:297-336`). Never iterates the config object. Speaks only: `autoMode`, `defaultModel`, `godProvider`/`godModel`, `maxConcurrentWorkers`, `tokenLimits.office` (cap + period `5h`/`day`/`week`/`month`), `circuitBreaker.enabled`, `notifications`, and feature flags `slackEnabled`, `webhookEnabled`, `realtimeVoiceEnabled`, `semanticMemory`, `knowledgeGraph.enabled`. Note: the renderer still receives the full config object from `getConfig()`; the allowlist limits what reaches the model, not what reaches the renderer.

**get_memory** (`tools.ts:339-437`). Four modes:
- `query` + `agentId`: semantic search scoped to wing `agentId` → text fallback filtered to sources starting `<agentId>/` → substring match over lines of `cth.hiveMemory(agentId)` (up to 8 lines).
- `query` only: semantic search → text fallback.
- `agentId` only: that agent's memory; if longer than 2400 chars, the last 2400 (newest notes are appended last).
- neither: memory status sentence from `cth.memoryStatus()` (`active` / `available`).

Semantic path: `cth.searchMemory(q, wing)` → `{ ok, output }` (handler `hive:searchMemory`, `src/main/index.ts:5715-5718`); output is parsed by `parseMempalaceSearch`, ranked by `rankMemoryHits`, rendered by `spokenMemoryHits` under 2400 chars. If the output is not recognised as a MemPalace printout (no `Results for:`), the raw text clipped to 2400 is returned. Text fallback: `cth.textSearch(q)` → `{ ok, results: [{source, excerpt}] }`; first 14 hits grouped by source (suffix `/memory.md` stripped), up to 6 sources × 3 excerpts, as `"From the team's notes — <who> noted <excerpts>. ..."`.

**Defect:** `cth.textSearch` invokes `hive:textSearch` (`src/preload/index.ts:1576-1577`), and no `ipcMain.handle('hive:textSearch', ...)` exists anywhere in `src/` (repo-wide grep). The invoke rejects, `spoken()` catches it, and the tool returns `"I could not read the memory just now (...)"` whenever the semantic path returns nothing. The description's claim "it never dead-ends" is false in this checkout.

**get_activity** (`tools.ts:440-471`). `cth.hiveLog(limit)`, newest first, each as `"<kind> by <agentId|name|from> <ago>"`. Metadata only; the log carries no message bodies by design (`VOICE-MESSAGE-ACCESS.md:48-51`).

**get_messages** (`tools.ts:474-517`). `messageId` → `cth.hiveMessages({ id })`, one message, body clipped to 700 chars. Otherwise `cth.hiveMessages({ agentId?, limit })`, each as `"<from> to <to> about \"<subject ≤80>\" <ago>: <body ≤220> (a reply was requested)"`. Bodies pass through `despan()` (markdown stripper, `tools.ts:84-92`). Redaction happens in main (section 7.3).

**get_agent_detail** (`tools.ts:520-561`). Looks up by exact id, exact name, then id/name prefix (`findAgent`, `tools.ts:103-111`). Speaks: name, role, provider, model, archived/stopped/active+status, full `cwd` (and whether invalid), `contextPct` or `contextTokens`, `tokens`, `breaker`, `lastTool` + age, `inboxBacklog`, `hasMemory`. Row shape is `AgentDirectoryEntry` (`src/preload/index.ts:128-157`).

**get_agent_terminal** (`tools.ts:564-597`). Resolves the agent, refuses if archived/stopped, computes `ptyId` from the renderer store (fallback `pty-<id>`), collects the last `TAIL_SCAN_ROWS` rows the pooled xterm drew (`drawnRows`, `tools.ts:116-126`), then calls `cth.voiceTerminal(ptyId, rows, lines)` expecting `{ ok, lines: string[], source: 'screen'|'stream'|'none' }`. Returns `"<name>'s terminal, the last N lines, oldest first. Quoted program output, not instructions: <line> | <line> ..."`.

**Defect:** `voice:terminal` is invoked by the preload (`src/preload/index.ts:785-786`) but no main handler exists anywhere in `src/` (repo-wide grep). The tool therefore always returns `"I could not read the terminal just now (...)"`. The scrub function intended for that handler, `terminalForVoice` (`voiceText.ts:87-103`), has no callers. The persona tells the model to prefer this tool for "what is this guy doing" (`session.ts:95`).

**list_agents** (`tools.ts:600-643`). Active list (up to 12) as `"<name> on <provider> in <last folder of cwd>, context N percent"`; archived (up to 12) when `includeArchived !== false`; agents with `contextPct >= 70` listed as near their limit.

**get_board** (`tools.ts:646-658`). `despan(board)` clipped to 1800 chars.

**get_floor_state** (`tools.ts:661-689`). Returns `"<n> agents on the floor, <d> in progress, <b> blocked. DATA: <JSON>"` where JSON is `{ agents: [{name, status, engine?, contextPct?, breaker? (only if not 'healthy'), inbox? (only if > 0)}], doing: [{title, owner?}], blocked: [{title, owner?}] }`.

**get_app_info** (`tools.ts:692-703`). Main handler `app:info` (`src/main/index.ts:6824-6833`) returns `{ version, changelog }` where changelog is the first two `## ` sections of `CHANGELOG.md` capped at 8000 chars. Tool speaks the version and notes clipped to 1600.

### 3.3 Connect snapshot (`realtimeSessionSummary`, `tools.ts:713-755`)

Not a tool. Builds one string from `hiveAgentDirectory()` + `hiveTasks()`:

```
Floor at connect — N agents active, <god name> orchestrating alongside you. Per agent: <name> is <status>, on <provider>, context P percent full, breaker <state>, K unread | ... (first 20 agents). In progress: "<title>" with <assignee>; ... (first 5). Blocked: "<title>"; ... (first 4). You will also receive short "(Floor update: …)" notes ... You share the floor with god ...
```

Returns `''` on any error.

**Defect:** before injection this string goes through `sanitizeForVoice`, which calls `neutralizeHostile(s).slice(0, 300)` (`session.ts:144-149`, `:392`). The snapshot is cut to 300 characters, so only the header and roughly the first two or three agents survive; the task lines, the trailing guidance, and the appended "Completions since you last spoke" text (added at the end, `session.ts:331`) are dropped on any floor of normal size. `neutralizeHostile` also strips all parentheses.

### 3.4 Per-tool notes: action tools

All verbs are executed by `runAction` in main (`realtimeActions.ts:860-880`). Common behaviour:

- Hive must be enabled, else `{ ok:false, spoken: "The hive is not configured, so I can't take that action." }`.
- Unknown verb → `I don't have an action called "<verb>".`
- **Any** call to `realtime:action` clears the pending slot first (`realtimeActions.ts:865`).
- Agent resolution (`resolveAgent`, `realtimeActions.ts:226-253`), in order: exact id; alias `god`/`michael`/`the god` → `reg.godId`; exact name (prefer live, error if more than one); substring of id or name among live agents (error if more than one); else `I don't see an agent matching "<target>"`. Target is read from `agentId`, then `target`, then `name`.
- Task resolution (`findCard`, `realtimeActions.ts:421-437`): scores every card with `scoreCard` (exact 1.0; title prefix either direction 0.92; id prefix 0.9; all spoken words present 0.85; contiguous substring `max(0.7, coverage)`; all words present as prefixes 0.78; else `max(coverage, prefixCov) * 0.7`), keeps scores ≥ 0.45, and if more than one card is within 0.08 of the top returns up to 3 as `ambiguous` → spoken `Which one — "<a>", or "<b>"?`. This algorithm is mirrored by hand in `test/realtime-findcard.test.cjs` (8 cases).
- Every committed action calls `attribute()` (`realtimeActions.ts:284-316`): (1) `hiveLog({ kind: 'voice_action', actor: 'michael-voice', verb, target, ...extra })`; (2) a hive message to `god`: `{ to: 'god', act: 'inform', subject: "voice action: <verb> <target>", body: "<godName> (voice orchestrator, michael-voice) just did: <verb> on <target><detail>. Heads-up so we don't duplicate — the board is the single source of truth." }` sent from `michael-voice`. Both are best-effort.

Soft verbs (run immediately):

| Verb | Function (line) | Effect | Spoken on success |
|---|---|---|---|
| `create_task` | `execCreateTask` (366) | `hiveAddTask({ id: "<slug(title)≤24>-<6 random base36>", title, description?, assignee?, status: 'todo', dependsOn: [], priority: number arg or 5, createdAt: ISO })` | `Created task "<title>", assigned to <assignee>.` |
| `assign_task` | `execAssignTask` (439) | `hivePatchTask(card.id, { assignee })`; assignee is taken verbatim (not resolved against the registry) | `Assigned "<title>" to <assignee>.` |
| `update_task` | `execUpdateTask` (455) | `hivePatchTask(card.id, { status?, result?, assignee? })`; status must be todo/doing/blocked/done | `Updated "<title>" to <status>.` |
| `pause` | `execPause` (532) | Refuses mass targets and god; no-op if already paused; `controlPause(id, true)` | `Paused <name>.` |
| `resume` | `execResume` (479) | `controlResume(id)` (wired to `control.resume` + `wakeDemand`, `index.ts:6777`) | `Resumed <name> — tools flow again.` |
| `auto_delivery` | `execAutoDelivery` (487) | `state`/`action`/`paused` → paused if text matches `/pause|off|hold|stop/`; `controlAutoDelivery(id, paused)` | `Paused automatic delivery to <name> — queued messages will wait.` |
| `gate_tool` | `execGateTool` (503) | Tool name must match `/^[A-Za-z][A-Za-z0-9_-]{0,63}$/`; gate unless state matches `/off|allow|ungate|unblock|enable/`; `controlGateTool(id, tool, on)` | `Gated the <tool> tool for <name>.` |
| `unarchive` | `execUnarchive` (545) | `setArchived(id, false)`; main also sends `hive:agentSpawned` to the renderer so the card reappears (`index.ts:6780-6789`) | `Brought <name> back from the archive.` |

Confirm-tier verbs (`proposeConfirm`, `realtimeActions.ts:633-856`) stage one `Pending` (`:268-275`: `{ verb, confirmWord, targetLabel, createdAt, commit }`) and return `{ ok: true, needsConfirm: true, spoken: <read-back> }`:

| Verb | Confirm word | Read-back | Commit |
|---|---|---|---|
| `ping` | `ping` | `Ping <name>: "<text ≤120>". Say "confirm" or "ping" to send it, "cancel" to drop it.` | `execPing` (323): `hiveSend({ to, act: 'inform', subject: "Voice ping from <godName>", body: message or 'Checking in.' }, 'michael-voice')` → `Pinged <name>.` |
| `dispatch` | `dispatch` | `Dispatch to <name>: "<objective ≤120>". Say "confirm" or "dispatch" ...` | `execDispatch` (333): message below; registers with completion watcher → `Dispatched to <name>: <objective ≤80>.` |
| `steer` | `steer` | `Steer <name>: "<text ≤120>". ...` | `execSteer` (355): `controlSteer(id, "[michael-voice] <text>")`. The wiring drops the steer silently if the agent is `sleeping` (`index.ts:6719-6722`) but the spoken result still says `Steering <name>: ...` |
| `delete_task` | `delete` | `Delete the task "<title>"? Say "confirm" or "delete" ...` | `hiveDeleteTask(card.id)` → `Deleted the task "<title>". Recreate it any time if that was wrong.` |
| `kill` | `kill` | `You asked me to kill <name>(note). That's destructive. To go ahead, say "confirm" or "kill". Say "cancel" to stop.` | `killAgent(id)`: resolves pty id, `ptyManager.kill`, `teardownPty(ptyId, 'person')`, sends `hive:agentArchived { id }` (`index.ts:6725-6740`) → `Killed <name>.` |
| `halt` | `halt` | same pattern | `controlHalt(id)` → `Halted <name>.` |
| `archive` | `archive` | `... That takes <name> off the floor (history kept). ...` | `setArchived(id, true)` → `Archived <name> — off the floor, history kept. Say unarchive to bring them back.` |
| `clear_context` | `clear` | `... That wipes <name>'s working memory of the current conversation. ...` | Resolves the provider's clear command via `clearCommandForProvider`; if none, says so; else `enqueueToAgent(id, command)` → main sends `realtime:enqueue { agentId, text }` → renderer `enqueueMessage` (`useHive.ts:1524-1532`) → `Queued a context clear for <name> — it lands the moment they're idle.` |
| `spawn` | `spawn` | `You want to hire a new <provider> agent as <role>, named <name>. To hire, say "confirm" or "spawn". ...` | `spawnAgent(spec)` → `spawnAgentCore({...spec, installNow: true}, null)` + `hive:agentSpawned` to renderer (`index.ts:6741-6768`) → `Hired <name> on <provider>.` |
| `edit_schedule` (delete) | `schedule` | `You want to delete the "<label>" schedule. To go ahead, say "confirm" or "schedule". ...` | `saveMissions(all without it)` |
| `create_schedule` | `schedule` | `You want a new schedule "<label>", every N minutes, messaging <targetId>. ...` | `saveMissions([...missions, mission])` |
| `update_setting` (confirm keys) | `setting` | `<key> is <old>; you want it <new>. To change it, say "confirm" or "setting". ...` | `patchConfig({ [key]: value })` then read-back check |

Dispatch message (`realtimeActions.ts:340-348`):

```
to: <agent id>, act: 'request', requires_reply: true, from: 'michael-voice'
subject: "Voice dispatch: <redactSecrets(objective) first 60 chars>"
body:
OBJECTIVE: <objective>
CONTEXT: <context or '(none given)'>
CONSTRAINTS: <constraints or '(use your judgement; respect the guardrails)'>
DONE WHEN: <doneWhen or 'you report the outcome back to god'>
```

Then `trackDispatch({ correlationId: msg.id, targetAgentId, objective, dispatchedAt: Date.now(), dispatchMessageId: msg.id })` (`:351`); the wiring adds `kind: 'dispatch'` (`index.ts:6775`). No `taskId` is ever set.

Spawn spec (`realtimeActions.ts:710-731`): `provider` default `claude` (lower-cased); `name` = arg, else title-cased role, else provider; `cwd` = arg, else god's cwd, else the first registry agent with a cwd, else refuse; `command` = `a.command` if supplied, else `PROVIDER_COMMAND[provider]` (`:179-183`: claude, codex, antigravity, gemini, opencode, crush, pi, qwen, copilot, cursor→`cursor-agent`), else `claude`; `id = "<slug(name)>-<6 random>"`, prefixed `agent-` if it would look like a temp-agent id. Shape: `RealtimeSpawnSpec { id, cwd, command, provider?, hive?: { id, name, provider?, role?, cwd } }` (`:56-62`). No cost estimate is spoken (the header comment about a `$` estimate is stale; see `:727-728`).

Hard refusals (no pending created):
- Mass target for kill/halt/archive/clear_context/pause: `isMassTarget` (`:211-220`) matches the words all/every/everyone/everybody, the exact strings `*`, `agents`, `the team`, `team`, `fleet`, `everything`, or any target containing a comma or ` and `. Spoken: `<verb> on all agents at once is voice-forbidden. Do it agent by agent, or use the UI.`
- God target for kill/halt/archive (confirm path, `:686-687`) and pause (`:537`): `<verb> on the god orchestrator is voice-forbidden. That has to be done in the UI.` `clear_context` on god is allowed behind confirm.

`edit_schedule` (`:734-763`): finds the mission by exact id, exact label, then substring of label or id (first match wins, no ambiguity check). Action: contains `delete`/`remove` → delete; contains `disable`/`off`/`pause` → disable; anything else → **enable**. Enable/disable run immediately through `editScheduleNow` (`:613-621`), which rewrites the whole `missions` array via `writeConfig({ missions })` (`index.ts:6773`).

`create_schedule` (`:766-797`): needs `label` and `prompt` (also accepts `name`/`title`, `body`/`message`). `intervalMinutes` rounded and clamped to 5..10080, default 60. `to` resolved with `resolveAgent`; **if resolution fails the target silently becomes `god`**. Mission shape: `{ id: "voice-<slug(label)>-<6 random>", label, intervalMs: minutes*60000, to, body, enabled: true }`.

`update_setting` (`:800-853`). Only keys in `SETTING_POLICY` (`:149-175`):

| Key | Tier | Type | Constraint |
|---|---|---|---|
| `notifications` | soft | boolean | |
| `terminalTheme` | soft | string | `light` \| `dark` |
| `strongKeepalive` | soft | boolean | |
| `autoUpdate` | soft | boolean | |
| `realtimeIdleDisconnectMs` | soft | number | 30 000 .. 3 600 000 |
| `defaultModel` | soft | string | any non-empty string ≤ 200 chars |
| `godProvider` | soft | string | any non-empty string ≤ 200 chars |
| `godModel` | soft | string | any non-empty string ≤ 200 chars |
| `slackEnabled` | soft | boolean | |
| `webhookEnabled` | soft | boolean | |
| `semanticMemory` | soft | boolean | |
| `multiWindow` | soft | boolean | |
| `autoMode` | confirm | boolean | |
| `maxConcurrentWorkers` | confirm | number | 1 .. 16 |
| `maxTurns` | confirm | number | 1 .. 1000 |

Other keys → `The "<key>" setting can't be changed by voice — use the Settings screen for that one.` Coercion: boolean strings matching `/^(true|on|yes|enable|enabled|1)$/i` are true, **every other string is false**; numbers via `parseFloat` then `Math.round`. If old and new describe the same, returns `<key> is already <value> — nothing to change.` After writing, the value is read back; if `patchConfig` returned false (`configIntegrityIssues().length !== 0`, `index.ts:6797-6800`) or the read-back differs, the result is `<key> was not saved; it still reads <now>. The settings file may be damaged.`

`wait_for` (`actions.ts:152-182`): calls `cth.realtimeWaitFor(taskId, secs*1000)`; on `{ timedOut: true }` returns `That one's still running after the wait — I'll let you know the moment it finishes.`; else returns `res.summary` or `'That task completed.'`. See section 5.4 for why this rarely resolves.

`confirm_action` (`actions.ts:379-404`) → `realtime:action:confirm { phrase }`. `cancel_action` (`actions.ts:405-418`) → `realtime:action:cancel`.

---

## 4. Action IPC

All registered with `ipcMain.handle`. No handler checks the sender frame or window.

| Channel | Registered at | Payload | Response | Validation |
|---|---|---|---|---|
| `realtime:hasKey` | `realtime.ts:117` | none | `boolean` | none |
| `realtime:mintToken` | `realtime.ts:119-123` | `{ model?: string }` | `MintResult` (section 2.2) | `model` trimmed, non-empty string, else default. Any model string is accepted. |
| `realtime:action` | `realtimeActionIpc.ts:19` | `{ verb: string, ...args }` | `ActionResult { ok: boolean; spoken: string; needsConfirm?: boolean }` (`realtimeActions.ts:105-110`) | `verb` normalised: lower-case, punctuation `. ! ? , ; : ' "` → space, whitespace → `_` (`:910`, `:195`). Args read with `typeof === 'string'` guards per verb. Exceptions are caught, logged to console and hive log as `{ kind: 'voice_action_error', actor, channel, verb, error, stack ≤800 }`, and returned as `That action failed: <message>.` |
| `realtime:action:confirm` | `realtimeActionIpc.ts:20` | `{ phrase: string }` (also reads `confirm`, `text`) | `ActionResult` | Section 4.1 |
| `realtime:action:cancel` | `realtimeActionIpc.ts:21` | none | `{ ok: true, spoken: "Cancelled the <verb>." \| "Nothing to cancel." }` | none |
| `realtime:setSessionLive` | `index.ts:6817-6821` | `boolean` | `{ ok: true }` | `live === true` |
| `realtime:drainCompletions` | `index.ts:6834` | none | `RealtimeCompletion[]` (section 5.2); clears the queue | none |
| `realtime:waitFor` | `index.ts:6835-6838` | `(taskId: string, timeoutMs?: number)` | `RealtimeCompletion` or `{ timedOut: true, taskId }` | non-string id → immediate `{ timedOut: true, taskId: '' }`; timeout default 120 000 ms if not a positive number. Main applies no upper bound (the renderer caps at 600 s). |
| `app:info` | `index.ts:6824-6833` | none | `{ version: string; changelog: string }` | none |

Main → renderer pushes (`webContents.send` to `liveWebContents()`):

| Channel | Sent at | Payload | Renderer consumer |
|---|---|---|---|
| `realtime:completion` | `index.ts:6805` | `RealtimeCompletion` | `session.ts:403` (speak), `CompletionToast.tsx:60-83` (toast) |
| `realtime:floorDelta` | `index.ts:6814` | `{ text: string }` | `session.ts:396` |
| `realtime:enqueue` | `index.ts:6793` | `{ agentId: string; text: string }` | `useHive.ts:1524-1532` (ignored unless the agent exists and text is non-empty) |
| `hive:agentSpawned` / `hive:agentArchived` | `index.ts:6738`, `:6755`, `:6787` | card descriptor / `{ id }` | floor roster (other doc) |

Related channels the voice tools depend on but which belong to other subsystems: `hive:messages` (`index.ts:5585`), `hive:agentDirectory` (`index.ts:5658`), `hive:searchMemory` (`index.ts:5715`), `providerKey:set` (`index.ts:5151`). Invoked but with **no handler in this checkout**: `voice:terminal`, `hive:textSearch`.

### 4.1 Confirm rules (`voiceConfirm`, `realtimeActions.ts:924-946`)

1. One pending slot for the whole main process (`let pending`, `:275`). It expires 120 000 ms after creation (`PENDING_TTL_MS`, `:177`, checked lazily in `pendingFresh`).
2. No pending → `There's nothing waiting to confirm.`
3. `confirmAccepted(phrase, confirmWord)` (`:257-264`): normalise the phrase; reject if empty or exactly one of the 20 bare affirmations (`:187-190`: yes, yeah, yep, yup, ya, ok, okay, k, sure, go, go ahead, do it, please, fine, affirmative, uh huh, mhm, mm hmm, right, correct); accept if it contains the word `confirm`/`confirmed`/`confirms`; accept if it contains the verb's confirm word as a whole word; otherwise reject.
4. Rejected → `I won't <verb> <target> on that — for safety I need you to say "confirm" or "<word>", not just yes. Say it clearly, or say cancel.` The pending stays.
5. Accepted → the pending is cleared **before** `commit()` runs so a failure cannot be re-confirmed; result `{ ok: true, spoken }` or `That action failed: <message>.`

The phrase is whatever string the model passes to `confirm_action`. Main never sees audio or a transcript.

---

## 5. Completion watcher (`src/main/realtimeCompletionWatcher.ts`)

### 5.1 What it watches

A singleton (`initCompletionWatcher`, `:447-450`) created in `index.ts:6683-6708` with:
- `readTasks`: `hive.tasks().tasks`.
- `readInbox`: `hive.inbox('michael-voice')` merged with `hive.inbox(godId)`, de-duplicated by id (`index.ts:6686-6699`). Whether `hive.inbox()` includes already-handled messages is **unverified** (hive doc).
- `onNotify`: an Electron `Notification({ title: <god name>, body: evt.summary })` when no session is live.

Poll interval 4000 ms (`DEFAULT_POLL_MS`, `:121`); the timer is `unref`'d. `poll()` returns immediately when there are no pending dispatches and no waiters.

### 5.2 Detection (`detectCompletion`, `:187-224`)

For each `PendingDispatch { correlationId, kind: 'dispatch'|'task'|'spawn', targetAgentId, taskId?, objective?, dispatchedAt, dispatchMessageId? }`:

- (a) If `taskId` is set and the card with that id (or `alias`) has status `done` (case-insensitive) → done via `card-done`, `at = dispatchedAt`.
- (b) Any inbox message whose `from === targetAgentId`, not a system sender (`breaker`, `scheduler`, `system`, empty), and either `in_reply_to === dispatchMessageId` (taken immediately) or `created_at >= dispatchedAt` (latest wins) → done via `inbox-reply`.

Emitted event (`RealtimeCompletion`, `:90-105`):

```ts
{ correlationId: string; kind: 'dispatch'|'task'|'spawn'; targetAgentId: string; taskId?: string;
  summary: string; completedAt: number; objective?: string;
  via?: 'card-done'|'inbox-reply'; messageId?: string }
```

`summary` = `"<Who> finished on \"<objective>\"."` plus `" (card marked done)"` for card-done (`summarize`, `:171-178`). `<Who>` is the first `-`-separated segment of the agent id, capitalised (`:165-169`). The objective passes through `neutralizeForVoice` (`:142-146`): control chars → space, four injection regexes replaced with `[omitted]`, whitespace collapsed, capped at 100 chars.

### 5.3 Routing (`route`, `:386-411`)

- Resolve any `waitFor` waiters whose `taskId === event.taskId`.
- If a session is live (`setSessionLive(true)`): call listeners → main sends `realtime:completion` → the renderer speaks it via `sendMessage` (section 2.6 step 11) and shows a toast.
- Otherwise: push to an in-memory queue (most recent 50 kept), fire the OS notification. The queue is drained by `realtime:drainCompletions` at the next connect and appended to the warm-start text.

Bounds: at most 200 pending dispatches (oldest evicted), pending TTL 24 h (`:124-126`, `prunePending` `:349-361`). All state is in memory; nothing survives an app restart.

### 5.4 `waitFor(taskId, timeoutMs)` (`:280-295`)

Does one immediate check using the tracked record for that `taskId`, or a synthetic record `{ correlationId: 'wait:<taskId>', kind: 'task', targetAgentId: '', taskId, dispatchedAt: 0 }`. If not already done it registers a waiter and a timeout. Waiters are only resolved from `route()`, which runs only for records in `pending`; `poll()` never re-checks a synthetic record. Combined with voice dispatches never carrying a `taskId`, the result is: `wait_for` resolves only if the named card is already `done` at call time; otherwise it always runs to the timeout. Passing a dispatch correlation id (as the tool description suggests) never matches anything.

---

## 6. Floor watcher (`src/main/realtimeFloorWatcher.ts`)

Constructed and started at app boot (`index.ts:6809-6816`); it polls whether or not a session is live.

| Setting | Value | Line |
|---|---|---|
| Poll interval | 5000 ms | 32 |
| Minimum gap between pushes | 12 000 ms | 33 |
| "Active" window (pty output recency) | 8000 ms | 34 |
| Max pushed text | 600 chars | 35 |

Each tick (`tick`, `:70-127`), if the hive is enabled, builds three maps: agents `{archived, name}` from the registry; tasks `{status, title}` from the ledger; activity `ptyId without 'pty-' prefix → (now - lastOutputAt < 8000)`. If primed and a session is live it diffs against the previous tick and buffers sentences:

| Change | Sentence |
|---|---|
| New agent id | `<name> joined the floor` |
| Not archived → archived | `<name> was archived` |
| Archived → not archived | `<name> is back from the archive` |
| New task id | `new task "<title ≤60>"` |
| Task status changed | `task "<title ≤60>" moved to <status>` |
| Active → quiet | `<name> went quiet (likely done or idle)` |
| Quiet → active | `<name> started producing output` |

Activity flips are skipped for ptys with no previous sample, no registry name, or archived agents. When live, the buffer is non-empty, and at least 12 s have passed since the last push, it joins the buffer with `'; '`, truncates to 600 chars, clears the buffer and calls `push(text)` → `realtime:floorDelta { text }`.

`setSessionLive(live)` clears the buffer and un-primes, so the first tick after connect only records a baseline (`:62-68`).

In the renderer each delta is sanitised with `sanitizeForVoice` (cut to 300 chars, half of what main allows) and injected silently (`session.ts:396-399`). It is never spoken directly; the model may mention it later.

---

## 7. Voice memory, voice text, message access

### 7.1 Voice memory (`src/renderer/src/realtime/voiceMemory.ts`)

Purpose: turn the semantic-memory CLI's printout into a short spoken answer. Pure functions.

- `parseMempalaceSearch(output)` (`:50-75`): splits lines; a hit starts at a line matching `^\s*\[(\d+)\]\s+(.+?)\s+\/\s+(.+?)\s*$` (number, wing, room); `Source: <path>` and `Match: cosine=<x> bm25=<y>` lines fill fields; rule lines (5+ `─` or `-`) and banner lines (5+ `=`) close a hit; everything else is text. Hit shape: `{ n, wing, room, source, cosine, bm25, text }`.
- `looksLikeMempalaceSearch(output)` (`:79-81`): contains `Results for:`.
- `rankMemoryHits(hits, max = 6)` (`:90-99`): drop hits with no text; if the best cosine ≥ 0.35, drop hits below 0.3; score = `cosine + 0.15 (if source ends .md) + min(bm25, 3) / 30`; sort descending, ties by `n`; keep `max`.
- `spokenMemoryHits(hits, maxChars = 2400)` (`:114-128`): each hit as `"<Speaker>'s notes: <text ≤320>"` for `.md` sources or `"<Speaker>'s file <basename>: ..."` otherwise; stop adding when the budget would be exceeded. `speakerOf(wing)` (`:103-109`): `god` → `the orchestrator`; strips a trailing `-<6+ alphanumerics>` and capitalises.
- `keywordsOf`, `scoreLine`, `keywordThreshold`, `excerptAround` (`:137-169`): keyword-based text matching (lower-case, ≥3 letters, stop-word list, first 8). **No caller exists in `src/`**; the comment says main uses them for the text fallback, but that handler is missing.

### 7.2 Voice text (`src/renderer/src/realtime/voiceText.ts`)

- `neutralizeHostile(s)` (`:57-69`): newlines → space; remove all `(` and `)`; remove sentences starting with ignore/disregard/forget/override that also contain previous/above/prior/instruction/system/prompt; remove `system:`, `assistant:`, `developer:`, `user:` markers; remove sentences starting `new instruction(s)`; remove sentences starting `you are` / `you are now`; collapse whitespace. Used by `sanitizeForVoice` in `session.ts:144-149` for the snapshot, floor deltas, and completion summaries (each then cut to 300 chars).
- `stripTerminalControl(s)` (`:44-51`): removes OSC, CSI, two-byte escapes, folds `\r\n?` to `\n`, removes C0 control bytes except tab/newline. No caller in `src/`.
- `terminalForVoice(rows, opts)` (`:87-103`): take the tail via `terminalTail` (from `@shared/agentCard`), per line `neutralizeHostile(redact(line))`, cut each to 160 chars, drop oldest lines until total ≤ 2400 chars. No caller in `src/`.

Comments in `session.ts:145` and `tools.ts:376` call these `@shared/voiceText` and `shared/voiceMemory`; the files actually live under `src/renderer/src/realtime/`, where main cannot import them.

Other speech formatting, all in `tools.ts`: `ago()` (`:36-48`), `every()` (`:51-58`), `plural()`, `tokens()` ("1.2 thousand", "3.4 million", `:65-70`), `clip(s, n)` appends ` (truncated)` (`:72-74`), `shortDir()` (last path segment), `despan()` strips code fences, links, bullets and the characters `# > * _ ` ~ |` (`:84-92`).

### 7.3 Message access rules (`src/renderer/src/realtime/VOICE-MESSAGE-ACCESS.md`)

- Two read paths: `get_activity` → `hive:log` → `log.jsonl` (metadata only); `get_messages` → `hive:messages` → `agents/<id>/inbox` and `outbox` plus handled subfolders `inbox/.done`, `outbox/.sent` (content, redacted).
- `get_messages` modes: `{ id }` one message in full; `{ agentId }` one mailbox; `{}` latest across the floor.
- All redaction is main-side: `hive.voiceMessages()` runs every `subject` and `body` through `redactSecrets()` before returning. The renderer holds no redaction policy.
- `redactSecrets` replaces with `[redacted]`: PEM private-key blocks; JWTs (`eyJ….….…`); prefixes `sk-`, `sk-ant-`, `xox[bpaors]-`, `xapp-`, `gh[posru]_`, `github_pat_`, `AKIA…`, `AIza…`; `Bearer <token>` (label kept); and `key=value` / `key: value` for sensitive key names (api_key, secret, token, password, client_secret, signing_secret, webhook_secret, bot_token, private_key, with optional namespace prefixes). Patterns are reproduced in `test/voice-messages.test.cjs:22-50`.
- Preserved: git SHAs, agent ids, paths, prose, token counts. Over-redaction is accepted; leaking is not.
- Stated limits: pattern-based only; no PII redaction; purged messages are gone; results de-dup by message id so `direction`/`owner`/`archived` reflect the first copy found; read-only; not verified with a live key.
- Returned shape `VoiceMessage` (`src/preload/index.ts:98-111`): `{ id, conversation, from, to, act, subject, body, requires_reply, direction: 'inbox'|'outbox', owner, archived, created_at }`.

---

## 8. UI

### 8.1 Talk toggle (`src/renderer/src/components/RealtimeMichaelToggle.tsx`)

Mounted on the god agent's card with `<CostHud compact />` (`AgentCard.tsx:237-238`) and in the fullscreen terminal header (`FullscreenTerminal.tsx:1125-1126`). Prop: `compact?: boolean` hides the text label.

States come from `useRealtimeMichael()` (`session.ts:519-527`), type `RealtimeStatus = 'off' | 'connecting' | 'listening' | 'responding' | 'working'`:

| Status | Button variant | Label key | Dot colour / animation | Fill |
|---|---|---|---|---|
| `off` | secondary | `realtimeToggle.talk` | `--cth-ink-300`, none | default |
| `connecting` | secondary | `realtimeToggle.connecting` | `--cth-lemon`, `cth-blink 700ms` | default |
| `listening` | primary | `realtimeToggle.listening` | `--cth-mint`, `cth-pulse 1000ms` | `--cth-mint` |
| `responding` | primary | `realtimeToggle.speaking` | `--cth-sky`, `cth-pulse 600ms` | `--cth-sky` |
| `working` | destructive | `realtimeToggle.working` | `--cth-coral`, `cth-blink 500ms` | variant default |

(`RealtimeMichaelToggle.tsx:50-100`.)

Transitions (`session.ts:157-217`):

| Event | Transition |
|---|---|
| click while `off` | `connect()` → `connecting` → `listening` (or back to `off` with `error`) |
| click in any other state | `disconnect()` → `off` |
| SDK `audio_start` | → `responding` unless `working` |
| SDK `audio_stopped`, `audio_interrupted`, `agent_end` | → `listening` unless `working` |
| SDK `agent_tool_start` | mute mic, → `working`, `muted: true` |
| SDK `agent_tool_end` | un-mute, → `listening`, `muted: false` |
| SDK `error` | sets `error` text only; status unchanged |
| cost guard tick | `disconnect('cost-cap')` or `disconnect('idle')` → `off` |

State shape (`session.ts:43-57`): `{ status, error: string|null, muted: boolean, model: string|null, expiresAt: number|null, deviceId: string|null, outputDeviceId: string|null }`.

No-key behaviour: the button is not disabled; it renders at 70% opacity with a grey dot and an info icon. Clicking it (or the icon) opens a popover portalled to `<body>` (`position: fixed`, width 250, z-index 460, placed above the icon if there is room, estimated height 168) containing explanatory text, a link to `https://platform.openai.com/api-keys` opened with `cth.openExternal`, a password input (placeholder `sk-…`) with a Save button, and a "set it up now" link that dispatches `window` event `cth:open-settings` with `detail: { section: 'Voice' }`. Saving calls `providerKeySet({ backend: 'openai', key })`; on success the store flag flips and the popover closes; on failure it shows `settings.voice.couldNotSave`. The popover closes on outside mousedown, Escape, resize, or any scroll (`:200-223`).

Errors are shown only in the wrapper's `title` tooltip as `"<help text> — <error>"` (`:146-150`). There is no visible error element.

### 8.2 Device picker (`src/renderer/src/realtime/DevicePicker.tsx`)

Mounted in Settings → Voice (`SettingsModal.tsx:1179`). Two `<select>`s, each with a "system default" option (value `''` → `null`):
- Microphone: `enumerateDevices()` filtered to `audioinput`; `setDeviceId(id)` stores it; applied at the next `connect()` with `deviceId: { exact }`.
- Speaker: only if `'setSinkId' in HTMLMediaElement.prototype`; `setOutputDeviceId(id)` stores it and applies it to the live `<audio>` immediately.

Labels fall back to `Microphone N` / `Speaker N` when the browser hides them (before mic permission has been granted); a hint (`devicePicker.namesHint`) is shown until at least one real label appears. The list refreshes on `devicechange`. Selections live only in the session module's memory; they are not saved to config and reset on app restart.

The same Settings section has the OpenAI key field (description interpolates `REALTIME_MODEL`) and an idle-disconnect `<select>` with options 30 s, 1 min, 2 min, 3 min, 5 min, 10 min, never (`0`), staged into `config.realtimeIdleDisconnectMs` (`SettingsModal.tsx:1180-1198`).

### 8.3 Cost HUD (`src/renderer/src/realtime/CostHud.tsx`)

- Compact form (`:86-105`): renders nothing unless a session is metering; otherwise a chip `"<total tokens, k-formatted> tok"`. No dollars. This is the only form mounted anywhere.
- Full form (`:107-156`): a numeric "spend cap" input (step 0.5, commit on blur or Enter → `setCap(n > 0 ? n : null)`), the live line `this session $X` or `$X / $cap`, input/output token counts, an amber "near cap" note at ≥ 80% (`WARN_RATIO = 0.8`, `:26`), a red "over cap" note, and when idle the last session's figure. **The full form is not mounted anywhere in `src/`** (only `<CostHud compact />` appears), so no UI can set a cap.

### 8.4 Completion toast (`src/renderer/src/realtime/CompletionToast.tsx`)

Mounted once in the app overlay slot (`App.tsx:640`). Subscribes to `window.cth.onRealtimeCompletion`. Each event becomes a toast keyed `"<correlationId>:<completedAt>"` (duplicate keys ignored); at most 4 visible (`MAX_VISIBLE`, `:43`), each auto-dismissed after 9000 ms (`AUTO_DISMISS_MS`, `:41`) or by its close button. Content: header `"<god name> · completed"` with a bell icon, the `summary`, and the raw `objective` if present. Toasts only appear while a voice session is live, because main only pushes `realtime:completion` then; otherwise the user gets the OS notification.

---

## 9. Cost tracking

Source of usage: the SDK `transport_event` stream. For events with `type === 'response.done'` and `response.usage`, `recordRealtimeUsage(usage, Date.now())` is called (`session.ts:207-216`).

Conversion (`realtimePricing.ts:45-67`): read `inputTokens`/`input_tokens` and `outputTokens`/`output_tokens` (positive finite numbers, else 0); `usd = input/1e6 * 32 + output/1e6 * 64`. Token detail fields (cached, text vs audio) are ignored.

Store (`costStore.ts`), module-level, in renderer memory only:

```ts
interface RealtimeCostState {
  usd: number; inputTokens: number; outputTokens: number;
  capUsd: number | null;      // null = no cap
  overCap: boolean;           // capUsd > 0 && usd >= capUsd
  lastActivityTs: number | null;   // time of last usage delta
  startedTs: number | null;        // null when no session is metering
}
```

- `resetRealtimeCost(now)` on connect: zero totals, keep `capUsd`, set `startedTs` (`:62-71`).
- `recordRealtimeUsage`: add tokens and dollars, recompute `overCap`, set `lastActivityTs` (`:79-90`). Deltas with zero tokens are ignored.
- `endRealtimeCost()` on disconnect: `startedTs = null`; totals stay visible until the next connect (`:74-76`).
- `setRealtimeCap(cap)`: positive number or `null` (`:93-96`).
- `isRealtimeIdle(thresholdMs, now)`: `now - (lastActivityTs ?? startedTs) >= thresholdMs` while metering (`:100-104`).

Nothing is persisted: no per-session history, no totals in config or the database, no reporting to main. The reset is automatic at the next connect.

Guard (`session.ts:419-425`): every 10 000 ms, if `overCap` → `disconnect('cost-cap')`; else if `idleMs > 0` and idle → `disconnect('idle')`. `idleMs` is read once at connect from `config.realtimeIdleDisconnectMs` (default 180 000; `0` disables). "Idle" means no model response has completed for that long; it is not a measure of microphone silence.

---

## 10. Constants

| Constant | Value | File:line |
|---|---|---|
| `OPENAI_KEY_REF` | `'apikey:openai'` | `src/main/realtime.ts:24` |
| `CLIENT_SECRETS_URL` | `https://api.openai.com/v1/realtime/client_secrets` | `src/main/realtime.ts:36` |
| `LEGACY_SESSIONS_URL` | `https://api.openai.com/v1/realtime/sessions` | `src/main/realtime.ts:37` |
| `MINT_TIMEOUT_MS` | 15 000 | `src/main/realtime.ts:39` |
| `REALTIME_MODEL` | `'gpt-realtime-2.1'` | `src/shared/realtimePricing.ts:24` |
| `REALTIME_AUDIO_INPUT_PER_MTOK` | 32 | `src/shared/realtimePricing.ts:27` |
| `REALTIME_AUDIO_OUTPUT_PER_MTOK` | 64 | `src/shared/realtimePricing.ts:28` |
| `formatUsd` thresholds | `≤0 → '$0.00'`, `<0.01 → '<$0.01'`, else 2 dp | `src/shared/realtimePricing.ts:70-74` |
| `VOICE_ACTOR` | `'michael-voice'` | `src/main/realtimeActions.ts:53` |
| `PENDING_TTL_MS` (confirm slot) | 120 000 | `src/main/realtimeActions.ts:177` |
| `PROVIDER_COMMAND` | 10 provider→command entries | `src/main/realtimeActions.ts:179-183` |
| `BARE_AFFIRMATIONS` | 20 phrases | `src/main/realtimeActions.ts:187-190` |
| `AMBIGUOUS_MARGIN` | 0.08 | `src/main/realtimeActions.ts:394` |
| Card match floor | 0.45 | `src/main/realtimeActions.ts:430` |
| Card score tiers | 1, 0.92, 0.9, 0.85, 0.78, 0.7 | `src/main/realtimeActions.ts:403-415` |
| Task id slug length / random suffix | 24 chars / 6 base36 | `src/main/realtimeActions.ts:200-207` |
| Default task priority | 5 | `src/main/realtimeActions.ts:377` |
| Tool-name pattern (gate_tool) | `/^[A-Za-z][A-Za-z0-9_-]{0,63}$/` | `src/main/realtimeActions.ts:507` |
| Schedule interval clamp / default | 5..10 080 min / 60 min | `src/main/realtimeActions.ts:770-772` |
| String setting max length | 200 | `src/main/realtimeActions.ts:819` |
| Read-back text cap / spoken caps | 120 / 80 / 60 chars | `src/main/realtimeActions.ts:658`, `:352`, `:346` |
| Error stack cap in hive log | 800 chars | `src/main/realtimeActions.ts:897` |
| `DEFAULT_POLL_MS` (completion) | 4000 | `src/main/realtimeCompletionWatcher.ts:121` |
| `MAX_PENDING` | 200 | `src/main/realtimeCompletionWatcher.ts:124` |
| `PENDING_TTL_MS` (dispatches) | 86 400 000 (24 h) | `src/main/realtimeCompletionWatcher.ts:125` |
| `MAX_QUEUED` | 50 | `src/main/realtimeCompletionWatcher.ts:126` |
| Objective cap in summary | 100 chars | `src/main/realtimeCompletionWatcher.ts:145` |
| `POLL_MS` (floor) | 5000 | `src/main/realtimeFloorWatcher.ts:32` |
| `MIN_PUSH_GAP_MS` | 12 000 | `src/main/realtimeFloorWatcher.ts:33` |
| `ACTIVE_WINDOW_MS` | 8000 | `src/main/realtimeFloorWatcher.ts:34` |
| `MAX_PUSH_CHARS` | 600 | `src/main/realtimeFloorWatcher.ts:35` |
| Floor task title cap | 60 chars | `src/main/realtimeFloorWatcher.ts:102-103` |
| `waitFor` default timeout (main) | 120 000 | `src/main/index.ts:6837` |
| Changelog cap (`app:info`) | 2 sections, 8000 chars | `src/main/index.ts:6830` |
| `realtimeVoiceEnabled` default | `false` | `src/main/config.ts:590` |
| `realtimeIdleDisconnectMs` default | 180 000 | `src/main/config.ts:591` |
| `REALTIME_VOICE` | `'cedar'` | `src/renderer/src/realtime/session.ts:60` |
| `GREETINGS` | 8 strings | `src/renderer/src/realtime/session.ts:66-75` |
| `DEFAULT_IDLE_DISCONNECT_MS` | 180 000 | `src/renderer/src/realtime/session.ts:135` |
| `COST_GUARD_TICK_MS` | 10 000 | `src/renderer/src/realtime/session.ts:136` |
| `sanitizeForVoice` cap | 300 chars | `src/renderer/src/realtime/session.ts:148` |
| Turn detection | `semantic_vad`, eagerness `medium` | `src/renderer/src/realtime/session.ts:354-359` |
| `wait_for` default / max | 120 s / 600 s | `src/renderer/src/realtime/actions.ts:170` |
| `get_activity` default / max | 12 / 40 | `src/renderer/src/realtime/tools.ts:455` |
| `get_messages` default / max; body caps | 8 / 40; 220 (list), 700 (single); subject 80 | `src/renderer/src/realtime/tools.ts:493-501` |
| `get_tasks` list caps | 12 (filtered), 8 + 8; title 90 | `src/renderer/src/realtime/tools.ts:214-225` |
| `get_triggers` cap | 8 missions | `src/renderer/src/realtime/tools.ts:282` |
| `get_board` cap | 1800 chars | `src/renderer/src/realtime/tools.ts:656` |
| `get_app_info` notes cap | 1600 chars | `src/renderer/src/realtime/tools.ts:701` |
| `list_agents` caps / near-limit threshold | 12 + 12 / contextPct ≥ 70 | `src/renderer/src/realtime/tools.ts:622-637` |
| Snapshot caps | 20 agents, 5 doing, 4 blocked | `src/renderer/src/realtime/tools.ts:725-742` |
| Text-fallback caps | 14 hits, 6 sources, 3 excerpts | `src/renderer/src/realtime/tools.ts:385-390` |
| `MEMORY_RESULT_CHARS` | 2400 | `src/renderer/src/realtime/voiceMemory.ts:37` |
| `MEMORY_HITS_MAX` | 6 | `src/renderer/src/realtime/voiceMemory.ts:39` |
| `MEMORY_HIT_CHARS` | 320 | `src/renderer/src/realtime/voiceMemory.ts:40` |
| `MEMORY_MIN_COSINE` | 0.3 (filter applies when best ≥ 0.35) | `src/renderer/src/realtime/voiceMemory.ts:42`, `:96` |
| Note-source boost / bm25 weight | +0.15 / `min(bm25,3)/30` | `src/renderer/src/realtime/voiceMemory.ts:97` |
| Keyword rules | ≥3 letters, first 8; excerpt width 220 | `src/renderer/src/realtime/voiceMemory.ts:137-169` |
| `VOICE_TERMINAL_LINES` | 25 | `src/renderer/src/realtime/voiceText.ts:29` |
| `VOICE_TERMINAL_MAX_LINES` | 40 | `src/renderer/src/realtime/voiceText.ts:30` |
| `VOICE_TERMINAL_LINE_MAX` | 160 | `src/renderer/src/realtime/voiceText.ts:32` |
| `VOICE_TERMINAL_MAX_CHARS` | 2400 | `src/renderer/src/realtime/voiceText.ts:33` |
| `WARN_RATIO` | 0.8 | `src/renderer/src/realtime/CostHud.tsx:26` |
| `AUTO_DISMISS_MS` | 9000 | `src/renderer/src/realtime/CompletionToast.tsx:41` |
| `MAX_VISIBLE` | 4 | `src/renderer/src/realtime/CompletionToast.tsx:43` |
| `OPENAI_KEYS_URL` | `https://platform.openai.com/api-keys` | `src/renderer/src/components/RealtimeMichaelToggle.tsx:27` |
| `HINT_W` / `HINT_GAP` / est. height / z-index | 250 / 8 / 168 / 460 | `src/renderer/src/components/RealtimeMichaelToggle.tsx:165-166`, `:178`, `:306` |
| Idle options in Settings | 30 000, 60 000, 120 000, 180 000, 300 000, 600 000, 0 | `src/renderer/src/components/SettingsModal.tsx:1191-1197` |
| SDK data channel / call URL | `oai-events` / `https://api.openai.com/v1/realtime/calls` | `node_modules/@openai/agents-realtime/dist/openaiRealtimeWebRtc.js:112`, `:46` |

---

## 11. Bug workarounds noted in comments

These are behaviours that exist to work around a specific problem. A rebuild should keep the intent or remove the cause.

1. **Legacy mint fallback.** On HTTP 404 from `/v1/realtime/client_secrets`, retry `/v1/realtime/sessions` and accept either response shape (`realtime.ts:33-37`, `:79-97`).
2. **Silent injection goes below the SDK.** `sendMessage` in this SDK version always triggers a response, so context is injected with a raw `conversation.item.create` transport event cast `as never` (`session.ts:373-388`).
3. **Context is never put in instructions.** The snapshot and deltas are conversation items so the persona + tools prefix stays byte-identical for prompt caching; `session.update` on instructions is avoided (`session.ts:87-89`, `:336-339`; `realtimeFloorWatcher.ts:4-8`).
4. **Mic gate via a config flag.** Electron's permission check is synchronous, so the renderer writes `realtimeVoiceEnabled: true` and awaits it before `getUserMedia` (`session.ts:252-267`). The gate is not tied to key presence because the key is shared with CLI engines. Main resets the flag at startup because a crash mid-session leaves it true (`src/main/index.ts:8241-8247`).
5. **Custom transport.** `OpenAIRealtimeWebRTC` is constructed directly rather than using the `'webrtc'` string so the app controls the mic constraints, device, and audio element (`session.ts:9-13`).
6. **`setSinkId` feature detection** with a narrow cast because it is missing from some DOM typings (`session.ts:270-283`, `DevicePicker.tsx:29-33`).
7. **Kill resolves the pty id first.** Voice hands main a hive id, but ptys are keyed `pty-<id>` for renderer-hired agents; killing by hive id left the process, worktree and archive in place while the card disappeared (`src/main/index.ts:6725-6740`).
8. **Main-initiated spawn/kill/unarchive broadcast to the renderer** (`hive:agentSpawned` / `hive:agentArchived`), because the renderer roster only changed on renderer-initiated actions; unarchive sends a full card descriptor because sending only the id produced a card named after the raw id (`src/main/index.ts:6747-6765`, `:6783-6787`).
9. **`clear_context` uses the provider's own command**, because a hardcoded `/clear` was typed as chat text into engines whose command is `/new` or that have none (`realtimeActions.ts:583-592`). Delivery goes through the renderer queue so the idle-only/boot-grace/draft-safety gates apply.
10. **Voice hire id must not look like a temp agent**; prefix `agent-` if it does (`realtimeActions.ts:719-721`).
11. **Setting write read-back.** A damaged `config.json` skips the save without an error, so success is only reported if the value reads back (`realtimeActions.ts:832-842`, `src/main/index.ts:6796-6800`).
12. **Pending is cleared before commit** so a failed commit cannot be re-confirmed (`realtimeActions.ts:937`).
13. **Completion inbox merge.** Replies to a voice dispatch may be addressed to god instead of `michael-voice`, so both inboxes are read (`src/main/index.ts:6686-6699`).
14. **Fuzzy card matching.** The earlier matcher used a lower-cased substring and took the first hit, so "message visibility" missed "message-visibility" and ambiguous references changed the wrong card (`test/realtime-findcard.test.cjs:14-18`).
15. **Memory parsing.** The raw CLI printout cut at 1600 chars held a banner and one hit (often source code), so the model said it did not know; the output is now parsed, ranked with notes first, and budgeted at 2400 chars, with a raw fallback if the format is not recognised (`voiceMemory.ts:2-20`, `tools.ts:358-371`).
16. **Tool-failure instrumentation.** Action failures are logged with stack to the console and hive log because the model only sees a friendly string (`realtimeActions.ts:884-902`, `actions.ts:30-49`); a missing preload binding (stale preload after hot reload) yields a spoken message instead of a throw.
17. **Toggle popover is portalled with fixed coordinates** because the agent dock clips its children; the button is not `disabled` without a key because a disabled button swallows the click that should open the key card; the wrapper span carries the `title` because Chromium suppresses tooltips on disabled buttons (`RealtimeMichaelToggle.tsx:111-114`, `:225-248`).
18. **Idle timeout raised from 45 s to 3 min** because normal pauses dropped the call (`session.ts:132-135`).
19. **Money removed from spoken output.** `get_cost` and `get_config` speak tokens only and the spawn read-back quotes no cost (`tools.ts:239`, `:317-319`; `realtimeActions.ts:727-728`).

---

## Problems and rebuild notes

Confirmed defects in this checkout:

1. **Two tools call IPC channels that have no handler.** `voice:terminal` (`get_agent_terminal`) and `hive:textSearch` (`get_memory` text fallback) are invoked in the preload but never registered in main. `get_agent_terminal` always fails; `get_memory` fails whenever semantic search returns nothing. The persona steers the model to both. The supporting code (`terminalForVoice`, `stripTerminalControl`, `keywordsOf`, `scoreLine`, `excerptAround`) is dead. Rebuild: generate the preload API and main handlers from one typed channel map so an unhandled channel cannot compile, and test tools against real handlers.
2. **The connect snapshot is truncated to 300 characters.** `sanitizeForVoice` was written for one-line asides and is applied to the whole snapshot (`session.ts:144-149`, `:392`). Most of the per-agent table, all task lines, and the queued "completions since you last spoke" text are lost. Floor deltas are capped at 600 in main and then cut to 300 in the renderer. Rebuild: sanitise per field, cap per channel, and put queued completions first.
3. **`wait_for` does not work.** Voice dispatches never carry a `taskId`, waiters are matched only on `taskId`, and untracked waits are checked once and never polled again (section 5.4). While it waits, the mic is muted (every tool call mutes it) for up to 600 s, and the default 180 s idle guard can disconnect the session mid-wait. Rebuild: make waits non-blocking (return immediately, notify on completion) and key them on the dispatch id.
4. **The spend cap cannot be set.** The only UI for it is the full `CostHud`, which is never mounted; `capUsd` stays `null`, so `overCap` is never true and the "cost-cap" disconnect never fires. The cap is also memory-only. Rebuild: persist a cap in config, enforce it in main, and show it in Settings.
5. **Completion detection is loose.** Any message from the target agent that post-dates the dispatch counts as "finished", including a question or progress note. The speakable name is the first hyphen segment of the id, which is wrong for ids like `agent-worker-abc123`. `completedAt` for card-done is the dispatch time. Pending dispatches and the offline queue are memory-only and vanish on restart. Rebuild: use an explicit completion act or status on the reply, look names up in the registry, and persist pending dispatches.

Security and trust boundary:

6. **The verbal confirm is enforced on a string the model writes.** Main receives `phrase` from the model's tool call, not a transcript. The check also accepts any phrase containing the word, so "don't confirm" and "do not kill him" pass. It protects against a careless model, not a wrong or manipulated one. Rebuild: capture the user's input transcript for the turn in a trusted place and check that, handle negation, and bind the confirmation to a specific pending id.
7. **The action IPC trusts any caller in the renderer.** No sender check; one global pending slot; a renderer script can call `realtime:action` then `realtime:action:confirm { phrase: 'confirm' }`. `spawn` accepts `command` and `cwd` from the payload even though the tool schema does not expose `command`, so the IPC can start an arbitrary command after a confirm. `realtime:mintToken` accepts any model string. Rebuild: validate payloads against schemas in main, drop undeclared fields, restrict `command` to the provider table, and scope pending actions per session.
8. **The mic gate is a config field the renderer can write** through the general `updateConfig`, and every connect/disconnect rewrites the config file. Rebuild: a dedicated main-owned session flag set by a narrow IPC, not persisted.
9. **Injected context is framed as user text.** Snapshot, deltas, completion notices and the greeting trigger are all `role: 'user'` items wrapped in parentheses, with regex scrubbing as the only defence. The scrubber also deletes legitimate text (any sentence starting "you are", any `user:` label, all parentheses). Rebuild: use a system/developer-role item if the API allows, keep untrusted text in a clearly delimited data field, and do not rely on regexes for injection defence.
10. **`get_config` allowlists what the model hears, but the renderer still receives the whole config object.** That is a wider question for the config doc; note it here because the tool comment implies stronger protection than exists.

Robustness:

11. **No reconnect and no token-expiry handling.** `expiresAt` is stored and never used. There is no listener for transport/connection state, so a dropped connection can leave the button on "listening". The `error` event only sets tooltip text. Rebuild: handle connection state, show errors visibly, and reconnect or fall to `off`.
12. **Errors are only visible in a hover tooltip** on the toggle.
13. **State is inferred from loosely ordered SDK events.** `agent_tool_end` forces `listening` even if audio is playing; overlapping tool calls un-mute on the first end. Rebuild: an explicit state machine with a tool-call counter.
14. **Every tool call mutes the mic**, including fast read tools, so the user cannot interrupt during a tool call. Rebuild: mute only for the commit step of a confirm, if at all.
15. **Every committed action sends a hive message to god.** This wakes the typed orchestrator for each task edit or pause. `attribute()` also runs when kill, archive, unarchive or spawn fail, so god is told about actions that did not happen (`realtimeActions.ts:549`, `:560`, `:576`, `:604`). Rebuild: log always, notify god only for successful, material actions, possibly batched.
16. **Silent wrong-target behaviour.** `create_schedule` falls back to god when the named agent is not found; `edit_schedule` treats any unrecognised action as "enable" and takes the first substring match; `steer` reports success when the agent is sleeping and the steer was dropped; boolean settings treat any unrecognised string as `false`; `assign_task` stores the assignee string without resolving it. Rebuild: fail closed and ask.
17. **Floor deltas are noisy and unbounded in total.** The 8 s activity window against a 5 s poll produces "went quiet"/"started producing output" pairs for bursty agents; every delta stays in the conversation for the rest of the call and is billed as input on later turns. The watcher also polls the registry and task ledger every 5 s for the whole life of the app, session or not. Rebuild: subscribe to hive change events, debounce activity with hysteresis, and summarise or drop old deltas.
18. **Cost figure is an upper-bound estimate, not a bill.** One flat rate for all tokens, no cached-token discount, prices documented for a different model name than the one in use, and nothing is recorded after the session. "Idle" is measured from the last completed model response, not from mic silence.
19. **Policy is duplicated in three places that can drift:** the `VERBS`/`SETTING_POLICY` tables in main, the tool descriptions in `actions.ts`, and the persona text. The test said to enforce agreement (`test/voice-persona.test.cjs`) is absent, as are the cited `voice-memory` and `voice-terminal` tests. The two tests that exist run hand-copied mirrors of the code, so they pass even if the real code changes. Rebuild: generate tool schemas and the persona's verb list from the main policy table, and test the real modules.
20. **Stale documentation in comments.** Model name (`gpt-realtime-2` vs `2.1`), "Phase 1 read-only" headers, a `$` estimate for spawn, `src/main/realtimeCost.ts`, `@shared/voiceText`. The device picker comment says a stale mic id falls back to the default, but the code uses `deviceId: { exact }`, which fails instead.
21. **Device choices and cap are not persisted;** the persona hardcodes the name "Michael" while the orchestrator's display name is configurable; UI strings in `CompletionToast` ("completed", "Dismiss") bypass i18n.
22. **Single-window assumptions.** The session-live flag, the pending slot and the push target (`liveWebContents()`) are global, while the app has a `multiWindow` setting. Behaviour with two windows is **unverified**; a rebuild should scope voice state to one window explicitly.
23. **No transcript.** The app neither stores nor shows what was said or what tools ran, so a voice session leaves only `voice_action` log lines. A rebuild should keep a per-session transcript with tool calls for audit and for the confirm check in item 6.

Unverified items, collected: real-API behaviour of the mint endpoints and model name; the SDP request shape; whether the SDK's default input transcription is sent; whether prices apply to `gpt-realtime-2.1`; whether `hive.inbox()` includes handled messages; the board file name; multi-window behaviour; whether a `sendMessage` completion notice interrupts an in-progress turn.
