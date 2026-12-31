# ADR (Options): Bot Identity and Bot Group Chat in LOOM

- Status: **Options and cost assessment — not a decision**, for independent review and owner decision (issue #9)
- Date: 2026-12-31
- Basis: LOOM `main` @ `ba7d33f`; issue #8 visibility product spec (`docs/visibility.md` on branch `docs/issue-8-visibility-spec` @ `dbad4d3`, not yet merged)
- Owner of this document: architecture options worker (coordinator dispatch `task_6b47e8817f5c`); reviewers: engineering, product, owner
- Related: `docs/prd.md`, `docs/problem.md`, `docs/architecture/adr-agent-shell.md`, `docs/architecture/run-event-model.md` (archived contract), `docs/architecture/boss-trial.md`, `docs/architecture/desktop-app.md`

**Declaration up front**: this document only describes options and their costs. It makes **no architecture decision**, implements **no code**, changes no PRD text, and does not bump `VERSION`. Any change to the event contract (new fields, new event types, or a separate bot-thread log layer) is called out as a **one-way door** that needs the owner's decision (see §5).

---

## 1. Context and constraints

### 1.1 Trigger

The boss raised a new idea: do not integrate more coding agents for now; Orca has bots — could LOOM offer something similar, specifically **bot identity + bot group chat**? This document evaluates the architecture options and their costs so that the idea can be reviewed independently before any decision. "Orca bots" is referenced only as a baseline comparison; no other bot product's opinions or implementations are evaluated here.

### 1.2 What LOOM is today (verified facts)

| Area | Current fact | Source |
|---|---|---|
| Product model | Project (local directory) → multiple sessions → multiple turns; each turn is one run. One session is bound to one external agent (chosen at creation, fixed for the session). LOOM does not build an agent, sets no step/time/token budgets, runs no verification gate. | `docs/prd.md` §2; `docs/problem.md` |
| Project store | `<dataDir>/projects.json` `{version:1, projects:[{id,name,dir,defaultAgent,createdAt,updatedAt}]}`; same directory is one project, path-normalized; atomic writes. | `src/projects.js` |
| Session store | `<dataDir>/sessions.json` `{version:1, sessions:[...]}`; session fields: `id` (`ses_<ts>_<rand>`), `projectId`, `title`, `agent`, `permission`, `model`, `claudeSessionId`, `createdAt`, `updatedAt`, `turnCount`, `lastStatus`, `runs:[runId...]`. Cross-process lock file + atomic rename; corrupt store throws `SESSION_STORE_CORRUPT`. | `src/sessions.js` |
| Turn = run | Each turn creates a run directory `<dataDir>/runs/<runId>/` with `events.jsonl`, `actions.jsonl`, `meta.json`, `workspace.patch`, `workspace.diff` (and optional baseline snapshot). `meta.json` carries `runId, goal, projectId, sessionId, turnIndex, parentRunId, agent{...}, workspace, status...` | `src/runner.js` §1–8; `docs/architecture/adr-agent-shell.md` §4 |
| Event envelope (v1) | Each line of `events.jsonl` has exactly six top-level fields `{v:1, seq, ts, runId, type, payload}`. Append-only (`fs.appendFileSync`), `seq` consecutive from 1, single writer guard, one unique irreversible terminal event, torn last line tolerated (`readEvents` → `truncatedTail`). | `src/events.js`; `src/run-state.js` |
| Event vocabulary | State-changing: `run.queued`, `run.started`, `run.finished`, `run.failed`, `run.cancelled`. Passive (while `running` only): `agent.launched`, `agent.session`, `agent.activity`, `user.message`, `workspace.changed`, `workspace.outside_changed`. States: `queued → running → succeeded | failed | cancelled`. Unknown event types while running are ignored and counted in `unknownTypes`; unknown state-changing events require a `v` bump. | `src/run-state.js`, `src/replay.js` |
| Record perspective | A run log is **per-run, single-agent**. `run.queued.task` is `{goal, agent:{id,model?}, permission}` plus `workspace`, `projectId?`, `sessionId?`, `turnIndex?`, `parentRunId?`, `origin`, `resumeOf?`. `agent.activity` carries the agent's own text/thinking/tool/command/status output. `user.message` only models messages appended *during* a run: `{messageId, text, status, turnIndex?}` (`queued/sending/delivered/failed/cancelled`). **There is no sender, role, reply-to, parent-message, root, or threadId field anywhere in run events.** | `src/runner.js`; `src/replay.js` |
| Usage | Agent-reported usage arrives in `agent.activity{kind:'status', detail:{usage}}`; replay exposes `summary.usage` and `meta.usage`. No price/cost fields exist. | `src/replay.js`; `src/runner.js` |
| Adapters | Registry in `src/agents/index.js`; user-visible agents: `claude-code` (`@anthropic-ai/claude-agent-sdk` `query()` + LOOM Windows spawn layer) and `codex` (`codex exec --json`); hidden fallback `claude-code-direct`. Adapter capabilities: `streamJson, resume, usage, approvals:false` (+ `sdk`, or `sandbox`, `supportsFollowup:false`, `supportsSubagents:false`, `agentAssignedSessionId:true` for Codex). DSH is not integrated. | `src/agents/index.js`, `src/agents/claude-sdk.js`, `src/agents/codex.js` |
| Permissions | Three profiles per agent, labels/descriptions shown verbatim: `default` (edit files and run commands), `read-only`, `full-access` (explicit opt-in). Claude profiles are **not** OS sandboxes (headless; `canUseTool` auto-allows and records, no popup); Codex `default`/`read-only` are CLI-provided sandboxes, `full-access` bypasses approvals and sandbox. | `src/agents/claude-sdk.js`, `src/agents/codex.js`; `docs/architecture/adr-agent-shell.md` §5 |
| Resume | Claude Code: LOOM generates a UUID for the first turn, continuation uses SDK `resume` (`options.resume`), stored in `sessions.claudeSessionId` and `meta.agent.sessionId`. Codex: `thread_id` assigned by the CLI (`thread.started`) and stored in the same `claudeSessionId` field; continuation uses `codex exec ... resume <thread_id> <prompt>`. A first turn that failed without an agent session id cannot continue (`SESSION_NOT_RESUMABLE`). | `src/sessions.js`, `src/runner.js`, `src/web/server.js`, `docs/architecture/boss-trial.md` §14 |
| In-run append | Only agents with `supportsFollowup !== false` (Claude Code) accept `POST /api/runs/:id/messages`; the runner's `activeRuns` map registers live runs and `pushMessage(text)`. Codex returns 409 `FOLLOWUP_UNSUPPORTED`. The browser queue tray is client-side UI state (lost on refresh; see `docs/architecture/shell-v0-status.md`). | `src/runner.js`, `src/web/server.js`, `docs/architecture/boss-trial.md` §6 |
| Concurrency / mutex | Server holds in-memory `activeProjects: Map<normalizedDir, runId>` (`src/web/server.js`); a second run in the same project directory while one is active returns 409 `{code:"PROJECT_BUSY", activeRunId}` — **no backend queue**. Different directories may run in parallel. One session runs at most one turn at a time. | `src/web/server.js` |
| SSE / API | Local HTTP server bound to `127.0.0.1` only, no authentication. `GET /api/runs/:id/events` replays persisted events then continues live (`Last-Event-ID` / `?after=<seq>`, heartbeat ping, final `event: summary`). Session routes: `POST /api/projects/:id/sessions`, `POST /api/sessions/:id/turns` (resume), `PATCH /api/sessions/:id`. | `src/web/server.js`; `docs/architecture/run-event-model.md` §7 |
| UI | Zero-dependency static SPA in `src/web/public/` (`index.html`, `app.js`, `styles.css`, `markdown.js`, Geist fonts): sidebar project → session tree, session timeline (collapsed by default, "View process", per-turn diff card, Markdown render), composer + queue tray, running status bar, themes (system/dark/light), minimal Settings. | `src/web/public/`; `docs/architecture/boss-trial.md` §13 |
| Desktop | Tauri 2 thin shell (`desktop/src-tauri`, crate `loom-desktop`) + Node sidecar (`bin/loom.js serve --host 127.0.0.1 --port <random> --data-dir <home>/.loom`), portable folder, single instance, cleans up sidecar/agent process tree on exit. | `docs/architecture/desktop-app.md` |
| Connectors / agent loop | None. No external connector layer (web/email/docs/Notion etc.); no self-built agent loop, no prompt orchestration, no plan card, no retry control, no approval UI. All non-code scenarios are explicitly out of phase 1. | `docs/prd.md` ("What we explicitly do not do", Out list) |
| Planned visibility slice | Issue #8 product spec (`docs/visibility.md` on `docs/issue-8-visibility-spec`): sidebar **Running** section, session **Board** (Active / Idle / Done / Closed), transcript preview/export (JSONL/HTML), context usage display. It explicitly excludes bot identity / group chat (#9). Not yet merged at `ba7d33f`. | `docs/visibility.md` |

### 1.3 Reusable assets

- **Archive and replay**: append-only run logs, replay summaries, legacy-v0 read-only compatibility (`src/replay.js`), actions log.
- **Agent adapters**: `claude-code` / `codex` registry, capability flags, permission profiles, resume (`resumeOf`), usage reporting.
- **Multi-turn resume**: per-session `claudeSessionId` (or Codex `thread_id`), `parentRunId` chain.
- **Project/session stores**: atomic, lock-protected JSON stores; workable template for bot/thread stores.
- **Real-time projection**: SSE replay-then-live with seq cursor; `transport.js`.
- **Session UI**: timeline, collapsed result row, "View process" with subagent nesting, per-turn diff card, Markdown renderer, composer, queue tray, Stop, theme and settings.
- **Workspace facts**: baseline snapshot, `workspace.changed`, patch export, outside-change audit (`src/workspace.js`).
- **Desktop shell**: portable Tauri 2 + Node sidecar, tray-less local window, single instance.
- **Planned visibility**: Running section, board model, transcript export patterns (these define "what is running / what happened" expectations that a room view would inherit).

### 1.4 Tension: coding shell vs bot platform

The boss's idea pulls LOOM in a direction that its current PRD explicitly excludes:

- `docs/prd.md` says LOOM "is not a general-purpose chat product"; the Out list includes **"multi-assistant personas, @-mentioning multiple agents, changing agents within a session, parallel turns within a session"**, **"multi-agent collaboration or handoff"**, **"External connectors (web search / scraping, email, Google Docs / Sheets, Notion, etc.); all non-code scenarios"**, and **"self-built agent / ... prompt orchestration"**.
- The core model is **one session = one external agent**; each turn has its own run and its own workspace snapshot/diff; the record of a run is single-agent by construction.
- LOOM deliberately has **no budgets, no step/time limits, no retries, no approval popups** — precisely the controls a group chat needs (turn-taking, loop prevention, hard caps, cost control).
- The phase-1 hypotheses in `docs/problem.md` are still unvalidated; issue #8 visibility work is in flight. Bots + group chat is a different product bet, not an extension of the validated loop.

Four concrete mismatches any option must resolve: (1) participant model (one agent per session vs multiple bot personas in one thread), (2) task space (local code edits vs possibly non-code questions with no data sources), (3) control model (no orchestration/budgets vs turn-taking and hard caps), (4) record model (per-run single-agent log with no sender/reply/thread fields vs a multi-participant thread transcript).

### 1.5 Out of scope / non-goals of this document

- Not building or designing a self-built agent loop; bots, if any, wrap external agents (the current adapters) or an external bot runtime.
- Not deciding whether to implement; not changing `docs/prd.md`, `sessions.json`, or the run event contract.
- Not designing connectors; not evaluating other bot products or their opinions.
- Not committing to an event schema: §2/§3 flag where a decision would be a one-way door.

---

## 2. Options

Three complete options, increasing in scope; each can stand alone. Option A is the control baseline ("do not do it in LOOM / use Orca").

### Option A — Baseline: do not build bots in LOOM; use Orca (or a dedicated bot platform)

- **Concept model**: LOOM stays a coding shell (project → session → external coding agent). Bot identity and group chat live in Orca; users who want bots use Orca; LOOM stays focused on the validated single-agent workbench. "Orca bots" are a separate product's feature — LOOM would neither depend on nor embed them in this baseline.
- **Data model**: unchanged (`projects.json`, `sessions.json`, `runs/*`, `events.jsonl` v1). No bot definition, no threads, no new files, no new store version.
- **Multi-participant thread model**: unchanged — human + one external coding agent per session; each session resumes its own agent session (`claudeSessionId` / Codex `thread_id`); no group threads, no shared transcript, no cross-bot context.
- **Event schema**: unchanged v1; no new fields, no new event types, no new log layers; `replay.js` and all archived logs untouched.
- **Concurrency / mutex**: unchanged per-project `activeProjects` lock, 409 `PROJECT_BUSY`, one run at a time per project directory; `activeRuns` and Claude-only in-run append unchanged.
- **Speech rules / caps**: n/a. Existing behavior: only human-triggered turns, user "Stop" kills the process tree; no budgets, no loop risk.
- **UI**: unchanged; no bot config, no rooms. Issue #8 visibility slice (Running section, board, transcript export) is the only near-term UI investment.
- **Cost**: 0 person-days; the only cost is the opportunity cost of the unmet boss request.
- **Risks**: boss requirement unmet; if bots become the owner's primary interest, LOOM may look irrelevant or stall. Counterweight: protects phase-1 focus and avoids pre-empting the unvalidated trial; also avoids building a thin duplicate of an existing bot feature. Exit condition: re-open this ADR if the phase-1 trial fails or if the owner explicitly prioritizes bots over the coding shell.

### Option B — Bot identity only (single bot per thread, no group chat)

- **Concept model**: a "bot" is a saved configuration/preset around an external agent: name, role/instructions, default agent (`claude-code` | `codex`), default model, default permission, optional avatar/color. One thread = one user + one bot, reusing the existing session model. No multi-bot conversation, no mentions, no auto replies.
- **Data model**:
  - New `<dataDir>/bots.json` `{version:1, bots:[{id:"bot_<ts>_<rand>", name, role, instructions?, agent, model, permission, avatar/color?, enabled, createdAt, updatedAt}]}` (same atomic-write/lock conventions as `src/sessions.js`).
  - `sessions.json` gains one **optional additive** field `botId: string|null` (old sessions read as `null`; required fields unchanged; `validateSession` extended to accept/validate it). Session still has one `agent`, `permission`, `model`, `claudeSessionId`.
  - Runs unchanged: new sessions with a bot use `POST /api/projects/:id/sessions`; the bot's role/instructions are folded into the goal/prompt text delivered to the agent (LOOM has no system-prompt setting, and Codex accepts only a prompt argument). Optionally store `botId` as an optional field in `run.queued` for proximity, or derive from `sessions.botId` with zero run-log change (preferred: zero change).
  - No new log layer; no new event types; no schema bump.
- **Multi-participant thread model**: user + one bot. The session timeline is the shared thread; the bot's private context is the single agent session (Claude UUID / Codex `thread_id`) resumed as today via `resumeOf` + `sessions.claudeSessionId`. Participants: one human, one bot. Resume failure behavior is unchanged (`SESSION_NOT_RESUMABLE`).
- **Event schema**: run logs stay v1 and single-agent; attribution is a session-level fact (`sessions.botId` + `bots.json`), not an event field. Backward compatible; `replay.js` and existing logs untouched. If a per-event bot stamp is desired later, an optional `payload.bot` field is allowed by v1 compatibility rules, but it is not required for Option B.
- **Concurrency / mutex**: unchanged. Per-project lock, 409 `PROJECT_BUSY`, one active run per project directory; `activeRuns` and in-run append unchanged (Claude only; Codex 409 `FOLLOWUP_UNSUPPORTED`). Visibility slice (Running/board) needs no new model: a bot session is a normal session with a bot identity.
- **Speech rules / hard caps**: human-triggered only (each user turn starts one run); no bot-to-bot turns, so no loop risk; no budgets added (LOOM still has none — the user stops with "Stop"). Approval default: recommend `read-only` for advisor-style bots or `default` for coding bots; `full-access` explicit per-bot opt-in with confirmation; no interactive approval UI exists.
- **UI**: bot management (list/create/edit/disable) in Settings or a sidebar "Bots" entry; new-session picker can select a bot preset (pre-fills agent/model/permission/prompt); session header shows bot name/avatar; timeline and process view unchanged.
- **Cost and effort**:
  - Minimal validation: **4–8 person-days** (bot store + API + tests ~2–3; session `botId` plumbing + prompt composition ~1–2; UI bot list/edit + picker + header ~2–3).
  - Full version: **10–18 person-days** (templates, duplication, export/import, per-bot defaults per project, session filter by bot, richer identity/avatars).
- **Risks**: thin value — it is mostly a labeled prompt prefix around an existing agent; PRD conflict ("no multi-assistant personas"); the agent may not reliably honor persona/role instructions (no system-prompt control across agents); users may expect real bot abilities (data sources, group chat) and be disappointed; weak differentiation vs Orca bots; naming something a "bot" overclaims what an external coding CLI does.

### Option C — Bot group chat (shared thread, multiple bots + one human)

- **Concept model**: bot definitions as in Option B, plus **rooms** (group threads) inside a project. A room has a title, a participant list of 1–N bots, and one local human user. Messages form a **shared thread transcript** visible to everyone; each bot remains a separate external agent session with its **own private agent context**. LOOM deterministically projects the shared transcript into a per-bot prompt when that bot is triggered, and resumes that bot's own agent session. No LLM call happens inside LOOM for routing; mention parsing and scheduling are deterministic (thin prompt orchestration, not an agent loop).
- **Data model**:
  - `bots.json` (as Option B).
  - `bot-threads.json` `{version:1, threads:[{id:"thr_<ts>_<rand>", projectId, title, botIds:[...], createdAt, updatedAt, lastMessageAt, closedAt?}]}`.
  - **Room transcript log**: `<dataDir>/bot-threads/<threadId>/messages.jsonl`, append-only, single writer, torn-tail tolerant, own consecutive `seq` — records: `{v:1, seq, ts, threadId, id:"msg_...", sender:{kind:"user"|"bot", botId?, name}, text, replyTo:string|null, rootId:string|null, runId:string|null, status, meta?}`. This is a **new log layer** (one-way door, see §5).
  - **Per-bot session mapping**: `bot-threads/<threadId>/members.json` or `botSessions.json`: `{threadId, botId, agent, agentSessionId, model, permission, lastRunId}` — the bot's `claudeSessionId`/`thread_id` for this room. Each bot has its own agent session per room; Claude gets a LOOM UUID on its first turn, Codex gets `thread_id` from `thread.started`; continuation uses existing adapter resume (`resumeOf:{sessionId, parentRunId}`). A bot with no agent session id cannot be resumed (same honest `SESSION_NOT_RESUMABLE` behavior).
  - **Each bot turn is still an ordinary run**: `<dataDir>/runs/<runId>/events.jsonl` remains single-agent v1 and reuses all runner/workspace/replay machinery. The message record stores `runId`; optionally a bot turn's `run.queued` gains optional additive fields (`threadId`, `messageId`, `bot:{id,name,role}`) — v1 allows new optional payload fields. Run logs never claim to be the room timeline.
  - Thread status/counters are **derived** (replay of referenced runs + message log), not stored; no second source of truth.
  - *Illustrative shapes only (not a decided schema)*:
    ```jsonc
    // bot-threads.json (one room)
    { "id": "thr_<ts>_<rand>", "projectId": "prj_...", "title": "Release triage",
      "botIds": ["bot_planner", "bot_reviewer"], "createdAt": "...", "updatedAt": "..." }

    // bot-threads/<threadId>/messages.jsonl (one line)
    { "v": 1, "seq": 7, "ts": "...", "threadId": "thr_...", "id": "msg_...",
      "sender": { "kind": "bot", "botId": "bot_reviewer", "name": "Reviewer" },
      "text": "The failing test is in src/parser.js:88.",
      "replyTo": "msg_...", "rootId": "msg_...", "runId": "run_...", "status": "completed" }
    ```
  - *Relation to existing v1 events*: the room log owns sender/reply/thread semantics; each `runId` still points at a normal run whose `run.queued`/`agent.activity`/`workspace.changed`/`run.finished` are replayed exactly as today. Joining a room message to its run is by `runId` (one-pointer), so no existing replay rule changes in C1.
- **Multi-participant thread model**:
  - Participants: one local human + the room's `botIds`. No multi-user, no remote participants, no auth.
  - **Shared transcript vs private context**: only the transcript is shared. Each bot's private context = its own agent session (per agent CLI) plus the prompt LOOM composes for the triggered turn: the triggering message, sender labels, the bot's role/instructions, and a bounded window of recent room messages (e.g. last 20 messages, truncated; alternatives: full thread, summary — choose one in review). Literally sharing one agent session across bots is impossible: Claude and Codex sessions belong to one agent/identity each.
  - **Resume**: every bot resumes its own agent session across its turns in the room; per-bot model/permission travel with the bot config/member record, not with the human's session.
  - **Reply relations**: a bot reply's `replyTo` = triggering message id, `rootId` = root of that thread branch; user messages may also reply. These live in `messages.jsonl`; run events do not need them.
- **Event schema (two sub-options; both one-way doors)**:
  - **C1 (recommended minimal) — separate room log layer**: run logs stay unchanged v1; `messages.jsonl` carries sender/role/`replyTo`/`parentMessageId`(=replyTo)/`rootId`/`threadId`/`runId`; the UI merges the room log with each referenced run's SSE/replay for process and diff. Replay, `run-state.js`, and all existing tests stay untouched. Cost: a new persistence schema and a room view that joins two sources.
  - **C2 — extend the v1 event envelope**: add optional fields (`sender`, `messageId`, `replyTo`, `rootId`, `threadId`) to existing events and/or new passive event types (e.g. `thread.message`). v1 compatibility allows new optional payload fields and unknown passive events while `running`, but replay only knows known types (unknown types are ignored + counted), so replay/UI must be updated; any new state-changing event (e.g. thread creation) requires a **v bump to 2** and replay changes. This touches the archival contract and is a harder door than C1.
  - *Why a run log alone cannot be the room transcript*: a run log is single-writer, one-agent, starts at `run.queued`, ends at a terminal event, and accepts only one `runId` per file (`src/events.js` constructor rejects a mismatched `runId`). User messages before a turn only exist as `task.goal`; in-run user messages are `user.message` inside that single run. Interleaving several bots and a human in one ordered transcript therefore needs either a multi-run room log (C1) or a schema that changes the single-run assumption (C2).
- **Concurrency and mutual exclusion**:
  - Today a project directory has one `activeProjects` lock (`src/web/server.js`), and workspace snapshot/diff/patch (`src/runner.js`, `src/workspace.js`) assumes one writer. All bots in a room share the project directory.
  - **Minimal/safe**: keep the per-project lock and serialize bot turns in a server-side room queue (FIFO). Multiple `@mentions` in one user message become queued turns executed one at a time. This preserves `PROJECT_BUSY`, baseline snapshots, and per-turn diffs; it is slower for group chat.
  - **Alternative (deferred)**: per-thread lock or parallel bot runs in the same room. Parallel runs in one directory break the snapshot-diff assumption (two agents mutating concurrently; each run's `workspace.changed` would include the other's edits, patches overlap) and would require a conflict/workspace-isolation policy (worktrees, per-bot directories, or a new coordination model). Not recommended for a first version; changing the mutex is a behavioral contract change.
  - **Waiting/queueing/cancel**: new server-side queue (today the queue tray is browser-local; backend returns 409 `PROJECT_BUSY` instead of queuing). Cancel current run aborts the current process tree and marks queued bot turns cancelled; Stop keeps partial output and diff (existing behavior). Stopping a room cancels its current run and clears/parks its queued turns.
  - **activeRuns / visibility**: each active bot turn is a normal active run and appears in `activeRuns`; the issue #8 Running section and board predicate ("a turn is running") can surface it, but rows/cards must identify room + bot; that is additive UI work beyond the current spec. Mid-run human append remains Claude-only and applies to the current bot's run.
- **Speech rules and hard caps**:
  - **Trigger (minimal)**: human `@mention` only. Deterministic parser resolves `@name` against the room's bots; unknown/ambiguous mentions produce a system notice and no turn. No polling, no timers, no LLM routing, and no "every bot answers" default.
  - **Bot-to-bot replies**: **off by default**. If ever enabled, allow only explicit `@bot` from a bot reply and enforce: max consecutive bot turns per human message (e.g. 3), max total bot turns per human message (e.g. 4), and loop detection (repeated `(sender,target,hash)` signature or repeated error). Never implicit mutual replies.
  - **Hard caps** (needed because LOOM currently has none; adding them contradicts the current PRD "no step/time budgets" — requires PRD amendment): per-turn wall-clock cap (e.g. 180 s → new timer triggers the existing runner abort → `run.cancelled` with a new reason such as `bot_turn_time_cap`), per-thread per-user-message bot-turn cap, per-thread total bot-turn cap (e.g. 20), and a token cap checked against reported usage (`agent.activity{kind:'status', detail:{usage}}` / `meta.usage`). Limitation: usage arrives at turn completion, so a token cap can only refuse the next turn (cumulative thread budget), not stop mid-turn precisely; no price/cost fields exist. Caps and counters are derived from the message/run logs.
  - **Human stop**: Stop cancels the active bot run; queued bot turns are marked cancelled/paused and visible (no silent drop), mirroring the existing tray semantics.
  - **Approval default**: `read-only` recommended for advisor bots, `default` only when the room is explicitly for coding in the project directory; `full-access` requires explicit per-bot opt-in + confirmation, never a default. Note headless reality: there is no interactive approval popup (`approvals:false`); Claude `canUseTool` auto-allows and records, Claude profiles are not OS sandboxes, Codex `default`/`read-only` are CLI sandboxes. A bot "asking the user" is just text; a real waiting-for-input state is not modeled.
- **UI form**:
  - Sidebar: under each project, rooms/threads as a sibling group to sessions (or a "Rooms" section); project page can create a room.
  - Room page: shared transcript with sender avatar/name/role tag (user vs bot), Markdown render; message composer with `@` autocomplete listing room bots; per-bot running status and per-turn result row ("View process", diff card) reusing session timeline components; room header with participants (bot chips showing agent/model/permission), counters (bot turns used / tokens reported), Stop current / Stop room, queued-turn indicator.
  - Bot config: list/create/edit/disable bots (name, role/instructions, agent, model, permission, color/avatar, enabled), validated against `GET /api/agents`.
  - Relation to existing UI: session pages unchanged; rooms are a new main-area view; reuse `markdown.js`, run SSE, process and diff renderers. Visibility (issue #8): Running rows need room + bot labels; the board needs a room card or per-bot-turn cards (decision for implementation; minimal = a room is Active while any bot run is active).
- **Cost and effort**:
  - **Minimal validation (the §3 two-week timebox)**: **12–18 person-days** for one developer — room/thread store, messages log, routes, mention parser, scheduler/queue + caps (~5–7), transcript projection + per-bot resume (~2–3), room UI + bot config (~4–5), tests/docs (~2–3).
  - **Full version**: **35–60 person-days** plus connector architecture (not designed here): connectors/tools, non-code task support, routing policies (LLM or rules), parallel runs/workspace isolation, approvals/waiting-for-input, transcript export for rooms, search, templates, multi-room scheduling, cost reporting.
- **Risks**: scope creep against PRD; LOOM becomes a prompt orchestrator (contradicting "no prompt orchestration"); cost runaway and loop behavior if caps are weak (token caps are coarse because usage is reported at turn end); workspace conflicts if parallelism is allowed; event-contract / new-log one-way door; bot personae are weakly enforceable; no connectors means bots are limited to local coding CLIs and local project files; permission exposure when bots can edit/run in the same project directory; UX and mental-model complexity; Orca already has bots, so differentiation must be argued (local code context + per-turn diff + archive + no auto-commit); non-code task acceptance criteria are undefined; single-user/local only.

---

## 3. Comparison table and recommended minimal first step

### 3.1 Comparison (dimension × option)

| Dimension | A — Baseline (use Orca) | B — Bot identity only | C — Bot group chat (shared thread) |
|---|---|---|---|
| Concept | No bots in LOOM | Preset around one external agent; user + one bot | Room/group thread; user + 1–N bots; shared transcript, private per-bot agent context |
| New stores | None | `bots.json`; optional `sessions.botId` | `bots.json`, `bot-threads.json`, `bot-threads/<id>/messages.jsonl`, per-bot session map |
| Run event schema | Unchanged v1 | Unchanged v1 (session-level attribution) | C1: unchanged run v1 + separate room log; C2: extend v1 / v-new (one-way door) |
| Multi-participant model | Single agent, single session | User + one bot; resume per existing session | Shared transcript + per-bot private agent sessions; per-bot resume; `replyTo`/`rootId` in room log |
| Per-bot resume | n/a (one implicit agent) | Existing session resume, unchanged | Per-(thread, bot) resume via existing adapter resume; independent of other bots |
| Concurrency / mutex | Per-project lock | Per-project lock (unchanged) | Per-project lock + new server-side serial room queue (minimal); parallel bots deferred |
| Trigger / speech | Human only | Human only | Human `@mention` only (deterministic); bot-to-bot off by default |
| Hard caps | None | None | Turn cap per message/thread, wall-clock cap, reported-token cap, loop detection (new; PRD change) |
| Approval default | Existing profiles | `read-only`/`default`; full-access opt-in | Same, per-bot; no interactive approval (headless) |
| UI surface | Unchanged | Bot config + picker + session header identity | New room view + mentions + bot config + participants + room status/queue; additive visibility work |
| Visibility (issue #8) integration | Unchanged | Session cards show bot name | Running/board must add room + bot identity (additive) |
| PRD conflict | None | "No multi-assistant personas" | Same + "no prompt orchestration", "no budgets", "all non-code scenarios out" |
| Effort (minimal / full) | 0 / 0 pd | 4–8 / 10–18 pd | 12–18 / 35–60 pd (+ connectors) |
| One-way door | None | Low (additive store + optional field) | High (new log layer or event-schema change; mutex/budget policy) |
| Main risk | Requirement unmet | Thin value; PRD persona conflict; weak differentiation | Scope/cost/contract risk; orchestration boundary; workspace conflicts; connector gap |

### 3.2 If the boss insists: recommended minimal first step (2-week timebox, "Option C-lite")

**Recommended only if a bot capability must be shown**: a deliberately narrow 2-week validation, not a platform build. It answers "does a shared room with a few bots around a local project create real value for the boss's actual tasks?" before any contract-level commitment.

**Fixed scope (in the timebox)**:
- One local project directory; **1–3 bots** (Claude Code and/or Codex adapters; reuse existing permission profiles and resume); no new agent types, no connectors, no data sources, no non-code tooling.
- One room per project (or a small number of rooms) with **shared transcript**; each bot resumes its own agent session per room.
- **Human `@mention` trigger only**; deterministic parser; no LLM routing, no polling, no automatic replies; **bot-to-bot replies disabled**.
- **Hard caps**: max 4 bot turns per human message, max 20 bot turns per room, per-bot-turn wall-clock cap 180 s (abort → cancelled with reason), serialized turns via the existing per-project lock + a server-side room queue; Stop cancels current + queued turns; default permission `read-only` (coding rooms may choose `default`), `full-access` opt-in with confirmation.
- **Persistence**: `bots.json`, `bot-threads.json`, `bot-threads/<threadId>/messages.jsonl`; each bot turn is an ordinary `runs/<runId>` v1 log; run logs unchanged. (Requires owner sign-off on the new log layer — one-way door.)
- **Out of the timebox**: connectors, non-code task evaluation, auto-routing/LLM turn-taking, bot-to-bot conversation, parallel bot runs, multi-user, transcript export for rooms, templates, cost/billing, context-window exactness.

**Acceptance metrics (verifiable at the end of week 2)**:
1. **Attribution**: a room with 2 bots (Claude Code + Codex); one user message mentioning both produces exactly 2 bot replies in order, each linked to its own `runId` and stored with `sender.kind:"bot"`/`botId`; 0 turns are started for unmentioned bots.
2. **Per-bot resume**: each bot takes ≥ 2 turns in the room and resumes its own agent session (same `agentSessionId`/`thread_id` across turns); first-turn failure surfaces the existing honest non-resumable state; both adapters covered by tests.
3. **Caps/loops**: 3 mentions in one message → exactly 3 bot turns; bot-to-bot mention produces 0 turns (disabled); the room turn cap blocks further turns with a visible reason; all limit tests deterministic.
4. **Serialization**: while a bot run is active in a project, another mention or a new project session never starts a parallel run in the same directory (queued or 409 behavior verified by test); existing `PROJECT_BUSY` semantics unchanged.
5. **Stop**: stopping within the 3-second metric cancels the active bot run and marks queued turns cancelled (nothing silently dropped); partial output and diff remain archived.
6. **Permissions**: no bot defaults to `full-access`; full-access requires explicit per-bot opt-in + confirmation; read-only bot cannot write (verified with a real read-only run).
7. **Compatibility**: full `node --test "test/*.test.js"` green; existing run logs replay unchanged; old sessions unaffected; the new message log has append-only/seq/torn-tail tests; this ADR documents the timebox (no code outside the approved scope).
8. **Usability/value signal**: at least one real (light-code or non-code) task is completed in a room within 10 minutes; a reviewer can answer "who said what, which run produced it, what changed" from the room view without opening logs.
9. **Cost visibility**: reported tokens per bot turn are shown where the agent reports usage; missing usage shows `—` (aligned with issue #8 context-usage rules; no invented estimates).
10. **Go/no-go**: owner + independent reviewer decide after 2 weeks whether to approve the event/log contract and plan a full version, keep only Option B, or revert to Option A.

---

## 4. Open questions (for review / owner decision)

1. **Task and acceptance criteria**: for non-code bot tasks, what counts as "done"? LOOM has no verification gate and the current PRD puts verification on the agent only. Who judges a bot answer's usefulness — the user, or an explicit check? (Option C-lite can dodge this by staying on local-project tasks, but the boss's intent should be stated.)
2. **Tools and data sources**: connectors are absent and all non-code scenarios are out of phase 1. Without connectors, bots can only use what the local coding CLIs can reach (local files, shell, whatever the CLI already has). Do we build a connector layer, restrict bots to local-project context, or rely on the agent CLIs' own tools?
3. **Group chat turn-taking ownership**: deterministic `@mention` only, or an orchestrator/LLM router that decides who speaks? May bots `@` each other, and if so who owns the loop/cap policy? Are "all-participant reply" and polling ever allowed?
4. **Budget / cost control owner**: LOOM currently sets no budgets and has no price/billing fields; group chat needs hard caps (turns, wall-clock, reported tokens). Who defines and owns these caps, and does the PRD's "no budgets" rule get amended for rooms? Token caps are coarse because usage is reported at turn end.
5. **Positioning vs Orca bots**: what does a LOOM room offer that Orca bots do not (local code context, per-turn diff, archive, no auto-commit)? Is "use Orca for bots" an honest answer for non-code scenarios? Should LOOM integrate/point to Orca rather than duplicate bot chat?
6. **Worth doing vs strengthening the existing coding workflow**: phase-1 hypotheses (`docs/problem.md`) are unvalidated and issue #8 visibility work is in flight. Should bots wait for the phase-1 go/no-go? Is the marginal value higher for bots or for making the existing coding loop stronger?
7. **What is a "bot"?**: a preset around an external coding agent (Claude Code / Codex), or a new participant kind (non-coding persona, connector-backed, external bot runtime)? The latter needs an agent loop or external runtime, which is out of scope here and contradicts the "thin shell" ADR.
8. **Workspace semantics**: when multiple bots share one project directory, should they edit serially in one directory, use separate worktrees/directories, or be read-only advisors? Are parallel runs ever required?
9. **Event contract choice**: if C proceeds, approve C1 (separate room log layer; run v1 unchanged) or C2 (extend run envelope / new event types, possibly v2)? This is the main one-way door.
10. **Scope boundaries and multi-user**: local single-user only (no auth, 127.0.0.1) is the current trust model; should rooms ever be shareable/multi-user, and how would transcripts and permissions work then?

---

## 5. Status and one-way doors

This document is an **options and cost assessment**. It is not an architecture decision; nothing is implemented; no code, PRD, or event-contract file is changed; `VERSION` is untouched; `docs/discovery/**` is untouched.

If any option is approved, the following are **one-way doors** requiring the owner's explicit decision before implementation:

1. **Run event-contract change**: new event types, a v2 schema, or semantics-changing fields in `events.jsonl` (C2) — changes archival/replay compatibility and affects every existing log consumer.
2. **New bot-thread log layer**: `bots.json` / `bot-threads.json` / `bot-threads/<threadId>/messages.jsonl` (C1) — a new persistent schema that later migrations must respect, even though run logs stay v1.
3. **Mutex change / parallel bot runs**: relaxing the per-project `activeProjects` lock or running bots concurrently in one directory — changes `PROJECT_BUSY` semantics and the workspace snapshot/diff/patch invariants.
4. **Budgets and wall-clock caps**: adding limits contradicts the current PRD ("no step / time budgets") and requires a PRD amendment.
5. **Bot-as-new-participant** (rather than preset around an external agent): changes the product model beyond "one session = one external agent".

Next steps: independent review (engineering + product + owner), answer §4, then choose A / B / C or approve/decline the 2-week C-lite timebox in §3.2.

---

## Appendix A — Glossary (terms used above)

| Term | Meaning in this document |
|---|---|
| Bot | A named, configured participant that wraps an external agent adapter (currently Claude Code or Codex); not a LOOM-built LLM or agent loop. |
| Room / group thread | A conversation inside a project with one human user and 1–N bots, sharing one ordered transcript. |
| Shared transcript | The room's ordered message log (`messages.jsonl` in Option C), carrying sender/role/reply/root/thread ids. |
| Per-bot private context | The agent session owned by one bot (Claude UUID or Codex `thread_id`) plus the prompt LOOM projects from the room transcript for that bot's turn. |
| Mention | A deterministic `@name` in a user message that triggers the addressed bot; not an LLM routing decision. |
| Bot turn | One ordinary LOOM run (`runs/<runId>`) executed on behalf of a bot in a room, linked from a message via `runId`. |
| Hard cap | A server-enforced limit (turns, wall-clock, reported tokens) that stops or refuses further bot turns; LOOM has none today. |
| One-way door | A change to persistence/event contracts (new log layer, new event fields/types, v bump, mutex or budget policy) that is expensive to reverse and needs owner approval. |

## Appendix B — Where changes would land (file-level impact, for estimation only)

No file below is changed by this document; this map only makes the effort estimates checkable.

| Concern | Option B | Option C |
|---|---|---|
| Bot definitions | New store beside `src/projects.js` / `src/sessions.js`; routes near `/api/agents` in `src/web/server.js` | Same as B |
| Session coupling | `sessions.json` optional `botId` in `src/sessions.js`; prompt prefix in `src/web/server.js`/`src/runner.js` | Rooms get their own store; `sessions.js` untouched unless rooms are mapped onto sessions |
| Thread/message store | None | New `bot-threads.json` + `bot-threads/<threadId>/messages.jsonl`; append/seq/crash-tail logic modeled on `src/events.js` |
| Scheduling / caps | None (per-project lock unchanged) | New server-side room queue + caps around `launchRun` and `activeProjects` in `src/web/server.js`; abort timer reuses the runner's abort path (`run.cancelled`) |
| Per-bot agent session | Existing `sessions.claudeSessionId` + `resumeOf` | Per-(thread, bot) session id map; `resumeOf` call unchanged per bot |
| Event/replay | None | C1: none (`src/events.js`, `src/run-state.js`, `src/replay.js` untouched); C2: those three plus replay tests change |
| UI | `src/web/public/app.js`, `index.html`, `styles.css` (bot config, picker, header) | Adds room view, mention composer, participant chips, queue/status; reuses timeline/process/diff components and `markdown.js` |
| Visibility (issue #8, planned) | Session card shows bot name | Running/board rows need room + bot identity; additive to `docs/visibility.md` |
| Tests | Store + route tests; existing suite stays green | New message-log/caps/queue tests; existing `test/*.test.js` stays green (C1) |

## Appendix C — What this document does not cover

- Connector architecture, authentication, multi-user sharing, cloud sync.
- Exact prompt-projection strategy (recent-window vs full-thread vs summary) — a review question for any approved implementation.
- Pricing, billing, or provider quota handling.
- Any change to `docs/discovery/**` (historical archive stays untouched).

---

*Verification note: this change is docs-only; full `node --test "test/*.test.js"` on this branch passed 194 tests, 193 passed, 0 failed, 1 pre-existing POSIX-only skip.*
