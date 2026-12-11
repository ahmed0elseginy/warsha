# 12. UI screens and flows (functional UI spec)

Scope: every user-facing screen, panel, modal and flow in the React renderer of Munder Difflin, written so the UI can be rebuilt without reading the old code. Covers `src/renderer/src/components/**` (except the terminal layer and seasonal art), `src/renderer/src/ide/*`, `src/renderer/src/markdown/*`, `src/renderer/src/i18n/*`, `src/shared/ide*.ts`, the screenshots under `docs/screenshots/**`, and the tests `arabic-ui`, `i18n-god-name`, `askme-order`, `hire-*`, `focus-mode` (in `test/`).

Conventions used in this document:

- All paths are relative to the repo root. In Parts 7 and 8 the shorthand `C/` means `src/renderer/src/components/`.
- `window.cth.*` is the preload bridge (the renderer's only route to the main process). "Store action" means an action on the Zustand store in `src/renderer/src/store/store.ts`.
- "the orchestrator", "Michael" and "god" are the same agent (`agent.isGod`). The UI name is renameable; locale strings use `{{godName}}`.
- A claim marked **unverified** was not confirmed in code.
- Line numbers refer to the tree at commit `0589069b3`.
- Parts 3 to 8 were each produced by reading the listed files in full; each ends with its own "Slice problems" list. Part 11 merges those into one ranked list.

Contents:

1. App shell, layers and boot
2. Screen map
3. User journeys (step by step, with pointers into the reference parts)
4. Reference: boot, onboarding, hive pickers, add/edit agent, CLI overlays, quit (Part B)
5. Reference: Command Center, agent detail, composer, agent strip, focus mode, notices (Part A)
6. Reference: tasks, Ask Me, threads, memory, graph, skills, temps, worktrees, history, git, files (Part E)
7. Reference: integrations and triggers (Part D)
8. Reference: settings, usage limits chip, updates (Part C)
9. Reference: the IDE panel, the two editor stacks, markdown rendering (Part F)
10. i18n and RTL
11. Accessibility as implemented, and gaps
12. Problems and rebuild notes

---

## 1. App shell, layers and boot

### 1.1 What `App` renders

`App` (`src/renderer/src/App.tsx:140-650`) is the single root component. It returns one of four trees (`App.tsx:397-411`):

| Condition | Rendered |
|---|---|
| config not loaded yet (`window.cth.getConfig()` pending) | `BootHold`: blank cream page under the HTML start loader (`App.tsx:115-118`) |
| `config.onboardingComplete` false | `OnboardingWizard` (`App.tsx:401-403`) |
| `hiveOpened` false | `HivePicker` (`App.tsx:409-411`) |
| otherwise | the office shell (`App.tsx:413-649`) |

`hiveOpened` is local React state. It starts true only when `localStorage['cth.skipHivePickerOnce']` is set (a one-shot flag left by a hive switch, which relaunches the app) (`App.tsx:181-189`), and is set true when `shouldAutoOpenHive(config)` holds (the `openLastHiveOnLaunch` setting, decided once at launch; `App.tsx:229-235`) or when onboarding completes (`App.tsx:402`). The orchestrator boot hook `useHive` receives `null` until then, so nothing spawns behind a door (`App.tsx:316-320`).

### 1.2 The office shell

See `docs/screenshots/classic/floor.png` (orchestrator selected, terminal tab), `docs/screenshots/classic/agents.png` (monitor tab), `docs/screenshots/classic/messages.png` (a worker selected, MESSAGES tab).

```
+----------------------------------------------------------------------------------+
| title bar 36px: [menu|logo] [v0.6.0 · latest] [auto mode off]   [limits chip] [theme] [settings] [focus] |
+-------------------------------------------------+-+------------------------------+
|                                                 | |  right panel (sidebarWidth)  |
|  OfficeFloor (Pixi canvas, lazy)                |s|  CommandCenterPanel  (god)   |
|  + MemoryPanel pill (bottom-left)               |p|  AgentDetailPanel    (other) |
|  + MichaelBooting / "EMPTY FLOOR" card          |l|  placeholder        (none)   |
|                                                 |i|                              |
+-------------------------------------------------+-+------------------------------+
| AgentStrip: one card per agent ............ [+ add agent]      [restore control]   |
+----------------------------------------------------------------------------------+
```

Title bar, left to right (`App.tsx:425-496`):

| Element | Behaviour | Source |
|---|---|---|
| `WindowMenuButton` | Off macOS it replaces the logo; opens the app menu. | `App.tsx:442` |
| Logo image, `alt="Munder Difflin"` | Shown when the window does not draw its own frame (`!OWN_FRAME`). | `App.tsx:443-449` |
| `UpdateBadge` | `v<version>` plus update state; click checks or opens the release page (Part 8). | `App.tsx:452` |
| Text "auto mode on" / "auto mode off" | Read-only mirror of `config.autoMode`; hardcoded English; not a control. | `App.tsx:453-459` |
| `LimitsChip` | Per-engine usage percentages; takes the right-hand push (Part 8). | `App.tsx:462` |
| Theme button, glyph "☾"/"☀", `aria-label="Toggle dark mode"`, tooltip "Dark theme"/"Light theme" | `toggleAppTheme()`, `notifyThemeChangeAll(...)` to every pooled terminal, then `window.cth.updateConfig({ terminalTheme })` so newly spawned agents match. | `App.tsx:157-171`, `:466-474` |
| Settings button (a wrench glyph), `aria-label="Settings"` | Dispatches the window event `cth:open-settings`. | `App.tsx:477-485` |
| Focus-mode button, `aria-label="Toggle focus mode"`, tooltip "Focus mode" / "Exit focus mode (Esc)" | `toggleFocusMode()`: target is the selected agent if it has a pty, else the orchestrator, else any live agent. | `App.tsx:122-129`, `:487-495` |

All title-bar tooltips and aria-labels are hardcoded English. The wrench replaced a gear because at 18 px the gear read as a sun beside the theme toggle (`App.tsx:682-686`).

Body (`App.tsx:506-592`): the floor region (flex 1) holds the lazily loaded `OfficeFloor`, the `MemoryPanel` pill and, with zero agents, either `MichaelBooting` (`godStatus === 'booting'`) or an "EMPTY FLOOR" dialog with the copy "No agents on the floor yet. Spawn one to see real claude output stream in here." and an "add agent" button (`App.tsx:517-539`, hardcoded English). `SidebarSplitter` resizes the right panel (`sidebarWidth` in the store). The right panel shows `CommandCenterPanel` for the orchestrator, `AgentDetailPanel` for any other agent, or one of two placeholders: "WAKING THE FLOOR" ("{name} is clocking in. The terminal will land here once he's seated.") and "NO AGENT SELECTED" ("Spawn an agent from the strip below. The terminal and command bar will land here." + "add agent") (`App.tsx:552-590`, hardcoded English).

Below the body: `AgentStrip` (`App.tsx:594`).

### 1.3 Overlays mounted by `App` and their stacking

There is no modal manager and no router. Each overlay is conditionally mounted by `App` (or by its owner) and sets its own z-index:

| z-index | Layer | Mount condition | Source |
|---|---|---|---|
| 200 | Onboarding wizard; hive picker | doors (replace the shell) | `OnboardingWizard.tsx:262`, `HivePicker.tsx:74` |
| 250 | Focus mode (`FullscreenTerminal`) | `fullscreenAgentId` set | `App.tsx:624` |
| 290 | IDE panel | `ideOpen` | `App.tsx:626` |
| 300 | Settings modal | local `settingsOpen` | `App.tsx:604-610` |
| 500 | Add Agent / Edit Agent | `addAgentOpen` (store) / owner state | `App.tsx:596-602` |
| 600 | ReleaseDrop ("what's new") | update toast decides | Part 8 |
| 800 | Boot overlay "CLOCKING IN" | boot gate not settled | `App.tsx:66-104` |
| 900 | `AppOverlaySlot` (toasts); New Floor picker | always / `newFloorOpen` | `App.tsx:637-647` |
| 1000 | Quit warning | `quitWarn` set by `window.cth.onCloseRequested` | `App.tsx:613-622` |
| 1300 | Add-webhook sheets in Integrations | Part 7 | |
| 100000 | HTML start loader | until released | `bootSplash.ts` |

`TaskDetailOverlay` (`App.tsx:627`) and `IdeShortcut` (`App.tsx:625`) are always mounted and self-gate. A second React root, `#cth-recovery`, draws `RecoveryNotice` and `IntegrityBanner` over every screen including the doors (`src/renderer/src/main.tsx:64-69`).

Because no shared "a modal is open" flag exists, the IDE keyboard chord decides whether it is covered by probing the DOM for a fixed element with a higher z-index that covers 90% of the window (`src/renderer/src/ide/ideShortcutRules.ts:24-53`). That is a workaround for the absence of an overlay stack.

### 1.4 Cross-component navigation mechanisms

Four different mechanisms move the user between surfaces. A rebuild should replace them with one.

| Mechanism | Used for | Source |
|---|---|---|
| Local `useState` in `App` | Settings open + section, quit warning, New Floor picker, hive opened | `App.tsx:181-196`, `:278` |
| Store flags | `addAgentOpen`, `fullscreenAgentId`, `ideOpen` (+ `ideAgentId`, `ideInitialFile`, `ideOpenNonce`), `selectedId`, `ccTabRequest`, `dispatchSeedRequest`, task-detail id | `App.tsx:151-155`, `:174`; Parts 5, 6, 9 |
| Window `CustomEvent`s | `cth:open-settings` (with optional `detail.section`), `cth:open-integrations` | `App.tsx:204-221` |
| Main-process pushes | `onCloseRequested`, `onFloorPickerOpen`, `onHireImport`, `onConfigChanged`, `onTerminalProbe` | `App.tsx:258-331` |

### 1.5 Boot behaviour the shell implements

- Config is loaded once, then kept fresh by `window.cth.onConfigChanged` (`App.tsx:224-263`). Custom avatars and webhook triggers are mirrored into the store on load so two surfaces read one list (`App.tsx:236-245`).
- `window.cth.realtimeHasOpenAiKey()` is read once into the store to gate the voice toggle (`App.tsx:250-252`).
- Restored agents are reconciled against live PTYs: `window.cth.listPtys()` + `window.cth.hiveEndedAgents()` feed `reconcileWithLivePtys` (`App.tsx:354-370`).
- While restored agents still carry the action text `'reconnecting…'`, the "CLOCKING IN" overlay blurs the window and shows "Restoring your agents… ({{count}} left)", "Reconnecting each session where it left off." and, once `gate.skippable`, a "Continue without waiting" button (`App.tsx:60-104`). It has `role="status" aria-live="polite"`.
- A terminal is pre-acquired for every agent with a pty so switching agents shows history at once (`App.tsx:325-327`).
- Focus mode preference is re-applied on every roster change until an agent with a live terminal exists (`App.tsx:372-384`; asserted by `test/focus-mode.test.cjs:68-99`).
- A synthetic demo loop (`startMockLoop`) animates the floor only when no agent has a pty, or with `VITE_CTH_DEMO=1` in dev (`App.tsx:333-349`). A rebuild should not ship this inside the production shell.
- `window.cth.reportFloorState('open' | 'awaiting-hive-selection')` tells main whether the app is parked on the picker (`App.tsx:311-314`).
- Hire manifests arriving by deep link are queued and open the Add Agent modal; they never spawn by themselves (`App.tsx:281-306`). Import errors go only to `console.error` (`App.tsx:304-306`): the user sees nothing.

---

## 2. Screen map

"CC" = Command Center (right panel when the orchestrator is selected). "Detail" = `AgentDetailPanel` (right panel for any other agent). Part numbers point to the reference sections.

### 2.1 Doors and shell

| Screen | File | How the user reaches it | Purpose | Part |
|---|---|---|---|---|
| Start loader | `index.html` `#cth-splash`, `components/bootSplash.ts` | Every launch | Covers the window until first data, a door, an error, or 10 s | 4 |
| Onboarding wizard | `components/OnboardingWizard.tsx` | First run (`onboardingComplete` false) | Persona, home folder, orchestrator engine and model, repos, permissions | 4 |
| Hive picker "SELECT A HARNESS CONFIG" | `components/HivePicker.tsx` | Every later launch unless `openLastHiveOnLaunch` or a just-switched flag | Open current hive, a recent one, or another folder | 4 |
| New Floor picker | `components/NewFloorPicker.tsx` | App menu File > New Floor, Cmd/Ctrl+Shift+N (`App.tsx:276-279`) | Choose where a new floor (window/hive) starts | 4 |
| Boot overlay "CLOCKING IN" | `App.tsx:66-104` | Automatically while agents reconnect | Restore progress, skip | 1 |
| Office floor | `scene/office/OfficeFloor` | Always, in the shell | Pixel-art view of agents (other document) | - |
| Title bar | `App.tsx:425-496` | Always | Version/update, auto-mode text, limits, theme, settings, focus mode | 1 |
| Agent strip | `components/AgentStrip.tsx`, `AgentCard.tsx`, `agentRow/*` | Always, bottom | Select, reorder, rename, note, context menu, add agent, restore last team | 5 |
| Focus mode | `components/FullscreenTerminal.tsx` | Title-bar button; a terminal's fullscreen toggle; restored preference | Full-window terminal with roster rail and the same panels | 5 |

### 2.2 Right panel: orchestrator (Command Center tabs, in order)

| Tab (label) | Key | Component | Purpose | Part |
|---|---|---|---|---|
| terminal | `terminal` | `PtyTerminalView` + `MessageQueueComposer` | Michael's live CLI and the message queue | 5 |
| monitor | `floor` | `FloorTab` in `CommandCenterPanel.tsx` | Dispatch box, per-agent telemetry, model/engine switch, restart, token caps, archived agents, repos, GitHub issues | 5 |
| tasks | `tasks` | `TasksKanban.tsx` | Four-column board over `tasks.json` | 6 |
| ask me | `human` | `AskMeTab.tsx`, `AskChoices.tsx` | Questions agents have asked the human | 6 |
| triggers | `triggers` | `triggers/TriggersTab.tsx` | Schedules, context rules, webhooks | 7 |
| history | `trigger-history` | `triggers/TriggerHistoryTab.tsx` | Ledger of inbound webhook messages; shown only once a webhook or org key exists | 7 |
| memory | `memory` | `MemoryTab` in `CommandCenterPanel.tsx` | Text search, semantic search, per-agent memory file | 5 |
| graph | `graph` | `MemoryGraphPanel.tsx` | Force-layout graph of agents, memory entries and topics | 6 |
| activity | `activity` | `ActivityTab` in `CommandCenterPanel.tsx` | Hive log and board, polled every 3 s | 5 |
| skills | `skills` | `SkillsTab.tsx` | Installed skills and a public catalog with install/uninstall | 6 |
| temps | `workers` | `WorkersTab.tsx` | Ephemeral workers and preserved worktrees | 6 |

### 2.3 Right panel: any other agent (Detail tabs)

| Tab | Component | Purpose | Part |
|---|---|---|---|
| TERMINAL | `PtyTerminalView` + `MessageQueueComposer` | The agent's CLI and queue | 5 |
| HISTORY | `HistoryView.tsx` | Read-only transcript from the engine's session record | 6 |
| GIT | `GitTab.tsx`, `git/CommitGraph.tsx` | Read-only branch, status, log graph | 6 |
| MESSAGES | `ThreadsPanel.tsx` | Hive mail threads for this agent, with reply | 6 |

Above the tabs: header (rename, edit, IDE, focus, kill) and `AgentControlStrip` (block tools, stop after this step, 1:1, steer) (Part 5). Overlays on the agent's terminal: `CliMissingCard`, `CliLoginModal`, `CodexFolderCard` (Part 4).

### 2.4 Modals and overlays

| Screen | File | Reached by | Purpose | Part |
|---|---|---|---|---|
| Add Agent | `components/AddAgentModal.tsx` | "add agent" (strip, placeholders, focus mode); hire deep link or file import | Hire form, four sections; hire review queue | 4 |
| Edit Agent | `components/EditAgentModal.tsx` | "edit" in Detail header or focus-mode header | Name, character, colour, engine, model, briefing | 4 |
| Settings | `components/SettingsModal.tsx` + `settings/*` | Wrench; `cth:open-settings`; focus-mode header; deep links from voice and memory | Eight sections (below) | 8 |
| Integrations | `integrations/IntegrationsScreen.tsx` | Settings > Integrations | Services, AI provider keys, secrets, Slack, GitHub, inbound webhooks, activity | 7 |
| Task detail | `components/TaskDetailOverlay.tsx` (+ `TaskDetail` in `TasksKanban.tsx`) | Board card, Ask Me card title, ticket id on a strip card or focus roster | Full task, Q&A history, dependencies, status change | 6 |
| IDE panel | `ide/IdePanel.tsx` + 26 files | "IDE" button on any agent header; Cmd+I / Ctrl+I; a file link in a terminal | Editor, tree, search, source control | 9 |
| Hive memory pill | `components/MemoryPanel.tsx` | Pill at the floor's bottom-left ("memory · minilm") | Semantic memory search | 6 |
| Usage limits panel | `limits/LimitsChip.tsx` | Click the chip in the title bar | Per-engine limit windows, reset times, chip preferences | 8 |
| Update popover / toast / ReleaseDrop | `UpdateBadge.tsx`, `UpdateToast.tsx`, `ReleaseDrop.tsx` | Automatic, or click the version | Update availability and release notes | 8 |
| Quit warning | `components/QuitWarningModal.tsx` | Closing the window with live PTYs | Keep running, or kill all and quit | 4 |
| Toasts | `ToastHost.tsx`, `DegradedToast.tsx`, `realtime/CompletionToast` | Automatic, bottom-right slot | Transient notices | 5 |
| Recovery notice, integrity banner | `RecoveryNotice.tsx`, `IntegrityBanner.tsx` | Automatic, separate root | Crash recovery; unreadable config file | 5 |
| Error boundary | `ErrorBoundary.tsx` | A render error | Message and "Reload the window" | 5 |

### 2.5 Settings sections (nav order)

| Section | Contents | Part |
|---|---|---|
| General | Updates, home folder, environment, language, notifications, maintenance, Worktrees panel, Danger Zone | 8 (Worktrees: 6) |
| Prerequisites | `SetupPanel` (engine CLIs and tools) | 4 |
| Agents & Models | Default model, engine providers, response style, max turns, Codex folders | 8 |
| Autonomy & Budgets | Autonomy, who can add agents, lasting agents, circuit breaker, archiving | 8 |
| Integrations | `IntegrationsScreen` with its own draft and Save | 7 |
| MCP Servers | MCP defaults, per-agent MCP grants | 8, 4 |
| Voice ("Orchestrator's voice") | OpenAI key, device picker, idle disconnect | 8 |
| Memory & Knowledge | Semantic memory, Codex memory switches, Knowledge Graph | 8 |

### 2.6 Code that exists but is not reachable

| Component | Status | Source |
|---|---|---|
| `FilesTab.tsx` + `CodeEditor.tsx` (CodeMirror file editor) | No mount site. `FileTree.tsx` is live only inside the IDE. | Part 6 overview, Part 9 |
| `CommandBar.tsx`, `RecentText.tsx`, `BlockedBanner.tsx` | Unused | Part 5 (A.11) |
| `openIntegrations()` deep link | Zero callers | Part 7 (D.0) |
| `openProjectInIde()` / `ProjectAgentsPanel` | No caller found in `src/` (unverified outside scope) | Part 9 |
| Onboarding `done` step ("ALL SET") | Unreachable | Part 4 (B.1) |

---

## 3. User journeys

Each journey lists what the user does and what the app calls. Field-level detail is in the referenced Part.

### 3.1 First run (onboarding) — Part 4, B.1

1. Launch. The start loader shows until `getConfig()` answers; `onboardingComplete` is false so the wizard mounts. If no language was ever saved, the wizard sets the app language to the OS language when offered, else English (`OnboardingWizard.tsx:142`).
2. Persona: choose "I'M TECHNICAL" or "I'M NON-TECHNICAL". This only switches the copy register and is saved as `config.audience`.
3. "MEET YOUR OFFICE": six feature tiles; press "set it up".
4. Home folder: default text `~/HarnessAgents`; "pick" calls `window.cth.chooseFolder()`. The path is checked with `window.cth.statAbs` (file → blocked with an alert; existing hive → allowed with a note).
5. Orchestrator engine and model: a radio list of engines that support a model and can receive hive mail; default Claude Code with its recommended orchestrator model. An engine that is not installed and has no installer blocks Next.
6. Repos: optional list via `chooseFolder()`.
7. Permissions: auto mode (off), keep working while away (off, saved immediately), desktop notifications (off, immediately), open at login (off, immediately), share anonymous usage stats (on), plus an OS power-settings instruction.
8. "finish": `window.cth.ensureHarnessHome(home)` then one `window.cth.updateConfig({ onboardingComplete: true, audience, harnessHome, registeredRepos, autoMode, godProvider, godModel, telemetryEnabled })`. `App` sets `hiveOpened`, the shell mounts and `useHive` boots the orchestrator.

### 3.2 Picking or creating a hive — Part 4, B.3

1. On any later launch the hive picker lists the current home, recent homes and a way to open another folder. "Open" on the current one sets `hiveOpened` and boots the floor.
2. Choosing a different hive changes the home and relaunches the process; a one-shot `localStorage['cth.skipHivePickerOnce']` stops the picker reappearing after the relaunch.
3. With Settings > General "open last hive on launch" the picker is skipped on every launch.
4. File > New Floor (Cmd/Ctrl+Shift+N) opens the New Floor picker for a second floor.
5. Settings > General > Home folder leads to a "CHANGE HOME FOLDER" sub-screen (Part 8).

### 3.3 Hiring an agent — Part 4, B.4

1. Press "add agent" in the strip. The Add Agent modal opens on section 1 of 4.
2. Identity: Name (default "Jim", required), Character (default `jim`; picking a character renames the agent only while the user has not typed a name), Color (six accents, default sky).
3. Workspace: Project folder (required; chips for registered repos, free-text path, "pick", "save as project"), "Git isolation (own worktree)" checkbox (off), optional "Resume session ID" (disables isolation; on blur the folder is resolved from the session).
4. Engine: Provider chips (13 including Custom), Model chips, OSS quick picks for OpenCode/Crush/Pi, and the Command text field. The Command string is what actually runs; chips rewrite it.
5. Briefing: five templates, Description (default "a fresh harness"), Goal (optional).
6. "spawn": validation is three non-empty checks (name, folder, command). Then `window.cth.spawnPty({ id, cwd, command, provider, args, cols: 100, rows: 30, isolate, resumeSessionId, hive: {...} })`, the store action `addAgent`, and `updateConfig` to move the project to the front of `registeredRepos`.
7. Not offered in the form: reasoning effort, per-agent autonomy, skills, MCP grants, token cap, environment variables.
8. Shareable hires: a `munderdifflin://hire?src=<https-url>` link or "import hire…" (`window.cth.importHireFiles()`) queues validated manifests. Each is reviewed in the same form with a banner ("review every field — especially the command — before spawning."), then "spawn" or "skip hire". Closing the modal discards the rest of the queue without asking.

### 3.4 Editing, restarting, pausing, archiving an agent — Parts 4 (B.6) and 5 (A.1 to A.5)

1. Rename: click the name in the Detail header or on the strip card (inline editor).
2. Edit: "edit" in the Detail header opens Edit Agent (name, character, colour, provider, model, description, goal). Save calls the store action `updateAgent` only; engine changes apply at the next restart. Save also regenerates the command string, discarding hand edits.
3. Restart or switch model: select Michael, open "monitor", find the agent's card. Choosing a model in the select restarts the agent immediately with no confirmation. "restart & continue" resumes the conversation where the engine supports it. The command line can be edited and applied with "restart". All paths run `window.cth.killPty(ptyId, 'restart')` then `window.cth.spawnPty(...)`.
4. Pause or steer: the control strip under a worker's header has "block tools" (`controlPause`/`controlResume`), "stop after this step" (`controlHalt`, no confirmation), "1:1" (`hiveSetAgentHold`), and a "steer" note (`controlSteer`).
5. Pause the whole floor: the "auto"/"paused" switch in the Command Center header (`controlAutoDelivery` for every agent).
6. Token limit: "set limit" chip on a worker's monitor card (`window.cth.setAgentTokenCap`).
7. Kill and archive: the red close button in the Detail header asks `confirm(...)`, then `window.cth.killPty`, disposes the terminal and calls the store action `archiveAgent`. The same flow exists in the strip's right-click menu and the focus-mode roster.
8. Reopen or forget: monitor tab, "ARCHIVED (n)", "reopen" or "x" (forget, no confirmation).
9. Reorder: drag cards in the strip (mouse only).

### 3.5 Giving Michael work — Part 5, A.1 and A.4

1. Select Michael. On the terminal tab type into the QUEUE composer and press send. If Michael is busy the message is queued ("Michael is busy — queue a message") and delivered when he is idle. Files can be attached with "files" or by drop/paste.
2. Or type straight into the terminal.
3. Or use monitor > "DISPATCH — VIA {{GODNAME}}": optional suggested owner, task text, "dispatch". This calls `window.cth.hiveSend({ to: 'god', act: 'request', subject: 'Task from the human', body }, 'human')`.
4. Or press "assign" on a board card or a GitHub issue, which only pre-fills the dispatch box.
5. Or talk to him with the voice toggle on his strip card (other document).

### 3.6 Answering agent questions (Ask Me) — Part 6

1. A board card shows a lilac "?" when a task waits on the human. Select Michael, open "ask me". No tab badge is drawn.
2. Questions are listed newest first. Free-text questions take typed text; choice questions show options (one may be tagged RECOMMENDED), or "PICK ANY" multi-select, plus an optional note.
3. Send with the button or Ctrl+Enter. The answer is written to the task and a hive message goes to the asking agent or the orchestrator.
4. "not sent" means the question changed underneath the draft; the text is kept for copying.
5. "✕" dismisses a question without telling the agent.

### 3.7 Watching the floor

1. The floor shows each agent at a desk with a speech bubble of its current action (other document).
2. The strip card shows status badge, model, context percent, ticket and action age.
3. Monitor tab: tool calls, tokens, tokens per minute, context bar, cap meter per agent.
4. Activity tab: hive log and board.
5. Focus mode: one agent's terminal full window with a roster rail.

### 3.8 Task board — Part 6

1. Select Michael, "tasks". Four status columns over `tasks.json`, refreshed by polling.
2. Click a card for the detail overlay (description, Q&A history, dependencies, status dropdown).
3. "assign" pre-fills the dispatch box on the monitor tab. "✕" deletes the card at once.
4. The board cannot create a card and has no drag and drop.

### 3.9 Messages and threads — Part 6

1. Select a worker, open MESSAGES. Threads are grouped by `conversation` (titled with the first message's subject) with a message count; each message shows sender, act (request/inform/...), time and a truncated body with "more".
2. Reply in the box under a thread ("Reply to god..."), "Send".
3. The orchestrator has no MESSAGES tab; its mail is visible only through the activity tab and the terminal.

### 3.10 Memory panel and graph — Parts 5 and 6

1. Floor pill (bottom-left): click, type, Enter for a semantic search. If the memory tool is missing the pill links to Settings > Prerequisites.
2. Command Center "memory": text search over board, tasks and memory; semantic search; one agent's memory file.
3. Command Center "graph": agents, memory entries and extracted topics as a force-directed graph; clicking through jumps to that agent's memory file.
4. Memory is read-only in all three places.

### 3.11 Skills, temps, worktrees — Part 6

1. Skills tab: installed skills for the orchestrator's cwd and a public catalog with install and uninstall. No per-agent assignment, enable/disable or authoring.
2. Temps tab: live ephemeral workers and worktrees preserved after teardown, polled every 2 s.
3. Worktrees: Settings > General. Lists app-created worktrees with project, branch, age, size, and a guarded delete. No create or merge.

### 3.12 Triggers and integrations — Part 7

1. Command Center "triggers": SCHEDULES (interval or weekday + time, receiver, prompt, on/off), CONTEXT (compact/clear rules), WEBHOOKS (endpoints, created switched off). Writes happen on click.
2. Command Center "history" (after a webhook exists): inbound messages, approve/reject held ones.
3. Settings > Integrations: three tabs "APPS AND SERVICES / AI PROVIDERS / KEYS AND SECRETS". Connect a service (REST preset or custom API), GitHub, Slack, add an inbound webhook, enter provider keys and custom secrets. Changes are staged and written by the pane's own Save.
4. Webhooks can be edited in both places with different fields and different save rules.

### 3.13 Settings — Part 8

1. Wrench in the title bar. Change sections in the left nav.
2. Most controls stage a change; "Save" writes one `window.cth.updateConfig(patch)`. Language, the Arabic terminal toggle, MCP defaults, Codex memory switches and Knowledge Graph "add files…" write immediately. Integrations has its own Save.
3. "Close" warns about unsaved changes with a native confirm; clicking the backdrop does not (bug).

### 3.14 Files, IDE and git — Parts 6 and 9

1. "IDE" on any agent header, or Cmd+I (macOS) / Ctrl+I, opens the IDE on that agent's working directory.
2. Explorer, Search and Source Control in the sidebar; tabs and a Monaco editor on the right; Quick Open in the top bar; markdown preview/review, image preview and diff views.
3. The GIT tab in the Detail panel is a separate read-only view (branch, status, commit graph).
4. Clicking a file path printed in a terminal opens it in the IDE at the line.

### 3.15 History — Part 6

1. Select a worker, open HISTORY: the current session's transcript read from the engine's own record (Claude Code, Codex, Antigravity only). Older turns load on scroll. Read-only; no session list or resume.

### 3.16 Usage limits chip — Part 8

1. The chip shows a percent-used cell per chosen engine. Click for the panel: 5-hour and weekly windows, reset times, plan, "Check now", and chip preferences (which engines, which look), stored in `localStorage['cth.limits.prefs']`.

### 3.17 Updates — Part 8

1. The version badge shows "latest", "checking…", "update check failed" or "v{X} available". Click checks (`window.cth.updateCheckNow()`) or opens the release page (`window.cth.updateOpenRelease(url)`).
2. A corner toast announces a new version; a release with an authored drop block opens the ReleaseDrop overlay instead.
3. The app never downloads or installs an update.

### 3.18 Quitting with agents running — Part 4, B.9

1. Closing the window while PTYs are alive shows "QUITTING NOW?" with "{{count}} AGENTS STILL RUNNING".
2. "keep them running" calls `window.cth.cancelClose()`; "kill all & quit" calls `window.cth.confirmClose()`. Backdrop click equals keep running.

---

## 4. Reference: boot, onboarding, hive pickers, add/edit agent, CLI overlays, quit

### B.0 Boot sequence and the "doors" (what the user sees before the office)

`App` returns one of four things, in this order (`src/renderer/src/App.tsx:397-411`):

| Condition | Rendered | Notes |
|---|---|---|
| `config === null` (still waiting on `window.cth.getConfig()`) | `BootHold`, a blank cream page | The HTML start loader stays on top of it (`App.tsx:115-118`). |
| `!config.onboardingComplete` | `OnboardingWizard` | First run. |
| `!hiveOpened` | `HivePicker` | Every later launch, unless skipped. |
| otherwise | The office shell | Title bar, floor, sidebar, agent strip, modals. |

Start loader ("booting the hive…", `#cth-splash` in `index.html`): `main.tsx` lifts it out of `#root` before React renders and puts it at z-index 100000 (`src/renderer/src/components/bootSplash.ts:52-67`). It is released exactly once, by whichever comes first: the shell has its four "facts" (`roster`, `orchestrator`, `board`, `screen`; `bootSplash.ts:37-38`, fed by `BootSplashGate.tsx:16-27` and `store/bootGate.ts`), App drew a door (onboarding or picker; `releaseIfDoor`, `bootSplash.ts:133-136`), the root error boundary rendered (a `MutationObserver` looks for `[data-error-boundary="app"]`, `bootSplash.ts:60-66`), or a 10 s ceiling (`SPLASH_CEILING_MS`, `bootSplash.ts:30`). It fades over 220 ms after two animation frames, or is removed without a fade under `prefers-reduced-motion` (`bootSplash.ts:79-90`).

Crash detection (`src/renderer/src/components/crashReload.ts`): the page sets `sessionStorage['cth.pageAlive']` and clears it on `pagehide`; a page that finds the mark on boot knows the previous renderer died without unloading (`crashReload.ts:27-40`). `markHiveOpen` mirrors "hive is open" into `sessionStorage['cth.pageHiveOpen']` (`crashReload.ts:43-48`), and the error box's "Reload the window" sets `localStorage['cth.skipHivePickerOnce']` when the hive was open, so the reload returns to the floor instead of the picker (`crashReload.ts:52-55`).

Z-index order of the full-screen layers in this slice: onboarding 200 (`OnboardingWizard.tsx:262`), hive picker 200 (`HivePicker.tsx:74`), Add/Edit Agent 500 (`AddAgentModal.tsx:580`, `EditAgentModal.tsx:103`), boot overlay 800 (`App.tsx:77`), New Floor picker 900 (`NewFloorPicker.tsx:97`), quit warning 1000 (`QuitWarningModal.tsx:42`), start loader 100000.

---

### B.1 Onboarding wizard (first run)

File: `src/renderer/src/components/OnboardingWizard.tsx` (945 lines, one component plus `PersonaCard`, `ToggleRow`, `Dots`).

**Reached:** automatically whenever `config.onboardingComplete` is false (`App.tsx:401-403`). There is no way back into it from the running app (unverified whether Settings can reset `onboardingComplete`).

**Layout:** a fixed full-window cream page with a diagonal hatch background, scrollable (`OnboardingWizard.tsx:251-264`); one 640 px `PixelPanel variant="dialog"` centred with `margin: auto` (not `align-items: center`, because a centred flex item taller than the viewport is clipped at the top and cannot be scrolled to; comment at `:265-268`). The panel body has `maxHeight: 86vh; overflowY: auto` (`:283`). Inside: step content, an optional coral error box (`:763-772`), and a footer with six progress dots on the left and Back / Next (or Finish) on the right (`:775-821`).

**State on mount:**
- `window.cth.toolsStatus()` is called once to learn which engine CLIs are installed (`:133-139`). If it fails the result stays `undefined`, which never blocks anything.
- If no language was saved before, the app language is set to the OS language when it is one of the offered ones, else English (`:142`, `:25-29`).
- The home field is pre-filled with the literal string `~/HarnessAgents` (`:196-199`). The comment records why: the previous code read `window.process.env.HOME`, which is always undefined under context isolation, so the field rendered empty and Finish failed.

**Steps, in order** (`Step` type `:32`, `nextStep`/`prevStep` `:918-933`):

| # | Step id | Panel title (en.json `onboarding.titles`) | Content |
|---|---|---|---|
| 0 | `persona` | "WELCOME TO MUNDER DIFFLIN" | Michael portrait, headline "A CLONE OF YOU, WORKING 24/7", body copy, then the question "FIRST — WHO ARE YOU? (we'll tailor the setup)" with two cards: "I'M TECHNICAL" and "I'M NON-TECHNICAL" (`:285-327`). Next is disabled until one is chosen (`:810`). No Back button. |
| 1 | `welcome` | "MEET YOUR OFFICE" | Headline "YOUR CLONE AND THE FLOOR IT RUNS" and a 2x3 grid of six feature tiles (engines, clone, memory, command center, guardrails, hires; `FEATURES` `:45-88`). Primary button reads "set it up" instead of "next" (`:812`). |
| 2 | `home` | "STEP 1 OF 4 · HARNESS HOME" / plain: "STEP 1 OF 4 · A HOME FOR THE APP" | Text input (placeholder "/path/to/HarnessAgents", default `~/HarnessAgents`) plus a "pick" button (plain register: "create / pick") that calls `window.cth.chooseFolder()` (`:201-206`, `:389-401`). |
| 3 | `orchestrator` | "STEP 2 OF 4 · YOUR CLONE'S ENGINE" / plain: "… YOUR CLONE" | Engine radio list and a Model `<select>`. |
| 4 | `repos` | "STEP 3 OF 4 · YOUR REPOS" / plain: "… YOUR PROJECTS" | Optional list of project folders. |
| 5 | `permissions` | "STEP 4 OF 4 · PERMISSIONS & RELIABILITY" | Auto mode checkbox, four toggles, one OS instruction card. Primary button is "finish". |

The `Audience` choice only switches copy register: almost every string has a technical key and a `…Plain` key (`plain` flag, `:109`). It is also persisted as `config.audience` (`:238`).

**Home step details.** `useFolderCheck(home)` debounces 200 ms and calls `window.cth.statAbs(path)` and `statAbs(path + '/hive/agents')` (`src/renderer/src/hooks/useFolderCheck.ts:19-27`). Results:
- Path is a file: a `role="alert"` coral box "{{path}} is a file, not a folder. Choose another folder." and Next is disabled (`OnboardingWizard.tsx:411-415`, `:810`).
- Path already contains a hive: a `role="status"` neutral note "{{path}} already holds a workspace. Go on to open it as it is, or choose another folder." Next stays enabled (`:406-410`).
- Empty field: pressing Next shows "Pick a harness home folder first." and stays on the step (`:796-799`).

**Engine step details.**
- Selectable rows come from `onboardingEngineChoices().eligible`: every preset with `supportsModel && canReceiveInbox` (`src/renderer/src/store/config.ts:409-432`). With the presets in `src/shared/agentProvider.ts:170-637` that is Claude Code, Codex · GPT, Grok · xAI, Gemini CLI, Antigravity · Gemini, Qwen (local available), OpenCode, Crush · Charm, Pi, Cursor.
- Engines that can be hired as workers but cannot run the orchestrator (Kimi Code, Copilot: `canReceiveInbox: false`, `agentProvider.ts:297`, `:584`) are shown as disabled rows with the badge "TEMPS ONLY" and the hint "Cannot drain hive mail yet, so it cannot run your clone. Still available when hiring temps." (`OnboardingWizard.tsx:524-555`). `custom` is not listed.
- Default selection: `claude`, with model `providerPreset('claude').recommendedOrchestratorModel` (`:117-120`), currently `claude-opus-5-5` (`agentProvider.ts:184`). Changing the engine resets the model to that engine's recommended model (`:471-476`).
- Each row shows the provider logo, upper-cased label, an optional blurb (only six providers have one: `PROVIDER_BLURB_KEYS` `:92-99`), an availability badge, and "RECOMMENDED" on Claude (`:510-517`).
- Availability badge text comes from `src/shared/engineAvailability.ts:61-68`: "INSTALLED" (tooltip is the binary path), "INSTALLS ON FIRST RUN", "NOT INSTALLED", or no badge when the probe did not answer.
- Only `not-installable` (not found and no install command) blocks: Next is disabled, a boxed message appears ("… is not installed on this computer and the app has no installer for it, so Michael could not start. Install it first, then press "check again". Or pick Claude Code, which installs itself on first run.", `engineAvailability.ts:73-78`) with buttons "check again" (re-runs `toolsStatus`) and, when a docs URL exists, "install instructions" (`window.cth.openExternal`) (`OnboardingWizard.tsx:557-575`).
- Model `<select>` lists `modelsForProvider(godProvider)`; note under it: "This only sets {{godName}}'s engine. You can run other providers per agent later." (`:576-590`).

**Repos step.** "add a repo" / "add a project" calls `window.cth.chooseFolder()` and appends the path if not already listed (`:208-213`). Each row has an `x` button to remove it. Empty state: "No repos added yet. Optional, but recommended." (plain: "No projects added yet. Optional — you can add one later.") (`:603-613`). Nothing is validated; zero repos is allowed.

**Permissions step.** Two kinds of control, with different save behaviour:

| Control | Default | When it is saved | Call |
|---|---|---|---|
| "WORK AUTONOMOUSLY (AUTO MODE)" / plain "LET AGENTS WORK ON THEIR OWN" checkbox | off (`:113`) | On Finish | part of `updateConfig` |
| "KEEP WORKING WHILE AWAY" (strong keep-alive) | off (`:150`) | Immediately on toggle | `window.cth.updateConfig({ strongKeepalive })`, reconciled to the returned value (`:154-158`) |
| "DESKTOP NOTIFICATIONS" | off (`:151`) | Immediately | `window.cth.setNotifications(v)`, reverted on failure (`:159-163`) |
| "OPEN AT LOGIN" | off (`:152`) | Immediately | `window.cth.setLoginItem(v)`, reconciled to OS truth (`:164-168`) |
| "SHARE ANONYMOUS USAGE STATS" | **on** (opt-out, `:116`) | On Finish | `telemetryEnabled` in `updateConfig` |
| "STAY AWAKE ON POWER (MANUAL)" | n/a | Never; instruction only | macOS: button "open Battery settings" opens `x-apple.systempreferences:com.apple.preference.battery`; Windows: "open Power settings" opens `ms-settings:powersleep`; Linux: text only (`:175-181`, `:729-759`) |

The three immediate toggles do not read their current value on mount; they always start unchecked and only reconcile after the first click (`:146-152`).

**Finish** (`finish()`, `:217-248`):
1. Trim the home path; if empty, show the error and jump back to the home step.
2. If the selected engine is known to be not installable, show the error and jump to the engine step (a late probe result can change the answer after the user moved on).
3. `window.cth.ensureHarnessHome(harnessHome)`; on failure show its error (fallback "could not create harness home") and stay.
4. `window.cth.updateConfig({ onboardingComplete: true, audience: audience ?? 'technical', harnessHome, registeredRepos: repos, autoMode, godProvider, godModel, telemetryEnabled: shareStats })`.
5. `onComplete(next)`; App stores the config and sets `hiveOpened = true`, so the hive picker is skipped and the office shell mounts and boots the orchestrator (`App.tsx:402`, `:320`).

While saving the button reads "saving..." and Back/Finish are disabled (`:816-818`).

**Keyboard / accessibility.** No key handlers at all: Enter does not advance, Esc does nothing. Focus is not moved when the step changes. The persona cards are `<button>`s with no `aria-pressed` (`:836-859`). The engine list is a native radio group (`name="godProvider"`), which gives arrow-key selection for free. The disabled engine rows use `aria-disabled` on the `<label>` plus a disabled radio (`:525-533`). The progress dots are bare `<span>`s with no text alternative (`:903-916`). Only the folder findings carry `role="status"` / `role="alert"`; the general error box (`:763-772`) has no role.

**Copy and code inconsistencies worth knowing before rebuilding:**
- Panel titles say "STEP n OF 4" while the dot row shows six dots (`:904`).
- The `done` step and its title "ALL SET" are unreachable: Finish is on `permissions` and nothing ever sets `step` to `done` (`:32`, `:279`, `:924`).
- The engine-blocked error is hardcoded English at `:804` even though the same sentence exists as `onboarding.errEngineNotInstalled` and is used at `:226`. "check again", "checking...", "install instructions" (`:566`, `:570`) and all of `engineAvailability.ts`'s badge/message text are hardcoded English; the message names "Michael" literally rather than the configurable orchestrator name.
- The copy recommends "Claude Code on Opus 4.8 (1M)" (`en.json onboarding.orchestrator.cliAgent*`) while the code's recommended model is `claude-opus-5-5` (`agentProvider.ts:184`).
- The technical auto-mode note says "Override per agent in the Add Agent dialog", but Add Agent has no autonomy control; the only per-agent override is hand-editing the command string (see B.4).
- The welcome tile says "ELEVEN ENGINES" while `AGENT_PROVIDER_PRESETS` has twelve engines plus `custom`.

---

### B.2 Prerequisites panel (`SetupPanel`)

File: `src/renderer/src/components/SetupPanel.tsx` (208 lines).

**Reached:** Settings, section "Prerequisites" (`SettingsModal.tsx:820`). It is not part of onboarding.

**Purpose:** the one place that distinguishes "tool not installed" from "feature off". It lists external tools in three groups: "Prerequisites", "Memory layer", "Agent engines" (`SetupPanel.tsx:27-31`).

**Data:** `window.cth.toolsStatus()` on mount and on "re-check" (`:130-136`). Loading text: "Checking what is installed…". A failed probe renders as an empty list (`setTools([])`, `:133`), which is indistinguishable from "no tools known".

**Layout:** header with title "PREREQUISITES", a summary line (`setupPanel.summary`: "{{ready}} of {{total}} ready{{missing}}") and a ghost "re-check" button; a highlighted action row; then one block per group, each tool as a row with: upper-cased label, "recommended" tag when essential and missing, a status chip ("READY", "MISSING" for essential tools, "NOT SET UP" for optional ones; `:33-47`), the reason text (`tool.why`), the resolved path when found, a version notice, the install command with a "copy" button when missing, and an optional note and "docs →" link (`:49-121`).

**Primary action:** "ask {{godName}} to set up everything". It does not run anything. It calls the store actions `requestDispatchSeed(setupPrompt(missingEssential))` and `requestCommandCenterTab('floor')`, then closes Settings via `onDone` (`:146-153`). The user still has to press dispatch in the Command Center. Only essential missing tools are included (`:140-143`). The button is disabled, not hidden, when nothing is missing, with the text "Everything recommended is installed. …" (`:171-188`).

**Gap:** the summary string interpolates `missing` as a bare number straight after "ready" (`:163`); the en.json template has no separator, so the visible result depends on a formatter not present in this file (unverified how it renders).

---

### B.3 Hive picker (launch) and New Floor picker

#### B.3.1 `HivePicker` — "SELECT A HARNESS CONFIG"

File: `src/renderer/src/components/HivePicker.tsx` (185 lines).

**Reached:** every launch after onboarding, before anything spawns (`App.tsx:409-411`). The orchestrator boot hook is held off until a hive is opened (`useHive(hiveOpened ? config : null)`, `App.tsx:320`), and main is told the floor is `awaiting-hive-selection` (`App.tsx:311-314`).

**Skipped when:**
- onboarding just completed in this session (`App.tsx:402`);
- `localStorage['cth.skipHivePickerOnce']` is set; App reads and deletes it on mount (`App.tsx:181-189`). It is set by the picker itself just before a hive switch, and by the crash "Reload the window" path;
- `config.openLastHiveOnLaunch === true` and a `harnessHome` exists (`src/shared/hivePicker.ts:21-26`, `App.tsx:235`). This exists for unattended hosts, where nobody can click "open" and every restart would otherwise leave a dead floor (issue #595, `hivePicker.ts:1-8`).

**Layout** (560 px dialog on the same hatched page as onboarding, `HivePicker.tsx:68-79`):
1. An explanatory paragraph: "A **harness config** is the folder where the app keeps everything for one workspace — its settings, your agents and their memory, tasks, triggers, and history. …" (`:80-85`).
2. "CURRENT": the last-used folder (name in display font, full path in mono underneath) with a primary "open" button (`:88-112`).
3. "RECENT": `config.recentHives` minus the current one, each a full-width button with folder name, path and "switch →" (`:115-151`). Scrolls after 220 px.
4. Error box, then a busy line "Opening {{name}} — the app will reload…" (`:153-164`).
5. Two secondary buttons: "open existing config…" and "create new config…" (`:168-179`).

**Actions:**
- "open" on the current hive calls `onOpenCurrent()`, which sets `hiveOpened = true` in App. No relaunch (`:41`, `App.tsx:410`).
- A recent row or a browsed folder calls `openHive(path)`: if the path equals the current one it behaves like "open"; otherwise it sets `cth.skipHivePickerOnce`, then `window.cth.changeHome(path, 'fresh')`. On success the call never returns because the process relaunches against the new home. A returned `{ ok: false }` or a throw removes the flag and shows the error ("Could not open that folder." as the fallback) (`:39-58`).
- Both bottom buttons call the same `browse()` → `window.cth.chooseFolder()` → `openHive` (`:60-65`, `:169`, `:174`). "Create" relies on the OS folder dialog's own "new folder" control; main bootstraps a hive in an empty folder.

**States:** while a switch is in flight all buttons are disabled and other recent rows dim to 50% (`:125-131`). No loading state is needed for the list (it comes from the already-loaded config). There is no empty state for "no current hive": the CURRENT block is simply omitted (`:88`).

**Keyboard / accessibility:** no key handlers, no initial focus, no dialog role. Long paths are truncated from the left using `direction: rtl; text-align: left` on the path line (`:104`, `:141`), a CSS trick that can reorder punctuation in paths.

**Not translated:** every string in this file is hardcoded English; the component does not import `useTranslation` at all.

#### B.3.2 `NewFloorPicker` — "NEW FLOOR: WHERE TO START?"

File: `src/renderer/src/components/NewFloorPicker.tsx` (188 lines).

**Reached:** the app menu's "New Floor" item (Cmd/Ctrl+Shift+N per the comment); main pushes the request and App opens the modal (`window.cth.onFloorPickerOpen`, `App.tsx:276-279`, `:647`).

**Purpose:** open a second hive in its own window and process, rather than switching this window.

**Data:** on mount, `window.cth.floorProbe([current, ...recents])` returns one of `free | current | held | missing` per path, with the holder's pid for `held` (`NewFloorPicker.tsx:14`, `:33-46`). Until the probe answers, rows show no state label and are treated as pickable (`:83-86`). A failed probe is swallowed.

**Layout:** blurb, a "REMEMBERED" list (current hive first, tinted mint), an error box, and three buttons: "cancel", "open an existing folder…", "create a new folder…" (primary) (`:101-171`). Row state labels: "open as a floor" (free), "open in this floor" (current, not pickable), "open in another floor (pid N)" (held, coral, not pickable), "folder is gone" (missing, not pickable) (`:75-82`).

**Actions:** a row or a browsed folder calls `window.cth.floorOpen({ harnessHome: path })`; success closes the modal, refusal maps to a translated message by code: `current`, `held`, `same-data-dir`, `no-spawner`, `mkdir-failed`, `spawn-failed`, anything else "That is not a folder this app can open." (`:54-66`, `:178-188`). The `no-spawner` copy admits the feature may be unfinished in a given build: "Opening a hive in its own floor is not in this build yet. The picker and the lock are; the process per floor lands next." Both browse buttons call the same function (`:68-73`).

**Keyboard / accessibility:** Esc closes unless busy (`:48-52`); clicking the backdrop closes unless busy (`:92`). No dialog role, no focus trap, no initial focus. Fully translated (`newFloor.*`), unlike `HivePicker`.

---

### B.4 Add Agent (hire) modal

File: `src/renderer/src/components/AddAgentModal.tsx` (1256 lines, one component plus a 12-line `Row`).

Screenshots: `docs/screenshots/add-agent.png` shows the Identity section: the four-item section index on the left, the Name field holding "Jim", a grid of fifteen cast portraits with Jim selected, six colour swatches with the third (sky) selected, the "Import hire …" explainer box with "generate one with AI…", and the footer "import hire…" / "cancel" / "spawn". It predates the current `CharacterPicker`, which adds group headings and a presets group. `docs/screenshots/classic/add-agent.png` shows the Engine section over the office: thirteen provider chips with Claude Code selected, thirteen Claude model chips with "Sonnet 5.5" selected, and the Command field holding `claude --model claude-sonnet-5-5`.

**Reached from** (all set the store flag `addAgentOpen`):
- the "add agent" button in the bottom agent strip (`AgentStrip.tsx:141`);
- the "EMPTY FLOOR" and "NO AGENT SELECTED" placeholders (`App.tsx:530`, `:584`);
- the fullscreen terminal's add button (`FullscreenTerminal.tsx:468`);
- automatically when a hire manifest arrives by deep link or was queued before the renderer subscribed (`App.tsx:289-303`).

**Layout:** a 940 px dialog (`maxWidth: 95vw`, body `maxHeight: 86vh`, scrolls) over a 60% dark backdrop (`:572-596`). Top to bottom:
1. The hire-import banner, only when a manifest is loaded (`:597-694`).
2. A two-column area: a 168 px `<nav>` with four numbered section buttons, and the active section's fields (`:697-1127`). Only one section is visible at a time; `minHeight: 260` on the field column.
3. The held-Codex-start card, when applicable (`:1130-1141`).
4. The error line (coral box) (`:1143-1153`).
5. The import explainer with the "generate one with AI…" toggle (`:1156-1204`).
6. Footer: "import hire…" on the left; "skip hire" (only during a review queue), "cancel", "spawn" on the right (`:1206-1224`).

**Every field, by section:**

*1. Identity ("name · character · color")*

| Field | Control | Default | Behaviour |
|---|---|---|---|
| Name | text input, placeholder "Ada" | `"Jim"` (`:219`) | Required. Typing marks the name as "chosen" and, if the text equals a cast member's display name or id (case-insensitive), switches the character to match (`:199-204`, `:739-745`). |
| Character | `CharacterPicker` at scale 2 | `jim` (`DEFAULT_CHARACTER`, `castRoster.ts:79`) | Picking a tile sets the character; the name follows the pick only while the user has not chosen a name themselves or has cleared the field (`nameAfterPick`, `src/shared/pickName.ts:9-13`; `AddAgentModal.tsx:756`). |
| Color | six swatch buttons: coral, mint, sky, lemon, lilac, peach (`:39`) | `sky` (`:187-188`) | The chosen accent also tints the active section, project, provider and model chips. |

*2. Workspace ("folder · isolation · resume")*

| Field | Control | Default | Behaviour |
|---|---|---|---|
| Project | chips for each `registeredRepos` entry (label = last path segment, tooltip = full path), each with a `×` that removes it from the list; "add project" button; free-text path input (placeholder "/path/to/your/project"); "pick" button; "save as project" button when the typed path is not registered | `config.registeredRepos[0]` or empty (`:224`) | Required. "add project" = `chooseFolder` then `registerProject` (`:363-368`); `registerProject` prepends, de-duplicates and persists with `window.cth.updateConfig({ registeredRepos })`, then adopts the stored list because main expands `~` (`:329-345`). `×` persists the shorter list and never touches the folder (`:352-360`). "pick" only fills the input (`:320-325`). Helper line: "Pick a project, or add a new one:" or "No projects yet — add one to get started:". |
| Git isolation (own worktree) | checkbox | off, or the manifest's `isolate` (`:268`) | Disabled and shown unchecked while a resume id is present (`:886-899`). When on, main spawns the agent in its own git worktree. |
| Resume session ID (optional) | text input, placeholder "paste a Claude session id to continue its conversation" | empty | On blur, `window.cth.resolveSessionCwd(id)`; if it resolves, the Project field is overwritten and a note "folder set from session: {{path}}" appears (`:312-318`). While non-empty a note says "Will resume this session in the chosen folder (git isolation disabled)." Switching to a provider with no resume flag or subcommand clears it (`:256-259`). |

*3. Engine ("provider · model · command")*

| Field | Control | Default | Behaviour |
|---|---|---|---|
| Provider | one chip per `AGENT_PROVIDER_PRESETS` entry (13 including Custom), with logo | inferred from `config.defaultCommand` (`:216`) | `pickProvider` resets the model (Claude: `config.defaultModel`; others: `config.providerDefaultModels[id]`, else none) and rebuilds the command from the provider's preset binary. For `custom` the typed command is kept, falling back to `config.defaultCommand` (`:248-265`). Only Antigravity, Codex and Custom have explanatory tooltips (`:933-941`). |
| Model | chips from `modelsForProvider(provider)`; hidden when `preset.supportsModel` is false (i.e. Custom) | Claude: `config.defaultModel`; otherwise none (`:217`) | `pickModel` sets the model and rebuilds the command (`:240-243`). A model named by an imported hire that is not in the list is appended as "{{model}} (from hire)" so it shows as selected (`:963-972`). An option with no id means "CLI default model". |
| OSS models | two chip groups, shown only for OpenCode, Crush, Pi (`hasOssQuickPicks`, `src/shared/ossModels.ts:68-70`): "Local · no key (Ollama / LM Studio)" and "Via OSS provider · BYOK" | none | Each chip calls `pickModel` with the engine-correct slug; tooltips give the RAM need and `ollama pull` tag, or which key env var to set (`:1001-1043`). |
| BYOK note | text with two links, for OpenCode, Crush, Pi, Qwen | n/a | Links open blog posts via `window.cth.openExternal` (`:1045-1061`). The copy ends with an internal caveat that shipped to users: "Live end-to-end is pending real model calls (verify on-device)." |
| Command | mono text input | `buildSpawnCommand(config, model, provider)` (`:232-234`) | Required. This string, not the provider/model chips, is what is spawned. Label reads "Command (auto mode on)" when `config.autoMode` is on and the preset has an auto flag (`:1063`); in that case `buildSpawnCommand` has already appended the provider's skip-permissions flag (`config.ts:486-488`). Hand edits are overwritten the next time a provider or model chip is clicked. |

*4. Briefing ("description · goal")*

| Field | Control | Default | Behaviour |
|---|---|---|---|
| Templates | five chips: Repo janitor, Docs writer, Bug triager, Research assistant, Release manager | n/a | One click overwrites both Description and Goal with canned English text (`:59-85`, `:1086-1102`). The text is deliberately not translated because it becomes agent prompt text. |
| Description | text input, placeholder "job — what this agent is for, not live status" | `"a fresh harness"` (`:235`) | Blank falls back to "a fresh harness" for the card; the hive `role` gets the trimmed text or nothing (`:446`, `:481`). There is no separate role field. |
| Goal (optional) | 2-row textarea, placeholder "long-running directive injected on every prompt" | empty | `dir="auto"` only when the UI language is RTL (`:1116`). |

**What the form does not offer:** reasoning effort, a per-agent autonomy/permission mode, skills, MCP grants, token limits, or environment variables. MCP grants are per agent in Settings (B.8); skills and MCP ids can ride in on an imported manifest but are only displayed in the banner, never applied by this modal (`:632-692`). Capabilities from a manifest are passed to the hive registry (`:483`).

**Validation** (`submit`, `:427-435`). Three checks, in order, each jumping to the section that holds the field:
- empty name → "Name is required" → Identity;
- empty folder → "Pick a folder first" → Workspace (the path is not checked for existence here);
- empty command → "Command is required" → Engine.

**Spawn** (`:437-495`):
1. `id = namedAgentId(name, Date.now().toString(36))`, `ptyId = "pty-" + id` (`:160-162`, `:438-439`).
2. The command string is split with the quote-aware `tokenizeCommand` into executable and args (`:460`).
3. `window.cth.spawnPty({ id: ptyId, cwd, command: exe, provider, args, cols: 100, rows: 30, isolate: resuming ? false : isolate, resumeSessionId, hive: { id, name, provider, cwd, role, capabilities } })` (`:461-485`).
4. Failure with `codexFolders` in the answer: the start is held and the Codex folder card is shown in the dialog (see B.7). Any other failure shows `spawnRes.error` or the literal "spawn failed" (`:486-493`).
5. Success → `finishStart` (`:498-569`): builds the `Agent` record (status `idle`, action "starting up", station `desk`, `cwd` = the absolute path main echoed back, `project` = last segment of the picked folder even when the agent runs in a worktree, `worktreePath`, `seedPrompt`) and calls the store action `addAgent(agent)`.
6. Promotes the project to the front of `registeredRepos` via `updateConfig` so the next hire defaults to it; the picked folder is used, never the throwaway worktree path (comment `:510-516`, code `:547-553`).
7. If the manifest carried `tokenCap`, `await window.cth.setAgentTokenCap(id, cap)` before advancing (`:557-562`).
8. Closes the modal, or advances to the next queued hire.

If a resume id was given but main could not find the session, the agent still starts fresh; the only signal is a `console.warn` and the card action text "session not found — fresh start" (`:502-504`, `:528`).

The button reads "spawning..." and the footer buttons are disabled while busy (`:1221-1223`).

**Shareable hires: import and review queue.**
- A hire manifest is a JSON object with `spec: "munder-difflin/hire@1"` (`src/shared/hire.ts:31`). Allowed fields and caps: `name` (required, ≤40), `description` (≤200), `goal` (≤4000), `character`, `accent` (≤24), `provider` (claude, antigravity, codex, cursor; `agy` is an alias; `custom` is refused), `model` (≤80, restricted character set), `commandFlags` (≤16 tokens, default-deny allowlist of `--model`, `--max-turns`, `--output-format`, `--verbose`), `capabilities` (≤12), `isolate`, `tokenCap`, `author`, `homepage` (https only), `skills` (≤8, from three bundled ids), `mcpServers` (≤8, catalog ids only) (`hire.ts:47-88`, `:145-150`, `:176-329`). File size cap 64 KB (`hire.ts:101`).
- Arrival paths: the deep link `munderdifflin://hire?src=<https-url>` (plain http only for loopback; `hire.ts:333-354`), which main fetches, validates and pushes on `hire:import`; cold-start links are drained with `window.cth.drainPendingHires()` (`App.tsx:289-303`). Or the "import hire…" button → `window.cth.importHireFiles()`, a multi-select file dialog (`AddAgentModal.tsx:409-419`).
- All arrivals go into one FIFO in the store (`hireQueue`; actions `enqueuePendingHires`, `finishPendingHire`, `clearPendingHires`; `src/shared/hireQueue.ts`). Only the head seeds the form. When the head changes, a layout effect re-applies the manifest to every field and returns to the Identity section so edits to one hire cannot leak into the next (`:373-400`).
- The manifest never supplies the binary: the command is rebuilt locally from the provider preset and model, then the validated flags are appended (`hireCommand`, `:208-212`).
- Banner content (`:597-694`): "hire imported: **name** · by {{author}} · hire N of M", "review every field — especially the command — before spawning.", then, when present, the appended flags (paprika chips), skills (mint chips), MCP servers split into "MCP servers (safe, pre-enabled)" and "MCP (needs your consent — NOT auto-enabled) … — enable in Settings → MCP after reviewing".
- "spawn" spawns the head and advances; "skip hire" advances without spawning; when the queue empties the modal closes (`:402-407`, `:421-425`, `:564-568`). Importing never spawns.
- Closing the modal by any route (Cancel, Esc, backdrop click) calls `clearPendingHires()` and discards the rest of the batch without confirmation (`App.tsx:285-288`).
- Invalid files in a batch are reported in the error line ("Skipped N invalid file(s): …"), while valid ones are still queued (`:413-415`).
- "generate one with AI…" reveals a read-only textarea holding a fixed English prompt that tells another AI to output a manifest, with a "copy prompt" button (`navigator.clipboard.writeText`, 1.5 s "copied ✓" state; focusing the textarea selects all as a fallback) (`:87-119`, `:284-293`, `:1179-1203`).

What the tests pin down:
- `test/hire-queue.test.cjs`: arrival order is preserved across batches; spawn or skip advances exactly one item and progress stays stable; draining resets progress; cancelling discards the remainder; empty arrivals do not create state.
- `test/hire-import.test.cjs`: a batch keeps every valid manifest and reports each invalid file separately by file name only (no parent directory leaked); the IPC handler uses `multiSelections` and validates the whole selection; App appends every cold-start and runtime arrival; closing the review clears the batch; the modal shows progress and an explicit skip and its import path never calls `spawnPty`; the token cap is persisted through `setAgentTokenCap` before the queue advances and never by rewriting the whole cap map from a stale config. Several of these are source-text regex assertions against `App.tsx`, `AddAgentModal.tsx` and `CommandCenterPanel.tsx`, so they break on refactors that keep behaviour.
- `test/hire-validator-parity.test.cjs`: the runtime validator and the public gallery validator agree on every field boundary; every published manifest under `docs/hires/manifests` passes both; the published JSON schema lists the same providers, skill ids and MCP ids.

**Keyboard / accessibility.**
- Esc closes the modal. The listener is registered in the capture phase and calls `stopImmediatePropagation` so the fullscreen terminal underneath does not also close (`:295-306`).
- Enter does not submit; there is no `<form>`.
- No `role="dialog"`, no `aria-modal`, no focus trap, no initial focus, and focus is not restored on close.
- The colour swatches have `aria-label` set to the raw token name (`:775`); the project-remove buttons have a hardcoded English `aria-label` and `title` (`:837-838`).
- The section index is a `<nav>` of plain buttons with no `aria-current` (`:700-730`).
- `Row` renders a `<label>` wrapping its children (`:1244-1256`). For Character, Color, Project, Provider and Model that puts many buttons inside one label, so clicking the label text activates the first button in the group and screen readers get a wrong accessible name.

**Hardcoded English in this file:** the batch-import error (`:414-415`), "spawn failed" (`:491`), the card action strings "starting up" / "session not found — fresh start" (`:528`), the project-remove tooltip (`:837-838`), command placeholders (`:1068-1074`), the hire prompt and the briefing templates (intentional).

---

### B.5 Character picker and sprite portrait

`src/renderer/src/components/CharacterPicker.tsx` (152 lines) is shared by Add Agent and Edit Agent. Three groups (`:37-91`):
- "Munder Difflin": the fifteen cast members from `OFFICE_CAST` (`src/renderer/src/scene/office/castRoster.ts:58-72`), tooltip = the character blurb.
- "Your avatars": custom avatars from `config.avatars`, mirrored into the store (`App.tsx:238`, `:262`); hidden when there are none.
- "Presets": 24 generated avatars (`PRESET_COUNT`, `src/shared/avatars.ts:327`), collapsed behind a "Show 24 presets" link unless the current value is a preset (`:31`, `:68-75`).

`onPick(character, displayName?)` passes a suggested name for cast and custom avatars and nothing for presets (`:46`, `:62`, `:87`). Tiles are `<button type="button">` with a `title`; the selected tile is shown only by background and border, with no `aria-pressed` (`:131-141`). `SpritePortrait` draws the pixel sprite at an integer-ish scale (2 in Add, 1.5 in Edit).

---

### B.6 Edit Agent modal

File: `src/renderer/src/components/EditAgentModal.tsx` (328 lines).

**Reached:** the "edit" button in a worker's detail panel header (`AgentDetailPanel.tsx:180`, tooltip "Edit {{name}}: their name and face, which engine they run on, and the briefing that tells them what they are for.") and the fullscreen terminal header (`FullscreenTerminal.tsx:608-610`).

**Layout:** same outer box as Add Agent (940 px, 86vh) titled "EDIT AGENT", but all three sections are visible at once in two columns: Identity and Engine on the left, Briefing on the right (`:109-126`). Footer: "cancel" on the left, "save changes" on the right (`:266-270`).

**Fields:** Name (autofocused, placeholder "Stanley"), Character (picker at scale 1.5), Color; Provider chips, Model chips (an unknown current model is appended as "{{model}} (current)"); Description, Goal (4-row textarea, min-height 200, vertically resizable).

**Not editable here, though set in Add Agent:** project folder, git isolation, resume session, and the command string. There is no archive, remove or restart control in this modal.

**Data:** the modal fetches its own config with `window.cth.getConfig()` on mount (`:46-48`). If the selected agent changes while it is open, the form is re-seeded from the new agent (`:51-59`).

**Save** (`:75-94`): one store call, `updateAgent(agent.id, { name, character, accent, provider, model, command, description, goal })`, then close. `updateAgent` persists the roster because these are durable fields (`store.ts:906-917`). Nothing is sent to the running process:
- Name, character, colour, description and goal change the card immediately.
- Provider and model only take effect at the next restart. A note appears once either differs from the agent's current value: "Engine changes are saved for the next restart. Use Command Center → Floor to restart a live session onto a new provider/model now." (`:73`, `:234-238`).
- Whether a rename also updates the hive registry entry is unverified from this file.

**Validation:** none shown. A blank name silently keeps the old name; a blank description becomes "a fresh harness" (`:76-77`).

**Behaviour to fix in a rebuild:**
- Save always recomputes `command` from `buildSpawnCommand(config, model, provider)` when config has loaded (`:79-81`). Any hand-edited command from Add Agent, any flags appended by a hire manifest, and the whole command of a `custom` agent (for which `buildSpawnCommand` returns `config.defaultCommand`, `config.ts:476`) are replaced on the next restart, even when the user only changed the name or colour.
- Picking a character always overwrites the name (`:144`), unlike Add Agent's "only if the user has not chosen a name" rule, although the shared picker's own comment says it exists so "the two never drift again" (`CharacterPicker.tsx:22-25`).
- No Esc handler. Backdrop click closes and discards edits without asking (`:98`).
- No `role="dialog"`, focus trap, or focus restore. The colour swatches have a `title` but no `aria-label` (`:155`).
- Every string is hardcoded English; the file does not import `useTranslation`.

**Archive / remove / restart (for the journey; controls live outside this slice):** the worker detail panel's kill action confirms with `confirm(t('agentDetail.killConfirm'))`, then `window.cth.killPty`, `disposeTerminal`, and the store action `archiveAgent` (`AgentDetailPanel.tsx:123-129`); the agent row context menu and the fullscreen roster offer archive as well (`agentRow/AgentContextMenu.tsx:95`, `FullscreenTerminal.tsx:1065`).

#### Add vs Edit: duplicated form logic

| Piece | AddAgentModal | EditAgentModal | Difference |
|---|---|---|---|
| `ACCENTS` constant | `:39` | `:20` | identical |
| `inputStyle` | `:1232-1242` | `:278-289` | Edit adds `boxSizing` |
| `Row` label wrapper | `:1244-1256` | `:316-328` | identical |
| Colour swatches | `:760-779` (32 px, `aria-label`) | `:148-167` (28 px, `title`) | diverged |
| Provider chips | `:925-959` (tooltips for three providers, translated) | `:171-198` (label only) | diverged |
| Model chips incl. "unknown model" append | `:961-994` ("(from hire)") | `:200-232` ("(current)") | diverged |
| `pickProvider` model-reset rule | `:248-265` | `:61-69` | Edit skips the command rebuild and the custom/resume handling |
| Character → name rule | `nameAfterPick` (`:756`) | always overwrite (`:144`) | behavioural drift |
| Layout | four sections, one visible | three sections, all visible | different navigation model for the same fields |
| i18n | `addAgent.*` keys | hardcoded English | Edit is untranslated |
| Esc | capture-phase handler | none | |
| Config | prop snapshot from App | own `getConfig()` fetch | |

The two files are the same form written twice; only `CharacterPicker` is shared.

---

### B.7 Overlays on an agent's terminal: CLI missing, sign-in, Codex folder approval

All three are mounted by the terminal view over the xterm grid, mutually exclusive in this order: missing CLI, then held Codex start, then sign-in (`PtyTerminalView.tsx:495-497`). Each sets `pointerEvents: 'auto'`, `cursor: 'default'` and `zIndex: 20` explicitly. The comments record the bug this fixes: xterm's own layers use z-index 2 to 10 in the same stacking context, so an overlay at `z-index: auto` lost hit-testing to the canvas and its buttons were drawn but could not be clicked (`CliMissingCard.tsx:35-45`, `CliLoginModal.tsx:32-40`, `CodexFolderCard.tsx:23-28`).

#### B.7.1 `CliMissingCard`

File: `src/renderer/src/components/CliMissingCard.tsx` (110 lines). State shape: `src/shared/cliMissing.ts:19-40`.

**Shown when** main refuses to spawn because the engine binary is not on PATH. Main spawns nothing and sends the state; previously the installer ran by itself and a failure looked like a crashed agent (`cliMissing.ts:1-11`).

**Content:** title "{{label}} is not installed on this computer." (custom command: "The command {{bin}} was not found on this computer."); one sentence saying what Install will do, chosen by "rung" (`npm`, `node-then-npm`, `native`, `manual`; `CliMissingCard.tsx:67-74`); the exact command in a code box; after a failed attempt, "The install ended with code {{code}}. Its last lines:" and up to eight lines of installer output (`cliMissing.ts:46-50`).

**Buttons:**
- Primary: "Install", or "Try again" after a failure, or "Check again" on the manual rung (`cliMissingAction`, `cliMissing.ts:54-57`); all call `installMissingCli(ptyId)` from the terminal pool. Reads "Working…" while busy.
- "Set up manually" when an install failed or the rung is manual (not for custom commands): `openManualSetup(ptyId)` opens a terminal with the agent's environment and the install command (`CliMissingCard.tsx:76`, `:100-102`).
- "Open the docs" when a docs URL exists (`window.cth.openExternal`).
- A refusal shows "Nothing happened: {{error}}." (`:92`).

`role="status"` on the box. No keyboard shortcuts.

#### B.7.2 `CliLoginModal`

File: `src/renderer/src/components/CliLoginModal.tsx` (147 lines). Prompt shape: `src/shared/cliLogin.ts:22-34`.

**Shown when** main recognises a sign-in prompt in the CLI's output. It closes by itself when the CLI reports the sign-in ended (header comment `:1-18`).

**Variants by `prompt.kind`:**
- `device-code`: title "Sign in to continue"; the one-time code in 26 px mono with "Copy" (`window.cth.copyToClipboard`, toast "Code copied"); the link.
- `browser`: the link only.
- `paste-code`: the link plus an input "Paste the code from the page" and "Continue" (Enter submits; `actOnLogin(ptyId, 'paste', text)` writes it into the pty) (`:120-126`).
- `api-key`: title "This engine needs an API key"; a backend `<select>` (`anthropic`, `openai`, `google`, `openrouter`, `groq`; `cliLogin.ts:340`), a password input and "Save key" → `window.cth.providerKeySet({ backend, key })`; success note "Key saved. Restart the agent to use it." (`:77-85`, `:127-135`).

**Link trust rule:** "Open link" (`actOnLogin(ptyId, 'open-link')`; main opens it, the renderer never does) is offered only when `prompt.trusted`, meaning the provider's own recipe read the link and its host is on that provider's allowlist. Otherwise only "Copy link" is shown with the warning "This link came from the terminal, not from the app. Open it only if you know it." (`:109-117`). The URL is clamped to two lines with the full text in `title` (`:46-51`).

**Always present:** "Use the terminal instead" (`actOnLogin(ptyId, 'dismiss')`). After an in-app install the explanatory text changes to tell the user to press the panel's "Setup complete, start agent" button (`afterSetup`, `:57-59`, `:89-90`).

`role="dialog"` with `aria-label` = title (`:95`); no focus trap, no Esc handler, no initial focus.

#### B.7.3 `CodexFolderCard` and Settings' "Codex folders you allowed"

Files: `src/renderer/src/components/CodexFolderCard.tsx` (198 lines), `CodexFoldersSection.tsx` (109 lines), shapes in `src/shared/codexFolders.ts`.

**Why it exists:** a project folder can carry its own `.codex` settings (config that starts MCP servers, hooks, command rules, agent files). Main holds a Codex agent's start until the user allows that folder, and lists the file names it found without reading them.

**Card content** (`CodexFolderCard.tsx:159-190`): a "not started" tag; title "{{agent}} has not started. This folder has its own Codex settings."; body "If {{agent}} starts here, Codex also loads these files from the repository, unreviewed. They can start MCP servers, run hooks and set command rules:"; one box per `.codex` folder with rows for `config.toml` ("settings, which can start MCP servers"), `hooks.json`, and grouped rows for `rules/`, `agents/`, `hooks/`, plus "and N more files"; then "Allow it only if you trust this repository. You can withdraw it in Settings, Agents & Models."

**Buttons:** "allow this folder and start" (or "allow these folders and start") → `window.cth.codexAllowFolder(ptyId)`; "not now" hides the card and leaves the agent stopped (reopening the terminal asks again) (`:144-157`, `:186-189`).

**Two placements:** over the terminal (default), or inline in the Add Agent dialog in place of the error line, because a start held at hire time has no terminal yet. In the dialog, Allow returns the spawn answer and the dialog then adds the agent from the values captured when spawn was pressed, not from whatever the form shows by then (`AddAgentModal.tsx:138-158`, `:1130-1141`). The card scrolls its buttons into view (`CodexFolderCard.tsx:141`).

**Data:** `window.cth.codexHeldFolders(ptyId)` once, then pushes via `window.cth.onCodexHeld(ptyId, cb)` (`:41-51`). `useCodexCard` keeps the last shown hold on screen between pressing Allow and the start answering, because main clears the hold first (`:53-67`).

**Settings section** (Settings, Agents & Models; `SettingsModal.tsx:882`): "Waiting for your OK" lists folders where a start with no screen to ask on (a temp, a voice hire) was held, with an "allow" button → `window.cth.codexAllowWaitingFolder(folder)`; "Codex folders you allowed" lists approved folders with "withdraw" → `window.cth.codexWithdrawFolder(folder)`. Empty state: "None. A Codex agent whose folder has its own Codex settings waits for your OK before it starts." Main sends no change event for the waiting list, so it is polled every 5 s (`CodexFoldersSection.tsx:18`, `:38-45`). Paths are rendered `dir="ltr"` and never translated.

---

### B.8 Per-agent MCP grants (`AgentMcpGrants`)

File: `src/renderer/src/components/AgentMcpGrants.tsx` (118 lines). **Reached:** Settings, the MCP section, under the floor-wide defaults (`SettingsModal.tsx:1140`).

An agent `<select>` (defaults to the first agent on the floor, `:38`) and one row per `MCP_CATALOG` entry with a three-way `<select>`: "Follow floor (on|off)", "on", "off" (`:97-108`). Each change saves at once with `window.cth.updateConfig({ agentMcp: next })` and shows "Saved. The agent gets it the next time it starts." for 2 s (`:48-58`). Empty state: "No agents on the floor yet." Both selects have `aria-label`s. Gap: if the store has no agents when the component mounts, `agentId` stays `''` after agents appear, while the `<select>` visually shows the first option (`:38`, `:72-78`). This is the only UI for per-agent MCP; it is not reachable from the agent's own panel or from Add/Edit Agent.

---

### B.9 Quitting with agents running (`QuitWarningModal`)

File: `src/renderer/src/components/QuitWarningModal.tsx` (99 lines).

**Reached:** main intercepts the window close while PTYs are alive and sends the count; App subscribes with `window.cth.onCloseRequested` (`App.tsx:274`, `:613-622`).

**Content:** title "QUITTING NOW?"; a bell icon; headline "1 AGENT STILL RUNNING" or "{{count}} AGENTS STILL RUNNING"; body "Kill all & quit ends every running agent session at once. Anything an agent was holding in memory and had not yet saved is lost."; a boxed note "Everything already saved stays: tasks, memory, files, and the conversation records on disk. The app then closes."

**Buttons:** "keep them running" (secondary) → `window.cth.cancelClose()` and close the modal; "kill all & quit" (destructive) → `window.cth.confirmClose()`, label "killing..." while it runs (`:23-27`, `:86-93`). Clicking the backdrop is the same as "keep them running" (`:31`). There are only these two choices; an earlier "closing time" flow was removed (comment `:13-18`).

**Bug-workaround:** z-index is 1000 because at 300 the dialog opened behind the release-notes modal (500), so quit appeared to do nothing while a hidden dialog held the app open (`:36-42`).

**Gaps:** no Esc handler, no default focus on the safe button, no dialog role. Singular and plural are chosen by an `=== 1` test in code rather than i18n plural forms (`:68`), which is wrong for languages with more than two plural categories (Arabic is an offered language).

---

### B.10 Small shared pieces

- `ProviderLogo` (`src/renderer/src/components/ProviderLogo.tsx`, 88 lines) renders a per-provider mark at a given size; used in onboarding rows and the provider chips. `EngineMark` (36 lines) is the compact variant used on cards.
- `SpritePortrait` (101 lines) draws a character sprite head-and-shoulders at a scale factor.

---

### Slice problems

1. **The agent form exists twice.** `AddAgentModal.tsx` (1256 lines) and `EditAgentModal.tsx` (328 lines) duplicate constants, styles, provider chips, model chips and the colour picker, and have already drifted in behaviour: character-to-name rule (`AddAgentModal.tsx:756` vs `EditAgentModal.tsx:144`), Esc handling, i18n, tooltips, section layout. A rebuild should have one agent form with a create mode and an edit mode.
2. **Edit silently rewrites the spawn command.** `EditAgentModal.tsx:79-81` regenerates `command` from provider and model on every save, discarding hand-edited flags, hire-manifest flags and custom commands. The command should be either a derived value everywhere or an editable field everywhere, not both.
3. **The Command field is the real source of truth but is one of three fields that can disagree.** Provider and model chips rewrite it; hand edits survive only until the next chip click; the stored `provider`/`model` can then differ from what the command runs (`AddAgentModal.tsx:238-265`, `:460`).
4. **No per-agent autonomy control**, although onboarding copy promises one ("Override per agent in the Add Agent dialog"). Auto mode is global and expressed only as flags appended to the command string (`config.ts:486-488`, `AddAgentModal.tsx:1063`).
5. **Capabilities are scattered.** Skills and MCP grants cannot be set when hiring; MCP grants live in Settings behind an agent dropdown (`AgentMcpGrants.tsx`); a hire's skills and consent-required MCP servers are displayed but not acted on (`AddAgentModal.tsx:632-692`).
6. **Required fields are hidden behind sections.** The default folder can be empty on a fresh install and lives in section 2; the user finds out only on pressing spawn (`AddAgentModal.tsx:431-435`). The folder is not checked for existence before spawn.
7. **Closing the hire review discards the queue without confirmation**, including by backdrop click or Esc (`App.tsx:285-288`, `AddAgentModal.tsx:573`).
8. **A missing resume session fails silently** (console warning and a transient card action only, `AddAgentModal.tsx:502-504`). The resume field is labelled as a Claude session id but is shown for every provider.
9. **Untranslated screens and strings.** `HivePicker.tsx` and `EditAgentModal.tsx` contain no `t()` calls; `engineAvailability.ts:61-78` and several strings in `OnboardingWizard.tsx` (`:566`, `:570`, `:804`) and `AddAgentModal.tsx` (`:414-415`, `:491`, `:528`, `:837-838`) are hardcoded English. `engineAvailability.ts:75-77` hardcodes "Michael".
10. **Stale or contradictory copy:** "STEP n OF 4" vs six dots; unreachable `done` step (`OnboardingWizard.tsx:32`, `:279`); "Opus 4.8 (1M)" recommended in copy vs `claude-opus-5-5` in code; "ELEVEN ENGINES" vs twelve presets; an internal QA caveat in user copy (`addAgent.byokNote`); `HivePicker` says "harness config" while onboarding says "harness home", the New Floor picker says "hive"/"floor", and the code says `harnessHome`. Four names for one concept.
11. **Two buttons, one action.** "open existing config…" and "create new config…" in `HivePicker.tsx:169-178`, and the two browse buttons in `NewFloorPicker.tsx:160-169`, call the same folder dialog.
12. **Hive switching relaunches the whole process** (`HivePicker.tsx:46`), coordinated through a one-shot `localStorage` flag shared by three files (`HivePicker.tsx:17`, `App.tsx:183`, `crashReload.ts:17`).
13. **Onboarding toggles save at different times.** Three apply immediately through their own IPC, two are saved on Finish, and the immediate ones never read their current state first (`OnboardingWizard.tsx:146-168`). Telemetry defaults to on.
14. **No modal infrastructure.** Each modal hand-rolls its backdrop, z-index and Esc handling; none in this slice has `role="dialog"` + `aria-modal`, a focus trap, initial focus or focus restore, except `CliLoginModal`'s bare `role="dialog"`. Esc works in Add Agent and New Floor only. Z-indexes are magic numbers tuned after collisions (`QuitWarningModal.tsx:36-42`).
15. **Label misuse.** `Row` wraps groups of buttons in a `<label>` in both agent modals (`AddAgentModal.tsx:1244-1256`, `EditAgentModal.tsx:316-328`). Selected states (persona cards, section index, character tiles, chips, swatches) are conveyed by colour only, with no `aria-pressed`/`aria-current`.
16. **Polling and silent failure.** `CodexFoldersSection` polls every 5 s for lack of an event (`:18`); `SetupPanel` renders a failed probe as an empty list (`:133`); `NewFloorPicker` swallows probe failures and treats unknown rows as pickable (`:42`, `:83-86`).
17. **Tests assert on source text.** Parts of `test/hire-import.test.cjs` regex-match component source (`:60-108`), which pins implementation details rather than behaviour and will fail on a rewrite regardless of correctness.
18. **Inline styles throughout.** Every component in this slice styles with inline `style` objects and repeats the same chip, input and section-label definitions per file (for example `inputStyle` is defined separately in `OnboardingWizard.tsx:935`, `AddAgentModal.tsx:1232`, `EditAgentModal.tsx:278`, `AgentMcpGrants.tsx:22`).


---

## 5. Reference: Command Center, agent detail, composer, agent strip, focus mode, notices

### A.0 Where these pieces sit

The main shell (`src/renderer/src/App.tsx:413-649`) is a column: a 36 px title bar, a row with the office floor on the left, a draggable splitter and a right-hand panel, then the agent strip along the bottom. Everything in this section lives in the right-hand panel, the bottom strip, the focus-mode overlay, or the app-level notice layers.

| Region | Component | Shown when |
|---|---|---|
| Right panel | `CommandCenterPanel` | the selected agent is the orchestrator (`agent.isGod`) (`App.tsx:552-554`) |
| Right panel | `AgentDetailPanel` | any other agent is selected (`App.tsx:554`) |
| Right panel | "WAKING THE FLOOR" / "NO AGENT SELECTED" placeholders | nothing selected (`App.tsx:555-590`, hardcoded English) |
| Between floor and panel | `SidebarSplitter` | always (`App.tsx:542-546`) |
| Bottom | `AgentStrip` | always (`App.tsx:594`) |
| Full window, z 250 | `FullscreenTerminal` ("focus mode") | `fullscreenAgentId` is set (`App.tsx:624`) |
| Bottom-right corner, z 900 | `AppOverlaySlot` with `ToastHost`, `CompletionToast`, `DegradedToast`, `UpdateToast` | each self-gates (`App.tsx:637-644`) |
| Separate React root `#cth-recovery` | `RecoveryNotice`, `IntegrityBanner` | over every screen including onboarding and the hive picker (`src/renderer/src/main.tsx:64-69`) |

Screenshots: `docs/screenshots/classic/command-center.png` (Command Center on the tasks tab, strip below), `docs/screenshots/classic/focus-mode.png` (focus mode on a worker), `docs/screenshots/classic/agents.png`, `docs/screenshots/classic/terminal.png`.

---

### A.1 Command Center (`CommandCenterPanel.tsx`, 1,454 lines)

**Reached by:** selecting the orchestrator's card in the strip, or entering focus mode on the orchestrator, where the same component is mounted with `fullscreen` (`FullscreenTerminal.tsx:597-605`). Other surfaces can ask it to switch tab through the store's `ccTabRequest` (`CommandCenterPanel.tsx:93-102`) and pre-fill the dispatch box through `dispatchSeedRequest` (`:106-111`); callers of the seed are `TaskDetailOverlay.tsx:65` and `SetupPanel.tsx:148`.

**Header** (`:148-217`): 32 px portrait on the agent's accent tile; title `commandCenter.title` = "COMMAND CENTER"; status badge; subtitle "{{name}} runs the floor". Two buttons on the right:

| Button | Label | Action |
|---|---|---|
| Floor delivery switch | "auto" (play icon) / "paused" (pause icon, primary variant) | `toggleFloorDelivery` (`:132-139`): flips local state optimistically, then `applyFloorDelivery` calls `window.cth.controlAutoDelivery(id, next)` for every agent in the store and, if any agent did not confirm, re-reads `window.cth.controlSnapshot(godId)` and shows that (`floorDelivery.ts:28-43`, bug #530). Initial state from `window.cth.controlSnapshot(agent.id)` (`:125-131`). |
| IDE | "IDE" | `setIdeOpen(true, selectedId)` (`:203-206`) |

Both carry a CSS hover tip (`data-tip`) and an `aria-label` placed on an inner `<span>`, not on the `<button>` (`:186-198`, `:207-214`).

**Tab bar** (`:240-280`). Plain `<button>`s, no `role="tablist"`/`role="tab"`, no arrow-key handling. Docked, the bar wraps to extra rows; in focus mode it is one row that scrolls horizontally with the scrollbar hidden (`:248-249`). The selected tab is filled with the agent accent and uses `--cth-on-accent` text, a fix for pale-on-pale in dark mode (`:266-270`). Tab state is component-local `useState('terminal')` (`:76`), so it resets to terminal whenever the panel remounts (selecting another agent and coming back, or entering/leaving focus mode).

| # | Key | Label (en) | Icon | Body component | Notes |
|---|---|---|---|---|---|
| 1 | `terminal` | "terminal" | terminal | `PtyTerminalView` + `MessageQueueComposer` | see below |
| 2 | `floor` | "monitor" | mcp | `FloorTab` (in file) | key and label disagree |
| 3 | `tasks` | "tasks" | check | `TasksKanban` | |
| 4 | `human` | "ask me" | bell | `AskMeTab` | |
| 5 | `triggers` | "triggers" | clock | `TriggersTab` | |
| 6 | `trigger-history` | "history" | ledger | `TriggerHistoryTab` | shown only when the store selector `triggerHistoryVisible` is true (an org key or a webhook exists); if it becomes hidden while open, the tab falls back to terminal (`:83-88`) |
| 7 | `memory` | "memory" | sparkle | `MemoryTab` (in file) | |
| 8 | `graph` | "graph" | web | `MemoryGraphPanel` | `onJumpToMemory` sets the memory tab's agent and switches to it (`:321-326`) |
| 9 | `activity` | "activity" | bell | `ActivityTab` (in file) | same icon as "ask me" |
| 10 | `skills` | "skills" | sparkle | `SkillsTab agentCwd` | same icon as "memory" |
| 11 | `workers` | "temps" | gear | `WorkersTab` | key and label disagree |

Source: `TABS` at `:56-68`, labels from `en.json` `commandCenter.tabs`. **No tab draws a badge or count.** The Ask Me tab has no unread indicator in the tab bar in this component; any count has to come from elsewhere (the shared `src/shared/askMeBadge.ts` exists; where it is drawn is outside this slice, unverified).

**Terminal tab** (`:284-312`): three states.
- Agent has a pty and is not in focus mode: the embedded terminal with the composer under it. `onUserPrompt` records `lastPrompt`, zeroes the context gauge on a typed `/clear`, and calls `window.cth.historyAdd({ agentId, cwd, text })` (`:295-301`). The terminal's own fullscreen toggle calls `setFullscreen` (`:302`).
- Docked panel while the overlay holds this agent: "Terminal is open in fullscreen. Press Esc to bring it back." (`:285-286`). Two live xterms on one pty fight over cols/rows, so only one is mounted (`:70-73`).
- No pty: "{{name}} has no live terminal." (`:310`).

**Monitor tab (`FloorTab`, `:337-1087`)**. Loads `window.cth.getConfig()` once on mount for repos, per-agent token caps, orchestrator engine/model and default model (`:377-386`); it does not subscribe to config changes. Sections, top to bottom:

1. "DISPATCH — VIA {{GODNAME}}" (`:668-694`). A "SUGGESTED OWNER" select ("{{godName}} decides" plus every non-orchestrator agent), a 2-row textarea ("Describe the task… ({{godName}} decomposes, writes the card, and assigns)") and a "dispatch" button, disabled while empty. `dispatch()` always sends to the orchestrator: `window.cth.hiveSend({ to: 'god', act: 'request', subject: 'Task from the human', body }, 'human')`; a chosen owner is only appended as a sentence ("(The human suggests {{name}} ({{id}}) for this — your call as orchestrator.)") (`:586-604`). Result text "sent to {{godName}}" or "failed: {{error}}" shows for 4 s. There is no Enter-to-send on this box.
2. "AGENTS" (`:696-1014`). One card per agent: portrait, name button (click = `select(id)`), status badge (shows `looping` when the budget breaker is armed, with a "⚠" whose `title` is the breaker reason), "{{count}} tool calls", and for workers a token-limit editor. Then the cwd, a block-character sparkline with "N/m" (only when the agent is burning tokens), the last tool chip, total tokens, an optional cap meter (work tokens against the agent's cap, coral at 90 %, lemon at 60 %), and a context-window row ("ctx", tokens, 96 px bar, percent; "no status tick yet" before the first status line) (`:729-827`). Telemetry comes from `useFleetTelemetry()` (`:348`).
   - Workers get a cross-provider model `<select>` grouped by provider; picking a value restarts the agent at once with no confirmation (`:834-879`). Same provider resumes the conversation when it can; a different provider starts fresh. Next to it: "{{provider}} model (restarts agent)".
   - "restart & continue" (shown only for engines that can resume) and, below, an editable command line (`CommandField`) with a "restart" button and the hint "The exact line this agent runs. Edit it and press restart to start on it." (`:885-931`). `planAgentRestart` rejects a line for another engine and shows the conflict under the field.
   - The orchestrator's card instead has "engine:" provider select (engines that cannot run the orchestrator are listed disabled), a model select, "apply", and "restart & continue" (`:937-995`). Changing engine asks `window.confirm("This restarts {{name}}; a conversation on a different engine can't be resumed.")`, then `window.cth.updateConfig({ godProvider, godModel })` and a non-resuming restart (`:971-978`).
   - All restarts go through `restartWithModel` (`:401-579`): `getConfig`, optional `hiveRegistry()` + `resolveSessionCwd()` to check a session can resume, `killPty(ptyId, 'restart')`, `spawnPty({...})`, then store patches. Errors are shown in coral under the card (`:932-936`). Workarounds documented in the code: a `no pty:` answer from kill is treated as success because a dead session is the usual reason to press the button (`:465-473`); the old xterm is disposed only after the spawn is accepted, otherwise a failed resume left a blank terminal stuck on "recreating terminal…" (`:474-481`, `:527-544`); a model change must not pass `requireResume`, or a Codex agent whose rollout moved ended up with no process (`:511-520`).
   - Token-limit editor (`TokenLimitEditor`, `:1273-1327`): a "set limit" / "limit {{value}}" chip that becomes a number input (step 100000); Enter or blur saves, Escape cancels, empty clears. Saves with `window.cth.setAgentTokenCap(id, tokens)`, optimistic, re-reading config on failure (`:649-664`).
   - Summary band: "Σ N tok", "inputs N (cache P%)", "N tok/min", and the note "live from each agent's OpenTelemetry · token limits per period are set on the orchestrator's Budget and breaker tab" (`:1000-1013`).
3. "ARCHIVED ({{count}})" (`ArchivedSection`, `:1091-1155`), rendered only when the store has archived agents. A "show closed agents" / "hide closed agents" disclosure; each row has "reopen" (`useReopenAgent().reopen`, not offered for the orchestrator) and an "x" that calls `removeArchivedAgent(id)` with tooltip "forget for good: removes this agent from the list" and no confirmation.
4. "DIRECTORIES" (`:1019-1031`): registered repos, each with a terminal icon button calling `window.cth.openTerminalAt(repo)`; tooltip text is "Open in Terminal.app" on every platform. Empty state "No registered repos."
5. "ISSUES" (`:1033-1084`): a repo select and "Fetch issues" (`window.cth.githubIssues(repo)`, first 10 kept). Each issue has "Assign", which writes a template into the dispatch box at the top of the tab (it does not send) (`:627-631`). States: "fetching…", an error box, "No issues fetched yet."

**Memory tab (`MemoryTab`, `:1159-1251`)**: "TEXT SEARCH (board, tasks, memory)" (`window.cth.textSearch`, 10 results, "Nothing matched."), "SEMANTIC SEARCH (MemPalace)" (`window.cth.searchMemory`, raw output in a `<pre>`), and "MEMORY FILE" (agent select + `window.cth.hiveMemory(who)`, "No memory recorded yet."). Enter runs a search; IME composition Enter is ignored (`isComposingKey`, `:1206`, `:1232`). The busy state is a bare "…" on the button.

**Activity tab (`ActivityTab`, `:1340-1384`)**: polls `window.cth.hiveLog(60)` and `window.cth.hiveBoard()` every 3 s. Log lines are formatted for five known kinds (spawn, message, drain, escalate, approval); every other kind is printed as raw `JSON.stringify` (`:1356-1365`). Rows are keyed by array index. Empty states "Nothing yet." and "The board is empty."

---

### A.2 Agent detail panel (`AgentDetailPanel.tsx`, 327 lines)

**Reached by:** selecting a non-orchestrator agent.

**Header strip** (`:144-227`): portrait, the name as an inline editor (`AgentNameEditor`, uppercase), status badge, project name. Buttons:

| Button | Label | Action |
|---|---|---|
| edit | pencil icon + " edit" | opens `EditAgentModal` (`:180`, `:302-304`). Tooltip and `aria-label="Edit this agent"` are hardcoded English (`:183-184`). |
| IDE | "IDE" | `setIdeOpen(true, agent.id)` (`:192`) |
| terminal | "open" | `window.cth.openTerminalAt(agent.cwd)`; the label cycles "..." / "ok" / "err"; an error line appears below the header for 4 s (`:103-121`, `:229-236`) |
| close | "x" icon only, destructive | `confirm("Close {{name}}? The PTY process will terminate and the agent is archived (kept in history, off the floor). A work folder with uncommitted changes is kept.")`, then `window.cth.killPty(ptyId)`, `disposeTerminal`, `archiveAgent(id)` (`:123-129`). The button has no accessible name and no tooltip (`:222-226`). |

A `ResizeObserver` on the strip drops the button labels below 440 px so the name keeps room; the default 420 px sidebar is therefore in icon-only mode by design (`:36-80`).

**Control strip** (only when the agent has a pty): see A.3.

**Tabs** (`SidebarTabs.tsx:8-15`), labels uppercased from `sidebar.*`:

| Key | Label | Body |
|---|---|---|
| `terminal` | "TERMINAL" | embedded terminal + composer; or "IN FOCUS MODE — This terminal is open in focus mode. Press Esc or exit focus mode to bring it back here."; or "NO PTY — This agent has no live terminal. Spawn an agent through "add agent" to use the terminal tab." (`AgentDetailPanel.tsx:246-280`) |
| `history` | "HISTORY" | `HistoryView`, wrapped in an `ErrorBoundary` with "Try again" (`:283-287`) |
| `git` | "GIT" | `GitTab cwd={agent.cwd}` |
| `messages` | "MESSAGES" | `ThreadsPanel` |
| `traces` | "TRACES" | `ToolWaterfall` |

The chosen tab is global, not per agent, and persisted in `localStorage['cth.sidebarTab']` (`store/store.ts:468`, `:815-821`, `:1419-1422`). The old files tab was removed in favour of the IDE button (`SidebarTabs.tsx:6-7`). Like the Command Center tabs, these are plain buttons with no tab roles.

**Traces tab (`ToolWaterfall.tsx`)**: a header band with cumulative cost in USD, "fresh Nt", "cache Nt (P%)", model and total, or "no live telemetry yet — spawn / respawn this agent to instrument it" (`:29-43`). Below, the last 60 tool spans as horizontal bars, width proportional to duration, mint for success and coral for failure, with a "✓"/"✗" (`:18`, `:53-79`). Empty: "No tool calls captured yet. Each tool the agent runs appears here with its real duration." Data: `useAgentSpans(agentId)`, `useFleetTelemetry()`. Bar detail is only in `title` tooltips.

---

### A.3 Agent control strip, 1:1 hold, steering (`AgentControlStrip.tsx`, `AgentHoldButton.tsx`)

Shown under the header in the detail panel (`AgentDetailPanel.tsx:239`) and in focus mode for workers (`FullscreenTerminal.tsx:615`). Never shown for the orchestrator.

| Control | Label | Call |
|---|---|---|
| Tools toggle | "block tools" / "allow tools" | `window.cth.controlPause(agentId, true)` / `window.cth.controlResume(agentId)` (`AgentControlStrip.tsx:55-59`) |
| Halt | "stop after this step" (destructive) | `window.cth.controlHalt(agentId)` (`:60-64`). No confirmation and no undo in this strip; the tooltip says the session survives and "Restart and Continue can pick it back up". |
| 1:1 | "1:1" / "in 1:1" / "1:1 failed" | `window.cth.hiveSetAgentHold(agentId, !on)`, mirrored into the store only after main confirms (`AgentHoldButton.tsx:54-73`). On mount it re-reads `window.cth.hiveRegistry()` because the store copy can be stale after a restart (`:34-44`). |
| Steer | text input + "steer" | `window.cth.controlSteer(agentId, text)`; Enter sends (`AgentControlStrip.tsx:65-72`, `:122`) |

Status words in the row: "queued messages held (whole floor)", "stopping after this step…", "{{count}} notes waiting" (`:111-115`). Each action flashes a line for 1.8 s ("tools blocked from the next call on", "will stop after the current step", "note queued, arrives on its next turn") (`:49-53`).

The snapshot is read once per agent on mount (`:43-47`) and after each action; it is not polled, so a pause set from the right-click menu or by another surface is not reflected here until remount. The 1:1 button's tooltip, aria-label and labels are hardcoded English (`AgentHoldButton.tsx:77-83`). Workaround recorded in code: the bridge call is wrapped in `Promise.resolve().then(...)` because a stale preload made it throw synchronously and left the button disabled forever (`:56-64`).

---

### A.4 Message composer and queue (`MessageQueueComposer.tsx`, 601 lines)

Mounted under every embedded terminal: Command Center terminal tab, agent detail terminal tab, and focus mode (`CommandCenterPanel.tsx:307`, `AgentDetailPanel.tsx:272`, `FullscreenTerminal.tsx:635`). This is the main way to give the orchestrator work.

**Layout, top to bottom** (`:191-416`):
1. Optional "DROP TO ATTACH" line while a file is dragged over (lilac inset ring on the whole composer).
2. Optional wake-unconfirmed line: "not confirmed: mail was typed to {{name}} with no sign it was taken. It is not typed again by itself" with a "Type again" link calling `window.cth.hiveWakeRetry(agent.id)`; polled every 5 s from `window.cth.hiveWakeUnconfirmed` (`:219-235`, `:437-450`).
3. Header: "QUEUE", a count chip, a status hint, an optional "close picker" / "recover prompt" link, and "clear all" when more than one message is queued (`clearQueue`, no confirmation) (`:237-299`).
4. The queued messages, numbered, in a list capped at 280 px (`:302-320`).
5. Attachment chips (name, full path in `title`, remove "x") (`:323-357`).
6. A 5-row textarea, vertically resizable, whose font size follows the terminal zoom (`:362-393`).
7. Buttons, right-aligned: "+ files" (macOS, one picker for files and folders) or "+ files" and "+ folder" (Windows/Linux, because Electron's picker cannot mix them, `src/shared/attachDialog.ts`), then "send →" (`:397-413`).

**Send semantics.** Enter sends, Shift+Enter makes a new line, IME composition Enter is ignored (`:148-154`). "Send" never writes to the pty directly: `queueIt` calls the store's `enqueueMessage(agent.id, body, { person: true })`, then `window.cth.trackMessageSent('composer')`, and clears the draft and attachments (`:127-146`). Delivery is done elsewhere (the flush loop in `useHive`) one message at a time when the agent is idle. Attachments travel as text appended to the message:

```
<text>

Attached files:
- /abs/path (name)
```

(`:131-135`). The draft text is kept in the store per agent (`drafts[agent.id]`, in memory only, `store/store.ts:1116-1117`) so switching agents does not lose it; attachments are component state and are dropped on switch (`:65-84`).

**Attaching.** Button: `window.cth.attachFiles(want)`. Drag and drop: `window.cth.pathForFile(file)` per dropped file (`:105-114`). Paste: a pasted image is saved with `window.cth.saveClipboardImage()`; pasted files resolve to paths; plain text pastes normally (`pasteAttachments.ts:13-28`). Duplicates by path are ignored (`MessageQueueComposer.tsx:87-92`).

**Status hint**, in priority order (`:175-189`):

| Condition | Text |
|---|---|
| user has unsent text on the agent's terminal prompt | "held — {{name}}'s terminal has unsent text on its prompt" + "recover prompt" (moves that text into the composer via `clearTerminalDraft`) |
| a slash-command picker is open in the terminal | "held — a slash-command picker is open in {{name}}'s terminal" + "close picker" (`dismissTerminalPicker`) |
| pty exited | "held — {{name}}'s terminal has exited" |
| the terminal shows a permission or question prompt | "held: {{name}} is asking for a permission or an answer in its terminal. Answer it there; nothing is typed into it" |
| agent busy | "{{name}} is busy — {{count}} queued" |
| floor delivery paused and the head message is not manually released | "held — delivery paused floor-wide" |
| otherwise | "sending to {{name}} one-by-one…" |

These are found by polling: terminal block and on-screen prompt every 1 s, floor pause via `window.cth.controlSnapshot` every 2 s, only while something is queued (`:422-483`). The "close picker"/"recover prompt" tooltips are hardcoded English (`:277-279`).

**Queued row** (`QueuedMessageRow`, `:490-601`): text clamped to two lines with "see more"/"see less" when it clips; "send now" when floor delivery is paused (`releaseQueuedMessage`, which moves it to the front and marks it manual); "sending when free…" after that; an "x" to withdraw (`withdrawQueuedMessage`).

**Stuck message** (`StuckQueueNotice.tsx`): when main typed a message and could not confirm the CLI took it, the row shows a chip, "Stuck in the input box", "May already be sent" (agent restarted first) or "Not confirmed" (the Enter may have answered something on screen), with "Press Return" (only for the first case; `setQueuedMessageStuck(..., { ...stuck, pressNow: true })`) and "Type again" (`setQueuedMessageStuck(..., null)`) (`:24-55`). The queue does not advance past a stuck row.

**Focus request.** `requestComposerFocus(id)` dispatches the window event `cth:focus-composer`; the matching composer focuses its textarea (`:14-17`, `:50-57`). Used by the right-click menu's "Message".

Dictation strings (`queueComposer.voice`, `ff*`) exist in `en.json` but nothing in this component renders them; whether another surface does is unverified.

---

### A.5 Agent strip and cards (`AgentStrip.tsx`, `AgentCard.tsx`, `agentRow/*`, `AgentNameEditor.tsx`)

**Strip** (`AgentStrip.tsx:98-241`): a horizontally scrolling row, 124 px tall, of one 236 x 92 card per agent in roster order, then an "add agent" button (`setAddAgentOpen(true)`), then, pinned right, a restore control when last session's agents are restorable.

**Card contents** (`AgentCard.tsx:158-246`):
- Portrait tile.
- Line 1: name (uppercase), "BOSS" tag for the orchestrator, "1:1" chip when on hold, status badge. The badge shows "your draft" when the user has unsent text on that agent's terminal prompt, overriding the agent's status (`:94`, `:200`).
- Line 2: engine mark, model word (or "CLI default"), context percent (coral from 88 %, lemon from 75 %).
- Line 3: ticket id of the task the agent is on (click opens the task detail), then the live action text, then its age ("now", "12s", "9m", "1h", "2d", updated on one shared 30 s timer, `agentRow/Ago.tsx:12-26`, `src/shared/ago.ts`). An agent whose process ended shows "CRASHED/STOPPED/FINISHED · exit N" in coral instead (`:120-122`).
- Orchestrator only: the voice toggle and cost HUD on their own row (`:232-240`).
- Bottom edge: eight-segment context gauge (`agentRow/ContextGauge.tsx`).

Status badge words (`PixelBadge.tsx:38-52`, `en.json` `badge.*`): idle, working (used for both `thinking` and `working`), waiting, needs you, done, gone, compacting, looping, your draft. The `sleeping` entry is the literal string `'Sleeping'`, not an i18n key (`PixelBadge.tsx:39`), so it is never translated.

**Interactions on a card:**

| Gesture | Result | Reference |
|---|---|---|
| Click, or Enter/Space when the card itself has focus | `select(id)`; the right panel switches | `AgentCard.tsx:126-138`, `AgentStrip.tsx:340` |
| Double-click the name | inline rename; Enter or blur commits through `renameAgent` → `window.cth.hiveRenameAgent`, Escape cancels, empty shows "Name is required" only as the input's `title` | `AgentNameEditor.tsx:52-75`, `:84`, `:119`; `store/store.ts:941-962` |
| Drag one card onto another | `reorderAgents(from, to)`, persisted; an inset line marks the drop target | `AgentStrip.tsx:71-80`, `:297-324`; `store/store.ts:1089-1101` |
| Right-click | context menu (below) | `AgentStrip.tsx:87-92` |
| Click the ticket id | `openTaskDetail(firstDoingTaskId)` | `AgentStrip.tsx:343-345` |

**Context menu** (`agentRow/AgentContextMenu.tsx:102-129`), shared by the strip and the focus-mode roster. Items: "Open", "Message" (select, then focus the composer), "Pause tools"/"Resume tools" (`controlPause`/`controlResume`; reads `controlSnapshot` when it opens, shows "Pause tools" until that answers), "Hold 1:1"/"Release 1:1" (`hiveSetAgentHold`), "Rename", "Add note"/"Edit note" (workers only), "Archive" (workers only, coral). Archive on a live agent asks the same `window.confirm` as the detail panel's close button, then `killPty`, `disposeTerminal`, `archiveAgent` (`:89-96`). Closes on outside mousedown or Escape (`:65-71`). It has `role="menu"`/`role="menuitem"` but no arrow-key navigation, no initial focus and no focus return, and it can only be opened with the mouse. A failed hold is silent (`:82-85`).

**Private note.** A per-agent free-text note stored on the agent record (`setAgentNote`, persisted with the roster, `store/store.ts:963-968`). In the strip the only way to open its editor is the context menu's "Add note"/"Edit note": `AgentCard` declares an `onEditNote` prop (`AgentCard.tsx:56`) but never reads it (destructuring at `:86-91`), and the card no longer draws the note (`:51-54`). The editor is a fixed popover above the card with header "PRIVATE NOTE · {{NAME}}", a 3-row textarea ("one line per bullet…"), and the hint "one line = one bullet · esc to close"; it saves on every keystroke and closes on Escape, the "✕", or a click on the transparent backdrop (`AgentStrip.tsx:362-431`). In the strip a note is therefore invisible once written; it is only displayed in the focus-mode roster.

**Restore team** (`AgentStrip.tsx:152-239`): a primary button "restore team (N) ▴" opens an upward menu headed "previous session" listing each restorable agent with a "✕" (`removeRestorableAgent`, permanent, no confirmation) and "restore all (N)" (`useRestoreTeam().restoreTeam`). While restoring (manual or automatic at boot) the button is disabled and reads "restoring your team…". No success or failure message is shown afterwards by design (`:147-151`).

**Empty states:** with no agents the floor area shows the "CLOCKING IN" dialog while the orchestrator boots (`MichaelBooting.tsx`, text hardcoded: "{godName} is settling into the corner office and getting the floor ready. Hang tight…") or an "EMPTY FLOOR" dialog with an "add agent" button (`App.tsx:517-539`, hardcoded English).

**Performance design worth keeping:** the strip subscribes to agent ids only and each `StripEntry` reads its own agent, so terminal output for one agent re-renders one card (`AgentStrip.tsx:26-30`, `:271-277`).

---

### A.6 Focus mode (`FullscreenTerminal.tsx`, chrome only)

A fixed full-window overlay at z-index 250 with its own 36 px title bar reading "MUNDER DIFFLIN · FOCUS MODE" (hardcoded, `:359`). See `docs/screenshots/classic/focus-mode.png`.

**Enter:** the title-bar button (aria-label "Toggle focus mode"), which targets the selected agent if it has a pty, else the orchestrator, else any live agent (`App.tsx:122-129`, `:487-495`); or the fullscreen toggle on any embedded terminal (`AgentDetailPanel.tsx:267`, `CommandCenterPanel.tsx:302`). There is no keyboard shortcut to enter.

**Exit:** Escape (ignored while the add-agent or edit-agent modal is open, `FullscreenTerminal.tsx:296-308`), the title-bar minimise button ("Exit focus mode (Esc)"), or the terminal's own toggle. Because the handler is a window-level `keydown`, Escape pressed in the composer, the steer input or the Command Center tabs also exits focus mode; only the note editor and the row rename input stop propagation (`:834`, `:999`).

**Persistence:** an explicit enter or exit writes `localStorage['cth.prefersFocusMode']` (`store/store.ts:1377-1384`); on the next launch focus mode is re-entered once an agent with a live terminal exists, preferring the selected agent (`App.tsx:381-384`; `test/focus-mode.test.cjs:68-99`). Closing the focused agent re-homes focus mode to the new selection or the first remaining agent and only leaves it when none is left; it never changes the saved preference (`store/store.ts:1040`; `FullscreenTerminal.tsx:319-324`; `test/focus-mode.test.cjs:18-38`).

**Title bar controls** (`:362-447`): hide/show the agent list (`aria-pressed`, persisted in `localStorage['cth.fullscreen.rosterCollapsed']`), theme toggle (also `window.cth.updateConfig({ terminalTheme })` and `notifyThemeChangeAll`), Settings (dispatches `cth:open-settings`), exit. The usage-limits chip, update badge and "auto mode" text from the main title bar are not present here.

**Roster rail** (`:459-589`), width `clamp(232px, 14vw, 340px)`: "+ add agent" at the top; the orchestrator first and ungrouped; then workers grouped under an uppercase repository name. The group is the main repository root resolved once per cwd through `window.cth.gitMainRepo(cwd)`, so agents in git worktrees group under their repo (`:77-141`). Row content matches the strip card plus the ticket title on its own line and the private note drawn as a bulleted block (`:645-961`). Clicking a row selects and focuses that agent (`:235`). Rows drag-reorder within their own group only (`:221-227`). The context menu is the same one as the strip. A row with no note shows a notepad icon on hover that opens the note editor beside the row; a row with a note opens it by clicking the note. Type sizes follow the terminal zoom (`:51-68`). Restore-team controls are pinned at the bottom (`:523-588`), with several hardcoded English strings ("restoring your team…", "— restorable from last session", "Dismiss …").

**Main area:**
- Orchestrator: the full `CommandCenterPanel` with `fullscreen` (`:597-605`).
- Worker: a header (name, edit icon, cwd, quoted description, "IDE", voice toggle, "open" system terminal, status badge, destructive "x" close), then the control strip, the terminal, and the composer (`:608-636`, `Header` at `:1034-1166`). The header's "open" uses `agent.worktreePath || agent.cwd` (`:1047`), unlike the detail panel which uses `agent.cwd` only (`AgentDetailPanel.tsx:107`). The code comment at `:328-332` says there is no kill button in focus mode, but the header does render one (`:1148-1162`).
- History, git, messages and traces tabs are not available for a worker in focus mode; the user must exit to reach them.

Workaround recorded in code: the focused terminal is re-fitted twice after every roster change because nothing else re-fits it when the layout around it moves (`:280-293`).

---

### A.7 Splitter and window chrome

- `SidebarSplitter.tsx`: a 10 px mouse-drag handle between floor and panel. Width is clamped to 320–1200 px and to `viewport − 360`; double-click resets to 420; the value is stored in `localStorage['cth.sidebarWidth']` (`SidebarSplitter.tsx:25-30`, `:57`; `store/store.ts:807-814`, `:1414-1418`). Mouse only: no `role="separator"`, no `tabIndex`, no keyboard resize. Its tooltip "Drag to resize · double-click to reset" is hardcoded.
- `WindowMenuButton.tsx`: on Windows/Linux only (where the app draws its own frame), a 16 px app mark and a button that opens the native application menu via `window.cth.windowChrome.popupMenu(x, y)`; `aria-haspopup="menu"` and `aria-expanded` are set (`:17-42`).
- `WindowDragStrip.tsx`: on Windows/Linux only, an invisible 38 px drag band at the top of screens that have no app bar (boot hold, onboarding, hive picker) (`:25-36`).

---

### A.8 Notices, toasts and banners

| Surface | Trigger | Content and behaviour | Reference |
|---|---|---|---|
| `ToastHost` / `showToast()` | any code calling `showToast(text, { tone, action, ms, wrap })` | one-line toast with optional tone dot, optional action button and "✕"; auto-dismiss after 4 s unless `ms: 0`; `role="status" aria-live="polite"` | `toast.ts:18-24`, `ToastHost.tsx:17-57` |
| `DegradedToast` | main pushes `hive:degraded` (an agent's hooks cannot run, or its proxy bridge did not bind) | "{name} · needs a fix" + message; stays until dismissed; at most 3; `role="alert"`. Heading and dismiss label hardcoded English | `DegradedToast.tsx:18`, `:26-30`, `:63-67` |
| `AppOverlaySlot` | wraps the above | stacks transients in one corner so they cannot cover each other; a modal in the slot hides transients by CSS while keeping them mounted. A previous `modal ?? transients` bug suppressed every toast from 0.4.7 to 0.5.5 rc.2 | `AppSlots.tsx:57-123`, `design/global.css:401-426` |
| `RecoveryNotice` | the window was reloaded after a renderer crash | bottom-start box: "The window crashed and was reloaded at {{time}}." / "Your agents kept running. Terminal output from before the crash is not shown again; new output appears as usual." / "OK" | `RecoveryNotice.tsx:13-36` |
| `IntegrityBanner` | `window.cth.integrityIssues()` (polled every 5 s) reports an unreadable config.json, tasks.json or registry.json | top-centre banner, not dismissible: "paused" tag, "{{file}} could not be read. Changes to it are paused.", where the backup copy is, "show the file" (`window.cth.revealDamagedFile`) | `IntegrityBanner.tsx:17-55`, `integrityIssues.ts:12-23` |
| `ErrorBoundary` | a render error | panel level: "{{where}} could not be shown. The rest of the app is fine." + "Try again" (remount); root level: "The app hit an error and stopped drawing. Your agents keep running." + "Reload the window". In this slice only the History tab has a panel-level boundary | `ErrorBoundary.tsx:30-76`, `AgentDetailPanel.tsx:284`, `main.tsx:47-49` |
| `SleepOverlay` | a worker is sleeping or waking (drawn over its terminal by `PtyTerminalView`) | "Sleeping" / "Waking up" box with a "Wake" button calling `window.cth.wakeAgent(agent.id)`; "Could not wake {{name}}." on failure | `SleepOverlay.tsx:15-67` |
| `ToolVersionNotice` | a tool is installed at a version other than the pinned one (used in `SetupPanel`) | the mismatch text, the command to switch, and a "copy" button | `ToolVersionNotice.tsx:13-54` |

**Dead components in this slice.** `CommandBar.tsx` (a free / "/skill" / quick mode input with placeholder copy "Ada is working..."), `RecentText.tsx` (typewriter of the last assistant message) and `BlockedBanner.tsx` ("needs you" approval banner) are not imported by any other file in `src/renderer/src`. `CommandBar`'s mode buttons change state that nothing reads (`CommandBar.tsx:20`, `:46-65`).

---

### A.9 Shared primitives used above

- `PixelPanel` (`PixelPanel.tsx:4`, `:56-78`): a bordered `<div>` with variants default, inset, active, terminal, dialog and an optional title bar. The dialog variant adds no `role="dialog"`, `aria-modal` or focus handling; callers must supply them.
- `PixelButton` (`PixelButton.tsx:3-31`, `:87-95`): variants primary, secondary, ghost, destructive; fixed heights by size; hover and pressed states tracked in React state; a disabled button uses its own text colour for contrast. It accepts `title` and `data-*` only; there is no `aria-label` prop, which is why callers put `aria-label` on an inner `<span>`.
- `PixelBadge` (`PixelBadge.tsx:54-88`): a coloured square plus a status word.
- `Icon` (`Icon.tsx:6-10`, `:157-167`): 24 hand-drawn 16 x 16 pixel icons, always `aria-hidden`.
- `RoleGlyph` / `GlyphSprite` (`RoleGlyph.tsx:26-29`, `:138-149`): role glyphs served from an inline SVG sprite mounted once in `App` because cross-file `<use>` does not resolve from `file://`.
- `CommandField` (`CommandField.tsx:15-46`): a monospace input for the exact spawn line, a "Use the resolved command" button when the text differs from the resolved line, and a `role="alert"` error line with `aria-invalid`.
- Tooltips: the `cth-tip` class draws `data-tip` in a CSS `::after` on hover or `:focus-visible` (`design/global.css:145-176`); other controls use the native `title`. Both conventions are in use side by side.
- Focus ring: a global `:focus-visible` outline of 1 px `--cth-ink-300` (`design/global.css:80-82`); inputs with class `cth-input` get a 2 px inset ring on focus (`:97-98`).

---

### A.10 Keyboard summary for this slice

| Key | Where | Effect |
|---|---|---|
| Enter / Shift+Enter | composer | queue the message / new line |
| Enter | steer input, memory searches, token-limit box, name editor | submit |
| Escape | name editor, token-limit box, note editor, context menu | cancel / close |
| Escape | anywhere in focus mode (except note editor, row rename, open add/edit modal) | exit focus mode |
| Enter / Space | focused strip card, focused note block or note-add icon in the roster | select / open note editor |
| Tab | everywhere | native order only; no roving focus, no arrow keys in tab bars or menus |

Not available from the keyboard: opening the agent context menu, reordering agents, resizing the sidebar, entering focus mode by shortcut, switching Command Center or detail tabs by shortcut.

---

### A.11 Slice problems

1. **One 1,454-line file holds a panel, three tabs and a process manager.** `CommandCenterPanel.tsx` contains the shell, `FloorTab` (750 lines), `ArchivedSection`, `MemoryTab`, `ActivityTab`, `TokenLimitEditor` and local `Select/Section/Scroll/Pre` primitives. `restartWithModel` (`:401-579`) is 180 lines of kill/spawn/resume orchestration inside a React component, with three bug-fix comment blocks. A rebuild should move restart into one main-process operation ("restart agent with {command, model, resume policy}") that returns a result, and keep the UI to a button and an error line.
2. **The close/kill flow is written three times.** `AgentDetailPanel.tsx:123-129`, `FullscreenTerminal.tsx:1056-1066` and `AgentContextMenu.tsx:89-96` each do confirm → `killPty` → `disposeTerminal` → `archiveAgent`. The `onUserPrompt` handler (`/clear` reset + `historyAdd`) is also triplicated (`CommandCenterPanel.tsx:295-301`, `AgentDetailPanel.tsx:260-266`, `FullscreenTerminal.tsx:624-630`), as are the restore-team UI (`AgentStrip.tsx:152-239` vs `FullscreenTerminal.tsx:523-588`), the note editor (`AgentStrip.tsx:362-431` vs `FullscreenTerminal.tsx:962-1029`), inline rename (`AgentNameEditor.tsx` vs `FullscreenTerminal.tsx:826-845`), the settings wrench SVG (`App.tsx:687-698` vs `FullscreenTerminal.tsx:421-428`) and `fmtTokens` (`CommandCenterPanel.tsx:1329-1334` vs `ToolWaterfall.tsx:89-93`, with different rounding). The copies have already drifted: the focus-mode header opens the terminal in `worktreePath || cwd`, the detail panel in `cwd`.
3. **Strip card and focus-mode roster row are two implementations of one design** (`AgentCard.tsx`, `FullscreenTerminal.tsx:658-1032`) with different capabilities: the note is visible and clickable only in the roster; in the strip `onEditNote` is passed but ignored (`AgentCard.tsx:56`, `:86-91`), so notes are reachable only by right-click and never displayed.
4. **Destructive actions with no confirmation or undo:** picking a model in the monitor tab restarts the agent immediately (`CommandCenterPanel.tsx:837-854`); "stop after this step" (`AgentControlStrip.tsx:95`); "clear all" queued messages (`MessageQueueComposer.tsx:289`); forgetting an archived agent (`CommandCenterPanel.tsx:1143`); dismissing a restorable agent (`AgentStrip.tsx:216`). Where a confirmation does exist it is a blocking native `confirm()`.
5. **Polling instead of events, and stale mirrors.** The composer runs up to four timers per mounted instance (1 s, 1 s, 2 s, 5 s; `MessageQueueComposer.tsx:422-483`); the activity tab polls two endpoints every 3 s (`CommandCenterPanel.tsx:1346-1354`); the integrity banner polls every 5 s. The control strip reads its snapshot once (`AgentControlStrip.tsx:43-47`) so pause state set from the context menu is not reflected. The monitor tab reads config once on mount (`CommandCenterPanel.tsx:377-386`). The floor-delivery switch is seeded from one agent's snapshot and has needed a re-sync patch (`floorDelivery.ts`). Pause, hold, halted and delivery state should live in one subscribed store.
6. **Accessibility gaps.** Tab bars have no tab roles or arrow keys (`CommandCenterPanel.tsx:253-279`, `SidebarTabs.tsx:33-61`). `aria-label`s sit on inner spans because `PixelButton` has no label prop, and the icon-only close button has no name at all (`AgentDetailPanel.tsx:222-226`). The context menu is mouse-only with no focus management (`AgentContextMenu.tsx:102-129`). The splitter and drag-reorder have no keyboard path. Status and telemetry are conveyed by colour and `title` tooltips (gauges, sparkline, waterfall bars). Rename validation errors appear only as an input `title` (`AgentNameEditor.tsx:84`). Popovers use transparent click-away backdrops with no focus trap or focus return.
7. **Inconsistent i18n.** Hardcoded English sits beside translated strings: empty-floor and no-agent placeholders (`App.tsx:83`, `:527-533`, `:564-583`), `MichaelBooting.tsx:47-48`, the 1:1 button (`AgentHoldButton.tsx:77-83`), edit tooltips (`AgentDetailPanel.tsx:183-184`, `FullscreenTerminal.tsx:1088-1089`), "MUNDER DIFFLIN · FOCUS MODE" (`FullscreenTerminal.tsx:359`), the roster restore strings (`FullscreenTerminal.tsx:539`, `:561`, `:573-574`), composer tooltips (`MessageQueueComposer.tsx:277-279`), name-editor strings (`AgentNameEditor.tsx:56`, `:83`, `:120`, `:131`), `DegradedToast.tsx:63-67`, splitter tooltip, restart error messages (`CommandCenterPanel.tsx:431`, `:445-447`, `:472`, `:522-525`) and agent action words written into the store in English (`:542`, `:559`, `:566`). `'Sleeping'` is used as an i18n key (`PixelBadge.tsx:39`). "Open in Terminal.app" is shown on all platforms.
8. **Naming and discoverability.** Tab keys and labels disagree (`floor` → "monitor", `workers` → "temps", `human` → "ask me"); two pairs of tabs share an icon; "history" means the trigger ledger in the Command Center and the conversation record in the detail panel. The Command Center tab is not persisted and resets on every remount, while the detail tab is global and persisted. Eleven tabs wrap to three rows in a 420 px sidebar. No tab shows a count, so pending Ask Me questions are not signalled here. Model switching, command-line editing and restart for a worker live on the orchestrator's "monitor" tab, not on the worker's own panel. Rename depends on an undocumented double-click or right-click. Focus mode drops the worker's history/git/messages/traces tabs and the limits chip.
9. **Escape is overloaded in focus mode.** A window-level handler exits focus mode on any Escape not explicitly stopped (`FullscreenTerminal.tsx:296-308`), so Escape in the composer or steer box leaves the mode and also flips the saved "open in focus mode" preference.
10. **Dead and misleading code.** `CommandBar.tsx`, `RecentText.tsx` and `BlockedBanner.tsx` are unused; `CommandCenterPanel.tsx` imports `COMMAND_GROUPS`, `isClaudeProvider` and `canReceiveInbox` without using them (`:20`, `:25`, `:27`); orphan comments remain (`MessageQueueComposer.tsx:33`, `:79`); the comment claiming focus mode has no kill button contradicts the code (`FullscreenTerminal.tsx:328-332` vs `:1148-1162`); `AppOverlaySlot`'s comment lists an approval toast that `App` does not pass.
11. **Styling is entirely inline.** Every component in the slice sets layout, colour and type through `style={{...}}` objects with repeated literal values, and hover/pressed states are React state (`PixelButton.tsx:91-94`, `AgentContextMenu.tsx:137`). This is why focus styles had to be special-cased through a `.cth-input` class (`MessageQueueComposer.tsx:384-386`) and why two tooltip mechanisms coexist. A rebuild should use a small component library with real variants, a single tooltip, and proper dialog, menu and tabs primitives.
12. **Silent failures.** `hiveSetAgentHold` failure from the context menu, `attachFiles` failure, `saveClipboardImage` failure, `textSearch` errors (shown as "Nothing matched.", `CommandCenterPanel.tsx:1194-1195`) and activity-log read errors are swallowed without telling the user.

Unverified in this slice: where (if anywhere) an Ask Me unread count is drawn; whether the dictation strings under `queueComposer.ff*` are rendered by another component; the exact delivery rules of the queue flush loop (in `useHive`, outside this slice); whether callers of `requestDispatchSeed` also switch the Command Center to the monitor tab.


---

## 6. Reference: tasks, Ask Me, threads, memory, graph, skills, temps, worktrees, history, git, files

### Slice E overview: where these panels mount

| Panel | File | Mounted by | Reached by |
|---|---|---|---|
| Task board | `src/renderer/src/components/TasksKanban.tsx` | `CommandCenterPanel.tsx:314` (`tab === 'tasks'`) | Select Michael, click the "tasks" tab |
| Task detail overlay | `TaskDetailOverlay.tsx` (host) + `TaskDetail` in `TasksKanban.tsx:381` | `App.tsx:627`, app root | Click a board card, an Ask Me card title, the ticket on an agent strip card (`AgentStrip.tsx:344`) or in the fullscreen terminal (`FullscreenTerminal.tsx:896`) |
| Ask Me | `AskMeTab.tsx` (+ `AskChoices.tsx`, `askMe*.ts`, `humanQuestion.ts`) | `CommandCenterPanel.tsx:315` (`tab === 'human'`) | Select Michael, click "ask me" |
| Message threads | `ThreadsPanel.tsx` | `AgentDetailPanel.tsx:294` (`sidebarTab === 'messages'`) | Select a non-orchestrator agent, click "MESSAGES" |
| Hive memory search pill | `MemoryPanel.tsx` | `App.tsx:516`, absolutely positioned inside the floor region | Click the pill at the floor's bottom-left |
| Memory graph | `MemoryGraphPanel.tsx` + `memoryGraph/*` | `CommandCenterPanel.tsx:321-326` (`tab === 'graph'`) | Select Michael, click "graph" |
| Skills | `SkillsTab.tsx` | `CommandCenterPanel.tsx:328` (`tab === 'skills'`, passed `agent.cwd`) | Select Michael, click "skills" |
| Temps (workers) | `WorkersTab.tsx` | `CommandCenterPanel.tsx:329` (`tab === 'workers'`) | Select Michael, click "temps" |
| Worktrees | `WorktreesPanel.tsx` | `SettingsModal.tsx:1209` (Settings, General, above the Danger Zone per `WorktreesPanel.tsx:6`) | Open Settings |
| History | `HistoryView.tsx` + `historyModel.ts` | `AgentDetailPanel.tsx:283-287` (`sidebarTab === 'history'`, inside an `ErrorBoundary`) | Select a non-orchestrator agent, click "HISTORY" |
| Git | `GitTab.tsx` + `git/CommitGraph.tsx`, `git/graph.ts` | `AgentDetailPanel.tsx:289-291` (`sidebarTab === 'git'`) | Select a non-orchestrator agent, click "GIT" |
| Files tab | `FilesTab.tsx` + `CodeEditor.tsx` | Not mounted anywhere (dead code) | Not reachable |
| File tree | `FileTree.tsx` | `ide/IdePanel.tsx:1079` (live) and `FilesTab.tsx:56` (dead) | Inside the IDE panel |

The "memory" tab shown in `docs/screenshots/memory.png` and `docs/screenshots/classic/memory.png` (TEXT SEARCH, SEMANTIC SEARCH (MemPalace), MEMORY FILE with an agent dropdown) is `MemoryTab`, a function inside `CommandCenterPanel.tsx` (mounted at `CommandCenterPanel.tsx:319-320`), not `MemoryPanel.tsx`. It belongs to the Command Center section of this document. `MemoryPanel.tsx` is the small pill visible at the bottom-left of the floor in the same screenshots ("memory · minilm").

Because History, Git and Messages mount only in `AgentDetailPanel`, and Tasks, Ask Me, Graph, Skills and Temps mount only in `CommandCenterPanel`, Michael has no History/Git/Messages tab and ordinary agents have no Tasks/Ask Me tab in this UI.

---

### Task board (`TasksKanban.tsx`, 571 lines)

Screenshot: `docs/screenshots/classic/command-center.png` shows the board with four columns, six cards and the hint "new work? dispatch it to Michael (monitor tab)".

**Purpose.** A read surface over `hive/tasks.json`. The header comment states the orchestrator is the ledger's writer and new work enters through the dispatch box, never by the human inserting cards (`TasksKanban.tsx:186-191`). There is no "new task" control, no inline edit and no drag and drop.

**Data.** `window.cth.hiveTasks()` on mount and every 5 s (`POLL_MS = 5000`, `TasksKanban.tsx:99`, `203-205`, `219-223`). A failed read keeps the last good list silently (`:204`). The raw file goes through `parseTasks` (`:131-184`), which is the one normaliser every consumer must use:

- `id`: the card's string id, else a deterministic djb2 hash of title, createdAt and index (`stableId`, `:105-109`, `:138-140`) so a card without an id does not remount every poll.
- `title` defaults to `(untitled)` (hardcoded English, `:142`); `status` outside `todo|doing|blocked|done` becomes `todo` (`:145-146`); `priority` defaults to 3 (`:148`); `dependsOn` filtered to strings (`:147`).
- `createdAt` reads `createdAt` or snake_case `created_at`, else "now" (`:151`); `updatedAt` likewise (`:115`).
- Optional stamps, `result` and the `humanQA` choice fields are copied only when present, so that a re-serialised card can never erase a value with `undefined` (`:152-158`, `:173-180`).

`HiveTask` and `HumanQA` are re-declared locally rather than imported from preload (`TasksKanban.tsx:12-73`).

**Layout.**

1. Toolbar (`:241-251`): task count `"{{count}} tasks"` (`kanban.count`) on the left, hint `"new work? dispatch it to {{godName}} (monitor tab)"` (`kanban.newWorkHint`) on the right.
2. Four fixed columns from `COLUMNS` (`:92-97`): `TODO` (sky), `DOING` (lemon), `BLOCKED` (coral), `DONE` (mint). Each has a coloured header with the label and card count, min width 170 px, horizontal scroll on the row, vertical scroll per column (`:254-272`). An empty column shows an em dash (`:273-275`).
3. Cards (`TaskCard`, `:301-370`): a 4 px status-coloured edge, the task id in mono 10 px, the title clamped to two lines, and the assignee name upper-cased. A lilac `?` chip appears when `waitsOnHuman(task)` is true, with tooltip `"waiting on YOUR answer — see the ASK ME tab"` (`:345-352`). Assignee names resolve through `store.agents`, then `store.restorableAgents`, then the raw id (`:225-234`).

Cards are not sorted: they render in ledger order within each column (`:258`). The `result` field, the archive fields and priority are parsed but not drawn on the card.

**Actions.**

| Control | Effect |
|---|---|
| Click card body | `store.openTaskDetail(task.id)` (`:282`) |
| `✕` at the card's top-right (`aria-label` "dismiss task", title "dismiss this task (removes it from the board)") | Optimistically removes the card, then `window.cth.hiveDeleteTask(id)`; on `ok: false` re-reads the ledger (`:211-217`). No confirmation, no undo. |

The dismiss button is a sibling of the card button, not nested, so it cannot trigger the open (`:354-367`). It is 16 by 16 px.

**States.** No loading state (the board draws empty until the first read lands) and no error state (read failures are swallowed).

**Keyboard and accessibility.** Cards and dismiss controls are real `<button>` elements, so they are tabbable. Columns have no list or region role and no heading element; the count chip is not associated with the column label. The `?` chip has only a `title`.

### Task detail overlay (`TaskDetailOverlay.tsx`, 80 lines; `TaskDetail` in `TasksKanban.tsx:381-538`)

**How reached.** Any caller of `store.openTaskDetail(id)` (`store.ts:1104`). The host mounts at the app root and renders nothing while `taskDetailId` is null (`TaskDetailOverlay.tsx:36`).

**Data.** Its own `window.cth.hiveTasks()` poll every 5 s while open (`TaskDetailOverlay.tsx:12`, `29-34`), again through `parseTasks`. If the id is not in the ledger (first poll still pending, or the card was deleted) the overlay renders nothing and `taskDetailId` stays set (`:37-38`): there is no "task not found" state and no loading state.

**Layout** (720 px wide, max 94vw by 90vh, scrim `rgba(26,19,32,0.6)`, z-index 280, `TasksKanban.tsx:399-409`), inside a `PixelPanel` titled `TASK`:

1. Title with a status-coloured left bar.
2. Fact row: id (mono), status chip, assignee as a `PixelBadge` or `"unassigned"`, five priority dots (level clamped to 1..5; coral for 4-5, lemon for 3, mint below; tooltip `"Priority {{level}}/5"`, `:540-555`), and `createdAt` via `toLocaleString()`.
3. Description in mono, `pre-wrap`, or `"(no description on this card)"`. It is plain text, not markdown (`:438-446`).
4. `HUMAN Q&A`: every `humanQA` entry in stored order, question in a lilac box labelled `Q` and answer in a mint box labelled `A`, both rendered through `MarkdownPreview variant="card"`; an unanswered entry shows `"AWAITING YOUR ANSWER — ASK ME TAB"` (`:451-489`). A dismissed entry with no answer also shows that line, because the code tests only `e.a`.
5. `DEPENDS ON`: dependencies resolved to titles with a status dot. Ids not found in the ledger are dropped silently (`:394-396`, `:492-511`).
6. Controls: a native `<select>` of the four statuses (labels lower-cased), an `assign` button and `Close` (`:514-532`).

**Actions.**

| Control | Effect |
|---|---|
| Status select | Optimistic local update, then `window.cth.hivePatchTask(task.id, { status })`; re-reads on failure (`TaskDetailOverlay.tsx:49-56`). Only the one field is sent, because re-serialising the parsed card would rewrite hand-written fields such as `priority: "high"` (`:43-48`). |
| `assign` | Selects Michael (`st.select(god.id)`), calls `st.requestDispatchSeed("Task: <title>\nContext: <description>\n")` and `st.requestCommandCenterTab('floor')`, then closes (`:58-68`). It does not assign anything itself: it pre-fills the dispatch box so the human mails the orchestrator. The seed text and `(no description)` are hardcoded English. |
| `Close`, or click on the scrim | `store.closeTaskDetail()` (`TasksKanban.tsx:400`, `:531`) |

**Keyboard and accessibility gaps.** No Escape handler, no `role="dialog"` or `aria-modal`, no focus trap and no focus move on open or restore on close. `inputStyle`, `selectStyle` and `labelStyle` at `TasksKanban.tsx:557-571` are unused leftovers of a removed create form.

### User journey: using the task board

1. Select Michael in the agent strip and click "tasks". The board lists every card in `tasks.json` in four status columns.
2. A card with a lilac `?` is waiting on you; answer it in the "ask me" tab.
3. Click a card to read its full description, Q&A history and dependencies. Change its status with the dropdown if needed.
4. To have work done on a card, click `assign`: the app switches to Michael's "monitor" tab with the dispatch box pre-filled; you send it from there.
5. To create a task, type the request into the dispatch box on the "monitor" tab. The board cannot create cards.
6. To remove a card, click its `✕`. It is deleted from the ledger at once.

---

### Ask Me (`AskMeTab.tsx` 340 lines, `AskChoices.tsx` 375, `askMeActions.ts` 170, `askMeBulk.ts` 42, `askMeOrder.ts` 52, `humanQuestion.ts` 147)

**Purpose.** Tasks the orchestrator can only move with the human's input. An entry may be a question or a to-do only the human can perform (`AskMeTab.tsx:14-30`).

**What counts as "waiting".** One shared definition in `src/shared/humanAsk.ts`: a card waits on the human when it is not `done` and its `humanQA` array holds an entry with a string `q`, no non-empty string `a`, and no non-empty string `dismissedAt`. `openQuestion()` scans from the end, so the newest open entry is the one shown. The card's kanban status is deliberately not part of the test: requiring `blocked` once hid a real ask appended to a `doing` card (comment in `humanAsk.ts`, and `TasksKanban.tsx:82-88`). A hand-written `"dismissedAt": true` closes nothing.

**Data.** `window.cth.hiveTasks()` on mount and every 5 s (`AskMeTab.tsx:32`, `66-74`). This view uses its own minimal `parse` (`:34-39`) rather than `parseTasks`, so cards here are the raw ledger objects: a card without an `id` or `dependsOn` is not normalised (the code guards `dependsOn` with `Array.isArray` at `:45`, but `key={t.id}` and the draft maps assume an id).

**Ordering.** Waiting cards are sorted newest ask first by the open entry's `askedAt` (`AskMeTab.tsx:86-88`, `askMeOrder.ts:45-52`). A missing or unparseable `askedAt` sorts last instead of throwing; equal timestamps compare as 0. Only the outer list of cards is sorted; the `humanQA` history inside a card stays chronological. `test/askme-order.test.cjs` asserts exactly this: newest first and oldest last; a brand-new ask outranks a three-day-old one; bad or missing timestamps sort last and never throw; equal instants return 0; and, by reading the source text, that `AskMeTab.tsx` contains the `.filter(waitsOnHuman).sort(...compareByNewestAsk(openQuestion(a), openQuestion(b)))` chain and contains no `.reverse()` call.

**Card layout** (`AskMeTab.tsx:194-336`). The whole tab is set in the mono face because the UI face was judged too chunky for prose (`:182-185`).

1. Header (lilac): the task title as a button that opens the task detail (title "open the full task detail"); the assignee as a `blocked` badge; a `✕` dismiss button (`aria-label` "dismiss this ask").
2. Tag row (`AskTags`, `AskChoices.tsx:24-38`): `CHOOSE` when the entry has options, else `QUESTION`; `PICK ANY` when `multi` is true; `"asked {{when}}"` where `when` is HH:MM today, the weekday within six days, else a short date (`fmtWhen.ts`).
3. Question text (`AskText`, `AskChoices.tsx:41-50`): `splitHeadline` (`humanQuestion.ts:63-76`) shows the first line bold when it is at most 140 characters and not a list item (leading `#` marks stripped); otherwise the first sentence if short; otherwise no headline. Both parts render as markdown (`MarkdownPreview variant="card"`).
4. Options (`AskOptions`, `AskChoices.tsx:54-103`), only when the entry has valid options: one full-width button per option with a square (multi) or round (single) marker, bold label, optional detail line, and a `RECOMMENDED` tag on the entry's `recommended` index.
5. Answer textarea: 3 rows with placeholder `"Your answer — or 'done', with the result… (Ctrl+Enter to send)"` for a plain question; 2 rows with `"Something else, or a note (optional)… (Ctrl+Enter to send)"` when options exist (`AskMeTab.tsx:264-278`).
6. Not-sent row when applicable (below).
7. Button row: the primary send button, and a link `"VIEW n EARLIER ANSWER(S)"` when the card has answered entries; the link opens the task detail (`:288-305`).
8. Cascade (`:310-333`): `"BLOCKING n DOWNSTREAM TASK(S)"` followed by up to six not-done tasks that transitively depend on this card (`dependentsTree`, cycle-safe, `:42-47`), each with a status dot, title and assignee, then `"… +n more"`.

**Question shapes.** The orchestrator writes `humanQA` entries by hand, so options are validated in `src/shared/askOptions.ts`: each option is `{ label, detail? }` or a bare string; labels are trimmed and capped at 200 characters, details at 2000; at most 8 options are shown (`MAX_OPTIONS`) and at most 64 raw entries examined; an invalid option is skipped while a raw-index map keeps `recommended` and `chosen` pointing at the right stored positions. An entry with no valid options behaves as a free-text question.

- Free text: the textarea is the answer.
- Single choice: clicking an option selects it; clicking the selected one clears it (`togglePick`, `humanQuestion.ts:81-84`).
- Multi-select (`multi: true`): each click toggles membership.
- In both choice shapes a click only picks; nothing is sent until the send button is pressed. A note may be added, or a note alone may be sent without picking.

**Send button label and enablement** (`AskChoices.tsx:343-351`, `AskMeTab.tsx:281-287`): `"respond & unblock"` for free text; `"pick an option or write a note"` for a choice with nothing picked and no note; `"answer: <labels>"` (labels joined by comma, cut to 40 characters) once something is picked; `"sending…"` while in flight. Disabled when the composed answer is empty or this card is sending.

**The answer text.** `composeAnswer` (`humanQuestion.ts:88-94`): picked labels joined by `"; "`, then `"\n\nNote: <note>"` if a note was written; a bare note is the answer when nothing is picked.

**How the answer gets back to the agent** (`AskMeTab.tsx:124-156`, `askMeActions.ts`):

1. `window.cth.hiveAnswerQuestion(task.id, askRef, { a, answeredAt, chosen? })`. `askRef` names the one entry: its `q`, its `askedAt` (or, without one, how many earlier entries share the same question), and the option labels shown (`askMeActions.ts:41-54`). Main changes only that entry on the card as it is on disk, so the view's up-to-5-second-old snapshot is never written back. `chosen` is sent as raw stored positions (`rawChosen`, `humanQuestion.ts:104-107`).
2. On success the draft and picks are cleared and the local list is updated immediately (`recordAnswer`).
3. `sendAnswerNotice` (`askMeActions.ts:106-112`): reads `window.cth.hiveRegistry()`, picks the recipient with `answerRecipient` (`src/shared/askMeBadge.ts`: the open entry's `from`, else the card's assignee, matched by id or name against live non-assistant agents; otherwise `god`), and calls `window.cth.hiveSend({ to, act: 'inform', subject: 'HUMAN ANSWER on task "<title>"', body }, 'human')`. The body lists the question, an optional `CHOSE: #n "label"` line, the answer, and an instruction to unblock the card (`askMeActions.ts:64-78`). A failed notice is only logged to the console, because the answer is already on the card.

**Failure handling.**

- `error === 'gone'` (the question changed or closed while the person was writing): nothing is written, the box is emptied, and a "not sent" row appears with the chip `not sent`, the text `"The question changed or was closed while you were writing."` and the person's text in a selectable box under `"What you wrote, to copy if you still need it:"` (`AskMeTab.tsx:140`, `AskChoices.tsx:293-311`).
- Any other failure: the answer stays in the box with `"Your answer is still in the box. Try again."`.
- A question that closes elsewhere while the box holds unsent text or picks stays on the list as a read-only "closed" card (faded options, no box, no send button) until its `✕` is pressed; that `✕` only drops it from the list and writes nothing (`AskChoices.tsx:206-226`, `271-288`, `AskMeTab.tsx:104-113`, `:229`).
- Text typed against a question that was then rewritten is shown once as a `gone` note (`takeStrandedAnswer`, `AskChoices.tsx:186-204`).

**Drafts.** Notes and picks live in the store, keyed by task id and by `picksKey(open)` (the question text plus an FNV-1a hash of the option labels, `humanQuestion.ts:142-147`), via `store.setAnswerDraft` and `store.setAnswerPicks` (`store.ts:1109-1114`). They survive tab switches; a rewritten question or reordered options starts with an empty box. They are in-memory only (persistence across restart: unverified, no persistence seen in this slice).

**Dismiss.** The `✕` clears the note, picks and any not-sent note, removes the card optimistically, and calls `window.cth.hiveAnswerQuestion(task.id, askRef, { dismissedAt })` (`AskMeTab.tsx:163-179`, `askMeActions.ts:57-59`). No answer is fabricated and the question stays in the card's history. On failure the card is restored with no message. The agent is not notified; the task stays blocked on the kanban.

**Bulk and decline actions.** `askMeActions.ts` also exports `dismissAllOpenQuestions` (one `window.cth.hiveAnswerQuestions([...])` call applied in a single write, built by `askMeBulk.dismissAllAtOnce` after a serial version "stopped midway", `askMeBulk.ts:1-11`), `declineOpenQuestion` (dismissal plus a `HUMAN DECLINED` notice with a required reason) and `answerOpenQuestion`; `AskChoices.tsx` exports `AskAnswered` and `useAskAnswer`. None of these has a caller anywhere under `src/renderer/src` outside their own files (verified by grep). This UI therefore offers no "dismiss all" and no "decline with reason"; the functions are leftovers from, or intended for, another surface.

**Badges.** The `?` chip on a board card (`TasksKanban.tsx:345`). `src/shared/askMeBadge.ts` defines `askMeBadge(waiting, agentId, agentName, isGod)` returning `{ total, mine }` for a per-agent bell; where it is drawn is outside this slice.

**States.** Empty: `"Nothing needs you right now. 🌿"` with the sub-line `"When the team blocks a task on your input — a question to answer or a to-do only you can perform — it shows up here (and on the ASK ME board on the floor)."` (`AskMeTab.tsx:186-193`). No loading or read-error state.

**Keyboard.** Ctrl+Enter or Cmd+Enter in the textarea sends; the handler returns early during IME composition (`isComposingKey`, `AskMeTab.tsx:268`). The placeholder says "Ctrl+Enter" on every platform.

**Accessibility.** Options use `role="radiogroup"`/`radio` or `group`/`checkbox` with `aria-checked` (`AskChoices.tsx:67-76`), but there is no arrow-key navigation within a radio group and the group has no accessible name. The not-sent row is `role="status"`. The textarea has no label other than its placeholder. RTL: question, option and answer text get `dir="auto"` when the app language is RTL (`useRtl`).

### User journey: answering an agent's question

1. A board card shows a lilac `?`, or the orchestrator says it needs you. Select Michael and click "ask me".
2. The newest question is at the top. Read the headline, the body, and under `BLOCKING n DOWNSTREAM TASKS` what is stuck behind it.
3. For a `QUESTION`, type the answer. For a `CHOOSE`, click an option (the one tagged `RECOMMENDED` is the orchestrator's advice), or several under `PICK ANY`, and optionally add a note.
4. Press the send button or Ctrl+Enter. The card disappears; the answer is written on the task and a message goes to the agent that asked (or to Michael).
5. If you see `not sent`, the question changed under you: copy your text from the box and answer the new question.
6. To clear a question without answering, press `✕`. The agent is not told.

---

### Message threads (`ThreadsPanel.tsx`, 175 lines)

Screenshot: `docs/screenshots/classic/messages.png` (Researcher selected, MESSAGES tab, one thread "OFF-1 REOPENED: VERIFY VENDOR PRICES AND …" with count 2, messages from `god` tagged `request` and `inform`, a "Reply to god..." box and a `Send` button).

**Data.** `window.cth.hiveInbox(agentId)` on mount and every 3 s (`ThreadsPanel.tsx:58-69`); failures keep the last good list. The panel shows only messages in this agent's inbox, so replies the human or the agent sent are not part of the thread view.

**Grouping** (`:31-48`): by `conversation`; messages oldest first inside a thread; threads ordered by newest activity; the thread subject is the first message's subject or `"(no subject)"`.

**Layout per thread** (`:95-171`): a header button with a `▾`/`▸` caret, the subject upper-cased and the message count; threads start expanded (`:96`). Each message shows the sender id in bold (the raw id, for example `god`, not a display name), the speech act in a chip outlined by `ACT_COLOR` (`:26-29`), a `toLocaleString()` timestamp, and the body as plain `pre-wrap` text. Bodies over 120 characters are cut with `…` and a `more`/`less` toggle (`:120-142`). Bodies are not rendered as markdown.

**Reply** (`:73-81`, `:148-166`): a two-row textarea with placeholder `"Reply to {{name}}…"` (the last message's sender) and a `Send` button, disabled while empty. Sending calls `window.cth.hiveSend({ to: last.from, act: 'inform', conversation, in_reply_to: last.id, subject: 'Re: ' + last.subject, body }, 'human')`. The reply goes to the sender of the last message, not to the agent whose tab is open. There is no try/catch: a rejected send leaves the draft in place with no message, and a successful send clears the box but shows nothing in the thread (the sent message is not in this inbox). Repeated replies stack `Re: Re:` prefixes.

**States.** Empty: `"No conversations yet. Messages this agent receives will appear here as threads."` (`:83-91`). No loading state, so the empty text flashes before the first read. No unread markers and no way to compose a new conversation.

**Keyboard and accessibility.** No Enter-to-send shortcut. The thread toggle has no `aria-expanded`. Drafts and expand state are component state and are lost when the tab is switched.

---

### Hive memory pill (`MemoryPanel.tsx`, 240 lines)

**What it is.** A floating control at the bottom-left of the office floor (`position: absolute; bottom: 12; left: 12; z-index: 40`, `MemoryPanel.tsx:82`). It searches the shared semantic memory and switches it on or off. It does not list, edit or delete memories; reading an agent's memory file is done in the Command Center "memory" tab.

**Collapsed.** A pill reading `"🧠 memory"`, or `"🧠 memory · <model>"` on a lemon ground when memory is active (`:67-68`, `:84-99`); tooltip `"Search the shared memory your agents build up"`. Clicking opens the panel and re-reads the status.

**Data.** `window.cth.memoryStatus()` on mount and on open (`:41-44`), returning `{ available, enabled, active, initialized, palacePath, model, bin }`.

**Expanded** (380 px `PixelPanel` titled `HIVE MEMORY`, `:101-236`):

1. Intro line: `"What your agents remember across sessions, shared between them. Search it by meaning, not just exact words."`
2. State line with a coloured dot (`:71-77`): `"Not set up"` (coral), `"Off"` (grey), `"On · ready"` (mint) or `"On · getting ready…"` (lemon). When available, a `Turn off`/`Turn on` button calls `window.cth.updateConfig({ semanticMemory: !enabled })` then re-reads status (`:50-53`).
3. Not installed: `"Meaning-based search isn't installed yet."`, a `"set it up in Prerequisites →"` button that dispatches `cth:open-settings` with `{ section: 'Prerequisites' }` and closes the panel (`:140-154`), and `"Agents still keep plain notes without it."` The comment records that inline shell commands were removed because they were macOS-only (`:133-138`).
4. `Search language` (when available): two cards, `Fast` ("English only · ~90 MB", id `minilm`) and `Multilingual` ("all languages · ~300 MB", id `embeddinggemma`); clicking one calls `window.cth.updateConfig({ embeddingModel })` (`:22-25`, `:46-49`, `:163-197`).
5. Search (when available and enabled): an input `"Search by meaning…"` and a `Search` button. Enter (outside IME composition) or the button calls `window.cth.searchMemory(query)`; the result string is shown in a `<pre>` capped at 40vh, or `"Nothing matched yet."`, or `"Couldn't search: <error>"` (`:55-65`, `:200-230`). While busy the button shows `…`.
6. `Close`.

**Gaps.** Neither `setModel` nor `toggleEnabled` has error handling, and `run` has `finally` but no `catch`, so a rejected IPC call is an unhandled rejection with no message. No Escape to close, no focus move on open, no `aria-expanded` on the pill. The radio-like model cards have no radio semantics. Results are raw CLI text, not structured rows (see the `[1] god / general … cosine=0.579` output in `docs/screenshots/classic/memory.png`, which is the same search surfaced in the Command Center tab).

### Memory graph (`MemoryGraphPanel.tsx` 541 lines, `memoryGraph/buildGraph.ts` 217, `extractTopics.ts` 103, `forceLayout.ts` 144)

**Purpose.** A structural picture of the hive: who messages whom, and optionally which topics several agents' memory files share.

**Data.** `store.agents`; `window.cth.hiveLog(200)` on mount and every 5 s (`MemoryGraphPanel.tsx:39-46`); `window.cth.hiveMemory(agentId)` lazily, one on first hover of an agent, all missing ones when the topics layer is switched on (`:49-68`). Memory text is cached for the life of the component and never refetched, so topics and hover snippets go stale until the tab is remounted; the `refresh` button re-reads only the log (`:193`).

**Node model** (`buildGraph.ts:13-56`).

| Kind | Source | Drawn as |
|---|---|---|
| `agent` | Every roster agent, even with no messages (`buildGraph.ts:172-182`) | Square filled with the agent's accent; 22 px (30 px for the orchestrator) plus 1 px per message, up to +10; hard 2 px offset shadow; a ring in the status colour; a double border for the orchestrator (`MemoryGraphPanel.tsx:296-314`, `496-500`) |
| `pseudo` | `broadcast` and `human`, only when the log mentions them (`buildGraph.ts:136-142`, `183-184`) | 17 px square, grey or lemon; `human` gets a double border; not clickable |
| `topic` | Topics shared by two or more agents, only when the toggle is on | Cream square, 12 px plus 1.4 px per sharing agent up to 6; mono label |

A `TaskNode` type and `task`/`mention` edge kinds are declared (`buildGraph.ts:30-50`, `:63`) but `buildGraph` never emits them; the comment says a caller adds that layer from `shared/memoryGraphModel.ts`, and this panel does not. The renderer would also mishandle a task node (`nodeSize` and `nodeFill` fall through to the pseudo branch, `MemoryGraphPanel.tsx:496-507`).

**Edge model.** Message edges: log entries with `kind === 'message'` aggregated per unordered pair; endpoints that are neither a roster id nor `broadcast`/`human` are dropped, as are self-loops (`buildGraph.ts:136-165`). Each edge carries the total count, a direction (`fwd`, `bwd` or `both`, drawn as arrowheads at one or both ends), and the most recent act and subject. Stroke width is 1 + 0.6 per message up to 4 messages; colour follows the latest act (`actColor`, `MemoryGraphPanel.tsx:483-494`: request sky, query lilac, propose lemon, agree and done mint, refuse coral, inform and anything else grey). Topic edges: one dashed grey line per agent-topic pair; there are no topic-to-topic edges.

**Topic extraction** (`extractTopics.ts`). Pure text heuristics on each agent's `memory.md`: candidates are `##` to `####` heading text and `**bold**` spans, with a leading `YYYY-MM-DD` prefix stripped (`:39-63`); normalised by removing inline markup and parentheticals, trimming trailing punctuation and lower-casing (`:44-52`); rejected when shorter than 3 or longer than 40 characters, in a stop list of generic words (`update`, `notes`, `todo`, `status`, `summary`, `plan`, `phase 1`, and others, `:31-36`), purely numeric, or lacking an ASCII letter (`:65-71`). A topic qualifies only when at least two distinct agents mention it (`:97`). Topics are sorted by number of agents then label and capped at 24 (`:100-102`, `buildGraph.ts:204`); the toolbar states `"showing {{shown}} of {{total}} topics"`. The `/[a-z]/` test means memory written entirely in a non-Latin script yields no topics.

**Layout algorithm** (`forceLayout.ts`). A dependency-free Fruchterman-Reingold integrator: nodes seeded on a phyllotaxis spiral by index (no randomness, `:35-44`); 320 fixed iterations (`:53`); ideal edge length `k = sqrt(area / n) * 0.55` (`:69`); pairwise repulsion `k²/d` (O(n²), `:83-99`); spring attraction `d²/k` times a per-edge strength (`:102-116`); centre gravity 0.045 times a per-node bias (`:71`, `:119-125`); step clamped by a temperature that cools to about 2% (`:76-77`, `:133`); positions clamped to a 28 px padding. The panel sets the bias to 2.4 for the orchestrator, 1.4 for pseudo nodes, 0.6 for topics and 1 for other agents, and edge strength to 0.35 for topic edges and 0.7 plus 0.06 per message up to 5 for message edges (`MemoryGraphPanel.tsx:100-108`). The layout is recomputed synchronously on the main thread only when the set of node and edge ids, the canvas size or the pins change, not on every poll (`:94-112`).

**Layout regions.** Toolbar: a `topics` toggle button, a `refresh` button (drawn with the gear icon, `:193-195`), and on the right either `"reading memory…"` or the topic count. Canvas: an SVG sized to the container by `ResizeObserver`, a dotted 32 px grid, edges, nodes, labels (agent labels cut to 16 characters, topic labels to 20). A legend at bottom-left lists `request`, `query`, `propose`, `agree/done`, `refuse`, `inform/topic` (`:422-445`).

**Interactions.**

| Gesture | Behaviour |
|---|---|
| Hover a node | Non-neighbours fade to 0.3 and unrelated edges to 0.12; a 240 px tooltip follows the cursor and flips up near the bottom (`:447-459`). Agent: name, status badge, `"{{count}} message links"`, and the first three meaningful lines of its memory cut to 200 characters, `"loading memory…"` while fetching, or `"No memory recorded yet."` (`:371-386`, `:521-528`). Topic: label and `shared by N agents`. Pseudo: `escalations to the human` or `broadcast to everyone`. |
| Hover an edge | `A → B` (or `←`, `↔`), `"{{count}} messages · last: {{act}}"`, and the last subject cut to 80 characters; for a topic edge `"{{a}} knows about “{{b}}”"` (`:403-420`) |
| Drag a node | Moves it and pins it at the drop position; the rest relax around it (`:129-160`). Pins are component state: lost on tab switch, and there is no unpin or reset. |
| Click an agent node (without dragging) | `onJumpToMemory(id)`: the Command Center selects that agent in the memory tab and switches to it (`:293`, `CommandCenterPanel.tsx:324`) |

There is no pan, zoom, search or act filter.

**States.** With no message edges and topics off, a hint at the top reads `No messages logged yet — the hive is quiet. Agents shown as roster.` (hardcoded English, `:346-351`). Read failures are swallowed.

**Differences from `MEMORY_GRAPH_SPEC.md`.**

- The spec's "Filter by act" chips (section 8) are not implemented.
- The spec's collapsible legend with node kinds (section 9) is a fixed, act-colours-only legend.
- The spec describes "stepped (non-bezier) edges" (section 7); edges are straight `<line>` elements.
- The spec calls for a `PixelPanel variant="inset"` container (section 9); the panel is a plain div.
- The spec lists `window.cth.hiveRegistry()` as a fallback roster (section 2); the implementation uses only `store.agents`.
- The spec says refresh "re-runs extraction"; memory is fetched once and never refreshed.
- The spec's edge type is "one edge per ordered (from,to) pair"; the code aggregates per unordered pair with a `dir` field. The visible result matches the spec's "one line with arrowheads at both ends".
- The topic tooltip shows a count, not "which agents mention it".
- Later additions (`TaskNode`, `task`/`mention` edges, `taskShown`/`taskTotal`) exist in the types but not in this panel.

**Accessibility.** Mouse only: nodes are SVG `<g>` elements with no `tabindex`, role or accessible name, so the jump-to-memory action and all tooltips are unreachable by keyboard or screen reader. Four strings are hardcoded English (`:350`, `:391`, `:398`) alongside the pseudo-node labels `broadcast` and `human` (`buildGraph.ts:183-184`).

### User journey: memory

1. To search what agents remember, click the pill at the floor's bottom-left, type a phrase and press Enter. If the pill says "Not set up", follow the button to Settings, Prerequisites.
2. To read one agent's memory file, open Michael's "memory" tab and pick the agent from the dropdown (documented with the Command Center).
3. To see who talks to whom, open "graph". Hover an agent for a preview of its memory; click it to jump to its memory file. Turn on `topics` to see subjects that at least two agents wrote about.

---

### Skills tab (`SkillsTab.tsx`, 359 lines)

**Purpose.** List the skills already installed for the coding agents and browse a public catalog. The header comment claims "Nothing here installs anything" and that the catalog only links out (`SkillsTab.tsx:8-10`); that is out of date. The tab has working `install` and `uninstall` buttons (`:119-144`).

**Scope limits.** There is no enable/disable toggle, no per-agent assignment, and no create or edit. Skills are discovered for the working directory passed in, which is the orchestrator's `cwd` (`CommandCenterPanel.tsx:328`).

**Data.**

- `window.cth.skillsLocal(agentCwd)` on mount (`:55-57`, `:71`); a failure yields an empty list. Each `LocalSkill` has `id`, `name`, `description`, `path`, `provider` (`claude`, `opencode`, `codex`) and `scope` (values seen in code: `project`, `bundled`; others unverified).
- `window.cth.skillsCatalog(force)` only the first time Browse is opened (`:59-74`), returning `{ skills, stale, error, fetchedAt }`. A thrown call shows an empty list with `"could not reach the catalog"`.

**Layout.** A control row: two mode buttons `Installed (n)` and `browse (n)`, a search box (`"Search installed skills…"` or `"Search the skills catalog…"`), in Browse mode a category `<select>` and a publisher `<select>` (each option with a count, sorted by count), and a `refresh` button that re-scans local skills or force-refetches the catalog (`:170-228`). Below, a scrolling list of rows.

Installed row (`:242-290`): name upper-cased, provider chip (`Claude Code`, `OpenCode`, `Codex`), scope chip (accent tone for `project`), description cut to 220 characters, the path in mono, then `open folder` (`window.cth.skillsReveal(path)`) and either `"ships with the app"` for bundled skills (removing one would be undone on the next spawn, `:264-270`) or `uninstall`.

Catalog row (`:311-342`): name, category and publisher chips, full description, `install` and `learn more` (`window.cth.openExternal(url)`). Above the list: `"{{count}} matching"` or `"{{count}} matching · showing the first {{shown}}"` plus `"curated by abubakarsiddik31/claude-skills-collection"`. Only the first 300 matches render (`:105-108`); there is no pagination or virtualisation.

**Actions.**

| Control | Effect |
|---|---|
| `install` | `window.cth.skillsInstall(url, name)`; per-row `installing…`, then the button reads `Installed` and is disabled, and the local list reloads. A refusal with a code (`too-many-files`, `too-large`, `file-too-large`, `too-deep`) is translated via `skillInstall.refused.<code>`; anything else shows main's English text (`skillInstallError.ts`). |
| `uninstall` | Two clicks, no modal: the first replaces the button with `"delete {{name}}?"` and `Cancel`; the second calls `window.cth.skillsUninstall(path)` and reloads (`:134-144`, `:271-284`). |

Search matches name or description, case-insensitive (`:76-83`). Filtering runs twice per render, once for the shown list and once for the total (`:97-117`).

**States.** `"Scanning…"`, `"No skills installed yet. Open Browse to see what is available."`, `"Nothing matches that search."`, `"Loading the catalog…"`, and a coral banner `"Showing a cached copy — {{error}}."` when the catalog is stale. Per-row errors render inline in coral.

**Gaps.** The mode buttons have no `aria-pressed` or tab roles; the search input and selects have no labels (the publisher select has not even a `title`). The catalog's installed state is tracked only in the session's `action` map, so a skill installed earlier still shows `install`. Installing gives no choice of scope or target engine in the UI (where main installs it: unverified from this slice).

### Temps tab (`WorkersTab.tsx`, 177 lines)

**Purpose.** Shows the ephemeral workers the orchestrator starts for one job each (Slack-triggered: fresh worktree, do the job, reply in thread, tear down) and the worktrees kept after teardown (`WorkersTab.tsx:6-12`). The UI calls them "temps"; the code and IPC call them workers.

**Data.** `window.cth.listWorkers()` on mount and every 2 s (`:20`, `:73-81`), returning `{ live, preserved, maxWorkers }`; failures are ignored. `maxWorkers` falls back to 4 in the UI (`:92`).

**Layout.**

1. `Live temps` heading with `"<live> / <max>"`, and the intro `"Temps {{godName}} starts for one job each. They run to completion, reply in the thread, then tear down."` (`:96-105`). If no orchestrator is on the roster the name falls back to the hardcoded `the orchestrator` (`:69`).
2. One card per live worker (`:113-148`): a status badge `working` (green) or `stopping` (dark), the name, a `slack` chip when it replies to a Slack thread, a `stop` button, and a mono meta row: worker id, `"base: <branch>"`, `"up <age>"`, `"idle <age>"` or `"pty gone"`, and `"tokens <n>"` followed by `/ <cap>` or `· uncapped`. Ages and token counts are formatted by local helpers (`relAge`, `fmtTokens`, `:22-36`) that emit `s`/`m`/`h`/`d` and `k`/`M` suffixes without translation.
3. `Preserved worktrees (n)`, only when non-empty (`:153-173`): intro `"Finished temps whose worktree held unintegrated work. Kept, never discarded automatically, and reclaimed once the work lands in its base branch."`, then per worktree the worker id, path, base branch and `"kept <age> ago"`. These rows have no actions; deletion is done in Settings, Worktrees.

**Actions.** `stop` calls `window.cth.stopWorker(workerId)` with no confirmation; the button reads `stopping…` and stays disabled, then the list refreshes. A rejected call is swallowed; the comment says the outcome is "surfaced by the row vanishing or not" (`:83-88`). The local `stopping` flag is never cleared, so after a failed stop the button stays disabled until the tab is remounted.

**States.** `"No temps running right now."`. No loading state.

---

### Worktrees panel (`WorktreesPanel.tsx`, 207 lines)

**Where.** Settings, General section, above the Danger Zone (`WorktreesPanel.tsx:6`, `SettingsModal.tsx:1209`). It is not a Command Center tab.

**Purpose.** Lists every folder the app created for an isolated agent or a temp, with project, branch, age, size and what it still holds, and a guarded delete. It cannot create, merge, open or check out a worktree.

**Data, loaded at three speeds** (`:8-17`, `:57-80`):

1. `window.cth.listOwnedWorktrees()` returns the rows at once; they are sorted by `sortWorktreeRows` (`src/shared/worktreeList.ts`).
2. Then, three rows at a time (`PARALLEL = 3`, `:33`), `window.cth.worktreeWork(path)` (a git status per checkout) followed by `window.cth.worktreeSize(path)`; each row fills in as its answer lands.
3. A generation counter (`run`) discards answers for an older load (`:55`, `:60`, `:63`, `:71`, `:74`).

If the preload lacks `listOwnedWorktrees`, or the call fails, the list is shown as empty (`:59`, `:79`): a read failure is indistinguishable from "no worktrees".

**Layout.** Heading `Worktrees` with a `Refresh` button; the description `"Every isolated agent and every temp works in its own copy of the project. The app removes a copy once its work has landed, and keeps one a crashed agent left unsaved work in. The rest stay here and use disk until you delete them."`; a total line `"n folders · X in all"` or `"X so far, d of n measured"`; then one card per row (`:141-203`):

- Name (full path in the tooltip); project folder name, branch or `"no branch"`, and age (`"made today"`, `"1 day old"`, `"n days old"`).
- Size, `"measuring"` until known, blank when unmeasurable.
- State line: `"An agent is running here"` when live; `"Not a worktree of any project. Remove it by hand if you do not need it."`; `"Checking what it holds"`; or the work lines from `worktreeWorkLines` (`"Nothing unsaved"`, `"n uncommitted files"`, `"n commits not in <base>"`, `"n commits on no other branch"`, `"Could not read what it holds"`), risky ones in the blocked colour.
- A destructive `Delete` button, disabled when an agent is running there (tooltip `"An agent is running in this folder. Stop the agent first."`), when it is not a worktree (tooltip `"The app only deletes worktrees it can hand back to git."`), while another delete is in flight, or while this row is confirming.

**Delete flow** (`:84-107`, `:179-200`). `Delete` opens an inline confirmation in the card, not a modal. Its text depends on what is known: `"The app has not finished reading this folder. If it holds work you will be asked again."`, `"Nothing in this folder is unsaved. Delete it?"`, `"The app could not read what this folder holds. Anything uncommitted in it will be lost for good."`, or the specific loss (`"n uncommitted files will be lost for good."` and/or `"n unmerged commits stay on the branch <branch>. Only the folder goes."`). The buttons are `Delete folder` (clean) or `Delete anyway` (holds work), and `Keep it`. Confirming calls `window.cth.removeOwnedWorktree(path, confirmed)`, where `confirmed` is true only when the warning on screen named work that will be lost. Main re-checks everything and can answer:

| Reply | UI |
|---|---|
| `ok` | Row removed |
| `needs-confirm` (it holds work the warning did not name) | The row's work is updated from the reply and the confirmation is shown again |
| `live` | Row marked live, confirmation closed |
| `git-failed` | `"Git would not remove it: {{error}}"` |
| anything else | `"This folder is not one the app may delete."` |

A thrown call shows the raw error string.

**RTL handling.** Sizes are wrapped in LRI/PDI isolates so "1.1 GB" does not reorder in an Arabic line (`:28-30`), and each fact in a dot-joined line is its own `unicode-bidi: isolate` run (`:35-42`). The component uses logical `textAlign: 'end'`.

**Gaps.** The confirmation takes no focus and has no Escape handling. The list is read once per mount; it does not poll. Plural handling is done by choosing between `...One` and `...Many` keys in code (`:126`, `:189-190`) rather than i18next plural forms.

---

### History view (`HistoryView.tsx` 351 lines, `historyModel.ts` 133)

**Purpose.** An agent's conversation read from the engine's own session record rather than from terminal scrollback, which resize repaints and replays pollute (`HistoryView.tsx:18-30`). It is read only. There is no session list, no session picker, no search, no copy or export button and no resume action: it shows the current session's transcript for the selected agent.

**Data.** `window.cth.historyPage({ agentId })` for the tail, `{ agentId, before: start }` for an older page, `{ agentId, after: end }` for new turns (`:168-210`, `:237-253`). The file is identified by agent id only. Supported engines are `claude`, `codex` and `antigravity`, displayed as `Claude Code`, `Codex`, `Antigravity` (`:37`, `src/shared/history.ts:18`). Constants in `src/shared/history.ts:74-81`: default page 150 items, max page 400, text cut at 4000 characters, tool lines at 240, and at most 600 items retained in the renderer.

**Window model** (`historyModel.ts`). The renderer holds one contiguous byte window `[start, end)` of the transcript:

- A tail page replaces everything and marks the window `live` (`applyTail`, `:60-73`).
- Following appends and trims the oldest items past the cap (`applyNewer`, `trimOldest`, `:41-48`, `:82-86`).
- Paging older prepends and, past the cap, trims the newest items; the window stops being `live` and following pauses until "Jump to latest" (`applyOlder`, `trimNewest`, `:51-57`, `:76-79`).
- Trimming cuts at transcript-line boundaries so no item repeats or is skipped.
- A page for a different file, a reset, or a non-adjacent offset returns `'reload'`, and the view reloads the tail (new session or rotated thread).

**Polling.** Every 2 s (`POLL_MS`, `HistoryView.tsx:33`, `:237-253`): if no file is known yet, retry the tail; if the window is not live, do nothing; otherwise fetch after `end`. A `busy` ref prevents overlapping requests.

**Rows** (`HistoryRow`, `:42-91`).

| Kind | Rendering |
|---|---|
| `user` | Box with a sky `PROMPT` chip, HH:MM:SS clock, text `pre-wrap` and selectable |
| assistant | Same box with a mint `REPLY` chip |
| `tool` | One mono line, `›` then the text, forced `dir="ltr"`, ellipsised |
| `system` | A horizontal rule with the words in the middle; the markers `Conversation compacted` and `Context compacted` are shown as the translated `"Conversation compacted"` (`:38-39`, `:53`) |

Truncated text ends with `"(cut short)"`. Text is plain, not markdown. Clocks use local time via `clockOf` (`historyModel.ts:120-125`); the full date is in the `title`.

**Layout.** A scroll container; at the top either `"Start of this session"` or a `Load older` button (disabled while loading); the virtualised rows; a sticky `Jump to latest` button when not following; and a footer `"Read only, from {{engine}}'s own record of this session."` (`:107-138`, `:344-348`).

**Virtualisation and scroll behaviour.** Only rows within the viewport plus 400 px overscan are mounted (`visibleRange`, `historyModel.ts:101-117`); heights are measured after each render and estimated at 44 px until then (`HistoryView.tsx:34`, `:267-299`). The view sticks to the bottom only while within 24 px of it (`STICK_PX`). Loading older content records the first visible row and its offset and restores it after the prepend, holding the anchor up to 1.5 s (`:197-201`, `:277-292`). `Jump to latest` scrolls down if the window is live, else reloads the tail (`:213-223`).

**Bug workaround.** `overflow-anchor: none` on the scroller: the browser's own scroll anchoring fought the layout effect that feeds `scrollTop` back into the virtual window, producing a render loop React aborted, which unmounted the app (`:323-327`). `AgentDetailPanel.tsx:282-287` additionally wraps the view in an `ErrorBoundary` with `recover="remount"`.

**States** (`historyModel.ts:128-133`, `HistoryView.tsx:112-113`): `"Nothing yet. History appears after the agent's first reply."` (no agent, no transcript, or an empty file); `"This engine keeps no record the app can read. The terminal is the only history."` (unsupported provider); `"History could not be read. The app tries again in a moment."` (read failure with nothing shown). While the first load is in flight the area is blank.

**Accessibility.** Rows have no list or log role; new turns are not announced. Kind is conveyed by a text chip, not colour alone.

---

### Git tab (`GitTab.tsx` 266 lines, `git/CommitGraph.tsx` 212, `git/graph.ts` 79)

**Purpose.** A read-only view of the selected agent's working directory. There is no staging, commit, push, pull, fetch, checkout, diff or discard anywhere in this tab. (The IDE panel has its own source-control panes, documented with the IDE.)

**Data.** On mount and every 4 s (`GitTab.tsx:82-88`): `window.cth.gitIsRepo(cwd)`, then in parallel `gitBranch(cwd)`, `gitStatus(cwd)`, `gitLog(cwd, 100)`, `gitBranches(cwd)` and `gitAheadBehind(cwd)` (`:57-80`). That is six git invocations every 4 s per open tab. Each reply is either data or `{ error }`; the first error is shown in a coral banner (`:138-146`). The poll sets `loading` each time, so the `refresh` button flickers to `...` every 4 s.

**Layout.**

1. Header (`:111-136`): a chip with the branch name, `—`, or `DETACHED HEAD`; when an upstream exists, `"↑ <ahead> ↓ <behind> · <upstream>"`; a `refresh` button.
2. `status` section (`:151-164`): groups `staged`, `changes` and `untracked`, hidden when empty. Each row shows the one-letter code coloured by kind (M lemon, A mint, D coral, R lilac, `?` grey), the path in mono (full path in the tooltip), a word (`modified`, `added`, `deleted`, `renamed`, `untracked`, `unmerged`), and a button that copies the path (`:221-266`). All groups empty: `"working tree clean"`.
3. `branches` section (`:167-192`): local branches as chips (the current one on lemon), remote branches with a lilac dot. Display only; not clickable.
4. `log` section (`:195-199`): `CommitGraph`, or `"no commits yet"`.

**Commit graph** (`CommitGraph.tsx`). Hand-rolled after the `commit-graph` npm package proved unusable in a resizable sidebar: fixed 4rem absolute rows that overlapped, a fixed 500 px graph width, hashed class names, and no commit subject (`CommitGraph.tsx:4-25`). Now each commit is one 24 px row: short SHA, subject (the only part that ellipsises), the first ref as a chip (lemon when it ends with the current branch name), `+n` for further refs, and a relative time (`s`, `m`, `h`, `d`, `mo`, untranslated). A pointer-transparent SVG rail on the left draws lane lines and dots. Lanes come from `layoutGraph` (`graph.ts:25-69`): commits are walked top to bottom, each takes the lane expecting it or the leftmost free lane, the first parent continues in that lane and other parents take fresh lanes. Lanes beyond the sixth are clamped into the last one (`MAX_LANES = 6`, `CommitGraph.tsx:49-52`); a parent outside the 100-commit window is drawn as a faded line to the bottom edge (`:112-122`). In this tab rows are not clickable (`onCommitClick` is not passed, `GitTab.tsx:196`); the IDE passes it (`ide/GitPanes.tsx:122`).

**States.** Not a repository: `"Not a git repo."` and `"Run git init in the agent's terminal."` (`:90-101`). Before the first reply (`isRepo === null`) the frame draws with empty sections. A thrown IPC call is not caught (only `finally`), so it becomes an unhandled rejection.

**Gaps.** The copy-path button uses the folder icon and has only a `title` for its name (`:252-261`). `git/CommitGraph.tsx` rows are `<div onClick>` with no keyboard access when clickable. `GitCommit`, `GitStatusEntry` and `GitStatus` are re-declared locally (`GitTab.tsx:8-18`).

---

### Files tab, file tree and code editor

**`FilesTab.tsx` (98 lines) is dead code.** Nothing imports it (verified by grep; `FileTree.tsx:29` calls it "the dead FilesTab"). It would render a `FileTree` (default 200 px, draggable 140 to 420 px) beside a `CodeEditor`, with copy-path and "open in IDE" (`store.openFileInIde(cwd + '/' + rel)`). It also contains a no-op effect that only removes listeners it never added (`FilesTab.tsx:21-37`) and joins paths with `/` regardless of platform (`:10-12`). `docs/screenshots/classic/command-center.png` and `messages.png` show no "files" tab on either panel.

**`CodeEditor.tsx` (284 lines)** is consequently unreachable too (its only consumer is `FilesTab`). It is the CodeMirror 6 editor (`@uiw/react-codemirror`), and its existence is the reason the app ships two editor libraries: this small sidebar editor in CodeMirror, and Monaco inside the IDE panel. What it does:

- Language support by extension: TS/TSX/JS/JSX/MJS/CJS, JSON, Markdown, Python, HTML, CSS, YAML; anything else is plain text (`:80-91`).
- Theming entirely through `var(--cth-*)` CSS variables, because CodeMirror emits real stylesheet rules; only the five syntax hues are literal, with light and dark sets (`:17-60`). The comment records a shipped bug where the editor stayed light in dark mode (`:24-26`).
- Load: `window.cth.readFile(root, relPath)` on path change (`:115-139`). Save: `window.cth.writeFile(root, relPath, content)` from the `save` button or Cmd/Ctrl+S; the button cycles `save`, `...`, `saved` (1.2 s), `err` (4 s) (`:143-168`, `:229-236`). A dirty file shows ` •` after its name.
- No autosave, no unsaved-changes guard when switching files (the new file simply replaces the buffer), no detection of on-disk changes, autocompletion off (`:266`).
- The Cmd/Ctrl+S listener is on `window`, so it would fire regardless of focus, and it matches lowercase `s` only (`:159-168`).
- A save error replaces the editor body with the error text, hiding the unsaved content until another file is opened (`:150-154`, `:253-254`).
- Every string is hardcoded English: `No file open`, `Pick a file from the tree to view it here.`, `copy path`, `save`, `saved`, `err`, `loading…`, `Save (Cmd-S)`, `Open in the IDE`.

**`FileTree.tsx` (548 lines)** is live inside the IDE (`ide/IdePanel.tsx:1079`). It has two render modes selected by the `dense` prop: the IDE's 24 px rows with `ideIcons` glyphs, chevrons, git letters and an accent bar, and the legacy mode with `▸`/`▾` carets and a per-row `Copy` button that only the dead `FilesTab` used (`:46-73`, `:337-413`).

- **Data.** `window.cth.listDir(root, rel)` per directory, lazily on first expand (`:140-151`, `:208-229`). `.git` and `node_modules` are always hidden (`:90`); there is no `.gitignore` awareness and no setting. Order is whatever main returns. Subtrees are kept when a folder is collapsed, so reopening is free.
- **Props that drive it.** `badges` (path to git letter, drawn at the row's end; a closed folder containing changes shows a dot), `showTimes` (last-modified time for folders without git: the time today, else the day, `:76-82`), `collapseNonce` (collapse everything), `refreshNonce` (re-read the root keeping open folders open) (`:61-72`, `:203-206`).
- **File operations.** Optional, supplied by the caller as `ops` (`:37-44`): the tree owns the gesture, the caller owns the IPC. Right-clicking a row, or the empty space below the tree for the root, opens a context menu: `New file`, `New folder`, and for non-root rows `Rename`, `Copy path`, `Move to Bin` (`:458-483`). New and rename show an inline `NameInput` in the tree (`:512-548`): Enter commits, Escape cancels, and losing focus also cancels; rename selects the stem, not the extension. After an operation only the affected directory is re-read, preserving open folders (`:179-201`); a new file is opened at once (`:266-268`). `Move to Bin` runs immediately with no confirmation, on the reasoning that the label says it goes to the OS bin (`:41-43`). Errors show in coral on the row.
- **Menu placement.** The menu is measured before paint and moved so it stays inside the window (`placeMenu`, `:115-125`). It closes on any outside mousedown, Escape or window resize (`:231-245`); the comment also mentions scrolling but no scroll listener is attached.
- **Accessibility.** Rows are `<div onClick>` with no `tabindex`, no `role="tree"`/`treeitem`, no `aria-expanded`, and no arrow-key navigation, so the tree cannot be operated by keyboard. The context menu has `role="menu"`/`menuitem` but is opened only by right-click, takes no focus and has no arrow-key handling. `fmtSize` (`:84-88`) is unused.

---

### Slice problems

**Dead and misleading code**

1. `FilesTab.tsx` and, through it, `CodeEditor.tsx` are unreachable, yet they keep CodeMirror and seven language packages in the bundle (`CodeEditor.tsx:3-13`) alongside Monaco. `FileTree.tsx` carries a whole second render mode for the dead consumer (`FileTree.tsx:371-413`).
2. `dismissAllOpenQuestions`, `declineOpenQuestion`, `answerOpenQuestion`, `dismissOpenQuestion`, `withAnswer` (`askMeActions.ts`), `askMeBulk.ts`, `AskAnswered` and `useAskAnswer` (`AskChoices.tsx:106`, `:359`) have no caller in this renderer. Users get no "dismiss all" and no "decline with reason".
3. `SkillsTab.tsx:8-10` says nothing installs anything; the tab installs and uninstalls (`:119-144`). `TasksKanban.tsx:557-571` keeps three unused style constants; `FileTree.tsx:84-88` an unused `fmtSize`; `buildGraph.ts:41-50` a `TaskNode` kind the panel cannot draw.

**Polling everywhere, no shared data layer**

4. Three independent 5 s polls of the same `hiveTasks()` file with three different parsers: `TasksKanban.tsx:203`, `TaskDetailOverlay.tsx:26` (both `parseTasks`) and `AskMeTab.tsx:34-39` (its own unnormalised `parse`). The comments describe a ledger that reached 440 KB (`askMeOrder.ts:5`). Other timers: inbox 3 s (`ThreadsPanel.tsx:67`), log 5 s (`MemoryGraphPanel.tsx:44`), workers 2 s (`WorkersTab.tsx:20`), history 2 s (`HistoryView.tsx:33`), git 4 s with six commands (`GitTab.tsx:85`). A rebuild should push change events from main into one store and derive views from it.
5. Read failures are swallowed almost everywhere (`TasksKanban.tsx:204`, `AskMeTab.tsx:67`, `ThreadsPanel.tsx:64`, `MemoryGraphPanel.tsx:40`, `WorkersTab.tsx:74`, `WorktreesPanel.tsx:79`). A broken hive looks identical to an empty one. Only History and Git have an error state.
6. No loading states: Threads flashes its empty text before the first read; the board, Ask Me and Temps draw empty.

**Unhandled failures**

7. `ThreadsPanel.tsx:73-81` (reply), `MemoryPanel.tsx:46-53` and `:55-65` (toggle, model, search) and `GitTab.tsx:57-80` have no `catch`. `WorkersTab.tsx:83-88` swallows a failed stop and leaves the button disabled for good.
8. `AskMeTab.tsx:173-178` restores a card after a failed dismiss with no message.
9. `CodeEditor.tsx:150-154` hides unsaved content behind the error text on a failed save.

**Destructive actions without confirmation or undo**

10. Board card `✕` deletes a task from the ledger in one 16 px click (`TasksKanban.tsx:355-367`); `stop` on a temp (`WorkersTab.tsx:129-134`); `Move to Bin` in the tree (`FileTree.tsx:480`). Skills (two-click) and Worktrees (inline confirm naming the loss) show the better pattern, but each is built separately.

**Discoverability and missing capability**

11. The board cannot create, edit, reorder or drag cards; `assign` does not assign, it pre-fills another tab's text box (`TaskDetailOverlay.tsx:58-68`). The hint that explains this is small grey text (`TasksKanban.tsx:248-250`).
12. The `?` on a card and the `AWAITING YOUR ANSWER — ASK ME TAB` line tell the user to go to another tab instead of linking there or letting them answer in place (`TasksKanban.tsx:345-352`, `:482-484`).
13. Tabs are split by agent type: Michael has no History, Git or Messages; other agents have no Tasks or Ask Me. Worktree deletion is in Settings while preserved worktrees are listed, without actions, in Temps (`WorkersTab.tsx:153-173`).
14. Two things are called "memory": the floor pill (search and on/off) and the Command Center tab (file viewer plus the same search). The graph caches memory text for the component's life (`MemoryGraphPanel.tsx:49-68`).
15. Threads show only received messages, address the reply to the last sender rather than the open agent, show raw ids such as `god`, and render bodies as plain text cut at 120 characters (`ThreadsPanel.tsx:73-81`, `:120-125`).
16. The Git tab is display only while polling six commands every 4 s; branch chips look clickable and are not.
17. History has no search, copy, export or session picker.

**Accessibility gaps**

18. The task detail overlay is a modal with no `role="dialog"`, no focus trap, no focus restore and no Escape (`TasksKanban.tsx:399-409`). The memory pill panel and the worktree confirmation likewise take no focus.
19. Mouse-only surfaces: the whole memory graph (`MemoryGraphPanel.tsx:286-295`), the file tree and its context menu (`FileTree.tsx:338-351`, `:458-483`), commit rows when clickable (`CommitGraph.tsx:157-160`).
20. Toggles without state semantics: thread headers (`ThreadsPanel.tsx:100-108`), Skills mode buttons (`SkillsTab.tsx:174-179`), the graph `topics` toggle (`MemoryGraphPanel.tsx:461-475`), memory model cards (`MemoryPanel.tsx:172-192`). Ask options have radio roles but no arrow-key behaviour or group label (`AskChoices.tsx:67-76`).
21. Unlabelled inputs relying on placeholders: Ask Me textarea, thread reply, memory search, skills search and selects.
22. Small targets: 16 px card dismiss, 18 px ask dismiss, icon-only copy-path in Git.

**Internationalisation leaks**

23. Hardcoded English: every string in `CodeEditor.tsx`; `MemoryGraphPanel.tsx:350`, `:391`, `:398`; `buildGraph.ts:183-184`; `(untitled)` (`TasksKanban.tsx:142`); `the orchestrator` (`WorkersTab.tsx:69`); the dispatch seed (`TaskDetailOverlay.tsx:64-65`); time and size suffixes in `WorkersTab.tsx:22-36` and `CommitGraph.tsx:57-64`; `'Re: '` (`ThreadsPanel.tsx:78`). The answer and decline notices are English by design since agents read them (`askMeActions.ts:64-78`).
24. Plurals are chosen by hand between `...One`/`...Many` or `...Plural` keys (`AskMeTab.tsx:300-302`, `:313-315`, `WorktreesPanel.tsx:126`, `:189-190`) instead of i18next plural rules, which is wrong for languages with more than two forms (Arabic is shipped). `kanban.count` is `"{{count}} tasks"` with no singular.
25. "Ctrl+Enter" is in the placeholder on macOS too (`askMe.answerPlaceholder`); topic extraction requires ASCII letters (`extractTopics.ts:69`).

**Code structure**

26. All styling is inline style objects repeated per file; each file re-declares its own chip, button, row and section styles (`SkillsTab.tsx:146-165`, `WorkersTab.tsx:38-49`, `GitTab.tsx:205-219`, `MemoryGraphPanel.tsx:530-541`). Hover effects are done by mutating `style` in mouse handlers (`TasksKanban.tsx:365-366`).
27. Types are re-declared in the renderer instead of shared (`HiveTask`/`HumanQA` in `TasksKanban.tsx:12-73`, git types in `GitTab.tsx:8-18`, `DirEntry` in `FileTree.tsx:8-13`), while other files import from preload (`SkillsTab.tsx:16`) or derive from `window.cth` (`ThreadsPanel.tsx:9`, `WorkersTab.tsx:16-18`): three conventions for one problem.
28. `TasksKanban.tsx` is the kanban, the type definitions, the ledger parser and the detail modal in one file, and Ask Me imports its types and predicates from it (`AskMeTab.tsx:6`).
29. The Ask Me not-sent and stranded-draft logic is spread over `AskMeTab.tsx:90-113` and `AskChoices.tsx:121-269` with side effects inside "take" functions that must be called outside state updaters; an effect lists `notSent` as a dependency while also setting it (`AskMeTab.tsx:104-112`). It exists because the UI edits a polled snapshot of a file another process rewrites. A rebuild should give each ask a stable id and version so answering is a compare-and-set, which removes `askRef`, `picksKey`, the `nth` fallback and most of this recovery code.
30. One test in the slice asserts source text with regular expressions (`test/askme-order.test.cjs:60-70`), which breaks on harmless reformatting and verifies nothing about behaviour.
31. The force layout runs 320 O(n²) iterations synchronously on the UI thread on every structural change, resize or pin (`forceLayout.ts:53`, `MemoryGraphPanel.tsx:99-112`); each drag-drop re-runs it.


---

## 7. Reference: integrations and triggers

### D.0 Where integrations and triggers live (two surfaces, one data set)

Paths below are relative to the repo root; `C/` abbreviates `src/renderer/src/components/`.

There are two separate UI surfaces over overlapping data, built at different times with different save models:

| Surface | Where | Save model | Contents |
|---|---|---|---|
| **Integrations screen** | Settings modal, section `Integrations` (`C/SettingsModal.tsx:71,74,1134`). The modal widens from 840 px to 1120 px for this section (`C/SettingsModal.tsx:1268`) and hides its own footer (`C/SettingsModal.tsx:1244`). | Staged draft; nothing is written until the pane footer **Save** (`C/integrations/IntegrationsScreen.tsx:22-26`). | Slack, inbound webhooks, GitHub, service connections (REST presets + custom API), AI provider keys, custom secrets, per-item activity feed. |
| **Triggers tab** | Command Center (Michael selected) tab `triggers`, label "triggers" (`C/CommandCenterPanel.tsx:61,316`). | Write-on-click / optimistic, per control. | Schedules, context rules (compact / clear / clear-on-switch), webhooks. |
| **Trigger History tab** | Command Center tab `trigger-history`, label "history" (`C/CommandCenterPanel.tsx:62,317`). Hidden until at least one webhook exists (`src/renderer/src/store/store.ts:1432-1434`, `C/CommandCenterPanel.tsx:83-88`); if the last webhook is deleted while on it the panel jumps to `terminal` (`C/CommandCenterPanel.tsx:85-87`). | Immediate. | Ledger of inbound webhook messages and replies; approve/reject held messages. |

Webhooks are the overlap: the same `WebhookTrigger[]` is edited in Settings > Integrations and in Command Center > Triggers > WEBHOOKS. See D.9 for how the two stay in sync and where they do not.

**Doors into Integrations.** `App` listens for the window event `cth:open-integrations` (`INTEGRATIONS_EVENT`) and opens Settings on the Integrations section (`src/renderer/src/App.tsx:211-216`). `openIntegrations(item?)` stores the wanted item key in a module variable and dispatches that event (`C/integrations/integrationsNav.ts:8-17`); the screen peeks it for its initial selection and tab (`C/integrations/IntegrationsScreen.tsx:148-149`), clears it on mount (`:153`), and listens for the event again while already open (`:344-348`). **No renderer file calls `openIntegrations()`** (grep over `src/renderer/src` finds only its definition), so in practice the only door is Settings > nav row "Integrations"; the deep-link mechanism is unused code.

Screenshot: `docs/screenshots/classic/triggers.png` shows the Command Center with the `triggers` tab active (lemon fill) in a three-row tab grid (terminal, monitor, tasks, ask me / triggers, history, memory, graph / activity, skills, temps). Under the intro line "Everything that can start work without you typing." are three stacked cards: SCHEDULES (open, chip "1 of 2 on", two rows: a "♥ beat" Floor heartbeat row switched "off" and a "weekdays at 09:00 (America/New_York)" row switched "on" with "→ Researcher · fired 2m ago · next in 22h", each with a one-line mono preview of its prompt, then an "add a schedule" button); CONTEXT (collapsed, chip "Compact"); WEBHOOKS (open, chip "1 · offline", one row "Support form / strict · server offline / off", "add webhook" button and the hint "A new endpoint starts switched off…"). There is no screenshot of the Settings Integrations screen in `docs/screenshots/`.

---

### D.1 Integrations screen: frame, tabs, list

**Component:** `IntegrationsScreen` (1036 lines, `C/integrations/IntegrationsScreen.tsx`). Pure rules are split out: `integrationsModel.ts` (item keys, state codes, search, selection), `integrationsHub.ts` (kinds, ordering, GitHub helpers), `integrationsStore.ts` (last Test verdict per connection, in memory only).

**Layout** (fixed height `min(680px, 72vh)`, `IntegrationsScreen.tsx:416`):

1. **Hub tabs** (`role="tablist"`, three `role="tab"` buttons with `aria-selected`, `:514-534`): "Apps and services", "AI providers", "Keys and secrets".
2. **Kind cards** (Apps tab only, `:418-423`): two `aria-pressed` toggle buttons that filter the list. "Events coming in" / "Something happens outside, and your office wakes up to handle it." and "Agents can use" / "Your agents act in other services, with a sign in or an API token.", each with a count "{{n}} on" (rows whose tone is not `off`, `:388`). Pressing the active card clears the filter.
3. **Two-column body** (`:435`): list `<aside>` on the left (300 px; 256 px under 980 px width; 220 px under 720 px, `:393-395`, measured with a `ResizeObserver`, `:1024-1036`), picked item `<section>` on the right. The Keys tab and the AI-providers overview have no list; the pane takes full width (`:424-433`).
4. **Pane** (`PaneFrame`, `:941-990`): optional back button, header (40 px logo, name, status badge, one meta line, optional header control), scrolling page, a collapsed `<details>` "Activity", and a footer with status text, **Discard** and **Save**.

**List contents (Apps tab).** Search input (placeholder and aria-label "Search apps and services", `:440`). Then sections with a small-caps heading and a count of rows that are on:

- **"Custom APIs"**: the blank form row "Custom API integration" first, then connections made from it, then anything else custom (`:296-302`).
- **"Presets"**: set-up rows first, then presets not yet added. Not-added order is fixed: slack, github, linear, jira, monday, notion, confluence, stripe, sentry, hubspot, razorpay (`C/integrations/integrationsHub.ts:23,26-35`). Presets come from `integrationsClient.listTemplates()`; the template ids in `src/shared/integrations.ts:429-547` are github, my-api, linear, monday, jira, notion, stripe, confluence, sentry, hubspot, razorpay. The GitHub and git-credential templates are folded into one "GitHub for git and gh" row (`IntegrationsScreen.tsx:145,210-220`). Slack sits here as "Slack app"; it counts as connected once `slackEnabled` is true or a bot token is saved, judged on saved config so typing a token does not move the row (`:171-174`).
- **"Webhooks"**: one row per inbound webhook, then an "Add a webhook" row (`:455-461`). Hidden when the "Agents can use" filter is on (`:386`).

Each row (`ItemRow`, `:554-583`) is a button with `aria-current` when selected: logo tile, name, one grey line, optional `PixelBadge`. Line and badge come from state codes:

| Item | Codes -> badge text | Source |
|---|---|---|
| Slack | off "Off", needs "Needs setup", events "Needs events", live "Live", down "Not connected", starting "Starting" | `integrationsModel.ts:79-89` |
| Webhook | unsaved "Not saved", off "Off", creating "Starting", ready "On", failed "Needs a look", removing "Removed on Save" | `integrationsModel.ts:93-96`, `src/shared/inboundWebhook.ts:77-87` |
| Connection | off "Off", needsKey "Needs a key", failed "Needs a look", passed/ready "On" (GitHub says "Connected"), removing "Removed on Save" | `integrationsModel.ts:100-119`, `IntegrationsScreen.tsx:212-236` |
| Key | saved "Saved" badge; unset has no badge (line "Not set"); pending "Not saved" | `IntegrationsScreen.tsx:239-259` |

Search matches every query word against the row's name, line and badge text, case-insensitive (`integrationsModel.ts:129-134`, `IntegrationsScreen.tsx:382`). Empty result: "Nothing matches." (`:462`), but only when the webhook section is also hidden, because that section always shows its "Add a webhook" row (`:387`).

**Initial selection** (`pickItem`, `integrationsModel.ts:141-146`): the item a door asked for, else the first row that "needs a look" (Slack needs/events/down, webhook failed, connection needsKey/failed), else the first row. Set-up rows are ordered first so a first visit opens on something connected (`IntegrationsScreen.tsx:303-310`). With nothing to show: "Pick an integration on the left." (`:412`).

**Data read.**

| Data | Call | Refresh |
|---|---|---|
| Slack bridge status | `window.cth.slackStatus()` | every 5 s (`IntegrationsScreen.tsx:123-128`) |
| Connections + templates | `integrationsClient.list()` / `.listTemplates()` -> `window.cth.integrationsList` / `integrationsTemplates` (`src/renderer/src/integrations/registryClient.ts:129-136`) | on mount and after each Save (`reload`, `:129-143,354`) |
| Provider key presence | `window.cth.providerKeyHas(id)` per backend | same |
| Custom secret names | `window.cth.customSecretList()` | same |
| Webhooks | store `webhookTriggers`, `listWebhooks()`, `window.cth.onWebhooksChanged` | live (`C/settings/InboundIntegrations.tsx:57,70-77`) |
| Webhook server status / URLs | `webhooksStatus()` | every 2 s (`InboundIntegrations.tsx:78-85`) |
| Agents (for "who answers") | store `agents` | live |
| Last test verdicts | `useConnTests()` | in-memory, lost on app restart (`C/integrations/integrationsStore.ts:1-25`) |

All list reads swallow errors into empty arrays (`IntegrationsScreen.tsx:137-141`); there is no loading indicator and no error state for the list itself.

`registryClient.ts` falls back to an in-memory mock when `window.cth.integrationsList` is absent (`registryClient.ts:76-80,94-124`). Its header comment still says the preload bridge "is NOT landed yet" (`:10-19`); whether that is stale was not checked against preload (unverified, outside this slice).

---

### D.2 The staged-save model (Integrations only)

One `SettingsDraft` per screen instance (`IntegrationsScreen.tsx:103-106`, `C/settings/draftStore.ts`). It holds two kinds of change:

- **config fields**: `draft.stage({key: value})`; all sent in one `window.cth.updateConfig(patch)` (`IntegrationsScreen.tsx:353`).
- **tasks**: `draft.setTask(id, fn)` for anything that is not a plain config field; run after the config write, in insertion order (`draftStore.ts:111-136`).

Task ids in this slice: `slack:apply` (`C/settings/ConnectionsSection.tsx:97`), `webhooks:save` (`InboundIntegrations.tsx:43`), `conn:<id>` and `conn-remove:<id>` (`C/settings/ServiceConnections.tsx:63-64`), `key:<backend>` (`C/settings/providerKeys.ts:21`), custom-secret task ids from `@shared/customSecrets`.

**Footer** (`IntegrationsScreen.tsx:976-987`): idle text "Nothing saves on its own. Press Save to apply changes."; dirty shows a yellow dot and "Unsaved changes"; after save "Settings saved." in green or the error in red. Buttons "Discard" and "Save" ("Saving…" while busy), both disabled when clean.

**Save failure.** A failed task stays in the draft so Save can be pressed again (`draftStore.ts:26-31,127-134`). The footer shows only the first error: "Saved, except one change: {{error}}" (`IntegrationsScreen.tsx:355-357`). A failed config write aborts before any task runs (`draftStore.ts:114-118`).

**Discard** resets the draft, bumps `paneGen` so the pane remounts and forgets typed text, and deselects an item that only existed as a draft (`IntegrationsScreen.tsx:366-372`).

**Leave guard.** Switching item, switching hub tab, switching Settings section, clicking the Settings scrim or closing Settings all go through `ask`/`guardedLeave` (`IntegrationsScreen.tsx:319-342`, `C/settings/leaveGuard.ts:18-27`, `C/SettingsModal.tsx:346,596,1257`). When dirty, a sheet titled "Save your changes?" offers **Cancel**, **Discard**, **Save** (`IntegrationsScreen.tsx:476-490`). Save-then-leave only proceeds if the save fully succeeded. Note the rest of Settings uses a native `window.confirm` for the same situation (`C/SettingsModal.tsx:347`); two different dialogs for one concept.

**Things that bypass the draft and act immediately:** GitHub Disconnect (`IntegrationsScreen.tsx:752-757`), all Test buttons, Copy buttons, Slack "Check again", webhook address Retry (`InboundIntegrations.tsx:145-149`), the stale-list Reload. The GitHub "Wake my office" switch when no hook exists calls `inbound.add(...)`, which stages a new hook rather than writing (`IntegrationsScreen.tsx:713`).

---

### D.3 Journey: connect a service (REST preset or custom API)

1. Settings > Integrations > Apps and services. Click a not-yet-added preset (line "Agents can use" or "Brings work in, agents can use" for linear, jira, sentry, `integrationsHub.ts:16-17`) or "Custom API integration".
2. The pane (`ConnPane`, `IntegrationsScreen.tsx:884-909`) shows two parts. **"Events coming in"**: for most services "{{app}} does not bring events in by itself. To wake your office from {{app}}, add a webhook." with an "Add a webhook" button; for linear/jira/sentry just "Off. Connecting does not turn these on." (`:651-662`). **"What agents can do"**: the connection form (`ConnectionSetup`, `ServiceConnections.tsx:263-402`).
3. Opening a new connection does **not** dirty the draft (`stageOnOpen: false`, `IntegrationsScreen.tsx:889`); the first keystroke stages task `conn:<id>` (`ServiceConnections.tsx:205-211`).
4. Fields shown up front are only what a token alone cannot cover (`connectNeeds`, `integrationsHub.ts:38-40`, read once on mount so fields do not jump while typing, `ServiceConnections.tsx:268-269`):
   - **Base URL** if empty or still containing `your-domain` (placeholder `https://api.example.com`; read-only at 70% opacity for non-custom kinds with hint "Set by the {{kind}} preset.", `:281-285`).
   - **User** if auth is HTTP basic and no user is set (placeholder `you@example.com`).
   - **Token** (`type="password"`, `autoComplete="off"`), labelled "API token" or the template's own word for jira/confluence/razorpay (`integrationsHub.ts:43-44`, `ServiceConnections.tsx:297-303`). Hint "Agents never see the token."; on an existing record also "A key is saved. Leave blank to keep it, or paste a new one to replace it."
5. Action row: **"Test connection"** (disabled when new, auth needs a secret and none is typed, `:244`), optional "{{kind}} docs" button (`window.cth.openExternal(tpl.docsUrl)`), and for saved records **"Remove"** / **"Undo"**.
6. **"More settings"** `<details>` (`:361-397`): help line, **Label** (hint shows the derived `Id: <slug>`; a new record's id follows the label via `slugify`, `:277-279`, `registryClient.ts:171-174`), Base URL (if not shown above), **Authentication** select, then per auth type **Header name** (placeholder `X-Api-Key`), **Prefix word** (`Token`), **Query parameter** (`api_key`), User, **Test path** (custom-rest only; placeholder from template or `me`), and **"What gets sent"**, a read-only preview from `apiAuthPreview` that takes no secret, hint "The stars stand where your key goes. The key itself is never shown again."
   - Auth choices: None (public API), Bearer token, Custom header, Header with a prefix, Query parameter, HTTP basic; a preset whose own shape is not one of these (GitHub) lists it first (`:55-61`, `C/settings/apiAuthForm.ts:22`). Each choice shows a one-line "why" hint (`pro.conn.authWhy.*`).
7. **Test.** With a typed token (or a new record) it validates then calls `integrationsClient.testDraft(record, secret)` -> `window.cth.integrationsTest({draft, secret})`; nothing is stored. With a saved record and no typed token it calls `integrationsClient.test(id)` (`ServiceConnections.tsx:233-255`). Verdict text: "Connected ({{status}})", "Key rejected ({{status}}). Check the key and, for HTTP basic, the user.", "Reached the service, but the test path was not found (404). Set a Test path to check the key.", or "Failed: {{error}}" (`:91-100`). A failure also shows as a red-ringed `role="note"` box at the top of the form (`:324-328`) and a `ClassicNotice` "This key failed its test. Agents cannot use {{app}} until it passes." (`IntegrationsScreen.tsx:901`).
8. Click **"Connect"** (primary button under the form; it simply calls the footer Save, disabled until dirty, `IntegrationsScreen.tsx:904`). The task validates, then `integrationsClient.save(record, secret?)` -> `window.cth.integrationsSave` if present, else `integrationsUpsert` then `integrationsSetSecret({id, secret, baseUrl})` (`registryClient.ts:137-153`).
9. After Save the list reloads and selection moves to `conn:<id>`; the header gains an On/Off button bound to `enabled` ("Enabled", staged).

**Validation** (`ServiceConnections.tsx:150-170`), surfaced only as the Save error in the footer or as the Test verdict: "Give the connection a label."; custom-rest URL must be `https://` or `http://localhost|127.0.0.1|[::1]` ("The base URL must start with https:// (or http://localhost)."); header/prefix/param/user shape errors; "A connection already uses that id. Change the label."; git credential host rules (https, host only, one per host). There is no inline per-field error.

**Id collision guard.** A new connection takes the first free id (`slug`, `slug-2`, ...) because the id is also the secret's handle (`ServiceConnections.tsx:122-131`); an existing record never re-slugs (`:146-148`).

**Remove.** "Remove" drops any pending edit task and stages `conn-remove:<id>`; the form dims to 75% with "This connection is removed when you press Save." and the row badge reads "Removed on Save"; "Undo" cancels (`ServiceConnections.tsx:219-231,321-322`). On Save, `integrationsClient.remove(id)`; a refused remove throws "Could not remove the connection."

**Git credential form** (`isGitConnection`): its own flat layout with Label, host ("https, the host and nothing after it"), user, token, "What gets sent"; no auth choice (`ServiceConnections.tsx:329-346`). It is not listed as its own row (filtered at `IntegrationsScreen.tsx:145`); it is reachable only through an existing record that the GitHub row absorbs. Whether a non-GitHub git host can be added from this screen is unverified.

---

### D.4 Journey: GitHub

One row, "GitHub for git and gh" (`IntegrationsScreen.tsx:210-220,745-771`).

- **Not connected:** "Paste a token. git, gh and the GitHub API all use it." One password field "API token", note "A running agent gets a new token when it restarts.", "Test connection" (enabled once a token is typed), and **"Connect"** (disabled until a token is typed; calls footer Save) (`:774-795`).
- **Connected:** "Connected with a token…", optional failed-test notice, "Test connection" with verdict, an "Enabled" switch shown only when the record is disabled (`:798-816`). Header control **"Disconnect"** removes both the API record and any legacy git record immediately, without the draft and without a confirmation; failure shows "Could not remove the connection." (`:752-758,765`).
- **Events coming in** (`GitHubEvents`, `:704-726`): disabled text until connected. Then a switch "Wake my office when these happen". Turning it on with no GitHub webhook stages a new one (`blankInboundForm('github', …)`). When the hook is enabled: four checkboxes "Pull requests", "Issues", "Checks that fail", "Pushes" (staged into `hook.events`; no list means all, `integrationsHub.ts:55-64`), the Who-answers pickers and the full webhook setup (D.6).

---

### D.5 Journey: Slack

Pane `SlackPane` (`IntegrationsScreen.tsx:825-861`) over `C/settings/ConnectionsSection.tsx`.

- **First visit** (not enabled, no bot token): the setup fold "Setup: tokens and channel" is rendered first and open; the "Slack line" switch below is disabled with "Needs {{fields}}" until the required fields are typed; no Who-answers yet.
- **After a token is saved:** "People write to your office in Slack, and the agent you choose answers in the thread.", the **Slack line** On/Off, **"Who answers"** picker (config `responder`), then the setup fold (closed unless switched on with a field missing).
- **What agents can do:** "Agents answer through this line only…" and the switch **"Post in Slack on its own"** (`slackProactivePosting`; forced off and disabled while the line is off, `ConnectionsSection.tsx:133-145`).

**Setup fields** (`SlackSetup`, `ConnectionsSection.tsx:149-307`), all staged config fields plus task `slack:apply`:

| Field | Config key | Notes |
|---|---|---|
| Connection type select | `slackMode` | "Automatic", "Check every so often" (polling), "Live (socket mode)", "Slack calls this Mac (webhook)". "Automatic" is not stored; it means the mode the tokens imply (`:159-166`). |
| Bot token | `slackBotToken` | password, placeholder `xoxb-...` |
| App token | `slackAppToken` | password, `xapp-...`; in Automatic, typing it also re-derives the mode |
| Signing secret | `slackSigningSecret` | password; only for modes that use it |
| Channel ID | `slackChannelId` | custom dropdown, see below |
| Check every | `slackPollSeconds` | polling only; 30/60/120/300 s (`src/shared/slackMode.ts:27`), default 60 |
| Catch up every | `slackSocketCatchupSeconds` | socket only; off/60/300/900/3600 s, default 300 |
| Port | `slackPort` | webhook only; number, default 3847 |
| Request URL | read-only `live.url` + Copy | webhook mode, with `BoundPortNote` warning if the server moved ports |

Only the fields the chosen type uses are drawn (`slackFieldsShown`, `:162,223-270`).

**Channel picker** (`:318-386`): a button opening a checkbox menu. First row "All channels" (default; while ticked the others are greyed). Channels are listed only after "Test connection" returned them; before that a free-text input accepts ids (`C0123ABCD, C0456EFGH`). Closes on outside mousedown only; it has `aria-haspopup`/`aria-expanded` but no Escape handling and no arrow-key navigation.

**Buttons:** "Test connection" -> `window.cth.slackTest({mode, botToken, appToken, signingSecret})` on the typed values, result as one sentence (team/bot, socket ok, missing scopes) (`:168-187`); "Copy manifest" -> clipboard, label flips for 2 s. Fold "how to" shows manifest steps.

**Status lines:** tag with `stateText` (Connected / Needs … / Not connected) when on or running; a yellow `role="note"` "Needs events: …" with "Check again" when running but Slack is not sending some events; `live.lastError` in red; catch-up-off note; "applies on Save" note while `slack:apply` is pending (`:196-212,296-299`).

**On Save** (`applySlack`, `:61-91`): re-read config, stop a running bridge (`slackStop`), `slackSetConfig({...})`, then `slackStart()` if on and complete. If switched on with fields missing it **throws** on purpose so the footer says what is missing instead of "Settings saved." (comment cites bug `slack-bridge-never-starts`), and the task stays queued.

---

### D.6 Journey: add and manage an inbound webhook (Settings surface)

1. Apps tab > Webhooks section > **"Add a webhook"** (or the same button inside any service pane's "Events coming in").
2. Source sheet (`AddHookSheet`, `IntegrationsScreen.tsx:993-1021`): four tiles, GitHub "Issues, pull requests and pushes", Linear "Issues and comments from Linear", Telegram "Messages to your Telegram bot", Webhook "Any service that can call a web address".
3. Form sheet "Add inbound webhook" (`AddInboundSheet`, `InboundIntegrations.tsx:250-329`):

| Field | Control | Default / rule |
|---|---|---|
| Webhook type | select: "Blank (any tool)", GitHub, Linear, Telegram | preselected from step 2; changing it renames the hook only if the name is still the old type's sample name (`:263-267`) |
| Name | text | required; service types prefill the service title |
| Description | text | optional |
| Request it accepts | Blank: `JsonEditor` (CodeMirror JSON, 180 px, no line numbers/gutter/search/autocomplete, `C/triggers/JsonEditor.tsx:39-59`) holding a JSON Schema, default requires `message` with optional `title`, `kind`, `from` (`src/shared/triggers.ts:367-382`). Services: fixed sentence. | must parse; "The schema is not valid JSON." |
| Authentication | Blank: select "Secret in a header" (default), "Bearer token", "Signed body (HMAC SHA-256)" with a header example (`x-md-webhook-secret: <secret>`, `Authorization: Bearer <secret>`, `x-md-signature: sha256=<hex …>`, `src/shared/inboundWebhook.ts:61-65`). Services: fixed sentence. | |
| Bot token | password, Telegram only, placeholder `123456789:AA...` | used once on Save to register the bot; never stored (`InboundIntegrations.tsx:21-23,98-110`) |
| Which agent it goes to | `AgentPicker` | '' = default agent |
| Prompt added to each event | textarea | optional |

   "Add webhook" is disabled while name is empty or schema invalid (`inboundFormProblem`, `src/shared/inboundWebhook.ts:35-41`); an empty name gives no message, only a disabled button.
4. Confirm: a secret is minted (`window.cth.generateWebhookSecret()`, falling back to a local 256-bit hex so adding cannot fail, `C/triggers/api.ts:154-160`), the hook is appended to the pending list **enabled**, task `webhooks:save` is staged, and the new row is selected with badge "Not saved" and line "Added when you press Save".
5. Press **Save**. `saveWebhooks(list)` -> `window.cth.saveWebhooks`; main returns the canonical list which replaces the store mirror (`InboundIntegrations.tsx:87-97`). For Telegram, `window.cth.telegramSetWebhook(id, token)` is retried up to 5 times at 2 s intervals while the error is `no-public-url` (`:98-110`).
6. The row shows "Creating address…" (`role="status"`) until the public URL exists (status polled every 2 s). After 60 s with no URL, or on a start error, a red `role="alert"` line "The address could not be created: {{error}}" / "The address has not appeared yet. Check your internet connection and retry." with **Retry** -> `window.cth.webhooksRetry()` (`InboundIntegrations.tsx:130-149,419-445`, `src/shared/inboundWebhook.ts:78-87`).

**Webhook pane** (`WebhookPane`, `IntegrationsScreen.tsx:863-882`). Header control: On/Off and, below it, **Delete** with an inline two-step confirm ("Keep" / "Delete on Save"), then "Undo" (`InboundIntegrations.tsx:215-226,404-415`). Body:

- **Who answers**: "This webhook" picker (`hook.to`) and "Default agent" picker (config `webhookResponder`, "Shared by every webhook that names no agent.") (`:230-246`).
- **Setup** (`WebhookSetup` + `EndpointEditor`, `:175-211,331-400`): address line with Copy; `BoundPortNote`; Name; Description; **Address** (read-only, select-on-focus, Copy; placeholder text until saved); Authentication select (blank type only); **Secret** (masked, Show/Hide, Copy; read-only except for Linear, where the user pastes Linear's own signing secret over the minted one, `:370-373`; hidden for Telegram); Telegram bot token; **Instructions** textarea; fold "more" with trust **mode** select (strict / allow all / communication only; labels and blurbs are hardcoded English from `src/shared/triggers.ts:32-36`) and a **guardrails** On/Off; a how-to fold for service types.
- "What agents can do": "A webhook only brings events in. Nothing here lets agents act."

**Concurrent edit guard.** The edited list is held in a module-level `pending` object so it survives switching items (`InboundIntegrations.tsx:45-48`). If `webhooks:changed` arrives while a copy is being edited, it is marked stale: a red `role="alert"` "Changed by an agent, reload. Your webhook edits here were not saved." with **Reload**, and Save throws that same message instead of overwriting (`:73-76,88,184-189`).

**Receiver options** (every "who" picker, `C/triggers/receiverOptions.ts:37-50`, `C/settings/primitives.tsx:64-74`): "{{godName}} (recommended)" (value `''`), each active non-orchestrator non-assistant agent, "A temp" (`temp`), then "A temp, clone of {{name}}" (`temp:<id>`) per cloneable agent. A saved value that no longer resolves shows as the orchestrator, or as "A temp" if it was a clone of a deleted agent (`receiverOptions.ts:55-59`).

---

### D.7 Keys (AI providers tab, Keys and secrets tab)

Editors live in `C/settings/KeysSecretsSection.tsx` (outside this slice's core; summarised because the Integrations screen hosts them).

- **AI providers tab:** left list of five fixed backends, Anthropic, OpenAI, Google Gemini, OpenRouter, Groq (`C/settings/providerKeys.ts:13-19`), each "Saved" or "Not set". Pane: one password field ("Key" or "New value", placeholder "Saved. Type a new one to replace it"), **Remove**/**Undo**, "Agents read it as {{ENV}}." Typing stages task `key:<backend>`; Save calls `window.cth.providerKeySet({backend, key})` or `providerKeyClear(backend)` (`KeysSecretsSection.tsx:29-32,54-117`). Saving the OpenAI key also flips store `hasOpenAiKey` (`:57-67`).
- **Keys and secrets tab:** a tile grid of custom secrets, "No secrets of your own yet." when empty, and "Add a secret" (`IntegrationsScreen.tsx:675-688`). Add form: **Name** (mono, placeholder `MY_API_TOKEN`, validated as typed with `role="alert"` and `aria-invalid`: capitals/digits/underscore only, <= 64 chars, not reserved) and **Value** (`KeysSecretsSection.tsx:183-239`). Existing secret: new value / Remove / Undo, plus a warning when the name collides with a service connection id. Calls `window.cth.customSecretSet({name, value})` / `customSecretRemove(name)`. Secret pages have a back button "◂ All keys and secrets".
- Values are write-only: nothing is ever read back.

---

### D.8 Activity feed (per integration)

`IntegrationActivity` (`C/integrations/IntegrationActivity.tsx`), inside the collapsed "Activity" `<details>` at the bottom of every pane whose item is saved (`IntegrationsScreen.tsx:969-974`). Keys: `slack`, `webhook:<id>`, `conn:<id>`, `secret:<NAME>`.

- Reads `window.cth.integrationsActivity(key)` once per mount/key change, sorts newest first (`IntegrationActivity.tsx:25-33`). **No live refresh and no refresh button**: the list is stale until the pane remounts. Because the fetch runs on mount even while the `<details>` is closed, every pane open costs one IPC.
- Row: 28 px icon tile (in=bell, out=arrow-right, error=info with red ring, info=check), a sentence from locale key `integrationActivity.<event>` with params, and a `<time>` stamp. Unknown events fall back to "Something came in / went out / failed / happened" (`:35-39`).
- States: "Reading" while loading; "Nothing yet" + "What comes in and goes out through this integration shows here, newest first."; unsaved item: "It starts once this is saved." Any read failure is shown as the empty state by design (`:8-10,41-49`).
- No filter, no paging, no click-through to the message or task.

---

### D.9 Command Center > Triggers tab

`TriggersTab` (`C/triggers/TriggersTab.tsx:19-56`): intro "Everything that can start work without you typing." and three `TriggerCard`s. Each card header is a button (caret, small-caps title, blurb, summary chip). Children stay mounted while collapsed (`display: none`) so the chip keeps updating and inner row state survives (`C/triggers/ui.tsx:165-196`). SCHEDULES opens by default; the comment says the office calendar deep-links here via the store's `ccTabRequest` (`C/CommandCenterPanel.tsx:90-102`).

All controls here write immediately; there is no Save bar, no dirty indicator and no error feedback (writes are fire-and-forget with empty `catch`).

#### Schedules (`C/triggers/SchedulesSection.tsx`)

- **Data:** `window.cth.listMissions()` on mount, re-read on `window.cth.onMissionsUpdated` (`:68-73`). Writes: `window.cth.saveMissions(next)` with the whole list, optimistic (`:82-85`). Delete is "save the list without it" (`:88-90`). Summary chip "{{on}} of {{total}} on" or "none".
- **Empty:** "Nothing is scheduled yet."
- **Row (closed):** chip with cadence (lemon when enabled): "♥ beat" for the heartbeat mission, a weekly description (`formatWeekly`, e.g. "weekdays at 09:00 (America/New_York)"), or an interval label (`fmtInterval`: `15m`, `2h`, `3d`, `weekly`, …, `ui.tsx:277-285`); label; sub-line "→ {{target}} · fired {{time}} · next {{time}}" ("not yet fired" when never run); an On/Off toggle that writes at once; one-line mono preview of the prompt or "No prompt set." (`:267-293`).
- **Row (open):** LABEL, GOES TO, WHEN, PROMPT (4-row mono textarea, `dir="auto"` in RTL), **Save** (enabled only when dirty, label non-empty, weekly valid; shows "saved" for 1.3 s) and **delete** (immediate, **no confirmation**, `:328`). The draft is seeded when the row opens, not on every render, so a scheduler stamp mid-edit does not wipe typing (`:217-226`).
- **Add:** "add a schedule" opens an inline card "NEW SCHEDULE" with the same four fields; **Add** disabled until label and prompt are non-empty and the schedule is valid; new id `m_<base36 time>`, created enabled (`:92-106,135-178`).
- **GOES TO options** (`missionTargets`, `:190-195`): "everyone" (`broadcast`), the orchestrator (`god`), every non-orchestrator agent (including archived and assistant agents here, unlike the webhook pickers, because `choices` is `agents.filter(a => !a.isGod)`), "A temp", and clones.
- **WHEN** (`SchedulePicker`, `ui.tsx:489-514`): two mode buttons "every…" and "on days…".
  - *every…* (`IntervalPicker`, `ui.tsx:295-336`): select of 15m, 30m, 1h, 2h, 6h, 12h, 24h, weekly, plus "custom…" which reveals a minutes number input. Default 1h (`SchedulesSection.tsx:42`).
  - *on days…* (`WeeklyPicker`, `ui.tsx:421-479`): seven `aria-pressed` day buttons (Sunday first, initials with full-name `title`), "at" + native `<input type="time">` (minute granularity), shortcuts "weekdays" and "every day". Default Mon-Fri 09:00 (`ui.tsx:406`). With no day picked: "Pick at least one day, or this will never run." and Save/Add is disabled. The saved zone is attached by `withSavedZone`.
  - **There is no cron syntax anywhere.** Scheduling is interval-or-weekly only.
  - Heartbeat missions are interval-only with the hint "The beat adapts to how quiet the floor is, so this is the ceiling, not the exact gap." (`SchedulesSection.tsx:308-311`).
- **There is no "run now" button.** A schedule can only be enabled, disabled, edited or deleted.
- Workaround noted in code: switching a weekly mission back to interval must send `weekly: undefined` explicitly because main merges by id (`:257-260`).

#### Context (`C/triggers/ContextSection.tsx`)

- **Data:** `getContextTrigger()` -> `window.cth.getContextTrigger()`, deep-filled with defaults so number inputs never receive `undefined` (`C/triggers/api.ts:28-66`). Writes are optimistic and debounced 400 ms -> `window.cth.setContextTrigger(cfg)` (`ContextSection.tsx:19,54-58`); saves are serialised, the newest waiting change wins (`api.ts:75-102`).
- **Loading:** "One sec…". **Silent failure mode:** if the read fails, defaults are shown and every later save is refused with only a `console.warn`; the user sees working controls that do not persist (`api.ts:42-45,61-66,75-79`).
- Summary chip: enabled rule names joined by " + ", or "both off".
- Three sub-cards, each with an On/Off toggle that writes at once:

| Rule | Default (`src/shared/triggers.ts:185-211`) | Fields when open |
|---|---|---|
| **Compact** "Summarises the context so the thread keeps going." | on; fallback timer 40 min; bar 50%; big-window bar 30% | "FALLBACK TIMER, FOR ENGINES WITH NO TOKEN COUNT" (interval, 1 min-24 h), "CONTEXT BAR" (0-100% number + bar, with token equivalent on a 200k window), "BAR ON BIG WINDOWS" (token equivalent on a 1M window), "EXTRA FOCUS" textarea (max 4000 chars) |
| **Clear** "Discards the context. Nothing is summarised." | off; every 2 h; 90% / 80% | "NO SOONER THAN EVERY", the two bars, "COMMAND" textarea (placeholder `/clear`) |
| **Clear on a switch of work** | off; session age 1 h (`src/shared/switchClear.ts:55`) | "ONLY AFTER A SESSION OF" interval (1 min-24 h) |

  The Clear caution text is always visible but only turns coral when the rule is enabled (`ContextSection.tsx:170-173`). The code comment on the switch-clear card says "It ships on" (`ContextSection.tsx:103-104`) while the shared default is `enabled: false`; the comment is stale or the default is overridden elsewhere (unverified).

#### Webhooks (`C/triggers/WebhooksSection.tsx`)

- **Data:** store `webhookTriggers`; status via `webhooksStatus()` every 5 s (`:31,51-54`). It fetches the list only if the mirror is empty, to avoid clobbering a Settings edit (`:42-50`).
- **Write model "mirror then persist"** (`:26-28,64-70`): typing a name updates the store mirror only and persists on blur; toggles, mode, schema, add and delete persist immediately through `saveWebhooks` / `deleteWebhook`, adopting main's canonical answer.
- **Empty:** "No endpoints yet." Summary chip "{{count}} · live|offline" or "none".
- **Add:** "add webhook" ("minting…" while busy) creates `{name: 'inbound' | 'inbound N', enabled: false, mode: 'strict', guardrails: true, schema: default}` and persists at once (`api.ts:173-187`). Hint: "A new endpoint starts switched off. Copy its URL and secret, then turn it on."
- **Row (closed):** name or "unnamed"; sub-line "{{mode}} · reachable | no URL yet | server offline"; On/Off toggle.
- **Row (open)** (`:192-284`): NAME; POST TO (URL + copy with a 1.3 s "✓", or a hint when there is no address); SECRET (masked, show/hide, copy; hint "Callers echo this in the x-md-webhook-secret header."); answered-by `AgentPicker`; TRUST (`ModePicker`); BODY SCHEMA ("edit schema" opens the `JsonEditor` with "save schema"/"Close"; invalid JSON shows "Not valid JSON — {{error}}. Nothing was saved." and is never persisted); **delete** with inline confirm "Sure? / delete it / keep". Closing a row hides a revealed secret and resets the schema editor and delete confirm (`:139-146`).

**Same list, two places, and where they diverge:**

| Aspect | Settings > Integrations | Command Center > Triggers |
|---|---|---|
| Save | staged, footer Save | immediate |
| New hook starts | enabled (`src/shared/inboundWebhook.ts:49`) | disabled (`C/triggers/api.ts:178`) |
| Type choice (GitHub/Linear/Telegram) | yes | no (blank only) |
| Auth choice (header/bearer/HMAC) | yes | no; the secret hint always names the header form even if the hook uses bearer or HMAC (`WebhooksSection.tsx:235`) |
| Description, instructions prompt, guardrails, Telegram token, GitHub event filter | yes | no |
| Schema edit after creation | no (only in the add sheet) | yes |
| Delete | staged with Undo | immediate after inline confirm |
| Default-agent (`webhookResponder`) | yes | no |

Sync path: both read and write store `webhookTriggers` (seeded by `App` from `getConfig()`, `src/renderer/src/App.tsx:244-245`); the Settings side also listens to `onWebhooksChanged`. Because the Triggers tab's name typing writes into the store mirror per keystroke, and Settings shows `pending.hooks ?? stored`, an edit in the tab is visible in Settings immediately only while Settings holds no pending copy. A persisted change from the tab while Settings has a pending copy marks that copy stale and blocks its Save (assuming main emits `webhooks:changed` for renderer-originated saves; unverified).

---

### D.10 Command Center > Trigger History tab

`TriggerHistoryTab` (`C/triggers/TriggerHistoryTab.tsx:389-544`).

- **Data:** `window.cth.listTriggerHistory()` on mount and on `onTriggerHistoryUpdated`; accessed through a local optional-typed cast because the tab was written before preload typed these members (`:30-51`). If the methods are missing the tab silently shows the empty state.
- **Not a table.** Flat ledger rows are folded into **exchanges** by `correlationId`; rows without one become single-message cards (`buildExchanges`, `:81-106`). Sort: exchanges with a held inbound first, then newest activity first. Only `source === 'webhook'` rows are shown; the code keeps a one-element `SECTIONS` array and a constant `source`, leftovers of a multi-source design (`:379-385,393`).
- **Header area:** blurb "Everything posted to your webhook endpoints, next to what {{godName}} sent back."; a lemon banner "One message is held, waiting on your yes or no." / "{{count}} messages are held…" (two keys, not i18next plurals, `:482-484`); a coral error banner.
- **Exchange card** (`:237-366`): "WAITING FOR YOU" strip and lemon 2 px ring when held; source name, relative time; "from|to {{peer}}"; optional title; badges for kind ("directive" lemon, "communication" sky) and decision ("needs you", "approved", "rejected", "auto-allowed"); then each message as a block labelled "THEY SENT" / "WE REPLIED" / "WE SENT" with a mono body, clamped to 8 lines or 320 chars with "show all {{count}} characters" / "show less"; for held messages an explanation and **approve** / **reject** buttons; a tail line ("No reply yet. {{godName}} has this one." or "You turned this down. Nothing was sent to the hive."); "TASK {{id}}" if a task was created (plain text, not a link to the task).
- **Approve/reject:** optimistic local update, then `window.cth.decideTriggerHistory({id, decision})`; failure shows "That did not go through. Try again." and reloads (`:418-435`). No undo.
- **Clear:** "clear history" -> inline confirm "Delete all {{count}} messages? The record is gone for good." -> "delete them" / "keep them" -> `window.cth.clearTriggerHistory('webhook')` (`:437-443,513-540`).
- **Empty:** "No webhook messages yet." + explanatory body.
- **No filters, no search, no per-endpoint grouping, no paging.** Statuses are the four decision values above; there is no delivery-failure status in this view (refused calls appear only in the per-webhook Activity fold in Settings, D.8).
- Receiver name is recomputed in the renderer from the *current* webhook config and a `webhookResponder` read once per card mount via `getConfig()` (`:259-272,547-555`), so an old exchange is labelled with whoever would receive it today, and N cards mean N `getConfig()` calls.

---

### D.11 MCP settings and integrations

`McpDefaultsSettings` and `AgentMcpGrants` render under Settings > "MCP Servers" (`C/SettingsModal.tsx:1136-1140`) from the static `MCP_CATALOG`. Neither file references integrations, connections or the secret broker (grep for `integration`/`conn` finds nothing). MCP servers in the "Needs a secret or API key" tier and service connections are two unrelated ways to give an agent access to an external service, with separate UIs, separate save models (MCP saves at once via `updateConfig`, per `C/AgentMcpGrants.tsx:1-5`) and no cross-link.

---

### D.12 Keyboard, focus and ARIA as implemented

- **Sheets** (`ClassicSheet`, `C/settings/classicBits.tsx:128-140`): `role="dialog"`, `aria-modal`, `aria-label`. Escape (capture phase) first blurs a focused field inside the sheet, a second Escape closes (`:112-125`). Scrim click closes. **No focus trap, no initial focus, no focus return** to the opener.
- **Hub tabs:** `role="tablist"`/`role="tab"`/`aria-selected`, but no `role="tabpanel"`, no `aria-controls`, no arrow-key movement, no roving tabindex.
- **List rows:** real `<button>`s with `aria-current`; no arrow-key list navigation. Kind cards use `aria-pressed`.
- **Fields:** `Field`/`FieldRow` wrap label and control in `role="group"` with `aria-label`, and most inputs also carry `aria-label` (`ServiceConnections.tsx:80-88`, `primitives.tsx:44-55`). Visible label text is a `<span>`, not a `<label for>`, so clicking a label does not focus the control (exceptions: the token field and GitHub token field use real `<label>`).
- **InfoTip** (`C/settings/SettingsFrame.tsx:128-187`): button with `aria-describedby`, `role="tooltip"`, opens on hover/focus, pins on click, Escape closes. It is drawn `position: fixed` at `zIndex: 400`, while the add-webhook sheets use `zIndex: 1300`; tips on fields inside those sheets (e.g. "Request it accepts", Telegram bot token) are therefore likely painted under the sheet (derived from the z-index values; not visually verified).
- **On/Off** (`classicBits.tsx:49-56`) is a `PixelButton` whose text is "On"/"Off" with the purpose only in `title`; no `role="switch"`, no `aria-pressed`/`aria-checked`. The Triggers tab `Toggle` (`ui.tsx:83-98`) is a bare `<button>` with the same gap and no accessible name beyond "on"/"off".
- **Disclosures:** `Disclosure` and `CollapsibleSection` set `aria-expanded`/`aria-controls`; the Triggers tab's `TriggerCard` and `SubHeader` buttons set neither (`ui.tsx:171-192,214-234`). Native `<details>` is used for Activity, Slack setup and "More settings".
- **Live regions:** `ClassicNotice` is `role="status"`; address states use `role="status"`/`role="alert"`; the stale banner is `role="alert"`. The footer save note and all Triggers-tab feedback ("saved", errors) are not announced.
- **Triggers tab inputs** have no `aria-label` and no `<label>` association (`ui.tsx:133-143` renders the label as a sibling `<div>`); `SecretField`'s input is unlabeled.
- **Focus ring:** every shared input style sets `outline: 'none'` (`classicBits.tsx:15-25`, `ui.tsx:20-26`) with no replacement focus style in these files (a global `:focus-visible` rule may exist in CSS; unverified).
- **Shortcuts:** none specific to these screens beyond Escape in sheets and tooltips. Enter does not submit any form (no `<form>` elements); every commit is a button click.
- **RTL:** list rows and cards use `textAlign: 'start'` and `paddingInlineStart`; prompt textareas and history bodies use `dir="auto"` only when the app is RTL (`SchedulesSection.tsx:161,315`, `TriggerHistoryTab.tsx:225`). `TriggerCard`/`SubHeader` hardcode `textAlign: 'left'` (`ui.tsx:174,217`), and the Slack channel button too (`ConnectionsSection.tsx:349`).

---

### D.13 Untranslated or hardcoded text in this slice

- Trust-mode labels and blurbs ("strict", "allow all", "communication only", "Ask me before anything reaches the hive." …) come from `src/shared/triggers.ts:32-36` in English and are rendered directly (`ui.tsx:244-254`, `InboundIntegrations.tsx:388-391`, `WebhooksSection.tsx:180`).
- Interval labels `15m … 24h`, `weekly`, `off`, and computed `3d`/`2w` (`ui.tsx:263-285`); relative-time units `m`/`h`/`d` are concatenated in code and passed into translated frames (`SchedulesSection.tsx:46-53`, `TriggerHistoryTab.tsx:111-118`); weekday initials/labels and `formatWeekly` output come from `@shared/weeklySchedule` (untranslated; unverified beyond the import).
- Fallback orchestrator name `'the orchestrator'` hardcoded in four places (`WebhooksSection.tsx:128`, `SchedulesSection.tsx:112,193`, `TriggerHistoryTab.tsx:272,391`) while the Integrations screen uses `t('integrations.screen.orchestrator')`.
- Default new webhook names `inbound`, `inbound 2` (`api.ts:176`).
- Service names in `ServiceLogo` `LABEL` (brand names; acceptable) and provider labels (`providerKeys.ts:13-19`).
- `applySlack` prefixes errors with a literal `Slack: ` (`ConnectionsSection.tsx:82,89`); `keyTask` has an English fallback "`<backend> key was refused`" (`providerKeys.ts:49`).
- Error strings returned by main (`r.error`) are shown verbatim.
- Two i18n call styles coexist: keys only (most of this slice) and `t(key, 'English default')` inline defaults (`ServiceConnections.tsx:157,338`).

---

### D.14 Slice problems

1. **Two surfaces, two save models, one data set.** Webhooks are editable in Settings (staged, Save/Discard, Undo) and in the Triggers tab (immediate). They expose different field subsets and create hooks with opposite defaults (enabled vs disabled) (`src/shared/inboundWebhook.ts:49` vs `C/triggers/api.ts:178`). Neither is complete: schema cannot be edited in Settings after creation; auth type, source, prompt, guardrails cannot be set in the tab. Rebuild: one webhook editor component and one save model, mounted wherever needed.
2. **The staged-draft model is only partly honoured.** GitHub Disconnect writes immediately with no confirm (`IntegrationsScreen.tsx:752-758`) while every other remove is staged; "Connect" buttons are aliases for the footer Save and commit *every* staged change on the screen, not just that connection (`:792,904`); Save reports only the first of several errors (`:356`).
3. **Module-level mutable state.** `pending` in `InboundIntegrations.tsx:48`, `wanted` in `integrationsNav.ts:10`, `tests` in `integrationsStore.ts:11`, and `contextReadFailed`/`contextSaving`/`contextWaiting` in `triggers/api.ts:44-48` all live outside React and the store. They survive unmount, are invisible to devtools, and `pending` is reconciled by a side effect during render (`InboundIntegrations.tsx:62-65`). Rebuild: put drafts in the store or a scoped provider.
4. **Silent failures.** List reads collapse to empty arrays (`IntegrationsScreen.tsx:137-141`); schedule saves swallow errors (`SchedulesSection.tsx:84`); a failed context-trigger read leaves a form that looks live but refuses every save with only a console warning (`triggers/api.ts:61-79`); webhook tab saves that return `null` leave the optimistic state in place (`WebhooksSection.tsx:67`); Activity read failures show as "Nothing yet".
5. **Polling everywhere.** Slack status every 5 s, webhook status every 2 s in Settings and every 5 s in the tab (two independent timers for the same IPC), plus one `getConfig()` per history card. Rebuild: push status over one subscription.
6. **Oversized, mixed-concern files.** `IntegrationsScreen.tsx` is 1036 lines holding row derivation (`:181-310`), leave-guard logic, layout and nine pane components; `triggers/ui.tsx` (520 lines) duplicates Command Center primitives because those are module-private (`ui.tsx:9-15`); `TriggerHistoryTab.tsx` (555 lines) defines its own badge/card/style system. Three parallel style kits exist for the same look: `classicBits.tsx`, `triggers/ui.tsx`, and inline styles in the history tab (e.g. three `inputStyle` definitions, two toggle components, two `relTime` copies with a comment "Copied, not imported", `TriggerHistoryTab.tsx:110`).
7. **Missing expected features.** No cron expressions; no "run now" for a schedule; no test-fire for a webhook; no history filters/search/paging; no refresh on the Activity feed; schedule delete has no confirmation (`SchedulesSection.tsx:328`) while webhook delete does.
8. **Discoverability.** Triggers and their history live only inside Michael's Command Center, so they are unreachable while another agent is selected; Trigger History is hidden until a webhook exists; Integrations is one of eight Settings sections with no entry point elsewhere (`openIntegrations()` has zero callers); schedules are under "triggers" while webhooks are under both "triggers" and Settings; the Command Center tab is labelled "history" but shows only webhook exchanges.
9. **Accessibility gaps.** No focus trap/restore in sheets; tabs without panels or arrow keys; switches rendered as buttons reading "On"/"Off" without state semantics; Triggers-tab fields unlabeled; `outline: none` on inputs; custom Slack channel menu without keyboard support; likely tooltip-under-sheet z-index bug (`SettingsFrame.tsx:176` vs `InboundIntegrations.tsx:269`). See D.12.
10. **Validation is late and coarse.** Connection errors surface only when Save or Test runs, as one footer string; the add-webhook sheet disables its button for an empty name without saying why; URL validation is a regex in the component (`ServiceConnections.tsx:161`).
11. **Stale comments and dead paths.** `registryClient.ts:10-19` describes an unlanded bridge and keeps a mock fallback; "It ships on" vs `enabled: false` for switch-clear; `SECTIONS`/`source` scaffolding for removed history sources; `integrations.hub.kind.all`, `list.connected`, `list.others`, `line.repos` keys exist in `en.json` with no use found in this slice (not exhaustively verified).
12. **Inconsistent receiver lists.** Schedule targets include archived and assistant agents and use `god`/`broadcast` sentinels; webhook/Slack pickers exclude them and use `''` for the orchestrator (`SchedulesSection.tsx:190-195` vs `receiverOptions.ts:27-29`).
13. **History relabels the past.** Exchange receiver names are computed from current config rather than recorded on the ledger row (`TriggerHistoryTab.tsx:259-272`).
14. **Confirm-dialog inconsistency.** Integrations uses an in-app sheet; the surrounding Settings modal uses `window.confirm` (`SettingsModal.tsx:347`); the Triggers tab uses inline "Sure?" rows; schedules use none.


---

## 8. Reference: settings, usage limits chip, updates

<!-- Fragment C: Settings, usage limits chip, updates. Path shorthand used below: `C/` = `src/renderer/src/components/`. All other paths are relative to the repo root. -->

### Settings modal (`C/SettingsModal.tsx`, 1279 lines)

**How it opens.** Settings' open state is local to `App` (`src/renderer/src/App.tsx:191-194`). There is one door: a `cth:open-settings` window `CustomEvent`, optionally carrying `detail.section` (`App.tsx:204-221`). Dispatchers:

| Dispatcher | Section requested | Reference |
|---|---|---|
| Title bar wrench button (`aria-label="Settings"`, tooltip "Settings", both hardcoded English) | none, so General | `App.tsx:477-485` |
| Fullscreen terminal header | none | `C/FullscreenTerminal.tsx:405-409` |
| Talk button "why disabled" popover, link "set it up now" | `'Voice'` | `C/RealtimeMichaelToggle.tsx:157-163,364-369` |
| Memory panel "not set up" link | `'Prerequisites'` | `C/MemoryPanel.tsx:147-149` |
| `INTEGRATIONS_EVENT` (integrationsNav.ts) | `'Integrations'` | `App.tsx:211-214` |

An unknown section name falls back to General (`SettingsModal.tsx:101`). There is no keyboard shortcut to open Settings and no Esc-to-close handler in this file (see gaps below).

**Frame.** A fixed scrim (`rgba(26,19,32,0.7)`, z-index 300) with a centred `PixelPanel variant="dialog"` titled "SETTINGS" (`SettingsModal.tsx:1255-1278`). Width is 840 px, or 1120 px while the Integrations section is showing; max 92vw x 88vh (`:1268`). Inside: a 160 px left nav column, a scrolling content pane (padding 20/24, 20 px gap between blocks), and a footer with a status note, "Close" and "Save" (`C/settings/classicChrome.ts:86-116`, `SettingsModal.tsx:585-1250`). The title swaps to "CHANGE HOME FOLDER" or "RESET EVERYTHING?" when one of the two sub-screens replaces the two-pane layout (`:500-504`).

**Nav sections, in order** (`SettingsModal.tsx:71-86`). The `Section` string values are stable identifiers used for tab state and deep links; labels come from i18n.

| # | Section id | Label (en) | Content |
|---|---|---|---|
| 1 | `General` | "General" | Updates, Home folder, Environment, Language, Notifications, Maintenance, then Worktrees panel and Danger Zone |
| 2 | `Prerequisites` | "Prerequisites" | `<SetupPanel onDone={onClose}>` (documented elsewhere) (`:820`) |
| 3 | `Agents & Models` | "Agents & Models" | Default model, AI engine providers, Response style, Advanced (max turns), Codex folders |
| 4 | `Autonomy & Budgets` | "Autonomy & Budgets" | Autonomy, who can add agents, lasting agents, Circuit breaker, Archiving |
| 5 | `Integrations` | "Integrations" | `<IntegrationsScreen>` with its own draft, Discard and Save (other fragment) (`:1134`) |
| 6 | `MCP Servers` | "MCP SERVERS" (inline default; the key `settings.nav.mcpServers` is absent from en.json) | `<McpDefaultsSettings>` then `<AgentMcpGrants>` (`:599,1136-1142`) |
| 7 | `Voice` | "Orchestrator's voice" | OpenAI key, device picker, idle disconnect |
| 8 | `Memory & Knowledge` | "Memory & Knowledge" | Semantic memory, Codex memory switches, Knowledge Graph |

Nav rows are `<button>`s inside `<nav aria-label="SETTINGS">` with `aria-current="page"` on the active one; the active marker is a 3 px lemon inset bar on an ink background (`SettingsModal.tsx:588-603`, `classicChrome.ts:93-105`). Changing row goes through `guardedLeave` (`:596`).

Screenshots: `docs/screenshots/classic/configuration.png` shows Agents & Models scrolled to the BYOK engine rows (OpenCode, Crush, Pi, Qwen, each a base-URL input and a default-model input), the two guide links, the auto-mode caveat box, and the Response style brief with its "571 of 1200 characters" counter, "Reset to default" and "Using the default brief."; footer "Close" / "Save". `docs/screenshots/classic/settings-engines.png` shows Prerequisites: an "AGENT ENGINES" list of cards (Claude Code, Codex, Grok, Kimi Code, Gemini CLI, Antigravity), each with a "READY" badge, binary path and "docs ->" link. `docs/screenshots/classic/budgets.png` shows Autonomy & Budgets as shipped: "ask-first" toggle, "Who can add agents" with "me and Michael", "Michael may add lasting agents" with "only me", the Circuit breaker block, and Archiving with the ticket prefix field. `docs/screenshots/classic/configuration-keys.png` shows the Integrations section (1120 px wide) with three tabs "APPS AND SERVICES / AI PROVIDERS / KEYS AND SECRETS", a provider list (Anthropic, OpenAI, Google Gemini, OpenRouter, Groq, all "Not set"), the key editor, a line "Nothing saves on its own. Press Save to apply changes." with "Discard" and "Save", and only "Close" in the modal footer. `docs/screenshots/autonomy.png` is an older build and no longer matches the code: its nav reads General / Agents & Models / Autonomy & Budgets / Connections / Voice / Memory & Knowledge, it has a "FLOOR TOKEN BUDGET" field (removed, see `SettingsModal.tsx:250-253`) and a per-section "save" button.

#### Save model: three mechanisms inside one modal

The stated rule is one Save button (`SettingsModal.tsx:130-145`, `C/settings/draftStore.ts:1-18`). In practice four persistence paths coexist:

1. **Modal-local `pending` patch** (`useState<Partial<HarnessConfig>>`, `:146,157-158`). Most toggles in General, Autonomy and Memory call `stage({...})` into it.
2. **Typed fields read at save time**, not staged: max turns and the breaker numbers. They are serialised into `formPatchKey` and compared with a ref to decide dirtiness (`:305-311`).
3. **The shared draft store** (`createSettingsDraft()`, `:103`; `draftStore.ts:63-144`), exposed to section components through `SettingsFrameProvider` / `useSettingsDraft()` / `useConfigValue()` (`C/settings/SettingsFrame.tsx:31-59`). It holds staged config fields (`stage`, `unstage`, `value`) and non-config "tasks" (`setTask(id, run)`) such as secret-broker writes and the graphics mode. Used by: notifications, open-last-hive, AI engine URLs and models, response style, Claude output style, the voice OpenAI key, graphics mode.
4. **Immediate writes that bypass Save**: language select, Arabic terminal toggle, MCP default toggles, Codex memory switches, Knowledge Graph "add files…", the "auto-compact" save path (a separate IPC inside Save), and everything in Integrations (own draft).

`saveAll()` (`:312-340`): builds `base = {...maxTurnsPatch(), ...budgetPatch(), ...pending}`; if auto-compact changed, reads `window.cth.getContextTrigger()` and writes `window.cth.setContextTrigger({...trigger, compact:{...trigger.compact, enabled}})` first; then `draft.commit(base, patch => window.cth.updateConfig(patch))`. `commit` sends `base` merged with staged fields in one `updateConfig`, clears only fields not restaged during the await, then runs tasks in insertion order; a failed task stays in the draft so Save can be pressed again (`draftStore.ts:111-136`). Footer note: "Saved" in mint for 1.8 s, or "Saved, except one change: {{error}}" / the thrown message in coral (`:333-339,1234-1236`).

Footer states (`:1233-1249`): "unsaved changes" when dirty; when `config.json` is unreadable (integrity issue) the note reads "Not saved: your settings file could not be read, so changes are paused." and Save is disabled (`:111,1237-1238,1245`). Save is disabled when not dirty or busy; its label switches to "Saving…". Save is hidden on the Integrations section, which has its own.

**Closing and the unsaved prompt.** "Close" calls `requestClose()` (`:344-351`): `guardedLeave` first lets the section on show (only Integrations registers a guard, `C/settings/leaveGuard.ts:1-27`) ask about its own draft, then, if the modal is dirty, a native `window.confirm("You have unsaved settings. Close anyway and lose them?")`; then `draft.reset()` and `onClose()`. **Bug:** clicking the scrim calls `guardedLeave(onClose)` directly (`:1257`), which skips the dirty check, so staged changes in sections other than Integrations are dropped silently on a backdrop click.

**Config freshness workaround.** On mount the modal re-reads `window.cth.getConfig()` to re-seed the velocity ceiling and Knowledge Graph flag because "App's `config` prop is loaded once and never refreshed after a save" (`:445-460`). That comment is stale (App now subscribes to `onConfigChanged`, `App.tsx:258-263`), and only two fields are re-seeded; every other `useState(config.x)` initial value is captured once per open.

#### Shared settings building blocks

| Piece | What it is | Reference |
|---|---|---|
| `settingsKit` | One object of inline style fragments: section heading (8 px display font, uppercase), 2 px rule, input, label, nav column/row, pane, footer, panel, card, option card, chip, info button, code box, status dot, warn tile, danger heading, error text | `C/settings/classicChrome.ts:63-174` |
| `CollapsibleSection` | Folding group; header is one `<button aria-expanded aria-controls>`; open state stored in `localStorage` under `cth.settings.open.<id>`; body unmounted while closed | `C/settings/SettingsFrame.tsx:61-123`, `draftStore.ts:147` |
| `InfoTip` | 16 px round "i" button; tooltip shows on hover/focus, pins on click, closes on Esc or outside mousedown; drawn `position: fixed` at z-index 400 so the scroll pane cannot clip it; `role="tooltip"` + `aria-describedby` | `SettingsFrame.tsx:128-188` |
| `Disclosure`, `FieldRow`, `AgentPicker` | Light fold, labelled field group (`role="group" aria-label`), "answered by" agent select | `C/settings/primitives.tsx:23-74` |
| `OnOff`, `Tag`, `ToneDot`, `ClassicNotice` (`role="status"`), `ClassicSheet` (`role="dialog" aria-modal`, scrim click closes), `CloseButton`, `useEscapeToClose` | Used by Integrations and trigger screens. `useEscapeToClose`: first Esc blurs a focused field inside the sheet, second Esc closes; listens in the capture phase and stops propagation | `C/settings/classicBits.tsx:49-145` |

On/off in SettingsModal itself is not the `OnOff` component; each row hand-builds a `PixelButton` whose variant flips primary/secondary and whose label is "on"/"off" (for example `:640-642`).

#### General

| Setting (label, en) | Control | Config key | Default | Validation / values | Takes effect | Persists via |
|---|---|---|---|---|---|---|
| "Updates" block | See Updates section below | none | n/a | n/a | immediate | `updateCheckNow`, `updateOpenRelease` |
| "Home folder" + "change..." | Read-only mono path (`config.harnessHome ?? '—'`), button opens OS folder picker then the Change-home sub-screen | `harnessHome` | `null` (`src/main/config.ts:543`) | n/a | app relaunch | `window.cth.chooseFolder()`, `window.cth.changeHome(path, mode)` (`:473-498`) |
| "Skip the config picker on launch" | on/off button | `openLastHiveOnLaunch` | off (absent; `:171`) | boolean | next launch, on Save | draft `stage` -> `updateConfig` (`:169-177`) |
| "Keep Mac awake while agents run" | on/off | `strongKeepalive` | `false` (`config.ts:571`) | boolean | on Save | `pending` -> `updateConfig` (`:163-168`) |
| "Sleep agents after inactivity (minutes)" (hardcoded English, unstyled `<label>` + native number input, `aria-label="Agent sleep timeout in minutes"`) | number, min 1, step 1 | `agentIdleMinutes` | `60` (`config.ts:570`, `:160`) | values < 1 or non-finite are ignored without feedback | on Save | `pending` (`:665-669`) |
| "Explain things simply" | on/off | `audience` (`'non-technical'` / `'technical'`) | off (absent) | enum | on Save; unverified whether running agents pick it up | `pending` (`:178,191-195`) |
| "Graphics" | three buttons "Auto" / "GPU" / "CPU only" | not in `HarnessConfig`; main-side stored mode | `'auto'` when status unread (`C/GraphicsSetting.tsx:40`) | `GRAPHICS_MODES` (`src/shared/graphicsMode.ts:26`) | on Save, applied at next app start | draft task `graphics:mode` -> `window.cth.setGraphicsMode(mode)` (`GraphicsSetting.tsx:44-55`) |
| "Arabic / RTL text in terminals" | on/off, plus a note "Following your app language…" while the value is the language default | renderer `localStorage` (`@/terminal/arabicSetting`) | follows app language | boolean | **immediately**, not part of Save; pushes to open terminals via `notifyArabicTerminalChangeAll()` | `setArabicTerminalEnabled` (`:697-705`) |
| "Language" | native `<select>` of `OFFERED_LANGUAGES` | i18n store (other fragment) | English | list | **immediately** | `setLanguage(code)` (`:726-735`) |
| "Desktop notifications" | on/off | `notifications` | `false` (`config.ts:569`) | boolean | on Save | draft `stage` (`:115-123`) |
| "Scheduled auto-compact" | on/off | `contextTrigger.compact.enabled` | `true` (`src/shared/triggers.ts:185-187`) | boolean | on Save | `getContextTrigger` + `setContextTrigger` (`:320-325,407-412`) |
| "Update notices" (inline default; key missing from en.json) | on/off | `autoUpdate` | `true` (`config.ts:572`) | boolean | on Save; gates main's 6-hourly check | `pending` (`:415-421`) |
| "Usage data" | on/off | `telemetryEnabled` | `true` (`config.ts:573`) | boolean | on Save | `pending` (`:424-429`) |
| Worktrees | `<WorktreesPanel>` (other fragment) | n/a | n/a | n/a | n/a | `:1207-1212` |
| "DANGER ZONE" -> "reset & start over" | destructive button -> confirm sub-screen | everything | n/a | n/a | immediate, app relaunches into onboarding | `clearLocalState()` (removes every `cth.*` localStorage key) then `window.cth.resetAll()` (`:52-61,463-469`) |

Graphics row detail (`C/GraphicsSetting.tsx`): polls `window.cth.graphicsStatus()` on mount and every 10 s (`:18,31-38`); shows "Drawing with: <GPU name> (GPU)" / "the processor (CPU)" / "the processor (CPU), because no graphics card worked" / "not known; the system has not said" (`:67-73,91-93`). After a save where `applied !== stored` it shows "Saved. {{mode}} takes effect after a restart." with "restart now"; if agents are running (count re-read at click time) it first asks "Restarting stops {{count}} running agents. Restart now?" with "restart" / "later"; restart calls `window.cth.graphicsRestart()` (`:57-65,94-100`). A failed save shows a `role="alert"` line "The Graphics setting could not be saved. Nothing changed." (`:101-108`).

**Change-home sub-screen** (`:509-558`): shows "New home folder" and the picked path, then two option cards rendered as buttons with `◉`/`○` text glyphs: "Move existing data (recommended)" (preselected) and "Start fresh". Buttons "cancel" and "move & restart" / "switch & restart" ("applying..." while busy). `fresh` clears `cth.*` localStorage before calling `changeHome`; success never returns because the process relaunches; failure shows the error text in the blocked colour.

**Reset sub-screen** (`:561-580`): warning tile with a bell icon, body "This permanently erases all of {{godName}}'s memories and the entire hive, and cannot be undone…", buttons "cancel" and destructive "erase everything & restart" ("resetting..." while busy). No typed confirmation.

#### Agents & Models

| Setting | Control | Config key | Default | Validation | Takes effect | Persists via |
|---|---|---|---|---|---|---|
| "Default agent model" | row of chip buttons from `agentModels()` (Claude presets only, `src/renderer/src/store/config.ts:401-403`), `aria-pressed` | `defaultModel` | `'claude-opus-5-5'` (`config.ts:557`; UI fallback `:217`) | a preset with no id is ignored (`:838`) | newly spawned agents, on Save | `pending` (`:217-221`) |
| "AI ENGINE PROVIDERS (BYOK)": per-engine base URL | text input x4 (OpenCode, Crush, Pi, Qwen); placeholders are hardcoded English hints | `providerBaseUrls[provider]` | `{}` | trimmed on blur; empty deletes the key; no URL validation | next agent start (unverified), on Save | `useConfigValue` -> draft (`C/AiEnginesSettings.tsx:47-87`) |
| per-engine default model | text input, placeholder "default model (provider/model)" | `providerDefaultModels[provider]` | `{}` | same | same | same |
| Guide links "run Munder Difflin on open models", "set it up on a Mac Mini" | anchors | none | n/a | n/a | n/a | `window.cth.openExternal(OSS_BLOG_LINKS.*)` (`AiEnginesSettings.tsx:93-104`) |
| "Response style" / "Style brief" | 9-row mono textarea, live counter "{{used}} of {{max}} characters", "Reset to default" | `responseStyle` | `DEFAULT_RESPONSE_STYLE` (`src/shared/responseStyle.ts:37`, `config.ts:618`) | `maxLength` 1200 (`RESPONSE_STYLE_MAX`, `responseStyle.ts:49`); normalised on stage; at cap shows "At the limit. Trim the brief to add more." | on Save; per en copy, Claude/Codex/Gemini/Grok on next turn, Cursor/Copilot on next message | `useConfigValue` -> draft (`C/ResponseStyleSection.tsx:40-53`) |
| "Claude Code output style" | native select: Concise, "Off (Claude Code's default)" (value `default`), Explanatory, Learning, plus any custom current value | `claudeOutputStyle` | `'Concise'` (`src/shared/outputStyle.ts:20`) | name regex in `normalizeClaudeOutputStyle` | "Applies the next time an agent starts or restarts." | draft (`ResponseStyleSection.tsx:43,56-57,128-135`) |
| "Max turns per run" | number, min 1, step 10, placeholder "unlimited", note "blank = unlimited" | `maxTurns` | unset | non-positive or non-numeric becomes `undefined`; rounded (`:223-226`) | on Save | read into every save |
| Codex folders | `<CodexFoldersSection>` (other fragment) | n/a | n/a | n/a | n/a | `:882` |

The status line under the brief reads "Saved when you press Save." while pending, else "Using the default brief." or "Edited by you." (`ResponseStyleSection.tsx:116-118`). A comment in SettingsModal still says this section "saves itself through updateConfig" (`:857-859`); the code no longer does.

#### Autonomy & Budgets

| Setting | Control | Config key | Default | Validation | Takes effect | Persists via |
|---|---|---|---|---|---|---|
| "Ask-first — agents pause for tool approval" / "Autonomous — agents act without asking" | toggle button labelled "ask-first" / "autonomous" | `autoMode` | `false` (`config.ts:548`) | boolean | newly spawned agents; on Save | `pending` (`:197-202`) |
| "Who can add agents" (hardcoded English, including both descriptions) | toggle "me and {godName}" / "only me" | `orchestratorMaySpawn` | `true` (`config.ts:549`) | boolean | on Save | `pending` (`:204-209,910-926`) |
| "{{god}} may add lasting agents" | toggle "me and {{god}}" / "only me" | `orchestratorMayAddLasting` | off (absent; `:211`) | boolean | on Save | `pending` (`:211-216`) |
| "Circuit breaker" | on/off | `circuitBreaker.enabled` | `true` (`src/main/breaker.ts:86-87`) | boolean | on Save | read into every save (`:264-278`) |
| "token velocity (tok/min)" | number, step 1000, placeholder "e.g. 200000" | `circuitBreaker.tokenVelocityPerMin` | blank; main falls back to 60 000 (`breaker.ts:91`) | non-finite -> undefined; no lower bound enforced (0 and negatives pass) | on Save | same |
| "repeated-tool limit" | number, step 5, placeholder "default" | `circuitBreaker.repeatedToolLimit` | blank -> 8 (`breaker.ts:89`) | rounded | on Save | same |
| "error-storm limit" | number, step 5, placeholder "default" | `circuitBreaker.errorStormLimit` | blank -> 5 (`breaker.ts:90`) | rounded | on Save | same |
| "Hard stop" | toggle "steer first" / destructive-styled "kill on trip" | `circuitBreaker.hardStop` | `false` (`breaker.ts:88`) | boolean | on Save | same |
| "Ticket key prefix" | 3-char text input, forced uppercase, non-alphanumerics stripped as typed | `ticketPrefix` | unset; placeholder is the current prefix from `window.cth.hiveTicketPrefix()` or `V53` | `^[A-Z][A-Z0-9]{2}$` or empty; `aria-invalid` and coral border when invalid; staged on blur only when valid (`:291-294,353-366`) | new cards, on Save | `pending` |
| "archive done tasks after (days)" | number, min 1 | `taskHygiene.doneArchiveDays` | 2 (`src/shared/taskHygiene.ts:52-58`) | only finite > 0 values written; blank or 0 reads as default (`:295-302`) | on Save; staged on blur | `pending` (`:1027`) |
| "flag untouched tasks after (days)" | number | `taskHygiene.staleFlagDays` | 14 | same | same | same |
| "archive untouched tasks after (days)" | number | `taskHygiene.staleArchiveDays` | 21 | same | same | same |
| "remind about an open question after (days)" | number | `taskHygiene.askNagDays` | 7 | same | same | same |
| "condense the board past (tokens)" | number | `taskHygiene.boardTokenCap` | 50 000 | same | same | same |

Visual bug visible in `docs/screenshots/classic/budgets.png`: the ticket prefix hint ("Three capital letters or digits, a letter first. New cards get keys like OFF-299.") renders in the uppercase pixel display font at heading size, because the hint `<span>` sits inside the `<label>` that carries the label style and only overrides size and colour (`SettingsModal.tsx:354,364`).

The floor-wide token budget was removed; per-period token limits are set on the orchestrator's Budget tab and each agent's side panel, not here (`:250-253`).

#### MCP Servers

`McpDefaultsSettings` (`C/McpDefaultsSettings.tsx`): heading "Default MCP servers" and a paragraph stating the servers are merged into each new agent's session settings and that changes apply the next time an agent starts (`:56-59`). Entries from `MCP_CATALOG` are grouped by tier in the order safe-readonly, write, secret (`:10,62-136`); the two consent tiers get a maroon (`#6E1423`, hardcoded) heading and border when on.

| Tier | Entries (id) | Default |
|---|---|---|
| "Safe and read only (on by default)" | sequential-thinking, time, fetch, context7 | on (`src/shared/mcpCatalog.ts:87-118`) |
| "Write access (consent required)" | terraform, filesystem, git, playwright, chrome-devtools | off (`mcpCatalog.ts:126-173`) |
| "Needs a secret or API key (consent required)" | github, dbhub, mcp-toolbox-databases, brave-search, firecrawl | off (`mcpCatalog.ts:176-237`) |

Each row is label + mono id + description and a bare `<button>` reading "on"/"off". The toggle writes **immediately**: `window.cth.updateConfig({ mcpDefaults: {...config.mcpDefaults, [id]: {enabled} } })`, then shows "{{id}}: on" for 1.8 s or "could not save" for 2 s (`:37-49`). It does not use the page draft, so the footer Save and the "unsaved changes" note do not apply to it. Despite the "consent required" wording there is no consent dialog; the click is the consent. None of this component's strings exist in en.json (no `mcpDefaults` block), so every locale shows the inline English defaults. `<AgentMcpGrants>` follows under a rule (`SettingsModal.tsx:1138-1140`; other fragment).

#### Voice ("Orchestrator's voice")

| Setting | Control | Storage | Default | Takes effect | Persists via |
|---|---|---|---|---|---|
| "OpenAI API key · voice" | `type="password"`, `autoComplete="off"`, placeholder `sk-…` or "key saved — paste a new one to replace it"; status line with a dot: "Saved when you press Save." / "Key saved — Talk is ready…" / "No key yet — Talk stays disabled until one is saved." | main's write-only secret broker, slot `openai` (same slot as the OpenAI provider key in Integrations) | none | on Save | draft task `key:openai` -> `window.cth.providerKeySet({backend:'openai', key})`; on success `setHasOpenAiKey(true)` and the field clears (`SettingsModal.tsx:45-49,431-442,1158-1177`) |
| Audio devices | `<RealtimeDevicePicker>` (voice fragment) | n/a | n/a | n/a | `:1179` |
| "Idle auto-disconnect" | select: 30 seconds, 1, 2, 3, 5, 10 minutes, "Off (never)" (value 0) | `realtimeIdleDisconnectMs` | `180000` (`config.ts:591`) | on Save | `pending` (`:1182-1198`) |

The key can also be saved without opening Settings: when no key is stored the Talk button shows an info icon whose popover (portalled to `<body>`, `role="dialog"`, z-index 460) contains "Talk needs an OpenAI API key. It stays on this computer, and OpenAI bills it per minute of voice.", a link to platform.openai.com/api-keys, an autofocused password field with "Save" (Enter also saves; IME composition is ignored), and "set it up now" which deep-links to the Voice section (`C/RealtimeMichaelToggle.tsx:120-136,280-372`). That path writes immediately, unlike the Settings field.

#### Memory & Knowledge

| Setting | Control | Config key | Default | Takes effect | Persists via |
|---|---|---|---|---|---|
| "Cross-session recall" | on/off, disabled when the memory engine is unavailable; state word beside it ("Not set up" / "off" / "On · ready" / "On · getting ready…") from `window.cth.memoryStatus()` | `semanticMemory` | `true` (`config.ts:566`) | on Save | `pending` (`:227-246,1055`) |
| "Search language" (only when available and on) | select "Fast · English only · ~90 MB" / "Multilingual · all languages · ~300 MB" | `embeddingModel` (`minilm` / `embeddinggemma`) | `'minilm'` (`config.ts:567`) | on Save (triggers a model download; unverified when) | `pending` (`:234-238,1071-1079`) |
| "Memory folder" + "Show in folder" | read-only path (macOS home shortened to `~`), button disabled until initialised | none | "Created the first time an agent writes a note." | immediate | `window.cth.revealPath(path)` (`:1082-1092`) |
| "Codex memories in search" (only if a Codex agent exists) | one on/off row per Codex agent with "Copied into search" / "Not copied" | `agentCodexMemoryOn` | off for every agent | **immediately**; not part of Save | `window.cth.setAgentCodexMemory(agentId, on)` (`C/settings/CodexMemorySwitches.tsx:26-32`) |
| "Enterprise knowledge base" | on/off | `knowledgeGraph.enabled` | `false` (`config.ts:614`) | on Save | `pending` (`:381-388`) |
| "add files…" (when on) | button, then "{{count}} document(s) indexed" and a result note | none | n/a | **immediately** | `window.cth.kgAddFiles()`, `window.cth.kgStatus()` (`:376-401`) |

The Knowledge Graph result note is hardcoded English ("added 2 documents, 1 failed", `:397`) and document-count pluralisation is done with two keys and an `=== 1` test instead of i18next plurals (`:1122-1124`).

#### Keys and secrets editors (mounted inside Integrations)

`C/settings/KeysSecretsSection.tsx` exports three editors that the Integrations screen draws in its detail pane; they stage into whichever draft the surrounding `SettingsFrameProvider` supplies.

- **`ProviderKeySetup`** (`:54-117`): one of five backends, Anthropic, OpenAI, Google Gemini, OpenRouter, Groq, each mapped to an env var (`C/settings/providerKeys.ts:13-19`). Layout: "Running agents can use a key or secret the moment you save it, with no restart.", an explanatory paragraph, a password input (`autoComplete="off"`, placeholder "paste {{label}} key" or a "stored" placeholder), "Remove" (only when a key exists) which flips to "Undo" until Save, a note "Saved when you press Save." / "Removed when you press Save.", and "Agents read it as {{ENV_VAR}}." Typing creates draft task `key:<backend>`; clearing the field drops it. On commit: `window.cth.providerKeySet({backend, key})` or `window.cth.providerKeyClear(backend)`; a refused key throws so the task stays queued (`providerKeys.ts:41-52`).
- **`CustomSecretSetup`** (`:122-179`): replace or remove one saved custom secret; warns in the waiting colour when the name collides with a service connection id. Tasks call `window.cth.customSecretSet({name, value})` / `window.cth.customSecretRemove(name)`.
- **`AddSecretSetup`** (`:183-239`): Name (mono, placeholder `MY_API_TOKEN`, `aria-invalid`, live `role="alert"` problems: "Use only capital letters, digits and underscores." / "Keep the name to 64 characters or fewer." / "The app sets this one itself. Pick another name." / "Give it a name.") and Value (password). A task exists only while both are valid; renaming drops the old task.

Secrets are write-only: no value is ever read back to the renderer, only "set or not"; inputs are `type="password"` with no reveal toggle; the typed value lives in component state until Save or unmount (`KeysSecretsSection.tsx:16-17`, `providerKeys.ts:1-7`). Storage is main's encrypted secret broker (documented by the integrations/main fragments).

**API auth form helper** (`C/settings/apiAuthForm.ts`): pure functions used by the custom API connection editor. Modes offered: none, bearer, header, prefix, query, basic (`:22`; a `github` mode exists in the type only). `apiAuthPreview` returns a display line with `****` in place of the secret, for example `X-Api-Key: ****` or `?key=****` (`:37-60`); `validateApiAuth` returns the name of the first unfilled field (`header`, `prefix`, `param`, `user`) using the same regexes main checks on save (`:26-28,64-78`). It never receives a secret.

#### Accessibility and keyboard, Settings

Implemented: nav uses `<nav aria-label>` and `aria-current`; default-model chips use `aria-pressed`; selects and password fields carry `aria-label`; ticket prefix and secret name set `aria-invalid`; `InfoTip` and `CollapsibleSection` have correct expanded/controls wiring; `GraphicsSetting` failure and secret-name problems use `role="alert"`.

Gaps: the modal container has no `role="dialog"`, no `aria-modal`, no label association, no focus trap and no initial focus (`SettingsModal.tsx:1255-1278`; `PixelPanel` renders plain divs, `C/PixelPanel.tsx:57-77`). Esc does not close Settings. On/off buttons expose state only through their text and colour (no `aria-pressed` or `role="switch"`). The "Change home" option cards are buttons with `◉`/`○` glyphs rather than a radio group. The Graphics button group has an `aria-label` on a plain div with no role (`GraphicsSetting.tsx:83`). The unsaved prompt is a blocking native `window.confirm`. Inputs set `outline: none` with no replacement focus style in the kit (`classicChrome.ts:68-78`).

---

### Usage limits chip and panel (`C/limits/LimitsChip.tsx`, 789 lines; `limitsView.ts`; `LimitsLogo.tsx`)

**Placement.** In the title bar before the theme button; `margin-inline-start: auto` makes it the element that pushes the right-hand cluster (`App.tsx:460-462`, `LimitsChip.tsx:660`). Screenshots show it as four cells, for example "36% / 26% / 0% / 8%" with a chevron (`docs/screenshots/classic/budgets.png`, top right).

**Data.** One call: `window.cth.usageLimits({ fresh })` (IPC `telemetry:usageLimits`, `src/preload/index.ts:928-929`), returning a snapshot that `limitsView()` turns into per-engine records (`state`: ok / no-reading / not-available / not-installed; `windows` with `kind` 5h / weekly / other, `usedPercent`, `resetsAt`; `plan`, `apiKey`, `failed`, `asOf`, `source`, `fromAgent`). Engines known: claude, codex, antigravity, grok, opencode (`src/shared/usageLimits.ts:20`); OpenCode never has figures. No credential reaches the renderer, only the plan name (`LimitsChip.tsx:23-25`).

**Refresh cadence** (`LimitsChip.tsx:41-80,467-474`): on mount, one read of what main has kept, then one quiet `fresh` read; every 60 s a kept-only read; opening the panel and "Check now" trigger a `fresh` read. Main asks each engine at most once per 5 minutes (`src/main/usageLimits.ts:34`). A local clock ticks every 30 s so ages and "Resets in" move. A failed read keeps the previous figures; with none it sets a `not-read` state.

**Chip looks** (user preference, stored per window in `localStorage` key `cth.limits.prefs`, default `{ engines: [claude, codex, antigravity, grok], look: 'all' }`, synced across windows via the `storage` event; `limitsView.ts:145-173`, `LimitsChip.tsx:460-466`):

| Look | Chip content |
|---|---|
| All engines | one 44 px cell per picked engine in fixed order: vendor mark, whole percent used (`<1` for tiny use), a 5 px bar. Only the closest engine, and only at 80% or more, adds its reset time (beside it, or after the last cell when 4+ cells) |
| Closest only | one cell for the engine closest to a limit, always with reset time |
| Icon only | a clock icon; when the closest engine is at 80%+ its cell appears too |

The chip auto-downgrades (all -> closest -> icon) when the title bar lacks room: two hidden measuring copies are rendered and compared with the free width on every layout and on resize (`:428-438,504-517,625-627`). Amber (lemon) from 80% by the displayed whole figure; never red (`limitsView.ts:9-10,100-103`). A cell whose engine's last read failed is drawn at 60% opacity. Loading shows pulsing skeleton cells; no data shows the clock icon and "Limits" (`:539-556`). `aria-label` is "Usage limits. Closest to its limit: {{engine}}, {{window}} at {{pct}} percent. {{reset}}" or "Usage limits"; `aria-haspopup="dialog"`, `aria-expanded`.

**Panel** (430 px, clamped to the window with an RTL-aware shift, z-index 1000, `role="dialog"`; `:519-534,628-652,696`):

- Head: "Usage limits", a freshness line ("Checking" / "Figures up to {{time}} old" / "Most figures up to {{time}} old"), ghost button "Check now" (tooltip "Check now. Each engine is asked at most every 5 minutes."; spins for at least 500 ms so an instant cooldown answer is still visible), and a lemon scan line while busy.
- Rows with figures, closest first; the order is frozen when the panel opens so a refresh never moves a row under the pointer (`limitsView.ts:114-119`). Each row is a button (`aria-expanded`) showing the vendor logo and name, plan ("Claude Max", "ChatGPT Plus", "API key"), a status tag ("Limit reached" at 100, "Near the limit" from 80, "Not updated" after a failed ask, or "{{time}} old" past 15 minutes), and one meter per reported window in that vendor's style: Claude a terracotta bar, Codex 20 monospace blocks plus "% left", Antigravity a blue bar per model group plus "% left", Grok Build a thin line labelled "Weekly credits". Meters carry `role="meter"` with `aria-valuenow`. A window whose reset time has passed drops its number: "Reset at {{time}}. No new figure since." (`:209-253`). Clicking a row expands provenance: "As of {{time}} ago", "From {{agent}}'s last reply" (name looked up via `window.cth.hiveRegistry()`), "The app asked {{engine}}", plan note (`:280-294`).
- Rows without figures ("quiet" rows) below, each with a tag ("Not installed", "No reading yet", "Not available", "Not updated") and a plain reason, for example "OpenCode gives the app no limits to read…", "{{engine}} is signed in with an API key, which has no plan limits.", "No reply from a Claude Code agent since the app started…" (`:132-144,341-355`).
- Loading: "Reading your limits. This can take a little while." plus skeleton rows. Whole-read failure: an info row "Could not read the limits just now. Check now tries again, at most every 5 minutes." Empty-but-read: a footnote explaining where each engine's figures come from (`:641-648`).
- Foot, folded by default: "Show in the top bar" with a `role="radiogroup"` segmented control (All engines / Closest only / Icon only) and `role="checkbox"` engine pills (OpenCode disabled with a tooltip), and "The top bar always shows percent used." (`:372-424`).

**Keyboard.** Enter/Space on the chip opens the panel and moves focus to the first row (or Check now); a mouse click does not move focus. Arrow Up/Down, Home, End move between rows. Esc closes and returns focus to the chip; an outside mousedown closes (`:488-502,597-603,615-620`). Reduced motion disables the pulse, drop and scan animations (`:781`).

**Implementation notes.** All CSS is a ~120-line template string injected into `<head>` once at module load (`:659-789`), separate from the inline-style convention used elsewhere. Vendor SVGs for Codex and Grok are injected with `dangerouslySetInnerHTML` from bundled assets (`LimitsLogo.tsx:23-25`). Percent figures are wrapped in `<bdi dir="ltr">` so Arabic does not flip the sign (`:159,200-206`). i18n keys live under `pro.limits.*`.

---

### Updates

The app never downloads or installs anything. Main polls GitHub `releases/latest` 30 s after boot and every 6 hours (`src/main/updater.ts:28,369`) and pushes an `UpdateStatus` (`idle | checking | not-available | available{version,url,notes} | just-updated{version,notes} | error{message}`, `src/shared/updateState.ts:14-26`). Three surfaces subscribe independently via `window.cth.onUpdateStatus` and each pulls `window.cth.updateCurrent()` once on mount to recover a push that predates the window. `reduceStatus` keeps an "available" notice from being wiped by a later check (`updateState.ts:123-129`).

#### UpdateBadge (title bar, `C/UpdateBadge.tsx`, `C/updateBadgeState.ts`)

A button next to the logo that always shows `v<version>`.

| State | Label after the version | Tone | Click |
|---|---|---|---|
| idle (never checked) | none | grey | `window.cth.updateCheckNow()` |
| checking | "checking…" | grey, disabled, `aria-busy` | none |
| not-available / just-updated | "latest" | grey | check again |
| error | "update check failed" (title carries the message) | amber chip | check again |
| newer release known | "v{X} available" | mint chip | `window.cth.updateOpenRelease(url)` |

(`updateState.ts:147-172`, `updateBadgeState.ts:54-76`.) After a manual check that finds nothing, a 300 px popover (`role="status" aria-live="polite"`) appears under the badge for 3.5 s: "You are on the latest version." / "v{X} is the newest release. Checked just now." (`UpdateBadge.tsx:70-95`, `updateBadgeState.ts:46-50`). This exists because a successful no-update check was otherwise indistinguishable from a dead click. All badge copy is hardcoded English.

#### UpdatesSection (Settings -> General, `C/UpdatesSection.tsx`, `C/updates/useUpdatesSection.ts`)

A heading "Updates", a headline and detail line, an optional secondary "Check again" button, a primary button, and up to a few bullet lines of release-notes digest (`summarizeReleaseNotes`).

| State | Headline | Detail | Buttons |
|---|---|---|---|
| idle | "You're on v{{v}}" | "Updates are checked automatically every 6 hours. Check now if you want to be sure." | "Check for updates" |
| checking | "You're on v{{v}}" | "Checking for a newer release…" | none |
| not-available | "v{{v}} is the latest version" | "You're already up to date — nothing to install." | "Check again" |
| available | "v{{version}} is available" (bold) | "You're on v{{v}}. Releases ship as source, so build it the way you built this one." | secondary "Check again", primary "Open release page" |
| error | "Update check failed" | "{{message}} (you're on v{{v}})." | "Try again" |

(`useUpdatesSection.ts:77-110,120-150`.) `just-updated` falls into the idle copy here. Unlike the badge and toast, these strings are translated. The explicit `flexShrink: 0` on the buttons is a workaround for the label wrapping through the fixed-height button border (`UpdatesSection.tsx:58-66`).

#### UpdateToast (`C/UpdateToast.tsx`)

Mounted once in the app overlay slot (`App.tsx:637-644`); renders nothing until the boot gate has settled (`:145`). Only `available` and `just-updated` are toastable; a lower-ranked status never erases an unanswered toast (`:50-52,92-99`).

- Corner card (max 340 px): sparkle icon, "v{X} is available", "Releases ship as source. Build it the way you built this one; the release page has the notes.", and when the release body yields a digest, a "What's new" list (max height 96 px, scrolls) with "Read more" and, at most once ever per install, "⭐ Star us on GitHub" (`localStorage` flag `cth.updateStarAsked`, spent when shown, not when clicked; `:57-79,133-140`). Buttons: "later" (hides until the next push or app start) and "open release page" (`window.cth.updateOpenRelease(url)`). All copy hardcoded English. `just-updated` with no authored drop shows nothing (`:166`).
- If the release body contains an authored `<!-- drop -->` HTML block (`extractDropHtml`), the corner card is replaced by the ReleaseDrop overlay (`:122,154-164`).

#### ReleaseDrop ("what's new" overlay, `C/ReleaseDrop.tsx`, `C/releaseDropSeen.ts`)

A centred window (height `min(82vh, 720px)`, width derived from height, min-height 420) over a dark dotted scrim at z-index 600. Title bar: three square dots, "MUNDER DIFFLIN v{X} / release notes", an "esc" hint and a 26 px close button (`aria-label="Close release notes"`). Body: an `<iframe srcDoc sandbox="allow-popups" referrerPolicy="no-referrer">` holding the authored HTML under a `default-src 'none'` CSP built by `buildDropSrcDoc(html, theme)`; links open through main's window-open handler into the OS browser. No scripts, forms or same-origin access, so the frame height cannot be measured and the box is a fixed size (`ReleaseDrop.tsx:19-30,140-256`). A loader ("Loading" with three pulsing dots, `aria-hidden`) covers the frame until the iframe's `onLoad` or a 2.5 s cap, whichever is first (`:110,119-131,253`).

Dismissal: Esc, the close button, or a scrim click (`:134-145,216`). The chrome deliberately uses hardcoded landing-site colours and does not follow the app's tokens; only the framed document and the ground under it follow light/dark (`:47-98`). The dialog has `role="dialog"` and an `aria-label` but no `aria-modal`, no focus move and no focus trap.

Seen tracking: closing records the key `<state>@<version>` in a module-level list mirrored to `localStorage` key `cth.releaseDropSeen` (last 8 kept), so remounts, re-pushes and relaunches do not reopen the same page; a new version, or the same version moving from `available` to `just-updated`, is a new key (`releaseDropSeen.ts:36-78,96-102`). This fixed a reported bug where the drop reopened on every shell remount. "Reset & start over" clears it along with every other `cth.*` key.

---

### Slice problems

1. **`SettingsModal.tsx` is 1279 lines with about 40 `useState` hooks in one component** (`:99-442`), four sections inlined as JSX and four delegated. Each on/off row is ~12 lines of copy-pasted markup (for example `:654-664`, `:670-680`, `:746-758`); the shared `OnOff` component exists (`settings/classicBits.tsx:49`) but is not used here.
2. **The "one Save button" rule is not true.** Modal `pending`, save-time typed fields, the shared draft store, and immediate writes coexist (`:146,305-311`; `draftStore.ts`; `McpDefaultsSettings.tsx:40`; `CodexMemorySwitches.tsx:29`; `:728`; `:697-705`; `:393`). A user cannot tell which controls need Save. Integrations adds a second Save and a Discard in the same modal.
3. **Backdrop click discards staged changes without the unsaved prompt** (`:1257` vs `:344-351`).
4. **No modal semantics**: no `role="dialog"`, `aria-modal`, focus trap, initial focus or Esc-to-close on the main Settings modal (`:1255-1278`). The smaller `ClassicSheet` has them (`classicBits.tsx:128-140`), so two modal patterns exist. Unsaved prompt is `window.confirm` (`:347`).
5. **Stale local state.** Field values are captured from `config` once per open via `useState(config.x)`; only two are re-seeded from `getConfig()` (`:445-460`), and the comment explaining why is out of date. A config change from another window or an agent while Settings is open is not reflected and can be overwritten on Save (the breaker patch spreads the stale object, `:269-276`).
6. **Weak validation and silent drops.** Breaker numbers accept 0 and negatives (`:265-277`); idle minutes ignores invalid input with no message (`:668`); AI engine base URLs are not validated (`AiEnginesSettings.tsx:76-78`); a blank hygiene field silently reverts to the default.
7. **Hardcoded English mixed with i18n.** "Sleep agents after inactivity (minutes)" (`:666`), the whole "Who can add agents" row (`:914-923`), KG result note (`:397`), change-home error fallback (`:492`), title bar tooltips, all of UpdateBadge and UpdateToast, ReleaseDrop chrome, the engine endpoint hints (`AiEnginesSettings.tsx:24-29`). Keys used with inline defaults but missing from en.json: `settings.nav.mcpServers`, the entire `mcpDefaults.*` block, `settings.general.updateNotice*`, `settings.general.telemetryDesc`, `updatesSection.sourceDetail`. Manual singular/plural key pair instead of i18next plurals (`:1122-1124`).
8. **Style duplication and one-off styling.** The section-heading style is redefined in `AiEnginesSettings.tsx:31-41`, `McpDefaultsSettings.tsx:22-28`, `UpdatesSection.tsx:23-26` and `classicBits.tsx:41-44` beside `settingsKit`; input styles exist twice (`classicChrome.ts:68-78`, `classicBits.tsx:15-25`). The sleep-timeout row is an unstyled native label and input. MCP uses a hardcoded `#6E1423`. The ticket-prefix hint inherits the display font (visible in `docs/screenshots/classic/budgets.png`). LimitsChip uses an injected CSS string while everything else uses inline styles.
9. **Destructive actions are lightly guarded.** "erase everything & restart" needs two clicks and no typed confirmation (`:561-580`); "Hard stop: kill on trip" and "autonomous" are single toggles; MCP "consent required" tiers have no consent step.
10. **Discoverability.** Worktrees and Danger Zone sit at the bottom of General after a long scroll; the token budget is not in "Autonomy & Budgets" at all (it moved to the orchestrator's panel, `:250-253`); the OpenAI key can be set in three places (Voice, Integrations, the Talk popover) with two different save behaviours; chip display preferences are hidden in a folded footer of the limits panel and stored per window in localStorage rather than in config; Graphics needs Save and then a separate restart prompt.
11. **Three update surfaces each run their own subscription and reducer state** (`updateBadgeState.ts:35-43`, `useUpdatesSection.ts:64-72`, `UpdateToast.tsx:92-114`), with English prose duplicated between `shared/updateState.ts` and the translated copy in `useUpdatesSection.ts`. `docs/screenshots/autonomy.png` is out of date and should not be used as a reference.

Rebuild direction for this slice: one settings store with a schema (key, type, default, validator, apply-timing, scope) from which rows are generated; one explicit persistence policy shown per control (instant vs staged) or instant-apply everywhere with undo; a single modal/dialog primitive with focus management; a real switch control; all copy through i18n with plural support; one update-status store feeding badge, toast and settings; secrets entered in exactly one place.

Unverified in this fragment: when a changed `audience`, `embeddingModel` or `providerBaseUrls` value reaches already-running agents; the exact digest length cap in `summarizeReleaseNotes`; internals of `RealtimeDevicePicker`, `SetupPanel`, `WorktreesPanel`, `CodexFoldersSection`, `AgentMcpGrants` and `IntegrationsScreen` (owned by other fragments).


---

## 9. Reference: the IDE panel, the two editor stacks, markdown rendering

### The IDE panel (`src/renderer/src/ide/*`, `src/shared/ide*.ts`)

All paths below are relative to the repo root. `IdePanel.tsx` means `src/renderer/src/ide/IdePanel.tsx`; other files in `src/renderer/src/ide/` are named by file name only. Claims marked "unverified" were not confirmed in code I read.

#### What it is

A full-window overlay (`position: fixed; inset: 0; z-index: 290`, `IdePanel.tsx:907-913`, `ideShortcutRules.ts:14`) holding a file tree, a workspace search, a git sidebar, a tab strip and a Monaco editor. It is mounted only while `store.ideOpen` is true (`src/renderer/src/App.tsx:626`), so all its React state dies on close; only the items listed under "Persistence" survive. It covers the app title bar and draws its own 40px top bar that doubles as the window drag region (`IdePanel.tsx:915-925`).

Design intent per the file header (`IdePanel.tsx:1-35`): "nothing open is a place" (the Home tab), one search answering both file names and text, sidebar with three tabs, per-file controls in a crumb bar, one 24px status line. Cmd+W is deliberately not bound because the macOS app menu owns it as close-window (`IdePanel.tsx:29-31, 805-807`); tabs close by their x or middle click.

#### How it opens, and on what root

| Entry point | Call | Reference |
|---|---|---|
| "IDE" button in an agent's sidebar detail header | `setIdeOpen(true, agent.id)` | `src/renderer/src/components/AgentDetailPanel.tsx:192` |
| "IDE" button in Michael's Command Center header | `setIdeOpen(true, selectedId)` | `src/renderer/src/components/CommandCenterPanel.tsx:203-206` |
| "IDE" button in the fullscreen terminal header | `setIdeOpen(true, agent.id)` | `src/renderer/src/components/FullscreenTerminal.tsx:1111` |
| File path link clicked in a terminal | `openFileInIde(path, location)` | `src/renderer/src/components/terminalPool.ts:1348` |
| Keyboard chord, any screen behind the hive picker | `setIdeOpen(true)` (no agent named) | `IdeShortcut.tsx:20-24`, mounted at `App.tsx:625` |
| "Open in the IDE" in the sidebar Files tab | `openFileInIde(abs)` | `src/renderer/src/components/FilesTab.tsx:44-47` (this component has no mount site, see "Two editor stacks") |
| Project open | `openProjectInIde(root)` | `src/renderer/src/store/store.ts:1409-1412`; no caller found by grep in `src/` (unverified whether another agent's scope calls it) |

There is no title-bar IDE button; the store comment that says "Toggled from the title-bar IDE button" (`store.ts:263-266`) is stale (`App.tsx:475-476` says the button moved to agent level).

Store fields (`src/renderer/src/store/store.ts:258-280, 440-457`): `ideOpen`, `ideAgentId` (who the IDE was opened for), `ideProjectRoot` (a project folder with no agent), `ideInitialFile` + `ideInitialLocation` (a queued absolute path and optional line/column, consumed once), `ideOpenNonce` (bumped on every open so an already-mounted panel can react). `openFileInIde` resolves the owning agent with `ownerOfPath` (the agent whose `cwd` contains the path; case-insensitive for Windows drive/UNC paths, `ownerOfPath.ts:3-14`) so a terminal link opens the right workspace even with nothing selected (`store.ts:1391-1401`). Closing clears `ideAgentId` (`store.ts:1403-1408`).

Root selection at mount (`pickIdeTarget`, `IdePanel.tsx:163-173`), in order:
1. `ideProjectRoot` if set: that folder, no agent.
2. The agent named by `ideAgentId`, if it has a `cwd`.
3. A guess: the selected agent, else the orchestrator, else the first agent. Marked `inferred`; the top bar then appends "(assumed)" and the tooltip reads "No agent was named when the IDE opened — showing {{name}}'s workspace (the current selection)" (`IdePanel.tsx:932-946`, en.json `idePanel.workspaceInferred`).
4. Nothing: the panel shows the no-workspace empty state.

The root is always an agent's `cwd` (or a project folder). There is no "open folder" dialog.

**Keyboard chord.** Cmd+I on macOS, Ctrl+I elsewhere (`ideKeys.ts:26-32, 61-73`). Rules:
- The modifier is the platform's only: Cmd without Ctrl on Mac, Ctrl without Meta elsewhere. Ctrl+I on a Mac is left to the terminal (Tab in readline, jump-forward in vim) (`ideKeys.ts:46-51, 62`).
- Shift or Alt held: not the chord (`ideKeys.ts:63`).
- `key` is matched case-insensitively (caps lock); when `key` is non-ASCII (Arabic, Russian layouts) the physical `code === 'KeyI'` is used; an ASCII `key` that is not `i` never falls back, so Dvorak users press the key labelled I (`ideKeys.ts:64-72`).
- A letter was chosen because punctuation needs Shift/Alt on German/French/Nordic layouts; not E because Ctrl+E is end-of-line in shells (`ideKeys.ts:27-31`).
- The chord only opens. With the IDE open it is left to Monaco (trigger suggest) (`ideKeys.ts:75-79`).
- Suppressed while a modal covers the window. There is no shared "modal open" flag across the app's roughly twenty overlays, so `coveredAboveIde` asks the DOM: take `elementsFromPoint` at the window centre, walk each hit's ancestors, and return true if any is `position: fixed` with `z-index > 290` and at least 90% of the window in both dimensions (`ideShortcutRules.ts:24-53`). Toasts and tooltips are too small to count.
- The terminal's key handler asks the same predicate (`ideChordOpens`) so xterm does not swallow a key the window listener is going to ignore, or vice versa (`ideShortcutRules.ts:63-68`, `terminalPool.ts:381-384`).
- `IdeShortcut` is mounted beside the panel inside the main shell, not on onboarding or the hive picker, so the flag cannot be set behind a "door" (`IdeShortcut.tsx:5-8`).

**Focus on open (bug workaround).** The chord is pressed from a focused terminal. The first version left focus there, so typing went into a hidden CLI and the Esc that closed the IDE also reached xterm, where Claude Code reads it as "interrupt the turn". `takeFocusForPanel` now focuses the panel root (`tabIndex={-1}`), blurs the previous element if focus could not move, and on unmount restores focus to the previous element only if it is still connected (`ideShortcutRules.ts:93-117`, `IdePanel.tsx:797-800, 907`).

**Opens while already open.** An effect on `ideOpenNonce` (`IdePanel.tsx:673-717`) plans the request with the pure `planIdeOpen` (`ideOpenPlan.ts:26-47`):
- file in the current root: open it (`kind: 'open'`);
- file or agent in another agent's workspace: switch workspace, then the root effect opens the queued file (`kind: 'switch'`);
- same, but unsaved edits exist: refuse and show a dismissible notice, "{{file}} is in {{name}}'s workspace. Save or discard your changes here first, then open it again." (`idePanel.openBlocked`; notice at `IdePanel.tsx:1028-1038`, `role="status"`);
- project opens follow the same rule with `projectIde.openBlocked` (`IdePanel.tsx:680-699`).
A file opened with a line/column gets a reveal and, if markdown, is forced to code view; without a location markdown is forced to preview (`IdePanel.tsx:433-434, 690-691, 712-713`).

#### Layout

```
+--------------------------------------------------------------------------------+
| top bar 40px: [workspace switcher]      [quick open box]   [New file][kbd][Close Esc] |
+----------------------+------------------------------------------+--------------+
| sidebar tabs:        | tab strip 34px (tabs … +)                | project      |
| Explorer|Search|Source| crumb bar 30px (path | per-file controls)| agents 300px |
|                      | editor pane (home / Monaco / preview /   | (only when   |
| active pane          |   diff / image)                          | opened on a  |
| (200–520px, drag)    | status line 24px                         | project)     |
+----------------------+------------------------------------------+--------------+
```

- **Top bar** (`IdePanel.tsx:915-1026`). Left: workspace button showing the agent's sprite portrait, "{{name}}'s workspace" (or the project folder name, or "no agent"), and the root's basename in mono. With more than one distinct agent `cwd` it opens a `role="menu"` switcher listing every workspace (deduped by directory, `IdePanel.tsx:626-635`); the current one is disabled and suffixed "· open". Switching is refused outright while anything is unsaved (tooltip "Save your changes before switching workspace"), with no confirmation dialog by design (`IdePanel.tsx:637-664`). A switch resets tabs, buffers, diffs, git state, search query and recent list. Centre: the Quick Open box (`min(520px, 44vw)`). Right: "New file" button, keyboard-sheet icon button, "Close" button with an `Esc` keycap.
- **Sidebar** (`IdePanel.tsx:1058-1110`). Width 260 default, clamped 200–520, dragged with a 4px splitter (mouse only), saved to `localStorage['cth.ide.sideWidth']` (`IdePanel.tsx:243-245, 868-882`). All three panes stay mounted and are hidden with `display: none`, so search results survive a look at the tree (`IdePanel.tsx:1064-1066`).
- **Editor column** (`IdePanel.tsx:1113-1330`): `TabStrip`, then one of the pane bodies, then the status line.
- **Project agents column** only when `target.project` is set (`IdePanel.tsx:1332-1339`).
- **No workspace** (`IdePanel.tsx:1041-1054`): folder icon, "no workspace", "The IDE opens on an agent's working directory, and no agent in this window has one yet.", then three steps: "Add an agent from the sidebar." / "Give it a working directory while you add it." / "Open the IDE again from that agent."

#### Tabs

Tab model (`IdePanel.tsx:112-120, 136-139`): `{ key, rel, mode }` with `mode` one of `home | edit | diff | revdiff | image`; `revdiff` tabs also carry `revA`, `revB`, `revLabel` and optionally `cwd` (a compare read in another folder). Keys are `mode::rel`, `home::<serial>`, `rev::A::B::rel`, `base::cwd::rev::rel`, or a duplicate's `key#n`.

- The strip always holds at least one tab; closing the last one inserts a Home tab (`IdePanel.tsx:232-234, 452-460`).
- New tabs are inserted after the active tab; an existing key is activated instead of duplicated (`IdePanel.tsx:323-333`).
- Default open routes by extension: images (`png jpg jpeg gif webp bmp ico avif svg`, `src/shared/imageTypes.ts:23-33`) go to the image tab; everything else to Monaco. "view source" on an SVG forces Monaco (`IdePanel.tsx:344-354`).
- Tab visuals (`TabStrip.tsx:145-205`): file icon (always the app yellow, `ideIcons.tsx:82-84`), name, a chip for non-file kinds ("DIFF", the rev label or "REV", "IMG"), a 7px yellow unsaved dot that is replaced by the close button on hover (CSS at `TabStrip.tsx:265-276`), a 2px accent line on the active tab. The strip scrolls horizontally with its scrollbar hidden and ends in a "+" ("New tab") that opens another Home tab.
- Gestures: click selects; Enter/Space on a focused tab selects; middle click closes; right click opens a context menu (`TabStrip.tsx:159-162`).
- Context menu rows (`tabMenuItems`, `TabStrip.tsx:60-67`): "Close tab", "Close others", "Close to the right", then "Discard changes" only on a dirty tab, then "Duplicate tab", and for non-Home tabs "Copy path" and "Reveal in Explorer". The menu closes on outside mousedown, Esc (captured), or window resize.
- Duplicate makes a second tab onto the same buffer (buffers are keyed by path), never a copy (`IdePanel.tsx:492-500`).
- "Reveal in Explorer" only activates the tab and switches the sidebar to Explorer; the tree highlights the active tab's file but folders are not auto-expanded to it (`IdePanel.tsx:790-795`; auto-expansion unverified in `FileTree.tsx`).

#### Buffers, saving and unsaved work

Buffer shape (`IdePanel.tsx:122-128`): `{ content, original, status: loading|ready|error, error?, saveState: idle|saving|saved|error }`, held in a `Record<rel, EditBuffer>` in component state. Dirty means `status === 'ready' && content !== original` (`src/shared/ideBuffers.ts:28-30`).

- **Load.** `ensureEdit(rel)` calls `window.cth.readFile(root, rel)` once per path; a reply that arrives after the workspace changed is dropped, because agent worktrees of one repo share every relative path and B's `package.json` would otherwise land under A (`IdePanel.tsx:284-299`, `ideBuffers.ts:111-117`). The main-side reader caps text files at 2 MB and refuses files with null bytes (`src/main/fs.ts:178-190`).
- **Edit.** Monaco `onChange` writes `content` and resets `saveState` to idle (`IdePanel.tsx:502-504`).
- **Save.** `save(rel)` calls `window.cth.writeFile(root, rel, content)`. On success `original` is set to the exact snapshot written, not the live content, so keystrokes typed during the write stay dirty (`IdePanel.tsx:518-536`). "saved" shows for 1.2 s. Failure sets `saveState: 'error'` with the message as the chip's tooltip.
- **Save chip** (crumb bar; `EditorChrome.tsx:120-167`): "saving", "save failed", "saved", a yellow "Save ⌘S / Ctrl+S" button when dirty, else a muted "saved" with tooltip "no unsaved changes".
- **No save-all command.** Save-all exists only inside the close dialog ("Save all and close").
- **Closing a dirty tab.** `canCloseTab` holds only the last editor tab onto a dirty file; diffs, images, Home and duplicates close freely (`ideBuffers.ts:36-39`). A held tab opens the `UnsavedDialog` (`IdePanel.tsx:462-476`). "Close others" and "Close to the right" silently keep dirty tabs (`ideBuffers.ts:41-49`).
- **Closing the IDE.** Close button and Esc both go through `requestClose`; with unsaved buffers it opens the dialog in `ide` scope listing every dirty file (`IdePanel.tsx:561-572`). Before 0.5.3 the X discarded edits silently (comment at `IdePanel.tsx:561-564`).
- **UnsavedDialog** (`UnsavedDialog.tsx`): `role="alertdialog"`, `aria-modal`, title "Unsaved changes". Tab scope body: "Your changes to {{file}} will be lost if you close it without saving."; buttons "Cancel", "Close without saving", "Save and close". IDE scope body: "These files have changes you have not saved. They will be lost if you close the IDE without saving."; buttons "Cancel", "Discard all and close", "Save all and close". Focus starts on Save (Enter saves); Esc and backdrop click cancel unless a save is running. Files are saved sequentially; if any fails nothing closes and the dialog shows "Could not save {{files}}. Nothing was closed." with failed paths in coral (`IdePanel.tsx:575-587`).
- **Discard.** Tab-menu "Discard changes" resets `content` to `original` (`IdePanel.tsx:611-614`).
- **Trash.** Moving a file to the bin drops its buffer and those under it first, then closes its tabs (`IdePanel.tsx:751-765`).
- **Orphan guard.** An effect reopens a tab for any dirty buffer that has none (`IdePanel.tsx:600-607`).
- **Quit guard.** The panel reports only the count of dirty files via `window.cth.ideDirty(n)` (and 0 on unmount) (`IdePanel.tsx:616-620`). Main keeps a per-window ledger and shows a native dialog on window close/quit: "N file(s) in the IDE has/have unsaved changes." / "Closing now loses them. Unsaved text is never stored. Go back and save with Command S, or discard the changes from the tab menu." with buttons "Go back" / "Lose the changes" (`ideBuffers.ts:80-109`, `src/main/index.ts:1242-1248, 4354, 8351-8352`). This text is hardcoded English and says "Command S" on every platform.
- **External changes are not handled.** There is no file watcher and no mtime check. A buffer is read once and kept for the life of the panel: `ensureEdit` returns early if a buffer exists (`IdePanel.tsx:285`) and `dropTab` never removes buffers (`IdePanel.tsx:452-460`). Consequences (from reading the code, not from running it): reopening a closed file shows the cached text, not the disk; the Explorer "Refresh" re-reads the tree and index only (`IdePanel.tsx:1074`); saving overwrites whatever an agent wrote since the read. The only way to re-read a file is to close and reopen the whole IDE or switch workspace. `ideSession.ts:14-21` records the related decision not to persist unsaved text for the same reason, and notes that a dev renderer reload loses unsaved edits unguarded.

#### Editor pane (Monaco)

`MonacoEditor.tsx` wraps `@monaco-editor/react`'s `Editor`. One instance serves every edit tab; the `value` and `language` props change with the tab (`IdePanel.tsx:1230-1242`).

- Options (`MonacoEditor.tsx:138-152`): JetBrains Mono 12px/20px, minimap off, `automaticLayout`, `tabSize: 2`, `wordWrap: 'off'`, `renderWhitespace: 'selection'`, smooth scrolling.
- Language is chosen by extension in `languageForPath` (`monaco.ts:170-213`): ts/tsx, js family, json, md, py, rb, go, rs, java, c/h, cpp, cs, php, shell, html, css/scss/less, yaml, toml (as ini), xml, sql, dockerfile; otherwise plaintext.
- Theme: Monaco cannot read CSS variables, so a theme named `cth-light`/`cth-dark` is built from resolved `--cth-*` token values and redefined on each theme flip (`monaco.ts:70-167`). Comment: this used to be one hard-wired light theme, so the IDE stayed cream in dark mode. Syntax and diff tints are literal hex.
- RTL workaround: the wrapper is forced `dir="ltr"` because under Arabic `dir=rtl` Monaco "drew no text and mirrored its find bar into itself" (`MonacoEditor.tsx:133-136`, `MonacoDiff.tsx:25-26`).
- Reveal: `{ line, col, length, nonce }` centres the line, selects `length` characters and focuses. Applied once per nonce; the earlier version re-applied on every value change, which put the caret back after each keystroke (`MonacoEditor.tsx:83-103`). The panel passes a reveal only to the tab it belongs to (`IdePanel.tsx:1237-1241`).
- Caret/selection are reported from `onDidChangeCursorSelection` for the status line (`MonacoEditor.tsx:113-121`).
- Cmd/Ctrl+S is also bound as a Monaco command (`MonacoEditor.tsx:107-109`).
- Loading text "loading editor…" is hardcoded English (`MonacoEditor.tsx:137`).

**Find and replace in a file** is Monaco's own widget, not a custom one (`ideFind.ts:5-11`). The panel adds only routing: when focus is in the IDE but not in the editor (tree, tab), Cmd+F / Cmd+Option+F (Mac) or Ctrl+F / Ctrl+H (elsewhere) focus the editor and run `actions.find` / `editor.action.startFindReplaceAction`. Not routed when the event was already handled by Monaco, when focus is outside the IDE, when a modal covers the IDE, or when no editor is on screen (image, markdown preview) (`ideFind.ts:38-86`, `IdePanel.tsx:813-827`).

**Crumb bar** (`IdePanel.tsx:1169-1205, 1372-1382`; `EditorChrome.tsx:52-103`): breadcrumb from workspace basename through folders to the file. Folder crumbs are buttons that open the New File dialog aimed at that folder (tooltip "Put the new file in this folder"); they do not navigate the tree. Right side: for markdown a `code | split | preview` radio group and an outline toggle; "view image" when the file is an image opened as source; a copy-path icon button; the save chip.

**Status line** (`EditorChrome.tsx:173-240`, facts from `src/shared/ideStatus.ts`): branch; "Ln {{line}}, Col {{col}}"; "{{n}} selected" when a selection exists; "{{n}} lines" (split count, matching Monaco); size as UTF-8 bytes; line endings `LF`/`CRLF`/"mixed endings"/"one line", counted from the buffer and never assumed; language label; keyboard-sheet button. No encoding is shown, deliberately (`ideStatus.ts:11-14`). For non-edit tabs a reduced line shows branch, "Not a git repo." and "{{count}} changed" (`IdePanel.tsx:1317-1329`).

**Diff view.** `MonacoDiff.tsx`: read-only side-by-side `DiffEditor`, `ignoreTrimWhitespace: false`. Three sources:
- working tree vs HEAD: `window.cth.gitDiff(root, rel)` returning `{ head, working, isBinary }` (`IdePanel.tsx:301-319`); crumb chip "HEAD · working tree", a refresh button, and "Open file";
- two revisions: two `window.cth.gitShowFile(repo, rev, rel)` calls at the repo's main root (`IdePanel.tsx:358-380`);
- project compare: `gitShowFile(cwd, rev, rel)` against `readFile(cwd, rel)` in the agent's folder (`IdePanel.tsx:385-397`).
States: "loading diff…", the error text in coral, "binary file — no text diff".

#### Markdown view

Markdown (`.md`, `.markdown`) opens rendered by default; the last chosen mode is sticky in `localStorage['cth.ide.mdView']` (`IdePanel.tsx:79-93`). Reason given: most markdown here is an agent's report that a person came to read.

- `code`: Monaco only. `split`: Monaco and preview side by side. `preview`: rendered only.
- **Outline rail** (208px, `MarkdownReview.tsx:37-109`), toggled by the list icon, remembered in `cth.ide.mdOutline` (default on). Headings come from the source via `markdownOutline` (`src/shared/markdownOutline.ts:83-147`): ATX and setext headings, skipping fenced code and YAML front matter, including headings inside blockquotes, each with a 1-based line and a GitHub-style unique slug. Clicking an entry scrolls the preview to the matching rendered heading (matched by position, with a text fallback if counts differ) and puts the editor caret on the source line (`IdePanel.tsx:1222-1225`, `MarkdownReview.tsx:143-159`). The entry at the top of the viewport is highlighted, sampled on scroll through `requestAnimationFrame` (`MarkdownReview.tsx:161-188`); not highlighted in code view.
- Footer of the rail: "{{n}} words", "about {{n}} min to read" (220 wpm, minimum 1), "{{done}} of {{total}} tasks ticked" (`markdownOutline.ts:157-215`). Empty outline: "This document has no headings, so there is nothing to jump between. A line starting with # makes one."
- The preview source is passed through `useDeferredValue` so typing in split view does not block the editor (`MarkdownReview.tsx:132`).
- Clicking a relative `.md` link opens that file in a new edit tab in preview mode (`IdePanel.tsx:1254-1257`).

#### Image view

`ImagePreview.tsx`: bytes come from `window.cth.readBinary(root, rel)` (10 MB cap in main, `src/main/fs.ts:212`) and are shown through a `blob:` URL that the `useWorkspaceImage` hook creates and revokes (`src/renderer/src/hooks/useWorkspaceImage.ts:34-60`). The tab body is keyed by tab so switching image tabs unmounts and revokes (`IdePanel.tsx:1153-1155`). Own bar instead of the crumb bar: path, `W×H` once decoded, byte size, a `fit | 1:1` radio group (fit only shrinks; 1:1 scrolls), "view source" for SVG, copy path. Background is a token-coloured checkerboard so transparency is visible in both themes. States: "loading image…", the IPC error, "could not decode this image — the file may be corrupt or misnamed". SVGs are safe through `<img>` (no scripts or external fetches).

#### Sidebar panes

**Explorer** (`IdePanel.tsx:1067-1092`; tree in `src/renderer/src/components/FileTree.tsx`). Header shows the folder name with three hover-revealed icon buttons: new file, "Collapse all folders", "Refresh". The tree lists directories lazily through `window.cth.listDir(root, rel)` (`FileTree.tsx:140-152`), hides only `.git` and `node_modules` (`FileTree.tsx:91`), shows a git status letter per changed file and a dot on closed folders containing changes (badges derived from the same status the Changes list uses, `IdePanel.tsx:552-554`), and shows last-modified times instead when the folder is not a git repo (`showTimes`, `IdePanel.tsx:1088`). Right-click menu: "New file", "New folder", "Rename", "Copy path", "Move to Bin"; names are typed inline in the row and errors print on the row (`FileTree.tsx:461-480`). The IPC is owned by the panel: `createFile`, `makeDir`, `renamePath`, `trashPath` (`IdePanel.tsx:735-767`). Delete goes to the OS bin with no confirmation because the label says so (`FileTree.tsx:41-43`). Rename does not update open tabs or buffers for the renamed path (no handling in `IdePanel.tsx:747-750`).

**Search** (`SearchPane.tsx`). One input ("Find in this workspace") with three toggles: `Aa` match case, `ab` whole word, `.*` regular expression. Results: a "File names" section, then "In files" grouped per file with a fold chevron, hit count pill, and each hit as line number plus the line with the match marked. A summary line states every ceiling: "Reading the file list…", "Searching…", "{{hits}} in {{files}} files · {{n}} file names", "The file list stopped at {{n}} files, so a match past that one will not appear.", "Showing {{shown}} of {{total}}. Type more to narrow it.", "Showing the first results only. Narrow the search to see the rest." Idle hint: "Type to search every file in the workspace. Names and contents both answer." Enter runs the content search immediately. No replace-in-files.

**Source control** (`SourceControlPane.tsx`), a three-way segmented control:
- **Changes**: the union of unstaged, staged and untracked files with one status letter each (`IdePanel.tsx:544-551`); clicking opens a working-tree diff tab. States: "Not a git repo." + "Run git init in the agent's terminal.", "working tree clean". Footer hint: "Click a file to read its diff against HEAD. History and Compare open REV tabs the same way." Git status and branch are polled every 4 s while the IDE is open (`IdePanel.tsx:507-515, 538-542`) via `gitIsRepo`, `gitStatus`, `gitBranch`.
- **History** (`GitPanes.tsx:71-169`): commit graph (`CommitGraph` from `components/git/`) from `gitLogGraph(gitRoot, pages*200)`, at the repository's main root so every agent worktree branch appears; "load older…" adds 200. Selecting a commit lists its files (`gitCommitFiles`); clicking a file opens a `sha^ → sha` diff tab. "jump here" checks out the commit (detached HEAD) after a native `window.confirm` ("Jump the repo to {{sha}} … This detaches HEAD. Blocked automatically if the tree is dirty or an agent is mid-run.") via `gitCheckout(gitRoot, sha, true)`.
- **Compare** (`GitPanes.tsx:173-271`): base and compare `<select>`s over local+remote branches (`gitBranches`), base guessed as `main`/`master`, a swap button, `↑ahead ↓behind`, a toggle between "since common ancestor" (three-dot, default) and "literal difference", the file list from `gitCompareRefs`, and "switch to {{branch}}" which checks out the compare branch after `window.confirm` (`gitCheckout(gitRoot, head.replace(/^origin\//,''), false)`).

Git capability in the IDE is therefore read plus checkout only: no stage, unstage, commit, discard, push, pull or branch creation.

**Project agents** (`ProjectAgentsPanel.tsx`), right column, project opens only. Title "Agents on this project" with a "Read again" button. A root card (folder name, branch, "Files not committed: N", "Back to the project"), then one card per agent on the project (name, "Temp" chip, "Working"/"Idle" chip, branch, "Files not committed: N", "Commits not on {{base}}: N"). "Open files" moves the tree into that agent's worktree; "Compare" lists files changed since the branch left its base (committed via `gitCompareRefs(path, base, 'HEAD', 'three')` plus uncommitted via `gitStatus`) and opens each as a diff tab. With no git: "This folder has no git, so there are no branches and no compare." and a button "Ask {{name}} to set up git" that enqueues a message to the orchestrator through `store.enqueueMessage` (`ProjectAgentsPanel.tsx:132-138`); the app never runs `git init` itself. Calls: `gitIsRepo`, `gitWorktrees`, `listOwnedWorktrees`, `gitStatus`, `worktreeWork`, `gitCompareRefs`.

#### Home tab

`HomeTab.tsx`: title (the workspace name), subtitle "{{folder}} on {{branch}} · {{count}} changed", a large search box with the same answer the quick open gives (cap 6 per section, no command rows), three "doors" ("New file" / "Open file" / "Search in code" with their keycaps), a "Recent" list (last 8 opened files per root, `localStorage['cth.ide.recent::<root>']`, `IdePanel.tsx:76-78, 335-342`; empty: "Nothing opened yet.") and a "Changed" list that opens diffs (empty: "working tree clean"). Enter in the box opens the first row; Esc clears it.

#### File index, Quick Open and workspace search

One hook, `useWorkspaceSearch` (`useWorkspaceSearch.ts`), backs the Search pane, the top-bar Quick Open and the Home box.

- **Index.** No find-by-name IPC exists. The renderer walks the tree breadth-first through `window.cth.listDir`, one directory per call (`src/shared/ideFileIndex.ts:81-114`). Limits: 20,000 files and 4,000 directory listings; when cut short the index is a prefix of the tree (breadth-first so top-level files survive) and the UI says so. Skipped directory names (`ideFileIndex.ts:48-52`): `.git node_modules dist out build coverage .next .nuxt .cache .turbo .parcel-cache __pycache__ .venv venv .mypy_cache .pytest_cache target vendor Pods .gradle .dart_tool`, a deliberate near-copy of main's `SEARCH_SKIP_DIRS`. `.gitignore` is not read. Unreadable folders are skipped. Symlink cycles are bounded only by the directory cap. Rebuilt per root, on `reindex()`, and whenever the panel bumps `indexNonce` (file created, renamed, trashed, or Explorer refresh); the old list stays on screen during a rebuild (`useWorkspaceSearch.ts:97-110`).
- **Name matching** (`ideFileIndex.ts:156-198`): substring, not fuzzy (stated reason: fuzzy hits are unexplainable). Whitespace splits terms; all must appear in the path; the first term is highlighted. Rank: exact name, name prefix, name contains, folder-only; then shorter path, then alphabetical. Default limit 60. Debounced 120 ms.
- **Content search**: `window.cth.searchFiles(root, query, { caseSensitive, wholeWord, regex })`, debounced 250 ms, immediate on Enter in the Search pane. Main limits (`src/main/fs.ts:307-448`): 500 hits by default, 5 s time budget, files over 1 MB skipped, binary files skipped by an 8 KB null-byte sniff, lines clipped to 400 chars; the result carries `truncated` and `filesScanned`. Column and length come from main's matcher so highlight and editor selection agree.
- **Cancellation**: none in main. The renderer only ignores stale replies with a run counter (`useWorkspaceSearch.ts:91-93, 131-134`).
- **Quick Open** (`QuickOpen.tsx`): placeholder "Search files or text in this workspace". Popover (`role="listbox"`) with sections "Files" (5), "In files · N in M files" (5), a "Show all N in the Search tab" row when there is more, and "Commands" with one command, "New file". Up/Down move, Enter picks, Esc clears and blurs, outside mousedown closes. Picking a hit opens the file with the match selected.

#### New File dialog

`NewFileDialog.tsx` + `src/shared/ideNewFile.ts`. Opened by Cmd/Ctrl+N, the top-bar button, the Explorer header button, the Home door, the Quick Open command, or a breadcrumb folder. Default folder: the folder of the active tab's file, else the root (`IdePanel.tsx:769-775`). Layout: title "New file", "In {{folder}}" (or "the workspace root"), an input with placeholder "name.ts, or docs/name.md", a live "Creates {{path}}" line, messages, "Cancel" / "Create".

Validation before any IPC (`ideNewFile.ts:89-129`):

| Input | Result | Copy |
|---|---|---|
| empty | refused | "Type a name." (shown only once something was typed) |
| contains NUL | refused | "That name holds a character a file name cannot." |
| leading `/` or `\`, or a drive letter | refused | "Names are relative to the workspace, so drop the leading slash." |
| trailing separator or empty segment | refused | "That names a folder. Add a file name after the slash." |
| a `.` or `..` segment | refused | "A folder step in the name cannot be . or .." |
| a segment with leading/trailing space | refused | "A name cannot start or end with a space." |
| segment > 255 chars or path > 1024 | refused | "That name is too long." |
| contains a slash | accepted, note | "Makes these folders first: {{folders}}" |
| no extension | accepted, note | "No extension, so it will open as plain text." |
| leading dot | accepted, note | "Starts with a dot, so the tree hides it by default." |

Outer whitespace is trimmed; inner spaces are kept. The target folder is listed (`listDir`) while typing so "There is already something with that name in {{folder}}." appears before the click and disables Create. On Create, implied folders are made outermost-first with `makeDir` ("already exists" is not a failure), then `createFile` (which never truncates or creates parents). IPC errors are mapped to sentences by `explainCreateError` (permission, read-only filesystem, no space, exists, missing parent, outside root, name refused); an unrecognised error is shown raw (`ideNewFile.ts:150-162`). After creation the file opens with the caret at 1:1 and the tree and index refresh (`IdePanel.tsx:778-784`).

Note: the "tree hides it by default" note does not match the tree, which filters only `.git` and `node_modules` (`FileTree.tsx:91`); whether main's `listDir` hides dotfiles is unverified.

#### Persistence

| What | Where | Reference |
|---|---|---|
| Session per workspace root: open tabs (`edit`, `diff`, `image` only), active index, sidebar tab, per-file markdown view | `localStorage['cth.ide.session::<root>']` | `src/shared/ideSession.ts:28-49`, `useIdeSession.ts` |
| Recent files per root (8) | `cth.ide.recent::<root>` | `IdePanel.tsx:76-78` |
| Markdown default view | `cth.ide.mdView` | `IdePanel.tsx:71` |
| Outline on/off | `cth.ide.mdOutline` | `IdePanel.tsx:73` |
| Sidebar width | `cth.ide.sideWidth` | `IdePanel.tsx:75` |

Session rules (`ideSession.ts`): not kept are unsaved text, revision diffs and Home tabs. At most 20 tabs, newest kept and the active one always kept. One tab per `(mode, rel)`; a duplicate that was active hands activity to its twin. Stored paths are validated on read (`isSafeRel`: relative, no `..`, no drive letter, no NUL, ≤1024 chars) because localStorage is writable by anything in the renderer. Malformed JSON yields an empty session, never a throw.

Timing rules (`useIdeSession.ts:8-67`), each a fix for a real bug: a root is never written before it has been read (the first render is a blank Home tab that would overwrite the saved session); the write effect is declared before the read effect on purpose; under StrictMode's double effects nothing is written until the tabs array differs from the one the restore saw; a read that throws writes nothing for that root. On restore each `edit`/`diff` tab is loaded explicitly, since loaders otherwise run only from open actions; a file that has since gone shows the reader's error in its tab (`IdePanel.tsx:402-416`).

#### Keyboard shortcuts

| Keys (Mac / other) | Action | Where bound |
|---|---|---|
| Cmd+I / Ctrl+I | Open the IDE (never closes it) | `ideKeys.ts`, `IdeShortcut.tsx` |
| Esc | Unwind one layer: key sheet, unsaved dialog (unless saving), new-file dialog, workspace switcher, then close the IDE (asks if dirty) | `IdePanel.tsx:852-861` |
| Cmd/Ctrl+S | Save the active edit tab | `IdePanel.tsx:829-833`, `MonacoEditor.tsx:107` |
| Cmd/Ctrl+N (no Shift) | New file dialog | `IdePanel.tsx:834-838` |
| Cmd/Ctrl+P (no Shift) | Focus Quick Open | `IdePanel.tsx:840-844` |
| Shift+Cmd/Ctrl+F | Sidebar Search tab, input focused | `IdePanel.tsx:846-851` |
| Cmd+F / Ctrl+F | Find in file (Monaco widget; routed when focus is outside the editor) | `ideFind.ts` |
| Cmd+Option+F / Ctrl+H | Replace in file | `ideFind.ts` |
| F1 | Monaco command palette | Monaco default, listed at `EditorChrome.tsx:259` |
| Ctrl+G | Go to line | Monaco default |
| Shift+Cmd/Ctrl+O | Go to symbol | Monaco default |
| Up / Down / Enter / Esc | Quick Open list | `QuickOpen.tsx:110-115` |
| Enter | Run content search now (Search pane); open first row (Home box); create (New File); save (Unsaved dialog, default focus) | respective files |
| Enter / Space on a tab | Select tab | `TabStrip.tsx:160` |
| Middle click on a tab | Close tab | `TabStrip.tsx:161` |

The "Keyboard" sheet (`ShortcutSheet`, `EditorChrome.tsx:246-300`) lists exactly these rows, with platform glyphs; the comment forbids adding aspirational rows. The panel's own handler tests `metaKey || ctrlKey` for S/N/P/F, so on a Mac Ctrl+S/N/P also trigger inside the IDE even though the open chord is strict about the platform modifier. Unlike find routing, S/N/P are not gated by `coveredAboveIde` (`IdePanel.tsx:828-851`). Not bound: Cmd+W, tab switching by keyboard (no Ctrl+Tab), save all, close tab.

#### `window.cth` calls used by the IDE

`readFile`, `writeFile`, `readBinary`, `listDir`, `createFile`, `makeDir`, `renamePath`, `trashPath`, `searchFiles`, `ideDirty`, `openExternal` (markdown links), `gitMainRepo`, `gitIsRepo`, `gitStatus`, `gitBranch`, `gitBranches`, `gitDiff`, `gitShowFile`, `gitLogGraph`, `gitCommitFiles`, `gitCompareRefs`, `gitCheckout`, `gitWorktrees`, `listOwnedWorktrees`, `worktreeWork`. Store actions: `setIdeOpen`, `setIdeInitialFile`, `enqueueMessage`; store reads: `agents`, `ideOpenNonce`, `ideAgentId`, `ideProjectRoot`, `ideInitialFile`, `ideInitialLocation`, `selectedId`.

#### Accessibility as implemented in the IDE

Present:
- Panel takes and restores focus (`ideShortcutRules.ts:107-117`).
- Roles: `tablist`/`tab` with `aria-selected` on the tab strip and sidebar tabs; `menu`/`menuitem` on the tab menu, tree menu and workspace switcher; `listbox`/`option` on Quick Open; `radiogroup`/`radio` with `aria-checked` on the markdown view and image fit switches; `dialog` + `aria-modal` on New File; `alertdialog` on Unsaved; `role="status"` on the notice; `role="alert"` on the save-failure line; `nav` with `aria-label="File path"` on the breadcrumb; `aria-current` on the active outline entry; `aria-pressed` on toggles.
- Icon-only buttons carry `aria-label`; decorative SVGs are `aria-hidden` (`ideIcons.tsx:61`).
- Focus-visible ring on tabs (`TabStrip.tsx:275`); pane header actions become visible on `:focus-within` (`SidebarChrome.tsx:49`).
- Text uses logical properties in many places (`textAlign: 'start'`, `insetInlineStart`, `paddingInlineStart`).

Gaps:
- Dense tree rows are `div`s with `onClick` and no `tabIndex` or key handler (`FileTree.tsx:338-352`); the tree cannot be operated by keyboard, and its context menu is right-click only.
- No roving tabindex or arrow-key navigation in any tablist, menu or radiogroup; no `aria-controls`/`tabpanel`. Quick Open tracks the active row in state but sets no `aria-activedescendant`, and its options are `button`s inside a `listbox`.
- The Source control switch is a `radiogroup` whose children are `PixelButton`s with no `role="radio"`/`aria-checked` set here (`SourceControlPane.tsx:51-56`; what `PixelButton` renders is unverified).
- Dialogs have no focus trap; Tab leaves them into the panel behind. The key sheet focuses itself but is not modal.
- The sidebar splitter and all resizing are mouse-only (`IdePanel.tsx:868-882, 1110`).
- The tab context menu and the unsaved dot's close swap are hover/right-click only; a keyboard user can reach the close button (it is focusable and shown on `:focus-visible`) but not "Close others", "Discard changes", "Duplicate" or "Reveal".
- `window.confirm` is used for checkouts (`GitPanes.tsx:111, 212`).
- Physical CSS in layout-critical spots (`borderRight` at `IdePanel.tsx:1061`, `marginLeft` at `1110`, `paddingLeft: 88` at `923`, `left: 0` in Quick Open at `QuickOpen.tsx:126`) means the frame does not mirror consistently under RTL.
- Several strings are not translated: "loading editor…" (`MonacoEditor.tsx:137`), "loading diff…" (`MonacoDiff.tsx:27`), "diff failed" (`IdePanel.tsx:308`), "1:1" (`ImagePreview.tsx:79`), the markdown image chip's "image" / "loading" / "could not decode" (`markdown/MarkdownPreview.tsx:122, 133, 135`), main's quit warning (`ideBuffers.ts:102-108`), and every string in the CodeMirror `CodeEditor` (below). Raw IPC error strings are shown untranslated by design.

### Two editor stacks: Monaco and CodeMirror

Both ship (`package.json:30-43, 54`): `monaco-editor ^0.52.2` with `@monaco-editor/react ^4.7.0`, and CodeMirror 6 (`@uiw/react-codemirror ^4.25.10`, `@codemirror/view ^6.43.0`, `state`, `language`, and language packs for css, html, javascript, json, markdown, python, yaml, plus `@lezer/highlight`).

| | Monaco | CodeMirror 6 |
|---|---|---|
| Used by | The IDE panel only: `MonacoEditor.tsx`, `MonacoDiff.tsx` | `components/CodeEditor.tsx` (sidebar Files tab editor) and `components/triggers/JsonEditor.tsx` (webhook schema fields in `triggers/WebhooksSection.tsx:260` and `settings/InboundIntegrations.tsx:291`) |
| Role | Full editor: find/replace, command palette, diff editor, go to symbol | Small embedded editor; `CodeEditor` has line numbers, fold gutter, autocompletion off; `JsonEditor` has no gutters |
| Theming | Cannot read CSS; theme built in JS from resolved tokens and redefined on theme flip (`monaco.ts:70-167`) | Reads `var(--cth-*)` directly in stylesheet rules, so it follows the theme with no JS (`CodeEditor.tsx:17-26`) |
| Bundling | Workers self-hosted via Vite `?worker` imports for editor, json, css, html, ts; `MonacoEnvironment.getWorker` picks per language; `loader.config({ monaco })` pins the bundled instance so nothing is fetched from a CDN, which is required offline and inside `app.asar` (`monaco.ts:1-68`) | Plain ES modules, no workers |
| Languages | 24 ids by extension (`monaco.ts:170-213`) | ts/tsx, js family, json, md, py, html, css, yaml (`CodeEditor.tsx:80-91`) |
| Font | JetBrains Mono 12px | VT323 16px (`CodeEditor.tsx:31-32`) |

Why both exist: no comment states a decision to run two. The evidence is historical. `CodeEditor`'s prop comment says "The sidebar editor is deliberately small; the IDE is where tabs, the tree, git, and markdown preview live" (`CodeEditor.tsx:97-99`), so CodeMirror was the lightweight editor for the per-agent sidebar Files tab and Monaco arrived with the full-window IDE for its diff editor and find widget. The theming difference above is the one stated technical trade-off. The split is now mostly vestigial:
- `FilesTab` has no mount site. Grep finds no `<FilesTab` in `src/renderer/src`, and `FileTree.tsx:27-28` calls it "the dead FilesTab". `AgentDetailPanel.tsx:290` still mounts `GitTab` but not `FilesTab`. So `CodeEditor` is unreachable, and CodeMirror's only live use is the small `JsonEditor`.
- `JsonEditor`'s header comment says "Same CodeMirror the IDE uses" (`triggers/JsonEditor.tsx:8`), which is no longer true.
- `CodeEditor` duplicates the IDE's read/dirty/save logic with weaker guarantees: it sets `original` to live content after the write (losing the mid-save keystroke protection the IDE has), binds Cmd+S on `window` with no focus check, and all its copy is hardcoded English ("No file open", "Pick a file from the tree to view it here.", "copy path", "save", "err", "loading…") (`CodeEditor.tsx:143-169, 178-270`).

Monaco is only imported from `ide/` files, which `App.tsx:44` imports statically; whether the bundler splits it into a lazy chunk is unverified.

### Markdown rendering (`src/renderer/src/markdown/*`)

`MarkdownPreview` (`MarkdownPreview.tsx`) is the one shared renderer: the IDE's split/preview modes, and with `variant="card"` the Ask Me question and task-detail Q&A trail.

- **Libraries**: `react-markdown ^10.1.0` with `remark-gfm ^4.0.1` (tables, task lists, strikethrough, autolinks). No syntax highlighter for fenced code, no math, no mermaid.
- **Variants** (`MarkdownPreview.tsx:25-35`): `document` has its own type scale, 72ch measure and page padding (CSS class `cth-md-preview`; the stylesheet is outside this slice). `card` inherits the host's font and adds `remarkSoftBreaks`.
- **Soft breaks** (`remarkSoftBreaks.ts`): card variant only. Rewrites `text` nodes so a single newline becomes a `break`, because the cards replaced `white-space: pre-wrap` blocks and read as messages. Code nodes are untouched.
- **Auto direction** (`rehypeAutoDir.ts`): stamps `dir="auto"` on `p li blockquote td th dd dt figcaption summary h1-h6 ul ol`, skipping `pre`/`code` subtrees, and never on the root or on `table` (that would reverse column order). A plugin rather than CSS because `unicode-bidi: plaintext` does not move list markers or alignment. It is applied only when the app language is RTL (`useRtl()`), not based on the text, so an English user's layout does not flip when an agent quotes Arabic (`MarkdownPreview.tsx:61-69`). Consequence: an LTR-language user reading an Arabic document gets no per-block direction.
- **Security posture** (`MarkdownPreview.tsx:7-14`): agent markdown is treated as untrusted. No `rehype-raw`, so raw HTML renders as text and there is no HTML sink; react-markdown's default `urlTransform` drops `javascript:` URLs. The comment says never to add `rehype-raw`.
- **Links** (`mdLinks.ts`, `MarkdownPreview.tsx:76-97`): every click is `preventDefault`ed; the window never navigates. `http:`, `https:` and `mailto:` go to `window.cth.openExternal`. Scheme-less links ending `.md`/`.markdown` (optionally with `#hash`) are resolved against the current file's folder (`resolveRel`, where `..` can never climb above the root) and passed to `onOpenMarkdownLink`; the hash is discarded. Everything else (`file:`, in-page anchors, other schemes, relative links to non-markdown files) is inert and drawn with a dotted underline and default cursor. So a link to `./src/foo.ts` or `#section` does nothing.
- **Images** (`mdLinks.ts:66-77`, `MarkdownPreview.tsx:103-144`): only local images render, and only when the host passes `root`. Any source with a scheme (http, https, data, file) is refused and shown as a chip "🖼 alt"; the stated reason is that proxying remote images would turn a rendered document into a tracking beacon, and the CSP (`img-src 'self' data: blob:`, `src/renderer/index.html:6`) blocks them anyway. Non-image extensions are refused. Query and hash are stripped; a leading `/` means workspace-root-relative. Bytes come through `readBinary`, which enforces root containment in main. Failures fall back to the chip with a note.

### Slice problems

1. **`IdePanel.tsx` is 1,392 lines in one component** with about 30 `useState`s, five mirror refs (`IdePanel.tsx:269-273`) and two inline IIFE render blocks for the edit and diff panes (`1164-1297`). Tab, buffer, diff, git-status, session, workspace-switch and keyboard logic all live in it. The pure helpers were extracted to `src/shared/ide*.ts` specifically because the component "cannot be mounted by the test suite" (`ideBuffers.ts:19-20`). A rebuild should give the IDE its own store (tabs, buffers, workspace) and make the panel a thin view.
2. **No external-change handling.** Buffers are read once and cached for the panel's life; no watcher, no mtime check, no "changed on disk" prompt, and save overwrites unconditionally (`IdePanel.tsx:284-299, 452-460, 518-536`). In a product whose agents edit these files continuously this is the highest-risk gap: a person can silently overwrite an agent's work or read stale text. Rename in the tree also leaves open tabs and buffers pointing at the old path (`IdePanel.tsx:747-750`).
3. **Two editor stacks, one of them dead.** Monaco and CodeMirror both ship; `FilesTab` + `CodeEditor` have no mount site, and CodeMirror's only live use is a 59-line JSON field. Pick one editor.
4. **Duplicated git UI and types.** The IDE's Changes/History/Compare panes overlap `components/GitTab.tsx` and `components/git/*`; git result shapes are re-declared locally in `IdePanel.tsx:108-110` and `GitPanes.tsx:21-25` instead of shared; `splitPath`, `noteStyle` and `smallBtn` are copy-pasted between `GitPanes.tsx` and `SourceControlPane.tsx`; `IS_MAC` is defined twice (`EditorChrome.tsx:42`, `ideKeys.ts:41`); `basename`/`folderName` helpers recur per file. Git in the IDE is read-and-checkout only, so users must go elsewhere to commit.
5. **The file index is built up to three times.** `QuickOpen`, `SearchPane` and each `HomeTab` call `useWorkspaceSearch`, and each instance runs its own breadth-first walk of up to 4,000 `listDir` IPC round trips on open and on every `indexNonce` bump (`useWorkspaceSearch.ts:100-109`; mounts at `IdePanel.tsx:995, 1094, 1130`). Content searches likewise run once per mounted box with a query. Main-side search cannot be cancelled; stale results are only ignored. Index in main, once, with `.gitignore` support and a watcher.
6. **Polling instead of events.** Git status and branch are re-read every 4 s for the whole time the IDE is open (`IdePanel.tsx:538-542`).
7. **Styling by inline objects plus injected `<style>` tags.** Hover rules are appended to `document.head` from three modules at import or render time (`EditorChrome.tsx:336-346`, `TabStrip.tsx:265-282`, `SidebarChrome.tsx:40-52`); button/keycap style objects are redefined in `IdePanel.tsx:180-193`, `chrome.ts`, `GitPanes.tsx:27-35`, `ProjectAgentsPanel.tsx:32-39`, `QuickOpen.tsx:249-252`. Two visual languages are mixed (pixel display font headings in `NewFileDialog.tsx:124-127` and `MarkdownReview.tsx:50-53` beside the redesign's UI font).
8. **Accessibility gaps** listed above: tree not keyboard-operable, no arrow-key navigation in tablists/menus/listbox, no focus traps, mouse-only splitter, context-menu-only actions, native `window.confirm`.
9. **Hardcoded strings and platform assumptions.** Untranslated strings listed above; the native quit warning is English-only and says "Command S" on Windows/Linux (`ideBuffers.ts:106`); paths are joined and prefix-tested with `/` (`IdePanel.tsx:429, 787`; `ideOpenPlan.ts:43`) while `ownerOfPath` normalises backslashes, so Windows behaviour is inconsistent (unverified on a Windows build); the top bar's `paddingLeft: 88` reserves macOS traffic-light space unconditionally (`IdePanel.tsx:923`; whether a CSS class overrides it per platform is unverified).
10. **Discoverability.** The IDE has no persistent entry in the app chrome, only per-agent "IDE" buttons and an undocumented-in-app Cmd/Ctrl+I. Project mode (`ProjectAgentsPanel`, `openProjectInIde`) has no caller found in `src/`. Crumb folders create a file instead of navigating. "Reveal in Explorer" does not expand to the file. Tab actions exist only on right click. Modifier checks for S/N/P accept either Cmd or Ctrl and are not gated by the modal-cover check, unlike the open chord.
11. **Stale or misleading comments and copy.** `store.ts:263-266` (title-bar IDE button), `JsonEditor.tsx:8` ("Same CodeMirror the IDE uses"), `GitPanes.tsx:2` ("left rail"), and the "tree hides it by default" note for dotfiles versus `FileTree.tsx:91`.
12. **Markdown limits.** No code highlighting in fenced blocks; in-page anchor links and links to non-markdown files are dead; remote images never render; per-block direction is tied to the app language rather than the content.

---

## 10. i18n and RTL

### 10.1 Setup

- Library: `i18next` + `react-i18next`, initialised in `src/renderer/src/i18n/index.ts:147-174` with all resources bundled inline (no lazy loading, `useSuspense: false`), `fallbackLng: 'en'`, `escapeValue: false`, `returnNull: false`.
- One namespace (`translation`) per language. Locale files are `src/renderer/src/i18n/locales/<code>.json`.
- The chosen language is stored in `localStorage['cth.language']` (`index.ts:88`, `:142-145`). It is not part of the harness config, so it is per machine/profile, not per hive.
- With nothing saved the app starts in English and deliberately does not read `navigator.language` (`index.ts:4-10`, `:125-131`; asserted by `test/i18n-god-name.test.cjs:95` and `test/arabic-ui.test.cjs:174`). The single exception is onboarding: on a fresh install it sets the language from `navigator.languages` through `systemLanguageOf` (`src/renderer/src/i18n/systemLanguage.ts:10-26`, `OnboardingWizard.tsx:142`). Exact tag wins, then the base language; Chinese matches Simplified only (`zh`, `zh-CN`, `zh-SG`, `zh-Hans`), and a Traditional Chinese system falls through to its next language.

### 10.2 Languages

Eleven, in picker order (`index.ts:49-61`): English, Deutsch, Español, Français, Italiano, Português (Brasil), Türkçe, العربية (the only `dir: 'rtl'`), 日本語, 한국어, 简体中文.

The picker (`OFFERED_LANGUAGES`, `index.ts:98`) offers only languages whose file is non-empty. The header comment says de, fr, it, ja, ko and tr may ship as `{}`; at this commit all eleven files hold the full tree of 1,987 leaf keys (counted from the JSON), so that comment and the "empty file" path are stale. The picker is used in Settings > General (`SettingsModal.tsx:728-732`, writes immediately) and implicitly by onboarding.

Translation quality is not claimed by the project: `test/arabic-ui.test.cjs:11-14` states the Arabic strings "were written by an agent, not reviewed by an Arabic reader".

### 10.3 Key structure

`en.json` has 62 top-level groups and 1,987 leaf strings. Groups are named after components or features, not after screens. The largest: `settings` (441), `pro` (135), `integrations` (132), `ide` (113), `onboarding` (97), `commandCenter` (87), `addAgent` (77), `queueComposer` (53), `integrationActivity` (46), `idePanel` (44), `triggerHistory` (43), `terminal` (43). The rest include `common`, `badge`, `agentControl`, `agentCard`, `askMe`, `agentMenu`, `agentStrip`, `agentDetail`, `office`, `kanban`, `memoryPanel`, `memoryGraph`, `skillsTab`, `workersTab`, `gitTab`, `gitPanes`, `fileTree`, `history`, `threads`, `schedulesSection`, `webhooksSection`, `contextSection`, `setupPanel`, `aiEngines`, `realtimeToggle`, `updatesSection`, `responseStyle`, `newFloor`, `quitWarning`, `projectIde`.

Observations for a rebuild:

- There are two IDE groups (`ide` and `idePanel`) plus `projectIde` and `gitPanes`, and a group called `pro` (135 keys) whose name does not describe its content. Call sites frequently pass an inline English default as the second argument (`t('pro.boot.restoring', { defaultValue: ... })`, `App.tsx:91-97`), so the English text lives in two places.
- Some keys used in code are missing from `en.json` and exist only as inline defaults: `settings.nav.mcpServers`, the `mcpDefaults.*` block, `settings.general.updateNotice*`, `telemetryDesc`, `updatesSection.sourceDetail` (Part 8, slice problems).
- Two registers: onboarding strings come in pairs, `key` and `keyPlain`, selected by the persona (Part 4, B.1).

### 10.4 The orchestrator's name

Locale strings never contain "Michael"; they say `{{godName}}` (42 English strings do). The live name is supplied as an i18next default variable by `setGodName` (`index.ts:113-122`), driven by `useGodNameSync` reading the orchestrator's name from the store (`src/renderer/src/i18n/useGodNameSync.ts:13-16`, mounted at `App.tsx:142`). `setGodName` emits `languageChanged` to force a re-render. `test/i18n-god-name.test.cjs` asserts: no locale hardcodes the name (`:32`), orchestrator strings interpolate `{{godName}}` (`:41`), per-agent strings use `{{name}}` and have a call site that passes it (`:52`, `:67`), `en` and `zh-CN` have identical keys and placeholders (`:76`, `:82`), and something calls `setGodName` (`:111`). Hardcoded "Michael" still appears outside the locale files, for example in `src/shared/engineAvailability.ts:73-78` (Part 4).

### 10.5 RTL

- One input decides direction: the selected app language. `isRtlLanguage` is an exact match against registered codes, so an unknown code is LTR (`index.ts:67-86`).
- `useDirectionSync` (mounted at `App.tsx:144`) sets `dir` and `lang` on `<html>` (`src/renderer/src/i18n/useDirection.ts:39-47`). It is on `<html>` rather than a React wrapper so that overlays mounted outside the tree follow it.
- `useRtl()` is the gate components read (`useDirection.ts:27-30`).
- Layout mirroring is mostly whatever the browser does for `dir="rtl"` on flex/grid containers. The stylesheet adds a small set of rules, all scoped to `[dir="rtl"]` (`src/renderer/src/design/global.css:245-285`): the xterm grid is pinned `direction: ltr` (`:261-265`); tooltip anchoring is flipped (`:272-273`); `code` and `pre` stay LTR with `unicode-bidi: isolate` (`:279-280`); range inputs run RTL (`:285`).
- Content direction: user- or agent-written text fields use `dir={rtl ? 'auto' : undefined}`, never a bare `dir="auto"`, so an English user's UI is not flipped when an agent writes Arabic. `test/arabic-ui.test.cjs:114-140` checks twelve files for this and expects at least 17 gated sites.
- Markdown: `rehypeAutoDir` (per-block `dir="auto"`) is applied only when the app language is RTL (`src/renderer/src/markdown/MarkdownPreview.tsx:69`; `test/arabic-ui.test.cjs:142-152`). The same test asserts `rehype-raw` is never added.
- Fonts: no webfont is fetched; the token stacks name system Arabic faces ("Geeza Pro", "Noto Naskh Arabic") and the CSP pins `font-src 'self'` (`test/arabic-ui.test.cjs:154-170`).
- A separate "Arabic terminal" setting (shaping inside xterm) follows language switches through `useArabicTerminalSync` (`App.tsx:146`); it belongs to the terminal document.
- Most components position things with physical properties in inline styles (`left`, `right`, `paddingLeft: 96` in the title bar at `App.tsx:435`, `marginLeft`). Only a few places use logical properties (`limits/LimitsChip.tsx`, `season/seasonCorner.css`). So RTL correctness of absolutely positioned and padded elements is not systematic. How each screen actually looks in Arabic is **unverified** (no RTL screenshot exists in `docs/screenshots/`).

### 10.6 Pluralisation

i18next plural suffixes are almost unused. `en.json` contains exactly one plural key pair (`codexLayer.more` / `codexLayer.more_one`), and no locale has `_zero`, `_two`, `_few` or `_many` forms, which Arabic needs. About 46 call sites pass `count`, but nearly all resolve to a single string such as "{{count}} tool calls". Some components choose singular/plural in code with `=== 1` (for example `QuitWarningModal.tsx:68`). A rebuild should use ICU or i18next plural categories throughout.

### 10.7 What is not translated

- Whole files with no `t()` call that show text: `HivePicker.tsx`, `EditAgentModal.tsx`, `UpdateBadge.tsx`, plus `UpdateToast.tsx` and `ReleaseDrop.tsx` copy (Parts 4 and 8).
- The shell: title-bar tooltips and aria-labels, "auto mode on/off", "EMPTY FLOOR", "NO AGENT SELECTED", "WAKING THE FLOOR", the boot overlay title "CLOCKING IN" (`App.tsx:83`, `:458`, `:469-491`, `:525-583`); "MUNDER DIFFLIN · FOCUS MODE" (Part 5).
- Scattered rows in translated files: "Sleep agents after inactivity", "Who can add agents" (Settings); trigger mode labels, interval labels, default webhook names (Part 7); engine availability badges and messages; the 1:1 button; `'Sleeping'` used as a badge label (`PixelBadge.tsx:39`).
- Text that becomes agent prompt input is intentionally English: briefing templates and the hire-generator prompt in Add Agent.
- Dates and numbers use `toLocaleString()` with the OS locale, not the app language (for example `ThreadsPanel.tsx`), and relative ages ("12s", "9m", "1h") are fixed English abbreviations (`src/shared/ago.ts`).
- Native dialogs (`window.confirm`, the OS quit warning text in `src/shared/ideBuffers.ts:106`) are English.
- Raw ids are shown to users: message senders appear as `god`, and unknown hive log kinds are printed as JSON (Parts 5 and 6).

---

## 11. Accessibility as implemented, and gaps

### 11.1 What exists

| Area | Implementation | Source |
|---|---|---|
| Live regions | Boot overlay `role="status" aria-live="polite"`; update-check popover `role="status"`; onboarding folder check uses `role="alert"` / `role="status"`; IDE open-blocked notice `role="status"` | `App.tsx:72-75`; Parts 4, 8, 9 |
| Landmarks | Settings nav is `<nav aria-label="SETTINGS">` with `aria-current="page"` | Part 8 |
| Icon buttons | Title-bar buttons have `aria-label`; decorative SVGs are `aria-hidden` and `focusable="false"` | `App.tsx:470-491`, `:661`, `:676` |
| Native controls | Most controls are real `<button>`, `<select>`, `<input>`; the onboarding engine list is a native radio group | Part 4 |
| Toggle state | Focus-mode roster toggle uses `aria-pressed`; update badge uses `aria-busy` while checking | Parts 5, 8 |
| Focus management | The IDE takes focus on open and restores it on close (`ideShortcutRules.ts:93-117`); `ClassicSheet` (used by some Integrations dialogs) has dialog semantics; Edit Agent autofocuses the name | Parts 7, 8, 9 |
| Keyboard | Esc exits focus mode, closes Add Agent, New Floor picker, ReleaseDrop and the IDE; Enter sends in steer, search and token-limit fields; Ctrl+Enter sends an Ask Me answer; IME composition Enter is ignored in search fields (`isComposingKey`); Cmd/Ctrl+I opens the IDE; Cmd/Ctrl+Shift+N opens New Floor; the IDE has its own shortcut table | Parts 4 to 9 |
| Reduced motion | The start loader skips its fade under `prefers-reduced-motion` | Part 4 (B.0) |
| Keyboard layout care | The IDE chord falls back to the physical key for non-ASCII layouts | `ide/ideKeys.ts:64-72` |

### 11.2 Gaps

1. **No modal semantics on the main modals.** Settings, Add Agent, Edit Agent, hive picker, New Floor, quit warning and task detail have no `role="dialog"`, no `aria-modal`, no focus trap, no initial focus rule and no focus restore. Focus can tab into the page behind them.
2. **Esc is inconsistent.** It closes Add Agent, New Floor, ReleaseDrop, IDE and focus mode, but not Settings, Edit Agent, the quit warning or the hive picker. In focus mode Esc from any field (composer, steer input) exits the mode and flips the saved preference.
3. **Tabs are not tabs.** The Command Center tab bar, Detail tabs, IDE sidebar tabs and Integrations tabs are plain buttons without `role="tablist"`/`tab`/`tabpanel`, `aria-selected`, or arrow-key movement.
4. **Mouse-only interactions.** Agent reorder (drag), both splitters (sidebar and IDE), the agent context menu (right-click only, which is also the only way to the private note editor), IDE tab actions (right-click only), memory graph nodes, the file tree.
5. **Accessible names.** `PixelButton` has no label prop, so `aria-label`s sit on inner spans; several icon-only buttons (for example the red kill button) have no name; colour swatches are labelled with raw token names or only a `title`; `Row` in the agent forms wraps groups of buttons in one `<label>`.
6. **Tooltips are CSS-only** (`data-tip` + `::after`): not exposed to assistive technology and not shown on keyboard focus (unverified for focus).
7. **Focus visibility.** Several inputs set `outline: none`; whether a global `:focus-visible` rule compensates is unverified (Part 7).
8. **Status by colour and glyph only.** Context percent thresholds (coral/lemon), the "⚠" breaker marker whose reason is only in `title`, coloured act chips, the lilac "?" on task cards.
9. **Native `window.confirm`** for destructive confirmations (kill agent, engine change, unsaved settings, worktree delete), which cannot be styled, translated or tested, alongside destructive actions with no confirmation at all (model change restart, "stop after this step", "clear all", delete task, forget archived agent, GitHub disconnect, delete schedule).
10. **No unread indicators** anywhere: Ask Me has no tab badge, MESSAGES has no unread marker, so a blocked agent can go unnoticed unless the user looks at the board.
11. **Small targets and dense type.** Title-bar buttons are 28 px; many labels use a 10 px display font in capitals (`App.tsx:562`, `:577`).
12. **The floor canvas** is a Pixi/WebGL surface; its accessibility belongs to the scene document, but nothing in this scope provides a text alternative other than the agent strip.

---

## 12. Problems and rebuild notes

This list merges the slice problem lists in Parts 4 to 9. Each item names the evidence and what a rebuild should do.

### 12.1 Structure and code

1. **Oversized components that mix view, state and process control.** `CommandCenterPanel.tsx` (1,454 lines: shell + three tabs + a 180-line kill/spawn/resume routine at `:401-579`), `IdePanel.tsx` (1,392), `SettingsModal.tsx` (1,279, about 40 `useState`), `AddAgentModal.tsx` (1,256), `FullscreenTerminal.tsx` (1,166), `IntegrationsScreen.tsx` (1,036), `OnboardingWizard.tsx` (945), `LimitsChip.tsx` (789). Rebuild: one file per screen region; move agent lifecycle (restart, switch model, archive) into a service the main process owns, exposed as single calls such as `agent.restart({ id, model, resume })`.
2. **The same flow written several times, with drift.** Agent form (Add vs Edit: twelve duplicated pieces, different naming rule, different Esc, one translated and one not; Part 4 comparison table). Kill + archive in three places (`AgentDetailPanel.tsx:123`, `FullscreenTerminal.tsx:1056`, `agentRow/AgentContextMenu.tsx:89`). Strip card vs focus-mode roster row. Webhook editor in Settings and in the Triggers tab with different fields and defaults. Three style kits (`settings/classicBits.tsx`, `triggers/ui.tsx`, inline styles). Three update surfaces with separate subscriptions. Rebuild: one `AgentForm` used for create and edit; one webhook editor; one design-system package.
3. **Two editor stacks.** Monaco (IDE) and CodeMirror (`CodeEditor.tsx`, `triggers/JsonEditor.tsx`) both ship; the CodeMirror file editor's host (`FilesTab.tsx`) is not mounted anywhere (Part 9, "Two editor stacks"). Rebuild: pick one editor, or keep a second only for small embedded fields and say so.
4. **Dead and stale code and comments.** Unmounted `FilesTab`, unused `CommandBar`/`RecentText`/`BlockedBanner`, unreachable onboarding `done` step, uncalled `openIntegrations()` and `openProjectInIde()`, stale comments (title-bar IDE button, "nothing here installs anything" in `SkillsTab.tsx:8-10`, empty-locale shape in `i18n/index.ts:18-22`, config never refreshing in `SettingsModal.tsx:445-460`).
5. **Polling instead of subscriptions.** Activity tab every 3 s, threads every 3 s, temps every 2 s, git tab six git commands every 4 s, composer up to four timers, limits every 60 s, tasks board polling. Several surfaces read a snapshot once and never update (control strip, monitor tab config). Rebuild: main pushes typed change events; the renderer keeps one normalised cache.
6. **State kept in the wrong place.** Tab selection is component-local and resets on remount (selecting another agent and returning goes back to terminal); drafts in threads and Ask Me are lost on tab switch; module-level variables hold pending webhook copies and test verdicts (Part 7); settings field values are captured once per open. The language lives in `localStorage` while every other preference lives in config.
7. **No routing, no overlay manager.** Four navigation mechanisms (section 1.4), magic z-index numbers (section 1.3), a DOM probe to detect "a modal is open" (`ide/ideShortcutRules.ts:24-53`), a one-shot `localStorage` flag shared by three files to survive a relaunch. Rebuild: a route/overlay state machine with a single stack, deep links as routes (`settings/integrations`, `agent/:id/git`, `task/:id`).
8. **Types re-declared per file** (`HiveTask`/`HumanQA` in `TasksKanban.tsx:12-73`, git types in `GitTab.tsx:8-18`) instead of one shared contract with the preload API.
9. **Inline styles everywhere**, with physical left/right properties, which makes theming, RTL and responsive behaviour per-component work.
10. **A demo animation loop lives in the production shell** (`App.tsx:333-349`) and tests that assert source text by regex (`test/askme-order.test.cjs:60-70`, `test/arabic-ui.test.cjs:114-152`) stand in for behaviour tests.

### 12.2 UX

1. **Michael and workers get different, non-overlapping panels.** Tasks, Ask Me, triggers, memory, graph, skills and temps exist only when the orchestrator is selected; history, git and messages only for other agents. Global features (tasks, questions, triggers, skills) are therefore hidden behind selecting one particular agent. Rebuild: global navigation for floor-level features; per-agent tabs only for per-agent data.
2. **Eleven tabs in a 300 to 400 px panel**, wrapping to three rows, with key/label mismatches (`floor` → "monitor", `workers` → "temps"), duplicate icons, two different things called "history" (trigger history tab vs agent HISTORY tab) and three things called "memory" (floor pill, memory tab, graph).
3. **Nothing tells the user an agent is waiting.** No Ask Me badge, no unread mail marker, no count on the tasks tab.
4. **Destructive actions are inconsistent.** Some use native confirm, many have none (section 11.2 item 9). A model `<select>` restarts a running agent on change.
5. **The settings save model is unpredictable.** One modal mixes staged-until-Save, read-at-Save, shared draft and write-immediately controls, plus a second Save inside Integrations; a backdrop click drops staged changes silently (`SettingsModal.tsx:1257`). Rebuild: either everything autosaves with undo, or everything is staged with one visible dirty state.
6. **The hire form hides what it does.** The Command string is the real spawn input but chips overwrite it; Edit regenerates it and drops manual flags (`EditAgentModal.tsx:79-81`); effort, autonomy, skills, MCP and token cap are not in the form although onboarding copy promises a per-agent autonomy override. Closing a hire review discards the queue. A missing resume session fails with only a console warning.
7. **Discoverability.** Private notes only via right-click; IDE only via per-agent buttons and an undocumented chord; Integrations only via the Settings nav; Worktrees buried in Settings > General; trigger history hidden until a webhook exists; no shortcut to enter focus mode; no help or shortcut sheet outside the IDE.
8. **Read-only or missing basics.** The board cannot create or drag tasks; git tab cannot stage or commit; history has no session list, search or resume; memory cannot be edited; skills cannot be assigned per agent; schedules have no cron syntax, "run now" or test-fire; the activity feed in Integrations never refreshes.
9. **Naming.** One concept has four names (harness home / harness config / hive / floor); workers are "temps" in the UI and "workers" in code; the orchestrator is god / Michael / orchestrator / clone / boss; raw ids like `god` leak into the UI.
10. **Stale copy.** "STEP n OF 4" over six dots, "ELEVEN ENGINES" vs twelve presets, a recommended model in copy that differs from code, "Open in Terminal.app" on every platform, an internal caveat shipped to users in the BYOK note (Part 4).
11. **Errors are swallowed.** Hire import failures (`App.tsx:304-306`), thread send failures, schedule save failures, context-trigger read failure leaving a dead form (Part 7), worker list failures.
12. **Updates are notification-only** (the app never downloads or installs), yet three surfaces announce them.

### 12.3 i18n and accessibility

1. Large untranslated areas and many inline English defaults (section 10.7); plural categories unused (10.6); dates and relative times not localised.
2. RTL is a gate plus a handful of CSS rules, not a layout system (10.5).
3. Modal, tab, menu and drag patterns lack semantics and keyboard paths (section 11.2).

### 12.4 What a rebuild should do differently (summary)

- Define the information architecture first: global areas (Floor, Tasks, Inbox/Ask Me, Triggers, Memory, Skills, Integrations, Settings) and a per-agent area (Terminal, History, Git, Messages, Files, Config). Give every area a route and a visible, badge-capable nav entry.
- Build a component library before screens: Dialog (focus trap, Esc, restore, stacked), Tabs, Menu, Toggle, Field, ConfirmDialog, Toast, Splitter with keyboard support, Tooltip tied to focus. Remove `window.confirm` and CSS-only tooltips.
- One agent form schema shared by create, edit, and hire import, in which the structured fields are the source of truth and the command line is a derived, optionally overridden value that is preserved across edits.
- One preferences model with one save rule; language stored with the other preferences.
- Push-based data: typed events from main for agents, tasks, mail, triggers, git and limits; no per-panel timers.
- Agent lifecycle operations as atomic main-process commands with explicit results, so the UI never sequences kill/spawn/dispose itself.
- All copy through i18n with ICU plurals, logical CSS properties, and an RTL visual test per screen.
- One editor engine; one git surface; one webhook editor; one update surface.
