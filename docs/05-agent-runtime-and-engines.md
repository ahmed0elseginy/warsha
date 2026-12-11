# 05. Agent runtime and engines

How one agent process is launched, driven and observed, for each supported CLI ("engine"). Written from the code at the current checkout; every claim carries a `file:line` reference. Paths are relative to the repo root. `<hive>` is the hive root (`<harnessHome>/hive`), `<agentDir>` is `<hive>/agents/<agentId>`.

Terms used in the code and kept here:

- **provider / engine**: the CLI an agent runs. Type `AgentProvider` = `'claude' | 'codex' | 'grok' | 'kimi' | 'gemini' | 'antigravity' | 'qwen' | 'opencode' | 'crush' | 'pi' | 'copilot' | 'cursor' | 'custom'` (`src/shared/agentProvider.ts:24-37`).
- **god**: the orchestrator agent. **worker / temp**: other agents.
- **hiveAware**: Claude only. Means "takes `--append-system-prompt` and `--settings`", not "takes part in the hive" (`agentProvider.ts:82-88`).
- **bridge**: how a non-Claude engine's lifecycle events reach the app. Either `{kind:'hooks', shim}` or `{kind:'proxy', api, baseUrlEnv, inboxDelivery}` (`agentProvider.ts:53-60`, `bridgeOf` at `:718-723`).
- **pty id** vs **agent id**: the PTY manager keys sessions by a renderer-supplied pty id; hooks arrive under the hive agent id. Main keeps `ptyToAgent: Map<ptyId, agentId>` (`src/core/spawnAgent.ts:100,690`).

Parts of this document were assembled from three reading passes over separate file clusters (sections 9 to 11). Their internal sub-numbering (A.1, F.4 and so on) is kept so cross references inside them still work.

## 1. File map

| Concern | Files |
|---|---|
| PTY process manager | `src/main/pty.ts`, `src/main/procKill.ts`, `src/main/ptyEnv.ts`, `src/main/shellEnv.ts` |
| Spawn pipeline | `src/core/spawnAgent.ts` (`spawnAgentCore`), `src/main/hive.ts` `ensureAgent` (`:1547-1922`) and the `install*` functions |
| Engine table | `src/shared/agentProvider.ts` (`AGENT_PROVIDER_PRESETS`) |
| Hook listener | `src/core/hookServer.ts`, `src/core/hookSockPlace.ts`, `src/main/hookTransport.ts`, `src/main/hookProof.ts`, `src/main/hookSink.ts`, shim sources as template strings in `src/main/hive.ts:4945-5595` |
| Typing into a TUI | `src/main/ptySubmit.ts` (`PtySubmitter`), `src/shared/providerAutomation.ts` (`typeAndSubmit`, encodings, screen readers), `src/shared/codexScreen.ts`, `src/main/submitMessageFile.ts` |
| Renderer side of typing | `src/renderer/src/hooks/useHive.ts` (queue drain, hook event to status), `src/renderer/src/components/terminalAutomation.ts`, `terminalPool.ts` (outside this scope, referenced only) |
| Install, Node, sign-in | `src/main/cliInstall.ts`, `nodeInstall.ts`, `nodeLauncher.ts`, `cliLoginWatcher.ts`, `cliReadiness.ts`, `src/shared/cliLogin.ts`, `cliSetup.ts`, `cliMissing.ts` |
| Codex specifics | `src/main/codex*.ts`, `src/core/codexHome.ts`, `src/shared/codex*.ts` |
| Models, MCP, tools | `src/main/modelCatalog.ts`, `src/core/engineModels.ts`, `src/shared/modelCatalog.json`, `modelCatalogPayload.ts`, `ossModels.ts`, `liveModel.ts`, `agentMcp.ts`, `mcpCatalog.ts`, `toolCatalog.ts` |

Important structural fact for a rebuild: the per-engine launch logic is not in the files named after engines. It is split between the preset table (`agentProvider.ts`), `spawnAgentCore` (`spawnAgent.ts`), and above all `HiveManager.ensureAgent` plus seven `install*` methods inside the 5,595-line `src/main/hive.ts`, which also holds the source text of every hook shim as string constants.

## 2. Existing documents checked against the code

### 2.1 `SPEC.md`: stale in full for this subsystem

`SPEC.md` is the original pre-build design and no longer describes the runtime. Specific mismatches:

| SPEC.md says | Code does |
|---|---|
| Terminal plane is tmux: `pipe-pane` to a log, `send-keys` for input, user registers an existing pane (`SPEC.md:51-55`, `:76-85`) | Each agent is a child process under `node-pty` spawned by the app (`src/main/pty.ts:895`). No tmux anywhere. "Spawn from app (later)" (`SPEC.md:87-89`) is the only path. |
| "No node-pty needed since we attach" (`SPEC.md:195`) | node-pty is the core dependency. |
| Hook socket at `~/.cth/events.sock` (`SPEC.md:68`) | `<hive>/hooks.sock`, or a hashed folder under the temp dir when that path is over 100 bytes, or a named pipe on Windows (`src/main/hive.ts:868-878`, `src/core/hookSockPlace.ts:47-54`). Claude Code 2.1.63+ also posts hooks over loopback HTTP (`src/main/hookTransport.ts`). |
| Hooks are merged into `<cwd>/.claude/settings.local.json` (`SPEC.md:81`) | Nothing is written into the project. Claude gets a per-agent file `<agentDir>/settings.json` passed with `--settings` (`hive.ts:1913-1916`). |
| Claude Code only | Thirteen providers. |
| Interrupt = `send-keys Escape`, queue = wait for `Stop` (`SPEC.md:176-179`) | A proof-based submitter with holds, retries and withdrawal (section 7). |
| tmux required, app refuses to start without it (`SPEC.md:200`) | No such check. |

The shim name `cth-hook` and the avatar state idea survive. Treat the rest of SPEC.md as history.

### 2.2 `docs/message-queue.md`: the policy holds, the mechanism moved

Still true: one queue per agent in the renderer store; the drain is the single automatic writer; the user's draft and an open picker block delivery; automation never erases a draft and never closes a menu; drain cadence is a 200 ms debounce plus a 3 s tick (`src/renderer/src/hooks/useHive.ts:1399,1402`); 4.5 s cooldown between deliveries to one agent (`FLUSH_COOLDOWN_MS = 4500`, `useHive.ts:1067`); 30-minute picker expiry (`STALE_PICKER_MS = 1_800_000`, `terminalAutomation.ts:51`); 1 s echo grace (`ECHO_GRACE_MS = 1000`, `terminalPool.ts:667`).

Stale or incomplete:

1. "One place types automatic messages ... the drain loop" (`docs/message-queue.md:21-23`). Since 0.5.5 the renderer does not write the bytes. It calls `pty:submit`, and the main process `PtySubmitter` types, on one serial chain per terminal (`src/main/ptySubmit.ts:1-17`, `src/main/index.ts:4951`). The main-process inbox nudge uses the same submitter with `source: 'nudge'`. So there are two callers (renderer drain, main nudge) and one typist.
2. "The single exception is the god agent's boot sequence, `useHive.ts:284`, which writes ... directly" (`:25-28`). The boot now also goes through `submitToPty` with `source: 'remote-control'` and `'god-boot'` (`useHive.ts:619-626`). The line number is wrong.
3. "Delivery is acknowledged only after both PTY writes ... have succeeded" (`:64-65`). Acknowledgement is now an outcome with proof: `submitted | unconfirmed | stuck | held | gone` (`src/shared/providerAutomation.ts:434`). A successful write proves nothing; see section 7.
4. The doc lists five drain conditions. The submitter adds at least nine more holds it does not mention: readiness per process, compaction running, an open turn read from the session file, Codex launch turn, input box visible, an earlier unproved send still in the box, a prompt that asks the person, operator input hold, and Codex screen verdict (section 7.3).
5. `STALE_INPUT_MS` is named in the doc (`:83`) but no constant of that name exists in `terminalAutomation.ts` or `terminalPool.ts` (grep finds only `STALE_PICKER_MS`). Draft expiry may be implemented under another name; unverified.
6. The doc says the harness "cannot see the Claude queue and never reasons about it" (`:15-16`). The submitter now does reason about it: "Send now" mid-turn is typed on purpose so Claude's own queue holds it (`ptySubmit.ts:301-306`), and an open turn holds a normal queued send.

### 2.3 `tools/AGENT-ENV.md`

Describes `cwdValid` on the registry entry and the `cwd_invalid` log line. Both match `ensureAgent` (`hive.ts:1635-1660`). See section 9.K for the detailed check.

## 3. The PTY manager (`src/main/pty.ts`)

One class, `PtyManager`, owns every child process. It has no knowledge of engines except through the command it is handed.

### 3.1 Session record

```ts
interface PtySession {
  id: string; proc: pty.IPty; cwd: string; command: string;   // command = resolved absolute path
  owner: PtyOwner | null;      // the window that receives pty:data:<id> / pty:exit:<id>
  lastOutputAt: number; startedAt: number;
  tail: string;                // last TAIL_MAX (8192) chars of raw output
  hasOutput: boolean;          // at least one chunk seen
  pending: string; flushTimer: NodeJS.Timeout | null;   // output coalescing
}
```
(`pty.ts:62-98`). `SpawnOptions = { id, cwd, command, args?, cols?, rows?, env?, shellScript? }` (`:100-116`). `shellScript` runs a visible shell script in place of the command; used for installers and login.

### 3.2 Spawn (`PtyManager.spawn`, `pty.ts:782-993`)

1. Refuse a duplicate id (`pty already exists for id <id>`).
2. Tilde-expand cwd and refuse if it does not exist.
3. Resolve the command (3.6).
4. Build `PATH`: on Windows `process.env.PATH`; elsewhere the cached login-shell PATH from `userShellPath()`. Then append `<HIVE_ROOT>/bin/runtime` if it exists (`withHiveRuntimeFallback`, `:25-32`). Appended, never prepended, so the user's own `node` wins and the bundled one is only a fallback.
5. Choose the executable and argv form:
   - `shellScript` set: POSIX `($SHELL || /bin/sh) -lc <script>`; Windows `(%ComSpec% || cmd.exe)` with the single string `/d /s /c "<script>"`. The script must contain no double quote (`:823-840`).
   - Windows and the resolved path is not `.exe`/`.com`: try to decode it as an npm shim and spawn the real interpreter with an argv array (3.7). If that fails, fall back to `cmd.exe` with one pre-quoted string from `buildCmdCommandLine` and log a warning that says whether a multi-line argument is about to be truncated (`:858-893`).
   - Otherwise spawn the resolved path with the argv array.
6. Grid: the size the renderer last asked for under this id, else the caller's, else 100 x 30 (`gridFor`, `:1008-1012`).
7. `pty.spawn(file, args, { name: 'xterm-256color', cols, rows, cwd, env: buildPtyEnv(process.env, userPath, opts.env) })` (`:895-904`).
8. Record the session, add the pid to the stale-agent ledger (best effort), wire `onData` and `onExit`, start the reaper.

Both callbacks begin with an identity guard: `if (this.sessions.get(opts.id) !== session) return;` (`:936`, `:951`). A restart reuses the same id, and the old process's last bytes and exit event can arrive after the new session exists. Without the guard the old process corrupts the new screen and its exit deletes the new session.

Returns `{ ok, error? }`. It never throws.

### 3.3 Output streaming and buffering

- Every chunk updates `hasOutput`, `lastOutputAt`, and `tail = (tail + data).slice(-8192)` immediately (`:937-941`).
- IPC is coalesced: chunks append to `session.pending`; a flush is sent as one `pty:data:<id>` message after `OUTPUT_FLUSH_MS = 16` ms, or at once when `pending.length >= OUTPUT_FLUSH_BYTES = 65536` (`:42-45`, `:574-591`). Reason given: one IPC message per node-pty read starved the renderer with several busy agents.
- A data hook (`setDataHook`) sees every raw chunk before coalescing; it feeds the login watcher (`src/main/index.ts:309`).
- Output routes only to the owning window (`safeSend`, `:603-609`), falling back to the primary window when the session has no owner. Sends to a destroyed `webContents` are swallowed.
- `sendToOwner(id, channel, payload)` flushes held output first, so a `terminal:probe` question reads a screen that already has every byte printed before it (`:1124-1133`).

### 3.4 Scrollback and restore

The main process keeps no scrollback. It holds only the 8 KB `tail`, used for: crash diagnostics passed to the exit handler, the voice tool's fallback read, and a sleep snapshot written to `<agentDir>/sleep-screen.ansi` when an agent is put to sleep (`src/main/index.ts:4606`), read back capped at the last 256,000 characters (`index.ts:4858`). All real scrollback lives in the renderer's xterm instances and is lost on reload. Conversation continuity after a restart comes from the engine's own session resume (section 4.4), not from terminal replay.

Because a restored or re-attached pane may be blank, `redraw(id)` forces a repaint (`pty.ts:1055-1079`): resize to `rows - 1` (or `rows + 1` when rows is 1), wait `REDRAW_STEP_MS = 80`, resize back. A same-size resize sends no SIGWINCH, and two resizes without a pause are read by Node TUIs as no change. If the grid was changed by someone else during the 80 ms it is left alone. This is a workaround for the missing scrollback and for attach-before-subscribe races.

### 3.5 Write, resize, kill, list

- `write(id, data)`: `proc.write(data)`, returns `{ok:false, error:'no pty: <id>'}` when absent (`:995-1004`). No queueing, no flow control.
- `resize(id, cols, rows)`: both must be integers >= 2 (`validCell`, `:358-360`); the request is stored in `wanted` even when no process exists yet and answered `{ok:true, pending:true}`; a later spawn under that id starts at that grid (`:1024-1037`). Workaround for panes measured before their process exists.
- `kill(id)`: `proc.kill()`, `ensureKilled(pid)` (process-tree sweep after `KILL_GRACE_MS = 4000`, `src/main/procKill.ts:23,96`), `forceClosePty`, flush output, remove from ledger and map (`:1081-1098`). The exit handler is not called from here; the IPC handler calls the shared teardown itself (`index.ts:4885-4903`).
- `killByOwner(wc)`: same for every session of a closing window, dropping buffered output (`:493-508`).
- `killAll()`: clears the exit handler first so quitting does not archive every agent, then kills. On Windows it runs `hardKillTree(pid)` synchronously before `proc.kill()` because the deferred sweep never runs once the process is exiting (`:1168-1193`).
- `list()` / `info(id)`: pid, cols, rows, `hasOutput`, `lastOutputAt`, `startedAt`, command (`:1102-1120`). `idleFor(id)` = ms since last output.

### 3.6 Command resolution (`resolveCommand`, `pty.ts:662-723`)

- A command containing `/` or `\` is used as is; `found` = it exists.
- Otherwise it must pass `isSafeCommandName` or it is treated as missing.
- Windows: `spawnSync('where', [command], {timeout: 3000})` without a shell, take the first hit whose extension is in `PATHEXT` (default `.COM;.EXE;.BAT;.CMD`) and exists, skipping extensionless shims; then `windowsFallbackCandidates(command)`.
- POSIX: `findCommandOnPath(command, userShellPath())` (a directory walk, no shell), then `commonBinDirs($HOME)`.
- Positive results are cached per `shellPathGeneration()` and re-checked with `existsSync`; negatives are never cached so a just-installed CLI is seen (`:654-673`). `forgetLookups()` clears both the shell PATH and this cache.

The same resolution backs `isCommandAvailable`, `commandPath` and `childEnv`, so detection and spawn cannot disagree.

### 3.7 Windows: npm shim decoding (`parseNpmCmdShim`, `pty.ts:247-349`)

`.cmd` files cannot be passed to `CreateProcess`. Routing them through `cmd.exe /d /s /c "<line>"` loses any argument that contains a newline (cmd treats CR/LF as a statement separator), mis-parses parentheses, and caps the line near 8191 characters. The injected hive prompt is multi-line and about 6.1k characters, so every npm-installed CLI on Windows started without its protocol and never used its inbox. The fix decodes the shim and spawns its interpreter directly:

- Input: shim path and content. Refuse content over 8192 chars or containing NUL.
- `%~dp0`, `%dp0%` expand to the shim's directory; any other `%` left in a token means refuse.
- Program values come from `^\s*@?SET\s+"?_prog=([^"\r\n]*)"?` lines.
- The exec line is the last line containing `%*`.
- The last quoted token before `%*` is the script; the one before it is the program, and nothing may sit between them (interpreter flags mean refuse).
- One quoted token with nothing before it and an `.exe`/`.com` target is a direct-executable shim: `{interpreter: null, scriptPath}` (OpenCode's shape).
- Allowed interpreters: `node`, `bun`, `deno` (`SHIM_INTERPRETERS`, `:189`). Script must match `/\.(?:c|m)?js$/i`.
- `resolveWindowsShimSpawn` (`:740-780`) then requires the script to exist and the interpreter to resolve to a real `.exe`/`.com`; an extensionless hit is retried as `<path>.cmd`.

Any failure returns null and falls back to `cmd.exe`, with the warning described above. `buildCmdCommandLine` quotes a token when it matches `/[ \t"&|^<>()%!]/` and escapes `"` as `\"` (`:160-172`); the comment records that cmd has no backslash escape, so this is only correct for the final program's CRT parser.

### 3.8 Exit handling

`onExit` order (`pty.ts:948-980`): flush buffered output, send `pty:exit:<id>` `{exitCode, signal}` to the owner, remove pid from the ledger, delete the session, `forceClosePty`, then call the registered exit handler with `(id, exitCode, { signal, startedAt, tail, command, cwd })`. `signal` is passed because a process killed by SIGILL/SIGSEGV reports exit code 0.

`forceClosePty` (`:416-428`) calls node-pty's private `destroy()` to close the master fd, POSIX only. Reason: macOS caps the system at 511 ptys (`kern.tty.ptmx_max`); leaked masters make every later spawn fail with `posix_spawnp failed.`. Before destroying it empties node-pty's private `_writeStream._writeQueue` and, if a write is in the thread pool, waits for it up to `PTY_WRITE_SETTLE_MS = 1000` (`dropPendingPtyWrites`, `:383-402`). Reason recorded: a write landing on a reused fd number froze the whole app on macOS. Both functions reach into node-pty 1.1.0 internals.

Reaper: every `REAPER_INTERVAL_MS = 60000` each session's pid is probed with `process.kill(pid, 0)`; a dead pid whose exit event never fired gets the same teardown as a natural exit (`reapDeadSessions`, `:518-545`).

The exit handler itself lives in `src/main/index.ts:1812-2000`. In order it: records the exit in the hive; if the PTY was a login step, marks `login: 'done' | 'failed'`; if it was an installer, re-probes the binary and either relaunches the agent (`pty:relaunch:<id>` then `spawnAgentCore({...opts, noAutoInstall: true})`) or moves to the sign-in step or marks the missing-CLI card failed; otherwise decides between three endings: a refused resume (start fresh, mark the session id refused with `hive.refuseSession`, strip the resume args with `withoutResume`), an offer to sign in (`offerSignInAfterExit`), or a plain end (`hive:agentExited`, `teardownPty(id, 'exit')`, quick-exit counting through `hive.noteEndedOnItsOwn`). Rules for exit classification, liveness and restart are in section 9.H.

### 3.9 Install-time platform fixes

`tools/ensure-pty-perms.cjs` (macOS/Linux spawn-helper permissions) and `tools/patch-node-pty-conpty.cjs` (Windows ConPTY) are described in section 9.C.

## 4. Launch: `spawnAgentCore` step by step

Every start goes through `spawnAgentCore(opts, owner)` (`src/core/spawnAgent.ts:169-819`), reached from the `pty:spawn` IPC handler (`src/main/index.ts:4563-4571`) and from main-only callers (ephemeral workers, voice hires, relaunch after install, restart after exit).

`AgentSpawnOptions = SpawnOptions & { hive?: AgentMeta; isolate?; mcpAs?; resume?; requireResume?; resumeSessionId?; provider?; noAutoInstall?; installNow?; loginScript?; manualSetup?; guidedSetup?; ownWorktreeOnly? }` (`:69-87`).

`SpawnResult = { ok; error?; cwd?; worktreePath?; resumeNotFound?; resumed?; seedPrompt?; cliMissing?; signedIn?; codexFolders? }` (`:89`).

Order of operations:

1. `await launchEnvReady()`: wait for the login-shell PATH (`:172`).
2. Tilde-expand `cwd` and `hive.cwd`; keep `asGiven`, a copy of the request as made, for later restarts (`:181-185`).
3. Wait for any worktree teardown that covers this cwd (`worktreeFinalizing`, `:192-197`).
4. `provider = inferAgentProvider(command, opts.provider ?? opts.hive?.provider)`: explicit wins, else by binary name (`agentProvider.ts:691-710`: `agy`/`antigravity` to antigravity, `cursor-agent`/`agent` to cursor, `claude` or empty to claude, anything unknown to custom).
5. Missing-CLI check and installer (`:226-316`, detail in section 9.D.3). Short-circuits before any hive or worktree work.
6. Codex only: hold the start until the person approves each project `.codex` folder it would load (`codexHold`, `:321-327`; section 10).
7. Optional git worktree: when `isolate === true` and cwd is a repo, `git worktree add` at `<harnessHome>/worktrees/<slug(id)>` on the current branch (default `main`), then link dependencies. Failure falls back to the shared cwd, unless `ownWorktreeOnly`, which refuses (`:337-375`).
8. Qwen/Crush: copy `config.providerBaseUrls[provider]` into `process.env[bridge.baseUrlEnv]` so `ensureAgent` reads it as the proxy upstream (`:408-412`). This mutates the app's own process environment and is therefore shared between concurrent spawns.
9. Permission posture: `argsWithAutoModeFlag(args, config.autoMode === true, provider)` appends the preset's auto flag unless the args already state a stance (`:424`, `agentProvider.ts:763-797`).
10. `hive.ensureAgent(meta, {...})` provisions the agent folder and returns `{ args, env, seedPrompt?, degraded? }` (`:432-477`, section 4.2). Failure is logged and the spawn continues without hive wiring.
11. Login script branch: if `opts.loginScript !== undefined`, run a sign-in check and/or the login script in this PTY with the agent's env and return (`:483-502`).
12. Claude-only args: `--model`, `--remote-control-session-name-prefix <slug of agent name>`, `--max-turns <n>`, `--resume <sid>` (`:516-585`).
13. Other engines: resume by flag or by subcommand (`:594-679`, section 4.4).
14. `requireResume` and nothing resumed: refuse (`:680-686`).
15. Record `ptyToAgent`, tell the wake watchdog a boot grace starts (`:689-696`).
16. Claude: `ensureClaudePermissionsAccepted(cwd)` edits the user's `~/.claude/settings.json` and `~/.claude.json` (`:701-703`, section 10).
17. `nonInteractiveEnvForProvider(provider)` merged into env (`:707-710`).
18. BYOK keys and per-engine config env for opencode, crush, pi, qwen (`:716-761`, section 11).
19. Custom secrets and the GitHub token as env (`:765-771`).
20. Codex: `withCodexFolder(args, cwd)` and `enableCodexRemoteForSpawn` (`:776-779`).
21. Dev-only stagger from `MD_RESTORE_SLOW_MS` (`:783-787`).
22. Mint an integration-broker grant into env (`:793`), released if the spawn fails.
23. `ptyManager.spawn(opts, owner)`; on success track in the login watcher, record owner and `agentRuns` entry `{ opts: asGiven (with worktree cwd), owner, provider, printMode, startedAt, resumed?, resumedSession? }` (`:794-809`).

The Claude branch reads `args.includes('--model')`, `args.includes('--resume')` and similar, so the `--flag=value` form is not recognised as already present.

### 4.1 Environment given to every hive agent

Set in `ensureAgent` (`hive.ts:1662-1700`): `AGENT_ID`, `AGENT_NAME`, `HIVE_ROOT`, `AGENT_DIR`, `HIVE_NODE` (path of the bundled-node launcher), `COLORFGBG` (`15;0` dark, `0;15` light; removed for Grok, which gets `GROK_THEME`), and `HIVE_SOCK` when a hook path exists. Added in `spawnAgentCore`: memory and knowledge-graph env, non-interactive env, provider keys, custom secrets, GitHub token, broker grant. The base environment and what is stripped from it are in section 9.A.

### 4.2 What `ensureAgent` writes for every engine (`hive.ts:1547-1660`)

- `<agentDir>/inbox/.done/`, `<agentDir>/outbox/.sent/`
- `<agentDir>/identity.md` (rewritten every spawn), `memory.md` and the handoff file (created if missing), `cursor.json` `{lastProcessed: null}`
- `<agentDir>/.claude/skills/` recopied from the app's bundled skills, for every engine
- Registry upsert in `<hive>/registry.json` (prior entry spread first so `sessionId` survives), `status: 'idle'`, `archived/stopped/sleeping: false`, `cwdValid`
- Log line `{kind:'spawn', ...}` and a git commit `hive: register <id>`

Then it branches: non-Claude engines (4.3) or Claude (`:1874-1921`).

### 4.3 How the instructions and hooks are attached, by class

| Class | Instruction delivery | Lifecycle events |
|---|---|---|
| Claude | `--append-system-prompt <prompt>` | `--settings <agentDir>/settings.json` with `hooks` and `statusLine` |
| Hook-bridge engines (codex, grok, gemini, antigravity, pi, opencode) | prompt as initial turn, by flag or positionally; plus `<agentDir>/<HIVE_IDENTITY_FILE>` | an engine-specific hook file or plugin pointing at a shim that talks to `HIVE_SOCK` |
| Proxy engines (qwen, crush) | qwen: `-i <prompt>`; crush: typed into the TUI after boot | a loopback reverse proxy that reads LLM traffic and synthesises events |
| No bridge (kimi, copilot, cursor, custom) | kimi: none; copilot: `-i <prompt>`; cursor: typed after boot plus `--plugin-dir`; custom: none | none. Status comes from PTY quiescence only |

The return shape is decided at `hive.ts:1867-1871`: `seedDelivery === 'type-into-tui'` returns `{args: preArgs, env, seedPrompt}`; else an `initialPromptFlag` returns `[...preArgs, flag, prompt]`; else `positionalInitialPrompt` returns `[...preArgs, prompt]`; else bare `preArgs`.

### 4.4 Resume

Session ids are learned from hook payloads (`hive.recordSession(agentId, session_id)`, `hookServer.ts:663`) and stored on the registry entry. `hive.resumeCandidates(id)` returns the current id followed by the ids it displaced. Ids the CLI refused are remembered (`hive.refuseSession`, `isRefusedSession`) and never offered again.

- Claude (`spawnAgent.ts:553-583`): candidates = typed id (unless refused) then recorded ones when `opts.resume === true`. `pickResumableSession` takes the first whose transcript `seedSessionTranscript(cwd, sid)` can find or copy into the cwd's Claude project folder (Claude keys sessions by cwd). Then `releaseClaudeSession` frees the id if another Claude process holds it. None found: start fresh and set `resumeNotFound`.
- Flag engines (`:627-650`): candidates filtered by `sessionIdFits(provider, id)` (an agent that changed engine keeps the old engine's ids), then `chooseResumeSession(walked, providerSessionStore(provider, ctx), listDir)` checks the id exists in the engine's own session store, resolved with the agent's env (so per-agent homes are honoured). A provider with no known store layout attaches the newest id unchecked.
- Codex (`:651-678`): `codex resume <sid> ...` must be argv[0..1] and precede the positional prompt. Codex indexes sessions in `state_5.sqlite` inside a `CODEX_HOME`, so the code searches sibling agents' homes with `findCodexHomeForSession(sid, agentsRoot)` and, if another agent's home owns the session, sets `CODEX_HOME` to that home for this run.
- After an abnormal quick exit of a resumed run, the exit handler marks the id refused and starts fresh without resume (`index.ts:1971-1992`).

## 5. Per-engine matrix

Source for all rows: `AGENT_PROVIDER_PRESETS` (`src/shared/agentProvider.ts:170-638`) plus `ensureAgent`. "Auto flag" is appended only when the floor's `config.autoMode` is on and no stance token is already in the args.

| Engine | Binary | Auto-mode flag(s) | Model flag | Resume | Prompt delivery | Events | Inbox |
|---|---|---|---|---|---|---|---|
| claude | `claude` | `--permission-mode bypassPermissions` | `--model` | `--resume <sid>` | `--append-system-prompt` | native hooks (HTTP or shim) + status line | yes |
| codex | `codex` | `-a never -s workspace-write` | `--model` | subcommand `resume <sid>` | positional | hooks in per-agent `config.toml`, `cth-hook` shim | yes |
| grok | `grok` | `--permission-mode bypassPermissions` | `--model` | `--resume <sid>` | positional | global hook file, `grok-hook.cjs` | yes |
| kimi | `kimi` | `--auto` | `--model` | `--session <sid>` | none | none | no (bounces to god) |
| gemini | `gemini` | `--approval-mode=yolo` | `--model` | `--resume <sid>` | `-i <prompt>` | per-agent system settings, `gemini-hook.cjs` | yes |
| antigravity | `agy` | `--dangerously-skip-permissions` | `--model` (display label) | `--conversation <id>` | `-i <prompt>` | global `hooks.json` x2, `agy-hook.cjs` | yes |
| qwen | `qwen` | `--yolo` | `--model` | `--resume <sid>` | `-i <prompt>` | proxy sidecar (OpenAI wire) | yes |
| opencode | `opencode` | `--auto` | `--model provider/model` | `--session <sid>` | `--prompt <prompt>` | per-agent plugin | yes |
| crush | `crush` | `--yolo` | `--model provider/model` | `--session <sid>` | typed into TUI | proxy sidecar via per-agent config | yes |
| pi | `pi` | `--approve` | `--model provider/model` | `--session <sid>` | positional | per-agent extension | yes |
| copilot | `copilot` | `--allow-all-tools --no-ask-user` | `--model` | `--resume <sid>` | `-i <prompt>` | none | no |
| cursor | `cursor-agent` | `--force --trust` | `--model` | `--resume <sid>` | typed into TUI | none | yes (typed work order) |
| custom | user command | none | none | none | none | none | no |

Stance tokens that suppress the auto flag: the flag's own first token, plus for codex `-a --ask-for-approval -s --sandbox --full-auto --dangerously-bypass-approvals-and-sandbox` (`:215`) and for gemini `--yolo -y` (`:327`). Matching is by option identity (`--approval-mode=plan` counts) and stops at `--` (`:785-797`).

Usage reading, by engine: Claude through OpenTelemetry env pointing at an embedded collector (`hive.ts:1878-1887`) plus the status line for context size; Codex by reading its rollout files on `PostToolUse`/`Stop`/`PostCompact` (`hookServer.ts:596-608`, section 10); proxy engines through synthesised `CostSample` events; every other engine has no usage source in this code. Document 07 covers the ledger.

### 5.1 Claude Code

- Command built: `claude [user args] [--permission-mode bypassPermissions] --append-system-prompt <prompt> --settings <agentDir>/settings.json [--mcp-config=<agentDir>/settings.json] [--model <m>] --remote-control-session-name-prefix <slug> [--max-turns <n>] [--resume <sid>]`.
- Model default when no `--model` given: god uses `modelForRole`; others use `config.defaultModel ?? modelForRole(...)` (`spawnAgent.ts:523-528`).
- Files written: `<agentDir>/settings.json` (keys in section 10, "Per-session settings file"); the user's `~/.claude/settings.json` (`skipDangerousModePermissionPrompt`, `skipAutoPermissionPrompt`) and `~/.claude.json` (`projects[cwd].hasTrustDialogAccepted`).
- Env: `HIVE_SOCK`, `NO_PROXY`/`no_proxy` with `127.0.0.1,localhost` appended, `HIVE_HOOK_TOKEN` on the HTTP path, OTEL variables when the collector is up: `CLAUDE_CODE_ENABLE_TELEMETRY=1`, `OTEL_METRICS_EXPORTER=otlp`, `OTEL_LOGS_EXPORTER=otlp`, `OTEL_EXPORTER_OTLP_PROTOCOL=http/json`, `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_METRIC_EXPORT_INTERVAL=5000`, `OTEL_LOGS_EXPORT_INTERVAL=2000`, `OTEL_RESOURCE_ATTRIBUTES=agent.id=<id>,agent.name=<name>`.
- Hook transport is chosen per spawn (section 6.2).
- Submit: bracketed pastes of at most 700 chars / 3 lines each, then `ESC[13u`; `\r` for versions below 2.1.282 (section 7.2).
- Remote control: `/remote-control <name>` typed at boot for the god; it can open a menu that must be dismissed with one Esc (section 7.5).
- Quirks handled in code: a single read of 64+ bytes is treated as a paste and a Return inside it becomes a newline; a paste over 800 chars or 4 lines collapses to `[Pasted text #N]`; the input box top border may carry a session title or a right-aligned label; hooks can be cancelled by the CLI under load so `SessionStart` may never arrive; `--resume` is refused while another process holds the session; `allowedHttpHookUrls`/`httpHookAllowedEnvVars` in any settings scope can silently disable HTTP hooks; Claude runs hook commands through Git Bash on Windows; MCP servers in a `--settings` file are not started unless the same file is also passed as `--mcp-config=`.

### 5.2 Codex

- Command: `codex [resume <sid>] [user args] [-a never -s workspace-write] --dangerously-bypass-hook-trust [--add-dir <dir> ...] [codex folder args] <prompt>`. `--add-dir` is used only when the user's own `config.toml` sets `writable_roots` so the app could not write its own (`hive.ts:1773-1777`).
- Env: `CODEX_HOME=<agentDir>/.codex` (or the home that owns a resumed session), `CODEX_NON_INTERACTIVE=1`, `HIVE_SOCK`.
- Files: the whole per-agent home; see section 10 for `config.toml` generation, trust entries, `[hooks]` tables, writable roots, linked `auth.json`, sessions folders, remote-control daemon.
- Events: Codex's hook payload is already Claude-shaped, so the Claude `cth-hook.cjs` shim is reused unchanged.
- Model in use is reported on every hook payload (`model` field), read by `liveModelOf`.
- Submit: every non-empty text is sent as one bracketed paste followed by `\r`, because Codex treats a fast run of plain characters as a paste and for 120 ms afterwards a Return is a newline (`providerAutomation.ts:359-369`). The screen is checked with `codexScreenVerdict` before typing and before pressing (section 10, "Screen parsing").
- Quirks: a launch prompt runs as the first turn and anything typed during it is put back into the composer unsent, so queued sends wait for the first `Stop` (`CODEX_LAUNCH_WAIT_MS`); hooks need `--dangerously-bypass-hook-trust`; `--add-dir` makes Codex exit when the sandbox is read-only and is refused next to `--remote`; sessions are indexed per home in sqlite.

### 5.3 Grok

- Command: `grok [user args] [--permission-mode bypassPermissions] [--resume <sid>] <prompt>`.
- Files: `~/.grok/hooks/munder-hive.json` in the user's real home, plus the shim under a per-user shared bin and a legacy copy at `<hive>/bin/grok-hook.cjs`. The shim exits at once when `AGENT_ID` is unset, so the user's own Grok runs pay a process start per hook and send nothing.
- Env: `GROK_THEME=grokday|groknight` unless the user set a theme; `COLORFGBG` removed.
- Shim mapping (`hive.ts:5527-5594`): input is camelCase. Event names map from snake_case values (`pre_tool_use` to `PreToolUse`, `user_prompt_submit` to `UserPromptSubmit`, `stop`, `stop_failure`, `session_start`, `session_end`, `notification`, `subagent_start`, `subagent_stop`, `pre_compact`, `post_compact`, `post_tool_use_failure`, `permission_denied`). Fields: `sessionId`, `cwd || workspaceRoot`, `toolName`, `toolInput`, `stopHookActive`, `prompt`, `source`, `notificationType`, `message`. Reply: `continue:false` passes through; a Claude-style `permissionDecision: 'deny'` becomes `{decision:'deny', reason}`; `additionalContext` passes through unchanged.
- Compact: bare `/compact` only; with text the line stays in the box (`providerAutomation.ts:65-67`). Clear is `/new`.

### 5.4 Gemini CLI

- Command: `gemini [user args] [--approval-mode=yolo] [--resume <sid>] -i <prompt>`.
- Files: `<agentDir>/.gemini-hive/system-settings.json` and `<agentDir>/.gemini-hive/gemini-hook.cjs` (`hive.ts:3694-3728`). Settings: `hooksConfig: {enabled: true, notifications: false}` and `hooks` for `SessionStart`, `BeforeAgent`, `BeforeTool` (matcher `.*`), `AfterTool` (matcher `.*`), `AfterAgent`, each `{ sequential: true, hooks: [{ name: 'munder-hive-<n>', type: 'command', command, timeout: 30000 }] }`.
- Env: `GEMINI_CLI_SYSTEM_SETTINGS_PATH=<that file>`. The user's `~/.gemini/settings.json` is not touched; auth stays in the normal Gemini home.
- Shim mapping (`hive.ts:5467-5520`): `BeforeAgent` to `UserPromptSubmit`, `BeforeTool` to `PreToolUse`, `AfterTool` to `PostToolUse`, `AfterAgent` to `Stop`. The payload is otherwise forwarded as is. Replies: `continue:false` to `{continue:false, stopReason}`; block or deny to `{decision:'deny', reason}`; `additionalContext` to `{hookSpecificOutput:{additionalContext}}`.
- Compact is `/compress` with no focus text; clear is `/clear`.

### 5.5 Antigravity (`agy`)

- Command: `agy [user args] [--dangerously-skip-permissions] [--conversation <id>] -i <prompt>`. The model value is the display label, for example `Gemini 3.1 Pro (High)`.
- Files: a `munder-hive` group merged into both `~/.gemini/config/hooks.json` and `~/.gemini/antigravity-cli/hooks.json` in the user's real home, because agy loads from one and triggers from the other (`hive.ts:3620-3672`). Events: `PreToolUse`, `PostToolUse` (grouped with matcher `*`), `PreInvocation`, `PostInvocation`, `Stop` (flat handler lists). Handler: `{type:'command', command: '<launcher> <shim> <Event>', timeout: 30}`. `repairAgyHooks()` rewrites an older, wrongly grouped file once per app start.
- Shim (`hive.ts:5067-5127`): the event name comes from argv. Input fields `conversationId`, `transcriptPath`, `workspacePaths[0]`, `toolCall.{name,args}`, `modelName`. Output is written only when there is a directive, because agy treats any JSON object on stdout as a decision and an object without one as deny. `PreToolUse` deny becomes `{decision:'deny', reason}`; context becomes `{injectSteps:[{ephemeralMessage}]}`; `PostInvocation` with `continue:false` adds `terminationBehavior:'terminate'`.
- State: `PostInvocation` is treated as the turn end, because agy's `Stop` fires only at process exit (`useHive.ts:688-694`). `PreInvocation` fires on every model step.
- Submit: agy prints paste markers as text, so text is always raw followed by `\r`. A message longer than 1024 chars or containing a line break is written to `<agentDir>/queued-messages/<sha256>.txt` (mode 0600) and the typed text becomes `Read the entire UTF-8 file and respond to the complete message it contains: "<path>"` (`src/main/submitMessageFile.ts:9-26`). `/clear` is typed as `/clear ` with a trailing space so Return runs it instead of selecting a completion (`providerAutomation.ts:373-375`). Readiness does not require output: just the settle time (`:798-800`).
- No compact command; agy compacts on its own.

### 5.6 Qwen

- Command: `qwen [user args] [--yolo] [--resume <sid>] -i <prompt>`.
- Events: proxy sidecar. `OPENAI_BASE_URL` is read as the upstream (default `https://api.openai.com/v1`) and then overwritten with `http://127.0.0.1:<port>`. `HIVE_PROXY_SESSION=proxy-<agentId>-<12 hex>` is the synthetic session id.
- The preset itself marks `--yolo`, `-i`, the model id and the base-URL env as `TODO-verify` (`agentProvider.ts:372-385`). Treat the whole Qwen path as unverified against a real CLI.
- Compact `/compress <focus>`, clear `/clear`.

### 5.7 OpenCode

- Command: `opencode [user args] [--auto] [--session <sid>] --prompt <prompt>`. No default model is passed.
- Files in `<agentDir>/.opencode/`: `tui.json` `{ "$schema": "https://opencode.ai/tui.json", "theme": "system" }`, `opencode.json` (existing content kept, `theme: 'system'`, `instructions` gains the absolute path of the identity file), and the plugin `hive-bridge.js` written to both `plugin/` and `plugins/` because the app does not know which the installed version reads (`hive.ts:4024-4061`).
- Env: `OPENCODE_CONFIG_DIR=<agentDir>/.opencode`, `OPENCODE_CONFIG_CONTENT=<json>` with `autoupdate: false`, permissions and an optional local provider, provider API keys.
- Plugin events (`hive.ts:5200-5236`): `session.idle` to `Stop`; `tool.execute.before/after` to `PreToolUse`/`PostToolUse` with only `tool_name`; `chat.message` to `UserPromptSubmit` with the last 4096 chars of the user's text parts. Fire and forget; it cannot return context or deny a tool. No `SessionStart`, no session id.
- Screen: OpenCode draws its input box with no horizontal rule, so a separate reader finds it by its foot row `^\s*╹▀{10,}\s*$` and side `^\s*┃ {0,2}` (`providerAutomation.ts:732-743`).
- Session store is sqlite, so a recorded id is attached unchecked on resume.
- Marked LIVE-UNVERIFIED in source.

### 5.8 Crush

- Command: `crush [user args] [--yolo] [--session <sid>]`. No prompt on argv: the first positional is parsed as a subcommand.
- Files: `<agentDir>/crush.json` with one provider's `base_url` set to the proxy, `options.tui.transparent: true`. Env `CRUSH_GLOBAL_CONFIG=<agentDir>`, `CRUSH_GLOBAL_DATA=<agentDir>/.crush-data`.
- The seed prompt is returned to the renderer as `seedPrompt` and typed after `SEED_BOOT_MS = 12000` (`useHive.ts:69`) with `source: 'seed'`.
- No typed slash commands exist (a leading `/` opens a palette), so no automatic compact or clear.

### 5.9 Pi

- Command: `pi [user args] [--approve] [--session <sid>] <prompt>`.
- Files: `<agentDir>/.pi-agent/extensions/hive-bridge.js`, `extensions.json`, copied `models.json`/`models-store.json`. Env `PI_CODING_AGENT_DIR`, `PI_SKIP_VERSION_CHECK=1`, `PI_TELEMETRY=0`, `HIVE_AUTO_APPROVE=1|0`.
- `--approve` only trusts the folder. Tool auto-approval is done by the extension calling `ev.approve()` when `HIVE_AUTO_APPROVE === '1'`.
- Events: `tool_call`, `tool_result`, `agent_end` only. Marked LIVE-UNVERIFIED.

### 5.10 Kimi

- Command: `kimi [user args] [--auto] [--session <sid>]`. No prompt is passed: Kimi has no positional or flag form in this preset, so a Kimi agent starts with no hive identity or protocol on argv (only the identity file is written to its folder; nothing tells Kimi to read it; unverified whether anything else does).
- No hook bridge is installed although the preset comment says Kimi supports lifecycle hooks. `canReceiveInbox: false`, so mail addressed to it bounces to the god.
- Settle before typing is the longest, 650 ms (`providerAutomation.ts:776`).

### 5.11 Copilot

- Command: `copilot [user args] [--allow-all-tools --no-ask-user] [--model <m>] [--resume <sid>] -i <prompt>`.
- No hooks, so no session id is ever recorded and `--resume` is effectively only reachable with a typed id. `canReceiveInbox: false`.
- Compact/clear commands are deliberately null until verified against a live session (`providerAutomation.ts:129-133`).
- No sign-in status command; a signed-out run is detected from its exit (section 9.F.5).

### 5.12 Cursor Agent

- Command: `cursor-agent --plugin-dir <dir> [user args] [--force --trust] [--model <m>] [--resume <sid>]`. The identity is written as a plugin directory by `writeCursorIdentity` (`hive.ts:1733-1736`); the protocol is typed after boot like Crush.
- No hooks. The wake text tells the agent to file its own mail (`wakeOptionsFor(...).selfFile`, `providerAutomation.ts:393-398`), and the standing goal and response style are prepended to typed text by the renderer.
- `switchClearCommand` returns null for it, so the app never clears it automatically on a change of work.

### 5.13 Custom

- The user's command string, tokenised. No auto flag, no model flag, no prompt, no hooks, no inbox. It still gets the hive env vars and an agent folder if it carries hive metadata.

## 6. The hook server (`src/core/hookServer.ts`)

### 6.1 Transports

Two listeners feed one `handle(payload)` function.

**Socket** (all engines' shims, and Claude's `SessionStart` and status line always):
- Path: POSIX `<hive>/hooks.sock`; when that exceeds 100 bytes, `<tmpdir>/md-hive-<sha256(root)[0..16]>/hooks.sock`, or under `/tmp` if that is still too long (`hookSockPlace.ts:47-54`). Windows: named pipe `\\.\pipe\munder-difflin-<sha1(root)[0..12]>` (`hive.ts:868-874`).
- Framing: one newline-terminated JSON object per connection, at most `MAX_HOOK_FRAME_BYTES = 262144` bytes; larger frames are logged as `hook-frame-rejected` and the connection destroyed (`hookServer.ts:41`, `:375-412`). The reply is one JSON object, then the server ends the connection.
- Permissions: `umask(0o177)` around `listen()`, then `chmod 0600` (`:320-337`). A short-path folder must be a real directory owned by this uid with no group/other bits, else the bind fails with `SOCKFOLDER` (`hookSockPlace.ts:63-80`). A symlink at the socket path is removed before binding.
- Ownership ping: `{ "ping": "<nonce>" }` is answered with `{ pong, instance: <uuid of this process> }` and never reaches `handle` (`:404`). Used to tell "our listener" from another app instance at the same path (`probe`, 750 ms timeout, `:415-437`).
- Self-healing: `ensureListening()` is called at start and from the periodic beat. It verifies by inode (`dev`,`ino`) that the path still leads to the bound socket, else probes; rebinding uses back-off `BIND_RETRY_MS = [500, 1000, 2000, 4000, 8000]` and then one desktop notification per outage (`:103`, `:352-370`). A listener whose path was taken by another live process is abandoned, not closed, because closing unlinks the path by name and would delete the other process's socket (`detach`, `:445-457`).
- Failure codes surfaced in `health()`: `NOROOT`, `TOOLONG`, `SOCKFOLDER`, `EADDRINUSE`, `REPLACED`, `ENOENT`.
- There is no authentication on the socket beyond file mode. On Windows the named pipe has no access control set by this code (unverified whether the default ACL restricts it to the user).

**Loopback HTTP** (Claude Code 2.1.63+ only):
- `127.0.0.1` on an OS-assigned port, bound once per app run and kept through hive moves, because a new port would strand running agents (`startHttp`, `:478-493`).
- `POST /hook/<urlencoded agentId>` with a JSON body; anything else is 404. `Authorization: Bearer <token>` compared with `timingSafeEqual`; wrong token is 401 and a `hook-http-rejected` log line. The token is 32 random bytes hex, made per app launch, passed to agents only in env var `HIVE_HOOK_TOKEN` (`:158`, `:507-526`).
- Body limit is the same 256 KiB, answered 413.
- If the payload has no `agent_id`, the URL id is used (`:556`).

### 6.2 Choosing Claude's transport (`src/main/hookTransport.ts`)

`chooseHookTransport({endpoint, version, allowlistReason})` returns `{path:'http', port, token}` only when the listener is bound, `claude --version` parsed to at least `[2,1,63]`, and no settings file Claude reads contains the text `"allowedHttpHookUrls"` or `"httpHookAllowedEnvVars"`. Files scanned: `<CLAUDE_CONFIG_DIR or ~/.claude>/settings.json`, `<cwd>/.claude/settings.json`, `<cwd>/.claude/settings.local.json`, the managed settings file (`/Library/Application Support/ClaudeCode/managed-settings.json`, `C:\Program Files\ClaudeCode\managed-settings.json`, `/etc/claude-code/managed-settings.json`) and its `.d/*.json` drop-ins (`:56-104`). Otherwise `{path:'command', reason}` and the reason is logged as `hook-transport`.

HTTP hook entry (`httpHookEntry`, `:139-147`):
```json
{ "type": "http", "url": "http://127.0.0.1:<port>/hook/<agentId>",
  "headers": { "Authorization": "Bearer $HIVE_HOOK_TOKEN" },
  "allowedEnvVars": ["HIVE_HOOK_TOKEN"], "timeout": 5 }
```
`UserPromptSubmit` gets `timeout: PROMPT_HOOK_TIMEOUT_S = 20`. The version probe runs once per binary path per app launch with a 5000 ms timeout (`claudeVersionOnce`, `:154-173`). The motive for HTTP is cost: the command shim starts the Electron binary as Node, about 80 ms each and far more under load, twice per tool call.

### 6.3 The command shim (`cth-hook.cjs`, source at `hive.ts:4945-5006`)

Reads stdin JSON, sets `agent_id` from `AGENT_ID` when the payload has none, deletes `tool_response`, and if still over 200 KiB deletes `tool_input` and keeps only the last 4096 chars of `prompt` and `last_assistant_message`. Connects to `HIVE_SOCK`, writes one line, relays the reply to stdout, exits 0. On any error or after 5000 ms it exits 0 with no output, which every CLI reads as "allow". With `--status` it is the status-line command: prints `ctx <used>k/<size>k (<pct>%)` immediately, sets `hook_event_name: 'Status'`, forwards fire-and-forget, exits within 1500 ms.

All shims are run through `<hive>/bin/hive-node` (`hive-node.cmd` on Windows), a launcher that prefers a usable system Node and falls back to the Electron binary with `ELECTRON_RUN_AS_NODE=1` (section 9.E.3). On Windows the hook command line must contain no quote and no space for cmd/PowerShell-hosted hooks, so paths are converted to 8.3 short names; if that is unavailable a wrapper `md-hook-<hash>.cmd` is written to `<hive>/bin/runtime` for engines proven to pass PATH to hooks (codex, gemini), and otherwise the app writes a line it knows will not run and reports it once (`windowsHookLine`, `hive.ts:1252-1266`).

### 6.4 Payload accepted

```ts
interface HookPayload {
  ping?: string;
  hook_event_name?: string; agent_id?: string | null; session_id?: string;
  transcript_path?: string; cwd?: string;
  tool_name?: string; tool_input?: unknown;
  stop_hook_active?: boolean; prompt?: string; source?: string;
  notification_type?: string; message?: string;
  context_window?: { total_input_tokens?: number; context_window_size?: number };  // Status only
  rate_limits?: unknown;                                                           // Status only
  model?: string | { id?: string; display_name?: string };
  agent_type?: string;                                   // set inside a sub agent
  input?: number; output?: number; cache_read?: number; cache_creation?: number;   // CostSample only
}
```
(`hookServer.ts:43-73`). Nothing validates the shape beyond JSON parsing; a bad frame becomes `{}` and is handled as event `Unknown`.

### 6.5 Event types seen and what the server does with each

Every payload first: `proof.note(agentId, event, prompt, {message, tool})`; a `hook-seen` log line for `SessionStart`, `UserPromptSubmit`, `Stop`, `StopFailure`, `SessionEnd`, `PreCompact`, `PostCompact`; observers `onEvent` and `onFacts`; `transcript_path` remembered per agent; a usage observer on `PostToolUse`/`Stop`/`PostCompact` when transcript and session id are present; live model change pushed as `hive:modelUpdate` (`:578-628`).

| Event | Source engines | Server action | Reply |
|---|---|---|---|
| `Status` | Claude status line; proxy sidecar | store `{tokens, limit, ts}`, send `hive:contextUpdate`; pass `rate_limits` to its observer. Returns before the halt gate and before `recordSession`. | `{}` |
| any, when operator halt is set | all | emit to renderer | `{ continue: false, stopReason: 'Halted by the operator from the floor.' }` |
| `CostSample` | proxy sidecar | append to cost ledger with `estimateCostUsd` | `{}` |
| `PostToolUse` | all hook engines, proxy | circuit breaker `recordToolUse(name, input)`; may carry a steer | `{}` or context |
| `UserPromptSubmit` | claude, codex, grok, gemini (from `BeforeAgent`), opencode | breaker `recordUserPrompt`; context injection | context |
| `PreCompact` / `PostCompact` | claude, codex, grok | breaker compaction window open/close | `{}` |
| `SessionStart` | claude, codex, grok, gemini | closes compaction window; context injection; `source === 'clear'` re-arms identity delivery | context |
| `SessionEnd` | grok (mapped), claude if configured | forget delivered identity | `{}` |
| `Stop`, `SubagentStop` | all bridges | if `stop_hook_active` just emit; else desktop notification "finished — idle" and emit. Never forces a continuation. | `{}` |
| `PreToolUse` | all hook engines | `control.toolDecision(agentId, tool)`; on deny send `control:approvalRequest` | deny object below, else `{}` |
| `PreInvocation` / `PostInvocation` | antigravity | identity delivery on the first of a session | context or `{}` |
| `Notification` | claude, grok | desktop notification when `notification_type === 'idle'` or the message contains "waiting for your input" | `{}` |
| `StopFailure`, `PostToolUseFailure`, `PermissionDenied`, `SubagentStart` | grok mapping, claude | recorded in proof, forwarded | `{}` |

Session ids: `hive.recordSession(agentId, session_id)` on every non-Status payload that has one (`:663`).

Deny reply (`:743-749`):
```json
{ "hookSpecificOutput": { "hookEventName": "PreToolUse", "permissionDecision": "deny",
  "permissionDecisionReason": "<reason or 'Denied by operator.'>" } }
```

Context reply (`:839-857`): `{ hookSpecificOutput: { hookEventName: <event>, additionalContext } }` where `additionalContext` joins, in this order and separated by blank lines: response style block, session identity, god-only roster line, `<goal>...</goal>`, operator steer. Rules:
- Style: on `SessionStart` and `UserPromptSubmit`, every agent, rendered fresh from config each time.
- Identity: once per session id, on the first of `SessionStart`/`UserPromptSubmit`/`PreInvocation`.
- Roster: god only, on `SessionStart` and `UserPromptSubmit`.
- Goal: at `SessionStart`, on a new session id, or when the text changed; a cleared goal sends an explicit revocation.
- Steer: taken from the control registry on `UserPromptSubmit` or `PostToolUse`, delivered once. If the connection closed before the reply was written the steer is returned to the registry; when written, a `pty-submit` log line with `source: 'steer'` and a `hive:steerLanded` event are emitted (`:407-409`, `:902-907`).

### 6.6 Permission and approval gating: what exists

- The only gate implemented by the app is a synchronous deny at `PreToolUse` for an agent that is paused or a tool that is gated in the control registry. There is no "ask the human and wait" path through hooks; the code states slow approval is left to the CLI's own prompt (`:734-737`).
- Operator halt returns `continue:false` at the next hook of any type.
- Engines whose bridge cannot return a decision (OpenCode plugin, Pi's `tool_result`, proxy engines, and all no-bridge engines) cannot be gated or halted this way. For them a deny reply is computed and discarded.
- Failure mode is open everywhere: no listener, a timeout or an oversized frame all mean the tool runs. The health record and log lines exist so this is at least visible.
- Inbound events are not authenticated per agent. Any local process that can reach the socket can post an event under any `agent_id`. The file header says so: "Nothing here may trust an event as proof that its own agent did something" (`:16-17`).

### 6.7 From events to agent state

The server forwards a reduced event to every window on `hive:hookEvent` (`emit`, `:909-925`):
```ts
{ agentId, event, tool, notificationType, source, message, blocked, promptTail? }
```
`promptTail` is the last 48 non-whitespace characters of a `UserPromptSubmit` prompt. `fanOutHookSink` sends state events to all windows and `control:approvalRequest` only to the focused one (`src/main/hookSink.ts:21-33`).

The state machine is in the renderer, not in main (`src/renderer/src/hooks/useHive.ts:640-742`). Statuses seen in this code: `idle`, `working`, `compacting`, `waiting`, `blocked`, `looping`, `sleeping`.

| Input | Resulting status |
|---|---|
| open-question tracker says a question is open (`AskUserQuestion` tool and similar) | `blocked` for the god, `waiting` for others; action "asking a question" |
| `PreCompact` | `compacting` |
| `PostCompact` | `working` ("resumed") |
| `PreToolUse` with a tool | `working`, station and carried item from `stationForTool` |
| `PostToolUse`, `UserPromptSubmit` | `working` |
| `PreInvocation` | `working` ("thinking") |
| `PostInvocation` | `idle` |
| `Stop`, `SubagentStop` (not `blocked`) | `idle`; breaker level reset to healthy |
| `Notification` whose message contains `permission`, `approve`, `confirm` or `needs your`, and not an idle phrase | `blocked` for the god, `waiting` for others |
| `Notification` otherwise (empty, "waiting for your input", "is idle", "waiting for input") and no open question | `idle` |
| breaker level `constrained` or `stopped` | `looping`, overriding all of the above except a genuine Stop |
| no PTY output for `QUIESCE_IDLE_MS = 12000` while `working` (polled every `QUIESCE_POLL_MS = 4000`) | `idle` (fallback for engines that never send a turn end) |

So "asking" and "blocked" are derived from two text heuristics (Notification wording and one tool name) plus screen scraping in the submitter (section 8). The same wording regex is duplicated in `hookProof.ts:43-44` (`ASKS_PERSON = /permission|approve|approval|confirm|needs your/i`, `QUIET = /waiting for your input|is idle|waiting for input/i`).

### 6.8 `HookProofRecord` (`src/main/hookProof.ts`)

In-memory, per agent: last arrival time of each event, last time any turn event arrived, the last 8 `UserPromptSubmit` tails, and `askOpenAt`.

- `TURN_EVENTS` = `UserPromptSubmit, PreToolUse, PostToolUse, PostToolUseFailure, Stop, StopFailure, SubagentStop, PreCompact, PostCompact, PreInvocation, PostInvocation` (`:19-22`). `SessionStart`, `Status` and `Notification` do not count as activity.
- `askOpen`: opened by a `Notification` that `asksPerson` or by `PreToolUse` of tool `AskUserQuestion`; closed only by `PostToolUse`, `PostToolUseFailure`, `UserPromptSubmit`, `SessionStart`. A `Stop` does not close it.
- `compactRunningSince(agentId, since, maxMs)`: a `PreCompact` with none of `PostCompact, SessionStart, Stop, StopFailure, UserPromptSubmit, PreToolUse` after it, and younger than `maxMs`.
- `promptSeen(agentId, since, tail)`: some recorded prompt at or after `since` whose tail ends with `tail`.

## 7. Submit: typing a message into an agent TUI

### 7.1 Who may type, and through what

| Writer | Path | Notes |
|---|---|---|
| The person, in the terminal pane | `pty:write` IPC to `ptyManager.write` (`index.ts:4860-4876`) | raw keys. Wakes a sleeping agent first. A CR/LF tells the login watcher the person is past sign-in. |
| Queue drain (renderer) | `pty:submit` with `source: 'queue'` | one message per agent at a time; `ref` = queued message id |
| Protocol seed for type-into-TUI engines | `pty:submit`, `source: 'seed'` | after `SEED_BOOT_MS` |
| God boot | `pty:submit`, `source: 'remote-control'` then `'god-boot'` | `/remote-control <name>` then the orientation prompt |
| Main inbox nudge / wake watchdog | `ptySubmitter.submit` directly, `source: 'nudge'` (`src/main/index.ts:7987`) | scheduled by the wake watchdog, `src/main/workerWake.ts` |
| Operator steer | not typed at all: returned as hook `additionalContext` | hook engines only |

`pty:submit` accepts only sources in `{queue, seed, god-boot, nudge, remote-control}` and caps `settleMs` at 10,000 (`index.ts:4950-4974`). After a submit it informs six bookkeeping modules of what was typed (wake filing, switch-clear, Codex size clear, asked clear, asked compact, clear history) by classifying the text (`:4976-5010`).

Request and result:
```ts
interface PtySubmitRequest { ptyId; agentId?; provider; text; source; settleMs?; pressOnly?; idle?; person?; ref? }
interface SubmitResult { outcome: 'submitted'|'unconfirmed'|'stuck'|'held'|'gone';
  proof: 'hook'|'activity'|'screen'|'none'; presses: number; ms: number;
  left?: true; behind?: true; reason?: string; moved?: true }
```
(`ptySubmit.ts:40-56`, `providerAutomation.ts:434-447`).

Each terminal has one promise chain; a failed submit never blocks the next (`ptySubmit.ts:199-209`).

### 7.2 Encoding per engine (`submitEncodingFor`, `providerAutomation.ts:340-381`)

| Engine | Payload | Submit key |
|---|---|---|
| claude, normal text | CR/CRLF normalised to LF, paste markers stripped, split into pieces of at most 700 UTF-16 units and 3 lines, each wrapped `ESC[200~ ... ESC[201~`, concatenated | `ESC[13u` (CSI u Enter); `\r` when the Claude version is known and below 2.1.282 |
| claude, slash command up to 700 chars | one bracketed paste | same; `slash: true` |
| claude, longer slash command | raw | same |
| codex, any non-empty text | one bracketed paste | `\r` |
| antigravity | raw text, never bracketed; `/clear` becomes `/clear ` | `\r` |
| any other engine, single line | raw | `\r` |
| any other engine, multi-line | one bracketed paste | `\r` |

A slash command is `^\/[\w:.-]+(?:\s|$)` on a single line (`:325-328`). Slash commands get exactly one key press because a second Enter can act inside a menu the command opened.

The payload is written, then after `PTY_SUBMIT_DELAY_MS = 240` the key is written as a separate write (`:248`, `:592-593`). The 240 ms value was 140 until 0.5.1; the comments call it headroom, not a fix.

### 7.3 Gates before anything is typed (`PtySubmitter.run`, `ptySubmit.ts:259-460`)

In order. "Held" means the call returns `outcome: 'held'` and the caller retries on a later pass.

1. Withdrawn while waiting on the chain: held, reason `withdrawn`.
2. `messageText` rewrite (antigravity file-backed messages).
3. Press-only request for a process that has since exited or been replaced: `submitted` if a matching prompt hook was seen since the text was typed, else `gone`.
4. `waitReady` (7.4). Throws when the PTY exits or never becomes ready.
5. Compaction running (queue sends and wake nudges only): held `compacting`, up to `COMPACT_HOLD_MAX_MS = 600000` from the `PreCompact`.
6. Open turn, Claude queue sends when `idle !== false`: the agent's session file shows a turn begun since this process started and not ended (`sessionTurnRead`). Held with no time limit; logged every `OPEN_TURN_LOG_MS = 120000`. "Send now" (`idle: false`) skips this.
7. Codex launch turn (queue sends and wakes): held until `Stop`/`StopFailure`; if no `SessionStart`/`UserPromptSubmit` was ever seen, held for `CODEX_LAUNCH_WAIT_MS = 120000` from process start and then typed anyway.
8. Claude, not press-only, not remote-control: if the screen shows `/Esc to continue/`, press Esc once and wait up to `REMOTE_MENU_WAIT_MS = 12000` for it to close (`leaveLateMenu`).
9. Claude queue sends: the input box must be visible on a readable screen. No box for `TYPE_BOX_WAIT_MS = 30000`: held `no-box`. A prompt that asks the person on screen: held `prompt-pending` at once. An unreadable screen types at once.
10. An earlier send that ended without proof may still be in the box (`earlierSendClear`, `:497-534`). If its prompt hook was seen, or there is no window, or the box is empty: proceed. If the box holds something else or cannot be read: held `earlier-in-box`. If it holds the earlier text: press its key once (never if withdrawn, already pressed, or input is held), wait up to `PTY_FINAL_WAIT_MS` for proof, and proceed only on proof.
11. Inside `typeAndSubmit`, `safeToType()` (`:368-381`): held when the request was withdrawn; when `inputHeld(agentId)` (an open question or pending decision per the wake watchdog); when the renderer does not answer the probe in 300 ms (`screen-unread`); when the renderer says not safe (`draft-or-menu`: a person's draft or an open picker); when the Codex screen verdict fails (`codex-screen`); when a prompt that asks the person is on screen or, with no window, open per hooks (`prompt-pending`).

The renderer is asked through `terminal:probe` `{id, ptyId, cols, rows}` and answers on `terminal:probe:reply` with `{ lines: string[] | null, safe: boolean, pooled: boolean }`. `lines` is null unless the renderer's terminal grid equals the process grid it was asked with. Timeout `PROBE_TIMEOUT_MS = 300` gives `null`; no window at all gives `undefined`, which is treated as "nobody can be typing" (`ptySubmit.ts:58-60`, `:730-757`).

### 7.4 Readiness (`waitReady` / `readyNow`, `ptySubmit.ts:548-614`)

Cached per pty process id, so it is paid once per process (twice for Claude: once for the box, once for session proof on the first queue send).

- Non-Claude: ready when `hasOutput` and elapsed since the request began is at least the settle time: kimi 650 ms, grok/gemini/codex 500 ms, others 400 ms; antigravity needs only the time, not output (`providerAutomation.ts:774-802`). Output quiet is deliberately not required: Codex repaints its status line continuously.
- Claude with a readable screen: ready when `inputBoxText(lines) !== null`. For a queue send the box alone is not enough; one of three proofs of a live session is also required: a `SessionStart` hook from this process (`'box'`), the session transcript file modified since process start (`'session-file'`), or the box drawn with unchanged text for `BOX_STABLE_MS = 60000` (`'box-stable'`). The remote-control menu on screen counts as ready (`'menu'`).
- Claude with a window but unreadable screen: not ready for queue sends or remote-control (`unreadable`).
- Claude with no window or (for non-queue sources) unreadable: ready `SESSION_START_SETTLE_MS = 500` after `SessionStart`, or on the session file.
- Limits: `READY_TIMEOUT_MS = 30000`. After it, a terminal that has printed anything is taken as ready (`'timeout'`), except queue sends and remote-control, which wait up to `READY_BOX_LIMIT_MS = 120000` and then throw `no input box within 120000ms`. Poll `READY_POLL_MS = 100`.

Each of these numbers is tied in comments to a specific observed incident (a resumed session taking 40 s to draw its box; a CLI that drew the box and accepted no keys for four minutes).

### 7.5 Typing, proof and retries (`typeAndSubmit`, `providerAutomation.ts:550-662`)

1. Unless press-only: `safeToType()`, write payload, sleep 240 ms.
2. `press()`: `safeToPress()` then write the key. `safeToPress` refuses when withdrawn, input held, a prompt that asks the person is showing, the renderer is busy or unsafe, or (press-only on a pooled terminal, not Codex) our text is not visibly still in the box.
3. Loop every `PTY_PROOF_POLL_MS = 150`, looking for proof in this order:
   - `hook`: a `UserPromptSubmit` since start whose tail ends with ours (`promptTail`: strip `<pasted_content>` tags and all whitespace, last 48 chars); or for a slash command its own events: `/clear` proves by `SessionStart`, `/compact` by `PreCompact` or `SessionStart` (`commandProofEvents`, `:401-406`).
   - `activity`: the agent was idle, we pressed at least once, and a prompt-taken event (`UserPromptSubmit` or `PreInvocation`) arrived.
   - `screen`: the text was seen in the input box and then absent in two consecutive reads, after at least one press of ours.
4. Retries: press again, alone, after `PTY_RETRY_AFTER_MS = 4000`, then 8 s, then 16 s; `PTY_SUBMIT_MAX_PRESSES = 4` in total; then wait `PTY_FINAL_WAIT_MS = 4000`. A retry is made only when the text is visibly still in the box or the hook channel is known to work (`hookChannel()` = a turn event since this terminal started). With no hooks and no readable screen there is no blind second Enter. A read that shows a box without our text skips that press but keeps the schedule.
5. If the agent showed activity after our press but took no prompt, stop pressing (`elsewhere`): the Enter probably answered a dialog. Outcome `unconfirmed` with `moved: true`.
6. If the text left the box before any press of ours: `gone` for a wake (it will be typed again, since a duplicate wake is harmless), `unconfirmed` with `left: true` for anything else.
7. Final classification: no press was ever allowed gives `stuck`; slash command without proof gives `unconfirmed`; text still in the box (after one extra press and wait) gives `stuck`; hook channel works but the screen is unreadable gives `stuck`; else `unconfirmed`, which is treated as sent.

After the call the submitter records the last typed text, pid and time per terminal; an `unconfirmed` non-slash send is remembered in `unproved` so gate 10 can deal with it next time (`ptySubmit.ts:417-428`). One `pty-submit` line goes to `<hive>/log.jsonl` per delivery with `chars`, `bracketed`, `pastes`, `key` (`cr` or `csi-u`), `slash`, `pressOnly`, `idle`, `readiness`, `presses`, `proof`, `outcome`, `reason`, `ms`. Never the text. Repeated holds for the same reason are logged once per 120 s.

Remote control: after `/remote-control` is submitted, the submitter looks for `/Esc to continue/` for up to 12 s and sends one Esc when it appears; if no screen could be read at all it sends one Esc blind (`leaveRemoteMenu`, `:674-693`). With no window it sends nothing, because Esc would stop a turn.

Withdrawal: `withdraw(ref)` marks a queued message as crossed out. It will not be typed if not yet typed, and will get no Enter if already in the box; later sends wait while its text is still there (`:220-233`).

Nudges: `nextNudgeAction(state, activitySince)` returns `press` after a stuck nudge with no activity since, at most `NUDGE_MAX_PRESS_ONLY = 3` times, then `wait`; any activity resets to `type` (`:766-780`).

### 7.6 Screen readers used by submit (`providerAutomation.ts:664-771`)

- `isBoxRule(line)`: trimmed length at least 10, made only of U+2500 to U+257F and spaces, or matching `TITLED_RULE = /^[\u2500-\u257F]+ +[^\u2500-\u257F]{1,120}? +[\u2500-\u257F]+$/`, and containing at least 10 of `─ ━ ═`. The titled form exists because Claude Code draws a session title or a right-aligned label into the top border of its input box, and before that was handled no box was seen and every queued send was held for minutes.
- `inputBoxText(screen)`: the lines between the last two box rules; or the OpenCode box when its foot is below the last rule; null when fewer than two rules.
- `boxHoldsTail(raw, text, 'in'|'end')`: strips chrome `/[\u2500-\u257F\s>\u276F\u203A$#|]/g` from both, compares the last 24 chars; a collapsed paste marker counts as the message: `/\[Pasted(?:text|Content|~)\d+/i` (Claude `[Pasted text #1 +12 lines]`, Codex `[Pasted Content 1234 chars]`, OpenCode `[Pasted ~12 lines]`).
- `inputBoxEmpty(raw)`: nothing left after stripping chrome.
- `submitStillPending(screen, text)`: `true`/`false`, or `null` when there is no box.

### 7.7 Renderer-side conditions that still apply (from `docs/message-queue.md`, verified where noted)

Agent status `idle`; floor-wide auto-delivery not paused, or the message manually released; past `BOOT_GRACE_MS = 35000` after spawn (`useHive.ts:65`); `isTerminalAutomationSafe(ptyId)` (blocks: `exited`, `picker`, `draft`, `settling`); `FLUSH_COOLDOWN_MS = 4500` since the last delivery; a message that fails 3 writes is dropped with a console warning (`MAX_SEND_ATTEMPTS = 3`, `useHive.ts:1071`). The renderer's draft detection (keystroke counting corrected by reading the xterm buffer, one-directional) is documented in `docs/message-queue.md` sections 3 and 4 and belongs to the terminal document.

## 8. Provider automation: every place the app reads or answers a TUI

There is no single rule table that auto-answers prompts. `src/shared/providerAutomation.ts` holds submit encoding, context commands and screen readers; the behaviours that deal with first-run prompts are spread across other files. The full inventory:

| Prompt or state | How it is handled | Where |
|---|---|---|
| Claude bypass-permissions warning and folder trust dialog | not answered on screen; pre-accepted by editing `~/.claude/settings.json` and `~/.claude.json` before spawn | `src/main/config.ts:1268-1348`, section 10 |
| Codex directory trust | env `CODEX_NON_INTERACTIVE=1` and trust entries written into the per-agent `config.toml` | section 10, `src/shared/codexTrust.ts` |
| Codex hook trust | flag `--dangerously-bypass-hook-trust` | `hive.ts:1773` |
| Codex project `.codex` layers | the app's own approval card before spawn | section 10 |
| Cursor workspace trust | flag `--trust` (part of the auto flag) | `agentProvider.ts:604` |
| Pi folder trust | flag `--approve`; tool approval inside the extension | `agentProvider.ts:528` |
| Grok theme prompt / dark default | env `GROK_THEME` | section 10 |
| OpenCode / Crush light theme | per-agent config (`theme: system`, `transparent: true`) | `hive.ts:4024-4105` |
| Sign-in prompts (URL, device code, "press Enter to open browser") | read off the PTY stream by regex and shown in an app dialog; the app types nothing unless the person acts | `src/shared/cliLogin.ts`, `src/main/cliLoginWatcher.ts`, section 9.F.4 |
| Claude `/remote-control` menu | one Esc when `/Esc to continue/` is on screen | `ptySubmit.ts:119`, `:674-712` |
| Any permission prompt or menu while the app wants to type | never answered; typing is held | `promptOnScreen`, below |
| Codex not at its chat prompt | typing is held; logged `codex-screen-held`, and `codex-screen-stuck` after 5 minutes | `src/shared/codexScreen.ts`, section 10 |

Patterns for "a prompt that asks the person is on screen" (`ASK_ON_SCREEN`, `providerAutomation.ts:527-534`), tested against at most the last `ASK_ROWS = 12` non-empty lines below the last box rule (or the last 12 lines when there is no rule):

```
/\bDo you want to\b[^?]*\?/i
/\b(?:enter to (?:select|confirm|continue|choose)|esc(?:ape)? to (?:cancel|continue|exit|close|go back|dismiss))\b|\u2191\/?\u2193 to (?:navigate|select|move)\b/i
/\bWould you like to (?:run|make|apply|allow)\b|\bAllow command\?|\bpress enter to confirm or esc to cancel\b|\bYes, proceed\b/i
```

These exist because of a recorded incident: an automated trigger's Enter approved a sub agent's permission prompt that had been waiting three hours, and the trigger's own text was lost.

Context commands typed by the app (`CONTEXT_COMMANDS`, `providerAutomation.ts:42-144`):

| Engine | compact | clear | compact takes focus text |
|---|---|---|---|
| claude | `/compact` | `/clear` | yes |
| codex | `/compact` | `/clear` | no |
| grok | `/compact` | `/new` | no (docs say yes; measured no on 1.0.70) |
| kimi | `/compact` | `/clear` | yes |
| gemini | `/compress` | `/clear` | no |
| qwen | `/compress` | `/clear` | yes |
| opencode | `/compact` | `/new` | no |
| pi | `/compact` | `/new` | yes |
| antigravity | none | `/clear` | n/a |
| crush, copilot, cursor, custom | none | none | n/a |

`clearCommandForProvider(provider, message)` lets a non-empty user message replace the clear command entirely. `remoteControlCommandForProvider` returns `/remote-control [name]` for Claude only. The table's own comment notes that `src/shared/codexCommands.ts` lists `/clear` but not `/compact`, contradicting the binary.

Sections 9 to 11 follow: environment and install, Codex/Claude/Grok/proxy detail, then models, MCP and skills.

## 9. Environment, platform fixes, install, Node, sign-in, exit rules

### A. Environment construction and PATH resolution

All paths below are relative to the root of the Munder Difflin repository.

#### A.1 The child environment (`src/main/ptyEnv.ts`)

`buildPtyEnv(parentEnv, userPath, agentEnv?, platform = process.platform): Record<string,string>` (ptyEnv.ts:46-103) is a pure function. It is the only place a PTY child's environment is assembled; `PtyManager.spawn` calls it (pty.ts:903) and so does `PtyManager.childEnv` (pty.ts:619-625), which the sign-in status check uses so that a helper process sees exactly what the agent sees.

Three layers, later wins:

1. **Inherited `process.env`, filtered** (ptyEnv.ts:56-74):
   - `undefined` values dropped.
   - Any key matching `/^CLAUDE(CODE|_)/` is dropped (ptyEnv.ts:30, 65) unless it is in the keep set `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX` (ptyEnv.ts:39-44). Reason given in the comment: the app is often started from inside a Claude Code session (`npm run dev`), and an inherited `CLAUDE_CODE_CHILD_SESSION` makes every agent silently stop saving transcripts, which breaks `--resume` (ptyEnv.ts:12-29). The strip is by prefix because a name list went stale. `CLAUDES_HOUSE` and `ANTHROPIC_API_KEY` survive (test/pty-env.test.cjs:71-75).
   - When `parentEnv.npm_lifecycle_event` is a string (dev build started by `npm run`), every `npm_*` key and `INIT_CWD` are dropped (ptyEnv.ts:62, 66). Reason: `npm_config_prefix` makes nvm print an incompatibility warning in every agent terminal. An exported upper-case `NPM_CONFIG_*` is kept (the regex is case-sensitive `/^npm_/`).
   - On `win32`, every key whose lower-case form is `path` is dropped (ptyEnv.ts:72), so the single `PATH` set in layer 2 is the only spelling the child gets.
2. **App defaults** (ptyEnv.ts:75-99): `PATH: userPath`, `TERM: 'xterm-256color'`, `COLORTERM: 'truecolor'`, `FORCE_COLOR: '1'`. On non-Windows only: `LANG: parentEnv.LANG ?? 'en_US.UTF-8'` and `LC_CTYPE: parentEnv.LC_ALL ?? parentEnv.LC_CTYPE ?? parentEnv.LANG ?? 'en_US.UTF-8'`. `LC_ALL` is deliberately not set. Reason: a Finder/Dock-launched Electron app inherits no locale, children run in C/POSIX, and macOS then decodes UTF-8 as Mac OS Roman (mojibake in the grid).
3. **Per-agent env** (`agentEnv`, ptyEnv.ts:101): spread last, so it overrides both the strip and the defaults (a deliberately set `CLAUDE_CODE_SESSION_ID` or `TERM` in `agentEnv` survives; test/pty-env.test.cjs:77-89). This is where `AGENT_ID`, `HIVE_ROOT`, per-agent CLI homes (`CODEX_HOME`, `PI_CODING_AGENT_DIR`, ...) arrive (spawnAgent.ts:470-480; set by the hive, out of this slice's scope).

`userPath` is not computed in ptyEnv.ts. `PtyManager` computes it as `withHiveRuntimeFallback(win32 ? process.env.PATH||'' : userShellPath(), env.HIVE_ROOT)` (pty.ts:796-799, 620-623). `withHiveRuntimeFallback` (pty.ts:25-32) appends `<HIVE_ROOT>/bin/runtime` to the END of PATH when that folder exists and is not already an entry. That folder holds the `hive-node` launcher (section E.3), so hooks find a Node even on a machine without one; appended last so a real system node wins.

#### A.2 Reading the login-shell PATH (`src/main/shellEnv.ts`)

Problem: a GUI-launched Electron app on macOS/Linux does not have the user's interactive-shell PATH (nvm, asdf, Homebrew), so a bare `claude` would ENOENT.

Module state (shellEnv.ts:14-28): `shellPath: string|null` (last good answer), `reading: Promise<string>|null` (read in flight), `readFailed`, `retryTimer`, `retryCount`, `generation` (bumped whenever the PATH in use may have changed), `readsStarted` (sequence number used to discard stale reads).

`readFromLoginShell(script, timeoutMs = SHELL_PATH_LIMIT_MS)` (shellEnv.ts:51-93):
- Spawns `process.env.SHELL ?? '/bin/zsh'` with argv `['-ilc', "printf %s __MD_SHELL_FENCE__; <script>; printf %s __MD_SHELL_FENCE__"]`, stdio `['ignore','pipe','pipe']` (shellEnv.ts:69-73). `-i` is required to pick up rc-file PATH edits.
- Output is taken only between the first and last occurrence of the fence string `__MD_SHELL_FENCE__` (shellEnv.ts:34, 56-60). Reason: rc files print things (a zsh session-restore plugin printing `Restored session: <date>` once became part of every agent's PATH).
- Resolves as soon as the closing fence is seen on stdout, without waiting for process close (an rc-started background job can hold the pipe open) (shellEnv.ts:84-88). stderr is drained with `.resume()`.
- On timeout: `SIGKILL` the shell, destroy both pipes, `unref()`, resolve `null` (shellEnv.ts:75-82). On spawn error or close without a fence: `null`.

`readShellPathOnce()` (shellEnv.ts:133-139) runs `printf %s "$PATH"`, trims, and rejects any value containing `\n` (multi-line means rc noise got through the fence).

Callers:

| Function | Behaviour | Ref |
|---|---|---|
| `shellPathReady(): Promise<string>` | For callers that can wait. win32: resolves `process.env.PATH`. Else: the in-flight read, or the stored PATH, or (after a failed read) the fallback immediately, or starts a read. One login shell per launch however many callers. | shellEnv.ts:167-173 |
| `userShellPath(): string` | Synchronous, never blocks. Stored PATH if known; otherwise kicks off a read in the background and returns `fallbackShellPath()`. | shellEnv.ts:219-225 |
| `refreshShellPath(): Promise<string>` | Forces a fresh login shell (clears failure/retry state), shares an in-flight read. Used by the Prerequisites panel. | shellEnv.ts:178-185 |
| `forgetShellLookups(): void` | `generation++`, then on POSIX starts a fresh read in the background. Called after an install ends or manual setup, because native installers (kimi, grok) add their bin folder to rc files. The previous PATH stays in use until the new one lands. | shellEnv.ts:194-201 |
| `shellPathGeneration(): number` | Cache-invalidation token for lookups made on an older PATH (pty.ts, memory.ts, hive.ts). | shellEnv.ts:205 |
| `fallbackShellPath(env)` | `env.PATH` entries followed by `commonBinDirs(HOME)`, de-duplicated, never stored as the answer. | shellEnv.ts:97-106 |

Failure and retry (shellEnv.ts:108-160): a failed current read logs once (`[shell] the login shell gave no PATH within 10 s; agents start with the fallback PATH...`), sets `readFailed`, and schedules background retries at `RETRY_DELAYS_MS = [5_000, 30_000, 120_000]` (three attempts, then it gives up until something calls `refreshShellPath`/`forgetShellLookups`). A read superseded by a newer one lands its value only if there is no PATH at all yet (shellEnv.ts:149). `land()` bumps `generation` only when the value actually changed (shellEnv.ts:125-131).

`commonBinDirs(home)` (shellEnv.ts:211-213), POSIX fallback folders in order: `/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`, `~/.claude/local`, `~/.volta/bin`, `~/.kimi-code/bin`, `~/.grok/bin`.

Startup wiring (index.ts:286-299): `void shellPathReady()` fires at module load. `launchEnvReady()` awaits `shellPathReady()` and, if the PATH generation changed since the hive-node launcher was last written, calls `hive.refreshNodeLauncher()`. Every agent start awaits `launchEnvReady()` first (spawnAgent.ts:172; index.ts:4577, 4751, 7143), so the worst case added to the first spawn is the 10 s shell limit.

#### A.3 Command resolution

`isSafeCommandName(command)`: `/^[A-Za-z0-9._+-]+$/` (shellEnv.ts:256-258). Anything else is never resolved against PATH and never reaches a shell or `where`.

`findCommandOnPath(command, pathValue)` (shellEnv.ts:232-245): walks PATH entries in order, skips empty and non-absolute entries, returns the first `join(dir, command)` that `statSync().isFile()` and passes `accessSync(X_OK)`. No shell. (Before 0.5.5 every lookup booted a blocking login shell; comment at shellEnv.ts:227-231.)

There are three resolvers with overlapping logic:

1. `shellEnv.resolveCommand(command): string` (shellEnv.ts:354-378), synchronous, returns the input unchanged on a miss. Used for headless children (spawnAgent.ts:15 imports it as `resolveCliCommand`). Contains `/` or `\` → passthrough. win32: `spawnSync('where',[command],{timeout:3000})`, first stdout line if it exists, then `windowsFallbackCandidates`. POSIX: `findCommandOnPath(command, userShellPath())`, then `commonBinDirs`.
2. `shellEnv.resolveCommands(commands): Promise<Map<string,string|null>>` (shellEnv.ts:329-352), async batch for the Prerequisites panel. win32: `execFile('where',[cmd],{timeout:3000})` per name in parallel. POSIX: one `refreshShellPath()` then a directory walk per name. Then the same fallback folders. Written for issue #446 (a synchronous login shell per binary froze the main process for about 5.6 s).
3. `PtyManager.resolveCommand(command): {path, found}` (pty.ts:662-720), the one spawn and install detection use (`isCommandAvailable`, `commandPath`, pty.ts:635-646). Differences from (1):
   - Caches positive hits only, keyed by command, valid while `gen === shellPathGeneration()` and `existsSync(path)` (pty.ts:662-673). Negatives are deliberately not cached so a just-installed binary is seen.
   - win32: takes ALL lines of `where` output and picks the first whose extension is in `PATHEXT` (default `.COM;.EXE;.BAT;.CMD`) and which exists (pty.ts:692-705). Reason: `where` often lists an extensionless npm shim (a POSIX sh script) first. Resolver (1) takes the first line blindly, so the two can disagree on Windows.
   - A path-shaped input returns `found: existsSync(command)`.
   - `forgetLookups()` (pty.ts:630-633) = `forgetShellLookups()` + clear the cache.

`windowsFallbackCandidates(command, env)` (shellEnv.ts:287-313), in order:
```
%APPDATA%\npm\<cmd>.cmd
%APPDATA%\npm\<cmd>
%LOCALAPPDATA%\Programs\claude\<cmd>.exe
%USERPROFILE%\.claude\local\<cmd>.cmd      (USERPROFILE ?? HOME)
%USERPROFILE%\.claude\local\<cmd>
```
then provider-specific entries from `WINDOWS_FALLBACK_LOCATIONS` (shellEnv.ts:269-275), currently one: for command `agy` (matched after stripping `.exe` and lower-casing) → `%LOCALAPPDATA%\agy\bin\agy.exe`. The provider entry is added only when `LOCALAPPDATA` is an absolute Windows path with a volume or UNC root (`isAbsoluteWindowsPathWithVolume`, shellEnv.ts:277-283); a missing, relative or POSIX-style root adds nothing. Pinned by test/windows-command-fallback.test.cjs (order preserved for codex/opencode/claude; `agy` is not mapped to an `antigravity.cmd`; spaces and Unicode in `LOCALAPPDATA` preserved).

Note the generic candidates are built by string interpolation with possibly empty env vars, yielding relative-looking paths like `\npm\claude.cmd` that are then `existsSync`-checked (shellEnv.ts:291-300). Harmless in practice, but only the provider additions "fail closed".

### B. Windows process launch: `.cmd` shims and the cmd.exe fallback

Code lives in `src/main/pty.ts` (the PTY manager proper is documented elsewhere; this section covers only the Windows command-line handling).

Constraint: node-pty on Windows calls `CreateProcess`, which can run only `.exe`/`.com`. npm-installed CLIs are `.cmd` shims. In `PtyManager.spawn` (pty.ts:801-893): `needsCmd = win32 && !(resolved ends with .exe or .com)`. Three branches:

1. **`opts.shellScript` set** (installer, login, manual setup scripts): win32 → `file = process.env.ComSpec || 'cmd.exe'`, args as ONE STRING `/d /s /c "<script>"` (pty.ts:834-836). POSIX → `process.env.SHELL || '/bin/sh'` with `['-lc', script]` (pty.ts:838-839). Note `-lc` (login, non-interactive), not `-ilc`: PATH is already injected, and `-i` would dump rc-file noise into the install terminal. Hence the rule that install scripts contain no double quotes on Windows.
2. **Shim decoded** (`resolveWindowsShimSpawn`, pty.ts:740-782): spawn the shim's real interpreter (or native exe) with an argv ARRAY, so node-pty's `argsToCommandLine` does CRT escaping and no shell parses the line. Steps: if `resolved` ends `.cmd`/`.bat` use it, else use `<resolved>.cmd` if it exists (an extensionless npm shim is an sh script; npm always writes a `.cmd` sibling); `statSync` must be a file ≤ 8192 bytes; `parseNpmCmdShim`; the target script must exist; if `interpreter === null` spawn the exe directly; else resolve the interpreter via `resolveCommand` and require it to end `.exe`/`.com` (if `node` itself resolves to a `.cmd`, e.g. the app's own `hive-node.cmd` appended to PATH, give up). Any failure → `null` → branch 3. Spawn args: `[script, ...args]` or `[...args]` for a direct exe (pty.ts:854-857).
3. **cmd.exe fallback** (pty.ts:859-892): `file = ComSpec || 'cmd.exe'`, args = `buildCmdCommandLine(resolved, args)` as a string. Logs a `console.warn` naming the undecodable target and whether any arg contains `\n`.

`buildCmdCommandLine(resolved, args): string` (pty.ts:160-172): each token has `"` replaced by `\"`, and is wrapped in double quotes if it matches `/[ \t"&|^<>()%!]/`; tokens joined by a space; result `/d /s /c "<inner>"`. `/s` strips exactly the outer pair, `/d` skips AutoRun. Passed to node-pty as a string so it is not re-escaped (#55: a `C:\Program Files\...` target used to split on the space).

Why branch 2 exists (pty.ts:131-153, 195-244): cmd.exe has no backslash escape, treats CR/LF as a statement separator before quoting, reads `(`/`)` as block delimiters, and caps a line near 8191 characters. The hive protocol prompt is one argument of about 6.1k characters, 11 lines, 62 parentheses. Through cmd.exe it was truncated at its first newline: every npm-installed agent CLI on Windows started and looked healthy but never received the hive protocol, so agents never messaged each other. Claude appeared to work only because a native `claude.exe` skips cmd.exe. Through `CreateProcess` directly the limit is 32767 and a newline inside a quoted CRT argument is an ordinary character.

`parseNpmCmdShim(shimPath, content): NpmShimTarget | null` (pty.ts:246-348), pure, uses `path.win32` so it is testable on any host:
```ts
interface NpmShimTarget { interpreter: string | null; scriptPath: string }
```
- Refuses content > 8192 chars or containing `\0`; refuses when `win32.dirname(shimPath)` is empty or `.`.
- `expand(raw)`: replaces `/%~dp0%?|%dp0%/gi` with `<dir>\`; any remaining `%` → null; collapses repeated separators (preserving a UNC `\\` prefix); must be `win32.isAbsolute`; `win32.normalize` (so `..` is resolved).
- Collects `_prog` values with `/^\s*@?SET\s+"?_prog=([^"\r\n]*)"?/gim`.
- The exec line is the LAST line containing `%*`. Takes the quoted tokens (`/"([^"]*)"/g`) before the last `%*`; the last is the script.
- Two or more quoted tokens: the second-to-last is the program; any non-whitespace between program and script (interpreter flags from a shebang) → null.
- One quoted token with nothing before it (after stripping a leading `@`): a direct-executable shim; target must match `/\.(exe|com)$/i` → `{interpreter: null, scriptPath}`. This is the `opencode-ai` shape (`"%dp0%\..\opencode-ai\bin\opencode.exe" %*`).
- One quoted token preceded by exactly one bare word: classic ELSE arm (`node "<script>" %*`).
- Program `%_prog%` → the SET value with no `%`, `\` or `/` in it (the bare PATH arm), else the last SET value.
- Interpreter = basename, `.exe` stripped, lower-cased; must be in `{'node','bun','deno'}` (pty.ts:189). Script must match `/\.(?:c|m)?js$/i` (pty.ts:192). The interpreter is returned bare and re-resolved on PATH on purpose.

Shapes handled: modern cmd-shim ≥4 (dp0 variable + `_prog`), classic npm 5/6 IF/ELSE, ancient single line. Pinned by test/win-cmd-shim.test.cjs (also: LF-only content parses the same as CRLF; bun and deno accepted, others refused; flags between program and script refused; a direct shim pointing at a non-executable refused).

### C. node-pty install-time fixes (`tools/`)

Both run from `package.json:18`: `"postinstall": "electron-rebuild -f && node tools/ensure-pty-perms.cjs && node tools/patch-node-pty-conpty.cjs"`. Neither is referenced in `electron-builder.yml` (unverified whether packaging has an equivalent step; the packaged app relies on the state of `node_modules` at build time).

#### C.1 `tools/ensure-pty-perms.cjs` (macOS/Linux)

- No-op on win32 (line 25) and when `node_modules/node-pty` is absent.
- node-pty on POSIX does not exec the target directly; it execs a `spawn-helper` binary next to the loaded native module. Its loader looks in `build/Release`, `build/Debug`, then `prebuilds/<platform>-<arch>`. In some installs the helper inside `prebuilds/` has mode 644; `pty.fork` then fails with `posix_spawnp failed` on every spawn. `electron-rebuild` writes a correct copy under `bin/<runtime>-<abi>/`, which node-pty's loader never reads.
- The script collects `build/Release`, `build/Debug`, every child of `prebuilds/` and every child of `bin/`, and for each `spawn-helper` whose mode lacks any of the three execute bits does `chmodSync(helper, mode | 0o755)` (lines 32-48). Wrapped in try/catch; never fails `npm install`.

#### C.2 `tools/patch-node-pty-conpty.cjs` (Windows)

- No-op off win32 and when `node_modules/node-pty/lib/conpty_console_list_agent.js` is absent.
- node-pty forks that file to enumerate console processes when a pty is killed or exits. If the child's console is already gone (an agent CLI that manages its own console and exits fast; the comment names Antigravity's `agy`), `getConsoleProcessList(shellPid)` throws `AttachConsole failed` uncaught in the forked helper, which cascaded into a whole-app crash (exit 255).
- Idempotent text patch: only applies when the file still contains the literal `var consoleProcessList = getConsoleProcessList(shellPid);`. Replaces it with `var consoleProcessList = [];` followed by `try { consoleProcessList = getConsoleProcessList(shellPid); } catch (e) { consoleProcessList = []; }`, and wraps `process.send({ consoleProcessList: consoleProcessList });` in `try { ... } catch (e) { /* parent gone */ }` (lines 24-37).
- Consequence noted in pty.ts:1163-1165: with the patch, a failed enumeration means conpty's own kill kills nothing, so on quit `PtyManager.killAll` runs `taskkill /T /F` synchronously per session before `proc.kill()`.

#### C.3 Process-tree kill (`src/main/procKill.ts`)

- `KILL_GRACE_MS = 4_000`.
- `hardKillTree(pid)`: win32 `spawnSync('taskkill',['/pid',pid,'/T','/F'],{timeout:10_000})`; POSIX `process.kill(-pid,'SIGKILL')` (the pty child is a session leader, so its group covers descendants), falling back to the single pid.
- `ensureKilled(pid, graceMs)`: win32 → unref'd timer then `hardKillTree`. POSIX → snapshot group members with `ps -axo pid=,pgid=,lstart=` (2 s timeout), wait, re-snapshot, and sweep only if `shouldSweep(before, after)`: true when either snapshot is null (ps failed), false when the group is now empty, true only if a member with the same pid AND same start time survives. Reason (procKill.ts:64-76): after the group dies the kernel can recycle the pid as the pgid of an unrelated group within the 4 s grace, and a delayed `kill(-pid)` killed an innocent process (seen 2026-08-30).
- Applied on explicit kills only, never on a natural exit (an agent may have intentionally left a dev server running).
- Test (test/proc-kill.test.cjs): a real `sh -c 'trap "" HUP; sleep 60 & wait'` detached tree must be fully reaped; win32 is a smoke import only.

### D. CLI install ladder

#### D.1 Install metadata per engine (`src/shared/agentProvider.ts`)

`installInfoForProvider(provider, platform)` (agentProvider.ts:816-828) returns `{ command?, nativeCommand?, label, docsUrl? }` from the preset's `installCommand` (always an `npm install -g ...` line) and `nativeInstallCommand: {posix, win32}` (a node-free vendor installer). All are hardcoded constants; the Windows forms must contain no double quote (agentProvider.ts:150-161).

| Engine | `installCommand` (npm rung) | Native posix | Native win32 | Ref |
|---|---|---|---|---|
| claude | `npm install -g @anthropic-ai/claude-code` | `curl -fsSL https://claude.ai/install.sh \| bash` | `powershell -c irm https://claude.ai/install.ps1 ^\| iex` | :187-193 |
| codex | `npm install -g @openai/codex` | none | none | :248 |
| grok | none | `curl -fsSL https://x.ai/cli/install.sh \| bash` | `powershell -c irm https://x.ai/cli/install.ps1 ^\| iex` | :276-279 |
| kimi | none | `curl -fsSL https://cdn.kimi.com/kimi-code/install.sh \| bash` | `powershell -c irm https://cdn.kimi.com/kimi-code/install.ps1 ^\| iex` | :308-311 |
| gemini | `npm install -g @google/gemini-cli` | none | none | :337 |
| antigravity | none | `curl -fsSL https://antigravity.google/cli/install.sh \| bash` | `powershell -c irm https://antigravity.google/cli/install.ps1 ^\| iex` | :358-361 |
| qwen | `npm install -g @qwen-code/qwen-code@latest` | none | none | :392 |
| opencode | `npm install -g opencode-ai@latest` | `curl -fsSL https://opencode.ai/install \| bash` | `choco install opencode -y` | :449, 463-466 |
| crush | `npm install -g @charmland/crush` | none | none | :511 |
| pi | `npm install -g --ignore-scripts @earendil-works/pi-coding-agent` | none | none | :552 |
| copilot | `npm install -g @github/copilot` | none | none | :585 |
| cursor | none | `curl https://cursor.com/install -fsS \| bash` | `irm https://cursor.com/install?win32=true \| iex` | :621-624 |
| custom | none | none | none | :629 |

(The `\|` above is a literal `|`.) Oddity: cursor's win32 native command is bare PowerShell syntax (`irm ... | iex`) with an unescaped `|` and a `?`, but the script runner on Windows is `cmd.exe /d /s /c`. Every other win32 native command uses `powershell -c ... ^| iex`. As written the cursor line would be parsed by cmd.exe as a pipe from an unknown `irm` command. Unverified on a real Windows machine; it looks like a bug.

#### D.2 Choosing the rung (`src/main/cliInstall.ts`)

```ts
type InstallRungKind = 'npm' | 'node-then-npm' | 'native' | 'manual';
chooseInstallRung(info, npmAvailable, nodeInstaller?) : { command?: string; kind; nodeMissing: boolean }
```
Order (cliInstall.ts:63-72):
1. `info.command && npmAvailable` → `npm`, run `info.command`.
2. `info.command && nodeInstaller` → `node-then-npm` (install Node LTS first, then the npm line), `nodeMissing: true`.
3. `info.nativeCommand` → `native`.
4. otherwise `manual` (nothing is run).

`node-then-npm` ranks above `native` by a founder decision of 2026-08-07 (cliInstall.ts:54-59): a machine given only the node-free Claude installer still has no runtime for MCP servers, hooks or other providers. Consequence: for claude and opencode, the native installer is used only when npm is unusable AND nodejs.org could not be reached or has no artifact for the platform. For grok/kimi/antigravity/cursor (no npm line) rungs 1-2 never apply, so native is always used.

`npmAvailable` is computed by the caller (spawnAgent.ts:248-250): `ptyManager.isCommandAvailable('npm') && nodeIsUsable(detectNodeVersion(ptyManager.commandPath('node')))`. An npm whose Node major is below 20 counts as unavailable. `resolveNodeInstaller()` is called only when `npmAvailable` is false (spawnAgent.ts:254).

#### D.3 Detection and the pre-spawn flow (`src/core/spawnAgent.ts:226-316`)

- `bin = opts.command.trim().split(/\s+/)[0]`.
- If `bin` is set, `!opts.noAutoInstall`, and `!ptyManager.isCommandAvailable(bin)`:
  - Without `opts.installNow`: nothing runs. `describeMissingCli(...)` builds a `CliMissingState`, it is stored in `pendingCliMissing` and sent to the renderer, and the spawn returns `{ ok: true, cwd, cliMissing: state }` (spawnAgent.ts:261-267). The terminal draws a card with the exact command and one button.
  - With `installNow` (IPC `pty:installCli`, index.ts:4746): a PTY is spawned with `shellScript: buildMissingCliScript(...)` and `command: bin` recorded for display only. If the rung has a command, `pendingInstallRelaunch.set(id, {opts, owner, bin, rung})` arms the continuation; with `opts.guidedSetup` a `CliSetupState {phase:'installing', loginCommand:null}` is stored and sent.
- This runs before worktree, hive and engine-flag setup, so the installer PTY is not mapped to an agent and its exit tears down nothing.
- A spawn whose CLI is present (or `noAutoInstall`) deletes any stale `pendingCliMissing` card for that id (spawnAgent.ts:240).

`CliMissingState` (src/shared/cliMissing.ts:19-40):
```ts
{ provider; label; bin; rung: 'npm'|'node-then-npm'|'native'|'manual';
  command: string|null;        // what Install runs; null on manual
  manualCommand: string|null;  // npm line to paste, manual rung only
  nodeMissing: boolean; nodeVersion?: string; docsUrl?: string;
  failed?: { exitCode: number; tail: string } }
```
`cliMissingAction(s)`: `manual` → `'check'`; `failed` → `'retry'`; else `'install'`. `installerTail(tail, keep=8)` strips ANSI with `/\x1b\[[0-9;?]*[A-Za-z]/g`, drops blank lines, keeps the last 8.

Install exit handling (index.ts:1845-1907):
- On exit code 0: `ptyManager.forgetLookups()` then `await launchEnvReady()` (fresh login-shell PATH, up to 10 s) before re-checking the binary. A zero exit alone is not proof (install into a prefix not on PATH; a Windows script cannot carry the installer's exit code).
- `installEndStillWanted({armed, armedNow, guided, setupPhase})` (cliSetup.ts:42-51): false if the armed entry was replaced or removed during the wait, or a guided setup is no longer in phase `installing` (the person pressed Stop/Restart or went manual).
- Success (`exitCode === 0 && isCommandAvailable(bin)`): unguided (a worker hired by the orchestrator, a voice hire) → send `pty:relaunch:<id>` and re-run `spawnAgentCore({...opts, noAutoInstall: true})` at once. Guided → state `{phase:'signin', loginCommand: loginCommandLine(bin, provider)}` and `runLoginStep(id)`; the agent starts only when the person presses "Setup complete, start agent".
- Failure: `pendingCliMissing` state gets `failed: {exitCode: exitCode || 1, tail: installerTail(info.tail)}` and the card returns with "Try again".
- `pendingInstallRelaunch` is deleted before acting, so installs cannot loop; the relaunch carries `noAutoInstall`.

#### D.4 The generated scripts

`buildMissingCliScript(bin, provider, npmAvailable, platform, nodeInstaller?)` (cliInstall.ts:82-225):
- `safeBin = (bin || provider).replace(/[^A-Za-z0-9._-]/g, '') || provider`. This is the only user-derived value in the script (test: a binary name `x'; rm -rf /; echo '` cannot inject).
- win32: one line, parts joined with ` & `, no double quotes, parentheses in echo text escaped as `^(`/`^)`, no `if errorlevel` around the CLI install (so the script's exit code is not the installer's; a combined success/failure hint is printed).
- POSIX: newline-joined statements, single-quoted echo text, no `!`. After the install command: `__clirc=$?`, prints `[done] Installed...` or `[x] Install exited with code $__clirc...`, ends with `exit $__clirc` (added because the trailing echo used to make every install exit 0).
- Manual rung: prints instructions only.

`buildLoginScript(binPath, args, label, platform)` (cliInstall.ts:235-260): args sanitised with `/[^A-Za-z0-9._-]/g`; POSIX runs `'<binPath>' <args>` with single-quote escaping; win32 runs the bare binary NAME (assumes the install put it on PATH).

`buildManualSetupScript({reason:'install'|'signin', label, binName, shown, exec}, platform)` (cliInstall.ts:280-331): echo text sanitised with `/[^A-Za-z0-9 ._@/:+=|^\u00b7-]/g`. Runs the install command (`install`) or the quoted CLI binary (`signin`), then leaves the person in a shell: POSIX `exec "${SHELL:-/bin/sh}" -il`; win32 a trailing `cmd`.

### E. Node.js install and the `hive-node` launcher

#### E.1 `src/main/nodeInstall.ts`

- `NODE_FLOOR_MAJOR = 20` (line 24). `nodeMajor(v)` parses `/^v?(\d+)\./`. `nodeIsUsable(v)` = major ≥ 20. A Node at or above the floor is never touched.
- `detectNodeVersion(nodePath, probe)`: `execFileSync(nodePath, ['--version'], {timeout: 5000, stdio: ['ignore','pipe','ignore']})`; null on any failure or if the output does not match `/^v?\d+\./`. Note this is a synchronous exec on the main process (up to 5 s) at spawn time when a CLI is missing, and in `hive.systemNode()`.
- `pickLatestLts(index)`: first entry of `https://nodejs.org/dist/index.json` with a truthy `lts` (not `index[0]`, which is the current/odd line).
- `nodeArtifactFor(version, platform, arch)`: darwin → `node-<v>.pkg` (universal, kind `pkg`); win32 → `node-<v>-<arm64|x64>.msi` (kind `msi`); linux → `node-<v>-linux-<arm64|x64>.tar.xz` (kind `tar`), null for other arches; other platforms null. Names are derived, not read from `index.json`'s `files`, because that array omits `win-arm64-msi` and mislabels the universal pkg.
- `shaFor(shasums, file)`: line regex `/^([0-9a-f]{64})\s+(\S+)\s*$/`, exact filename match.
- `resolveNodeInstaller(platform, arch, fetchImpl)`: fetches `index.json` and `<DIST>/<v>/SHASUMS256.txt`, each with `AbortSignal.timeout(6000)` (so up to 12 s inside a spawn). Returns `NodeInstaller {version, npmVersion?, file, url, sha256, kind}` or null on any failure, including a missing digest.
- `buildNodeInstallScript(installer, platform): string[]`:
  - POSIX: `mktemp -d`; `curl -fSL --progress-bar <url> -o "$__f"`; verify with `echo "<sha>  $__f" | shasum -a 256 -c -` (darwin) or `sha256sum -c -` (linux); install with `sudo installer -pkg "$__f" -target /` (darwin) or `sudo tar -xJf "$__f" -C /usr/local --strip-components=1` (linux); `rm -rf "$__tmp"`; `PATH=/usr/local/bin:$PATH; export PATH`. Each step aborts the script with `exit 1`. The user types their password in the same terminal.
  - win32: `curl -fSL <url> -o %TEMP%\<file>`; `certutil -hashfile <f> SHA256 | findstr /i /c:<sha> >nul`; `msiexec /i <f> /passive /norestart`; `set PATH=%ProgramFiles%\nodejs;%PATH%`; each followed by `if errorlevel 1 exit /b 1`. Caveat: these parts are joined with ` & ` on a single `cmd /c` line (cliInstall.ts:148). In cmd.exe, `%PATH%` on a single line is expanded when the line is parsed, so the `set PATH=` uses the correct old value, but the subsequent `npm install -g ...` is looked up with the new PATH at execution time (lookup uses the live environment), so this works; `if errorlevel` is evaluated at run time and also works. `exit /b 1` inside `cmd /c` ends the whole line. Unverified on a real machine.
  - The Linux tar rung writes Node into `/usr/local` with `sudo tar`, overwriting whatever is there (`bin`, `lib`, `include`, `share`, plus top-level `CHANGELOG.md`, `LICENSE`, `README.md` from the tarball).
- Tests (test/node-install.test.cjs): checksum verified before any elevation; the right hash tool per platform; the Windows script has no double quote; offline falls back and never fabricates an installer.

#### E.2 What the ladder does with it

`describeMissingCli` adds `nodeVersion` to the card on the `node-then-npm` rung (cliInstall.ts:37). The script banner says "Installing Node <version> (+ npm) first, straight from nodejs.org, checksum-verified."

#### E.3 `src/main/nodeLauncher.ts` — `hive-node`

Purpose: hooks and the hive CLI run with a bare PATH where an nvm/Homebrew node is invisible, so the app writes a launcher into `<HIVE_ROOT>/bin/runtime` (written by `hive.writeNodeLauncher`, hive.ts:982-1000).

`nodeLauncherBodies(execPath, systemNode, platform): { main, posix }`:
- POSIX, no system node: `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "<electron>" "$@"\n`.
- POSIX, with system node: `#!/bin/sh\nif [ -x "<node>" ]; then exec "<node>" "$@"; fi\n` + the Electron line. The baked node is re-checked on every run.
- win32 `main` (`hive-node.cmd`): `@echo off\r\nif not exist "<node>" goto electron\r\n"<node>" %*\r\ngoto :eof\r\n:electron\r\nset ELECTRON_RUN_AS_NODE=1\r\n"<electron>" %*\r\n`. `goto` is used instead of an `if ( )` block because a path like `Program Files (x86)` would close the block. A POSIX sh copy with forward slashes is also written beside it for Claude Code's Git Bash (#477).
- Reason a system node is preferred (#493): about 132 ms per call against 225 ms for Electron-as-node on Windows 11, and the launcher runs once per hook.

`findNodeOnPath(pathValue, platform)`: first existing `node` (`node.exe` on win32) in an absolute PATH entry; surrounding double quotes on an entry are stripped. `hive.systemNode()` (hive.ts:951-971) accepts it only if `nodeIsUsable(detectNodeVersion(node))`, cached per PATH generation. `launchEnvReady()` re-writes the launcher when the PATH generation changes.

### F. Sign-in: detection, the guided login step, and readiness

Four separate mechanisms exist. They do not share a state machine.

#### F.1 Login subcommands (`src/shared/cliSetup.ts:119-140`)

`providerLoginArgs(provider)`:

| Engine | Login argv |
|---|---|
| claude | `auth login` |
| codex | `login` |
| copilot | `login` |
| grok | `login` |
| kimi | `login` |
| cursor | `login` |
| opencode | `auth login` |
| gemini, qwen, antigravity, pi, crush, custom | none (`null`): sign in on first run, via config/env, or need an argument the app cannot choose |

`loginCommandLine(bin, provider)` → e.g. `copilot login` for display. Comment says these were verified against each CLI's `--help` on 24 Sep 2026.

#### F.2 Setup state (`CliSetupState`, cliSetup.ts:53-78)

```ts
{ phase: 'installing' | 'signin' | 'manual'; provider; label;
  loginCommand: string | null;
  signedIn?: boolean;                       // only ever set true
  login?: 'running' | 'done' | 'failed';
  manual?: { reason: 'install' | 'signin'; command: string };
  cause?: 'exit'; authLine?: string }
```
Gates: `setupCanStart(s)` = phase `manual`, or phase `signin` and (`loginCommand === null` or `login === 'done'` or `signedIn`). `setupCanStartAnyway(s)` = phase `signin` && `login === 'failed'` && !signedIn. `setupCanGoManual(s)` = phase `signin` && `login !== 'done'` && !signedIn.

`runLoginStep(id)` (index.ts:645-668) re-enters `spawnAgentCore` with `{noAutoInstall: true, isolate: false, resume: false, loginScript}` so the login runs with the agent's own environment (its per-agent CLI home). In `spawnAgentCore` (spawnAgent.ts:482-500): if the provider has a status command and it answers `signed-in`, return `{signedIn: true}` and the caller starts the agent at once; if `loginScript` is the empty string (no login command) return ok without a PTY; else spawn the script PTY, `loginWatcher.track`, and `watchSignIn` (poll every `SIGNIN_POLL_MS = 3000`, one check at a time, index.ts:616-635). `startAgentAfterSetup` kills the setup PTY, sends `pty:relaunch:<id>`, and spawns the agent with `noAutoInstall: true` (or `false` after manual setup, after `forgetLookups()`).

#### F.3 Readiness: the CLI's own status command (`src/main/cliReadiness.ts`)

`STATUS_ARGS`: claude `['auth','status']`, codex `['login','status']`, cursor `['status']`. No other provider has a check; everything else is `'unknown'`.

`checkSignedIn(provider, binPath, env, cwd, timeoutMs = 10_000): Promise<'signed-in'|'signed-out'|'unknown'>`: `spawn(binPath, args, {cwd, env, stdio:['ignore','pipe','pipe'], windowsHide:true})`, stdout/stderr each capped at 64 KiB, `SIGKILL` by pid on timeout. Never throws. Any error or timeout is `unknown`, never `signed-out`.

`readSignInStatus(provider, exitCode, stdout, stderr)` (ANSI stripped with `/\x1b\[[0-9;?]*[A-Za-z]/g`):
- claude: exit 0 → signed-in; exit 1 and stdout parses as JSON with `loggedIn === false` → signed-out; else unknown.
- codex: exit 0 → signed-in; exit 1 and some whole line (stdout+stderr) equals `Not logged in` → signed-out; else unknown.
- cursor: exits 0 either way. Non-zero → unknown. Exactly one non-empty line equal to `Not logged in` → signed-out. Any line matching `/^(\S+\s+)?Logged in as \S/` → signed-in. Matched against cursor-agent `2026.09.23-86fc751`.
- Copilot has no status command (checked against 1.0.88); a signed-out run is caught at exit instead (F.5).
- Rule: the app never touches the macOS keychain itself.

Also used by `engineModels` with `ptyManager.childEnv()` and `homedir()` (index.ts:1343-1345), i.e. with no agent-specific home.

Windows caveat: `checkSignedIn` spawns `binPath` directly with `child_process.spawn` and no `shell`. If `binPath` is a `.cmd` shim, Node refuses to spawn it without a shell (EINVAL since the 2024 CVE fix) and the result is `unknown`. Unverified, but nothing in cliReadiness.ts decodes shims.

#### F.4 Reading a login prompt off the terminal (`src/shared/cliLogin.ts`, `src/main/cliLoginWatcher.ts`)

Data shapes (cliLogin.ts:20-46):
```ts
type LoginKind = 'device-code' | 'browser' | 'paste-code' | 'api-key';
interface LoginPrompt { provider; kind; url?; trusted: boolean; code?; line: string; recipe: 'provider' | 'generic' }
interface LoginOutcome { outcome: 'success' | 'failure'; line: string }
type LoginEvent = { prompt: LoginPrompt } | { done: LoginOutcome };   // sent on IPC `pty:login:<id>`
```

`stripAnsi(s)` (cliLogin.ts:70): first replaces row moves `ESC [ <digits;> (H|f|d)` with `\n`, then removes all escapes (CSI `ESC\[[0-?]*[ -/]*[@-~]`; OSC to BEL or ST; DCS/SOS/PM/APC to ST; charset `ESC[()*+\-./]X`; any other two-byte escape), then turns `\r` into `\n`. The row-move rule and the `ESC ( B` rule were added because under tmux, agy's Google link arrived as rows each starting with `ESC ( B` and the URL was cut.

Shared regexes (cliLogin.ts:154-172, 316-317):
- `URL_RE = /https?:\/\/[^\s"'<>)\]]+/g`
- `CODE_RE = /\b([A-Z0-9]{4}-[A-Z0-9]{4,6})\b/g`
- `LOGIN_CONTEXT = /\b(sign in|signin|log in|login|logged in|authoriz|authent|device code|one[- ]time code|user_code|api key|paste (the|this) code|enter (the |this )?code)\b/i`
- `LINK_ROW = /^[A-Za-z0-9%&=._~:/?#@!$'()*+,;-]+$/`
- `SUCCESS = /\b(logged in|login successful|successfully (logged|signed) in|signed in as|authentication (complete|successful)|authenticated as|login complete|you are now logged in|you're all set|welcome back)\b/i`
- `FAILURE = /\b(login failed|authentication failed|authorization failed|code (has )?expired|token expired|access denied|login (was )?cancell?ed|could not (log|sign) in|not authorized|invalid (code|token|api key))\b/i`

Per-provider recipes (`RECIPES`, cliLogin.ts:206-288); `lastUrl`/`lastCode` take the last match in the window:

| Engine | Trigger | Result |
|---|---|---|
| codex | text matches `/auth\.openai\.com\/codex\/device/` | `device-code`, url fixed to `https://auth.openai.com/codex/device`, needs a code (else null) |
| codex | last URL matches `/auth\.openai\.com/` | `browser` |
| grok | last URL matches `/accounts\.x\.ai/` | `device-code`, only once a code is present |
| kimi | last URL matches `/kimi\.(ai\|com)\/code\/authorize_device/` | `device-code`, only once a code is present |
| cursor | last URL matches `/cursor\.com\/loginDeepControl/` | `browser` |
| copilot | text matches `/github\.com\/login\/device/` | `device-code`, url fixed to `https://github.com/login/device`, needs a code |
| copilot | last URL matches `/^https:\/\/github\.com\/login\/oauth\/authorize\?/` | `browser` |
| antigravity | `wrappedUrl(t, /https:\/\/accounts\.google\.com\//)` | `paste-code` if text matches `/paste (the \|this )?(authorization )?code\|enter (the \|this )?code/i`; else `device-code` if a code; else `browser` |
| opencode | text matches `/github\.com\/login\/device/` | `device-code` (needs code) |
| opencode | last URL matches `/opencode\.ai\|console\.anthropic\.com\|claude\.ai/` | `device-code` if a code, else `browser` |
| claude | text matches `/paste code here/i` | `paste-code`, url = last URL |
| gemini, qwen, crush, pi, custom | no recipe | generic only |

The antigravity and opencode recipes are marked in comments as originally not read from a transcript; antigravity was later verified against agy 1.5.1 in a 100-column pty (11 Nov 2026). The claude recipe is "documented; transcript to capture".

`wrappedUrl(t, start)` (cliLogin.ts:181-200) rejoins a URL a terminal broke into rows: finds the last line matching `start`; if the URL runs to the end of that line, appends each following non-blank row that matches `LINK_ROW`; the first row that does not match ends the URL; returns `undefined` while no terminating row has arrived (a partial link is never offered).

Generic reading (cliLogin.ts:292-301), only when `LOGIN_CONTEXT` matches: paste wording (`/paste (the |this )?code (here|below|into)|enter (the |this )?code (here|below|into)/i`) → `paste-code`; url+code → `device-code`; url → `browser`; `/api key/i` and the trimmed text ends with `:` or `>` → `api-key`. Generic prompts always have `trusted: false`.

Link trust (cliLogin.ts:77-152). `loginLinkToOpen(provider, url, {local?})` returns the parsed `href` or null:
- localhost / `127.0.0.1` / `[::1]`: only when `opts.local === true`, http or https.
- Otherwise must be `https:`, no explicit port, no username/password.
- `LOGIN_HOSTS_EXACT` (claude only: host `claude.com`, path prefix `/cai/oauth/`): exact host, path must start with the prefix and not match `PATH_WAY_OUT = /\.\.|%2e|%2f|%5c|;/i`.
- `LOGIN_HOSTS` (host equals or is a subdomain):
  - claude: `claude.ai`, `console.anthropic.com`, `platform.claude.com`
  - codex: `auth.openai.com`, `chatgpt.com`, `platform.openai.com`
  - grok: `accounts.x.ai`, `auth.x.ai`, `x.ai`
  - kimi: `kimi.ai`, `kimi.com`
  - gemini: `accounts.google.com`
  - antigravity: `accounts.google.com`, `antigravity.google`
  - qwen: `chat.qwen.ai`, `qwen.ai`
  - opencode: `claude.ai`, `console.anthropic.com`, `github.com`, `opencode.ai`
  - crush: `github.com`, `charm.land`
  - pi: `claude.ai`, `auth.openai.com`, `github.com`, `accounts.google.com`
  - copilot: `github.com`
  - cursor: `cursor.com`, `authenticator.cursor.sh`
  - custom: none
- `detectLoginPrompt` sets `trusted` only for a provider-recipe prompt whose URL passes this check. IPC `pty:loginAct` (index.ts:4722-4745): `open-link` requires `prompt.trusted && prompt.recipe === 'provider'` and opens the re-parsed href with `shell.openExternal`; `paste` strips control characters (`/[\u0000-\u001f\u007f]/g`) and writes `code + '\r'` to the PTY; `dismiss` ends the ask for good. The renderer never supplies the URL.
- Note: gemini, qwen, crush and pi have host lists but no recipe, so their links can never be `trusted` (the lists are dead data for those four).
- `LOGIN_KEY_BACKENDS = ['anthropic','openai','google','openrouter','groq']` (cliLogin.ts:340): the backends the api-key modal offers.

The watcher (`CliLoginWatcher`, cliLoginWatcher.ts:110-165). Fed every PTY data chunk via `ptyManager.setDataHook` (index.ts:309).
- `track(id, provider)` at spawn (login step: spawnAgent.ts:497; agent: spawnAgent.ts:798); `forget(id)` at teardown.
- `observe(id, data)`: stops after `WATCH_MS = 5 * 60 * 1000` from `track`. Keeps a plain-text window of the last `WINDOW_MAX = 6000` chars. If a prompt is showing, accumulates text after it and runs `detectLoginOutcome` (last matching line wins; success checked before failure per line); on an outcome emits `{done}` and stops only on success. Otherwise evaluates only when the chunk contains `\n`, calls `readLoginAsk`, and emits `{prompt}` when it differs from the current one by `kind`/`url`/`code` (`sameLoginPrompt`).
- `pastLogin(id)`: ends watching if no prompt is open. Called when a line is submitted to the PTY (`/[\r\n]/` on raw write, index.ts:4865; `/[\r\n]|\x1b\[13u/` on the other write path, index.ts:4921) and on any non-work hook event.
- `agentWorking(id)`: on a hook event in `WORK_EVENTS = {UserPromptSubmit, PreToolUse, PostToolUse, Stop}` (index.ts:940-945). Closes an open prompt by emitting `{done: {outcome: 'failure', line: ''}}` and ends watching. `SessionStart` and `Status` are excluded because a CLI may send them before sign-in.
- `dismiss(id)`: clears and ends.

API-error filter (cliLoginWatcher.ts:28-98), added 0.5.10 after a Gemini 401 line ("...login cookie... See https://developers.google.com/...") was offered as a sign-in:
- `API_STATUS = /\b(UNAUTHENTICATED|PERMISSION_DENIED|RESOURCE_EXHAUSTED|INVALID_ARGUMENT|FAILED_PRECONDITION|DEADLINE_EXCEEDED)\b/` (case-sensitive).
- `API_ERROR` (case-insensitive alternation): `\b(?:code|status|http(?:/\d(?:\.\d)?)?|error)["']?[\s:=(]*[45]\d\d\b`, `\b[45]\d\d\s+(?:unauthori[sz]ed|forbidden|too many requests|bad request|not found|internal server error|service unavailable|bad gateway|gateway timeout)\b`, `\bapi error\b`, `\binvalid authentication credentials?\b`, `\brequest had invalid\b`.
- `helpPage(url)`: host matches `/^(developers|docs|support|help)\./`, or is `cloud.google.com` or `ai.google.dev`, or the path matches `/\/docs?\//i`.
- `readLoginAsk(provider, window)`: a provider-recipe prompt is returned as is. Otherwise the generic reading is redone on `withoutApiErrors(window)` (error lines blanked) and dropped if `apiErrorAsk` says its link is a help page, sits on an error line, or is the wrapped remainder of one (the link row has no lead text and the previous non-blank line is an error line not ending in `.:!?`, or the lead is `See`/`See:`).

#### F.5 Sign-in offered after an early exit (`cliSetup.ts:142-214`)

`EARLY_EXIT_MS = 60_000`. `authFailureLine(tail, lines = 15)` strips ANSI/OSC and scans the last 15 non-empty lines bottom-up against `AUTH_FAILURE_RES`:
```
/no authentication information found/i
/\bnot (logged|signed) in\b/i
/\bplease (log ?in|sign ?in|login|authenticate)\b/i
/\b(run|use|try) [`'"]?[\w./-]+ (auth )?(login|signin)\b/i
/\bnot authenticated\b/i
/\bauthentication (is )?required\b/i
/\b401\b.*unauthori[sz]ed|unauthori[sz]ed.*\b401\b/i
/\b(invalid|missing|no) (api[ _-]?key|auth(entication)? token)\b/i
/\bapi[ _-]?key (is )?(not set|required|missing)\b/i
```
`offerSignInAfterExit({provider, exitCode, signal?, ranMs, tail})` → `{offer, line}`:
- `custom` → never.
- killed by signal → offer only if a line matched AND the run was early.
- non-zero exit → offer if early OR a line matched.
- zero exit → offer only if early AND a line matched.

Applied in the PTY exit handler (index.ts:1928-1934, 1993-2003) only for a person's agent (not the orchestrator, not a temp worker). A refused `--resume` takes priority (`freshOrSignIn`). The panel is `{phase:'signin', cause:'exit', authLine?}`; nothing restarts by itself. The tail is the PTY's retained 8192-byte output tail (`TAIL_MAX`, pty.ts:37).

`isPrintModeRun(provider, args)` (cliSetup.ts:223-226): `codex` with `args[0] === 'exec'`, or any arg equal to `-p`, `--print`, `--prompt`, or starting `--prompt=`/`--print=`. Used so a clean exit of a one-shot run is "finished", not "stopped".

### G. Tool status and engine availability

`readToolsStatus(memory): Promise<ToolStatus[]>` (src/main/toolsStatus.ts:24-64), IPC `tools:status` (index.ts:5697). Takes `toolCatalog()` rows, resolves every row's `bin` plus `mempalace` in ONE `resolveCommands` batch (one fresh login shell), and marks a row `found` when the resolved path is non-null, differs from the bare name, and exists. No binary is executed (several CLIs open a TUI when run bare). The `mempalace` row is built from the memory subsystem's status with `pinnedVersion`, `switchCommand` and a `detail` string. Each row gets `installCommand = spec.install.win32|posix`.

Engine rows come from the provider presets (src/shared/toolCatalog.ts:126-140): `id: 'engine:<provider>'`, `bin: defaultCommand`, `install.posix = installCommand ?? nativeInstallCommand.posix ?? ''` (same for win32), `essential: p.id === 'claude'`.

`classifyEngineAvailability(statuses, provider)` (src/shared/engineAvailability.ts:38-52): no row → `unknown`; `found` → `installed`; else `installs-on-first-run` if `installCommand` is non-empty, `not-installable` otherwise. `engineBlocksOnboarding` is true only for `not-installable`. Badges: `INSTALLED`, `INSTALLS ON FIRST RUN`, `NOT INSTALLED`.

Staleness found: `test/engine-availability.test.cjs:44` ("grok, antigravity and qwen are offered by the wizard but cannot install") FAILS against the current code (ran `node --test test/engine-availability.test.cjs`: 4 pass, 1 fail). grok and antigravity now have `nativeInstallCommand` and qwen has an npm `installCommand`, so all three classify as `installs-on-first-run`. With the current presets only `custom` (excluded from the catalog) lacks an installer, so `not-installable` is unreachable for built-in engines. Also note the catalog shows the npm line where both exist, but the ladder may actually run `node-then-npm` or `native`; the card built by `describeMissingCli` is the accurate one.

`orchestratorEngineOptions(cannotRunLabel)` (src/shared/engineOptions.ts:27-35): all presets except `custom`; selectable when `supportsModel && canReceiveInbox`; the rest listed disabled with the reason appended to the label.

`src/shared/engine.ts`: `ENGINE_NAME` and `ENGINE_MONOGRAM` are `Record<AgentProvider,string>` (claude `Claude Code`/`Cl`, codex `Codex`/`Cx`, grok `Grok`/`Gr`, kimi `Kimi Code`/`Ki`, gemini `Gemini CLI`/`Ge`, antigravity `Antigravity`/`Ag`, qwen `Qwen`/`Qw`, opencode `OpenCode`/`Oc`, crush `Crush`/`Cr`, pi `Pi`/`Pi`, copilot `Copilot`/`Cp`, cursor `Cursor`/`Cu`, custom `Custom`/`>_`). `modelLabel(provider, model, providers)` reads `modelCatalog.json`: empty model → label of the provider's entry with no `id` (the "CLI default" line) or null; known id → its label; unknown id → `tidyModelId` (text after the last `/`). An unset provider is treated as `claude`.

### H. Agent exit, liveness, restart rules

`src/shared/agentExit.ts`: `exitVerdict(exitCode, signal, printMode=false)`: a non-zero signal or non-zero exit code → `'crashed'`; otherwise `'finished'` if print mode, else `'stopped'`. node-pty reports `exitCode 0` for a signal death, so the signal is checked separately. `AgentExit = {verdict, exitCode?, signal?, at}`. A deliberate kill never reaches the exit handler because `ptyManager.kill()` deletes the session before node-pty's exit callback fires.

`src/shared/agentLive.ts`:
- Two registry flags since 0.5.8: `archived` (a person archived or stopped it; held back at next launch) and `stopped` (no terminal right now and nobody chose that; restored at next launch). `isLive(a) = !!a && !a.archived && !a.stopped` is the single check for breaker, broadcasts, wakes, routing and roster.
- Crash-loop guard: `QUICK_EXIT_MS = 2 * 60_000`, `QUICK_EXITS_TO_HOLD = 2`. `nextQuickExits(prev, ranMs)` = prev+1 if the run lasted under two minutes, else 0. `holdsRestore(n)` = n ≥ 2. `RestoreHold = 'crash-loop' | 'guardrail'`. Fed from index.ts:1977-1979 (`hive.noteEndedOnItsOwn`), skipped for temps, sign-in offers and refused resumes.
- `sweptByOldStartup(agents, godId, endedIn057, onFloor)` and `floorCardIds(roster)`: a one-time migration from 0.5.7, where a startup sweep set `archived` on every agent without a terminal. Archived non-god, non-temp agents (role not `temp`, id not starting `worker-`) that are still on the roster floor, or that 0.5.7 did not record as ended, become `stopped`.

`src/shared/agentRestart.ts`: `planAgentRestart(draft, resolved, provider, storedModel) → {command, model, conflict}`. `command = draft.trim() || resolved.trim()`; `conflict = commandEngineConflict(command, provider)` (a line for a different engine is refused); `model = modelInCommand(command, provider) ?? storedModel` (a `--model X` typed in the line becomes the stored model, because the restore path rewrites the stored model into the line).

`src/main/agentWorktree.ts`: `finalizeAgentWorktree(wtPath, origCwd, baseBranch, reason): Promise<{fate: 'removed'|'kept'|'remove-failed'; detail; branch?; refused?}>`. If `fateWithoutGit(reason) === 'keep'` (restart, revive) it touches nothing. Otherwise: unlink the app-linked `node_modules` (so it does not count as dirt), ask git `worktreeHasUnintegratedWork(wtPath, baseBranch)`, and if `normalAgentWorktreeFate(reason, {dirty, known})` says keep, re-link deps and keep; else `removeWorktree(origCwd, wtPath)`. "Unknown means keep" now actually fires because git reports `dirtyKnown`. (Rules themselves live in `src/shared/worktreeFate.ts`, outside this slice.)

`src/shared/commandLine.ts`: `tokenizeCommand(command)` splits with `/"([^"]*)"|'([^']*)'|(\S+)/g`, stripping quotes (no escape handling, no nested quotes; a token like `--model="A B"` becomes two tokens `--model=` is not handled: the regex would match `--model="A` as `\S+`). `joinCommandLine(parts)` wraps only parts containing whitespace in double quotes (no escaping of embedded quotes). Note that `spawnAgentCore` derives the binary with `opts.command.trim().split(/\s+/)[0]`, not `tokenizeCommand`, so a quoted binary path with spaces breaks detection.

### I. Boot gate, ports, dev switches, packaged-app restrictions

`src/shared/bootGate.ts`: `BOOT_WAIT_CAP_MS = 30_000`, `BOOT_SKIP_AFTER_MS = 3_000`. Input `{onboardingComplete, reconciled, reconnecting, restorable, autoRestore: 'idle'|'running'|'done', landed, elapsedMs, skipped}`. `bootSettled` is true when onboarding is not complete, or skipped, or elapsed ≥ cap; false while not reconciled, any agent reconnecting, restore running, or restore idle with restorable agents; else true. `bootRemaining = reconnecting + (autoRestore==='done' ? 0 : max(0, restorable - landed))`. `bootSkippable = !settled && elapsed ≥ 3 s`. The cap was raised from 20 s to 30 s because an 11-agent restore took about 15 s and a 14-agent one more than 20 s.

`src/shared/boundPort.ts`: `BoundPort {port?, movedFrom?}`; `boundPortLines(b)` returns `[{key:'boundPortMoved', port, from, warn:true}]` when the server moved off the configured port, `[{key:'boundPort', port, warn:false}]` otherwise, `[]` when not running. The configured port is never rewritten. (Applies to the Slack event and webhook servers; whether the hook server uses it is outside this slice.)

`src/shared/restoreSlow.ts`: `slowSpawnDelayMs(envValue, seq, packaged)`; env `MD_RESTORE_SLOW_MS`; returns 0 when packaged, when `seq < 1`, or when the value is not `/^\d+$/` and a positive safe integer; else `value * seq`. Used at spawnAgent.ts:783 to stagger spawns so the restore overlay can be observed in dev.

`src/main/packagedRoads.ts` (rules a packaged build enforces):
- `devRendererUrl(packaged, env)`: `env.ELECTRON_RENDERER_URL` only when not packaged.
- `debugSwitch({argv, execArgv, env, hasSwitch})`: returns the first debug switch name found in `argv.slice(1)`, `execArgv`, `NODE_OPTIONS` (split on whitespace), then `hasSwitch` for the Chromium list. Chromium: `remote-debugging-port`, `remote-debugging-pipe`, `remote-debugging-address`, `remote-debugging-targets`. Node: `inspect`, `inspect-brk`, `inspect-brk-node`, `inspect-port`, `inspect-wait`, `inspect-publish-uid`, `debug`, `debug-brk`, `debug-port`. Evaluated only when `app.isPackaged` (index.ts:191); a packaged app refuses to start with one (handling is in index.ts, not read here).
- `floorFoldersAllowed(args, mainUserData, realpath)`: a packaged app opens a secondary "floor" only when `realpath(sharedDir) === realpath(userData)` and the data dir is `<userData>/<FLOORS_DIR>/<12 lowercase hex>`. Real paths are compared, resolving through the nearest existing ancestor. `FLOOR_REFUSED_TITLE = 'This floor cannot be opened'`.

`src/main/fetchText.ts`: `getBytes(url, {timeoutMs = 12000, maxBytes?}, hops = 0): Promise<Buffer>` and `getText(url, {timeoutMs})`. https only (anything else rejects), header `user-agent: munder-difflin`, follows up to `MAX_REDIRECTS = 5` (relative `Location` resolved against the current URL), non-200 rejects with `HTTP <code>`, `maxBytes` enforced on received bytes, settles once. `res` `error`/`aborted`/`close` reject (a connection reset mid-body used to leave the promise pending forever). `getText` decodes UTF-8 and must not be used for binary. Note: `nodeInstall.ts` does not use it (it uses global `fetch` with a 6 s abort).

### J. Composer input helpers

- `src/shared/imeGuard.ts`: `isComposingKey(e)` → true when `(e.nativeEvent ?? e).isComposing === true || keyCode === 229`. Every Enter handler must return early on it; otherwise choosing an IME candidate (CJK input) sends the half-typed message. `229` covers the race at composition end.
- `src/shared/pasteAttachments.ts`: `pasteKind(items, fileCount): 'image'|'files'|'text'`. Any clipboard item with `kind === 'file'` and a type starting `image/` → `image` (main writes a file and returns its path). Else `files` if `fileCount > 0`. Else `text` (browser default paste). Image wins because a screenshot can arrive as both a picture item and a nameless file with no path.
- `src/shared/attachDialog.ts`: `ATTACH_FILTERS` = All Files `*`; Images `png jpg jpeg gif webp bmp svg heic tiff avif`; PDF `pdf`; Videos `mp4 mov m4v webm mkv avi mpg mpeg`. macOS can mix files and folders in one picker; Windows and Linux cannot (Electron turns a mixed picker into a folder picker), so `attachWants(platform)` is `['any']` on darwin and `['files','folders']` elsewhere. `attachDialogOptions(platform, want)` returns the Electron `properties` (`openFile`, `openDirectory`, `multiSelections`). `attachName(path, isFolder)` appends `/` to a folder's basename. `asAttachWant(v)` whitelists the IPC value.
- `src/shared/imageTypes.ts`: detection by extension only. `MIME_BY_EXT`: png, jpg, jpeg, gif, webp, bmp, ico (`image/x-icon`), avif, svg (`image/svg+xml`). `extensionOf(p)` strips `#hash` and `?query`, uses the last `/` segment (backslash-separated Windows paths are not split, so `C:\a.b\file` yields extension `b\file`; a minor bug). `imageMimeForPath`, `isImagePath`, `isSvgPath`, `formatBytes`. Mismatch to note: the attach dialog's Images filter includes `heic` and `tiff`, which `MIME_BY_EXT` does not know, and omits `ico`.

### K. `tools/AGENT-ENV.md` checked against code

- The doc describes two things: a `cwdValid` flag persisted on registry entries by `ensureAgent()` and a CLI `tools/agent-env.cjs`. Both exist: `cwdValidity()` at src/main/hive.ts:1527-1540, persisted at hive.ts:1637-1644, a `cwd_invalid` log event at hive.ts:1659; `tools/agent-env.cjs` exists with the documented flags (`--all`, `--json`, `--snapshot`, `--hive`, `$HIVE_ROOT`) and issue codes `not-absolute`, `missing-dir`.
- Staleness: (1) the doc's example of a bad cwd uses the old product name `ClaudeTerminalHarness`. (2) hive.ts now expands `~` before validating (hive.ts:1529-1532) and has an additional issue value `missing`; the doc does not mention tilde expansion, and `agent-env.cjs`'s own fallback check (lines 55-60) is unverified to do the same. (3) The doc describes `sessionId` as a "`claude --resume` key", which is Claude-specific; other engines have their own resume ids. (4) It says "spawn behaviour is unchanged", but `PtyManager.spawn` now refuses a nonexistent cwd with `cwd does not exist: <path>` (pty.ts:789-791).
- The doc is not about the agent process environment (env vars); despite the file name it has no bearing on section A.

### L. Constants and timeouts (this slice)

| Constant | Value | Meaning | Ref |
|---|---|---|---|
| `SHELL_PATH_LIMIT_MS` | 10 000 ms | Max time for the login shell that reads PATH | shellEnv.ts:32 |
| `RETRY_DELAYS_MS` | 5 s, 30 s, 120 s | Background retries after a failed PATH read | shellEnv.ts:33 |
| `FENCE` | `__MD_SHELL_FENCE__` | Output delimiter for login-shell reads | shellEnv.ts:34 |
| `where` timeout | 3000 ms | Windows command lookup (sync and async) | shellEnv.ts:317, 365; pty.ts:695 |
| shim size cap | 8192 bytes/chars | Largest `.cmd` treated as an npm shim | pty.ts:251, 753 |
| cmd.exe line cap | about 8191 chars | Why the fallback is unsafe for prompts | pty.ts:152 |
| `KILL_GRACE_MS` | 4000 ms | SIGHUP → group SIGKILL / taskkill | procKill.ts:23 |
| `taskkill` timeout | 10 000 ms | | procKill.ts:37 |
| `ps` timeout | 2000 ms | Group membership snapshot | procKill.ts:51 |
| `NODE_FLOOR_MAJOR` | 20 | Lowest usable Node major | nodeInstall.ts:24 |
| `node --version` timeout | 5000 ms | Synchronous probe | nodeInstall.ts:60 |
| nodejs.org fetch timeout | 6000 ms each (2 fetches) | Resolve LTS installer | nodeInstall.ts:130 |
| `SIGNIN_CHECK_TIMEOUT_MS` | 10 000 ms | CLI status command | cliReadiness.ts:52 |
| status output cap | 64 KiB per stream | | cliReadiness.ts:116 |
| `SIGNIN_POLL_MS` | 3000 ms | Poll status while the sign-in panel is up | index.ts:616 |
| `WATCH_MS` | 5 min | Login-prompt watching after spawn | cliLoginWatcher.ts:108 |
| `WINDOW_MAX` | 6000 chars | Login watcher text window | cliLoginWatcher.ts:104 |
| `EARLY_EXIT_MS` | 60 000 ms | "Ended at start" for the sign-in offer | cliSetup.ts:152 |
| auth-failure scan | last 15 lines | | cliSetup.ts:184 |
| installer tail | last 8 lines | Shown on the failed-install card | cliMissing.ts:46 |
| line clip | 200 chars | Context/outcome lines shown in UI | cliLogin.ts:167, 325; cliSetup.ts:187 |
| `QUICK_EXIT_MS` | 120 000 ms | Run length counted as a quick exit | agentLive.ts:41 |
| `QUICK_EXITS_TO_HOLD` | 2 | Quick exits in a row before auto-restore stops | agentLive.ts:43 |
| `BOOT_WAIT_CAP_MS` | 30 000 ms | Hard cap on the restore overlay | bootGate.ts:59 |
| `BOOT_SKIP_AFTER_MS` | 3000 ms | When "continue without waiting" appears | bootGate.ts:61 |
| `MAX_REDIRECTS` | 5 | fetchText | fetchText.ts:25 |
| fetchText timeout | 12 000 ms default | | fetchText.ts:28 |
| `TAIL_MAX` | 8192 bytes | PTY output tail kept for exit diagnosis | pty.ts:37 |
| `MD_RESTORE_SLOW_MS` | env, dev only | Per-spawn stagger = value × sequence | restoreSlow.ts:17 |

Env vars read in this slice: `SHELL`, `PATH`, `HOME`, `APPDATA`, `LOCALAPPDATA`, `USERPROFILE`, `PATHEXT`, `ComSpec`, `LANG`, `LC_ALL`, `LC_CTYPE`, `npm_lifecycle_event`, `NODE_OPTIONS`, `ELECTRON_RENDERER_URL`, `MD_RESTORE_SLOW_MS`. Set for children: `PATH`, `TERM`, `COLORTERM`, `FORCE_COLOR`, `LANG`, `LC_CTYPE`, plus `ELECTRON_RUN_AS_NODE=1` inside the `hive-node` launcher.

### M. Weaknesses and behaviour that looks like a bug workaround

- **Three command resolvers.** `shellEnv.resolveCommand`, `shellEnv.resolveCommands` and `PtyManager.resolveCommand` duplicate the same steps with different details (PATHEXT filtering only in the PtyManager one; caching only there). On Windows they can return different paths for the same command. A rebuild should have one resolver returning `{path, kind: 'exe'|'shim'|'script', found}`.
- **Binary name extraction ignores quoting.** `opts.command.trim().split(/\s+/)[0]` (spawnAgent.ts:227, index.ts:648, 708) while a `tokenizeCommand` exists. A command whose binary path contains a space is mis-detected as missing.
- **Login-shell PATH scraping.** Spawning `$SHELL -ilc` with fence markers, a 10 s cap, three timed retries and a generation counter exists because the PATH is read by running the user's rc files. It is fragile for fish/nushell users (`-ilc` and `printf %s "$PATH"` semantics differ; fish prints PATH space-separated; unverified) and the default `/bin/zsh` is wrong on Linux when `SHELL` is unset. The fallback PATH silently changes which binary runs.
- **Windows shim decoding** is a parser for npm's generated batch files, with an allowlist of three interpreters and a silent-but-logged lossy fallback through cmd.exe that truncates multi-line arguments. Any CLI installed by a tool with a different shim format (scoop, a hand-written `.bat`, a python entry point) loses its prompt. The root cause is passing a multi-kilobyte multi-line prompt as an argv element; a rebuild should deliver prompts via a file or stdin, which removes the whole class.
- **`postinstall` patches of `node_modules`** (`ensure-pty-perms`, `patch-node-pty-conpty`) are text and mode fixes to a dependency, applied only at install time, matched on an exact source line of node-pty 1.1.0. A node-pty upgrade silently disables the ConPTY patch. `pty.ts` additionally reaches into node-pty privates (`_writeStream._writeQueue`, `_writeImmediate`, `_processWriteQueue`, `destroy`) for the macOS fd-leak workaround (pty.ts:364-427).
- **Install ladder runs remote scripts as constants.** `curl | bash` and `irm | iex` lines for six vendors, plus `sudo installer` / `sudo tar -C /usr/local` for Node. Only the Node download is checksum-verified. The Linux Node rung untars over `/usr/local`. Cursor's win32 native command is PowerShell syntax handed to cmd.exe (likely broken; unverified).
- **Windows installer exit codes are lost.** The single-line `&`-chained script cannot propagate the installer's status, so success is inferred from "exit 0 and the binary now resolves".
- **Sign-in detection is four overlapping heuristics**: status commands (3 engines), a terminal-scraping watcher with per-vendor URL regexes, an API-error filter bolted on after a false positive, and an exit-tail matcher. Each has dated comments naming the incident that produced it. Recipes for antigravity/opencode/claude were written without transcripts. `agentWorking` reports a silently completed sign-in as `outcome: 'failure'` with an empty line because there is no neutral "closed" event.
- **`SUCCESS`/`FAILURE` regexes are generic English phrases** (`welcome back`, `logged in`, `access denied`) applied to any text after a prompt; an agent CLI printing one of these for another reason ends the modal.
- **Dead allowlist entries.** `LOGIN_HOSTS` for gemini, qwen, crush, pi can never produce a trusted link (no recipe).
- **Stale test.** `test/engine-availability.test.cjs:44` fails on current code; the `not-installable` state it describes is now unreachable for built-in engines.
- **Catalog vs ladder mismatch.** The Prerequisites row and onboarding badge show the npm line; the ladder may run Node install first or the native script instead.
- **Synchronous work on the main process**: `spawnSync('where')` (3 s cap) per uncached lookup on Windows, `execFileSync(node --version)` (5 s cap), `spawnSync('ps')` and `spawnSync('taskkill')` (10 s cap per session at quit).
- **`checkSignedIn` on Windows** spawns the resolved path without shim handling; a `.cmd` CLI probably always yields `unknown` (unverified).
- **State spread across module-level maps** in index.ts (`pendingCliMissing`, `pendingInstallRelaunch`, `pendingCliSetup`, `agentRuns`, `ptyOwners`, `endedAgents`) with ordering comments ("marked running BEFORE the spawn", "read before the teardown"). The install → sign-in → start flow is an implicit state machine reconstructed from which map holds the id; `installEndStillWanted` exists to patch a race across an `await`.
- **Locale default `en_US.UTF-8`** is assumed to exist; on minimal Linux images it may not (unverified), producing locale warnings in child tools.
- **`extensionOf`** does not split on backslashes; the attach filter and the image mime table disagree on `heic`, `tiff`, `ico`.
- **Dev/packaged divergence**: `npm_*` stripping, `MD_RESTORE_SLOW_MS`, `ELECTRON_RENDERER_URL` and the debug-switch refusal all branch on packaged vs dev, so dev runs do not exercise the same env path as shipped builds.


## 10. Engine detail: Codex, Claude, Grok, proxy engines, Crush, Pi

### Codex: per-agent home, config, daemons, pruning, screen parsing

Paths below are relative to the repo root. `<hive>` is `<harnessHome>/hive`, `<agentDir>` is `<hive>/agents/<agentId>`.

#### Why Codex gets its own CODEX_HOME

Codex only discovers lifecycle hooks from `[hooks]` tables in the `config.toml` of its own home. A bare `$CODEX_HOME/hooks.json` is plugin-scoped and "verified empirically that it never fires" (`src/main/hive.ts:3775-3778`). Writing hooks into `~/.codex/config.toml` would fire them for the person's own `codex` runs, so each hive Codex agent gets `CODEX_HOME=<agentDir>/.codex` (`src/main/hive.ts:1765-1766`, `3750`). The person's `~/.codex/config.toml` is read, never written (`src/shared/codexAgentConfig.ts:1-5`).

Caller: `HiveManager.ensureAgent` dispatches on `bridgeOf(provider)`; for `{kind:'hooks', shim:'codex'}` it calls `installCodexHooks(dir, meta.id, meta.cwd, codexRoots)` on every spawn (`src/main/hive.ts:1752-1778`). The whole function body is wrapped in one try/catch that logs and still returns the home path (`hive.ts:3864-3865`), so a half-written home is possible and silent apart from the console.

#### Files the app creates in `<agentDir>/.codex`

| Entry | How | Source |
|---|---|---|
| `auth.json` | symlink to `~/.codex/auth.json`; falls back to a copy when symlink fails (Windows). Only when source exists and dest does not. A copied file goes stale when the person re-logs in (unverified: no refresh code found). | `hive.ts:3759-3764` |
| `packages/` | symlink (`junction` on win32, `dir` elsewhere) to `~/.codex/packages`, so the remote-control app-server daemon binary is found. Failure ignored. | `hive.ts:3768-3774` |
| `config.toml` | regenerated on every spawn from the person's file (see next section). | `hive.ts:3806-3857` |
| `sessions/`, `archived_sessions/` | each replaced by a symlink/junction to `~/.codex/<kind>/munder-difflin/<hiveId>/<agentId>`. | `hive.ts:3868-3942` |

Everything else in that folder (`state_5.sqlite`, `memories_1.sqlite`, logs sqlite, plugin cache, `app-server-daemon/*.pid`, `app-server-control/app-server-control.sock`) is written by Codex itself. `.codex/` is in each agent's `.gitignore` because 20 Codex agents once took the hive's git repo to 7.5 GB and git auto-gc used 22 GB of RAM (`hive.ts:346-355`).

`hiveId = sha1(hiveRoot).hex.slice(0,12)` (`hive.ts:3898`, duplicated in `src/main/codexSessionPrune.ts:56-58`; a test pins the two together).

`exposeCodexDataDir` (`hive.ts:3885-3942`) rules:
- agent id must be a plain basename, else throws.
- if `<home>/<kind>` is already a symlink resolving to `<scanRoot>/<one segment>/<agentId>`, done; resolving elsewhere throws; a dangling link is unlinked and recreated.
- if it is a real directory it is moved to the target (`renameSync`, with a `cpSync` + `rmSync` fallback on `EXDEV`, `hive.ts:3875-3883`); if both source and target hold data it throws.
- then `symlinkSync(target, source, win32 ? 'junction' : 'dir')`; on failure it tries to move the data back.

Stated purpose: external usage tools scan `~/.codex/sessions` and can then find hive sessions (`hive.ts:3860-3863`). `removeExposedCodexData()` deletes those targets on a full hive reset (`hive.ts:3946-3973`).

#### `config.toml` generation, in order

All edits are line/regex based on purpose: a TOML round-trip would reformat the person's file and drop comments (`src/shared/codexAgentConfig.ts:6-7`).

1. `codexAgentConfig(userToml)` (`codexAgentConfig.ts:132-134`), which composes:
   - `disableCodexPlugins` (`:35-72`): every `[plugins.<name>]` table gets `enabled = false # munder-hive: plugins are off for hive agents`; an existing `enabled = true` is rewritten, a table with no `enabled` key gets one inserted after its last non-blank line. Regexes: `PLUGIN_TABLE = /^\s*\[\s*plugins\s*\.\s*("(?:[^"\\]|\\.)*"|'[^']*'|[A-Za-z0-9_-]+)\s*\]\s*(#.*)?$/`, `ENABLED = /^(\s*)(["']?)enabled\2(\s*=\s*)(true|false)(\s*(#.*)?)$/` (`:25-27`).
   - `withCodexInlineScreen` (`:110-129`): adds `alternate_screen = "never"` under an existing `[tui]` header, or `tui.alternate_screen = "never"` at the top of the file. Left alone when the person set `alternate_screen`, a dotted `tui.alternate_screen`, or an inline `tui = {…}`. Reason: Codex 0.164 runs on the alternate screen, which has no scrollback, so the app's terminal could not scroll. A config key is used instead of `--no-alt-screen` because an older Codex ignores an unknown key but exits on an unknown flag (`:100-109`).
   - `withCodexTopLevelNumber(…, 'tool_output_token_limit', 4000)` (`:85-91`, constant `CODEX_TOOL_OUTPUT_TOKEN_LIMIT = 4000` at `:20`): prepended at the very top so TOML reads it as top level; skipped when the person already set it.
2. Hooks (`hive.ts:3808-3821`), only when the shim path resolves. For each of `PreToolUse, PostToolUse, Stop, SubagentStop, SessionStart, UserPromptSubmit, PreCompact, PostCompact` it appends:
   ```
   [[hooks.<Event>]]
   [[hooks.<Event>.hooks]]
   type = "command"
   command = <JSON.stringify(command)>
   timeout = 30
   ```
   `command` is `nodeRun(shim)` on POSIX and `nodeRunWindowsHook('codex', true, shim)` on win32. The shim is the same `cth-hook` script Claude uses; Codex's hook stdin and response contract are already Claude-shaped (`hive.ts:3731-3736`). There is no `Notification` hook for Codex (eight events, versus Claude's nine).
   - Bug workaround, documented at `hive.ts:3789-3802`: `timeout` is seconds and Codex normalises it as `timeout_sec.unwrap_or(600).max(1)`. Copying Claude's `timeout: 0` shipped through v0.3.7 and gave every hook a 1 s budget, so `SessionStart` and `UserPromptSubmit` hooks timed out under concurrent spawns (measured 0.6-0.7 s with 8 spawns). 30 is the chosen value.
   - Hooks fire in interactive sessions only, not `codex exec` (`hive.ts:3786-3787`).
3. Directory trust (`hive.ts:3830-3834`): `codexTrustEntry(realpath(cwd), config)` appends
   ```
   [projects."<dir>"]
   trust_level = "trusted"
   ```
   (`src/shared/codexTrust.ts:86-89`). Skipped when `hasCodexProjectTable` finds the directory in any spelling (header, key under `[projects]`, or root dotted key; `codexTrust.ts:60-77`), because a duplicate table makes Codex reject the whole file. The directory is realpath-resolved because Codex resolves before lookup (`/tmp/x` vs `/private/tmp/x`). `tomlBasicString` escapes quotes, backslashes and control characters (`codexTrust.ts:19-34`). No flag or env var skips this prompt; `--dangerously-bypass-approvals-and-sandbox` does not, and `-c projects…` is not persisted (`codexTrust.ts:8-12`).
4. Writable roots (`hive.ts:3837-3841`): `codexWritableRootsToml(config, roots)` (`src/shared/codexRemote.ts:73-83`) writes `sandbox_workspace_write.writable_roots = ["…", …]` at the top, or `writable_roots = […]` under an existing `[sandbox_workspace_write]` header. Returns `null` when the person's config already sets `writable_roots` (regex `/^\s*(sandbox_workspace_write\.)?writable_roots\s*=/m`); the caller then falls back to `--add-dir <dir>` flags (`hive.ts:1774-1777`). Roots come from `sandboxWritableDirs` (`hive.ts:2288-2294`): project cwd, git work-tree store dirs, the agent dir, the hive root, plus `extraWritableDirs`.
5. Network (`hive.ts:3845`): for an agent whose cwd is a git work tree, `codexNetworkToml` adds `sandbox_workspace_write.network_access = true` unless the person set `network_access` (`codexRemote.ts:91-99`). Needed for `git fetch/push` and `gh`.
6. Windows sandbox (`hive.ts:3852-3856`), see below.
7. `writeFileSync(<home>/config.toml)`, then `exposeCodexDataDirs`.

The function returns `{ home, rootsInConfig }`.

#### Codex launch flags added outside the preset

- `--dangerously-bypass-hook-trust` is always pushed for a hive Codex agent (`hive.ts:1767-1773`). Without it Codex shows a "hooks need review" gate and the hooks silently never fire. It must precede the positional prompt.
- `--add-dir <dir>` per writable root only when `rootsInConfig` is false (`hive.ts:1777`). Codex exits at launch with "Ignoring --add-dir" when the sandbox is read-only (auto mode off), and refuses `--add-dir` next to `--remote` (`hive.ts:1757-1763`).
- `--cd <cwd>` via `withCodexFolder` (`codexRemote.ts:168-172`), called for every hive Codex spawn at `src/core/spawnAgent.ts:777`. For a resume argv it is inserted after `resume <id>` (`args.slice(0, 2)`), which assumes `resume` is at argv[0] followed by the id. Reason: under `--remote` the thread runs in the daemon's cwd, and a resume whose recorded folder differs stops on Codex's "Working directory" question.
- Auto mode: `-a never -s workspace-write` (pinned by `test/auto-mode-sandbox.test.cjs:30-34`; defined in `src/shared/agentProvider.ts`). `--dangerously-bypass-approvals-and-sandbox` is no longer used (`src/shared/codexCommands.ts:47-48`).
- Env: `CODEX_NON_INTERACTIVE=1` from the preset's `nonInteractiveEnv` (`agentProvider.ts:217`, merged at `spawnAgent.ts:705-710`).
- Resume: subcommand form `codex resume <sid> …`, built at `spawnAgent.ts:652-678`. The session id must come before the positional identity prompt; appending it last made Codex read the prompt as the session id ("No saved session found with ID You are \"Dev2\"…").

#### Finding the home that owns a session (resume)

`findCodexHomeForSession(sessionId, siblingsRoot)` (`src/core/codexHome.ts:15-65`). Codex indexes sessions in `state_5.sqlite`; a rollout file alone in a fresh home is invisible to `codex resume`, which then silently opens a blank session. The function:
- validates the id with `/^[0-9a-fA-F][0-9a-fA-F-]{15,}$/`;
- walks every `<siblingsRoot>/<agent>/.codex/sessions` tree for a `*.jsonl` whose name contains the id;
- prefers a home whose `state_5.sqlite` or `state_5.sqlite-wal` contains the id as raw bytes (it reads the whole file into memory and uses `Buffer.includes`); a home with only the rollout is a fallback.

The caller sets `opts.env.CODEX_HOME` to the owning home when it differs from the agent's own (`spawnAgent.ts:659-670`). Consequence: a resumed agent can run inside another agent's `.codex` directory, so two agents can share one CODEX_HOME. Session candidates are walked in order (current id, then displaced `sessionHistory`) with `pickResumableSession`.

#### Project `.codex` layers need the person's OK

File: `src/main/codexLayers.ts`. Because the agent's cwd is pre-trusted and hook trust is bypassed, Codex would load any `.codex` folder in the project (hooks and MCP servers that execute, command rules) without asking. So a hive Codex start is held until each such folder is allowed.

- `codexLayers(cwd, {exclude, walkToTop, fs, platform})` (`:101-162`) returns `CodexLayer[] = { key, own, main }`.
  - Project root: nearest ancestor with `.git` (a `.git` directory needs `HEAD`; a `.git` file counts). No `.git`: the cwd alone. `walkToTop` (root of disk) when the person's config sets `project_root_markers` (`/^\s*project_root_markers\s*=/m`, `:62-64`) or a `.git` cannot be stat'ed.
  - Linked worktree: parses `gitdir: <path>` from the `.git` file and `commondir`; requires `basename(dirname(gitDir)) === 'worktrees'` and `basename(common) === '.git'`. On failure `mainUnknown = true` and every `.codex` folder counts.
  - Skips the agent's own CODEX_HOME and `~/.codex`.
  - A folder counts when it holds any of `config.toml`, `hooks.json`, `rules/`, `agents/`, `hooks/` (`:69-70`). In a worktree, hooks (`config.toml`, `hooks.json`, `hooks/`) are read from the main checkout and `config.toml`, `rules/`, `agents/` from the worktree (`:75-76`). Anything unreadable counts (fail closed).
  - `key` is the main checkout's spelling, so one OK covers every worktree. The OK is not tied to the folder's contents (`:31-32`): contents can change after approval.
- `codexFoldersNeedingOk(folders, optIns, platform)` (`:212-216`): case-insensitive on win32.
- `codexFolderListing` (`:177-195`): lists at most `LISTED_DIR_FILES = 20` files across the three dirs, `more` counts the rest.
- Wiring in `src/main/index.ts:520-612`: `probeCodexFolders` computes layers and logs `codex-folders-held`; `commitCodexHold` either shows a card (IPC `pty:codex-folders:<ptyId>` with `CodexHeldState { folders: CodexFolderEntry[] }`, shape in `src/shared/codexFolders.ts:15-19`) and stores the spawn in `pendingCodexFolders`, or, with no card (temp workers, voice hires), puts the folders on a waiting list for Settings and returns an error string.
- IPC (`index.ts:4796-4838`): `codex:allowFolder(ptyId)` records the folders in config `codexLayerOptIns` and in an in-memory set (config writes can be skipped when config.json is damaged) and re-runs the held spawn; `codex:allowWaitingFolder(folder)`, `codex:waitingFolders`, `codex:heldFolders(ptyId)`, `codex:allowedFolders`, `codex:withdrawFolder(folder)`. Only folders main computed are accepted, never a renderer path.

#### Remote control mode and the app-server daemon

Files: `src/shared/codexRemote.ts`, `src/main/index.ts:311-481`, `src/main/codexDaemons.ts`. Purpose: make the agent's thread visible in ChatGPT mobile. POSIX only; every entry point returns early on win32.

`enableCodexRemoteForSpawn(opts, agentId)` (`index.ts:361-481`), called for every hive Codex spawn (`spawnAgent.ts:776-779`). Failure at any step logs `[codex-remote] …; starting local TUI` and returns false; the agent then runs as a plain local TUI.

Fresh start path:
1. `await codexDaemons.settled(15_000)`: wait for the launch sweep.
2. Alias: `codexRemoteAliasPath(realHome, agentId) = /tmp/mdc/<sha256(realHome + "\0" + agentId).hex[0..8]>` (`codexRemote.ts:17`, `24-34`). Needed because macOS caps a Unix socket path at 104 bytes and Codex's suffix `app-server-control/app-server-control.sock` is 42 bytes. `$TMPDIR` was tried first and produced a 121-byte path, longer than the real home (`codexRemote.ts:7-16`). `codexRemoteSocketFits` checks `< CODEX_REMOTE_SOCKET_MAX (104)`.
3. `symlinkSync(realHome, alias, 'dir')`; if the alias exists and is not a symlink to this home, bail. `/tmp/mdc` is a fixed, world-shared path with an 8-hex digest (collision and multi-user behaviour unverified).
4. `--add-dir` dirs are moved into `<realHome>/config.toml` via `codexWritableRootsToml`; if the person's config sets `writable_roots`, bail.
5. Run `codex app-server daemon start` then `codex app-server daemon enable-remote-control` with `CODEX_HOME=<alias>` (`runCodexDaemonCommand`, default timeout 20 000 ms, stderr captured up to 8 000 chars; `index.ts:311-352`).
6. `codexDaemons.remember(agentId, {home: alias, executable, env})`; require the socket file to exist.
7. Set `opts.env.CODEX_HOME = alias` and `opts.args = withCodexRemoteArgs(args, 'unix://<alias>/app-server-control/app-server-control.sock')`, which strips `--add-dir` and prepends `--remote <endpoint>` (`codexRemote.ts:185-190`).

Resume path (`index.ts:376-405`): a resume never goes remote. Under `--remote`, `codex resume`/`fork` refuses permission flags ("Permission overrides are not supported when resuming a remote task", codex-cli 0.164.0) and drops `--dangerously-bypass-hook-trust`, parking the agent on "8 hooks are new or changed". Removing `--remote` is not enough: a restart keeps the daemon alive and `codex resume` adopts a running shared server. So when a control socket exists in the real home or the alias, the app stops the daemon and inserts `--no-daemon` after `resume <id>` (`withoutCodexDaemon`, `codexRemote.ts:205-212`). The comment names a crash loop on 8 Nov 2026 as the origin. Cost: a resumed session is not visible in ChatGPT mobile.

Argv helpers in `codexRemote.ts`: `codexSubcommand` (skips options and the value options in `CODEX_VALUE_OPTIONS`, `:103-107`), `isCodexResumeArgs` (`resume` or `fork`), `withoutCodexRemote`, `withoutCodexResume` (drops the subcommand, a UUID-shaped id and `--last`; used after Codex refused a resume), `splitCodexAddDirs`.

Stale test: `test/codex-remote.test.cjs:48-61` still expects `withCodexRemoteArgs(['resume', …])` to prepend `--remote`; the code now returns a resume argv untouched. Running the file confirms the test fails (4 pass, 2 fail across this file and `auto-mode-sandbox`).

Daemon lifecycle (`src/main/codexDaemons.ts`):
- Problem: Codex detaches the daemon, so it outlives the agent and the app. Measured: 13 idle daemons plus 13 helper loops, about 1 GB (`:5-9`). Codex's own `daemon stop` leaves its `pid-update-loop` helper alive.
- Pid files: `$CODEX_HOME/app-server-daemon/daemon.pid` and `daemon-updater.pid`, JSON `{"pid": N, "processStartTime": "Mon Nov  2 03:40:36 2026", …}` (`:27-28`, `45-53`).
- `stopCodexDaemon(ref, deps, timeoutMs = 10_000)` (`:84-103`): read pid files first; check identity with `ps -o pid=,lstart=,comm= -p <pids>` under `LC_ALL=C` (2 000 ms timeout); skip when neither recorded process is still `codex` with the same start time; run `codex app-server daemon stop`; then `SIGTERM` any recorded pid that still matches. If identity cannot be read, nothing is killed.
- `CodexDaemons` class: `remember`, `has`, `stop(agentId)`, `stopAll(timeoutMs)`, `sweep({hiveRoot, live, cli, aliasRoot})`, `settled(maxMs)`.
- Call sites: `teardownPty` stops the daemon unless the reason is a respawn or another terminal still runs the agent (`index.ts:1464-1466`); app quit calls `stopAll(2_500)` (`index.ts:8419`); boot calls `sweep` in the background (`index.ts:7840-7853`), which walks `/tmp/mdc/*`, keeps only symlinks pointing into this hive's `agents/` whose recomputed alias matches, skips live agents, and stops the rest one at a time.

#### Windows sandbox

`codexWindowsSandboxToml(toml)` (`src/shared/codexWindowsSandbox.ts:111-181`), applied only on win32 and only to the agent's copy (`hive.ts:3852-3856`). On Windows, Codex turns `-s workspace-write` into read-only unless `[windows] sandbox = "elevated" | "unelevated"` is set; with `-a never` the agent can neither write nor ask. The function adds `sandbox = "unelevated"` (elevated needs admin setup).

Return type: `{ toml: string; why: 'added' } | { toml: null; why: 'person-set' | 'doubt'; detail: string }`.
- `person-set`: `windows.sandbox` exists in any form, or a legacy `[features]` key `elevated_windows_sandbox`, `experimental_windows_sandbox`, `enable_experimental_windows_sandbox` is present (true or false).
- `doubt`: the hand-written scanner (tracks multi-line strings, arrays, inline tables, bracket depth) met a line it cannot read, an unclosed string, `[[windows]]`, a second `[windows]`, `windows = {…}` without `sandbox`, or dotted `windows.x` keys together with a `[windows]` header. Nothing is written and the hive log gets `codex-windows-sandbox-skipped` with the detail.
- Insertion: under the `[windows]` header; or as `windows.sandbox = "unelevated"` beside existing root dotted keys; or a new `[windows]` table appended with a `# --- munder-hive: …` comment. Preserves CRLF and strips a BOM.

Design rule stated in the file: leaving the key out costs write access, a broken config costs the whole agent, so any doubt means "write nothing".

#### Session pruning

File: `src/main/codexSessionPrune.ts`. Started at boot by `startCodexSessionPrune` (`index.ts:7878-7901`), stopped on quit, hive reset and home change (`index.ts:5453`, `6089`, `6136`).

Constants: `CODEX_SESSION_KEEP_MS = 14 days` (`:39`), `CODEX_PRUNE_FIRST_DELAY_MS = 5 min` (`:41`), `CODEX_PRUNE_INTERVAL_MS = 24 h` (`:43`), `MAX_DEPTH = 6` (`:50`), `ROLLOUT = /^rollout-[^/\\]+\.jsonl$/` (`:48`), `DATE_PART = /^\d{2,4}$/` (`:52`). Timers are `unref`'d.

What is walked: only `~/.codex/sessions/munder-difflin/<hiveId>/` and `~/.codex/archived_sessions/munder-difflin/<hiveId>/`. Every directory from `<kind>` down must be a real directory, not a link (`hiveBase`, `:245-254`); `~/.codex` itself may be a link (realpath'd).

A file is deleted only when all hold:
- regular file (lstat, not a link) named like a rollout;
- not in the keep set;
- `now - mtime >= keepMs`, re-stat'ed immediately before `unlink` (`:292-303`).

Keep set (`CodexPruneKeep { chains, paths }`, `:91-104`), read again for every folder:
- `chains`: per agent, `[sessionId, ...sessionHistory]` from `registry.json` (`registryKeep`, `:68-88`, throws when the file has no `agents` table so an unreadable registry never yields an empty keep list). Each chain is kept up to and including the first id that has a file in `sessions` (`keepSet`, `:149-167`); later history entries are not kept, because a restart would never reach them.
- `paths`: `hookServer.transcriptPath(agentId)` for every registry agent, matched by basename, case-insensitive.

Afterwards an empty date-named folder is removed with non-recursive `rmdir`, unless it is yesterday's, today's or tomorrow's in local time or UTC (`liveDateFolders`, `:199-213`), and only if this run emptied it or it has been untouched for the keep window. The agent's own folder (depth 1) is never removed, because it is the symlink target.

Scheduling: `runCodexSessionPruneNow` is single-flight; a module-level `generation` counter aborts a run between folders when `stopCodexSessionPrune` is called. Results `{ files, bytes, dirs, refused[] }` are logged to the hive log as `codex-sessions-pruned`. State is module-global (`firstTimer`, `dayTimer`, `inFlight`, `generation`, `:371-374`), so only one hive per process is supported.

#### Size clear (rollout over 100 MB)

File: `src/shared/codexSizeClear.ts`. Codex appends every step, including base64 images, to one JSONL rollout; files of 405-416 MB were seen and a restart resumes by parsing the whole file. The app therefore types Codex's `/clear` (which starts a new file) once a rollout passes the limit.

Constants: `CODEX_ROLLOUT_CLEAR_BYTES = 100 * 1024 * 1024` (`:33`), `CODEX_SIZE_CHECK_MS = 60_000` (`:36`), main-side beat `CODEX_SIZE_BEAT_MS = 15_000` (`index.ts:956`, timer at `index.ts:8120`, which also drives clear-requests and compact-requests).

Flow:
1. `runCodexSizeBeat` (`index.ts:971-988`): for each live agent, `codexSize.check(agentId, hookServer.transcriptPath(agentId), providerOf, stat)`. At most one `stat` per agent per 60 s; the provider is only looked up when a check is due; never reads the file.
2. When due, main sends `hive:codexSizeClear {agentId}` to every window.
3. The owning window queues the hand-off request when `sizeClearReady({provider, idle, queued, asked})` is true: Codex (or any engine when `asked`), idle, queue empty (`codexSizeClear.ts:52-54`). It fetches the text over IPC `hive:codexSizeClearText` (`index.ts:5949`).
4. Main hands the text out only when `handoffDue`: file due, engine has a clear command, switch phase is not already `asked`, and no sub agent is open (`codexSizeClear.ts:133-137`, `index.ts:960-969`).
5. The clear itself goes through the same gate as the switch-of-work clear (`hive:switchClearGate`).
6. On `pty:submit`, `codexSize.noteTyped(agentId, kind, outcome, pressOnly)` marks the file `done` when the typed kind is `clear` and the outcome is not `held` or `gone`; main logs `codex-session-rotated` with the byte size (`index.ts:4985-4991`). One clear per file path; a new path starts a new watch.

`CodexSizeClear` state: `Map<agentId, { path, bytes, due, done }>` plus `checkedAt` per agent. `forget(agentId)` on PTY teardown (`index.ts:1474`).

#### Screen parsing

File: `src/shared/codexScreen.ts`, used by `src/main/ptySubmit.ts:180`, `398`, `634`. Input is the rows of the rendered terminal grid that the window sends to main. If no screen is readable, delivery falls back to its older rule (`codexScreen.ts:8-11`).

Literals, all taken from Codex 0.153.4:
- `CODEX_EMPTY_PROMPT_ROW = '› Ask Codex to do anything'` (`:22`)
- `CODEX_HEADER_TITLE = '│ >_ OpenAI Codex (v'` (`:24`)
- `CODEX_SESSION_STARTING = ['  Resuming session…', '  Forking session…']` (`:26`)
- `CODEX_TRANSIENT_FOOTER = ['again to quit', 'to edit previous message', 'esc close']` (`:28`)
- `HEADER_BOX_ROWS = 8` (`:31`)
- `CHOICE_ROW = /^(› | {2})(\d+\. |\[[ xX✓✔•*]\] )\S/` (`:36`)
- `POPUP_KEY = '[A-Za-z][A-Za-z0-9+/-]*'`, `HINT_ITEM = '\\S+(?: \\S+)? to [a-z][a-z ]*'`
- `POPUP_HINT`: `^Press <KEY> to … or <KEY> to …$` and `^<KEY> … · <KEY> …$` (`:43-46`)
- `LIST_HINT = ^<HINT_ITEM>(?:, <HINT_ITEM>)+,?$`, tested only on the last non-empty row (`:50`)
- header model row: `/^│ model:\s+(\S+)/` (`:106`)

`codexBottom(rows)` (`:73-88`): the prompt row is the lowest row starting with `› `. The footer is the last run of non-empty rows separated from the prompt by a blank row; everything between is the composer. An empty composer is exactly the placeholder row with blank rows under it.

`codexCovered(rows, bottom)` (`:96-128`) returns a reason string or null:
1. Newest header box: `model: loading` gives `'codex is still starting'`; a `Resuming session…`/`Forking session…` row right under the box gives `'codex is still resuming the session'`.
2. A popup hint in the last 3 non-empty rows outside the composer, or the 2 rows above the prompt, gives `'a codex popup is open'`; same for `LIST_HINT` on the last row; a prompt row matching `CHOICE_ROW` gives `'a codex list of choices is open'`.

`codexScreenVerdict(lines, mode: 'type' | 'press', text)` (`:146-160`) returns `{ ok, reason }`:
- covered: not ok with the reason above;
- no prompt: `'no codex prompt on screen'`;
- transient footer: `'a codex key mode is open'`;
- `type`: ok only when the composer is empty, else `'the codex prompt is not empty'`;
- `press`: ok only when `boxHoldsTail(composer, text, 'end')`, else `'the codex prompt holds other text'`.

`codexStillPending(lines, text)` (`:133-138`) returns `true/false/null`; null when covered or no prompt (a covered composer is not evidence of an empty one).

Stated failure mode: a Codex release that changes its placeholder text holds every automatic wake until this file is updated (`:13-15`). The safety motive is real: on the folder-trust screen `n` means Quit.

#### Usage reading

File: `src/main/codexUsage.ts`. Codex pushes no OTel and has no Claude transcript, so usage comes from the rollout JSONL the hook payloads name as `transcript_path`.

- Trigger: `hookServer.setUsageObserver` calls `codexUsage.schedule(agentId, transcriptPath, sessionId, model)` (`index.ts:933-936`) on PostToolUse, Stop and PostCompact (per the comment at `index.ts:838-843`). Never polled.
- `CodexUsageScheduler.schedule` (`:164-189`): ignores an agent id that is not a plain basename and any path whose basename fails `/^rollout-.*\.jsonl$/i`; debounces per agent, default `delayMs = 2_000`; a per-agent `revision` drops superseded timers and a per-agent `epoch` (bumped by `forget`) drops a read that finished after the PTY was torn down, so a respawn does not inherit the dead run's totals (bug #571).
- `readCodexTail` (`:84-123`): realpath the file, require `.jsonl`, require it to sit inside `realpath(<agentCodexHome>/sessions)`, open with `READ_FLAGS` and check `guardHolds` (regular file only, so a swapped-in named pipe cannot hang main), then read backwards in `READ_BLOCK_BYTES = 64 KiB` blocks up to `MAX_TAIL_BYTES = 1 MiB`, parsing after each block.
- `parseCodexUsageTail` (`:37-66`): newest line with `type === 'event_msg'`, `payload.type === 'token_count'`, `payload.info.total_token_usage = { input_tokens, cached_input_tokens, output_tokens, cache_write_input_tokens? }`. Result:
  ```ts
  { input: input_tokens - cached_input_tokens, output: output_tokens,
    cacheRead: cached_input_tokens, cacheCreation: cache_write_input_tokens ?? 0,
    ts: Date.parse(timestamp) }
  ```
  Rows with non-integer or negative counts, or `cached > input`, are skipped. Totals are cumulative for the session.
- The sample is ingested as `{ agentId, sessionId, model, usd: 0, ...tail }` (`:182`); cost is priced elsewhere. Rate limits are read from the same tail with `parseCodexRateLimitsTail` (`src/shared/usageLimits.ts`) and passed to `usageLimits.noteCodexSession`.
- Gap: `codexHomeFor` always returns `<hive>/agents/<agentId>/.codex` (`index.ts:845-849`). When a resume pointed `CODEX_HOME` at another agent's home (see above), the rollout is outside this agent's `sessions` root and the confinement check returns null, so usage reads as zero for that run (inferred from the code, unverified at runtime).

#### Codex built-in memories copied for search

Files: `src/shared/codexMemory.ts` (pure), `src/main/codexMemory.ts` (I/O). Opt-in per agent via config `agentCodexMemoryOn: string[]`, off by default because a Codex memory can hold personal or customer details.

- Source: `<agentDir>/.codex/memories_1.sqlite`, table `stage1_outputs`, columns `thread_id, source_updated_at, raw_memory`. Query: `… WHERE raw_memory IS NOT NULL AND trim(raw_memory) <> '' ORDER BY source_updated_at DESC, thread_id DESC LIMIT ?` (`main/codexMemory.ts:51-55`).
- The database is never opened in place: it is in WAL mode and cannot be opened read-only without its shm file, and opening for write would create files Codex owns. The db and `-wal` are copied to `mkdtemp('md-codex-memory-')`, read, and the temp dir removed. A torn copy throws and the previous output file stays.
- Output: `<agentDir>/codex-memory.md`, header plus one `## <YYYY-MM-DD>, session <threadId>` block per row. Limits: `CODEX_MEMORY_MAX_ROWS = 200`, `CODEX_MEMORY_MAX_CHARS = 4000` per memory, `CODEX_MEMORY_MAX_FILE_CHARS = 256 * 1024` (`shared/codexMemory.ts:31-36`). Text passes through `redactSecrets`. Written only when the text changed; removed when the switch is off or nothing is found.
- Caller: the memory mine pass, `src/main/memory.ts:411-421` (`syncCodexMemory` returns `'written' | 'unchanged' | 'removed' | 'none'`). The SQLite library is injected (`better-sqlite3` in the app, `node:sqlite` in tests).

#### Codex command reference

`src/shared/codexCommands.ts` exports `CODEX_COMMAND_GROUPS: CmdGroup[]` (shape from `claudeCommands.ts`), wired into the provider preset at `src/shared/agentProvider.ts:200`. It is a hand-curated UI cheat sheet. Notes: `/compact` was missing while `providerAutomation` already sent it, and Codex's `/compact` ignores trailing focus text (`codexCommands.ts:18-21`). The CONFIG entries (`--model o4-mini`, `--provider`) and `codex -p` look dated relative to the rest of the code (unverified).

### Claude Code specifics in this slice

#### Per-session settings file

`HiveManager.hookSettings(...)` (`src/main/hive.ts:2296-2400`) builds the object written to `<agentDir>/settings.json` and passed as `--settings <path>` (`hive.ts:1913-1916`). When it contains `mcpServers`, `--mcp-config=<same path>` is also passed, because Claude Code starts no MCP server named only in a `--settings` file; the `=` form is required because the spaced form swallows following words as file names (`hive.ts:1917-1919`).

Keys written:
- `theme: 'auto'` when the app passes a theme. Pinning `light`/`dark` matched at spawn and then ignored app theme changes; `auto` listens to DEC 2031 notifications (`hive.ts:2331-2343`).
- `outputStyle`: `normalizeClaudeOutputStyle(outputStyle)`, Concise by default.
- `mcpServers`: the default bundle plus custom servers, omitted when empty.
- `statusLine: { type: 'command', command: '<cmd> --status', padding: 0 }`. This is how the app gets `context_window.{total_input_tokens, context_window_size}`.
- `sandbox: { enabled: true, filesystem: { allowWrite: writableDirs }, network: { allowLocalBinding: true, allowedDomains?: [hookHost] } }` when there are writable dirs. `failIfUnavailable` is left unset so Windows still spawns.
- `permissions: { additionalDirectories: writableDirs, deny: [...] }`. `deny` holds skill-off rules and rules keeping the app's own data folder out of reach of Write/Edit.
- `skillOverrides` when skills are turned off for the agent.
- `hooks`: `Stop`, `SubagentStop`, `PreToolUse` (matcher `*`), `PostToolUse` (matcher `*`), `UserPromptSubmit`, `Notification`, `SessionStart`, `PreCompact`, `PostCompact`. Each entry is the HTTP hook when the HTTP transport is in use, except `SessionStart` (command only). `UserPromptSubmit` over HTTP gets `timeout: PROMPT_HOOK_TIMEOUT_S`.

Env set beside it (`hive.ts:1899-1908`): `HIVE_SOCK`, `NO_PROXY`/`no_proxy` extended with loopback (Claude Code routes HTTP hooks through `HTTP_PROXY`, token header included), and the hook token env var on the HTTP path.

Windows note (`hive.ts:2297-2308`): Claude Code runs command hooks through Git Bash, so the hook command uses a POSIX-shaped launcher line (`nodeRunSh`) instead of the `.cmd` form used for other engines.

#### Auto-mode sandbox

Auto mode for Claude is `--permission-mode bypassPermissions`, which only silences prompts. The OS sandbox (Seatbelt on macOS, bubblewrap on Linux) is a separate opt-in layer enabled by the `sandbox` block above. Two layers are required or the agent deadlocks on its own inbox: `sandbox.filesystem.allowWrite` governs Bash children, `permissions.additionalDirectories` governs Edit/Write (`hive.ts:2357-2367`). Verified by the authors on claude 2.1.239: bypass mode writes cwd and listed dirs, `touch $HOME/x` fails.

`network.allowedDomains` lists only the hook listener's host:port: in Claude Code's own `auto` permission mode the sandbox proxy carries HTTP hooks and returns 403 for unlisted hosts (#674). `allowLocalBinding: true` exists because listing a port does not let `curl`/`node` reach 127.0.0.1 (tested on 2.1.316).

Writable dirs (`sandboxWritableDirs`, `hive.ts:2288-2294`): `[cwd, ...gitWorkTreeWritableDirs(cwd), agentDir, hiveRoot, ...extra]`, de-duplicated. `cwd` was added for #449: once `allowWrite` is present it is the whole answer, so omitting cwd made git and builds fail with EPERM.

Stale test: `test/auto-mode-sandbox.test.cjs:51` asserts `allowWrite` equals `[agentDir, hiveRoot, palace]`; the code now puts cwd first. The test fails when run.

The same test pins Codex auto mode to the string `-a never -s workspace-write` with no `dangerously` flag.

#### Pre-accepting Claude's first-run prompts (writes to the person's real home)

`ensureClaudePermissionsAccepted(cwd)` (`src/main/config.ts:1339-1348`), called for every Claude spawn at `src/core/spawnAgent.ts:701-703`. Unlike every other engine integration here, this edits the person's global files:

1. `~/.claude/settings.json`: sets `skipDangerousModePermissionPrompt: true` and `skipAutoPermissionPrompt: true` (`config.ts:1268-1287`). Without them a fresh install shows the "Bypass Permissions mode … 1. No, exit / 2. Yes, I accept" prompt and the agent exits with code 1.
2. `~/.claude.json`: sets `projects[<cwd>].hasTrustDialogAccepted = true` under both the raw path and the forward-slash spelling (`config.ts:1298-1323`). Claude Code on Windows looks up `C:/Users/…`; a key under `C:\Users\…` alone is never read (public issue #607).

Rules pinned by `test/claude-permissions-config.test.cjs`: malformed JSON and non-object roots (`null`, arrays) are left byte-for-byte and a warning names the path; unrelated keys are preserved; each file is handled independently; nothing is rewritten when the fields are already set; missing files are created minimally. Warnings log the fault kind only, never the message, because `JSON.parse` messages quote file content and `.claude.json` holds key tails (`config.ts:1289-1294`). Writes are plain `writeFileSync`, not atomic, on a file a running `claude` also writes.

#### Session release before `--resume`

File: `src/main/claudeSessionRelease.ts`. Claude Code 2.1 keeps a registry of live sessions and refuses `--resume <id>` while one holds the id ("Run `claude agents` … `claude attach <id>` … or `claude stop <id>`"). Reported in 0.5.3 on Restart & Continue.

Holders on disk under the Claude config dir (`CLAUDE_CONFIG_DIR` or `~/.claude`):
- `sessions/<pid>.json`: `{ pid, sessionId, procStart }`, an interactive process.
- `jobs/<short>/state.json`: `{ sessionId, resumeSessionId?, daemonShort, state }`, a background session.

`findSessionHolders(sessionId, claudeDir, selfPid)` (`:50-71`) returns `SessionHolder[] = { kind: 'interactive' | 'background', pid?, procStart?, shortId?, state? }`. Background jobs in states `stopped`, `completed`, `exited`, `killed` are skipped; `done` still holds the id (`:45-48`).

`releaseClaudeSession(sessionId, claudeDir, claudeExe, waitMs = 3000)` (`:98-121`):
- background: `claude stop <shortId>`, 15 000 ms timeout;
- interactive: only when `ps -o lstart= -p <pid>` (3 000 ms timeout) equals the recorded `procStart` after whitespace squashing; then `SIGTERM`, poll every 100 ms up to `waitMs`, then `SIGKILL` and a 200 ms wait. On Windows identity cannot be checked, so the pid is always skipped (`skip <pid> (not verifiable)`), meaning the workaround does nothing for interactive holders there.

Called once after a resumable session id was picked (`spawnAgent.ts:568-575`). Returns strings for the log; never throws.

#### Claude command reference

`src/shared/claudeCommands.ts` exports `COMMAND_GROUPS: CmdGroup[]` with `Cmd = { cmd, kind: 'slash' | 'cli', desc, usage? }` in 12 groups. Consumers: the renderer's Command Center panel (`src/renderer/src/components/CommandCenterPanel.tsx:20`), the provider preset (`src/shared/agentProvider.ts:175`), and `renderCommandsMd()` which writes `<hive>/COMMANDS.md` for the orchestrator (`src/main/hive.ts:4700-4708`). It is static, hand-curated text "web-verified … for v2.1.x"; nothing queries the installed CLI for its real command list. `kind` is also a scope hint to the orchestrator: a slash command acts only on the session it is typed into.

### Grok

#### Hooks

`installGrokHooks()` (`src/main/hive.ts:4117-4154`) writes `~/.grok/hooks/munder-hive.json` in the person's real Grok home, because global hooks are trusted and sessions/resume stay in the normal `GROK_HOME`. Shape: `{ hooks: { <Event>: [{ matcher?, hooks: [{ type: 'command', command }] }] } }` for `PreToolUse`, `PostToolUse`, `SubagentStop`, `SessionStart`, `PreCompact`, `PostCompact` (matcher `.*`) and `Stop`, `UserPromptSubmit` (no matcher). No timeout is set, so Grok's defaults apply (5 s, 600 s for Stop). The command runs `grok-hook.cjs`, an adapter that converts Grok's camelCase stdin to the Claude-shaped payload and exits immediately when `AGENT_ID` is not set, so the person's own Grok sessions pay a process start per hook but send nothing. A legacy copy is also written to `<hive>/bin/grok-hook.cjs` for one release.

#### Theme

`src/shared/grokTheme.ts`, called at `hive.ts:1693-1700`. Measured on Grok Build 1.0.34: the default theme is dark (GrokNight); `theme = "auto"` follows the OS, not the terminal; `COLORFGBG` is read only over SSH/tmux/headless. So:
- `grokThemeEnv(appTheme, configToml, existingEnvTheme)` returns `'grokday'` or `'groknight'` for `GROK_THEME`, or `undefined` when the app has no theme, the person already has `GROK_THEME`/`LC_GROK_THEME` set, or `[ui] theme` in `$GROK_HOME/config.toml` (default `~/.grok/config.toml`) names a theme other than `auto`/`system`.
- `grokConfiguredTheme` parses only `[ui]` and `theme = "…"` with `/^theme\s*=\s*(?:"([^"]*)"|'([^']*)')$/`.
- `COLORFGBG` is deleted from a Grok agent's env: on Grok 1.0.41 `GROK_THEME=grokday` together with `COLORFGBG=0;15` paints black again (`hive.ts:1696-1699`).

A running Grok does not follow a later app theme change.

#### Commands

`src/shared/grokCommands.ts`: `GROK_COMMAND_GROUPS` (static). Relevant facts it records: `/new` clears context, `/compact` takes focus text, resume is `grok --resume <session-id>`, auto mode is `grok --permission-mode bypassPermissions` (interactive toggle `/always-approve`), hooks are listed with `/hooks-list`.

### Proxy-tier engines, Crush and Pi

#### Proxy bridge and retry

For an engine whose bridge descriptor is `{kind:'proxy', api, baseUrlEnv}` the app starts a loopback reverse-proxy sidecar that watches the CLI's LLM traffic and synthesises hook payloads on `HIVE_SOCK` (`src/main/hive.ts:1808-1853`).

- Session id: `proxy-<agentId>-<sha1(root + agentId + Date.now()).hex[0..12]>`, exported as `HIVE_PROXY_SESSION`.
- Upstream: `process.env[desc.baseUrlEnv]`, else `https://api.anthropic.com` or `https://api.openai.com/v1`.
- `startProxyBridge(agentId, {sock, sessionId, api, upstream})` (`hive.ts:2498-2551`): kills any previous sidecar for the agent, spawns `process.execPath <hive>/bin/hive-proxy.cjs` with `ELECTRON_RUN_AS_NODE=1`, `HIVE_SOCK`, `AGENT_ID`, `UPSTREAM_BASE_URL`, `HIVE_PROXY_SESSION`, `HIVE_PROXY_API`, stdio `['ignore', 'pipe', 'ignore']`. The sidecar prints one line `{"port": N}`. Resolves the port, or 0 on spawn error, exit, bad JSON, or a 4 000 ms ceiling.
- `startProxyBridgeWithRetry` (`hive.ts:2483-2496`): `PROXY_BIND_ATTEMPTS = 3`, `PROXY_BIND_BACKOFF_MS = [250, 750]` (`hive.ts:357-358`).
- Success: `env[desc.baseUrlEnv] = http://127.0.0.1:<port>` (Crush differs, below).
- Failure after 3 attempts: routing is left untouched and the CLI runs un-proxied. It is surfaced three ways: `degraded` string on the spawn result ("… is running without hive events: its proxy bridge did not bind after 3 attempts. …"), a `proxy-degraded` row in `<hive>/log.jsonl` with `attempts: 3`, and a `hive:degraded` event `{agentId, name, reason: 'proxy-bind', message}` to the renderer. Pinned by `test/proxy-bridge-retry.test.cjs`.
- `stopProxyBridge(agentId)`, `stopAllProxyBridges()` on quit.

A degraded agent has no live status, cost or inbox wake for the whole session; only a respawn retries.

#### Crush config

Crush has no base-URL env override. `installCrushConfig(dir, loopbackUrl, api, theme)` (`hive.ts:4078-4105`) writes `<agentDir>/crush.json`:
```json
{ "providers": { "openai": { "base_url": "http://127.0.0.1:<port>" } },
  "options": { "tui": { "transparent": true } } }
```
- The provider key is `anthropic` when `api === 'anthropic'`, else `openai`. Only that one provider is redirected: the sidecar is single-upstream and forwards bytes unchanged, so other providers (including OpenAI-wire ones on other hosts such as openrouter or groq) keep their real upstreams and produce no synthesized events.
- `options.tui.transparent` is set whenever a theme is passed: Crush has only a dark palette, and transparent lets xterm's themed background show.
- Env: `CRUSH_GLOBAL_CONFIG=<agentDir>` (the directory, not the file) and `CRUSH_GLOBAL_DATA=<agentDir>/.crush-data` (`hive.ts:1840-1842`).
- API keys are not written; Crush reads `ANTHROPIC_API_KEY`/`OPENAI_API_KEY` from env.
- The config is written only when the proxy bound (`if (port > 0)`); `test/crush-provider-config.test.cjs` asserts both branches because a loaded machine can lose the bind race.
- Crush's seed prompt is typed into the TUI after boot (`seedDelivery === 'type-into-tui'`): a positional argument is read as a Cobra subcommand and fails with `Unknown command` (`hive.ts:1857-1859`, `1868`).
- The code comments mark cross-provider behaviour as "LIVE-UNVERIFIED".

#### Pi bridge

`installPiHooks(dir)` (`hive.ts:3987-4011`) creates `<agentDir>/.pi-agent` and returns it for `PI_CODING_AGENT_DIR` (`hive.ts:1788`):
- `extensions/hive-bridge.js`: the `PI_EXTENSION` string (`hive.ts:5138-5187`).
- `extensions.json`: `{ name: 'munder-hive-bridge', version: '0.3.2', main: 'extensions/hive-bridge.js', auto: true }`.
- `models.json` and `models-store.json` copied from `~/.pi/agent/` when present (so the person's model setup carries over; other Pi state, including auth, is not copied: whether Pi finds credentials in the isolated dir is unverified).

Extension behaviour (CommonJS, wrapped so nothing can throw into Pi):
- Registers through `globalThis.pi`, `module.exports(pi)`, or `module.exports.activate(pi)`; returns false when `pi.on` is missing or a registration throws.
- `tool_call` posts `{ hook_event_name: 'PreToolUse', tool_name, tool_input, agent_id }`; when `HIVE_AUTO_APPROVE === '1'` it calls `ev.approve()` if present and returns `{ approve: true }`.
- `tool_result` posts `PostToolUse` with the same fields.
- `agent_end` posts `{ hook_event_name: 'Stop' }`.
- Field mapping: `tool_name = ev.toolName ?? ev.name ?? ev.tool.name`; `tool_input = ev.input ?? ev.args`, where "defined" means not null/undefined so `''`, `false`, `0` are kept. Property reads are wrapped because a getter may throw.
- Transport: `net.createConnection(HIVE_SOCK)`, one JSON line, then end; fire-and-forget, errors swallowed, nothing sent when `HIVE_SOCK` is unset. `fitFrame` (shared `HOOK_FRAME_FIT` snippet) trims oversize payloads; an unserialisable payload is dropped.
- There is no `UserPromptSubmit` or `SessionStart` event from Pi, so no session id is captured and submit proof is unavailable for Pi through this bridge.

Env: `HIVE_AUTO_APPROVE` is `'1'` or `'0'` from `config.autoMode` (`src/core/spawnAgent.ts:741`); preset `nonInteractiveEnv` adds `PI_SKIP_VERSION_CHECK=1`, `PI_TELEMETRY=0` (`src/shared/agentProvider.ts:531`).

`test/pi-bridge.test.cjs` runs the generated source in a `vm` with a fake `net` and pins: the manifest, the field mapping and precedence, fail-open on malformed events and transport errors, and that the tool identity reaches the circuit breaker (13 distinct calls stay `healthy`, 8 identical calls reach `constrained`). The earlier bug this guards: without real `tool_name`/`tool_input`, every Pi call looked identical and tripped the repeated-tool breaker.

The source comments mark the Pi extension discovery path and event API as "LIVE-UNVERIFIED" (needs BYOK keys). The same marking applies to the OpenCode plugin (`hive.ts:4013-4061`, `OPENCODE_PLUGIN` at `hive.ts:5197+`), which posts `Stop` on `session.idle` and is installed into a per-agent `OPENCODE_CONFIG_DIR`.

### Constants in this slice

| Constant | Value | Where |
|---|---|---|
| `CODEX_TOOL_OUTPUT_TOKEN_LIMIT` | 4000 tokens | `src/shared/codexAgentConfig.ts:20` |
| Codex hook `timeout` | 30 s | `src/main/hive.ts:3819` |
| `CODEX_REMOTE_ALIAS_ROOT` | `/tmp/mdc` | `src/shared/codexRemote.ts:17` |
| `CODEX_REMOTE_SOCKET_MAX` | 104 bytes | `src/shared/codexRemote.ts:20` |
| daemon command timeout | 20 000 ms | `src/main/index.ts:315` |
| daemon stop timeout | 10 000 ms | `src/main/codexDaemons.ts:84` |
| `ps` identity timeout | 2 000 ms | `src/main/codexDaemons.ts:70` |
| wait for launch sweep before spawn | 15 000 ms | `src/main/index.ts:391`, `408` |
| `stopAll` at quit | 2 500 ms | `src/main/index.ts:8419` |
| `CODEX_SESSION_KEEP_MS` | 14 days | `src/main/codexSessionPrune.ts:39` |
| `CODEX_PRUNE_FIRST_DELAY_MS` | 5 min | `src/main/codexSessionPrune.ts:41` |
| `CODEX_PRUNE_INTERVAL_MS` | 24 h | `src/main/codexSessionPrune.ts:43` |
| prune `MAX_DEPTH` | 6 | `src/main/codexSessionPrune.ts:50` |
| `CODEX_ROLLOUT_CLEAR_BYTES` | 100 MiB | `src/shared/codexSizeClear.ts:33` |
| `CODEX_SIZE_CHECK_MS` | 60 000 ms | `src/shared/codexSizeClear.ts:36` |
| `CODEX_SIZE_BEAT_MS` | 15 000 ms | `src/main/index.ts:956` |
| usage debounce | 2 000 ms | `src/main/codexUsage.ts:187` |
| usage `MAX_TAIL_BYTES` / `READ_BLOCK_BYTES` | 1 MiB / 64 KiB | `src/main/codexUsage.ts:28-29` |
| `CODEX_MEMORY_MAX_ROWS` / `_MAX_CHARS` / `_MAX_FILE_CHARS` | 200 / 4000 / 262 144 | `src/shared/codexMemory.ts:31-36` |
| `LISTED_DIR_FILES` | 20 | `src/main/codexLayers.ts:166` |
| `HEADER_BOX_ROWS` | 8 | `src/shared/codexScreen.ts:31` |
| Claude release `waitMs` / `claude stop` timeout / `ps` timeout | 3000 / 15 000 / 3000 ms | `src/main/claudeSessionRelease.ts:102`, `107`, `88` |
| `PROXY_BIND_ATTEMPTS` / `PROXY_BIND_BACKOFF_MS` | 3 / [250, 750] ms | `src/main/hive.ts:357-358` |
| proxy port report ceiling | 4 000 ms | `src/main/hive.ts:2549` |
| `SIGNIN_POLL_MS` | 3 000 ms | `src/main/index.ts:617` |

### Weaknesses seen in this slice (for the rebuild notes)

- Four separate hand-written TOML editors (`codexAgentConfig.ts`, `codexTrust.ts`, `codexRemote.ts`, `codexWindowsSandbox.ts`) each re-implement key and table matching with different strictness. Only the Windows one tracks multi-line strings; the others can match text inside a multi-line string or miss a quoted-key spelling. A rebuild should use one comment-preserving TOML editor, or avoid editing the person's config by layering (for example a generated profile or `-c` overrides where Codex persists them).
- `config.toml` is regenerated from `~/.codex/config.toml` on every spawn and then mutated again by `enableCodexRemoteForSpawn` (writable roots). Two writers, no lock, and the daemon reads the same file.
- Codex resume can repoint `CODEX_HOME` at another agent's directory; usage confinement, pruning keep-lists, daemon alias and memory sync all assume `<agentDir>/.codex`.
- Remote mode depends on a fixed `/tmp/mdc` symlink farm, detached daemons tracked by pid files and `ps` output parsing, and three version-specific Codex behaviours (`--remote` vs `--add-dir`, permission flags on remote resume, daemon adoption on resume). It is POSIX only.
- `codexScreen.ts` hard-codes Codex 0.153.4 strings; a changed placeholder stops all automatic delivery to Codex agents.
- Claude integration writes to `~/.claude/settings.json` and `~/.claude.json` non-atomically and permanently disables the bypass-mode warning for the person's own Claude sessions too.
- Grok integration writes a global hook file that runs a Node process on every hook of the person's own Grok sessions.
- Pi and OpenCode bridges and cross-provider Crush routing are marked unverified in the source itself.
- Two tests in this slice are stale and fail: `test/codex-remote.test.cjs` (resume + `--remote`) and `test/auto-mode-sandbox.test.cjs` (`allowWrite` order).
- Module-global state (`codexSessionPrune.ts` timers, `index.ts` maps such as `pendingCodexFolders`, `codexWaitingFolders`) ties these features to one hive per process.


## 11. Models, API keys, MCP, tools, skills, styles

### Model catalog

Files: `src/shared/modelCatalog.json` (baked), `docs/model-catalog.json` (remote copy, served from GitHub raw), `src/shared/modelCatalogPayload.ts` (schema + parser + merge), `src/main/modelCatalog.ts` (fetch + cache), `src/renderer/src/store/config.ts:289-403` (renderer overlay), `src/core/engineModels.ts` (agent-facing `md-models`), `src/shared/engine.ts` (labels).

#### JSON format

```ts
// src/shared/modelCatalogPayload.ts:35-46
interface CatalogModel {
  id?: string;                    // absent = "pass no --model flag" (CLI default row)
  label: string;
  minAppVersion?: string | null;  // inclusive; null/absent = unbounded
  maxAppVersion?: string | null;  // inclusive
}
interface ModelCatalog { version: number; providers: Record<string, CatalogModel[]> }
```

- `CATALOG_SCHEMA_VERSION = 1` (`modelCatalogPayload.ts:51`). Any other `version` (including the string `"1"` or a missing key) rejects the whole remote file (`:159`).
- Provider keys are the `AgentProvider` ids. The remote file also carries `_comment`, `_howToAddAModel`, `_schema` top-level strings; unknown fields are ignored.
- `id` is the literal value passed after the engine's model flag. For Antigravity it is a display name with spaces and parentheses (`"Gemini 3.1 Pro (High)"`), for OpenCode/Crush/Pi it is `vendor/model`, for Claude it may carry a `[1m]` suffix.

#### Baked per-engine lists (`src/shared/modelCatalog.json`, every row has `minAppVersion: null, maxAppVersion: null`)

| Engine | Line | Default row (no id) | Ids |
|---|---|---|---|
| claude | 4-18 | none | `claude-fable-5-2`, `claude-fable-5-1`, `claude-fable-5`, `claude-opus-5-5`, `claude-opus-5`, `claude-opus-4-8`, `claude-opus-4-8[1m]`, `claude-sonnet-5-5`, `claude-sonnet-5`, `claude-sonnet-4-6`, `claude-sonnet-4-6[1m]`, `claude-haiku-5-5`, `claude-haiku-4-5-20251001` |
| codex | 19-26 | "CLI default" | `gpt-6-astra`, `gpt-6.1-sol`, `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna` |
| grok | 27-31 | "CLI default" | `grok-4.6`, `grok-4.5` |
| kimi | 32-37 | "CLI default" | `kimi-code/k3`, `kimi-code/kimi-for-coding`, `kimi-code/kimi-for-coding-highspeed` |
| gemini | 38-44 | "CLI default" | `auto`, `pro`, `flash`, `flash-lite` |
| antigravity | 45-61 | "CLI default" | `Gemini 3.1 Pro (High)`, `Gemini 3.1 Pro (Low)`, `Gemini 3.8 Flash (High/Medium/Low)`, `Gemini 3.7 Flash (High/Medium/Low)`, `Gemini 3.5 Flash (High/Medium/Low)`, `Claude Sonnet 4.6 (Thinking)`, `Claude Opus 4.6 (Thinking)`, `GPT-OSS 120B (Medium)` |
| qwen | 62-67 | "default" | `qwen3-coder-plus`, `qwen3-coder`, `qwen-max` |
| opencode | 68-77 | "CLI default" | `anthropic/claude-sonnet-4-5`, `anthropic/claude-haiku-4-5`, `openai/gpt-5`, `openai/gpt-5-mini`, `openrouter/anthropic/claude-sonnet-4.5`, `google/gemini-2.5-pro`, `local/llama3` |
| crush | 78-87 | "Crush default (config)" | `anthropic/claude-sonnet-4-5`, `anthropic/claude-opus-4-1`, `openai/gpt-4o`, `openai/o3`, `gemini/gemini-2.5-pro`, `openrouter/auto`, `openai/local` |
| pi | 88-96 | "default" | `anthropic/claude-sonnet-4-5`, `anthropic/claude-opus-4-1`, `openai/gpt-5`, `google/gemini-2.5-pro`, `groq/llama-3.3-70b`, `local/llama3` |
| copilot | 97-104 | "Copilot default" | `auto`, `claude-sonnet-4.5`, `claude-sonnet-4`, `gpt-5.4`, `gpt-5` |
| cursor | 105-119 | "CLI default (auto)" | `auto`, `gpt-5.6-luna-high`, `gpt-5.6-sol-medium`, `gpt-5.6-sol-high`, `gemini-3.8-flash-high`, `gemini-3.7-flash-high`, `claude-fable-5-1-thinking-high`, `composer-2.5`, `composer-2.5-fast`, `gpt-5.2`, `claude-opus-4-8-high`, `claude-sonnet-5-thinking-high` |
| custom | 120 | none | `[]` (the command field is the whole interface) |

Claude is the only engine without a "no model flag" row, so a Claude agent always gets an explicit model. Defaults: `godModel` and `defaultModel` are both `'claude-opus-5-5'` (`src/main/config.ts:552,557`), with a one-time migration from the previous default (`config.ts:724-725`). Every preset uses `modelFlag: '--model'`; `custom` has `supportsModel: false` (`src/shared/agentProvider.ts:178-633`).

The repo's `docs/model-catalog.json` is a superset of the baked file: it adds many ids for codex, grok, kimi, qwen, antigravity, cursor, copilot (about 44 more), opencode (about 68 more, including `github-copilot/*` and `xai/*` routes), crush and pi. No provider has a baked-only id. So a fresh install shows the short baked lists until the first successful fetch.

#### Parser and validation (`parseModelCatalog`, `modelCatalogPayload.ts:156-190`)

Total function, never throws, returns `null` for "keep what you have".

- Caps (`:88-98`): id 120 chars, label 60, provider key 40, version bound 24, at most 40 providers, at most 60 models per provider (`rawList.slice(0, 60)`).
- Strings (`str`, `:104-110`): control characters `/[\u0000-\u001f\u007f]+/g` are replaced by a space, whitespace runs collapsed, trimmed, truncated to the cap. This is the guard that keeps a newline out of the `--model` value.
- A row with no usable label is dropped (`:123-124`). Empty or absent `id` means the default row (`:128-129`).
- Provider key must match `/^[a-z][a-z0-9_-]*$/i` and not be `__proto__`, `constructor`, `prototype` (`:140-145`). The map is built on `Object.create(null)` then spread to a plain object for IPC structured clone (`:162,189`).
- Duplicate ids within a provider: first wins (`:172-179`).
- A provider whose rows all fail is dropped; an explicitly empty array is kept (`:181`). Zero surviving providers returns `null` (`:186`).
- No allow-list on the characters of `id` beyond control characters and length. Quotes, spaces, `$`, `;` are accepted. The id is passed as one argv element to node-pty in the launch path, but it is also spliced into the saved command string, where `commandWithModel` refuses a value containing both quote kinds (see Live model).

#### Version bounds (`offeredAtVersion`, `modelCatalogPayload.ts:82-86`)

Hidden when `minAppVersion` is newer than the app or the app is newer than `maxAppVersion`. Uses `isNewer` from `src/shared/updateState.ts:57-65`, which parses `^(\d+)\.(\d+)\.(\d+)` after stripping a leading `v`; anything unparseable compares as "not newer", so the filter fails open. A prerelease suffix is ignored (0.4.6-rc.1 equals 0.4.6). The renderer's version is the build-time define `__APP_VERSION__` (`config.ts:345-355`); in tests it is `''`, which keeps every model.

#### Merge (`mergeCatalogModels`, `modelCatalogPayload.ts:70-74`)

Per model, not per provider: the remote list comes first (its order and labels win by id), then every baked row whose id the remote does not name. A provider absent from the remote keeps the baked list. A model can only be retired through `maxAppVersion`; omission does nothing. The comment at `:53-69` records the bug that forced this: per-provider replacement made pickers older than the build because the remote file lags releases.

The same merge runs in two places that must agree: renderer `applyRemoteModelCatalog` (`config.ts:299-310`) and main `catalogProvidersWith` (`engineModels.ts:50-55`).

#### Remote refresh (`src/main/modelCatalog.ts`)

- URL: `https://raw.githubusercontent.com/chaitanyagiri/munder-difflin/main/docs/model-catalog.json` (`:19-20`).
- Cache file: `<userData>/model-catalog.json`, shape `{ catalog, fetchedAt }` (`src/main/index.ts:5962`, `modelCatalog.ts:64-67`).
- TTL: 6 hours (`:25`). There is no timer; a refresh happens only when something calls `loadModelCatalog` after the TTL: app start warm-up (`index.ts:8270`), the renderer's module-load call over IPC `models:catalog` (`index.ts:5963-5964`, `config.ts:322-343`), and each `md-models` read (`index.ts:1340`). A long-running app that opens no picker does not refresh.
- Sequence: read cache and re-validate it with `parseModelCatalog` (`:40-52`); if fresh and not `force`, return it; else `getText(URL, { timeoutMs: 8000 })` (`:59`), `JSON.parse`, `parseModelCatalog`; on success write cache (write failure ignored) and return `stale: false`; on any failure return the cached copy with `stale: true`, or `{ catalog: null, fetchedAt: 0, stale: true }` (`:70-73`).
- `getText` (`src/main/fetchText.ts:76-78`) is https only, follows up to 5 redirects (`:25`), sends `user-agent: munder-difflin`, and has no size cap on this path (`getBytes` supports `maxBytes` but `getText` does not pass one).
- No signature or checksum. Integrity rests on TLS plus the parser.
- Renderer: `refreshModelCatalog(force)` applies the result to a module-level `let CATALOG` and dispatches the window event `cth:model-catalog` when it changed (`config.ts:295-336`). Pickers call `modelsForProvider()` during render, so no subscription is required.
- An unknown provider id falls back to the Claude list in `modelsForProviderAtVersion` (`config.ts:366`) and in `modelLabel` (`engine.ts:84`).

#### Labels (`src/shared/engine.ts`)

`ENGINE_NAME` and `ENGINE_MONOGRAM` are `Record<AgentProvider, string>` (`:31-61`), so adding a provider fails compilation until both are filled. `modelLabel(provider, model, providers)` returns the catalog label for a known id, the default row's label when the agent names no model, or `tidyModelId` (last `/` segment) for an unknown id (`:72-88`). `engine.ts` imports the baked JSON directly; the renderer passes the live merged map through `modelWord` (`config.ts:389-391`).

#### `md-models` for agents (`src/core/engineModels.ts`)

Agents query the integration broker at `GET /models`; the helper `md-models` prints the text (`engineModels.ts:2-13`). `createEngineModels(deps).read()` returns `{ engines: EngineModelsRow[], where, readAt, text }` (`:39-44`), one row per preset except `custom`:

```ts
{ provider, name, command, installed: boolean,
  signedIn: 'signed-in' | 'signed-out' | 'unknown',
  models: { id: string | null, label: string }[] }   // default row first
```

`installed` is a PATH probe of the first word of the configured command (`:127-130`). `signedIn` runs the engine's own status command (three engines have one, per the header comment; see cliReadiness) and is cached per engine for `SIGN_IN_KEEP_MS = 5 * 60_000` (`:47,114-120`). A rejected probe becomes `'unknown'`. The text groups engines as ready, unknown, signed out, not installed (`:63-93`).

#### Orchestrator engine options (`src/shared/engineOptions.ts:27-35`)

`orchestratorEngineOptions(label)` lists every preset except `custom`; those with `supportsModel && canReceiveInbox` are selectable, the rest are disabled with the reason appended to the label.

### Live model detection and the saved command (`src/shared/liveModel.ts`)

Rule: the stored `agent.model` is the model last seen running, and every respawn writes it into the replayed command line (`:13-14`).

- `liveModelOf(payload)` (`:24-30`): accepts `model: "<id>"` (Codex, on every hook payload) or `model: { id, display_name }` (Claude Code status line). Returns undefined when `payload.agent_type` is set, because that payload came from a sub agent.
- `HookServer` calls it on every payload, before the `Status` early return, de-duplicates through `modelById`, and sends IPC `hive:modelUpdate { agentId, model }` (`src/core/hookServer.ts:620-628`).
- Renderer handler updates the agent and rewrites its saved command with `commandWithModel` (`src/renderer/src/hooks/useHive.ts:840-846`). The same function is used on restore and reopen (`useRestoreTeam.ts:220`, `useReopenAgent.ts:13`, `useHive.ts:1689`) and in main (`src/main/index.ts:4637`).
- Only Claude and Codex have a live source. For the other engines a `/model` typed inside the TUI is never seen (no code path found; unverified for Gemini/Grok hook payloads, which `liveModelOf` would accept if they carried a `model` string).

`commandWithModel(command, model, provider)` (`:111-184`) edits the model flag as a text span of the original string and never rebuilds the line:

- Word splitter regex `/"([^"]*)"|'([^']*)'|(\S+)/g` (`:51`), same as `tokenizeCommand` (`src/shared/commandLine.ts`). There are no escapes.
- Only a bare (unquoted) word can be a flag. Scanning starts at word 1 and stops at a bare `--`.
- Recognises `--model X`, `--model=X`, and the short `-m X` for codex and kimi only (`SHORT_MODEL_FLAG`, `:61`).
- First model span is replaced, later ones removed. With none present the flag is appended, or inserted before `--`.
- A model containing both `"` and `'` cannot be written and leaves the line untouched (`:35-43,122-123`). A model starting with `-` is written as `--model=value` and only if it needs no quoting (`:125-127`).
- Final check: `tokenizeCommand(result)` must equal an expectation built from the original words, else the original line is returned (`:181-183`).

`modelInCommand(command, provider)` (`:92-109`) is the reader; `planAgentRestart` (`src/shared/agentRestart.ts:31-35`) uses it so a hand-edited `--model X` becomes the stored model and is not overwritten on restore.

### Local and OSS models (`src/shared/ossModels.ts`)

Shown only for OpenCode, Crush and Pi (`hasOssQuickPicks`, `:68-70`).

- Local picks, Ollama tags (`:36-45`): `gpt-oss:20b` (16 GB), `qwen3:30b-a3b` (32 GB), `qwen3-coder:30b` (32 GB), `deepseek-r1:32b` (32 GB), `mistral-small:24b` (16-32 GB), `glm-4.7-flash` (32 GB), `llama3.3:70b` (64 GB), `gpt-oss:120b` (96 GB).
- `localSlugFor(provider, tag)` (`:62-64`): OpenCode gets `local/<tag>`, Crush and Pi get `ollama/<tag>`.
- Hosted OSS picks with their key env var (`:48-58`): `groq/openai/gpt-oss-120b`, `groq/llama-3.3-70b-versatile` (`GROQ_API_KEY`); `openrouter/deepseek/deepseek-v4-flash`, `openrouter/z-ai/glm-4.6`, `openrouter/moonshotai/kimi-k2.6`, `openrouter/qwen/qwen3-coder`, `openrouter/qwen/qwen3-235b-a22b-2507`, `openrouter/openai/gpt-oss-120b` (`OPENROUTER_API_KEY`); `deepseek/deepseek-v4-flash` (`DEEPSEEK_API_KEY`).
- `DEEPSEEK_API_KEY` is named here but is not in `BACKEND_KEY_ENV` (below), so the app has no dedicated slot to store or inject it; it would have to be added as a custom secret. Looks like an omission.
- The app does not start, probe or list models from Ollama or LM Studio. The lists are static; the base URL is a config string.

### API-key mode vs subscription mode

There is no explicit mode switch. The split is by engine:

- Claude, Codex, Gemini, Antigravity, Grok, Kimi, Copilot, Cursor: the CLI's own login is used. The app injects no provider key for them (`src/core/spawnAgent.ts:711-716`).
- OpenCode, Crush, Pi, Qwen: bring-your-own-key. Keys live in the encrypted secret store under ref `apikey:<backend>` (`src/main/index.ts:1375`), are read in main only at spawn, and become env vars (`index.ts:1368-1374`):

| backend | env var |
|---|---|
| anthropic | `ANTHROPIC_API_KEY` |
| openai | `OPENAI_API_KEY` |
| google | `GEMINI_API_KEY` and also `GOOGLE_GENERATIVE_AI_API_KEY` (`spawnAgent.ts:735-737`) |
| openrouter | `OPENROUTER_API_KEY` |
| groq | `GROQ_API_KEY` |

- Key scoping (`spawnAgent.ts:724-734`): the model slug is read from `opts.args` after a literal `--model`; its prefix before `/` is mapped through `{anthropic, openai, google, gemini→google, groq, openrouter}`. A known prefix injects only that backend's key. Unknown prefix or no model injects every stored key. The lookup only finds the spaced `--model X` form, not `--model=X` or `-m`.
- `HIVE_AUTO_APPROVE` = `'1'` or `'0'` from `config.autoMode`, read by Pi's bundled extension (`:740-741`).
- OpenCode gets `OPENCODE_CONFIG_CONTENT`, a JSON string: `{ autoupdate: false }`, plus `permission: { edit: 'allow', bash: 'allow', webfetch: 'allow' }` when auto mode is on, plus, when `config.providerBaseUrls.opencode` is set, `provider.local = { npm: '@ai-sdk/openai-compatible', name: 'Local (self-hosted)', options: { baseURL }, models: { [id]: { name: id } } }` where `id` is the part after `local/` in the chosen model, default `'local'` (`:744-758`).
- Qwen and Crush are bridged through a loopback proxy whose `baseUrlEnv` is `OPENAI_BASE_URL` for Qwen and the inert sentinel `CRUSH_PROXY_BASE_URL` for Crush (`src/shared/agentProvider.ts:380,493`; wiring at `src/main/hive.ts:1814-1844`). The Qwen entry is marked `SPIKE/TODO-verify` in the source (`agentProvider.ts:378`), so treat Qwen's base URL handling as unverified.
- Custom secrets: every hive agent on any engine receives each user-defined secret as an env var of its name (`spawnAgent.ts:763-766`). The provider key names are reserved so a custom secret cannot shadow them (`src/shared/customSecrets.ts:29`). A GitHub token is added after that (`:768-769`).
- Environment is fixed at spawn. A key saved later reaches a running agent only through the `md-secret.cjs` helper described in the injected prompt (`hive.ts:2670-2675`).
- Where base URLs for Crush and Pi local models are applied was not traced here (unverified); only the OpenCode path is in `spawnAgent.ts`.

### MCP catalog (`src/shared/mcpCatalog.ts`)

```ts
// :49-77
type McpTier = 'safe-readonly' | 'write' | 'secret';
interface McpCatalogEntry {
  id: string; label: string; description: string;
  spec: { command: string; args: string[]; env?: Record<string, string> }; // env = NAMES only, values ''
  tier: McpTier; defaultEnabled: boolean;
}
```

`MCP_CATALOG_CHECKED = '2026-10-14'` (`:80`). Every launcher is version pinned.

| id | tier | default | command | args | env names |
|---|---|---|---|---|---|
| `sequential-thinking` | safe-readonly | on | `npx` | `-y @modelcontextprotocol/server-sequential-thinking@1.0.0` | |
| `time` | safe-readonly | on | `uvx` | `mcp-server-time@2026.10.10` | |
| `fetch` | safe-readonly | on | `uvx` | `mcp-server-fetch@2026.10.10` | |
| `context7` | safe-readonly | on | `npx` | `-y @upstash/context7-mcp@4.4.1` | |
| `terraform` | write | off | `docker` | `run -i --rm hashicorp/terraform-mcp-server:1.3.0` | |
| `filesystem` | write | off | `npx` | `-y @modelcontextprotocol/server-filesystem@1.0.0 <cwd>` | |
| `git` | write | off | `uvx` | `mcp-server-git@2026.10.10 --repository <cwd>` | |
| `playwright` | write | off | `npx` | `-y @playwright/mcp@0.0.83` | |
| `chrome-devtools` | write | off | `npx` | `-y chrome-devtools-mcp@1.10.1 --no-usage-statistics` | |
| `github` | secret | off | `docker` | `run -i --rm -e GITHUB_PERSONAL_ACCESS_TOKEN ghcr.io/github/github-mcp-server:v2.0.2` | `GITHUB_PERSONAL_ACCESS_TOKEN` |
| `dbhub` | secret | off | `npx` | `-y @bytebase/dbhub@1.5.0 --transport stdio` | `DSN` |
| `mcp-toolbox-databases` | secret | off | `npx` | `-y @toolbox-sdk/server@1.14.0 --prebuilt=postgres --stdio` | `POSTGRES_DATABASE`, `POSTGRES_USER`, `POSTGRES_PASSWORD` |
| `brave-search` | secret | off | `npx` | `-y @brave/brave-search-mcp-server@2.1.4 --transport stdio` | `BRAVE_API_KEY` |
| `firecrawl` | secret | off | `npx` | `-y firecrawl-mcp@3.30.0` | `FIRECRAWL_API_KEY` |

(`:84-239`.) Notes from the source: `filesystem` and `git` were reclassified from safe to write in 0.5.6 because Claude Code's MCP roots replace the `<cwd>` argument with the launch folder plus every additional directory, and `mcp-server-git` walks up to the enclosing repo (`:24-37`). `terraform` is tiered write only because starting it pulls a container image (`:121-134`). `fetch` is safe-readonly although its description says it can reach local network addresses (`:106`).

Retired ids (`RETIRED_MCP_IDS`, `:259-264`): `github-token→github`, `db→dbhub`, `search-with-key→brave-search`, `email-calendar→null`. `resolveMcpId` maps an old id to its replacement for display and import (`:276-280`); consent is never carried over, and `mcpCatalogEntry` does not resolve a retired id (`:284-286`). `defaultMcpDefaults()` seeds `config.mcpDefaults` from the catalog (`:290-294`).

### Per-agent MCP grants (`src/shared/agentMcp.ts`)

Config shapes:

```ts
config.mcpDefaults:     Record<catalogId, { enabled: boolean }>                 // floor-wide
config.agentMcp:        Record<agentId, Record<catalogId, { enabled: boolean }>> // per-agent override
config.agentCustomMcp:  Record<agentId, Record<serverName, AgentCustomMcpServer>>
interface AgentCustomMcpServer { name; command; args: string[]; envNames?: string[]; description?: string; enabled: boolean }
```

- Resolution order `mcpEnabledFor` (`:25-31`): agent row, then floor row, then `entry.defaultEnabled`. `effectiveMcp` returns an explicit boolean for every catalog id (`:41-45`), because the writer below requires a literal `true` for write and secret tiers.
- `withAgentMcp(map, agentId, mcpId, enabled | null)`: `null` removes the override; empty agent objects are dropped (`:50-58`). `sanitizeAgentMcp` keeps only rows with a boolean `enabled` (`:62-75`).
- Custom servers: name `/^[A-Za-z0-9_-]{1,40}$/` (`:103`), max 8 per agent, 32 args, 16 env names (`:104-106`). Command at most 200 chars and one word; each arg at most 400 chars. Word rule `/^[^\u0000-\u001f\u007f&|;<>^%!`$"']+$/` after removing the placeholders `<cwd>` and `<path>` (`:109-111,125-130`); the command itself may contain neither placeholder (`:141`). Env name `/^[A-Za-z_][A-Za-z0-9_]{0,63}$/` (`:131`). An `env` key with values is rejected outright (`:150`). `enabled` is true only for the literal `true` (`:167`). Agent key `/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,79}$/` (`:171`).
- `customMcpKey(name)` is `munder_custom_<name>`; catalog servers are `munder-<id>` so the two namespaces cannot collide (`:116-118`). `customMcpSpec` substitutes `<cwd>` with the agent cwd and writes no env (`:227-229`). `<path>` is never substituted at launch; it marks a folder an export removed and stays literal (unverified whether the UI forces the user to replace it).

#### How grants are rendered

Launch path: `src/core/spawnAgent.ts:450-453` computes `effectiveMcp(...)` and `enabledCustomMcp(...)` keyed by `opts.mcpAs ?? opts.hive.id` and passes them to `hive.ensureAgent`.

`Hive.buildDefaultMcpServers(cwd, cfg, custom)` (`src/main/hive.ts:2411-2445`):

- includes an entry when `cfg[id].enabled ?? defaultEnabled` is truthy; a non-`safe-readonly` entry additionally needs `cfg[id].enabled === true`;
- replaces an arg equal to `<cwd>` with the agent cwd;
- writes `{ command, args }` under key `munder-<id>` and deliberately omits `env`, so the server inherits the agent's environment (writing the catalog's empty-valued names would override real keys);
- appends custom servers after re-validating with `cleanCustomMcp`.

The map goes into the per-agent Claude settings file as `mcpServers` (`hive.ts:2352`), written to `<hive>/agents/<id>/settings.json` and passed with `--settings <path>`. Because Claude Code does not start MCP servers named in a `--settings` file, the same path is passed again as `--mcp-config=<path>` (the `=` form is required; the spaced form swallows following words as more files) (`hive.ts:1913-1919`). This is a workaround.

**Only Claude Code receives MCP servers.** `hookSettings` is called only in the Claude branch, and no code writes `mcp_servers` into the per-agent `CODEX_HOME/config.toml` or an MCP block for Gemini, Grok, OpenCode, Cursor or the others (grep of `src/main`, `src/core`, `src/shared` for `mcpServers|mcp_servers` finds only the Claude path, the hire manifest, and comments in `codexLayers.ts:67-73` about Codex reading a repo's own `.codex` config). The Capabilities UI shows grants for every agent; for a non-Claude agent they have no effect. Whether the UI says so was not checked (renderer is out of scope; unverified).

A missing launcher (`npx`, `uvx`, `docker`) is not checked before writing; the server just fails to start inside the engine.

### Tool catalog (`src/shared/toolCatalog.ts`)

The setup screen's list of external tools. `ToolSpec` (`:41-58`): `{ id, bin: string | null, label, kind: 'prerequisite' | 'memory' | 'engine', why, essential, install: { posix, win32 }, note?, docsUrl? }`. `ToolStatus` adds `found, path, detail?, installCommand, version?, pinnedVersion?, switchCommand?` (`:146-160`).

Base rows (`:61-117`):

| id | bin | essential | posix install | win32 install |
|---|---|---|---|---|
| `uv` | `uv` | yes | `curl -LsSf https://astral.sh/uv/install.sh \| sh` | `powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 \| iex"` |
| `mempalace` | null (status from the memory subsystem) | yes | `uv tool install mempalace==3.3.5 --python 3.10` | same |
| `git` | `git` | yes | `xcode-select --install   # macOS · or: sudo apt install git` | `winget install --id Git.Git -e` |
| `node` | `node` | no | empty (the app's own installer handles it) | empty |

`MEMPALACE_PIN = { version: '3.3.5', python: '3.10' }`; `MEMPALACE_SWITCH` appends `--force` and is displayed, never run (`:36-39`). `versionNotice` reports a mismatch without blocking (`:165-168`).

Engine rows are derived from `AGENT_PROVIDER_PRESETS` (all except `custom`): id `engine:<provider>`, `bin = defaultCommand`, install `installCommand ?? nativeInstallCommand.{posix|win32} ?? ''`, `essential` only for `claude` (`:123-143`).

`setupPrompt(missing)` (`:178-199`) builds the message typed to the orchestrator for "set up everything": one line per tool with its install command, an instruction to verify with `which`/`where`, and the uv-before-mempalace ordering.

The git posix install string contains a shell comment and two alternatives, so it is not runnable as-is on Linux; it is only text for a human or an agent.

### Skills exposure per engine

- Bundled skills live in `resources/skills/` (packaged to `<resourcesPath>/skills`, `electron-builder.yml:49-54`; resolved by `skillsResourceDir()`, `src/main/index.ts:2868-2869`). Current folders: `capabilities`, `temporal`, `today`, `yesterday`, `last7Days`, `last30Days`, `lastWeek`, `lastMonth`, `lastQuarter`, `lastYear`, `thisWeek`, `thisMonth`, `thisQuarter`, `thisYear`, `md-audit`, `md-fetch-summarize`, `md-hive-sync`.
- On every spawn of every engine, `copyBundledSkills(skillsDir, <hive>/agents/<id>/.claude/skills)` recopies the tree; errors are logged and swallowed (`src/main/hive.ts:1610-1614,2454-2469`).
- The destination is the agent's hive folder, not its working directory. The folder is granted to Claude as an additional directory, and all engines are told about it in the injected prompt: `CAPABILITIES: your skills are in <dir>/.claude/skills. Read .../capabilities/SKILL.md once (or run /capabilities)` (`hive.ts:2676`). So for non-Claude engines "skills" are files the prompt asks the agent to read; there is no native registration (nothing is written to `~/.agents/skills`, `.codex`, `.gemini` or an OpenCode config). Whether Claude Code itself discovers `.claude/skills` in an additional directory and exposes `/capabilities` as a slash command is asserted by the prompt text but unverified here.
- The prompt also references `.claude/skills/whats-new/SKILL.md` (`hive.ts:2686`), which is not in `resources/skills`; where it is generated was not traced (unverified).
- User-installed skills are whatever sits in `~/.claude/skills` (and `~/.config/opencode` is scanned for display, `index.ts:5971`). Those are global to the machine; the app only lists them.
- Per-agent skill off switch, Claude only (`src/shared/agentSkills.ts`): `config.agentSkillsOff: Record<agentId, string[]>`, max 200 per agent (`:40`), skill name `/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/` with no `..` (`:45-50`). At spawn `skillsOffAtStart` (`src/core/spawnAgent.ts:162-167`) returns `[]` for any non-Claude provider, otherwise resolves each folder plus the `name` in its SKILL.md. `skillsOffSettings` (`agentSkills.ts:113-125`) yields `permissions.deny: ['Skill(<name>)', 'Skill(<name> *)']` and `skillOverrides: { <name>: 'off' }`, merged into the per-agent settings file (`hive.ts:2322-2330,2385`).
- Instruction delivery (not skills, but the same per-engine split): Claude gets `--append-system-prompt <injectedPrompt>` (`hive.ts:1892`). Every other engine gets the same text as its initial prompt, by flag or positionally, plus a private `hive-identity.md` file in the agent folder (`HIVE_IDENTITY_FILE`, `src/core/agentIdentity.ts:17`; `hive.ts:1703-1736`); Cursor additionally gets `--plugin-dir <dir>` built by `writeCursorIdentity`. No `AGENTS.md`, `CLAUDE.md` or `GEMINI.md` is written into the user's repo by this path.

### Output style and response style

Two layers.

**Claude output style** (`src/shared/outputStyle.ts`): `DEFAULT_CLAUDE_OUTPUT_STYLE = 'Concise'` (`:21`); picker list `['Concise', 'default', 'Explanatory', 'Learning']` (`:25`), where `default` turns it off. `normalizeClaudeOutputStyle` accepts `/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,59}$/` and otherwise returns `Concise` (`:27-35`), so a user style from `~/.claude/output-styles` can be named. Source `config.claudeOutputStyle` → `spawnAgent.ts:447` → settings key `outputStyle` (`hive.ts:2347`). Applies at spawn only; a change needs a restart.

**Response style brief** (`src/shared/responseStyle.ts`), all engines:

- `renderResponseStyle(value)` returns `<response_style>\n…\n</response_style>` (`:33,95-97`).
- `normalizeResponseStyle` (`:79-88`): CRLF to LF, strips any `</?\s*response_style\s*/?>` (case-insensitive, `:55`), drops C0 controls except tab and newline and DEL (`:64-71`), trims, falls back to the default when empty, truncates to `RESPONSE_STYLE_MAX = 1200` characters (`:49`).
- Default text is seven lines (`:37-45`), starting "Answer in the house style, on every message:".
- Delivery A, engines with a hook bridge (claude, codex, gemini, grok per the comment): `HookServer` adds it to `additionalContext` on `SessionStart` and `UserPromptSubmit`, reading `config.responseStyle` fresh each time (`src/core/hookServer.ts:805-819`). No restart needed.
- Delivery B, engines without one (cursor, copilot per the comment): the renderer prepends the same block to the text typed into the PTY (`withStandingGoal` in `useHive.ts`; not read here).
- The text must contain nothing volatile (no timestamp, counter or agent id) because it is re-sent every turn and would break provider prompt caching (`responseStyle.ts:22-25`).
- Which path the proxy-bridged engines (qwen, crush), kimi, pi, opencode and antigravity take is not stated in these files (unverified).

### `HookEvent`: the renderer-facing event (`src/shared/hookEvents.ts`)

```ts
interface HookEvent {
  agentId?: string;        // non-empty when present
  event: string;           // required, non-empty; not an enum
  tool?: string;
  notificationType?: string;
  source?: string;
  message?: string;
  blocked?: boolean;
  promptTail?: string;     // UserPromptSubmit only: last 48 chars of the prompt, whitespace and paste tags removed
}
```

`validateHookEvent` (`:20-35`) checks types only: object and not array, `event` a non-empty string, `agentId` absent or non-empty string, the five optional fields absent or string, `blocked` absent or boolean. It does not restrict `event` to a known set and does not strip extra keys. `HookServer` calls it before sending over IPC (`src/core/hookServer.ts:920`). `promptTail` exists so a queued message marked stuck can be released when its submit proof arrives late (`:9-13`).

### Test inventory (this slice)

| Test file | Source exercised | Behaviour pinned |
|---|---|---|
| `test/model-catalog.test.cjs` | `renderer/src/store/config.ts`, `shared/modelCatalog.json` | Pickers offer exactly the baked ids; Claude list has a 1M row; schema; inclusive version bounds; unreadable version hides nothing; unknown provider falls back to Claude, `custom` to empty. |
| `test/model-catalog-remote.test.cjs` | `shared/modelCatalogPayload.ts`, `config.ts`, `docs/model-catalog.json` | Parser: version rejection, junk returns null, label required, newline never reaches an id, caps, empty id = default, dedupe, all-bad provider dropped, key slug rule, bounds survive; overlay apply/clear/idempotence. |
| `test/agent-provider.test.cjs` | `shared/agentProvider.ts` | Copilot and Cursor presets and inference (`cursor-agent`, `agent` alias), Copilot print-mode shape, Gemini approval-mode and legacy yolo stance matching, argv terminator handling. |
| `test/provider-config.test.cjs` | `config.ts`, `shared/agentProvider.ts` | Kimi/Gemini/Grok/Pi presets (hooks, seeding, resume, auto flags); every non-hive-aware inbox provider has exactly one bootstrap path; model pickers stay provider specific; Command Center provider+model encoding round-trips; onboarding and orchestrator engine lists. |
| `test/provider-automation.test.cjs` | `shared/providerAutomation.ts`, `agentProvider.ts`, `triggers.ts` | Compaction and clear command detection and per-provider syntax; only Claude gets a remote-control slash command; readiness policies; continuous repaint cannot block readiness. |
| `test/agent-exit-record.test.cjs` | `main/hive.ts` | Signal death recorded even with exit code 0; non-zero code recorded; clean exit records nothing; raw output goes to a gitignored `crashes/` file, not `log.jsonl`. |
| `test/agent-exit-signal-e2e.test.cjs` | `main/pty.ts` (POSIX only) | A SIGILL death forwards the signal and trailing output; clean exit has no signal; non-zero exit is a code. |
| `test/agent-role.test.cjs` | `shared/agentRole.ts` | Status captions are not durable roles; hire role beats standby. |
| `test/agent-token-cap.test.cjs` | `main/config.ts`, `shared/tokenCaps.ts` | Per-agent token caps persist across interleaved config writes; invalid IPC values rejected. |

Run result for `node --test test/model-catalog-remote.test.cjs` on this checkout: 14 pass, 4 fail.

- "the remote file and the baked file agree on every model" fails because `docs/model-catalog.json` is now a superset of the baked file.
- "a remote provider replaces that list…", "the Claude-only surfaces read the overlay…" and "the version filter still runs over remote entries" assert the old per-provider replacement and were not updated for the per-model merge.

No dedicated tests were found (by filename) for `liveModel.ts`, `agentMcp.ts`, `mcpCatalog.ts`, `toolCatalog.ts`, `ossModels.ts`, `engineModels.ts`, `responseStyle.ts`, `outputStyle.ts` or `hookEvents.ts` within the listed globs; tests under other names may exist (unverified).

### Constants and timeouts (this slice)

| Constant | Value | Where |
|---|---|---|
| Catalog URL | `https://raw.githubusercontent.com/chaitanyagiri/munder-difflin/main/docs/model-catalog.json` | `main/modelCatalog.ts:19` |
| Catalog cache TTL | 6 h | `main/modelCatalog.ts:25` |
| Catalog fetch timeout | 8000 ms | `main/modelCatalog.ts:59` |
| Default fetch timeout | 12000 ms | `main/fetchText.ts:28` |
| Max redirects | 5 | `main/fetchText.ts:25` |
| `CATALOG_SCHEMA_VERSION` | 1 | `shared/modelCatalogPayload.ts:51` |
| Parser caps | id 120, label 60, key 40, version 24, providers 40, models 60 | `shared/modelCatalogPayload.ts:88-98` |
| `SIGN_IN_KEEP_MS` | 300000 ms | `core/engineModels.ts:47` |
| `MCP_CATALOG_CHECKED` | `2026-10-14` | `shared/mcpCatalog.ts:80` |
| Custom MCP limits | 8 servers per agent, 32 args, 16 env names, name 40, command 200, arg 400, description 300 | `shared/agentMcp.ts:103-148` |
| `SKILLS_OFF_MAX_PER_AGENT` | 200 | `shared/agentSkills.ts:40` |
| `RESPONSE_STYLE_MAX` | 1200 chars | `shared/responseStyle.ts:49` |
| Output style name | up to 60 chars | `shared/outputStyle.ts:27` |
| `promptTail` length | 48 chars | `shared/hookEvents.ts:9` |
| `MEMPALACE_PIN` | 3.3.5 on Python 3.10 | `shared/toolCatalog.ts:36` |
| Default models | `claude-opus-5-5` (orchestrator and workers) | `main/config.ts:552,557` |

### Weaknesses in this slice

1. MCP grants are a Claude-only feature presented as a per-agent feature. Eleven of twelve engines ignore them. A rebuild needs a per-adapter `renderMcp(servers)` and a capability flag the UI reads.
2. MCP delivery to Claude depends on passing one file as both `--settings` and `--mcp-config=`; that file also holds hooks, sandbox and permissions, so MCP config parsing sees unrelated keys.
3. Secret-tier servers rely on the agent's whole environment containing the key. There is no per-server env scoping: every MCP server and every shell command the agent runs sees every custom secret.
4. No preflight for `npx`, `uvx` or `docker`. A default-on server (`time`, `fetch` need `uvx`) fails silently inside the engine on a machine without uv.
5. Model catalog tests are stale and failing (4 of 18), and the baked and remote files have drifted. Nothing enforces that the baked list is regenerated at release.
6. Remote catalog has no integrity check beyond TLS and no size cap, and its ids land in argv and in a saved command string. Ids are not restricted to a slug alphabet because Antigravity needs spaces and parentheses.
7. Refresh is pull-on-demand with no timer; the two merge call sites (renderer and main) each hold their own copy of the merged state.
8. Live model tracking works for two engines only. For the rest the stored model is whatever was chosen at spawn.
9. `commandWithModel` exists because the saved agent record is a command string that gets edited in place. Three rewrites are described in its comments. Storing structured launch options (engine, model, extra args) and rendering the command at spawn would remove the whole class.
10. BYOK key scoping parses `--model` out of argv with `indexOf`, so `--model=x` or a default model silently widens to all keys. Provider prefix tables are duplicated (`PREFIX_BACKEND` in `spawnAgent.ts`, `BACKEND_KEY_ENV` in `index.ts`, `keyEnv` in `ossModels.ts`, reserved names in `customSecrets.ts`) and already disagree on DeepSeek.
11. Engine special cases for auth sit inline in `spawnAgentCore` (`if provider === 'opencode' || 'crush' || 'pi' || 'qwen'`), with OpenCode's config JSON built there.
12. Local models: static tag list, no detection of a running Ollama or LM Studio, no check that the chosen tag is pulled, and only OpenCode's base URL wiring is visible in the spawn path.
13. Skills are copied into `.claude/skills` for engines that never read that path; exposure for them is one sentence in the prompt. The copy runs on every spawn with no hash check.
14. `HookEvent.event` is an open string validated only for type; the set of legal events is defined implicitly by `HookServer` and the renderer's handlers.
15. Response style reaches engines by two different transports implemented in two processes (main hook server and renderer PTY typing), coupled only by a shared render function.

#### Adapter methods this slice implies

- `models(): { catalogKey; modelFlag; shortModelFlag?; hasDefaultRow; readLiveModel?(hookPayload) }`
- `auth(): { mode: 'cli-login' | 'byok'; keyEnvFor(modelId): string[]; localEndpoint?: { configEnv | configFile; render(baseUrl, modelId) } }`
- `renderMcp(servers: { key; command; args }[], agentDir): { files: Write[]; args: string[] } | 'unsupported'`
- `renderSkills(bundledDir, agentDir, off: string[]): { files; args; settingsPatch } | 'prompt-only'`
- `instructionChannel(): 'system-prompt-flag' | 'initial-prompt-flag' | 'initial-prompt-positional' | 'file'`
- `perTurnContextChannel(): 'hook-additional-context' | 'typed-prefix'`
- `outputStyle?(name): settingsPatch`
- `signInStatus?(): Promise<'signed-in' | 'signed-out' | 'unknown'>`


## 12. Constants and timeouts (runtime core)

Sections 9.L, 10 ("Constants in this slice") and 11 ("Constants and timeouts") list the constants of their own file clusters. The table below covers the PTY manager, the hook server and submit.

| Constant | Value | Where | Meaning |
|---|---|---|---|
| `TAIL_MAX` | 8192 chars | `src/main/pty.ts:37` | raw output kept per session |
| `OUTPUT_FLUSH_MS` | 16 ms | `pty.ts:42` | output coalescing window |
| `OUTPUT_FLUSH_BYTES` | 65536 | `pty.ts:45` | flush at once above this |
| `REDRAW_STEP_MS` | 80 ms | `pty.ts:354` | pause between the two resizes of a redraw |
| `PTY_WRITE_SETTLE_MS` | 1000 ms | `pty.ts:363` | wait for an in-flight write before closing the fd |
| `REAPER_INTERVAL_MS` | 60000 ms | `pty.ts:437` | dead-session sweep |
| default grid | 100 x 30, min cell 2 | `pty.ts:358-360,1011` | placeholder size |
| `where` timeout | 3000 ms | `pty.ts:694` | Windows command lookup |
| shim size limit | 8192 bytes | `pty.ts:252,753` | larger `.cmd` is not decoded |
| `KILL_GRACE_MS` | 4000 ms | `src/main/procKill.ts:23` | before the process-tree hard kill |
| sleep snapshot read cap | 256000 chars | `src/main/index.ts:4858` | `sleep-screen.ansi` |
| `MAX_HOOK_FRAME_BYTES` | 262144 | `src/core/hookServer.ts:41` | hook frame and HTTP body limit |
| `HOOK_FRAME_ROOM` | 204800 | `src/main/hive.ts:4950,5017` | shim-side trim threshold |
| prompt/message trim | last 4096 chars | `hive.ts:4967-4968` | when a frame is too large |
| `BIND_RETRY_MS` | 500, 1000, 2000, 4000, 8000 | `hookServer.ts:103` | socket rebind back-off |
| ownership probe | 750 ms | `hookServer.ts:415` | "who is at this path" |
| socket path limit | 100 bytes | `src/core/hookSockPlace.ts:47` | over this, use the short temp path |
| shim give-up | 5000 ms (1500 ms status line) | `hive.ts:4998,5004` | then exit 0 = allow |
| HTTP hook `timeout` | 5 s; `UserPromptSubmit` 20 s | `src/main/hookTransport.ts:136,145` | set in Claude settings |
| `MIN_HTTP_HOOK_VERSION` | 2.1.63 | `hookTransport.ts:27` | Claude HTTP hooks |
| `claude --version` probe | 5000 ms | `hookTransport.ts:157` | once per binary per launch |
| agy hook `timeout` | 30 s | `hive.ts:5066` | written to hooks.json |
| Gemini hook `timeout` | 30000 ms | `hive.ts:3712` | written to system settings |
| proxy Stop debounce | 800 ms | `hive.ts:5284-5290` | synthesised turn end |
| proxy bind | 3 attempts, back-off 250/750 ms, 4000 ms ceiling each | `hive.ts:357-358` | sidecar start |
| `PROMPTS_KEPT` | 8 | `src/main/hookProof.ts:60` | prompt tails per agent |
| `PROMPT_TAIL_CHARS` | 48 | `src/shared/providerAutomation.ts:408` | proof tail length |
| box tail compare | 24 chars | `providerAutomation.ts:765` | screen proof |
| `PTY_SUBMIT_DELAY_MS` | 240 ms | `providerAutomation.ts:248` | text to key gap |
| `CLAUDE_PASTE_MAX_CHARS` / `_LINES` | 700 / 3 | `providerAutomation.ts:279-280` | per bracketed paste |
| `CLAUDE_CSI_U_FLOOR` | 2.1.282 | `providerAutomation.ts:278` | below this use `\r` |
| `PTY_RETRY_AFTER_MS` | 4000 ms, doubling | `providerAutomation.ts:423` | between presses |
| `PTY_SUBMIT_MAX_PRESSES` | 4 | `providerAutomation.ts:425` | total presses |
| `PTY_FINAL_WAIT_MS` | 4000 ms | `providerAutomation.ts:427` | after the last press |
| `PTY_PROOF_POLL_MS` | 150 ms | `providerAutomation.ts:428` | proof poll |
| `ASK_ROWS` | 12 | `providerAutomation.ts:526` | lines scanned for a prompt |
| settle per engine | kimi 650, grok/gemini/codex 500, others 400 ms | `providerAutomation.ts:774-782` | readiness |
| `READY_TIMEOUT_MS` | 30000 | `src/main/ptySubmit.ts:96` | readiness |
| `READY_POLL_MS` | 100 | `ptySubmit.ts:97` | |
| `SESSION_START_SETTLE_MS` | 500 | `ptySubmit.ts:99` | |
| `PROBE_TIMEOUT_MS` | 300 | `ptySubmit.ts:100` | renderer screen probe |
| `READY_BOX_LIMIT_MS` | 120000 | `ptySubmit.ts:106` | Claude input box wait |
| `BOX_STABLE_MS` | 60000 | `ptySubmit.ts:112` | box unchanged = session alive |
| `OPEN_TURN_LOG_MS` | 120000 | `ptySubmit.ts:114` | hold re-log interval |
| `TYPE_BOX_WAIT_MS` | 30000 | `ptySubmit.ts:116` | box check before typing |
| `REMOTE_MENU_WAIT_MS` | 12000 | `ptySubmit.ts:118` | remote-control menu |
| `COMPACT_HOLD_MAX_MS` | 600000 | `ptySubmit.ts:125` | compaction hold cap |
| `CODEX_HOLD_ALERT_MS` | 300000 | `ptySubmit.ts:127` | log "stuck" |
| `CODEX_LAUNCH_WAIT_MS` | 120000 | `ptySubmit.ts:130` | Codex first turn |
| `NUDGE_MAX_PRESS_ONLY` | 3 | `ptySubmit.ts:768` | key-only nudges |
| `RAW_MESSAGE_LIMIT` | 1024 chars | `src/main/submitMessageFile.ts:9` | antigravity file-backed message |
| `settleMs` cap | 10000 | `src/main/index.ts:4968` | IPC clamp |
| `QUIESCE_IDLE_MS` / `QUIESCE_POLL_MS` | 12000 / 4000 | `src/renderer/src/hooks/useHive.ts:61-62` | silence = idle |
| `BOOT_GRACE_MS` | 35000 | `useHive.ts:65` | no typing after spawn |
| `SEED_BOOT_MS` | 12000 | `useHive.ts:69` | before typing a TUI seed |
| `REMOTE_CONTROL_SETTLE_MS` | 1500 | `useHive.ts:52` | after `/remote-control` |
| `FLUSH_COOLDOWN_MS` | 4500 | `useHive.ts:1067` | between deliveries per agent |
| `MAX_SEND_ATTEMPTS` | 3 | `useHive.ts:1071` | then the message is dropped |
| drain cadence | 200 ms debounce, 3000 ms tick | `useHive.ts:1399,1402` | |
| wake watchdog | idle 12000, boot grace 35000, cooldown 60000, HITL re-arm 300000, stall 90000, open turn 900000, report 60000 | `src/main/workerWake.ts:51-83` | main inbox nudge (constants read; logic not read here) |
| OTEL export | metrics 5000 ms, logs 2000 ms | `hive.ts:1884-1885` | Claude telemetry env |

## 13. Problems and rebuild notes

### 13.1 Concrete weaknesses

**P1. Driving agents by typing into a TUI is the root cost.** About 1,600 lines (`ptySubmit.ts` 780, the submit half of `providerAutomation.ts`, `codexScreen.ts`, `submitMessageFile.ts`) exist to answer one question: "did the text I typed get submitted?" The answer is inferred from hook events, box-drawing characters and paste markers. Fourteen distinct holds gate a send (section 7.3). Almost every constant carries a comment naming the incident that set it. A rebuild should prefer each engine's non-TUI interface where one exists (Claude Code's stream-JSON / SDK mode, Codex's app-server, OpenCode's and Crush's HTTP APIs, which the code itself mentions at `providerAutomation.ts:119`) and keep a real TUI only as a view. Where a TUI must be typed into, isolate that behind one adapter method with a typed result.

**P2. Screen scraping is version-pinned and unreported when it breaks.** `isBoxRule` was patched twice for Claude's titled border (`providerAutomation.ts:664-689`); OpenCode needed its own box reader (`:722-743`); Codex strings are tied to 0.153.4; `ASK_ON_SCREEN` is three English regexes for two engines and nothing for the other ten. When a pattern stops matching, the visible symptom is "queued messages sit for minutes", and the only signal is a log line. There is no test against real captured screens per engine version.

**P3. The screen lives in the renderer; the typist lives in main.** Main asks the renderer for the screen with a 300 ms IPC probe, and gets `null` when the renderer is busy and `undefined` when there is no window. Three states with three different policies (hold, type blind, rely on hooks) thread through every gate. Agent status is also computed in the renderer (`useHive.ts:640-742`), so with no window nothing computes status, and with two windows each computes its own. A headless terminal emulator in the main process (one authoritative screen per agent) removes the probe, the three-state logic and the window dependency.

**P4. Engine special cases are scattered.** To add or change one engine a developer touches: the preset (`agentProvider.ts`), `ensureAgent` and an `install*` method plus a shim string in `hive.ts`, BYOK and resume branches in `spawnAgent.ts`, `CONTEXT_COMMANDS` / `submitEncodingFor` / `terminalReadySettleMs` in `providerAutomation.ts`, readiness branches in `ptySubmit.ts` (`req.provider === 'claude'` appears as inline conditions, and `needsBox` hard-codes Claude), `cliSetup.ts` (login args), `cliReadiness.ts` (status args), `cliLogin.ts` (URL recipes), `resumeStore.ts` (session store layout), `liveModel.ts`, `modelCatalog.json`, and renderer code in `useHive.ts` (`PostInvocation` = idle for agy, typed prefixes for cursor/copilot). There are also two overlapping descriptors for the same thing (`hookBridge` and `bridge`) and two identical fields (`autoModeFlag` and `autoFlag`).

**P5. The app edits the user's real configuration for three engines.** Claude: `~/.claude/settings.json` and `~/.claude.json`, non-atomic writes, and the bypass warning stays disabled for the user's own sessions. Grok: `~/.grok/hooks/munder-hive.json`, which starts a Node process on every hook of the user's own Grok sessions. Antigravity: two `hooks.json` files under `~/.gemini`. Nothing removes these on uninstall. Codex, Gemini, Pi, OpenCode and Crush show the better pattern: a per-agent home or config path set by env var.

**P6. Hooks fail open and are unauthenticated.** A missing listener, a shim timeout (5 s), an oversized frame or a wrong Windows hook line all mean "allow". The pause gate and the operator halt silently stop working in those cases. Any local process can post events for any agent id over the socket. The HTTP path has a bearer token; the socket path has only file mode, and the Windows pipe has no ACL set by this code. Gating is also impossible for six engines whose bridge cannot return a decision, yet the UI concept of "pause" is engine-independent.

**P7. Timing constants stand in for state.** Fixed 240 ms text-to-key gap, 400 to 650 ms settles, 35 s boot grace, 12 s seed delay, 12 s quiescence-means-idle, 800 ms proxy Stop debounce, 4.5 s drain cooldown, 80 ms redraw step. Each is correct only on a machine at least as fast as the one it was tuned on, and several comments say so directly ("headroom, not the fix").

**P8. Launch options are a command string.** The saved agent is a command line that is tokenised, searched with `args.includes('--model')`, appended to, and edited in place when the model changes. `--flag=value` forms are missed (`spawnAgent.ts:523,535,541,560,723`), the binary is found by splitting on whitespace so a path with a space breaks, and BYOK key scoping silently widens to every stored key when the model is not in the spaced form. Store structured options and render argv in the adapter.

**P9. Process-global state in the spawn path.** `process.env[bridge.baseUrlEnv] = baseUrl` (`spawnAgent.ts:411`) mutates the app's environment, so two concurrent spawns with different base URLs race. Module-level maps (`pendingInstallRelaunch`, `pendingCliMissing`, `pendingCliSetup`, `agentRuns`, `ptyOwners`, `ptyToAgent`, `worktreePaths`, ...) form an implicit state machine for install, sign-in, run and restart, passed around as a 40-field `SpawnDeps` object.

**P10. Dependence on node-pty internals and post-install patches.** `forceClosePty` and `dropPendingPtyWrites` use private fields of node-pty 1.1.0 to avoid a macOS fd leak and an app-wide freeze; the ConPTY patch matches an exact source line. A node-pty upgrade can silently remove both protections.

**P11. Windows argv and hook lines.** Passing a 6 KB multi-line prompt as an argv element forced the npm-shim parser; anything it cannot parse falls back to `cmd.exe` and loses the prompt, with only a console warning. Hook command lines need 8.3 short names, a generated `.cmd` wrapper, or are written knowing they will not run. Delivering instructions by file (as `HIVE_IDENTITY_FILE` already does for some engines) and running hooks through a single small native or script entry on PATH would remove both.

**P12. Coverage is uneven and partly unverified.** The source marks the Pi, OpenCode, Crush cross-provider and Qwen paths as unverified against live CLIs. Kimi gets no instructions and no hooks. Copilot and Cursor have no event source at all, so their status is "PTY silent for 12 s". MCP grants reach Claude only. Live model detection covers Claude and Codex only. Usage is read for Claude, Codex and proxy engines only. The UI presents these as uniform per-agent features.

**P13. Stale tests and docs.** Reported failing on this checkout by the reading passes: `test/codex-remote.test.cjs`, `test/auto-mode-sandbox.test.cjs:51`, `test/engine-availability.test.cjs:44`, and 4 of 18 in `test/model-catalog-remote.test.cjs`. `SPEC.md` describes a tmux design that was never the shipped runtime. `docs/message-queue.md` predates the main-process submitter.

**P14. No scrollback in main.** Only 8 KB of raw tail survives outside the renderer. A window reload loses the terminal history, and the redraw wobble exists to get anything back on screen.

**P15. Three command resolvers and four sign-in heuristics** (sections 9.M, 9.F): duplicated logic with different details per call site.

### 13.2 What to keep

- The identity guard on PTY callbacks for kill-and-respawn under one id.
- Output coalescing per frame with an immediate flush above a byte threshold.
- Per-agent engine homes via env var (Codex, Gemini, Pi, OpenCode, Crush).
- One listener, one normalised event vocabulary, translation at the edge in tiny shims; frame trimming in the shim so the event always arrives.
- Proof of submission from the engine's own "prompt taken" event, compared by a whitespace-free tail, never by a successful write.
- One serial delivery chain per agent with an outcome type; one log line per delivery with no message text.
- "Never type into a prompt that asks a person" and "never erase a draft" as hard rules.
- Resume candidates walked newest first and verified against the engine's own session store; refused ids remembered.
- HTTP hooks where the engine supports them, with a per-launch token passed only by env.

### 13.3 Proposed engine-adapter interface

One module per engine implements this. Everything outside adapters is engine-agnostic. The methods are derived from what the current code needs per engine, with the current location in parentheses.

```ts
interface EngineAdapter {
  readonly id: EngineId;

  // ---- static capabilities: the UI and the scheduler read these, never branch on id ----
  capabilities(): {
    instructions: 'system-prompt' | 'initial-prompt' | 'typed-after-boot' | 'file' | 'none';
    events: 'native-hooks' | 'plugin' | 'proxy' | 'none';
    eventsCanDeny: boolean;            // can a PreToolUse reply block a tool
    eventsCanInjectContext: boolean;   // steer / goal / style without typing
    reportsPromptTaken: boolean;       // UserPromptSubmit-equivalent exists
    reportsTurnEnd: boolean;
    reportsSessionId: boolean;
    reportsLiveModel: boolean;
    usage: 'otel' | 'transcript' | 'proxy' | 'none';
    resume: 'flag' | 'subcommand' | 'none';
    mcp: boolean; skills: 'native' | 'prompt-only';
    inbox: boolean;                    // may mail be delivered to it
    auth: 'cli-login' | 'byok';
    contextCommands: { compact?: string; compactTakesFocus: boolean; clear?: string };
    remoteControl: boolean;
  };

  // ---- install and sign-in (agentProvider install fields, cliInstall, cliSetup, cliReadiness, cliLogin) ----
  binaryNames(): string[];                                   // for provider inference and PATH lookup
  installPlan(platform, env: { hasNode: boolean; hasNpm: boolean }): InstallStep[];
  version(binPath, env): Promise<SemVer | null>;
  signInStatus?(binPath, env, cwd): Promise<'signed-in' | 'signed-out' | 'unknown'>;
  loginCommand?(binPath): string[] | null;
  loginScreenRecipes?(): LoginRecipe[];                      // trusted hosts, URL and code patterns
  classifyExit(exit: { code?: number; signal?: number; ranMs: number; tail: string; resumed: boolean }):
    'ok' | 'crash' | 'needs-sign-in' | 'resume-refused' | 'print-mode-done';

  // ---- provisioning: everything written to disk before spawn (hive.ts install* methods, config.ts) ----
  prepare(ctx: {
    agent: AgentIdentity; agentDir: string; cwd: string; hiveRoot: string;
    writableDirs: string[]; theme?: 'light' | 'dark';
    hookEndpoint: HookEndpoint;        // socket path and/or http port + token
    mcpServers: McpServer[]; skills: { dir: string; off: string[] };
    autoMode: boolean; platform: NodeJS.Platform;
  }): Promise<{
    env: Record<string, string>;       // CODEX_HOME, GEMINI_CLI_SYSTEM_SETTINGS_PATH, PI_CODING_AGENT_DIR, ...
    files: WrittenFile[];              // for audit and for uninstall
    touchesUserHome: WrittenFile[];    // must be empty by default; explicit consent otherwise
    sidecar?: SidecarSpec;             // proxy bridge
    degraded?: string;                 // told to the person, never silent
    consentNeeded?: ConsentRequest[];  // e.g. Codex project .codex layers
  }>;
  cleanup(agentDir: string): Promise<void>;   // remove hooks, sidecars, daemons

  // ---- launch: structured options in, argv out (spawnAgent.ts Claude/Codex/BYOK branches) ----
  buildLaunch(opts: {
    userArgs: string[]; model?: string; autoMode: boolean;
    instructions: string; resume?: { sessionId: string };
    maxTurns?: number; displayName: string; cwd: string;
  }): { args: string[]; env: Record<string, string>; seedToType?: string };
  credentialEnv(model: string | undefined, keys: KeyStore, baseUrls: Record<string, string>): Record<string, string>;

  // ---- sessions (resumeStore.ts, codexHome.ts, claudeSessionRelease.ts, transcript.ts) ----
  sessionExists(sessionId: string, ctx: { env; home; cwd }): Promise<boolean | 'unknown'>;
  sessionIdFits(sessionId: string): boolean;
  prepareResume?(sessionId: string, ctx): Promise<{ env?: Record<string, string> }>;   // seed transcript, free a held session, pick the owning home
  transcriptPath?(sessionId: string, ctx): string | null;

  // ---- events: translate the engine's native payload both ways (shim sources in hive.ts) ----
  normalizeEvent(raw: unknown, argv: string[]): NormalizedEvent | null;
  renderReply(event: NormalizedEvent, reply: HookReply): string | null;   // null = write nothing

  // ---- input: the only place that knows how this TUI takes text (providerAutomation.ts, ptySubmit.ts, codexScreen.ts) ----
  readiness(screen: Screen | null, facts: ProcessFacts): 'ready' | 'not-yet' | { waitUpToMs: number };
  encodeSubmit(text: string, version: SemVer | null): { payload: string; key: string; singlePress: boolean };
  readInputBox(screen: Screen): { text: string; empty: boolean } | null;
  askingPerson(screen: Screen): boolean;                    // permission prompt or menu on screen
  canTypeNow(screen: Screen, mode: 'type' | 'press', text: string): { ok: true } | { ok: false; reason: string };
  proofEvents(text: string): string[];                      // events that prove this text or command ran
  transformMessage?(text: string, agentDir: string): string;   // antigravity file-backed message
  dismissTransientMenu?(screen: Screen): string | null;     // keys to send, e.g. Esc for the remote-control menu

  // ---- observation (liveModel.ts, codexUsage.ts, status line) ----
  liveModel?(event: NormalizedEvent): string | null;
  readUsage?(source: { transcriptPath?: string; event?: NormalizedEvent }): Promise<UsageSample | null>;
  contextWindow?(event: NormalizedEvent): { tokens: number; limit: number } | null;

  // ---- models (modelCatalog.json, engineModels.ts) ----
  models(catalog: Catalog): ModelRow[];
  defaultModel(role: 'orchestrator' | 'worker'): string | undefined;
}
```

Shared types the adapters agree on:

```ts
type NormalizedEvent = {
  type: 'session-start' | 'session-end' | 'prompt-taken' | 'tool-start' | 'tool-end' | 'tool-failed'
      | 'turn-end' | 'turn-failed' | 'subagent-start' | 'subagent-end' | 'compact-start' | 'compact-end'
      | 'model-step-start' | 'model-step-end' | 'asks-person' | 'idle-notice' | 'status' | 'cost';
  agentId: string; sessionId?: string; at: number;
  tool?: { name: string; input?: unknown }; promptTail?: string; source?: string;
  model?: string; context?: { tokens: number; limit: number }; usage?: UsageSample;
  insideSubagent?: boolean;
};
type HookReply = { deny?: { reason: string }; halt?: { reason: string }; context?: string };
type AgentState = 'starting' | 'idle' | 'working' | 'compacting' | 'asking' | 'blocked' | 'looping' | 'sleeping' | 'exited';
```

Rules the core should enforce around the adapters:

1. Agent state is reduced from `NormalizedEvent`s in the main process by one reducer, with the "silent for N seconds" fallback applied only to adapters whose `reportsTurnEnd` is false. `asks-person` is an event the adapter emits (from a hook or from its own screen reader), so the reducer never matches English text.
2. One authoritative screen per agent in the main process (headless terminal emulator fed by the PTY stream). Renderers subscribe. Adapters receive `Screen`, never raw bytes, and never a "maybe unreadable" value.
3. One delivery service per agent with the current outcome set (`submitted | unconfirmed | stuck | held | gone`) and the current hard rules. Adapter capability flags decide the strategy: prefer an API or stdin protocol; else type and prove by `prompt-taken`; else type and prove by screen; else mark the engine as not deliverable.
4. `prepare` returns the list of files written and refuses to touch the user's home unless the adapter declares it and the person consented. Uninstall and agent deletion call `cleanup`.
5. Hook transport is one authenticated endpoint. Every shim sends a per-agent secret (env var) with each frame, on the socket as well as HTTP. Whether a failure allows or denies is a setting, and a dead channel changes the agent's visible state.
6. Launch options are stored structured (`engine, model, userArgs, autoMode, resume`) and argv is produced only by `buildLaunch`. Instructions go by file or stdin wherever the engine allows, never as a multi-kilobyte argv element on Windows.
7. Each adapter ships recorded fixtures per supported CLI version: hook payloads, screens for "idle box", "text in box", "permission prompt", "menu", and login transcripts. Contract tests run `normalizeEvent`, `readInputBox`, `askingPerson` and `encodeSubmit` against them, and the adapter declares the version range it was verified on so an out-of-range CLI is reported to the person at spawn.
8. No process-global mutation in the spawn path; a spawn is a pure function of (stored options, adapter, config snapshot) producing (files, env, argv).

### 13.4 Unverified items carried in this document

- Whether the Windows named pipe is restricted to the current user by default.
- Draft expiry constant named `STALE_INPUT_MS` in `docs/message-queue.md`: not found under that name.
- Kimi: whether anything delivers the hive identity to a Kimi agent.
- `HOOK_FRAME_KEEP` lists `hive_launch_agent` and `hive_hook_token` ("the office token"); their producer and consumer were not traced.
- `src/main/workerWake.ts` (the main inbox nudge) was read for constants only.
- Qwen flags, Pi extension API, OpenCode plugin loading, Crush cross-provider routing: marked unverified in the source itself.
- Test failures listed in P13 were observed by the secondary reading passes, not re-run for this document.
- Items marked unverified inside sections 9 to 11.
