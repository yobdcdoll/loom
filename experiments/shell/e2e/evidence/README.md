# BATON S5 — real UI walkthrough report (ADR v4 shell + SDK, real Claude Code)

Date: 2026-12-30. Worktree `D:/workspace/orca-workspace/baton/baton-spike-d1d3`
(branch `yobdcdoll/baton-spike-d1d3`, base `5ccac1c` = S3 SDK backend + S4 shell UI).
Browser: `agent-browser` 0.45.1 driving Chrome (session `baton-s5-29064903a7e6`).
Server: `node bin/baton.js serve --port 3717 --data-dir experiments/shell/e2e/data`
(real env `.env`; agent resolved to the machine's
`C:\Users\rose\AppData\Roaming\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe`,
Claude Code 2.1.357 via `@anthropic-ai/claude-agent-sdk` 0.3.358, permission `default`).

## 1. Preparation

- `experiments/shell/e2e/work/py-slugify-git` — copy of `fixtures/py-slugify` with
  `git init` + baseline commit `c735e4a` (unified diff path).
- `experiments/shell/e2e/work/py-slugify-nogit` — copy of fixture **inside the
  repo worktree** (no own `.git`). Observed: because it sits inside a git
  worktree, `initWorkspace` uses the parent repo HEAD → result shows unified
  diff. Docs wording clarified (see §4).
- `C:\Users\rose\AppData\Local\Temp\baton-e2e-nogit` — copy of fixture **outside
  any git repo** → hash-manifest path.
- Runtime dirs `experiments/shell/e2e/{work,launcher-trial,data}` are local
  runtime state and gitignored; screenshots/logs/JSON records are committed.

Note: port 3717 initially had a **stale pre-S3 prototype server** (started
09:29 with old `--provider anthropic` args, `/api/projects` → 404). It was
killed manually (`taskkill /T /F /PID 31648`) before testing; a fresh server
serves the S4 API. This was leftover from an earlier development session, not
a bug in the current launcher/server.

## 2. Launcher check (`start-baton.cmd` / `scripts/start-baton.mjs`)

- `node scripts/start-baton.mjs --prepare-only` (default `%USERPROFILE%\baton-trial`):
  reads `D:\...\.env` and prints only key names (`ANTHROPIC_BASE_URL`,
  `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_MODEL`) — no values; existing sample copies
  preserved; regenerates `TRIAL-TASKS.txt` with the current shell-version text
  (no "验证命令" wording).
- `./start-baton.cmd --prepare-only --trial-dir experiments/shell/e2e/launcher-trial`:
  fresh copies of `py-slugify`, `node-cart`, `py-duration` created with git
  baseline commits.
- `./start-baton.cmd --no-open --port 3717 --trial-dir experiments/shell/e2e/launcher-trial`
  (background, log `launcher.log`): reads `.env` keys only, starts server on
  3717, `/api/health` → `{"ok":true}`, `/api/agents` → Claude Code 2.1.357
  available, page loaded in Chrome (screenshot `screens/00-launcher-empty.png`),
  prints trial tasks and stop instructions. Process tree stopped with taskkill
  after verification.
- Outcome: **launcher works as documented** except docs §1 claimed "零依赖，
  不需要 npm install" (S3 added the SDK dependency) — docs fixed, see §4.

## 3. Real UI walkthrough (screenshots in `screens/`)

| Step | Result | Evidence |
|---|---|---|
| 2a Add project (`＋ 添加项目`, path + name) | ✅ project appears in left list and is auto-selected; empty state shown | `01-project-added.png` |
| 2b New task form | ✅ Claude Code 2.1.357 可用; permission `default` shows honest label/description (非 OS 沙箱…); `full-access` collapsed under 高级; no budget/verify inputs | `02-new-task-form.png` |
| 2b Submit + live timeline | ✅ SSE live timeline shows tool_use / command / thinking / approval; Stop button visible; running state | `03-run-live.png` |
| 2b Terminal result (git project) | ✅ **succeeded**, 10.7 s, exit 0; agent reply; diff box `+7 −1` expanded = unified diff `a/slugify.py`; 3 commands with exit codes + expandable outputs (`Ran 7 tests … OK`); timeline complete | `04-result-top.png`, `05-result-diff-expanded.png` |
| 2b Actions | ✅ 导出 patch (download + `export_patch` action recorded), 复制 patch (clipboard note), 标记完成 (`mark_done` action), 再跑一次 (opens prefilled new-task form) | `06-result-actions.png`; `/api/runs/run_20261230023748_a0d03326/actions` |
| 2c History replay | ✅ back to project → session list shows goal/status/agent/time/duration/files; reopening replays timeline + result + diff + commands + action log from disk (SSE replay) | `07-project-sessions.png`, `08-history-replay.png` |
| 2d Stop | ✅ slow real task (`node -e "setTimeout(()=>{},60000)"` via Bash): clicked 停止 while running → status **已取消** (`cancelled`), result retained; server log events `run.cancelled{cancelled_by_user}` after `workspace.changed` | `10-running-before-stop.png`, `11-stopped-result.png` |
| 2d Process cleanup | ✅ before stop tree: claude.exe PID 27112 → bash 9568 → bash 15172 → bash 36492 → node 11696. After stop: all gone (`tasklist` / `powershell` checks), no `setTimeout` command process left | run `run_20261230023917_a2629bde` |
| 2e PROJECT_BUSY | ✅ while slow run active, submitting second task in same project shows inline error "这个项目已经有一个任务在跑了…" + 「打开正在运行的任务」 button; no second process; clicking the button returns to the running task; after cancel a new task submits fine | `09-project-busy.png`, `12-post-cancel-quick.png` |
| 2b Non-git manifest | ✅ true non-git dir (`%TEMP%\baton-e2e-nogit`): result note "这个目录不是 git 仓库：没有 unified diff…", file row "非 git · 哈希清单", expandable sha256 record; 导出 patch records action. (Run created with local fake adapter — no real Claude call — to respect the real-call budget; patch file is the real hash manifest.) | `14-true-nogit-manifest.png`, `15-true-nogit-hash-expanded.png` |
| 2f Records | ✅ `events.jsonl` v1 complete (17 events: run.queued/started, agent.launched, agent.session, activity thinking×2/tool_use×3/command×3/approval/message/status, workspace.changed, run.finished); `meta.json` has `agent.sessionId`, `model`, `providerHandle{type:'claude-agent-sdk',sdkVersion,pid,nativeSessionId,command}`, usage, durationMs; `workspace.patch`; `artifacts/call_*.txt` (3 full command outputs). `node bin/baton.js replay --file …/events.jsonl` prints matching summary (succeeded, commands 3, slugify.py modified, finalText, 10687ms) | run `run_20261230023748_a0d03326` |
| Extra: legacy/unassigned | ✅ copied an old v0 run into data dir → appears under 未归属 / 旧原型 (count 1), opens read-only "旧原型任务 · 失败" with reason/basic meta/file list, no timeline/commands | `16-unassigned-legacy-list.png`, `17-legacy-readonly.png` |

### Real Claude calls used (4 total)
1. `run_20261230023748_a0d03326` — py-slugify-git fix-tests task: **succeeded**, 10.7 s,
   0/0/0 exit commands (3 commands), 11 activities, 1 file changed.
2. `run_20261230023917_a2629bde` — slow sleep task, cancelled from UI after ~31.3 s;
   11 events; process tree killed; 0 files changed.
3. `run_20261230024010_3bd79223` — tiny "只回复 OK" lock-release check after cancel:
   succeeded (~3 s), 0 files, 0 commands.
4. `run_20261230024032_219235b3` — non-git-copy (repo subdir) create `hello.txt`:
   succeeded, 4.7 s, Write/`file_edit` + `tool_result`, unified diff (+1 −0).
   (Also proved `file_edit` rendering in timeline.)

Extra non-Claude run: `run_20261230024106_5a1f0198` (local direct-adapter fake
script with `BATON_CLAUDE_BIN`, used only to render a manifest in the UI).

## 4. Bugs found / fixes

No blocking UI/API/runtime bugs were found in the S3+S4 shell during the walkthrough.

Documentation mismatches fixed in `docs/architecture/boss-trial.md`:
1. §1 previously said "零依赖，不需要 npm install" — false since S3 added
   `@anthropic-ai/claude-agent-sdk`; now says run `npm install` once in the repo
   root (SDK in `node_modules`, ~375 MB, gitignored) and that BATON drives the
   local `claude.exe` through the SDK + BATON spawn layer.
2. §6 / §8 / §11 said "目录是 git 仓库时 / 不是 git 仓库时"; actual behavior
   (and the workspace design) is based on whether the directory is inside any
   git worktree. A directory without its own `.git` but inside a repo (e.g. our
   `py-slugify-nogit`) gets a unified diff from the parent repo. Wording updated
   to "目录本身是 git 仓库、或位于某个 git 仓库内" vs "目录不在任何 git 仓库内".

## 5. Known issues / notes (non-blocking, not changed)

- `renderOutsideNote` looks for `outsideChanges[].detail` as a string, while the
  replay stores `detail` as an object; the paths list still shows correctly but
  the hover tooltip loses the detail text. Not triggered in these runs (no
  outside changes); candidate for a small S6 fix.
- Non-git manifest test must use a directory outside the git worktree; a copy
  inside the repo naturally yields a unified diff (documented above).
- During UI stop, the SDK emits an interrupted `tool_result` and a
  `status: error_during_execution` activity before the run ends
  `run.cancelled{cancelled_by_user}`; the result panel correctly shows
  **已取消** and keeps the partial command output.
- AskUserQuestion is recorded as `question` + auto-allowed without a real answer
  (carried over from S3; not exercised in these tasks).
- The pre-existing `%USERPROFILE%\baton-trial\TRIAL-TASKS.txt` from the old
  prototype was rewritten by the current launcher during `--prepare-only`
  (now matches current docs).

## 6. Artifacts in this folder

- `screens/00..17-*.png` — Chrome screenshots via agent-browser.
- `launcher.log` — start-baton.cmd output (keys only, no secrets).
- `server.log` — e2e server stdout.
- `run1-summary.json` (git success run), `run2-summary.json` (non-git-subdir run),
  `fake-nogit-result.json` (local fake manifest run).
- Runtime data (gitignored, kept on disk for inspection):
  `experiments/shell/e2e/data/` (all runs incl. events/meta/patch/artifacts),
  `experiments/shell/e2e/work/`, `experiments/shell/e2e/launcher-trial/`.
