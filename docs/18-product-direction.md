# 18. Product direction: Warsha

Written on 2026-12-11. Part 1 is the owner's direction, kept as given. Part 2 is what was
checked about the two references. Part 3 is the lessons taken from it. Part 4 is where the
earlier plan fell short and what changed. Part 5 is where I would push back or add.

**Product name: Warsha — ورشة** (Arabic for "workshop").

## 1. The owner's direction

**Formula:** T3 Code's architecture + Munder Difflin's experience + Warsha's own identity.
Study both as references and copy neither.

| Source | What to take |
|---|---|
| T3 Code (engineering) | Headless architecture, host and client separation, project and agent management, parallel execution, Git workflows, worktrees, remote access, permissions, device pairing |
| Munder Difflin (experience) | Virtual workspace, visual agents, orchestration, shared memory, real-time activity, team collaboration |
| Warsha (identity) | A virtual factory: each project is a factory, each agent is a specialised robot, each task moves through production stages |

**Architecture principles**

- A reliable headless core that does not depend on the front end.
- Agents keep running when the UI is closed.
- Host, clients, projects, agents, threads and execution environments are separate things.
- Agents run in parallel and in isolation.
- Secure remote access: authentication, authorisation, device pairing, permission boundaries.
- Git, diffs, branches and pull requests are first-class.
- Claude Code and Codex first, more engines later.

**Constraints**

- Animations never stand in for real execution state.
- The front end never orchestrates agents.
- Reliability comes before the number of engines.
- Sandboxing and security are engineering requirements, not marketing.
- Design for extension, many machines and, later, teams.

**Vision:** a production-grade workspace for managing, orchestrating, running and
monitoring a team of AI robots inside a living factory. More than a launcher and more than
a virtual office.

## 2. What the references actually do

**T3 Code**, read from its public README and docs on 2026-12-11 (repo `pingdotgg/t3code`,
MIT). Not read: its source code, and the internals page on providers.

| Area | What its docs say |
|---|---|
| Shape | A Node WebSocket server owns engine processes, terminals, Git, checkpoints, durable state and project files. Web, desktop (Electron) and mobile are clients. The server runs headless (`t3 serve`, a background service) |
| Shared code | A contracts package holds the typed wire schemas. A client-runtime package holds connection and domain state shared by web and mobile. One adapter package per engine; orchestration reads capabilities, not engine names |
| Terms | Project: a workspace rooted at a directory. Thread: the durable conversation, which survives the engine exiting. Session: the engine runtime attached to a thread, which can stop and resume. Turn: one user-to-agent cycle. Checkpoint: a saved workspace state stored as a hidden Git ref |
| State | Event-sourced. Events, projections, command receipts and outbox effects are committed in one transaction, and effects run after the commit |
| Git | A worktree per thread. Diffs per turn or against the base branch. Commit, push and open a pull request from the app. Checkpoints never add commits to the user's branch |
| Remote | LAN, Tailscale, or its own relay. Pairing by one-time link, QR or CLI. Device approval with a short-lived code. Scoped tokens such as file write and terminal use. Unused sessions must pair again after 30 days |
| Permissions | Four modes from Supervised to Full access. Full access is the default for new threads |

**Munder Difflin** is covered by documents 01 to 15 in this folder.

## 3. Lessons

1. **The node is the product; every screen is a viewer.** Work, state and orchestration
   live in the headless node. If the browser closes, nothing stops. This was already the
   plan (16, section 3.1) and the direction confirms it.
2. **A thread must outlive its engine process.** The conversation and its history belong
   to the node. The engine process is a session that can crash, stop and resume without
   losing the thread. The earlier plan did not separate these two.
3. **Isolation is what makes parallel work possible.** Two agents in one folder corrupt
   each other's work. A worktree per task is the precondition for running many agents on
   one repo, so it cannot be a late extra.
4. **Git is the unit of review.** What an agent produced is a diff on a branch. Review,
   revert and ship should all act on that, with checkpoints kept out of the user's branch.
5. **Commit state and its consequences together.** Writing the event, the read models, the
   command receipt and the queued side effects in one transaction means a client that
   reconnects and retries cannot run a command twice. This is the cure for the stuck and
   duplicated states documented in 15.
6. **Share one client runtime.** Web and mobile should use the same connection and state
   code, or they drift.
7. **Adapters expose capabilities.** The core asks "can this engine resume, report usage,
   roll back?", never "is this Codex?". This keeps two engines honest and a third cheap.
8. **Permissions belong to the device and to the agent.** A paired phone gets a scope (view,
   answer, operate), and an agent gets a mode. Both are enforced in the node.
9. **The floor is a read model.** Every robot pose, lamp and crate position is computed
   from events the node emitted. The scene module has no write access and no timers that
   invent state.
10. **Few engines, done fully.** Munder Difflin listed thirteen and supported two properly
    (16, decision 5). Warsha ships two.

## 4. Gaps in the earlier plan, and what changed

| Gap | Change made in [16](16-rebuild-plan.md) |
|---|---|
| Worktrees, diffs and pull requests were in the last stage, as extras | New stage 3, "Git and isolation", before messaging and before many agents |
| No thread separate from the engine process | Added to stage 2 |
| Commands were not idempotent across reconnects | Command receipts added to stage 1 |
| The factory floor came after the web UI | It ships with the web UI in stage 6, as the home screen |
| Device permissions were one switch | Scoped device permissions in stage 1 |
| No default for agent permission mode | Supervised is the default, in stage 7 |
| Web and mobile would each write their own state code | A shared client runtime, named in stage 13, with a contracts package from stage 1 |
| No place for teams | Owner ids on records from stage 1; accounts and roles listed in stage 14 |

Section 3 of the plan (target architecture) was rewritten on 2026-12-12 in these terms:
vocabulary, packages, threads and sessions, permission modes and scopes, Git and the review
gate (3.13), and tasks, stages and the return path (3.14).

## 5. Where I would push back or add

1. **A task is a crate, not a stage.** The direction says "each task is a production
   stage". In the approved design the stations are the stages and the task is the crate
   that travels between them. That reading is the one that lets the belt show where a task
   really is, so I recommend keeping it.
   **Decided on 2026-12-11:** the owner left this choice to me, so a task is the crate and
   the stations are the stages.
2. **Real work is not a straight line.** Tests fail and send work back to build. The
   simulation only moves forward. The real floor needs a return path, such as a crate sent
   back along the belt with the reason attached, or the floor will lie about rework.
3. **The line must come from the project, not from the drawing.** Planning, Build, Test and
   Docs are placeholders. Each project should define its own stages, and the factory should
   be generated from that.
4. **Make the review gate the Git moment.** A crate at the gate is a branch with a diff.
   Opening the gate shows the diff; approving merges or opens the pull request; shipping
   means merged. This ties the factory picture to the first-class Git requirement instead
   of leaving them as two separate features.
5. **Show stale state as stale.** If the connection to a node drops, the floor should dim
   and say so, and stop animating. A floor that keeps moving on old data breaks the first
   constraint.
6. **Do not copy T3 Code's default.** Its new threads default to Full access. For a product
   that runs many agents unattended, Supervised should be the default and wider modes an
   explicit choice per agent.
7. **Sandboxing has a real limit.** An OS sandbox depends on what each engine and each
   operating system support. The plan should state per engine and per OS what is enforced,
   and show an agent as "not sandboxed" when it is not.
8. **Teams later, but not free.** Shared factories need accounts, roles and an audit trail.
   Owner ids from day one keep the door open; the feature itself is a separate project.
9. **Check the name.** "Warsha" is a common word, and other products may use it. Trademark,
   domain, GitHub and package-name checks have not been run.

## 6. Comparison: T3 Code, Munder Difflin, Warsha

Written on 2026-12-11. The T3 Code column is from its public docs, not its code. The Munder
Difflin column is from documents 01 to 15. The Warsha column is the plan and the approved
design: nothing in it is built yet.

| Area | T3 Code | Munder Difflin (Classic 0.6.0) | Warsha (planned) |
|---|---|---|---|
| What it is | A front end and server for coding agents | A desktop app that runs a team of agents as a pixel-art office | A workspace that runs a team of agents as a factory |
| Shape | Headless server; web, desktop and mobile are clients | One Electron app; the window and the engine are the same program | Headless core; web first, then desktop, then mobile |
| Agents keep working with the UI closed | Yes, the server can run as a background service | No, they live inside the app | Yes, by design |
| How agents get messages | Through an adapter per engine | By typing into each agent's terminal; its largest source of bugs | Through an adapter per engine |
| Engines | Several, behind adapters | 12 named engines plus custom, with very uneven support | Claude Code first, Codex second, then others |
| Team of agents with a lead | Not the centre of the product; work is organised as threads | Yes: an orchestrator hands out work, agents message each other | Yes: a lead robot, stations, and a courier between agents |
| Visual world | None, a conventional interface | Pixel-art office with characters at desks | Isometric factory: robots, stations, crates on a belt |
| Does the picture show real state | Not applicable | Partly; characters also move for decoration | Yes: nothing on the floor moves unless the work did |
| Tasks | Threads and turns | Kanban board | Crates that pass stations; the board and the floor are the same data |
| Git | Worktree per thread, diffs, commit, push, pull request, checkpoints | Read-only Git view; worktrees per agent | Worktree per task, checkpoints, and a review gate that opens the pull request |
| Asking the human | Approval prompts per permission mode | "Ask Me" list with choices | Questions screen, and the same cards on Home and in Chat |
| Permissions | Four modes; Full access is the default | Ask-first or autonomous; autonomous runs without a sandbox | Four modes; Supervised is the default |
| Sandbox | Not checked | None in auto mode | Operating-system sandbox, and a plain "Not sandboxed" label where there is none |
| Other devices | LAN, Tailscale or relay; pairing with scoped tokens | Not in Classic; a phone app is announced | Pairing with scopes (View, Answer, Operate); same network first, relay later |
| Previews of what agents build | Not checked | No | Yes: ports list, share links, agent browser |
| Memory | Not checked | Per-agent memory file, optional search | Notes you can read, edit and remove, with where each was used |
| Cost and limits | Not checked | Tracked, but caps do not work for most engines | Budget enforced by the device, per factory |
| Extras | Not checked | Voice, triggers, 11 integrations, file editor, skills, 11 languages | Triggers and integrations late in the plan; English first, Arabic next; no voice planned |

**Where Warsha is behind both today:** it does not exist yet. T3 Code already ships its
architecture and Munder Difflin already ships its experience.

**Where Warsha would be ahead of T3 Code:** a team with a lead, a visual world that shows the
whole team at a glance, built-in previews, readable memory, and a safer default permission.

**Where Warsha would be ahead of Munder Difflin:** agents that survive closing the app, reliable
message delivery, a real Git workflow with review, a sandbox, phone and browser access with
scopes, and budgets that are enforced.

**Where Warsha deliberately does less than Munder Difflin:** two engines instead of twelve, no
voice, fewer integrations. This follows the owner's rule that reliability comes before the
number of engines.

**The main risk:** Warsha takes the hard half of each product. The headless core, isolation
and pairing are the costly engineering part of T3 Code, and a live factory that never lies
about state is harder than a decorative office. The 14-stage plan orders the work so each
stage is usable alone.
