# 15. History and lessons

Evidence base for "what to do better" in a rebuild of Munder Difflin. Sources: `CHANGELOG.md` (1,284 lines, read in full), git tags and the `v0.6.0` tag message, `README.md`, `RELEASE.md`, `RELEASE-CHECKLIST.md`, `CONTRIBUTING.md`, `docs/index.html`, `docs/pricing.html`, `docs/pro/index.html`, `docs/llms.txt`, `LICENSE`, `LICENSE-ASSETS`.

Limits of this evidence:

- The clone is shallow (3 commits visible: two local commits dated 2026-12-11 and upstream merge `2108cc7d7`, PR #988, 2026-12-09). `git log --oneline | head -300` and `git shortlog` therefore show nothing useful (2 commits by Ahmed El-Seginy, 1 by Chaitanya Giri). Upstream PR numbers reach #988.
- `CHANGELOG.md` has no sections for 0.5.x. It jumps from `[0.4.6]` to `[Unreleased]`, which holds 0.6.0. Tags `v0.5.2`, `v0.5.3`, `v0.5.5` exist. What 0.5.x contained is known only from `docs/llms.txt`, the site pages, and the `v0.6.0` tag message.
- All dates are as written in the files (2026).

---

## 1. Version timeline

17 releases in the 20 days from 0.1.3 (06-01) to 0.3.0 (06-21); 43 tags in total, including four release candidates. Several days had two or three releases (0.1.4 to 0.1.7 on 2026-06-04; 0.4.1 to 0.4.3 on 2026-08-13).

| Version | Date | What it added or changed |
|---|---|---|
| 0.1.0 | 2026 | Prototype named *Claude Terminal Harness*: Electron + React + TypeScript (electron-vite), node-pty + xterm.js terminals over typed IPC (`window.cth`), Pixi.js office floor, the hive (`hive.ts`), hook server and `cth-hook` shim, semantic memory, GOD orchestrator, approvals queue, sandboxed file browser + CodeMirror editor, git tab, onboarding. |
| Brand & rename | n/a | Renamed to Munder Difflin; landing page at `docs/index.html`; community files and CI. |
| 0.1.3 | 06-01 | Settings panel with "Reset & start over"; boot loader. |
| 0.1.4 | 06-04 | Signed macOS builds (hardened runtime, best-effort notarisation); Eleventy blog; SEO metadata. |
| 0.1.5 | 06-04 | Dwight the prep assistant ("enrich" toggle); Michael's Command Center; per-agent model selection. |
| 0.1.6 | 06-04 | Per-agent git worktrees; task kanban with dependencies; scheduled missions; token and cost telemetry from Claude transcripts; hive text search; threaded chat; memory graph; GitHub issue ingestion; CI status watcher; desktop notifications; agent archival. |
| 0.1.7 | 06-04 | Slack -> Michael's queue (via localtunnel); in-app approvals removed in favour of native Claude Code prompts. |
| 0.1.8 | 06-05 | Windows agent spawn fixed (first Windows support). |
| 0.1.9 | 06-06 | Hourly ops standup with auto-compaction, on by default; Windows named-pipe hook server. |
| 0.2.0 | 06-07 | Token budgets, OTel collector, fleet grid, tool-span waterfall, circuit breaker, scheduler heartbeat, mid-run human-in-the-loop, SQLite persistence, memory condensation (`MemoryReflector`), configurable home folder, "Restore team". |
| 0.2.1 | 06-07 | Auto-compaction queued until idle; heartbeat goes through the inbox. |
| 0.2.2 | 06-07 | Live context gauge via Claude statusLine; all human dispatch routed through the orchestrator. |
| 0.2.3 | 06-09 | Antigravity (`agy`) provider; Schedules tab; work-order handoff for hookless providers; tunnel switched to tunnelmole. |
| 0.2.4 | 06-09 | Codex lifecycle-hook bridge. |
| 0.2.5 | 06-10 | Delegate toggle; autonomous Slack request protocol; compact-protocol feature reverted. |
| 0.2.6 | 06-10 | Interactive wall clock; terminal first-fit fix; ConPTY crash guard. |
| 0.2.7 | 06-13 | Free Flow dictation (Groq Whisper); Knowledge Graph v1; multi-window "floors"; attachments in the composer; session restore with Restart & Continue; TV-show office themes behind a flag. |
| 0.2.8 | 06-15 | Shareable hires (`munder-difflin/hire@1` manifest, `munderdifflin://` deep link); Hiring Fair gallery. |
| 0.3.0 | 06-21 | Pluggable agent engines (`agentProvider`), per-hire skills and MCP catalog with consent UI; integrations registry and loopback secret broker; ephemeral Slack workers; Workers tab; Agent Gallery (renamed); VDE prototype. |
| 0.3.1 | 06-22 | OpenCode, Crush, pi.dev engines; BYOK and local-LLM settings; PTY-quiescence idle fallback. |
| 0.3.2 | 06-27 | Realtime Michael (voice over OpenAI Realtime/WebRTC) with confirm-gated actions; Slack posting off by default. |
| 0.3.3 | 07-03 | Monaco IDE overlay; GitHub Copilot CLI engine (first community provider). |
| 0.3.4 | 08-06 | Queue/terminal/roster reliability rewrite; voice context and controls; markdown previews; git history/compare/checkout; six-tab Settings; Grok and Kimi engines; auto-update introduced; dark mode; scheduled auto-compact now default off. |
| 0.3.5 | 08-06 | "send now" for paused queues. |
| 0.3.6 | 08-08 | Works on a machine with no Node/npm; `~` expansion; office WebGL context recovery. |
| 0.3.7 | 08-08 | Auto-update actually runs for the first time. |
| 0.3.8 | 08-11 | Memory condensation works for the first time; Triggers hub; release download links fixed. |
| 0.3.9 | 08-11 | "Check for updates" in Settings; usage-limit hold removed. |
| 0.4.0 | 08-12 | Rebrand, new icon, rebuilt landing page, pricing framed as Private Cloud and Private Network. |
| 0.4.1 | 08-13 | Wording: "GOD agent" -> "your clone", tag BOSS. |
| 0.4.2 | 08-13 | Anonymous PostHog analytics with `TELEMETRY.md` contract (default on, off in forks). |
| 0.4.3 | 08-13 | Logo becomes Michael's portrait; `tools/make-logo.cjs`. |
| 0.4.4 | 08-18 | Windows agent messaging fixed; fresh-install bootstrap fixed; dark mode contrast; Skills browser; Prerequisites page; release drops; hero card. |
| 0.4.5 | 08-22 | Lifetime cost fix; Apple Silicon embeddings fix; messaging reliability; weekday triggers; clickable paths; one editor; Gemini CLI and Cursor engines; renderer sandboxed; 23 community PRs. |
| 0.4.6 | 08-27 | Chinese and Arabic UI; auto-update proven end to end; bundled fonts; IME fix; command-name validation; 16 community PRs. |
| 0.5.2 | tag 09-09 | Not in the changelog. |
| 0.5.3 | tag 09-18 | Not in the changelog. Download page retired to `harnessmd.com/download` (tag commit subject). |
| 0.5.5 | tag 10-02 | Not in the changelog. |
| 0.5.6 | 10-17 (`docs/llms.txt`) | Pro: Capabilities marketplace ("2,347 MCP servers, skills, plugins and tools"), Integrations, Teams, temps. No tag in this repo. |
| 0.5.10 | n/a | Referenced only as the engine 0.6.0 is built from. |
| 0.6.0 | tag 11-20 | "bring the 0.5.10 engine to Classic (source only releases) (#878)". Agent sleep/wake, mail and wake, temps, compaction by size, handoff, memory index, hooks over HTTP, retention sweep, two floors, crashed-window recovery, `md-secret`, per-agent MCP and token cap, top bar, remote model catalog. Removed: in-app update install, Freeflow dictation, office theme picker. |

The timeline shows the codebase split after 0.4.6. A closed-source Pro line (0.5.x) carried development for about three months, and 0.6.0 is a one-commit backport of its engine into the open repository "with the Classic screens only" (tag message).

Contributors: `CHANGELOG.md` credits 23 community PRs in 0.4.5 and 16 in 0.4.6. Two releases are described as mostly one outside contributor's work (0.2.2 by @Gulum; 0.3.4's reliability wave by @gts-47 with @qschmick).

---

## 2. Recurring bug classes

Method: `CHANGELOG.md` has 108 bullets under `### Fixed` headings across 26 versions. Each was assigned one primary class by reading it. Counts are bullets, not bugs: some bullets bundle several fixes (one 0.4.4 bullet lists eight; 0.3.4 "Blank terminal pane" has three causes), so real numbers are higher. The 39 `### Thanks` bullets in 0.4.5 and 0.4.6 mostly restate fixes and are not added. 0.5.x fixes are not visible.

| # | Class | Primary count | Versions |
|---|---|---|---|
| 1 | UI layout, contrast, stacking | 18 | 0.1.5 to 0.4.6 |
| 2 | Message delivery: queue, inbox, nudge, routing | 12 | 0.1.7 to 0.4.5 |
| 3 | Terminal and WebGL rendering | 11 | 0.2.0 to 0.4.5 |
| 4 | Windows-specific | 10 (12 bullets mention Windows) | 0.1.8 to 0.4.5 |
| 5 | Paths, environment, install, first run | 9 | 0.1.9 to 0.4.4 |
| 6 | Update and release pipeline | 8 | 0.3.7 to 0.4.6 |
| 7 | Engine-specific CLI quirks (Codex 3, others 3) | 6 (+2 cross-listed under Windows) | 0.2.3 to 0.4.4 |
| 8 | Sleep/wake, stall, wrong idle state | 6 | 0.1.3 to 0.3.4 |
| 9 | Slack, webhook, tunnel | 5 | 0.2.3 to 0.2.7 |
| 10 | Memory and palace | 5 | 0.1.9 to 0.4.5 |
| 11 | State persistence and session resume | 5 | 0.1.6 to 0.4.4 |
| 12 | Process lifecycle: kill, quit, orphans | 4 (+1 under Windows) | 0.1.3 to 0.3.4 |
| 13 | Compaction scheduling | 2 (+ a revert, a default flip, and 2 sub-fixes) | 0.2.5 to 0.4.4 |
| 14 | Cost and usage accounting | 2 (+1 under Windows, +1 under memory) | 0.2.0 to 0.4.5 |
| 15 | Other (IME, bundled fonts, perf, prompt behaviour, voice button) | 5 | |
| | Total | 108 | |

Cross-cutting tag, **silent failure**: 13 of the 108 bullets describe a feature that was broken while nothing errored or the UI reported success. It is listed separately in 2.16 because it is the most expensive pattern.

### 2.1 UI layout, contrast, stacking (18)

Buttons wrapping, clipped tab bars, modals under overlays, unreadable dark-mode tokens, scrollers that do not scroll.

- 0.4.4: "**Dark mode was unreadable in a specific way.** `ink-300` measured 1.73–2.09:1 against every surface, and it is the structural token — 187 uses, 93 as 1px borders — so every control's edge was invisible".
- 0.3.8: "**Disabled buttons were unreadable, and icons vanished on dark buttons.** ... roughly 1.4:1 in dark mode."
- 0.3.2: "The Add-Agent modal launched from the in-fullscreen '+ agent' button rendered *behind* the fullscreen terminal (z-index 100 vs 250) and was non-interactive."
- 0.3.8: "**Two scrollers that never scrolled** ... `overflow: auto` inside a capped column sizes to its content without `flex: 1`".
- 0.3.8: the commit history "rendered through a library that positions rows at a fixed 64px ... and never displayed the commit subject at all."

Cause pattern: no visual regression tests, no contrast check on tokens, ad-hoc z-index values, dark mode added after the fact (0.3.4) on tokens designed for a light theme.

### 2.2 Message delivery: queue, inbox, nudge, routing (12)

The core function, agents passing work to each other, broke in a different way in most releases.

- 0.3.4 (Changed): "**One gate for every automatic writer.** The queue kept breaking because two loops each decided for themselves when it was safe to type into a terminal."
- 0.3.4: "**Message queue silently stopped delivering to an agent.** (a) Only a *bare* command opens a picker ... first-token matching latched the block on both and the submitting Enter couldn't clear it."
- 0.3.4: "**Phantom drafts blocked delivery against text that didn't exist.** `inputDirty` is inferred by counting keystrokes, and a TUI that swallows keys for its own UI leaves it set while the prompt is visibly empty."
- 0.3.4: "**A queued message could be typed into an open picker and acked as delivered.**"
- 0.4.5: "**Agent-to-agent messaging is reliable.** A main-process watchdog wakes an idle worker sitting on an undrained inbox, stale nudges no longer fire at an inbox that has since been drained, mail to an id with no inbox is bounced and logged rather than dropped, the per-agent steer queue is capped".
- 0.2.2: "**Send-only assistant mail no longer black-holes.**"
- 0.3.6: "**God no longer messages agents that no longer exist.**"

Cause pattern: delivery means typing text into another program's TUI. The app must guess from keystroke counts and screen scraping whether the prompt is free, whether a picker is open, and whether the user has a draft. Every guess has failed at least once. Hook-based delivery exists only for engines that expose hooks.

### 2.3 Terminal and WebGL rendering (11)

- 0.3.4: "**Blank terminal pane where typing does nothing.** Three causes, which is why every single-cause fix only half-worked. (a) WebGL is now a lease taken on attach and released on detach — a browser allows only ~16 live contexts and silently discards the oldest past that cap".
- 0.3.6: "**The office floor comes back after losing its GPU context.** Chromium caps live WebGL contexts and silently evicts the oldest — always the office, since it starts first, once enough agent terminals are open."
- 0.2.6: "xterm used to fit before its container had a real size and cached the character-cell metrics from before the web font (VT323) loaded".
- 0.2.2: "`tryFit()` fired `resizePty` on every fit even when the dimensions were unchanged".
- 0.4.5: "**A partial ANSI escape carries across pty chunks** instead of printing as garbage."
- 0.4.5: "**Terminals follow the window theme.** Running TUIs are told when the theme flips, OSC colour queries are answered".

Cause pattern: one WebGL context per terminal plus one for the Pixi floor, against a hard browser cap; font-load and layout ordering; streaming parsers that assumed whole escape sequences per chunk.

### 2.4 Windows-specific (10)

- 0.1.8: "Launching an agent on Windows failed with `cannot create process, error code: 2` (ENOENT) because binary and PATH resolution were Unix-only".
- 0.2.5: "`cmd.exe` is now invoked with a properly double-quoted command line (`/d /s /c`), so a Claude/node path containing a space (e.g. `C:\Program Files\…`) launches".
- 0.2.6: "**Windows: node-pty ConPTY `AttachConsole` crash guarded (#65).**"
- 0.4.4: "**Agent-to-agent messaging on Windows.** ... cmd.exe cuts an argument at its first newline — taking the block that names `inbox/` and `outbox/` with it. Agents booted, rendered, looked healthy, and had no idea they could message anyone." The release intro: "Two bugs made the core product not work on the platform that accounts for roughly half of all downloads".
- 0.4.4: "`opencode-ai`'s bin is a compiled binary, so npm writes an interpreter-less shim that the first fix did not model".
- 0.2.2: "**Windows usage meter no longer reads 0/0.** ... Claude Code on Windows encodes *every* non-alphanumeric character (including the drive colon)".
- 0.4.5: "**Windows agent processes quit when the app does.**"
- 0.2.8 (Security): "a command-line quoter neutralizes `cmd.exe` metacharacters ... closing a Windows command-injection class (PoC `"model":"x&calc"`)".

Cause pattern: developed on macOS; CI is macOS only; Windows process creation goes through `cmd.exe` and npm `.cmd` shims with string command lines.

### 2.5 Paths, environment, install, first run (9)

- 0.3.6 intro: "the app assumed the user's machine already had things on it — a shell to expand `~`, a `node` on PATH, an npm to install with — and when it didn't, agents died with a bare exit code and no explanation."
- 0.3.6: "**Hooks stopped silently dying with exit 127.** Agent CLIs run hooks through `sh -c` with a bare `PATH=/usr/bin:/bin:/usr/sbin:/sbin` — nvm's node isn't there, so every hook payload was lost".
- 0.4.4: "**A fresh install never started its hive services.** `bootstrapHiveServices()` early-returns while `harnessHome` is null, which is exactly the state a first run boots in ... The message router, hook server, telemetry collector and mission scheduler stayed dead for the whole session".
- 0.4.4: "**The setup wizard could not be finished.** `~/HarnessAgents` persisted with a literal `~` and died on `ENOENT: mkdir`; the folder field also never pre-filled, because it read `window.process.env.HOME`, which is always undefined under `contextIsolation`."
- 0.3.4: "zsh's 'Restored session: …' plugin chatter was being prepended to every agent's PATH".
- 0.1.9: "Agents exited on their own at a 'Bypass Permissions mode' prompt."
- 0.2.6: "`npm run dev` no longer crashes on the missing Slack-trigger sidecar (#67) ... (v0.2.5 fixed only the packaged-build path, so a fresh clone's `npm run dev` still died at boot.)"

Cause pattern: the developer's machine was the only tested environment; the first-run state was never exercised after the developer's own first run. `CONTRIBUTING.md` now warns: "Paths with spaces are real. Several shipped bugs came from a hive folder living under a directory with a space in its name."

### 2.6 Update and release pipeline (8)

- 0.3.7: "**Auto-update, fixed.** It never ran. Not once, in any packaged build, since it shipped in v0.3.4 — and the app had no way to tell you so." Cause: "`await import('electron-updater')` produced a namespace with no `autoUpdater` export ... The first line of setup threw `TypeError` ... into a `catch` that silently latched notify-only mode for the whole session ... Invisible in development, because the whole path sits behind `app.isPackaged`."
- 0.3.5 had announced "the app updates itself for the first time", two days before 0.3.7 said it never ran.
- 0.3.8: "**Every download link on the release page 404'd.** They carried a version-pinned filename that stopped resolving four releases ago; mac downloads fell from ~118 to single digits."
- 0.4.3: "`docs/llms.txt` advertised 0.4.1 two releases after the fact"; "README version badge and status note had been stuck at 0.4.0".
- 0.4.5: "**Restart to update no longer sticks** when a running agent makes the app refuse to quit."
- `electron-builder.yml`: built-in notarisation once hard-failed a whole cross-platform release on a bad credential.

Outcome: after five months of fixes the updater was removed in 0.6.0.

### 2.7 Engine-specific CLI quirks (6, plus 2 under Windows)

Each of the twelve CLIs takes its prompt, hooks, resume and permissions differently.

- Codex, 0.2.3: "Codex spawned without the hive protocol or any hook, so it never read its inbox or wrote its outbox."
- Codex, 0.3.1: auto mode used `-a never -s workspace-write`, "whose sandbox scopes writes to the PTY cwd", so a worker "couldn't complete HIVE PROTOCOL housekeeping". Fixed by `--dangerously-bypass-approvals-and-sandbox`.
- Codex, 0.3.8: "Codex reads `timeout` as seconds and normalises it with `.max(1)`, so the `timeout: 0` sentinel copied from Claude's config meant *one second*".
- Codex, 0.3.4 (Changed): "Codex has no `--resume` flag — it resumes via the `codex resume` subcommand".
- Crush, 0.3.1: "bare `crush` is an interactive Bubble Tea TUI on a Cobra root command, which reads the first positional as a **subcommand**, so it aborted with `unknown command "You are…"`".
- OpenCode, 0.4.4: "It preselected a BYOK slug and silently fell back when the key was absent, while every surface kept reporting the model it had asked for."
- Antigravity, 0.4.5 thanks: "the Antigravity queue no longer wedges for 30 seconds".
- Grok (0.3.4 Added): lifecycle events "are Claude-compatible but camelCase on the wire".

Cause pattern: behaviour was copied from the Claude Code integration and each difference was found in the field. 0.3.1 shipped three engines with a written note that their runtime behaviour was "not runtime-proven here".

### 2.8 Sleep/wake, stall, wrong idle state (6)

- 0.3.1: the outbox->inbox router "is a `setInterval` ... that ... freezes during true macOS system sleep. `onSystemResume()` already re-armed the mission scheduler, the fleet/breaker beats, and keep-awake ... but it never re-armed the router. So after a long sleep ... **every agent's outbox silently stopped draining**".
- 0.3.0: "**Auto-revive wedged terminals on wake.**" and "**Catch up missed schedules on wake**".
- 0.2.0: "**Windows: keep the hive running behind the lock screen.**"
- 0.1.5: "Agents no longer read **'idle' while still working**".
- 0.3.4: "**Circuit-breaker false-positive storm on idle/compacting agents**".
- 0.3.1 (Added): a "PTY-quiescence idle fallback" exists because a bridge's turn-end signal may never fire.

Cause pattern: agent state (working, idle, blocked) is inferred from several unreliable sources, and periodic work runs on independent `setInterval` timers that each need re-arming on resume.

### 2.9 Slack, webhook, tunnel (5)

- 0.2.3: "The ingress used `localtunnel`/loca.lt, which now serves a browser interstitial that fails Slack's `url_verification` POST".
- 0.2.4: "`tunnelmole` is ESM-only; a static `import` in the CommonJS-bundled Electron main process threw `ERR_REQUIRE_ESM`."
- 0.2.4: a permanently failing post retried "every 5s and flooding the console".
- 0.2.5: "never posts a bare '✅' with no content".
- 0.2.7: one Slack message arrived as both `app_mention` and `message.*`.
- `test/repro/bug-12.repro.cjs`: `postSlackReply` had no socket timeout, so a stalled connection wedged the done-summary poller for the process lifetime.

### 2.10 Memory and palace (5)

- 0.3.8: "**Claude Code transcripts were read from a directory that has not existed for months.** ... memory condensation had never once succeeded: a long run of `condense-abort`s and zero successes, each failed attempt still writing a full backup first." Memory condensation was announced in 0.2.0.
- 0.4.5: "**Semantic memory works on Apple Silicon.** CoreML overflowed the quantized embedding graph, every vector came back NaN, and chroma rejected every upsert."
- 0.1.9: "palace is held by PID …" failures when multiple agents mined concurrently.

### 2.11 State persistence and session resume (5)

- 0.4.4: "**'Restart & Continue' had nothing to resume.** The live session id is now recorded from a second source".
- 0.3.4: "**A model or command change died on reload.**"
- 0.3.3: "no silent loss of edits typed during an in-flight save".
- 0.1.6: "missions don't double-fire after a save".
- 0.4.6 thanks: roster empty-write guard; localStorage roster fallback scoped per hive. Roster state lived in renderer localStorage and was later mirrored to a file (0.3.4).

### 2.12 Process lifecycle (4)

- 0.3.4: "**Killed processes actually die** (#110). Every explicit kill was a bare node-pty `proc.kill()` — one SIGHUP to the direct child only, so a TUI that traps SIGHUP lived on and its children (MCP servers, helper daemons) reparented to PID 1 and kept running for the machine's uptime."
- 0.2.5: a stale agent entry "re-writes a frozen cost-ledger row every ~30s" and "trips the circuit breaker into an unclearable inbox-flood to the orchestrator".
- 0.1.3: "Crash dialog on quit caused by sending IPC to an already-destroyed window".
- `test/quit-sweep.electron.test.cjs`: on Windows the kill backstop ran on a 4 s unref'd timer while the app exited after 1.2 s, and a re-entrant `app.quit()` was a silent no-op.

### 2.13 Compaction scheduling (2 primary, more in practice)

On by default hourly (0.1.9), queued (0.2.1), protocol reverted (0.2.5), own schedule (0.3.2), default off (0.3.4), then:

- 0.3.8: "**Compaction ran on two schedules at once.** ... turning the trigger off left the standup compacting anyway."
- 0.3.8: "**Duplicate `/compact` messages piled up in the queue** and fired together".
- 0.4.4: "a frozen context reading no longer re-fires `/compact` hourly".

0.6.0 replaced the schedule with "compaction by size".

### 2.14 Cost and usage accounting (2 primary)

- 0.4.5: "The telemetry counter reset on every launch while the session id stayed the same, so the floor under reported spend by 59 percent."
- 0.2.2: Windows usage meter always read 0 tokens / $0.00.
- 0.3.4 (Performance): usage polling re-read every transcript on each poll until a cache made warm reads "~350× faster".

### 2.15 Other (5)

IME Enter sent half-typed CJK text (0.4.6); Google Fonts fetched at launch could leave a blank window on a blocked network (0.4.6); `git rev-parse` spawned on every chunk of terminal output (0.3.4); the orchestrator spawned new agents instead of using existing ones (0.3.0).

### 2.16 Cross-cutting: silent failure (13 bullets)

Features that were dead while the product reported them as working:

| Feature | Announced | Found broken | Changelog words |
|---|---|---|---|
| Memory condensation | 0.2.0 | 0.3.8 | "had never once succeeded"; "nothing errored, because an absent directory reads as 'no transcripts yet'" |
| Auto-update | 0.3.4 | 0.3.7 | "It never ran. Not once"; "The old `catch` discarded the message, which is precisely why the bug above survived three releases." |
| Release download links | 0.3.4 | 0.3.8 | "Nothing failed, nothing warned" (`tools/check-release-links.cjs`) |
| Windows agent messaging | 0.1.8 | 0.4.4 | "Agents booted, rendered, looked healthy, and had no idea they could message anyone." |
| Fresh-install services | unknown | 0.4.4 | "stayed dead for the whole session — mail never moved" |
| Semantic memory on Apple Silicon | 0.1.0 | 0.4.5 | "every vector came back NaN" |
| Cost reporting | 0.1.6 | 0.4.5 | "under reported spend by 59 percent" |
| Mail after system sleep | 0.1.0 | 0.3.1 | "every agent's outbox silently stopped draining ... no `message` event was logged" |
| Hooks on machines without system Node | 0.1.0 | 0.3.6 | "every hook payload was lost" |
| OpenCode model selection | 0.3.1 | 0.4.4 | "every surface kept reporting the model it had asked for" |
| Usage-limit hold | 0.3.8 | 0.3.9 | "Agents held behind a limit stayed held" |
| PR evidence gate | n/a | n/a | "every PR failed ... no matter what was attached" (`test/pr-evidence-gate.test.cjs`) |

0.4.5 names the pattern in its headline: "The release that fixes the things you trusted and were quietly wrong."

---

## 3. Abandoned, reverted or removed work

| Item | Introduced | Ended | Evidence |
|---|---|---|---|
| In-app approvals queue and panel | 0.1.0 | 0.1.7 | "removed in favor of native Claude Code human-in-the-loop prompts"; the panel "could re-queue an item when you approved it". |
| localtunnel ingress | 0.1.7 | 0.2.3 | Replaced by tunnelmole. `localtunnel` is still in `package.json`. |
| Compact-protocol feature | 0.2.5 dev | 0.2.5 | "Reverted ... it was only half-wired (main-side committed, renderer-side unfinished) and broke the web typecheck. It will return fully wired in a later release." |
| Hourly auto-compaction on by default | 0.1.9 | 0.3.4 | "now ships disabled: scheduled `/compact` is opt-in ... *(founder decision + gts-47)*". |
| Usage-limit hold | 0.3.8 | 0.3.9 (same day) | "**The usage-limit hold, entirely.** ... it did not release ... `rateLimit.ts`, `limitGate.ts`, `useLimitWatch.ts`, the banner, the Settings section, the config keys and their IPC are all gone". |
| Destructive kill button; wiping the input line; sending Escape at pickers | early | 0.3.4 | "deleting text is worse than garbling one prompt, and we can't verify that Escape closed anything." |
| "The Hiring Fair" name | 0.2.8 | 0.3.0 | Renamed Agent Gallery six days later. |
| "GOD agent" wording | 0.1.0 | 0.4.1 | Renamed "your clone" / BOSS in copy; "The `god` agent id, the hive folder layout, and message routing are **unchanged**." |
| Fullscreen file overlay and CodeMirror as primary editor | 0.1.0 / 0.3.4 | 0.4.5 | "**One editor.** The fullscreen file overlay is gone." CodeMirror packages remain in `package.json`. |
| `commit-graph` library rendering | 0.1.0 | 0.3.8 | "It is now drawn directly". |
| Command Center `commands` tab | 0.1.5 | 0.4.4 | "the `commands` tab was removed". |
| Landing page demo video and dark mode | before 0.3.7 | dropped 0.3.7, restored 0.4.0 | 0.3.7 (08-08): "The landing page drops the demo-video section and dark mode"; 0.4.0 (08-12) adds a hero demo video and "Dark stays one click away". The site was reworked in nearly every release. |
| Pricing as "Private Cloud" and "Private Network" | 0.4.0 | by 0.5.x | Current pages sell Free/Pro/Max/Teams. |
| TV-show office themes and theme picker | 0.2.7 (flagged) | 0.6.0 | "Removed: ... the office theme picker. The floor keeps its default office." `tools/gen-b99-map.cjs` remains. The site still advertises eight "simulations" for the Pro line. |
| Free Flow dictation (Groq Whisper) | 0.2.7, "on by default" | 0.6.0 | Removed from Classic. Strings remain in locale files and `electron-builder.yml`. |
| VDE prototype | 0.3.0, "experimental" | no later mention | `prototypes/vde/` remains; `src/main/groq.ts` is gone. |
| In-app auto-update (`electron-updater`) | 0.3.4 | 0.6.0 | "Downloading and installing updates inside the app" removed; "Releases carry the source code only." |
| Signed and notarised official builds for the open-source app | 0.1.4 | 0.6.0 | Source-only releases. |
| Blog workflow pushing build output to `main` | early | later | Push "rejected (GH006) and new posts never went live" (`blog.yml`). |
| Community PR #213 (Arabic/RTL terminal) | n/a | 0.4.6 | "re-implemented rather than merged". |
| Dwight the prep assistant / "enrich" toggle | 0.1.5 | unverified | Mentioned again only as "the send-only prep assistant" (0.2.2). Whether it still exists in 0.6.0 was not checked. |
| Mock event loop for avatars | 0.1.0 | unverified | `CONTRIBUTING.md` still calls replacing `mockEvents.ts` "the headline next milestone"; the file still exists. |

---

## 4. Known limitations stated in the repo

- **Agents run without a sandbox in auto mode.** 0.3.1: "each engine runs unsandboxed in auto mode (surfaced as a caveat)". Codex auto mode uses `--dangerously-bypass-approvals-and-sandbox`; Claude uses `bypassPermissions`. `build/entitlements.mac.plist`: the app "is NOT App-Sandboxed".
- **Not every engine is a full hive participant.** Copilot: "print mode exits per turn and exposes no hook bridge, so `canReceiveInbox` is `false` and routed mail bounces to the GOD orchestrator" (0.3.3). Kimi: "No hook bridge yet" (0.3.4).
- **Engines shipped without runtime verification.** 0.3.1 lists four "on-device checks pending BYOK keys / a local LLM (not runtime-proven here)" for OpenCode, Crush and pi.
- **RTL is incomplete.** 0.4.6: "padding and icons that still mirror the wrong way on some screens — is tracked as the next piece of work."
- **The model catalog cannot check CLI versions.** Unreleased: "GPT-6 Astra needs Codex 0.153.1 or newer ... this is a prerequisite rather than something the picker can hide for you."
- **Chromium caps live WebGL contexts at about 16** (0.3.4, 0.3.6). The app works around it with leases and rebuilds.
- **Build prerequisites.** Node 20 or 22 only; a C/C++ toolchain; "The most common setup failure is the native `node-pty` rebuild" (`CONTRIBUTING.md`).
- **Unsigned builds.** Gatekeeper and SmartScreen warnings; macOS folder-access grants do not persist the way they did under a stable signature (0.1.4 rationale).
- **No automatic update.** Update is a notice plus a manual rebuild.
- **Cross-platform coverage is thin.** `CONTRIBUTING.md`: "Windows and Linux builds ship, but real-world coverage (WSL2, various distros, uncommon shells) is thin."
- **Security fixes target `main` only**; "This is an early prototype" (`SECURITY.md`).
- **Updater testability.** `RELEASE-CHECKLIST.md`: "the code in a release is only exercised by the NEXT release"; and `downloadUpdate`, `quitAndInstall` and the Squirrel install can only be exercised by "a real signed release".
- **Some bugs cannot be reproduced in tests.** `test/quit-sweep.electron.test.cjs`: "The wedge itself only reproduces with the full app, so this guards the fixed pattern completing rather than red/green-reproducing the hang."
- **Telemetry is opt-out in official builds** (`telemetryEnabled` default on, `DO_NOT_TRACK` respected); a build from source has no key and sends nothing (0.4.2, `README.md`).
- **Voice needs the user's own OpenAI key with Realtime API access** (0.3.2).
- **No phone app** (`docs/index.html` FAQ: "it is on the way").
- **Pro: one machine at a time** (`docs/pro/index.html`).
- **Parody branding.** Every page carries "not affiliated with NBC's The Office or Dunder Mifflin". The cast names (Michael, Dwight, Jim, Pam) are used throughout the product. Legal exposure is not assessed here.

---

## 5. Product positioning

### Classic and Pro

- **Classic** is this repository: "This repository is **Munder Difflin Classic**, MIT licensed. Releases ship as source code" (`README.md`). It is the pixel-art office with panels: floor, agent terminals, messages, kanban, memory, triggers, settings.
- **Pro** is "A paid edition with more, which is not open source" (`README.md`). `docs/pro/index.html`: "Classic is the pixel office, and it is free and open source for good. PRO adds the professional workspace on top, and you can switch between them from the titlebar." "Same download."
- Pro adds, per `docs/pro/index.html`: full screens for tasks, inbox, automations, memory and capabilities; an orchestrator screen (routing log, spend cap, breaker); agent cards and agent rooms (send and steer, 1:1, pause tools); Capabilities and Temps; the Stapler (floating capture tool: screenshots, meeting recording, dictation from any app).
- Feature table from the same page: both editions have "Agents on the subscriptions you already pay for, twelve providers", "Everything stays on your machine", the pixel office, and tasks/questions/memory/schedules (in panels for Classic, full screens for Pro).
- The two lines have different version numbers and distribution. Pro: 0.5.x, signed installers from `harnessmd.com/download`, sign-in required. Classic: 0.6.0, source only, "with no keys, no account and no settings" (tag message). `docs/llms.txt` states both: "Current version: 0.6.0 (the source in the repository). Latest app release: 0.5.6".
- Classic 0.6.0 contains things the site lists under Pro: inbound webhooks, the tunnel, schedules, the orchestrator and per-agent token caps are in the 0.6.0 changelog. The boundary between editions is not consistent across the files.
- `docs/hero.json` labels the Classic plan "Local": "Every agent runs on your machine, in your folders, under your own keys. No seat limit, nothing metered."

Stated value proposition (README): agents run "the real CLI you already use, signed in with your own plan. We do not sell model access"; "Agents, memory and tasks are plain files in a folder you choose"; one orchestrator to talk to. Landing page headline: "Agentic Workspace for Productivity Maxxing"; page title "Grok bot alternative, final BOSS".

### Pricing

The three sources disagree.

| Source | Pro price |
|---|---|
| `docs/pricing.html` | Free: $0, "Pro free for 200 million tokens a month", $19 one-off top-up for 2 billion tokens. Pro: launch $39 a month or $350 a year (list $49 / $490). Max: from $138 a month or $1,150 a year (list $148 / $1,480), includes a Cloud Office (2 vCPU, 4 GB, 100 GB) with add-ons (+$2 per vCPU, +$18 per GB memory, +$5 per 10 GB disk, monthly). Teams: $49 a seat a month or $490 a seat a year; Cloud Office add-on $99 a seat a month. Stripe; 14-day refund on first payment. |
| `docs/pro/index.html` | "Launch offer $150 for 365 days" (list $200) "or $20 for 30 days", "Ends 10 October", "as low as $100 for 365 days" with purchasing-power adjustment. |
| `docs/llms.txt` | "Pro is a paid plan, $150 USD a year adjusted for purchasing power"; "Pro is free for everyone who signs in until Saturday 24 October 2026." |

`docs/pricing.html` appears to be the current model (metered free tier, subscription tiers); the other two are older launch pricing left in place (unverified which is live).

Earlier models: 0.4.0 "Pricing reframed around the two services — Private Cloud ... and Private Network"; 0.4.1 fixed "a pricing FAQ that named plans ('Basic'/'Pro') the pricing table doesn't sell". Funding link: Razorpay (`.github/FUNDING.yml`); supporters are listed on `docs/wall.html`.

### Licence

- Source code: MIT, "Copyright (c) 2026 Chaitanya Giri" (`LICENSE`).
- Art: `LICENSE-ASSETS` carves the tilesets and maps under `src/renderer/src/assets/` out of the MIT grant. They are "Modern Interiors - RPG Tileset [16X16]" by LimeZu under the "Complete Version license, which permits editing and use in commercial and non-commercial projects and REQUIRES credit to LimeZu". 0.4.5 thanks list: "the art licence claims are true again, Modern Interiors is bought" (#210), which implies the claims were not true for a period.
- The character sprites are drawn in code (`src/renderer/src/scene/office/portraitArt.ts`) and are MIT.
- README also credits `shahar061/the-office` "for the office tileset and map vendoring".
- A rebuild that reuses the tiles must carry the LimeZu credit and cannot relicense them. A rebuild that does not want this obligation needs its own art.

### Stated roadmap

- `docs/pro/index.html` "quest map" stops: "PRO today" (shipped), then Sandboxes, Browser use, Team Brain, Mobile app, Computer use ("Coming soon" on the Stapler), with Integrations and "Features and fixes" as recurring side quests. "No dates until a stop is close." Order and status of the middle stops are set in page script and were not extracted (unverified).
- `docs/index.html`: Remote Office (cloud-synced memory exposed to Claude, ChatGPT, Gemini and Grok through a remote MCP server), Cloud Office (hosted VM), Teams, a phone app "on the way".
- `CONTRIBUTING.md` "good first areas": real hook events for avatars, the add-agent flow, cross-platform smoke testing.
- 0.4.6: RTL physical-direction sweep "tracked as the next piece of work".
- No roadmap file exists for Classic. The 0.2.1 changelog mentions an expanded README roadmap; the current README has none.

---

## Problems and rebuild notes

1. **Make delivery a protocol, not keystrokes.** The largest reliability class (2.2) and its relatives (2.7, 2.8, 2.13) come from typing into TUIs and guessing prompt state. Define one delivery interface per engine with an explicit capability record (prompt injection method, hook events, resume method, permission flags, turn-end signal), prefer hook or API delivery, and treat type-into-terminal as a last resort owned by one component. 0.3.4 arrived at "One gate for every automatic writer"; start there.
2. **Every background service needs a health signal the user can see.** Thirteen fixes were for features that were dead without an error (2.16). Rules: no `catch` that discards the error; an absent directory or empty result is not "nothing yet" unless proven; each subsystem (router, hooks, memory condensation, embeddings, updater, scheduler, tunnel) reports last success time and last error to a status view; a self-test on first run sends a message end to end.
3. **Test the states the developer never sees.** Fresh install with no home folder, no Node on PATH, a path with spaces, a literal `~`, a packaged build, a resume from sleep, a Windows shell. Each produced a shipped outage (2.5, 2.6, 2.8). These need automated tests in CI on three OSes, not a checklist.
4. **Treat Windows as a first-class target from day one.** About half of downloads, yet 10 primary fixes and a four-month period where agents could not message each other. Spawn with argv arrays and resolved executables, never through `cmd.exe` string lines; kill process trees explicitly; run CI on Windows.
5. **One scheduler, one clock.** Independent `setInterval` loops (router, beats, missions, compaction, pollers) each had to learn about system sleep separately (2.8), and compaction ran on two schedules (2.13). Use a single scheduler with resume handling and per-job deduplication.
6. **Budget WebGL contexts.** One context per terminal plus the floor exceeds Chromium's cap at roughly 16 (2.3). Use the DOM or canvas renderer for background terminals, or share one GL context, and handle context loss everywhere.
7. **Own process lifecycle.** Kill by process group or job object, verify death, sweep on quit synchronously, and reconcile the agent registry with live PIDs at start (2.12).
8. **Keep state in the main process on disk, with one writer.** Roster in localStorage, session ids from a single hook, counters reset on launch (2.11, 2.14) all lost data. Cost and usage should be derived from a ledger, never from in-memory counters.
9. **Do not ship what cannot be verified.** 0.3.1 shipped three engines with pending checks; 0.3.5 announced an updater that had never run; the usage-limit hold lasted hours. A feature needs an executed test or a recorded manual verification on each OS before release notes claim it.
10. **Slow the release cadence or automate the gate.** 43 tags in under six months, several per day, with fixes for the previous release in most of them. Either cadence drops or the gates in notes 2, 3 and 9 are automated.
11. **Design tokens need contrast checks and both themes from the start** (2.1). Add an automated contrast test on the token table and screenshot tests for the main screens.
12. **Decide the edition boundary in code, once.** Classic and Pro diverged into two version lines with a manual backport (0.6.0), three conflicting price lists, and features described as Pro on the site that are present in Classic. A rebuild should have one codebase with an explicit, documented feature boundary, and one place where pricing is stated.
13. **Decide the distribution model before building the updater.** The project built signing, notarisation and auto-update, spent many releases fixing them, then removed all three for the open edition. If the rebuild ships binaries, budget for a signed pipeline and an rc-to-rc updater rehearsal from the first release.
14. **Remove what was abandoned.** Leftovers found: unused dependencies, the theme map generator, the VDE prototype, Free Flow strings, stale release and signing runbooks, a stale `SECURITY.md` network claim. Each one misleads a reader of the old repo; none should be carried over.
15. **Art and naming carry obligations.** LimeZu credit is mandatory for the tiles; the product name and cast are a parody of a trademarked show. A rebuild should decide deliberately whether to keep either.
16. **The changelog style is worth keeping.** Entries state the mechanism of each bug in one paragraph, and many tests open with the bug they pin. That is why this document could be written. Keep that practice, and add the 0.5.x history that is currently missing.
