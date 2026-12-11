# 09 — Configuration, filesystem and git bridges, worktrees, skills, updates

Scope: the app-owned configuration, the file and git IPC bridges the renderer uses, agent worktrees, skills, and the update notice / release pages. Read from the code of Munder Difflin 0.6.0 (`package.json:3`). References are `path:line`. Anything not confirmed from code is marked **unverified**. Nothing was run.

Related documents: the hive layout (04), integrations/triggers/secrets (08), realtime voice (10), build and release (14). Fields of `config.json` that belong to those subsystems are listed here with their type and default and only a one-line meaning.

---

## 1. Configuration

### 1.1 Files the app owns

All app-owned state outside the hive lives in Electron's `userData` folder. Main-process modules never import Electron for it: `src/main/electronPaths.ts:16-23` registers `officePaths()` (`src/core/paths.ts:13-37`) at process start, and every module asks `officePaths().userData()` on each use, so a floor that moved its data directory is followed.

`userData` location (Electron default for `productName: Munder Difflin`, `electron-builder.yml:2`; the exact folder name is Electron's and was not observed at runtime, **unverified**):

| OS | Path |
|---|---|
| macOS | `~/Library/Application Support/Munder Difflin/` |
| Windows | `%APPDATA%\Munder Difflin\` |
| Linux | `$XDG_CONFIG_HOME/Munder Difflin/` (default `~/.config/Munder Difflin/`) |

Overrides:
- Dev only: `MD_USER_DATA=<dir>` moves `userData` (`src/main/index.ts:205-207`); ignored when packaged.
- A "floor" (second window = second process) runs with `--floor-data=<dir>`, which becomes its `userData`, so each floor has its own `config.json` (`src/main/index.ts:209-232`).

Files in `userData` covered by this document:

| File | Owner | Content |
|---|---|---|
| `config.json` | `src/main/config.ts:621-625` | The whole `HarnessConfig`, pretty-printed JSON (2-space) |
| `config.json.damaged-YYYY-MM-DD-HHMM` | `src/main/damagedFile.ts:54-56` | Copy made when `config.json` exists but does not parse |
| `config.json.tmp-<8 chars>` | `config.ts:1000` | Transient temp file during an atomic save |
| `updater.log` | `src/main/updater.ts:44-52` | Append-only update-check log, `[ISO time] message` |
| `last-run-version` | `updater.ts:316-330` | The app version last booted, one line |
| `skill-catalog.json` | `src/main/index.ts:5703-5704` | Cached skills catalog `{ skills, fetchedAt }` |
| `git-private/` | `src/main/index.ts:222` | Per-run private git folders `md-git-XXXXXX` (section 3.3) |
| `hero.json`, `model-catalog.json` | `index.ts:5953`, `:5960` | Remote-data caches (other docs) |
| `integration-secrets.json` | integrations (doc 08) | Encrypted secrets; not part of `config.json` |

The renderer also keeps `localStorage` keys that are not config: `cth.updateStarAsked` (`src/renderer/src/components/UpdateToast.tsx:64`) and `cth.ide.session::<root>` (`src/shared/ideSession.ts:41`).

Files the app writes in the user's home that are not its own (bug workaround, `config.ts:1280-1348`): to stop Claude Code's first-run prompts from killing a PTY agent, `ensureClaudePermissionsAccepted(cwd)` sets `skipDangerousModePermissionPrompt: true` and `skipAutoPermissionPrompt: true` in `~/.claude/settings.json`, and `projects[cwd].hasTrustDialogAccepted = true` in `~/.claude.json`. On Windows both the backslash and forward-slash spelling of `cwd` are written, because Claude Code looks the key up with forward slashes (`config.ts:1310-1315`). Each file is only rewritten when a flag is missing, a non-object file is left alone, and errors log only the error code, never the message (the file holds key tails, `config.ts:1289-1294`).

### 1.2 The "harness home" and the hive picker

`harnessHome` is the one folder where the app keeps its working state for an "office". It is chosen in onboarding (suggested value `~/HarnessAgents`), stored in `config.json`, and everything else is derived from it lazily:

| Path | Use |
|---|---|
| `<harnessHome>/hive/` | The hive git repo (doc 04) |
| `<harnessHome>/palace/`, `palace.rebuilt-056` | Semantic memory store and its one-time rebuild marker |
| `<harnessHome>/roster.json`, `roster-backups/` | Renderer roster mirror |
| `<harnessHome>/worktrees/<agent id>/` | Agent and temp git worktrees (section 4) |

Rules:
- `harnessHome: null` means first run. Hive services are not started; `config:update` bootstraps them on the null→set transition, because onboarding does not relaunch (`src/main/index.ts:5314-5366`). Before that fix, agents ran with no hook server until the next launch.
- Tilde expansion (issue #140). A typed `~/HarnessAgents` used to be stored literally and `mkdir '~/HarnessAgents'` failed with ENOENT. Now `expandTilde` (`src/main/fs.ts:562-570`) is applied in three places: `ensureHarnessHome` before `mkdir` (`config.ts:1251-1267`), `writeConfig` before persisting (`config.ts:1044-1048` via `normalizeHiveHome`, `fs.ts:610-626`), and `readConfig` on the way out for old files (`normalizeStoredHomes`, `config.ts:932-944`). `expandTilde` handles `~`, `~/x`, `~\x`; a path still relative after expansion is returned unchanged (trimmed) so callers keep their own "not absolute" errors.
- `recentHives`: most recent first, deduplicated, capped at 8 (`fs.ts:613`). Updated whenever `harnessHome` is written.
- Pruning at launch only: `pruneRecentHivesOnDisk` (`config.ts:961-968`) drops entries whose folder is gone while its parent still exists (`'deleted'`). An entry whose parent is also missing (`'unreachable'`: unplugged drive, share down) is kept. The current home is never dropped (`src/shared/hivePaths.ts:28-34`).
- Changing home: `config:changeHome { newHome, mode: 'move' | 'fresh' }` (`index.ts:5412-5500`). Refuses the same folder or a folder nested in/around the old one. Stops every hive-bound service, flushes the hive commit queue (10 s, then waits up to 120 s), and for `move` copies `hive`, `palace`, `palace.rebuilt-056`, `roster.json`, `roster-backups` with `cpSync` (copy, never delete; the old folder stays). On copy failure it restarts services against the old home and returns an error. On success it writes the config, kills all PTYs and relaunches the app.
- Hive picker: every launch shows a "select a harness config" screen listing `recentHives`; nothing spawns until one is opened. `openLastHiveOnLaunch: true` skips it when `onboardingComplete` and `harnessHome` is a non-empty string (`src/shared/hivePicker.ts:22-27`). This exists for unattended hosts (#595). The renderer reports `'awaiting-hive-selection' | 'open'` to main, published in `fleet.json` (`hivePicker.ts:30`).
- Row labels use the last path segment split on both `/` and `\` (`hivePaths.ts:41-43`, `src/shared/pathName.ts:15-22`), because a Windows path split on `/` alone returned the whole path.

### 1.3 Schema of `config.json`

Type `HarnessConfig` (`src/main/config.ts:184-539`), defaults `DEFAULTS` (`config.ts:541-619`). "unset" means the key is absent or `undefined` in defaults. The renderer and the preload each keep a hand-written mirror of this type (`src/renderer/src/store/config.ts:62-209`, `src/preload/index.ts` around `:345`).

Core and onboarding

| Key | Type | Default | Meaning |
|---|---|---|---|
| `onboardingComplete` | boolean | `false` | First-run wizard finished |
| `audience` | `'technical' \| 'non-technical'` | unset | Copy register chosen on the first onboarding screen |
| `harnessHome` | `string \| null` | `null` | Section 1.2 |
| `recentHives` | `string[]` | `[]` | Section 1.2, max 8 |
| `openLastHiveOnLaunch` | boolean | unset (false) | Skip the hive picker |
| `registeredRepos` | `string[]` | `[]` | Project folders used as quick-picks; tilde-expanded and deduplicated on write (`config.ts:1028-1033`) |
| `multiWindow` | boolean | `true` | Expose "New Floor" |
| `notifications` | boolean | `false` | Desktop notifications on agent idle/waiting |
| `terminalTheme` | `'light' \| 'dark'` | unset | Mirrored into each agent's per-session Claude settings at spawn |
| `seasonalTheme` | `'halloween' \| 'none'` | unset (= none) | Office dressing; other values are stored as absent (`index.ts:5347-5349`) |
| `graphicsMode` | `'gpu' \| 'cpu'` | unset (= `auto`) | Section 1.6 |
| `telemetryEnabled` | boolean | `true` | PostHog analytics opt-out |
| `autoUpdate` | boolean | `true` | Update notice polling (section 6) |
| `strongKeepalive` | boolean | `false` | Escalate the power blocker to prevent display sleep while agents run |
| `agentIdleMinutes` | number | `60` | Idle time before an agent sleeps (documented in other docs; the type has no comment of its own, `config.ts:340`) |

Agents, models, spawning

| Key | Type | Default | Meaning |
|---|---|---|---|
| `autoMode` | boolean | `false` | New agents get the provider's auto/bypass flag ("ask first" is the default) |
| `orchestratorMaySpawn` | boolean | `true` | Michael may start temps; off leaves spawn requests queued |
| `defaultCommand` | string | `'claude'` | Command used to spawn an agent |
| `defaultModel` | string | `'claude-opus-5-5'` | Default model for agents with no explicit choice |
| `subAgentDefaultModel` | string | unset | Default Claude model for temps the orchestrator starts |
| `godProvider` | `AgentProvider` | `'claude'` | Engine behind the orchestrator |
| `godModel` | string | `'claude-opus-5-5'` | Orchestrator model |
| `godCommand` | string | unset | Hand-edited orchestrator command; wins over provider/model |
| `providerBaseUrls` | `Partial<Record<AgentProvider,string>>` | unset | Local/self-hosted base URL per CLI engine (no keys) |
| `providerDefaultModels` | `Partial<Record<AgentProvider,string>>` | unset | Default model slug per engine |
| `maxTurns` | number | unset | Passed as `--max-turns` |
| `maxConcurrentWorkers` | number | `4` | Concurrent orchestrator-started temps |
| `maxTempsPerAgent` | number | `2` | Temps one lasting agent may run; 0 = none |
| `workerIdleTimeoutMinutes` | number | `20` | Idle minutes before a temp is reaped |
| `defaultWorkerTokenCap` | number | `0` | Per-temp total-token cap; 0 = unlimited |
| `keepAgentOrder` | boolean | unset (false) | Sidebar uses `agentOrder` and allows dragging |
| `agentOrder` | `string[]` | unset | Sidebar agent ids; normalised on write (`config.ts:1056`) |
| `projectOrder` | `string[]` | unset | Project heading order; normalised on write |
| `avatars` | `CustomAvatar[]` | unset | Sprite-editor avatars; written only via `saveAvatar`/`deleteAvatar` |
| `autoDeliveryPausedAgents` | `string[]` | unset | Agents whose inbox delivery is paused |
| `codexLayerOptIns` | `string[]` | unset | Absolute project `.codex` folders the person allowed |
| `responseStyle` | string | `DEFAULT_RESPONSE_STYLE` | House brief for how agents answer; normalised on read and write |
| `claudeOutputStyle` | string | unset (= Concise) | Claude Code output style; `'default'` turns it off |
| `ticketPrefix` | string | unset | Ticket key prefix (3 capitals/digits, letter first) |

Capabilities and budgets

| Key | Type | Default | Meaning |
|---|---|---|---|
| `mcpDefaults` | `{ [catalogId]: { enabled: boolean } }` | `defaultMcpDefaults()` | Floor-wide MCP consent, seeded from the catalog |
| `agentMcp` | `Record<agentId, Record<catalogId, {enabled}>>` | unset | Per-agent MCP overrides; only via `setAgentMcp` |
| `agentCustomMcp` | `AgentCustomMcpMap` | unset | Per-agent non-catalog MCP servers; only via `setAgentCustomMcp` |
| `agentSkillsOff` | `Record<agentId, string[]>` | unset | Skills turned off per agent (section 5.4) |
| `agentCodexMemoryOn` | `string[]` | unset | Codex agents whose own memories are copied into search |
| `costCapUsd` | number | unset | Deprecated dollar ceiling; still enforced if present |
| `tokenLimits` | `TokenLimits` | unset | Per-period token limits (doc 07) |
| `agentTokenCaps` | `Record<agentId, number>` | unset | Per-agent cap; integer, `> 0`, `<= MAX_AGENT_TOKEN_CAP` (`config.ts:1088-1099`) |
| `circuitBreaker` | `{ enabled?, hardStop?, repeatedToolLimit?, errorStormLimit?, tokenVelocityPerMin? }` | unset | Breaker thresholds (`config.ts:158-169`) |
| `taskHygiene` | `Partial<TaskHygieneConfig>` | unset (2, 14, 21, 7, 50000) | Hygiene sweep thresholds |
| `integrations` | `IntegrationRecord[]` | `[]` | Integration metadata; secrets are elsewhere |
| `knowledgeGraph` | `{ enabled?: boolean; rootPath?: string }` | `{ enabled: false }` | Knowledge graph; `rootPath` unset = `<userData>/knowledge` |
| `semanticMemory` | boolean | `true` | MemPalace on/off |
| `embeddingModel` | `'minilm' \| 'embeddinggemma'` | `'minilm'` | Embedding model |

Automation

| Key | Type | Default | Meaning |
|---|---|---|---|
| `missions` | `ScheduledMission[]` | `[]` | Scheduled missions (shape below) |
| `opsStandupSeeded` | boolean | unset | Not read since 0.5.6; kept so old files parse |
| `heartbeatSeeded` | boolean | unset | One-time guard for the heartbeat mission |
| `compactMaintenanceSeeded` | boolean | unset | Guard for the compact-maintenance mission (a deleted one reappears disabled) |
| `contextTrigger` | `ContextTriggerConfig` | `DEFAULT_CONTEXT_TRIGGER` | `compact { enabled: true, everyMs: 2_400_000, minContextPct: 50, minContextPctLargeWindow: 30, message }`, `clear { enabled: false, everyMs: 7_200_000, minContextPct: 90, minContextPctLargeWindow: 80, message: '' }`, `switchClear` (`src/shared/triggers.ts:185-211`) |
| `webhookTriggers` | `WebhookTrigger[]` | `[]` | Inbound endpoints (doc 08) |
| `webhookEnabled`, `webhookSecret`, `webhookPort` | boolean, string, number | `false`, unset, unset (3849) | Legacy single webhook; migration source only |
| `triggersMigratedV1`, `tempsOnMigratedV053`, `opus55DefaultMigrated`, `compactBarMigratedV056` | boolean | `false`/unset | One-time migration guards (section 1.4) |
| `reflectEnabled` | boolean | `true` | Memory archive job |
| `reflectIntervalMs` | number | `1_800_000` | Scan interval |
| `reflectByteTriggerPct` | number | `50` | Percent of the 128 KB budget |
| `reflectSectionTrigger` | number | `50` | `## ` section count trigger |
| `reflectRecentKeep` | number | `12` | Newest sections kept |
| `reflectMinBytes` | number | `16_384` | Floor below which nothing is trimmed |

`ScheduledMission` (`config.ts:39-74`): `{ id, label, intervalMs, weekly?: { days: number[]; minute: number; zone?: string }, to, body, enabled, autoCompact?, lastFiredAt?, kind?: 'dispatch' | 'heartbeat' | 'compact', quietThresholdMs?, createdBy? }`. Built-in constants: `HEARTBEAT_MISSION` (`id: 'heartbeat'`, 120 000 ms, `to: 'god'`, disabled, `quietThresholdMs: 300_000`, `config.ts:95-108`) and `COMPACT_MAINTENANCE_MISSION` (`id: 'compact-maintenance'`, interval = compact `everyMs`, disabled, `kind: 'compact'`, `config.ts:120-133`).

Inbound channels and voice

| Key | Type | Default | Meaning |
|---|---|---|---|
| `slackEnabled` | boolean | `false` | Slack integration master switch |
| `slackSigningSecret`, `slackBotToken`, `slackAppToken` | string | unset | Slack secrets, stored in plain text in `config.json` |
| `slackChannelId` | string | unset | Restrict ingestion to one channel |
| `slackPort` | number | unset (3847) | Webhook server port |
| `slackProactivePosting` | boolean | `false` | Allow app-initiated Slack posts |
| `slackMode` | `SlackMode` (`polling`/`socket`/`webhook`) | unset | Transport |
| `slackPollSeconds` | number | unset (60; 30–300) | Poll interval |
| `slackSocketCatchupSeconds` | number | unset (300; 60–3600; 0 = off) | Catch-up sweep |
| `slackTempCwd` | string | unset | Folder a Slack temp opens |
| `slackTriage` | `SlackTriage` | unset | Deprecated; read by nothing |
| `responder` | string | unset (= orchestrator) | Agent id answering inbound messages; `''` stored as absent (`index.ts:5339-5341`) |
| `webhookResponder` | string | unset (= orchestrator) | Same for webhooks |
| `realtimeVoiceEnabled` | boolean | `false` | True only while a voice session holds the mic (doc 10) |
| `realtimeIdleDisconnectMs` | number | `180_000` | Voice idle auto-disconnect; 0 = never |

Model tier constants used when no model is chosen (`config.ts:1213-1246`): orchestrator `claude-opus-5-5`, worker `claude-sonnet-4-6`, helper `claude-haiku-4-5-20251001`. A role or capability string matching `/\b(triage|rout|verif|lint|format|summar|classif|label)/` gets the helper model. `defaultModel` wins over these in the spawn path.

### 1.4 Reading, caching and migrations

`readConfig()` (`config.ts:881-920`):

1. No file: return defaults without writing anything.
2. Cache: the last parsed config is kept against the file's inode, size and mtime (`config.ts:861`). Every save is temp-file-then-rename, so a save is a new inode. A hit returns `structuredClone` of the cached value. The cache exists because the message router alone read the config twice every 1.5 s and each read re-parsed and re-ran every migration.
3. Parse through `DamagedFiles` (`src/main/damagedFile.ts`). A file that exists but does not parse, or is not an object, is `damaged`: the app uses defaults for this run, makes a dated copy beside the file, and pauses all saves. A file that is momentarily unreadable returns this run's last good config; at start-up it is retried a few times first (`readPatiently`).
4. Merge and normalise, in this order (`config.ts:905-907`): `{...DEFAULTS, ...parsed}` (one level deep) → `withTriggerDefaults` → `migrateCompactBarV056` → `migrateTriggersV1` → `migrateTempsOnV053` → `migrateOpus55Default` → `normalizeStoredHomes` → `withResponseStyleDefault`.

Normalisers that run on every read:
- `withTriggerDefaults` (`config.ts:654-689`): deep-fills `contextTrigger.compact/clear/switchClear`, always returns fresh objects (the shallow merge would otherwise hand the shared default instance to callers who mutate it), copies `webhookTriggers`. It also moves untouched seeds to current defaults: a compact rule exactly equal to an old seed (`7_200_000/60/40` or `2_400_000/30/20`) takes the new defaults, and a disabled `compact-maintenance` mission still on a seeded interval (1 h or 2 h) takes the current interval.
- `withResponseStyleDefault`: bounds `responseStyle`; empty or malformed becomes the default.

One-time migrations. Each has a persisted flag and an in-process latch (because `writeConfig` reads before writing, the migration's own save would re-enter it), is wrapped in try/catch, and persists its result:

| Migration | Flag | Change |
|---|---|---|
| `migrateTriggersV1` (`config.ts:774-812`) | `triggersMigratedV1` | Legacy `webhookSecret` becomes one `WebhookTrigger { id: 'legacy', name: 'Default webhook', secret, enabled: webhookEnabled ?? false, mode, schema, createdAt }` unless `webhookTriggers` already has entries; a `compact-maintenance` mission at exactly 3 600 000 ms moves to the current interval |
| `migrateTempsOnV053` (`config.ts:743-753`) | `tempsOnMigratedV053` | Sets `orchestratorMaySpawn: true` once (the old default `false` was saved in every file) |
| `migrateOpus55Default` (`config.ts:718-738`) | `opus55DefaultMigrated` | `defaultModel === 'claude-fable-5'` and `godModel === 'claude-opus-4-8'` become `'claude-opus-5-5'`; other values kept |
| `migrateCompactBarV056` (`config.ts:827-850`) | `compactBarMigratedV056` | `contextTrigger.compact.minContextPct === 30` becomes the default (50) |

There is no schema version number. Migrations detect "untouched old default" by comparing values.

### 1.5 Writing and notification

- `writeConfig(patch)` (`config.ts:1021-1058`): reads the whole config, shallow-merges the patch, normalises `registeredRepos`, `harnessHome` (+`recentHives`), `responseStyle`, `agentOrder`, `projectOrder`, then persists.
- `persistConfig` (`config.ts:983-1019`): refuses to write over a damaged file (logs, returns, does not throw, because many saves run from timers); writes `config.json.tmp-<random>` then `renameSync` (issues #529, #578: a crash mid-write used to leave a torn file that read back as factory defaults); removes the temp file if the rename fails (Windows EPERM); clears the read cache; then calls every `onConfigWritten` listener with the complete view (defaults filled in), swallowing listener errors.
- Notification: main sends `config:changed` with the full config to every window on every save (`src/main/index.ts:8368-8373`); the renderer subscribes with `window.cth.onConfigChanged` (`src/preload/index.ts:1393-1396`, `src/renderer/src/App.tsx:258`). `configFileStamp()` returns `mtimeNs:size` so a poller can detect changes without reading (`config.ts:630-637`).
- Per-key read-modify-write helpers exist because the renderer holds a snapshot and several windows may save: `setAgentTokenCap`, `setAgentMcp`, `setAgentSkillOff`, `setAgentCodexMemory`, `setAgentCustomMcp`, `saveAvatar`, `deleteAvatar`, `allowCodexLayerFolders`, `withdrawCodexLayerFolder`, `setGraphicsMode` (`config.ts:1063-1196`). Each validates its arguments and throws on bad input.
- `resetConfig()` writes defaults even over a damaged file and clears the triggers latch (`config.ts:1203-1211`).
- Settings UI rule (test `test/settings-one-save.test.cjs`): `SettingsModal.tsx` contains exactly one `window.cth.updateConfig(` call, inside `saveAll`, sending one merged patch. Other components still call `updateConfig` directly (onboarding, memory panel, MCP defaults, theme toggle in `App.tsx:170`).

Config IPC (`src/main/index.ts`):

| Channel | Behaviour |
|---|---|
| `config:get` (`:5265`) | Returns `readConfig()` unfiltered |
| `config:update` (`:5312`) | `updateLocalConfig(patch)`: context-message length cap, responder/season normalisation, `writeConfig`, telemetry toggle, `onboarding_completed` event, spawn-gate and ticket-prefix mirrors, hive bootstrap on first home |
| `config:homeSync` (`:5559`) | Synchronous (`ipcMain.on` + `returnValue`): `harnessHome` or null |
| `config:ensureHome` (`:5398`) | `ensureHarnessHome(path)` → `{ ok, error? }` |
| `config:changeHome` (`:5412`) | Section 1.2 |
| `config:setAgentMcp`, `config:setAgentSkillOff`, `config:setAgentCodexMemory`, `config:saveAvatar`, `config:deleteAvatar` | The helpers above |
| `config:skillsOffAtLaunch` (`:5393`) | Map of agent id → skills it was started with turned off |
| `folder:state` (`:5404`) | `{ exists, empty } \| null`; "empty" ignores `.DS_Store` (`fs.ts:579-592`) |
| `integrity:issues`, `integrity:reveal` (`:5271`, `:5275`) | Damaged-file banner; reveal accepts only a bare file name currently listed |
| `graphics:status`, `graphics:setMode`, `graphics:restart` (`:5290-5303`) | Section 1.6 |

### 1.6 Graphics mode

`src/shared/graphicsMode.ts`. Modes `auto` (default), `gpu`, `cpu`. `auto` is stored as absent (`config.ts:1063-1067`). The mode is read once before `app.ready` from the raw text of `config.json` (`graphicsModeFromConfigText`, `:41-49`), not through `readConfig`, so a damaged file means `auto`. `cpu` calls `app.disableHardwareAcceleration()`; `gpu` asks WebGL for `powerPreference: 'high-performance'` but does not override Chromium's GPU blocklist. A change needs a restart; `graphics:restart` kills all PTYs and relaunches. The status line is computed from what is in use: hardware disabled, a software renderer string (`/swiftshader|llvmpipe|softpipe|software|basic render driver|microsoft basic|warp/i`), or `gpu_compositing` not starting with `enabled` all read as "software (CPU)" (`:52-116`).

---

## 2. Filesystem bridge

`src/main/fs.ts`, registered in `src/main/index.ts:5516-5553` and `:5818-5853`. Every call takes a `root` (absolute folder) and a `rel` path from the renderer.

### 2.1 Containment rule (`safeResolve`, `fs.ts:100-113`)

One guard for all file IPC and for git paths:

1. Lexical: `resolve(root)`; `rel` absolute → `normalize`, else `resolve(root, rel)`; refuse if `relative(root, path)` starts with `..` or is absolute (`fs.ts:16-22`).
2. Canonical: `realpath(root)`; then `realpath` of the deepest existing ancestor of the path with the missing tail re-attached (so creating a new file works); refuse if the result is outside the real root (`fs.ts:33-51`).
3. Symlink walk: `lstat` every component below the root on the canonical path; any symlink is refused. After step 2 the only links left are dangling ones, whose target cannot be proven inside the root (`fs.ts:66-80`). Unreadable metadata fails closed.

Result: a link inside the workspace to an existing target inside the workspace is followed (needed for `node_modules` and monorepos); a link leaving the workspace and a dangling link are refused. Error string: `'path escapes root'`.

Open-time flags (`fs.ts:125-127`): reads use `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`, writes `O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW`. Both extra flags are POSIX-only and are 0 on Windows. Callers `fstat` through the handle (never `stat` the path again) and refuse non-regular files, so a FIFO cannot park an IPC call.

### 2.2 Operations

| Channel | Function | Result | Limits and rules |
|---|---|---|---|
| `fs:listDir(root, rel)` | `listDir` (`fs.ts:153`) | `{ ok, entries: { name, isDir, size, mtime }[], path }` | Directories first, then `localeCompare`; unreadable entry → `{ isDir: false, size: 0, mtime: 0 }`. Uses `stat`, so links are reported as their targets |
| `fs:readFile(root, rel)` | `readFileText` (`:180`) | `{ ok, content, path, size }` | Max 2 MB (`:178`); any NUL byte → `'binary file (not displayable)'` |
| `fs:readBinary(root, rel)` | `readFileBinary` (`:231`) | `{ ok, bytes: Uint8Array, mime, path, size }` | Max 10 MB (`:212`), re-checked after read; bytes copied into a fresh array because a pooled Node Buffer would carry unrelated memory over structured clone; mime from `imageMimeForPath`, else `application/octet-stream` |
| `fs:writeFile(root, rel, content)` | `writeFileText` (`:275`) | `{ ok, path }` | Truncating write, mode `0o666`, not atomic, no size cap, no parent creation |
| `fs:search(root, query, opts)` | `searchInRoot` (`:382`) | `{ ok, hits: { rel, line, col, text, length }[], truncated, filesScanned }` | Options `regex`, `caseSensitive`, `wholeWord`, `maxHits` (default 500, clamp 1–5000), `timeBudgetMs` (default 5000, clamp 250–30 000). Skips dirs in `SEARCH_SKIP_DIRS` (`:307-311`), files > 1 MB, files with a NUL in the first 8192 bytes, and symlinks; lines clipped to 400 chars; zero-width regex matches advance `lastIndex` |
| `fs:mkdir(root, rel)` | `makeDirIn` (`:478`) | `{ ok, path, rel }` | Non-recursive; `'already exists'`, `'the folder above it does not exist'` |
| `fs:createFile(root, rel)` | `createFileIn` (`:497`) | same | Opens with `wx`; never truncates |
| `fs:rename(root, from, to)` | `renameIn` (`:517`) | same | Both ends confined; refuses an existing destination and a missing destination parent (stat-then-rename, so a race is possible) |
| `fs:trash(root, rel)` | handler (`index.ts:5537`) | `{ ok, path }` | `shell.trashItem`; refuses the root itself. Delete always means the OS trash |
| `fs:statAbs(p)` | `statAbs` (`:632`) | `{ exists, isFile, path }` | Absolute path, tilde-expanded, max 4096 chars, no NUL. Not confined to any root; metadata only |
| `fs:revealPath(p)` | handler (`index.ts:5516`) | `{ ok }` | `shell.showItemInFolder`; never `openPath`, so an agent-printed path cannot execute anything |

Name validation for mkdir/create/rename (`badName`, `fs.ts:465-476`): non-empty, no NUL, max 1024 chars, no `.`/`..` segment, no segment with leading or trailing space.

The search callback options `skipName` and `skipDir` are functions and cannot cross IPC; the handler passes the renderer's object through as `SearchOptions` (`index.ts:5838-5841`), so only the scalar options are usable from the renderer.

### 2.3 Renderer-side helpers in scope

These are pure modules used by the IDE panel and terminal; they hold rules, not I/O.

- `src/shared/terminalPaths.ts`: what a clicked path token in terminal output does. `preview` for `md`/`markdown`, `edit` for a fixed list of source/config extensions (`:43-60`), `reveal` for everything else. There is deliberately no "open with default app" verdict, because terminal output is untrusted. URL tokens match `https://` only (`:115`) and are resolved before path tokens, because the Windows-drive branch of the path regex would read `s:/` in `https://` as a drive. Absolute paths containing spaces are offered as candidates to be checked on disk (max 8 words, `:275`).
- `src/shared/ideBuffers.ts`: unsaved-edit rules (a tab with unsaved changes cannot be closed without an explicit discard), plus `IdeDirtyLedger`, main's per-window count of unsaved files used for the quit warning.
- `src/shared/ideFileIndex.ts`: find-by-name. There is no `fs:findByName` IPC; the renderer walks the tree breadth-first through `fs:listDir`, capped at 20 000 files and 4000 directories (`:70-71`), with a skip list that is a near-copy of `SEARCH_SKIP_DIRS`. Matching is substring, not fuzzy; 60 results by default.
- `src/shared/ideNewFile.ts`: new-file name checks before IPC (segment max 255, rel max 1024) and mapping of fs error strings to message keys.
- `src/shared/ideSession.ts`: per-workspace tab session in `localStorage` under `cth.ide.session::<root>`, max 20 tabs; unsaved content is not kept.
- `src/shared/ideStatus.ts`: status-line facts (line ending, line count, UTF-8 bytes, language label, breadcrumb).

---

## 3. Git bridge

Two layers: `src/main/git.ts` (operations) and `src/core/gitSafe.ts` (how git is started). Every git call in `git.ts` goes through `runGit` (`git.ts:22-75`), which calls `safeGit`, spawns the returned program in its own process group, kills the group on timeout (default 8 s) or when output passes 128 MB (`git.ts:85`), maps private paths back, and always calls `safe.done()`.

### 3.1 Operations exposed over IPC (`src/main/index.ts:5855-5895`)

| Channel | Git run | Returns / notes |
|---|---|---|
| `git:isRepo(cwd)` | `rev-parse --is-inside-work-tree` | boolean |
| `git:mainRepo(cwd)` | `rev-parse --path-format=absolute --git-common-dir` | Main checkout root (strips `/.git`); for a worktree this is the original repo |
| `git:branch(cwd)` | `rev-parse --abbrev-ref HEAD` | `{ current, detached }` |
| `git:status(cwd)` | `status --porcelain=v1 -z --untracked-files=all` | `{ staged, unstaged, untracked }`; entry `{ path, index, worktree, oldPath? }`. Rename/copy records consume the second NUL token; before that fix `git mv alpha.txt beta.txt` produced a phantom entry `{ path: 'ha.txt', index: 'a', worktree: 'l' }` (`git.ts:160-168`, `test/git-status-rename.test.cjs`) |
| `git:log(cwd, n)` | `log --all --max-count=n --pretty=format:%H␟%P␟%s␟%an␟%at␟%D␞` | `GitCommit[]`; n clamp 1–500, default 50 |
| `git:logGraph(cwd, n, skip)` | same plus `--topo-order`, `--skip` | Paged; n clamp 1–500, default 200; 15 s timeout |
| `git:branches(cwd)` | `branch -a --format=%(HEAD)␟%(refname:short)` | `{ local, remote, current }` |
| `git:aheadBehind(cwd)` | `rev-parse @{u}` then `rev-list --left-right --count HEAD...<upstream>` | `{ ahead, behind, upstream }`; no upstream → zeros |
| `git:diff(cwd, relPath)` | `show HEAD:<relPath>` + guarded file read | `{ ok, path, relPath, head, working, headExists, workingExists, isBinary }`; 2 MB cap on the working file |
| `git:commitFiles(cwd, sha)` | `diff-tree --no-commit-id -r --root -z -M --name-status <sha> --` | `{ path, status, oldPath? }[]` |
| `git:showFile(cwd, rev, relPath)` | `cat-file -s`, `show <rev>:<path>` | `{ ok, exists, isBinary, content }`; 2 MB cap; a folder returns an error, not its listing; partial-clone cases answer "not downloaded" instead of "not there" (`git.ts:810-886`) |
| `git:compareRefs(cwd, base, head, mode)` | `rev-list --left-right --count base...head`, `merge-base`, `diff -z -M --name-status` | `{ ahead, behind, mergeBase, files }`; `mode` `'three'` (default, `base...head`) or `'two'` |
| `git:worktrees(cwd)` | `worktree list --porcelain` | `{ path, head, branch }[]` |
| `git:checkout(cwd, ref, detach)` | `switch [--detach] <ref>` | Guarded, see below |

Revision strings from the renderer pass `isSafeRev` (`git.ts:735-737`): 1–256 chars, no leading `-`, charset `[0-9A-Za-z._/^~@{}-]`. Path arguments follow `--`.

Checkout guards (`index.ts:5887-5895`, `git.ts:929-972`): refused if any PTY whose cwd is in the tree produced output in the last 10 s; refused on any staged or unstaged change (with a specific message when every change is a tracked file missing from disk, because "commit or stash" would record deletions); a branch held by another worktree names the holder; after a successful switch the status is read again and tracked files that were not written are reported as a failed switch even though HEAD moved; `settingsNotCarried` is returned when the new branch's upstream could not be recorded.

The renderer cannot commit, push, pull, fetch, stage, stash, merge or delete branches through the app. The commit graph layout itself is renderer code (`src/renderer/src/components/git/graph.ts`, `test/commit-graph.test.cjs`).

### 3.2 Why a safety layer

A repository's `.git/config` can name programs git will run (fsmonitor, hooks path, filters, external diff, credential helper, ssh command). Agents can write that file from their sandbox and a person can open a folder someone else prepared. So a `git status` run by the app must not execute what the file says (`gitSafe.ts:1-74`).

### 3.3 What `safeGit` does (`gitSafe.ts:934-1016`)

1. Command allow-list `GIT_COMMANDS` (`:221-251`). Anything else returns `git <sub> is not a command the app runs here; git was not run`.

| Allowed anywhere | Always-added flags |
|---|---|
| `status` | `--ignore-submodules=all` |
| `diff` | `--ignore-submodules=all --no-ext-diff` |
| `switch`, `reset` | `-q --no-recurse-submodules` |
| `log`, `show` | `--no-ext-diff` |
| `rev-parse`, `rev-list`, `branch`, `for-each-ref`, `merge-base`, `diff-tree`, `cat-file`, `ls-files`, `count-objects`, `update-index`, `config` | none |
| `worktree` | only `add`, `list`, and `remove --force` (`:277-281`; plain `remove` makes git run its own status inside the tree) |
| `ls-tree` | only the exact form `-z --full-tree <tree> -- :(literal)<name>` (`:286-289`) |

| Restricted | Where |
|---|---|
| `add`, `commit` | Hive repo, or a temp's worktree in the exact forms `add -A` and `commit --no-verify -m <msg>` |
| `rm`, `gc`, `reflog` | Hive repo only |
| `var` | Temp worktree only, exact form `var GIT_COMMITTER_IDENT` |

   Options before the subcommand other than `-c key=value` are refused, which blocks `-C <dir>` and `--git-dir` (`:312-317`). A temp commit is rewritten to add `-c core.hooksPath=<empty> -c commit.gpgsign=false` and `-q`.

2. The app finds the repository, not git (`findRepo`, `:394-436`): walk up from the real path to a `.git`. Refused: a `.git` symlink; a `.git` directory containing `commondir`; a `.git` file that is neither a linked worktree (`commondir` exactly `../..`, parent named `worktrees`, and its `gitdir` pointing back at this `.git` file) nor a submodule under `.git/modules/` of a repository in a folder above. No repository → `fatal: not a git repository` without starting git. For hive calls the repository top must equal the cwd, so a hive with a missing `.git` never commits into a repository above it.

3. Programs by full path (`resolveProgram`, `:133-150`): `git`/`gh` are looked up only in absolute `PATH` entries, cached per `PATH` value; a binary located inside the work tree is refused.

4. Private config copy. The repository config is read with `git config --file <file> --no-includes -z --list` run outside any repository (max 8 MB of output; `config.worktree` is read the same way only when `extensions.worktreeConfig` is true, `:681-696`). Only allow-listed keys and values are written to a new folder `<userData>/git-private/md-git-XXXXXX/<name of common dir>/config` (mode 0600, parent 0700). The folder links `objects`, `refs`, `logs`, `worktrees`, `reftable`, `lfs` (junctions on Windows) and `packed-refs`, `shallow`, `HEAD` (copied on Windows, linked elsewhere) to the real ones; it does not carry `hooks`, `info/attributes`, `branches`, `remotes` or `modules`. `info/exclude` is copied (max 1 MB, opened non-blocking and judged by `fstat`; unreadable or oversized refuses the run with a specific message, because carrying it as empty would make the hive commit excluded files). Git runs with `GIT_DIR` = the real git dir, `GIT_COMMON_DIR` = the private folder, `GIT_WORK_TREE` = the top (`:586-617`). Stale private folders older than 6 h are removed when the root is first used (`:96`, `:109-117`).

5. Environment (`gitSafeEnv`, `:200-212`): every inherited `GIT_*` variable dropped; `GIT_ALLOW_PROTOCOL=''` (no transport), `GIT_NO_LAZY_FETCH=1`, `GIT_TERMINAL_PROMPT=0`, `GIT_ASKPASS=''`, `GIT_LFS_SKIP_SMUDGE=1`; and the fixed switches passed both as `-c` arguments and as `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n` so a git started by `gh` gets them too.

6. Fixed switches (`gitFixedConfig`, `:167-187`): `core.fsmonitor=false`, `core.hooksPath=/dev/null` (on Windows a never-created path in a private folder), `log.showSignature=false`, `submodule.recurse=false`, `diff.ignoreSubmodules=all`, `safe.bareRepository=explicit`, `maintenance.auto=false`, `gc.autoDetach=false`, `core.pager=cat`, `core.askPass=''`, `credential.helper=''`, `core.attributesFile=<null device>`. These also override the person's global and system config.

7. Partial clones. The app's git never fetches. `switch`, `reset` and `worktree add` are refused when the config names a partial clone (`extensions.partialclone`, `remote.*.promisor`, `remote.*.partialclonefilter`), when promisor packs are found in the object folders or their alternates, or when that cannot be determined (`:852-866`, `:962-965`). Consequence stated in the code: no branch switch from the app and no isolated agent in a partial clone.

8. `git config` calls are rewritten to `config --file <real config>` run outside any repository, only for allow-listed keys (and values, when writing), only with flags in `--local --get --get-all --add --replace-all --unset --unset-all -z` (`:886-905`).

9. After the run (`done()`, `:1001-1013`): settings git wrote to the private copy (for example the upstream of a branch created by `switch`) are carried to the real config only for allow-listed keys/values and only when both before/after listings were read successfully; otherwise the result is `'not-carried'` and the caller is told (`carryOver`, `:1064-1098`). On Windows a rewritten `packed-refs` copy is put back by temp file and rename. The private folder is removed.

10. Hive-only: gitlinks (nested repositories, mode 160000) are removed from the index with `update-index --force-remove -z --stdin` before `add`/`commit`/`rm` and after `add`, and the paths are added to the private `info/exclude` for later runs (`:907-930`).

11. Output paths: git prints the private folder path; `mapPrivatePath` puts the real parent back, on Windows for both slash spellings and case-insensitively (issue 853: projects were named `MD-GIT-ABC123` in the roster, `:1029-1036`).

`gitInitSync` (`:265-273`) creates a new hive repository only when nothing named `.git` exists, with `--template=` and optionally one empty first commit.

Known gap documented in the code (`gitSafe.ts:65-70`): a write to the real config checks that the file is a plain file and then git writes it by name, so a swap for a link between check and write lets git write that one allow-listed line through the link.

### 3.4 Config allow-list (`src/shared/gitConfigAllow.ts:30-63`)

Keys are matched whole (section and variable lower-cased, subsection as written); values are matched whole, case-insensitively. `BOOL` = `true|false|yes|no|on|off|0|1`.

| Key | Allowed value |
|---|---|
| `core.repositoryformatversion` | `0` or `1` |
| `extensions.objectformat` | `sha1`, `sha256` |
| `extensions.refstorage` | `files`, `reftable` |
| `core.filemode`, `core.precomposeunicode`, `core.ignorecase`, `core.symlinks`, `core.sparsecheckout`, `core.sparsecheckoutcone` | BOOL |
| `core.autocrlf` | BOOL or `input` |
| `core.eol` | `lf`, `crlf`, `native` |
| `core.safecrlf` | BOOL or `warn` |
| `core.logallrefupdates` | BOOL or `always` |
| `core.untrackedcache` | BOOL or `keep` |
| `pack.windowmemory`, `pack.packsizelimit` | digits with optional `k/m/g` |
| `pack.threads` | digits |
| `branch.<name>.remote` | `.` or a name |
| `branch.<name>.merge` | `refs/<name>` |
| `remote.<name>.url` | `https://…`, `ssh://…`, or `user@host:path`; nothing that reads as an option, `ext::`, `file://` or a local path |
| `remote.<name>.fetch` | `+?refs/…:refs/…` |
| `extensions.partialclone` | a name |
| `remote.<name>.promisor` | BOOL |
| `remote.<name>.partialclonefilter` | `blob:none`, `blob:limit=N[kmg]`, `tree:N` |
| `remote.<name>.gh-resolved` | a name |
| `user.name`, `user.email` | 1–256 chars, no control characters |
| `user.useconfigonly` | BOOL |

The file is written in ES5-style JavaScript on purpose: `parseConfigList` and `privateConfigText` are also printed into a standalone script (`hive-compact.cjs`). A deny-list was tried first "and let a key through on every review" (`gitConfigAllow.ts:8`).

### 3.5 Hive repository hygiene (`src/shared/hiveRepo.ts`)

The hive is a git repository that main commits with `git add -A` on every mutation. This module keeps large and generated files out of it (the hive itself is doc 04):

- `HIVE_IGNORE_LINES` (`:89-159`): `fleet.json`, `/projects/`, `hooks.sock`, `.floor-lock`, `cost-ledger.jsonl`, `log.jsonl`, `.DS_Store`, `crashes/`, dependency and build caches (`node_modules/`, `.npm-cache/`, `.yarn/cache/`, `.pnpm-store/`, `.venv/`, `__pycache__/`, `.pytest_cache/`, `.turbo/`, `.next/`, `.gradle/`, `.remotion/`), agent memory files (`/agents/*/memory.md`, `memory-archive*.md`, `handoff.md`, `codex-memory.md`), `/backups/`, `/bin/runtime/md-hook-*.cmd`, `facts.db-shm`, `facts.db-wal`, `/mtime-test-*/`, `/.palace-stage/`, `/token-usage.json`, `/sync.git/`, `/agents/*/**/.sync-*.tmp`.
- `AGENT_IGNORE_LINES` (`:163-175`): `sleep-screen.ansi`, `sleep-screen.json`, `settings.json`, `cursor.json`, `inbox/`, `outbox/`, `.codex/`, `.broker`, `.cloud`.
- `mergeIgnoreLines` appends missing lines only; user lines are never removed.
- `untrackIgnored` (`:233-246`): `git -c core.excludesFile= ls-files -z --cached --ignored --exclude-standard`, then `git rm --cached` with `:(literal)` pathspecs from stdin (120 s timeout). This replaced a hand-written pathspec `agents/*.codex`, which matched nothing and left Codex sqlite files tracked while the fix appeared to work (`:22-34`).
- `ignoreOversized` (`:257-277`): before each commit, any untracked file over 10 MB gets its own anchored, escaped ignore line.
- `boundGcMemory`: `pack.windowMemory=128m`, `pack.packSizeLimit=1g`, `pack.threads=1` (a repack of a 7.5 GB hive took 22 GB of RAM). `REPO_SIZE_WARN_BYTES` = 2 GB. `setUntrackedCache` enables `core.untrackedCache` when `update-index --test-untracked-cache` passes.

---

## 4. Worktrees

### 4.1 When an agent gets one

- Lasting agents: only when the spawn request has `isolate: true` and the cwd is a git repository (`src/core/spawnAgent.ts:337`). The Add Agent dialog defaults the checkbox to off (`src/renderer/src/components/AddAgentModal.tsx:268`) and forces it off when resuming a session.
- Temps started by the orchestrator: on by default (`raw.isolate !== false`); a clone of an agent working in the same folder always gets one, and a spawn that must not run in the given folder is refused if no worktree could be made (`src/main/index.ts:7271-7273`, `spawnAgent.ts:368-372`).
- Restore, restart, revive and wake pass `isolate: false` and re-enter the existing folder by cwd (`index.ts:4640-4642`).

### 4.2 Creation (`spawnAgent.ts:337-366`, `git.ts:334-349`)

- Root: `<harnessHome>/worktrees`, or `<project>/worktrees` when there is no home.
- Folder: the agent id with every character outside `[A-Za-z0-9._-]` replaced by `-`; the resolved path must stay under the root.
- Base branch: the branch currently checked out in the project folder, or `'main'` when detached or unknown.
- Branch: `agent/<slug of folder name>` (`agentBranchFor`, `gitSafe.ts:335-339`).
- Steps: `git worktree add --no-checkout <path> -b <branch> <base>` (15 s), then `git reset --hard -q` inside the new tree (60 s). If the first form fails (branch exists), retry without `-b`, which checks out the base branch itself. If the fill fails the worktree is force-removed so no empty tree reads as "every file deleted". Two steps are used so the checkout runs under the private config where no filter can run.
- The base is written to `<repo>/.git/worktrees/<name>/md-base` (`src/core/worktreeBase.ts:23-48`) so it survives a restart; git never shows that file and removes it with the worktree. Base names must match `[A-Za-z0-9._/-]`, max 200, no `..`, no leading `-`.
- Failure of any step is logged and the agent runs in the original folder.

### 4.3 Dependency linking (`src/main/worktreeDeps.ts`)

If the base checkout has `node_modules` and the worktree has none, the worktree gets a symlink (junction on Windows) to it. `unlinkWorktreeDeps` removes it only when it is a symlink resolving to the base's `node_modules`. It is unlinked before any dirty check (otherwise every tree with dependencies reads as dirty: the link is a file, which a `node_modules/` ignore rule does not match) and re-linked if the folder is kept. Only `node_modules` is handled.

### 4.4 Fate of a lasting agent's worktree (`src/shared/worktreeFate.ts`, `src/main/agentWorktree.ts:21-45`)

Every teardown must state a reason; there is no default.

| Reason | Meaning | Fate |
|---|---|---|
| `restart`, `revive`, `sleep` | The agent will come back in this folder | Kept, nothing touched |
| `worker` | A temp reached this path by mistake | Kept (fail safe) |
| `person`, `archive` | Stop or Archive | Ask git: dirty → kept, clean → removed, unknown → kept |
| `exit`, `guardrail`, `sweep` | Crash, circuit breaker, bulk teardown | Same git question |

"Dirty" is `git status --porcelain` non-empty; commits ahead of base do not keep the folder (they are on the branch). A renderer-supplied reason is mapped by `reasonFromRenderer`: only `restart`, `revive`, `sweep`, `archive` are accepted, anything else is `person` (`worktreeFate.ts:67-69`). History: until 0.5.3 every route force-removed the worktree, including crashes, deleting uncommitted work.

### 4.5 Fate of a temp's worktree (`git.ts:694-730`, `index.ts:1679-1700`)

1. If dirty and on the app-made branch `agent/<id>`: `git add -A`, then `commit --no-verify -m "temp <id>: work left at teardown"` with hooks off and signing off; identity `Munder Difflin <temp@munderdifflin.invalid>` only when the repository has none. The commit is rejected if it recorded a nested repository (mode 160000) or the tree is still dirty.
2. If dirty on any other branch, the base, or detached: kept.
3. If any nested repository with content is in the index: kept.
4. Otherwise `removeWorktree`; then the branch is deleted with `branch -D` only if it is the app-made branch and has zero commits ahead of base; a branch with commits is kept and reported.

Kept folders are recorded in the in-memory `preservedWorktrees` map and re-checked by a sweep every 60 s (`index.ts:7421`); one is removed only when `worktreeIsGcSafe` (`git.ts:515-535`) proves a clean tree and either zero commits ahead of base or `git diff --quiet base HEAD` (catches squash merges). Any failed query keeps it.

### 4.6 `removeWorktree` (`git.ts:418-466`)

Refuses when the folder is itself a symlink, cannot be read, or is not a linked worktree of the repository. Then unlinks the dependency link, then removes every symlink and junction under the tree as a link without following it (`unlinkLinksUnder`, `git.ts:362-401`), because Git for Windows' `worktree remove --force` deletes through a junction. If any link cannot be removed or any folder cannot be read, the removal is refused and all files stay. Finally `git worktree remove --force` and a check that the folder is gone.

### 4.7 Worktree list screen (`src/main/worktreeAdmin.ts`, `src/shared/worktreeList.ts`)

| Channel | Result |
|---|---|
| `worktrees:list` | `WorktreeRow[]`: `{ path, name, projectRoot, branch, createdAt, live }`, read from disk without git (the `.git` file and the admin dir's `HEAD`), so the list is instant |
| `worktrees:work(path)` | `{ base, known, uncommitted, unmerged }` per row. With a recorded base: `rev-list --count base..HEAD`; without: commits on no other local or remote ref |
| `worktrees:size(path)` | Bytes: `du -sk` (120 s) on POSIX, a Node walk (depth 64, links not followed) as fallback |
| `worktrees:remove(path, confirmed)` | `{ ok }` or `{ ok: false, code }` |

Only folders directly under a known worktrees root are listed or removable (roots: `<harnessHome>/worktrees` plus the parents of tracked and preserved paths, `index.ts:5901-5917`); dot-folders are skipped. Delete verdict order (`worktreeList.ts:74-84`): `outside` → `live` (a running terminal's cwd is in it; never removable) → `not-a-worktree` → `needs-confirm` (holds work or unknown, and not confirmed). Everything is re-checked at removal time. If removal fails, the dependency link is restored.

---

## 5. Skills

### 5.1 Format

A skill is a folder containing `SKILL.md` with YAML front matter. The app reads only `name` and `description` with regular expressions, not a YAML parser; `description` may be an inline value or a `|`/`>` block (`parseSkillFrontmatter`, `src/main/skills.ts:54-73`; an earlier regex truncated block descriptions to one line). Bundled skills also carry `allowed-tools` and some a `version`.

### 5.2 Locations per engine (`listLocalSkills`, `skills.ts:136-159`)

| Provider | Scope | Path | Kind |
|---|---|---|---|
| claude | bundled | `<resources>/skills/` (packaged: `process.resourcesPath/skills`; dev: `<repo>/resources/skills`) | `SKILL.md` folders |
| claude | user | `~/.claude/skills/` | `SKILL.md` folders |
| claude | project | `<cwd>/.claude/skills/` | `SKILL.md` folders |
| opencode | user | `~/.config/opencode/plugin/` | every non-dot entry reported as a "plugin" |
| opencode | project | `<cwd>/.opencode/plugin/` | same |
| codex | user | `~/.codex/plugins/` | same |

`skills:local(cwd)` scans the given cwd plus all `registeredRepos`, dedupes by `(provider, lower-cased name)` with project > user > bundled, and sorts by name. Row shape: `{ id, name, description, provider, scope, path }`.

Bundled skills reach agents by copy: on every agent provisioning the whole bundled tree is copied into `<agent dir>/.claude/skills/` (`src/main/hive.ts:1610-1614`, `:2454-2470`), for every provider. How Claude Code is pointed at that folder (the skills call `$AGENT_DIR/.claude/skills/temporal/when.mjs`) was not traced: **unverified**. A code comment notes Codex reads `~/.agents/skills`, which the app does not write (`src/shared/agentSkills.ts:27-30`).

### 5.3 Bundled skills (`resources/skills/`)

| Skill | Purpose | Allowed tools |
|---|---|---|
| `capabilities` | The agent's capability catalogue, read at boot: environment variables (`AGENT_ID`, `AGENT_NAME`, `AGENT_DIR`, `HIVE_ROOT`), the date skills, the loopback integration broker (`MD_BROKER_URL`, `MD_BROKER_TOKEN`, `$AGENT_DIR/.broker`, endpoints `/integrations`, `/i/<id>/<path>`, refusal codes), hive messaging, `md-memory`, the knowledge graph CLI, MCP, `md-secret`, and `md-limits` | Bash |
| `temporal` | General date-range resolver; ships `when.mjs` (Node stdlib only, read-only). Windows: `today`, `yesterday`, `thisWeek`, `lastWeek`, `last7Days`, `last30Days`, `last90Days`, `thisMonth`, `lastMonth`, `thisQuarter`, `lastQuarter`, `thisYear`, `lastYear`, `last12Months`, `lastNdays/weeks/months`; aliases `ytd qtd mtd wtd 7d 30d 90d 12m`; flags `--json`, `--list`. Output per window: `start`, `end` (inclusive local dates), `startUtc`, `endExclusiveUtc`, `days`, `inclusive`, `timezone`, `tzOffsetMinutes`, `asOf` | Bash |
| `today`, `yesterday`, `thisWeek`, `lastWeek`, `last7Days`, `last30Days`, `thisMonth`, `lastMonth`, `thisQuarter`, `lastQuarter`, `thisYear`, `lastYear` | Twelve one-window shortcuts; each runs `node "$AGENT_DIR/.claude/skills/temporal/when.mjs" <window>`. Weeks start Monday; `this*` is period start to today, `last*` is the previous full period | Bash |
| `md-audit` (v1.0.0) | Read-only code audit of the working directory, returns a prioritised findings report | Read, Bash |
| `md-fetch-summarize` (v1.0.0) | Fetch a URL and return a markdown summary; writes nothing | WebFetch, Bash |
| `md-hive-sync` (v1.0.0) | Start-of-task hive routine: read `$AGENT_DIR/memory.md`, process `$AGENT_DIR/inbox/` (move handled files to `inbox/.done/`), report, and remind to append to memory | Read, Bash |

### 5.4 Per-agent enable/disable (`src/shared/agentSkills.ts`, `src/main/skillsOff.ts`)

- Stored in `config.agentSkillsOff`: agent id → skill folder names. Names must match `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` and not contain `..`; agent keys `^[A-Za-z0-9_-][A-Za-z0-9._-]{0,79}$`; at most 200 per agent. Written through `config:setAgentSkillOff(agentId, skill, off)`.
- Applied at agent start, Claude Code only (`skillsOffSupported`). For each folder the launch path also reads the `name` in its `SKILL.md` (from `~/.claude/skills` then `<cwd>/.claude/skills`, files over 256 KB skipped) because a skill answers to both. For each name the agent's own `--settings` file gains `permissions.deny` entries `Skill(<name>)` and `Skill(<name> *)` and `skillOverrides: { "<name>": "off" }` (`agentSkills.ts:113-126`). The skill folder is never touched, so other agents keep it.
- A running agent keeps the settings it started with. `config:skillsOffAtLaunch` returns what each agent was started with so the UI can say which agent needs a restart.
- There is no machine-wide enable/disable; removing a skill is uninstalling it.

### 5.5 Catalog, install, uninstall

- Catalog (`skills:catalog(force)`, `skills.ts:161-245`): the README of `abubakarsiddik31/claude-skills-collection` fetched from `raw.githubusercontent.com`, parsed from markdown tables under `##`/`###` headings into `{ name, description, url, category, owner }` (`owner` = GitHub owner in the URL, else `other`). Cached in `<userData>/skill-catalog.json` for 24 h. On fetch failure, or when a fetch parses to zero rows, the cache is returned with `stale: true` and an `error`.
- Install (`skills:install(url, name)`, `skills.ts:463-585`). Destination is always `~/.claude/skills/<name>` (no project or other-engine install).
  - Source: a GitHub `tree/<ref>/<path>` URL, a GitHub repo root, or an `officialskills.sh` page (its first GitHub tree link is used). Listing uses the unauthenticated GitHub contents API.
  - Repo-root sources locate the skill first: root `SKILL.md`, else `skills/<name>`, `.claude/skills/<name>`, `<name>` (issue #385: the size caps used to apply to the whole repository).
  - Folder name must pass `safeSkillDirName` (same pattern as above).
  - Limits (`SKILL_INSTALL_LIMITS`, `:282-287`): 250 files, 16 MiB total, 4 MiB per file, depth 5; six downloads at once. Planned from the listing before any download and re-counted from bytes received. Only `type: 'file'` entries with a `download_url`; symlink and submodule entries are skipped. Refusal codes: `too-many-files`, `too-large`, `file-too-large`, `too-deep`.
  - Files are written to `~/.claude/skills/.installing/<name>-<12 hex>/` after a containment check on every resolved path, then renamed into place in one step. An existing destination is never overwritten. This staging replaced direct writes, where two concurrent installs could delete each other's result.
- Uninstall (`skills:uninstall(path)`, `skills.ts:592-632`): the path must be strictly inside `~/.claude/skills`, `~/.config/opencode/plugin`, `~/.codex/plugins`, or a registered repo's `.claude/skills` / `.opencode/plugin`; a directory must contain `SKILL.md`; a plugin entry must be a regular file. Deletion is `rmSync` recursive (permanent, not the trash). Bundled skills are not under any of these roots and cannot be removed.
- Reveal (`skills:reveal(path)`, `index.ts:5969-5978`): allowed under `~/.claude/skills`, `~/.config/opencode`, or any registered repo.

---

## 6. Updates and release pages

### 6.1 Detection (`src/main/updater.ts`)

Releases are source-only: a GitHub release has notes and GitHub's source archive, nothing is signed, and people build the app themselves. The app therefore never downloads or installs anything; it only reports that a newer tag exists.

- Repository: `REPO = 'HarnessMD/munder-difflin'` (`src/shared/updateState.ts:31`).
- Check: `GET https://api.github.com/repos/<REPO>/releases/latest`, headers `User-Agent: munder-difflin-updater`, `Accept: application/vnd.github+json`, no auth; 10 s timeout; body cap 262 144 bytes; at most one redirect, followed only to `https://api.github.com` (a moved repository answers 301).
- Comparison: `isNewer(tag, app.getVersion())` on `major.minor.patch` only; pre-release suffixes are ignored (`updateState.ts:50-64`). `releases/latest` excludes pre-releases, so an `-rc` tag never triggers a notice.
- Schedule: only when `app.isPackaged` and `autoUpdate !== false`; first check 30 s after start, then every 6 h. Overlapping checks share one request.
- Every failure is sent to the renderer and appended to `<userData>/updater.log`.

IPC:

| Channel | Behaviour |
|---|---|
| `update:status` (main → renderer) | Pushed on every state change, to the primary window only |
| `update:current` | Last status, or `{ state: 'idle' }` (a window that loads late pulls it) |
| `update:checkNow` | Runs a check; in a dev build returns `{ ok: false, error }` |
| `update:openRelease(url)` | `shell.openExternal` only for a URL under `https://github.com/<REPO>/` or the exact page the last check named |
| `update:simulate({ version?, notes?, drop? })` | Dev only: emits a fake `available` status |

Dev preview: `MD_DROP_PREVIEW=<path to a release body>` emits it as `available` at boot (`updater.ts:292-305`).

### 6.2 States (`src/shared/updateState.ts:13-25`)

```ts
type UpdateStatus =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'not-available' }
  | { state: 'available'; version: string; url: string; notes?: string }
  | { state: 'just-updated'; version: string; notes?: string }
  | { state: 'error'; message: string };
```

`reduceStatus(prev, next)` (`:138-145`): a status naming a different version always replaces the previous one; otherwise the higher rank wins (`available` = 2; `checking`, `not-available`, `error`, `just-updated` = 1; `idle` = 0). So a periodic re-check or a transient error never wipes a notice the person is reading.

Presentation mapping is in the same file: `describeUpdate` for the toolbar badge (labels `v<x> available`, `checking…`, `update check failed`, `latest`, or none; actions `open-release`, `check`, `none`) and `describeUpdateSettings` for Settings → General. A manual check that finds nothing shows a short positive acknowledgement in the badge (`test/update-badge-acknowledgement.test.cjs`).

### 6.3 "Just updated" and reach rules

On start, main reads `<userData>/last-run-version`. If it differs from the running version it is rewritten, and only if that write succeeded and `shouldShowReleaseDrop(previous, current)` is true, main fetches `releases/tags/v<current>` and emits `just-updated` with the body (`updater.ts:310-344`).

`shouldShowReleaseDrop` (`updateState.ts:91-95`, `test/release-drop-reach.test.cjs`):

| Previous stamp | Result |
|---|---|
| Same as current | false |
| None (fresh install, or first version with the stamp) | true |
| Older | true |
| Same `x.y.z`, different pre-release suffix | true (deliberate) |
| Newer (downgrade) | false |

History: the page originally required an existing stamp, but the stamp and its reader shipped in the same release, so it fired for almost nobody. If the stamp cannot be written the page is shown zero times, not on every boot.

### 6.4 Release notes digest (`src/shared/releaseNotes.ts`)

`summarizeReleaseNotes(body)` turns a release body into at most 5 plain-text lines, 280 characters total, 110 per line, and stops rather than emitting a tail shorter than 40 characters. Steps: remove `<style>`/`<script>` blocks (a CSS line `* { box-sizing… }` once became the only bullet in a shipped toast), fenced code, HTML comments, table rows, setext underlines, "Full Changelog" lines and bare URLs; unwrap blockquotes and `[!NOTE]` markers; start after the first heading matching "what's new" (markdown or `<h1-6>`), stop at the next heading or rule once content has been seen; fold wrapped lines into their bullet; prefer bullets over paragraphs; strip markdown while preserving identifiers such as `DO_NOT_TRACK`.

### 6.5 Release drops (`src/shared/releaseDrop.ts`, `docs/release-drops.md`)

A drop is authored HTML placed in the GitHub release body between the literal markers `<!-- drop -->` and `<!-- /drop -->`. `extractDropHtml` takes the first opener to the next closer; a missing or empty pair returns null and the release falls back to the digest toast. A release with a drop is shown as a centred full-size page.

Rendering (`buildDropSrcDoc`, `releaseDrop.ts:565-605`; `src/renderer/src/components/ReleaseDrop.tsx:242`):

- An iframe with `srcdoc` and `sandbox="allow-popups"`: no scripts, no same-origin, no forms, no navigation. Links work only as `<a target="_blank">`; main's window-open handler denies the window and passes http(s) URLs to the OS browser.
- A CSP meta tag inside the document: `default-src 'none'; img-src https: data: blob:; media-src https: data: blob:; style-src 'unsafe-inline'; font-src data:`. The effective policy is this intersected with the parent page's CSP in `src/renderer/index.html` (0.5.2 shipped broken images because the parent refused what the child asked for; `test/csp-parent-allows-drop.test.cjs` checks both files).
- `stripActiveContent` removes `<script>`, `on*=` attributes and remote `@import` rules, as a secondary measure only. Remote imports are removed because a blocked font host produced tens of seconds of white screen.
- Fonts are embedded as base64 `data:` URIs (`src/shared/dropFonts.ts`: Inter and JetBrains Mono variable woff2, generated by `scripts/gen-drop-fonts.mjs`).
- `pinColorScheme` rewrites every `(prefers-color-scheme: dark|light)` in `<style>` blocks and `media` attributes to `(min-width:0px)` or `(max-width:-1px)` according to the app theme, because inside the frame the media feature follows the OS, not the app.
- Predefined CSS variables for authors: `--ink`, `--ink-soft`, `--paper`, `--cream`, `--lemon`, `--mint`, `--coral`, `--font-sans`, `--font-mono`.
- `DEFAULT_DROP_HTML` (`:260-512`) is a six-page drop with Back/Next navigation built without JavaScript; it is the payload for `update:simulate({ drop: true })`.

`docs/drops/` holds one sample body, `v0.4.5-release.md`: a title, tagline, a rule, then `## What's new in 0.4.5` with a lead paragraph and bold-led bullets.

The renderer remembers a drop the user closed so a re-push does not reopen it, and a one-time "star the repo" link is tracked in `localStorage` key `cth.updateStarAsked` (`UpdateToast.tsx:60-110`).

---

## Problems and rebuild notes

Configuration

1. **One file holds settings, secrets, migration flags and UI state.** `slackSigningSecret`, `slackBotToken`, `slackAppToken`, `webhookSecret` and each `webhookTriggers[].secret` are plain text in `config.json`, while API keys use the encrypted store. `config:get` returns the whole object to the renderer and `config:changed` pushes it to every window, although the type comment says the Slack app token "never crosses IPC" (`config.ts:398-399`, `index.ts:5265-5267`). Rebuild: keep all secrets in the encrypted store, and give the renderer a redacted view.
2. **`config:update` accepts any partial config from the renderer with almost no validation.** Only a few keys are normalised. A renderer can set `harnessHome`, `defaultCommand`, `godCommand`, `realtimeVoiceEnabled` or `registeredRepos` directly. Rebuild: a schema (for example zod) validated in main, with per-key setters or an allow-list of renderer-writable keys.
3. **The type is hand-mirrored three times** (main, preload, renderer store) and has drifted in comments already. Rebuild: one shared schema that generates types, defaults and validation.
4. **No schema version.** Migrations infer "untouched default" from values (`30`, `'claude-fable-5'`, exact intervals), so a person who chose the old default on purpose is migrated anyway, and each migration needs a persisted flag plus an in-memory latch. `resetConfig` resets only one of the four latches (`config.ts:1203-1211`). Rebuild: store only values the user changed (overrides on top of code defaults) plus a single integer version with ordered migrations.
5. **Defaults are written into the file.** Because whole configs are saved, every default change needs a migration to reach existing installs. Same fix as item 4.
6. **`readConfig` is synchronous, called from hot paths, and can write** (migrations persist during a read). The inode/size/mtime cache is a patch for callers that poll. Rebuild: load once, keep an in-memory store with change events, write asynchronously and atomically, watch the file for external edits.
7. **Read-modify-write across processes is not locked.** Floors are separate processes with separate `userData`, but several windows and timers in one process, and any external editor, can interleave whole-file writes; the per-key helpers narrow the window but do not close it.
8. **A damaged file silently pauses every save** for the session (only a banner and a console line). Settings changed in that state appear to save and are lost.
9. **The app edits `~/.claude/settings.json` and `~/.claude.json`** to pre-accept permission and trust prompts, globally and without asking. A rebuild should make this an explicit, visible consent step and prefer per-session settings.
10. **Shallow merge of nested objects.** Only `contextTrigger` is deep-filled; `circuitBreaker`, `taskHygiene`, `knowledgeGraph`, `tokenLimits` rely on each consumer to default missing sub-keys.
11. **The hive picker blocks every launch by default**; the unattended opt-out was added after an outage report. Consider opening the last home by default with a switcher.
12. **Changing home copies with synchronous `cpSync` on the main process** and leaves the old data in place with no cleanup prompt; a large hive freezes the app during the copy.

Filesystem bridge

13. **The renderer chooses the root.** Containment is enforced relative to whatever `root` the renderer sends; there is no list of allowed roots in main. Any code in the renderer can read or overwrite any file the user can, by passing `/` or the home folder as root. Rebuild: main owns a registry of workspace roots (registered repos, worktrees, hive) and the renderer passes a root id.
14. **`fs:statAbs` is not confined at all** (existence oracle for any absolute path), and `skills:reveal` allows any path under `~/.config/opencode` or a registered repo.
15. **Windows has weaker open-time protection** (`O_NOFOLLOW` and `O_NONBLOCK` are 0), leaving the check-then-open race to the `lstat` walk. `renameIn` is stat-then-rename and can still overwrite in a race. `writeFileText` is a truncating, non-atomic write with no size cap and no conflict detection against on-disk changes.
16. **Search and file index are done in Node on the main process**, sequentially, and the index walks the tree over IPC one directory at a time. Skip lists are duplicated in two files. The function-valued search options cannot cross IPC. Rebuild: a worker (or ripgrep sidecar) that honours `.gitignore`, with streaming results and cancellation.
17. **`listDir` follows links via `stat`** and reports link targets as plain entries; listing is unbounded for huge directories.

Git

18. **The safety layer is expensive and intricate.** Each git call costs at least two processes (config listing plus the command), a temp directory with six to nine links, and a cleanup; a partial-clone probe and a carry-over add more. The worktree list already had to avoid git entirely for speed. Rebuild options: a long-lived helper using a git library for read operations (libgit2 or isomorphic-git do not execute config-named programs), keeping the allow-list approach only for the few commands that must be real git.
19. **Synchronous filesystem calls inside `safeGit`** (`findRepo`, `makePrivateRepo`, `readExcludeRules`, config parsing up to 8 MB) run on the main thread.
20. **Functional losses accepted for safety:** no operation in partial clones (no branch switch, no isolated agent), LFS files are left as pointers in app-created worktrees, submodules are ignored. These need explicit UI, not error strings.
21. **A documented TOCTOU remains** when writing the real config (`gitSafe.ts:65-70`).
22. **Errors are free-text English strings** that callers match with regexes or `startsWith` (`wasStopped`, `/already checked out/`). Rebuild: typed error codes.
23. **The bridge is read-only plus checkout.** There is no stage, commit, push, pull or stash, so a person must leave the app to integrate agent work. The checkout "agent busy" guard is a 10-second output heuristic compared with a `/`-only prefix test that is wrong for Windows paths (`index.ts:5891-5892`).

Worktrees

24. **Isolation is opt-in for lasting agents and silently falls back** to the shared folder when `worktree add` fails, so two agents can edit the same checkout without the user knowing. The code comment records an unhandled case: a spawn with `isolate: true` against an existing worktree path falls back to the base folder (`spawnAgent.ts:332-336`).
25. **Base branch is "whatever the project has checked out now", else the literal `'main'`**, which is wrong for repositories whose default branch has another name and for a detached HEAD. The fallback `worktree add <path> <base>` (without `-b`) fails if the base is checked out elsewhere and otherwise puts the agent directly on the base branch.
26. **Runtime tracking is in memory** (`worktreePaths`, `worktreeOrigins`, `worktreeBases`, `preservedWorktrees`); after a restart only the `md-base` file remains, and preserved temp folders are no longer swept (**unverified** whether a snapshot restores them; `index.ts:7724` builds one).
27. **Only `node_modules` is linked**, as one shared directory. Agents that install or remove packages in a worktree mutate the base checkout's dependencies. Other ecosystems (`.venv`, `vendor`, `target`) get nothing. Rebuild: a per-project setup hook or copy-on-write clone.
28. **Branch name collisions:** `agentBranchFor` lower-cases and slugs the folder name, so two ids differing only in case or punctuation share a branch.
29. **Ignored files are lost** when a temp's folder is removed, and kept folders accumulate until a person opens the worktree list.

Skills

30. **Three different concepts are shown as "skills"**: Claude `SKILL.md` folders, OpenCode plugin files and Codex plugin entries, with only the first actually understood. Install always targets `~/.claude/skills`; per-agent disable works only for Claude Code.
31. **Bundled skills are re-copied into every agent directory on every provisioning** and never pruned, so a removed or renamed bundled skill stays in old agent folders. Twelve of the seventeen bundled skills are one-line wrappers around `temporal`.
32. **The catalog is a third-party README parsed with table heuristics**, and install uses the unauthenticated GitHub API (60 requests per hour per IP; a 250-file skill can exhaust it). There is no pinning to a commit, no checksum, no update path, and no review step that shows the user the `SKILL.md` before it becomes instructions for agents holding their tools. The header comment of `skills.ts` still says "Nothing here installs anything" (`skills.ts:19-21`).
33. **Uninstall is a permanent recursive delete**, unlike file deletion elsewhere in the app, which uses the OS trash.
34. **Front matter is parsed with regexes**; quoted multi-line or folded scalars and other YAML forms are misread.

Updates

35. **The update check cannot update.** It reports a tag and opens a web page; the person rebuilds from source. A rebuild that ships signed binaries should use a real updater with signature verification, and keep the notice as a fallback.
36. **`isNewer` ignores pre-release suffixes**, and that fact is worked around in `shouldShowReleaseDrop` instead of being fixed; `rank` treats `just-updated` and `error` as equal, so ordering between them depends on arrival.
37. **Status is pushed to the primary window only**; other windows must pull `update:current`.
38. **Release pages are remote HTML rendered in the app.** The sandbox and CSP are sound, but the effective policy depends on two files staying in agreement, the regex sanitiser is acknowledged as not a sanitiser, and the 262 KB body cap bounds what a drop can contain. Unauthenticated GitHub API calls can be rate-limited on shared IPs, in which case the page is silently skipped and never retried (the stamp is already written).
39. **`docs/release-drops.md` is out of date**: it says the iframe uses `sandbox=""`, that links cannot work, and mentions a "restart to update" button and electron-updater; the code uses `sandbox="allow-popups"`, supports `target="_blank"` links, and never installs anything.
40. **The simulated release notes and the default drop HTML (about 250 lines of markup) live in production source files**; they belong in dev fixtures.

Unverified items, collected: the exact `userData` folder name per OS; how Claude Code discovers `<agent dir>/.claude/skills`; whether preserved temp worktrees survive an app restart; the default for `agentIdleMinutes` semantics (the field carries no comment of its own).
