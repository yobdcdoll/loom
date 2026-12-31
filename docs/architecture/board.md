# Session board + four-region skeleton (issue #8 slice 3)

Status: implemented in slice 3 (English default UI, dark/light themes). Source:
`src/board.js`, `src/sessions.js`, `src/web/server.js`,
`src/web/public/board-model.js`, `src/web/public/index.html`,
`src/web/public/app.js`, `src/web/public/styles.css`. Tests:
`test/board.test.js`, `test/board-api.test.js`, `test/board-model.test.js`,
`test/board-ui.test.js`, `test/ui-static.test.js`. Evidence:
`experiments/shell/board/`.

This slice upgrades the page skeleton to four regions (D11) and adds a
Jira-style session board as a **main-area view** (not a modal). It does not
change the session/run model; the only additive field in `sessions.json` is
the optional `closedAt` (D6).

## 1. Skeleton (D11)

```
┌────┬────────────────────┬──────────────────────────────────┬──────────────┐
│rail│ sidebar (272px)    │ main area                        │ right panel  │
│48px│ search             │  Session view  ⇄  Board view     │ (session     │
│    │ Running (slice 1)  │  breadcrumb/timeline/composer    │  view only)  │
│    │ Projects → tree    │  or 4 board columns              │ 360–480px    │
└────┴────────────────────┴──────────────────────────────────┴──────────────┘
```

- **Rail (leftmost, 48px, `.rail` / `#rail`, `<nav aria-label="Primary">`)**:
  top to bottom: brand mark (`#rail-brand`, returns to Sessions), **Sessions**
  (`#rail-sessions`, list icon, the workspace/session view), **Board**
  (`#rail-board`, column icon), **Running count** (`#rail-running` with
  `#rail-running-count`, hidden when 0, label `Running, N session(s)`, jumps to
  the sidebar Running section), hidden reserved slots `#rail-bots` /
  `#rail-rooms` (`data-reserved="issue-9"`), spacer, **Sidebar toggle**
  (`#sidebar-toggle`, 32×32 hit area inside the rail) and **Settings** gear
  (`#settings-btn`, reuses the existing dialog). Icons are inline SVG from the
  shared sprite at 20px, stroke 1.5; active destination gets `--bg-selected`
  rounded fill + a 2px `--accent` left tick (`aria-current="page"`). All rail
  buttons are native `<button>`s with English `aria-label`/`title`; keyboard
  reachable in tab order.
- **Sidebar (`aside.sidebar`, 272px, collapsible)**:
  - `#sidebar-search`: 32px minimal search input (`Search projects & sessions`)
    with search icon and a 32×32 clear `×` button. Pure client-side; `/`
    focuses it (when focus is not in an editable field / dialog), `Esc` clears.
    Substring (case-insensitive) over **session title, project name and agent
    name**. Matching projects auto-expand; non-matching rows hide; a project
    name match shows all its open sessions; clearing restores the persisted
    `loom.expandedProjects` state. Empty state: `No projects or sessions match.`
    + `Clear filter`. Closed sessions stay hidden (D6).
  - `#running-section` (slice 1) unchanged and pinned directly under the search
    input; hidden when nothing is running.
  - `Projects` heading with the existing `#add-project-toggle` (`Add project`)
    and the unchanged `#project-list` tree. Closed sessions (`closedAt` set) are
    filtered out of the tree; they remain in the board's Closed column.
  - `#sidebar-toggle` collapses the sidebar completely (rail + main area only),
    remembered in `localStorage` (`loom.ui.sidebarCollapsed` = `'1'|'0'`);
    `aria-expanded` and label (`Collapse sidebar` / `Expand sidebar`) update.
  - No brand row in the sidebar (brand lives at the top of the rail).
- **Main area**: switches between the existing views and the new
  `#view-board`. The toolbar is the single top-level view switcher; switching
  Sessions ↔ Board changes **only the main area** — the sidebar, Running
  section, selected project/session, the open session DOM and its per-run SSE
  connection are kept. `loom.ui.view` remembers `'board'` / `'sessions'`.
  - `Sessions` restores the last non-board view (`session`, `project`,
    `new-session`, `run`, `unassigned`); if the app booted directly on Board
    with a saved session it opens that session on return.
  - Clicking a board card opens that session in the Sessions view
    (`openSession`), expands/highlights the project in the sidebar, persists
    `loom.selectedSession`, and replaces the hash with `#session/<id>`.
  - The Board view is full-width and does **not** render the right tool panel
    (`#right-panel` belongs to `#view-session`). A card menu `View diff` opens
    the session and the right panel's Diff tab.
  - The session top bar keeps its existing `Project / Session title` breadcrumb;
    the slice-5 subagent view switch now uses `#session-view-slot` (shown only
    when the session has subagents; see `docs/architecture/subagent-view.md`).
- **Right panel (slice 4)** is unchanged and stays inside the Session view.
  Its max inline width calculation now subtracts the rail width too, so the
  inline panel still leaves the center about 360px.
- **Responsive**: the rail stays 48px on all widths. At ≤760px the sidebar
  becomes the existing compact top strip inside `.shell-body` (above the main
  area, max 34vh) while the rail stays on the left; no horizontal page
  overflow at 640×427.
- **Keyboard**: `/` focuses the board search in Board view and the sidebar
  search elsewhere; `Esc` in either search input clears it; `Ctrl/⌘+B` still
  toggles the right panel in Session view. Existing shortcuts unchanged.

### Search scope (D4 / D5 / D16)

Two separate inputs, both pure client-side (no request, no backend search, no
transcript/full-text index):

| Input | Filters | Persistence |
| --- | --- | --- |
| `#sidebar-search` | The sidebar project→session tree (title / project / agent substring; closed sessions stay hidden) | not persisted |
| `#board-search` | Cards in all four board columns (title / project / agent substring); column counts show filtered counts; combined with the project filter | query not persisted |

The board header also has `#board-project-filter` (`All projects ▾`) and
`#board-sort` (`Sort: Last activity` default / `Sort: Title (A–Z)`); both are
client-side, applied within each column, and remembered in `loom.ui.board`
(`{ projectFilter, sort }`). Manual dropdown choices are the only project
filter; the sidebar tree selection does not override them in v0. The board
fetches all cards from `GET /api/board` once (and on poll) and applies the
project filter, search and sort client-side. The endpoint still supports an
optional `?projectId=` for API consumers/tests.

## 2. Board UI

- Entry: `#rail-board` (the leftmost toolbar Board icon). Header: title
  `Board`, live `N active` text (count of visible Active cards), project
  filter, search, sort. Board empty states:
  - no sessions at all: `No sessions yet. Start one from a project.`
  - filters/search match nothing: `No sessions match.` + `Clear search and filters`
  - per column (empty, unfiltered): Active `Nothing running.`, Idle
    `No sessions waiting.`, Done `No finished sessions yet.`, Closed
    `No closed sessions.`
  - per column while filtering: `No matching sessions.`
- **Columns (fixed order, left → right): `Active → Idle → Done → Closed`**
  (D1, Active leftmost). Each column shows its English name and filtered card
  count; columns are derived, never set by hand — **no drag-and-drop, no custom
  columns, no swimlanes, no multi-select**.
- **Layout**: at ≥1200px viewport the four columns sit side by side in the
  main area; below 1200px (which covers the spec's `<960px` requirement) the
  four columns become a **horizontally scrolling strip inside the board area**
  (240px columns). The page itself never scrolls horizontally (640×427
  verified in evidence). Each column body scrolls vertically on its own.
- **Card fields**:
  1. Title (13/20, 500, single-line ellipsis with full `title` tooltip) +
     status badge pill.
  2. `project · agent · model` (reported real model when known; `Default`
     otherwise; single-line ellipsis with full tooltip).
  3. `last activity relative time · cumulative elapsed · cumulative tokens`
     (e.g. `2m ago · 1m 12s · 128.4k tokens`; tokens show `—` when never
     reported, never `0`; elapsed shows `—` for a never-run card).
  4. Active cards only: pulsing dot + one-line current activity from the
     active-runs summary (fallback `Working…`), live running clock `0:42`
     ticking every second, and the text-only context estimate
     `≈ 42k (~ est.)` when a last-request usage was reported. The estimate
     always carries `≈` and `~ est.`; **no percentage, no denominator, no
     progress bar** (D8/D18). Cumulative tokens stay on all cards.
- **Badge copy (English, from `docs/visibility.md`)**:

  | API `state` | API `statusBadge` | Column | UI pill | Tone token |
  | --- | --- | --- | --- | --- |
  | `active` | `running` | Active | `Running` (+ pulsing dot) | accent |
  | `idle` | `never_run` | Idle | `Not started` | neutral |
  | `done` | `succeeded` | Done | `Completed` | success |
  | `done` | `failed` | Done | `Failed` | danger |
  | `done` | `cancelled` | Done | `Stopped` | neutral |
  | `done` | `incomplete` | Done | `Incomplete` | danger outline |
  | `closed` | (underlying outcome kept) | Closed | `Closed` | neutral |

  `cancelled` is the API enum for user stop; the UI word is `Stopped`.
  `Waiting for you` is dormant in v0 (no structured question signal is
  emitted; never inferred, D18).
- **Card interactions**:
  - Click the card (the full-width card button) or menu `Open` → open the
    session in Sessions view.
  - Card menu `⋯` (`aria-label="Session actions: <title>"`):
    `Open`, `View diff`, and per state — Active: `Stop`, `Stop and close`;
    Idle/Done: `Close`; Closed: `Reopen`. The menu is an absolutely positioned
    popover (`position: fixed` computed from the trigger) so it is not clipped
    by the scrolling column body.
  - Confirm dialogs (modal `<dialog id="board-confirm-dialog">`, focus trapped,
    Cancel/Close/Esc/backdrop cancel): Close message
    `Close this session? It moves to Closed and leaves the sidebar; you can reopen it anytime.`
    (buttons `Cancel` / `Close`); Stop and close message
    `Stop the running turn and close this session? Partial output and changes are kept.`
    (buttons `Cancel` / `Stop and close`); Stop message
    `Stop the running turn? Partial output and changes are kept; the session stays in Done.`
  - Feedback: `#board-status` `role="status"` banner in the header:
    `Session closed.`, `Stopped the running turn and closed the session.`,
    `Session reopened.`, `Stopped the running turn.`; errors are plain English:
    `This session is still running. Choose Stop and close to stop it and close it.`,
    `Session not found. It may have been deleted.`,
    `Could not save the change. Make sure the local service is still running and try again.`,
    `Could not reach the local service. Make sure LOOM is still running and try again.`
  - After a successful action the board and the sidebar are refreshed; if the
    affected session is currently open in Session view, its header/closedAt
    state is refreshed without reopening the SSE stream.
  - Reopen has no confirmation (non-destructive).
- **Accessibility**: cards are native buttons inside `<article>`; column
  headers are `<h3>` labelled sections (`aria-labelledby`); the menu uses the
  existing `details.menu` pattern; focus ring uses `--focus-ring`; pulsing dots
  are disabled under `prefers-reduced-motion: reduce`; interactive board
  controls and card menu buttons are ≥32px.
- **Rendering performance**: the board DOM is rebuilt only when the cards JSON
  changes (`state.board.signature`); otherwise only header counts/relative
  times/live clocks update. Live clocks and relative timestamps are ticked by a
  1s client timer that only touches text nodes under `#board-columns`.

## 3. State derivation (single source of truth)

`src/board.js` (`deriveSessionCard`) computes the card `state` and
`statusBadge` on the server so the board, the sidebar Running section and the
session page never disagree.

**Precedence**: `closedAt` (non-empty ISO string) → `closed`; else active run
hub (a `runs` entry in the server's in-memory `runs` map that is not finished,
the same predicate as `sessionSummaryView().running` and `/api/active-runs`) →
`active`; else `runs.length === 0` → `idle`; else `done`.

| Input | `state` | `statusBadge` | Notes |
| --- | --- | --- | --- |
| No runs, not closed | `idle` | `never_run` | never started its first turn |
| An active run hub for this session | `active` | `running` | includes the stopping window until the process exits (unless closed) |
| Last finished run `succeeded` | `done` | `succeeded` | normal end |
| Last finished run `failed` | `done` | `failed` | `errorCode` exposes only `summary.error.code`, never the message |
| Last finished run `cancelled` (or legacy `budget_exceeded`) | `done` | `cancelled` | UI `Stopped` |
| Last run `incomplete` / no terminal event / summary `status` queued/running without an active hub | `done` | `incomplete` | stays in Done (D7) |
| Session record exists but the run log is missing (`summary === null`) | `done` | `incomplete` | `lastRunStatus: "missing"` |
| `closedAt` set, active run still stopping (Stop and close) | `closed` | `cancelled` | Closed wins; `active` omitted |
| `closedAt` set, last outcome `succeeded` / `failed` / `cancelled` / `incomplete` | `closed` | same outcome | Reopen returns to Done with the same sub-badge |
| `closedAt` set, never ran | `closed` | `never_run` | Reopen returns to Idle · Not started |
| `closedAt` set, then cleared (Reopen) | derived as above without close | | `done` if any finished run, else `idle`; active runs stay active |

Aggregation rules:
- **Cumulative tokens** (`cumulativeTokens: { input, output, total } | null`):
  sum over **finished** turns (terminal replay summaries) of the agent-reported
  usage normalized with `normalizeUsage` from `src/transcript.js` (Claude:
  input + output + cache read + cache creation; Codex: `total_tokens` =
  input + output, context = input). `null` when no turn reported usage (the UI
  shows `—`). The currently running turn is excluded. Informational only, not a
  bill.
- **Elapsed** (`elapsedMs`): sum of `durationMs` of finished turns; `0` when
  none. The Active live clock uses `active.startedAt` (`run.started` time from
  the active-runs registry) and is computed client-side from the clock.
- **Context estimate** (`active.lastRequestContextTokens` on Active cards): the
  latest reported request's input + cache read + cache creation (Codex: input
  incl. cached), taken from the active run's in-memory `agent.activity{kind:
  'status'}` usage when present, otherwise from the last finished turn that
  reported usage. Rendered text-only as `≈ 42k (~ est.)` with a tooltip
  explaining the proxy. Never a percentage or progress bar.

## 4. Data and HTTP API contract

### 4.1 `sessions.json` — additive `closedAt` (D6)

- Optional field `closedAt: string | null` (ISO timestamp or `null`; missing is
  read as `null`). `validateSession` accepts `undefined`/`null`/a parseable ISO
  string and rejects any other type or an unparseable string as
  `SESSION_STORE_CORRUPT`; the store is never silently cleared. Old stores load
  unchanged. Version stays `1`.
- `createSession` initializes `closedAt: null`. `PATCH /api/sessions/:id` still
  only edits `title` / `model` and never changes `closedAt`.
- **Unknown-field round-trip**: unknown top-level keys on the store object and
  unknown keys on a session object are preserved across every read-modify-write
  (`create`, `update`, `appendSessionRun`, `updateSessionRun`, `close`,
  `reopen`, `rename`). This is the #9 forward-compatibility prerequisite
  (e.g. future `botId`).

### 4.2 Close / Reopen

`POST /api/sessions/:id/close` body `{ stop?: boolean }`

- No active run: sets `closedAt` to the current ISO time; returns `200
  { session, closing: false, activeRunId: null }`. `updatedAt` is not changed.
- Active run and `stop` omitted/false: `409 { error, code: "SESSION_RUNNING",
  activeRunId }`; nothing is closed.
- Active run and `stop: true` (D3 **Stop and close**): abort the active run
  through the same `hub.controller.abort('user-cancelled')` path as
  `POST /api/runs/:id/cancel`, then set `closedAt`; returns `200
  { session, closing: true, activeRunId }`. The run finishes as `cancelled`,
  partial events are kept on disk, and the session is immediately in Closed.
  Reopen later lands in Done · Stopped.
- Idempotent: closing an already-closed session returns `200` with the first
  `closedAt` preserved. `stop` must be a boolean (`400 INVALID_STOP`
  otherwise); missing/unknown session → `404 SESSION_NOT_FOUND`; non-POST →
  `405 METHOD_NOT_ALLOWED`.

`POST /api/sessions/:id/reopen`

- Clears `closedAt` to `null`; returns `200 { session }`. Idempotent. The
  derived column after reopening follows the state table (Done with the same
  outcome badge, or Idle · Not started if the session never ran; an active run
  stays Active). Unknown session → `404 SESSION_NOT_FOUND`.

`GET /api/sessions/:id` and `GET /api/projects/:id/sessions` include the
additive `closedAt` field.

### 4.3 `GET /api/board?projectId=<id>` (read-only)

`projectId` is optional; `all`/empty means all projects. Unknown project ids
simply produce zero cards. Method other than GET → `405 METHOD_NOT_ALLOWED`.
No CORS headers are added.

```jsonc
{
  "generatedAt": "2026-12-31T12:00:00.000Z",
  "columns": ["active", "idle", "done", "closed"],
  "cards": [{
    "sessionId": "ses_…",
    "projectId": "prj_…",
    "projectName": "Loom Demo",
    "title": "Fix slugify edge cases",
    "agentId": "claude-code",
    "agentDisplayName": "Claude Code",
    "model": "claude-opus-5-5",          // reported summary model first, else session.model, else null
    "permission": "default",
    "state": "active",                    // active | idle | done | closed
    "statusBadge": "running",             // running | never_run | succeeded | failed | cancelled | incomplete
    "lastRunId": "run_…",
    "lastRunStatus": "running",           // run status or "missing" / null when never ran
    "errorCode": null,                    // summary.error.code only (never the message)
    "lastActivity": { "ts": "…", "summary": "Running command…" }, // summary only on active cards; null possible
    "startedAt": "…",                     // first run started/queued time, else session.createdAt
    "updatedAt": "…",
    "createdAt": "…",
    "turnCount": 1,
    "closedAt": null,
    "cumulativeTokens": null,             // { input, output, total } or null
    "elapsedMs": 0,
    "active": {                           // present only when state === "active"
      "runId": "run_…",
      "startedAt": "…",
      "currentActivity": { "summary": "Running command…", "ts": "…" }, // or null
      "lastRequestContextTokens": 42200   // omitted when no usage reported
    }
  }],
  "counts": { "active": 1, "idle": 1, "done": 5, "closed": 2 },
  "total": 9,
  "limit": 500,
  "truncated": false
}
```

- **Read-only**: no mutation, no goal text, final text, command output, file
  content or error message is included. `title` is the session title only.
- **Cap**: at most `500` sessions per response (`limit: 500`; `truncated:
  true` when more exist). Cards are returned in `listSessions` order (newest
  `updatedAt` first); the client sorts within columns.
- **Performance / caching**: the board reads `sessions.json` once per request
  and reuses the server's in-memory run hubs for active runs. Finished run
  summaries are cached per run id keyed on `events.jsonl` mtime + size
  (`diskSummaryCache`), so polling does not re-read or re-replay event logs
  unless a log changed; the cache is bounded (cleared above 2000 entries) and
  evicts correctly when a log is rewritten. The 100-session synthetic
  benchmark in `test/board-api.test.js` runs warm `GET /api/board` at a median
  of a few milliseconds (≈3–4 ms on the dev machine, asserted < 300 ms);
  evidence records the capture fixture timing (median ≈2 ms) and response
  bytes. `activeRunUsage` scans the active run's in-memory events backwards for
  the latest status usage — no disk read.

## 5. Polling and client live updates (D14)

- Board view polls `GET /api/board` every **2s** while visible. The interval
  skips ticks when `document.hidden` is true, and a `visibilitychange` listener
  refreshes immediately when the tab becomes visible again (in Board view).
  Session view keeps its existing per-run SSE stream; there is no board SSE.
- Entering Board starts the poll + 1s client clock timer and fetches
  immediately; leaving Board (rail Sessions, card click, etc.) stops both. The
  session's SSE connection is not closed when switching to Board.
- Relative times and live clocks are updated client-side; the 2s poll refreshes
  card state (state transitions show within ≤2s + one poll).
- Card DOM is only rebuilt when the cards JSON signature changes, keeping
  100+ card boards light during polling.

## 6. Persistence (`localStorage`, browser-only)

| Key | Values | Notes |
| --- | --- | --- |
| `loom.ui.view` | `'sessions'` / `'board'` | last main-area view; restored on boot (hash `#board` also works) |
| `loom.ui.sidebarCollapsed` | `'1'` / `'0'` | sidebar collapsed state |
| `loom.ui.board` | `{ projectFilter, sort }` | board project filter + sort; invalid values fall back to `all` / `activity` |
| `loom.expandedProjects`, `loom.selectedProject`, `loom.selectedSession` | existing | unchanged |

All reads/writes are wrapped in try/catch; storage failure falls back to
defaults. Nothing board-related is written to the server data directory except
`closedAt`.

## 7. Limits / out of scope (v0)

- No drag between columns, no multi-select, no custom columns / swimlanes /
  saved views, no inline rename, no auto-close or auto-archive.
- No backend search, no full-text/transcript search, no sidebar→board project
  filter sync (project filter is the dropdown; search inputs are separate but
  both client-side substring over title/project/agent).
- `Waiting for you` is not rendered (dormant, D18); no inference from text.
- Board cards do not offer `Preview transcript` / `Export patch` in this slice
  (those remain on the session page/right panel; `View diff` opens the right
  panel's Diff tab). No subagent view (slice 5) — only the reserved slot in
  the session top bar and the hidden rail slots for #9.

## 8. Tests and evidence

- `test/board.test.js`: pure state matrix (Active / Idle / Done outcome
  buttons / Closed / Stop-and-close), token + elapsed aggregation, context
  estimate fallback, badge/count helpers, sessions `closedAt` validation and
  close/reopen idempotency, unknown top-level/session field round-trip.
- `test/board-api.test.js`: `/api/board` shape, state matrix, project filter,
  no goal/final/error-text leak, no CORS, read-only 405, mtime cache
  invalidation, active card (activity, context estimate), close 409 while
  running, Stop and close cancels the run + keeps events + Reopen → Done ·
  Stopped, Close on Done/Idle + idempotency, errors, 100-session synthetic
  benchmark, `closedAt` in session detail/list.
- `test/board-model.test.js`: formatting (`128.4k tokens`, `—`, `≈ 42k (~ est.)`,
  live clock, relative time), search/filter/sort/group, column order/counts,
  empty copy, prefs/sidebar/view persistence.
- `test/board-ui.test.js` + `test/ui-static.test.js`: markup, rail/sidebar
  structure, ARIA, English copy, CSS widths/tokens/reduced motion, static
  wiring, routes, docs.
- Evidence: `experiments/shell/board/` (`README.md`, `demo-server.mjs`,
  `capture.mjs`, `ui/*.png` at 1280×800, 1440×900, 960×640, 640×427,
  `layout-metrics.json` with overflow / target size / contrast / API timing /
  interaction facts). Synthetic data only; no real Claude/Codex calls.
