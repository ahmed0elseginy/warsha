# 03. IPC contract: `window.cth` and every channel

Scope: the bridge between the renderer and the Electron main process. Derived from `src/preload/index.ts` (1925 lines), `src/preload/index.d.ts`, and every `ipcMain.handle` / `ipcMain.on` in `src/main` and `src/core`. App version at the time of writing: 0.6.0 (`package.json:3`), Electron `^32.2.0`.

How this file was produced: the channel list, the preload line numbers and the main handler locations in the tables were extracted by script from the source, so they are complete for string-literal channel names. Argument shapes, return shapes and descriptions were written by reading the handlers. Types named but not expanded here (`HarnessConfig`, `HiveMessage`, `HiveTask`, `SubmitResult`, `CliSetupState`, ...) are declared in `src/preload/index.ts:54-655` or imported there from `src/shared/*`.

## 1. Shape of the bridge

- One preload script, one global. `contextBridge.exposeInMainWorld('cth', api)` (`src/preload/index.ts:1923`). The type is `CthApi = typeof api` (`:1925`), and `src/preload/index.d.ts` declares `window.cth: CthApi`. There is no separate channel schema: the object literal is the contract, and its types are assertions the main side does not check.
- `cth` stands for the app's earlier name; the temp folders `cth-pastes` and `cth-drops` carry the same prefix (`src/main/index.ts:6023`, `:6053`).
- 280 distinct channels: 232 have a main handler (226 `ipcMain.handle`, 6 `ipcMain.on`), 3 are invoked by preload with no handler, and 45 are main-to-renderer events (38 fixed names plus 7 per-PTY templates).
- Non-IPC members of `window.cth`: `version` (build-time `__APP_VERSION__`, `:658`), `platform` (`process.platform`, `:1901`), `pathForFile(file)` (`webUtils.getPathForFile`, `:1231`).
- Four patterns are used:
  1. **invoke**: `ipcRenderer.invoke(channel, ...args)` to `ipcMain.handle`. Almost everything.
  2. **send**: fire-and-forget renderer to main (`floor:state`, `ide:dirty`, `terminal:probe:reply`).
  3. **sendSync**: blocking renderer to main, answered through `evt.returnValue` (`app:readClipboardSync`, `roster:readSync`, `config:homeSync`). Each has a recorded reason (see the tables). Preload wraps each in try/catch and returns `''`/`null` on failure.
  4. **event**: `webContents.send(channel, payload)`. Every `on*` method in preload registers a listener and returns an unsubscribe function.
- Per-PTY events put the PTY id in the channel name (`pty:data:${id}` and six more). All other events are single channels carrying an id in the payload.
- Where events go: most main-side sends use `liveWebContents()` (`src/main/index.ts:2745`), which is the most recently focused window, falling back to any live window. Only four go to every window: `config:changed`, `hive:hookEvent` (through `fanOutHookSink`), `hive:codexSizeClear`, `hive:compactAsked`. PTY events go to the PTY's owner window (`ptyOwners`, `src/main/index.ts:303`; `ptyManager.sendToOwner`, `src/main/pty.ts:1124`).
- Argument checking is hand-written per handler and uneven. Most handlers check `typeof` of each argument and return `{ok:false, error}` or `null`. Some pass objects through with a cast (`hive:send`, `hive:answerQuestion`, `config:update`, `roster:write`, `missions:save`). No handler checks the sender's origin or frame; the navigation guard (see 02-main-process.md) is what keeps a foreign page from holding the preload.
- Error convention is not uniform: `{ok:false, error}`, `{error}` (git), `null`, `[]`, `''`, and thrown errors (`config:update`, `triggers:setContext`, `config:setAgentCodexMemory`) are all in use.

Reading the tables: "Kind" gives direction (R = renderer, M = main). "Main handler" is the `ipcMain` registration; "Served by" is the module that does the work. For events, "Arguments" is the payload.

## 2. Channels by domain

### Terminals (PTY) and agent launch

| Channel | Kind | `window.cth` (preload line) | Arguments | Returns / payload | What it does | Main handler | Served by |
|---|---|---|---|---|---|---|---|
| `pty:spawn` | invoke (R→M) | `spawnPty` (:677) | `SpawnPtyOptions {id, cwd, command, provider?, args?, cols?, rows?, hive?: HiveAgentMeta, isolate?, resume?, requireResume?, resumeSessionId?}` | `{ok, error?, cwd?, worktreePath?, resumeNotFound?, resumed?, seedPrompt?, cliMissing?, codexFolders?}` | Start an agent process. Validates only that id/cwd/command are strings, records the calling window as owner, then runs the spawn pipeline. | src/main/index.ts:4563 | core/spawnAgent.ts via `spawnAgentCore` |
| `pty:write` | invoke (R→M) | `writePty` (:710) | `(id, data, wake=true)` | `{ok, error?}` | Raw keystrokes to a PTY. If the data has a newline the login watcher is told the user is past login; if `wake` and an agent maps to the id, a sleeping agent is woken first (`agentDemand.wake`). | src/main/index.ts:4860 | pty.ts, core/agentDemand.ts |
| `pty:resize` | invoke (R→M) | `resizePty` (:712) | `(id, cols, rows)` | `{ok, error?}` | Resize the PTY. | src/main/index.ts:4877 | pty.ts |
| `pty:redraw` | invoke (R→M) | `redrawPty` (:714) | `(id)` | `{ok, error?}` | Force the CLI to repaint (resize jiggle in PtyManager). | src/main/index.ts:4881 | pty.ts |
| `pty:kill` | invoke (R→M) | `killPty` (:722) | `(id, why?: 'restart'\|'revive'\|'sweep'\|'archive')` | `{ok, error?}` | Kill the PTY, run `teardownPty(id, reason)` (reason from `reasonFromRenderer`), and drop any pending install/setup/codex-hold state for the id. | src/main/index.ts:4885 | pty.ts + index.ts `teardownPty` |
| `pty:list` | invoke (R→M) | `listPtys` (:734) | none | `Array<{id, cwd, command, pid, lastOutputAt, hasOutput, cols?, rows?}>` | Live PTYs. | src/main/index.ts:4905 | pty.ts |
| `pty:submit` | invoke (R→M) | `submitToPty` (:752) | `{ptyId, agentId?, provider, text, source: 'queue'\|'seed'\|'god-boot'\|'remote-control' (main also accepts 'nudge'), settleMs? (clamped to 10 000), pressOnly?, idle?, person?, ref?}` | `{ok, result?: SubmitResult, error?}` | Type a whole message into an agent's CLI and press Enter, with proof of delivery. Wakes a sleeping agent (unless source is `seed`), then feeds the outcome to founder-turn, wake-filing, switch-clear, codex-size, asked-clear, asked-compact and last-session bookkeeping. | src/main/index.ts:4951 | ptySubmit.ts (`PtySubmitter`) |
| `pty:withdraw` | invoke (R→M) | `withdrawPtySubmit` (:754) | `(ref: string)` | `boolean` | Withdraw a queued submit by its `ref`. | src/main/index.ts:5018 | ptySubmit.ts |
| `pty:sleepScreen` | invoke (R→M) | `sleepScreen` (:708) | `(id)` | `string` (ANSI, last 256 000 chars; `''` if the PTY is live or the agent is not sleeping) | The saved screen of a sleeping agent, read from `<hive>/agents/<id>/sleep-screen.ansi`. | src/main/index.ts:4851 | index.ts |
| `pty:loginAct` | invoke (R→M) | `loginAct` (:826) | `{id, action: 'open-link'\|'paste'\|'dismiss', text?}` | `{ok, error?}` | Act on a detected CLI login prompt: open the vouched provider link in the browser, paste a code (control chars stripped, `\r` appended), or dismiss. | src/main/index.ts:4722 | cliLoginWatcher.ts |
| `pty:installCli` | invoke (R→M) | `installCli` (:707) | `(id)` | spawn result or `{ok, cwd, cliMissing}` | Install the missing CLI for a paused spawn; if the binary is now on PATH it just relaunches. | src/main/index.ts:4746 | index.ts + core/spawnAgent.ts |
| `pty:cliMissingState` | invoke (R→M) | `cliMissingState` (:839) | `(id)` | `CliMissingState \| null` | Re-read the "CLI not installed" card state after a renderer remount. | src/main/index.ts:4769 | index.ts map `pendingCliMissing` |
| `pty:cliSetupState` | invoke (R→M) | `cliSetupState` (:849) | `(id)` | `CliSetupState \| null` | Re-read the guided setup (install / sign-in / manual) state. | src/main/index.ts:4775 | index.ts map `pendingCliSetup` |
| `pty:cliSetupStart` | invoke (R→M) | `cliSetupStart` (:853) | `(id, mode?: 'anyway')` | spawn result or `{ok:false, error: 'nothing-to-start'\|'still-installing'\|'not-signed-in'}` | Finish guided setup and start the agent. | src/main/index.ts:4783 | index.ts `startAgentAfterSetup` |
| `pty:cliSetupLogin` | invoke (R→M) | `cliSetupLogin` (:856) | `(id)` | `{ok, error?}` | Run the provider's login command in the card's terminal. | src/main/index.ts:4844 | index.ts `runLoginStep` |
| `pty:cliSetupManual` | invoke (R→M) | `cliSetupManual` (:860) | `(id)` | `{ok, error?}` | Replace the card's terminal with a plain shell showing the manual install/sign-in command. | src/main/index.ts:4839 | index.ts `openManualSetup` |
| `terminal:probe:reply` | send (R→M) | `onTerminalProbe` (:762) | `{id, lines: string[]\|null, safe, pooled}` | none | Renderer's answer to a `terminal:probe` request: the drawn xterm rows, used by the submitter and the sleep check. | src/main/index.ts:4916 | ptySubmit.ts (`TerminalProbes`) |
| `terminal:probe` | event (M→R) | `onTerminalProbe` (:764) | `{id, ptyId, cols, rows}` | - | Main asks the owning window for what the terminal currently shows. Preload answers automatically on `terminal:probe:reply`. | - | ptySubmit.ts via `ptyManager.sendToOwner` |
| `pty:began` | event (M→R) | `onPtyBegan` (:770) | `{ptyId}` | - | A submit started typing into this PTY. | - | ptySubmit.ts |
| `pty:data:${id}` | event (M→R) | `onPtyData` (:792) | `string` (batched, 16 ms flush) | - | Terminal output for one PTY. Sent to the PTY's owner window. | - | pty.ts:590 |
| `pty:exit:${id}` | event (M→R) | `onPtyExit` (:798) | `{exitCode, signal?}` | - | The PTY's process ended. | - | pty.ts:530, :955 |
| `pty:relaunch:${id}` | event (M→R) | `onPtyRelaunch` (:809) | `{startedFresh?: true}` or nothing | - | Main is about to respawn this id (after install, sign-in, refused resume, demand wake); the renderer resets the terminal. | - | index.ts (7 send sites) |
| `pty:login:${id}` | event (M→R) | `onPtyLogin` (:817) | `LoginEvent` | - | A login prompt was detected in the PTY output, or it ended (`{done:{outcome,line}}`). | - | cliLoginWatcher.ts |
| `pty:cli-missing:${id}` | event (M→R) | `onPtyCliMissing` (:830) | `CliMissingState` | - | Spawn paused: the CLI is not installed; carries the install rung and any failed-install tail. | - | index.ts `sendCliMissing` |
| `pty:cli-setup:${id}` | event (M→R) | `onPtyCliSetup` (:843) | `CliSetupState \| null` | - | Guided setup state changed (`null` = finished). | - | index.ts `sendCliSetup` |
| `pty:codex-folders:${id}` | event (M→R) | `onCodexHeld` (:685) | `CodexHeldState \| null` | - | Spawn held: Codex would load project-local config from folders the person has not approved. | - | index.ts `sendCodexHeld` |
| `session:resolveCwd` | invoke (R→M) | `resolveSessionCwd` (:790) | `(sessionId)` | `string \| null` | Find the folder a Claude session id was recorded in. | src/main/index.ts:5045 | transcript.ts |
| `voice:terminal` | invoke (R→M) | `voiceTerminal` (:786) | `(ptyId, rows: string[], lines?)` | `{ok, lines, source: 'screen'\|'stream'\|'none'}` | Read a terminal for the voice assistant. | **none** | **NO HANDLER** |

### Codex project-folder approval

| Channel | Kind | `window.cth` (preload line) | Arguments | Returns / payload | What it does | Main handler | Served by |
|---|---|---|---|---|---|---|---|
| `codex:allowFolder` | invoke (R→M) | `codexAllowFolder` (:681) | `(id)` | spawn result | Approve the held folders for this spawn, persist them (`config.codexLayerOptIns`), and start the agent. | src/main/index.ts:4796 | index.ts + config.ts |
| `codex:heldFolders` | invoke (R→M) | `codexHeldFolders` (:692) | `(id)` | `CodexHeldState \| null` | Re-read a held spawn's folder list. | src/main/index.ts:4821 | index.ts |
| `codex:allowedFolders` | invoke (R→M) | `codexAllowedFolders` (:694) | none | `string[]` | Approved folders (saved plus this run). | src/main/index.ts:4827 | index.ts + config.ts |
| `codex:withdrawFolder` | invoke (R→M) | `codexWithdrawFolder` (:696) | `(folder)` | `string[]` (the new allowed list) | Remove an approval. | src/main/index.ts:4828 | config.ts |
| `codex:waitingFolders` | invoke (R→M) | `codexWaitingFolders` (:699) | none | `CodexWaitingFolder[]` | Folders a cardless (temp) spawn was refused on, awaiting approval in Settings. | src/main/index.ts:4807 | index.ts |
| `codex:allowWaitingFolder` | invoke (R→M) | `codexAllowWaitingFolder` (:703) | `(folder)` | `{ok, error?: 'not-waiting'}` | Approve one waiting folder from Settings. | src/main/index.ts:4811 | index.ts + config.ts |

### Window, app shell, lifecycle

| Channel | Kind | `window.cth` (preload line) | Arguments | Returns / payload | What it does | Main handler | Served by |
|---|---|---|---|---|---|---|---|
| `window:getVisibility` | invoke (R→M) | `getWindowVisibility` (:781) | none | `{hidden: boolean}` | Whether the calling window is minimised/occluded (main tracks it because `backgroundThrottling:false` makes `document.hidden` useless). | src/main/index.ts:6098 | windowVisibility.ts |
| `window:visibility` | event (M→R) | `onWindowVisibility` (:777) | `{hidden}` | - | Pushed on minimize/restore/hide/show/focus. The renderer pauses the animated floor when hidden. | - | index.ts:4297 |
| `window:newFloor` | invoke (R→M) | `newFloor` (:1426) | none | `{ok}` | Open the New Floor picker in the calling window. `{ok:false}` when `config.multiWindow` is false. | src/main/index.ts:6113 | floorGate.ts `openFloorPicker` |
| `floor:pickerOpen` | event (M→R) | `onFloorPickerOpen` (:1431) | none | - | Tells a window to show the New Floor picker (menu item or `window:newFloor`). | - | floorGate.ts:123 |
| `floor:probe` | invoke (R→M) | `floorProbe` (:1437) | `(paths: string[])` | `Array<{path, state: 'free'\|'current'\|'held'\|'missing', lock?: FloorLock}>` | For each remembered hive folder: can it be opened as a new floor? | src/main/floorGate.ts:133 | floorGate.ts / floorLock.ts |
| `floor:open` | invoke (R→M) | `floorOpen` (:1442) | `{harnessHome, dataDir?}` | `{ok:true}` or `{ok:false, refusal: 'current'\|'held'\|'same-data-dir'\|'invalid'\|'no-spawner'\|'spawn-failed'\|'mkdir-failed', lock?, detail?}` | Validate the folder, create it, spawn a new app process on it. | src/main/floorGate.ts:139 | floorGate.ts + index.ts spawner |
| `floor:state` | send (R→M) | `reportFloorState` (:948) | `'awaiting-hive-selection' \| 'open'` | none | Renderer reports whether the launch picker has been dismissed. Logged to the hive and published as `fleet.json.floor`. | src/main/index.ts:2679 | index.ts:2679 |
| `appMenu:popup` | invoke (R→M) | `windowChrome.popupMenu` (:1905) | `{x, y}` | `{ok}` | Windows/Linux: pop the application menu at a point in the custom title bar. No-op on macOS. | src/main/index.ts:4477 | index.ts |
| `window:controls` | invoke (R→M) | `windowChrome.setControls` (:1906) | `{color: '#rrggbb', symbolColor: '#rrggbb', height: int 24..64}` | `{ok}` | Windows/Linux: recolour the native window-control overlay to match the theme. | src/main/index.ts:4486 | index.ts |
| `app:closeRequested` | event (M→R) | `onCloseRequested` (:1406) | `{ptyCount}` | - | Main cancelled a close/quit because agents are running; the renderer shows the confirm modal. | - | index.ts:4398, :8363 |
| `app:confirmClose` | invoke (R→M) | `confirmClose` (:1409) | none | void | User confirmed "kill all and quit": `teardownAndQuit()`. | src/main/index.ts:6104 | index.ts |
| `app:cancelClose` | invoke (R→M) | `cancelClose` (:1410) | none | void | No-op in main (the modal closes renderer-side). | src/main/index.ts:6107 | index.ts |
| `app:resetAll` | invoke (R→M) | `resetAll` (:1447) | none | void (process relaunches) | Factory reset: stop everything, delete the hive and palace folders, archive the roster, reset config, relaunch. | src/main/index.ts:6119 | index.ts |
| `app:info` | invoke (R→M) | `appInfo` (:1861) | none | `{version, changelog}` (top two `## ` sections of CHANGELOG.md, max 8000 chars) | About dialog. | src/main/index.ts:6824 | index.ts |
| `app:copyToClipboard` | invoke (R→M) | `copyToClipboard` (:872) | `(text)` | `{ok, error?}` | Write the clipboard. | src/main/index.ts:5049 | Electron `clipboard` |
| `app:readClipboard` | invoke (R→M) | `readClipboard` (:875) | none | `string` | Read the clipboard (async). | src/main/index.ts:5054 | Electron `clipboard` |
| `app:readClipboardSync` | sendSync (R→M, blocking) | `readClipboardSync` (:889) | none | `string` (sync) | Synchronous clipboard read for the paste shortcut; exists so dictation tools that restore the clipboard right after pasting do not win the race. | src/main/index.ts:5065 | Electron `clipboard` |
| `app:openExternal` | invoke (R→M) | `openExternal` (:1601) | `(url)` | `{ok, error?: 'blocked url'}` | Open a URL. Allowed only if it matches `^(x-apple.systempreferences:\|ms-settings:\|https://)`. | src/main/index.ts:6219 | Electron `shell` |
| `app:setLoginItem` | invoke (R→M) | `setLoginItem` (:1604) | `(enabled)` | `boolean` (the resulting openAtLogin) | Launch at login. | src/main/index.ts:6228 | Electron `app` |
| `app:setNotifications` | invoke (R→M) | `setNotifications` (:1595) | `(v)` | `HarnessConfig` | Write `config.notifications`. | src/main/index.ts:6211 | config.ts |
| `ide:dirty` | send (R→M) | `ideDirty` (:1402) | `(unsaved: number)` | none | Renderer reports its count of unsaved IDE buffers so close/quit can warn. Keyed by `webContents.id`. | src/main/index.ts:1246 | shared/ideBuffers.ts |
| `power:resume` | event (M→R) | `onPowerResume` (:1419) | `{reason, awayMs\|null, dead: string[], total}` | - | 15 s after system resume/unlock: which PTY processes did not survive. | - | index.ts `healthCheckPtys` |
| `dev:noGod` | invoke (R→M) | `devNoGod` (:895) | none | `boolean` | Dev only: true when started with `--no-god` or `MD_NO_GOD=1`; the renderer then skips spawning the orchestrator. | src/main/index.ts:5311 | index.ts |
| `analytics:messageSent` | invoke (R→M) | `trackMessageSent` (:667) | `(surface: 'terminal'\|'composer')` | `{ok}` (preload maps to void and swallows errors) | Count a message the person sent, for anonymous analytics. | src/main/index.ts:5033 | analytics.ts |

### Config and settings

| Channel | Kind | `window.cth` (preload line) | Arguments | Returns / payload | What it does | Main handler | Served by |
|---|---|---|---|---|---|---|---|
| `config:get` | invoke (R→M) | `getConfig` (:897) | none | `HarnessConfig` | Read the config. | src/main/index.ts:5265 | config.ts |
| `config:update` | invoke (R→M) | `updateConfig` (:915) | `(patch: Partial<HarnessConfig>)` | `HarnessConfig` (throws if a context-trigger message is over the cap) | Patch the config. Side effects: normalises `responder`/`webhookResponder`/`seasonalTheme`, toggles analytics, fires `onboarding_completed`, pushes `orchestratorMaySpawn`/`ticketPrefix` into the hive, and bootstraps hive services the first time `harnessHome` becomes set. | src/main/index.ts:5312 | config.ts + index.ts `updateLocalConfig` |
| `config:homeSync` | sendSync (R→M, blocking) | `harnessHomeSync` (:1874) | none | `string \| null` (sync) | `harnessHome`, synchronously, for the renderer store's module-load initialisation. | src/main/index.ts:5559 | config.ts |
| `config:changed` | event (M→R) | `onConfigChanged` (:1395) | `HarnessConfig` | - | Broadcast to every window after any config write (`onConfigWritten`). | - | index.ts:8368 |
| `config:ensureHome` | invoke (R→M) | `ensureHarnessHome` (:950) | `(path)` | `{ok, error?}` | `mkdir -p` a harness home (tilde expanded). | src/main/index.ts:5398 | config.ts |
| `config:changeHome` | invoke (R→M) | `changeHome` (:956) | `{newHome, mode: 'move'\|'fresh'}` | `{ok:false, error}` or never returns (relaunch) | Move the office to another folder: stop all services, flush hive commits (waits up to 120 s), copy `hive`, `palace`, `palace.rebuilt-056`, `roster.json`, `roster-backups` when `move`, write config, kill PTYs, relaunch. | src/main/index.ts:5412 | index.ts |
| `folder:state` | invoke (R→M) | `folderState` (:961) | `(path)` | `{exists, empty} \| null` | Onboarding: is the picked folder new/empty? | src/main/index.ts:5405 | fs.ts |
| `config:setAgentMcp` | invoke (R→M) | `setAgentMcp` (:933) | `(agentId, mcpId, enabled: boolean\|null)` | `HarnessConfig` | Per-agent MCP server override (`null` clears). | src/main/index.ts:5370 | config.ts |
| `config:setAgentSkillOff` | invoke (R→M) | `setAgentSkillOff` (:937) | `(agentId, skill, off)` | `HarnessConfig` | Per-agent skill switch. | src/main/index.ts:5374 | config.ts |
| `config:setAgentCodexMemory` | invoke (R→M) | `setAgentCodexMemory` (:940) | `(agentId, on)` | `HarnessConfig` (throws for a non-Codex agent) | Codex native memory per agent; turning it off also deletes the agent's Codex memory files. | src/main/index.ts:5379 | config.ts, codexMemory.ts |
| `config:skillsOffAtLaunch` | invoke (R→M) | `skillsOffAtLaunch` (:944) | none | `Record<agentId, string[]>` | Which skills were off when each agent was last started (so the UI can say "restart to apply"). | src/main/index.ts:5393 | index.ts map |
| `config:saveAvatar` | invoke (R→M) | `saveAvatar` (:923) | `{id?, name, recipe}` | `HarnessConfig` | Save a custom avatar. | src/main/index.ts:5396 | config.ts |
| `config:deleteAvatar` | invoke (R→M) | `deleteAvatar` (:925) | `(id)` | `HarnessConfig` | Delete a custom avatar. | src/main/index.ts:5397 | config.ts |
| `config:setAgentTokenCap` | invoke (R→M) | `setAgentTokenCap` (:918) | `(agentId, tokenCap?)` | `HarnessConfig` | Per-agent token cap. | **none** | **NO HANDLER** (`setAgentTokenCap` exists in config.ts:1088 but is never registered) |
| `graphics:status` | invoke (R→M) | `graphicsStatus` (:909) | none | `GraphicsStatusView {applied, stored, hardwareDisabled, hardwareCompositing, runningAgents}` | Graphics mode in force vs saved, and Chromium's view. | src/main/index.ts:5290 | graphics.ts |
| `graphics:setMode` | invoke (R→M) | `setGraphicsMode` (:911) | `(mode: 'auto'\|'gpu'\|'cpu')` | `GraphicsStatusView` | Save the mode (applies on next start). | src/main/index.ts:5291 | config.ts, graphics.ts |
| `graphics:restart` | invoke (R→M) | `graphicsRestart` (:913) | none | void (process relaunches) | Kill all PTYs and relaunch so the graphics mode applies. No confirmation in main. | src/main/index.ts:5298 | index.ts |
| `integrity:issues` | invoke (R→M) | `integrityIssues` (:902) | none | `Array<{file, copy\|null, error}>` | Damaged config/registry/tasks files (config's list + hive's list). | src/main/index.ts:5271 | damagedFile.ts via config.ts and hive.ts |
| `integrity:reveal` | invoke (R→M) | `revealDamagedFile` (:906) | `(file: basename)` | `{ok, error?: 'not-listed'}` | Show a damaged file in the file manager. Only names currently listed are accepted. | src/main/index.ts:5275 | damagedFile.ts |
| `tools:status` | invoke (R→M) | `toolsStatus` (:1173) | none | `ToolStatus[]` | Installed/missing state of the external tools the app uses. | src/main/index.ts:5697 | toolsStatus.ts |
| `hero:payload` | invoke (R→M) | `heroPayload` (:1176) | `(force?)` | `{hero, fetchedAt, stale}` | Settings hero card: cached 6 h in `<userData>/hero.json`, fetched from a raw GitHub URL with an 8 s timeout, falls back to compiled defaults. | src/main/index.ts:5955 | hero.ts |
| `models:catalog` | invoke (R→M) | `modelCatalog` (:1182) | `(force?)` | `{catalog\|null, fetchedAt, stale}` | Remote model catalog, cached in `<userData>/model-catalog.json`. | src/main/index.ts:5963 | modelCatalog.ts |

### Files, dialogs, attachments

| Channel | Kind | `window.cth` (preload line) | Arguments | Returns / payload | What it does | Main handler | Served by |
|---|---|---|---|---|---|---|---|
| `dialog:chooseFolder` | invoke (R→M) | `chooseFolder` (:864) | none | `{ok:true, path}` or `{ok:false, error: 'cancelled'\|'no window'}` | Native folder picker. | src/main/index.ts:5074 | Electron `dialog` |
| `dialog:attachFiles` | invoke (R→M) | `attachFiles` (:1229) | `(want: AttachWant = 'any')` | `{ok:true, files: {path,name}[]}` or `{ok:false, error}` | Native file/folder picker for attachments. | src/main/index.ts:6007 | shared/attachDialog.ts |
| `clipboard:saveImage` | invoke (R→M) | `saveClipboardImage` (:1235) | none | `{ok:true, file:{path,name}}` or `{ok:false, error}` | Save the clipboard image as PNG under `<temp>/cth-pastes/paste-<ts>.png`. | src/main/index.ts:6019 | index.ts |
| `drop:saveFile` | invoke (R→M) | `saveDroppedFile` (:1241) | `(name, bytes: Uint8Array)` | `{ok:true, file}` or `{ok:false, error}` | Persist a dropped file that has no path (max 64 MiB) under `<temp>/cth-drops/<ts>-<safe name>`. | src/main/index.ts:6041 | index.ts |
| `terminal:openAtFolder` | invoke (R→M) | `openTerminalAt` (:868) | `(cwd)` | `{ok, error?}` | Open the system terminal at a folder. Implemented as `open -a Terminal <cwd>`: macOS only. | src/main/index.ts:5086 | index.ts:5086 |
| `fs:listDir` | invoke (R→M) | `listDir` (:966) | `(root, rel)` | `{ok:true, entries: DirEntry[], path}` or `{ok:false, error}` | List a directory under a root. | src/main/index.ts:5818 | fs.ts |
| `fs:readFile` | invoke (R→M) | `readFile` (:969) | `(root, rel)` | `{ok:true, content, path, size}` or error | Read a text file. | src/main/index.ts:5822 | fs.ts |
| `fs:readBinary` | invoke (R→M) | `readBinary` (:982) | `(root, rel)` | `{ok:true, bytes: Uint8Array, mime, path, size}` or error | Read a binary file (image preview). | src/main/index.ts:5826 | fs.ts |
| `fs:writeFile` | invoke (R→M) | `writeFile` (:985) | `(root, rel, content)` | `{ok:true, path}` or error | Write a text file. | src/main/index.ts:5830 | fs.ts |
| `fs:statAbs` | invoke (R→M) | `statAbs` (:989) | `(p)` (max 4096 chars, no NUL) | `{exists, isFile, path}` | Stat an absolute path (link detection in terminals). | src/main/index.ts:5834 | fs.ts |
| `fs:revealPath` | invoke (R→M) | `revealPath` (:995) | `(p)` | `{ok, error?}` | Show in file manager. | src/main/index.ts:5516 | fs.ts + Electron `shell` |
| `fs:search` | invoke (R→M) | `searchFiles` (:1005) | `(root, query, opts: {regex?, caseSensitive?, wholeWord?, maxHits?})` | `{ok:true, hits: SearchHit[], truncated, filesScanned}` or error | Text search under a root. | src/main/index.ts:5838 | fs.ts |
| `fs:mkdir` | invoke (R→M) | `makeDir` (:1008) | `(root, rel)` | `FsOpResult` | Create a folder. | src/main/index.ts:5842 | fs.ts |
| `fs:createFile` | invoke (R→M) | `createFile` (:1011) | `(root, rel)` | `FsOpResult` | Create an empty file. | src/main/index.ts:5846 | fs.ts |
| `fs:rename` | invoke (R→M) | `renamePath` (:1015) | `(root, from, to)` | `FsOpResult` | Rename/move within the root. | src/main/index.ts:5850 | fs.ts |
| `fs:trash` | invoke (R→M) | `trashPath` (:1019) | `(root, rel)` | `{ok:true, path}` or error | Move to the OS trash. Refuses a path that escapes the root and the root itself. | src/main/index.ts:5537 | fs.ts `safeResolve` + Electron `shell.trashItem` |

### Git and worktrees

| Channel | Kind | `window.cth` (preload line) | Arguments | Returns / payload | What it does | Main handler | Served by |
|---|---|---|---|---|---|---|---|
| `git:isRepo` | invoke (R→M) | `gitIsRepo` (:1022) | `(cwd)` | `boolean` | - | src/main/index.ts:5855 | git.ts |
| `git:mainRepo` | invoke (R→M) | `gitMainRepo` (:1025) | `(cwd)` | `string \| null` | The main checkout of a worktree. | src/main/index.ts:5856 | git.ts |
| `git:branch` | invoke (R→M) | `gitBranch` (:1027) | `(cwd)` | `{current, detached}` or `{error}` | - | src/main/index.ts:5857 | git.ts |
| `git:status` | invoke (R→M) | `gitStatus` (:1029) | `(cwd)` | `GitStatus` or `{error}` | - | src/main/index.ts:5858 | git.ts |
| `git:log` | invoke (R→M) | `gitLog` (:1031) | `(cwd, n=50)` (clamped 1..500) | `GitCommit[]` or `{error}` | - | src/main/index.ts:5859 | git.ts |
| `git:branches` | invoke (R→M) | `gitBranches` (:1033) | `(cwd)` | `{local, remote, current}` or `{error}` | - | src/main/index.ts:5863 | git.ts |
| `git:aheadBehind` | invoke (R→M) | `gitAheadBehind` (:1035) | `(cwd)` | `{ahead, behind, upstream}` or `{error}` | - | src/main/index.ts:5864 | git.ts |
| `git:diff` | invoke (R→M) | `gitDiff` (:1040) | `(cwd, relPath)` | `GitDiff` or `{ok:false, error}` | HEAD vs working copy of one file. | src/main/index.ts:5865 | git.ts |
| `git:logGraph` | invoke (R→M) | `gitLogGraph` (:1043) | `(cwd, n, skip=0)` (n clamped 1..500) | `GitCommitRow[]` or `{error}` | - | src/main/index.ts:5869 | git.ts |
| `git:commitFiles` | invoke (R→M) | `gitCommitFiles` (:1045) | `(cwd, sha)` | `GitFileChange[]` or `{error}` | - | src/main/index.ts:5874 | git.ts |
| `git:showFile` | invoke (R→M) | `gitShowFile` (:1047) | `(cwd, rev, relPath)` | `{ok:true, exists, isBinary, content}` or error | - | src/main/index.ts:5878 | git.ts |
| `git:compareRefs` | invoke (R→M) | `gitCompareRefs` (:1051) | `(cwd, base, head, mode='three')` | `{ahead, behind, mergeBase, files}` or `{error}` | - | src/main/index.ts:5882 | git.ts |
| `git:worktrees` | invoke (R→M) | `gitWorktrees` (:1055) | `(cwd)` | `Array<{path, head, branch}>` or `{error}` | - | src/main/index.ts:5886 | git.ts |
| `git:checkout` | invoke (R→M) | `gitCheckout` (:1073) | `(cwd, ref, detach=false)` | `{ok:true, detached}` or `{ok:false, error}` | Checkout. Refused while any PTY whose cwd is in the repo produced output in the last 10 s. | src/main/index.ts:5887 | git.ts + index.ts guard |
| `worktrees:list` | invoke (R→M) | `listOwnedWorktrees` (:1061) | none | `WorktreeRow[]` | Worktrees the app made (roots: `<home>/worktrees` plus dirs of live/preserved worktrees). | src/main/index.ts:5918 | worktreeAdmin.ts |
| `worktrees:work` | invoke (R→M) | `worktreeWork` (:1063) | `(path)` | `WorktreeWork \| null` | Unmerged/uncommitted work in a worktree. | src/main/index.ts:5919 | worktreeAdmin.ts |
| `worktrees:size` | invoke (R→M) | `worktreeSize` (:1065) | `(path)` | `number \| null` | Disk size. | src/main/index.ts:5920 | worktreeAdmin.ts |
| `worktrees:remove` | invoke (R→M) | `removeOwnedWorktree` (:1069) | `(path, confirmed)` | `{ok:true}` or `{ok:false, code, work?}` or `{ok:false, code:'git-failed', error}` | Remove an app-owned worktree. | src/main/index.ts:5921 | worktreeAdmin.ts |
| `github:issues` | invoke (R→M) | `githubIssues` (:1583) | `(cwd)` | `{ok, issues?: GHIssue[], error?}` | Open issues via the `gh` CLI. | src/main/index.ts:6201 | github.ts |
| `github:ciRuns` | invoke (R→M) | `githubCIRuns` (:1590) | `(cwd)` | `{ok, runs?: CIRun[], error?}` | Recent CI runs via `gh`. | src/main/index.ts:6206 | github.ts |

### Hive: registry, agents, mail

| Channel | Kind | `window.cth` (preload line) | Arguments | Returns / payload | What it does | Main handler | Served by |
|---|---|---|---|---|---|---|---|
| `hive:registry` | invoke (R→M) | `hiveRegistry` (:1079) | none | `HiveRegistry {godId, agents}` | - | src/main/index.ts:5563 | hive.ts |
| `hive:agentDirectory` | invoke (R→M) | `hiveAgentDirectory` (:1144) | none | `AgentDirectory {godId, agents: AgentDirectoryEntry[]}` | Registry joined with telemetry, breaker level, inbox backlog and context fill. Built inline in index.ts (duplicates most of `writeFleet`). | src/main/index.ts:5658 | index.ts:5658 |
| `hive:renameAgent` | invoke (R→M) | `hiveRenameAgent` (:1085) | `(id, name)` | `{ok, name?, error?}` | - | src/main/index.ts:5564 | hive.ts |
| `hive:patchAgentRole` | invoke (R→M) | `hivePatchAgentRole` (:1082) | `(id, role)` | `{ok, error?}` | - | src/main/index.ts:5640 | hive.ts |
| `hive:setAgentHold` | invoke (R→M) | `hiveSetAgentHold` (:1089) | `(id, hold)` | `{ok, onHold?, error?}` | Hold an agent's mail delivery. | src/main/index.ts:5568 | hive.ts |
| `hive:setArchived` | invoke (R→M) | `hiveSetArchived` (:1610) | `(id, archived)` | `{ok, error?}` | - | src/main/index.ts:5634 | hive.ts |
| `hive:wake` | invoke (R→M) | `wakeAgent` (:1078) | `(id)` | `{ok, error?}` | Wake a sleeping agent (respawn with resume). | src/main/index.ts:5572 | core/agentDemand.ts |
| `hive:archivedAtBoot` | invoke (R→M) | `hiveArchivedAtBoot` (:1147) | none | `string[]` | Agents that were archived when this run started; the renderer must not auto-restore them. | src/main/index.ts:5646 | index.ts `bootGate` |
| `hive:heldAtBoot` | invoke (R→M) | `hiveHeldAtBoot` (:1149) | none | `Array<{id, why: 'crash-loop'\|'guardrail'}>` | Agents held back from the automatic restore. | src/main/index.ts:5647 | index.ts `bootGate` |
| `hive:endedAgents` | invoke (R→M) | `hiveEndedAgents` (:1152) | none | `Array<{agentId, exitCode?, signal?, printMode?, at}>` | Agents whose process ended on its own and has not been restarted; replays `hive:agentExited` for a window that missed it. | src/main/index.ts:4908 | index.ts map `endedAgents` |
| `hive:send` | invoke (R→M) | `hiveSend` (:1254) | `(msg: Partial<HiveMessage>, from='system')` | `{ok, message?, error?}` | Send a hive message. `from==='human'` is counted by analytics. | src/main/index.ts:5587 | hive.ts |
| `hive:inbox` | invoke (R→M) | `hiveInbox` (:1102) | `(id)` | `HiveMessage[]` | - | src/main/index.ts:5583 | hive.ts |
| `hive:inboxPath` | invoke (R→M) | `hiveInboxPath` (:1104) | `(id)` | `string \| null` | - | src/main/index.ts:5584 | hive.ts |
| `hive:messages` | invoke (R→M) | `hiveMessages` (:1141) | `({agentId?, id?, limit?, includeArchived?})` | `VoiceMessage[]` | Mail listing for the voice assistant. | src/main/index.ts:5585 | hive.ts `voiceMessages` |
| `hive:memory` | invoke (R→M) | `hiveMemory` (:1101) | `(id)` | `string` | An agent's memory.md. | src/main/index.ts:5582 | hive.ts |
| `hive:board` | invoke (R→M) | `hiveBoard` (:1090) | none | `string` | The shared board markdown. | src/main/index.ts:5576 | hive.ts |
| `hive:log` | invoke (R→M) | `hiveLog` (:1100) | `(n=200)` | `unknown[]` | Tail of `<hive>/log.jsonl`. | src/main/index.ts:5581 | hive.ts |
| `hive:history` | invoke (R→M) | `historyPage` (:1467) | `(req: HistoryRequest)` | `HistoryPage` | Paged, secret-redacted conversation history for an agent, read from the provider's transcript. | src/main/index.ts:5648 | historyService.ts |
| `hive:agentUsage` | invoke (R→M) | `agentUsage` (:1453) | `(cwd)` | `AgentUsage \| null` | Token/cost totals parsed from the Claude transcript for a cwd. | src/main/index.ts:5649 | transcript.ts |
| `hive:agentContext` | invoke (R→M) | `agentContext` (:1458) | `(agentId)` | `number \| null` | Context tokens from the agent's transcript. | src/main/index.ts:5650 | transcript.ts + core/hookServer.ts |
| `hive:agentContextLimit` | invoke (R→M) | `agentContextLimit` (:1462) | `(agentId)` | `number \| null` | Context window size last reported by the status line. | src/main/index.ts:5656 | core/hookServer.ts |
| `hive:textSearch` | invoke (R→M) | `textSearch` (:1577) | `(q)` | `{ok, results: {source, excerpt}[]}` | Plain-text search over hive files. | **none** | **NO HANDLER** |
| `hive:takeDegraded` | invoke (R→M) | `hiveTakeDegraded` (:1311) | none | `Array<{agentId, name, reason, message}>` (preload maps any failure to `[]`) | Take and clear the "needs a fix" notices that were raised while no window was listening. | src/main/index.ts:5040 | degradedPending.ts via hive.ts |
| `hive:message` | event (M→R) | `onHiveMessage` (:1306) | `HiveRouteEvent {id, from, to, act, subject, targets, needsHuman}` | - | The router delivered a message. | - | hive.ts:3029 |
| `hive:terminalHandoff` | event (M→R) | `onHiveTerminalHandoff` (:1359) | `HiveTerminalHandoffEvent` | - | A message whose delivery ends in the recipient's terminal (the renderer queues it for typing). | - | hive.ts:3055 |
| `hive:degraded` | event (M→R) | `onHiveDegraded` (:1317) | `{agentId, name, reason, message}` | - | An agent needs a manual fix (e.g. telemetry switched off). Also kept in `PendingNotices` (max 10). | - | hive.ts:697 |
| `hive:agentHold` | event (M→R) | `onAgentHold` (:1323) | `{agentId, onHold}` | - | Hold state changed. | - | hive.ts:2150 |
| `hive:agentSpawned` | event (M→R) | `onHiveAgentSpawned` (:1344) | spawned card `{id, ptyId?, name, provider?, cwd, command?, model?, role?, worktreePath?, character?, accent?}` | - | Main started an agent the renderer did not ask for (temp worker, voice action, demand wake, unarchive); the renderer adds a card. | - | index.ts:4648, :6755, :6787, :7334 |
| `hive:agentArchived` | event (M→R) | `onHiveAgentArchived` (:1351) | `{id}` | - | An agent was archived/removed by main; the renderer drops the card. | - | index.ts:1590, :6738, :6787 |
| `hive:agentExited` | event (M→R) | `onHiveAgentExited` (:1284) | `{agentId, exitCode?, signal?, printMode?}` | - | An agent's process ended on its own. | - | index.ts:1959 |
| `hive:agentStartedFresh` | event (M→R) | `onHiveAgentStartedFresh` (:1292) | `{agentId}` | - | A resume was refused, so the agent was restarted with a new session. | - | index.ts:1990 |
| `hive:hookEvent` | event (M→R) | `onHiveHookEvent` (:1260) | `HookEvent` | - | A CLI hook fired (tool use, stop, prompt...). Fanned out to all windows via `fanOutHookSink`. | - | core/hookServer.ts:924 |
| `hive:steerLanded` | event (M→R) | `onSteerLanded` (:1266) | `{agentId, tail}` | - | A queued steer was injected into the agent. | - | core/hookServer.ts:906 |
| `hive:contextUpdate` | event (M→R) | `onHiveContextUpdate` (:1275) | `{agentId, tokens, limit}` | - | Status line reported context fill. | - | core/hookServer.ts:644 |
| `hive:modelUpdate` | event (M→R) | `onHiveModelUpdate` (:1301) | `{agentId, model}` | - | Status line reported the model. | - | core/hookServer.ts:627 |
| `hive:enqueueToAgent` | event (M→R) | `onHiveEnqueue` (:1331) | `{targetId, text}` | - | Listener exists in preload; **no sender in main** (only a comment in the renderer mentions it). | - | none |

### Hive: wake, clear, compact

| Channel | Kind | `window.cth` (preload line) | Arguments | Returns / payload | What it does | Main handler | Served by |
|---|---|---|---|---|---|---|---|
| `hive:wakeText` | invoke (R→M) | `hiveWakeText` (:1107) | `(id)` | `string \| null` | The exact text to type to wake an agent for its pending mail (may be a handoff request first, per the switch-clear state machine). | src/main/index.ts:5929 | index.ts `inboxWakeFor` |
| `hive:wakeUnconfirmed` | invoke (R→M) | `hiveWakeUnconfirmed` (:1109) | `(id)` | `string[]` (message ids) | Mail typed as a wake that the agent never acknowledged. | src/main/index.ts:5932 | wakeFiling.ts |
| `hive:wakeRetry` | invoke (R→M) | `hiveWakeRetry` (:1111) | `(id)` | `string[]` | Put unconfirmed mail back in line for another wake. | src/main/index.ts:5934 | wakeFiling.ts |
| `hive:switchClearGate` | invoke (R→M) | `hiveSwitchClearGate` (:1115) | `(id)` | `'go' \| 'hold' \| 'drop'` | May the renderer type the clear command now? | src/main/index.ts:5946 | shared/switchClear.ts |
| `hive:codexSizeClearText` | invoke (R→M) | `hiveCodexSizeClearText` (:1119) | `(id)` | `string \| null` | The handoff-request text to type before a size-triggered or asked-for clear. | src/main/index.ts:5949 | shared/codexSizeClear.ts, shared/askedClear.ts |
| `hive:codexSizeClear` | event (M→R) | `onCodexSizeClear` (:1125) | `{agentId, asked?: true}` | - | A Codex session file grew past its limit, or (`asked`) an agent filed a clear request. Broadcast to all windows every 15 s while due. | - | index.ts:984, :1066 |
| `hive:compactAsked` | event (M→R) | `onCompactAsked` (:1133) | `{agentId}` | - | An agent filed a compact request (`<hive>/compact-requests/*.json`). Broadcast every 15 s while waiting. | - | index.ts:1133 |
| `trigger:context` | event (M→R) | `onContextTrigger` (:1693) | `{action: 'compact'\|'clear', rule: ContextRule}` | - | The scheduled context trigger fired; the renderer types `/compact` or the clear command into eligible agents. | - | core/contextTriggerTimer.ts via index.ts:2194 |
| `triggers:getContext` | invoke (R→M) | `getContextTrigger` (:1683) | none | `ContextTriggerConfig {compact, clear, switchClear}` | - | src/main/index.ts:6426 | config.ts |
| `triggers:setContext` | invoke (R→M) | `setContextTrigger` (:1687) | `(cfg)` | `ContextTriggerConfig` (throws if message over cap) | Sanitise (everyMs clamped 60 000..86 400 000, pct 0..100), save, re-arm timers. | src/main/index.ts:6427 | index.ts + core/contextTriggerTimer.ts |

### Hive: tasks

| Channel | Kind | `window.cth` (preload line) | Arguments | Returns / payload | What it does | Main handler | Served by |
|---|---|---|---|---|---|---|---|
| `hive:tasks` | invoke (R→M) | `hiveTasks` (:1092) | none | tasks ledger (`{tasks: HiveTask[], ...}`, typed `unknown`) | - | src/main/index.ts:5577 | hive.ts |
| `hive:tasksSince` | invoke (R→M) | `hiveTasksSince` (:1094) | `(since: stamp)` | `{stamp, tasks?}` | Tasks only if changed since the stamp (cheap polling). | src/main/index.ts:5578 | hive.ts |
| `hive:tasksArchive` | invoke (R→M) | `hiveTasksArchive` (:1099) | none | `unknown` | Archived tasks. | src/main/index.ts:5580 | hive.ts |
| `hive:ticketPrefix` | invoke (R→M) | `hiveTicketPrefix` (:1095) | none | `string` | - | src/main/index.ts:5579 | hive.ts |
| `hive:addTask` | invoke (R→M) | `hiveAddTask` (:1533) | `(task: HiveTask)` | `{ok, error?}` | - | src/main/index.ts:5594 | hive.ts |
| `hive:patchTask` | invoke (R→M) | `hivePatchTask` (:1538) | `(id, patch)` | `{ok, error?}` | - | src/main/index.ts:5601 | hive.ts |
| `hive:patchTasks` | invoke (R→M) | `hivePatchTasks` (:1543) | `(Array<{id, patch}>)` | `{ok, applied: string[], error?}` | Batch patch in one write. | src/main/index.ts:5608 | hive.ts |
| `hive:answerQuestion` | invoke (R→M) | `hiveAnswerQuestion` (:1554) | `(taskId, ref: {q, askedAt?, nth?, labels?}, change: {a, answeredAt, chosen?} \| {dismissedAt})` | `{ok, error?}` | Answer or dismiss one human question on a card. | src/main/index.ts:5616 | hive.ts |
| `hive:answerQuestions` | invoke (R→M) | `hiveAnswerQuestions` (:1558) | `(Array<{taskId, ref, change}>)` | `{ok, applied: string[], error?}` | Batch form. | src/main/index.ts:5622 | hive.ts |
| `hive:deleteTask` | invoke (R→M) | `hiveDeleteTask` (:1561) | `(id)` | `{ok, error?}` | - | src/main/index.ts:5629 | hive.ts |

### Workers (temps) and missions

| Channel | Kind | `window.cth` (preload line) | Arguments | Returns / payload | What it does | Main handler | Served by |
|---|---|---|---|---|---|---|---|
| `workers:list` | invoke (R→M) | `listWorkers` (:1157) | none | `{live: WorkerSnapshot[], preserved: PreservedWorktreeSnapshot[], maxWorkers}` | Live temp workers and preserved worktrees. Main also returns `from` and `cloneOf`, which the preload type omits. | src/main/index.ts:7698 | index.ts:7698 |
| `workers:stop` | invoke (R→M) | `stopWorker` (:1160) | `(workerId)` | `{ok, error?}` | Stop a temp. | src/main/index.ts:7739 | index.ts |
| `workers:history` | invoke (R→M) | `workersHistory` (:1162) | none | `WorkerHistoryEntry[]` | - | src/main/index.ts:5816 | workerHistory.ts |
| `workers:historyUpdated` | event (M→R) | `onWorkersHistoryUpdated` (:1165) | none | - | The worker history changed. | - | index.ts:1613 |
| `missions:list` | invoke (R→M) | `listMissions` (:1564) | none | `ScheduledMission[]` | - | src/main/index.ts:5811 | config.ts |
| `missions:save` | invoke (R→M) | `saveMissions` (:1566) | `(missions)` | `{ok}` | Merge with stored missions (`mergeSavedMissions` keeps `lastFiredAt`), then re-arm. | src/main/index.ts:5812 | automationArming.ts |
| `missions:updated` | event (M→R) | `onMissionsUpdated` (:1571) | none | - | A mission fired or was re-armed. | - | index.ts:2125, :2145, :2728, :6383 |

### Memory, knowledge, skills, history

| Channel | Kind | `window.cth` (preload line) | Arguments | Returns / payload | What it does | Main handler | Served by |
|---|---|---|---|---|---|---|---|
| `hive:memoryStatus` | invoke (R→M) | `memoryStatus` (:1170) | none | `MemoryStatus` | Refresh and report the semantic-memory (MemPalace) state. | src/main/index.ts:5714 | memory.ts |
| `hive:searchMemory` | invoke (R→M) | `searchMemory` (:1201) | `(query, wing?)` | `{ok, output, error?}` | - | src/main/index.ts:5715 | memory.ts |
| `hive:memoryWakeUp` | invoke (R→M) | `memoryWakeUp` (:1203) | `(wing?)` | `{ok, output, error?}` | - | src/main/index.ts:5719 | memory.ts |
| `hive:mineNow` | invoke (R→M) | `mineNow` (:1204) | none | `{ok}` | Trigger a mining pass. | src/main/index.ts:5720 | memory.ts |
| `memory:reflectNow` | invoke (R→M) | `reflectNow` (:1210) | `(id?)` | `Array<{id, moved, what?, reason, oldBytes?, newBytes?}>` | Trim oversized memory.md files now. | src/main/index.ts:5721 | reflect.ts |
| `kg:status` | invoke (R→M) | `kgStatus` (:1213) | none | `KnowledgeStatus` | - | src/main/index.ts:5723 | knowledge.ts |
| `kg:list` | invoke (R→M) | `kgList` (:1214) | none | `KnowledgeDoc[]` | - | src/main/index.ts:5724 | knowledge.ts |
| `kg:search` | invoke (R→M) | `kgSearch` (:1216) | `(query, limit?)` | `KnowledgeHit[]` | - | src/main/index.ts:5725 | knowledge.ts |
| `kg:get` | invoke (R→M) | `kgGet` (:1218) | `(id)` | `{meta, text} \| null` | - | src/main/index.ts:5729 | knowledge.ts |
| `kg:remove` | invoke (R→M) | `kgRemove` (:1219) | `(id)` | `{ok}` | - | src/main/index.ts:5730 | knowledge.ts |
| `kg:addFiles` | invoke (R→M) | `kgAddFiles` (:1221) | none | `{ok:true, results}` or `{ok:false, error}` | Native picker, then ingest. | src/main/index.ts:5981 | knowledge.ts |
| `kg:ingestFiles` | invoke (R→M) | `kgIngestFiles` (:1224) | `{paths, tags?}` | `{results}` (main does not set the top-level `ok` the preload type declares) | Ingest given paths. | src/main/index.ts:5731 | knowledge.ts |
| `skills:local` | invoke (R→M) | `skillsLocal` (:1184) | `(cwd?)` | `LocalSkill[]` | Skills found in the cwd, registered repos and the bundled dir. | src/main/index.ts:5698 | skills.ts |
| `skills:catalog` | invoke (R→M) | `skillsCatalog` (:1188) | `(force?)` | `{skills, fetchedAt, stale, error?}` | Remote catalog cached in `<userData>/skill-catalog.json`. | src/main/index.ts:5703 | skills.ts |
| `skills:install` | invoke (R→M) | `skillsInstall` (:1193) | `(url, name)` | `{ok:true, path}` or `{ok:false, error, unsupported?, code?, detail?}` | - | src/main/index.ts:5705 | skills.ts |
| `skills:uninstall` | invoke (R→M) | `skillsUninstall` (:1196) | `(path)` | `{ok, error?}` | - | src/main/index.ts:5709 | skills.ts |
| `skills:reveal` | invoke (R→M) | `skillsReveal` (:1199) | `(path)` | `{ok, error?}` | Show in file manager; only under `~/.claude/skills`, `~/.config/opencode` or a registered repo. | src/main/index.ts:5969 | index.ts |
| `history:add` | invoke (R→M) | `historyAdd` (:1246) | `{agentId, cwd?, text}` | `{ok, error?}` | Append to the command history (SQLite). | src/main/index.ts:5746 | db.ts (`PersistStore`) |
| `history:list` | invoke (R→M) | `historyList` (:1249) | `(agentId?, limit?)` | `CommandHistoryEntry[]` | - | src/main/index.ts:5754 | db.ts |
| `history:search` | invoke (R→M) | `historySearch` (:1252) | `(query, limit?)` | `CommandHistoryEntry[]` | - | src/main/index.ts:5756 | db.ts |
| `roster:readSync` | sendSync (R→M, blocking) | `rosterReadSync` (:1868) | none | `RosterSnapshot \| null` (sync) | The roster file, read synchronously at renderer module load. | src/main/index.ts:5558 | roster.ts |
| `roster:write` | invoke (R→M) | `rosterWrite` (:1879) | `(snap: RosterSnapshot)` | `{ok, skipped?, error?}` | Mirror the renderer's roster to `<harnessHome>/roster.json`. | src/main/index.ts:5560 | roster.ts |

### Telemetry, limits, control

| Channel | Kind | `window.cth` (preload line) | Arguments | Returns / payload | What it does | Main handler | Served by |
|---|---|---|---|---|---|---|---|
| `telemetry:usage` | invoke (R→M) | `telemetryUsage` (:1472) | `(agentId)` | `AgentUsageSample \| null` | OTel sample, falling back to the engine-file sample (Codex/Antigravity). | src/main/index.ts:5759 | telemetry.ts, codexUsage.ts, agyUsage.ts |
| `telemetry:spans` | invoke (R→M) | `telemetrySpans` (:1475) | `(agentId)` | `ToolSpan[]` | - | src/main/index.ts:5760 | telemetry.ts |
| `telemetry:snapshot` | invoke (R→M) | `telemetrySnapshot` (:1478) | none | `TelemetrySnapshot {usage, spans}` | - | src/main/index.ts:5761 | telemetry.ts |
| `telemetry:usageLimits` | invoke (R→M) | `usageLimits` (:929) | `(opts?)` | `UsageLimitsSnapshot` | Provider plan/rate-limit state. | src/main/index.ts:5762 | usageLimits.ts |
| `telemetry:event` | event (M→R) | `onTelemetryEvent` (:1482) | `TelemetryEvent` (`usage` / `tool_result` / `api_error`) | - | Live OTel events. | - | telemetry.ts:83 |
| `control:breakerState` | event (M→R) | `onBreakerState` (:1490) | `BreakerState {agentId, level, reason, ts}` | - | Circuit-breaker level changed (30 s beat) or was echoed by `control:setBreakerState`. | - | breaker.ts via index.ts:2645, :5766 |
| `control:setBreakerState` | invoke (R→M) | `setBreakerState` (:1495) | `(state)` | `{ok}` | Echoes the payload straight back to the active window as `control:breakerState`. It does not change the breaker. | src/main/index.ts:5765 | index.ts:5765 |
| `control:pause` | invoke (R→M) | `controlPause` (:1500) | `(agentId, on)` | `AgentControlSnapshot \| null` | - | src/main/index.ts:5769 | control.ts |
| `control:autoDelivery` | invoke (R→M) | `controlAutoDelivery` (:1503) | `(agentId, paused)` | `AgentControlSnapshot \| null` | Pause automatic mail delivery; persisted in `config.autoDeliveryPausedAgents`. | src/main/index.ts:5774 | control.ts + config.ts |
| `control:resume` | invoke (R→M) | `controlResume` (:1506) | `(agentId)` | snapshot | - | src/main/index.ts:5783 | control.ts |
| `control:gateTool` | invoke (R→M) | `controlGateTool` (:1509) | `(agentId, tool, on)` | snapshot | Require approval for a tool. | src/main/index.ts:5788 | control.ts |
| `control:steer` | invoke (R→M) | `controlSteer` (:1512) | `(agentId, text)` | snapshot | Queue a steer for injection at the next hook. | src/main/index.ts:5793 | control.ts |
| `control:halt` | invoke (R→M) | `controlHalt` (:1515) | `(agentId)` | snapshot | - | src/main/index.ts:5799 | control.ts |
| `control:unhalt` | invoke (R→M) | `controlUnhalt` (:1519) | `(agentId)` | snapshot | - | src/main/index.ts:5804 | control.ts |
| `control:snapshot` | invoke (R→M) | `controlSnapshot` (:1522) | `(agentId)` | snapshot | - | src/main/index.ts:5809 | control.ts |
| `control:approvalRequest` | event (M→R) | `onApprovalRequest` (:1526) | `{agentId, tool?, reason?}` | - | A gated tool is waiting for approval. | - | core/hookServer.ts:899, hookSink.ts:24 |

### Slack

| Channel | Kind | `window.cth` (preload line) | Arguments | Returns / payload | What it does | Main handler | Served by |
|---|---|---|---|---|---|---|---|
| `slack:start` | invoke (R→M) | `slackStart` (:1623) | none | `{ok, url?, error?}` | Start ingestion in the configured mode (webhook / polling / socket). | src/main/index.ts:6234 | index.ts `startSlackIngestion` + slack*.ts |
| `slack:stop` | invoke (R→M) | `slackStop` (:1626) | none | `{ok}` | Stop and write `slackEnabled:false`. | src/main/index.ts:6250 | index.ts |
| `slack:status` | invoke (R→M) | `slackStatus` (:1630) | none | `SlackStatus` | - | src/main/index.ts:6257 | index.ts `slackStatusNow` |
| `slack:test` | invoke (R→M) | `slackTest` (:1639) | `(draft?: {mode?, botToken?, appToken?, signingSecret?})` | `SlackTestResult` | Test tokens (saved or typed-but-unsaved): auth.test, scopes, channel list, socket open. | src/main/index.ts:6261 | slackPoller.ts, slackSocket.ts |
| `slack:history` | invoke (R→M) | `slackHistory` (:1641) | none | `SlackHistoryEntry[]` | - | src/main/index.ts:6273 | slackHistory.ts |
| `slack:reply` | invoke (R→M) | `slackReply` (:1650) | `{channel, thread_ts, text}` | `{ok, error?}` | Post to a thread. Refused unless `slackEnabled` and `slackProactivePosting`. | src/main/index.ts:6288 | slack.ts `postSlackReply` |
| `slack:replyScriptPath` | invoke (R→M) | `slackReplyScriptPath` (:1654) | none | `string` | Absolute path of the bundled `md-slack-reply.cjs` helper. | src/main/index.ts:6285 | index.ts |
| `slack:setConfig` | invoke (R→M) | `slackSetConfig` (:1658) | `(patch: SlackConfigPatch)` | `{ok}` | Write Slack settings; stops ingestion when the mode changed or it is no longer startable. `triage` is accepted and ignored. | src/main/index.ts:6319 | index.ts `writeSlackConfig` |
| `slack:incomingMessage` | event (M→R) | `onSlackMessage` (:1617) | `{text, channel, ts, thread_ts, responder, autonomyPreamble, agentPreamble, context?, files?}` | - | An inbound Slack message for an agent/orchestrator (not sent when a temp takes it). The renderer routes it. | - | index.ts:3168 |
| `slack:historyUpdated` | event (M→R) | `onSlackHistoryUpdated` (:1644) | none | - | - | - | index.ts:6275 |

### Webhooks and triggers

| Channel | Kind | `window.cth` (preload line) | Arguments | Returns / payload | What it does | Main handler | Served by |
|---|---|---|---|---|---|---|---|
| `webhook:start` | invoke (R→M) | `webhookStart` (:1664) | none | `{ok, url?, error?}` | Legacy single-webhook start (same server). | src/main/index.ts:6613 | webhook.ts |
| `webhook:stop` | invoke (R→M) | `webhookStop` (:1667) | none | `{ok}` | - | src/main/index.ts:6614 | webhook.ts |
| `webhook:status` | invoke (R→M) | `webhookStatus` (:1670) | none | `{running, url?, port?, movedFrom?}` | - | src/main/index.ts:6616 | index.ts |
| `webhook:generateSecret` | invoke (R→M) | `webhookGenerateSecret` (:1673) | none | `{ok, secret}` | Mint a secret, store it as `webhookSecret` and in the `legacy` trigger row. | src/main/index.ts:6619 | index.ts |
| `webhook:setConfig` | invoke (R→M) | `webhookSetConfig` (:1678) | `{secret?, port?, enabled?}` | `{ok}` | Legacy settings; mirrored into the `legacy` trigger row. | src/main/index.ts:6625 | index.ts |
| `webhooks:list` | invoke (R→M) | `listWebhooks` (:1699) | none | `WebhookTrigger[]` | - | src/main/index.ts:6467 | config.ts |
| `webhooks:save` | invoke (R→M) | `saveWebhooks` (:1704) | `(list)` | `WebhookTrigger[]` (sanitised, ids de-duplicated) | Replace the list, then reconcile the server. | src/main/index.ts:6471 | shared/webhookTrigger.ts + index.ts |
| `webhooks:delete` | invoke (R→M) | `deleteWebhook` (:1707) | `(id)` | `WebhookTrigger[]` | - | src/main/index.ts:6490 | index.ts |
| `webhooks:generateSecret` | invoke (R→M) | `generateWebhookSecret` (:1710) | none | `string` (64 hex) | Mint without saving. | src/main/index.ts:6501 | index.ts |
| `webhooks:status` | invoke (R→M) | `webhooksStatus` (:1724) | none | `{running, starting?, error?, url?, port?, movedFrom?, endpoints: {id,url}[]}` | - | src/main/index.ts:6529 | index.ts |
| `webhooks:retry` | invoke (R→M) | `webhooksRetry` (:1726) | none | `{ok, url?, error?}` | Restart the server/tunnel. | src/main/index.ts:6540 | webhook.ts |
| `webhooks:changed` | event (M→R) | `onWebhooksChanged` (:1714) | none | - | Tunnel URL changed, or an agent-filed connection request changed the list. | - | index.ts:3935, :6383 |
| `telegram:setWebhook` | invoke (R→M) | `telegramSetWebhook` (:1720) | `{id, botToken}` | `{ok, error?: 'bad-token'\|'no-endpoint'\|'no-public-url'\|...}` | Call Telegram `setWebhook` for a telegram-source trigger. The bot token is used once and never stored. | src/main/index.ts:6506 | index.ts:6506 |
| `triggerHistory:list` | invoke (R→M) | `listTriggerHistory` (:1731) | none | `TriggerHistoryEntry[]` | - | src/main/index.ts:6548 | triggerHistory.ts |
| `triggerHistory:decide` | invoke (R→M) | `decideTriggerHistory` (:1737) | `{id, decision: 'approved'\|'rejected'}` | `TriggerHistoryEntry \| null` | Approve or reject a held inbound call; approve dispatches the work. | src/main/index.ts:6567 | index.ts:6567 |
| `triggerHistory:clear` | invoke (R→M) | `clearTriggerHistory` (:1740) | `(source?: 'webhook'\|'org')` | `{ok}` (preload types it void) | - | src/main/index.ts:6549 | triggerHistory.ts |
| `triggerHistory:updated` | event (M→R) | `onTriggerHistoryUpdated` (:1745) | none | - | - | - | index.ts:3599 |

### Integrations and secrets

| Channel | Kind | `window.cth` (preload line) | Arguments | Returns / payload | What it does | Main handler | Served by |
|---|---|---|---|---|---|---|---|
| `integrations:list` | invoke (R→M) | `integrationsList` (:1762) | none | `IntegrationRecordView[]` (no `secretRef`; `hasSecret` instead) | - | src/main/index.ts:5099 | integrations.ts |
| `integrations:templates` | invoke (R→M) | `integrationsTemplates` (:1764) | none | `IntegrationTemplate[]` | Static list. | src/main/index.ts:5102 | shared/integrations.ts |
| `integrations:upsert` | invoke (R→M) | `integrationsUpsert` (:1766) | `(record)` | `{ok:true, record}` or `{ok:false, error}` | - | src/main/index.ts:5109 | integrationIpc.ts |
| `integrations:setSecret` | invoke (R→M) | `integrationsSetSecret` (:1779) | `{id, secret, baseUrl}` | `{ok, error?, held?}` | Store a secret bound to the base URL it was shown with. | src/main/index.ts:5110 | integrationIpc.ts |
| `integrations:save` | invoke (R→M) | `integrationsSave` (:1782) | `{record, secret?}` | `{ok, error?}` | Upsert then set the secret in one call. | src/main/index.ts:5112 | index.ts:5112 |
| `integrations:remove` | invoke (R→M) | `integrationsRemove` (:1784) | `{id}` | `{ok}` | - | src/main/index.ts:5124 | integrationIpc.ts |
| `integrations:test` | invoke (R→M) | `integrationsTest` (:1786) | `{id, path?}` or `{draft, secret}` | `{ok, status?, error?}` | Make one authenticated request to the integration (15 s timeout, redirects not followed). | src/main/index.ts:5203 | index.ts:5203 |
| `integrations:activity` | invoke (R→M) | `integrationsActivity` (:1789) | `(key)` | `IntegrationActivityItem[]` | Recent broker/webhook activity parsed from `log.jsonl`. | src/main/index.ts:5257 | integrationActivity.ts |
| `integrations:keyCheck` | invoke (R→M) | `integrationsKeyCheck` (:1775) | none | `{integrations, keys, lost, unchecked, uncheckedNames, notInUse}` | Secrets carried over from an older version that need the person's confirmation. | src/main/index.ts:5194 | keyCheck.ts |
| `integrations:keyCheckAnswer` | invoke (R→M) | `integrationsKeyCheckAnswer` (:1777) | `{answers: {ref, shown, keep}[], lost?, unchecked?}` | `{ok, error?}` | - | src/main/index.ts:5195 | keyCheck.ts |
| `providerKey:set` | invoke (R→M) | `providerKeySet` (:1794) | `{backend: 'anthropic'\|'openai'\|'google'\|'openrouter'\|'groq', key}` | `{ok, error?}` | Store a provider API key under ref `apikey:<backend>`. | src/main/index.ts:5151 | integrations.ts |
| `providerKey:has` | invoke (R→M) | `providerKeyHas` (:1796) | `(backend)` | `boolean` | - | src/main/index.ts:5157 | integrations.ts |
| `providerKey:clear` | invoke (R→M) | `providerKeyClear` (:1798) | `(backend)` | `{ok, error?}` | - | src/main/index.ts:5159 | integrations.ts |
| `customSecret:list` | invoke (R→M) | `customSecretList` (:1756) | none | `string[]` (names only) | - | src/main/index.ts:5164 | integrations.ts |
| `customSecret:set` | invoke (R→M) | `customSecretSet` (:1758) | `{name, value}` | `{ok, error?}` | Name must be capitals/digits/underscores and not reserved. | src/main/index.ts:5167 | integrations.ts |
| `customSecret:remove` | invoke (R→M) | `customSecretRemove` (:1760) | `(name)` | `{ok, error?}` | - | src/main/index.ts:5196 | integrations.ts |

### Hire (agent import)

| Channel | Kind | `window.cth` (preload line) | Arguments | Returns / payload | What it does | Main handler | Served by |
|---|---|---|---|---|---|---|---|
| `hire:drainPending` | invoke (R→M) | `drainPendingHires` (:1381) | none | `HireManifest[]` | Take manifests that arrived by deep link before the renderer was ready; also marks the renderer ready. | src/main/index.ts:4137 | index.ts:4137 |
| `hire:openFile` | invoke (R→M) | `importHireFiles` (:1389) | none | `{ok, manifests, errors, error?}` | Native picker for hire manifest JSON files. | src/main/index.ts:4145 | hire.ts |
| `hire:import` | event (M→R) | `onHireImport` (:1369) | `HireManifest` | - | A `munderdifflin://` deep link resolved to a manifest. | - | index.ts:4053 |
| `hire:error` | event (M→R) | `onHireError` (:1375) | `{error}` | - | A deep link was rejected. | - | index.ts:4070 |

### Realtime voice assistant

| Channel | Kind | `window.cth` (preload line) | Arguments | Returns / payload | What it does | Main handler | Served by |
|---|---|---|---|---|---|---|---|
| `realtime:hasKey` | invoke (R→M) | `realtimeHasOpenAiKey` (:1803) | none | `boolean` | Is an OpenAI key stored? | src/main/realtime.ts:117 | realtime.ts |
| `realtime:mintToken` | invoke (R→M) | `realtimeMintToken` (:1809) | `{model?}` | `{ok:true, token, expiresAt, sessionConfig:{model}}` or `{ok:false, error, code?}` | Mint an ephemeral OpenAI Realtime token; the real key never reaches the renderer. | src/main/realtime.ts:119 | realtime.ts |
| `realtime:action` | invoke (R→M) | `realtimeAction` (:1816) | `{verb, ...args}` | `{ok, spoken, needsConfirm?}` | Run a voice action; destructive ones are staged. | src/main/realtimeActionIpc.ts:19 | realtimeActions.ts |
| `realtime:action:confirm` | invoke (R→M) | `realtimeActionConfirm` (:1820) | `{phrase}` | same | Commit the staged action. | src/main/realtimeActionIpc.ts:20 | realtimeActions.ts |
| `realtime:action:cancel` | invoke (R→M) | `realtimeActionCancel` (:1822) | none | same | Drop the staged action. | src/main/realtimeActionIpc.ts:21 | realtimeActions.ts |
| `realtime:setSessionLive` | invoke (R→M) | `realtimeSetSessionLive` (:1834) | `(live)` | `{ok}` | Tell the completion and floor watchers whether a voice session is connected. | src/main/index.ts:6817 | realtimeCompletionWatcher.ts, realtimeFloorWatcher.ts |
| `realtime:drainCompletions` | invoke (R→M) | `realtimeDrainCompletions` (:1838) | none | completion events | Completions queued while no session was live. | src/main/index.ts:6834 | realtimeCompletionWatcher.ts |
| `realtime:waitFor` | invoke (R→M) | `realtimeWaitFor` (:1844) | `(taskId, timeoutMs=120 000)` | `{summary, targetAgentId, taskId?}` or `{timedOut:true, taskId}` | Block until a dispatched task completes. | src/main/index.ts:6835 | realtimeCompletionWatcher.ts |
| `realtime:completion` | event (M→R) | `onRealtimeCompletion` (:1829) | `{correlationId, kind, targetAgentId, taskId?, summary, completedAt, objective?}` | - | A tracked dispatch finished. | - | index.ts:6805 |
| `realtime:floorDelta` | event (M→R) | `onRealtimeFloorDelta` (:1849) | `{text}` | - | A digest of floor changes for the live voice session. | - | realtimeFloorWatcher.ts via index.ts:6814 |
| `realtime:enqueue` | event (M→R) | `onRealtimeEnqueue` (:1856) | `{agentId, text}` | - | A voice action wants text queued to an agent's terminal. | - | index.ts:6793 |

### Updates

| Channel | Kind | `window.cth` (preload line) | Arguments | Returns / payload | What it does | Main handler | Served by |
|---|---|---|---|---|---|---|---|
| `update:current` | invoke (R→M) | `updateCurrent` (:1892) | none | `UpdateStatus` | Last known status (for a freshly loaded window). | src/main/updater.ts:270 | updater.ts |
| `update:checkNow` | invoke (R→M) | `updateCheckNow` (:1896) | none | `{ok, error?}` | Check GitHub releases. Refuses in dev builds. | src/main/updater.ts:265 | updater.ts |
| `update:openRelease` | invoke (R→M) | `updateOpenRelease` (:1899) | `(url?)` | `{ok}` | Open the release page (URL allow-listed by `mayOpen`). | src/main/updater.ts:355 | updater.ts |
| `update:simulate` | invoke (R→M) | `updateSimulate` (:1919) | `({version?, notes?, drop?})` | `{ok, error?}` | Dev only: fake an update notice. | src/main/updater.ts:282 | updater.ts |
| `update:status` | event (M→R) | `onUpdateStatus` (:1887) | `UpdateStatus` | - | Update state changed. | - | updater.ts:59 |

## 3. Mismatches between preload and main

Checked by script (every literal channel in preload against every literal `ipcMain` registration in `src/main` and `src/core`), then by `grep` over all of `src` for the three orphans.

### 3.1 Preload methods with no handler (calls reject with "No handler registered")

| `window.cth` method | Channel | Callers | Note |
|---|---|---|---|
| `setAgentTokenCap` (`src/preload/index.ts:917`) | `config:setAgentTokenCap` | `src/renderer/src/components/AddAgentModal.tsx:559`, `CommandCenterPanel.tsx:656` | `setAgentTokenCap()` exists at `src/main/config.ts:1088` and the breaker reads `config.agentTokenCaps` (`src/main/index.ts:793`), but nothing registers the channel. Per-agent token caps set in the UI are not saved. |
| `textSearch` (`:1576`) | `hive:textSearch` | `CommandCenterPanel.tsx:1193`, `src/renderer/src/realtime/tools.ts:379` | No implementation found anywhere in `src/main` or `src/core`. |
| `voiceTerminal` (`:785`) | `voice:terminal` | `src/renderer/src/realtime/tools.ts:590` | No implementation found. |

Whether the callers catch the rejection was not checked (renderer is out of scope): unverified.

### 3.2 Handlers with no preload method

None. Every registered channel has a preload method.

### 3.3 Events with a listener but no sender

- `hive:enqueueToAgent` (`onHiveEnqueue`, `src/preload/index.ts:1329`): no `send` of this channel exists in main. The only other mention is a comment at `src/renderer/src/hooks/useHive.ts:1446`. The live equivalent is `realtime:enqueue`.

### 3.4 Handlers that exist only in some processes

- `update:current`, `update:checkNow`, `update:openRelease`, `update:simulate` are registered inside `initUpdateNotice` (`src/main/updater.ts:261`), which a floor process never calls (`src/main/index.ts:8289`: `if (!isFloorProcess()) initUpdateNotice(...)`). In a floor process these four invokes reject. How the renderer copes was not checked: unverified.

### 3.5 Type disagreements (preload type vs what main returns or accepts)

| Channel | Preload says | Main does |
|---|---|---|
| `kg:ingestFiles` | `KnowledgeIngestResult` with required `ok` | returns `{results}` only (`src/main/index.ts:5743`) |
| `triggerHistory:clear` | `Promise<void>` | returns `{ok:true}` (`:6554`) |
| `workers:list` | `WorkerSnapshot` without `from`, `cloneOf` | includes both (`:7720`) |
| `pty:submit` | `source` excludes `'nudge'` | main's allow-list includes `'nudge'` (`:4950`); only main itself uses it |
| `slack:incomingMessage` | callback type has `responder?`; the inner listener type omits it (`src/preload/index.ts:1615-1616`) | always sends `responder` (`src/main/index.ts:3162`) |
| `floor:open` | request type `{harnessHome}` | also reads `dataDir` (`src/main/floorGate.ts:142`) |
| `analytics:messageSent` | `'terminal' \| 'composer'` to `void` | returns `{ok}`; main itself also records `'hive'` and `'steer'` surfaces (`:5591`, `:5796`) |
| `pty:spawn` | `SpawnPtyOptions` | handler is typed `AgentSpawnOptions`, a superset with main-only fields (`installNow`, `guidedSetup`, `loginScript`, `manualSetup`, `noAutoInstall`, `mcpAs`, `ownWorktreeOnly`). They are not stripped from renderer input, so a renderer can set them. |
| `hive:tasks`, `hive:tasksArchive`, `hive:log` | `unknown` | structured data; the renderer casts |
| `control:setBreakerState` | reads like a setter | only echoes the payload back as an event (`:5765`) |

Duplicate declarations: `HarnessConfig`, `ScheduledMission`, `HiveMessage`, `HiveTask`, `HiveRegistry`, `WorkerSnapshot`, `TelemetrySnapshot` and others are re-declared by hand in preload (`src/preload/index.ts:54-655`) next to the originals in `src/main/config.ts`, `src/main/hive.ts`, `src/main/index.ts:7670`. The preload `HarnessConfig` (`:292-413`) is a subset: it lacks, for example, `multiWindow`, `agentIdleMinutes`, `contextTrigger`, `webhookTriggers`, `reflect*`, `defaultWorkerTokenCap`, `workerIdleTimeoutMinutes`, all of which main reads.

## 4. Legacy and overlapping channels

- Two webhook surfaces: `webhook:*` (single endpoint, 0.4-era) and `webhooks:*` (list). The old one is kept alive by mirroring its secret/enabled flag into a trigger row with id `legacy` (`upsertLegacyWebhookTrigger`, `src/main/index.ts:6647`).
- Three ways to save an integration: `integrations:upsert`, `integrations:setSecret`, and `integrations:save` which calls both.
- Two config write paths for the same data: `config:update` with a patch, and dedicated setters (`config:setAgentMcp`, `app:setNotifications`, `slack:setConfig`, `webhook:setConfig`, `triggers:setContext`, `missions:save`, `webhooks:save`, `control:autoDelivery`). `config:update` accepts any key, so the dedicated setters' validation can be bypassed.
- Pull plus push for the same state, to survive a renderer reload: `pty:cliMissingState`/`pty:cli-missing:${id}`, `pty:cliSetupState`/`pty:cli-setup:${id}`, `codex:heldFolders`/`pty:codex-folders:${id}`, `hive:endedAgents`/`hive:agentExited`, `hive:takeDegraded`/`hive:degraded`, `update:current`/`update:status`, `window:getVisibility`/`window:visibility`, `hire:drainPending`/`hire:import`, `realtime:drainCompletions`/`realtime:completion`. Each pair was added after an event was missed in practice.
- Channel namespaces do not match ownership: `hive:` holds memory (`hive:searchMemory`, `hive:mineNow`), transcript reads (`hive:agentUsage`, `hive:history`), demand wake (`hive:wake`) and context-clear machinery; `app:` holds clipboard, notifications config and reset; `pty:` holds CLI installation and login.

## 5. Problems and rebuild notes

1. **No single source of truth for the contract.** Channel names are string literals written twice; payload types are written two or three times by hand. The three dead methods in 3.1 and the type drift in 3.5 are the direct result. Rebuild: define each channel once (name, request schema, response schema) in a shared module, generate the preload object and the main registration from it, and validate at the boundary (for example with zod). A missing handler should then fail the build.
2. **Main trusts the types.** Handlers cast `unknown` to rich types (`hive:send`, `roster:write`, `config:update`, `hive:answerQuestion`). `pty:spawn` lets the renderer pass main-only options. Rebuild: parse every payload; give the renderer-facing spawn request its own narrow type.
3. **`config:update` is a write-anything door.** It can set secrets (`slackBotToken`), `harnessHome`, `autoMode`, `codexLayerOptIns` and every other key, which undoes the care taken in the narrow setters and in the Codex folder approval flow. Rebuild: per-setting commands, no generic patch from the renderer.
4. **Renderer-supplied `root`/`cwd` on `fs:*` and `git:*`.** The handlers confine `rel` to `root` (`safeResolve`), but `root` itself is any path the renderer names; `fs:statAbs` and `fs:revealPath` take absolute paths. With the navigation guard and CSP this is an accepted risk today, but an XSS in the renderer (it renders agent-written text and terminal output) would have whole-disk read/write. Rebuild: main keeps a set of allowed roots (registered repos, hive, worktrees) and the renderer passes a root id.
5. **Events are addressed to "whichever window was focused last".** `liveWebContents()` picks one window, so with more than one window in a process an event can land in the wrong one, and with none it is dropped. The pull-twin channels in section 4 are patches for that. Rebuild: main holds the state, the renderer subscribes and gets a snapshot on subscribe, and delivery is explicit (broadcast, or owner window).
6. **Inconsistent result shapes** (six conventions, see section 1) force per-call handling in the renderer. Rebuild: one `Result<T, E>` shape and typed error codes.
7. **Synchronous IPC at startup.** `roster:readSync` and `config:homeSync` block the renderer on the main thread during first paint; main may be doing its own synchronous disk work at that moment. Rebuild: pass initial state through `additionalArguments`/a preload-time handshake, or render a loading state.
8. **Chatty polling over IPC.** Several renderer loops poll `hive:tasksSince`, `hive:inbox`, `pty:list`, `telemetry:snapshot`, `workers:list` rather than subscribing (inferred from the channel design and the `backgroundThrottling:false` comment at `src/main/index.ts:4248`; the renderer loops themselves were not read: unverified). Rebuild: push deltas.
9. **Per-PTY channel names.** `pty:data:${id}` creates one channel per terminal and needs seven templates. A single `pty:event` channel with `{id, kind, ...}` and a preload-side dispatcher is simpler to type and to audit. For terminal output specifically, consider a `MessagePort` per terminal to keep bulk data off the main IPC channel.
10. **Business logic lives in the renderer by design of the contract.** `slack:incomingMessage`, `trigger:context`, `hive:terminalHandoff`, `hive:codexSizeClear` and `realtime:enqueue` all ask the renderer to decide routing and then call `pty:submit` back. The app therefore cannot deliver mail, compact, or answer Slack with no window open or with a crashed renderer. Rebuild: main owns queues and delivery; the renderer only displays them.
11. **Platform gaps hidden behind a generic name.** `terminal:openAtFolder` runs `open -a Terminal` and so fails on Windows and Linux (`src/main/index.ts:5089`).
12. **Destructive calls have no main-side confirmation.** `app:resetAll`, `graphics:restart`, `config:changeHome`, `app:confirmClose` act immediately; the confirmation is only in the renderer.
