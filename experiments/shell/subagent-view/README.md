# LOOM slice 5 — subagent read-only view + Main ↔ subagent breadcrumb (issue #11)

Date: 2026-12-31 · Worker branch: `yobdcdoll/loom-slice5` · Feature branch target:
`feat/subagent-view`.

Everything here is generated from a **deterministic synthetic fixture**
(`synthetic-data/`: one Claude session with 2 turns / 5 subagents — two in Turn 1,
three in Turn 2 including a nested subagent via `parentToolUseId` and a
background subagent — plus one Codex session with no subagent events) and a
fake in-process SDK adapter (`demo-server.mjs`) that streams a live subagent run
inside the real `createWebServer` + real public assets. **No real Claude or
Codex calls were made.** The browser is driven by the local `agent-browser` CLI.

## Reproduce

```bash
# 1. Regenerate synthetic session data (optional; already committed)
node experiments/shell/subagent-view/make-synthetic-data.mjs

# 2. Screenshots + behaviour/layout/contrast metrics (starts demo-server.mjs as
#    a child; drives agent-browser at 1280×800 and 960×640 + a light-theme pass)
node experiments/shell/subagent-view/capture.mjs

# 3. Tests (model, live SSE vs replay via real server, static UI contract)
node --test test/subagent-model.test.js test/subagent-view.test.js test/ui-static.test.js
node --test "test/*.test.js"
```

Temporary data lives under the OS temp directory and is removed when the demo
server exits. `synthetic-data/` holds the committed fixture (`projects.json`,
`sessions.json`, `runs/<run>/events.jsonl`, `meta.json`); project directory
placeholders (`__PROJECT_DIR__`, `__CODEX_PROJECT_DIR__`) are replaced with a
temp directory at server start.

## Files

| Path | What it is |
| --- | --- |
| `synthetic-data/` | Deterministic fixture: 2-turn Claude session (`Fix slugify edge cases`) with 5 subagents (Explore/Plan, nested, background) + Codex session with no subagent events. |
| `make-synthetic-data.mjs` | Generator for `synthetic-data/` (events use the real LOOM v1 vocabulary: `agent.activity` kind `subagent`/`tool_result`, `parentToolUseId`, `toolUseId`, `ts`). |
| `demo-server.mjs` | Evidence server: real server + fixture copy + fake SDK adapter streaming a live run (`Explore` running → completed, then `Plan`); prints `LOOM_DEMO_READY {json}`. |
| `capture.mjs` | Starts the demo server, drives agent-browser, asserts the core guarantees, writes `ui/*.png` and `layout-metrics.json`. |
| `ui/01-history-main-entries-1280x800.png` | History replay, Main view: Turn 1 entries `Explore · Search files related to slugify · 4 steps · 1 command · Completed · 5s` and `Plan · Plan the slugify fix · 2 steps · Completed · 4s`; breadcrumb shows `Subagent Demo / Fix slugify edge cases › Main › Subagents (5)`. |
| `ui/02-history-subagent-view-1280x800.png` | Click entry → read-only subagent view replaces Main: title/status/duration/origin, task prompt, collapsed work group, returned result (Markdown), one-shot notice bar pinned at the bottom, `Back to Main`; no composer/tray/Stop. |
| `ui/03-subagent-view-expanded-1280x800.png` | Same view with the work group + `ls tests` command output expanded (mono output + Copy output). |
| `ui/04-subagent-dropdown-1280x800.png` | Breadcrumb dropdown: `Main session` + `Turn 1` / `Turn 2` groups, nested `Plan · Draft fix plan` indented, `Background` chip on `Explore · Check changelog`, current option highlighted. |
| `ui/05-nested-subagent-breadcrumb-1280x800.png` | Nested subagent view: chain `Main › Explore · Audit CLI entry p… › Plan · Draft fix plan` (ancestor crumb clickable), `Turn 2`, `2s`. |
| `ui/06-back-to-main-1280x800.png` | Back to Main: main timeline, expanded process rows, composer and saved draft (`draft follow-up after review`) restored; scroll position restored (40 → 40). |
| `ui/07-main-breadcrumb-dropdown-1280x800.png` | Main-mode breadcrumb dropdown (`Subagents (5)`), closes on Esc with focus returned to the trigger. |
| `ui/08-codex-no-entry-1280x800.png` | Codex session: no subagent entry, no breadcrumb slot, no fabricated view; normal composer/timeline. |
| `ui/09-live-main-running-1280x800.png` | Live run (SSE): Main view shows the running subagent entry (`Running`). |
| `ui/10-live-subagent-running-1280x800.png` | Live running subagent view: `Running` badge + spinner, live clock, work group expanded while streaming, read-only notice, no composer/tray/Stop. |
| `ui/11-live-subagent-completed-1280x800.png` | Same live view after SSE completion: `Completed · 2s`, result block updated, expanded work group preserved across SSE re-renders. |
| `ui/12-live-replay-subagent-1280x800.png` | After page reload (history replay) the same subagent view shows the same title/status/result/counts/step count as the live run. |
| `ui/13-history-main-entries-960x640.png` | 960×640 history Main view with entries + breadcrumb; no horizontal overflow. |
| `ui/14-history-subagent-view-960x640.png` | 960×640 subagent view (read-only, notice wraps, targets ≥ 32px, no overflow). |
| `ui/15-subagent-dropdown-960x640.png` | 960×640 dropdown (nested indent, background chip, status/duration). |
| `ui/16-light-subagent-view-1280x800.png` | Light theme spot check (`html[data-theme="light"]`) of the subagent view. |
| `layout-metrics.json` | Measured DOM/behaviour facts: entries, read-only checks, breadcrumb/menu contents, live vs replay equality, scroll/draft restore, layout/overflow, target sizes, contrast ratios, page/console errors. |

## Measured results (from `layout-metrics.json`)

- **Entry & read-only contract (1280×800, history)**: Main view shows 4 top-level subagent entries across 2 turns (Turn 2's nested `Plan · Draft fix plan` is inside its parent's view); entries expose label, step/command counts, status chip and duration. Clicking an entry sets `body[data-session-mode="subagent"]`; `.session-dock` `display: none`, composer hidden, queue tray hidden, `#session-stop-btn` hidden, main `#session-turns` and `.session-head` hidden, `#subagent-view` contains **0** `textarea/input/form` controls and only `Back to Main` + file-link/copy-output buttons. The one-shot notice text is exactly the `docs/experience.md` sentence and is visible at the bottom of the viewport.
- **Header/body/result**: `Explore · Search files related to slugify` · `Completed` · `5s` · `Turn 1 · Claude Code` · `4 steps · 1 command`; task prompt shown (2 lines → open); work group collapsed by default; `ls tests` command output monospace; `Subagent result` open by default with Markdown-rendered returned result (`Found the slugify implementation and tests…`); no raw HTML/script nodes inside the result.
- **Breadcrumb & menu**: hidden (`slotHidden === true`) for the Codex session; shown with `Main › Subagents (5)` in Main mode and `Main › <label>` in the subagent view; nested chain has clickable ancestor crumb; dropdown lists `Main session` + 6 options in `Turn 1` / `Turn 2` groups (nested indent, `Background` chip, status + duration); Esc closes and restores focus to the trigger; options are ≥ 32px tall.
- **State preservation**: composer draft `draft follow-up after review` and main scroll (`40` → `40`) restored after returning to Main; both turns' expanded process state intact; re-entering the same subagent keeps expanded work group/result state (`subagentOpen` keyed by `runId:toolUseId`).
- **Live → replay equality**: fake adapter streamed `Explore` (`Running` badge + spinner, live clock, results appended live; expanded work group preserved) then `Plan`; after completion + reload the replayed view matches the live view exactly (title, status `Completed`, `2s`, result text, counts and rendered process items). Live SSE stream and persisted `events.jsonl` also produce identical descriptors in `test/subagent-view.test.js`.
- **Layout / responsive**: `docHorizontalOverflowPx`, `scrollHorizontalOverflowPx` and `centerHorizontalOverflowPx` are **0** at both 1280×800 and 960×640 (Main, subagent view and dropdown open); all measured interactive targets are ≥ 32px high (entry rows, breadcrumbs, Back to Main, dropdown options, prompt/result summaries).
- **Contrast (WCAG ratio, computed from rendered styles)**: dark — title 16.7, meta/counts/notice 5.58, status badge 8.66, result text 15.43, entry 15.43, breadcrumb 13.93, menu option 7.95; light — title 16.14, meta/counts/notice 5.54, status badge 5.73, result/entry 17.61, breadcrumb 15.55. All sampled text ≥ 4.5:1.
- **Errors**: no page errors and no console errors captured.

## Tests

- `test/subagent-model.test.js` — pure model: labels/truncation, status derivation (running/completed/failed/stopped/incomplete, never `pending`), duration from `ts` (live clock / ended / omitted when missing), step-model collection (cross-turn, multiple, nested, background, missing result), event extraction (`toolUseId`/`parentToolUseId`/`tool_result`, out-of-order, Codex → empty), menu grouping, navigation reducer + missing-target fallback, exact one-shot copy.
- `test/subagent-view.test.js` — real web server + fake SDK adapter: live SSE run vs persisted `events.jsonl` replay derive identical subagent descriptors; live prefix shows `Running` then `Completed` with result; Codex stream yields no subagents; `/subagent-model.js` is served.
- `test/ui-static.test.js` / `test/board-ui.test.js` — markup/ARIA/CSS/wiring/read-only/English copy contract and the slice-5 slot replacing the old reserved placeholder.

## Notes / limits

- Subagents are one-shot by protocol: the view has no input box and LOOM never pretends a running subagent can be messaged; the notice tells the user to go back to Main and ask the main agent to dispatch another subagent.
- View state is client-only and resets to Main on reload / session switch / Board switch (the URL hash is unchanged: `#session/<id>`).
- Codex and legacy sessions without `kind:'subagent'` events show no entry, crumb, or view (never fabricated).
- The right tool panel stays available (session-scoped); file paths inside the subagent view open the panel's Preview as in the main timeline.
