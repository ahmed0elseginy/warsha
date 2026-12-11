# 02. Main process: entry, lifecycle, windows, floors, timers

Scope: `src/main/index.ts` (8421 lines), `src/preload/index.ts`, `electron.vite.config.ts`, and the small helpers index.ts wires up that no other subsystem owns (`rendererHealth.ts`, `navigationGuard.ts`, `windowVisibility.ts`, `graphics.ts`, `floorLock.ts`, `floorGate.ts`, `floorArgs.ts`, `floorNumber.ts`, `packagedRoads.ts`, `liveCount.ts`, `electronHost.ts`, `electronPaths.ts`, `sharedData.ts`, `hero.ts`, `damagedFile.ts`, `degradedPending.ts`, `staleAgents.ts`, `procKill.ts`, `removeTree.ts`, `src/core/host.ts`, `paths.ts`, `fleet.ts`, `agentIdentity.ts`). The IPC contract is in `03-ipc-api.md`. Other subsystems (hive, pty, memory, slack, webhook, telemetry, ...) are described here only by how index.ts calls them.

App version 0.6.0 (`package.json:3`), Electron `^32.2.0`, `node-pty ^1.0.0`, `better-sqlite3 ^11.10.0`. Entry is `out/main/index.js` (`package.json:6`).

Reading method: the helper files and the preload were read in full. `index.ts` was read in full as code with line numbers; its long narrative comments (about 40% of the file) were read where a behaviour needed explaining, not all of them. Statements about why something exists are quoted from those comments; anything not confirmed is marked unverified.

---

## 1. Process model

- **One Electron main process per "office".** It owns everything: the BrowserWindow, every agent PTY (node-pty children of the main process), the hive router, the hook socket and HTTP listener, the OTel collector, the integration broker, Slack and webhook servers, the SQLite store, all timers.
- **One renderer** per window (React, sandboxed). It draws the office, hosts xterm terminals, and (see section 9) also runs part of the delivery logic.
- **Agents** are CLI processes (Claude Code, Codex, and others) in PTYs. Because a PTY child is a session leader, its process group covers its descendants; `procKill.ts` relies on that.
- **Floors** are additional main processes of the same binary, one per extra hive (section 4).
- **Sidecar .cjs files** are copied, not bundled: `slack-trigger.cjs`, `slack-poll.cjs`, `kg-core.cjs` go to `out/main/` through a `writeBundle` plugin (`electron.vite.config.ts:28-53`). The comment records that their absence crashed the packaged app (#66) and `npm run dev` (#67).
- **"Office core" abstraction, half done.** `src/core/host.ts:22-41` defines `OfficeHost` (`version`, `packaged`, `harnessHome()`, `readConfig()`, `emit(channel, payload)`, `notify(title, body)`) and `PtyOwner` (`send`, `isDestroyed`), so that hive/pty/spawn code need not import Electron. `src/main/electronHost.ts` is the only implementation. `src/core/paths.ts` does the same for the data folder: `setOfficePaths({userData, bundled})`, registered by `src/main/electronPaths.ts`, which index.ts imports first for that side effect (`src/main/index.ts:3`). `electronPaths.ts:27` also registers the secret cipher (Electron `safeStorage`). The core files still import types from `src/main/*` (for example `src/core/fleet.ts:10-14`), so the split is by Electron dependency, not by layering.

### Build (electron.vite.config.ts)

- Three targets: `main` (`src/main/index.ts`), `preload` (`src/preload/index.ts`), `renderer` (root `src/renderer`, entry `index.html`). Main and preload externalise dependencies (`externalizeDepsPlugin`).
- Defines: `__APP_VERSION__` from package.json for all three (`:9`); main only: `__POSTHOG_KEY__` from env `POSTHOG_KEY` (default `''`, which makes analytics a no-op) and `__POSTHOG_HOST__` from `POSTHOG_HOST` (default `https://us.i.posthog.com`) (`:16-20`).
- Renderer aliases: `@` to `src/renderer/src`, `@brand` to `docs`, `@shared` to `src/shared` (`:85-91`). Dev server `fs.allow` includes the real path of `node_modules` so a git worktree with a symlinked `node_modules` still loads fonts (`:83`).

---

## 2. Startup sequence, in order

Everything in index.ts above `app.whenReady()` runs at module load. The order matters and is partly enforced only by position in the file.

### 2.1 Module load (before `ready`)

1. `import './electronPaths'` registers the data-folder and secret-cipher providers before any other module is evaluated, because some modules read config while loading (`src/main/index.ts:3`, `src/main/electronPaths.ts:6-9`).
2. **Debug-switch refusal.** A packaged app started with any Chromium remote-debugging or Node inspect switch (argv, execArgv, `NODE_OPTIONS`, or `app.commandLine.hasSwitch`) prints one line and `process.exit(1)` (`index.ts:191-195`, list in `src/main/packagedRoads.ts:27-28`).
3. `rendererUrl = devRendererUrl(app.isPackaged, process.env)`: `ELECTRON_RENDERER_URL` is honoured only when not packaged (`index.ts:198`, `packagedRoads.ts:21`).
4. **Dev data folder.** `MD_USER_DATA` moves `userData`, only when not packaged (`index.ts:205-207`). Purpose: run a dev build beside the installed app, with its own single-instance lock.
5. **Floor flags** parsed (`index.ts:218`); in a packaged app the folders are checked with `floorFoldersAllowed` and a refusal shows an error box and exits 1 (`:225-230`). If this is a floor: `userData` is set to the floor's data dir, the shared dir is recorded, and on first boot a `config.json` is seeded from the main install's (`:231-244`). Details in section 4.
6. `setGitPrivateRoot(() => <userData>/git-private)` (`:222`).
7. **Graphics mode** applied: reads one key from `<userData>/config.json` directly and calls `app.disableHardwareAcceleration()` when the mode is `cpu`; must run before ready (`:250`, `src/main/graphics.ts:43-54`). `watchGpuReports(app)` starts listening for `gpu-info-update` (`:251`).
8. **Process-level handlers.** `uncaughtException` and `unhandledRejection` are logged and swallowed so one stray throw does not kill every agent (`:259-264`). `process.exit` is wrapped to append `{kind:'app-exit-call', code, stack}` to the hive log, and `process.on('exit')` appends `{kind:'app-exit', code}` (`:271-278`). The comment says this was added after the app exited with code 1 twelve hours into a run with nothing in the log.
9. **Singletons constructed** (order as in the file): `PtyManager` (`:282`); `shellPathReady()` kicked off (`:286`); `CliLoginWatcher` hooked into PTY output (`:304-309`); `CodexDaemons` (`:356`); `officeHost` and `HiveManager` (`:755-756`); `ControlRegistry` (`:759`); `TelemetryCollector` (`:763`); `CircuitBreaker` (`:791`); `LiveCountGuard`, `TokenUsage` (`:799-800`); `RosterStore` (`:811`); `WorkerWakeWatchdog` (`:827`); `UsageLimits` (`:831`); `CodexUsageScheduler`, `AgyUsageScheduler` (`:844`, `:856`); `HookServer` (`:862`); `WakeFiling` (`:889`); `SwitchClear` (`:897`); `CodexSizeClear`, `AskedClear`, `AskedCompact`, `ClearHistory` (`:955-1140`); `MemoryManager` (`:1170`); `KnowledgeManager` (`:1177`); `MemoryReflector` (`:1194`); `HandoffJob` (`:1201`); `PersistStore` (`:1207`); `FounderTurns` (`:1324`); engine models (`:1337`); `IntegrationBroker` and `BrokerGrants` (`:1347-1362`); mission scheduler (`:2045`); context trigger timer (`:2197`); `CostLedgerTotals` (`:2669`); `SlackStartRetry` (`:2785`); `AgentDemand` (`:4608`); `TerminalProbes`, `PtySubmitter` (`:4915-4917`); `HistoryService` (`:6169`); completion watcher (`:6683`); `RealtimeFloorWatcher`, started immediately (`:6809-6816`).
10. `ptyManager.setExitHandler(...)` (`:1812`), the 190-line handler that decides what an exited PTY means (section 8.4).
11. **Protocol client.** `munderdifflin://` is registered unless this is a floor process (`:4084-4092`).
12. **Single-instance lock** (`:4098-4119`). The loser sets `allowQuit`, calls `app.quit()` and then `process.exit(0)` at once. The comment explains why: `app.quit()` only requests teardown, and if `ready` still fired in the losing process it ran `bootstrapHiveServices()` and `markStoppedAtBoot()` marked every agent of the real instance as stopped. The winner handles `second-instance`: focus the window (on macOS recreate it if closed) and forward a `munderdifflin://` argument.
13. `app.on('web-contents-created')` installs the navigation guard on every webContents (`:4124-4130`).
14. `app.on('open-url')` for macOS deep links (`:4132`).
15. Office number: on ready, `claimFloorNumber`, apply the label, and re-apply every 4 s (`:4184-4193`).
16. All `ipcMain` handlers are registered at module load, scattered through the file between `:1246` and `:7762`. `registerRealtimeIpc()` (`:6670`), `registerRealtimeActionIpc(...)` (`:6709`), `registerFloorIpc(...)` (`:7762`) and `setFloorSpawner(...)` (`:7770`) are also module-load calls.
17. A second, earlier `app.whenReady()` callback migrates secrets saved by older versions (`integrations.moveOldSecrets`, `:5125-5144`).
18. Three `import` statements sit in the middle of the file (`:6461-6463`, `TokenUsage`, `LiveCountGuard`, `overLimits`) although the values are used at `:799-800`. This works only because ES imports are hoisted.

### 2.2 `app.whenReady()` (`index.ts:8219-8343`)

1. `installProcessHealth()` logs `child-process-gone` (`:8223`).
2. **Stale-agent sweep.** `takePreviousLedger(<userData>/agent-pids.json)` reads and deletes the previous run's ledger synchronously; a new `AgentLedger` is given to the PTY manager; then `sweepStaleAgents` runs asynchronously (`:8231-8239`). Section 8.5.
3. `realtimeVoiceEnabled` forced back to false (`:8247`): a crash mid voice session used to leave the microphone permission gate open at next boot.
4. `pruneRecentHivesOnDisk()` drops deleted folders from the recent list (`:8253`).
5. `analytics.init({stateDir: userData, appVersion, enabled: telemetryEnabled !== false})` (`:8260`).
6. Model catalog warmed in the background (`:8270`).
7. A `munderdifflin://` link in argv is handled (`:8273`).
8. `process.env.MD_SLACK_REPLY_CONFIG = <userData>/slack-reply.json` so agent PTYs inherit it (`:8280`).
9. `persist.open()` (SQLite) before the window, because `createWindow` reads saved bounds (`:8284`).
10. `initUpdateNotice(...)` unless this is a floor process (`:8289`).
11. `bootstrapHiveServices()` (section 2.3).
12. `logGraphicsWhenKnown(...)` writes one `{kind:'graphics'}` row to the hive log when Chromium reports, or after 10 s (`:8293`, `graphics.ts:89-119`).
13. `powerMonitor` listeners: `resume`, `unlock-screen`, `suspend`, `lock-screen` (`:8299-8302`).
14. `installAppMenu()` only if `config.multiWindow` (default true, `src/main/config.ts:574`) (`:8305`).
15. `createWindow()` (`:8306`).
16. `hive.warmMailboxes()` (`:8309`).
17. Slack ingestion auto-start if `slackEnabled` (`:8315-8321`); webhook server auto-start if any trigger is enabled and has a secret (`:8325-8330`).
18. `app.on('activate')` (macOS dock click): recreate the window if none, else focus (`:8336-8342`).

### 2.3 `bootstrapHiveServices()` (`index.ts:7786-7947`)

Runs at ready, and again from `config:update` the first time `harnessHome` becomes set (end of onboarding, `:5364-5367`), and again from `config:changeHome` when the copy fails (`:5484`). It returns immediately when `hive.enabled()` is false (no `harnessHome`). It is not idempotent as a whole; individual starters guard themselves (`if (timer) return`).

Order:
1. `acquireFloorAtBoot(...)`: take `<hive>/.floor-lock` or stop (section 4.3). Returning false means the process is exiting.
2. `hive.ensureHive()`, `refreshGeneratedDocs()`, `sweepHookWrappers()`.
3. Inject runtime facts into the hive: version/packaged/appPath, shared bin dir `<appData>/munder-difflin/shared/bin`, the secret helper path (`md-secret.cjs`), an integrations lister, `orchestratorMaySpawn`, ticket prefix (`:7801-7814`).
4. Append `{kind:'app-start', version, packaged, appPath, exePath, electron, platform}` to `log.jsonl` (`:7821`).
5. Restore per-agent auto-delivery pauses into `ControlRegistry` (`:7835`).
6. `captureBootGate()` (`:2237`): snapshot which agents are archived and which are held (`restoreHold`) before anything changes, served by `hive:archivedAtBoot` / `hive:heldAtBoot`. Also runs a one-off 0.5.7 migration (`migrateArchivedMeaning`).
7. `markStoppedAtBoot()` (`:2265`): every non-archived, non-temp, non-orchestrator agent without a live PTY is set `sleeping`. At boot that is all of them.
8. Codex daemon sweep (async) (`:7843-7853`).
9. `hive.scanCommitsAtStart()`, `hive.setDemandWake(wakeDemand)`, `hive.startRouter()` (1500 ms poll).
10. `startConnectionRequests()` (3 s), `startTaskHygiene(hive)` (1 h), `startRetention(...)` (1 h, first run after 90 s), `startCodexSessionPrune(...)` (24 h, first after 5 min), `startEphemeralWorkerWatcher()` (1.5 s).
11. `integrationBroker.start()` (async), then re-grant running agents.
12. `ensureDefaultMissions()` (seed heartbeat mission once; retire the old compact-maintenance mission into `contextTrigger.compact`; strip the legacy `autoCompact` flag) (`:2288-2367`), `syncMissions()`, `startAutomationArming()`, `syncContextTriggers()`.
13. `startWebhookDoneObserver()` if any webhook trigger exists.
14. `hookServer.start()` (unix socket `<hive>/hooks.sock`), `hookServer.startHttp()` (async).
15. `telemetry.start()` (async); on success `hive.setOtelEndpoint(endpoint)`.
16. `launchEnvReady().then(() => memory.refresh())`.
17. `adoptArchiveSide('laptop', <harnessHome>/sync.git)`.
18. `reflector.start()`, `handoffJob.start()`.
19. `armAlwaysOnBeats()` (section 6).

The window is created after this, so the renderer's first IPC calls find the hive ready. Several services start asynchronously (broker, telemetry, HTTP hooks, shell PATH), so "ready" is not a single moment; `launchEnvReady()` (`:293`) is the gate spawn code awaits for the PATH.

---

## 3. The window

### 3.1 Creation (`createWindow`, `index.ts:4222-4439`)

- Size: default 1440x900, minimum 1280x800 (`:3997-3998`). Saved bounds come from SQLite KV key `window.bounds`, clamped to the minimum and dropped to size-only if the rectangle is on no display (`clampBounds`, `:4003`). Bounds are saved 400 ms after `resized`/`moved` and on `close`, never while minimised or maximised (`:4330-4341`).
- `backgroundColor: '#FFF8E7'`, `show: false` then shown on `ready-to-show`.
- Frame (`windowFrame`, `:4209`): macOS `titleBarStyle: 'hiddenInset'`. Windows/Linux `titleBarStyle: 'hidden'` with `titleBarOverlay {color '#FFFDF5', symbolColor '#3D2E4A', height 38}`; the native menu row is hidden (`:4215`) and the renderer opens the menu through `appMenu:popup` and recolours the overlay through `window:controls`.
- Title: `page-title-updated` is prevented; the title is set by main to "Main Office" or "Main Office N" (`src/main/floorNumber.ts:96-105`).
- Loads `rendererUrl` in dev, else `out/renderer/index.html` (`:4414-4418`).
- `ptyManager.attachWebContents(wc)` makes this window the default sink for PTY output (`:4402`).

### 3.2 Window bookkeeping

- `mainWindow`: the most recently focused window, used as the target for most events (`:1212`, `:4285`).
- `primaryWindow`: `undefined` before first creation, the window while open, `null` after it closed (`:4221`). Used to decide whether macOS dock activation should recreate it.
- `allWindows: Set<BrowserWindow>` (`:1215`).
- `liveWebContents()` returns `mainWindow`'s webContents or any other live one (`:2745`); `allLiveWebContents()` returns all (`:2759`).

### 3.3 Visibility tracking (`windowVisibility.ts`)

`backgroundThrottling` is false, and with that Chromium reports the page as visible even when the window is minimised, hidden or fully covered (measured on Electron 32.3.3 per the file's comment). So main keeps two flags per window, `minimized` and `occluded`, updated from `minimize`/`restore`/`hide`/`show`, and `focus` clears both. Hidden = either flag. Each change is sent as `window:visibility {hidden}` (`index.ts:4293-4303`); the renderer can also ask (`window:getVisibility`). The renderer uses it to pause the animated office.

### 3.4 Permissions

Per session (`index.ts:4311-4325`): `media` is granted only while `config.realtimeVoiceEnabled === true` and the request includes audio. **Every other permission request is granted** (`callback(true)`, and the check handler returns `true`).

### 3.5 Application menu (`installAppMenu`, `index.ts:4500-4549`)

Installed only when `config.multiWindow`. File has "New Floor" (`CmdOrCtrl+Shift+N`, opens the picker) and Close (macOS) or Quit. Edit roles are present with `registerAccelerator: false` so the terminal keeps its own copy/paste keys. View and Window are the stock role menus (so reload and DevTools shortcuts exist; whether DevTools is otherwise blocked in packaged builds was not found: unverified).

### 3.6 Dead code: in-process floor windows

`createWindow({floor: true})` builds a second window in the same process with `partition: 'persist:floor-N'`, cascaded 36 px, its own close dialog, and `ptyManager.killByOwner(wc)` on close (`:4223-4229`, `:4256`, `:4355-4372`, `:4426`). **Nothing calls it with `floor: true`** (the only callers are `:4111`, `:8306`, `:8337`). This is the pre-0.5.3 design, superseded by process-per-floor. `floorContents`, `floorSeq`, `floorCascade`, `mainWindowTerminals`, the macOS "other windows stay open" branch (`:4375-4389`) and `ptyManager.countByOwner/killByOwner` exist only for it.

---

## 4. Floors

### 4.1 What a floor is

A floor is **another OS process of the same app binary, opened on a different hive folder**, with its own Electron `userData`. Because `userData` differs, the floor has its own single-instance lock, `config.json`, SQLite store, window state, hook server, broker, PTYs and timers. Nothing is shared in memory. The comment at `src/main/floorArgs.ts:2-7` states the reason: everything process-wide stays process-wide, and each floor gets its own.

The main install is office number 1. Vocabulary in the code is loose: "floor" is used for (a) a spawned extra process, (b) any office process including the main one (floor lock), (c) the dead in-process window of 3.6, and (d) the visual office scene in the renderer (`floor:state`, `realtime:floorDelta`).

### 4.2 Launching a floor

1. The person picks File > New Floor (or the renderer calls `window:newFloor`); main sends `floor:pickerOpen` to the focused window (`src/main/floorGate.ts:120-125`).
2. The picker calls `floor:probe(paths)` to label remembered folders `free | current | held | missing` (`floorGate.ts:133`, `src/main/floorLock.ts:225`).
3. The picker calls `floor:open({harnessHome})`. `validateFloorRequest` refuses: an empty path (`invalid`); this office's own home (`current`); a data dir equal to or containing this office's `userData` (`same-data-dir`); a hive whose lock is held by a live other process (`held`) (`floorLock.ts:204-220`). Then the folder is created (`mkdir-failed`), and the spawner is called (`no-spawner`, `spawn-failed`) (`floorGate.ts:139-154`).
4. The spawner (`index.ts:7770-7784`) computes:
   - `sharedDir` = the main install's `userData` (a floor passes on the shared dir it was given);
   - `dataDir` = `<sharedDir>/floors/<first 12 hex of sha1(resolved harnessHome)>` (`floorArgs.ts:58-61`), so the same hive always maps to the same floor data folder;
   - command: packaged, `process.execPath` with the three flags; dev, `process.execPath <appPath>` plus flags (`floorArgs.ts:68-71`);
   - env: the parent's minus `MD_USER_DATA`, `MD_FLOOR_DATA`, `MD_FLOOR_SHARED`, `MD_FLOOR_HOME` (`floorArgs.ts:77-84`);
   - `spawn(..., {detached: true, stdio: 'ignore'})` then `unref()`. Success is reported on the child's `spawn` event; the parent does not learn whether the floor then booted.
5. In the child (`index.ts:218-244`): flags `--floor-data=`, `--floor-shared=`, `--floor-home=` (or the env forms, meant for tests but honoured in packaged builds). Both dirs must be absolute and different, otherwise the process is treated as the main install (`floorArgs.ts:44-52`). Packaged builds additionally require, on real paths, that `sharedDir` is this install's own `userData` and `dataDir` is `<userData>/floors/<12 hex>` (`packagedRoads.ts:69-77`); a refusal shows "This floor cannot be opened" and exits 1.
6. First boot of a floor seeds `<dataDir>/config.json` from the main install's config minus `FLOOR_CONFIG_STRIP` (hive-specific and listener-specific keys: `harnessHome`, `recentHives`, `registeredRepos`, `missions`, the seeded flags, `tokenLimits`, `agentMcp`, `agentCustomMcp`, `agentSkillsOff`, `autoDeliveryPausedAgents`, `avatars`, all `slack*` connection keys, all `webhook*` keys), then sets `harnessHome`, `recentHives: [home]`, `slackEnabled: false`, `webhookEnabled: false` (`floorArgs.ts:89-108`). So the floor skips onboarding and inherits model choices; provider keys live in the secret store, not config (how a floor reads the main install's secrets was not traced: unverified).
7. A floor process does not register the protocol client (`index.ts:4084`) and does not start the updater (`:8289`). `sharedData.ts:19-21` also mentions "the any app hotkey"; no global hotkey was found in index.ts: unverified.

### 4.3 The floor lock: one process per hive

Problem it solves (`floorLock.ts:4-13`): the hook socket is `<hive>/hooks.sock`; whichever process opened the hive last binds it, every agent has that same path in its environment, so a second process on the same hive steals the first one's agents, and either one quitting unlinks the socket.

- File: `<hive>/.floor-lock`, JSON `{pid, userData, since (ISO), version?}`, mode 0600 (`floorLock.ts:31-41`, `:142`).
- **Identity is the `userData` path, not the pid** (`:15-23`). Electron's single-instance lock already guarantees one live process per `userData`, so a lock naming our own `userData` is ours whatever its pid (this covers relaunch through `app.exit()`, which fires no quit event and leaves the lock behind).
- `checkFloorLock` states (`:107-114`): `free` (no file), `unreadable`, `mine` (same userData), `held` (other userData, pid alive), `stale` (other userData, pid dead). Liveness is `process.kill(pid, 0)`; `EPERM` counts as alive (`:69-77`).
- `acquireFloorLock` (`:127-156`): up to 3 attempts. `held` fails. `stale`, `unreadable` and `mine` are unlinked and replaced. The file is created with `openSync(file, 'wx')`, so two racing processes cannot both win; the loser sees `EEXIST`, loops, and reads the winner as `held`.
- `releaseFloorLock` removes the file only if it is ours or unreadable (`:159-164`).
- Path comparison expands `~`, resolves, and lowercases on Windows only (`:81-91`).
- Known gap, stated in the file: a recycled pid makes a dead holder look alive; the dialog names the pid and folder so a person can delete the file.

At boot (`acquireFloorAtBoot`, `floorGate.ts:58-107`):
- lock taken: continue;
- I/O error (read-only folder): log "starting unguarded" and continue;
- held: blocking dialog "This hive is open in another floor" with "Choose another folder…" / "Quit". Choosing opens a folder picker (up to 3 tries, each validated); a good choice is written to config as `harnessHome`, then `app.relaunch()`; in every case `app.exit(0)` and the function returns false so no hive service starts.

Release: `will-quit` handler in `registerFloorIpc` (`floorGate.ts:159-162`).

### 4.4 Office numbers (`floorNumber.ts`)

Every office is the same binary, so the dock shows identical icons. A shared record `<sharedDir>/floor-numbers.json`, `{ "<n>": {pid, dataDir} }`, gives each a number: main install 1, a floor keeps the number already recorded for its data dir or takes the lowest free one from 2 (`:56-62`). Entries with dead pids are dropped on every read. Writes are tmp-file plus rename (`:40-45`) with **no lock**, so two floors starting together can pick the same number.

Label: with one live office and number 1, title "Main Office", no badge; otherwise "Main Office N" and dock badge "N" (macOS only) (`:90-105`). `applyOfficeLabel` runs at ready, on `browser-window-created`, and every 4 s, reading the JSON file each time (`index.ts:4167-4193`). The number is released on `will-quit`.

---

## 5. Shutdown

### 5.1 The quit guard

State: `allowQuit` (`index.ts:1236`), `ideDirtyByWindow` (unsaved editor buffers per window, reported through `ide:dirty`), `ideLossAcceptedAt` (a 10 s window so the unsaved-edits dialog is not asked twice in one quit, `:1245-1260`).

Two entry points, both of which cancel and ask the renderer:
- **Window close** (`win.on('close')`, `:4351-4399`): if `allowQuit`, proceed. Else ask about unsaved IDE edits (native dialog). If no PTY is running, proceed. Else, if the renderer can answer, `preventDefault()`, focus, and send `app:closeRequested {ptyCount}`.
- **`before-quit`** (Cmd+Q, menu Quit, `:8347-8364`): same logic against `mainWindow`.

The renderer shows a modal and calls `app:confirmClose` (which runs `teardownAndQuit()`) or `app:cancelClose` (no-op).

**Dead-renderer escape** (`rendererHealth.ts:133-164`): both paths call `logQuitPromptDecision(win, where)`. If the window's renderer is known dead (tracked in a `WeakSet` from `render-process-gone`, because `isCrashed()` alone was observed to be unreliable on Electron 32), the quit is **not** cancelled. Before this, a dead renderer made the app unquittable short of SIGKILL, since nothing could answer the prompt. Each decision is written to the health log as `quit-prompt`.

### 5.2 `teardownAndQuit()` (`index.ts:6068-6094`)

Sets `allowQuit`, saves each agent's screen tail to `<hive>/agents/<id>/sleep-screen.ansi`, then stops, each in its own try/catch, in this order: automation arming, mission timers, context timers, webhook done observer, worker watcher, integration broker, hive router, task hygiene, hook socket, hook HTTP, telemetry, Slack, webhook server, memory, reflector, handoff job, Codex session prune, SQLite (`persist.close()`), proxy bridges, `ptyManager.killAll()`, then `app.quit()`.

Not stopped there: `fleetTimer`, `breakerBeatTimer`, `workerWakeTimer`, `hookHealthTimer`, `codexSizeTimer`, `connectionTimer`, `slackDoneTimer` (stopped indirectly by `stopSlackIngestion`), `officeTimer` (stopped on will-quit), `floorWatcher`, `completionWatcher`, retention. They keep firing between `teardownAndQuit` and process exit; `hookHealthTimer` calls `hookServer.ensureListening()` every 15 s and could rebind the socket just stopped if the exit is slow (not observed, inferred from the code).

`window-all-closed`: on non-macOS it calls `teardownAndQuit()` (`:8375-8381`).

### 5.3 `will-quit` (four handlers)

All four run on the first `will-quit`:
1. `floorGate.ts:159`: release the floor lock.
2. `index.ts:4192`: clear the office timer, release the office number.
3. `index.ts:6465`: `tokenUsage.flush(now, true)`.
4. `index.ts:8399-8421`: once only, `preventDefault()`, then wait for all of: `analytics.endSession()` raced against 1200 ms; `hive.drainCommitsForQuit()` (logs `{kind:'app-quit', commitsDrained, ms}`; the queue's own bound is `QUIT_DRAIN_MS = 5000` in `hiveCommitQueue.ts:49`); `codexDaemons.stopAll(2500)`. Then **`app.exit(0)`**, not `app.quit()`. The comment (`:8383-8397`) records why: after a `preventDefault` in `will-quit` while a window was closing, a later `app.quit()` was silently a no-op and the Electron process group idled forever with no windows (seen on Windows).

### 5.4 Other exits that bypass the normal path

`app.relaunch(); app.exit(0)` with no `will-quit`, so the floor lock and office number are left behind (the lock is then recognised as `mine` on the next boot; the number is reclaimed by the dead-pid rule):
- `graphics:restart` (`:5298`): kills PTYs, relaunches. Does not stop other services or drain commits.
- `config:changeHome` (`:5412-5500`): stops services, waits for the hive commit queue up to 120 s, copies data, writes config, kills PTYs, relaunches. On copy failure it restarts services in place and returns an error.
- `app:resetAll` (`:6119-6165`): stops services, kills PTYs, `hive.dropCommits()`, deletes the hive and palace with `removeTreeFully`, archives the roster, `resetConfig()`, relaunches.
- `acquireFloorAtBoot` refusal.

`removeTreeFully` (`removeTree.ts`): `rmSync` recursive, check, retry up to 5 times 200 ms apart, and if the folder still exists rename it to `<dir>.removed-<ms>`. Reason given: a half-deleted hive left a partial `.git`, which the next launch took for a working repo, after which every commit failed.

The three stop lists (`teardownAndQuit`, `changeHome`, `resetAll`) are separate hand-maintained copies and differ: `changeHome` omits task hygiene, telemetry, `persist.close()` and `stopHttp`; `resetAll` omits the webhook server, `stopHttp` and proxy bridges.

---

## 6. Timers, pollers and watchers

There is no `fs.watch` in index.ts. Every file-based queue is polled.

### 6.1 Armed directly in index.ts

| Name | Interval | Armed at | Purpose |
|---|---|---|---|
| `fleetTimer` | 8 s | `armAlwaysOnBeats` `:8107` | `writeFleet(...)` writes `<hive>/fleet.json` (section 7.3). |
| `breakerBeatTimer` | 30 s, progress window 300 s | `:8109` | `runBreakerBeat` `:2556`: per live agent, record token usage, append the cost ledger, record the session id, run the live-count guard, apply token limits, run `breaker.tick`, then act: steer (hive message), constrain (message plus toast), stop (kill PTY, `teardownPty(..., 'guardrail')`). Sends `control:breakerState`. |
| `workerWakeTimer` | 15 s (`WORKER_WAKE_POLL_MS`) | `:8111` | `runWorkerWakeBeat` `:8011`: `demandBeat()` (wake sleeping agents with mail, put idle ones to sleep), then decide which agents with pending mail get a nudge typed into their terminal; logs why an agent is held. Also run once immediately on arming. |
| `hookHealthTimer` | 15 s (`HOOK_HEALTH_MS`) | `:8117` | `hookServer.ensureListening()` rebinds the hook socket if it vanished. |
| `codexSizeTimer` | 15 s (`CODEX_SIZE_BEAT_MS`) | `:8120` | Three jobs: `runCodexSizeBeat` (stat Codex session files, emit `hive:codexSizeClear`); `runClearRequests` (poll `<hive>/clear-requests/*.json`); `runCompactRequests` (poll `<hive>/compact-requests/*.json`). Request files younger than 1 s are skipped, files over `CLEAR_REQUEST_MAX_BYTES` refused, and each file is moved to `.done/` or `.failed/` as `<ms>-<name>` with `acceptedAt` or `error` added. |
| `workerWatchTimer` | 1.5 s (`WORKER_TICK_MS`) | `:7662` | `ephemeralWorkerTick` `:7485`: release temps that sent a `done` message, reap temps over their token cap or idle past `workerIdleTimeoutMinutes` (default 20), read `spawn-requests/*.json` queues (the orchestrator's and each cloneable agent's) and start temps up to `maxConcurrentWorkers` (default 4), and every 60 s garbage-collect preserved worktrees. Re-entrancy guard `workerTickRunning`. |
| `connectionTimer` | 3 s | `:6413` | `processConnectionRequests`: agent-filed requests to create webhooks, missions or Slack settings. Never cleared. |
| `slackDoneTimer` | 5 s | `:2988` | Post a summary to the Slack thread when a Slack-origin task card becomes `done`. Ledger `<userData>/slack-done-notified.json`. |
| `webhookDoneTimer` | 5 s | `:3893` | Record an outbound trigger-history row when a webhook-origin task becomes `done`. |
| `officeTimer` | 4 s | `:4189` | Re-apply window title and dock badge from `floor-numbers.json`. |
| Sign-in poll | 3 s (`SIGNIN_POLL_MS`), per pending setup | `:621` | `checkSignedIn(provider, ...)` while a setup card is in the sign-in phase. |
| Heartbeat mission | self-rescheduling `setTimeout`; base `intervalMs`, x2.5 after re-engaging, `max(30 s, base/4)` when an agent looks stuck; quiet threshold default 300 s | `armHeartbeat` `:2709` | If the floor is quiet or the orchestrator has actionable mail, send it a digest ("Heartbeat") through the hive. Writes `lastFiredAt` to config on every beat. |
| Resume health check | one-shot 15 s after resume | `:8213` | `healthCheckPtys`: `kill(pid, 0)` each PTY; toast and `power:resume` event listing dead ones. |
| Quick-exit timer | one-shot `QUICK_EXIT_MS` per spawn, unref'd | `:4701` | If the same PTY is still up, clear the agent's quick-exit counter. |
| Window bounds save | 400 ms debounce | `:4331` | |
| Codex daemon command | 20 s timeout per command | `:315` | |

`armAlwaysOnBeats()` is also called on every system resume; it clears and re-creates its five intervals.

### 6.2 Started from index.ts, owned by other modules

| Starter | Interval | Module |
|---|---|---|
| `hive.startRouter()` | 1500 ms | `hive.ts:3071` (comment: polling is "cheap and robust vs fs.watch quirks on macOS") |
| `startArmingWatch` | 2 s (`ARMING_POLL_MS`), compares `configFileStamp()` | `automationArming.ts:205`; re-arms missions and reconciles the webhook server when config.json changes on disk, whoever wrote it |
| Mission scheduler | per mission `intervalMs` | `automationArming.ts:188` |
| Context trigger timer | per rule `everyMs` (clamped 60 s to 24 h); last run in SQLite KV `triggers.context.lastRun` | `core/contextTriggerTimer.ts` |
| `startTaskHygiene` | 1 h | `taskHygiene.ts:28` |
| `startRetention` | 1 h, first after 90 s | `retention.ts:45`, `:57` |
| `startCodexSessionPrune` | 24 h, first after 5 min; keeps 14 days | `codexSessionPrune.ts:39-43` |
| `reflector.start()` | `reflectIntervalMs`, default 1 800 000 ms | `reflect.ts`, settings at `index.ts:1180-1190` |
| `handoffJob.start()` | 10 min | `handoffJob.ts:20` |
| `floorWatcher.start()` | 5 s poll, min 12 s between pushes | `realtimeFloorWatcher.ts:32-34`; started at module load even when voice is off |
| `completionWatcher.start()` | 4 s | `realtimeCompletionWatcher.ts:121` |
| `initUpdateNotice` | first check after 30 s, then every 6 h, packaged and main install only | `updater.ts:28`, `:369-370` |
| `slackRetry` | backoff 5 s to 5 min, watch 5 s | `slackStartRetry.ts:27-31` |
| PTY output flush / dead-session reaper | 16 ms / 60 s | `pty.ts:42`, `:437` |
| `AgentLedger.add` | one-shot 1.5 s after spawn | `staleAgents.ts:55` |
| `ensureKilled` | one-shot 4 s after a kill | `procKill.ts:23` |

### 6.3 Event sources

- `powerMonitor`: `suspend`/`lock-screen` record `lastSuspendAt`; `resume`/`unlock-screen` call `onSystemResume` (`index.ts:8180-8217`): re-sync missions and context triggers, re-arm the beats, stop/start the router and run `routeOnce()` to flush queued mail, reconnect Slack, retry a failed Slack start, re-sync keep-awake, and schedule the PTY health check. Reason: timers do not fire reliably across sleep.
- `onConfigWritten` (`:8368`): broadcast `config:changed` to all windows.
- Keep-awake (`syncKeepAwake`, `:2022`): while any PTY exists, a `powerSaveBlocker` is held: `prevent-app-suspension`, or `prevent-display-sleep` when `config.strongKeepalive`. Re-evaluated on spawn, teardown, window close and resume.

---

## 7. How subsystems are wired

index.ts is the composition root and also contains several subsystems outright. Wiring is by closures over module-level singletons; there is no container and no interface per subsystem except `OfficeHost`.

### 7.1 Shared maps that tie things together

| Map | Key to value | Line |
|---|---|---|
| `ptyOwners` | pty id to owning `WebContents` | `:303` |
| `ptyToAgent` | pty id to hive agent id | `:487` |
| `agentRuns` | pty id to `AgentRun` (spawn options, provider, startedAt, resumed) | `:522` |
| `endedAgents` | agent id to exit info | `:492` |
| `pendingInstallRelaunch`, `pendingCliMissing`, `pendingCliSetup`, `pendingCodexFolders` | pty id to paused-spawn state | `:498-527` |
| `worktreePaths`, `worktreeOrigins`, `worktreeBases`, `worktreeFinalizing`, `plainCloneFolders` | pty id (or path) to worktree facts | `:1264-1271`, `:1411`, `:1434` |
| `liveWorkers` | worker id to `WorkerRec` | `:1312` |
| `preservedWorktrees` | worktree path to record | `:1409` |
| `inboundTemps` | set of worker ids started for Slack/webhook | `:1318` |
| `nudgeStates`, `nudgesInFlight` | pty id to nudge progress | `:7962-7965` |
| `engineUsage` | agent id to last usage sample from engine files | `:778` |

All are in-memory only. After a main-process restart they are empty; the renderer re-spawns agents from the roster and the maps are rebuilt by the spawn path. `preservedWorktrees` in particular is lost on restart, so the periodic GC forgets worktrees preserved in an earlier run (the Worktrees screen still lists them from disk).

A pty id and an agent id are different things for normal agents (default `pty-<agentId>`, `:4641`) and the same string for temps (`:1275`). Many call sites do `ptyToAgent.get(x) ?? x` to cope (for example `:1359`, `:1383`, `:4866`).

### 7.2 Call graph, by subsystem (what index.ts hands each one)

- **HiveManager** (`hive.ts`): constructed with `officeHost`. Late-bound setters: `setUsageLimits` (`:939`), `setQuietDone` (`:1319`), `setTerminalUp`, `setFounderTurn` (`:1325-1326`), and in bootstrap `setRuntimeInfo`, `setSharedBinDir`, `setSecretHelperPath`, `setIntegrationsNow`, `setOrchestratorMaySpawn`, `setTicketPrefix`, `setDemandWake`, `setOtelEndpoint`. The hive emits renderer events through `host.emit`.
- **PtyManager** (`pty.ts`): `setDataHook` (login watcher), `setExitHandler`, `setLedger`, `attachWebContents`; called for `kill`, `killAll`, `write`, `resize`, `redraw`, `list`, `info`, `tail`, `idleFor`, `lastOutputAt`, `commandPath`, `isCommandAvailable`, `forgetLookups`, `childEnv`, `sendToOwner`.
- **Spawn** (`core/spawnAgent.ts`): `createSpawnAgent` is called lazily once with about 45 dependencies, most of them the maps above (`index.ts:4680-4708`). `spawnAgentCore(opts, owner)` is the single entry used by `pty:spawn`, install/setup continuations, refused-resume restarts, demand wake, temp workers and voice actions.
- **HookServer** (`core/hookServer.ts`): given the hive, a sink factory (`fanOutHookSink`), config reader, `control`, `breaker`, a standing-goal lookup from the roster, and one callback run on every hook (`:878`) that feeds the login watcher, `agentDemand.touch`, `workerWake.noteHook` and `wakeFiling.noteHook`. Observers: notifier, facts (switch-clear), usage (Codex/Antigravity schedulers), rate limits. It exposes `proof`, `transcriptPath`, `contextFor`, `health`, `httpEndpoint`.
- **Telemetry** (`telemetry.ts`): emits `telemetry:event`; `onApiError` feeds `breaker.recordError`. `usageProvider` (`:779`) merges OTel samples with engine-file samples.
- **Breaker / control / liveCount / tokenUsage**: driven by `runBreakerBeat`.
- **AgentDemand** (`core/agentDemand.ts`): sleep/wake of idle agents. index.ts supplies `running`, `exempt` (orchestrator, temps, assistants), `busy` (waiting on a person, has mail, open background work, in setup, open turn, output in the last 15 s), `minutes` (`config.agentIdleMinutes`, default 60), `canSleep` (asks the renderer for a terminal probe), `start` (rebuilds spawn options from the saved run or the roster card, then `spawnAgentCore` with `resume: true`), `stop`, `sleeping`.
- **Wake/clear state machines** (`WakeFiling`, `SwitchClear`, `CodexSizeClear`, `AskedClear`, `AskedCompact`, `ClearHistory`, `FounderTurns`, `WorkerWakeWatchdog`): pure classes in `src/shared` and `src/main`; index.ts feeds them from three places (hooks, `pty:submit`, `nudgeWorker`) and must call `forget(agentId)` on each in `teardownPty` (`:1466-1491`, 14 separate calls).
- **Memory / knowledge / reflector / handoff**: constructed with config readers; started in bootstrap; exposed over IPC.
- **IntegrationBroker / BrokerGrants / integrations**: loopback broker; secrets through `integrations.getSecret(ref, purpose)`. Provider key env names: `anthropic` to `ANTHROPIC_API_KEY`, `openai` to `OPENAI_API_KEY`, `google` to `GEMINI_API_KEY`, `openrouter` to `OPENROUTER_API_KEY`, `groq` to `GROQ_API_KEY`; refs `apikey:<backend>` (`:1368-1375`).
- **Slack** (`slack*.ts`): the transport classes are separate modules, but mode selection, start/stop, status, test, inbound handling, context gathering, the reply server and the done-observer are in index.ts (`:2769-3515`, `:6234-6354`). Files: `<userData>/slack-reply.json` (`{port, token}`, mode 0600), `slack-done-notified.json`, `slack-poll.json`, `slack-files/`. Default webhook-mode port 3847.
- **Webhooks** (`webhook.ts`): server class separate; dispatch, held-token approval flow, done-observer and legacy shims are in index.ts (`:3523-3992`, `:6467-6664`). Default port 3849. Held tokens are stored hashed (sha256) in SQLite KV `triggers.webhook.heldTokens`.
- **Temp workers**: entirely in index.ts (`:1274-1804`, `:6860-7750`): queue reading, spawn, release, reaping, worktree finalising, GC, reports to the asker.
- **PersistStore** (`db.ts`, SQLite): window bounds, command history, KV.
- **RosterStore** (`roster.ts`): `<harnessHome>/roster.json`, the renderer's agent list mirrored to disk; main reads it for standing goals, saved start commands and sleep screens.
- **Analytics** (`analytics.ts`): `init`, `track`, `trackFeature`, `trackMessageSent`, `endSession`.

### 7.3 Fleet snapshot (`core/fleet.ts`)

`writeFleet` writes `<hive>/fleet.json` so the orchestrator can see its siblings: `{ts, floor, agents[], hooks}`. One row per agent that is live or sleeping: `id, sleeping, status, name, role, cwd, isGod, breaker, tokens, usd (lifetime from cost-ledger.jsonl, falling back to the session figure), sessionUsd, lastTool, lastActiveSecAgo, inboxBacklog, onHold, contextTokens, contextLimit, contextPct`. `floor` is `'starting'`, `'awaiting-hive-selection'` or `'open'` as last reported by the renderer over `floor:state` (`index.ts:2677-2693`). `hooks` is the hook listener's health. Never throws.

`hive:agentDirectory` (`index.ts:5658-5695`) builds nearly the same rows separately (session cost only, includes archived agents).

### 7.4 Agent identity text (`core/agentIdentity.ts`)

`agentIdentity({id, name}, dir, root)` returns the `<hive_identity>` block injected at session start: who the agent is, its private workspace and the shared hive, the files to read after a clear (`PROTOCOL.md`, `identity.md`, `handoff.md`, the Rules section of `memory.md`), and that outgoing mail goes in `outbox`. `writeCursorIdentity(dir, brief)` writes a private Cursor plugin (`<dir>/.cursor-hive/.cursor-plugin/plugin.json` and `rules/identity.mdc` with `alwaysApply: true`) because Cursor has no hook that can return text.

---

## 8. Security posture and recovery

### 8.1 BrowserWindow

`webPreferences` (`index.ts:4241-4257`): `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `backgroundThrottling: false`, preload `out/preload/index.js`. `webSecurity` is left at its default (on). No `<webview>` (attachment is prevented, `navigationGuard.ts:102`).

### 8.2 CSP

A meta tag in `src/renderer/index.html:6`:
`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; connect-src 'self' https://api.openai.com https://*.openai.com wss://api.openai.com wss://*.openai.com; media-src 'self' blob: mediastream:;`
No header-based CSP is set by main. The OpenAI origins are for the realtime voice session, which the renderer opens directly with an ephemeral token minted by main. How the dev server's HMR websocket passes `connect-src` was not checked: unverified.

### 8.3 Navigation guard (`navigationGuard.ts`)

Installed on every webContents via `web-contents-created`. Rule: the top frame may load only the app's own page. `isOwnPage` accepts the dev server origin (http/https only, same protocol and origin, dev builds only) or exactly `file://<rendererDir>/index.html`, compared by whole resolved path, case-insensitively on macOS and Windows (`:36-55`). For `will-navigate` and main-frame `will-redirect`: own page allow; an http(s) URL without username/password is prevented and opened in the system browser; anything else is prevented and dropped. `setWindowOpenHandler` always denies and opens web addresses externally. Sub-frames are not covered here.

Related gates: `app:openExternal` allows only `https://`, `ms-settings:`, `x-apple.systempreferences:` (`index.ts:6220`); `pty:loginAct` opens a login link only when the watcher vouched for it (`:4734`); a packaged app refuses debug switches (2.1 step 2) and foreign floor folders (4.2 step 5); `MD_USER_DATA` and `ELECTRON_RENDERER_URL` are ignored when packaged.

Weak points seen: all non-media permissions are granted (3.4); `config:update` and the `fs:*`/`git:*` channels give the renderer broad reach (see `03-ipc-api.md` section 5); `uncaughtException` is swallowed, so main can continue in an inconsistent state.

### 8.4 PTY exit handling (`index.ts:1812-2004`)

One handler classifies every PTY exit:
1. Record the exit in the hive (`recordAgentExit` with code, signal, output tail, command).
2. Manual-setup terminal: ignore. Login step: mark done/failed, close the login modal.
3. Installer PTY: on success refresh PATH lookups, then either relaunch the agent or move to the sign-in phase; on failure put the failure tail on the "CLI missing" card.
4. Agent PTY: decide between (a) offer sign-in (`offerSignInAfterExit`: quick exit with an auth-looking tail), (b) refused resume (`freshAfterFailedResume`): mark the session refused and respawn without resume, sending `pty:relaunch {startedFresh}` and `hive:agentStartedFresh`, (c) a plain end: remember it in `endedAgents`, send `hive:agentExited`, and count a quick exit toward the crash-loop hold.
5. A temp that ended without reporting `done` is reported to whoever asked for it.
6. `teardownPty(id, 'revive' | 'exit')`.

`teardownPty(id, reason)` (`:1440-1593`) is the single cleanup function: forget login/owner state, write worker history, release broker grants, forget the agent in 14 trackers, stop its proxy bridge, set the registry flag by reason (archived for temps and person-initiated ends, sleeping for `sleep`, stopped otherwise), finalise the worktree (remove it, or keep it and tell the orchestrator when it holds uncommitted work), clean up a temp's plain folder, and re-sync keep-awake. Reasons come from `shared/worktreeFate.ts` (`exit`, `revive`, `restart`, `sweep`, `archive`, `person`, `worker`, `sleep`, `guardrail`).

### 8.5 Process hygiene

- **`procKill.ts`**: node-pty's `kill()` sends SIGHUP to the direct child only. `ensureKilled(pid, 4000 ms)` snapshots the process group (`ps -axo pid=,pgid=,lstart=`), and after the grace period group-SIGKILLs only if a member from the original snapshot (same pid and start time) is still there. The guard exists because, once the group is empty, the kernel can reuse the pid as an unrelated group's id; an innocent Claude background task was killed that way on 2026-08-30 under fork-heavy load. If `ps` fails, it sweeps anyway. Windows: `taskkill /pid N /T /F`. Applied on explicit kills only, never on natural exit, so a dev server an agent left running survives.
- **`staleAgents.ts`**: `<userData>/agent-pids.json` is an array of `{id, pid, startedAt (ps lstart), command (ps comm)}`. The identity is read 1.5 s after spawn (the pty helper has exec'd the real binary by then) with one async `ps`. At next boot, surviving entries are killed only if pid, start time and command all still match; anything unverifiable is spared. Cleared on clean quit. Reason: an orphaned `codex` from a killed run held its session file open, so the next launch could not resume that agent. Windows: nothing is swept (no `ps`).
- **`liveCount.ts`**: for Claude agents with an OTel endpoint, if no live usage sample arrives within `LIVE_WAIT_MS` (2 min) of the first finished turn, the agent is stopped once with reason `telemetry-off` and a notice telling the person to remove `CLAUDE_CODE_ENABLE_TELEMETRY`/`OTEL_` overrides (`index.ts:2548-2554`, `:2603-2611`). An agent whose spend cannot be counted is not allowed to run.
- **`degradedPending.ts`**: such notices are pushed once as `hive:degraded` and also kept (deduplicated, max 10) until a window takes them, because the first live run stopped an agent while the window was on the sign-in screen and nobody saw why.

### 8.6 Renderer health (`rendererHealth.ts`)

Background: on 2026-09-07 a packaged AppImage lost its renderer after 25 minutes; the window stayed frozen, nothing noticed, and the only exit offered (the compositor's Terminate) killed every agent.

- Log file `<userData>/logs/renderer-health.log`, one line per event: ISO time, event name, JSON detail. Also echoed to stderr.
- `render-process-gone`: mark the window dead. Recoverable reasons: `crashed`, `oom`, `killed`, `abnormal-exit`, `launch-failed`, `integrity-failure` (`killed` is included because Chromium reports any signal death that way, including the OOM killer). Auto-reload under a budget of 3 reloads per rolling 10 minutes per window (`ReloadBudget`). Past the budget: dialog "The Munder Difflin window keeps crashing." with Reload window / Leave it.
- `unresponsive`: after 20 s (`HANG_PROMPT_AFTER_MS`) still unresponsive, dialog with Reload window / Keep waiting (default). `responsive` cancels the timer.
- `did-start-loading` / `did-finish-load`: mark alive.
- After a reload, `onReloaded` re-attaches the PTY sink (`index.ts:4278`).
- `child-process-gone` (GPU, utility) is logged only.
- No crash reporter (`crashReporter.start`) is configured anywhere in scope.

Agents survive a renderer reload because PTYs belong to main; the renderer re-reads state through the pull channels listed in `03-ipc-api.md` section 4.

### 8.7 Damaged files (`damagedFile.ts`)

Used by config and hive for `config.json`, `registry.json`, `tasks.json`. A file that exists but does not parse or has the wrong top-level shape (`object`; `tasks` must be a list; `agents` must be an object) is left untouched, copied once per spell of damage to `<name>.damaged-YYYY-MM-DD-HHMM` (seconds, then milliseconds, appended on collision; written with `wx`), and writes to it pause until it reads cleanly again. Unreadable files (EBUSY, EMFILE, offline cloud file) are listed without a copy and retried on every read; the first read of a run retries 3 times 50 ms apart using a blocking `Atomics.wait`. File identity is `ino:size:mtimeMs:ctimeMs`. The window shows a banner from `integrity:issues`. Before this, a bad parse silently produced defaults and the next save overwrote the person's file.

### 8.8 Graphics (`graphics.ts`)

Mode `auto | gpu | cpu` in `config.graphicsMode`. Read once at startup by a direct file read so a damaged config cannot block boot; `cpu` disables hardware acceleration; `auto` and `gpu` leave Chromium alone. Changing it requires a restart (`graphics:restart`). `graphicsStatus` reports applied vs stored mode and whether hardware compositing is active.

### 8.9 Settings hero (`hero.ts`)

Fetches `https://raw.githubusercontent.com/chaitanyagiri/munder-difflin/main/docs/hero.json` (8 s timeout), caches in `<userData>/hero.json` for 6 h, validates shape, falls back to cache then compiled defaults. This is remote content rendered in Settings; `parseHeroPayload` (`src/shared/heroPayload.ts`, not read) is the only filter: unverified how strict it is.

---

## 9. Environment variables, flags and paths

### 9.1 Read at runtime

| Name | Where | Effect |
|---|---|---|
| `MD_USER_DATA` | `index.ts:205` | Dev only: override `userData`. |
| `ELECTRON_RENDERER_URL` | `packagedRoads.ts:21` | Dev only: load the renderer from the dev server. |
| `--floor-data=`, `--floor-shared=`, `--floor-home=` / `MD_FLOOR_DATA`, `MD_FLOOR_SHARED`, `MD_FLOOR_HOME` | `floorArgs.ts:24-26`, `:44-52` | Floor process identity. Honoured in packaged builds, with the folder check. |
| `--no-god` / `MD_NO_GOD=1` | `index.ts:5309` | Dev only: do not spawn the orchestrator. |
| `NODE_OPTIONS`, `--inspect*`, `--debug*`, `--remote-debugging-*` | `packagedRoads.ts:27-47` | Packaged: refuse to start. |
| `CLAUDE_CONFIG_DIR` | `index.ts:4586` | Where to look for Claude's HTTP-hook allowlist when choosing hook transport. |
| `munderdifflin://...` in argv | `index.ts:8273`, `:4116` | Hire deep link. |
| `process.defaultApp` | `index.ts:4086` | Dev: register the protocol with the script path. |

### 9.2 Set by main

`process.env.MD_SLACK_REPLY_CONFIG = <userData>/slack-reply.json` (`index.ts:8280`), inherited by agents so the `md-slack-reply.cjs` helper can find the reply endpoint.

### 9.3 Build time

`POSTHOG_KEY`, `POSTHOG_HOST` (`electron.vite.config.ts:18-19`).

### 9.4 Files and folders touched from this scope

| Path | Content |
|---|---|
| `<userData>/config.json` | Settings (owned by config.ts). |
| `<userData>/agent-pids.json` | PTY ledger (8.5). |
| `<userData>/logs/renderer-health.log` | 8.6. |
| `<userData>/floor-numbers.json` (main install only) | 4.4. |
| `<userData>/floors/<12 hex>/` | A floor's own userData. |
| `<userData>/git-private/` | Private git dirs (`gitSafe.ts`). |
| `<userData>/hero.json`, `model-catalog.json`, `skill-catalog.json` | Caches. |
| `<userData>/slack-reply.json`, `slack-done-notified.json`, `slack-poll.json`, `slack-files/` | Slack state. |
| `<appData>/munder-difflin/shared/bin` | Shared helper binaries dir handed to the hive. |
| `<temp>/cth-pastes/`, `<temp>/cth-drops/` | Pasted images, dropped files. Never cleaned by this code. |
| `<harnessHome>/hive/` | The hive. From this scope: `.floor-lock`, `fleet.json`, `log.jsonl`, `spawn-requests/`, `clear-requests/`, `compact-requests/`, `agents/<id>/sleep-screen.ansi`. |
| `<harnessHome>/roster.json`, `roster-backups/`, `palace/`, `worktrees/`, `sync.git` | Roster mirror, memory store, app-made worktrees, archive remote. |
| Bundled (resources dir when packaged, repo when dev) | `kg.cjs`, `kg-core.cjs`, `skills/`, `models/`, `md-slack-reply.cjs`, `md-secret.cjs` (`core/paths.ts:23`, `index.ts:2848-2862`). |

---

## 10. Problems and rebuild notes

1. **index.ts is a god file.** 8421 lines, about 150 module-level mutable bindings, 221 IPC registrations, and whole subsystems written inline: temp workers and worktree GC (about 1500 lines), Slack orchestration (about 900), webhook dispatch and approval (about 650), the PTY exit classifier, the heartbeat, the breaker beat, the CLI install/sign-in wizard state machine, Codex folder approval. Initialisation order depends on position in the file and on function hoisting; three imports sit at line 6461. Rebuild: a thin entry that constructs services and registers IPC; one module per subsystem with an explicit `start()`/`stop()` and declared dependencies; IPC handlers next to the service they expose.

2. **No lifecycle manager.** Three hand-copied stop lists disagree (5.4), seven timers are never stopped (5.2), and `bootstrapHiveServices` can run more than once per process. Rebuild: a service registry that starts in dependency order and stops in reverse, used by quit, reset, change-home and relaunch alike. Changing the hive folder should be a stop/start of hive-scoped services, not a process relaunch.

3. **Everything is polled.** At least fifteen intervals between 1.5 s and 30 s run permanently in each process, most doing synchronous `readFileSync`/`statSync`/`readdirSync`/JSON parse on the main thread (router 1.5 s, worker watcher 1.5 s, arming watch 2 s, connections 3 s, office label 4 s, two done-observers 5 s, fleet 8 s, three 15 s beats, breaker 30 s). `hive.registry()` and `readConfig()` are called many times per tick. This is the main thread that also relays terminal output. Rebuild: one scheduler; event-driven state (in-process events when main itself changes state; a single debounced watcher for files agents write); async I/O; cached registry/config with invalidation.

4. **Main-process state is in maps keyed inconsistently and lost on restart.** pty id vs agent id confusion (`ptyToAgent.get(x) ?? x`), 14 `forget()` calls that must be kept in step by hand in `teardownPty`, and `preservedWorktrees`/`liveWorkers` held only in memory. Rebuild: one `AgentSession` object per running agent that owns its PTY, worktree, grants and trackers and is disposed as a unit; persist what must survive a restart.

5. **The renderer is part of the control loop.** Mail delivery, context compaction, Slack routing and restore-after-boot depend on a live window (`liveWebContents()`), and `backgroundThrottling: false` exists so the renderer's loops keep running behind the lock screen. A crashed or reloading renderer pauses the office; main compensates with pull channels and replay buffers. Rebuild: main (or a headless core process) owns all queues, delivery and the roster; the UI is a client that can be absent.

6. **Floors are a workaround for process-global design.** Because config, hook server, broker and stores are singletons bound to `userData`, a second hive needs a second Electron process (with its own Chromium, GPU process, and a separate dock icon told apart by a badge). The lock file, the number file (unlocked read-modify-write, 4.4), the seeded config copy that then diverges, the packaged-path checks and the disabled updater/deep links in floors all follow from that. The word "floor" means four different things. Rebuild: make the hive a first-class object; one process hosts N hives, each with its own services and window; keep a per-hive lock only to guard against a second app instance.

7. **Dead and legacy code in the hot path.** In-process floor windows (3.6); `webhook:*` legacy channels with a `legacy` trigger row; the `autoCompact` and compact-maintenance migrations run on every boot (`ensureDefaultMissions`); the 0.5.7 archived-meaning migration in `captureBootGate`; `multiWindow` gating the entire application menu. Rebuild: versioned one-time migrations, and delete superseded paths.

8. **Errors are swallowed broadly.** `uncaughtException`/`unhandledRejection` are logged and ignored; most calls are wrapped in `try { } catch { /* best-effort */ }`; in a packaged build stdout goes nowhere, so `console.error` is lost (the renderer-health log exists precisely because of that). Rebuild: one structured log file with levels for main, a crash reporter, and fail-fast for invariant violations in non-agent code with supervised restart of the affected service.

9. **Config is used as a database and an event bus.** Missions write `lastFiredAt` into `config.json` on every fire; the heartbeat does so on every beat; per-agent pauses, approvals and seeded flags live there too; a 2 s poll watches the file's stamp to notice writes. Every write broadcasts the whole config to all windows. Rebuild: separate settings (rarely written, validated schema) from runtime state (SQLite), with typed change events.

10. **Security defaults that should be tightened.** All non-media permissions granted; CSP only as a meta tag; no sender validation on IPC; remote JSON (hero, model catalog, skill catalog) fetched from a GitHub raw URL at runtime; `terminal:openAtFolder` and other platform-specific calls without platform checks. Rebuild: deny permissions by default, set CSP from main via headers or a custom protocol, serve the renderer from a custom `app://` scheme rather than `file://`, validate `event.senderFrame` in every handler.

11. **Platform coverage is uneven.** The stale-agent sweep and the group-kill safety check depend on `ps` and do nothing on Windows; `terminal:openAtFolder` is macOS only; dock badges are macOS only; Codex remote daemons are skipped on Windows (`index.ts:365`). Rebuild: a small platform layer with explicit capability flags and tests per OS.

12. **Blocking calls on the main thread.** `dialog.showMessageBoxSync` in the quit and floor-refusal paths, `Atomics.wait` in `damagedFile.ts`, `spawnSync('ps')` inside `ensureKilled` (2 s timeout) on every explicit kill, sync IPC at renderer start. Rebuild: async everywhere outside startup.

13. **Good ideas worth keeping.** Pure, Electron-free helper modules with injected clocks and pids (floor lock, reload budget, window visibility, navigation rule, graphics, stale-agent identity); identity-checked process killing; keep-don't-overwrite handling of damaged files; the reload budget and dead-renderer quit escape; refusing debug switches and env overrides in packaged builds; every `process.exit` logged with its stack.
