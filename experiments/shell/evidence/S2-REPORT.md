# BATON S2 report — thin-shell core (ADR v3)

Local commit: `yobdcdoll/baton-spike-d1d3` (not pushed). Base: `897b211` (S1).

## 1. Changed / added / deleted files

### Added
- `src/event-caps.js` — persistence-layer event caps (ADR §2.6): output fields
  head 8 KiB + tail 2 KiB, `summary`/`finalText` ≤ 16 KiB, stderr line ≤ 2 KiB,
  UTF-8 boundary safe, `truncated:{omittedBytes}`.
- `test/shell-runner.test.js` (11), `test/web-shell.test.js` (8),
  `test/cli-shell.test.js` (5), `test/events-replay.test.js` (11),
  `test/projects.test.js` (7); `test/claude-adapter.test.js` (13) kept from S1.
- `experiments/shell/evidence/` — real Claude smoke artifacts + README.
- `experiments/shell/evidence/S2-REPORT.md` (this file).

### Rewritten / modified
- `src/runner.js` — thin-shell run engine: resolve adapter (`src/agents/index.js`),
  baseline snapshot, `run.queued` → detect/buildLaunch → `spawn(command,args,{cwd,shell:false})`
  → `run.started` → `agent.launched` → parser events appended immediately →
  stderr lines as `agent.activity{kind:"raw",detail:{stream:"stderr"}}` → close →
  `classifyExit` → `workspace.changed` (+`workspace.patch`) → optional
  `workspace.outside_changed` fact → terminal `run.finished`/`run.failed`
  (`AGENT_ERROR`/`SPAWN_FAILED`/`ADAPTER_ERROR`)/`run.cancelled`. No budgets,
  no verify gate, no retries/roles. Cancel kills the process tree
  (Windows `taskkill /T /F /PID`; POSIX detached process group SIGNAL/SIGKILL).
  `meta.json` written at queued/started/session/final (sessionId recorded as
  soon as `agent.session` is parsed). Supports `resumeOf` via `adapter.resumeArgs`.
- `src/run-state.js` — v1 vocabulary state machine
  (`run.queued`/`run.started`/`run.finished`/`run.failed`/`run.cancelled` +
  passive `agent.launched`/`agent.session`/`agent.activity`/`workspace.changed`/
  `workspace.outside_changed`); no budgets, no legacy types.
- `src/replay.js` — new v1 summary (`legacy:false`, `agent{id,permission,version,sessionId,model}`,
  `goal`, `finalText`, `exitCode`, `error{message,code,exitCode,reason}`,
  `filesChanged`, `workspaceChanged`, `commands[]` from kind=command,
  `outsideChanges`, `activityCount`, `kindCounts`, `usage`, timings) and read-only
  legacy v0 replay (`legacy:true`, old summary fields, `budget_exceeded` terminal).
- `src/workspace.js` — removed `checkWorkspaceGuard`/volatile sampling/deny gate;
  added `auditOutsideChanges(workspace)` (parent-tree snapshot diff + git
  fingerprint comparison; fact only). Kept snapshot/diff/patch export.
- `src/actions.js` — `verify_rerun` retired; actions are `export_patch`,
  `accept_diff`, `mark_done`; still post-terminal only.
- `src/projects.js` — schema now `{id,name,dir,defaultAgent,createdAt,updatedAt}`
  (was `defaultVerifyCommand`); `defaultAgent` defaults to `"claude-code"`.
- `src/events.js` — header comment updated only (envelope v=1 unchanged).
- `src/web/server.js` — rewritten API (see §3): agents, projects, runs with
  per-project in-memory mutex `activeProjects`, legacy/unassigned grouping,
  SSE replay+live, cancel, actions, patch, static UI.
- `bin/baton.js` — rewritten CLI: `run`, `projects add|list`, `replay`,
  `action`, `actions`, `serve`, `--help`.
- `test/_helpers.js` — fake-adapter script helpers (`writeScript`,
  `makeFakeAdapter`, `waitFor`, `isProcessAlive`).

### Deleted (retired modules / tests)
- Product modules removed: `src/agent-loop.js`, `src/llm.js`, `src/verifier.js`,
  `src/pricing.js`, `src/test-counts.js`, `src/run-meta.js`, `src/task.js`,
  `src/providers/{anthropic,index,scripted}.js`, `src/tools/{file-tools,index,run-command}.js`.
  Reason: ADR v3 §6 retires the in-house LLM loop, verify/roles/handoff, budgets,
  tools, guard interception and their meta/cost helpers.
- Tests removed (all tested retired behavior): `a4-a5-adversarial.test.js`
  (guard/deny/escape fatal semantics), `agent-loop.test.js` (budgets/loop),
  `anthropic-provider.test.js` (provider loop), `boss-trial.test.js`
  (baseline/testCounts/cost/old UI strings), `contract-v0.test.js`
  (VERIFICATION_REQUIRED/verify gate/old event vocabulary), `file-tools.test.js`,
  `roles-handoff.test.js`, `run-command.test.js` (tools),
  `replay.test.js` (old summary/state machine), `web.test.js` (old API/scripted
  provider), `cli.test.js` (old flags/provider/verify).
  Replaced by the new tests listed above; nothing skipped to force green.

## 2. Tests

```bash
node --test "test/*.test.js"
# tests 54 | pass 54 | fail 0 | cancelled 0 | skipped 0  (~1.6 s)
```

Coverage highlights:
- Run success via fake Claude stream (real claude-code parser): event sequence
  `run.queued → run.started → agent.launched → agent.session → agent.activity* →
  workspace.changed → run.finished`, summary, patch, meta.json, live summary ===
  replay summary.
- Failure: `is_error` (exit 0) → `AGENT_ERROR`/`agent_error`; non-zero exit →
  `AGENT_ERROR`/`nonzero_exit`; detect unavailable → `SPAWN_FAILED`; ENOENT
  spawn → `SPAWN_FAILED`; `createParser` throw / `feed` throw → `ADAPTER_ERROR`.
- Cancel: abort kills grandchild process (tree) and yields `run.cancelled` with
  `workspace.changed` kept before terminal.
- Persistence cap fallback on oversized adapter events / finalText.
- `workspace.outside_changed`: parent-tree write and git commit both recorded as
  facts without changing the terminal state; git project produces unified diff
  patch, non-git project produces hash manifest.
- Web: health, agents, projects CRUD, run E2E + SSE live/history (`?after=`),
  validation (400/404), `PROJECT_BUSY` 409 + parallel dirs + lock release,
  cancel SSE, actions (and `verify_rerun` 400), legacy grouping by workspace.dir
  vs `projectId=unassigned`.
- CLI: help, projects add/list, run (human/ndjson/json) through real adapter
  with `BATON_CLAUDE_BIN` fake `.js` (verifies resolved entry + default flags),
  failure exit codes, unavailable binary, replay new+legacy, actions.
- projects.js: CRUD, defaultAgent default, duplicate (win32 case-insensitive),
  invalid dirs, ordering, legacy entry normalization, corrupt file untouched.

## 3. Real Claude smoke (one run)

See `experiments/shell/evidence/README.md`. Summary:
- CLI `baton run` on temp copy of `fixtures/py-slugify`, real `claude.exe`
  (2.1.357) via adapter `default` profile, `shell:false`.
- exit 0, wall 15.5 s (`durationMs` 15395), status `succeeded`,
  runId `run_20261230020548_8b27c5fd`, sessionId
  `3b4ae38a-b1c4-4a8b-adb1-8b974e82fb47`, model
  `opencode-go/deepseek-v4.1-flash[1m]`.
- 23 events (17 agent.activity: raw 1, thinking 3, command 3, tool_use 3,
  tool_result 4, file_edit 1, message 1, status 1); 3 agent commands exit
  0 / 1 (baseline 5 of 7 failing) / 0 (7 pass); filesChanged `slugify.py`
  (modified); `outside_changed` none; patch = hash manifest (temp copy not a
  git repo; git diff path tested separately).
- Artifacts: `experiments/shell/evidence/claude-smoke/` (events.jsonl,
  meta.json, workspace.patch), `claude-smoke-result.json`, `claude-smoke-stderr.txt`.

## 4. API shape after S2

- `GET /api/health` → `{ok:true}`
- `GET /api/agents` → array `[{id,displayName,available,version,command?,reason?,permissionProfiles:[{id,label,description,isSandbox}],defaultPermission:"default"}]`
- `GET /api/projects` → `{projects:[project...]}`
- `POST /api/projects {dir,name?,defaultAgent?}` → 201 project | 400 | 409 `{code:"PROJECT_EXISTS",existingId}`
- `POST /api/runs {projectId?|dir,goal,agent?,permission?,parentRunId?,resumeOf?}` → 201 `{runId,status:"running"}`
  | 400 (`INVALID_AGENT`/`INVALID_PERMISSION`/…), 404 `PROJECT_NOT_FOUND`,
  409 `{code:"PROJECT_BUSY",activeRunId}`
- `GET /api/runs?projectId=<id|unassigned>` → `{runs:[summary...]}` (legacy runs get
  `legacy:true`; missing projectId matched by `workspace.dir`, else null/unassigned)
- `GET /api/runs/:id` → summary (active runs report `status:"running"`)
- `GET /api/runs/:id/events` → SSE replay+live, `Last-Event-ID`/`?after=`, final
  `event: summary`
- `POST /api/runs/:id/cancel` → 202 `{runId,status:"cancelling",cancelled:true}` | 200 | 409
- `GET/POST /api/runs/:id/actions` (`export_patch`/`accept_diff`/`mark_done`)
- `GET /api/runs/:id/patch`
- Static `/`, `/app.js`, `/styles.css` served unchanged.

## 5. UI status after S2 (for S3)

`src/web/public/*` was intentionally not redesigned. It still loads, but its JS
targets the old API/event model: it posts `/api/runs {goal,dir,verifyCommand}`
(new server ignores `verifyCommand` and launches real Claude when `dir` is
valid), expects v0 events (`step.*`, `verify.completed`) and summary fields
(`steps`, `llmCalls`, `verifyCommand`, `baseline`, `budget_exceeded`,
`verify_rerun` action). Timeline/result/retry panels will not render new runs
correctly; project list/new-task agent+permission selector/history grouping are
absent. Static shell is fine; S3 must rewrite the UI.

## 6. Left for S3

1. UI rewrite: projects list + add; new task (goal + agent selector showing
   only Claude Code with permission profiles `label/description/isSandbox`
   verbatim); live timeline for v1 events (message/thinking/command/tool/file_edit/raw);
   result page: files changed + diff/patch export, agent command list (all
   `command` events with truncated markers), `workspace.outside_changed` fact
   notice; Stop button; history grouped per project + `unassigned/legacy`
   read-only section (`legacy:true`); actions `export_patch`/`mark_done`.
2. Optional resume button (API `resumeOf` + parentRunId ready; P2).
3. Docs/README + `start-baton` launcher refresh for the new CLI/web flow.
4. Real browser walkthrough of the new UI + evidence.
