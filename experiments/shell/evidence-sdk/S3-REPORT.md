# BATON S3 report — Claude Agent SDK query() + BATON Windows spawn layer (ADR v4)

Local commit on `yobdcdoll/baton-spike-d1d3` (not pushed). Base: `1b043e7` (S2).

## 1. Dependency install

```bash
npm install @anthropic-ai/claude-agent-sdk@0.3.358
# added 108 packages in 4s
# node_modules ≈ 375 MB (SDK + optional win32 native claude binary ~328 MB)
```

- `package.json`: added `"dependencies": { "@anthropic-ai/claude-agent-sdk": "^0.3.358" }`.
- `package-lock.json`: created (first lockfile in repo), committed.
- `node_modules/` stays gitignored (not committed).
- Hand-written adapter `src/agents/claude-code.js` kept and tested as fallback.

## 2. Files added / changed

### Added
- `src/agents/win-spawn.js` — `resolveClaudeEntry()`, `spawnClaude()` (SDK
  `SpawnedProcess` compatible, `shell:false`, `windowsHide:true`), `killProcessTree()`,
  in-memory process registry (`listTrackedProcesses` / `getTrackedProcess` /
  `clearTrackedProcesses`: pid, parentPid, command, args, cwd, exit proof).
- `src/agents/claude-sdk.js` — SDK adapter (`query()`), streaming reconciliation
  (`stream_event` + complete assistant/user frames, per-block emit-once +
  flush), tool mapping (Bash/PowerShell → tool_use + command; Edit/Write/
  MultiEdit/NotebookEdit → file_edit + tool_result; others → tool_use +
  tool_result), approval/question via `canUseTool`, result/usage/is_error
  extraction, output caps + sha256 + `artifacts/` full copies, cancellation
  (interrupt → abortController.abort → killProcessTree).
- Tests: `test/claude-sdk-win-spawn.test.js` (8), `test/claude-sdk.test.js` (14),
  `test/claude-sdk-runner.test.js` (6).
- `experiments/shell/evidence-sdk/` — real SDK smoke artifacts + README + this report.

### Changed
- `src/agents/index.js` — primary `claude-code` = SDK adapter; handwritten adapter
  registered as `claude-code-direct` (non-visible fallback); `listAgents()` returns
  the primary only; `selectAdapter()` picks SDK unless `BATON_CLAUDE_IMPL=direct`
  or legacy `BATON_CLAUDE_BIN` override is set.
- `src/runner.js` — drives session adapters via `runSession()` (run dir/events/
  seq/single-writer, project mutex untouched in server, `workspace.changed`+patch,
  `workspace.outside_changed`, `meta.json`, `providerHandle`, terminal events all
  shared with S2); direct adapter path kept intact for fallback/S2 tests.
  `resumeOf` accepts `{sessionId, parentRunId?}` and records `parentRunId`.
- `src/replay.js` — `resumeOf` keeps `parentRunId`; command entries also carry
  `sha256` / `artifact` when present.
- `src/web/server.js` — `/api/agents` additionally passes through `sdkVersion` /
  `entryKind`; `resumeOf` accepts `parentRunId`. API shapes otherwise unchanged.
- `test/claude-adapter.test.js` — only the registry-identity test updated: primary
  `claude-code` is now the SDK adapter (has `runSession`); handwritten adapter is
  `claude-code-direct`. All other S2 tests unchanged.

### Not changed
- Batch UI (`src/web/public/*`), `src/projects.js`, `src/events.js`,
  `src/workspace.js`, `src/actions.js`, `bin/baton.js`, `src/event-caps.js`,
  and all S2 tests except the one registry assertion above.

## 3. Windows spawn resolution

`resolveClaudeEntry()` never returns `.cmd`/`.bat`; it returns
`{command, prefixArgs, kind:'native'|'node-bin', sourcePath, version?, via}`:

1. `BATON_CLAUDE_BIN` override (`.cmd` → resolve npm package beside it; `.js` →
   `node <file>`; other → existing file; missing → null).
2. PATH: `claude.exe` directly (win) / `claude` (posix).
3. PATH dir containing `claude.cmd`/`claude` →
   `<dir>/node_modules/@anthropic-ai/claude-code/package.json` `bin.claude`
   (`.exe` native, or `.js` via `process.execPath`).
4. `%APPDATA%\npm\node_modules\...` and `%USERPROFILE%\.local\bin\claude.exe`.

Resolved on this machine:
`C:\Users\rose\AppData\Roaming\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe`
(Claude Code 2.1.357).

`spawnClaude(options)` is the SDK `spawnClaudeCodeProcess` hook:
`child_process.spawn(entry.command, [...entry.prefixArgs, ...options.args],
{cwd, env, shell:false, windowsHide:true, stdio:['pipe','pipe','pipe']})`;
records PID + parentPid + exit code/signal. `killProcessTree(pid)`:
Windows `taskkill /T /F /PID <pid>`; POSIX `process.kill(-pid, 'SIGTERM')`
(+SIGKILL fallback).

## 4. SDK adapter details

- Session id: BATON generates `crypto.randomUUID()`; new run passes
  `options.sessionId`, resume passes `options.resume=<sessionId>` (never
  `--continue`); `system/init.session_id` is authoritative and written to
  `meta.agent.sessionId` + `meta.agent.providerHandle.nativeSessionId`.
- Permission mapping: `default` → `permissionMode:'acceptEdits'` +
  `canUseTool` (auto-allow, emits `agent.activity{kind:'approval'|'question'}`
  with tool/input/decision; `AskUserQuestion` → `question`); `full-access` →
  `permissionMode:'bypassPermissions'` + `allowDangerouslySkipPermissions:true`
  (no `canUseTool`). No `--permission-prompts`.
- Events: `system/init` → `agent.session`; text → `message`; thinking → `thinking`
  (ADR vocabulary); Bash/PowerShell tool_use → `tool_use` + `command` with
  `{command, exitCode, ok, output, sha256, artifact?}`; Edit/Write → `file_edit`
  + `tool_result`; other tools → `tool_use` + `tool_result`; approval/question;
  result → `status` activity `{subtype,isError,finalText,usage,...}`.
- Reconciliation: stream deltas accumulated per message.id/index; complete
  assistant frames are authoritative; emit-once per block regardless of
  frame/stop ordering; `flush()` emits stream-only partials on cancel/interrupt.
- Output caps: head 8 KiB + tail 2 KiB UTF-8-safe (finalText ≤16 KiB), sha256 of
  full text, `truncated:{omittedBytes}`, full output saved to
  `<runDir>/artifacts/<toolUseId|msgId|final_text>.txt`. Persistence layer
  (`src/event-caps.js`) still caps again.
- Cancellation: `query.interrupt()` (if present) → `abortController.abort()` →
  `killProcessTree(pid)`; adapter returns cancelled; runner appends
  `workspace.changed` (+ outside audit) then `run.cancelled{cancelled_by_user}`.

## 5. Tests

```bash
node --test "test/*.test.js"
# tests 82 | pass 81 | fail 0 | skipped 1 | duration ~3.2s
```

- Skipped 1: POSIX-only `resolveClaudeEntry` test on Windows (`process.platform` guard).
- S2 original 54 all green (registry test assertion updated as described).
- New:
  - `claude-sdk-win-spawn.test.js`: shim→exe / bin .js→node / PATH / APPDATA /
    home / shim-only→null / override / spawn args+shell:false+registry /
    .cmd refused / taskkill & POSIX group kill mocks.
  - `claude-sdk.test.js`: event reconciliation (text/thinking/tool_use/command/
    file_edit/tool_result/status), no duplicates both orderings, flush on
    interrupt, approval/question handler, stderr line cap, output caps +
    artifacts + sha256 multibyte, query() options for new/resume/default/
    full-access, cancel order (interrupt → abort → kill), failure paths.
  - `claude-sdk-runner.test.js`: runner E2E via mocked query (events/approval/
    artifacts/patch/meta.providerHandle/live===replay), is_error → AGENT_ERROR,
    nonzero exit → nonzero_exit, SPAWN_FAILED, ADAPTER_ERROR, cancel, resume
    options + resumeOf.parentRunId, selectAdapter fallback rules.

## 6. Real SDK smoke

See `experiments/shell/evidence-sdk/README.md`:
exit 0, wall 79.1 s (`durationMs` 78827), 31 events (25 activity: thinking 3,
message 3, tool_use 7, command 4 [exit 0/0/1/0], tool_result 4, approval 2,
file_edit 1, status 1), `slugify.py` modified, 8 artifacts, sessionId
`0feb5f53-fba8-47e6-9569-7e8ba90eb24c`, providerHandle with pid 14640 and real
`claude.exe` path, usage in 24774 / out 1401, finalText all 7 tests pass.

## 7. Remaining / notes

1. UI rewrite (new API + v1/SDK events, projects list, new-task form, timeline
   with approval/question/file_edit/command, result/diff/commands, stop, history)
   is still pending — this batch only swapped the backend main path to SDK.
2. `AskUserQuestion` is recorded (`kind:'question'`) and auto-allowed without a
   real answer; headless goals should not rely on interactive questions. Future:
   answer/deny from UI.
3. CLI permission rules may auto-allow some Bash calls without invoking
   `canUseTool` (observed 2 approvals for 4 Bash calls); every command/output is
   still captured from `tool_result` as `command` events, so result-page command
   list is complete.
4. SDK install adds ~375 MB (`node_modules` gitignored; optional native binary
   included). We spawn the machine's existing `claude.exe` via the hook; the
   bundle weight could be trimmed later if needed.
5. Real SDK resume/cancel were not smoked (mock-tested: `options.resume`, no
   `--continue`; interrupt→abort→kill order); the direct fallback path has real
   CLI resume/cancel evidence from S1/S2.
6. `claude.cmd` without sibling `node_modules/@anthropic-ai/claude-code` yields
   `available:false` with a clear reason; set `BATON_CLAUDE_BIN` to the real
   `claude.exe`/`cli.js` in that case.
