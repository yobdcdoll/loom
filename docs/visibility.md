# Session Visibility — Product Spec (issue #8)

Status: product spec v0 for GitHub issue #8 (owner decision 2026-12-31: build session visibility first, then bot identity and group chat). English is the default UI language for all copy in this document; no other locale is required in v0.
Scope: the three visibility pieces — sidebar **Running** section, **session board**, **transcript preview / export** — plus the **context usage** display definition. It does not change the session model (project → sessions → turns; one session = one external agent, no self-built agent, no budgets) and does not add bot identity / group chat (issue #9).

---

## 1. Why

- Users (and the owner) lose track of what is running, where, and what happened: sessions are hidden under collapsed projects, finished sessions look the same as active ones, and there is no single place to see the lifecycle.
- "What did the session actually load / run?" is invisible once the scrollback is gone. Users want an auditable record they can preview and hand to someone.
- **Success looks like**: a user can answer "what is running now?", "what finished, failed or was stopped?", and "what did this session actually do?" in under 10 seconds, without opening a terminal or reading code.

## 2. Status model (single source of truth)

A session's column is **derived**, never set by hand. Only four user actions move sessions across boundaries: **Start / Send** (start a turn), **Stop** (stop the current turn), **Close / Stop and close** (explicit close), **Reopen** (from Closed).

| Column | Definition | Badge shown | Notes |
| --- | --- | --- | --- |
| **Active** | A turn is running in this session right now (agent working, streaming, or stopping until the process exits). | `Running` (accent spinner) | Card also shows live elapsed `0:42` and a one-line current activity (e.g. `Running tests`, `Reading src/app.ts`, `Thinking`). |
| **Idle** | No turn is running, and either the session has **not started** its first turn yet, or the agent is **waiting for the user** (question / confirmation). | `Not started` (neutral) / `Waiting for you` (accent) | `Waiting for you` only appears when the agent actually surfaces a question or confirmation; never inferred. |
| **Done** | At least one turn has ended, no turn is running, and the session is **not closed**. Failed / stopped / incomplete sessions **stay in Done** with a badge — they are never moved elsewhere or hidden. | `Completed` (success) / `Failed` (danger) / `Stopped` (grey) / `Incomplete` (danger outline) | Sub-badge is the outcome of the **latest finished turn**. Precedence: user pressed Stop → `Stopped`; else agent reported an error → `Failed`; else normal end signal → `Completed`; else stream/process ended without a normal end signal → `Incomplete`. |
| **Closed** | The user **explicitly** closed / archived the session (new `closedAt` field). | `Closed` (grey) | Only a user action moves a session to Closed — no auto-close or auto-archive in v0. Reopenable. Closed sessions are hidden from the left sidebar project tree by default and appear in the board's Closed column. |

**Board order (left → right)**: `Active` · `Idle` · `Done` · `Closed`. Columns are derived; cards are **not drag-and-droppable** between columns. Each column is sorted by last activity, newest first. Counts appear in column headers.

**Transitions**

| From → To | Trigger | Notes |
| --- | --- | --- |
| Idle → Active | User sends / starts a turn | — |
| Active → Done | Turn ends | If a queued message auto-sends and starts the next turn immediately, the session **stays Active** (no flicker through Done). |
| Active → Idle | Agent asks for user input | Only if/when the agent surfaces it. |
| Active → Closed | Card menu **Stop and close** (confirm) | Stops the current turn, keeps partial output and changes, then closes; on Reopen it returns to **Done · Stopped**. |
| Done → Active | User sends a follow-up (or resumes a paused queue) | — |
| Closed → Done / Idle | User clicks **Reopen** | Returns to the column the session would derive from its state: latest turn ended → Done with same sub-badge; never ran → Idle. |

Copy: `Cancelled` is not a canonical status word — a user cancellation is `Stopped`. `Completed` / `Failed` / `Stopped` / `Incomplete` are the only Done badges.

## 3. Piece 1 — Sidebar "Running" section

- **Location**: pinned at the top of the left sidebar, directly under the brand row and above the project tree. Aggregates **all** active runs across **all** projects, regardless of whether the project is collapsed.
- **Hidden when empty**: if nothing is running the section does not render at all (no empty placeholder, no zero badge).
- **Header**: `Running` (11/16 600, `--text-muted`) + count badge (e.g. `2`); section height capped at ~184px with internal scroll (≥ 3 rows visible).
- **Row** (40px, two lines, one per active session): status spinner 6px + session title (13/20 500, truncate, tooltip full title); second line 11.5/16 `--text-muted`: `project · agent/model · elapsed` + current-activity one-liner (ellipsis), e.g. `loom · Claude Code · 0:42 · Running tests`.
- **Click** a row → jump to that session page (expand and highlight the project in the tree).
- **Relationship to the board**: the Running section shows exactly the sessions in the board's **Active** column — same predicate ("a turn is running now"), same live data, same count. A session appears in both; stopping it removes it from Running and moves the board card to **Done · Stopped**. There is no separate "running counter" anywhere else.
- Keyboard: rows are focusable; `↑` / `↓` move, `Enter` opens. The sidebar count badge groups with the header for screen readers ("Running, 2 sessions").

## 4. Layout skeleton (owner layout reference, 2026-12-31 — Orca page layout)

LOOM uses a four-region skeleton (Orca reference screenshot; visual tokens stay per `docs/ui-craft.md`):

```
┌────┬──────────────────┬─────────────────────────────────┬──────────────────┐
│ ▣  │  Running         │  Main area (center)             │  Right panel     │
│ ▤  │  ▸ project A     │  Session view  ⇄  Board view    │  Files │ Diff │  │
│ ▥  │      sessions…   │                                 │  Preview         │
│ ⚙  │  ▸ project B     │  (breadcrumb, timeline,         │  (file content / │
│    │                  │   composer, board columns)      │   diff / md)     │
└────┴──────────────────┴─────────────────────────────────┴──────────────────┘
 48px    272px (collapsible→56px)    flexible                    360–480px (collapsible)
```

| Region | Contents | Rules |
| --- | --- | --- |
| **1. Leftmost icon toolbar** (48px — D11) | Top: brand mark; primary destinations: **Workspace** (project/session tree view — default), **Board** (session board view); bottom: **Settings** gear. Reserved slots (hidden until issue #9): Bots, Group chats. | 20px line icons, active = `--bg-selected` rounded fill + left 2px accent tick; tooltips on hover; keyboard reachable. The toolbar is the single top-level view switcher. |
| **2. Left sidebar** (272px; collapses to a 56px icon strip via a 28px toggle at the rail/sidebar boundary — D11; drag-resize deferred in v0) | **Search input** at the top (`Search projects & sessions`, 32px, radius 8, search icon, `/` focuses, `Esc` clears — D5/§4.1), then `Running` section pinned below it (#8 §3), then `Projects` tree: project row → sessions (expand/collapse persisted). No brand row here (brand lives in the toolbar). | In Workspace view. In Board view it stays visible (Running + project tree; clicking a project row filters the board when the filter is synced — see §4). |
| **3. Main area** (center, flexible) | Switches between **Session view** (a session page: header, timeline, composer), **Board view** (session board, §5) and — inside Session view — a **read-only Subagent view** that replaces the main-agent view (issue #11, `docs/experience.md` Subagent section; breadcrumb `Main › <subagent>` switches back). Breadcrumb/title at top. | One primary button per screen unchanged. The main area is the only place that changes between Session and Board. |
| **4. Right tool panel** (360–480px, resizable, collapsible) | Tabs: **Files** · **Diff** · **Preview** · **Transcript** (§8). Opens from the session header panel button, from a file path / "View diff" / "Preview" affordance in the timeline, or from a board card menu (`View diff`). | Belongs to the Session view; the Board view is full-width in the main area and does not show the right panel by default. Width drag + open/closed + last tab remembered. On narrow viewports (< 960px) the panel becomes a right overlay drawer. |

**Supersedes earlier placement notes in this spec**: the Board entry is the **leftmost toolbar `Board` icon** (not a sidebar header button); the brand row moves from the sidebar to the top of the leftmost toolbar; the **rail is 48px wide** (D11, replacing the earlier 56px); the sidebar **collapses to a 56px icon strip via a toggle** (no drag-resize in v0, D11); a **minimal search input sits at the top of the sidebar** above Running (D5, §4.1).

### 4.1 Minimal search & sort (sidebar + board) — D4 / D5 / D16 (accepted 2026-12-31)

- **Scope accepted**: minimal **client-side** search on both the sidebar and the board, plus a board sort. This supersedes the earlier "search out of scope" line (D16): the lead accepted design D4/D5 with the substring extended to **agent** (title / project / agent).
- **Search behavior (shared component)**: input height 32, radius 8, 1px `--border`, search icon 16, clear `×` when non-empty; **case-insensitive substring** over **session title, project name, and agent name**; **client-side only — no backend call, no network request, no transcript/full-text search**; typing filters immediately; `/` focuses the input (when focus is not in an editable field); `Esc` clears; clearing restores the previous state.
- **Sidebar**: input sits above `Running`; while a filter is active, matching projects auto-expand, non-matching rows hide, and a project-name match shows all of that project's sessions; clearing restores the persisted expand/collapse state. Empty: `No projects or sessions match.` + `Clear filter`. Closed sessions stay hidden (same as normal sidebar).
- **Board**: the same search input sits in the board header next to the project filter; it filters cards in all four columns; column counts show **filtered** counts; search AND project filter combine. Empty while filtering: board `No sessions match.` · per column `No matching sessions.` (unfiltered empty strings from §5 stay).
- **Board sort**: dropdown `Sort: Last activity ▾` with options **`Last activity`** (default; newest first) and **`Title (A–Z)`**; applies within each column; the choice is remembered. No other sort keys in v0.

## 5. Piece 2 — Session board

- **Entry & header**: the **leftmost toolbar `Board` icon** (main-area view, not a modal); the toolbar `Workspace` icon returns to the session view. Header: title `Board`; project filter dropdown `All projects ▾`; **search input** (§4.1, D4); **sort dropdown `Last activity` / `Title (A–Z)`** (§4.1, D4); live `N active` text (selecting a project in the sidebar can sync the filter; a manual choice in the dropdown wins until the sidebar selection changes).; the chosen filter is remembered. Left sidebar (Running + project tree) stays visible; the main area shows the board.
- **Layout**: the board fills the center main area — four columns side by side, each a vertical scroll list (`Active` · `Idle` · `Done` · `Closed`, order fixed as in §2); below ~960px the columns scroll horizontally as a strip. No right panel on the board; `View diff` on a card opens that session with the right panel on the Diff tab.
- **Columns**: `Active` → `Idle` → `Done` → `Closed`, each with a count; live-updating from the existing event stream (no manual refresh button).
- **Card** (fields fixed):
  - first line: session title (13/20 500, single-line truncate, tooltip full title) + status badge (`Running` / `Completed` / `Failed` / `Stopped` / `Incomplete` / `Not started` / `Waiting for you` / `Closed`);
  - second line: project name · agent + model (e.g. `loom · Claude Code · Opus 5.5`; model `default` if no explicit model);
  - third line: last activity relative time (`2m ago`, `just now`) · elapsed (sum of finished turn durations; while Active, live elapsed appended `0:42`) · cumulative tokens (`128.4k tokens`, or `—` when never reported);
  - Active cards add one line: current activity one-liner (`Running tests`, `Reading src/app.ts`, `Thinking`).
- **Card click** opens the session page. **Card menu** (`⋯` / right-click): `Open`, `Preview transcript`, `Export patch`, `Stop` (Active only), `Close` (non-active) / `Stop and close` (Active), `Reopen` (Closed).
- **Confirm copy**: Close → `Close this session? It moves to Closed and leaves the sidebar; you can reopen it anytime.` (buttons `Cancel` / `Close`). Stop and close → `Stop the running turn and close this session? Partial output and changes are kept.` (buttons `Cancel` / `Stop and close`).
- **Empty states** (English default): board with no sessions at all → `No sessions yet. Start one from a project.`; per column → Active `Nothing running.`, Idle `No sessions waiting.`, Done `No finished sessions yet.`, Closed `No closed sessions.`.
- Out of scope for the board in v0: drag between columns, multi-select, grouping by project inside a column, full-text/transcript search. **In scope (design D4/D16 accepted)**: minimal client-side search (title / project / agent substring) and `Last activity` / `Title (A–Z)` sort — see §4.1.

## 6. Piece 3 — Transcript preview & export

**Entry points**: session header `⋯ → Preview transcript` and `⋯ → Export transcript…`; same actions in the board card menu.

**Formats**
- **JSONL** (`.jsonl`, normalized): first line = `meta` record (`spec`: `loom-transcript/1`, `exportedAt`, `redaction`: `none` | `best-effort`, `includesNativeLogs`: true/false, `note`), then `session` record, then one `turn` record per turn, then `event` records in order. Each line is a standalone JSON object (UTF-8).
- **HTML preview** (`.html`, self-contained single file; no images / external resources): inline CSS, no scripts required, no external resources or network requests; opens in any browser. Also used as the in-app **Preview transcript** view before exporting.
- **Native agent logs — disabled in v0 (D13)**: the export dialog shows the checkbox **disabled (greyed out)** with the honest note `Native logs aren't available for this agent yet.` Local native session files (Claude Code / Codex) are **not attached** in v0 exports (`meta.includesNativeLogs: false`, no `native-logs/` folder). Enabling requires a verified per-agent path-resolution spike; until then no promise is made.

**Content boundary (fixed)**
- Included: session metadata (title, project, agent, model, status, created / last activity, turns, elapsed, token totals as reported); per turn — index, status, start/end, duration, **user input verbatim (including appended messages and whether they were queued or sent directly)**, **final output**, intermediate text, reasoning/thinking when the agent reports it, tool calls and results (name, input summary, state, output up to the truncation cap), commands and outputs, file reads/edits (paths), **subagent tree nested by `parent_tool_use_id`**, errors, **changed-files summary per turn (`path, +N −M`)** and the session workspace diff summary.
- **Not claimed / not included**: the transcript is the **recorded session**, not the model's full context. System prompt, injected skills / MCP / tool definitions, compaction summaries, and hidden reasoning the agent does not emit are not exposed by the agent CLIs and are **not** in the transcript. This note is printed in the Preview header, the export dialog, and both file formats:
  `Recorded session events only. This is not the model's full context: system prompt, injected skills/MCP and compaction summaries are not exposed by the agent.`
- Full patch text is not embedded in the transcript by default; the per-turn changed-files summary + the separate `Export patch` cover changes.

**Sensitive-content warning + redaction**
- Export dialog warning (always visible):
  `Heads up: transcripts record prompts, file paths, command output, environment values and anything the agent printed. They may contain secrets or personal data. Review before sharing.`
- Options in the export dialog:
  - `[x] Redact common secrets (best-effort)` — **default ON**. Masks common patterns (`sk-…`, `ghp_…` / `github_pat_…`, `AKIA…`, `Bearer <token>`, assignments to `password`, `secret`, `api_key`, `token`, credentials in URLs) with `[REDACTED]`. Note under it: `Best-effort only — patterns can miss secrets. Check the file before sharing.`
  - `[ ] Include raw native agent logs` — **disabled (greyed) in v0** with the note `Native logs aren't available for this agent yet.` (D13); never attaches files in v0 exports.
- Redaction is recorded in `meta.redaction` (`best-effort` when applied) and shown as a small badge in the HTML header (`Redaction: best-effort` / `No redaction`). Never say "sanitized" or "safe to share".
- Export always writes a local file via the save dialog; **nothing is uploaded** by LOOM.

**Size limits and truncation**
- Tool / command outputs inside the transcript are truncated at **32 KB per record** with an inline marker `[truncated: N bytes omitted]`.
- Preview shows the first 20 turns / 100 KB and loads more on demand (`Show more`); it never blocks the UI on huge sessions.
- Export: warning above **25 MB**, hard stop at **200 MB** with the message `This session is too large to export as one transcript (over 200 MB). Export the patch instead, or start a new session.`
- Default filenames: `loom-transcript-<project-slug>-<session-slug>-<YYYYMMDD-HHmm>.html` / `.jsonl`.

**English copy (source strings)**
- `Preview transcript` · `Export transcript…` · `Export HTML` · `Export JSONL` · `Close`
- Preview header: `Transcript preview` + status badge + `agent · model` + `createdAt · N turns · elapsed`
- In-app preview footer: `Generated locally by LOOM at <time>. Nothing was uploaded.`

## 7. Context usage display

Two numbers, two different confidence levels; both labeled where they appear.

| Number | Definition | Format | Where | Never |
| --- | --- | --- | --- | --- |
| **Cumulative tokens** | Sum of token usage reported by the agent across all finished turns of the session (input + output + cache tokens as reported). Reliable as reported; informational only, not a billing figure. | `<1,000` exact; `1,000–999,999` as `x.xk`; `≥ 1,000,000` as `x.xxM` (e.g. `128.4k tokens`). If some turns had no usage report: `128.4k tokens` with tooltip `2 of 5 turns did not report usage.` If no turn reported usage: `—` with tooltip `The agent did not report token usage.` | Board card line 3; session `⋯ → Details`; transcript header | Do not show `0` when unreported; do not add invented estimates. |
| **Current context (estimate)** | **Proxy** = the last reported request's input tokens (input + cache read + cache creation). Labeled as an estimate. | `≈ 42k tokens in context (estimate)` — always with `≈` and `(estimate)`. Short form on Active cards: `≈ 42k (estimate)`. | Session `⋯ → Details`; session header details popover; transcript header; **Active board cards** (D8; text only) | **No exact percentage, no `42k / 200k`, no progress bar with a percentage** — the window size is not exposed and varies by provider/model. Do not label it "context window used". |

Definitions to show in tooltips:
- Cumulative: `Cumulative tokens reported by the agent across N turns (input + output + cache, as reported). Informational only — not a bill.`
- Estimate: `Estimate from the last request's reported input tokens. The agent decides what actually fits in its window; system prompt, skills and MCP may add more. No exact percentage is available.`

The transcript records the same two numbers per turn (usage) and at session level (`usage.cumulative`, `usage.lastRequestContextEstimate`) with the same labels. If the agent (e.g. Codex) reports different fields, show only what it reports and keep the same estimate disclaimer.

## 8. Right tool panel — Files / Diff / Preview (owner addition, 2026-12-31)

Owner: "the right toolbar can view file contents, view diffs, preview Markdown, etc." Diff / patch is no longer the center of the session — it moves to "view on the right + export".

- **Structure (aligned with T3 Code's right panel; owner 2026-12-31)**: a tabbed side panel on the right of the Session view — **tab strip at top** (`Files` · `Diff` · `Preview` · `Transcript`), a `+` button to open another tab from the picker (`Files` / `Diff` / `Preview` / `Transcript`), per-tab close `×`, and a panel close / toggle button in the session header. Tabbed like T3: you can keep a file open in one tab, a diff in another, and a Markdown preview in a third — switching tabs **never interrupts the conversation in the center**, and the center timeline stays live (streaming, composer, tray) while the panel is open. Width 360–480px (remembered); open state, tab set and active tab remembered per session (`last session wins` until a session has its own); on narrow viewports (< 960px) the panel becomes a right overlay drawer. Opening from a timeline affordance opens/reuses the matching tab without closing other tabs.
- **Files tab (plain-text file content, read-only — D15: v0 is a plain mono text viewer: no syntax highlighting, no images, no SVG)**:
  - Left sub-column: project file tree (directories expandable; respects `.gitignore`; shows changed files with a small status dot); right: **plain mono text viewer** — mono 13/21, line numbers, horizontal scroll, `Wrap lines` toggle, `Copy path`; **UTF-8 text only, preview capped at 1 MiB**; no syntax highlighting; images / SVG are never rendered as images (`Binary file — preview not available.`); `.md` files are viewed as plain text here (rendered only in the Preview tab).
  - Clicking a file path anywhere in the timeline opens this tab at that file. Files are **read-only** in v0 (no editing). Binary / non-UTF-8 / large files show a short notice (`Binary file — preview not available.` / `File too large to preview.`) instead of content.
- **Diff tab (changes since session start, read-only)**:
  - Header: `Changes in this session` · `N files` · `+X −Y` (green / red, tabular) · source note `vs session start`; actions `Copy patch` (ghost sm) and `Export patch` (Secondary sm) — **the single export-patch location** (session header `Export patch` opens this tab when the panel is closed; no duplicate export buttons).
  - File list: per file row — status badge (`Modified` / `Added` / `Deleted` / `Renamed`), mono path, `+N −M`, click to expand; expanded file renders a unified diff: hunk header row, line-number gutter, old/new sign column, **line-level add / delete highlighting** using the `--diff-add-bg` / `--diff-del-bg` tokens (and light-theme equivalents), no raw `diff --git` header lines by default (`Show raw patch` link reveals them). Read-only; refresh on turn end.
  - **Relationship to the timeline**: the per-turn "Changes in this turn · N files +X −Y" card stays as a compact summary row, but its `View diff` opens this panel's Diff tab (and scopes the file list to that turn when opened from a turn); the inline expanding diff inside the timeline is removed from the default layout. The timeline no longer occupies the core position with diff/patch — it stays a summary; viewing happens on the right, export stays one click.
  - Nothing to show: `No changes yet in this session.`
- **Preview tab (Markdown preview, read-only)**:
  - Renders the selected Markdown file (`.md` / `.markdown`) with the same Markdown rules as agent output (headings, lists, tables, bold/italic, inline code, fenced code blocks, links, quotes; HTML escaped; links open externally on click). **Images and SVG are not rendered in v0 (D15)** — an image reference shows a muted placeholder `Image not shown in preview: <path>`; external images are never loaded.
  - Selected from the Files tab (`Preview` tab enabled) or from a `.md` file path / link in the timeline; tab title shows the file name. For non-Markdown files the tab shows `Preview is available for Markdown files.`
  - Read-only; `Copy path` available.
- **Board & panel relationship**: the Board view shows no right panel; a board card `View diff` opens the session in the main area with the right panel on the Diff tab. Bot home / rooms (#9) reuse the same right panel (files / diff / transcript preview).

## 9. Acceptance checks (QA, item by item)

- [ ] Running section: hidden when nothing is running; appears pinned at the top of the sidebar for runs in any project (including collapsed projects); count matches board Active; row shows project, title, agent/model, live elapsed, current activity; click opens the session; disappearing on turn end.
- [ ] Board columns: running session in **Active**; new/never-started or waiting-for-input session in **Idle**; completed → **Done · Completed**; failed → **Done · Failed**; user Stop → **Done · Stopped**; abnormal exit/unknown end → **Done · Incomplete**; only explicit Close moves to **Closed**; Reopen returns to the derived column (Done keeps sub-badge; never-ran → Idle).
- [ ] Board: Active → Done stays Active across an auto-sent queued turn (no Done flicker); columns are not drag-able; column order Active · Idle · Done · Closed; project filter works and persists; empty states match the copy deck.
- [ ] Close while running asks `Stop the running turn and close this session?`; partial output and changes remain visible after Reopen (Done · Stopped); Closed sessions are hidden from the sidebar tree by default.
- [ ] Context usage: cumulative shown as `128.4k tokens` style; missing usage shows `—` (never `0`); estimate always has `≈` and `(estimate)`; no percentage / denominator / percent progress bar anywhere in UI, board, preview, or exported HTML/JSONL.
- [ ] Transcript: Preview opens locally; Export writes HTML (self-contained: opens offline, no external requests) and JSONL; content includes session meta, per-turn user inputs (with queued/direct delivery), final output, tool calls/outputs, files, nested subagents by `parent_tool_use_id`, changed-files summary, usage, status, times; the "not the model's context" note is present in preview + both formats.
- [ ] Transcript safety: sensitive-content warning visible in export dialog; `Redact common secrets` is ON by default and masks a planted `sk-…` / `Bearer …` / `password=…` sample; dialog says best-effort; **native logs checkbox disabled (greyed) with `Native logs aren't available for this agent yet.`; no `native-logs/` in exports; `meta.includesNativeLogs` false**; 32 KB per-record truncation marker; 25 MB warning / 200 MB hard stop; nothing uploaded (network check).
- [ ] Language: all new copy is English by default and matches the copy strings in this document.

- [ ] **Layout skeleton (D11)**: leftmost **48px** toolbar = brand + Workspace + Board (+ Settings bottom); 272px sidebar (collapses to a 56px icon strip via a 28px toggle; no drag-resize in v0) = search input + Running section on top + project/session tree (no brand row); center = Session view or Board view; right panel only in Session view. Switching Workspace ↔ Board changes only the center main area; sidebar and Running stay.
- [ ] **Search & sort (D4/D5/D16)**: sidebar input above Running and board header input both filter **client-side** (no network request) by case-insensitive substring over session title, project name, and agent name; `/` focuses, `Esc` clears; sidebar auto-expands matching projects and restores persisted expansion on clear; sidebar empty `No projects or sessions match.` + `Clear filter`; board column counts reflect filtered cards; board empty `No sessions match.` / per column `No matching sessions.`; board sort dropdown `Last activity` (default) / `Title (A–Z)` within each column and remembered.
- [ ] **Board as main-area view**: opens from the toolbar `Board` icon (not a modal); header has title, project filter `All projects ▾`, search input (§4.1), sort dropdown (`Last activity` / `Title`), live `N active`; four columns `Active · Idle · Done · Closed` fill the center; narrow (< 960px) columns scroll horizontally; left sidebar stays visible.
- [ ] **Right tool panel (T3-style tabs)**: tab strip `Files / Diff / Preview / Transcript` + `+` picker + per-tab `×` + panel close; multiple tabs can stay open (e.g. a file + a diff + a Markdown preview) and switching tabs never interrupts the running session / composer / tray in the center; width 360–480 drag remembered and open/tab state remembered per session; narrow viewport → overlay drawer.
- [ ] **Files tab (D15)**: project file tree + read-only **plain mono text viewer** (mono 13/21, line numbers, wrap toggle, copy path); clicking a file path in the timeline opens it; **no syntax highlighting, no images / SVG rendered**; UTF-8 only, 1 MiB preview cap; binary / too-large files show the notice; no editing.
- [ ] **Diff tab**: `Changes in this session · N files +X −Y` with line-level add/delete highlight (`--diff-add-bg` / `--diff-del-bg`), per-file rows (status badge, mono path, +N −M), hunk headers, no raw `diff --git` lines by default; `Copy patch` and `Export patch` here (single export location — session header export opens this tab); per-turn "Changes in this turn" card `View diff` opens/reuses this tab scoped to the turn; no inline diff expansion in the timeline; refresh on turn end; empty copy `No changes yet in this session.`
- [ ] **Preview tab**: renders the selected Markdown file with the same Markdown rules as agent output (escaped HTML, tables, code, quotes, links); **images/SVG not rendered — placeholder `Image not shown in preview: <path>`**; non-Markdown shows `Preview is available for Markdown files.`
- [ ] **Board ↔ panel**: board shows no right panel; a board card's `View diff` opens the session with the right panel on the Diff tab.

## 10. Out of scope (v0)

- Bot identity / group chat (issue #9), connectors, scheduling, auto-routing, remote/mobile.
- Manual reordering / drag between board columns, multi-select, custom columns, full-text / transcript search (backend index; later). **Minimal client-side search (title / project / agent substring) and `Last activity` / `Title (A–Z)` sort for sidebar and board are IN scope** per design D4/D5/D16 (§4.1).
- Exact context percentage or window denominator; cost / billing computation.
- Auto-close / auto-archive of sessions; team sharing of transcripts (export is a local file the user chooses to share).

## 11. Owner decisions — CONFIRMED (lead on behalf of the owner, 2026-12-31; recorded on issue #8)

**Status: CONFIRMED 2026-12-31.** Lead, authorized by the owner to set the stage-1 definitions, confirmed **all six items below with the defaults written in this spec** (see the confirmation comment on issue #8). These are final for implementation and QA; no open product questions remain in §11.

1. **Board column order**: `Active → Idle → Done → Closed` (Active leftmost). Issue #8's original text listed `Idle / Active / Done / Closed`; the layout message listed Active first. Default taken: **Active first**.
2. **Right panel tabs**: one T3-style tabbed panel for `Files · Diff · Preview · Transcript` (Transcript preview as a tab too, instead of only in the export dialog). Confirm or move Transcript out of the panel.
3. **Closing a running session**: closes via `Stop and close` — stops the current turn, keeps partial output / changes, then moves to Closed; Reopen lands in `Done · Stopped`. Confirm (alternative: block Close while Active until the user stops first).
4. **Context estimate display**: text only — `≈ 42k tokens in context (estimate)` in Details / transcript header; **no progress bar and no percentage at all**. Confirm text-only is enough (owner previously said no exact percentage).
5. **Transcript formats**: normalized JSONL + self-contained HTML preview (no Markdown export in v0). Confirm.
6. **Running section scope**: sessions only in v0; rooms / bots (issue #9) join later through the same Active predicate. Confirm.

*Confirmed 2026-12-31 by lead on behalf of the owner — defaults above stand as written.*

## 12. Design doc alignment (D1–D18, lead decision 2026-12-31)

Builder's design research is merged on main: `docs/design/phase1-visibility-design.md` (PR #14). Lead accepted **D1–D18 per builder's recommendation**; the items that differ from or extend this spec are synced here:

| Decision | Alignment in this spec |
| --- | --- |
| **D11** rail width & sidebar collapse | Leftmost icon toolbar is **48px** (§4 diagram + table updated from 56px); sidebar collapses to a **56px icon strip via a 28px toggle** (no drag-resize in v0). |
| **D4 / D5 / D16** search & sort in scope | **Minimal client-side search** on both the sidebar and the board — case-insensitive substring over **session title, project name, and agent name**, no backend / no network request, `/` focus, `Esc` clear — plus board **sort** `Last activity` (default) / `Title (A–Z)`; now **in scope** (§4.1, §5, §9), superseding the earlier "search out of scope" line. |
| **D15** file viewer v0 | Files tab is a **plain mono text viewer — no syntax highlighting, no images, no SVG** (UTF-8 only, 1 MiB preview cap) (§8, §9); Preview tab renders text Markdown only and shows `Image not shown in preview: <path>` for images. |
| **D13** native agent logs | Export dialog checkbox is **disabled (greyed)** with the honest note `Native logs aren't available for this agent yet.`; no native files are attached in v0 (§6, §9). |
| **D8** context estimate placement | Text-only estimate also shown on **Active board cards** (`≈ 42k (estimate)`) beside cumulative tokens (§7). |
| D1, D2, D3, D6, D7, D10, D12, D14, D17, D18 | Already consistent with §1–§11 (column order, panel tabs, Stop and close, closedAt semantics, Done badges, subagent view placement, panel state memory, live-update transport, design-first gate, `Waiting for you` dormant/no inference). |
