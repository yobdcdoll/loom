# Visibility slice 1 — sidebar "Running" section (issue #8)

Date: 2026-12-31 · Branch: `yobdcdoll/loom-slice1` (merged into `feat/visibility-slice1-running`) · Worktree: `D:\workspace\orca-workspace\loom\loom-slice1`

Evidence that the 272px left sidebar now has a pinned **Running** section under the
brand row and above the project tree, aggregating all currently active runs
across all projects (hidden when nothing is running). Generated with a local
fake/slow in-process adapter — **no real Claude or Codex calls** were made and
no generated data is committed.

## Screenshots

### Before (main baseline public assets, 2 active runs on the server)

| File | Viewport | What it shows |
| --- | --- | --- |
| `before/01-baseline-running-1280x800.png` | 1280×800 | Baseline sidebar (brand → Projects) with no Running section, even though the server has 2 active runs |
| `before/02-baseline-running-960x640.png` | 960×640 | Same baseline at 960×640 |

### After (feature branch, same fake active runs)

| File | Viewport | What it shows |
| --- | --- | --- |
| `after/01-empty-hidden-1280x800.png` | 1280×800 | No active runs → Running section is not rendered (no placeholder, no zero badge) |
| `after/02-empty-hidden-960x640.png` | 960×640 | Same hidden state at 960×640 |
| `after/03-running-1280x800.png` | 1280×800 | 2 active runs across 2 projects: count badge `2`, two 40px rows (title + live elapsed, project · agent/model · current activity), pulsing status dot |
| `after/04-running-960x640.png` | 960×640 | Same 2 rows at 960×640, no overflow |
| `after/05-running-many-1280x800.png` | 1280×800 | 4 active runs across 4 projects: section height capped at 171px (< 184px), list scrolls internally (140px client / 160px content), ≥ 3 rows visible |
| `after/06-running-light-1280x800.png` | 1280×800 | Light theme uses the shared `--text-muted` / `--accent*` / `--border-subtle` tokens; same layout |

Row content in `after/03-running-1280x800.png`:

- `Fix the failing test` · `0:00` — `loom-demo · Claude Code · Sonnet 4.5 · Running command…` (Claude Code activity `kind: command`)
- `Refactor the auth middleware` · `0:00` — `api-server · Codex · Default · Updating the auth middleware` (Codex `kind: message`; no model → `Default`)

Long secondary-line segments truncate with ellipsis; the full row text is in
the button tooltip (`title`) and per-segment tooltips.

## Layout self-check (`layout-metrics.json`)

Captured with `agent-browser` at 640×427 / 960×640 / 1280×800 / 1440×900:

| Scenario | Viewport | Doc horizontal overflow | Sidebar width / overflow | Running section | Rows | Section height | List client / scroll | Rows within sidebar |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| main baseline (`before`) | 1280×800 | 0px | 272 / none | absent | 0 | 0 | 0 / 0 | yes |
| main baseline (`before`) | 960×640 | 0px | 272 / none | absent | 0 | 0 | 0 / 0 | yes |
| empty | 640×427 | 0px | 640 (compact top strip) / none | hidden | 0 | 0 | 0 / 0 | yes |
| empty | 960×640 | 0px | 272 / none | hidden | 0 | 0 | 0 / 0 | yes |
| empty | 1280×800 | 0px | 272 / none | hidden | 0 | 0 | 0 / 0 | yes |
| empty | 1440×900 | 0px | 272 / none | hidden | 0 | 0 | 0 / 0 | yes |
| running (2) | 640×427 | 0px | 640 / none | shown, count 2 | 2 | 103 | 72 / 80 (scroll) | yes |
| running (2) | 960×640 | 0px | 272 / none | shown, count 2 | 2 | 111 | 80 / 80 | yes |
| running (2) | 1280×800 | 0px | 272 / none | shown, count 2 | 2 | 111 | 80 / 80 | yes |
| running (2) | 1440×900 | 0px | 272 / none | shown, count 2 | 2 | 111 | 80 / 80 | yes |
| many (4) | 640×427 | 0px | 640 / none | shown, count 4 | 4 | 103 | 72 / 160 (scroll) | yes |
| many (4) | 960×640 | 0px | 272 / none | shown, count 4 | 4 | 171 | 140 / 160 (scroll) | yes |
| many (4) | 1280×800 | 0px | 272 / none | shown, count 4 | 4 | 171 | 140 / 160 (scroll) | yes |
| many (4) | 1440×900 | 0px | 272 / none | shown, count 4 | 4 | 171 | 140 / 160 (scroll) | yes |

No horizontal overflow on the document or sidebar at any tested viewport; all
rows stay inside the sidebar column. The 640×427 layout keeps the existing
compact top-strip sidebar (`max-width: 760px` / `max-height: 560px`) with a
shortened Running list that scrolls internally.

## Interaction checks (`layout-metrics.json` → `interactions`)

- `ArrowDown` on the focused first row moves focus to index 1; `ArrowUp` moves
  back to index 0 (rows are native `<button>`s; Enter opens natively).
- `Enter` on the first row opens its session (`#session/ses_…`), switches to the
  session view (`#view-session` visible, title `Fix the failing test`) while the
  Running section stays live in the sidebar with both rows.

## Reproduce

```bash
# One-shot: starts demo-server per scenario, drives agent-browser, writes screenshots + layout-metrics.json.
node experiments/shell/visibility-slice1/capture.mjs

# Or run a single scenario manually (prints `LOOM_DEMO_READY {json}` with the URL):
node experiments/shell/visibility-slice1/demo-server.mjs --scenario running
node experiments/shell/visibility-slice1/demo-server.mjs --scenario empty
node experiments/shell/visibility-slice1/demo-server.mjs --scenario many
```

`demo-server.mjs` starts the real web server (`createWebServer` from
`src/web/server.js`, real public assets) with an in-process fake adapter whose
`runSession` stays running until aborted and emits one deterministic activity
event (`command`, `message`, `file_edit` or `thinking`) derived from a second
line in the goal. `capture.mjs` extracts the baseline `src/web/public/*` files
via `git show main:…` into a temp dir for the `before/` shots (`--public-dir`),
and removes all temp project/data dirs afterwards. Nothing under `data/` or
`projects/` is committed here.

## API / behavior summary (see `docs/architecture/boss-trial.md` §15)

- `GET /api/active-runs` → `{ runs: [{ runId, projectId, projectName, sessionId, sessionTitle, agentId, agentDisplayName, model, startedAt, lastActivity: { kind, summary, ts } | null }] }`, sorted by `startedAt` ascending, no goal/dir/command/output fields.
- `GET /api/active-runs/events` → `text/event-stream`, initial `event: snapshot` plus a new snapshot on every change, 15s `: ping` heartbeat; disconnect/shutdown unsubscribes and clears listeners.
- Frontend subscribes via `EventSource`, with a 2s `GET /api/active-runs` polling fallback when SSE is unavailable; finished runs disappear automatically; elapsed ticks every second; reduced-motion disables the pulse.
- Covered by `test/active-runs.test.js`, `test/active-runs-web.test.js` and the `visibility slice 1` case in `test/ui-static.test.js`.
