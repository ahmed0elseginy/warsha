# 11. Renderer application core: state, data flow and the terminal layer

Scope: `src/renderer/src/main.tsx`, `App.tsx`, `store/*`, `hooks/*`, `terminal/*`, the terminal-related components, the shared pure helpers they use, and the tests that pin their behaviour. Paths are relative to the repository root. Line numbers refer to the checkout this document was written from. Items that could not be confirmed from code are marked "unverified".

Related documents: `12-ui-screens-and-flows.md` (screens), `13-office-scene-and-design-system.md` (Pixi floor), `10-realtime-voice.md` (voice), `03-ipc-api.md` (the `window.cth` bridge), `05-agent-runtime-and-engines.md` (what main does with a PTY).

Section map:

1. Boot sequence and top-level layout
2. The zustand store
3. Agent status state machine
4. Hooks
5. `useHive` in detail
6. Terminal layer
7. Message queue composer and delivery
8. Error handling and boot chrome
9. Shared pure helpers
10. Focus mode and compact latch
11. Renderer logic that belongs in the main process
12. Constants and timeouts
13. Problems and rebuild notes

---

## 1. Boot sequence and top-level layout

### 1.1 `main.tsx` (module side effects, in order)

All of this runs at import time, before React renders (`src/renderer/src/main.tsx`):

1. Imports `./design/global.css`, `./i18n`, and `./design/season` (which stamps `data-cth-season` on `<html>` before first paint) (`main.tsx:12-16`).
2. Creates a `<link rel="icon">` pointing at the brand logo and appends it to `<head>` (`main.tsx:20-24`).
3. Replaces the `.mk` element inside the static `#cth-splash` loader (from `index.html`) with an `<img>` of the logo, 56 px high (`main.tsx:26-33`).
4. `holdBootSplash()` moves the splash out of `#root` so React's first render does not replace it (`main.tsx:35-37`; see section 8).
5. Throws `Error('No root element')` if `#root` is missing (`main.tsx:39-40`).
6. `crashReloadAtBoot()` runs before anything marks the page, to detect whether the previous page ended in a crash that main reloaded (`main.tsx:42-43`).
7. `startWindowControls()` (off macOS the app draws its own top row) (`main.tsx:51-52`).
8. Three independent React roots are created:
   - `#root`: `<StrictMode><WindowDragStrip /><RootBoundary><App /></RootBoundary></StrictMode>`. `RootBoundary` is `<ErrorBoundary recover="reload" button={pixelAction}>` (`main.tsx:47-62`). `StrictMode` means every effect in the tree runs twice in development; much of the hook code is written to tolerate that (cancel flags, idempotent module-level latches).
   - `#cth-recovery` (appended to `<body>`): `<RecoveryNotice /><IntegrityBanner />`, deliberately outside the app tree so they sit above the picker and the app and survive an app-tree error (`main.tsx:64-69`).
   - `#cth-season` (appended to `<body>`): `<HalloweenLayer />` (`main.tsx:71-75`).

### 1.2 `App` state and effects

`App` (`src/renderer/src/App.tsx:140`) holds the following local React state (not in the store):

| State | Type | Initial | Meaning | Line |
|---|---|---|---|---|
| `config` | `HarnessConfig \| null` | `null` | Copy of main's config; `null` until `window.cth.getConfig()` resolves | 176 |
| `hiveOpened` | `boolean` | `true` if localStorage `cth.skipHivePickerOnce` is set (the key is removed on read), else `false` | Whether the user passed the launch-time hive picker this session | 181-189 |
| `settingsOpen` | `boolean` | `false` | Settings modal | 191 |
| `settingsSection` | `SettingsSection \| undefined` | `undefined` | Tab Settings opens on (deep link) | 194 |
| `quitWarn` | `{ ptyCount: number } \| null` | `null` | Quit dialog payload from main | 195 |
| `vpWidth` | `number` | `window.innerWidth` | For splitter clamping | 196 |
| `newFloorOpen` | `boolean` | `false` | New Floor picker | 278 |

Store fields read by `App`: `selectedAgent` (selector), `agents`, `addAgentOpen`, `setAddAgentOpen`, `clearPendingHires`, `enqueuePendingHires`, `godStatus`, `fullscreenAgentId`, `sidebarWidth`, `setSidebarWidth`, `ideOpen` (`App.tsx:147-174, 284`).

Hooks called unconditionally at the top: `useGodNameSync()` (i18n `{{godName}}`), `useDirectionSync()` (document `dir`), `useArabicTerminalSync()` (open terminals follow a language switch), `useResolvedGodName()`, `useAppTheme()` (`App.tsx:142-156`).

Effects, in source order:

| # | Trigger | What it does | Lines |
|---|---|---|---|
| 1 | `hiveOpened` | `markHiveOpen(hiveOpened)` (crashReload bookkeeping) | 190 |
| 2 | mount | Listens for window `CustomEvent` `cth:open-settings` (`detail.section`) and `INTEGRATIONS_EVENT`; both open Settings. The title-bar button dispatches the same event, so there is one way into Settings | 204-221 |
| 3 | mount | `window.cth.getConfig()` then: `setConfig(c)`; if `shouldAutoOpenHive(c)` (`@shared/hivePicker`; `openLastHiveOnLaunch` with a `harnessHome`) `setHiveOpened(true)` in the same batch so the picker never flashes (issue #595, headless hosts); mirror `c.avatars` into the store (`setAvatars`); mirror `c.webhookTriggers` (`setWebhookTriggers`). In parallel `window.cth.realtimeHasOpenAiKey()` then `setHasOpenAiKey(has)` (boolean only; the key stays in main) | 224-254 |
| 4 | mount | `window.cth.onConfigChanged(c => { setConfig(c); setAvatars(c.avatars ?? []) })` | 258-263 |
| 5 | `config.seasonalTheme` | `setSeason(normalizeSeason(...))` | 268-271 |
| 6 | mount | `window.cth.onCloseRequested(info => setQuitWarn(info))` | 274 |
| 7 | mount | `window.cth.onFloorPickerOpen(() => setNewFloorOpen(true))` (File menu, Cmd/Ctrl+Shift+N) | 279 |
| 8 | mount | Hire import: `window.cth.onHireImport?.(m => { enqueuePendingHires([m]); setAddAgentOpen(true) })`, plus a pull of `window.cth.drainPendingHires?.()` for deep links that arrived before the subscription existed. Never spawns by itself | 289-303 |
| 9 | mount | `window.cth.onHireError?.` logs to console only | 304-306 |
| 10 | `config.onboardingComplete`, `hiveOpened` | `window.cth.reportFloorState(hiveOpened ? 'open' : 'awaiting-hive-selection')` so main's `fleet.json`/`log.jsonl` do not show a parked picker as a healthy idle floor (#595) | 311-314 |
| 11 | every render | `useHive(hiveOpened ? config : null)`. Passing `null` makes the hook a no-op, so Michael does not boot against the current home while the picker is up | 320 |
| 12 | `agents` | Pre-warm: `acquireTerminal(a.ptyId)` for every agent with a `ptyId`, so output is buffered from spawn and switching agents re-attaches an already-rendered terminal | 325-327 |
| 13 | mount | `window.cth.onTerminalProbe?.(answerTerminalProbe)`: main asks the renderer for the terminal's screen and whether a person's draft holds it, before it auto-submits a message (0.5.5 "Autosend") | 331 |
| 14 | `config.onboardingComplete` | Mock demo loop: `startMockLoop()` only when `import.meta.env.DEV && VITE_CTH_DEMO === '1'`, or no agent has a `ptyId`; re-evaluated on every store change via `useStore.subscribe`; stopped on cleanup | 338-349 |
| 15 | `config.onboardingComplete` | Reconcile: `Promise.all([window.cth.listPtys(), window.cth.hiveEndedAgents?.() ?? []])` then `reconcileWithLivePtys(liveIds, endedAgents)` and `markReconciled()`. On failure the roster stays as restored and `markReconciled()` is still called so the boot gate does not wait forever | 354-370 |
| 16 | `config.onboardingComplete`, `agents` | `restoreFocusMode()` re-applied on every roster change. It cannot be a one-shot: at launch every restored agent carries the previous session's PTY id, reconcile prunes them and drops focus mode to `null` before Michael respawns | 381-384 |
| 17 | mount | `window.resize` listener updates `vpWidth` | 387-391 |
| 18 | every commit (no deps) | `releaseIfDoor()`: when neither the blank hold nor the shell is on screen, a "door" (onboarding, hive picker) is drawn and the splash is released | 395 |

`toggleFocusMode()` (`App.tsx:122-129`): if `fullscreenAgentId` is set, clear it; otherwise pick the selected agent if it has a `ptyId`, else the god agent with a `ptyId`, else any agent with a `ptyId`, and `setFullscreen(target.id)`.

`flipTheme()` (`App.tsx:157-171`): `toggleAppTheme()`, then `notifyThemeChangeAll('dark' | 'light')` to tell every pooled terminal whose program enabled DEC mode 2031 (workaround: OpenCode kept old panel colours until restart), then `window.cth.updateConfig({ terminalTheme: next })` so later spawns get a matching `theme` in their per-session Claude settings.

### 1.3 Render gates

`App` returns one of four trees, checked in this order (`App.tsx:397-411`):

1. `config === null` → `<BootHold />`: a blank `100vw x 100vh` div in `--cth-cream-100`; its layout effect calls `holdForRecords` so the static splash stays over it (`App.tsx:115-118`).
2. `!config.onboardingComplete` → `<OnboardingWizard onComplete={(next) => { setConfig(next); setHiveOpened(true); }} />`.
3. `!hiveOpened` → `<HivePicker config={config} onOpenCurrent={() => setHiveOpened(true)} />`. Skipped right after onboarding, right after a hive switch (the `cth.skipHivePickerOnce` flag), and when `openLastHiveOnLaunch` is set.
4. Otherwise the shell.

A hive switch is a full app relaunch (`changeHome` in main), not an in-place state change; the one-shot localStorage flag is the only thing carried across.

### 1.4 The shell tree

Root: a column flex container, `100vw x 100vh`, `overflow: hidden` (`App.tsx:414-418`). Children in order:

| Region | Component | Condition | Notes | Lines |
|---|---|---|---|---|
| (no DOM) | `BootClock` | always | Effect calls `markBootShellMounted()` once; starts the boot gate clock only when the shell is up, so onboarding and the picker do not spend the restore budget | 109-112, 420 |
| overlay | `BootSplashGate` | always | Keeps the start loader until first data is in | 422 |
| overlay, `position: fixed; inset: 0; z-index: 800` | `BootOverlay` | until `useBootGate(...).settled` | "CLOCKING IN" dialog over a `blur(6px)` backdrop. Shows `Restoring your agents… ({{count}} left)` with `gate.remaining`, and a "Continue without waiting" button (`skipBootWait`) when `gate.skippable`. `reconnecting` is the count of agents whose `action === 'reconnecting…'` | 60-104, 424 |
| title bar, 36 px | inline `div` with `ref={windowBarRef}` | always | `WindowMenuButton`; brand logo (only when `!OWN_FRAME`); `UpdateBadge`; text `auto mode on/off` from `config.autoMode`; `LimitsChip`; theme button (`flipTheme`); settings button (dispatches `cth:open-settings`); focus-mode button (`toggleFocusMode`). `paddingLeft: 96` leaves room for macOS traffic lights | 425-496 |
| (defs) | `GlyphSprite` | always | SVG symbol sprite injected into the document, because cross-file `<use>` does not resolve from `file://` | 498-501 |
| main row, `flex: 1`, padding 16 | floor column | always | `Suspense` → lazy `OfficeFloor` (the only owner of the Pixi/WebGL context; fallback is a cream div); `MemoryPanel`; `MichaelBooting` when `agentCount === 0 && godStatus === 'booting'`; an "EMPTY FLOOR" dialog with an "add agent" button when `agentCount === 0 && godStatus !== 'booting'` | 506-540 |
| main row | `SidebarSplitter` | always | `width={sidebarWidth}`, `onChange={setSidebarWidth}`, `viewportWidth={vpWidth}` | 542-546 |
| main row, fixed `sidebarWidth` | detail column | always | Selected agent: `CommandCenterPanel` if `agent.isGod`, else `AgentDetailPanel`. No selection and `godStatus === 'booting'`: "WAKING THE FLOOR" panel naming `useResolvedGodName()`. Otherwise "NO AGENT SELECTED" with an "add agent" button | 548-591 |
| bottom | `AgentStrip config={config}` | always | | 594 |
| modal | `AddAgentModal` | `addAgentOpen` (store) | `onClose` also calls `clearPendingHires()`; receives `onConfigChange={setConfig}` | 596-602 |
| modal | `SettingsModal` | `settingsOpen` (local) | `initialSection={settingsSection}` | 604-610 |
| modal | `QuitWarningModal` | `quitWarn` | Cancel → `window.cth.cancelClose()`; confirm → `await window.cth.confirmClose()` | 613-622 |
| overlay | `FullscreenTerminal config={config}` | `fullscreenAgentId` (store) | Focus mode | 624 |
| (no DOM) | `IdeShortcut` | always | | 625 |
| overlay | `IdePanel` | `ideOpen` (store) | | 626 |
| overlay | `TaskDetailOverlay` | always mounted; shows on store state | | 627 |
| overlay | `AppOverlaySlot` | always | `transients` in order: `ToastHost`, `CompletionToast`, `DegradedToast`, `UpdateToast` (closest to the corner first) | 637-644 |
| modal | `NewFloorPicker` | `newFloorOpen` | | 647 |

Observations that matter for a rebuild:

- `config` lives in `App` state, not the store, and is passed down as a prop (`AgentStrip`, `AddAgentModal`, `SettingsModal`, `FullscreenTerminal`, `NewFloorPicker`, `HivePicker`). Two config fields are additionally mirrored into the store (`avatars`, `webhookTriggers`) and one more is fetched separately (`hasOpenAiKey`). There are therefore three partial copies of config in the renderer.
- Modals are plain conditional siblings with no modal manager; z-order is whatever each component sets. Only toasts go through a slot (`AppOverlaySlot`).
- The title-bar strings `auto mode on/off`, the tooltips and the empty-state texts in `App.tsx` are hard-coded English, not routed through i18n (`App.tsx:458, 469, 480, 490, 528, 564-567, 579-582`), while `BootOverlay` uses `t()`.
- The sidebar always renders something, including during boot, and the floor always mounts once the shell is up. Fullscreen terminal is an overlay on top of the still-mounted shell, not a route.

---

## 2. The zustand store

There is one zustand store, `useStore` (`src/renderer/src/store/store.ts:876`), created with plain `create<State>()` and no middleware (no `persist`, no `immer`, no `subscribeWithSelector`, no devtools). Persistence is hand-written inside each action. In addition to the store there are five module-level state holders that behave like small stores of their own (section 2.9). The file is 1435 lines; `State` mixes roster data, UI state, per-agent queues, draft text, IDE state and config mirrors in one flat object.

### 2.1 Types

```ts
// store.ts:28-33
type ToolKind = 'Read'|'Edit'|'Write'|'Bash'|'WebFetch'|'WebSearch'|'Grep'|'Glob'|'TodoWrite'|'MCP';
type StationKind = 'shelf'|'terminal'|'web'|'board'|'mailbox'|'mcp'|'desk';

// components/PixelBadge.tsx:4-13
type StatusKind = 'idle'|'thinking'|'working'|'waiting'|'blocked'|'success'|'ghost'
                | 'compacting'|'looping'|'typing'|'sleeping';

// store.ts:35-45
interface BlockReason {
  summary: string; detail: string; command?: string;
  actions: Array<{ label: string; kind: 'approve'|'deny'|'neutral'; send?: string }>;
}

// store.ts:230, 236
type SidebarTab = 'terminal'|'history'|'messages'|'traces'|'git';   // 'files' retired in v0.3.4; a persisted 'files' falls back to 'terminal'
type GodStatus  = 'booting'|'ready'|'failed';
```

`StatusKind` is defined in a UI component (`PixelBadge.tsx`) and imported by the store (`store.ts:7`), which is a dependency in the wrong direction. `'typing'` is never stored on an agent; it is derived at render from "the user has unsubmitted text on that agent's prompt" (`PixelBadge.tsx:9-13`). `'success'` and `'ghost'` are legacy values from the mock era (unverified whether any live path sets them; the mock loop does not).

### 2.2 The agent record (`Agent`, `store.ts:47-126`)

| Field | Type | Persisted | Meaning |
|---|---|---|---|
| `id` | `string` | yes | Stable agent id; all hive paths derive from it. Never changes on rename |
| `name` | `string` | yes | Display name (renameable via `renameAgent`) |
| `character` | `OfficeCharacterName` | yes | Which office character draws this agent on the floor (`scene/office/castRoster`), or `custom:<id>` |
| `accent` | `AccentColorName` | yes | Accent colour token name |
| `description` | `string` | yes | Persistent job one-liner; same string as the hive registry `role`. Live status never goes here |
| `project` | `string` | yes | Project label |
| `tmuxTarget` | `string` | yes | Legacy; only populated for seeded mock agents |
| `cwd` | `string` | yes | Working directory |
| `goal` | `string?` | yes | Optional goal |
| `note` | `string?` | yes | User-authored private note (roster-card hover) |
| `status` | `StatusKind` | reset to `'idle'` on load | Live status (section 3) |
| `action` | `string` | reset on load to `'reconnecting…'` (or `'never started here'` when `neverStarted`) | Short action text. Also used as a marker: the boot overlay counts agents whose `action === 'reconnecting…'` |
| `progress` | `number` | reset to 0 | Progress counter (0-8 in mock; see `usePtyParser`) |
| `currentStation` | `StationKind?` | reset to `'desk'` | Where the avatar stands |
| `carrying` | `ToolKind?` | cleared | Tool the avatar carries |
| `recentAssistantText` | `string?` | no | Latest assistant message, shown by the typewriter |
| `recentTextTs` | `number?` | no (set to `Date.now()` on load) | Timestamp so an identical string re-streams |
| `blockReason` | `BlockReason?` | no | Set when `status === 'blocked'` |
| `ptyId` | `string?` | yes | Present iff the agent has a real PTY in main. A persisted `ptyId` is the previous session's until reconcile runs |
| `terminalGeneration` | `number?` | yes | Bumped by Restart & Continue to remount the xterm without changing PTY/session identity |
| `command` | `string?` | yes | Command line run in the PTY |
| `provider` | `AgentProvider?` | yes | CLI preset; defaults to `'claude'` when unset |
| `model` | `string?` | yes | Model id (e.g. `claude-sonnet-4-6[1m]`); drives `--model` on respawn |
| `lastPrompt` | `string?` | yes (but in the volatile set, so a change alone does not trigger a write) | Last prompt the user submitted; shown as a card on the floor |
| `exit` | `AgentExit?` | no | Set when the process ended on its own; cleared by restart or any hook event |
| `isGod` | `boolean?` | yes | The orchestrator |
| `isAssistant` | `boolean?` | yes | Michael's prep assistant; send-only, excluded from broadcast fan-out and from the restorable-dead sweep |
| `onHold` | `boolean?` | yes | Mirror of `RegistryAgent.onHold` (main owns it) |
| `worktreePath` | `string?` | yes | Dedicated git worktree when isolation is on |
| `contextTokens` | `number?` | no (kept for restorable entries) | Live context size from transcript polling |
| `contextLimit` | `number?` | no (kept for restorable entries) | Assumed context window |
| `archived` | `boolean?` | yes | True once the terminal was closed |
| `seedPrompt` | `string?` | no | Hive protocol to type into the TUI as first turn for `seedDelivery: 'type-into-tui'` providers (Crush); `useHive` types it once after boot grace, then clears it |
| `neverStarted` | `true?` | yes | Brought by an old sync and never run on this machine |
| `sleeping` | `boolean?` | yes | Agent's process is parked (idle-sleep feature) |
| `waking` | `boolean?` | yes | A wake was requested; set optimistically by `enqueueMessage` |

`PersistedAgent = Omit<Agent, 'recentAssistantText'|'recentTextTs'|'blockReason'|'contextTokens'|'contextLimit'|'seedPrompt'|'exit'>` (`store.ts:482`). `VOLATILE_AGENT_FIELDS` (`store.ts:590-594`) is the set whose change does not trigger a persist: `status, action, progress, currentStation, carrying, recentAssistantText, recentTextTs, blockReason, contextTokens, contextLimit, lastPrompt, exit`. It is deliberately a deny-list so that a new durable field persists by default.

Note that `status`, `action`, `progress`, `currentStation` and `carrying` are not stripped by `slimAgents` (`store.ts:568-573`), so whatever value they had at the last durable write is written to disk and then overwritten on load.

### 2.3 `QueuedMessage` and `QueuedStuck` (`store.ts:137-225`)

```ts
interface QueuedMessage {
  id: string;                 // `q-${Date.now()}-${seq}` (store.ts:862-865)
  text: string;               // what the UI shows
  ts: number;                 // enqueue time, epoch ms
  slack?: { channel: string; thread_ts: string };
  person?: boolean;           // a person's words (own send or Slack)
  instruction?: string;       // typed into the PTY instead of `text` when set
  manual?: boolean;           // "send now" while floor delivery is paused; bypasses only the pause gate
  now?: boolean;              // "send now" mid-turn when the CLI accepts input mid-turn
  precondition?: 'inbox-nonempty'; // re-checked at delivery; message is DROPPED if false
  editing?: boolean;          // transient; never persisted
  compactUsed?: number;       // token count when a /compact was enqueued; latch written at delivery
  switchClear?: boolean;      // the /clear queued behind a hand-off; persisted
  stuck?: QueuedStuck;        // transient; never persisted
  behind?: boolean;           // transient; waits behind an earlier send still in the input box
  draft?: boolean;            // transient; the person's hand-typed terminal text holds the queue
  typing?: boolean;           // transient; main has begun typing it (pty:began)
}
interface QueuedStuck {
  agentId: string; typedAt: number; tail: string; presses: number;
  pressNow?: boolean; boxGone?: boolean; moved?: boolean;
}
```

`persistQueues` strips only `editing` and `stuck` (`store.ts:718`). `behind`, `draft` and `typing` are documented as transient but are not stripped; they reach disk if a persisting action runs while they are set (for example `removeQueuedMessage` on another row of the same queue). This is a latent bug: after a reload a row can come back marked `typing` or `behind` with nothing to clear it (unverified whether the drain re-normalises them; see section 7).

### 2.4 State fields

| Field | Type | Initial | Persisted where | Meaning | Line |
|---|---|---|---|---|---|
| `agents` | `Agent[]` | `loadPersistedAgents()` | `cth.agents` + `roster.json` | Active roster. Order is the display order (drag-reorder) | 239, 877 |
| `archivedAgents` | `Agent[]` | `loadPersistedArchived()` | `cth.archivedAgents` + file | Closed agents, kept for the Archived view | 243 |
| `restorableAgents` | `Agent[]` | `loadPersistedRestorable()` | `cth.restorableAgents` + file | Workers whose terminal died with the app; full spawn recipe kept for same-id respawn. God and assistant excluded | 249 |
| `selectedId` | `string \| null` | persisted id if present in `agents`, else first agent | `cth.selectedId` + file | Sidebar selection | 250 |
| `feeds` | `Record<string, string[]>` | `{}` | no | Per-agent text feed lines (mock loop and legacy). Unbounded append (`pushFeed`, `store.ts:969-970`) | 251 |
| `addAgentOpen` | `boolean` | `false` | no | Add Agent modal | 252 |
| `fullscreenAgentId` | `string \| null` | `focusOnLoad(prefersFocusMode, selectedId)` | no (derived from pref) | Focus mode target | 253, 886 |
| `prefersFocusMode` | `boolean` | `localStorage['cth.prefersFocusMode'] === '1'` | `cth.prefersFocusMode` (`'1'`/`'0'`) | Whether the app opens in focus mode | 257 |
| `ideInitialFile` | `string \| null` | `null` | no | Path queued for the IDE to open; consumed by `IdePanel` | 261 |
| `ideInitialLocation` | `{line, column} \| null` | `null` | no | | 262 |
| `ideOpen` | `boolean` | `false` | no | IDE panel | 266 |
| `ideAgentId` | `string \| null` | `null` | no | Which agent the IDE was opened for (fix: fullscreen does not select, so inferring from `selectedId` opened the wrong workspace) | 277 |
| `ideProjectRoot` | `string \| null` | `null` | no | Project root when opened on a project with no agent | 280 |
| `ideOpenNonce` | `number` | `0` | no | Bumped on every open so an already-mounted `IdePanel` reacts | 457 |
| `sidebarWidth` | `number` | persisted if `320 <= n <= 1200`, else `420` | `cth.sidebarWidth` | | 281, 807-814 |
| `sidebarTab` | `SidebarTab` | persisted if valid, else `'terminal'` | `cth.sidebarTab` | | 282, 815-821 |
| `godStatus` | `GodStatus` | `'booting'` | no | Michael's bootstrap lifecycle | 283 |
| `messageQueues` | `Record<string, QueuedMessage[]>` | `loadPersistedQueues()` | `cth.messageQueues` + file | Per-agent outgoing queue | 287 |
| `sentLog` | `Record<string, SentEntry[]>` | `loadPersistedSentLog(initialQueues)` | `cth.sentLog` only (not the roster file) | What the person sent and where it got to; cap 200 per agent | 298 |
| `toolCounts` | `Record<string, number>` | `{}` | no | Tool calls this session per agent | 301 |
| `ccTabRequest` | `{tab, seq} \| null` | `null` | no | One-shot request to open a Command Center tab; cleared by `select` | 338 |
| `taskDetailId` | `string \| null` | `null` | no | Task detail overlay | 342 |
| `dispatchSeedRequest` | `{text, seq} \| null` | `null` | no | One-shot prefill of the dispatch box | 347 |
| `answerDrafts` | `Record<taskId, {key, text}>` | `{}` | no | Unsent ASK ME answer text, keyed to the question it was written on | 353 |
| `answerPicks` | `Record<taskId, {q, picked: number[]}>` | `{}` | no | Unsent option picks | 357 |
| `drafts` | `Record<agentId, string>` | `{}` | no | Unsent composer text per agent | 361 |
| `hasOpenAiKey` | `boolean` | `false` | no | Mirror of BYOK key presence | 367 |
| `avatars` | `CustomAvatar[]` | `[]` | no (mirror of config) | The setter also calls `setCustomAvatars(list)` in `scene/office/avatarRegistry` so the painter can resolve `custom:<id>` without importing the store | 373, 1121 |
| `webhookTriggers` | `WebhookTrigger[]` | `[]` | no (mirror of config) | Holds per-endpoint secrets in renderer memory | 384 |
| `hireQueue` | `HireReviewQueue` | `EMPTY_HIRE_QUEUE` | no | Validated hire manifests awaiting one-at-a-time review | 428 |

### 2.5 Actions

Roster:

- `select(id)` (`store.ts:905`): sets `selectedId`, clears `ccTabRequest`, calls `persistAgents` (rewrites the whole `cth.agents` key and schedules a roster file write on every selection change).
- `updateAgent(id, patch)` (`906-917`): maps over `agents`, replacing only the matching object (untouched agents keep their object identity, which `useAgent` and `agentSliceHook` rely on). Persists only if the patch touches a non-volatile field. This is also the PTY parser's per-chunk write, so it produces a new `agents` array on every chunk and every `useStore(s => s.agents)` subscriber re-renders.
- `syncDescriptionsFromRoles(roles)` (`918-940`): applies `preferredAgentRole(a.description, roles[a.id], !!a.isGod)` across all three lists; no-op if nothing changed.
- `renameAgent(id, name)` (`941-962`): async; calls `window.cth.hiveRenameAgent(id, name)` first, then renames across all three lists using the name main returned. Returns `{ ok, error? }`. The only action that awaits IPC.
- `setAgentNote(id, note)` (`963-968`).
- `pushFeed(id, line)` (`969-970`).
- `addAgent(agent, opts?: { keepSelection?: boolean })` (`971-1008`): idempotent by id (a main-initiated `hive:agentSpawned` broadcast and a renderer-initiated hire can both call it; first writer wins). God is inserted at the head, everyone else at the tail (fix for a race between Michael's async boot and `useRestoreTeam`, which put the boss card fourth and then persisted that order). Removes the id from `archivedAgents` and `restorableAgents`. Selects the new agent unless `keepSelection`.
- `removeAgent(id, opts?: { keepQueue?: boolean })` (`1009-1024`): drops the row and its feed; drops the queue unless `keepQueue` (the god boot removes a stale restored row then re-adds the same id; without `keepQueue` messages parked for Michael before quitting were lost, reproduced 9 Sep 2026). Re-homes `selectedId` to `agents[0]` and `fullscreenAgentId` via `refocusAfterRemoval`.
- `archiveAgent(id)` (`1025-1056`): moves to `archivedAgents` with `archived: true, ptyId: undefined, status: 'idle', action: 'archived'`; also removes from `restorableAgents`; drops feed and queue.
- `removeArchivedAgent(id)` (`1057-1063`): renderer entry only; the hive registry keeps its record.
- `retireRestorable(ids)` (`1064-1081`): moves restorable entries the hive registry left archived into `archivedAgents`; list maths in `hooks/restoreGate.ts`.
- `removeRestorableAgent(id)` (`1082-1088`).
- `reorderAgents(fromId, toId)` (`1089-1102`): splice move; persisted.
- `reconcileWithLivePtys(livePtyIds, ended?)` (`1325-1365`): see section 3.4.

Queue and sent log (rules in section 7):

- `enqueueMessage(agentId, text, meta?)` (`1124-1187`). `meta: { slack?, instruction?, precondition?, compactUsed?, switchClear?, fromHuman?, person?, front? }`. Trims; ignores empty. Refuses a second pending compaction command (`isCompactionCommand`) and a second pending inbox nudge (`isInboxNudge`) for the same agent; the invariant lives here because there are several call sites. `front` inserts at index 0, or index 1 if the head is `editing` or `stuck`. Side effects inside the `set` callback: `persistQueues`, sets `waking: true` on a sleeping recipient, fires `window.cth.wakeAgent(agentId)` (fire and forget), and for a person's send writes a `SentEntry { id, text, ts, status: 'queued' }`, persists the sent log and calls `window.cth.historyAdd({ agentId, cwd, text })`.
- `noteHumanSend(agentId, entry)`, `settleHumanSend(agentId, id, status, leftAt?)` (`1188-1203`).
- `removeQueuedMessage`, `withdrawQueuedMessage` (settles `'dropped'`, removes, calls `window.cth.withdrawPtySubmit(id)`), `updateQueuedMessage` (rebuilds the row keeping only `id, text, ts, slack, manual`), `setQueuedMessageBehind`, `setQueuedMessageTyping`, `setQueueDraft`, `setQueuedMessageStuck`, `setQueuedMessageEditing` (none of the last five persist), `releaseQueuedMessage(agentId, messageId, now?)` (marks `manual`, moves to front), `clearQueue(agentId)` (tells main every id was withdrawn) (`1204-1324`).

UI:

- `bumpToolCount`, `setGodStatus`, `requestCommandCenterTab`, `openTaskDetail`, `closeTaskDetail`, `requestDispatchSeed`, `setAnswerDraft`, `setAnswerPicks`, `setDraft`, `setHasOpenAiKey`, `setAvatars`, `setWebhookTriggers`, `setAddAgentOpen`, `enqueuePendingHires`, `finishPendingHire`, `clearPendingHires`.
- `setFullscreen(id)` (`1377-1384`): the explicit toggle; writes `cth.prefersFocusMode` and sets `prefersFocusMode: !!id`.
- `refocusFullscreen(id)` (`1385`): moves focus mode without touching the preference (for re-homing).
- `restoreFocusMode()` (`1386-1390`).
- `openFileInIde(absPath, location?, root?)` (`1391-1401`): resolves the owning agent with `ownerOfPath(agents, absPath)`; if none and the file is inside `root`, opens as a project. The one way to show a file since v0.4.5.
- `setIdeOpen(open, agentId?)`, `openProjectInIde(root)`, `setIdeInitialFile(path)` (`1405-1413`).
- `setSidebarWidth(px)`: clamps to `[320, 1200]`, rounds, persists. `setSidebarTab(tab)` persists (`1414-1422`).

### 2.6 Selectors and derived helpers

- `selectedAgent(s)` (`store.ts:1425-1427`): `agents.find(a => a.id === s.selectedId)`.
- `triggerHistoryVisible(s)` (`1432-1434`): `webhookTriggers.length > 0`.
- `useAgent(id)` (`store/useAgent.ts:31-33`): one agent by id via `agentIn(agents, id)`, which caches a `Map<id, Agent>` per roster array in a `WeakMap` so N rows do N map reads instead of N scans per store write.
- `agentSliceHook(fields)` (`store/agentSlices.ts:22-47`): factory returning a hook that selects `Pick<Agent, K | 'id'>[]` with `useShallow`. Slices are cached per agent object and reused when the listed fields are unchanged, so a list surface does not re-render for per-chunk writes to fields it does not draw.

These two exist because most components subscribe to the whole `agents` array, which changes identity on every PTY chunk (0.5.3 "F25 groundwork").

### 2.7 Persistence

localStorage keys written by the store (`store.ts:467-477`):

| Key | Content |
|---|---|
| `cth.agents` | `PersistedAgent[]` |
| `cth.archivedAgents` | `PersistedAgent[]` |
| `cth.restorableAgents` | `PersistedAgent[]` (keeps `contextTokens`/`contextLimit`) |
| `cth.selectedId` | id or `''` |
| `cth.messageQueues` | `Record<agentId, QueuedMessage[]>`, non-empty queues only |
| `cth.sentLog` | `Record<agentId, SentEntry[]>`, last 200 per agent |
| `cth.rosterHome` | The hive home this origin's roster keys were last written for |
| `cth.prefersFocusMode` | `'1'` / `'0'` |
| `cth.sidebarWidth` | integer px |
| `cth.sidebarTab` | `SidebarTab` |

Other localStorage keys in scope but owned elsewhere: `cth.skipHivePickerOnce` (`App.tsx:183`), `cth.arabicTerminal` (terminal section), the terminal font-size key (section 6); the crash-reload keys are in sessionStorage (section 8).

The roster file mirror (`store.ts:484-566`):

- Reason: localStorage is partitioned by origin. `npm run dev` serves from `http://localhost:5173`, a packaged build from `file://`, so each saw a different roster while the hive on disk was shared. The roster is therefore also written to `<harnessHome>/roster.json` through main; main keeps previous versions under `roster-backups/`.
- Read: synchronously at module load via `window.cth.rosterReadSync()` and `window.cth.harnessHomeSync()` (sync IPC, because the store is built at import time) (`497-509`).
- Source choice, `chooseRosterSource({ fileRoster, currentHome, storedHome })` (`store/rosterSource.ts:47-60`): if the file has any agents/archived/restorable, use the file. Otherwise use localStorage only if it belongs to this hive: `storedHome === null || currentHome === null || storedHome === currentHome`. `storedHome === null` is the pre-stamp upgrade case and is adopted once. An empty file never wins over a populated localStorage. If neither applies the floor starts empty. This prevents one hive's team appearing in another hive.
- After choosing, `cth.rosterHome` is set to `currentHome` even if nothing loaded (`520-522`).
- Write: every `persist*` call updates a module-level `rosterMirror` (not read back from the store, because `persist*` runs inside `set()` where `getState()` is still the old state) and calls `scheduleRosterFlush()`, a 500 ms trailing debounce that calls `window.cth.rosterWrite({ version: 1, savedAt, agents, archived, restorable, queues, selectedId })` (`529-559`). `beforeunload` flushes immediately (`564-566`).
- First run with a file: if localStorage was the source and has any entries, a flush is scheduled to seed the file (`855-857`). An empty roster is never written at this point.
- `sentLog` is not in the file: it is "what one person saw on one machine"; cross-window visibility goes through `window.cth.historyAdd` (the command ledger) instead (`765-769`).

Load-time normalisation:

- Active agents: `progress: 0, status: 'idle', action: 'reconnecting…' | 'never started here', currentStation: 'desk', carrying: undefined, recentTextTs: Date.now()` (`622-640`).
- Archived: `archived: true, status: 'idle', ptyId: undefined` (`651-667`).
- Restorable: `status: 'idle'`, stations cleared (`684-698`).
- Queues: only arrays of entries with string `text` and `id` are kept (`726-745`).
- Sent log: a row read back as `'queued'` whose message is not in the restored queue is rewritten to `'failed'` (`778-795`).

All `persist*` functions swallow exceptions. A full localStorage quota fails silently; the file mirror still gets the write for the roster slices but not for the sent log.

### 2.8 Module-level side effects in `store.ts`

Importing the store module performs: two sync IPC calls, up to seven localStorage reads, one localStorage write, registration of a `beforeunload` listener, and possibly a scheduled file write. The store cannot be imported in a test without stubbing `window`.

### 2.9 Other state holders outside zustand

| Module | State | Subscription mechanism |
|---|---|---|
| `store/bootGate.ts` | `t0`, `reconciled`, `skipped`, `settledLatch`, `latestReconnecting`, `latestOnboarding` (module `let`s, `bootGate.ts:32-41`) | `useSyncExternalStore`; subscribes to the zustand store and to `subscribeRestore` from `useRestoreTeam` |
| `store/taskLedger.ts` | `ledger: HiveTask[] \| null`, `stamp`, `raw`, `wants: Map<token, ms>`, one shared timer, one in-flight read | `useSyncExternalStore` |
| `store/openQuestions.ts` | `openQuestions = new OpenQuestionTracker()` (`shared/openQuestion`) | `useSyncExternalStore` via `useQuestionOpen(agentId)` |
| `store/config.ts` | `CATALOG` (model catalogue, a module `let`) | none; window event `cth:model-catalog` |
| `store/mockEvents.ts` | `interval` | none |

`bootGate.ts`:

- `markReconciled()` (called by App after `reconcileWithLivePtys`, also notes splash fact `'roster'`), `markBootShellMounted()` (sets `t0`), `skipBootWait()`.
- `useBootGate({ reconnecting, onboardingComplete }): { settled, remaining, skippable }`. While not settled it runs `setInterval(emit, 250)` so the cap and the skip offer arrive without an event (`bootGate.ts:129-133`). The snapshot is a string key `"<remaining>|<skippable>"` or `'settled'`, so any change in the view re-renders (a bug fixed before 0.5.2: with only `settled` as the snapshot the count never updated).
- The decision is `bootSettled(i)` in `src/shared/bootGate.ts:66-78`: settled if not onboarded, or skipped, or `elapsedMs >= BOOT_WAIT_CAP_MS` (30 000); not settled while `!reconciled`, `reconnecting > 0`, `autoRestore === 'running'`, or `autoRestore === 'idle' && restorable > 0`. `bootRemaining = reconnecting + (autoRestore === 'done' ? 0 : max(0, restorable - landed))`. `bootSkippable` after `BOOT_SKIP_AFTER_MS` (3 000).
- The latch is one-way for the life of the window. `onboardingComplete === undefined` (no config yet) is held as "not decided" and never latches (fix: the first frame has no config, and treating it as `false` latched on frame one so the overlay never drew).
- `useBootSettled()` exposes the latch to other surfaces (the release-notes drop).

`taskLedger.ts`:

- `useTaskLedger(pollMs = 5000): { tasks, refresh }`. One timer for the whole renderer at the minimum interval any mounted caller asked for; one read in flight at a time; a tick that returns the same ledger keeps the same array reference.
- `refreshTaskLedger()` prefers `window.cth.hiveTasksSince(stamp)`; when main answers with the same stamp and no `tasks` key nothing is parsed. Fallback is `window.cth.hiveTasks()` with a `JSON.stringify` comparison against the last raw text.
- `tasksOf(tasks, assignee)` builds an assignee index once per ledger array. `ticketOf(tasks, assignee)` returns the agent's card by `TICKET_ORDER = { doing: 0, blocked: 1, todo: 2 }`, never a `done` one.
- `parseTasks` and the `HiveTask` type are imported from a component file (`components/TasksKanban`), another inverted dependency (`taskLedger.ts:26`).

`config.ts` (491 lines) is not a store. It contains:

- `HarnessConfig` (`config.ts:62-206`), a hand-maintained mirror of `src/main/config.ts`, plus `ScheduledMission`, `CircuitBreakerConfig`, `KnowledgeGraphConfig`. The full field list is in `09-config-fs-git-skills-updates.md`; the renderer copy is type-only and can drift from main.
- `ASSISTANT_MODEL = 'claude-sonnet-4-6[1m]'` (`config.ts:211`), duplicated from `src/main/assistant.ts` with a "keep in sync" comment.
- The model catalogue: `BAKED` from `@shared/modelCatalog.json`; `applyRemoteModelCatalog(remote)` merges per provider with `mergeCatalogModels`; `refreshModelCatalog(force)` calls `window.cth.modelCatalog(force)` and dispatches `cth:model-catalog`; it is fired once at module load (`config.ts:343`). `modelsForProvider(provider)`, `modelsForProviderAtVersion(provider, appVersion, providers?)` filter by `offeredAtVersion` using build-time `__APP_VERSION__`; an unknown provider falls back to the Claude list. `agentModels()`, `catalogProviders()`, `modelWord(provider, model)`.
- `modelProvidersForAgent(isGod)`: presets with `supportsModel`, and for god also `canReceiveInbox`. `onboardingEngineChoices()`: `{ eligible, workersOnly }`.
- `encodeProviderModel(provider, model)` → `` `${provider}:${encodeURIComponent(model ?? '')}` `` and `decodeProviderModel(value)` for native `<select>` values.
- `buildSpawnCommand(config, model?, provider?)` (`config.ts:462-491`): base command is `config.defaultCommand` for Claude when `configuredCommandServes('claude', defaultCommand)`, the preset's `defaultCommand` otherwise, or `config.defaultCommand` for `custom`; appends `<modelFlag> <model>` (model quoted if it contains whitespace, for agy labels such as `Gemini 3.1 Pro (High)`); appends the preset's `autoFlag` when `config.autoMode`. The renderer builds the command line that main will execute.

`mockEvents.ts`: a demo loop at `TICK_MS = 1800` that steps agents without a `ptyId` through idle → thinking → working with random samples (probabilities 0.4 / 0.5), pushes fake feed lines, and with probability 0.45 dispatches window event `cth:demo-handoff { from, to, act }`. In normal operation it effectively never runs because Michael always spawns (`App.tsx:333-349`). It is the origin of the `feeds`, `tmuxTarget`, `progress`, `currentStation` and `carrying` fields.

---

## 3. Agent status state machine (as the renderer sees it)

There is no state machine object. `agent.status` is a plain field written by `updateAgent` from seven independent sources, with no transition validation. The effective machine below is reconstructed from those writers. Two extra flags sit beside the status and are not part of it: `agent.exit` (process ended) and `agent.sleeping`/`agent.waking`.

### 3.1 States

| `status` | Meaning in practice | Set by |
|---|---|---|
| `idle` | At its prompt, or no process (check `exit`) | Stop hook, idle Notification, PostInvocation, quiescence sweep, PTY parser 4 s drift, exit, load, revive |
| `working` | A turn is in progress | PreToolUse, PostToolUse, UserPromptSubmit, PostCompact, PreInvocation, blocked Stop, delivery mark, breaker cleared, PTY parser |
| `thinking` | Mock loop only (walking to a station). No live path sets it (unverified beyond the files in scope) | `mockEvents.ts` |
| `waiting` | Non-god agent sitting at a permission prompt or open question | Notification needing a human, open question, PTY parser block hints |
| `blocked` | God agent needs the human ("needs you") | Same as `waiting` but for `isGod` |
| `compacting` | Between PreCompact and PostCompact | PreCompact hook |
| `looping` | Circuit breaker level `constrained` or `stopped`; pinned | `onBreakerState` |
| `sleeping` | Process parked by main's idle-sleep | Registry poll (2 s), auto-restore |
| `typing` | Derived at render only: the user has a draft on that agent's prompt | never stored |
| `success`, `ghost` | Legacy badge values | not set by any file in scope |

### 3.2 Inputs

1. **Hook events** from each agent's CLI shim, delivered by main on `window.cth.onHiveHookEvent` (`useHive.ts:636-740`). Authoritative for real agents. Event shape used: `{ agentId, event, tool?, message?, blocked?, promptTail? }`.
2. **Breaker state** on `window.cth.onBreakerState` (`useHive.ts:759-774`). Takes precedence over hooks.
3. **PTY silence** via `window.cth.listPtys()[].lastOutputAt` every 4 s (`useHive.ts:903-943`).
4. **PTY output parsing** in `usePtyParser` (`hooks/usePtyParser.ts`), only for a terminal that is currently mounted in `AgentDetailPanel`, `CommandCenterPanel` or `FullscreenTerminal`.
5. **Process exit / fresh start** on `onHiveAgentExited`, `onHiveAgentStartedFresh` (`useHive.ts:814-833`).
6. **Registry sleep flags** polled every 2 s (`useHive.ts:475-492`).
7. **The renderer's own actions**: delivery mark after a successful queue submit (`statusAfterDelivery`, `queueDelivery.ts:85-98`), spawn/restore/reopen/revive, reconcile at boot.

### 3.3 Hook-event transitions (`useHive.ts:636-740`)

Evaluated as one `if / else if` chain, in this order. "Unless pinned" means skipped when `breakerLevel[agentId]` is `constrained` or `stopped`. Before the chain: `exit` is cleared if set, and `openQuestions.note(agentId, event, tool)` is called (outside the breaker guard, because the drain asks the tracker directly).

| # | Condition | New state | Other effects |
|---|---|---|---|
| 1 | `openQuestions.note(...) === 'open'` | `blocked` (god) or `waiting` (others), `action: 'asking a question'`, unless pinned | Not `working`, because the quiescence sweep would turn a silent menu into `idle`, which lets the drain type into the menu |
| 2 | `PreCompact` | `compacting`, `action: 'compacting context'`, unless pinned | |
| 3 | `PostCompact` | `working`, `action: 'resumed'`, unless pinned | `compactTypedAt` cleared (also on `SessionStart`) |
| 4 | `PreToolUse` with `tool` | `working`, `currentStation`/`carrying` from `stationForTool`, `action: 'using <tool>'`, unless pinned | `bumpToolCount` always |
| 5 | `PostToolUse` or `UserPromptSubmit` | `working`, unless pinned | On `UserPromptSubmit` with `promptTail`: release stuck heads, prove late sends, or remember the prompt; release a boxed hand-off |
| 6 | `PreInvocation` (Antigravity) | `working`, `action: 'thinking'`, unless pinned | |
| 7 | `PostInvocation` (Antigravity per-turn boundary; its Stop fires only on process exit) | `idle`, unless pinned | `compactAtTurnEnd` |
| 8 | `Stop` or `SubagentStop` with `e.blocked` (the hook re-engaged the agent to read its inbox) | `working`, `action: 'reading inbox'`, unless pinned | |
| 9 | `Stop` or `SubagentStop`, not blocked | `idle`, `action: 'idle'` (always; this also clears the pin by setting `breakerLevel = 'healthy'`) | On `Stop` only: `compactAtTurnEnd`, and `queueCodexSizeClear` if due |
| 10 | `Notification`, not pinned | Message lowercased. `idleWaiting` = empty, or contains `waiting for your input`, `is idle`, `waiting for input`. `needsHuman` = contains `permission`, `approve`, `confirm`, `needs your`. If `needsHuman && !idleWaiting`: `blocked` (god) / `waiting` (others). Else if no question is open: `idle` | Workaround: Claude Code fires Notification both for real permission prompts and for "waiting for your input" after a normal answer; treating the second as blocked sent Michael to the door with a red mark after every turn |

`SessionStart` has no status effect of its own in this chain.

### 3.4 Other transitions

- **Breaker** (`useHive.ts:759-774`): `constrained`/`stopped` → `looping` with `action: reason || 'breaker armed'`. `healthy`/`steering` → if the status is `looping` and the process has not exited, `working` with `action: 'breaker cleared'` (`statusWhenBreakerClears`, `queueDelivery.ts:116-119`). `working`, not `idle`, because `idle` is what allows the drain to type; the quiescence sweep then takes a silent terminal to `idle`.
- **Quiescence** (`useHive.ts:929-940`): `working` → `idle` after more than 12 s with no PTY output, unless pinned or inside boot grace. This is the only way out of `working` for an engine whose bridge sends no turn-end event. It does not apply to `compacting` or `looping`; for those `canDeliverToAgent` itself accepts 12 s of measured silence (`shared/contextTriggerDecide.ts:70-94`), so a PreCompact with no PostCompact does not hold the queue forever.
- **Delivery mark** (`useHive.ts:1300-1302`, `queueDelivery.ts:85-98`): after a successful queue submit, `idle` → `working`, `action: 'reading a new message'`, unless the text is empty, starts with `/`, the agent is pinned, or it has exited. Exists because hookless engines (Cursor, Copilot, custom) never reported `working` otherwise (0.5.3 bug 7).
- **Exit** (`useHive.ts:814-822`): any → `idle` with `exit = agentExitOf(exitCode, signal, now, printMode)` and `action: exit.verdict`. The open question is forgotten.
- **Started fresh** (`827-833`): `exit` cleared, `idle`, `action: 'started fresh, last session not found'`.
- **Sleep poll** (`475-492`): registry `sleeping: true` → `status: 'sleeping', action: 'Sleeping', exit: undefined`; registry no longer sleeping and status is `sleeping` → `idle`.
- **Main-initiated spawn onto an existing down row** (`startedRowPatch`, `hooks/startedRow.ts:29-47`): a row is "down" when `sleeping === true || !ptyId || !!exit`; the patch sets `ptyId`, clears `exit`, `sleeping`, `waking`, `neverStarted`, `archived`, and sets `idle` / `'starting up'`.
- **Boot reconcile** (`reconcileWithLivePtys`, `store.ts:1325-1365`): for each agent with a `ptyId`: PTY alive → keep, `action: 'reconnecting…'` becomes `'idle'`; PTY dead and main reports it ended on its own this run (and it is not god/assistant) → keep with `exit` and `idle`; PTY dead otherwise → removed from `agents`, and unless god/assistant appended to `restorableAgents`. Agents with no `ptyId` are kept.
- **PTY parser** (`usePtyParser.ts:87-182`), per output chunk of the mounted terminal after ANSI stripping:
  - A line matching `/●\s+([A-Za-z][A-Za-z_]*)(?:\s+(.+))?/g` (last match wins) → `working`, `action: '<tool> <arg>'`, station and carried tool from its own tables, and a line pushed to `feeds`.
  - Text contains `esc to interrupt` → `working`, cancel the idle timer.
  - Otherwise, if the last 400 characters match a block hint (`Do you want to proceed`, `❯ N. Yes`, `Yes, and don't ask again`, `(y/n)`, `[y/n]`) → god: `blocked`, `action: 'waiting on you'`, `currentStation: 'mailbox'`, and a `blockReason` with Approve (`y\r`) and Deny (`n\r`); others: `waiting`, `action: 'waiting on god'`. The bare word "permission" is deliberately not matched because the TUI footer always shows "bypass permissions on".
  - Otherwise schedule `idle` (`action: 'awaiting'`) after 4000 ms of no further matches.
  - Also sniffs `/[\d.,]+k\s*\/\s*([\d.]+)([km])\s+tokens/i` from `/context` output to ratchet `contextLimit` upward (values of at least 100 000 only).

### 3.5 Conflicts between writers

- The hook listener and the PTY parser both write `status`, `action`, `currentStation` and `carrying` for the same agent with no arbitration. The parser's comment calls itself "a stopgap until we wire real Claude Code hooks" (`usePtyParser.ts:43-48`), but both run. The parser can set `idle` 4 s after the last tool line while hooks say `working`; the next hook event corrects it. The parser also maps `Edit`/`Write` to the shelf while the hook table maps them to the desk (`usePtyParser.ts:9` vs `useHive.ts:259-260`), so the avatar's station depends on which fired last.
- The parser runs only for mounted terminals, so an agent's status behaves differently depending on whether its terminal is on screen.
- The parser ignores the breaker pin and the open-question hold; it can move a `looping` agent to `working` or `idle`.
- `idle` is the gate for typing into a terminal, so every false `idle` is a risk of typing into a menu or mid-turn. The code compensates with separate checks at delivery time (open question tracker, exit flag, terminal draft/picker gate, boot grace), not by making the status reliable.

### 3.6 Who may type into an agent (summary)

`canDeliverToAgent(status, ptyQuietMs, quiesceMs, questionOpen, exited)` (`shared/contextTriggerDecide.ts:70-94`): false if a question is open or the process exited; true for `idle` and `sleeping`; for `looping` and `compacting` true only when measured PTY silence is at least `quiesceMs` (12 s; `null` silence fails closed); false for everything else. Section 7 lists the further gates the drain applies.

---

## 4. Hooks

`src/renderer/src/hooks/` holds 14 files. Six are React hooks; the rest are plain modules that were placed here to be unit-testable without the store.

| File | Kind | Lines | Used by |
|---|---|---|---|
| `useHive.ts` | hook (controller) | 1735 | `App.tsx:320` only |
| `usePtyParser.ts` | hook | 183 | `AgentDetailPanel`, `CommandCenterPanel`, `FullscreenTerminal` |
| `useRestoreTeam.ts` | hook + module state | 360 | `AgentStrip`, `FullscreenTerminal`, `store/bootGate.ts` |
| `useReopenAgent.ts` | hook | 47 | Command Center archived list |
| `useResolvedGodName.ts` | hook | 23 | `App.tsx:150` |
| `useTelemetry.ts` | two hooks | 172 | `CommandCenterPanel`, `ToolWaterfall` |
| `useTypewriter.ts` | hook | 37 | `RecentText` |
| `useWorkspaceImage.ts` | hook | 67 | `ide/ImagePreview`, `markdown/MarkdownPreview` |
| `useFolderCheck.ts` | hook | 32 | `OnboardingWizard` |
| `queueDelivery.ts` | pure functions | 252 | `useHive` (section 7) |
| `respawnAgent.ts` | pure async function | 152 | `useRestoreTeam`, `useReopenAgent` |
| `reopenAgent.ts` | async function + module latch | 75 | `useReopenAgent` |
| `restoreGate.ts` | pure functions | 100 | store, `useRestoreTeam` |
| `startedRow.ts` | pure functions | 47 | `useHive` |

### 4.1 `usePtyParser(agentId)` (`hooks/usePtyParser.ts:50`)

Returns a callback `(chunk: string) => void` for `<PtyTerminalView onStreamData={...} />`. Keeps one `createAnsiStripper()` per hook instance (it carries an escape sequence split across chunks) and one idle timer. Behaviour is listed in section 3.4. Timer: 4000 ms idle drift. Side effects: `updateAgent` and `pushFeed` on every chunk that contains a tool line, so the store's `agents` array changes identity at terminal output rate. `FullscreenTerminal` calls it with `'__none__'` when there is no agent (`FullscreenTerminal.tsx:185`).

### 4.2 `useRestoreTeam(config?)` (`hooks/useRestoreTeam.ts:159`)

Returns `{ restoring, autoRestoring, restoreNote, restoreTeam }`.

Module-level state shared by both mount points (the floor strip and the fullscreen rail), so a restore started in one shows in the other and cannot be double-started: `restoring`, `note`, `autoRestoring`, `autoStarted`, `landed`, `listeners`, `archivedAtBoot` (promise), `heldAtBootAsk` (promise) (`useRestoreTeam.ts:16-34, 52, 98`). Read through `useSyncExternalStore` with one getter per primitive, because a fresh object snapshot would loop.

`restoreTeam()` (`167-306`):

1. Guard on `restoring`; reset `landed`, `note`; emit.
2. `applyRestoreGate()` (`78-91`): asks `window.cth.hiveArchivedAtBoot()` once per window for the ids whose terminal ended in the previous session; `splitRestorable(restorable, ids)` and `retireRestorable(retire ids)`. Reason: the roster only learns about a terminal a person ended with a button; a CLI that exited on its own leaves the card in place, main archives it in the registry, and without this gate the next launch restarted it. Failure is logged and the restore proceeds ungated.
3. For an automatic run only, `heldAtBoot()` (`99-108`): `window.cth.hiveHeldAtBoot()` returns `[{ id, why: 'crash-loop' | 'guardrail' }]`; those agents are left on the restorable list and named in the note.
4. For every restorable agent, concurrently (`Promise.all`):
   - **Automatic run, non-god agent** (`207-210`): no process is spawned. The agent is returned as a sleeping row: `{ ...a, ptyId: a.ptyId ?? 'pty-<id>', sleeping: true, exit: undefined, status: 'sleeping', action: 'Sleeping', seedPrompt: undefined }`. Main wakes it on demand (`enqueueMessage` calls `wakeAgent`). So since the sleep feature landed, the automatic boot restore is a roster restore, not a process restore; the `held` check on the next line is unreachable for automatic runs because this branch returns first.
   - **Manual run**: build the command with `commandWithModel(a.command, a.model, provider) || buildSpawnCommand(config, a.model, provider)` (replay the saved command on the model last seen running, 0.5.3 bug 2b), tokenise, and call `respawnAgent(a, { provider, exe, args }, rendererRespawnDeps)`.
   - Outcomes: `respawned` → counted; the returned row has `status: 'idle'` and `action` one of `'starting up'`, `'worktree gone — using base repo'`, `'started fresh, last session not found'`; `worktreePath` dropped when gone; `seedPrompt` carried. `already-live` → `removeRestorableAgent`. `failed` or a thrown error → recorded in `failures`, agent stays restorable.
5. Agents are added with `addAgent(agent, { keepSelection: true })` in the original roster order after all spawns settle (adding inside each spawn let completion timing decide the persisted order).
6. `finally`: `restoring = false`, `landed = 0`, and a note is always set, for example `restored 3 · 1 already live · 1 failed — <name>: <error>` or `nothing to restore`.

Automatic restore effect (`320-357`): subscribes to the store (the restorable list is empty on first render and fills only after App's reconcile). When the list is non-empty it arms one `setTimeout(AUTO_RESTORE_DELAY_MS = 2500)`; on fire it runs the gate, re-checks, latches `autoStarted`/`autoRestoring` before awaiting, and calls `restoreTeam()`. `autoRestorePhase()` returns `'idle' | 'running' | 'done'` for the boot gate; `'running'` is reported from the moment the run is claimed (a one-tick gap there previously latched the boot gate as settled before any spawn was counted). `restoreLanded()` exposes `landed`.

### 4.3 `respawnAgent(agent, recipe, deps, opts?)` (`hooks/respawnAgent.ts:101-144`)

Dependency-injected (`RespawnDeps { gitIsRepo, spawnPty }`), shared by Restore team and Reopen so the two cannot drift.

- Fails with `'no saved command'` if `recipe.exe` or `agent.cwd` is empty.
- `ptyId = agent.ptyId ?? 'pty-<id>'`.
- If `agent.worktreePath` is set: use it as `cwd` when `gitIsRepo(worktreePath)`, else `worktreeGone = true` and fall back to `agent.cwd`.
- `spawnPty({ id: ptyId, cwd, command: recipe.exe, provider, args, cols: 100, rows: 30, isolate: false, resume: opts.resume !== false, hive: { id, name, provider, cwd, role: roleForHiveSpawn(agent) } })`.
- Result: `{ outcome: 'respawned', ptyId, cwd, worktreeGone, seedPrompt?, resumeNotFound? }`, or `{ outcome: 'already-live' }` when the error string contains `already exists` (string matching on main's error text), or `{ outcome: 'failed', error }`.
- `rendererRespawnDeps` binds to `window.cth.gitIsRepo` and `window.cth.spawnPty`.

The hard-coded 100 x 30 means a restored terminal starts at the wrong grid until the view attaches and resizes; the auto-revive path in `useHive` instead fits the pooled terminal first (`useHive.ts:1698-1700`).

### 4.4 `reopenArchivedAgent` and `useReopenAgent`

`reopenArchivedAgent(a, deps)` (`hooks/reopenAgent.ts:40-75`): one reopen at a time across the window (module `inFlight` id; returns `{ outcome: 'busy' }` otherwise). Gets a recipe, respawns, and calls `deps.addAgent` with the row un-archived. `already-live` adds the row with `action: deps.alreadyOpenText`.

`useReopenAgent()` (`hooks/useReopenAgent.ts:23-47`): returns `{ reopen, reopening, errors }`. `recipeFor(a)` calls `window.cth.getConfig()` each time and builds the command the same way as restore. Errors are translated with `commandCenter.reopenFailed`.

### 4.5 `restoreGate.ts`

`splitRestorable(restorable, endedInLastSession): { restore, retire }` and `retireRestorableLists(restorable, archived, ids, normalize): { restorable, archived } | null` (`hooks/restoreGate.ts:60-100`). Pure list maths, generic over `{ id: string }`. (The store's comment refers to it as `src/shared/restoreGate.ts`; the file is in `hooks/`.)

### 4.6 `startedRow.ts`

`rowIsDown(a)` and `startedRowPatch(a, rec)` (`hooks/startedRow.ts:24-47`); see section 3.4. `StartedCard = { id, ptyId?, cwd?, command?, model?, provider?, worktreePath? }`.

### 4.7 `useResolvedGodName()` (`hooks/useResolvedGodName.ts:13`)

One `window.cth.hiveRegistry()` on mount; returns `resolveGodName(reg.agents.god.name)`, `DEFAULT_GOD_NAME` until then. Does not update on a later rename.

### 4.8 `useFleetTelemetry()` and `useAgentSpans(agentId)` (`hooks/useTelemetry.ts`)

Types: `AgentUsageSample { agentId, sessionId, ts, input, output, cacheRead, cacheCreation, model, usd }`, `ToolSpan { agentId, sessionId, ts, tool, success, durationMs, decision?, error? }`, `BreakerState { agentId, level: 'healthy'|'steering'|'constrained'|'stopped', reason, ts }`.

`useFleetTelemetry(): { samples, spark, rate, lastTool, breakers }` (`89-142`). On mount: `window.cth.telemetrySnapshot?.()` to prefill; subscribes to `onTelemetryEvent` and `onBreakerState`. Per agent it keeps the last sample, the last `SPARK_LEN = 14` token deltas between pushes, and a tokens-per-minute rate computed since the first sample seen (minimum window one second). State is local `useState` in each hook instance; `CommandCenterPanel` and `ToolWaterfall` each hold their own copy and their own IPC subscriptions, and the breaker subscription duplicates the one in `useHive`. Helpers: `totalTokens(s)`, `cacheFraction(s)`.

`useAgentSpans(agentId): ToolSpan[]` (`148-172`): `window.cth.telemetrySpans?.(agentId)` then appends `tool_result` spans and synthesises an `api_error` span from `api_error` events; capped at the last 200.

### 4.9 `useTypewriter(text, seed, cps = 90)` (`hooks/useTypewriter.ts:12`)

Returns `{ shown, done }`. Restarts whenever `text`, `seed` or `cps` changes; `setInterval` at `max(8, floor(1000 / cps))` ms (11 ms at the default), one character per tick, one React state update per tick.

### 4.10 `useWorkspaceImage(root, rel)` (`hooks/useWorkspaceImage.ts:34`)

Returns `{ status: 'loading' } | { status: 'ready', url, mime, size } | { status: 'error', error }`. Reads bytes with `window.cth.readBinary(root, rel)` and wraps them in a `blob:` URL, because the CSP is `default-src 'self'` with `img-src 'self' data: blob:` and no file protocol is registered. The effect cleanup is the only `URL.revokeObjectURL` site; the URL is not created if the consumer unmounted before the read resolved. SVGs are shown through `<img>` so scripts in them do not run.

### 4.11 `useFolderCheck(path)` (`hooks/useFolderCheck.ts:12`)

Returns `'workspace' | 'file' | null` for the onboarding folder field. Debounced 200 ms; `window.cth.statAbs(path)`; `'file'` if it is a file; `'workspace'` if `<path>/hive/agents` exists. Stale results are discarded by comparing the stored path.

---

## 5. `useHive` in detail

`useHive(config: HarnessConfig | null): void` (`src/renderer/src/hooks/useHive.ts:297`, file is 1735 lines). It is mounted once, by `App`, and receives `null` until the hive picker is passed. Despite the name it returns nothing and reads no hive data for display. It is the renderer-side controller of the whole floor: it boots the orchestrator, maps hook events to agent status, polls inboxes, drains message queues into terminals, runs the auto-compact and auto-clear rules, and revives agents after sleep. Almost every effect is gated on `config?.onboardingComplete` and most register a `setInterval`.

### 5.1 Module-level constants and state

| Name | Value | Purpose | Line |
|---|---|---|---|
| `GOD_ID` | `'god'` | The orchestrator's agent id | 45 |
| `GOD_PTY` | `'pty-god'` | The orchestrator's PTY id (PTY ids are `pty-<agentId>`) | 50 |
| `SPAWN_ACCENTS` | `['coral','mint','sky','lemon','lilac','peach']` | Accent for main-spawned agents, picked deterministically from the id | 49 |
| `REMOTE_CONTROL_SETTLE_MS` | `1500` | Pause after `/remote-control` before the orientation prompt | 52 |
| `QUIESCE_IDLE_MS` | `12000` | A `working` agent whose PTY has been silent this long is flipped to `idle` | 61 |
| `QUIESCE_POLL_MS` | `4000` | Poll cadence of the quiescence sweep | 62 |
| `BOOT_GRACE_MS` | `35_000` | After a spawn, auto-typers leave the agent alone this long | 65 |
| `SEED_BOOT_MS` | `12_000` | Delay before typing a TUI protocol seed into a fresh worker | 69 |
| `UNPROVED_KEPT` | `8` | Per-agent cap on sends awaiting late proof | 166 |
| `PROMPTS_SEEN_KEPT` | `8` | Per-agent cap on prompts seen with no waiting row | 177 |
| `NOT_DELIVERED_AFTER_MS` | `180_000` | A person's send with no proof after this long is marked failed (proof arrived 55-93 s late under load) | 195 |
| `INITIAL_GOD_PROMPT` | 4-step orientation text | First prompt typed into a freshly spawned (not resumed) Michael | 115-122 |
| `TOOL_STATION` | table | Tool name to floor station and carried glyph | 257-269 |

Module-level mutable maps (shared across effects, survive re-mounts, lost on reload):

- `unproved: Map<agentId, Array<{ queueId, messageId, tail }>>` (`useHive.ts:165`): a person's sends that left the queue without proof.
- `submitting: Map<ptyId, { queueId, messageId }>` (`169`): the send main is typing right now; `pty:began` marks it `typing`.
- `promptsSeen: Map<agentId, Array<{ tail, at }>>` (`176`): `UserPromptSubmit` tails that arrived before the send's acknowledge ran.

Refs inside the hook (all lost on reload; none persisted):

| Ref | Type | Meaning | Line |
|---|---|---|---|
| `nudged` | `Record<agentId, Set<messageId>>` | Inbox message ids already nudged for. A set, not a high-water mark: agents may choose their own outbox ids, and one id sorting above every timestamp (`dev15-progress-canvas-v4`) froze the old "newest id" check so Michael was nudged once per launch. Never shrinks | 318 |
| `lastCompactUsed` | `Record<agentId, number>` | Token count at the last auto-compact delivered (the "compact latch") | 322 |
| `compactTypedAt` | `Record<agentId, number>` | When a compact was typed, until `PostCompact`/`SessionStart` | 325 |
| `lastFlush` | `Record<agentId, number>` | Time of the last queue submit; per-agent cooldown | 330 |
| `inFlightSends` | `Set<messageId>` | Message ids mid-write | 336 |
| `queueInFlight` | `Set<agentId>` | Agents with a delivery in flight | 337 |
| `sendFailures` | `Record<messageId, number>` | Failed write count | 338 |
| `godSpawning` | `boolean` | Guard against double spawn under StrictMode | 341 |
| `bootGraceUntil` | `Record<agentId, number>` | Until when auto-typers must leave the agent alone | 345 |
| `seeded` | `Set<agentId>` | Agents whose TUI seed was typed | 348 |
| `seenTerminalHandoffs` | `Set<messageId>` | Dedup of terminal work orders | 349 |
| `reviving` | `Record<ptyId, number>` | Auto-revive debounce | 354 |
| `ptyLastOutput` | `Record<ptyId, number>` | `lastOutputAt` per PTY from the last `listPtys` poll | 362 |
| `breakerLevel` | `Record<agentId, string>` | Latest circuit-breaker level | 375 |
| `responseStyle`, `compactRule` | live config values | Rewritten on every render because the intervals close over stale `config` | 382-388 |
| `compactAtTurnEnd` | function ref | Set by the context-trigger effect, called from the hook listener | 392 |
| `switchClears` | `Record<agentId, string>` | The clear command queued behind a hand-off request | 400 |
| `handoffInBox` | `Record<agentId, { itemId, wake, tail }>` | A hand-off request typed and still in the input box | 413 |
| `codexSizeDue`, `askedClearDue` | `Set<agentId>` | Agents main said need a size-triggered or orchestrator-requested clear | 429-432 |

Helper functions:

- `usesHookStandingGoal(agent)` (`75-80`): true when the provider preset is `hiveAware` or its bridge kind is `'hooks'`.
- `withStandingGoal`, `withResponseStyle`, `withStandingContext(agent, text, style)` (`84-111`): for engines with no hook bridge (Cursor, Copilot) the renderer prepends `<goal>…</goal>` and the rendered response-style block to every typed message, because `additionalContext` never reaches them. Skipped for `custom` (may be a shell where each line runs as a command).
- `submitToPty(ptyId, text, provider, opts)` (`138-150`): wraps `window.cth.submitToPty({ ptyId, text, provider, ...opts, settleMs: opts.settleMs ?? 250 })`. `opts.source` is `'queue' | 'seed' | 'god-boot' | 'remote-control'`. Throws when `!res.ok`; warns to console when `outcome !== 'submitted'`. Main does the typing (`src/main/ptySubmit.ts`): one serial chain per terminal, readiness wait, engine-specific bytes, proof from the CLI's `UserPromptSubmit` hook.
- `releaseStuckByProof`, `proveLate`, `keepPrompt`, `provedBeforeAcknowledge`, `promptInSession`, `notDeliveredLater` (`156-243`): the delivery-proof bookkeeping. `promptInSession` reads `window.cth.historyPage({ agentId, limit: 150 })` and looks for a `user` item at or after `since - 2000` ms whose tail matches, because a hook can be lost (one case: none for 7 minutes while the session file held the prompt).
- `enrichTaskPrompt(text)` (`247-254`): wraps a user message as an "ENRICH TASK" for the prep assistant.
- `stationForTool(tool)` (`274-286`): exact table first; `mcp__*` → `mcp`; then regex heuristics for non-Claude tool names, write/edit checked before read so `write_file` goes to the desk.

### 5.2 Effects, in source order

**0. Role healing** (`456-472`, deps `[onboardingComplete]`). Once: `window.cth.hiveRegistry()`; builds `roles[id]` from non-empty `entry.role`; `syncDescriptionsFromRoles(roles)`; then for every active and archived agent, if the preferred role is a durable one and differs from the registry, writes it back with `window.cth.hivePatchAgentRole(id, role)`. Exists because the floor caption used to be overwritten by a status string ("on standby").

**0b. Sleep poll** (`475-492`). Every 2000 ms: `window.cth.hiveRegistry()`; for each agent compare `sleeping`/`waking` with the registry entry and `updateAgent` on difference. Asleep sets `exit: undefined, status: 'sleeping', action: 'Sleeping'`; leaving sleep sets `status: 'idle', action: 'idle'`. Sleep is owned by main; the renderer polls the entire registry every 2 s to mirror two booleans.

**1. God bootstrap** (`495-633`, deps `[onboardingComplete, harnessHome]`). Sets `godStatus: 'booting'`, then after a 1200 ms `setTimeout`:

1. `window.cth.listPtys()`; a failed listing is recorded as `{ answered: false }`, not as an empty floor (`shared/godBoot.ts`, fix for "floor said failed while he was alive").
2. `godRunning(listing, 'pty-god') === 'yes'` → `setGodStatus('ready')`, keep the restored row.
3. `window.cth.devNoGod?.()` true (main started with `--no-god`) → `ready` with no god.
4. Synchronous guard `godSpawning`.
5. Read the registry for a renamed god (`resolveGodName`).
6. Build the command: `effectiveGodCommand(config.godCommand, buildSpawnCommand(config, godModel, godProvider), godProvider)`; tokenise.
7. `window.cth.spawnPty({ id: 'pty-god', cwd: harnessHome, command, provider, args, cols: 100, rows: 30, resume: true, hive: { id: 'god', name, provider, cwd, isGod: true, role: 'orchestrator (god)' } })`.
8. On failure: if `refusedBecauseAlive(res.error)` add a row if missing and set `ready`; otherwise `failed`.
9. On success: `removeAgent('god', { keepQueue: true })` then `addAgent(god, { keepSelection })` (selection is taken only if he had it or nobody was selected), `setGodStatus('ready')`.
10. Boot sequence, with `bootGraceUntil['god'] = now + 35 s`: type `remoteControlCommandForProvider(provider, name)` with `settleMs: 1500` (errors ignored); then, only when `res.resumed !== true`, type `res.seedPrompt` if main returned one (type-into-TUI engines) and then `INITIAL_GOD_PROMPT`. Grace is zeroed in `finally`.

The god `Agent` literal is built here: `character: 'michael'`, `accent: 'lemon'`, `project: 'hive'`, `description: 'Runs the office, sorts requests, and asks you only about critical calls.'` (`554-573`).

**2. Hook events to status** (`636-740`, deps `[]`): `window.cth.onHiveHookEvent(e)`. See section 3 for the full transition table. Side jobs done in the same listener: clear `exit` (a hook event is proof of life), feed `openQuestions.note(agentId, event, tool)`, clear `compactTypedAt` on `PostCompact`/`SessionStart`, `bumpToolCount` on `PreToolUse`, the delivery-proof calls on `UserPromptSubmit` with a `promptTail`, release a boxed hand-off and queue its clear, call `compactAtTurnEnd` on `Stop`/`PostInvocation`, and trigger `queueCodexSizeClear` on `Stop`.

**2a.** `window.cth.onPtyBegan?.(ptyId)` marks the submitting row `typing` (`743-746`). `window.cth.onSteerLanded?.(e)` settles a steer row in the sent log as `'delivered'` (`749-753`).

**2b. Breaker** (`759-774`): `window.cth.onBreakerState(s)` stores `s.level`; `'constrained'`/`'stopped'` pin the agent to `status: 'looping', action: s.reason || 'breaker armed'`; other levels apply `statusWhenBreakerClears(status, exited)`.

**2c. Context backfill** (`779-806`): first at 3000 ms, then every 15 000 ms. For each agent with a `ptyId` and no `contextLimit`: `window.cth.agentContext(id)` and `window.cth.agentContextLimit?.(id)`. If main has no known limit, the renderer guesses `1_000_000` when the model id matches `/1m/i` or tokens exceed 200 000, else `200_000`, and uses the guess only to compute `progress` (0-8); the guess is never stored.

**2d. Push listeners** (`814-861`):

- `onHiveAgentExited({ agentId, exitCode, signal, printMode })` → `exit = agentExitOf(...)`, `status: 'idle'`, `action: exit.verdict`; forgets the open question.
- `onHiveAgentStartedFresh({ agentId })` → `exit: undefined, status: 'idle', action: 'started fresh, last session not found'`.
- `onHiveModelUpdate({ agentId, model })` → updates `model` and rewrites the saved `command` with `commandWithModel` so the next restore uses the same model.
- `onHiveContextUpdate({ agentId, tokens, limit })` → validates finite and `limit > 0` (a zero limit would store `NaN` progress), sets `contextTokens`, `contextLimit`, `progress`; calls `compactAtTurnEnd(agentId, true)`.

**2e-i. Terminal handoff** (`866-889`): `window.cth.onHiveTerminalHandoff(msg)`. Hive mail addressed to an engine that cannot drain its own inbox arrives here. If the target has a `ptyId` and no queued row already contains `Message: <id>`, enqueue `terminalWorkOrderPrompt(msg)`. If the target has no live PTY, enqueue a failure notice to the god's queue instead.

**2e-ii. Quiescence sweep** (`903-943`): every 4000 ms `window.cth.listPtys()`; publish `ptyLastOutput`; `forgetExitedTerminals(openQuestions, agents, { listed, liveIds })` (only when the listing answered, because dropping a hold is the dangerous direction); then every agent with `status === 'working'`, not breaker-pinned, past boot grace, whose PTY has been silent more than 12 000 ms becomes `idle`. This is the fallback for bridges whose turn-end signal never fires.

**3. Inbox wake** (`957-1012`): every 4000 ms, for each agent with a `ptyId` and not `onHold`: `window.cth.hiveInbox(id)`; `fresh` = messages whose id is not in `nudged[id]`. If no nudge is already queued and any fresh message satisfies `wakesReceiver(m)`, fetch `window.cth.hiveInboxPath(id)` and `enqueueMessage(id, inboxNudgeText(fresh, inboxPath, wakeOptionsFor(provider)), { precondition: 'inbox-nonempty' })`, then mark all fresh ids seen. The nudge is queued, not typed: an earlier version wrote straight to the terminal and fused with whatever the user was typing. This is N IPC round trips every 4 s for N agents.

**3b. TUI seed** (`1022-1059`): every 1500 ms; for each non-god, non-sleeping agent with a `ptyId` and a `seedPrompt` not yet seeded: mark seeded, set boot grace, clear `seedPrompt`, and after `SEED_BOOT_MS` (12 s) type it through `submitToPty` with `source: 'seed'`. If the agent is `waiting` or `blocked` at that moment (a permission prompt appeared during boot) the seed is put back, because its trailing Enter would confirm the prompt.


**4. Queue drain** (`1065-1405`). The renderer decides when each queued message may be typed; main does the typing. Summary here, full rules in section 7.

- Local constants: `FLUSH_COOLDOWN_MS = 4500`, `MAX_SEND_ATTEMPTS = 3` (`1067, 1071`).
- Scheduling: `useStore.subscribe(schedule)` with a 200 ms non-resetting debounce (so every store change, including every PTY-parser write, schedules a pass), plus `setInterval(flush, 3000)` as a backstop (`1396-1404`).
- `flush()` (`1359-1392`) walks every agent with a non-empty queue: checks `forceCompactDue(...)` and may call `pressForCompact` (writes a bare `ESC` to the PTY with `window.cth.writePty(ptyId, '\x1b')` to stop a busy turn so a waiting compact can run, after re-checking `controlSnapshot`, boot grace, terminal automation safety and that the head is unchanged); pre-filters with `canDeliverToAgent` (or the mid-turn "send now" jump); then calls `dispatch(agentId, agent)`.
- `dispatch` (`1103-1324`) applies, in order: head not `editing`; deliverable status (or jump); `await window.cth.controlSnapshot(id)` and the `autoDeliveryPaused` gate (bypassed only by `manual`); boot grace; mark the queue `draft` if the terminal has a user draft, and stop if `!isTerminalAutomationSafe(ptyId, now)`; stuck-head policy (`stuckHeadAction`); cooldown; `checkPrecondition` (drops a stale inbox nudge after re-reading `window.cth.hiveInbox`); for an inbox nudge, replace its text with `await window.cth.hiveWakeText(id)` (null drops it; main may return a hand-off request instead); for a switch clear, `await window.cth.hiveSwitchClearGate(id)` returning `'hold'`, `'drop'` or go; re-check the row was not withdrawn during the awaits; in-flight guard keyed `<queueId>:<messageId>`.
- It then types `withStandingContext(target, wake ?? instruction ?? text, responseStyle)` through `deliverWithAcknowledgement(() => submitToPty(..., { source: 'queue', idle: !jump, pressOnly: !!stuck, ref: id, person? }), acknowledge)`.
- The acknowledge callback settles the sent-log row (`'delivered'` if proved by hook, else `'sent'`), records an unproved send, removes the message from the queue, arms `notDeliveredLater` (180 s) for engines that report prompts, and zeroes the context gauge after a delivered `/clear` or switch clear.
- Outcomes handled after the await: `held`/`behind` (not typed; retry), `gone` (process replaced; a person's stuck message is kept and marked `boxGone` so it is not typed twice, others are retyped), `moved`, `stuck` (mark and hold the queue), success (set `compactTypedAt` for a compaction command; queue the switch clear after a hand-off; apply `statusAfterDelivery`), failure (count; after 3 drop with `console.warn` and settle `'failed'`).
- After a successful dispatch `flush` also: promotes a Slack-origin message to a task card (`ensureSlackCard`: reads `window.cth.hiveTasks()`, and if no card with id `slack-<thread_ts>-<messageId>` exists calls `window.cth.hiveAddTask({ id, title: first 80 chars, description, status: 'todo', dependsOn: [], priority: 1, createdAt, slack })`); writes the compact latch `lastCompactUsed[agentId] = message.compactUsed`; and after a forced compact enqueues `FORCE_COMPACT_CARRY_ON` at the front.
- `forced` (message id → time Escape was pressed) entries expire after 60 minutes.

**5. Slack inbound** (`1417-1442`): `window.cth.onSlackMessage(msg)`. Appends attached file paths as text lines (`<path> (<name>)`), resolves the recipient with `resolveResponder(msg.responder, activeIds, 'god')` (falls back to Michael), picks `msg.autonomyPreamble` for god or `msg.agentPreamble ?? msg.autonomyPreamble` for another agent, and calls `enqueueMessage(to, text, { slack: { channel, thread_ts }, instruction: preamble + text + context })`.

**5b. Hive enqueue** (`1449-1455`): `window.cth.onHiveEnqueue?.({ targetId, text })` → `enqueueMessage(targetId, text.trim())`. Used when main routes hive mail to a non-Claude engine.

**5b'. Main-initiated roster changes** (`1461-1518`): `window.cth.onHiveAgentSpawned?.(rec)`. If the id is already on the roster, apply `startedRowPatch`. Otherwise build an `Agent` in the renderer: `character` from `rec.character`, else by matching the name against `OFFICE_CAST` (so "spawn one called Meredith" gets the Meredith avatar), else `DEFAULT_CHARACTER`; `accent` from `rec.accent` if it is one of `SPAWN_ACCENTS`, else a sum-of-char-codes hash of the id modulo 6; `project` = last path segment of `cwd` or `'hive'`; `description: rec.role || 'a fresh harness'`; `ptyId: rec.ptyId ?? rec.id`; `action: 'starting up'`. Added with `keepSelection: true`. `window.cth.onHiveAgentArchived?.(e)` → `archiveAgent(e.id)`.

**5c. Voice bridge** (`1524-1532`): `window.cth.onRealtimeEnqueue?.({ agentId, text })` → `enqueueMessage` if the agent exists, so voice-initiated commands ride every delivery gate.

**6. Context triggers** (`1557-1635`). Main decides when; the renderer decides who and queues the provider's own command.

- `queueContext(action, rule, only?, asked?)` calls `decideContextTrigger({ action, rule, agents, only, asked, quietMs, quiesceMs: 12000, questionOpen, queued, lastCompactUsed, holdCompact: switchClearPending, compactPending })` (`shared/contextTriggerDecide.ts`) and enqueues each returned `{ agentId, command, compactUsed?, front? }`.
- Timer road: `window.cth.onContextTrigger?.({ action, rule })` (accessed through a cast because the typed bridge member may not exist).
- Turn-end road: `compactAtTurnEnd.current(agentId, late?)`, called from the hook listener on `Stop`/`PostInvocation` and with `late = true` from `onHiveContextUpdate`. A late token count only counts within `TURN_END_READING_MS` (10 000 ms) of the turn end. Uses the user's saved rule (`config.contextTrigger.compact`) and does nothing if it is not enabled.
- Asked road: `window.cth.onCompactAsked?.({ agentId })` → `queueContext('compact', rule, agentId, true)`.
- The compact latch: `lastCompactUsed[agentId]` is written only when the compact was actually delivered (it rides on the message as `compactUsed`). An idle agent's token count is frozen, so without the latch the pressure gate would re-fire on the same number every cycle; writing it at enqueue time would latch out a compaction that never happened. `compactAwaited(typedAt, now)` holds further compacts until `PostCompact`/`SessionStart` or `COMPACT_AWAIT_MAX_MS` (30 minutes).
- The comment at `1539-1547` records that the documented "only compact agents past a threshold" rule was never implemented before this code, and that the doc comment in `src/main/config.ts` is still stale.

**6c. Codex size clear** (`1641-1649`): `window.cth.onCodexSizeClear({ agentId, asked })` adds the agent to `codexSizeDue` (and `askedClearDue`), then `queueCodexSizeClear(agentId)` (`436-452`): if the agent is idle with an empty queue (`sizeClearReady`), ask `window.cth.hiveCodexSizeClearText(agentId)` for the hand-off text, re-check, enqueue it, and `queueSwitchClear(agent)` (enqueue the provider's clear command with `switchClear: true`, then the wake with `precondition: 'inbox-nonempty'`). Retried at each `Stop` until main returns null.

**7. Auto-revive after sleep** (`1659-1734`): `window.cth.onPowerResume?.({ dead: ptyId[] })`. For each dead PTY id owned by a roster agent, debounced by `REVIVE_DEBOUNCE_MS = 8000` (claimed before any await): `getConfig()`; choose `cwd` (worktree if `gitIsRepo`, else base); `killPty(deadId, 'revive')` (the `'revive'` reason stops main from deleting the worktree, uncommitted work included, just before the respawn); `resetTerminal(deadId)`; rebuild the command; fit the pooled terminal to get the real `cols`/`rows` (fallback 100 x 30); `spawnPty({ ..., isolate: false, resume: true, hive })`; on success `status: 'idle', action: 'revived after sleep'`.

### 5.3 IPC surface used by `useHive`

Calls: `hiveRegistry`, `hivePatchAgentRole`, `listPtys`, `devNoGod`, `spawnPty`, `killPty`, `writePty`, `submitToPty`, `controlSnapshot`, `hiveInbox`, `hiveInboxPath`, `hiveWakeText`, `hiveSwitchClearGate`, `hiveCodexSizeClearText`, `hiveTasks`, `hiveAddTask`, `historyPage`, `agentContext`, `agentContextLimit`, `getConfig`, `gitIsRepo`, plus `wakeAgent`, `historyAdd` and `withdrawPtySubmit` through store actions.

Subscriptions: `onHiveHookEvent`, `onPtyBegan`, `onSteerLanded`, `onBreakerState`, `onHiveAgentExited`, `onHiveAgentStartedFresh`, `onHiveModelUpdate`, `onHiveContextUpdate`, `onHiveTerminalHandoff`, `onSlackMessage`, `onHiveEnqueue`, `onHiveAgentSpawned`, `onHiveAgentArchived`, `onRealtimeEnqueue`, `onContextTrigger`, `onCompactAsked`, `onCodexSizeClear`, `onPowerResume`.

### 5.4 Polling load

With N live agents the hook issues, continuously: one `hiveRegistry` every 2 s; one `listPtys` every 4 s; N `hiveInbox` every 4 s; up to N `agentContext` (+N `agentContextLimit`) every 15 s until each agent has a limit; one roster scan every 1.5 s for seeds; and a queue pass on every store change (200 ms debounce) and every 3 s, each pass making at least one `controlSnapshot` call per agent with a deliverable non-empty queue. Other components add their own polls (the task ledger at 5 s, the composer's four intervals, the boot gate at 250 ms during boot).

### 5.5 Comment drift

The header comment still lists three jobs (`useHive.ts:288-294`). `godStatus` is subscribed "so the assistant bootstrap (effect #1b) re-runs" (`355-356`) but there is no effect 1b in the file; `ASSISTANT_MODEL` and `enrichTaskPrompt` are imported or defined and unused in this file (the assistant bootstrap was removed or moved; unverified where). Two effects are labelled 2e and two are labelled 5b.

---

## 6. Terminal layer

Numbering note: the subsections below are 6.1 to 6.15. Inside this section, a bare reference such as "section 2", "(7.2)" or "sections 1.7" means subsection 6.2, 6.7.2 or 6.1.7 of this section, and "W<n>" means workaround n in 6.14.

Scope: the renderer code that owns xterm.js instances and the three React hosts that show them. Paths are relative to the repo root. `pool` = `src/renderer/src/components/terminalPool.ts`. Line numbers are from the tree at commit `0589069b3`.

All terminals are driven through the preload bridge `window.cth`. The terminal layer calls these members (each is referenced below where it is used): `onPtyData`, `onPtyExit`, `onPtyRelaunch`, `onPtyCliMissing`, `onPtyCliSetup`, `onPtyLogin`, `cliMissingState`, `cliSetupState`, `sleepScreen`, `writePty`, `resizePty`, `redrawPty`, `listPtys`, `copyToClipboard`, `readClipboard`, `readClipboardSync`, `statAbs`, `revealPath`, `openExternal`, `trackMessageSent`, `installCli`, `cliSetupStart`, `cliSetupManual`, `cliSetupLogin`, `loginAct`.

### 6.1 Terminal pool (`terminalPool.ts`)

#### 6.1.1 Purpose and model

A module-level `const pool = new Map<string, TerminalEntry>()` (pool:122) holds exactly one xterm `Terminal` per `ptyId` for the life of the renderer process. The reason is stated in the file header (pool:2-16): node-pty keeps no scrollback, so creating a new xterm each time a view mounts would show an empty terminal until the TUI repaints. Instead each terminal is created once, subscribes to the pty stream once, renders into a detached `<div>` ("host"), and views re-parent that host element into their own container on mount and remove it on unmount. The buffer keeps filling while the terminal is not on screen.

The pty id is the key. A restart reuses the same pty id (kill then spawn under the same id), so the same `Terminal` object survives a restart (see 1.7).

#### 6.1.2 `TerminalEntry` (pool:55-120)

| Field | Type | Initial (pool:204-230) | Meaning |
|---|---|---|---|
| `ptyId` | `string` | arg | The pty this terminal mirrors. |
| `term` | `Terminal` | new | The xterm instance. |
| `fit` | `FitAddon` | new | Fit addon instance, used by views and `reflowTerminal`. |
| `host` | `HTMLDivElement` | new div, `width:100%;height:100%` (pool:158-160) | Element xterm renders into; re-parented between views. |
| `opened` | `boolean` | `false` | `term.open(host)` has run. It runs only on first attach, because xterm needs a connected host to measure cells (pool:201-202, 1094-1098). |
| `exited` | `boolean` | `false` | Latched by `onPtyExit`. While true, keystrokes are still sent to `writePty` (see 1.5) but paste, key-sequence overrides, OSC replies and terminal reports are dropped. |
| `cliMissing` | `CliMissingState \| null` | `null` | Engine CLI not installed; the view draws a card over the grid. |
| `cliMissingListeners` | `Set<(s) => void>` | empty | React subscribers (`useCliMissing`). |
| `cliSetup` | `CliSetupState \| null` | `null` | Install / sign-in phase state. |
| `cliSetupListeners` | `Set<(s) => void>` | empty | React subscribers (`useCliSetup`). |
| `login` | `LoginPrompt \| null` | `null` | CLI sign-in prompt, drawn as a modal by the view. |
| `loginListeners` | `Set<(p) => void>` | empty | React subscribers (`useCliLogin`). |
| `unsub` | `Array<() => void>` | `[]` | Teardown callbacks run by `disposeTerminal`. |
| `onData?` | `(chunk: string) => void` | unset | Consumer callback set by the mounted view; called for every normalised pty chunk (also while output is held). |
| `onPrompt?` | `(text: string) => void` | unset | Consumer callback; called with the trimmed submitted line when it is at least 2 characters (pool:503-506). |
| `recovery` | `TerminalRecoveryState` | `createTerminalRecoveryState()` | Two latches: initial redraw requested, WebGL recovery queued (see section 2). |
| `needsRendererRepaint` | `boolean` | `false` | Set when the renderer was swapped (context loss, lease release, Arabic off); cleared only after a successful `term.refresh` (pool:1136-1154). |
| `automationBlocked` | `boolean` | `false` | A user-opened slash-command picker owns the input line. |
| `themeNotify` | `boolean` | `false` | The program enabled DEC private mode 2031 (theme-change notifications). |
| `automationBlockedAt` | `number` | `0` | Timestamp the picker latch was set. |
| `inputDirty` | `boolean` | `false` | `lineBuf.length > 0` after the last `onData`. |
| `inputDirtyAt` | `number` | `0` | Timestamp of the last keystroke that left the draft non-empty. |
| `automationSettleUntil` | `number` | `0` | Automation is held until this timestamp (repaint grace). |
| `lineBuf` | `string` | `''` | Renderer's model of the text on the live prompt line. Lives on the entry, not a closure, so every prompt-clearing path can reset it (pool:97-101). |
| `generation` | `number` | `0` | Documented as "bumped every time this pty is respawned"; **it is never incremented or read anywhere in this file** (only initialised at pool:227). Dead field; unverified whether any other module touches it. |
| `gridSized` | `boolean` | `false` | An unopened terminal was resized to the process grid (pool:560). |
| `held` | `string[] \| null` | `[]` | Output buffered until the grid is known; `null` once flushed. |
| `sizing?` | `boolean` | unset | `sizeToProcessGrid` is running. |
| `webgl?` | `WebglAddon` | unset | Present only while the terminal holds a WebGL lease. |
| `arabic?` | `{ joiner: number; detachSpacing: () => void }` | unset | Handles for Arabic mode, present only while it is on. |

#### 6.1.3 xterm construction (pool:162-199)

```ts
new Terminal({
  theme,                                   // ThemeMap passed by the caller, may be undefined
  fontFamily: '"JetBrains Mono", "SF Mono", Menlo, monospace',
  fontSize,                                // acquireTerminal default 14
  lineHeight: 1.0,                         // keeps TUI box-drawing rows joined
  cursorBlink: true,
  cursorStyle: 'block',
  scrollback: 100000,
  minimumContrastRatio: 4.5,               // WCAG AA; fixes dark-on-colour cells on the light theme
  allowProposedApi: true,
  linkHandler: {                           // OSC 8 hyperlinks
    allowNonHttpProtocols: true,
    activate: (event, uri) => { if (!(event.metaKey || event.ctrlKey)) return; void activateTerminalUri(ptyId, uri); }
  }
})
```

Addons and registrations at construction time:

- `FitAddon` (pool:192-193).
- `Unicode11Addon`, then `term.unicode.activeVersion = '11'` (pool:198-199). Reason: xterm's default Unicode 6 tables count most emoji as one cell while Claude Code lays text out with two-cell emoji, so glyphs overflowed into the following text.
- A custom link provider via `registerMarkdownLinkProvider(term, ptyId)` (pool:200, 1352-1435). `WebLinksAddon` is not used.
- `WebglAddon` is not loaded here. It is leased on attach and released on detach (section 2).
- No search addon, no serialize addon, no image addon, no clipboard addon.

`term.open()` is not called at construction (pool:201-202).

#### 6.1.4 Lifecycle

1. **Create / acquire.** `acquireTerminal(ptyId, theme?, fontSize = 14)` returns the existing entry or builds one (pool:154-528). Theme and font size are only used at creation; an attaching view re-applies its own. Creation wires all subscriptions (1.5), key handling (section 4), copy/paste (section 5), OSC/CSI handlers (section 7), the `onData` handler (section 11), stores the entry, and starts `sizeToProcessGrid(entry)` without awaiting it (pool:525-527). The hooks `useCliLogin`, `useCliSetup`, `useCliMissing` also call `acquireTerminal(ptyId)` with no theme (pool:723, 748, 794), so a terminal can be created by a card-state hook before any view passes a theme.
2. **Pre-open sizing.** `sizeToProcessGrid` (pool:542-582) runs while `entry.held && !entry.opened && !entry.exited`. Each pass calls `window.cth.listPtys()` and looks for this id; if it has `cols` and `rows`, the unopened terminal is resized to that grid, `gridSized = true`, held output is flushed, and one initial redraw is requested through the shared latch (`requestInitialPtyRedraw(entry.recovery, () => window.cth.redrawPty(ptyId))`). Otherwise it sleeps 250 ms and retries. Two give-up rules: if output is already held, give up `GRID_WAIT_HELD_MS` (5 000 ms) after the first held byte was noticed and flush at the default 80x24; if nothing has been printed, stop after `GRID_WAIT_NO_OUTPUT_MS` (120 000 ms) without flushing, and the search is restarted by the first data chunk (pool:250). The terminal is never resized after drawing because the program would not redraw.
3. **Attach.** `attachTerminal(entry, container)` (pool:1092-1122): `container.appendChild(entry.host)`; on first attach `term.open(host)`, `opened = true`, `flushHeld`, and Arabic mode is enabled if the setting is on; then `leaseWebglRenderer(entry)`; then `requestInitialPtyRedraw` (once per entry); then, if `needsRendererRepaint`, schedule `repaintTerminalAfterRendererLoss` on the next animation frame.
4. **Detach / park.** `detachTerminal(entry, container)` (pool:1127-1134): no-op unless `entry.host.parentElement === container` (another view may already have claimed the host, because React can mount the new owner before the old one's cleanup runs). Otherwise releases the WebGL lease and removes the host from the container. There is no separate "parking" DOM node: a detached host is simply not in the document. Buffer, scrollback and subscriptions stay live.
5. **Reset (in-place respawn).** `resetTerminal(ptyId, { preserveScrollback? })` (pool:1215-1245). See 1.7.
6. **Dispose.** `disposeTerminal(ptyId)` (pool:1248-1260): runs every `unsub`, captures the live WebGL2 context, disposes the addon, calls `WEBGL_lose_context.loseContext()`, `term.dispose()`, `host.remove()`, `pool.delete`. Note that the `contextmenu` listener on the host (pool:401) and the `term.onData`, `attachCustomKeyEventHandler`, OSC/CSI handler disposables are not pushed to `unsub`; they are released only because the terminal and host are discarded.

#### 6.1.5 PTY stream subscription (pool:241-321)

All subscriptions are made once in `acquireTerminal` and pushed to `entry.unsub`.

- **Sleep screen.** `window.cth.sleepScreen?.(ptyId)` is asked once; if it resolves to a string and no live chunk has arrived yet (`livePainted` closure flag), the string is written to the terminal (pool:243-244). This paints a saved last screen for an agent that is asleep. It is written with `term.write` directly, bypassing the `held` gate.
- **Data.** `window.cth.onPtyData(ptyId, cb)` (pool:245-260). Each raw chunk is passed through `normalizePtyChunk` (`terminalRecovery.ts:17-24`: a string passes through, an object with a string `data` field yields that field, anything else yields `''`; this accepts both the current string protocol and a short-lived older "replay" object protocol so a renderer hot reload keeps working). An empty result is dropped. If output is being held and no sizing loop is running, `sizeToProcessGrid` is restarted. While `entry.held` is non-null the chunk is pushed onto it and `entry.onData?.(chunk)` is still called; nothing is written to xterm. Otherwise: read `term.buffer.active.viewportY`/`baseY` **before** the write, compute `follow = shouldFollowTerminalOutput(viewportY, baseY)` (true when `baseY - viewportY <= 1`, i.e. the viewport was at the bottom or one line above it; `terminalAutomation.ts:34-36`), `term.write(chunk, cb)` and in the write callback call `term.scrollToBottom()` if `follow`; then `entry.onData?.(chunk)`.
- **Exit.** `onPtyExit(ptyId, ({ exitCode, signal }))` sets `exited = true` and writes a dim line `─ process exited (code N[, signal S]) ─` (pool:267-270). The comment at pool:261-266 records that a stale exit from the killed process during a restart cannot reach here because main removes the session synchronously and checks ownership before emitting.
- **Relaunch.** `onPtyRelaunch(ptyId, (info))` (pool:276-286): `exited = false`, clear `cliMissing` and `cliSetup`, `term.reset()`, and if `info?.startedFresh` write `STARTED_FRESH_LINE` (`'\x1b[2m─ started fresh, last session not found ─\x1b[0m'`, pool:1201).
- **CLI missing.** `onPtyCliMissing` sets `exited = false` and the state (pool:291-294). Additionally `cliMissingState?.(ptyId)` is pulled once at creation; the pulled value is applied only if no pushed state has arrived (pool:300-302).
- **CLI setup.** `onPtyCliSetup` sets the state and clears `exited` when `state.login === 'running'` (pool:304-310); `cliSetupState?.(ptyId)` is pulled once the same way (pool:311-313).
- **Login.** `onPtyLogin(ptyId, e)`: `{prompt}` sets `entry.login`; otherwise clears it and, if `e.done.outcome === 'success'`, shows the toast `terminal.cliLogin.signedIn` (pool:317-321).

#### 6.1.6 Scrollback restore and replay

There is no serialised scrollback in the renderer. What exists:

- The pooled xterm buffer itself (100 000 lines) is the scrollback, kept for the life of the renderer process. Reattaching a view shows it immediately.
- A one-shot same-size redraw request per entry: `requestInitialPtyRedraw` calls `window.cth.redrawPty(ptyId)` once (latch `initialRedrawRequested`), from either the pre-open sizing path or the first attach, whichever comes first (pool:565, 1117; `terminalRecovery.ts:31-38`). It exists because the pty's startup output can arrive before the renderer subscribes. The latch is shared because a second redraw made Codex print its conversation twice more.
- `sleepScreen` paint for sleeping agents (1.5).
- After a renderer reload the pool is empty and all scrollback is lost; only whatever `redrawPty` makes the TUI repaint comes back. Unverified from renderer code: what `redrawPty` does in main (the comments describe it as a "row-down/row-back" resize nudge, pool:562-564).

#### 6.1.7 Agent restart (terminal preserve)

`resetTerminal(ptyId, opts)` is used when the same pty id is respawned. It keeps the same `Terminal`, subscription and DOM attachment, because `PtyTerminalView` keys its attach effect on `ptyId` and would never re-attach a replacement (pool:1203-1214). It sets `exited = false`, `inputDirty = false`, `inputDirtyAt = 0`, `lineBuf = ''`, `automationBlocked = false`, `automationBlockedAt = 0`, clears the CLI-missing and CLI-setup cards, then:

- `preserveScrollback: true` → writes `\r\n` + dim `─ resuming existing session ─` and keeps the buffer;
- otherwise → `term.reset()` (clears screen and scrollback).

`automationSettleUntil`, `themeNotify`, `held`, `gridSized` and `recovery` are not reset. No caller in `src` passes `preserveScrollback` (the two callers, `CommandCenterPanel.tsx:483` for a fresh-session restart and `useHive.ts:1684` for reviving a pty that died during sleep, call `resetTerminal(id)` bare), so the resume banner branch is currently unreachable. The resume-restart path does not use `resetTerminal` at all: after `spawnPty` accepts the replacement it calls `disposeTerminal` + `acquireTerminal` and bumps `agent.terminalGeneration` so React remounts the view (`CommandCenterPanel.tsx:527-540`); the old scrollback is discarded on success and kept on failure. `test/restart-terminal-preserve.test.cjs` pins that ordering (see W37 in section 14).

#### 6.1.8 Exported API

```ts
export interface TerminalEntry { ... }                                                     // pool:55
export function notifyThemeChangeAll(theme: 'light' | 'dark'): void                         // pool:138
export function acquireTerminal(ptyId: string, theme?: Record<string,string>, fontSize = 14): TerminalEntry // pool:154
export function terminalAlive(ptyId: string): boolean                                       // pool:591
export function pasteIntoTerminal(ptyId: string, text: string): boolean                     // pool:599
export function isTerminalAutomationSafe(ptyId: string, now = Date.now()): boolean          // pool:608
export function terminalScreenLines(ptyId: string, grid?: { cols: number; rows: number }): string[] | null // pool:621
export function answerTerminalProbe(req: { ptyId: string; cols: number; rows: number }): { lines: string[] | null; safe: boolean; pooled: boolean } // pool:647
export function hasTerminalDraft(ptyId: string | undefined, now = Date.now()): boolean      // pool:706
export function useCliLogin(ptyId: string | undefined): LoginPrompt | null                  // pool:719
export async function actOnLogin(ptyId: string, action: 'open-link' | 'paste' | 'dismiss', text?: string): Promise<{ ok: boolean; error?: string }> // pool:733
export function useCliSetup(ptyId: string | undefined): CliSetupState | null                // pool:744
export async function startAgentAfterSetup(ptyId: string, mode?: 'anyway'): Promise<{ ok: boolean; error?: string }> // pool:758
export async function openManualSetup(ptyId: string): Promise<{ ok: boolean; error?: string }> // pool:768
export function retrySetupLogin(ptyId: string): Promise<{ ok: boolean; error?: string }>    // pool:778
export function useCliMissing(ptyId: string | undefined): CliMissingState | null            // pool:790
export async function installMissingCli(ptyId: string): Promise<{ ok: boolean; error?: string }> // pool:805
export function useHasTerminalDraft(ptyId: string | undefined): boolean                     // pool:821
export function terminalAutomationBlockFor(ptyId: string | undefined, now = Date.now()): TerminalAutomationBlock // pool:858
export function clearTerminalDraft(ptyId: string): string                                   // pool:870
export function dismissTerminalPicker(ptyId: string): void                                  // pool:900
export function notifyArabicTerminalChangeAll(): void                                       // pool:1068
export function attachTerminal(entry: TerminalEntry, container: HTMLElement): void          // pool:1092
export function detachTerminal(entry: TerminalEntry, container: HTMLElement): void          // pool:1127
export function reflowTerminal(ptyId: string): void                                         // pool:1174
export const STARTED_FRESH_LINE: string                                                     // pool:1201
export function resetTerminal(ptyId: string, opts?: { preserveScrollback?: boolean }): void // pool:1215
export function disposeTerminal(ptyId: string): void                                        // pool:1248
```

Behaviour of the smaller exports:

- `terminalAlive`: entry exists and not exited.
- `pasteIntoTerminal`: `entry.term.paste(text)`; xterm wraps it in bracketed paste when the program enabled it. Returns false for no entry, exited, or empty text. Used for dictation.
- `terminalScreenLines`: returns the visible rows (`baseY .. baseY+rows-1`, `translateToString(true)`), or null when there is no entry, it exited, output is still held, or (with `grid`) the terminal is neither opened nor grid-sized or its `cols`/`rows` differ from `grid`; without `grid`, null unless opened.
- `answerTerminalProbe`: main asks this while it auto-submits into a pty; returns the screen at the process grid, whether automation is safe, and whether a pooled terminal exists.
- CLI card helpers (`installMissingCli`, `openManualSetup`): optimistically clear the card, call main (`installCli`, `cliSetupManual`), and restore the previous card if main refuses and no new state arrived.
- `useHasTerminalDraft`: polls `hasTerminalDraft` every 1 000 ms (pool:829); no timer when `ptyId` is undefined.

#### 6.1.9 Lazy store access

The pool reads the zustand store through a module-level `storeApi` filled by `void import('@/store/store')` (pool:1304-1315). It is a dynamic import so the pure helpers that share this import graph can be loaded by `node --test` without React/zustand. Fields read: `agents[].ptyId`, `agents[].cwd`, `ideOpen`, `openFileInIde(absPath, location?, root?)`. Until the import resolves, relative path links resolve to null and the IDE chord check treats the IDE as closed.

### 6.2 WebGL renderer: lease, context loss, recovery

Files: `terminalPool.ts` (pool:907-1006, 1136-1197), `src/renderer/src/components/terminalRecovery.ts` (81 lines).

#### 6.2.1 Lease model

`@xterm/addon-webgl` (`^0.19.0`, `package.json:46`) is loaded only while a terminal is attached to a view. `leaseWebglRenderer(entry)` (pool:929-964) is called from `attachTerminal`; `releaseWebglRenderer(entry)` (pool:994-1006) from `detachTerminal` and when Arabic mode is switched on.

- No-op if `entry.webgl` is already set, or if `isArabicTerminalEnabled()` (Arabic mode deliberately uses the DOM renderer; pool:931-936).
- Otherwise: `new WebglAddon()`, register `onContextLoss`, set `entry.webgl = webgl` **before** `term.loadAddon(webgl)` because a context that is lost immediately can fire the handler during initialisation and the handler checks `entry.webgl !== webgl` (pool:955-958).
- On any throw: dispose, `entry.webgl = undefined`, log `[terminal] webgl renderer unavailable, using DOM renderer` (pool:959-963). xterm then paints with its DOM renderer.
- The canvas addon is not used (comment: its dirty-region tracking garbles scrollback, pool:913-914).

Why a lease: Chromium allows roughly 16 live WebGL contexts per renderer process and discards the oldest when a new one exceeds the cap. Terminals used to hold a context for the whole session, so restoring a team (one terminal per agent in quick succession) exceeded the cap and the browser killed a background terminal's context: pty, buffer and subscription healthy, nothing painting ("terminal is black and typing does nothing"; pool:916-925). The office floor (Pixi) owns the oldest context and was the usual eviction victim (`test/office-gl-recovery.test.cjs:1-15`).

There is **no explicit counter or cap** on leased contexts in the pool. The limit is implicit: one lease per attached view. The number of simultaneously attached `PtyTerminalView`s is normally one or two (docked panel plus fullscreen overlay showing a different agent; see 12.2).

#### 6.2.2 Releasing a context explicitly

`@xterm/addon-webgl`'s `dispose()` does not call `loseContext()`, so the GL context outlives the addon until GC (xterm.js issue #6068, cited at pool:966-975). `webglContextOf(term)` (pool:979-988) scans `term.element.querySelectorAll('canvas')`, calls `canvas.getContext('webgl2')` on each, and returns the first context that is not lost. Both `releaseWebglRenderer` and `disposeTerminal` capture that context **before** disposing the addon, then call `gl.getExtension('WEBGL_lose_context')?.loseContext()` (pool:1000-1002, 1254-1256). After a release `needsRendererRepaint = true` because the DOM renderer inherits cached cell metrics that may be stale when the terminal is next shown (pool:1003-1005).

Side effect to be aware of: `canvas.getContext('webgl2')` on a canvas that has no context yet would create one. The scan covers every canvas inside the terminal element, including the addon's 2D link/cursor canvases if present (for a canvas that already has a 2D context `getContext('webgl2')` returns null, so this is harmless in practice; unverified for all addon versions).

#### 6.2.3 Context loss

`webgl.onContextLoss` handler (pool:939-954):

1. Ignore if this addon is no longer the entry's active one.
2. Log `[terminal] webgl context lost — falling back to DOM renderer`.
3. `entry.webgl = undefined`, `entry.needsRendererRepaint = true`, dispose the addon (xterm falls back to DOM rendering).
4. `scheduleWebglRecovery(entry.recovery, requestAnimationFrame, () => repaintTerminalAfterRendererLoss(entry))`.

WebGL is not re-leased after a loss while the terminal stays attached. The next lease happens on the next `attachTerminal` (i.e. when the view remounts or `shown` toggles).

The stated primary trigger is laptop sleep: GPU sleep loses the context, and the renderer swap leaves xterm's cached cell height and the viewport scroll area stale, so only part of the intact buffer is scrollable after wake (pool:945-951).

#### 6.2.4 `terminalRecovery.ts`

```ts
export interface TerminalRecoveryState { initialRedrawRequested: boolean; webglRecoveryPending: boolean }
export function createTerminalRecoveryState(): TerminalRecoveryState
export function terminalInstanceKey(ptyId: string, generation = 0): string            // `${ptyId}:${generation}`
export function normalizePtyChunk(value: unknown): string
export function requestInitialPtyRedraw(state, requestRedraw: () => void | Promise<unknown>): boolean
export function scheduleWebglRecovery(state, requestFrame: (cb: () => void) => void, recover: () => void): boolean
```

- `terminalInstanceKey` (recovery:11-13) is the React `key` for a `PtyTerminalView`. The generation comes from the store's `agent.terminalGeneration` (`store.ts:80`), which is bumped only by a successful resume-restart in `CommandCenterPanel.tsx:538`. It is unrelated to the unused `TerminalEntry.generation`.
- `requestInitialPtyRedraw` (recovery:34-59): returns false if the latch is set. Sets the latch before calling (so two attaches in the same tick cannot both fire), then clears it again if the call throws, the promise rejects, or the promise resolves to an object with `ok === false` (main reports a missing or replaced pty as a resolved refusal). A later attach can then retry.
- `scheduleWebglRecovery` (recovery:69-81): dedupes with `webglRecoveryPending`; runs `recover` after **two** animation frames, clearing the flag just before calling it. Whether the repaint succeeded is tracked separately by `entry.needsRendererRepaint`.

`test/terminal-recovery.test.cjs` pins: the key format, both chunk shapes, exactly one redraw per state, and the two-frame deduped recovery.

#### 6.2.5 Repaint and reflow

`repaintTerminalAfterRendererLoss(entry)` (pool:1136-1154): if the terminal is not opened, not connected, or has zero width/height, keep `needsRendererRepaint = true` and return. Otherwise call `reflowTerminal(ptyId)` then `term.refresh(0, rows-1)`; clear the flag only after the refresh succeeds, set it again if the refresh throws.

`reflowTerminal(ptyId)` (pool:1174-1197): no-op unless opened, connected and sized. Then: self-assign `term.options.fontFamily` and `term.options.fontSize` (forces xterm's character-size service to re-measure), `term.clearTextureAtlas?.()`, record `cols/rows`, `fit.fit()`, call `window.cth.resizePty(ptyId, cols, rows)` **directly (not through the coalescer)** only if the grid changed, `term.refresh(0, rows-1)`. It never scrolls. Callers: the context-loss path, `attachTerminal` when a repaint is pending, `notifyArabicTerminalChangeAll`, `PtyTerminalView`'s wake handler (12.2), and `FullscreenTerminal`'s roster-change effect (12.1).

### 6.3 Resize

#### 6.3.1 Fit logic (`PtyTerminalView.tsx:206-263`)

`tryFit(place: 'end' | 'keep' | false = false)`:

1. Return if `container.clientWidth` or `clientHeight` is 0. Fitting a 0x0 host makes `FitAddon` propose a tiny grid (2x1) and that would be sent to the pty (ptv:208-212).
2. Record `before = {cols, rows}`, call `entry.fit.fit()`.
3. If this is the first fit that ran against a sized host (`initialFitDone === false`): `resizeCoalescerFor(ptyId).cancel()` and send `window.cth.resizePty(ptyId, cols, rows)` **unconditionally**, changed or not. Reason: the pty may have been spawned or respawned at a placeholder grid (100x30) since xterm was last measured, and main remembers a resize for a pty that does not exist yet (ptv:220-225).
4. Otherwise, if the grid changed: `resizes.request(before, {cols, rows})` (coalesced).
5. `term.refresh(0, rows-1)`; `initialFitDone = true`.
6. Scroll placement: `'keep'` → `scrollLines(1)` then `scrollLines(-1)`; `'end'` → `scrollLines(-1)` then `scrollToBottom()`; `false` → nothing. See workaround W8.

Triggers within the attach effect (ptv:268-297):

- double `requestAnimationFrame` → `tryFit(firstPlace)`;
- `setTimeout` 60 ms and 240 ms → `tryFit(firstPlace)`;
- `document.fonts.ready` → self-assign `fontFamily`, set `fontSize`, `clearTextureAtlas?.()`, `tryFit(firstPlace)`;
- `new ResizeObserver(() => tryFit(initialFitDone ? false : firstPlace))` observing the container (the authoritative trigger; it performs the first fit when a host under an inactive tab finally gets a size);
- `window` `resize` → `tryFit(false)`.

`firstPlace` is `'keep'` when this mount has shown this pty before and the user is scrolled up (`viewportY < baseY`), else `'end'` (ptv:184-189).

Font-size changes (ptv:340-360): set `term.options.fontSize`, skip if not shown or host unsized, `fit.fit()`, cancel any pending coalesced resize, then send `resizePty` immediately and unconditionally.

#### 6.3.2 `ptyResizeCoalescer.ts`

```ts
export interface Grid { cols: number; rows: number }
export interface ResizeTimerHost { set: (fn: () => void, ms: number) => unknown; clear: (handle: unknown) => void }
export const PTY_RESIZE_SETTLE_MS = 150;
export interface PtyResizeCoalescer { request(from: Grid, to: Grid): void; flush(): void; cancel(): void; readonly pending: boolean }
export function createPtyResizeCoalescer(send: (grid: Grid) => void, host?: ResizeTimerHost, settleMs?: number): PtyResizeCoalescer
```

Algorithm (coalescer:47-73): state is `handle`, `origin` (the grid the pty had when the burst began) and `latest`. `request(from, to)` stores `origin` only if none is pending, overwrites `latest`, and restarts a `settleMs` timer. `flush()` clears the timer, takes and clears `origin`/`latest`, and calls `send(latest)` only if `latest` differs from `origin`; a burst that returns to its starting grid (19 → 14 → 19 rows) sends nothing. `cancel()` drops everything. `pending` is `handle !== null`.

Why: Codex redraws its whole conversation on any grid change (about 90 KB for 120 lines of history), and the terminal host changes height whenever the composer's pending list appears or disappears, and on every tick of a splitter drag (coalescer:4-15). Ported from Prozzta/guppyos (MIT).

Ownership: a module-level `Map<string, PtyResizeCoalescer>` in `PtyTerminalView.tsx:32-40`, one per pty, so a view that remounts mid-drag keeps the pending size. The attach effect's cleanup flushes and deletes the entry (ptv:320-321).

#### 6.3.3 What reaches main

- `window.cth.resizePty(id, cols, rows): Promise<{ ok: boolean; error?: string }>` (`preload/index.ts:711`). Sent from: first real fit; coalesced later fits; zoom changes; `reflowTerminal` when the grid changed.
- `window.cth.redrawPty(id): Promise<{ ok: boolean; error?: string }>` (`preload/index.ts:713`). Sent once per pool entry. In main (`src/main/pty.ts:1055-1079`, outside this section's scope, summarised for context) it resizes the pty one row smaller (or larger when `rows` is 1), waits `REDRAW_STEP_MS = 80` ms (`pty.ts:354`), and restores the original grid unless the grid moved in the meantime. A same-size resize delivers no SIGWINCH, hence the wobble.
- `window.cth.listPtys()` is polled every 250 ms by `sizeToProcessGrid` for unopened terminals (1.4 step 2).

### 6.4 Key handling

#### 6.4.1 `terminalKeys.ts`

```ts
export const NEWLINE_SEQUENCE = '\x1b\r';
export interface TerminalKey { type: string; key: string; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }
export function terminalKeySequence(ev: TerminalKey): string | null
```

Returns `'\x1b\r'` only for a `keydown` of `Enter` with Shift held and no Ctrl, Meta or Alt; null otherwise (keys:45-51). Reason: xterm encodes Shift+Enter as a bare CR, identical to Enter, so the TUI submits instead of inserting a newline (upstream issue #481). ESC CR is what Claude Code's `/terminal-setup` configures for iTerm2 and VS Code and what Alt+Enter already produces. `test/terminal-keys.test.cjs` pins the mapping and that plain Enter, Enter with any other modifier, non-keydown events, and Shift with other keys are left alone.

#### 6.4.2 Custom key handler in the pool (pool:361-400)

`term.attachCustomKeyEventHandler`. Order of checks, `keydown` only (other event types return `true`):

| Key | Condition | Action | Returns |
|---|---|---|---|
| Shift+Enter (only modifier) | always | `writePty(ptyId, '\x1b\r')` unless `exited`; `preventDefault` | `false` |
| any key without Ctrl or Meta | | pass to xterm | `true` |
| IDE chord | `ideChordOpens(ev, …)` true | nothing here; the window-level listener opens the IDE | `false` (key is kept from the CLI) |
| Ctrl/Cmd+C | Shift held, or a selection exists | copy selection; clear the selection unless Shift was held; `preventDefault` | `false` |
| Ctrl/Cmd+Shift+V | | paste clipboard; `preventDefault` | `false` |
| anything else | | pass to xterm | `true` |

Notes:

- Ctrl+C without a selection falls through to xterm and is sent as `\x03` (SIGINT). After a copy the selection is cleared so a second Ctrl+C interrupts.
- Plain Ctrl+V / Cmd+V is not intercepted here; it goes to xterm's own handling (the browser `paste` event on xterm's textarea, which xterm turns into `term.paste`). Unverified in this repo whether Electron menu roles alter that.
- The IDE chord is Cmd+I on macOS and Ctrl+I elsewhere, without Shift or Alt (`src/renderer/src/ide/ideKeys.ts`). On Windows/Linux Ctrl+I is Tab to a shell, so the handler withholds it from the CLI only when this same keydown really opens the IDE: IDE not already open (`storeApi.getState().ideOpen`) and no full-window overlay above z-index 290 (`coveredAboveIde(document, window)`, `ideShortcutRules.ts`). On macOS Ctrl+I stays with the terminal.
- No other app shortcut is filtered here; `window`-level listeners elsewhere in the app see keydowns regardless of what this handler returns.

#### 6.4.3 Window-level shortcuts registered by terminal hosts

| Shortcut | Where | Action |
|---|---|---|
| Cmd/Ctrl + `=` or `+` | `PtyTerminalView.tsx:412-421`, `window` keydown | zoom in by 1 px |
| Cmd/Ctrl + `-` or `_` | same | zoom out by 1 px |
| Cmd/Ctrl + `0` | same | reset zoom to 12 px |
| `Escape` | `FullscreenTerminal.tsx:296-308`, `window` keydown | exit focus mode (`setFullscreen(null)`), unless the Add Agent or Edit Agent modal is open |

The zoom listener treats Ctrl and Meta the same on every platform and is installed once per mounted `PtyTerminalView`. The fullscreen Escape listener is on `window`, so Escape pressed inside the focused terminal both reaches the TUI (xterm sends `\x1b`) and exits focus mode.

### 6.5 Selection, copy and paste

#### 6.5.1 `terminalSelection.ts`

```ts
export function stripLeadingRail(line: string): string
export function sanitizeTerminalSelection(text: string): string
```

Rail characters: `▌▍▎▏▐▕` (selection:25). `LEADING_RAIL = ^([ \t]*)(?:[rail](?: |(?=\r?$)))+` (selection:29): leading indent, then one or more "rail followed by a space or end of line" runs; the replacement keeps only the indent. `sanitizeTerminalSelection` returns the input untouched when it contains no rail character; otherwise it splits on `\n`, strips each line, and rejoins.

Reason: Claude Code renders a markdown blockquote as `▎ text`; the rail is a real grid cell, so selecting the line copies it. Deliberately narrow: box-drawing verticals (`│`, `┃`) are not stripped because `tree`, `git log --graph` and framed tables use them; a rail not followed by a space (bar charts `▌▌▌▌ 40%`) is kept. `test/terminal-selection.test.cjs` pins: single and multi-line quotes, nested rails, preserved indent, CRLF preserved, block art and box drawing untouched, a mid-line rail untouched, a rail-only selection becoming empty.

#### 6.5.2 Copy paths (pool:330-340, 387-393, 401-405)

`copySelection()`: returns false with no selection. Otherwise sanitises `term.getSelection()` and, if non-empty, calls `window.cth.copyToClipboard(text)` (main-process clipboard via IPC `app:copyToClipboard`). It returns true even when the sanitised text is empty, so the gesture stays a copy and a right-click does not fall through to paste.

- Ctrl/Cmd+C with a selection: copy and clear the selection.
- Ctrl/Cmd+Shift+C: copy; the selection is kept.
- Right-click (`contextmenu` on the host): `preventDefault`; copy and clear if there is a selection, otherwise paste.

There is no copy-on-select. With the WebGL renderer there is no DOM text, so the browser's native copy cannot see the terminal; this is why copy is wired manually (pool:324-329).

#### 6.5.3 Paste paths (pool:341-360, 394-398, 599-604)

`pasteClipboard()`: no-op when `exited`. It reads the clipboard **synchronously** with `window.cth.readClipboardSync?.()` (`ipcRenderer.sendSync('app:readClipboardSync')`, `preload/index.ts:888-889`) and calls `term.paste(text)` if non-empty. If the sync bridge is absent or throws it falls back to `window.cth.readClipboard().then(t => t && term.paste(t))`.

The synchronous read is deliberate: dictation tools (muesli.works, Wispr Flow) stash the clipboard, write the transcript, send the paste key, and restore the old clipboard immediately. An async read returned after the restore, so the old clipboard was pasted and the dictated words were lost (pool:341-352).

Bracketed paste: `term.paste` wraps the text in `ESC[200~ … ESC[201~` when the program has enabled bracketed-paste mode (xterm behaviour). The `onData` handler strips those wrappers before updating its line model and treats a chunk containing `ESC[200~` as a paste, never as a submit (pool:474-483, section 11).

`pasteIntoTerminal(ptyId, text)` exposes `term.paste` for dictation.

Image paste: none. There is no clipboard image handling in the terminal layer.

#### 6.5.4 File drop (`PtyTerminalView.tsx:362-406`)

`onDragOver` calls `preventDefault` and sets `dropEffect = 'copy'` only when `dataTransfer.types` includes `'Files'`. `onDrop` maps each file through `window.cth.pathForFile(file)` (`webUtils.getPathForFile`), removes all control characters (`\x00-\x1f`, `\x7f`), backslash-escapes each of `\ space $ `` ` `` " ' ; | & < > ( ) { } [ ] * ? ! ~ #`, joins the paths with a space, appends a trailing space, and sends the result with `window.cth.writePty(ptyId, …)`. Control characters are removed because a newline would be delivered as Enter and auto-submit, and ESC would inject escape sequences. Without the handler Electron would navigate the window to the dropped `file://` URL. This is how an image reaches Claude Code: as a path token in the prompt.

### 6.6 Link detection and path activation

Files: `src/shared/terminalBufferLinks.ts` (120 lines), `src/shared/terminalPaths.ts` (400 lines), provider and activation in `terminalPool.ts:1262-1435`.

#### 6.6.1 Security model

Terminal text is agent output and is treated as hostile. Rules, all pinned by `test/terminal-link-activation.test.cjs` (which reads `terminalPool.ts` as source and counts occurrences):

- Every `activate` in the provider and the OSC 8 `linkHandler.activate` returns unless `event.metaKey || event.ctrlKey`. A plain click always goes to the TUI.
- A path only ever flows into `window.cth.statAbs` (metadata only), the IDE open action, or `window.cth.revealPath` (OS file browser). There is no "open with default app" verdict, so a printed `installer.dmg` cannot be executed by a click (`terminalPaths.ts:17-23`).
- URLs: `https://` only, opened through `window.cth.openExternal`, which re-checks in main. `openExternal` appears exactly once in the pool source.
- The path is stat'ed again on every click; hover results are never trusted (pool:1336).

#### 6.6.2 Logical lines (`terminalBufferLinks.ts`)

```ts
export interface LinkPoint { x: number; y: number }
export interface LinkRange { start: LinkPoint; end: LinkPoint }
export function terminalLogicalLine(buffer, row: number, cols: number, manualPaths = false):
  { text: string; manual: boolean; range(start: number, end: number): LinkRange | null }
export async function confirmedTerminalLine(buffer, row, cols, exists: (raw: string) => Promise<boolean>)
export function rangesOverlap(a: LinkRange, b: LinkRange): boolean
export function createTerminalMouseLinkGate(defer?: (run: () => void) => unknown):
  { observe(event: { metaKey: boolean; ctrlKey: boolean }): void; forward(data: string): boolean }
```

`terminalLogicalLine` joins buffer rows into one logical line and keeps a per-character map back to cell coordinates (1-based `x`/`y`, as xterm's link ranges expect). A row joins the row above when any of these hold (links:31-51):

1. **Soft wrap**: `line.isWrapped`.
2. **URL broken by the TUI** (`urlBefore`): the row above and this row start at the same column, the row above reaches within 3 cells of the right edge (`a.last >= cols - 3`), this row consists only of link characters (`/^[A-Za-z0-9%&=._~:/?#@!$'()*+,;-]+$/`), and the row above either ends with `https?://\S+` or is itself a link-only row that joins upward (recursion capped at 32). Added because agy prints its Google sign-in link as rows of terminal width minus two, each a hard line, so a click opened only the first row.
3. **Manually wrapped path** (`manualBefore`, only when `manualPaths` is true): same start column for both rows, that column at most 8, the row above reaches within 17 cells of the right edge, the row above starts with `/`, `~/` or a drive prefix and ends with a path separator, and this row looks like a filename continuation ending in an extension (optionally `:line[:col]`) or a separator.

At most 32 rows are joined in each direction (`maxRows = 32`); if the line would continue beyond that, an empty result is returned. For manually joined rows the leading indent of the continuation and the trailing padding of the previous row are excluded. A blank last cell before a double-width character that wrapped to the next row is skipped (links:72). `range(start, end)` returns the cell range for a half-open character span or null.

`confirmedTerminalLine` first builds the line with `manualPaths = true`. If the result used a manual path join (`manual`), it asks `exists(candidate.text.trim())`; if the whole joined text does not exist on disk it rebuilds without manual joins. A guessed join is used only when the disk confirms it.

`rangesOverlap` compares two cell ranges in reading order.

#### 6.6.3 Mouse link gate (links:103-120, pool:232-239, 463)

Problem: with a mouse-reporting TUI, a Cmd/Ctrl+click is both seen by xterm's linkifier and sent to the TUI as a mouse report, and the TUI may repaint or move the target before mouseup.

`createTerminalMouseLinkGate()` keeps a `modified` flag. `observe(event)` (called from capture-phase `mousedown`, `mouseup`, `mousemove` listeners on the host, without stopping propagation) sets `modified = metaKey || ctrlKey` and schedules a `setTimeout(0)` that clears it unless a newer event arrived. `forward(data)` returns false, and the pool's `onData` drops the data, only when `modified` is set **and** the data is exactly one mouse report frame: SGR `ESC[<b;x;y(M|m)`, urxvt `ESC[b;x;yM`, or X10 `ESC[M` plus three bytes. Typing, paste and terminal replies always pass.

#### 6.6.4 Token matching (`terminalPaths.ts`)

```ts
export type PathAction = 'preview' | 'edit' | 'reveal';
export function pathTokenMatcher(): RegExp
export function urlTokenMatcher(): RegExp
export function stripUrlToken(raw: string): string
export interface TerminalLinkSpan { kind: 'url' | 'path'; token: string; raw: string; start: number; end: number; line?: number; column?: number }
export function terminalLinkSpans(text: string): TerminalLinkSpan[]
export interface SpacedPathSpan { start: number; candidates: string[] }
export function spacedPathSpans(text: string): SpacedPathSpan[]
export async function confirmSpacedPath(span, exists): Promise<{ path: string; start: number; end: number; line?: number; column?: number } | null>
export interface TerminalPathReference { path: string; line?: number; column?: number }
export function terminalPathReference(raw: string): TerminalPathReference | null
export function stripPathToken(raw: string): string
export function isPathToken(token: string): boolean
export function classifyPathToken(token: string): PathAction
```

Regexes:

- Path token (paths:91): `/(?:[A-Za-z]:[\\/])?[\p{L}\p{N}_@.~/\\+()[\]-]*[\p{L}\p{N}_@~/\\+()[\]-]\.[\p{L}][\p{L}\p{N}_-]*(?::\d+(?::\d+)?)?(?:#L\d+(?:C\d+)?)?/gu`. The extension must start with a letter, which excludes `v0.4.5`, `1.5`, `electron 43.0`. The optional drive group exists because `:` cannot be in the body class without swallowing `:line`.
- URL token (paths:115): `/https:\/\/[^\s<>"'`{}|\\^]+/gi`. `http://` is deliberately not matched because the opener refuses it.
- URL trailing prose (paths:122): `/["'`>,.;:!?]+$/`.

`stripUrlToken` removes trailing prose punctuation, removes a trailing `)` or `]` only when the URL has more closers than openers (so `/wiki/Foo_(bar)` survives), repeats until stable, and lower-cases the scheme.

`terminalLinkSpans(text)` runs these passes in order; each pass skips ranges already occupied by an earlier pass, and the result is sorted by start (paths:174-251):

1. Markdown links `[label](target)` with balanced parentheses in the target. An `https://` target becomes a URL span covering the whole markdown text; otherwise the target is tried as a path.
2. Balanced parenthesised groups `(…)`: the content is tried as a path. For Codex, which renders markdown links as `Label(path:line)`.
3. Any `scheme://…`: `https` becomes a URL span (after `stripUrlToken`, and only if something follows the scheme); `file:` is tried as a path; every other scheme's range is reserved and produces nothing.
4. Quoted strings in matching backticks or quotes: the content is tried as a path.
5. The path-token regex.
6. Extensionless paths that start with `~/`, `/` (not `//`), a drive prefix, `./` or `../`.
7. Bare well-known names: `README`, `Makefile`, `Dockerfile`, `LICENSE`, or a dotfile, each bounded by whitespace or quotes, with optional location suffix.

A path candidate is kept only if `terminalPathReference` parses it and `isPathToken` accepts the parsed path.

`terminalPathReference(raw)` (paths:330-362): unwraps one layer of surrounding backticks, quotes, `<>`, `()`, `[]`, trailing `,.;` and unbalanced brackets; rejects empty strings and any control character. For `file:` URIs it requires protocol `file:`, hostname empty or `localhost`, no query string, and a hash only of the form `#L<n>[C<n>]`; the location is split off before percent-decoding (so `%23L2` stays part of the filename), and `/C:/…` loses its leading slash. For non-file strings that look like `scheme:rest` (and are not a Windows drive), it is accepted only when `rest` is `line[:col]` and the part before the colon is itself a path token (`README.md:12`, `Dockerfile:4:2`). A trailing `:line[:col]` or `#L<line>[C<col>]` is parsed into `line`/`column` (column defaults to 1; values above 1 000 000 000 are rejected) and removed from `path`.

`isPathToken(token)` (paths:377-382): with no extension, true if the token contains a separator or is one of the bare well-known names; with a known extension (preview, edit, or image per `@shared/imageTypes`), true; with an unknown extension, true only if it contains a separator.

`classifyPathToken(token)` (paths:394-400): `md`/`markdown` → `'preview'`; image → `'reveal'`; an extension in `EDIT_EXTS` (the list at paths:43-60: source, shell, markup/style, data/config, plain-text extensions) → `'edit'`; everything else → `'reveal'`.

Paths with spaces (paths:253-312): `spacedPathSpans(text)` returns guesses. Inside one pair of backticks/quotes an absolute path containing a space yields one candidate. For bare text, at each position that starts a word (start of line or after whitespace, `(` or `=`) and begins an absolute path, `./`, `../` or `name/`, the rest of the line up to a quote, pipe, two or more spaces or a tab is split on spaces, and candidates are built from the first `n` words for `n` from `min(words, SPACED_MAX_WORDS + 1 = 9)` down to 2, longest first, each with trailing prose punctuation removed. `confirmSpacedPath(span, exists)` returns the first (longest) candidate whose parsed path exists. The single first word is never a candidate. `test/terminal-paths.test.cjs` covers classification, version-string rejection, wrapping removal, `:line`, Windows/home/absolute forms, URL matching and overlap ordering.

#### 6.6.5 Provider (`registerMarkdownLinkProvider`, pool:1352-1435)

`term.registerLinkProvider({ provideLinks(bufferLineNumber, callback) })`:

1. `confirmedTerminalLine(term.buffer.active, bufferLineNumber - 1, term.cols, exists)` where `exists(raw)` parses the text, resolves it (below) and calls `existsWhole`.
2. Empty text → `callback(undefined)`.
3. For each span from `terminalLinkSpans(text)`: map to a cell range; skip spans whose range does not include the requested buffer line. URL spans get a link whose `activate` calls `openTerminalUrl(url)`. Path spans are resolved with `resolvePathCandidate`; unresolvable ones are skipped; the link's `activate` calls `activatePath(abs, classifyPathToken(token), location)`. All links use `decorations: { underline: true, pointerCursor: true }`.
4. If `spacedPathSpans(text)` is non-empty, each is confirmed against the disk in parallel; every confirmed hit removes the plain links that overlap its range and adds its own link. The final list is sorted by position. If confirmation rejects, the plain links are returned.

`resolvePathCandidate(ptyId, raw)` (pool:1278-1287): null unless `isPathToken`. Absolute (`/…`), home (`~/…`) and drive paths are returned as-is. A relative path is joined as `` `${cwd}/${p without leading ./}` `` using the `cwd` of the store agent whose `ptyId` matches; null when the store is not loaded or the agent is not found. Note that `~` is not expanded in the renderer (main's `fs:statAbs` must do it; unverified) and the join uses `/` on every platform.

`existsWhole(abs)` (pool:1290-1299): `window.cth.statAbs(abs)` cached in a module-level `Map<string, { at, yes }>` for 5 000 ms; the whole cache is cleared when it exceeds 500 entries.

#### 6.6.6 Activation (pool:1316-1350)

- `openTerminalUrl(url)`: `window.cth.openExternal?.(url)`; on `!res.ok` or a throw, show the toast `terminal.pathLinkFailed` with tone `bad`.
- `activateTerminalUri(ptyId, uri)` (OSC 8 links): an `https://` URI is opened as a URL. Anything else must parse with `terminalPathReference` and resolve, or the failure toast is shown; no other scheme or remote `file://` host is accepted.
- `activatePath(abs, action, location?)`: `window.cth.statAbs(abs): Promise<{ exists: boolean; isFile: boolean; path: string }>`. Not existing → failure toast. If `action === 'reveal'`, or the target is not a file, or no agent owns the path (`ownerOfPath(state.agents, hit.path)` from `@/ide/ownerOfPath`) → `window.cth.revealPath(hit.path)`. Otherwise → `state.openFileInIde(hit.path, location)`. Both `'preview'` and `'edit'` take the IDE branch; the pool does not distinguish them further (the IDE decides how to show markdown; outside this scope).

### 6.7 OSC and CSI handling, theme signalling, shared helpers

#### 6.7.1 OSC 10 / OSC 11 colour queries (pool:407-431, `termColor.ts`)

`term.parser.registerOscHandler(10, …)` and `(11, …)`. The handler:

- returns false (lets xterm handle it) unless the payload is exactly `?`; a set request is not handled;
- returns true and writes nothing when `exited`;
- reads the colour from `term.options.theme ?? theme` (`foreground` for 10, `background` for 11), parses it with `parseHexColor`; if it cannot be parsed returns false and stays silent;
- otherwise writes `ESC ] <10|11> ; rgb:RRRR/GGGG/BBBB ESC \` with `window.cth.writePty(ptyId, reply, false)` (third argument `wake = false`: a reply must not wake a sleeping engine).

`termColor.ts`:

```ts
export function parseHexColor(hex: string): [number, number, number] | null   // #rgb or #rrggbb, case-insensitive, trimmed
export function oscColorBody(rgb: [number, number, number]): string           // `rgb:${hh}${hh}/…`, each byte doubled (0x1a → 1a1a)
export function isDarkBackground(hex: string): boolean                        // Rec.601 luma 0.299r+0.587g+0.114b < 128; unparseable → true
```

Reason: with no OSC handler the query went unanswered and OpenCode fell back to its light default, painting near-white panels in a dark window (`test/osc-color-reply.test.cjs`). An unparseable colour yields silence rather than a guess.

Other OSC codes (window title 0/2, OSC 4 palette, OSC 52 clipboard, OSC 7 cwd) have no handlers in this layer. OSC 8 hyperlinks are handled by xterm and routed through the constructor's `linkHandler`.

#### 6.7.2 DEC private mode 2031 (theme-change notifications) (pool:129-150, 433-457)

- `registerCsiHandler({ prefix: '?', final: 'h' })`: if the parameters include 2031, set `entry.themeNotify = true`, immediately send the current theme (derived from the terminal's background with `isDarkBackground`), and log `[theme] <ptyId> enabled theme-change notifications (DEC 2031)`. Returns false so xterm still processes the mode.
- `registerCsiHandler({ prefix: '?', final: 'l' })`: 2031 clears `themeNotify`. Returns false.
- `notifyThemeChange(ptyId, theme)` writes `ESC [ ? 997 ; 1 n` for dark or `ESC [ ? 997 ; 2 n` for light with `writePty(…, false)`; only to entries that are not exited and opted in.
- `notifyThemeChangeAll(theme)` iterates every pooled terminal (not only the visible one) and logs how many were told. Callers: the title-bar theme toggle (`App.tsx:165`) and the focus-mode theme button (`FullscreenTerminal.tsx:388`). Both also call `window.cth.updateConfig({ terminalTheme: next })`.

`themeNotify` is not cleared by `resetTerminal` or `onPtyRelaunch`, so a respawned program that never enables 2031 will still receive unsolicited `CSI ? 997 ; n n` on the next theme flip until it sends `CSI ? 2031 l` (xterm's `reset()` does not call the registered `l` handler). This is a latent bug.

#### 6.7.3 TUI theme hint (main process, pinned by `test/tui-theme-hint.test.cjs`)

Outside the renderer but part of the same contract: at spawn, `HiveManager.ensureAgent(agent, { theme })` sets `COLORFGBG` to `0;15` for light and `15;0` for dark, omits it when no theme is passed, writes `options.tui.transparent = true` into the per-agent `crush.json` (only when the proxy bridge bound a port), and for OpenCode sets `OPENCODE_CONFIG_DIR` to a per-agent directory containing `tui.json` and `opencode.json` with `theme: 'system'`. Nothing is written to the user's own `~/.config`. `COLORFGBG` only says light or dark; OSC 11 carries the actual colour (pool:417-419).

#### 6.7.4 Theme object

`PtyTerminalView` builds the xterm theme with `xtermTheme(appTheme, provider)` from `src/renderer/src/design/surfaceTheme.ts:116-127`: `background`, `foreground`, `cursor`, `cursorAccent` (= background), `selectionBackground`, `selectionForeground` (= foreground) are read from the resolved `--cth-*` CSS tokens, plus sixteen ANSI colours from a per-theme table (`OFFICE_LIGHT`, `OFFICE_DARK`, surfaceTheme:72-89). One provider override: for `provider === 'grok'` in the light theme, `brightWhite` is set to the terminal background, because Grok's light theme fills its background with palette slot 15 (surfaceTheme:109-113).

#### 6.7.5 `src/shared/terminalReport.ts`

```ts
export function isTerminalReport(data: string): boolean
// /^(?:\x1b\[(?:[?>=]?[0-9;:]*[cn]|[0-9]+;[0-9]+R|\?[0-9;]*u|[IO])|\x1b\](?:4|10|11);[^\x07]*(?:\x07|\x1b\\))$/
```

True when `data` is exactly one terminal-generated reply: device attributes / device status (`CSI [?>=] … c|n`), cursor position (`CSI r;c R`), kitty keyboard query reply (`CSI ? … u`), focus in/out (`CSI I`, `CSI O`), or an OSC 4/10/11 colour reply. Used in the pool's `onData` (pool:464-465): a report from an exited terminal is dropped, and a report is written with `wake = false` so that xterm answering queries while painting a saved sleep screen does not start a sleeping engine.

#### 6.7.6 `src/shared/terminalWorkOrder.ts`

```ts
export interface TerminalWorkOrder { id: string; from: string; act: string; subject: string; body: string; requiresReply: boolean; createdAt: string }
export function terminalWorkOrderPrompt(msg: TerminalWorkOrder): string
```

Builds the text typed into the terminal of an agent whose engine cannot drain a hive inbox (every engine except Claude Code). Lines joined with `\n`: `WORK ORDER FROM HIVE`, `Message: <id>`, `From: <from>`, `Subject: <subject>`, `Act: <act>` plus ` (reply expected)` when `requiresReply`, `Issued: <createdAt>`, blank, body, blank, `Notes:` and three fixed note lines (workOrder:17-31). The only caller is `useHive.ts:876`, which enqueues it on the agent's message queue.

### 6.8 Font sizing (`terminalFontSize.ts`)

```ts
export const DEFAULT_TERMINAL_FONT_SIZE = 12;
export const MIN_TERMINAL_FONT_SIZE = 8;
export const MAX_TERMINAL_FONT_SIZE = 40;
export function getTerminalFontSize(): number
export function setTerminalFontSize(next: number): number   // rounds, clamps, persists, notifies; no-op when unchanged
export function useTerminalFontSize(): number               // useSyncExternalStore
```

- One app-wide value held in a module variable, loaded at import time from `localStorage['cth.ptyFontSize']` (integer within 8..40, else 12) and written back on every change (fontSize:17-43).
- It is global, not per terminal. Subscribers: `PtyTerminalView` (applies it to xterm and refits), `FullscreenTerminal` (`rosterScale(zoom)` scales roster name, group, note and portrait sizes; the note editor's font is `min(zoom, 14)`), and the message composer (outside this scope).
- Controls: Cmd/Ctrl +/-/0 (4.3) and three header buttons in `PtyTerminalView` (`−`, `<n>px` reset, `+`; the outer two are disabled at the limits). Step is 1 px.
- Inconsistency: `acquireTerminal`'s own default font size is 14 (pool:154), used when a terminal is first created by a caller that passes none (`App.tsx:325-327` pre-warms every agent's terminal with no arguments; the CLI card hooks do the same). The view overwrites it with the shared size on attach, so an unopened pre-warmed terminal is constructed at 14 px while the app default is 12 px. This is harmless for an unopened terminal (its grid is set from the process, not from pixels) but is a trap.

### 6.9 Arabic / RTL rendering and IME

Files: `src/renderer/src/terminal/arabicSetting.ts`, `arabicJoiner.ts`, `arabicSpacingFix.ts`, `useArabicTerminalSync.ts`; pool:1008-1089; CSS in `src/renderer/src/design/global.css:211-265`.

#### 6.9.1 The recipe

xterm.js has no bidi support (xtermjs/xterm.js#701) and the WebGL renderer paints one glyph per cell. Arabic mode therefore consists of four parts:

1. **DOM renderer.** `leaseWebglRenderer` returns early when the setting is on (pool:936), so rows are real DOM text.
2. **Character joiner** (`arabicJoiner.ts`). `term.registerCharacterJoiner(arabicJoinRanges)` makes each Arabic phrase one span, so the browser shapes it (contextual forms, lam-alef ligatures, marks).
3. **CSS**, scoped to the `cth-bidi` class the pool adds to the host (`global.css:239-242`): `.xterm-rows > div { unicode-bidi: plaintext !important }` (each row takes its base direction from its first strong character) and `.xterm-rows > div > span { display: inline !important; unicode-bidi: normal !important }` (inline-block spans are atomic to the bidi algorithm).
4. **Letter-spacing fix** (`arabicSpacingFix.ts`). xterm's DOM renderer sets `letter-spacing` on each span so its width is an exact number of cells; on a joined Arabic phrase that stretches the letters apart, and browsers disable cursive joining on text with letter-spacing. A `MutationObserver` on the host forces `letter-spacing: normal` on any `<span>` whose text contains Arabic.

Known trade-off: the block cursor is drawn at the logical cell offset counted from the left, so on an RTL row it is not where the next glyph appears (joiner:21-23).

Separately, when the app language is RTL, `<html dir="rtl">` would be inherited by xterm; `global.css:261-265` pins `.xterm`, `.xterm-viewport`, `.xterm-screen`, `.xterm-rows` and the width-measure container to `direction: ltr` so the cell grid is not mirrored. Also in `global.css:217-222`: `font-variant-ligatures: none` and `font-feature-settings: "liga" 0, "clig" 0, "calt" 0` on `.xterm`, `.xterm-rows` and the measure container (xtermjs/xterm.js#5156, ligatures break per-character width measurement).

#### 6.9.2 Joiner algorithm (`arabicJoiner.ts`)

```ts
export function isArabicCp(cp: number): boolean
// U+0600–06FF, U+0750–077F, U+FB50–FDFF, U+FE70–FEFF
export function arabicJoinRanges(text: string): [number, number][]
```

Scan the row text. At each Arabic code unit start a range; extend while the next character is Arabic (advancing `lastArabic`) or is in the glue set `' ,.:;()«»،؛؟!ـ-—'` (joiner:35); stop at anything else. Emit `[start, lastArabic)` only if it is longer than one character, so trailing glue is excluded and a lone Arabic letter produces no range. A row with no Arabic produces no ranges, which is the inertness guarantee tested in `test/arabic-terminal.test.cjs`. The check uses `charCodeAt`, so only BMP code points are considered (all listed blocks are BMP).

#### 6.9.3 Setting (`arabicSetting.ts`)

- Storage key: `localStorage['cth.arabicTerminal']`, values `'1'` (forced on), `'0'` (forced off), absent (follow the app language).
- `isArabicTerminalEnabled(): boolean` = `override ?? isRtlLanguage(i18n.language)`; read live on every call.
- `isArabicTerminalFollowingLanguage(): boolean` = `override === null`.
- `setArabicTerminalEnabled(next: boolean): void` always writes the override.
- `clearArabicTerminalOverride(): void` removes it.
- It never reads the OS locale (`navigator.languages`); pinned by the test.

#### 6.9.4 Applying and switching (pool:1020-1089, `useArabicTerminalSync.ts`)

- `enableArabicRendering(entry)`: add class `cth-bidi` to the host, register the joiner, attach the spacing fix, store both handles in `entry.arabic`, and after `document.fonts.ready` self-assign `term.options.fontFamily` to force a re-measure (terminals open before web fonts load). Must run after `term.open()`; registering a joiner on an unopened terminal throws.
- `disableArabicRendering(entry)`: remove the class, `deregisterCharacterJoiner`, disconnect the observer.
- First attach: enabled inside `attachTerminal` if the setting is on (pool:1111).
- `notifyArabicTerminalChangeAll()`: for every opened, non-exited entry whose state differs from the setting: turning on releases the WebGL lease and enables; turning off disables and sets `needsRendererRepaint` (WebGL is not re-leased until the next attach); then `repaintTerminalAfterRendererLoss`. Terminals are upgraded in place, never rebuilt, because the scrollback exists only in xterm's buffer.
- `useArabicTerminalSync()` is mounted once in `App.tsx:146`. It re-evaluates the setting when `i18n.language` changes and calls `notifyArabicTerminalChangeAll()` when the effective value flips; it skips its first run. The Settings toggle calls the same function (stated in the pool comment; the Settings component is outside this scope).

#### 6.9.5 IME guard

`src/shared/imeGuard.ts` exports `isComposingKey(e): boolean`, true when `(e.nativeEvent ?? e).isComposing === true` or `keyCode === 229` (`test/ime-guard.test.cjs`). It is used by React text inputs that act on Enter (`MessageQueueComposer`, `CommandBar`, `AskMeTab`, `AgentNameEditor`, `AgentControlStrip`, `CommandCenterPanel`, `MemoryPanel`, `RealtimeMichaelToggle`, `CostHud`) so that the Enter which confirms an IME candidate does not submit. **The terminal layer does not use it.** IME composition inside the terminal is left entirely to xterm's own composition helper; the pool's custom key handler does not check `isComposing`, so a Shift+Enter pressed during composition would be turned into `ESC CR` (unverified whether any IME produces that combination).

### 6.10 `ansiText.ts`

```ts
export function stripAnsi(chunk: string): string
export const MAX_CARRY = 256;
export function createAnsiStripper(): (chunk: string) => string
```

Purpose: turn raw pty output into plain text for the pty stream parser (`usePtyParser.ts:55`), which feeds thought bubbles, desk cards and status inference. It is not used for rendering the terminal. (Main has a different `stripAnsi` in `src/shared/cliLogin.ts:70` for the login watcher; the two are not shared.)

`stripAnsi` applies, in order (ansi:16-28):

1. `ESC [ n C` (cursor forward) → `n` spaces (default 1, capped at 80). TUIs use cursor-forward in place of spaces already on screen; deleting it fused words (issue #141).
2. OSC strings `ESC ] … (BEL | ESC \)` → removed.
3. Any CSI `ESC [ params intermediates final` → removed.
4. Charset selects `ESC ( X` / `ESC ) X` → removed.
5. Any remaining two-byte escape `ESC x` → removed.

`createAnsiStripper()` returns a stateful function for a stream: it finds the last `ESC` in `carry + chunk`; if the tail from there is an unfinished sequence (`/^\x1b(?:\[[0-9;:?]*[ -/]*|\][^\x07\x1b]*|[()])?$/`) and at most `MAX_CARRY` (256) characters, the tail is held and prepended to the next chunk. A longer unfinished tail is flushed through `stripAnsi`. `test/ansi-text.test.cjs` covers each escape family, split SGR/CUF/OSC/charset sequences, and the bounded carry.

### 6.11 Renderer-side automation gate (`terminalAutomation.ts` and the pool's input model)

Nothing in this layer watches terminal **output** and types in response. What exists is a model of the **input line** built from the user's keystrokes, plus one read of the rendered prompt row, used to decide whether automated message delivery (the message queue in `useHive.ts` and main's autosend, both outside this scope) may type into a terminal. Output-driven behaviours in scope are limited to auto-follow scrolling (1.5), the OSC/CSI replies (section 7) and the "starting" label (12.2).

#### 6.11.1 Keystroke model (`term.onData`, pool:462-523)

For each chunk xterm emits:

1. Drop it if the mouse link gate says so (6.3).
2. If `exited` and the chunk is a terminal report, drop it.
3. `window.cth.writePty(ptyId, data, !isTerminalReport(data))`. Note: non-report keystrokes are still sent to main after exit; comments elsewhere (pool:261-263, 1221-1222) say `exited` drops keystrokes, which is no longer what this code does.
4. `data === '\x1b'` (lone Escape) or `'\x03'` (Ctrl-C): release the picker latch and clear `lineBuf`.
5. `data === '\x15'` (Ctrl-U): clear `lineBuf`.
6. Remove bracketed-paste wrappers; `pasted = data.includes('\x1b[200~')`.
7. Walk the characters: `\r` or `\n` → take `t = lineBuf.trim()`, clear `lineBuf`, release the picker latch if set, then set the latch (`automationBlocked = true`, `automationBlockedAt = now`) if `opensInteractiveTerminalUi(t)`, and if `t.length >= 2` call `entry.onPrompt?.(t)` and mark `submitted`; `\x7f` or `\b` → drop the last character; `\x1b` → stop processing the rest of the chunk (arrow keys and other escape sequences); any character `>= ' '` → append.
8. If `submitted && !pasted`: `window.cth.trackMessageSent('terminal')` (the one analytics event this layer can cause; it carries only the surface name). A paste is never a submit, because xterm rewrites pasted newlines to `\r` and a five-line paste would otherwise count as five messages.
9. `inputDirty = lineBuf.length > 0`; if dirty, `inputDirtyAt = now`.

Shift+Enter bypasses `onData` (it is written directly in the key handler), so it does not submit in the model.

#### 6.11.2 Picker detection (`terminalAutomation.ts:1-30`)

`opensInteractiveTerminalUi(input)` is true when the trimmed, lower-cased input contains no whitespace and is one of: `/model`, `/reasoning`, `/permissions`, `/permission`, `/provider`, `/settings`, `/config`, `/experimental`, `/experiments`, `/hooks`, `/mcp`, `/apps`, `/plugins`, `/resume`, `/sessions`. A command with an argument (`/model sonnet`) opens no picker and must not latch; matching the first token used to latch forever.

The latch is released by Enter, a lone Escape or Ctrl-C typed in that terminal, by `dismissTerminalPicker` (the composer's button; sends `\x1b`), by `resetTerminal`, or by expiry after `STALE_PICKER_MS = 1 800 000` ms (30 minutes). Automation never sends Escape itself. Release sets `automationSettleUntil = now + 500`.

#### 6.11.3 Gate

```ts
export const STALE_PICKER_MS = 1_800_000;
export interface TerminalAutomationState { exited: boolean; pickerOpen: boolean; inputDirty: boolean; settleUntil: number; inputDirtyAt?: number; pickerOpenedAt?: number }
export function opensInteractiveTerminalUi(input: string): boolean
export function shouldFollowTerminalOutput(viewportY: number, baseY: number): boolean   // baseY - viewportY <= 1
export function settleDraft(entry: { lineBuf: string; inputDirty: boolean }, lineHasText: boolean | null): boolean
export function isStaleTerminalPicker(state, now = Date.now()): boolean
export type TerminalAutomationBlock = 'exited' | 'picker' | 'draft' | 'settling' | null;
export function terminalAutomationBlock(state, now = Date.now()): TerminalAutomationBlock
export function canAutomateTerminal(state, now = Date.now()): boolean
```

`terminalAutomationBlock` priority: `'exited'` → `'picker'` (latched and not stale) → `'draft'` (`inputDirty`) → `'settling'` (`now < settleUntil`) → `null`. A draft never expires (it used to expire after 30 minutes; the queued message was then typed after the user's text and both went to the agent as one prompt; automation:38-42).

The pool builds the state in `automationStateOf` (pool:835-847). Before reporting `inputDirty` it calls `settleDraft(entry, promptLineHasText(entry, now))`:

- `promptLineHasText` (pool:686-700) returns null when the terminal is not opened, is exited, or the last keystroke was less than `ECHO_GRACE_MS = 1000` ms ago (the echo may not have landed yet). Otherwise it reads the buffer row at `baseY + cursorY`, `translateToString(true)`, removes prompt chrome with `PROMPT_CHROME = /[─-╿\s>❯$#|]/g` (box-drawing U+2500–U+257F, whitespace, `>`, `❯`, `$`, `#`, `|`), and returns whether anything is left.
- `settleDraft` clears `lineBuf` and `inputDirty` permanently only when the screen reads **empty**. "Has text" or "unknown" leaves the keystroke model in charge. The asymmetry is deliberate: a wrong "empty" lets automation type into the user's draft; a wrong "has text" only delays a queued message.

Consumers: `isTerminalAutomationSafe` (false also while a CLI-missing or CLI-setup card owns the terminal; true when there is no pooled terminal), `terminalAutomationBlockFor` (the composer shows the reason), `hasTerminalDraft` / `useHasTerminalDraft` (the "typing" badge), `answerTerminalProbe` (main's autosend). `clearTerminalDraft` sends `\x15`, returns the discarded `lineBuf` so the caller can park it, resets the draft model, deliberately leaves the picker latch set, and sets `automationSettleUntil = now + 300`.

#### 6.11.4 Test drift

`test/terminal-automation.test.cjs:7-16` imports `isStaleTerminalDraft` and `STALE_INPUT_MS`, which `terminalAutomation.ts` no longer exports, and two of its tests assert that a draft expires after 30 minutes. Those tests describe the previous behaviour and cannot pass against the current module (not run here; conclusion from reading both files). `settleDraft` has no test in that file.

### 6.12 Terminal hosts

#### 6.12.1 `FullscreenTerminal.tsx` ("focus mode")

Mounted by `App.tsx:624` as `{fullscreenAgentId && <FullscreenTerminal config={config} />}`.

Props: `{ config?: HarnessConfig | null }` (only used by `useRestoreTeam` to rebuild a spawn command for old saved agents).

Store reads: roster agents through `agentSliceHook(['isGod','cwd','project','name','ptyId'])` (a pty chunk does not re-render the roster), `restorableAgents`, `fullscreenAgentId`, `setFullscreen`, `select`, `setAddAgentOpen`, `addAgentOpen`, `updateAgent`, `reorderAgents`, and via `getState()`: `refocusFullscreen`, `removeRestorableAgent`, `setIdeOpen`. The focused agent is read whole with `useAgent(fullscreenAgentId)`. `SidebarRow` reads `setAgentNote`, `renameAgent`, `openTaskDetail`; `Header` reads `archiveAgent`.

`window.cth` calls: `gitMainRepo(cwd)` (repo grouping), `updateConfig({ terminalTheme })`, `historyAdd({ agentId, cwd, text })`, `openTerminalAt(path)`, `killPty(ptyId)`.

Local state: `editAgentOpen`, `dragId`, `overId`, `rosterCollapsed` (persisted in `localStorage['cth.fullscreen.rosterCollapsed']` as `'1'`/`'0'`), `renameReq`, `noteReq` (counters per agent id that rows answer). Module-level caches: `repoRootByCwd: Map<string, string | null>` and `repoLookupsInFlight: Set<string>` (one `git:mainRepo` call per distinct cwd, ever; failures and non-repos are cached as null, because retrying spawned `git rev-parse` continuously).

Layout (fs:333-642):

- Root: `position: fixed; inset: 0; z-index: 250`, column flex, `padding-top: 36px`.
- Title bar: absolute, 36 px high, drag region, `padding-left: 96px` (room for macOS traffic lights), text `MUNDER DIFFLIN · FOCUS MODE`, then four 28x28 buttons in a no-drag group: roster toggle, theme toggle, settings (dispatches the `cth:open-settings` window event), exit focus mode.
- Body: row flex. Left `<aside>` of width `clamp(232px, 14vw, 340px)`, unmounted (not hidden) when collapsed: an "add agent" button, a scrolling roster (god agents first with no header, then groups keyed by absolute repo root and labelled by its basename or the agent's `project`), and a bottom block for restoring last session's team. Right pane (`padding: 12px; gap: 10px`): for a god agent, `<CommandCenterPanel agent fullscreen />`; otherwise `<Header>`, optional `<EditAgentModal>`, `<AgentControlStrip>`, then a column with `<PtyTerminalView … fullscreen />` (flex 1) above `<MessageQueueComposer agent />`.

The terminal element:

```tsx
<PtyTerminalView
  key={terminalInstanceKey(agent.ptyId, agent.terminalGeneration)}
  ptyId={agent.ptyId}
  provider={agent.provider}
  onStreamData={parser}                         // usePtyParser(agent.id)
  onUserPrompt={(t) => { updateAgent(agent.id, { lastPrompt: t });
                         if (t.trim().toLowerCase() === '/clear') updateAgent(agent.id, { contextTokens: 0, contextLimit: undefined, progress: 0 });
                         void window.cth.historyAdd({ agentId: agent.id, cwd: agent.cwd, text: t }); }}
  onToggleFullscreen={() => setFullscreen(null)}
  fullscreen
/>
```

Effects and timers:

- Roster change → re-fit the focused terminal: on change of the joined agent-id list or the focused pty id, double `requestAnimationFrame` then `reflowTerminal(ptyId)`, and again after 240 ms (fs:286-293). Adding or removing an agent changes the layout but nothing else would re-fit.
- `window` keydown Escape → exit (4.3).
- Re-homing: if the focused agent is missing or has no `ptyId`, call `refocusFullscreen(next?.id ?? null)` with the first other agent that has a pty (fs:319-324). Uses `refocusFullscreen`, not `setFullscreen`, so the user's focus-mode preference is not overwritten. The component renders null in that state.
- `Header.openTerminal`: status resets to idle after 1 500 ms.
- `Header.onKill`: `confirm(...)`, `window.cth.killPty`, `disposeTerminal(ptyId)`, `archiveAgent(id)`.
- Each roster row polls `useHasTerminalDraft(ptyId)` every second and uses `useTaskLedger(10_000)`.

Focus handling: the component does not move keyboard focus itself. Clicking a roster row calls `select(id)` and `setFullscreen(id)`; the context-menu "Message" entry additionally calls `requestComposerFocus(id)`. The terminal receives focus only when the user clicks in it (xterm's own behaviour). There is no `term.focus()` call anywhere in the three hosts or the pool.

The roster row (`SidebarRow`, fs:658-1032), note popover (portal to `document.body`, z-index 449/450) and header buttons are general UI and are only summarised here.

#### 6.12.2 `PtyTerminalView.tsx`

```ts
export interface PtyTerminalViewProps {
  ptyId: string;
  onStreamData?: (chunk: string) => void;   // every normalised pty chunk
  onUserPrompt?: (text: string) => void;    // trimmed submitted line (>= 2 chars)
  onToggleFullscreen?: () => void;          // with `fullscreen`, renders the exit button
  fullscreen?: boolean;
  embedded?: boolean;                       // no outer padding/border
  provider?: string;                        // only 'grok' changes the theme
  shown?: boolean;                          // default true; false = view mounted under a hidden tab
}
export function noOutputYet(entry: TerminalEntry): boolean
export function PtyTerminalView(props): JSX.Element
```

Used by `FullscreenTerminal.tsx:619`, `AgentDetailPanel.tsx:255` and `CommandCenterPanel.tsx:290`, always keyed by `terminalInstanceKey`. The docked panels do not render the view for an agent that is currently in focus mode (`AgentDetailPanel.tsx:94`, `CommandCenterPanel.tsx:119`), so one pty is never attached to two views on purpose; the `detachTerminal` parent check covers the transition.

Hooks and store: `useTerminalFontSize()`, `useCliMissing(ptyId)`, `useCodexCard(ptyId)`, `useCliLogin(ptyId)`, `useAppTheme()`, `useStore(s => s.agents.find(a => a.ptyId === ptyId)?.name ?? '')`, `useTranslation()`. Local state: `starting: boolean`. Refs hold the latest callbacks, font size, theme and `shown` so the attach effect can depend on `[ptyId, shown]` only.

Effects:

1. **Starting label** (`[ptyId]`, ptv:145-152): `noOutputYet(entry)` is true when the terminal has not exited, nothing is held, `baseY === 0`, the cursor is at 0,0 and row 0 is empty. If so, show the label and subscribe to `term.onWriteParsed`; the first parsed write hides it. The label (`terminal.starting`, with the agent name) is drawn top-left, `pointer-events: none`, only when the agent name is known and no CLI-missing card or login modal is showing.
2. **Stream taps** (`[ptyId]`, ptv:156-166): sets `entry.onData` / `entry.onPrompt`; cleanup clears them only if they are still this view's functions. The taps stay installed while `shown` is false.
3. **Attach** (`[ptyId, shown]`, ptv:178-331): only when `shown`. Sets `term.options.theme` and `fontSize`, `attachTerminal(entry, container)`, scrolls to bottom unless returning to a tab while reading history, schedules the fits of 3.1, installs the `ResizeObserver`, the `window` `resize` listener, and the wake listeners (`document` `visibilitychange` and `window` `focus` → if visible, `requestAnimationFrame(() => reflowTerminal(ptyId))`). Cleanup: clear the two timeouts, flush and delete the resize coalescer, disconnect the observer, remove listeners, `detachTerminal(entry, container)`. The double-rAF callbacks and the `fonts.ready` promise are not cancelled; they can call `tryFit` after cleanup (guarded only by the container having a size).
4. **Theme** (`[ptyTheme, ptyId, provider]`, ptv:335-337): `term.options.theme = termTheme`.
5. **Font size** (`[fontSize, ptyId]`, ptv:340-360): see 3.1.
6. **Zoom keys** (`[]`, ptv:412-421): `window` keydown listener.

When `shown` becomes false the host is removed from the document entirely (not `visibility: hidden`), because xterm paints whatever is in the document and a hidden terminal with a WebGL renderer drew every chunk (ptv:173-177).

Layout (ptv:423-501): outer column with `background: var(--cth-paper-100)`, padding 8 px and a border shadow unless `embedded`. Header row (12 px UI font, dashed bottom border): a pulsing 8x8 mint square, the literal text `live · pty <ptyId>`, then right-aligned zoom-out, `<n>px` reset, zoom-in buttons and, when `fullscreen && onToggleFullscreen`, an exit button. Body: a `position: relative` column containing the terminal container div (`ref={hostRef}`, drag/drop handlers, `flex: 1; min-height: 0`, padding `0 8px 8px` when embedded) and the overlays, in this precedence: `CliMissingCard` if `cliMissing`; else `CodexFolderCard` if its state is set; `CliLoginModal` if `login` (and no missing card); `SleepOverlay` when neither card nor login is showing; the starting label as described.

The header strings `live · pty …` and the button titles (`Zoom out (Cmd -)`, `Reset zoom (Cmd 0)`, `Zoom in (Cmd +)`, `Exit focus mode (Esc)`) are hard-coded English, not i18n keys.

#### 6.12.3 `TerminalView.tsx`

```ts
export interface TerminalViewProps { initialLines?: string[]; feed?: string[] }
export function TerminalView(props): JSX.Element
```

A standalone, read-only xterm that is not connected to a pty and does not use the pool. It creates its own `Terminal` (hard-coded light theme, same font family, `fontSize: 13`, `lineHeight: 1.0`, `scrollback: 5000`, `convertEol: true`, `minimumContrastRatio: 4.5`, `allowProposedApi: true`) with a `FitAddon`, opens it on mount, fits once via `setTimeout(…, 0)` and on `window` `resize`, writes `initialLines`, and appends new `feed` lines beyond a written-count ref. Header text: `live · pipe-pane` with a coral square. Disposed on unmount.

No file in `src/renderer/src` imports it (grep for `TerminalView` excluding `PtyTerminalView` finds only its own definition). It is dead code from an earlier tmux pipe-pane design and should not be rebuilt.

### 6.13 Constants and timeouts

| Name / description | Value | Location | Purpose |
|---|---|---|---|
| xterm `scrollback` | 100000 lines | pool:171 | Per-terminal history kept in the renderer. |
| xterm `fontFamily` | `"JetBrains Mono", "SF Mono", Menlo, monospace` | pool:166 | |
| xterm `lineHeight` | 1.0 | pool:168 | Keeps box-drawing rows joined. |
| xterm `minimumContrastRatio` | 4.5 | pool:180 | Readable text on program-set backgrounds. |
| `acquireTerminal` default `fontSize` | 14 | pool:154 | Used only when the creator passes none. |
| `DEFAULT_TERMINAL_FONT_SIZE` | 12 | fontSize:13 | App-wide zoom default. |
| `MIN_TERMINAL_FONT_SIZE` / `MAX_TERMINAL_FONT_SIZE` | 8 / 40 | fontSize:14-15 | Zoom range. |
| `LS_FONT_SIZE` | `'cth.ptyFontSize'` | fontSize:17 | localStorage key. |
| Arabic setting key | `'cth.arabicTerminal'` | arabicSetting:35 | localStorage key (`'1'`/`'0'`/absent). |
| `ROSTER_COLLAPSED_KEY` | `'cth.fullscreen.rosterCollapsed'` | fs:43 | localStorage key. |
| `GRID_WAIT_HELD_MS` | 5 000 ms | pool:585 | Held output is drawn at 80x24 after this. |
| `GRID_WAIT_NO_OUTPUT_MS` | 120 000 ms | pool:587 | Stop polling for the process grid when nothing was printed. |
| Grid poll interval | 250 ms | pool:576 | `listPtys` polling in `sizeToProcessGrid`. |
| `ECHO_GRACE_MS` | 1 000 ms | pool:667 | Screen cannot clear a draft this soon after a keystroke. |
| Picker release settle | 500 ms | pool:853 | `automationSettleUntil` after a picker closes. |
| Draft clear settle | 300 ms | pool:890 | `automationSettleUntil` after Ctrl-U. |
| `STALE_PICKER_MS` | 1 800 000 ms | automation:51 | Picker latch expiry. |
| Draft badge poll | 1 000 ms | pool:829 | `useHasTerminalDraft` interval. |
| `existsWhole` cache TTL | 5 000 ms | pool:1293 | Link hover stat cache. |
| `existsWhole` cache size | cleared above 500 entries | pool:1296 | |
| `PTY_RESIZE_SETTLE_MS` | 150 ms | coalescer:30 | Quiet period before a pty resize is sent. |
| Attach fit retries | double rAF, 60 ms, 240 ms, `fonts.ready` | ptv:268-288 | Initial fits. |
| WebGL recovery delay | 2 animation frames | recovery:76 | Let the DOM renderer take over before repainting. |
| Wake reflow delay | 1 animation frame | ptv:311 | After `visibilitychange` / `focus`. |
| Roster-change reflow | double rAF and 240 ms | fs:290-291 | Re-fit focused terminal. |
| Open-terminal button reset | 1 500 ms | fs:1050 | |
| `useTaskLedger` interval | 10 000 ms | fs:691 | Roster ticket line. |
| `maxRows` (logical line) | 32 rows each way | links:13 | Wrap-join limit. |
| URL-row right-edge tolerance | `cols - 3` | links:47 | TUI-broken URL join. |
| Manual-path tolerances | indent `<= 8`, right edge `>= cols - 17` | links:34 | Manual path wrap join. |
| `SPACED_MAX_WORDS` | 8 | paths:275 | Words tried after the first for a spaced path. |
| Max line/column | 1 000 000 000 | paths:353 | Location sanity bound. |
| `MAX_CARRY` | 256 chars | ansi:42 | Unfinished-escape carry bound. |
| Cursor-forward cap | 80 spaces | ansi:24 | |
| `NEWLINE_SEQUENCE` | `'\x1b\r'` | keys:18 | Shift+Enter. |
| Theme report | `ESC[?997;1n` dark / `ESC[?997;2n` light | pool:149 | DEC 2031 reply. |
| `STARTED_FRESH_LINE` | dim `─ started fresh, last session not found ─` | pool:1201 | |
| `SIDEBAR_WIDTH` | `clamp(232px, 14vw, 340px)` | fs:41 | Focus-mode roster width. |
| Focus overlay z-index | 250 | fs:337 | |
| Note popover z-index | 449 (backdrop) / 450 | fs:967, 977 | |
| IDE z-index (for chord cover test) | 290 | `ide/ideShortcutRules.ts` | |
| `TerminalView` scrollback / font | 5000 / 13 px | `TerminalView.tsx:52-56` | Dead component. |
| Main: `REDRAW_STEP_MS` | 80 ms | `src/main/pty.ts:354` | One-row wobble for `redrawPty` (context only). |
| Chromium WebGL context cap | about 16 (browser limit, not a code constant) | pool:917-918 | Reason for the lease. |

### 6.14 Bug workarounds

| # | Workaround | Bug it addresses | Location |
|---|---|---|---|
| W1 | One pooled xterm per pty, host element re-parented between views | node-pty has no scrollback; a fresh xterm was blank until the TUI repainted | pool:2-16 |
| W2 | `term.open()` deferred to first attach | xterm measures cells wrongly on a disconnected host | pool:201-202, 1094-1098 |
| W3 | Unopened terminal resized to the process grid; output held until then | An unopened xterm is 80x24 while the process draws at its own grid; the screen read a stuck input box as empty (autosend) | pool:106-113, 542-582 |
| W4 | One-shot `redrawPty` with a success-checked latch shared by pre-warm and attach | Startup output can precede the subscription; a failed redraw used to consume the only attempt (blank pane); two redraws made Codex print its conversation again | recovery:26-59, pool:562-565, 1114-1117 |
| W5 | WebGL context leased only while attached | Chromium's ~16 context cap; background terminals and the office scene went black | pool:907-928 |
| W6 | Explicit `WEBGL_lose_context.loseContext()` on release and dispose | addon-webgl `dispose()` leaks the context (xterm.js #6068) | pool:966-1006, 1252-1256 |
| W7 | Context loss → DOM renderer, then two-frame repaint with font self-assign, atlas clear and `fit()` | After sleep/wake only part of the buffer was scrollable; terminal stayed black until an unrelated resize | pool:939-954, 1136-1197; recovery:61-81 |
| W8 | Scroll "nudge" after re-parenting: `scrollLines(-1)` then `scrollToBottom()` (or `+1`/`-1` to keep place) | Re-parenting resets the DOM viewport `scrollTop` to 0 while xterm's state stays at the bottom; the first wheel jumped to the top of history; writing `scrollTop` directly raced xterm's ignore-next-scroll flag | ptv:239-262 |
| W9 | Never fit a 0x0 host | `FitAddon` proposes 2x1 and the pty was resized to it (clipped banner) | ptv:208-212, 349-352; pool:1178-1180 |
| W10 | Send `resizePty` only when the grid changed, except the first real fit | Every resize makes the TUI repaint and pushes a frame into scrollback (boot banner stacked three times); but a respawned pty may sit at a placeholder grid (Claude Code drawn at 70% width) | ptv:216-235 |
| W11 | Resize coalescer (150 ms, origin comparison) | Codex redraws its whole conversation on each grid change | coalescer:1-20 |
| W12 | Re-measure after `document.fonts.ready` | Cell measured against the fallback font; wrong column count and glyph atlas | ptv:270-288; pool:1026-1034 |
| W13 | Wake handlers on `visibilitychange` and `focus` | Lid-open does not fire `resize` or `ResizeObserver` | ptv:299-314 |
| W14 | Host removed from the document when `shown` is false | A `visibility: hidden` terminal kept painting every chunk | ptv:173-177 |
| W15 | Follow output only when within one line of the bottom, decided before the write | Live TUIs must stay visible without pulling a reader out of scrollback | pool:252-258; automation:32-36 |
| W16 | Unicode 11 width tables | Emoji counted as one cell; glyphs merged into following text | pool:194-199 |
| W17 | `minimumContrastRatio: 4.5` | Dark default ink on program-coloured backgrounds on the light theme | pool:172-180 |
| W18 | Shift+Enter → `ESC CR` | xterm sends CR for Shift+Enter; prompt submitted instead of a newline (#481) | keys:1-51; pool:363-374 |
| W19 | IDE chord withheld from the CLI only when it opens the IDE | Ctrl+I is Tab; the agent received a Tab as the IDE opened | pool:376-385 |
| W20 | Manual copy wiring; Ctrl+C copies only with a selection and then clears it | WebGL renderer has no DOM text; second Ctrl+C must still interrupt | pool:323-393 |
| W21 | Rail stripping on copy | Claude Code's blockquote gutter `▎` copied with the text | selection:1-47 |
| W22 | Synchronous clipboard read for paste | Dictation tools restore the clipboard before an async read returns | pool:341-360 |
| W23 | OSC 10/11 replies | OpenCode fell back to a light palette in a dark window | pool:407-431 |
| W24 | DEC 2031 tracking and immediate report on enable | TUIs kept old colours after a theme flip; a light window got black highlights at startup | pool:433-457 |
| W25 | Terminal reports written with `wake = false`, dropped when exited | Replies generated while painting a saved screen woke a sleeping engine | terminalReport:1-5; pool:464-465 |
| W26 | Mouse link gate | Modifier-click sent to a mouse-reporting TUI moved the target before mouseup | links:103-120 |
| W27 | URL rows joined when the TUI hard-wraps them | agy's sign-in link opened as its first row only (404) | links:39-49 |
| W28 | Manual path joins and spaced paths used only after `statAbs` confirms | Paths wrapped by a TUI or containing spaces linked the wrong file or nothing | links:90-96; paths:253-312 |
| W29 | URL spans resolved before path tokens | The drive-letter branch read `s:/` in `https://` as a Windows drive | paths:110-113, 166-169 |
| W30 | Reveal instead of open; modifier required; stat on every click | Printed path must never become an execution | paths:17-23; pool:1262-1271, 1336 |
| W31 | Bare slash command only latches the picker; `if` not `else if` for latch after Enter | `/model sonnet` latched forever and the queue stopped | automation:21-30; pool:490-502 |
| W32 | Picker latch expiry (30 min); Ctrl-U does not clear the latch | A picker closed another way blocked the queue forever; clearing on Ctrl-U typed the message into the picker | automation:44-51; pool:884-888 |
| W33 | `lineBuf` on the entry and cleared with every prompt-clearing path | Next keystroke resurrected deleted text as a phantom draft | pool:97-101, 880-883 |
| W34 | Screen read may only clear a draft, after a 1 s echo grace, and clears it for good | Keystroke count drifts when a TUI swallows keys; queue blocked by a phantom draft, or the queued message itself read as a draft | pool:659-700; automation:62-80 |
| W35 | Paste is never counted as a submit | xterm rewrites pasted newlines to CR; a paste counted as several messages | pool:474-483, 515-519 |
| W36 | `resetTerminal` instead of dispose for same-id respawn | The view never re-attached a replacement terminal; dead pane swallowed keys | pool:1203-1245 |
| W37 | Resume-restart disposes and recreates the terminal only after `spawnPty` accepted the replacement, then bumps `terminalGeneration` | A failed "Restart & Continue" left an empty xterm and lost the scrollback (bug #14) | `CommandCenterPanel.tsx:474-540`; `test/restart-terminal-preserve.test.cjs` |
| W38 | `onPtyRelaunch`, `onPtyCliMissing`, `onPtyCliSetup(login running)` clear `exited` | A previous process's exit latched and swallowed input for the next process in the same pty | pool:276-310 |
| W39 | Pull `cliMissingState` / `cliSetupState` once at creation | The push reached only terminals that already existed; a respawned agent sat on a blank grid | pool:295-313 |
| W40 | `detachTerminal` checks `host.parentElement === container` | React can mount the new owner before the old one's cleanup; releasing then blanked the new view | pool:1127-1134 |
| W41 | `entry.webgl` assigned before `loadAddon` | Immediate context loss during init was not recognised | pool:955-958 |
| W42 | Arabic CSS scoped to `.cth-bidi`; grid pinned LTR under `[dir=rtl]` | `!important` bidi rules shifted box-drawing for users on the DOM fallback; RTL app language mirrored the grid | global.css:233-265 |
| W43 | Letter-spacing override via MutationObserver | xterm's per-span letter-spacing disconnects Arabic letters | arabicSpacingFix:1-18 |
| W44 | Ligatures disabled on xterm | Ligatures break per-character width measurement (xterm.js #5156) | global.css:211-222 |
| W45 | Dropped file paths escaped and stripped of control characters | Electron navigated to the dropped file; newline or ESC in a filename would submit or inject | ptv:362-406 |
| W46 | Grok light theme: `brightWhite` = background | Grok fills its background with palette slot 15, which the light table maps to dark ink | surfaceTheme:98-113 |
| W47 | Cursor-forward translated to spaces; stream carry for split escapes | Bubble text showed fused words and stray `2m` fragments (#141) | ansi:1-64 |
| W48 | Dynamic import of the store in the pool | Static import pulled zustand/React into `node --test` for pure helpers | pool:1301-1315 |

Tests in the requested set that are not about the terminal layer: `test/renderer-sandbox.test.cjs` (every `BrowserWindow` in `src/main/index.ts` must set `webPreferences.sandbox: true`, checked on the TypeScript AST) and `test/office-gl-recovery.test.cjs` (the Pixi office scene's own context-loss rebuild in `scene/office/glRecovery.ts`; relevant here only because terminals compete with it for WebGL contexts). `test/restart-terminal-preserve.test.cjs` exits early unless `process.platform === 'win32'` and Electron is installed (test:55-58), so it does not run on macOS or Linux CI.

### 6.15 Problems and rebuild notes

**State and ownership**

1. **Scrollback exists only in the renderer.** A renderer reload, crash, or `disposeTerminal` loses 100 000 lines per agent, and every design decision around `resetTerminal` versus dispose, pre-warming (`App.tsx:325-327`) and the one-shot redraw exists to protect that single copy. Rebuild: keep the authoritative screen state in the main process (a headless terminal emulator per pty, e.g. `@xterm/headless` with the serialize addon, or a ring buffer of raw output) and let the renderer request a snapshot on attach. This removes `held`, `sizeToProcessGrid`, `redrawPty`'s row wobble, `sleepScreen` as a special case, and the `answerTerminalProbe` round trip.
2. **Main asks the renderer what is on screen.** `answerTerminalProbe` / `terminalScreenLines` make delivery of automated messages depend on a renderer xterm being pooled, sized to the process grid and flushed. With no window, or before the grid is known, the answer is "null". Screen reading belongs with the pty in main.
3. **The input-line model is guesswork in the wrong process.** `lineBuf`, `inputDirty`, the picker latch and `promptLineHasText` infer TUI state from keystrokes and one buffer row, with a hard-coded slash-command list, a 1 s echo grace, 300/500 ms settle delays and a 30-minute expiry. It drifts by design (the comments list four separate bugs). It also misses input that does not pass through `term.onData`: Shift+Enter, dropped file paths, `clearTerminalDraft`, and anything main writes. Rebuild: one owner (main) for "who may type now", fed by engine hooks where available and by a screen read of the headless terminal otherwise; make the picker list data per engine.
4. **Module-level singletons.** `pool`, `existsCache`, `storeApi` (filled by a fire-and-forget dynamic import), `resizeCoalescers` (in the view file), `current`/`listeners` in `terminalFontSize.ts`, `override` in `arabicSetting.ts`, `repoRootByCwd`/`repoLookupsInFlight` in `FullscreenTerminal.tsx`. None can be reset in tests or scoped to a window. Rebuild: a `TerminalManager` object created once and passed by context, with the store injected.
5. **`terminalPool.ts` is 1 435 lines with unrelated responsibilities**: xterm lifecycle, WebGL leasing, Arabic mode, key handling, clipboard, OSC/CSI replies, input modelling, automation gating, CLI install/setup/login card state and their IPC actions, link provider, path activation, toast and i18n calls, analytics. Split into: terminal instance factory, renderer (GL/DOM) manager, input handlers, link provider, and a separate "CLI setup state" store that has nothing to do with xterm.
6. **Mutable entry fields as cross-component state.** `entry.onData`/`onPrompt` are single slots (one consumer; last writer wins), and draft state is polled every second per roster row because nothing publishes changes. Use an event emitter or store slice.
7. **Dead and misleading code.** `TerminalEntry.generation` is never used; `TerminalView.tsx` is unused; `resetTerminal`'s `preserveScrollback` option has no caller in `src` (both callers pass nothing: `CommandCenterPanel.tsx:483`, `useHive.ts:1684`); comments say `exited` drops keystrokes but only reports are dropped; `registerMarkdownLinkProvider` handles all paths and URLs; comments still mention the VT323 font; `test/terminal-automation.test.cjs` imports symbols that no longer exist.

**Timing hacks**

8. Attach runs up to five fits (double rAF, 60 ms, 240 ms, `fonts.ready`, `ResizeObserver`), each guarded by "host has a size" and "grid changed". The rAF and font callbacks are not cancelled on unmount. Rebuild: a single `ResizeObserver`-driven fit plus one explicit font-ready re-measure, both cancellable.
9. The scroll nudge (W8) depends on xterm viewport internals and should be re-verified against the xterm version chosen for the rebuild; newer xterm releases replaced the viewport implementation.
10. `sizeToProcessGrid` polls `listPtys()` every 250 ms for up to two minutes per unopened terminal, and restarts on the first byte. Main should push the grid with the spawn acknowledgement.
11. Two resize paths disagree: the view coalesces, while `reflowTerminal` and the zoom effect call `resizePty` directly. A reflow during a pending coalesced burst can send grids out of order (the zoom path cancels the coalescer; `reflowTerminal` does not).
12. `redrawPty` (row down, wait 80 ms, row back) is a visible wobble and pushes a frame into scrollback for some TUIs; it exists only because the renderer may subscribe late. A main-side buffer removes the need.

**GPU and memory**

13. No cap on WebGL leases; correctness relies on few views being attached. The docked panel behind the focus overlay stays attached when it shows a different agent, so two leases plus the Pixi scene are normal. A grid view of terminals would hit the cap. Rebuild: an explicit lease manager with a budget and LRU eviction, and consider the DOM renderer for small or background panes.
14. `webglContextOf` finds the context by probing canvases with `getContext('webgl2')`; it depends on addon internals. Track the context at creation instead, or use an addon version that releases it.
15. After a context loss the terminal stays on the DOM renderer until the view remounts; there is no attempt to return to WebGL.
16. 100 000 lines of scrollback times the number of agents, all pre-warmed at app start, is a large retained heap in the renderer (unmeasured). Make scrollback configurable and consider a smaller default for background terminals.
17. `existsCache` is cleared wholesale at 500 entries; hovering produces `statAbs` IPC calls per candidate (up to 8 per spaced path, plus manual-join confirmation) on every link scan of a row.

**Correctness risks**

18. `themeNotify` survives `resetTerminal` and relaunch (7.2).
19. The zoom key listener is registered once per mounted `PtyTerminalView` on `window`. With two views mounted (docked panel for agent A under the focus overlay showing agent B), one Cmd+= calls `setTerminalFontSize(get() + 1)` twice, a 2 px step. Derived from the code; not confirmed at runtime. Register global shortcuts once.
20. The fullscreen Escape listener is on `window` and does not check the event target, so Escape meant for the TUI (interrupt in Claude Code, leave insert mode in vim) also exits focus mode.
21. Relative path links are joined with `/` and never normalised; `~` is passed through unexpanded; resolution silently fails before the store import resolves.
22. `acquireTerminal` ignores `theme`/`fontSize` for an existing entry, and several callers create entries with no theme (pre-warm, card hooks). OSC 11 queries that arrive before the first attach get no reply because `term.options.theme` is undefined, which is exactly the startup moment a TUI asks. Rebuild: the pool should know the current theme itself.
23. `disposeTerminal` followed immediately by `acquireTerminal` (resume restart) relies on the React key bump to remount the view; any view not keyed by `terminalInstanceKey` would keep a disposed terminal.
24. Hard-coded English strings in `PtyTerminalView` and several `FullscreenTerminal` titles bypass i18n.
25. The copy path strips rail glyphs unconditionally; there is no way to copy them verbatim.
26. `restart-terminal-preserve` is Windows-only and drives a real Electron binary; the behaviours in sections 1.7 and W37 have no cross-platform test.

**What to keep**

- The pure, import-free helper modules with unit tests (`terminalKeys`, `terminalSelection`, `termColor`, `ansiText`, `ptyResizeCoalescer`, `terminalRecovery`, `terminalPaths`, `terminalBufferLinks`, `terminalReport`). Their behaviour is well specified by tests and can be carried over as-is.
- The security rules for links (6.1) and for dropped paths (5.4).
- The WebGL lease idea, the DOM-renderer path for Arabic, and the OSC 10/11 plus DEC 2031 contract.

---

## 7. Message queue composer and delivery

Abbreviations in sections 7 to 10: `store.ts` = `src/renderer/src/store/store.ts`; `useHive.ts` = `src/renderer/src/hooks/useHive.ts`; `queueDelivery.ts` = `src/renderer/src/hooks/queueDelivery.ts`; `Composer` = `src/renderer/src/components/MessageQueueComposer.tsx`. `~` before a line number means "within a few lines".

### 7.1 What the queue is

Every agent has an outgoing queue of messages waiting to be typed into its terminal. A person can keep sending while the agent is mid-turn; messages park in the queue and are typed in one at a time when the agent's prompt is free. The same queue is also the only road for app-generated input: inbox wake nudges, `/compact` and `/clear` from the context rule, work orders, Slack inbound, the Force-compact "carry on" line (`store.ts:1124-1187`, `Composer:137-141`).

Three parts, in three places:

| Part | Where | Role |
|---|---|---|
| Queue state and mutations | `store.ts` (zustand, renderer) | Record shape, persistence, dedupe, withdraw, release |
| Drain ("flush loop") | `useHive.ts:1060-1404` (renderer React effect) | Decides when the head may be typed, calls main |
| Typing | `src/main/ptySubmit.ts` via `window.cth.submitToPty` | Writes bytes to node-pty, waits for proof, reports an outcome |
| Pure rules | `queueDelivery.ts`, `src/shared/contextTriggerDecide.ts` | Gates and outcome mapping, unit tested |

### 7.2 Record shape

`QueuedMessage` (`store.ts:137-206`):

```ts
interface QueuedMessage {
  id: string;                 // `q-${Date.now()}-${seq}` (store.ts:862-865)
  text: string;               // what every UI surface shows
  ts: number;                 // epoch ms queued
  slack?: { channel: string; thread_ts: string };
  person?: boolean;           // a person's own send or a Slack message
  instruction?: string;       // typed INSTEAD of text when set
  manual?: boolean;           // "send now": bypasses only the floor pause gate
  now?: boolean;              // "send now" mid-turn into a CLI that queues input itself
  precondition?: 'inbox-nonempty';
  editing?: boolean;          // transient hold; stripped on persist
  compactUsed?: number;       // token count to latch when this /compact is delivered
  switchClear?: boolean;      // the clear queued behind a hand-off request; persisted
  stuck?: QueuedStuck;        // transient; stripped on persist
  behind?: boolean;           // transient
  draft?: boolean;            // transient
  typing?: boolean;           // transient
}
interface QueuedStuck {       // store.ts:208-225
  agentId: string; typedAt: number; tail: string; presses: number;
  pressNow?: boolean; boxGone?: boolean; moved?: boolean;
}
```

State field: `messageQueues: Record<string /*agentId*/, QueuedMessage[]>` (`store.ts:287`). Index 0 is the head; the drain only ever looks at the head.

A parallel record, `sentLog: Record<string, SentEntry[]>` (`store.ts:288-297`), keeps what a PERSON sent and where it got to, because a delivered message leaves the queue. `SentEntry = { id, text, ts, status, settledAt?, leftAt? }`, `SendStatus = 'queued' | 'sent' | 'delivered' | 'failed' | 'dropped'` (`src/shared/inboxThread.ts:31-42`). Capped at `SENT_LOG_CAP = 200` per agent (`store.ts:751`, `store.ts:1183`).

### 7.3 Storage and persistence

- localStorage key `cth.messageQueues` (`LS_QUEUES`, `store.ts:473`), written by `persistQueues` (`store.ts:710-723`). Only non-empty queues are kept. `editing` and `stuck` are stripped from each message.
- The same slim object is mirrored into the roster file through `rosterMirror.queues` + `scheduleRosterFlush()` (`store.ts:720-721`); on load the file wins when `useFileRoster`, otherwise localStorage when `useLocalFallback` (`store.ts:726-745`). Load keeps only entries with string `id` and `text`.
- Sent log: localStorage key `cth.sentLog` (`store.ts:474`), never in the roster file.
- Composer drafts: `drafts: Record<string, string>` in the store, memory only (`store.ts:359-362`, `store.ts:1115-1117`). They survive switching agents (which remounts the composer) but not a reload.
- Attachments staged in the composer are component-local `useState` and are lost on agent switch (`Composer:81-85`).
- Removing an agent deletes its queue unless `opts.keepQueue` (`store.ts:1017-1023`); archiving deletes it (`store.ts:1048-1055`).

Note: `behind`, `draft` and `typing` are documented as transient but `persistQueues` does not strip them (`store.ts:718`). Their own setters skip `persistQueues`, but any later `persistQueues` call (enqueue, remove, release) writes whatever marks are on the messages at that moment. See F.

### 7.4 Enqueue (`enqueueMessage`, `store.ts:1124-1187`)

Signature (`store.ts:389`):

```ts
enqueueMessage(agentId: string, text: string, meta?: {
  slack?: { channel: string; thread_ts: string };
  instruction?: string;
  precondition?: 'inbox-nonempty';
  compactUsed?: number;
  switchClear?: boolean;
  fromHuman?: boolean;
  person?: boolean;
  front?: boolean;
}): void
```

Rules, in order:

1. Text is trimmed; empty is ignored (`store.ts:1126-1127`).
2. One pending compaction command per agent: if the new text is a compaction command and one is already queued, drop the new one (`store.ts:1139-1142`).
3. One pending inbox nudge per agent, same rule (`store.ts:1152-1154`).
4. `person: true` is set when `meta.fromHuman`, `meta.person` or `meta.slack` (`store.ts:1158`).
5. Position: end of queue, or with `meta.front` index 0, or index 1 when the current head is `editing` or `stuck` (`store.ts:1166`).
6. Persist, then mark a sleeping recipient `waking: true` and call `window.cth.wakeAgent(agentId)` best-effort (`store.ts:1168-1176`).
7. Only a person's send (`fromHuman` or `person`) gets a `sentLog` row with status `'queued'` (`store.ts:1181-1186`). Slack inbound sets `person` on the message but gets a sent-log row only if the caller also passed `person`/`fromHuman`.

### 7.5 The drain: when the head is released

Effect #4 in `useHive.ts:1064-1404`; runs only when `config.onboardingComplete`.

**Scheduling** (`useHive.ts:1394-1403`): `flush()` runs 200 ms after any store change (debounced, one timer at a time), plus every 3000 ms as a backstop, plus once on mount.

**`flush()`** (`useHive.ts:1359-1392`), for each agent with a non-empty queue:

1. Force-compact check (7.8).
2. Compute `jump = head.now === true && canSendNowMidTurn(status, provider, questionOpen)`.
3. Skip the agent unless it has a `ptyId` and (`jump` or `canDeliverToAgent(...)`).
4. `dispatch(agentId, agent)`; on `sent`: promote a Slack message to a task card, write the compact latch (10.2), and if the message was a forced compact enqueue `FORCE_COMPACT_CARRY_ON` at the front.

Agents are independent: each has its own head, cooldown and in-flight key. Within one agent delivery is strictly head-of-line, one message per pass.

**`canDeliverToAgent(status, ptyQuietMs, quiesceMs, questionOpen = false, exited = false)`** (`src/shared/contextTriggerDecide.ts:70-94`, re-exported at `queueDelivery.ts:63`):

| Condition | Result |
|---|---|
| `questionOpen` | false (overrides everything, `idle` included) |
| `exited` | false |
| status `idle` or `sleeping` | true |
| status `looping` or `compacting` | true only when `ptyQuietMs !== null && ptyQuietMs >= quiesceMs` |
| anything else (`working`, `thinking`, `waiting`, `blocked`, ...) | false |

`quiesceMs` is `QUIESCE_IDLE_MS = 12000` (`useHive.ts:61`). `ptyQuietMs` is time since the PTY last emitted bytes, null when unmeasured (`useHive.ts:368`); null fails closed.

**`dispatch()` gates**, in order (`useHive.ts:1104-1205`). Any gate returning "not sent" leaves the head in place for the next pass:

1. No head or no target `ptyId`.
2. Head is `editing` (`useHive.ts:1115`).
3. Not `jump` and `canDeliverToAgent` false (`useHive.ts:1123`). `manual` does not bypass this.
4. `await window.cth.controlSnapshot(target.id)`; if `autoDeliveryPaused` and the head is not `manual`, hold (`useHive.ts:~1126-1131`).
5. Boot grace: `bootGraceUntil[target.id] >= now` holds. Grace is `BOOT_GRACE_MS = 35_000` after a spawn (`useHive.ts:65`, `:610`, `:1032`).
6. Terminal ownership: set the `draft` mark on the whole queue when the terminal's block is `'draft'`, then hold unless `isTerminalAutomationSafe(ptyId, now)` (`useHive.ts:~1141-1142`). Blocks are `'exited' | 'picker' | 'draft' | 'settling' | null` (`src/renderer/src/components/terminalAutomation.ts:93-106`); a picker stops blocking after `STALE_PICKER_MS = 1_800_000` (`terminalAutomation.ts:51`); a draft never expires. A terminal showing a missing-CLI card or setup is never safe (`terminalPool.ts:608-615`).
7. Stuck head: `stuckHeadAction(stuck, sinceLastTry, FLUSH_COOLDOWN_MS)` returns `'wait'` or `'press'` (7.7).
8. Cooldown: not `jump`, not stuck, and less than `FLUSH_COOLDOWN_MS = 4500` since the last attempt on this target holds (`useHive.ts:1067`, `:~1148`).
9. Precondition: `checkPrecondition(head, () => window.cth.hiveInbox(srcId))`; `'drop'` removes the message (`useHive.ts:~1157-1160`). Rule in `queueDelivery.ts:145-155`: no precondition means send; `'inbox-nonempty'` sends when the inbox read returns at least one item, drops when empty, and sends when the read throws (fails open).
10. Wake text: for an inbox nudge with the precondition, `window.cth.hiveWakeText(srcId)` supplies the text typed now; `null` drops the message; a failed call types the queued text (`useHive.ts:~1167-1174`).
11. Switch-clear gate: a head with `switchClear` asks `window.cth.hiveSwitchClearGate(target.id)`; `'hold'` holds, `'drop'` removes; a failed call counts as `'hold'` (`useHive.ts:~1187-1195`).
12. Re-check the message is still in the queue (it may have been withdrawn during the awaits) (`useHive.ts:~1198`).
13. In-flight guard: key `${srcId}:${head.id}` in a `Set` held in a ref across effect re-runs (`useHive.ts:337`, `:~1073`, `:~1199-1201`).

Then `lastFlush[target.id] = now`, and the typed text is `withStandingContext(target, wrap?.(head) ?? wake ?? head.instruction ?? head.text, responseStyle)` (`useHive.ts:~1205`).

### 7.6 How text reaches the PTY

The renderer does not write the message bytes. It calls (`useHive.ts:138-151`, `:1208-1213`):

```ts
window.cth.submitToPty({
  ptyId, text, provider,
  agentId, source: 'queue', idle: !jump, pressOnly: !!stuck, ref: head.id,
  person?: true, settleMs: 250   // default when the caller gives none (useHive.ts:144)
})
```

`source` is one of `'queue' | 'seed' | 'god-boot' | 'remote-control'`. A response with `!ok` or no `result` throws. Main (`src/main/ptySubmit.ts`, covered by another section) keeps one serial chain per terminal, waits for readiness, encodes, presses the submit key, looks for proof, and sleeps `settleMs` after any outcome except `held` (`ptySubmit.ts:457`).

Encoding for Claude (`src/shared/providerAutomation.ts:262-281`):

- Text goes as bracketed pastes, `ESC[200~` ... `ESC[201~`, split into pieces of at most `CLAUDE_PASTE_MAX_CHARS = 700` UTF-16 units and `CLAUDE_PASTE_MAX_LINES = 3` lines (`splitPastes`, `providerAutomation.ts:303-320`), so the CLI does not collapse them into `[Pasted text #N]`. Paste markers inside the text are stripped first (`:296-298`).
- Submit key is `CLAUDE_SUBMIT_KEY = '\x1b[13u'` (CSI u Enter), written alone, for Claude Code at or above `CLAUDE_CSI_U_FLOOR = [2, 1, 282]`; older versions get `\r` (`:275-278`).
- Other providers: raw text, or one paste when the text has a newline, then `\r` (`:271-273`).
- A slash command (`isSlashCommand`, `:324-327`) gets one press and no blind retry.

Main-side waits that bound a delivery (all `src/main/ptySubmit.ts`): `READY_TIMEOUT_MS = 30_000` (:96), `READY_POLL_MS = 100` (:97), `SESSION_START_SETTLE_MS = 500` (:99), `PROBE_TIMEOUT_MS = 300` (:100), `READY_BOX_LIMIT_MS = 120_000` (:106), `BOX_STABLE_MS = 60_000` (:112), `TYPE_BOX_WAIT_MS = 30_000` (:116), `COMPACT_HOLD_MAX_MS = 600_000` (:125), `CODEX_LAUNCH_WAIT_MS = 120_000` (:130).

### 7.7 Outcomes, acknowledgement and retries

`deliverWithAcknowledgement(send, acknowledge)` (`queueDelivery.ts:15-30`) maps the sender's result:

| Sender result | Return | Queue effect |
|---|---|---|
| rejects | `false` | head stays; failure counted |
| `{ outcome: 'held', behind: true }` | `'behind'` | head stays, marked `behind` |
| `{ outcome: 'held' }` | `'held'` | head stays (a person was typing) |
| `{ outcome: 'stuck' }` | `'stuck'` | head stays, marked `stuck`, queue holds |
| `{ outcome: 'gone' }` | `'gone'` | see below |
| `{ outcome: 'unconfirmed', moved: true }` | `'moved'` | head stays, marked `stuck.moved` |
| anything else (`submitted`, `unconfirmed`) | `true` after calling `acknowledge(provedByAgent(result))` | head removed |

`provedByAgent(result)` is true when `result.proof` is `'hook'` or `'activity'` (`queueDelivery.ts:39-42`).

The acknowledge callback (`useHive.ts:~1214-1246`): settle the sent-log row as `'delivered'` (proved) or `'sent'` (left, no proof), remember unproved sends (last `UNPROVED_KEPT = 8` per agent) so a late hook can still prove them, remove the message from the queue, schedule a "not delivered" verdict after `NOT_DELIVERED_AFTER_MS = 180_000` for engines whose CLI reports prompts (`useHive.ts:195`), and zero the context gauge after a delivered `/clear`.

After a `true` (`useHive.ts:~1290-1304`): clear the failure count, record `compactTypedAt` for a compaction command, and set the agent's status from `statusAfterDelivery(text, breakerArmed, exited)` (`queueDelivery.ts:85-98`): `{ status: 'working', action: 'reading a new message' }` unless the text is empty, starts with `/`, the breaker is armed, or the process exited (then null, status untouched).

Failure retry (`useHive.ts:~1305-1319`): a `false` increments a per-message counter held in the effect closure; at `MAX_SEND_ATTEMPTS = 3` (`useHive.ts:~1071`) the message is settled `'failed'`, removed, and a `console.warn('[queue-drain] dropping message ...')` is written. Retries are spaced by the 4500 ms cooldown.

Stuck head (`queueDelivery.ts:44-59`, `useHive.ts:~1146`, `:~1275-1288`):

- `'stuck'` sets `stuck = { agentId, typedAt, tail: promptTail(typed), presses }`. First time `presses = 0`; each later automatic pass adds 1; a pass triggered by `pressNow` does not add.
- `stuckHeadAction(stuck, sinceLastTryMs, cooldownMs)`: `'press'` when `pressNow`; `'wait'` when `presses >= STUCK_MAX_AUTO_PRESSES` (3); otherwise `'press'` once the cooldown has passed.
- A press pass calls `submitToPty` with `pressOnly: true`: the key alone, the text is never retyped.
- `'gone'` (the process holding the text exited or was replaced): for a person's message that was stuck, keep the mark with `presses: 3, boxGone: true` and ask the person; otherwise clear the mark so the next pass types it again (`useHive.ts:~1254-1262`).
- `'moved'`: mark `stuck` with `presses: 3, moved: true`; never typed or pressed again automatically (`useHive.ts:~1266-1272`).
- Late proof: a `UserPromptSubmit` hook whose tail matches releases the head. `stuckHeadsReleasedBy(queues, fromAgent, tail, now, matches)` (`queueDelivery.ts:237-252`) returns heads whose `stuck.agentId === fromAgent`, `now >= stuck.typedAt`, and tail matches; `releaseStuckByProof` settles them `'delivered'` and removes them (`useHive.ts:~157-163`). `promptSeenSince` (`queueDelivery.ts:224-231`) finds a kept prompt at or after the send time; kept prompts are capped at `PROMPTS_SEEN_KEPT = 8` per agent (`useHive.ts:~178`).

### 7.8 "Send now", mid-turn input and Force compact

- `releaseQueuedMessage(agentId, messageId, now?)` (`store.ts:1303-1315`): sets `manual: true` (and `now: true` when asked) and moves the message to index 0.
- `canSendNowMidTurn(status, provider, questionOpen)` (`queueDelivery.ts:177-180`): false when a question is open or the provider is not in `MID_TURN_INPUT_PROVIDERS = ['claude']` (`:171`); otherwise true for `idle`, `working`, `thinking`, `looping`. A `jump` skips the idle gate and the cooldown and is submitted with `idle: false`.
- Unverified reachability: the only caller of `releaseQueuedMessage` is `Composer:315`, which passes no `now`. No code in `src` was found that sets `now: true`, so the mid-turn path appears unreachable from the current UI.
- Force compact (`queueDelivery.ts:182-220`, duplicated constants in `src/shared/contextTriggerDecide.ts:~196-200`): `forceCompactDue({force, head, isCompact, status, provider, questionOpen, pressed, now})` is true when the rule's Force is on, the head is a compaction command carrying `compactUsed`, not `editing`, not `stuck`, no question open, provider in `FORCE_COMPACT_PROVIDERS = ['claude']`, status is `working` or `thinking`, Escape was not already pressed for it, and `now - head.ts >= FORCE_COMPACT_AFTER_MS` (60 000). Then `pressForCompact` (`useHive.ts:~1082-1095`) re-reads the control snapshot and holds if the agent is paused, halted, delivery-paused, in boot grace, the terminal is not automation-safe, or the head changed; otherwise writes one `\x1b` to the PTY. Pressed ids are remembered in a `Map` and expire after 60 minutes (`useHive.ts:1364`). When that compact is delivered, `FORCE_COMPACT_CARRY_ON` is enqueued at the front (`useHive.ts:~1388-1390`).
- `statusWhenBreakerClears(status, exited)` (`queueDelivery.ts:116-119`): `looping` and not exited becomes `{ status: 'working', action: 'breaker cleared' }`; otherwise null.

### 7.9 Editing, reordering, removing

- Remove one: the row's cross calls `withdrawQueuedMessage` (`Composer:316`), which settles the sent-log row `'dropped'`, removes the message and tells main via `window.cth.withdrawPtySubmit(id)` (IPC `pty:withdraw`) so a send main already holds is not typed or pressed (`store.ts:1213-1217`, `:700-707`, `src/preload/index.ts:754`).
- Clear all: shown when the queue has more than one item (`Composer:287-298`); `clearQueue` withdraws every id from main and empties the queue (`store.ts:1316-1324`). It does not settle the sent-log rows.
- `removeQueuedMessage` (`store.ts:1204-1212`) is the drain's own removal and tells main nothing.
- Reorder: there is no drag or move-up/down. The only reordering is "send now" moving one message to the front.
- Edit: `updateQueuedMessage` (`store.ts:1218-1238`) rewrites a message in place, keeping `id`, `ts`, `slack`, `manual` and dropping `instruction`, `precondition`, `compactUsed`, `person`, `switchClear` and the editing hold. `setQueuedMessageEditing` (`store.ts:1290-1302`) sets the transient hold. Neither has a caller anywhere in `src` (grep); the composer has no inline editor. The drain still honours `editing` (`useHive.ts:1115`). Treat editing as specified but not wired.

### 7.10 `MessageQueueComposer`

File: `src/renderer/src/components/MessageQueueComposer.tsx`. Props: `{ agent: Agent }` (`:35-37`). Mounted in `AgentDetailPanel.tsx:272`, `CommandCenterPanel.tsx:307`, `FullscreenTerminal.tsx:635`.

Focus: exports `FOCUS_COMPOSER_EVENT = 'cth:focus-composer'` and `requestComposerFocus(id)` which dispatches a window `CustomEvent` with `{ detail: { id } }`; the composer focuses its textarea when the id is missing or equals its agent (`:13-17`, `:49-57`). Callers: `AgentStrip.tsx:89`, `FullscreenTerminal.tsx:240`.

State:

| State | Source |
|---|---|
| `queue` | `useStore(s => s.messageQueues[agent.id])`, shared empty array fallback (`:25`, `:59`) |
| draft `text` | `useStore(s => s.drafts[agent.id] ?? '')`, `setDraft` (`:67-69`) |
| `attachments: {path, name}[]`, `dragOver` | local (`:84-85`) |
| `block` | `terminalAutomationBlockFor(ptyId)` polled every 1000 ms while the queue is non-empty; `'settling'` reported as null (`:422-433`) |
| `asking` | `promptOnScreen(terminalScreenLines(ptyId))` polled every 1000 ms (`:453-463`) |
| `doubt` | `window.cth.hiveWakeUnconfirmed(agent.id)` polled every 5000 ms, always (`:437-450`) |
| `deliveryPaused` | `window.cth.controlSnapshot(agent.id).autoDeliveryPaused` polled every 2000 ms while the queue is non-empty (`:468-483`) |

Sending (`queueIt`, `:127-146`): allowed when the trimmed text is non-empty or there is at least one attachment. Body is the text, plus when there are attachments a block `\n\nAttached files:\n- <path> (<name>)` per file (or just the block when there is no text). Then `enqueueMessage(agent.id, body, { person: true })`, `window.cth.trackMessageSent('composer')`, `notePersonSent(agent.id)`, clear draft and attachments. The composer always enqueues, even for an idle agent; the drain delivers.

Keyboard (`:148-154`): Enter without Shift sends; Shift+Enter inserts a newline; keys during IME composition are ignored (`isComposingKey`).

Attachments (paths only, the agent reads the files itself):

- Buttons: one per `attachWants(window.cth.platform)` entry; macOS gets one picker for files and folders, Windows and Linux get two buttons (`:399-405`, `src/shared/attachDialog.ts`). Each calls `window.cth.attachFiles(want)` (IPC `dialog:attachFiles`).
- Drop: `window.cth.pathForFile(file)` per dropped file (`:105-114`).
- Paste: `attachmentsFromPaste(e)` from `components/pasteAttachments` (a pasted screenshot is saved to a temp file; pasted OS files carry their path) (`:120-123`).
- Deduped by path (`:87-92`); shown as chips with a remove button (`:323-357`).

Status hint precedence when the queue is non-empty (`:175-189`): draft block, picker block, exited block, asking, agent not idle ("busy, N queued"), floor paused and head not manual, else "sending one by one". Recovery buttons when blocked: for a picker, `dismissTerminalPicker(ptyId)` writes `\x1b`; for a draft, `clearTerminalDraft(ptyId)` writes Ctrl-U (`\x15`) and the discarded text is appended to the composer draft (`:263-286`, `terminalPool.ts:870-905`).

Wake-unconfirmed strip: when `doubt` is non-empty, a line and a "Type again" link that calls `window.cth.hiveWakeRetry(agent.id)` then re-reads (`:219-235`).

Queue rows (`QueuedMessageRow`, `:490-601`): index number, text clamped to 2 lines with "see more/less" shown only when the text clips (measured with a `ResizeObserver`), expanded body capped at 220 px, list capped at 280 px (`:305`, `:547`). "send now" shows only when the floor is paused and the row is neither `manual` nor `stuck`; a manual row shows "sending when free" (`:568-583`). A stuck row renders `StuckQueueNotice`.

Textarea: 5 rows, font size follows the terminal zoom (`useTerminalFontSize`), line height `round(size * 1.4)`, min height `lineHeight * 5 + 14`, max `lineHeight * 18` (`:74-75`, `:362-393`). The Send button reuses the `commandBar.send` label and carries seasonal decoration (`SeasonCorner`, `Ignite`), which is cosmetic.

### 7.11 `StuckQueueNotice`

`src/renderer/src/components/StuckQueueNotice.tsx`. Props `{ agentId, agentName, message }`. Renders nothing unless `message.stuck` (`:23`).

There is no time threshold in this component. A head counts as stuck when main reported `stuck` (text still in the input box after its presses), `gone` for a person's stuck message, or `moved` (7.7). The variant is `moved` if `stuck.moved`, else `boxGone` if `stuck.boxGone`, else `stuck` (`:24`).

What the person can do:

- "Press Return" (only the plain `stuck` variant): `setQueuedMessageStuck(agentId, id, { ...stuck, pressNow: true })`; the next drain pass presses the key once regardless of the 3-press cap (`:42-48`).
- "Type again" (all variants): `setQueuedMessageStuck(agentId, id, null)`; the next pass types the whole message (`:49-55`).
- Remove the row with its cross (composer).

Automatic behaviour before the person acts: at most `STUCK_MAX_AUTO_PRESSES = 3` press-only passes, each after the 4500 ms cooldown (`queueDelivery.ts:45`). Everything behind a stuck head waits.

### 7.12 `floorDelivery.ts`

"Floor delivery" is the one floor-wide auto-delivery pause switch in the Command Center. Each agent has a main-process control state with `autoDeliveryPaused`; the switch writes it for every agent in the store, the orchestrator included (`CommandCenterPanel.tsx:120-139`).

```ts
applyFloorDelivery(agentIds: readonly string[], next: boolean, godId: string, api: FloorDeliveryApi)
  : Promise<{ failed: string[]; shown: boolean | null }>
interface FloorDeliveryApi {
  controlAutoDelivery(agentId: string, paused: boolean): Promise<{ autoDeliveryPaused: boolean } | null>;
  controlSnapshot(agentId: string): Promise<{ autoDeliveryPaused: boolean } | null>;
}
```

Rules (`floorDelivery.ts:28-43`): call `controlAutoDelivery` for all ids in parallel, treating a rejection as null. An agent "failed" when its result is null or its returned `autoDeliveryPaused !== next`. No failures: `shown = next`. Any failure: log `[floor-delivery] ...` with `console.error`, read the orchestrator's snapshot and return its `autoDeliveryPaused`, or `null` when that read fails (caller keeps what is shown). The caller flips the switch optimistically first and corrects it only when `shown !== null && shown !== next` (`CommandCenterPanel.tsx:132-139`). The switch is seeded once from the orchestrator's snapshot on mount.

Effect on the queue: the drain holds any non-`manual` head while the target's `autoDeliveryPaused` is true (7.5 gate 4).

### 7.13 `CommandBar`

`src/renderer/src/components/CommandBar.tsx`. Props `{ accent: AccentColorName; busy?: boolean; blocked?: boolean; onSend?: (text: string) => void }`. A single-line input with three mode tabs (`'free' | 'slash' | 'quick'`), a `>` prompt glyph and a Send button. Enter without Shift sends trimmed-non-empty text through `onSend` and clears the input; IME composition keys are ignored. The mode tab only changes which tab is highlighted; nothing reads `mode`. Border colour and placeholder change with `blocked` (coral) and `busy` (lemon).

It is not imported anywhere in `src` (grep). It is dead code from before the queue composer; only its `commandBar.send` i18n key is still used (by the composer). Do not rebuild it.

### 7.14 `CommandField`

`src/renderer/src/components/CommandField.tsx`. A controlled, single-line, monospace input showing the exact command line that will start an agent, with a way back to the generated one.

Props (`:15-26`): `value: string`, `resolved: string` (the line the current picks produce; empty means none), `onChange(next)`, `ariaLabel: string`, `placeholder?`, `disabled?`, `testId?`, `error?: string | null`.

Behaviour: spellcheck, autocapitalise and autocorrect off. A ghost button "Use the resolved command" (`pro.sheet.useResolved`) appears only while `resolved` is non-empty and `value.trim() !== resolved.trim()`; it calls `onChange(resolved)`. `error` renders under the box with `role="alert"` and sets `aria-invalid`. Data attributes: `data-command-field={testId}`, `data-command-error={testId}`. The caller owns the draft and decides when to commit. Used at `CommandCenterPanel.tsx:906` for non-orchestrator agents.

---
## 8. Error handling and boot chrome

### 8.1 Wiring in `main.tsx`

Order of side effects at renderer start (`src/renderer/src/main.tsx`):

1. Add a favicon link from the brand logo (`:20-24`).
2. Replace the splash's `.mk` text tile with the brand logo image, height 56 px (`:26-33`).
3. `holdBootSplash()` (`:37`), before React renders.
4. `crashReloadAtBoot()` (`:43`), before anything else marks the page.
5. `startWindowControls()` (`:52`).
6. React root 1 on `#root`: `<StrictMode><WindowDragStrip /><RootBoundary><App /></RootBoundary></StrictMode>` where `RootBoundary` is `<ErrorBoundary recover="reload" button={pixelAction}>` (`:47-62`).
7. React root 2 on a new `div#cth-recovery` appended to `body`: `<RecoveryNotice /><IntegrityBanner />` (`:66-69`). Separate root so they show over the hive picker and survive a crash of root 1.
8. React root 3 on `div#cth-season`: `<HalloweenLayer />` (`:72-75`), decoration only.

### 8.2 `ErrorBoundary`

`src/renderer/src/components/ErrorBoundary.tsx`. A React class component using `getDerivedStateFromError` and `componentDidCatch` (`:30-39`).

Props (`:18-26`):

```ts
interface ErrorBoundaryProps {
  where?: string;                 // translated panel name; omit on the root
  recover: 'remount' | 'reload';
  button?: ActionButton;          // defaults to pixelAction
  children: ReactNode;
}
```

What it catches: errors thrown while rendering, in lifecycle methods and in constructors of its descendants (React's error-boundary contract). It does not catch errors in event handlers, async code, timers or the main process. There is no `window.onerror` or `unhandledrejection` handler in the files in scope (unverified for the rest of the renderer).

Logging: `console.error('[ErrorBoundary] <where or "the app">:', error, componentStack)` only. Nothing is sent to main's log (`:10`, `:37-39`).

UI (`ErrorBox`, `:57-77`): a `role="alert"` box with `data-error-boundary={where ?? 'app'}`, a small tag (`error.tag`), one sentence (`error.app` for the root, `error.panel` with `{where}` for a panel), the raw `error.message` in a left-to-right `<code>`, and one button labelled `error.reload` or `error.tryAgain`. For `recover="reload"` the box is wrapped in a `position: fixed; inset: 0` cream panel so it fills the window (`:51-53`).

Reset:

- `'remount'`: `setState({ error: null })`, which renders the children again. If the cause is still present it throws again.
- `'reload'`: `reloadWindow()` from `crashReload.ts`.

Instances found: the root (`main.tsx:48`) and one panel boundary around the History tab keyed by agent id (`AgentDetailPanel.tsx:284`). No other panel is wrapped (grep of `src`).

The `data-error-boundary="app"` attribute is load-bearing: the boot splash watches `#root` for it to get out of the way (8.4).

### 8.3 `crashReload.ts`

Purpose: tell a reload that followed a renderer crash or hang (main reloads the window in `main/rendererHealth.ts`, not in scope) from an ordinary reload, using only renderer storage.

Storage keys:

| Key | Store | Meaning |
|---|---|---|
| `cth.pageAlive` | sessionStorage | set to `'1'` at boot, removed on `pagehide` |
| `cth.pageHiveOpen` | sessionStorage | `'1'` while a hive is open on this page |
| `cth.skipHivePickerOnce` | localStorage | owned by `App.tsx`; next page opens the hive, not the picker |

Functions:

- `crashReloadAtBoot(): { at: number } | null` (`:27-40`). Memoised in a module variable. First call: if `cth.pageAlive` is already present, the previous page never ran `pagehide`, so the result is `{ at: Date.now() }`; otherwise null. Then it sets `cth.pageAlive`, removes `cth.pageHiveOpen`, and registers a `pagehide` listener that removes both. Any storage exception yields null (never claim a crash).
- `markHiveOpen(open: boolean)` (`:43-48`): sets or removes `cth.pageHiveOpen`. Called from `App.tsx:190` on every change of `hiveOpened`.
- `reloadWindow()` (`:52-55`): if `cth.pageHiveOpen === '1'`, set localStorage `cth.skipHivePickerOnce = '1'`, then `window.location.reload()`.

Consumers: `RecoveryNotice.tsx:15` reads `crashReloadAtBoot()` once and shows a bottom-start notice ("window was reloaded at HH:MM") with an OK button, `z-index: 1000`, until dismissed.

Loop protection: none in this file. `reloadWindow` is only ever called from a button click, so the renderer cannot reload itself in a loop through this path. Whether main's health watchdog limits repeated reloads is outside this scope (unverified). A root error that recurs on every boot shows the error box again each time; the person keeps getting the same "Reload the window" button.

Note on the hive flag: `crashReloadAtBoot` removes `cth.pageHiveOpen` at boot and the `pagehide` listener removes it on a normal unload, so after a real crash the flag from the crashed page is cleared before `App` could use it. Returning to the open hive after a crash is therefore not done by this file.

### 8.4 `bootSplash.ts`

The splash is static markup in `src/renderer/index.html:33-37`: `div#cth-splash` inside `#root` with a 56 px `.mk` tile ("MD"), `.title` "MUNDER DIFFLIN" and `.hint` "booting the hive…", styled inline (`index.html:15-28`; fixed, full window, background `#FFF8E7`).

Module state (`:40-48`): `el`, `releasedBy`, `ceiling` timer, `watch` MutationObserver, `holds` counter, `shellClaimed`, `facts: Set<SplashFact>`.

Types and constants (`:30-38`):

```ts
SPLASH_CEILING_MS = 10_000
SPLASH_FADE_MS = 220
SPLASH_Z = '100000'          // module-private
type SplashRelease = 'ready' | 'door' | 'error' | 'ceiling'
type SplashFact = 'roster' | 'orchestrator' | 'board' | 'screen'
SPLASH_FACTS = ['roster', 'orchestrator', 'board', 'screen']
```

Lifecycle:

1. `holdBootSplash(doc = document, ceilingMs = SPLASH_CEILING_MS)` (`:52-67`): no-op if already held or released, or if `#cth-splash` is missing. Sets `z-index: 100000`, moves the element to `document.body` (so React's first render into `#root` does not replace it), starts the ceiling timer, and observes `#root` (childList, subtree) for an element matching `[data-error-boundary="app"]`, releasing with `'error'` when one appears.
2. Release happens once, by the first of four causes:
   - `'ready'`: `claimForShell()` has been called and all four facts are noted (`releaseIfReady`, `:127-129`).
   - `'door'`: `releaseIfDoor()` (`:133-136`) is called by `App` after every commit (`App.tsx:395`); it releases when the splash is held, no blank hold is mounted (`holds === 0`) and the shell has not claimed it. A "door" is a screen drawn instead of the shell (onboarding, hive picker).
   - `'error'`: the root crash box was drawn.
   - `'ceiling'`: 10 s after `holdBootSplash`.
3. `releaseBootSplash(why)` (`:71-91`): clears the timer and observer, waits two animation frames (falls back to `setTimeout(16)` twice when there is no `requestAnimationFrame`), sets `pointer-events: none`, then either removes the element at once under `prefers-reduced-motion: reduce` or fades `opacity` to 0 over 220 ms (`ease-out`) and removes it 260 ms later (`SPLASH_FADE_MS + 40`).

Who feeds the facts:

| Fact | Noted by | When |
|---|---|---|
| `roster` | `store/bootGate.ts:60` (`markReconciled`) | after `reconcileWithLivePtys` ran in `App` |
| `orchestrator` | `BootSplashGate.tsx:20` | `godStatus !== 'booting'` (ready or failed) |
| `board` | `BootSplashGate.tsx:23` | first `refreshTaskLedger()` settled, success or failure |
| `screen` | `BootSplashGate.tsx:24` | on mount of the gate |

`BootSplashGate` calls `claimForShell` in a layout effect (`BootSplashGate.tsx:17`) so `App`'s after-commit `releaseIfDoor` in the same commit does not mistake the shell for a door. `App`'s `BootHold` component (blank cream page while config loads) calls `holdForRecords()` in a layout effect and the returned function decrements the count on unmount (`App.tsx:~115-118`, `bootSplash.ts:104-107`). Facts are kept from before the shell mounts, so an early fact still counts (`:115-120`).

Other exports: `bootSplashReleasedBy()`, `bootSplashHeld()`, `splashWaitingFor()` (facts still missing), `_resetBootSplashForTests()`.

The orchestrator's CLI printing output is deliberately not waited for; a resumed long session can take minutes (`:19-21`).

### 8.5 `MichaelBooting`

`src/renderer/src/components/MichaelBooting.tsx`. No props. Rendered by `App.tsx:517` when `agentCount === 0 && godStatus === 'booting'`, in place of the empty-floor "add agent" prompt. `GodStatus = 'booting' | 'ready' | 'failed'` (`store.ts:~236`).

UI: an absolutely positioned, centred, 360 px wide `PixelPanel variant="dialog"` titled `CLOCKING IN`, four 14 px squares (`#6E1423`) blinking with `cth-blink 1s steps(1, end) infinite` staggered by 0.2 s each, and the sentence "{godName} is settling into the corner office and getting the floor ready. Hang tight…". The outer layer has `pointer-events: none`; the panel re-enables them. The name comes from `useResolvedGodName()` (persisted name, since no agent object exists yet). The title and sentence are hard-coded English, not i18n keys (`:23`, `:47-48`).

### 8.6 `AppSlots`

`src/renderer/src/components/AppSlots.tsx`. Two app-level slots for surfaces that must not depend on which pane is open.

`AppChromeSlot({ children })` (`:30-40`): returns null without children; otherwise an inline-flex `span.cth-titlebar-nodrag` (gap 6) meant for the title bar. The class is required because the title bar is a window drag region. No importer was found in `src` (grep); currently unused.

`AppOverlaySlot({ modal?: ReactNode, transients?: ReactNode[] })` (`:115-124`): returns null when there is no modal and no truthy transient; otherwise

```html
<div class="cth-app-overlay">
  <div class="cth-app-overlay-modal">{modal}</div>   <!-- only when modal is passed -->
  <div class="cth-app-overlay-transients">{transients, falsy removed}</div>
</div>
```

CSS that implements the rules (`src/renderer/src/design/global.css:401-426`):

- `.cth-app-overlay { position: fixed; inset: 0; z-index: 900; pointer-events: none }`, children `pointer-events: auto`. 900 is above Settings (300), the edit modal (500) and the release drop (600), below the quit warning (1000) (`AppSlots.tsx:102-104`).
- `.cth-app-overlay-transients { position: absolute; right: 16px; bottom: 16px; display: flex; flex-direction: column-reverse; align-items: flex-end; gap: 10px }`. The first array item sits nearest the corner. Transients stack; none is suppressed.
- `.cth-app-overlay-modal:not(:empty) ~ .cth-app-overlay-transients { display: none }`. A modal that actually drew something hides the transients without unmounting them, so they keep pushes received meanwhile.

Who fills it (`App.tsx:637-644`): no modal; transients in order `<ToastHost />`, `<CompletionToast />`, `<DegradedToast />`, `<UpdateToast />`. Each self-gates to null. `UpdateToast.tsx:186` and `CompletionToast.tsx:90` note that they do not position themselves.

Known history worth keeping: an earlier `modal ?? transients` hid every transient for several releases because a React element is never null (`AppSlots.tsx:67-73`).

The physically right-anchored corner (`right: 16px`) does not flip for RTL, while `RecoveryNotice` uses `insetInlineStart` (unverified whether that is intended).

---

## 9. Shared pure helpers (`src/shared`)

All are dependency-free or import only other shared modules; none touches the DOM or the store.

### 9.1 `agentCard.ts`

```ts
TAIL_LINES = 3; TAIL_SCAN_ROWS = 80; TAIL_LINE_MAX = 140;
terminalTail(rows: readonly string[], limit = TAIL_LINES, maxLen = TAIL_LINE_MAX): string[]
```

Returns the last `limit` lines of real output from a terminal buffer, oldest first (`:27-48`). Rules: non-array or empty input gives `[]`; `limit` is floored and must be finite and > 0; `maxLen` must be > 1. Scan from the last row upward, at most 80 rows. Skip non-string rows. Collapse whitespace runs to one space and trim. Skip rows with no letter or digit (`/[\p{L}\p{N}]/u`), which removes box rules, spinners, bare prompts. Skip a row equal to the previously accepted row (repainted status line). Truncate to `maxLen - 1` characters plus `…`. Caller: `src/renderer/src/realtime/voiceText.ts`.

### 9.2 `agentOrder.ts`

```ts
AGENT_ORDER_MAX = 1000;
normalizeAgentOrder(input: unknown): string[]
```

This file contains no sort. It only sanitises the stored `config.agentOrder` list (`:6-19`): non-array gives `[]`; keep string entries, trimmed, non-empty, first occurrence only, stop at 1000. Caller: `src/main/config.ts`. How the order is applied to the roster is elsewhere (not in this scope).

### 9.3 `agentRole.ts`

Separates a durable job string ("role" in the hive registry, `description` on the floor roster) from live status captions.

```ts
isDurableRole(text: string | undefined | null): boolean
preferredAgentRole(candidate, fallback, isGod = false): string
roleForHiveSpawn(agent: { description?: string; isGod?: boolean; isAssistant?: boolean }): string | undefined
```

- Transient pattern (`:10`, case-insensitive, whole string): `standby`, `on standby`, `idle`, `awaiting`, `paused`, `resumed`, `working`, `thinking`, `archived`, `starting up`, `reconnecting` (with or without `…`), `running the floor`, `running the office`, `a fresh harness`.
- `isDurableRole`: trimmed non-empty and not matching the pattern (`:12-16`).
- `preferredAgentRole` (`:23-35`): durable candidate, else durable fallback, else non-empty candidate, else non-empty fallback, else `'orchestrator (god)'` when `isGod` or `'agent'`.
- `roleForHiveSpawn` (`:39-50`): orchestrator gets `preferredAgentRole(description, 'orchestrator (god)', true)`; assistant gets `preferredAgentRole(description, "Michael's prep assistant")`; anyone else gets the trimmed description only when durable, otherwise `undefined` so the registry keeps its last real role.

Callers: `src/main/hive.ts`, `useHive.ts`, `store.ts`, `CommandCenterPanel.tsx`, `hooks/respawnAgent.ts`.

### 9.4 `askMeBadge.ts`

Splits the list of tasks waiting on the person into "asked by this agent" and "all". Imports `isLive` (`./agentLive`) and `askClosed` (`./humanAsk`).

```ts
interface AskEntryLike { q?: unknown; a?: string; dismissedAt?: string; from?: string }
interface WaitingTaskLike { assignee?: string; humanQA?: readonly AskEntryLike[] }
interface AskMeBadge { total: number; mine: number }
interface AnswerRoster { godId: string | null; agents: Record<string, { name?: string; archived?: boolean; stopped?: boolean; isAssistant?: boolean }> }

askerOf(w): string
answerRecipient(task, roster): string
ownsAsk(w, agentId, agentName?, isGod = false): boolean
asksFor<T>(waiting: readonly T[], agentId, agentName?, isGod = false): T[]
askMeBadge(waiting, agentId, agentName?, isGod = false): AskMeBadge
```

Rules:

- `askerOf` (`:42-54`): scan `humanQA` from the end for the last entry with a string `q` that is not closed (`askClosed`). If it has a non-empty trimmed `from`, that is the asker. Otherwise (no `from`, or no open entry) the trimmed `assignee`, possibly empty. Only the newest open entry is considered.
- `ownsAsk` (`:81-86`), case-insensitive: no asker means it belongs to the orchestrator only; asker `'god'` belongs to the orchestrator; otherwise it belongs to the agent whose id or name equals the asker.
- `askMeBadge` (`:94-96`): `total = waiting.length`, `mine = asksFor(...).length`. Zero total draws no badge (caller's rule).
- `answerRecipient` (`:68-74`): the lower-cased asker; if empty, `'god'`, or the roster is missing, return `'god'`. Otherwise among roster agents that are not the orchestrator, are live (`isLive`) and not the assistant, match by id first, then by name; return the id, else `'god'`.

Callers: `TasksKanban.tsx` (`askMeBadge`, `askerOf`), `components/askMeActions.ts` (`askMeBadge`, `answerRecipient`). `asksFor` and `ownsAsk` have no direct importer outside this file.

### 9.5 `floorActionWord.ts`

Maps the app's own `agent.action` strings to i18n keys; anything else is a live command shown verbatim.

```ts
floorActionWord(action: string): { key: string; vars: Record<string, string> } | null
actionWords(action: string, t: (key, vars) => string): string
```

Exact-match table (`:5-27`); the key is `office.activity.` + the value:

| `agent.action` | key suffix |
|---|---|
| `idle` | `idle` |
| `compacting context` | `compacting` |
| `thinking` | `live.thinking` |
| `resumed` | `live.resumed` |
| `reading inbox` | `live.readingInbox` |
| `reading a new message` | `live.readingMessage` |
| `starting up` | `live.startingUp` |
| `reconnecting…` | `live.reconnecting` |
| `breaker cleared` | `live.breakerCleared` |
| `revived after sleep` | `live.revivedAfterSleep` |
| `started fresh, last session not found` | `live.startedFresh` |
| `worktree gone — using base repo` | `live.worktreeGone` |
| `worktree gone, using base repo` | `live.worktreeGone` |
| `spawned` | `live.spawned` |
| `awaiting` | `live.awaiting` |
| `waiting on you` | `live.waitingOnYou` |
| `waiting on god` | `live.waitingOnOrchestrator` |
| `asking a question` | `live.asking` |
| `restarting…` | `live.restarting` |
| `continuing…` | `live.continuing` |
| `recreating terminal…` | `live.recreatingTerminal` |

Patterns (`:32-36`): `^using (.+)$` gives `office.activity.live.using` with `{ tool }`; `^switching to (.+)…$` gives `office.activity.live.switchingTo` with `{ engine }`. No match returns null. `actionWords` returns `t(key, vars)` or the raw action. Matching is case-sensitive and exact, so the writers of `agent.action` (for example `statusAfterDelivery` writing `'reading a new message'` and `statusWhenBreakerClears` writing `'breaker cleared'`) must use these strings byte for byte.

Callers: `AgentCard.tsx`, `FullscreenTerminal.tsx`, `scene/office/OfficeFloor.tsx`.

### 9.6 `menuPlacement.ts`

```ts
interface MenuPoint { x: number; y: number }
interface MenuSize { w: number; h: number }
MENU_MARGIN = 8;
placeMenu(at: MenuPoint, size: MenuSize, view: MenuSize, margin = MENU_MARGIN): { left: number; top: number }
```

Per axis, with pointer `p`, menu length `len`, viewport `room` (`:17-22`):

1. If `p + len <= room - margin`, use `p` (opens below and to the right of the pointer).
2. Otherwise flip: `flipped = p - len`, then clamp: `max(margin, min(flipped, room - margin - len))`.

A menu longer than the viewport ends up pinned at `margin`. The size is measured by the caller after the menu is drawn. Caller: `FileTree.tsx`.

### 9.7 `ago.ts`

```ts
formatAgo(ts: number | undefined | null, now = Date.now()): string
```

Non-number or non-finite gives `''`. `s = max(0, floor((now - ts) / 1000))`, so a future stamp is `now`.

| Range | Output |
|---|---|
| `s < 10` | `now` |
| `s < 60` | `${s}s` |
| `m = floor(s/60) < 60` | `${m}m` |
| `h = floor(m/60) < 48` | `${h}h` |
| else | `${floor(h/24)}d` |

Hours run to 47h before switching to days. The strings are not localised. Caller: `components/agentRow/Ago.tsx`.

### 9.8 `avatars.ts`

The data vocabulary for sprites. A sprite is drawn by `portraitArt.ts` from a flat recipe; this module has the option lists, the recipe type, validation, the seeded generator and the preset table. It does not contain the named Office cast (that lives with the painter).

Option lists and counts:

| Const | Count | Values (`avatars.ts` line) |
|---|---|---|
| `SKINS` | 6 | pale, light, tan, brown, dark, deep (:29) |
| `FACES` | 6 | oval, round, square, long, heart, heavy (:32) |
| `EYES` | 6 | normal, wide, dot, squint, happy, lashed (:35) |
| `BROWS` | 6 | flat, angry, raised, soft, thick, arched (:38) |
| `NOSES` | 4 | small, normal, long, wide (:41) |
| `MOUTHS` | 6 | neutral, smile, frown, grin, open, smirk (:44) |
| `FACIALS` | 4 | mustache, mustacheSm, stubble, goatee (:47) |
| `HAIR_STYLES` | 13 | styleShort, styleFloppy, styleFrame, styleBun, styleCurly, styleMessy, styleRecede, styleSpiky, styleBald, styleLong, styleAfro, styleBuzz, styleMohawk (:50-53) |
| `GARMENTS_MEN` | 11 | suit, dressshirt, shirt_open, polo, sweater, sweater_v, tee, hoodie, vest, blazer_tee, turtleneck (:58-60) |
| `GARMENTS_WOMEN` | 11 | blouse, cardigan, shirt_w, boatneck, dress, wrap, blazer_w, stripe_tee, hoodie, cami, turtleneck (:61-63) |
| `CLOTHS` | 20 | union of both wardrobes (hoodie and turtleneck shared) (:64-68) |
| `HAS_TIE` | 3 | suit, dressshirt, vest (:72) |
| `HAS_C2` | 7 | polo, cardigan, tee, blazer_tee, blazer_w, stripe_tee, sweater_v (:74) |
| `HAIR_COLOURS` | 15 | named RGB map (:251-255) |
| `CLOTH_COLOURS` | 20 | named RGB map (:256-261) |
| `TIE_COLOURS` | 7 | RGB array (:262) |
| `EYE_COLOURS` | 4 | RGB array (:263) |
| `LIP_COLOURS` | 3 | RGB array (:264) |
| `NATURAL_HAIR` (private) | 12 | the first twelve hair colour names (:283) |

Types (`:27`, `:76-121`):

```ts
type RGB = [number, number, number];
interface HairArgs { part?: 'L' | 'R'; recede?: number; length?: number; vol?: number }
interface AvatarRecipe {
  skin: Skin; face?: Face; eyes?: Eyes; eyec?: RGB; brow?: Brow; nose?: Nose; mouth?: Mouth; mouthc?: RGB;
  blush?: boolean; facial?: Facial; glasses?: boolean;
  hair: HairStyle; hairc: RGB; hairargs?: HairArgs;
  cloth: Cloth; c1: RGB; c2?: RGB; tie?: RGB; pants?: RGB;
  heavy?: boolean; lashes?: boolean;     // legacy flags
}
interface CustomAvatar { id: string; name: string; recipe: AvatarRecipe; createdAt: string; updatedAt: string }
```

Ids (`:123-146`): `CUSTOM_PREFIX = 'custom:'`, `PRESET_PREFIX = 'preset:'`; `isCustomAvatarId`, `isPresetAvatarId`, `customAvatarId(id)`, `presetAvatarId(n)`; `presetIndexOf(id)` returns the number only when the suffix is digits only and `< PRESET_COUNT`, else null; `newCustomAvatarId(now = Date.now())` is `now.toString(36)` plus a random number below `0xffffff` in base 36 padded to 5 characters. An agent references a custom avatar as `character: 'custom:<id>'`; custom avatars are stored in `config.json` under `avatars`.

Limits (`:151-154`): `MAX_CUSTOM_AVATARS = 48`, `MAX_AVATAR_NAME = 24`, id pattern `/^[a-z0-9]{4,40}$/`.

Validation:

- `sanitizeAvatarName(v)` (`:158-161`): non-string gives `''`; collapse whitespace, trim, cut to 24, trim again.
- `normalizeCustomAvatar(input, now = ISO now)` (`:165-175`): null unless the id matches, the name survives sanitising and the recipe normalises; unparseable timestamps are replaced with `now`.
- `normalizeRecipe(input)` (`:187-219`): null unless `skin`, `hair`, `cloth` are known values and `hairc`, `c1` are valid RGB (three finite numbers 0 to 255, rounded). Unknown optional values are dropped, not fatal. `hairargs.length` is clamped to 0..31 and `vol` to 0..3, both rounded. Result is passed through `migrateRecipe`.
- `migrateRecipe(r)` (`:224-234`), idempotent: default `face` is `'heavy'` when legacy `heavy` else `'oval'`; default `eyes` is `'lashed'` when legacy `lashes` else `'normal'`; defaults `brow: 'flat'`, `nose: 'normal'`, `mouth: 'neutral'`; then `heavy` and `lashes` are rewritten from `face` and `eyes`.
- `recipeKey(r)` (`:239-248`): a `|`-joined string of 22 fields in fixed order (after migration), colours as `r.g.b`, used as the painter's cache key.
- `rgbToHex(c)` (`:266-268`).

Generator and presets (`:271-331`):

- `rng(seed)` is mulberry32. `randomRecipe(seed: number, group?: 'men' | 'women'): AvatarRecipe` is deterministic per seed. Draw order matters for reproducibility: group (if not given), hair style, hair args by style (`styleShort`/`styleRecede`: part, 30% `recede = 1`; `styleFrame`: length 16..20, vol 0..2; `styleMessy`: length 9..15; `styleLong`: length 21..25), garment from the group's wardrobe, skin, hair colour (90% natural), `c1`, face, eyes (women 60% `lashed`), brow, nose, mouth, blush (women 40%, men 10%), glasses 25%, then `c2` when the garment has one, tie 70% when the garment takes one, facial hair for men 30%, non-default eye colour 15%, lip colour `LIP_COLOURS[1]` for women 25%.
- `PRESET_SEED_BASE = 1000`, `PRESET_COUNT = 24`. `presetRecipe(n)` clamps `n` to 0..23 and returns `randomRecipe(1000 + i, i % 2 === 0 ? 'men' : 'women')`: twelve per wardrobe, interleaved. Presets are seeds, not stored objects, so changing the generator or the order of any option list changes every preset.

Callers: `src/main/config.ts` (`normalizeCustomAvatar`, `normalizeRecipe`, `newCustomAvatarId`, `MAX_CUSTOM_AVATARS`, `sanitizeAvatarName`), `scene/office/avatarRegistry.ts`, `scene/office/portraitArt.ts` (`presetRecipe`, `migrateRecipe`, `recipeKey`, `presetIndexOf`), `scene/office/castRoster.ts`, `scene/office/costumes.ts`, `scene/office/cast.ts`. `randomRecipe` is called only through `presetRecipe` in `src` (the avatar editor's "randomise" may call it; unverified, no importer found by name).

### 9.9 `pickName.ts`

```ts
nameAfterPick(current: string, chosen: boolean, suggested?: string): string
```

Rules (`:9-13`): no suggestion returns `current`; a name the person chose (`chosen`) and that is not blank stays; otherwise the suggestion replaces it. Caller: `AddAgentModal.tsx`.

---

## 10. Focus mode and compact latch (as pinned by tests)

Tests are `node:test` files in `test/*.cjs` that load TypeScript through `test/load-ts.cjs` (transpile-only, resolves `@shared/`), so the modules under test must stay free of React, zustand and DOM imports.

### 10.1 Focus mode (`src/renderer/src/store/focusMode.ts`, `test/focus-mode.test.cjs`)

Focus mode is the full-window terminal for one agent. State: `fullscreenAgentId: string | null` and `prefersFocusMode: boolean` (`store.ts:253`, `:257`). The preference is persisted as a boolean in localStorage `cth.prefersFocusMode` (`'1'`/`'0'`, `store.ts:477`, `:832`), never as an agent id.

```ts
interface FocusCandidate { id: string; ptyId?: string }
refocusAfterRemoval(fullscreenAgentId, agents, selectedId): string | null
focusOnLoad(prefersFocusMode, selectedId): string | null
restoreFocus(prefersFocusMode, fullscreenAgentId, agents, selectedId): string | null
```

Pinned behaviour:

| Function | Case | Result |
|---|---|---|
| `refocusAfterRemoval` | not in focus mode (`null`) | `null`; a removal never turns focus mode on |
| | focused agent still exists | unchanged |
| | focused agent removed | `selectedId`, else first agent's id, else `null` |
| `focusOnLoad` | preference on | `selectedId` (may be null) |
| | preference off | `null` |
| `restoreFocus` | preference off | returns `fullscreenAgentId` unchanged |
| | already focused | unchanged (does not jump to the selection) |
| | preference on, not focused | the selected agent if it has a `ptyId`, else the first agent with a `ptyId`, else `null` |

Store wiring: `focusOnLoad` at construction (`store.ts:886`); `refocusAfterRemoval` in all three removal paths including the startup reconcile (`store.ts:1020`, `:1050`, `:1361`); `setFullscreen(id)` is the explicit toggle and the only writer of the preference (`store.ts:1377-1384`); `refocusFullscreen(id)` moves focus without touching the preference (`:1385`); `restoreFocusMode()` applies `restoreFocus` and skips the state write when the id is unchanged (`:1386-1390`). `App.tsx:~381-384` calls `restoreFocusMode()` on every change of the agents array once onboarding is complete, because at launch every restored agent carries a dead PTY id and is pruned before the orchestrator respawns. Escape in `FullscreenTerminal` calls `setFullscreen(null)` unless the Add or Edit agent modal is open (`FullscreenTerminal.tsx:~297-308`); its re-home effect uses `refocusFullscreen` so an agent disappearing never clears the preference (`:~310-320`).

### 10.2 Compact latch (`test/compact-latch.test.cjs`)

The latch is `lastCompactUsed: Record<agentId, number>`, a React ref in `useHive.ts:322`: the token count at which the last `/compact` was actually delivered to that agent. `decideContextTrigger` skips a compact when the agent's current count equals the latched value (`src/shared/contextTriggerDecide.ts:262`), because Claude's count does not change after a refused or no-op compact and the agent would otherwise be told to compact every cycle at the same number.

Two behaviours the test names:

- (a) An undeliverable agent gets nothing enqueued. The trigger applies the same `canDeliverToAgent` gate the drain uses before it queues a context command (`contextTriggerDecide.ts:223-229`, comment "Gate #109-2"). Pinned values with a 30 000 ms quiesce: `blocked` false; `idle` with null quiet true; `looping` below the threshold false, at it true, null false.
- (b) The latch is written only when delivery happened. The token count rides on the queued message as `compactUsed` and the single write is in the drain's success callback: `if (sent && message?.compactUsed !== undefined) { lastCompactUsed.current[a.id] = message.compactUsed; }` (`useHive.ts:1382-1384`). The test asserts there is exactly one write to `lastCompactUsed.current[...]` in `useHive.ts` and that `deliverWithAcknowledgement` returns `false` without acknowledging on a rejected send and `true` with one acknowledgement on success.

Current state of the test: it fails. Running `node --test test/compact-latch.test.cjs` gives 5 pass, 1 fail. The failing case, "(a) fire() refuses an undeliverable agent BEFORE it enqueues", greps `useHive.ts` for the literal gate line and the "Gate #109-2" comment, but that gate was moved into `src/shared/contextTriggerDecide.ts` and now takes a `questionOpen` argument. The behaviour is still present; the source-text assertion is stale. The same file's comment that `queueDelivery.ts` "has zero imports" is also stale (it re-exports from `@shared/contextTriggerDecide`).

The latch is in renderer memory only: a reload or restart clears it, so the first trigger after a restart can queue one redundant compact (inferred from `useRef`; no persistence found).

### 10.3 Queue delivery (`test/queue-delivery.test.cjs`)

Pins, with `QUIESCE_MS = 12_000`:

- Acknowledgement happens only after the send promise resolves; a rejected send returns `false` and does not acknowledge.
- `canDeliverToAgent('idle', null | 0, Q)` is true.
- `looping`: true at `Q` and above, false at `Q - 1`, false with `null`.
- `waiting` and `blocked`: false at any silence.
- `working` and `thinking`: false at any silence (the quiescence sweep, not the drain, turns a finished turn into `idle`).
- `checkPrecondition`: nudge with mail sends; nudge with empty inbox drops; unreadable inbox sends; a message without a precondition never reads the inbox.

Not covered by tests: `stuckHeadAction`, `statusAfterDelivery`, `statusWhenBreakerClears`, `canSendNowMidTurn`, `forceCompactDue`, `promptSeenSince`, `stuckHeadsReleasedBy`, and the outcome branches `held`/`behind`/`stuck`/`gone`/`moved` of `deliverWithAcknowledgement` (not in the test files in scope; other test files unverified).

### 10.4 Office WebGL recovery (`test/office-gl-recovery.test.cjs`, `src/renderer/src/scene/office/glRecovery.ts`)

Background: Chromium caps live WebGL contexts per renderer (about 16) and evicts the oldest. The office floor's context is created first and every xterm terminal with the WebGL addon takes another, so on a busy floor the office canvas loses its context.

Pinned behaviour:

- `installContextLossRecovery(canvas, { onRebuild, onGiveUp?, schedule?, log?, maxRebuilds?, delayMs? })` returns an uninstall function. On `webglcontextlost` it calls `preventDefault()` (required for the browser to restore the context) and schedules `onRebuild` after `DEFAULT_REBUILD_DELAY_MS = 1500` (must be at least 500); never rebuilds synchronously.
- At most `DEFAULT_MAX_REBUILDS = 3` rebuilds per install; the next loss calls `onGiveUp` once and logs a message matching `/giving up/i`; further losses do nothing.
- After uninstall, a pending rebuild does not fire and no new loss is handled. Each install has its own budget.
- `isContextUnavailableError(err)`: true for messages such as Pixi's "This browser does not support WebGL", "WebGL not supported", "WebGPU is not available", "Unable to create a WebGL context", "Failed to get rendering context", following `cause` up to 5 levels; false for asset or type errors and for null/undefined.
- `planInitFailure(err, attemptsUsed, { maxRetries?, delayMs? })`: not a context error gives `{ action: 'report' }` at any attempt count; otherwise `{ action: 'retry', delayMs: 1500, attempt: attemptsUsed + 1 }` while `attemptsUsed < DEFAULT_MAX_INIT_RETRIES (3)`, then `{ action: 'give-up' }`.

### 10.5 Renderer sandbox (`test/renderer-sandbox.test.cjs`)

Parses `src/main/index.ts` with the TypeScript compiler API and requires that every `new BrowserWindow(...)` has a literal options object with a literal `webPreferences` containing `sandbox: true` written explicitly (`src/main/index.ts:4245`). Consequence for the rebuild: the preload must work inside the Chromium sandbox (only `contextBridge`, `ipcRenderer`, `webUtils` and similar), and no window may be created with computed options.

---

---

## 11. Renderer logic that belongs in the main process

The agents and their PTYs live in main and keep running when the window reloads, hangs or closes. Everything below runs only while a renderer is alive and its React tree is mounted, and most of it keeps its working state in refs that a reload erases.

| # | Logic | Where | Why it belongs in main |
|---|---|---|---|
| 1 | Orchestrator bootstrap: decide whether Michael is running, build his command line, spawn him, type `/remote-control` and the orientation prompt | `useHive.ts:495-633` | The floor has no orchestrator until a window passes the hive picker. Main already owns `spawnPty`, the registry and `--resume`; the renderer adds a 1200 ms timer, a StrictMode guard and error-string matching (`refusedBecauseAlive`) |
| 2 | Message queue storage and drain: per-agent queues, head-of-line rules, cooldown, retries, stuck handling, delivery proof, "not delivered" timers | `store.ts:1124-1324`, `useHive.ts:1065-1405`, `hooks/queueDelivery.ts` | No delivery without a window. Each pass makes 1-4 IPC round trips to ask main for facts main already has, then asks main to type. Queue lives in localStorage plus a debounced file mirror |
| 3 | Inbox wake: poll every agent's inbox every 4 s and queue a nudge | `useHive.ts:957-1012` | Main owns the inbox files and already has its own nudge path (the comment on `submitToPty` mentions "main's own inbox nudge"). The `nudged` dedup set is renderer memory, so every reload re-nudges for everything still in an inbox |
| 4 | Agent status derivation from hook events, breaker state and PTY silence | `useHive.ts:636-774, 903-943` | Status gates delivery and is what `fleet.json` should report. Main receives the hook events first and tracks `lastOutputAt` itself; the renderer re-derives status and main has to ask the renderer-held queue logic for decisions |
| 5 | Open-question tracking (`OpenQuestionTracker`) | `store/openQuestions.ts`, fed at `useHive.ts:651` | A safety hold that prevents typing Return into a menu. It is lost on reload, at which point the hold disappears while the menu is still on screen |
| 6 | Context triggers: who gets `/compact` or `/clear`, the compact latch, the turn-end road, forced compact (pressing Escape in an agent's terminal) | `useHive.ts:1557-1635, 1083-1095, 1370-1389` | Policy over agent sessions; the latch (`lastCompactUsed`) and `compactTypedAt` are refs lost on reload, so a reload can cause a repeat compact |
| 7 | Switch-of-work clear and Codex size clear sequencing (hand-off, clear, wake ordering) | `useHive.ts:400-452, 1173-1193, 1641-1649` | Main holds most of the state already and the renderer asks it through three separate calls (`hiveWakeText`, `hiveSwitchClearGate`, `hiveCodexSizeClearText`); the comment notes "a window reload loses only this" |
| 8 | Slack inbound routing: choose the responder, build the instruction, create the task card | `useHive.ts:1417-1442, 1333-1357` | A Slack message arriving with no window open is not queued anywhere by this code (main's own handling is outside this scope). The comment says main applies the same responder rule from the same shared module, so the decision is made twice |
| 9 | Terminal work orders for engines that cannot read their inbox, and the "handoff failed" notice to Michael | `useHive.ts:866-889` | Mail routing |
| 10 | Roster persistence: the list of agents, archived and restorable agents, queues | `store.ts:484-857` | The renderer is the system of record for the roster and writes it through sync IPC reads, localStorage and a debounced file write, with a "which source wins" rule. The hive registry in main holds an overlapping copy; the two are reconciled in at least four places (`reconcileWithLivePtys`, `applyRestoreGate`, role healing, the sleep poll) |
| 11 | Restore, reopen and auto-revive: command reconstruction, worktree probing, `--resume`, kill-then-respawn after sleep | `hooks/useRestoreTeam.ts`, `hooks/respawnAgent.ts`, `useHive.ts:1659-1734` | Process lifecycle. After the machine wakes, wedged PTYs are only revived if a window is open; the renderer has to pass a `'revive'` reason so main does not delete the worktree it is about to reuse |
| 12 | Spawn command construction (`buildSpawnCommand`, `commandWithModel`, `tokenizeCommand`) | `store/config.ts:462-491` and callers | The renderer assembles the executable and arguments main will run, including the permission-bypass flag from `autoMode`. Main should build the command from `{ provider, model }` and config it owns |
| 13 | Building the `Agent` card for a main-initiated spawn (character by name match, accent by id hash) | `useHive.ts:1463-1513` | Each window would compute its own; the result is then persisted by whichever window wrote last |
| 14 | Standing context for hookless engines (prepending `<goal>` and the response-style block to typed text) | `useHive.ts:75-111` | Text shaping for the PTY; main's own typed messages (its nudge) do not pass through it |
| 15 | Context-limit guessing and `/context` output sniffing | `useHive.ts:779-806`, `usePtyParser.ts:37-103` | Main reads the transcript and the status line; the renderer guesses 200k vs 1M from the model name and parses terminal text |
| 16 | Role healing: write roster descriptions back to the registry | `useHive.ts:456-472` | Two stores correcting each other at boot |
| 17 | Terminal screen reading and the input-line model that main probes before typing (`answerTerminalProbe`, draft/picker detection) | `components/terminalPool.ts`, `terminalAutomation.ts` (section 6.11) | Main's ability to type safely depends on a pooled renderer xterm |
| 18 | Telemetry aggregation (rates, sparklines) | `hooks/useTelemetry.ts` | Recomputed per hook instance from the moment each mounts; two components show different rates for the same agent |
| 19 | Reporting floor state to main (`reportFloorState`) and answering "is the hive open" | `App.tsx:311-314` | Symptom of main not knowing whether the floor is running because the renderer starts it |

What should stay in the renderer: view state (selection, sidebar width and tab, focus mode, drafts, IDE open state), xterm instances and their rendering, and optimistic UI.

---

## 12. Constants and timeouts

### 12.1 Application core (sections 1-5)

| Name / literal | Value | Location | Purpose |
|---|---|---|---|
| God bootstrap delay | 1200 ms | `useHive.ts:631` | Wait before checking live PTYs and spawning Michael |
| `REMOTE_CONTROL_SETTLE_MS` | 1500 ms | `useHive.ts:52` | Pause after `/remote-control` |
| `BOOT_GRACE_MS` | 35 000 ms | `useHive.ts:65` | No auto-typing into a freshly spawned agent |
| `SEED_BOOT_MS` | 12 000 ms | `useHive.ts:69` | Delay before typing a TUI seed |
| Seed scan interval | 1500 ms | `useHive.ts:1057` | |
| `QUIESCE_IDLE_MS` | 12 000 ms | `useHive.ts:61` | PTY silence that counts as turn end |
| `QUIESCE_POLL_MS` | 4000 ms | `useHive.ts:62` | `listPtys` poll |
| Inbox poll | 4000 ms | `useHive.ts:1010` | `hiveInbox` per agent |
| Sleep-flag poll | 2000 ms | `useHive.ts:490` | `hiveRegistry` |
| Context backfill | first 3000 ms, then 15 000 ms | `useHive.ts:803-804` | `agentContext` |
| Context window guess | 200 000 / 1 000 000 tokens | `useHive.ts:796-797` | Used for `progress` only |
| `progress` scale | 0-8 | `useHive.ts:798, 855` | `round(tokens / limit * 8)` |
| `FLUSH_COOLDOWN_MS` | 4500 ms | `useHive.ts:1067` | Minimum gap between queue sends to one agent |
| `MAX_SEND_ATTEMPTS` | 3 | `useHive.ts:1071` | Failed writes before a message is dropped |
| Drain debounce / backstop | 200 ms / 3000 ms | `useHive.ts:1399, 1402` | |
| Forced-compact memory | 60 min | `useHive.ts:1364` | Expiry of the "Escape pressed" map |
| `FORCE_COMPACT_AFTER_MS` | 60 000 ms | `queueDelivery.ts:199` | Wait before Escape is pressed for a forced compact |
| `STUCK_MAX_AUTO_PRESSES` | 3 | `queueDelivery.ts:45` | Automatic press-only passes on a stuck head |
| `submitToPty` default `settleMs` | 250 ms | `useHive.ts:144` | |
| `NOT_DELIVERED_AFTER_MS` | 180 000 ms | `useHive.ts:195` | Unproved send becomes "Not delivered" |
| Session-proof slack | 2000 ms, last 150 history items | `useHive.ts:204-205` | `promptInSession` |
| `UNPROVED_KEPT`, `PROMPTS_SEEN_KEPT` | 8, 8 | `useHive.ts:166, 177` | |
| `TURN_END_READING_MS` | 10 000 ms | `shared/contextTriggerDecide.ts:193` | Late token count still counts for the turn end |
| `COMPACT_AWAIT_MAX_MS` | 30 min | `shared/contextTriggerDecide.ts:184` | Max wait for a typed compact to end |
| `REVIVE_DEBOUNCE_MS` | 8000 ms | `useHive.ts:1663` | Auto-revive coalescing |
| Default spawn grid | 100 x 30 | `useHive.ts:543-544`, `respawnAgent.ts:84-85` | |
| `AUTO_RESTORE_DELAY_MS` | 2500 ms | `useRestoreTeam.ts:43` | Delay before the automatic restore |
| `BOOT_WAIT_CAP_MS` | 30 000 ms | `shared/bootGate.ts:59` | Boot overlay cap |
| `BOOT_SKIP_AFTER_MS` | 3000 ms | `shared/bootGate.ts:61` | "Continue without waiting" appears |
| Boot gate tick | 250 ms | `store/bootGate.ts:131` | |
| Roster file debounce | 500 ms | `store.ts:558` | `rosterWrite` |
| `SENT_LOG_CAP` | 200 per agent | `store.ts:751` | |
| Sidebar width | min 320, max 1200, default 420 px | `store.ts:811-813, 1415` | |
| Task ledger poll | 5000 ms default | `store/taskLedger.ts:108` | Shared timer at the minimum requested |
| PTY parser idle drift | 4000 ms | `usePtyParser.ts:69` | |
| PTY parser prompt window | last 400 chars | `usePtyParser.ts:149` | Block-hint search |
| Context-limit sniff floor | 100 000 | `usePtyParser.ts:97` | |
| Typewriter | 90 cps, min 8 ms tick | `useTypewriter.ts:12, 24` | |
| Folder check debounce | 200 ms | `useFolderCheck.ts:27` | |
| `SPARK_LEN` | 14 | `useTelemetry.ts:71` | |
| Span cap | 200 | `useTelemetry.ts:160` | |
| Mock loop `TICK_MS` | 1800 ms | `store/mockEvents.ts:58` | |
| `ASSISTANT_MODEL` | `'claude-sonnet-4-6[1m]'` | `store/config.ts:211` | |
| Title bar height | 36 px | `App.tsx:430` | |
| Boot overlay z-index | 800 | `App.tsx:77` | |

### 12.2 Terminal layer

See section 6.13.

### 12.3 Queue, error handling, boot chrome and shared helpers

| Name | Value | File:line | Purpose |
|---|---|---|---|
| `FOCUS_COMPOSER_EVENT` | `'cth:focus-composer'` | `MessageQueueComposer.tsx:14` | window event that focuses an agent's composer |
| terminal block poll | 1000 ms | `MessageQueueComposer.tsx:428` | composer reads why delivery is held |
| asking poll | 1000 ms | `MessageQueueComposer.tsx:459` | composer reads whether a prompt is on screen |
| wake-unconfirmed poll | 5000 ms | `MessageQueueComposer.tsx:446` | composer reads unconfirmed wakes |
| delivery-paused poll | 2000 ms | `MessageQueueComposer.tsx:479` | composer reads the floor pause |
| queue list max height | 280 px | `MessageQueueComposer.tsx:305` | scroll area for rows |
| expanded row max height | 220 px | `MessageQueueComposer.tsx:547` | one long message cannot fill the list |
| row clamp | 2 lines | `MessageQueueComposer.tsx:549` | collapsed row |
| textarea rows / min / max | 5 / `lh*5+14` / `lh*18` | `MessageQueueComposer.tsx:370-380` | composer box size, `lh = round(font*1.4)` |
| `STUCK_MAX_AUTO_PRESSES` | 3 | `queueDelivery.ts:45` | automatic press-only passes on a stuck head |
| `MID_TURN_INPUT_PROVIDERS` | `['claude']` | `queueDelivery.ts:171` | engines that accept input mid-turn |
| `FORCE_COMPACT_AFTER_MS` | 60 000 | `queueDelivery.ts:199` | wait before Escape stops a turn for a queued compact |
| `FORCE_COMPACT_PROVIDERS` | `['claude']` | `queueDelivery.ts:200` | engines Force compact applies to |
| `FORCE_COMPACT_CARRY_ON` | fixed sentence | `queueDelivery.ts:201` | queued at the front after a forced compact |
| `QUIESCE_IDLE_MS` | 12 000 | `useHive.ts:61` | PTY silence that counts as quiet |
| `QUIESCE_POLL_MS` | 4000 | `useHive.ts:62` | quiescence sweep period |
| `BOOT_GRACE_MS` | 35 000 | `useHive.ts:65` | no automatic typing after a spawn |
| `submitToPty` `settleMs` default | 250 | `useHive.ts:144` | pause after a submit |
| `NOT_DELIVERED_AFTER_MS` | 180 000 | `useHive.ts:195` | no proof by then means "not delivered" |
| `UNPROVED_KEPT` / `PROMPTS_SEEN_KEPT` | 8 / 8 | `useHive.ts:~166`, `~178` | late-proof bookkeeping per agent |
| `FLUSH_COOLDOWN_MS` | 4500 | `useHive.ts:1067` | minimum gap between attempts per agent |
| `MAX_SEND_ATTEMPTS` | 3 | `useHive.ts:~1071` | failed writes before a message is dropped |
| drain debounce | 200 ms | `useHive.ts:1399` | coalesce store changes |
| drain backstop interval | 3000 ms | `useHive.ts:1402` | periodic flush |
| forced-compact memory | 60 min | `useHive.ts:1364` | forget which heads got an Escape |
| `STALE_PICKER_MS` | 1 800 000 | `terminalAutomation.ts:51` | an untouched picker stops blocking |
| `CLAUDE_PASTE_MAX_CHARS` / `_LINES` | 700 / 3 | `shared/providerAutomation.ts:279-280` | bracketed paste piece size |
| `CLAUDE_SUBMIT_KEY` | `'\x1b[13u'` | `shared/providerAutomation.ts:275` | submit key for Claude |
| `CLAUDE_CSI_U_FLOOR` | `[2, 1, 282]` | `shared/providerAutomation.ts:278` | oldest Claude Code that reads the key |
| `SENT_LOG_CAP` | 200 | `store.ts:751` | sent-log rows kept per agent |
| `LS_QUEUES` | `'cth.messageQueues'` | `store.ts:473` | localStorage key for queues |
| `LS_SENT` | `'cth.sentLog'` | `store.ts:474` | localStorage key for the sent log |
| `LS_FOCUS_MODE` | `'cth.prefersFocusMode'` | `store.ts:477` | localStorage key, `'1'`/`'0'` |
| `ALIVE` | `'cth.pageAlive'` | `crashReload.ts:13` | sessionStorage crash marker |
| `HIVE_OPEN` | `'cth.pageHiveOpen'` | `crashReload.ts:15` | sessionStorage, hive open on this page |
| `SKIP_PICKER` | `'cth.skipHivePickerOnce'` | `crashReload.ts:17` | localStorage, skip the picker next load |
| `SPLASH_CEILING_MS` | 10 000 | `bootSplash.ts:30` | longest the splash waits |
| `SPLASH_FADE_MS` | 220 | `bootSplash.ts:32` | fade duration; removal 40 ms later |
| `SPLASH_Z` | `'100000'` | `bootSplash.ts:34` | splash z-index |
| overlay z-index | 900 | `design/global.css:401` | app overlay layer |
| transient corner | right 16, bottom 16, gap 10 | `design/global.css:412-417` | toast stack position |
| RecoveryNotice z-index | 1000 | `RecoveryNotice.tsx:23` | crash-reload notice |
| MichaelBooting blink | 1 s, 0.2 s stagger, 4 blocks | `MichaelBooting.tsx:30-38` | loader animation |
| `TAIL_LINES` / `TAIL_SCAN_ROWS` / `TAIL_LINE_MAX` | 3 / 80 / 140 | `shared/agentCard.ts:9-15` | terminal tail reading |
| `AGENT_ORDER_MAX` | 1000 | `shared/agentOrder.ts:3` | cap on stored order list |
| `MENU_MARGIN` | 8 | `shared/menuPlacement.ts:14` | menu distance from window edge |
| ago thresholds | 10 s, 60 s, 60 m, 48 h | `shared/ago.ts:11-17` | `now` / `s` / `m` / `h` / `d` |
| `MAX_CUSTOM_AVATARS` | 48 | `shared/avatars.ts:151` | custom avatars per install |
| `MAX_AVATAR_NAME` | 24 | `shared/avatars.ts:153` | avatar (and suggested agent) name length |
| `PRESET_SEED_BASE` / `PRESET_COUNT` | 1000 / 24 | `shared/avatars.ts:326-327` | built-in presets |
| `DEFAULT_MAX_REBUILDS` | 3 | `scene/office/glRecovery.ts:39` | context-loss rebuilds per mount |
| `DEFAULT_REBUILD_DELAY_MS` | 1500 | `scene/office/glRecovery.ts:40` | delay before a rebuild or init retry |
| `DEFAULT_MAX_INIT_RETRIES` | 3 | `scene/office/glRecovery.ts:112` | init retries when no context is available |
| `READY_TIMEOUT_MS` etc. | see 7.6 | `main/ptySubmit.ts:96-130` | main-side delivery waits (other section owns these) |

---

## 13. Problems and rebuild notes

Section 6.15 lists terminal-layer problems and the problems found in sections 7 to 10 are listed in 13.5. This part covers the application core and the cross-cutting issues.

### 13.1 Architecture

1. **The renderer is the control plane.** `useHive` boots the orchestrator, derives agent status, wakes agents, delivers messages, runs compaction policy and revives processes (section 11). None of it runs without a mounted window, and all of its working state is in React refs. Rebuild: main owns agent lifecycle, status, queues and delivery; the renderer subscribes to snapshots plus deltas and sends intents (`sendMessage`, `withdraw`, `restart`).
2. **Two systems of record for the roster.** The renderer's roster (localStorage + `roster.json`) and main's hive registry overlap and are reconciled by ad hoc code in four places, each added after a specific incident (archived agents restarting, one hive's team appearing in another, the floor going blank in the packaged build, roles overwritten by status strings). Rebuild: one roster in main, keyed by hive; the renderer keeps only view preferences, keyed by hive id.
3. **Persistence is hand-written inside reducers.** Every action calls `persist*` from inside the `set()` callback, which is why `rosterMirror` exists as a shadow copy. Side effects (IPC `wakeAgent`, `historyAdd`, `withdrawPtySubmit`) also run inside `set()` callbacks (`store.ts:1174, 1183, 1320`). Rebuild: pure reducers; persistence and IPC in a subscriber or middleware.
4. **Module import has side effects.** `store.ts` does sync IPC and localStorage I/O at import; `config.ts` fires an IPC call at import; `bootGate`, `taskLedger`, `useRestoreTeam`, `reopenAgent`, `openQuestions` and three maps in `useHive` are module singletons. Tests need a stubbed `window`, hot reload duplicates or strands state, and a second window would share nothing.
5. **Sync IPC on the boot path** (`rosterReadSync`, `harnessHomeSync`) blocks the renderer before first paint. Rebuild: load state asynchronously behind the existing splash.
6. **Config has three partial copies in the renderer** (`App` local state, `avatars` and `webhookTriggers` mirrors in the store, `hasOpenAiKey`), and intervals in `useHive` close over stale config, patched with refs rewritten on every render (`useHive.ts:376-388`). `HarnessConfig` is a hand-maintained mirror of main's type. Rebuild: one shared type package and one config store fed by `onConfigChanged`.
7. **Inverted dependencies.** The store imports types and parsers from components (`StatusKind` from `PixelBadge`, `parseTasks` from `TasksKanban`), from the scene (`avatarRegistry`) and from the IDE (`ownerOfPath`); `useHive` imports the terminal pool. Rebuild: domain types in a shared package with no UI imports.

### 13.2 State model

8. **Status is an unvalidated string with several writers** (section 3.5). The PTY parser and the hook listener disagree by design, the parser only runs for visible terminals, and correctness of delivery depends on `idle` being true. Rebuild: a real state machine in main with explicit events; "safe to type" is a separate, explicitly computed fact, not `status === 'idle'`; drop output parsing for status entirely or confine it to engines with no hook bridge, behind one adapter.
9. **Display strings are used as data.** `action === 'reconnecting…'` drives the boot gate count (`App.tsx:60-68`, `store.ts:632, 1343`); `'never started here'`, `'archived'`, `'Sleeping'` and others are matched elsewhere (see `floorActionWord` in section 9); messages are classified by their text (`isCompactionCommand`, `isInboxNudge`, `text.startsWith('/')`, `text.includes('Message: <id>')`, error strings containing `already exists`). Rebuild: typed enums and a `kind` field on messages; translate at the edge.
10. **The `Agent` record mixes four lifetimes**: identity and recipe (durable), live run state, UI animation state from the mock era (`currentStation`, `carrying`, `progress`, `tmuxTarget`, `feeds`), and transient spawn data (`seedPrompt`). `progress` was repurposed from a task meter to the context gauge. Rebuild: split into `AgentIdentity`, `AgentRuntime` (from main) and view-derived values.
11. **One flat store with about 30 fields and 50 actions.** UI flags, drafts, queues, IDE state and config mirrors share one object and one subscription surface. Rebuild: separate slices (roster, runtime, queues if any remain client-side, UI, IDE) with selector hooks as the only access path.
12. **Transient queue marks leak to disk** (`behind`, `draft`, `typing`; section 2.3) and `clearQueue` does not settle sent-log rows.
13. **Unbounded growth**: `feeds[agentId]` appends forever for every tool line of a mounted terminal (`store.ts:969`); `nudged` id sets never shrink (`useHive.ts:312-317`); `seenTerminalHandoffs`, `seeded`, `toolCounts`, `answerDrafts`, `drafts` are never pruned for removed agents.
14. **localStorage as a database.** Whole-key JSON rewrites on every durable change including selection; failures swallowed; quota errors invisible; keys are per origin, which is why dev and packaged builds diverged.

### 13.3 Rendering and timing

15. **Re-render pressure.** `updateAgent` replaces the `agents` array on every hook event and every parsed PTY chunk. `App` subscribes to the whole array (`App.tsx:148`), so the entire shell re-renders at that rate, re-runs the pre-warm loop and `restoreFocusMode` effect each time, and `useHive` re-runs its body. `useAgent` and `agentSliceHook` were added later as mitigation and are not used everywhere. The drain subscribes to every store change. Rebuild: normalised per-agent entities, components subscribe by id and field, high-frequency runtime data kept out of the structural roster.
16. **Polling instead of push** (section 5.4). Several polls read data main could push on change (sleep flags, inbox arrival, PTY grid, context size).
17. **Timing constants stand in for handshakes.** 1200 ms before the god spawn, 35 s boot grace, 12 s seed delay, 4.5 s cooldown, 12 s silence, 2.5 s restore delay, 180 s not-delivered, 30 s boot cap. Each was tuned to an incident. Rebuild: explicit readiness and turn-end signals from the engine adapter in main, with timeouts only as a logged fallback.
18. **Races are handled case by case**: StrictMode double spawn (`godSpawning`), double restore from two mount points (`autoStarted`), revive on resume plus unlock (`reviving`), listing failure read as empty floor, queue head typed twice after an effect re-run (`queueInFlight`), withdraw during an awaited gate. These follow from doing process control in effects.
19. **Dead and drifting code in scope**: the mock loop and its fields; `CommandBar`, `AppChromeSlot`, `TerminalView`; `updateQueuedMessage`/`setQueuedMessageEditing`; the unused `godStatus` subscription, `ASSISTANT_MODEL` import and `enrichTaskPrompt` in `useHive`; the unreachable `held` branch in the automatic restore; `'thinking'`, `'success'`, `'ghost'` statuses; stale comments (effect numbering, the `shared/restoreGate.ts` path, the three-job header). Two tests in scope are stale (`compact-latch` fails; `terminal-automation` imports removed symbols) and `restart-terminal-preserve` only runs on Windows.
20. **Hard-coded English** in `App.tsx` chrome, `INITIAL_GOD_PROMPT`, action strings and restore notes, beside translated UI.
21. **Error handling is thin** (section 8): two error boundaries, console-only logging, most `catch` blocks empty, no reload-loop guard, and a failed delivery of an app-generated message disappears after three tries.

### 13.4 What a rebuild should do

- Put an "agent supervisor" in main: registry, lifecycle, status machine, per-agent queue with a typed message `kind`, delivery with proof, compaction policy, sleep/wake and revive. Expose `getSnapshot()` plus an event stream; the renderer store is a cache of that.
- Keep a headless terminal (xterm headless or equivalent) per PTY in main for screen state, scrollback and the input-line check; the renderer's xterm becomes a view that can be created and destroyed freely.
- Make delivery state a separate record from message content; persist both in main in one place per hive.
- Replace string markers with enums; replace output parsing with engine adapters that emit `turnStarted`, `turnEnded`, `needsHuman`, `questionOpen`, `contextSize`.
- Keep the pure, tested modules: `focusMode.ts`, `rosterSource.ts` (if any client roster remains), `restoreGate.ts`, `respawnAgent.ts` (move to main), `queueDelivery.ts` and `shared/contextTriggerDecide.ts` (move to main), `bootGate` decision in `shared/`, and the terminal helpers listed in section 6.15.
- Wrap each pane and overlay in its own error boundary, send renderer errors to main's log, and add a crash-loop guard.

### 13.5 Problems carried over from the queue, error-handling and shared-helper sections

#### Delivery

1. **The drain runs in the renderer.** All gating, cooldowns, retry counts, the in-flight set, the stuck marks, the compact latch and the "not delivered" timers live in a React effect and refs (`useHive.ts:1064-1404`). If the window is closed, reloading, hung or crashed, nothing is delivered, while the PTYs and agents keep running in main. Main already owns the serial write chain and the proof (`ptySubmit.ts`). Rebuild: move the queue and the drain into main as one per-agent state machine; the renderer sends intents (enqueue, withdraw, release, press, retype, clear) and renders snapshots pushed from main.
2. **Each pass makes several async IPC round trips before typing** (`controlSnapshot`, `hiveInbox`, `hiveWakeText`, `hiveSwitchClearGate`), with state re-read in between and a late "was it withdrawn" check (`useHive.ts:~1126-1198`). These races disappear when the decision and the write are in one process.
3. **Queue persistence is localStorage plus a debounced roster-file mirror** (`store.ts:710-723`). The comment at `store.ts:561` acknowledges a quit inside the debounce window can lose the last edit to the file. Two stores with a "which one wins" rule (`store.ts:726-733`) is a source of divergence. Rebuild: one durable store in main, written synchronously (append-only log or atomic JSON write) at enqueue.
4. **Transient marks can be persisted.** `persistQueues` strips only `editing` and `stuck`; `behind`, `draft`, `typing` are written if set at the moment of any persist (`store.ts:718`). After a reload a message can show "typing"/"Sent" that was never typed. Rebuild: keep delivery state in a separate record from the message payload, and persist only the payload.
5. **Lost state on reload.** `stuck` is dropped on reload, so a message whose text still sits in the agent's input box is typed again on top of it (the "fused prompts" case the stuck logic exists to prevent). Retry counters (`sendFailures`), `lastFlush`, `forced`, `unproved`, `promptsSeen`, and `lastCompactUsed` are all memory only. Drafts are memory only and attachments are component state, lost on agent switch.
6. **Timing heuristics decide correctness.** Idle is inferred from status plus 12 s of PTY silence; a 4.5 s cooldown spaces sends; 35 s boot grace; 30 min picker staleness; 60 s before Force compact presses Escape; 180 s before "not delivered". Each was tuned to an observed incident (see the comments). Rebuild: prefer explicit signals (CLI hooks, session-file turn state) as the primary gate and keep timers only as bounded fallbacks, all in one config table.
7. **Head-of-line blocking is absolute.** A stuck, moved or box-gone head holds everything behind it until a person acts, including inbox nudges meant to unstick the agent. The only automatic exits are a late hook proof and three press-only passes. Consider a visible floor-level alert for a queue held longer than a threshold; today the only signal is inside the composer of that agent.
8. **Silent drop after three failed writes** (`useHive.ts:~1305-1319`): the message is removed with a `console.warn`. A person's message becomes `'failed'` in the sent log, but app messages (work orders, nudges) vanish with no surfaced error. Rebuild: keep failed messages in a dead-letter list with a retry action and log to main's log.
9. **Dead or unreachable paths.** `updateQueuedMessage` and `setQueuedMessageEditing` have no callers; the drain and `enqueueMessage` still branch on `editing`. `releaseQueuedMessage(..., now)` is never called with `now`, so `canSendNowMidTurn`/`MID_TURN_INPUT_PROVIDERS` appear unreachable. "send now" is only offered while the floor is paused, although the mid-turn design implies it should be available on any queued row. Decide in the rebuild whether editing and mid-turn send are features, and wire or delete them.
10. **`clearQueue` does not settle sent-log rows** (`store.ts:1316-1324`), unlike the per-row withdraw; a person's cleared messages can stay `'queued'` in the thread view (unverified whether another path settles them).
11. **Duplicated constants.** `FORCE_COMPACT_AFTER_MS`, `FORCE_COMPACT_PROVIDERS`, `FORCE_COMPACT_CARRY_ON` are defined in both `queueDelivery.ts:199-201` and `shared/contextTriggerDecide.ts:~196-200`. Keep one definition.
12. **Dedupe by text.** One pending compact and one pending nudge per agent are detected by matching message text (`isCompactionCommand`, `isInboxNudge`, `store.ts:1140`, `:1152`). A typed `kind` field on the message would be safer than parsing text, and would also replace `text.startsWith('/')` in `statusAfterDelivery`.
13. **Polling in the composer.** Four intervals (1 s, 1 s, 5 s, 2 s) per mounted composer read state that main or the terminal pool could push (`MessageQueueComposer.tsx:422-483`). The wake-unconfirmed poll runs even with an empty queue.
14. **Floor pause is N per-agent flags, not one setting.** `applyFloorDelivery` writes every agent and re-syncs from the orchestrator on partial failure (`floorDelivery.ts`), and the switch is seeded only from the orchestrator. An agent spawned while paused, or one that missed the write, can disagree with the switch. Rebuild: one floor-level flag in main that the drain reads, with optional per-agent override.
15. **Attachments are a text convention.** Files are appended as `- <path> (<name>)` lines; a path containing a newline or `)` is not escaped, and nothing checks the agent's sandbox can read the path. Pasted screenshots are written to a temp file whose cleanup is not in this scope (unverified).

#### Errors and boot

16. **Only two error boundaries exist**: the root and the History tab. A render error in the terminal panel, the kanban, the office floor or Settings takes the whole window to the reload box. Rebuild: wrap each pane, each sidebar tab and each overlay in a `remount` boundary.
17. **Renderer errors are not recorded.** `componentDidCatch` logs to the DevTools console only; the file's own comment says there is no renderer error row in main's log. Add an IPC error sink and global `error`/`unhandledrejection` handlers.
18. **No reload-loop guard in the renderer.** `crashReload.ts` detects that a crash happened but does not count repeats. If main's watchdog reloads a renderer that crashes on boot, nothing here stops the cycle (main's side unverified). Keep a counter with timestamps in sessionStorage and stop at a safe screen after N crashes in M seconds.
19. **Crash detection clears the hive flag before use.** `crashReloadAtBoot` removes `cth.pageHiveOpen` at boot, so the automatic return to the open hive works only for the manual "Reload the window" button, not for a crash reload.
20. **Three pieces of boot state are module singletons** (`bootSplash.ts:40-48`, `crashReload.ts:24`, `bootGate.ts`), coordinated by call order in `main.tsx` and by layout-effect timing (`claimForShell` must run before `releaseIfDoor` in the same commit). This is fragile under StrictMode double effects and hot reload. Rebuild: one explicit boot state machine (`loading -> door | shell-waiting(facts) -> ready | error | timeout`) owned by one module, with the splash as its view.
21. **The splash ceiling hides failures.** After 10 s the app is shown as it is with no message about which fact was missing; `splashWaitingFor()` is only readable from the console. Log the missing facts on a ceiling release.
22. **`MichaelBooting` has hard-coded English** and a hard-coded colour (`#6E1423`) in an otherwise translated, tokenised UI.
23. **`AppChromeSlot` and `CommandBar` are unused.** Drop them or wire them. `AppOverlaySlot` has no modal caller; the modal rule is kept only for a future one.
24. **Toast stacking is interim.** No cap, no collapse, no urgency ordering beyond array order (`AppSlots.tsx:110-113`).

#### Shared helpers and tests

25. **`compact-latch.test.cjs` fails today** (1 of 6) because it greps `useHive.ts` source text for a gate that moved to `shared/contextTriggerDecide.ts`. Source-text assertions break on every refactor. Rebuild: extract the latch into a pure module (`shouldQueueCompact`, `onCompactDelivered`) and test behaviour.
26. **`floorActionWord` couples display to exact English strings** written into `agent.action` by many call sites, including two spellings of the same worktree message. Use an enum or structured `{ kind, vars }` action and translate at the edge.
27. **`formatAgo` output is not localised** and switches to days only at 48 h.
28. **`agentRole`'s transient list is a regex of English captions.** A role a person genuinely names "Working" or "Idle" is treated as status. Storing role and status in separate fields end to end removes the need to guess.
29. **Avatar presets depend on generator draw order.** Adding a value to any option list, or reordering draws in `randomRecipe`, silently changes all 24 presets and therefore the look of existing agents that reference `preset:N`. The comment mentions a hash test for the cast; if presets must be stable, snapshot the 24 recipes.
30. **`askerOf` falls back to the assignee** when an open question has no `from`, and matches agents by id or by display name case-insensitively; two agents with the same name are ambiguous (first match in roster order wins in `answerRecipient`).
