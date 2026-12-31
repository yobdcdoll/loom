# Subagent read-only view + Main ↔ subagent breadcrumb (issue #11, slice 5)

Status: implemented on slice 5. Product copy and acceptance come from
`docs/experience.md` ("Subagent Display & Read-only Subagent View") and the
design notes in `docs/design/phase1-visibility-design.md` §6. This is a pure
front-end view layer: no session model, event vocabulary or run-log change.

## Behaviour

- **Entry (main timeline)**: each `agent.activity{kind:'subagent'}` row inside
  "View process" is a clickable button (`Explore · <description>`, step/command
  counts, status chip, duration) with keyboard focus and an aria label. The old
  inline nested expansion is removed. Clicking opens that subagent's read-only
  view in the center main area.
- **Subagent view replaces the main view**: the main timeline, session header,
  queue tray and composer are hidden (`body[data-session-mode="subagent"]`);
  the right tool panel (Files / Diff / Preview / Transcript) stays available
  and session-scoped. There is **no** input box, queue, send or stop control.
- **Read-only notice (always visible at the bottom of the view)**:
  `Read-only subagent view. This subagent ran once and returned its result to the main agent — it can't be messaged, resumed, or dispatched again from here. To try again, go back to Main and ask the main agent.`
  plus a `Back to Main` button. A subagent is one-shot by protocol; LOOM never
  offers a "chat with subagent" input.
- **Header**: label (`subagentType · description`, fallback `Subagent`), status
  badge (`Running` / `Completed` / `Failed` / `Stopped` / `Incomplete`), live
  duration (`0:42` while running, `8s` when ended, omitted when timestamps are
  missing — never fabricated), origin (`Turn N · <agent>`), step/command
  counts, optional `Background` chip, and a collapsible `Task prompt` (plain
  text, auto-collapsed when longer than 4 lines).
- **Body**: the subagent's own steps rendered with the existing timeline
  components — thinking groups (collapsed by default), Markdown messages,
  tool calls with collapsible output, commands with monospaced output /
  truncation / expandable output, file edits, errors. Work groups are
  collapsed by default; expanded groups and expanded outputs are remembered per
  subagent key for the session.
- **Result**: the `tool_result` returned to the main agent is shown in a
  collapsible `Subagent result` block (open by default) rendered with the
  shared Markdown renderer (HTML escaped). Failed results show the error note;
  a missing result on an ended turn shows an honest note (`The turn ended
  before this subagent returned a result.` / stopped variant) instead of a
  fabricated result.
- **Nested subagents**: a nested `parentToolUseId` call is listed under its
  parent (indented in the dropdown, path label `Explore › Plan`). Entering it
  shows the breadcrumb chain `Main › <parent> › <nested>`; any ancestor crumb
  switches to that subagent. Nested internal activity never leaks into the
  main thread counts.
- **Background subagents** (`runInBackground: true`) show a `Background` chip;
  if the turn ends without a result the status is `Incomplete`.

## Breadcrumb and view state machine

Client-only state (`state.subagentView`, not persisted; reset on reload):

```
null / { activeKey: null }  =  Main
{ activeKey: 'runId:toolUseId' }  =  Subagent
```

| From | Trigger | To | Notes |
| --- | --- | --- | --- |
| Main | Click a subagent entry, or pick one in the topbar dropdown | Subagent(key) | main scroll position + follow flag saved |
| Subagent(A) | Click `Main` crumb, dropdown `Main session`, `Back to Main`, or `Esc` (no popover open) | Main | main scroll / collapsed state / composer draft / queue tray untouched |
| Subagent(A) | Ancestor crumb or dropdown option (same or other turn) | Subagent(B) | view state per subagent key is retained |
| Subagent(A) | Switch session, open Board, back to project | Main | `state.subagentView` reset |
| Subagent(A) | Target missing from loaded turns | Main + notice `That subagent is no longer available in this session.` | inline status notice |
| Reload | — | Main | historical replay: click a subagent row again |

The breadcrumb lives in the session top bar (`#session-view-slot`, right of
`Project / Session title`). It is hidden when the session has no subagents
(Codex, legacy logs, no subagent activity) — nothing is fabricated and the
layout is unchanged. With ≥1 subagent the slot shows the `Main` crumb and a
`Subagents (N)` / active-subagent dropdown trigger; in the subagent view it is
`Project / Session title › Main › <label>` (with intermediate ancestors for
nested subagents). The dropdown lists `Main session` plus all subagents
aggregated across the loaded turns in turn order, each with type/label,
status, and duration; live runs add new subagents automatically. It supports
`Enter/Space` to open, arrow keys, `Home/End`, `Esc` (returns focus to the
trigger), and click-outside to close.

## Live and historical consistency

- Both live SSE (`/api/runs/:id/events`) and history replay feed the same turn
  step model (`applyTurnEvent` → `addActivityStep`); the subagent view and the
  breadcrumb are pure projections of that model (`collectSubagents` in
  `src/web/public/subagent-model.js`).
- Subagent steps record `startedAt` from the `subagent` activity event `ts` and
  `endedAt` from the closing `tool_result` event `ts` (client addition only, no
  log schema change).
- While a subagent view is open, SSE events keep updating it in place without
  losing detail open/closed state or scroll position; main-view updates are
  queued in the hidden DOM and complete when returning to Main. Main auto-scroll
  is paused while the subagent view is showing.
- The same model has a direct event-based derivation
  (`extractSubagentsFromEvents`) used by tests and fixtures; both paths are
  covered by `test/subagent-model.test.js` and `test/subagent-view.test.js`.

## Limits

- Subagents are one-shot by protocol: there is no message/resume interface and
  v0 does not add one; continue the main session and ask the main agent to
  dispatch another subagent.
- The view state is not persisted across reloads (a reload opens Main); the URL
  hash is unchanged (`#session/<id>`).
- Agents that do not report subagent events (Codex, legacy v0 logs) show no
  entry, no crumb and no view.
- Session/turn-level changed-file summaries remain in the main view; the
  subagent view shows that subagent's steps and returned result only.

## Files

- `src/web/public/subagent-model.js` — pure model (labels, status, duration,
  collection from steps and from events, menu grouping, navigation reducer).
- `src/web/public/app.js` — entry rows, view rendering, breadcrumb/menu, mode
  switching, SSE/replay refresh, read-only guards.
- `src/web/public/index.html` / `styles.css` — topbar slot, subagent view,
  token-based styles and responsive narrow fallback.
- `src/web/server.js` — serves `/subagent-model.js` (static whitelist).
- Tests: `test/subagent-model.test.js`, `test/subagent-view.test.js`,
  `test/ui-static.test.js` (slice 5 contract).
- Evidence: `experiments/shell/subagent-view/` (synthetic session data, live
  and replay screenshots, layout metrics; no real Claude/Codex calls).
