# BATON S6 — real UI walkthrough report (multi-session projects + multi-turn resume + Markdown)

Date: 2026-12-30. Worktree `D:/workspace/orca-workspace/baton/baton-spike-d1d3`
(branch `yobdcdoll/baton-spike-d1d3`, base `95629bb` + S6 changes).
Browser: `agent-browser` 0.45.1 driving Chrome (session `s6ui-29064903a7e6`).
Server: `node bin/baton.js serve --host 127.0.0.1 --port 3727 --data-dir experiments/shell/e2e-sessions/data`
with `.env` loaded in the shell (`ANTHROPIC_MODEL` key only; values not printed).
Agent: real Claude Code `2.1.357` via `@anthropic-ai/claude-agent-sdk@0.3.358`,
resolved to `C:\Users\rose\AppData\Roaming\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe`,
permission `default`; model `opencode-go/deepseek-v4.1-flash[1m]`.

## 1. Preparation

- `experiments/shell/e2e-sessions/work/py-slugify-git` — copy of `fixtures/py-slugify`
  with `git init` + baseline commit `5bc54d8` (unified diff path). Fixtures untouched.
- Runtime dirs `experiments/shell/e2e-sessions/{work,data}` are gitignored;
  screenshots + JSON records + server log are committed under `evidence/`.

## 2. Walkthrough (screenshots in `screens/`, records in `records/`)

| Step | Result | Evidence |
|---|---|---|
| Add project | ✅ `＋ 添加项目` → path + name `py-slugify-git`; project appears in left tree with expand chevron, project row and inline `＋` (new session); project auto-selected & expanded; right side shows simplified project overview (dir / default permission honest description / Claude Code 2.1.357 可用 / sample chips), no duplicated session list | `01-project-added.png` |
| New session form | ✅ goal textarea + sample chips; agent Claude Code radio; permission `default` with honest label/description; `full-access` collapsed under 高级（有风险）; no budget/verify inputs | `02-new-session-form.png` |
| Turn 1 live | ✅ POST `/api/projects/:id/sessions` starts turn 1; session page opens with header (editable title, dir, permission, status 运行中, 停止), 第 1 轮 card, user goal plain text, live SSE timeline (tool_use / command / thinking / message), sidebar session dot 运行中 + project ●, composer disabled while running | `03-session-turn1-live.png` |
| Turn 1 terminal | ✅ 第 1 轮 已完成 · 耗时 41.6 秒 (`durationMs` 41582); 22 events (16 activities: tool_use 5, tool_result 5, thinking 1, file_edit 1, approval 1, command 1, message 1, status 1; summary commands 4 including test run exit 0); final reply rendered as Markdown: `## 实现 slugify` heading, 2-column table (文件/改动), 3-item unordered list, fenced `bash` code block with 复制 button, **bold** summary | `04-turn1-result.png`, `05-markdown-result.png`, `18-markdown-result-1280x800.png` |
| Per-turn diff + commands | ✅ 第 1 轮 expandable `文件改动（1 个）`: `slugify.py` `+11 −1` unified diff from git (展开 diff shows colored +/− lines); `agent 命令 / 测试输出（4）`: command + exit code chips (all 0) + collapsible monospace outputs; note "以下是 agent 自报的命令与输出，不是 BATON 的独立判定" | `06-turn1-diff-commands.png`, `07-diff-expanded.png` |
| Export patch | ✅ 第 1 轮「导出 patch」downloads `baton-<runId>.patch` and records action; API `GET /api/runs/run_20261230030443_09c8d60a/actions` shows `export_patch` with patchSha256 + files `[slugify.py modified]`; inline note "patch 已导出，并记录到操作记录。" | `08-export-patch.png`, `records/turn1-actions.json`, `records/turn1-workspace.patch` |
| Rename title | ✅ 改标题 → input editable → 保存; session title becomes `py-slugify 修复与续聊`; sidebar tree title updates and `sessions.json`/`GET /api/sessions/:id` reflect it | `09-title-renamed.png`, `records/session-detail.json` |
| Continue turn 2 (resume) | ✅ bottom composer 「继续这个会话…」 send → `POST /api/sessions/:id/turns` `{goal:"刚才你改了什么文件？用一句话回答（只回答文件名）。"}` → 第 2 轮 appended to the same continuous timeline, live SSE; 第 2 轮 已完成 · 耗时 5.5 秒 (`durationMs` 5531); reply **"slugify.py"** with no tools/commands → Claude context carried over by SDK resume; `resumeOf:{sessionId:"4a6ffe24-cc3c-4052-951c-c22d1daffd6f", parentRunId:"run_20261230030443_09c8d60a"}`, same `claudeSessionId`, 8 events / 2 activities | `10-turn2-live.png`, `11-turn2-result.png`, `records/turn2-summary.json`, `records/turn2-meta.json` |
| Sidebar tree | ✅ project row toggles expand/collapse (`aria-expanded`, localStorage `baton.expandedProjects` stores/restores); clicking project name selects + toggles; session rows show status dot (运行中 blue / 已完成 green / 已停止 grey), truncated title with full `title`, `N 轮 · time`; selected session highlighted; project shows ● while a session runs; 2 sessions listed under one project | `12-project-overview-with-sessions-tree.png`, `13-tree-collapsed.png` |
| History reopen (from disk) | ✅ 返回项目 → click session in tree → `/api/sessions/:id` + `/api/runs/:runId/events` replay from disk: 2 turn cards with dividers (第 1 轮/第 2 轮 + status + duration), both results, Markdown table/list/code block, 4 command items, 1 diff file, 2× (导出 patch / 复制 patch); page reload (`#session/<id>`) also reopens the session | `14-history-reopen-2-turns.png`, `18-markdown-result-1280x800.png` |
| Mutex (PROJECT_BUSY) | ✅ while slow session (`run_20261230030913_1325f6aa`) running, clicking `＋` → new session → 开始 shows inline "这个项目已经有一个会话在跑了（同一个项目目录同一时刻只能跑一轮）…" with 「打开正在运行的会话」button; no second session created; sidebar lists running session ● + existing completed session | `16-project-busy-with-active-session.png` |
| Stop | ✅ click 「打开正在运行的会话」→ running session → 停止 → status 已停止; 第 1 轮 已停止 · 耗时 25.4 秒; result 本轮结果：已取消; stop button hidden; no lingering `node -e setTimeout` process (process tree killed); since turn 1 never succeeded, session has no `claudeSessionId` → composer disabled with hint "首轮还没有成功（没有可续聊的 Claude 会话 id），暂时不能续聊" and API `POST /api/sessions/:id/turns` returns 409 `SESSION_NOT_RESUMABLE` | `15-stop-candidate-running.png`, `17-stopped-session-turn.png`, `records/stopped-session-detail.json`, `records/stopped-run-summary.json` |
| Layout / responsive | ✅ checked 1280×800, 1440×900, 960×640, 640×427: no horizontal overflow anywhere; desktop 1280×800/1440×900 shows header + scrollable turns (max-height) + sticky composer; 960×640 same; 640×427 compact top strip (brand + project + session scrollable within 83 px), session header, turn timeline, composer and 发送 button all within first screen (`scrollWidth == clientWidth == 640`); ≥32 px interactive targets (smallest markdown copy button raised to 32 px); focus-visible + contrast from existing palette | `19-session-1440x900.png`, `20-session-960x640.png`, `21-session-640x427.png`, `22-session-640x427-top.png` |

## 3. Real Claude calls used (3 here + 2 in API smoke = 5 total)

1. `run_20261230030443_09c8d60a` — turn 1 (py-slugify fix + Markdown report):
   succeeded, 41.6 s, 22 events, `slugify.py` +11 −1, 4 commands (all exit 0), 16 activities.
2. `run_20261230030621_41d4f96a` — turn 2 resume ("刚才你改了什么文件？"):
   succeeded, 5.5 s, 8 events (2 activities: message + status), reply `slugify.py`, `resumeOf` correct.
3. `run_20261230030913_1325f6aa` — slow `node -e "setTimeout(() => {}, 45000)"` turn,
   cancelled from UI after ~25.4 s; 11 events; status `cancelled`, `cancelledReason: cancelled_by_user`.
   No real call happened in the blocked second-session attempt (409 rejected before starting).

Plus 2 real calls in `experiments/shell/evidence-sessions/` (API smoke: turn 1 + resume turn 2).

## 4. Markdown rendering evidence

- Turn 1 final reply (real Claude output) includes `##`, table, list, fenced `bash` block, bold text;
  DOM check after live finish: `mdTables:1, mdLists:1, mdCode:1, mdCopy:1, mdStrong:1, mdHeadings:["实现 slugify"]`.
- History replay uses the same `renderMarkdown()`; after reload the same elements re-render from disk (`mdTables:1, mdCode:1, mdLists:1`).
- Agent message activities render through the same Markdown body (`.tl-md.md-body`); thinking stays muted plain text; user message stays plain text with preserved newlines; diff/command outputs stay monospace plain text.
- Security unit tests (`test/markdown.test.js`) cover raw HTML/`<script>` escaping, unsafe link schemes, table/list nesting, fenced code and empty input.

## 5. Bugs found during walkthrough (fixed)

1. **Session header meta was truncated** (`.path` nowrap hid the permission label) → changed to `.session-meta-line`
   with wrapping; permission now shows the full honest label/description.
2. **Live turn result was below the turn-card scroll** at 1280×800 after completion/stop → added
   `scrollIntoView({block:'nearest'})` on the live turn result after terminal summary.
3. **640×427 layout**: sidebar top strip was 240 px tall and the sticky composer overlapped the session header –
   composer covered header at scroll top. Fixed with compact top strip (max-height 96 px, scrollable tree),
   composer non-sticky on narrow/short viewports, hidden meta/hint at ≤480 px height, and a compact
   markdown code header. Verified 发送 button and turn content visible on first screen, no horizontal overflow.
4. **Markdown copy button was 28 px** (below ≥32 px target) → bumped to 32 px; code head min-height 36 px.
5. Sidebar tree now polls session lists every 2 s (signature-guarded, skipped when tab hidden) and refreshes
   immediately on SSE lifecycle events, so running dots/title/turn count update without reloading.

## 6. Known issues / notes (non-blocking)

- Agent message activities and the turn final reply both render the same Markdown text (Claude emits the
  assistant text block and then `result.result` contains the same text), so the final reply appears twice in a
  turn: once in the activity timeline and once under 「agent 的回复」. This is faithful to the recorded events
  and matches the S5 shell behavior; the activity one is styled as a message bubble.
- `GET /api/projects/:id/sessions` list performs one `replay` per session's last run when queried; at spike
  scale this is fine (no index). Sidebar polls every 2 s while visible.
- Standalone runs created via legacy `POST /api/runs` (no session) stay outside sessions and are shown under
  「单独运行（未归入会话）」 in project overview when present; none were created in this walkthrough.
- Browser console `errors` command returned no page errors during the walkthrough.
- Server on 3717 from another local session (`%USERPROFILE%\baton-trial\data`) was left untouched; S6
  walkthrough used port 3727.

## 7. Artifacts in this folder

- `screens/01..22-*.png` — Chrome screenshots via agent-browser.
- `records/session-detail.json`, `turn1-summary.json`, `turn2-summary.json`, `turn1-meta.json`,
  `turn2-meta.json`, `turn1-actions.json`, `turn1-workspace.patch`, `sessions.json`, `projects.json`
  (2-turn session `ses_20261230030443_7d4490d9`).
- `records/stopped-session-detail.json`, `stopped-run-summary.json`, `stopped-run-meta.json`
  (stopped first-turn session `ses_20261230030913_5480cf02`).
- `records/server.log` — server stdout.
- Runtime state (gitignored, kept on disk): `experiments/shell/e2e-sessions/{work,data}/`.
