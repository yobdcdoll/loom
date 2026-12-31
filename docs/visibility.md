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

## 4. Piece 2 — Session board

- **Entry**: a `Board` button in the sidebar header (next to "Add project"); opens as a main-area view (not a modal). Title `Board`; project filter dropdown `All projects ▾`; the chosen filter is remembered.
- **Columns**: `Active` → `Idle` → `Done` → `Closed`, each with a count; live-updating from the existing event stream (no manual refresh button).
- **Card** (fields fixed):
  - first line: session title (13/20 500, single-line truncate, tooltip full title) + status badge (`Running` / `Completed` / `Failed` / `Stopped` / `Incomplete` / `Not started` / `Waiting for you` / `Closed`);
  - second line: project name · agent + model (e.g. `loom · Claude Code · Opus 5.5`; model `default` if no explicit model);
  - third line: last activity relative time (`2m ago`, `just now`) · elapsed (sum of finished turn durations; while Active, live elapsed appended `0:42`) · cumulative tokens (`128.4k tokens`, or `—` when never reported);
  - Active cards add one line: current activity one-liner (`Running tests`, `Reading src/app.ts`, `Thinking`).
- **Card click** opens the session page. **Card menu** (`⋯` / right-click): `Open`, `Preview transcript`, `Export patch`, `Stop` (Active only), `Close` (non-active) / `Stop and close` (Active), `Reopen` (Closed).
- **Confirm copy**: Close → `Close this session? It moves to Closed and leaves the sidebar; you can reopen it anytime.` (buttons `Cancel` / `Close`). Stop and close → `Stop the running turn and close this session? Partial output and changes are kept.` (buttons `Cancel` / `Stop and close`).
- **Empty states** (English default): board with no sessions at all → `No sessions yet. Start one from a project.`; per column → Active `Nothing running.`, Idle `No sessions waiting.`, Done `No finished sessions yet.`, Closed `No closed sessions.`.
- Out of scope for the board in v0: drag between columns, search, multi-select, grouping by project inside a column (the filter covers project scope).

## 5. Piece 3 — Transcript preview & export

**Entry points**: session header `⋯ → Preview transcript` and `⋯ → Export transcript…`; same actions in the board card menu.

**Formats**
- **JSONL** (`.jsonl`, normalized): first line = `meta` record (`spec`: `loom-transcript/1`, `exportedAt`, `redaction`: `none` | `best-effort`, `includesNativeLogs`: true/false, `note`), then `session` record, then one `turn` record per turn, then `event` records in order. Each line is a standalone JSON object (UTF-8).
- **HTML preview** (`.html`, self-contained single file): inline CSS, no scripts required, no external resources or network requests; opens in any browser. Also used as the in-app **Preview transcript** view before exporting.
- **Optional native agent logs**: when the user ticks "Include raw native agent logs", LOOM copies the local agent session files (Claude Code / Codex session logs) verbatim into `native-logs/` next to the export and lists them in `meta.nativeLogs[]` with `raw: true, uncleaned: true`. **Off by default.**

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
  - `[ ] Include raw native agent logs (uncleaned; may contain more)` — default OFF; warning: `Raw native logs are not cleaned or redacted and can contain more than the transcript.`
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

## 6. Context usage display

Two numbers, two different confidence levels; both labeled where they appear.

| Number | Definition | Format | Where | Never |
| --- | --- | --- | --- | --- |
| **Cumulative tokens** | Sum of token usage reported by the agent across all finished turns of the session (input + output + cache tokens as reported). Reliable as reported; informational only, not a billing figure. | `<1,000` exact; `1,000–999,999` as `x.xk`; `≥ 1,000,000` as `x.xxM` (e.g. `128.4k tokens`). If some turns had no usage report: `128.4k tokens` with tooltip `2 of 5 turns did not report usage.` If no turn reported usage: `—` with tooltip `The agent did not report token usage.` | Board card line 3; session `⋯ → Details`; transcript header | Do not show `0` when unreported; do not add invented estimates. |
| **Current context (estimate)** | **Proxy** = the last reported request's input tokens (input + cache read + cache creation). Labeled as an estimate. | `≈ 42k tokens in context (estimate)` — always with `≈` and `(estimate)`. | Session `⋯ → Details`; session header details popover; transcript header | **No exact percentage, no `42k / 200k`, no progress bar with a percentage** — the window size is not exposed and varies by provider/model. Do not label it "context window used". |

Definitions to show in tooltips:
- Cumulative: `Cumulative tokens reported by the agent across N turns (input + output + cache, as reported). Informational only — not a bill.`
- Estimate: `Estimate from the last request's reported input tokens. The agent decides what actually fits in its window; system prompt, skills and MCP may add more. No exact percentage is available.`

The transcript records the same two numbers per turn (usage) and at session level (`usage.cumulative`, `usage.lastRequestContextEstimate`) with the same labels. If the agent (e.g. Codex) reports different fields, show only what it reports and keep the same estimate disclaimer.

## 7. Acceptance checks (QA, item by item)

- [ ] Running section: hidden when nothing is running; appears pinned at the top of the sidebar for runs in any project (including collapsed projects); count matches board Active; row shows project, title, agent/model, live elapsed, current activity; click opens the session; disappearing on turn end.
- [ ] Board columns: running session in **Active**; new/never-started or waiting-for-input session in **Idle**; completed → **Done · Completed**; failed → **Done · Failed**; user Stop → **Done · Stopped**; abnormal exit/unknown end → **Done · Incomplete**; only explicit Close moves to **Closed**; Reopen returns to the derived column (Done keeps sub-badge; never-ran → Idle).
- [ ] Board: Active → Done stays Active across an auto-sent queued turn (no Done flicker); columns are not drag-able; column order Active · Idle · Done · Closed; project filter works and persists; empty states match the copy deck.
- [ ] Close while running asks `Stop the running turn and close this session?`; partial output and changes remain visible after Reopen (Done · Stopped); Closed sessions are hidden from the sidebar tree by default.
- [ ] Context usage: cumulative shown as `128.4k tokens` style; missing usage shows `—` (never `0`); estimate always has `≈` and `(estimate)`; no percentage / denominator / percent progress bar anywhere in UI, board, preview, or exported HTML/JSONL.
- [ ] Transcript: Preview opens locally; Export writes HTML (self-contained: opens offline, no external requests) and JSONL; content includes session meta, per-turn user inputs (with queued/direct delivery), final output, tool calls/outputs, files, nested subagents by `parent_tool_use_id`, changed-files summary, usage, status, times; the "not the model's context" note is present in preview + both formats.
- [ ] Transcript safety: sensitive-content warning visible in export dialog; `Redact common secrets` is ON by default and masks a planted `sk-…` / `Bearer …` / `password=…` sample; dialog says best-effort; native logs OFF by default; toggling ON attaches `native-logs/` marked raw/uncleaned; 32 KB per-record truncation marker; 25 MB warning / 200 MB hard stop; nothing uploaded (network check).
- [ ] Language: all new copy is English by default and matches the copy strings in this document.

## 8. Out of scope (v0)

- Bot identity / group chat (issue #9), connectors, scheduling, auto-routing, remote/mobile.
- Manual reordering / drag between board columns, search, multi-select, custom columns.
- Exact context percentage or window denominator; cost / billing computation.
- Auto-close / auto-archive of sessions; team sharing of transcripts (export is a local file the user chooses to share).
