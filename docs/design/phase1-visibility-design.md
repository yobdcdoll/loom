# LOOM Phase 1 Visibility & Workbench — Design Research

**Status:** Design research v0 (English, for review by lead → owner / product / QA). No code is implemented by this document; it defines the design and open decisions for slices 2–5 and the extension points for issue #9.

| Item | Value |
| --- | --- |
| Date | 2026-12-31 |
| Basis | LOOM `main` @ `ba7d33f` (product code), `docs/visibility.md` (product spec, issue #8, PR #10, merged at `842772d` on `origin/main`) |
| Author | design research worker (dispatch `task_eb35fd1f02db`), branch `yobdcdoll/loom-design` → feature `feat/design-phase1` |
| Scope | Slice 2 transcript export/preview (#8), slice 3 Jira-style session board (#8), slice 4 right tool panel (T3-style), slice 5 subagent read-only view + breadcrumb (#11), extension points for #9 (bots + group chat) |
| Related | `docs/visibility.md`, `docs/prd.md`, `docs/experience.md`, `docs/ui-craft.md`, `docs/architecture/worktree-workflow.md`, `docs/architecture/adr-bots-group-chat.md` (on `feat/adr-bots-group-chat`), `docs/architecture/run-event-model.md` |
| Own wireframes | `docs/design/assets/four-region-wireframe.svg`, `board-wireframe.svg`, `right-panel-tabs.svg`, `subagent-view-wireframe.svg`, `responsive-breakpoints.svg` |

**Evidence legend (used throughout):**

- **[V]** Verified in this worktree or locally read sources: LOOM source files at `ba7d33f`, `docs/*`, local reference screenshots, T3 Code source under `D:/workspace/t3code`.
- **[V-doc]** Verified from a LOOM document (e.g. `docs/visibility.md`, discovery research) without re-measuring the referenced external code.
- **[U]** Unverified / general practice or assumption; not checked live in this pass. Where a claim is [U] the search range is stated.

**Relationship to `docs/visibility.md` (product spec, PR #10).** This document is a design-research layer, not a competing product spec. Structure, copy strings, status model, owner decisions and API-visible semantics follow `docs/visibility.md`. Where the task brief for this design round differs from `docs/visibility.md` (e.g. board column order wording, right-panel tab naming, board search), the difference is written as an explicit tradeoff in §9 and cross-referenced to `docs/visibility.md` §11 in §9.1. If the two conflict, `docs/visibility.md` (product) wins until the owner overrides.

---

## 1. Goals, constraints, non-goals

### 1.1 Goals

1. **Visibility** — answer "what is running right now, in which project, doing what?" in < 10 seconds without opening the project tree (`docs/visibility.md` §1). Sidebar Running section (slice 1, in flight) + Board (slice 3).
2. **Auditability** — a session's recorded events, tool calls, commands, changed files and usage can be previewed and exported locally in two formats (slice 2).
3. **Multi-task management** — multiple sessions per project are never "lost under collapsed projects"; the board columns (Active / Idle / Done / Closed) give a single lifecycle view; explicit Close/Reopen replaces implicit hiding.
4. **File and diff review without leaving the conversation** — right tool panel (slice 4): read-only file tree/viewer, line-level diff, Markdown preview, transcript tab; no IDE, no editing, no terminal.
5. **Subagent transparency without a second chat** — read-only subagent view with Main ↔ subagent breadcrumb switching (slice 5, issue #11). One-shot subagents cannot be messaged (PRD §2 In #14).
6. **Room to grow for #9** — reserve navigation, sidebar and main-view slots for Bots / Rooms without designing group chat here (slice 8).

### 1.2 As-is (verified @ `ba7d33f`)

| Area | Current fact | Source |
| --- | --- | --- |
| SPA shell | Zero-dependency static SPA in `src/web/public/` (`index.html` 679 lines, `app.js` 6,533 lines, `styles.css` 5,127 lines, `markdown.js` 498 lines, Geist fonts). Top-level DOM: `.shell` → `aside.sidebar` (`.brand`, `#add-project-toggle`, `#project-list`, `#unassigned-btn`, `#settings-btn`) + `main#main` containing `#view-no-project`, `#view-project`, `#view-new-session`, `#view-session`, `#view-run`, plus settings/add-project dialogs. | `index.html`; `app.js` `setView()` |
| Layout tokens | `--sidebar-w: 272px`, `--content-max: 760px`, `--col-outer: 808px` (760 + 2×24 padding), top bar 56px; `.main` is the scroll container today; session list in `.session-col`; composer dock `.session-dock` → `.dock-inner` (760). | `styles.css:138-140`, `:2264-2338` |
| Sidebar tree | Project rows expand/collapse, session cards 52px two-line (status dot + title / turns · time), persisted expanded projects; selected project/session in `loom.*` localStorage. Today `.sidebar` holds the brand row and is the only left column. | `app.js` `renderProjectTree()`, `renderSidebarSessions()`, keys `loom.expandedProjects`, `loom.selectedProject`, `loom.selectedSession` |
| Session page | `#session-topbar` (breadcrumb `Project / Session title`, `#session-export-btn`, `#session-more` with Details popover), `#session-scroll` → `.session-col` → `.session-head` + `#session-running-bar` + `#session-turns`; `#queue-tray`; `#session-composer` (`#turn-goal`, agent chip, model trigger, permission chip, queue/direct, send). Turns render via `renderTurn()` / `renderProcess()`; per-turn "Changes in this turn" diff card lives inline. | `index.html:288-470`; `app.js` `openSession()` |
| Other views | Project overview `#view-project`; new-session page `#view-new-session` (composer anchored bottom, `#new-session-composer`); legacy single-run `#view-run`; Settings modal `#settings-dialog` (theme / defaults / data dir / about). View switching is `setView(name)` which toggles `hidden` on sections. | `app.js` `setView()`; `index.html` |
| Theme | Dark default; `html[data-theme="dark|light"]` from server settings (`<dataDir>/settings.json`, via `GET /api/settings`) with pre-paint localStorage cache `loom.themeMode`; tokens in `docs/ui-craft.md` §2.1/2.2. | `index.html` head script; `app.js` `applyTheme()` |
| Responsive today | `@media (max-width: 960px)` reduces padding; `@media (max-width: 760px)` stacks `.shell` column and turns `.sidebar` into a top strip (max 34vh); `@media (max-height: 560px)` compresses. | `styles.css:4897-5050` |
| Backend | Node HTTP server bound `127.0.0.1`, no auth. Routes listed in `src/web/server.js` header (lines 13–31): `/api/agents`, `/api/projects`, `/api/projects/:id/sessions`, `/api/sessions/:id` (GET/PATCH), `/api/sessions/:id/turns`, `/api/runs`, `/api/runs/:id/events` (SSE replay + live, final `event: summary`), `/api/runs/:id/cancel`, `/api/runs/:id/messages`, `/api/runs/:id/patch`, `/api/settings`. **No file-content, diff-listing or global-events endpoints exist.** | `src/web/server.js` |
| Concurrency | In-memory `activeProjects: Map<normalizedDir, runId>` → second run in same project dir returns `409 PROJECT_BUSY`; no backend queue; one turn at a time per session. | `src/web/server.js`; ADR options §1.2 |
| Stores | `projects.json` `{version:1, projects:[{id,name,dir,defaultAgent,createdAt,updatedAt}]}`; `sessions.json` `{version:1, sessions:[{id,projectId,title,agent,permission,model,claudeSessionId,createdAt,updatedAt,turnCount,lastStatus,runs[]}]}`; atomic rename + lock file; `validateSession` rejects unknown shape drift; **no `closedAt`/`archived` field today**. | `src/sessions.js:158-214`, `src/projects.js` |
| Runs & events | Run dir `<dataDir>/runs/<runId>/` with `events.jsonl`, `actions.jsonl`, `meta.json`, `workspace.patch`, `workspace.diff`. Event envelope v1 = `{v:1, seq, ts, runId, type, payload}`; states `queued → running → succeeded | failed | cancelled` (`replay.js` marks `incomplete` when no terminal event); passive types `agent.launched`, `agent.session`, `agent.activity`, `user.message`, `workspace.changed`, `workspace.outside_changed`. | `src/events.js`; `src/run-state.js`; `src/replay.js` |
| Replay summary | `replayV1()` returns `status`, `finalText`, `error`, `filesChanged`, `commands`, `usage`, `durationMs`, `subagentCount`, `subagentActivityCount`, `subagentCommands`, `kindCounts`, `activityCount`, `userMessages`, `workspaceChanged`, `agent{id,permission,version,sessionId,model}`, `turnIndex`, `sessionId`. `usage` comes from `agent.activity{kind:'status', detail:{usage}}` and `run.finished`; Claude usage is SDK-shaped (`input_tokens`, `output_tokens`, cache fields), Codex is normalized to `input_tokens/output_tokens/total_tokens` (+ `cached_input_tokens`, `reasoning_output_tokens`). | `src/replay.js:184-395`; `src/agents/codex.js:254-275`; `src/agents/claude-code.js:798-826` |
| Subagents (Claude only) | `claude-sdk.js` maps `Agent`/`Task` tool_use to `agent.activity{kind:'subagent', detail:{description,prompt,name,inputSummary,toolUseId,subagentType?,runInBackground?}}` with `parentToolUseId`/`toolUseId`; nested activity carries `parentToolUseId`; `tool_result` closes by `toolUseId`. Client builds `step.type==='subagent'` with `steps[]`, `status`, `result`, `subagentByToolUseId` map. Codex `supportsSubagents:false`. | `src/agents/claude-sdk.js:733-754`, `:968-996`; `app.js:4665-4735`, `:4928-4978`; `docs/experience.md` "Subagent Display" |
| Slice 1 (Running) | `docs/visibility.md` §3 defines Running section pinned above project tree; branch `feat/visibility-slice1-running` is still at `ba7d33f` (no commits at review time — another worker in flight). | `git log feat/visibility-slice1-running -1` |
| Docs | `docs/visibility.md` (PR #10, merged `842772d`) defines the four-region skeleton (§4), board (§5), transcript (§6), context usage (§7), right panel (§8), acceptance (§9), out-of-scope (§10), owner decisions (§11). | `origin/main:docs/visibility.md` |

### 1.3 Constraints to respect

- **English default UI**, all new copy in English; no i18n framework in v0.
- **Visual tokens** (`docs/ui-craft.md` §2/§3): dark default + full light tokens + Follow system; `--bg-app #0B0C0E`, `--bg-sidebar #101113`, `--bg-surface #15161A`, `--bg-surface-2 #1B1D21`, `--bg-raised #1E2024`, `--border #222429`, accent amber `#D08A4B` (< 2% pixels), semantic tokens only on dots/pills/result rows/diffs, radii {4,6,8,12}, buttons {28,32}, icons {16,20} stroke 1.5, mono 13/21 Geist Mono. New regions must reuse these tokens — no new palette.
- **No self-built agent loop / no budgets / no retries**: LOOM wraps external agents (Claude Code, Codex; DSH pending), sets no step/time/token budgets, does not auto-commit. Board "Close" is archive only, never disk deletion.
- **Per-project mutex** (`activeProjects` → `PROJECT_BUSY`) and **per-session single active turn** stay unchanged. The board is read/derive only; Close while Active uses Stop first.
- **Event contract v1 is frozen for this phase**: run logs stay `{v:1, seq, ts, runId, type, payload}`, single-writer, one terminal event. Slices 2–5 must be derivable from existing logs/meta/workspace files plus optional additive **session-store** fields (`closedAt`) — no new event types, no v2.
- **Sessions store additive compatibility**: new optional fields must be accepted by `validateSession` and read as `null/undefined` for old sessions; corrupt-store behavior unchanged.
- **SSE is per-run** (`GET /api/runs/:id/events`); there is no global stream. Board/Running live updates need either a read-only polling endpoint or a new global SSE endpoint (§4.6, D14).
- **Desktop shell**: Tauri 2 thin shell + Node sidecar on `127.0.0.1` random port, portable folder; web UI is the validation vehicle and is moved unchanged into the desktop shell later (`docs/prd.md` §2, `docs/experience.md`). No Node-only APIs in the browser path; file/diff access must go through the sidecar HTTP server.
- **Scope discipline**: existing PRD "Out" list still holds (no file tree/editor in phase 1 per PRD; slice 4 supersedes that narrowly for a **read-only viewer** — an owner decision already taken in `docs/visibility.md` §8; no terminal, no editing, no inline review comments in v0).
- **`docs/discovery/**` is read-only**; no third-party screenshots committed (reference paths only).

### 1.4 Non-goals (this design phase)

- Implementing any of slices 2–5 or changing product code; no VERSION bump; no push.
- Full group chat / bot identity implementation (#9) — extension points only (§8).
- File editing, terminal panel, IDE replacement, syntax-highlight engine, PDF/Office preview, image zoom beyond simple read-only image display (defer unless owner asks).
- Board drag-and-drop across columns, multi-select, custom columns, saved views, auto-close/auto-archive.
- Exact context-window percentage, cost/billing computation, model-window probing.
- Search across transcript content, global command palette, notification center, mobile layout.
- Multi-user/auth/team sharing; LOOM remains local single-user (`127.0.0.1`, no auth).

---

## 2. Research findings & takeaways

### 2.1 Orca (local reference: Orca desktop app)

**Sources [V]:** screenshot `C:/Users/rose/AppData/Roaming/orca/agent-session-attachments/c5ca4140-f8bc-4585-abc4-195aeefaf86a/image.jpg` (main UI), `C:/Users/rose/AppData/Roaming/orca/chat-scratch/f3b051dfa1272de297015f4e535bbead/orca-imgs/hero.jpg` and `chat.jpg` (multi-pane layout with diff/FILES), discovery notes `docs/discovery/orca-chat-ui-spec-for-baton.md` and `docs/discovery/research-orca-t3.md` [V-doc for line references inside Orca's sparse checkout], plus `D:/workspace/orca` exists locally.

- **Leftmost icon rail**: narrow vertical icon toolbar with brand at top, primary destinations as 20px line icons (home/sessions, notifications, list, workbench, books/grid, `…` overflow) and avatar/settings at bottom. Active item is a rounded filled surface; tooltips on hover. In `chat.jpg` the rail stays visible while three content panes (chat | "All Changes" diff | FILES) are open side by side.
- **Left sidebar (Orca screenshot)**: search field at top with shortcut affordance; a `Bots` group with avatars; collapsible `Workspace` section with project rows (avatar/name + chevron + add button) and two-line session/thread rows: title (bright, truncated) + subtitle (branch or project path, muted mono-ish), relative time right-aligned (`24m`, `4小时`, `2h`, `1d`), small status marks (spinner/check/dot/alert) on the row. Selected row = rounded filled surface (`--bg-selected`-like), not a colored bar.
- **Center**: chat content in a centered column; user bubble right-aligned; long assistant prose; composer anchored at bottom with runtime rows above (`已工作 4 分 30 秒`, `正在运行 8 条命令 Wait for s02 …`) — i.e. status/activity lines are quiet, single-line, spaced under the answer.
- **Right panes**: `hero.jpg`/`chat.jpg` show a multi-pane layout (not only one side panel): chat | `All Changes` (header `3 changed files vs origin/main`, `Collapse All`, per-file headers `src/checkout/total.ts +2 −4`, context rows `3 hidden lines`, line-level add/delete coloring, line numbers and +/- sign gutter) | `FILES` list (`promo.ts src/checkout +2−1 M`, `total.test.ts +12 A`, status letters M/A). On the phone companion, the same changes/files are two tabs in the header.
- **Sidebar info density**: title + repo/path subtitle + time + status; no turn-count line in Orca rows, whereas LOOM's session card already shows `turns · time` (we keep LOOM's two-line card; add agent/model only in board cards and tooltips to avoid crowding 272px).

**Orca takeaways:** adopt the rail + sidebar + center + right multi-region skeleton (already owner-approved and codified in `docs/visibility.md` §4); adopt per-file diff headers with status badge and `+N −M`, hunk/context rows, and a files list with M/A/D markers; adopt quiet single-line activity text over status bars. Do **not** adopt Orca's multi-pane workspace tabs, terminal/editor/browser panes, remote hosts, bots ecosystem, or its file-tree-heavy editor model — out of scope.

### 2.2 T3 Code (local source `D:/workspace/t3code`)

**Sources [V]:** `apps/web/src/components/chat/ChatRightPanel.tsx`, `apps/web/src/components/RightPanelTabs.tsx`, `apps/web/src/rightPanelStore.ts`, `apps/web/src/hooks/usePreviewPanelInlineSize.ts`, `apps/web/src/components/DiffPanel.tsx`, `apps/web/src/components/diffs/*`, `apps/web/src/components/files/{FilePreviewPanel,FileMarkdownPreview,BinaryFilePreview}.tsx`, `apps/web/src/components/chat/ThreadSubagentsPanel.tsx`, `docs/user/diffs.md`, `.github/readme/hero.webp`.

- **Layout**: left thread sidebar (search, project filter, thread rows with project label/pin/time/status, footer groups like `Settled 0`); center chat with top breadcrumb (`harbor / Sync offline edits on reconnect`); right panel inline next to the chat column or as a sheet on narrow layouts (`ChatRightPanel` chooses `RightPanelTabs mode="inline"` vs `RightPanelSheet` via a `sheet` prop).
- **Right panel is tab-based, not fixed tabs**: `rightPanelStore.ts` models surfaces as a list of tabs, each with a stable id (`diff`, `files`, `file:<relativePath>`, `preview`, `terminal`, `subagents`, `pull-request`, …); tabs can stay open simultaneously (a file in one tab, a diff in another), have a `+` picker, per-tab close, and drag-reorder (`dnd-kit` in `RightPanelTabs.tsx`); file tabs keyed by path so re-opening the same file focuses the existing tab. Each thread has its own panel state; persisted.
- **Panel sizing**: `usePreviewPanelInlineSize.ts` — `PREVIEW_PANEL_MIN_WIDTH = 360`, `PREVIEW_PANEL_MAX_WIDTH_FRACTION = 0.7`, `SIBLING_COLUMN_MIN_WIDTH = 360`; effective max = `min(70% viewport, containerWidth − 360)`; width persisted in localStorage (`widthStorageKey`) and clamped before paint.
- **Diff panel** (`DiffPanel.tsx`, `docs/user/diffs.md`): source picker (`Turn changes`, `Uncommitted`, `Changes` vs base branch, `Commits`), file tree (`DiffFileTree.tsx`), collapse all / expand all, hide test files toggle, unified/split layout, line-level add/delete coloring via `@pierre/diffs`, copy path, `Find in diff` (`mod+f`), inline review comments that attach to the composer (out of scope for LOOM v0 — we have no editing/review loop); diff entries derived from turn items or checkpoints, not only git (`lib/toolCallDiff`, checkpoint diffs).
- **Files viewer** (`FilePreviewPanel.tsx`, `FileMarkdownPreview.tsx`, `filePreviewMode.ts`): reads workspace-relative paths; Markdown has rendered + raw views (`FileMarkdownPreview` reuses the chat Markdown renderer with frontmatter masked and relative links resolved from the file's directory); binary/media viewers (`BinaryFilePreview.tsx`) show a notice/player; files outside the workspace open read-only; agent file links open in a dialog by default on web/desktop unless the user sets "Open file links in panel" (`docs/user/diffs.md`) — a deliberate anti-interruption choice.
- **Subagents** (`ThreadSubagentsPanel.tsx`): T3 models each subagent as its own read-only thread surfaced in a right-panel `subagents` surface with status/elapsed/agent/model and a side-thread open action; it uses the same surface architecture as chat. LOOM's data only allows a lighter in-session view (no addressable subagent thread), so we differ (§6).
- **Sidebar thread list**: grouped rows (Pinned / Active / Working / Settled / Snoozed) per `docs/user/thread-sidebar.md` as summarised in `docs/discovery/research-orca-t3.md` [V-doc]; group-by-project toggle; relative time; status icon.

**T3 takeaways:** adopt tabbed panel with `+` picker/per-tab close/stable tab ids, width min 360 / max ~70% / sibling min 360, narrow → sheet; adopt diff file rows with status badge + path + `+N −M` + hunk rows + line highlight + `Collapse all`/expand; adopt Markdown rendered/source toggle reusing the existing renderer; adopt "file links first open in the panel without stealing the conversation" but for LOOM open in the right panel (single user intent) rather than a dialog. Do **not** adopt inline diff review comments, split layout default, terminal/browser/PR/device panels, multi-pane drag-tab of full workspace, or T3's event-sourced multi-thread model.

### 2.3 Linear / Jira board interaction patterns

**[U] — general industry practice, not live-verified in this pass** (no WebFetch/WebSearch performed; based on common knowledge of Linear/Jira boards as of 2026-12-31; search scope: none beyond local docs). Treat as direction, not citation:
- Fixed status columns with a count in each header; cards show title + a few metadata rows; clicking a card opens detail; drag between columns is the *default* in Linear/Jira, **but** drag changes status.
- LOOM statuses are **derived from run state**, so columns must be non-draggable (drag would imply a manual state set that does not exist). "Closed" is the only user-set lifecycle flag.
- Filters live in a header bar (project, text filter, sort) and persist; empty columns still show a labelled placeholder rather than disappearing, so the four-state lifecycle stays legible.
- Jira-style cards carry a lot of fields (assignee, priority, labels); LOOM cards stay sparse: title, project, agent·model, status, last activity, elapsed, tokens (per `docs/visibility.md` §5).

### 2.4 grokbot

**[U] — not verified.** No local source or documentation for "grokbot" was found in this repository, `D:/workspace/orca`, `D:/workspace/t3code`, or the reference screenshots. No web search was performed in this pass. We therefore draw **no** design conclusions from grokbot; it should be re-checked by product if it is still a desired comparison.

### 2.5 Comparison table

| Dimension | Orca [V] | T3 Code [V] | LOOM proposed |
| --- | --- | --- | --- |
| Navigation model | Left icon rail + sidebar (Bots + Workspace tree) + multi-pane center | Left thread sidebar + center chat + right panel tabs | Left 48px rail (Sessions / Board / Running count / Settings) + 272 sidebar + center (Session / Board / Subagent) + right panel |
| Left column | Search, Bots avatars, Workspace tree, thread rows with time/status | Search, project filter, thread rows grouped by state | Search (minimal filter), Running section, project→session tree, Settings |
| Main-area switching | Tabs/panes inside workspace | Routes (thread) + right panel surfaces | View state: Session (Main / Subagent read-only) ⇄ Board; rail toggles; `#hash` |
| Right column | Multiple panes (chat/diff/files) | Tabbed panel, surfaces (`diff`, `files`, `file:<path>`, `preview`, `subagents`, …) | One tabbed panel: Files · Diff · Preview · Transcript, width 360–480, drawer < 960 |
| Board | None seen | Thread list groups, no kanban | 4 columns Active · Idle · Done · Closed (derived) |
| Status semantics | working/failed/interrupted/done dots | active/working/settled/snoozed/closed | Active / Idle / Done (Completed, Failed, Stopped, Incomplete) / Closed (explicit) |
| Search | Sidebar search | Sidebar search + command palette | Sidebar client-side filter (projects/session titles); no full-text in v0 |
| Shortcuts | Many (app-level) | Extensive keybindings | Existing LOOM shortcuts + a small additive set (view toggle, panel toggle, breadcrumb back) |

### 2.6 Takeaways (adopt / adapt / reject)

| # | Takeaway | Decision | Reason |
| --- | --- | --- | --- |
| 1 | Four-region skeleton (rail + sidebar + center + right panel) | **Adopt** | Owner layout reference; already in `docs/visibility.md` §4; rail resolves "settings/brand found in sidebar" crowding and gives #9 a stable home. |
| 2 | T3 tabbed right panel with stable tab ids (`file:<path>`), `+` picker, per-tab `×`, width drag + narrow sheet | **Adopt** | Keeps file + diff + preview open without interrupting the live session; `file:<path>` avoids duplicate tabs; width clamp formula prevents zero-width center. |
| 3 | T3 "file links open in dialog by default" | **Adapt** | LOOM has no modal preview need; open in right panel (or reuse matching tab) so conversation continues; do not jump center. |
| 4 | T3 subagents as right-panel list of full threads | **Adapt** | LOOM subagents are one-shot, not addressable threads; use a center read-only view with breadcrumb (issue #11) and keep the right panel for files/diff/transcript. Keep a compact "Subagents (N)" list in the subagent view or session header dropdown, not a separate thread surface. |
| 5 | T3 "Turn changes / Uncommitted / Commits" git sources | **Adapt** | LOOM is non-git-centric: sources are **session cumulative** and **turn-scoped** (from archived `workspace.diff`/`workspace.patch` + `filesChanged`), plus a non-git manifest fallback. |
| 6 | T3 inline review comments / editable files | **Reject (v0)** | LOOM is a shell/archive, not an editor; editing contradicts PRD "not an IDE"; commenting requires a composer-context pipeline not in scope. |
| 7 | Orca file-row diff headers (verb badge, path, `+N −M`, hunk rows, line gutter) | **Adopt** | Directly reuses LOOM's existing `--diff-add-bg`/`--diff-del-bg` tokens from `ui-craft.md` §2.1/§5 and matches current inline diff card styling. |
| 8 | Orca multi-pane workspace / terminal / editor / browser | **Reject** | Out of PRD scope and huge cost; LOOM's differentiator is archive + diff review, not an IDE. |
| 9 | Linear/Jira drag-to-change-status | **Reject** | Statuses are derived from run state; drag would fake state. Only Close/Reopen is user-driven. |
| 10 | Board column counts + empty placeholders + header filter | **Adopt** | Visibility; aligns with `docs/visibility.md` §5; search/sort scope flagged in D4. |
| 11 | Context usage text-only (`≈ 42k tokens in context (estimate)`), cumulative `128.4k tokens` | **Adopt** | Per `docs/visibility.md` §7; never a percentage/denominator (window unknown). |
| 12 | Sidebar search as global full-text / command palette | **Reject (v0)** | Minimal implementation: filter projects/session titles in the existing tree; full-text search is a later slice. |
| 13 | Slice 1 Running pinned above tree | **Adopt** | Already in flight; board Active and Running share predicate/data. |
| 14 | Rail reserved slots for Bots / Rooms | **Adopt (hidden)** | Zero cost now; #9 spec (`docs/bot-group-chat.md` on `docs/issue-9-bot-group-chat-spec`) places Bots in the rail; reserve without rendering. |

---

## 3. Proposed IA & four-region skeleton

### 3.1 Skeleton (own wireframes)

See `docs/design/assets/four-region-wireframe.svg` (1440px reference), `board-wireframe.svg`, `right-panel-tabs.svg`, `subagent-view-wireframe.svg`, `responsive-breakpoints.svg`. ASCII summary:

```
┌────┬──────────────────┬─────────────────────────────────────┬──────────────────┐
│ ▣  │  Search          │  Top bar 56: breadcrumb / view bar  │  Files │ Diff    │
│ 48 │  Running (2)     │                                     │  Preview │ Tr. │
│    │  ▾ loom          │  Session view  ⇄  Board view        │  (+ tab picker)  │
│    │    Session A ●   │  (Subagent read-only = in-session   │                  │
│    │    Session B     │   state with Main › subagent crumb) │  diff / file /   │
│ ⚙  │  ▸ site          │  composer stays at bottom           │  markdown /      │
│    │  Settings        │                                     │  transcript      │
└────┴──────────────────┴─────────────────────────────────────┴──────────────────┘
 48px      272px (240–280, collapse→56)     flexible (col ≤ 760)      360–480 (closed by default)
```

### 3.2 Region 1 — leftmost icon rail (~48px)

- **Width 48** (fixed v0; 56 was in `visibility.md` §4 — tradeoff D-rail in §9.2; either is acceptable, 48 gives the sidebar more room at 1280. Recommend **48** with 20px icons; if product insists on 56 it is a one-token change).
- **Contents (top → bottom)**:
  1. **Brand mark** 24×24 radius 6 (`--accent` + two white bars; existing `.brand-mark` styling), tooltip `LOOM`, clickable → returns to last Workspace view (session/project).
  2. **Sessions** (Workspace) icon — default destination; active state = `--bg-selected` rounded fill + 2px left `--accent` tick (matches sidebar selected motif from `ui-craft.md` §②).
  3. **Board** icon — switches center main area to Board view.
  4. **Running count** entry — small pill/icon showing count of Active sessions (`#rail-running-count`), hidden at 0; clicking scrolls sidebar Running section into view / opens Board filtered to Active? (recommend: opens Board filtered to Active? No — recommend jump to sidebar Running section top, matching slice 1 "single place" semantics; count equals Running/Active).
  5. **Reserved slots (hidden)**: Bots, Rooms — render `hidden` placeholders (`#rail-bots`, `#rail-rooms`) with `data-reserved="issue-9"`; no visible UI until #9 is approved.
  6. **Spacer**.
  7. **Settings** gear at bottom — opens existing `#settings-dialog`; existing sidebar gear moves here (or stays as duplicate? Recommend move only; `ui-craft.md` §② gear replaced by rail gear, settings still reachable via session `⋯ → Settings`).
- **Accessibility**: `<nav aria-label="Primary">` with `aria-current="page"`; each item 32×32 hit area, tooltip 400ms; keyboard `Ctrl/⌘+1` Sessions, `Ctrl/⌘+2` Board, `Ctrl/⌘+,` Settings (optional; existing shortcuts unchanged).
- **Relationship to board**: Switching Sessions ↔ Board changes **only the center main area**; sidebar (Running + tree) stays.

### 3.3 Region 2 — left sidebar (272px, resizable 240–280, collapsible to 56)

- Keeps existing `.sidebar` element; add `#sidebar-search` (32px input, radius 8, `--bg-surface`, 1px `--border`, search icon, placeholder `Search projects & sessions`, `/` to focus, Esc clears) above Running. **Minimal filter**: client-side, case-insensitive substring over project names and session titles (already loaded in `state.sessionsByProject`); no backend, no FTS, no transcript search. While a filter is active: matching projects auto-expand, non-matching rows hide, project names that match show all their sessions; clearing restores persisted expansion. Empty state: `No projects or sessions match.` + `Clear filter`. (This is **new** vs `visibility.md`, flagged D5.)
- **Running section** (slice 1, per `visibility.md` §3): pinned directly under search, above `Projects`; hidden when empty; height cap ~184px internal scroll; row click opens session; same predicate as board Active.
- **Project → session tree**: existing `#project-list` / `renderProjectTree()` unchanged (two-line 52px session cards, status dot priority, unviewed bold, virtualization > 50); closed sessions hidden by default (D6/visibility §2) — add a subtle footer toggle `Show closed (N)` only when > 0, expanding to list closed sessions greyed (optional; recommend include if cheap).
- **Search + tree keyboard**: `/` focuses search; `↑/↓` move rows in the current list, `←/→` collapse/expand project, `Enter` opens, `Shift+F10` opens row menu (existing `experience.md` rules preserved; search input traps its own arrow keys for text caret).
- **Bottom**: Settings row moves to rail; bottom of sidebar can host "Add project" as today (brand row in sidebar is **removed**; Add project button moves to the `Projects` heading right side: `+` icon-button with tooltip `Add project` + text on hover; keep `#add-project-toggle` id to avoid breaking handlers, restyle into heading row).
- **Collapse**: a 28px button at sidebar/rail boundary collapses to 56px icon strip (project avatars/chevrons only); state persisted. (visibility says resizable/collapsible; v0 recommend collapse-to-56 rather than drag-resize to cut cost, D15.)

### 3.4 Region 3 — center main area & view states

**View state machine** (client only, single active `state.view`):

| State | Entry | Center content | Right panel | Composer |
| --- | --- | --- | --- | --- |
| `project` (existing `#view-project`) | Select project | Project overview / session list | hidden | — |
| `new-session` (existing `#view-new-session`) | New session | Bottom-anchored composer | hidden | presenter |
| `session:main` (existing `#view-session`) | Click session / Running row / board card | Top bar + timeline + queue tray + composer | available | visible |
| `session:subagent` | From Main process step "Open in view" or breadcrumb dropdown | Top bar (breadcrumb `Session › Main › <subagent>`) + subagent header + read-only process/result; **no composer/queue tray** | available (scoped to session) | hidden |
| `board` (new `#view-board`) | Rail Board icon | Board columns filling the center | **hidden** (board is full-width; card `View diff` opens session with panel on Diff) | — |
| `run` legacy (`#view-run`) | Legacy redirect | unchanged | hidden | — |

Transitions: `setView(name)` is extended to a small `setMainView({ kind, sessionId, subagentKey })`; hash routing: `#session/<id>`, `#session/<id>/subagent/<toolUseId>` (optional but cheap; keeps reload/back working), `#board`; `state.view` remains for existing code paths. Switching `Sessions`/`Board` does not clear `state.currentSession` so returning to Sessions restores the last session (existing `loom.selectedSession`). Switching to another session resets `session:subagent` → `session:main` (not persisted across reload; D-sub).

**Top bar / breadcrumb (56px)**:
- Session Main: `Project / Session title` (existing `#session-project-name`, `#session-crumb-title`), right side: `Export patch` (existing `#session-export-btn`), **panel toggle** (`#session-panel-toggle`, 28×28 icon button, `aria-expanded`, `Ctrl/⌘+Shift+B` or `Ctrl/⌘+\\`? Recommend `Ctrl/⌘+Shift+B`? Conflicts? — choose `Ctrl/⌘+B` unused; verify: existing shortcuts are N, ., Shift+E; `Ctrl/⌘+B` is free), `⋯` menu (existing `#session-more`; add `Preview transcript`, `Export transcript…`, `Close session`). Title remains editable inline as today.
- Session Subagent: `Project / Session title › Main › <subagent label>` where `Main` and `<subagent label>` are breadcrumb buttons; `<subagent label>` opens the switch dropdown (Main + all subagents of this session's loaded turns). Breadcrumb replaces the title edit affordance in this state. `Export patch` remains (session-level); panel toggle remains.
- Board: title `Board`, project filter dropdown (`All projects ▾`), search input (D4), sort dropdown, right side `N active` live text.
- Note: `.session-topbar` currently sits **inside** `#view-session`; with the right panel inline the top bar spans only the center column (acceptable) or spans center+panel (preferred for drag/layout simplicity: top bar stays inside center; panel has its own 56px tab strip aligned to same height so the seam matches — see `four-region-wireframe.svg`).

**Center column with right panel open**: `.main` becomes a flex row: `.main-center` (flex 1, min-width 0, own scroll) + `aside#right-panel` (flex none, width variable). Inside center, `.session-col` keeps `max-width: var(--col-outer)` and centers; at 1280 with panel 400, the center is ~560 wide (sidebar 272 + rail 48), so the timeline column is full width minus 24px padding; composer stays bottom-sticky inside `.main-center`. **SSE and composer are untouched** — theming/state code keys off existing ids. The current `.main { overflow-y:auto }` scroll container moves to `.main-center`; `.main` becomes `overflow:hidden; display:flex`.

### 3.5 Region 4 — right tool panel

Detailed in §5. Summary: `aside#right-panel` width 360–480 (default 400), collapsible/closeable, tab strip 44–56px matching top bar (tabs `Files`, `Diff`, `Preview`, `Transcript`, `+` picker; per-tab `×`; panel close `×` at far right). Closed by default on first run; open/closed, width and per-session tab set persisted. It belongs to Session view only; hidden on Board, project overview, new-session. Center and panel scroll independently; opening/switching it never remounts `#session-turns` or reconnects SSE.

### 3.6 Responsive behaviour (see `responsive-breakpoints.svg`)

| Width | Rail | Sidebar | Center | Right panel |
| --- | --- | --- | --- | --- |
| ≥ 1440 | 48 | 272 | flex, col ≤ 760, centered; ~720 with panel 400 | inline 360–480 (default 400), drag-resize |
| 1280 (baseline) | 48 | 272 | flex ≥ 360; col fills minus 24×2 padding | inline 360–480; center min 360 enforced by clamp (`min(70% viewport, container − 360)`) |
| 960–1279 | 48 | 272 (collapsible 56) | flex | inline, default 360 if space tight |
| < 960 | 48 | collapses to 56 icon strip by default; toggle reopens overlay | flex | **overlay drawer** over center (scrim `rgba(0,0,0,.55)`, slides from right, width `min(420px, 92vw)`), Esc/scrim click closes; board columns scroll horizontally as a strip |
| < 760 (existing) | 48 stays | top strip (existing `@media 760` behaviour: sidebar becomes horizontal strip max 34vh; rail stays left) | flex | drawer full-height `min(92vw, 100%)`; board columns horizontal scroll |
| < 640 | 48 | top strip | composer full width (760 max) | drawer; sidebar overlay toggle |

Rules: breakpoints driven by CSS (`@media`) plus a single `matchMedia('(max-width: 959px)')` listener for panel `mode` (`inline` vs `drawer`), mirroring T3's `sheet` boolean. No horizontal page scroll at 640. Touch targets ≥ 32px.

### 3.7 Keyboard navigation & focus

- Rail: `Tab` order rail → sidebar search → Running rows → project tree → main → panel. Roving tabindex is **not** added; independent tab stops per region.
- `/` focuses sidebar search (ignored while typing in composer/textarea; same guard as existing IME rules); `Esc` clears search and returns focus to previous element.
- Board: `Tab` moves through filter controls, then cards in column order; `Enter`/`Space` opens the focused card; `←/→` move between columns when a card is focused; `Shift+F10` opens card menu. No custom drag.
- Breadcrumb: `Enter/Space` opens subagent switch; `Esc` closes dropdown and returns focus to the trigger; `Alt+←`? Recommend `Backspace` not hijacked; use `Ctrl/⌘+Shift+B`? Keep a single shortcut: **`Ctrl/⌘+B` toggles the right panel**; `Ctrl/⌘+Shift+O` (Open panel) optional. Avoid conflicting with browser/desktop defaults except in Tauri where fine; document in tooltips.
- Right panel: `Ctrl/⌘+B` toggles; when open and focus is inside, `Esc` closes drawer (inline panel stays open; `Esc` only closes its active menu/popover); tab strip uses roving tabindex (`←/→` switch tabs, `Home/End` first/last, `Delete` closes tab? use `Backspace`? recommend explicit `×` only plus `←/→` roving to avoid accidental closes).
- Subagent view: breadcrumb `Main` is a button; `Alt+Left`? Defer; keyboard path = breadcrumb dropdown (Tab + Enter).
- Focus visible ring = existing `--focus-ring` (2px dark base + 2px amber ring). After opening a file from the timeline, focus moves to the panel tab strip / viewer heading (`tabindex="-1"`), not into the page; closing the panel returns focus to the trigger.

### 3.8 Persistence (localStorage / server)

Existing keys preserved: `loom.expandedProjects`, `loom.selectedProject`, `loom.selectedSession`, `loom.themeMode`, `loom.theme` (+ legacy migration from `baton.*`), `sessionStorage loom.expandedTurns:<sessionId>`, server `<dataDir>/settings.json` for theme/defaults.

New keys (namespaced `loom.`):

| Key | Shape | Scope |
| --- | --- | --- |
| `loom.ui.view` | `"sessions" \| "board"` | global (last main destination) |
| `loom.ui.sidebarCollapsed` | `"0" \| "1"` | global |
| `loom.ui.sidebarWidth` | px (240–280) | global (optional if resizable) |
| `loom.ui.rightPanel` | `{ open: boolean, width: number, mode: "inline"\|"drawer" }` | global last state |
| `loom.ui.rightPanel.tabs` | `{ [sessionId]: { tabs: [{id, kind, path?}], activeId } }` | per session; last session wins fallback; prune unknown; cap 12 tabs |
| `loom.ui.board` | `{ projectFilter: string\|"all", sort: "activity", query: string }` | global |
| `loom.ui.sessionView` | not persisted | subagent view resets on reload (avoid stale toolUseId) |
| `loom.ui.transcript` | `{ redact: boolean, native: boolean }` | global (export dialog defaults: redact true, native false) |

All reads wrapped in try/catch (existing pattern); invalid values fall back to defaults. Version field optional (`v:1`) inside objects for future migration. Per `visibility.md` §8: open state, tab set and active tab remembered per session (`last session wins`).

### 3.9 Minimal incremental DOM/CSS migration (no rewrite)

The SPA is 6.5k lines of vanilla JS; slices should extend it rather than rewrite. Concretely:

1. **Wrap shell**: `index.html` `<div class="shell">` gets `<nav class="rail" aria-label="Primary">…</nav>` inserted before `aside.sidebar` (move `.brand-mark` markup; move `#add-project-toggle` into the Projects heading). No existing id changes except deleted `.brand` block; handlers referencing `#settings-btn` keep working if the button keeps the id (move it into rail).
2. **Split main**: wrap existing view sections in `<div class="main-center" id="main-center">` inside `main#main`, add `<aside id="right-panel">` sibling. Move `overflow-y:auto` from `.main` to `.main-center`; `.main{display:flex;overflow:hidden}`. Existing `.session-dock` sticky logic keeps working because it sticks inside `.main-center`.
3. **Board view**: add `<section id="view-board" class="view" hidden>` next to other sections; `setView` recognizes `board` (and hides all sections via the existing loop), rail buttons call `setMainView`.
4. **Subagent view**: no new section required. Reuse `#view-session`; toggle a class/attribute on `#session-topbar`/`#session-turns`/`.session-dock` (`body[data-session-mode="subagent"]` or `.view-session.is-subagent`) and render the subagent timeline into `#session-turns` from the existing per-turn step model (`subagentByToolUseId`), hiding `.session-dock` via CSS. Breadcrumb elements are added to `#session-topbar-row` (hidden in main mode).
5. **Right panel**: new `#right-panel` markup with `role="tablist"` strip + `#right-panel-body`; JS module-level `panelState` + render functions; opened by `openRightPanel(tab)` called from timeline handlers. Existing inline diff card stays as the summary row and its `View diff` calls `openRightPanel({kind:'diff', scope:'turn', runId})`; the inline expander can remain behind a flag during transition (remove from default layout per `visibility.md` §8).
6. **CSS**: append new sections to `styles.css` (`/* rail */`, `/* right panel */`, `/* board */`, `/* subagent view */`), reusing tokens; adjust the three existing `@media` blocks. No build step, no framework.
7. **Tests**: existing `node --test "test/*.test.js"` covers server modules; new pure helpers (column derivation, path confinement, diff parsing, transcript serialization, redaction) should be extracted into testable modules under `src/` rather than embedded in `app.js` (which has no test harness today). `app.js` changes remain DOM wiring.

Observed migration cost (rough, slice-level): shell wrap + rail + search ≈ 0.5–1 day; board view + API ≈ 1.5–2 days (slice 3); right panel shell + tabs + state ≈ 1 day, plus viewers/endpoints ≈ 1.5–2 days (slice 4, including transcript tab from slice 2); subagent view ≈ 1–1.5 days (slice 5). Detailed in §10.

---

## 4. Board design (Jira-style)

Aligned with `docs/visibility.md` §2/§5; this section adds the exact boundary table, card field precedence, data/API shape and acceptance detail the implementation needs.

### 4.1 Columns, predicate and derivation (single source of truth)

**Column order (left → right): `Active` · `Idle` · `Done` · `Closed`** — `visibility.md` §11 owner decision #1 (task brief wording "Idle/Active/Done/Closed" is noted in D1; recommend keeping Active first). Columns are **derived**, never set by hand; cards are not draggable.

```
derive(session, activeRun, lastReplaySummary) -> { column, badge, activeRunId, currentActivity, elapsedMs, tokens }
```

Shared helper (server-side, also used to build sidebar dots/Running) so Running, sidebar and board never disagree:

| Column | Predicate | Badge | Precedence |
| --- | --- | --- | --- |
| **Active** | `activeRun` exists (`server runs` hub unfinished OR `sessions.runs` last run active in `activeProjects`), including the "stopping" window until process exits | `Running` (accent spinner) + live `0:42` + one-line current activity | n/a |
| **Idle** | no active run AND (`runs.length === 0` OR agent explicitly surfaced a question/confirmation) | `Not started` (neutral) / `Waiting for you` (accent) | Never infer `Waiting for you`; only when agent surfaces it. In v0 adapters there is no structured question event → `Waiting for you` is effectively dormant until #9/approval work; render only if a future signal exists. |
| **Done** | at least one run ended, no active run, `closedAt` null/absent | `Completed` (success) / `Failed` (danger) / `Stopped` (grey) / `Incomplete` (danger outline) | user pressed Stop → `Stopped`; else agent/runner error → `Failed`; else normal end (`run.finished`) → `Completed`; else no terminal event / `status === 'incomplete'` → `Incomplete`. `budget_exceeded` (legacy) → `Stopped`. |
| **Closed** | `closedAt` is a non-empty ISO string | `Closed` (grey) | Only an explicit user action (`Close` / `Stop and close`) sets `closedAt`; no auto-close. Reopen clears `closedAt`. |

**Boundary cases (all must be covered by tests):**

| Case | Input state | Column | Badge |
| --- | --- | --- | --- |
| New session created, turn 1 queued/running | session with run `queued`/`running`, hub active | Active | Running (`0:00`) |
| Turn running + queued appended messages in browser tray | session running; queue is client state | Active | Running (`· N queued` in sidebar/running; board card may omit queue count) |
| Turn finishes, queued message auto-sends immediately | run A terminal + run B starts in same tick | **stays Active** (no Done flicker; derive on `activeRun` presence from server summary, not on a transient terminal event) | Running |
| Turn ends `succeeded` | `run.finished` | Done | Completed |
| Turn ends `failed` | `run.failed` | Done | Failed |
| User clicks Stop | `run.cancelled` | Done | Stopped |
| Stream/process ends without terminal event | replay `status: 'incomplete'` | Done | Incomplete |
| Legacy `budget_exceeded` | legacy replay | Done | Stopped |
| Session never ran (created, no run started — e.g. creation failed) | `runs.length === 0` | Idle | Not started |
| Failed/cancelled/stopped/incomplete + not closed | any Done outcome | **stays Done** (never moved elsewhere; never hidden) | respective badge |
| Explicit Close on Done/Idle | `closedAt` set | Closed | Closed |
| Close while Active | user chooses `Stop and close` (confirm dialog copy per visibility §5) → Stop current run, keep partial output/changes, set `closedAt` | Closed | Closed (Reopen → Done · Stopped) |
| Reopen a Closed session that had finished turns | `closedAt` cleared | Done | Same sub-badge as before close |
| Reopen a never-started Closed session | `closedAt` cleared, `runs.length === 0` | Idle | Not started |
| Reopen a session whose last run ended `incomplete` | cleared | Done | Incomplete |
| Session record missing run log | `lastRunId && !summary` (`lastStatus === 'missing'`) | Done | Incomplete (copy in Details: record missing) |
| Closed session hidden in sidebar | `closedAt` set | not in tree by default; visible in board Closed column + optional "Show closed" toggle | — |
| Run in `activeProjects` but session belongs to deleted/missing project | orphan | derive from session summary; project filter shows `Unassigned` bucket only if project missing | as above |

Explicitly **not** columns: Queued (no backend queue across sessions; per-session queue is browser-local), Archived vs Closed (single explicit flag `closedAt`), Failed/Cancelled separate columns (stay in Done with badge).

### 4.2 Card fields & hierarchy

Fixed fields per `visibility.md` §5 plus context usage:

| Row | Field | Source | Notes |
| --- | --- | --- | --- |
| 1 | Session title (13/20 500, single-line truncate, tooltip full title) + status badge | `session.title`, derived badge | Badge uses existing pill styling (radius 4, 11/16 500, semantic token set); Active badge includes spinner; Done Failed/Incomplete/Closed as visibility §2. |
| 2 | `project · agent · model` | project name lookup, `session.agent` display name (`agentName()`), model display (`modelDisplayName()`; `default` when null) | e.g. `loom · Claude Code · Opus 5.5`; truncate middle; tooltip full. |
| 3 | `relative(lastActivity) · elapsed · cumulative tokens` | `updatedAt`/last run `endedAt`; elapsed = sum of finished turn `durationMs` (+ live elapsed while Active); tokens = sum over finished turns of reported usage | `2m ago · 1m 12s · 128.4k tokens`; missing → `—` (never `0`); partial → tooltip `2 of 5 turns did not report usage.`; cumulative format `<1,000` exact, `x.xk`, `x.xxM`. |
| 4 (Active only) | Current activity one-liner | Live SSE `agent.activity` summary of the active run: `Running tests`, `Reading src/app.ts`, `Thinking`, `Running npm test` | Derived from latest activity step in the run's in-memory summary/SSE hub; fallback `Working…`; single line ellipsis. |
| 5 (Active only, or Details) | Context usage | Cumulative (row 3) + **estimate** = last reported request's input tokens (`input_tokens + cache_read_input_tokens + cache_creation_input_tokens` for Claude; `input_tokens` incl. `cached_input_tokens` for Codex — normalize in one helper `estimateContextTokens(usage)`) rendered `≈ 42k tokens in context (estimate)` | **Always** with `≈` and `(estimate)`; no percentage/denominator/progress bar. On the card: show only on Active cards (as small meta line) or in card `⋯ → Details`? Recommend: compact line on Active cards only when the agent reported usage; always in `⋯ → Details` popover and transcript. Never when unreported (`—` / omit). |
| menu | `⋯` button (hover/focus) | Card actions | `Open`, `Preview transcript`, `Export patch`, `Stop` (Active), `Close` / `Stop and close` (Active), `Reopen` (Closed), `View diff` (opens session + right panel Diff) |

Elapsed definition: sum of `durationMs` of finished turns (replay `endedAt − startedAt`, else `queuedAt` fallback as `replay.js` computes `finalizeDuration`). While Active, append live `0:42` using the current run `startedAt`. No fabricated durations for runs without timestamps (show `—`).

Tokens definition: sum per finished turn of usage fields reported (Claude SDK usage fields as-is: `input_tokens + output_tokens + cache_read_input_tokens + cache_creation_input_tokens`; Codex normalized `total_tokens`, which equals input+output; see `codex.js` `normalizeUsage`). If some turns have no usage → sum reported + tooltip; if none → `—` + tooltip `The agent did not report token usage.` No cost/billing.

Sort within column: last activity (`updatedAt` of last run / session) newest first; Active sorted by `startedAt` newest first (or unchanged order — recommend newest first for stability).

### 4.3 Interactions

- **Open**: click card (or `Open`) → same session page as sidebar; expand project in sidebar, highlight session; preserve Board as previous destination so back rail returns.
- **Filter**: header `All projects ▾`; choosing a project filters; sidebar project click syncs filter unless the user manually picked (per visibility §5: "manual choice in the dropdown wins until the sidebar selection changes"); persist `loom.ui.board`.
- **Search (task brief; D4)**: minimal client-side filter over title + project name + agent; `visibility.md` v0 lists search as out of scope for the board, so this is flagged as a decision. Recommend implement the same minimal input on the board header (shared code with sidebar search) only if owner accepts scope bump; otherwise board relies on project filter + scroll.
- **Sort**: default last activity; optional `Title A–Z` / `Status` not needed in v0 (D4). Keep dropdown hidden if only one option; if implemented, options `Last activity` (default) / `Title`.
- **Column counts**: header shows count (`Active 2`), live.
- **Empty states**: column placeholders per visibility §5 (`Nothing running.` / `No sessions waiting.` / `No finished sessions yet.` / `No closed sessions.`); whole-board empty `No sessions yet. Start one from a project.` with a secondary `New session` action? The only primary button per screen rule: Board is a management view, so no primary button — the empty copy can reference the sidebar/project action (visibility says no primary action on board; keep no CTA or a ghost `Go to projects`).
- **No drag** between columns; no multi-select; no inline rename (rename remains on session page).
- **Closed actions**: card menu `Close` (non-active) / `Stop and close` (Active) with confirm copy straight from visibility §5; `Reopen` on Closed cards; `Preview transcript` and `Export patch` work for Closed sessions too.
- **Board ↔ right panel**: Board renders full-width without the right panel; card `View diff` / `Preview transcript` open the session in Session view with the right panel on Diff / Transcript tab.
- **Running section consistency**: a session in Active is exactly a row in sidebar Running (same predicate); sidebar Running still renders while on Board.

### 4.4 Data requirements

**Session store (`src/sessions.js` / `sessions.json`) — additive only:**
- New optional field `closedAt: string | null` on session entries (ISO timestamp when closed, `null`/absent otherwise). `validateSession` accepts `closedAt === undefined || closedAt === null || typeof === 'string'` (reject other types as corrupt); normalize missing → `null`; `cloneSession`/`updateSession`/`createSession` carry it. Version stays `1` (optional additive field; old readers ignore it; `test/sessions*.test.js` updated accordingly). No `archived` duplicate (D6).
- Mutations via new/extended endpoints (below) or existing `PATCH /api/sessions/:id { closed: true/false, stop?: boolean }`. Better explicit routes (clearer errors, no overload of title/model patch):
  - `POST /api/sessions/:id/close` body `{ stop?: boolean }` → `200 { session }`; if session is running and `stop !== true` → `409 { code: "SESSION_RUNNING", activeRunId }`; if `stop === true` → cancels active run (same path as `/api/runs/:id/cancel`, 202 semantics then close; response includes `{ closing: true }` until process exit? Simpler: cancel synchronously marks cancelling and sets `closedAt`; UI badge Closed immediately; run ends as Stopped). If already closed → idempotent `200`.
  - `POST /api/sessions/:id/reopen` → clears `closedAt`, `200 { session }`; idempotent.
  - `PATCH /api/sessions/:id` keeps `{ title?, model? }` unchanged (no closed field) to avoid mixed validation.
- `sessionSummaryView` adds `closedAt`, and a derived `column`/`badge` (or computed in board endpoint only; see below). Recommend a shared pure module `src/session-state.js` exporting `deriveSessionState({ session, summary, running }) → { column, badge, badgeTone, activeRunId, elapsedMs, tokens:{cumulative, reportedTurns, totalTurns}, contextEstimate }` used by server (session summary/board) and tested directly with `node --test`.

**Board summary API** — `GET /api/board?projectId=<id|all>`:
```jsonc
{
  "generatedAt": "2026-12-31T12:00:00.000Z",
  "columns": ["active", "idle", "done", "closed"],
  "sessions": [{
    "id": "ses_...", "projectId": "prj_...", "projectName": "loom",
    "title": "Fix slugify edge cases",
    "agent": "claude-code", "model": "claude-opus-5-5",
    "column": "active", "badge": "running",        // running|not-started|waiting|completed|failed|stopped|incomplete|closed
    "running": true, "activeRunId": "run_...",
    "createdAt": "...", "updatedAt": "...", "lastActivityAt": "...",
    "elapsedMs": 72000, "liveElapsedMs": 42000,
    "tokens": { "cumulative": 128400, "reportedTurns": 3, "totalTurns": 4, "contextEstimate": 42000 },
    "currentActivity": "Running tests",
    "closedAt": null
  }],
  "counts": { "active": 1, "idle": 1, "done": 3, "closed": 1 }
}
```
- Server computes `column`/`badge` using `deriveSessionState` so the client never re-derives differently; client only sorts/filters/renders.
- Performance: this endpoint reads `sessions.json` once + reuses in-memory `runs` hubs and cached `summarizeRun` (memoize by `runId` + mtime/size of `events.jsonl`/`meta.json`; `summarizeRun` already exists in `server.js`). Target: ≤ 100 sessions per board in ≤ 50 ms; cap `sessions` response at e.g. 500 and paginate `?limit&cursor` if exceeded (v0: return all up to 500; note limit).
- N+1 avoidance: do not read every event log on every poll if summary cache is warm; invalidate cache when a run ends or events append.

### 4.5 Realtime & performance

- **No global SSE today** [V]. Options (D14):
  - **A (recommended v0)**: while Board or sidebar is visible, poll `GET /api/board` (or `/api/sessions/summaries`) every 2 s (pause when `document.hidden`); additionally, the active session page keeps its existing per-run SSE for full timeline live updates. Running section/board badge updates within ≤ 2 s + one poll after turn end; cheap (one local HTTP request, JSON ~ small).
  - **B**: add global `GET /api/events` SSE (`event: board`, `event: run`) pushed by server hub on state transitions + throttled activity summaries (≤ 1/s). More code (new hub, client reconnect logic, tests); better latency for Running "current activity".
  - **C**: reuse per-run SSE only for the open session and poll 5 s for the rest. Simpler than B but slower for visibility.
  - Recommendation: **A** for slices 1/3, revisit B if QA measures > 2 s lag. Board live elapsed ticks client-side every 1 s from `startedAt` (no server polling needed for the clock).
- Active card current-activity: with option A, the board response includes the latest activity summary from the in-memory run summary; refresh every 2 s is enough for a one-liner. With B it updates via events.
- Performance guards: cap `currentActivity` length (e.g. 120 chars), truncate titles in DOM with CSS (tooltip has full), avoid re-rendering whole board on unchanged JSON (compare `generatedAt`/hash or diff by session `updatedAt` + active elapsed fields), virtualize Done/Closed columns above 50 cards; limit columns' DOM to visible cards + "Show more" if > 100 per column (v0 cap 200 sessions/board). Closed sessions > e.g. 100 → "Show older closed" page.

### 4.6 Acceptance checklist (QA, extends `visibility.md` §9)

- [ ] Board reachable from rail Board icon; rail Sessions returns to session/project; sidebar Running + tree remain visible on Board; Board shows no right panel.
- [ ] Column order `Active · Idle · Done · Closed` left→right with counts; below 960px columns scroll horizontally as a strip.
- [ ] New session never run → Idle · Not started; first turn running → Active · Running with live elapsed + one-line activity; queued-message auto-next-turn keeps card in Active without Done flicker.
- [ ] Completed / Failed / Stopped / Incomplete land in Done with respective badge; `budget_exceeded` legacy → Stopped; missing run record → Done · Incomplete; failed/cancelled never hidden or moved to Closed automatically.
- [ ] Close on non-active sets Closed (confirm copy), hides from sidebar tree by default, stays in Closed column; Reopen returns to Done with same sub-badge (or Idle · Not started if never ran).
- [ ] Close while Active: `Stop and close` confirm stops within ≤ 3 s, keeps partial output/changes, moves to Closed; Reopen → Done · Stopped with partial content visible.
- [ ] Cards are not draggable; menu actions per state (Open / Preview transcript / Export patch / Stop / Close / Stop and close / Reopen / View diff) work; board card `View diff` opens session with right panel Diff tab.
- [ ] Card fields: title + badge, project · agent · model, relative time · elapsed · cumulative tokens (`—` when unreported, never `0`); Active cards show current activity and `≈ Nk tokens in context (estimate)` only when usage reported; no percentage/denominator/progress bar anywhere.
- [ ] Project filter syncs with sidebar selection (manual dropdown pick wins until sidebar selection changes) and persists; board empty states match copy deck.
- [ ] Session store with `closedAt` backward compatible: old `sessions.json` without field loads; corrupt `closedAt` type rejected; `close`/`reopen` idempotent; `session` running close without `stop` → 409 `SESSION_RUNNING`; full test suite green.
- [ ] Board live updates within 2 s (poll) for state transitions and activity; `document.hidden` pauses polling; 100-session board response ≤ 50 ms on dev machine.

---

## 5. Right tool panel (T3-style)

Aligned with `docs/visibility.md` §4/§8. The task brief names tabs "Changes / Files / Preview or file tree + viewer"; product's visibility spec names **Files · Diff · Preview · Transcript** in one tabbed panel. This design follows the visibility spec (the Diff tab owns "Changes in this session" and turn-scoped changes; the Transcript tab is the slice-2 preview), flagged in D2.

### 5.1 Structure & tabs

- `aside#right-panel` on the right of `.main-center` inside Session view. Fixed 56px header aligned with `#session-topbar`: tab strip (`role="tablist"`) + `+` tab picker + panel close `×`.
- **Tab kinds** (stable ids like T3 `rightPanelStore.ts`):
  - `files` — single instance: file tree + viewer (two sub-columns inside the panel; on narrow panel < 380 show tree as collapsible top section or overlay).
  - `diff` — single instance: "Changes in this session" with optional `scope: { turnRunId }` when opened from a turn card; header shows `vs session start` or `Turn N`.
  - `preview:<relativePath>` — one per Markdown file open; tab title = file name; rendered/source toggle.
  - `transcript` — single instance: slice-2 preview + export buttons.
  - `+` picker lists `Files`, `Diff`, `Preview…`, `Transcript` (Preview… opens the files tree filtered to Markdown? Simpler: opens Files tab with markdown hint, or opens the currently selected `.md`; recommend `Preview…` disabled with hint `Open a Markdown file from Files or a link.` unless there is a recent `.md`; simplest v0: picker lists Files/Diff/Transcript only and Preview is opened from Files/links; D2 note).
- Behaviour: multiple tabs open simultaneously (e.g. `file` via Files viewer, `diff`, `preview:README.md`); switching tabs **never** interrupts the center SSE/composer/tray; re-opening a path focuses existing tab (T3 pattern `file:<path>`); per-tab `×`; cap 12 tabs; drag-reorder optional (defer; T3 uses `dnd-kit`, not needed for LOOM v0).
- Width: 360–480 (default 400); drag handle on left edge (6px hit area, `aria-label="Resize panel"`, keyboard `←/→` adjusts by 16px when handle focused? optional). Clamp per T3 formula: `min(70% viewport, containerWidth − 360)`, min 360. Persist `loom.ui.rightPanel`.
- Open/closed default: **closed** on first run; opened from session `⋯`/panel button/timeline affordance; state remembered. `Ctrl/⌘+B` toggles. On Board / project overview / new session: not rendered.
- Narrow (< 960px): overlay drawer (`mode: "drawer"`), scrim, Esc/scrim closes; panel state still remembered.
- Empty states: Files → `No files to show.` (project dir unreadable → honest error block); Diff → `No changes yet in this session.`; Preview → `Preview is available for Markdown files.`; Transcript → loading/error state.

### 5.2 Open sources (affordances)

| Source in UI | Opens |
| --- | --- |
| Timeline `Changes in this turn · N files` card → `View diff` / file row click | `diff` tab, `scope: { turnRunId }` (file list scoped to that turn; `Show session changes` link switches scope) |
| Timeline process `View process` tool call rows with file path (Read/Edit/Write/Bash path-like chips) | `preview:<path>` if `.md` else Files viewer at that path (reuse existing clickable path chips; add `Open in panel` title/action) |
| Inline Markdown links to local files in agent output (`markdown.js` / existing `setMarkdown`) | Files viewer at resolved project-relative path; external links unchanged; path outside project → inline notice in panel `This file is outside the project directory.` |
| Session top bar `Export patch` | Opens `diff` tab and triggers existing patch export (single export location per visibility §8; keep `#session-export-btn` as the trigger, no duplicate button in panel header, panel header has `Copy patch` + `Export patch`) |
| Session `⋯ → Preview transcript` / `Export transcript…` | `transcript` tab (opened) / export dialog |
| Board card `View diff` | Session view + `diff` tab |
| A `Files` icon in the top bar? | The panel toggle already opens the last tab; `+` picker opens `Files` |
| Subagent view | Panel remains available; file paths in subagent steps open the same panel |

When opening from a timeline affordance while the panel is closed: open panel, add/reuse matching tab, focus tab strip. No scroll jump in center; no closing of other tabs.

### 5.3 Files tab — read-only file content viewer

- **Left sub-column** (width ~140–180 or 45% of panel): project file tree from the project root; lazy per-directory listing; default skip `.git`, `node_modules`, `dist`, `build`, `.next`, `target` (configurable skip list) and mark `.gitignore`-matched entries dimmed (best-effort; v0 may simply hide the default skip list and show changed files with a status dot from session diff summary). Changed files show status dot (M/A/D) and sort to top? Keep tree order with dot; a small toggle `Changed only` is optional.
- **Right / main area**: selected file content:
  - Header: relative path (mono, middle-truncate, copy path button), line count, size, `Wrap lines` toggle (persist per global `loom.ui.fileWrap`), `Copy path`.
  - Viewer: mono 13/21, line-number gutter 36px right-aligned `--text-muted`, horizontal scroll; no syntax highlighting in v0 (plain text; §5.7 effort; T3 uses `@pierre/diffs` highlighter, LOOM zero-dependency → defer highlighting as a risk/effort item). Line numbers are display-only.
  - **Read-only in v0** — no edit, no save, no open-in-editor (desktop integration deferred).
  - Binary detection (NUL byte in first 8 KB or invalid UTF-8) → notice `Binary file — preview not available.` + size; images (`png/jpg/jpeg/gif/webp/svg`) optional: show read-only `<img>` only if served via a dedicated safe endpoint or data URL; recommend defer image rendering to a later polish slice (v0 notice `Image file — preview not available in v0.` or thin image support if trivial; D-panel). SVG must never be rendered as active DOM with scripts (serve as text or `<img>` sandboxed; recommend no SVG rendering v0).
  - Large file: `File too large to preview.` when size > **1 MiB** (limit `MAX_PREVIEW_BYTES = 1_048_576`); read head 256 KiB for text and show `Showing first 256 KiB of <size>.`? Simpler v0: > 1 MiB → notice only; no partial read. (Decide constant in `src/files.js`, testable.)
  - Encoding: UTF-8 only; invalid UTF-8 → `This file isn’t UTF-8 text — preview not available.`; strip BOM; normalize CRLF for display (optionally indicate `CRLF`).
  - Empty file → `(empty file)`.
  - Selection/copy allowed; no AI actions.

### 5.4 Diff tab — "Changes in this session" / turn-scoped

- **Header**: `Changes in this session` (or `Changes in Turn N`) · `N files` · `+X −Y` (`--success-text`/`--danger-text`, tabular) · source note `vs session start`; actions `Copy patch` (ghost sm), `Export patch` (Secondary sm — the single export location; session top bar export opens this tab and performs export as it does today), `Collapse all` toggle, optional `Find` (defer v0; D2).
- **File list**: per-file row height 32: collapse chevron + status badge (`Modified` warn / `Added` success / `Deleted` danger / `Renamed` neutral, existing `CHANGE_LABELS` only has added/modified/deleted — add renamed if archive reports it; otherwise map to modified+note) + mono path + `+N −M` + copy path. Click header expands/collapses.
- **Expanded file**: unified diff rendered from the archived patch/diff:
  - Hunk header row (`--diff-hunk-bg`, 24px, mono 12/18 `--text-muted`): `@@ -a,b +c,d @@ <section>` (strip `diff --git`, `index`, `---`, `+++` per `ui-craft.md` §⑤; `Show raw patch` link toggles raw text).
  - Line rows: min-height 20, mono 13/21, old/new line-number gutter (36px) + sign gutter 16 (`+`/`−`), full-row `--diff-add-bg` / `--diff-del-bg`, `--diff-add-text`/`--diff-del-text`; context rows plain.
  - Collapse: per-file collapse; large files > 2000 lines or > 200 hunks render first 500 lines with `Show more`; global collapse all. Full-session cap 500 files / 10k lines rendered; beyond that file list renders with `Expand all (large)` confirmation or lazy per-file (only expanded file's lines in DOM).
  - **Non-git compatibility**: LOOM never requires git. Changes come from the archived `workspace.diff` / `workspace.patch` (produced by `src/workspace.js` snapshot diff) and `filesChanged` from replay; the parser must accept unified diffs produced without git headers (e.g. `--- a/path` / `+++ b/path` or `diff --git` variants) and a manifest-only summary when only file names/status are available (`filesChanged`), showing `Diff not available for this file; changed-files list only.` If the project is a git repo, the same archived patch is still the source (no live git calls in v0) — "vs session start", not "vs HEAD".
  - Refresh: on turn end, if the Diff tab is open, re-fetch (existing SSE `summary` event triggers a lightweight refresh); no live streaming diff while a turn is running (workspace diff is written at turn end) — while Active show `Changes appear when the turn ends.` (or show prior turns' cumulative up to last finished turn + note).
  - Outside-project changes: replay has `outsideChanges` (`workspace.outside_changed`); show a small warning block at top of Diff tab `Changes outside the project directory are listed as-is.` listing paths (no content read).
- **Relationship to timeline**: keep the compact `Changes in this turn` summary row; its `View diff` opens/reuses panel Diff tab scoped to the turn; remove the inline expanding diff body from the default timeline layout (per visibility §8) — keep `Copy patch` inside the panel header. A turn with zero changes renders no summary row (existing rule).

### 5.5 Preview tab — Markdown preview

- Renders the selected `.md` / `.markdown` file using existing `markdown.js` (`renderMarkdown` → escaped HTML; headings, lists, tables, inline code, fenced code blocks, links, blockquotes; code block copy/wrap handled by existing renderer callbacks in `app.js` — reuse `setMarkdown`-style rendering with link interception).
- Header: file name + path, `Rendered | Source` segmented toggle (source shows read-only mono text with line numbers), `Copy path`.
- Security: HTML escaped (renderer already escapes); no scripts; raw HTML not rendered; external images not auto-loaded (replace with link); relative images/links resolved against the file's directory **only if** path resolves inside project dir and is a safe image type; missing/outside → plain text placeholder. External links open via `window.open(..., noopener)`/desktop external open on click only.
- Frontmatter: strip/mask YAML frontmatter from rendered view (T3 `maskMarkdownFrontmatter`), show it in Source.
- Non-Markdown file → `Preview is available for Markdown files.` + button `Open in Files`.
- Markdown links to other local files: clicking a relative `.md` opens `preview:<resolved>` tab; other files open Files viewer at that path.
- Reuse `markdown.js` as-is; add a small helper `resolveProjectRelative(baseDir, href) → {path, insideProject}` in `src/`/client shared code (testable).

### 5.6 Panel state & layout memory

Persisted per §3.8: global `{open, width, mode}` + per-session `{tabs:[{id, kind, path?, scope?}], activeId}` with fallback to last session's tabs for new sessions (`last session wins` in visibility §8 — interpret as: default tabs/active for a session that has none = last used, without copying file paths that no longer apply? Simpler: per-session persisted; fresh session = closed single `files` or last tab kind without path). Cap tabs 12; skip persisting `scope` turn ids that no longer exist (validate on restore against loaded session turns).

### 5.7 Backend API draft, boundary validation & security

New read-only routes in `src/web/server.js` (keep handlers thin; extract pure logic into new modules `src/files.js`, `src/changes.js`, `src/paths.js` for `node --test`):

| Method & path | Purpose | Response (draft) |
| --- | --- | --- |
| `GET /api/projects/:id/files?path=<rel>&showHidden=0` | List one directory of the project's bound dir | `200 { path:"src", entries:[{ name:"app.js", type:"file"|"dir", size:1234, mtime:"ISO", changed:true|false }] }`; `400 INVALID_PATH` / `403 OUTSIDE_PROJECT` / `404 PROJECT_NOT_FOUND|PATH_NOT_FOUND` / `413 TOO_MANY_ENTRIES` |
| `GET /api/projects/:id/file?path=<rel>` | Read one UTF-8 text file | `200 { path, size, mtime, encoding:"utf-8", content, truncated:false, lineCount }`; binary `200 { path, size, binary:true }`; `413 FILE_TOO_LARGE { size, limit }`; `403 OUTSIDE_PROJECT` |
| `GET /api/projects/:id/changed-files?sessionId=<id>` | (optional) tree overlay of changed files | `200 { paths:[{path,status}] }` |
| `GET /api/sessions/:id/changes?scope=session|turn&runId=<id>` | Parsed diff summary + per-file hunks | `200 { scope, runId?, base:"session-start", files:[{ path, status:"added"|"modified"|"deleted"|"renamed", additions, deletions, binary?:true, hunks:[{ header, oldStart, oldLines, newStart, newLines, lines:[{type:"context"|"add"|"del", oldNo?, newNo?, text}] }] }], totals:{files, additions, deletions}, manifestOnly:boolean, outsideChanges:[{paths, gitChanged}] }`; `404 SESSION_NOT_FOUND|RUN_NOT_FOUND` |
| `GET /api/sessions/:id/patch` | Raw cumulative patch text (or reuse existing patch file) | `text/plain` (for `Copy patch`) |
| `GET /api/sessions/:id/transcript?format=jsonl|html&redact=1&native=0` | Transcript preview/export (§7) | `application/x-ndjson` or `text/html; charset=utf-8` |
| `GET /api/sessions/:id/subagents?runId=` | (optional) none needed — client derives from events | — |

**Path confinement (must be enforced server-side, not in the client):**
1. Resolve the project by `:id` from `projects.json`; use its stored `dir` as root. Never accept a directory path from the query.
2. Validate `path` query: non-empty string when required; reject NUL and control chars; reject absolute paths (Windows drive/UNC, POSIX `/`), drive-relative (`C:foo`), and `..` segments before resolving; normalize separators; decode once (reject double-encoded `%252e`).
3. `rootReal = fs.realpathSync(root)`; `targetReal = fs.realpathSync(path.resolve(root, rel))`; require `targetReal === rootReal || targetReal.startsWith(rootReal + path.sep)` (case-insensitive on win32 per `projects.js` conventions). If the target does not exist → 404; if it is a symlink resolving outside → `403 OUTSIDE_PROJECT`. Re-check after open where feasible (`fs.openSync` + `fstatSync` isFile).
4. Listing: reject symlinked directories that resolve outside; cap entries (e.g. 2,000) and depth (one level per request; no recursive walk); default hide `.git`, `node_modules`.
5. File: only regular files; max 1 MiB (`MAX_PREVIEW_BYTES`); read as Buffer, detect NUL in head, `TextDecoder('utf-8', {fatal:true})` to reject invalid UTF-8; no execute, no writes.
6. Changed-file diff: read only from `<dataDir>/runs/<runId>/workspace.diff|workspace.patch` (server-owned archive), never live git or arbitrary files; paths in the diff are data, not used for fs reads.
7. Error copy (UI, no codes): `This file isn’t available. It may have been moved or deleted.` (404), `This path points outside the project directory.` (403), `This file is too large to preview (max 1 MB).` (413), `Binary file — preview not available.`
8. Local trust model unchanged (`127.0.0.1`, no auth): do not add CORS headers (`Access-Control-Allow-Origin` absent), reject non-GET for read routes, keep JSON error shape `{error, code}` consistent with existing server errors.

**Effort estimate (slice 4, 2–3 days)**:
- `src/paths.js` + `src/files.js` + routes + tests: ~0.75 d.
- `src/changes.js` (unified diff parser → per-file/hunk model, manifest fallback, totals) + tests: ~0.5 d.
- Panel shell (tabs, state persistence, width drag, drawer, toggle/shortcut): ~0.75 d.
- Files tab (tree + viewer + notices + wrap): ~0.75 d.
- Diff tab (file rows, hunk rendering, collapse, copy/export patch, refresh): ~0.75 d.
- Preview tab (markdown reuse, source toggle, link routing): ~0.5 d.
- Total ≈ 4 developer-days including tests/polish; to stay in a 2–3 day slice, defer `Find in diff`, image previews, syntax highlighting, tree `.gitignore` dimming, and drag-reorder — ship Files/Diff/Preview read-only core (Transcript tab comes from slice 2).

**Risks**: large files / huge diffs (DOM blowup) → limits + per-file lazy render + `Show more`; sensitive content (env files, secrets) → read-only local only, no upload, no auto-expansion of files, redaction only applies to transcripts (not file viewer; files are shown as requested); path traversal/symlink escape → realpath check + tests for `..`, `%2e%2e`, absolute, UNC, symlink; performance on big repos (tree listing, polling) → lazy listing, skip-list, no recursive walk; stale file content → refetch on tab focus/turn end, show mtime; Markdown raw HTML injection → escaped renderer only, no innerHTML of unescaped input; SVG active content → do not render SVG in v0.

---

## 6. Subagent read-only view + breadcrumb (issue #11)

### 6.1 Data sources (no backend change)

[V] All data already exists in run events and the client step model:
- `agent.activity{kind:'subagent', detail:{description, prompt, name, inputSummary, toolUseId, subagentType?, runInBackground?}}` emitted by `src/agents/claude-sdk.js:733-754`; the event also carries `parentToolUseId`/`toolUseId` in payload (top-level `toolUseId`, nested `parentToolUseId`).
- Nested subagent activity has `payload.parentToolUseId = toolUseId` (`claude-sdk.js:740-770`, `:968-996`; replay counts `subagentActivityCount` and `subagentCommands`).
- `tool_result` for the Agent/Task tool closes the subagent; client pairs by `toolUseId` in `toolStepByUseId`/`subagentByToolUseId` (`app.js:4665-4735`), storing `status` (`pending`/`error`/`ok`/`done` — see `renderProcessSteps` checks `step.status === 'error'`, `step.result.ok === false`, `step.result.output`) and `steps[]` tree.
- Each activity event has `ts` (envelope v1); client turn view has `startedAtMs` and summary `endedAt`. **Gap:** current `addActivityStep` does not store `startedAt/endedAt` on steps; the subagent view can record `step.startedAt = ev.ts` on creation and `step.endedAt = ev.ts` on the matching `tool_result` (pure client addition, no log change). If a timestamp is missing, omit duration rather than fabricate.
- Turn text/final output: `summary.finalText` / `run.finished.finalText`; subagent internal messages/text/thinking are steps inside `step.steps` (types `text`, `thinking`, `tool`, `command`, nested `subagent`, …).
- Codex: `supportsSubagents: false`; `codex.js` never emits `subagent` activity → no entry.
- Persisted events replay the same way as live SSE (`GET /api/runs/:id/events` replays persisted events then streams live) → historical replay and live are consistent by construction if the subagent view renders from the same step model (`renderProcessSteps`).

### 6.2 View state machine

State (client, not persisted):

```js
state.subagentView = null | {
  sessionId, runId, turnIndex, toolUseId,
  // resolved from the step model each render (never copied as static data)
}
```

| From | Trigger | To | Reset rules |
| --- | --- | --- | --- |
| Main | Click `Open in view` on a subagent step summary in `View process`, or pick a subagent from the breadcrumb dropdown | Subagent(key) | — |
| Subagent(A) | Breadcrumb `Main` click, dropdown `Main session`, or `Esc` when no popover open | Main | — |
| Subagent(A) | Breadcrumb dropdown → Subagent(B) (same or other turn) | Subagent(B) | — |
| Subagent(A) | Switch to another session (sidebar/board/Running) | Main in new session | `state.subagentView = null` |
| Subagent(A) | Switch to Board and back to the same session | Main (recommended) or remember? | Recommend reset to Main when leaving the session view to Board; simplest and matches "switch session resets" |
| Subagent(A) | Reload / history navigation | Main (hash may reopen if `#session/<id>/subagent/<toolUseId>` supported) | optional hash support; recommend implement hash for back/forward |
| Subagent(A) | Live turn continues; subagent still pending | stays Subagent(A), content streams | If the Agent tool_use was removed (never happens; append-only), fallback Main |
| Subagent(A) | Target toolUseId not found in loaded turns (e.g. stale hash, run deleted) | Main + inline notice `That subagent is no longer available in this session.` | — |

Subagent switching list: aggregates across **all turns** of the session, ordered by turn then time: `Main session` first, then per turn group headers (`Turn 4`) with subagents: label (description or `subagentType` or `Subagent`), type chip, status (Running/Completed/Failed/Stopped/Incomplete), duration if known. Selecting one switches view; dropdown shows at most ~20 with scroll; closed while clicking outside/Esc.

### 6.3 Header / breadcrumb structure

- In `session:subagent` mode, `#session-topbar-row` renders: back button (existing `#back-from-session`, still goes to project), project crumb (`#session-project-name`), `/` separator, session title (truncated, not editable in this mode), `›`, **`Main`** button, `›`, **subagent label** button (opens dropdown, `aria-haspopup="listbox"`, `aria-expanded`).
- Screen-reader label: `Breadcrumb: loom / Fix slugify edge cases / Main / Explore — Search files related to slugify`; `aria-current="page"` on the active crumb.
- Visual: 12/18; session title `--text-2`; `Main` and subagent label `--text` 500; chevrons 16px `--text-muted`; active crumb `--bg-selected` rounded fill radius 6 (like breadcrumb menus in T3). On narrow (<760) collapse project crumb to ellipsis, keep `‹ Main › label`.
- Right side: `Export patch` remains (session-level); panel toggle; `⋯` menu (Details/Preview transcript/Export transcript/Close session) — no "Stop" in header (running bar/Stop belongs to Main; in subagent view show a read-only status strip `Turn 4 · Running · 0:42` + `Back to Main` button? The running status bar already exists above `#session-turns`; keep it visible but Stop button hidden or present? Stop stops the session turn, which is the only way to stop the subagent; **keep Stop available** in the running bar with a tooltip `Stop the session turn (stops the running subagent)`. Recommend keeping it — read-only refers to messaging, not stopping.)**

### 6.4 Read-only contract

- **No composer, no queue tray, no send/append controls** in subagent view: hide `.session-dock` (entire dock: queue tray + composer + jump-latest stays? keep jump-to-latest within subagent content only if content scrolls). CSS `body[data-session-mode="subagent"] .session-dock { display:none }` and JS guard so `#turn-form` can't submit.
- One-shot notice (reuse existing copy in `app.js:4954-4958`): `Subagents are one-shot tasks: you cannot message a subagent directly or resume it on its own; continue the current session and let the main agent dispatch again.` shown as a quiet line under the subagent header, plus a `Back to Main` ghost button near the notice (in addition to breadcrumb) for discoverability.
- No "New turn", no edit, no rerun, no subagent creation UI.
- Main session remains the only place to send; switching to Main restores queue tray/composer state exactly (queue tray is client state in `state.queue`, unaffected by view switching; SSE connection to the run stays open).

### 6.5 Content of the subagent view

Header card: label (`Explore · Search files related to slugify` — `subagentType · description`, fallback `Subagent`), type chip if not in label, status badge (Running/Completed/Failed/Stopped/Incomplete), duration (`8s` if timestamps available), origin `Turn 4 · {turn runId short?}` — do not expose raw `run_...` id in default UI (existing rule: run_id hidden; use `Turn 4`), input prompt (from `detail.prompt`, collapsible, plain text preserving line breaks, default collapsed if > 4 lines), background badge `Background` if `runInBackground === true`.

Body (read-only timeline, same components as `renderProcessSteps` restricted to `step.steps`):
- `Thinking` groups (details collapsed by default, existing `thinking` renderer).
- `text`/message steps rendered via `markdown.js` (`setMarkdown`), no raw markup.
- `tool` and `command` steps with existing output blocks (copy output, truncation note, `exit` chips in process only).
- Nested subagents (if any) rendered as nested steps; click to switch into them? Provide `Open subagent` button on nested subagent summary too (flat list includes nested entries with path label `Explore › Plan`).
- Final result: `step.result.output` (monospaced? Claude subagent final output is text; render as Markdown if it looks like prose — recommend Markdown-rendered like final text, with the existing `Subagent result` collapsible open by default in this view) and error state if `step.result.ok === false` or `step.status === 'error'` showing reason text.
- Status mapping: `Running` while turn is active and no result; `Completed` when result exists and ok; `Failed` when result.ok===false/error; `Stopped` when the turn ended `cancelled` and subagent had no result; `Incomplete` when turn ended without terminal event or subagent has no result at finalized time. Never show `pending` in the header.
- Empty/initial: `Waiting for subagent output…` (live) / `No internal process was recorded for this subagent.` (historical).

### 6.6 Realtime & historical consistency

- Live: current `openSession()` subscribes `EventSource('/api/runs/:id/events')` for the active run and appends steps via `handleRunEvent` → `addActivityStep`; the subagent view is a **pure projection** of the same turn view's step model (`view.turnViews.get(runId)`), so streaming updates appear without a second connection.
- Historical: `GET /api/sessions/:id` returns turns; the client replays persisted events per turn (existing flow) into the same step model → same content/ordering.
- Avoid re-render flicker: update only the subagent container; preserve collapse state in `view.openKeys` keyed `subagent:<id>` / `cmd:<id>` etc. (existing `bindDetailsOpen` mechanism).
- Final output dedup rule remains: subagent view shows its own result, not the main final output.

### 6.7 Edge cases

- **Codex**: no subagent activities → no dropdown entries, no "Open in view" affordance, breadcrumb never shows subagent crumb; no fabricated nesting.
- **Nested subagents** (Claude `parentToolUseId` nested inside a subagent): included as nested steps; the dropdown lists top-level subagents only by default with nested entries under their parent (or a `Nested` indent in the list); `subagentKey` is unique by `runId:toolUseId`.
- **Background subagents** (`runInBackground: true`): shown with `Background` chip; if the main turn ends before the subagent result arrives, status = `Incomplete` and note `The turn ended before this subagent returned a result.`; no attempt to reattach.
- **Subagent spans turns?** Agent/Task tool_use belongs to one turn; if a continuation occurs after resume, it is a new toolUseId. No cross-turn merging.
- **Multiple subagents in parallel** within one turn: listed in creation order; status per step (result pairing by toolUseId).
- **Old sessions / legacy v0 logs**: no `subagent` activities → no entries (same as Codex).

### 6.8 Acceptance checklist

- [ ] Claude session with subagents: Main `View process` subagent rows expose `Open in view`; clicking switches center to read-only view; breadcrumb shows `Project / Session / Main › <label>`; `Main` crumb returns to Main timeline.
- [ ] Breadcrumb dropdown lists `Main session` + all subagents across all turns (Turn N group labels); selecting another subagent switches content; `Esc` closes dropdown and restores focus; reset to Main on session switch; missing target falls back to Main with notice.
- [ ] Subagent view shows label/type/status/duration (when timestamps exist)/prompt/thinking/text/tool calls/commands/outputs/final result; Markdown rendered; HTML escaped; run ids not exposed.
- [ ] Read-only: no composer, no queue tray, no send; one-shot notice present; `Back to Main` works; Stop still stops the session turn from the running bar.
- [ ] Live SSE updates append inside the open subagent view without losing expand/collapse state or scroll jump; reopening the historical session shows identical content/status.
- [ ] Codex sessions: no subagent entry, no breadcrumb crumb, no fabrication. Nested subagents listed; background subagent shows `Background`; turn-end-without-result → `Incomplete`.
- [ ] Switching to Board or another session resets the view to Main; full test suite unaffected (no backend change).

---

## 7. Transcript export/preview (slice 2)

Aligned with `docs/visibility.md` §6/§7; implementation details below are the design for slice 2.

### 7.1 Entry points

- **Session `⋯` menu** (`#session-more`): add `Preview transcript` and `Export transcript…` above Details; card menu on Board has the same two items (`visibility.md` §6).
- **Right panel `Transcript` tab**: in-app preview (slice 4 panel; slice 2 may ship a modal/overlay preview or build the panel's transcript tab first — recommend slice 2 ships a standalone overlay preview `#transcript-preview-dialog` reusing the same renderer, then moves into the panel tab in slice 4; or if slice 4 shell lands first, mount it there; D2).
- **Export button**: inside the preview dialog/panel header (`Export HTML`, `Export JSONL`); plus direct `Export transcript…` from the menu opens the export dialog (options + preview summary). No new top-bar primary button (one-primary-button rule).
- Backend: `GET /api/sessions/:id/transcript?format=jsonl|html&redact=1&native=0&preview=1`; preview uses `preview=1` paginated (`limit=20` turns / `offset` / `maxBytes=100KB`), export streams full content to a local file via the existing export mechanism (browser download or desktop save; LOOM server writes nothing outside `<dataDir>` unless desktop save dialog is used — check current export patch flow in `app.js` `#session-export-btn` and reuse it).

### 7.2 Formats

- **Normalized JSONL** (`loom-transcript-<project>-<session>-<YYYYMMDD-HHmm>.jsonl`): line 1 `meta` `{spec:"loom-transcript/1", exportedAt, redaction:"none"|"best-effort", includesNativeLogs:false|true, note}`; line 2 `session` record; then one `turn` record per turn and `event` records in order. Each line standalone JSON UTF-8. Per `visibility.md` §6.
- **Self-contained HTML** (`.html`): single file, inline CSS, **no scripts**, no external fonts/resources/network requests; opens in any browser; same content as JSONL rendered; header badge `Redaction: best-effort` / `No redaction`; footer `Generated locally by LOOM at <time>. Nothing was uploaded.`; encode all content with HTML escaping (reuse `markdown.js` for Markdown blocks? It escapes raw HTML; for transcript HTML we can render final outputs with the same rules or plain `<pre>` — recommend Markdown-rendered final output, verbatim user input in `<pre>`, tool/command output in `<pre>`; all escaped).
- **Optional native agent logs**: checkbox `Include raw native agent logs (uncleaned; may contain more)` default OFF; when ON, attach local agent session files verbatim under `native-logs/` and list `meta.nativeLogs[] {path, raw:true, uncleaned:true}`. Scope note: locating native logs per agent (Claude Code `~/.claude/projects/...` / Codex `~/.codex/sessions/...`) is unverified in this pass [U]; implementation must resolve from the agent session id already stored (`claudeSessionId`/Codex `thread_id`) and must fail honestly (`Native logs not found for this agent session.`) rather than guess paths. If resolution is too costly in slice 2, ship the toggle disabled with `Native logs aren't available for this agent yet.` (D-transcript) — visibility says optional; recommend deferring native-log bundling to a follow-up unless path resolution is confirmed in a spike.
- No Markdown export in v0 (D5).

### 7.3 Content boundary (fixed)

Included: session metadata (`title, project, agent, model, status, createdAt, lastActiveAt, turnCount, elapsedMs, cumulative tokens as reported, context estimate as reported`); per turn: index, status, `queuedAt/startedAt/endedAt/durationMs`, user inputs verbatim (turn goal + appended `userMessages` with `status` queued/delivered/direct flag), final output, intermediate text, thinking when reported, tool calls/results (name, input summary, state, output capped 32 KB), commands + outputs (capped 32 KB), file paths read/edited, **subagent tree nested by `parentToolUseId`/`toolUseId`**, errors (message/exit code in transcript — allowed in exported transcript; the *default UI* hides exit code, transcript is an archive), changed-files summary per turn (`path, +N −M`, status) and session workspace diff summary, usage per turn + session totals (same labels as §4.2).

**Not claimed / not included**: the transcript is the recorded session, not the model's full context. System prompt, injected skills/MCP/tool definitions, compaction summaries, hidden reasoning the agent did not emit are not exposed by agent CLIs and are not in the transcript. The exact note is printed in preview header, export dialog and both formats: `Recorded session events only. This is not the model's full context: system prompt, injected skills/MCP and compaction summaries are not exposed by the agent.` Full patch text is **not** embedded by default; per-turn changed-files summary + separate `Export patch` cover changes.

### 7.4 Sensitive content, redaction, size limits

- Always-visible warning in export dialog: `Heads up: transcripts record prompts, file paths, command output, environment values and anything the agent printed. They may contain secrets or personal data. Review before sharing.`
- `[x] Redact common secrets (best-effort)` default ON; masks patterns (`sk-…`, `ghp_…`/`github_pat_…`, `AKIA…`, `Bearer <token>`, `password|secret|api_key|token = …`, credentials in URLs) with `[REDACTED]`; note `Best-effort only — patterns can miss secrets. Check the file before sharing.`; record `meta.redaction`. Never use "sanitized"/"safe to share". Redaction applies to JSONL/HTML content strings (turn text, tool inputs/outputs, command output) but not to structural ids/paths unless they match patterns.
- Truncation: tool/command outputs 32 KB per record with `[truncated: N bytes omitted]`; preview first 20 turns / 100 KB + `Show more`; export warn > 25 MB, hard stop > 200 MB with the exact copy from visibility §6.
- Nothing uploaded; local file only (existing export path; verify no network calls in HTML: no external fonts/images/scripts — inline CSS only, system font stack).

### 7.5 Relationship to right panel / board

- Preview is the panel `Transcript` tab (or overlay until panel lands); export dialog reachable from session menu, panel header, board card menu. Board cards expose `Preview transcript` opening the session with panel `Transcript` tab (or overlay); Closed sessions exportable.
- Transcript uses the exact same context-usage labels/format as the board (§4.2) and the same status badges (Completed/Failed/Stopped/Incomplete; `Incomplete` when no terminal event).
- Transcript preview never blocks UI on huge sessions (pagination server-side or client-side from streamed chunks; cap preview).

### 7.6 Acceptance checklist

- [ ] `Preview transcript` opens locally from session menu and Board card; header shows title, status badge, agent · model, created · turns · elapsed; the "not the model's context" note is visible; `Show more` loads more.
- [ ] `Export HTML` produces one self-contained file (works offline, zero external requests, no scripts); `Export JSONL` line 1 = meta with `spec:"loom-transcript/1"`, redaction flag, includesNativeLogs; each line valid JSON.
- [ ] Content: session meta, per-turn user inputs (incl. appended messages + delivery status), final output, intermediate text, thinking, tool calls/outputs (32 KB cap marker), commands, file paths, nested subagents by `parentToolUseId`, changed-files summary, usage, status, timestamps; session-level cumulative tokens + context estimate labeled as in §4.2.
- [ ] Redaction default ON masks planted `sk-…`, `Bearer …`, `password=…` samples in both formats; note says best-effort; native logs OFF by default; turning ON attaches `native-logs/` marked raw/uncleaned or shows honest unavailable note.
- [ ] 25 MB warning / 200 MB hard stop copy matches; nothing uploaded (network check); English-only copy.
- [ ] Closed/never-run sessions export correctly; a session with failed/incomplete turns shows honest status (no false Completed).

---

## 8. Extension points for #9 (bots + group chat)

Only park hooks; no bot/room design or implementation here. Sources: `docs/bot-group-chat.md` (product spec v0 on branch `docs/issue-9-bot-group-chat-spec`) and `docs/architecture/adr-bots-group-chat.md` (options A/B/C on branch `feat/adr-bots-group-chat`, basis `ba7d33f`; not merged to main at the time of writing).

1. **Rail slots**: `#rail-bots` and `#rail-rooms` reserved as hidden `<button hidden data-reserved="issue-9">` between Board/Running and Settings in the rail. When #9 lands, `Bots` switches the left sidebar to the bot list and the center to Bot home (reuse `setMainView({kind:'bot', botId})`); rooms live under project trees per `docs/bot-group-chat.md` §3.1. (Note: `docs/visibility.md` §4 says reserved slots are hidden until #9; the product spec for #9 places `Bots` in the rail next to Workspace/Board.)
2. **Sidebar**: the `Projects` section is data-driven (`renderProjectTree`); a future `Bots` group and `Group chats` section can be rendered as sibling sections above/below the tree without changing session row rendering. Session row gains optional `botId`/`botName` when `sessions.botId` exists (ADR Option B additive field).
3. **Main area**: Bot home and Room pages reuse Session components: `renderTurn`/process/diff card/Markdown renderer, composer shell (`#session-composer` markup pattern) with mention `@` picker as an additive composer mode, queue tray (reused for room trigger queue: same card states `Waiting to send`/`Sending…`/`Delivered`/`Failed · Retry`). Room timeline is a different projection (transcript + per-bot runs) but each bot turn still renders a normal session turn block via the same renderer functions; `setMainView` gains `room`/`bot` kinds.
4. **Right panel**: shared `Files / Diff / Preview / Transcript` panel works for room-linked bot sessions unchanged (it is keyed by session id); no room-level change needed.
5. **Board / Running**: Active predicate is "a turn is running" on a normal session; a bot session/room turn is a normal run with `sessions.botId` (ADR Option B/C1) so the board Active column and Running section can surface it additively (card shows bot name + `From room: <room>` label; `docs/visibility.md` §11 #6 currently limits v0 Running to sessions only — #9 extends the label, not the predicate).
6. **Event/log extension point (architecture)**: slices 2–5 must not depend on new event fields; if #9 chooses C1 (separate room log `bot-threads/<threadId>/messages.jsonl`, run logs unchanged v1), the transcript/board/usage code that reads `runs/<runId>/events.jsonl` + `meta.json` stays valid and can be reused per bot turn by following `message.runId`. If C2 (event envelope fields / new event types) is ever approved it is a one-way door requiring a v-bump and replay changes — explicitly out of scope here. Keep `src/replay.js` and transcript serializer tolerant of unknown passive fields (already the case for v1 payloads).
7. **Transcript**: per-bot-run transcripts reuse slice 2 (`GET /api/sessions/:id/transcript`) with a future optional room context header; room-level transcript export is explicitly out of #9 v0.
8. **Copy/tokens**: no `Bots`/`Rooms` strings in default UI until #9; reserve only.

---

## 9. Tradeoffs, risks & open decisions

### 9.1 Alignment table — `docs/visibility.md` §11 owner decisions

| # | `docs/visibility.md` §11 decision | This design | Where |
| --- | --- | --- | --- |
| 1 | Board column order `Active → Idle → Done → Closed` (Active leftmost; brief listed Idle/Active/Done/Closed) | **Aligned**: Active leftmost. Task brief wording recorded as D1 (confirm once). | §4.1, §9.2 D1 |
| 2 | Right panel = one T3-style tabbed panel `Files · Diff · Preview · Transcript` (Transcript as a tab) | **Aligned**: tabs Files / Diff / Preview / Transcript + `+` picker; `Diff` owns "Changes in this session". Brief's "Changes/Files/Preview" mapped here; flagged D2. | §5.1, §9.2 D2 |
| 3 | Closing a running session = `Stop and close` (confirm), keeps partial output/changes; Reopen lands `Done · Stopped` | **Aligned**: `POST /api/sessions/:id/close {stop:true}` cancels then sets `closedAt`; Reopen derives Done · Stopped; closing without stop → 409 `SESSION_RUNNING`. | §4.1, §4.4, §9.2 D3 |
| 4 | Context estimate text-only: `≈ 42k tokens in context (estimate)`, no progress bar, no percentage/denominator | **Aligned**: text only; cumulative `128.4k tokens`; `—` when unreported; details tooltips per visibility §7. | §4.2, §7, §9.2 D8 |
| 5 | Transcript formats: normalized JSONL + self-contained HTML preview (no Markdown export in v0) | **Aligned**: JSONL (`loom-transcript/1`) + HTML (no scripts, inline CSS, no network); optional native logs off by default. | §7.2 |
| 6 | Running section scope: sessions only in v0; rooms/bots join later via the same Active predicate | **Aligned**: Running = board Active predicate; #9 extends labels only. | §4.1, §8 |

Additional points from `docs/visibility.md` adopted verbatim: four-region skeleton (§4), sidebar 272 + rail, right panel width 360–480, per-session panel memory, board card menu/confirm copy, empty-state copy, transcript warning/redaction/truncation/25 MB/200 MB copy, transcript "not the model's context" note, no drag, no auto-close, board no-right-panel, `Export patch` single location in Diff tab (session header opens it).

### 9.2 Open decisions (need owner / product / QA sign-off)

Each item: **options → recommendation → impact**.

1. **D1 — Board column order.** Options: (a) `Active · Idle · Done · Closed` (visibility §11 #1); (b) task-brief wording `Idle · Active · Done · Closed`. → **Recommend (a)** (Active is the visibility use case; matches Running on the left). Impact: cosmetic, one array order + tests; must be locked before slice 3.
2. **D2 — Right panel tab set & naming.** Options: (a) `Files · Diff · Preview · Transcript` (visibility); (b) task-brief `Changes · Files · Preview`; (c) (a) with Transcript split to overlay only. → **Recommend (a)**; `Diff` tab header reads `Changes in this session` so "Changes" is still the user-facing word. Impact: tab strip labels, store kinds, acceptance copy. Also decide whether `+` picker lists `Preview…` (recommend: no; Preview opens from Files/Markdown links).
3. **D3 — Close while Active.** Options: (a) `Stop and close` confirm (visibility); (b) block Close until stopped. → **Recommend (a)**. Impact: close endpoint accepts `{stop:true}` and cancels run; confirm copy; test for ≤ 3 s stop + partial content preserved.
4. **D4 — Board search/filter/sort scope.** `visibility.md` §5 puts board search out of scope; the design brief asks for "筛选/搜索/排序/列计数". Options: (a) keep visibility v0: project filter + column counts only, no board search/sort; (b) add minimal client-side title/project search + sort (Last activity / Title) on the board header, shared with sidebar search; (c) full-text search across transcripts (later). → **Recommend (b) minimal client-side filter** (cheap, ~0.25 d, no backend) if product accepts the scope addition; otherwise (a) strict visibility. Impact: board header markup, `loom.ui.board`, one acceptance line.
5. **D5 — Sidebar search minimal scope (new vs visibility).** Options: (a) client-side substring filter over project names + session titles only (recommended); (b) include agent/model and closed sessions behind toggle; (c) full-text session/transcript search (backend index; later). → **Recommend (a)**; must not send requests; `/` focus; clear restores expansion. Impact: ~0.5 d; no API. Flag to product because `visibility.md` does not mention search at all.
6. **D6 — Closed field & semantics.** Options: (a) optional additive `closedAt: string|null` in `sessions.json`, explicit Close/Reopen only, hidden from sidebar by default, shown in Closed column; (b) `archived: boolean`; (c) reuse `lastStatus: 'closed'`. → **Recommend (a)**; (c) is rejected (status is turn-derived and would break replay/status consumers; `validateSession` rejects unknown drift only for type errors). Impact: `src/sessions.js` validation + tests; old stores load unchanged; session list API gains `closedAt`.
7. **D7 — Failed/Stopped/Incomplete placement.** Options: (a) stay in Done with badge (visibility §2); (b) separate "Needs attention" column; (c) auto-close after N days. → **Recommend (a)**; no auto-close in v0. Impact: none beyond board derivation tests.
8. **D8 — Context usage display placement.** Options: (a) cumulative tokens on all cards; estimate only on Active cards + Details + transcript (text-only); (b) both on every card (clutter); (c) cumulative only, estimate in Details only. → **Recommend (a)** (Active card is where "how full is context" matters while working; text-only per visibility #4). Impact: card row height for Active; helper `estimateContextTokens(usage)`; tests for missing usage (`—`, never `0`).
9. **D9 — Right panel API security boundary.** Options: (a) project-id-scoped read-only endpoints with realpath confinement, 1 MiB preview cap, UTF-8 only, no SVG/HTML rendering, diff only from archive; (b) allow arbitrary absolute path reading (rejected); (c) only serve files that appear in the session's changed list (safest but Files tab becomes useless for general browsing). → **Recommend (a)**; document error codes/copy; add tests for traversal (`..`, `%2e%2e`, absolute, UNC, symlink escape). Impact: ~0.75 d of the slice-4 estimate.
10. **D10 — Subagent view placement (issue #11).** Options: (a) center read-only view replacing the timeline within Session view + breadcrumb Main ↔ subagent, right panel remains; (b) T3-style right-panel `Subagents` surface with thread list; (c) expand-in-place only (today's nested `<details>`, no dedicated view). → **Recommend (a)** per issue #11 and `visibility.md` §4; (c) stays as the default inside `View process` and (a) is the "Open in view" destination. Impact: no backend change; needs `startedAt/endedAt` capture on steps for duration.
11. **D11 — Rail width & sidebar collapse.** `visibility.md` §4 shows 56px rail and resizable 272 sidebar; this design recommends **48px rail** + sidebar collapse-to-56 toggle (drag-resize 240–280 optional). Options: (a) 48 rail, collapse toggle only; (b) 56 rail, drag-resize; (c) 48 rail + drag-resize. → **Recommend (a)** for v0 (less code, matches 48px icon rail proportions in Orca); keep `--rail-w` token so 56 is trivial. Impact: `styles.css`, responsive table.
12. **D12 — Panel default & state memory.** Options: (a) closed by default; open/closed + width global, tabs/active per session with last-session fallback (visibility §8); (b) always open for sessions with files; (c) per-session open state only. → **Recommend (a)**. Impact: localStorage schema §3.8; restore validation.
13. **D13 — Native agent logs in transcript export.** Options: (a) implement if path resolution per agent is verified in a small spike (`claudeSessionId`/Codex `thread_id` → local files; unverified); (b) ship checkbox disabled with honest `Native logs aren't available for this agent yet.` in slice 2 and follow up; (c) omit entirely v0. → **Recommend (b)** (visibility calls it optional; avoid guessing paths). Impact: export dialog copy; meta schema already has `includesNativeLogs`.
14. **D14 — Board/Sidebar live updates transport.** Options: (a) poll `GET /api/board` every 2 s while visible + existing per-run SSE for the open session; (b) new global SSE `/api/events`; (c) 5 s poll only. → **Recommend (a)**; revisit (b) if QA measures lag > 2 s or many sessions. Impact: `document.hidden` pause, summary cache, ~0.25 d.
15. **D15 — File syntax highlighting & images in v0.** Options: (a) plain mono text viewer, no highlighting, no images, no SVG (recommended v0, zero deps); (b) add a dependency-free lightweight highlighter; (c) images for safe raster types via a read-only endpoint. → **Recommend (a)**; note as polish. Impact: slice-4 scope.
16. **D16 — Search & sort in Board vs visibility's "out of scope" list**: see D4; explicitly ask product to accept or reject the deviation so acceptance criteria match.
17. **D17 — Design-first gate**: confirm that slices 2–5 wait for owner sign-off on this doc + `visibility.md` §11, then run one slice at a time (2–3 days each) with acceptance from §4.6/§6.8/§7.6/§5.9; confirm whether slice 4 or slice 3 comes first (recommend slice 2 → slice 4 → slice 3 → slice 5, because transcript preview lives in the panel and diff rendering is shared with slice 2; or run slice 3 in parallel if another worker is free).
18. **D18 — `Waiting for you` (Idle sub-badge) in v0.** Options: (a) implement derivation hook but render only when a structured signal exists (none today → dormant); (b) omit the string until an agent signals a question; (c) infer from agent text (rejected — visibility forbids inference). → **Recommend (a)/(b)**; no inference.

### 9.3 Risks

- **Scope creep against PRD**: slice 4 introduces a file tree/viewer, which the PRD "Out" list names ("file tree / code browser, full IDE"); the owner already amended this via `docs/visibility.md` §8 (read-only files/diff/preview). Mitigation: keep read-only, no editing, no terminal; update PRD in the implementation PR if owner confirms.
- **Right panel vs center width at 1280**: 48+272+400 leaves 560 for center; 760 column no longer fits — acceptable (column shrinks), but verify composer/tray/diff summary don't overflow; add DOM measurement to QA at 1440/1280/960/640.
- **Board polling load** on large session counts: cache summaries; pause hidden; cap board size; revisit global SSE if needed.
- **Path security**: path traversal/symlink escape is the highest-severity risk of slice 4; enforce in `src/paths.js` with tests before exposing routes; never trust client-side path checks.
- **Sensitive files**: read-only local viewer can display `.env`/keys if user clicks them; no upload, no auto-open, transcript redaction separate; document that the file viewer does not redact.
- **Subagent data assumptions**: duration/labels depend on Claude event payloads that could vary by version (measured 2.1.357); guard by feature-detecting fields, never fabricate; Codex no-op.
- **Transcript size/huge outputs**: truncate + stream + limits; avoid blocking main thread when generating HTML for 200 MB sessions (hard stop earlier; server-side generation with caps).
- **Existing tests / DOM coupling**: moving `.brand` and gear to the rail touches `app.js` selectors and QA screenshot baselines; keep ids and update tests/walkthrough references in the same PR.
- **Slice 1 in-flight conflict**: both slice 1 and slice 3 touch sidebar/board summary derivation; share `deriveSessionState` module to avoid divergence.

---

## 10. Phasing & effort

Assumptions: 1 developer, ~2–3 days per slice (owner guidance), design confirmed first. Worker branches merge into a feature branch (each slice its own feature branch/PR per AGENTS.md); no worker bumps VERSION except the feature PR author per version rule.

```
Design gate (this doc + visibility.md §11 sign-off)
   │
   ├─► Slice 1 (Running, in flight) ───────────────┐
   │                                                ▼
   ├─► Slice 2 Transcript (2–3 d) ──► Slice 4 Right panel (3 d incl. Transcript tab) ──► Slice 5 Subagent view (2 d)
   │                                        │
   └────────────────────────────────────────┴─► Slice 3 Board (2–3 d)  [can run parallel with Slice 4 after slice 1]
```

| Slice | Issue | Depends on | Work breakdown (days) | Acceptance | Parallel |
| --- | --- | --- | --- | --- | --- |
| 1 Running section | #8 | — | in flight (other worker) | `visibility.md` §9 Running checks | — |
| 2 Transcript export/preview | #8 | — (panel tab placement may wait for slice 4 shell) | transcript serializer (JSONL/HTML + redaction + 32 KB truncation) 1 d; `GET /api/sessions/:id/transcript` + preview pagination 0.5 d; preview UI + export dialog 1 d; tests 0.5 d | §7.6 checklist | parallel with 1 |
| 3 Board (Jira-style) | #8 | Slice 1 (Active predicate shared), `sessions.closedAt` | `closedAt` + validate/update tests 0.5 d; `deriveSessionState` + `GET /api/board` + close/reopen routes 1 d; board UI (columns/cards/menu/filter/live poll) 1.5 d; tests/QA 0.5 d | §4.6 checklist | after slice 1; parallel with 4 |
| 4 Right tool panel | #8 (slice 4 brief) | Slice 2 (Transcript tab), T3 references | `paths.js`/`files.js` + routes 0.75 d; `changes.js` diff parser + tests 0.5 d; panel shell/tabs/state/width/drawer 0.75 d; Files tab 0.75 d; Diff tab 0.75 d; Preview tab 0.5 d; polish/QA 0.5 d (≈ 4.5 d; trim to 3 d by deferring Find, images, highlighting, drag-reorder per D15) | §5.9 checklist | after slice 2 |
| 5 Subagent read-only view + breadcrumb | #11 | Slice 4 (panel unaffected; shares header/breadcrumb) — can also start before 4 if header work is coordinated | step timestamp capture + view state machine + breadcrumb/dropdown 1 d; read-only subagent renderer + status mapping 0.75 d; tests/walkthrough 0.5 d | §6.8 checklist | after slice 3 or 4 |
| #9 extension points | #9 | — | 0 d (hidden rail slots only, done with rail in slice 3/4) | rail hidden slots present | — |

Total implementation estimate after sign-off: **~11–13 developer-days** (2–3 d × 4 slices + shared header/rail work), excluding slice 1.

Suggested order: **Slice 2 → Slice 4 → Slice 3 → Slice 5** (slice 4 consumes slice 2's transcript tab and builds the diff/file rendering shared with the board's `View diff`; slice 3 can run in parallel with slice 4 once slice 1 is merged). Each slice ends with full `node --test "test/*.test.js"`, English copy check, and 12×4 viewport screenshots where UI is touched (`ui-craft.md` §6).

---

## Appendix A — Sources & evidence ledger

| Claim / source | Type | Date checked | Location |
| --- | --- | --- | --- |
| Four-region skeleton, board statuses, transcript, context usage, right panel, owner decisions | [V-doc] | 2026-12-31 | `docs/visibility.md` (issue #8 product spec, PR #10 merged at `origin/main` `842772d`); read via `git show origin/pr-10:docs/visibility.md` and `git show origin/main:docs/visibility.md` (identical) |
| LOOM SPA DOM/CSS/layout tokens, views, render functions, shortcuts, localStorage keys | [V] | 2026-12-31 | `src/web/public/{index.html,app.js,styles.css,markdown.js}` @ `ba7d33f` |
| Server routes, mutex `activeProjects`, SSE per-run, session summary/detail view | [V] | 2026-12-31 | `src/web/server.js` @ `ba7d33f` |
| Sessions/projects store fields and validation | [V] | 2026-12-31 | `src/sessions.js`, `src/projects.js` @ `ba7d33f` |
| Event envelope v1, run states, replay summary fields (`usage`, `subagentCount`, `incomplete`) | [V] | 2026-12-31 | `src/events.js`, `src/run-state.js`, `src/replay.js` @ `ba7d33f` |
| Subagent events payload (`description/prompt/toolUseId/subagentType/runInBackground`, `parentToolUseId`) and client step model | [V] | 2026-12-31 | `src/agents/claude-sdk.js:733-754`, `:968-996`; `src/web/public/app.js:4665-4735`, `:4928-4978`; `docs/experience.md` |
| Codex usage normalization, `supportsSubagents:false`, `supportsFollowup:false` | [V] | 2026-12-31 | `src/agents/codex.js:254-275`; `docs/architecture/adr-bots-group-chat.md` §1.2 (branch) |
| Slice 1 status (branch empty at review time) | [V] | 2026-12-31 | `git log feat/visibility-slice1-running -1` → `ba7d33f` |
| Orca main UI reference screenshot | [V] | 2026-12-31 | `C:/Users/rose/AppData/Roaming/orca/agent-session-attachments/c5ca4140-f8bc-4585-abc4-195aeefaf86a/image.jpg` (read-only reference; not committed) |
| Orca chat + diff/files pane screenshots | [V] | 2026-12-31 | `C:/Users/rose/AppData/Roaming/orca/chat-scratch/f3b051dfa1272de297015f4e535bbead/orca-imgs/{hero.jpg,chat.jpg}` (not committed) |
| Orca/T3 implementation survey (Orca journal, T3 event sourcing, Orca source line refs) | [V-doc] | 2026-12-31 (doc) | `docs/discovery/research-orca-t3.md`; `docs/discovery/orca-chat-ui-spec-for-baton.md` (historical archive, read-only) |
| T3 Code right panel/tabs/store/sizing | [V] | 2026-12-31 | `D:/workspace/t3code/apps/web/src/components/chat/ChatRightPanel.tsx`; `.../components/RightPanelTabs.tsx`; `.../rightPanelStore.ts`; `.../hooks/usePreviewPanelInlineSize.ts` (lines 14–17, 82–86) |
| T3 Code diff/files/markdown/subagents | [V] | 2026-12-31 | `D:/workspace/t3code/apps/web/src/components/DiffPanel.tsx`; `.../components/diffs/*`; `.../components/files/{FilePreviewPanel,FileMarkdownPreview,BinaryFilePreview}.tsx`; `.../components/chat/ThreadSubagentsPanel.tsx`; `D:/workspace/t3code/docs/user/diffs.md` |
| T3 Code hero screenshot | [V] | 2026-12-31 | `D:/workspace/t3code/.github/readme/hero.webp` (reference only; not committed) |
| Linear/Jira board patterns | [U] | 2026-12-31 | General industry practice; no live web verification performed (search scope: none). |
| grokbot | [U] | 2026-12-31 | Not found in local sources; no live web verification performed (search scope: repository, Orca, T3, reference screenshots). Draws no conclusions. |
| Native agent log file locations for transcript export | [U] | 2026-12-31 | Not verified in this pass; must be confirmed by spike before enabling (D13). |
| Bot/room product spec and ADR options | [V-doc] | 2026-12-31 | `docs/bot-group-chat.md` (branch `docs/issue-9-bot-group-chat-spec`); `docs/architecture/adr-bots-group-chat.md` (branch `feat/adr-bots-group-chat`, commit `c836b90`/`7db49b7`) |

Screenshots from Orca/T3 are referenced by local path only and are **not** committed to this repository; all committed wireframes under `docs/design/assets/` are original hand-authored SVG.

## Appendix B — Terminology (consistent with `docs/visibility.md`)

| Term | Meaning in this document |
| --- | --- |
| Active / Idle / Done / Closed | Board columns, derived from run/session state; Closed only via explicit `closedAt`. |
| Badge | Sub-state shown on a card: Running, Not started, Waiting for you, Completed, Failed, Stopped, Incomplete, Closed. `Cancelled` is not a UI word → `Stopped`. |
| Cumulative tokens | Sum of agent-reported usage across finished turns; informational, never a bill. |
| Context estimate | Proxy from the last reported request's input + cache tokens, always labeled `≈ … (estimate)`; never a percentage. |
| Rail | Leftmost 48px icon toolbar (brand, Sessions, Board, Running count, Settings, reserved #9 slots). |
| Running section | Slice 1 sidebar block listing all Active sessions across projects (hidden when empty). |
| Right panel | `#right-panel`, tabbed Files / Diff / Preview / Transcript surface of Session view. |
| Subagent view | Read-only in-session center state showing one subagent (issue #11), with `Main › <subagent>` breadcrumb. |
| Transcript | Normalized JSONL / self-contained HTML export of the recorded session events (not the model's context). |

---

*Verification note for this change: docs-only; no product code, no `VERSION` change, no `docs/discovery/**` edits. Full `node --test "test/*.test.js"` result is reported in the hand-off (expected 194 tests: 193 passed, 0 failed, 1 pre-existing POSIX-only skip).*
