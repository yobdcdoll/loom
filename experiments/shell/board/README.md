# Visibility slice 3 — session board + four-region skeleton (issue #8)

Date: 2026-12-31 · Worker branch: `yobdcdoll/loom-slice3` · Feature branch target:
`feat/board-skeleton`.

Everything here is generated from a **deterministic synthetic fixture**
(`demo-server.mjs`: two projects, archived run event logs for succeeded /
failed / cancelled / incomplete turns, a closed session with a finished turn, a
closed never-run session, and one live Active turn produced by a local slow
fake adapter that emits a command activity + status usage and waits for
abort). **No real Claude or Codex calls were made.** The demo server is the
real `createWebServer` + real public assets; the browser is driven by the local
`agent-browser` CLI.

## Reproduce

```bash
# 1. Screenshots + layout/interaction/API/contrast metrics (starts
#    demo-server.mjs as a child, drives agent-browser at 1280×800, 1440×900,
#    960×640, 640×427)
node experiments/shell/board/capture.mjs

# 2. Tests (board state/API/model/UI + sessions store)
node --test test/board.test.js test/board-api.test.js test/board-model.test.js test/board-ui.test.js
node --test "test/*.test.js"
```

Temporary data lives under the OS temp directory and is removed when the demo
server exits.

## Files

| Path | What it is |
| --- | --- |
| `demo-server.mjs` | Evidence server: synthetic projects/sessions/run logs + slow fake active adapter; prints `LOOM_DEMO_READY {url,…}`. |
| `capture.mjs` | Starts the demo server, drives agent-browser, asserts layout/behaviour/contrast/API guarantees, writes `ui/*.png` and `layout-metrics.json`. |
| `ui/01-board-default-1280x800.png` | Board view at 1280×800: 48px rail + 272px sidebar + 4 columns Active · Idle · Done · Closed (counts 1 / 1 / 5 / 2). |
| `ui/02-board-active-card-1280x800.png` | Active card after 2s: pulsing dot, `Running command…`, live clock ticking, `≈ 42.2k (~ est.)` context estimate (no bar/percentage). |
| `ui/03-board-reopen-1280x800.png` | Reopen a Closed session → Done · Completed with `Session reopened.` feedback. |
| `ui/04-board-close-confirm-1280x800.png` | Close a Done session: confirm dialog with exact copy (`Close this session? It moves to Closed and leaves the sidebar; you can reopen it anytime.`). |
| `ui/05-board-closed-1280x800.png` | After Close: card in Closed column with `Closed` badge, sidebar tree refreshed, `Session closed.` feedback. |
| `ui/06-board-search-filter-1280x800.png` | Client-side search `codex` (title/project/agent substring): 2 cards in Done, other columns show `No matching sessions.`, header `0 active`. |
| `ui/07-sidebar-search-1280x800.png` | Sidebar search `garden`: only the matching project + its open sessions; closed sessions stay hidden. |
| `ui/08-sidebar-collapsed-1280x800.png` | Sidebar collapsed (`loom.ui.sidebarCollapsed = '1'`): rail + main only; toggle label flips. |
| `ui/09-sessions-view-1280x800.png` | Board card click opens Sessions view: breadcrumb, turns, composer visible; right panel stays closed; rail Sessions active. |
| `ui/10-stop-and-close-confirm-1280x800.png` | Active card menu `Stop and close`: exact confirm copy (`Stop the running turn and close this session? Partial output and changes are kept.`). |
| `ui/11-after-stop-close-1280x800.png` | After Stop and close: active run cancelled, card in Closed (Closed badge), Active 0, Running hidden. |
| `ui/12-board-light-1280x800.png` | Light theme spot check (shared tokens). |
| `ui/13-board-1440x900.png` | 1440×900: 4 columns 263px wide side by side. |
| `ui/14-board-960x640.png` | 960×640: columns become an inner horizontal scroll strip (240px columns), no page overflow. |
| `ui/15-board-640x427.png` | 640×427: sidebar becomes the existing top strip, rail stays left, board scrolls horizontally inside its container. |
| `ui/16-board-640x427-sidebar-collapsed.png` | 640×427 with the sidebar collapsed. |
| `board-sample.json` | Static sample of the `GET /api/board` response for the synthetic fixture (states across all four columns; no goal/final text). |
| `layout-metrics.json` | Viewport rects, overflow, target sizes, contrast ratios (dark + light), interaction facts, page/console errors, `/api/board` timings. |

## Measured results (from `layout-metrics.json`)

- **Skeleton**: rail 48px at every viewport; sidebar 272px at 1280×800, 1440×900, 960×640; at 640×427 the sidebar is the existing 592px-wide top strip and the rail stays 48px on the left. Collapsed sidebar: hidden, rail stays 48px, main expands, `loom.ui.sidebarCollapsed === '1'`.
- **Columns**: order `Active > Idle > Done > Closed` at all viewports; 4 side-by-side at 1280 (223px each) and 1440 (263px each); at 960 and 640 the four columns are a 240px horizontal strip scrolled inside `#board-columns`.
- **No horizontal page overflow**: `docHorizontalOverflowPx === 0` at 1280×800, 1440×900, 960×640, 640×427, and 640×427 collapsed; `boardScrollableX` true only in the strip layouts.
- **Targets ≥ 32px**: every measured interactive control (rail buttons, board selects/input, card open button, card menu button) is ≥ 32×32; zero small targets found at every viewport.
- **Contrast**: 27 text/background pairs measured across dark and light themes; minimum ratio **4.97:1** (light-theme neutral badge `Closed` / `Not started`), all ≥ 4.5:1. Text pairs include card title 15.4–17.6, meta 5.2–6.1, context estimate 5.2, badge tones 5.0–7.8, live elapsed 8.5, board title 16+.
- **Active card**: `Running command…` activity, live elapsed ticks between captures (`0:00` → `0:02`), context estimate `≈ 42.2k (~ est.)`; card HTML contains no progress bar and no percentage width.
- **Reopen / Close / Stop and close**: reopened `Archive old release notes` moved Closed → Done with `Completed` badge; closed `Refactor build pipeline` moved Done → Closed with `Closed` badge and updated counts (active 0 / idle 1 / done 5 / closed 3); `Stop and close` cancelled the active run (`GET /api/runs/:id` → `cancelled`), moved the card to Closed, removed it from Running (`runningSectionHidden === true`, `railRunningHidden === true`), and kept partial run events.
- **Search**: typing `codex` filtered 9 cards to 2 with **no additional `/api/board` request** during the input window (`5 → 5` resource entries after the poll had already run); matched title and agent name. Empty state `No sessions match.` with clear action. Sidebar search `garden` shows only `Garden App` and its 2 open sessions (`Draft launch checklist`, closed, stays hidden); empty state `No projects or sessions match.` + `Clear filter`.
- **Sort / filter**: project filter `Garden App` shows only its 3 cards; `Title (A–Z)` sorts Done titles alphabetically; `loom.ui.board` persisted `{ projectFilter: 'all', sort: 'title' }` while testing.
- **Board ↔ Sessions**: clicking `Fix slugify edge cases` opened `#session/ses_…fix001`, Sessions rail active, composer visible, right panel hidden (default), sidebar tree selected session highlighted, no horizontal overflow. Rail Board restored the board (9 cards) while keeping the selected session state.
- **`/api/board` timing**: 9 synthetic sessions, response 5,816 bytes; 5 sequential fetches `[3.5, 2.0, 1.6, 1.6, 1.8]` ms — median **1.8 ms**, max 3.5 ms. The 100-session synthetic benchmark in `test/board-api.test.js` reports median ≈3–4 ms with the mtime/size summary cache warm (asserted < 300 ms; docs target < 100 ms).
- **Errors**: `pageErrors === ''`, `console === ''`.
