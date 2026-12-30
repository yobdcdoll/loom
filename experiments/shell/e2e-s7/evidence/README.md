# BATON S7 — real UI walkthrough report (mid-run follow-ups / queue tray + folded process)

Date: 2026-12-30. Worktree `D:/workspace/orca-workspace/baton/baton-spike-d1d3`
(branch `yobdcdoll/baton-spike-d1d3`, base `ef0154c` + S7 changes).
Browser: `agent-browser 0.45.1` driving Chrome (sessions `s7e2e`, `s7hist`, `s7hist2`).
Server: `node bin/baton.js serve --host 127.0.0.1 --port 3737 --data-dir experiments/shell/e2e-s7/data`
with `./.env` loaded in the shell (keys only; values never printed).
Agent: real Claude Code `2.1.357` via `@anthropic-ai/claude-agent-sdk@0.3.358`, permission `default`.

## 1. Preparation

- `experiments/shell/e2e-s7/work/py-slugify-git` — copy of `fixtures/py-slugify`
  with `git init` + baseline commit `ce7cf5d` (unified diff path). `fixtures/` untouched.
- Runtime dirs `experiments/shell/e2e-s7/{work,data}` + `server.log` are gitignored;
  screenshots, JSON records and run event logs are committed under `evidence/`.

## 2. Walkthrough (screenshots in `screens/`, records in `records/`)

| Step | Result | Evidence |
|---|---|---|
| Add project / new session | ✅ Added `py-slugify-git`; left tree shows project + expand chevron + `＋`; new-session form keeps agent/permission UI | `01-project-added.png`, `02-new-session-form.png` |
| Turn 1 running (real Claude) | ✅ goal runs; session shows 运行中 + 停止; **running turn process is expanded by default**; composer stays enabled with running hint | `03-turn1-running.png` |
| Append while running (tray → delivered) | ✅ typed `另外请在回复里加一个小节“追加确认”，写下 SECOND_TURN_CONFIRMED 这个标记。` + `Enter` while turn 1 was running. Injected MutationObserver recorded the tray lifecycle: `queue-card state-sending` (发送中) → `state-queued` / 排队中 → `trayHidden:true` + timeline bubble `追加 #1 11:52:25 已送达`. **The bubble is not in the transcript while queued; it appears only on delivered.** Event log: seq 7 `user.message{status:"queued"}`, seq 8 `user.message{status:"delivered"}` for the same `umsg_0001_8a181ab7`. | `04-turn1-running-appended-delivered.png`, `records/turn1-queue-states.json`, `records/events-turn1-append.jsonl` |
| Turn 1 final | ✅ finished in 22.0 s, status 已完成, final reply includes `## 追加确认` / `SECOND_TURN_CONFIRMED` and `BATON_S7_BASE`, 7 tests OK; summary `userMessages:[{status:"delivered"}]`; one file `slugify.py` `+7 −1`. Finished turn collapsed by default: user messages → final reply (Markdown, one copy) → status row `已完成 用时 22.0 秒 · 3 条命令 · 1 个文件改动` + `查看过程（11 步 · 3 条命令 · 1 个文件变更）`; diff card collapsed. | `05-turn1-finished-collapsed.png`, `records/run_20261230035217_47b9cbe2-summary.json`, `records/session-after-turn1.json` |
| Expand / collapse process | ✅ clicking the status row expands `turn-process`: one work-run group `修改 1 个文件、运行 3 条命令、思考 1 次` (default collapsed); clicking the group shows paired tool/result rows (Read? Edit paired via `toolUseId`, 3 Bash calls paired with `command` output + exit code chip), thinking row, and an assistant message replaced by `最终回复（已在上方显示）` (dedup). Long command output has `展开全部输出` / `收起输出`. Clicking status row again collapses the process. | `06-process-expanded.png`, `07-workrun-expanded.png`, `08-command-output-expanded.png` |
| Turn 2 (idle → resume) | ✅ after turn 1 finished, typed in composer + `Enter`; new turn 2 created via `POST /api/sessions/:id/turns`, `resumeOf:{sessionId:"3e00cfd8-…", parentRunId:run_…47b9cbe2}`; reply `…RESUME_ROUND_2` in 2.2 s; finished collapsed. | `09-turn2-resume-finished.png`, `records/run_20261230035321_814f7c24-summary.json`, `records/session-after-turn2.json` |
| Stop with queued tray cards | ✅ started turn 3 with a long Bash wait (`node -e "setTimeout(()=>{}, 30000)"`); clicked 停止 and queued 5 messages in the same tick (before the cancel summary arrived). Result: turn 3 `已中断 · 用时 26.6 秒`, `run.cancelled` (`cancelled_by_user`), reason line shown; **no queued card leaked into the transcript**; tray shows `追加消息 5 条 · 已暂停（不会自动发送）`, each card `已暂停` with `立即发送 / 编辑 / 删除`, header has `恢复发送` + `清空`. | `10-stop-paused-tray.png`, `records/events-turn3-stopped.jsonl`, `records/run_20261230035348_9e8752a7-summary.json` |
| Delete / Edit | ✅ 删除 removed the `DELETE_TARGET_TEXT` card; 编辑 moved the `EDIT_TARGET_TEXT` card text into the composer textarea and removed the card (cleared afterwards); 3 paused cards remained. | `11-paused-tray-after-delete-edit.png` |
| Send now | ✅ 立即发送 on card A started turn 4 as a new turn (goal = card text). While turn 4 was actively running, 立即发送 on card B (`SEND_NOW_B_OK`) appended it to the **active run** (`POST /api/runs/:id/messages`), delivered bubble `追加 #1 · 已送达` appeared in turn 4 while 运行中, and paused card C stayed in the tray. Event log seq 8 queued / seq 9 delivered (`umsg_0001_ce8deae8`); turn 4 final reply `SEND_NOW_B_OK`. | `12-send-now-appended-during-active.png`, `13-turn-send-now-finished.png`, `records/events-turn4-sendnow.jsonl`, `records/run_20261230035433_6c2c3557-summary.json` |
| Resume | ✅ with the run idle and card C (`请只回复 RESUME_OK，不要调用工具。`) still paused, clicked 恢复发送 → new turn 5 started with that goal (`resume`), tray cleared, reply `RESUME_OK` in 6.7 s. | `14-resumed-turn-finished.png`, `records/run_20261230035503_71b6d892-summary.json`, `records/session-final.json` |
| History reopen default collapsed | ✅ fresh browser session (`s7hist2`, empty sessionStorage) opened `#session/ses_20261230035217_3479321d`: 5 turns, **all** `查看过程` rows `aria-expanded=false` and process panels hidden; diff cards collapsed; appended delivered bubbles replayed (`追加 #1 · 已送达` on turn 1 and turn 4); cancelled turn 3 shows no fake final reply; timeline scrolled to bottom. | `15-history-reopen-default-collapsed.png` |
| Expand in history | ✅ expanding turn 1 + work-run group replays from disk: user goal + `追加 #1 已送达` + Markdown final reply + status row + work-run sentence `修改 1 个文件、运行 3 条命令、思考 1 次` + paired commands/outputs + dedup marker `最终回复（已在上方显示）`. `跳到底部` button appears when scrolled away from bottom and returns to bottom on click. | `16-history-turn1-workrun-expanded.png` |
| Layout / responsive | ✅ 1280×800, 1440×900, 960×640, 640×427: `scrollWidth == clientWidth` at document and turns level (no horizontal overflow); all visible interactive targets ≥ 32 px (raised `.turn-extra-summary` 30→34 px); composer + send button + turn content reachable at 640×427. | `17-layout-*.png`, `records/layout-metrics.json` |

## 3. Real Claude calls used (5 in final walkthrough + 1 discarded before fix = 6 total)

| # | Run | Purpose | Outcome |
|---|---|---|---|
| (discarded) | `run_20261230034907_50d36717` | first attempt at turn 1 + appended follow-up | Found a real bug: the SDK folded the appended message into the **same single `result`** (one result, `num_turns` incremented), so the old "wait for one result per delivered message" end condition hung the query. Fixed to close the prompt stream when `result` arrives and the pending queue is empty; added regression test `delivered follow-up folded into the same single result still ends the query`; data dir was reset and the walkthrough re-run. |
| 1 | `run_20261230035217_47b9cbe2` | turn 1 slugify + mid-run follow-up | succeeded, 22.0 s, 3 commands, `slugify.py` +7 −1, final includes `SECOND_TURN_CONFIRMED` + `BATON_S7_BASE`; `userMessages[0].status = delivered` |
| 2 | `run_20261230035321_814f7c24` | turn 2 idle resume question | succeeded, 2.2 s, `resumeOf` parent = turn 1, reply `…RESUME_ROUND_2` |
| 3 | `run_20261230035348_9e8752a7` | long Bash wait, stopped with 5 queued tray cards | cancelled (`cancelled_by_user`), 26.6 s; no user.message events (cards never left tray) |
| 4 | `run_20261230035433_6c2c3557` | 立即发送 card A → new turn; card B 立即发送 appended to active run | succeeded, 19.8 s; `userMessages[0]` `SEND_NOW_B_OK` delivered; final `SEND_NOW_B_OK` |
| 5 | `run_20261230035503_71b6d892` | 恢复发送 paused card C | succeeded, 6.7 s, final `RESUME_OK` |

> Note on real `queued` duration: the SDK stdin writer pulls the prompt iterator immediately after `POST /messages`, so with real Claude a card's `排队中` state lasts a few milliseconds before `delivered` (observed by the DOM recorder in `turn1-queue-states.json`: sending → queued → delivered within ~6 ms). The `cancelled` transition and blocking-wait behavior are covered deterministically by mock-SDK tests in `test/followup-messages.test.js` (delivered stays delivered, undelivered → cancelled on Stop, two queued deliver in order, result-with-pending keeps same query, result-with-empty-queue closes input, single-result fold closes input, replay of old logs + `user.message` statuses).

## 4. Backend/API evidence

- `POST /api/runs/:id/messages` is covered by `test/followup-messages.test.js` (active → 200 `{messageId}`, empty/non-string → 400, finished/unknown run → 409 `RUN_NOT_ACTIVE`, parallel run in another dir unaffected) and exercised live in turns 1 and 4.
- Run summary `userMessages[]` (ordered, with status) appears in `records/run_20261230035217_47b9cbe2-summary.json` and `records/run_20261230035433_6c2c3557-summary.json`; replay of old logs without `user.message` still works (test).

## 5. Bugs found during walkthrough (fixed)

1. **Same-query end condition hung on single folded result** (see discarded call above): changed `runSession` to close the prompt queue on `result` when `pendingCount === 0` rather than requiring one result per delivered message; added regression test. This was also validated in the real rerun (turn 1 finished with one result, `num_turns` 2).
2. **Cancelled turn showed SDK diagnostic as final reply** (`[ede_diagnostic] result_type=user …` from the interrupt result): session turn view now only renders `finalText` as 「最终回复」 for `succeeded` runs; failed/cancelled show the human reason + technical details/process instead.
3. **Stale stop-button label** after 停止 + new turn: stop button text (`正在停止…`) is now reset when a new turn starts and when a run finalizes (screenshot `12-send-now-appended-during-active.png` predates this fix and shows the stale label).
4. **`跳到底部` button was covered by the sticky composer** on short viewports: moved into the composer card (top, right-aligned) so it is always clickable; verified detach at `scrollTop=100`, click returns to distance 0.
5. **Diff summary target 30 px** (< 32 px QA bar): raised to 34 px; scan at 640×427 shows zero interactive targets under 32 px.

## 6. Known issues / notes (non-blocking)

- Tray cards are in-memory UI state per browser session: reloading the page loses paused/queued local cards (delivered/cancelled events are on disk and replay; a reload mid-run can reconstruct still-queued cards from SSE replay). Documented in `docs/architecture/boss-trial.md`.
- `Retry` is implemented for failed POSTs (e.g. 409 when the run ended, or local service unreachable) but was not triggered with real Claude because local POSTs succeeded; retry path is implemented via `retryQueueCard` and send errors render a `发送失败` card with `重试`.
- Steer (`priority:'now'`) is deliberately not used; follow-ups are always queued and consumed at the next model/tool gap within the same query.
- `未归属 / 旧原型` / standalone run page keeps its S5/S6 timeline behavior (session turns use the new folded view).
- Real e2e used port 3737; other local BATON instances left untouched.

## 7. Artifacts in this folder

- `screens/01..17-*.png` — Chrome screenshots via agent-browser.
- `records/turn1-queue-states.json` — DOM MutationObserver trail of tray states for the real mid-run append.
- `records/events-turn1-append.jsonl`, `events-turn3-stopped.jsonl`, `events-turn4-sendnow.jsonl` — copies of run event logs.
- `records/run_*-summary.json`, `turn1/2-run-summary.json`, `session-after-turn1.json`, `session-after-turn2.json`, `session-final.json`.
- `records/layout-metrics.json`, `records/server.log`.
- Runtime state (gitignored, kept on disk): `experiments/shell/e2e-s7/{work,data}/`.
