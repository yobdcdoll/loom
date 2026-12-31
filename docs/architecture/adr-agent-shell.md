# ADR: LOOM Phase 1 = Thinnest Shell (One Session = One External Agent)

- Status: Proposal v4 (v3 narrowed to Claude Code only; **v4 based on Orca/T3 research switches to driving the locally logged-in claude CLI via `@anthropic-ai/claude-agent-sdk`'s `query()`, with a self-built Windows spawn layer**, replacing the main path of hand-written spawn claude.exe + parsing stream-json; the implemented hand-written adapter is retained as fallback)
- **Implementation status note (2026-12-31)**: the second runtime agent **Codex** has been integrated (`src/agents/codex.js`, `codex-cli 0.179.0` measured): `codex exec --json --skip-git-repo-check -s <sandbox> [-m <model>] <prompt>` / `... resume <thread_id> <prompt>` (options before `resume`); entry `resolveCodexEntry()` resolves `bin/codex.js` along `@openai/codex` package.json `bin` (never spawns `.cmd`), `spawnCodex()` stdin=`ignore`; permission profiles `default`→`-s workspace-write`, `read-only`→`-s read-only` (both `isSandbox:true`, sandbox provided by Codex CLI), `full-access`→`--dangerously-bypass-approvals-and-sandbox`; JSONL events normalized to the same LOOM v1 vocabulary (`thread.started`→`agent.session`, `reasoning`→`thinking`, `agent_message`→`message`+finalText, `command_execution`→`tool_use`+`command`, `tool_call`→`tool_use`+`tool_result`, `file_change`→`file_edit`, `turn.completed`→`status`+usage, `turn.failed`/`error`→AGENT_ERROR, unknown items→`raw`); `sessions.claudeSessionId` stores `thread_id` for Codex; `capabilities.supportsFollowup:false` (input disabled during run + backend 409 `FOLLOWUP_UNSUPPORTED`), `supportsSubagents:false` (Codex does not report subagents), `agentAssignedSessionId:true`; `/api/agents` returns `[claude-code, codex]`, including their respective `models` (Codex only has the default item)/`permissionProfiles`/`capabilities`. DSH is still not integrated. See `docs/architecture/boss-trial.md` §14 and `experiments/shell/codex/`.
- Date: 2026-12-30
- Decision makers: boss / lead; author: builder
- Background: boss's decision — "Phase 1 is one session = one external agent you choose (one of Claude Code / Codex / DSH), the shell only handles wrapping, display, and archiving" "leave everything to the agent to self-test, the shell only displays"; later the boss added: "implement only claudecode first, others can be extended later".
- v4 SDK adoption conclusion (measured): `npm install @anthropic-ai/claude-agent-sdk` 17s, node_modules about 378MB (including optional platform package win32-x64 with bundled claude.exe about 328MB; the locally installed claude.exe can be used via `pathToClaudeCodeExecutable`/`spawnClaudeCodeProcess`); SDK 0.3.358's `query()` local smoke succeeded (`reply OK`, 2637ms, returning session_id/result). SDK provides `spawnClaudeCodeProcess` hook (we do our own Windows spawn resolution), `canUseTool`, `sessionId`/`resume`, `permissionMode`, `includePartialMessages`, `interrupt()`.
- Review revision record (v2): ① Windows `.cmd` shims must not be spawned directly, must resolve the real executable; ② Claude headless adds `--permission-prompts none`, permission profiles renamed truthfully, explicitly non-OS-sandbox; ③ per-project mutual exclusion (only one run allowed in the same directory at a time); ④ event output size cap and truncation markers; ⑤ DSH default profile must not directly use unverified presets (DSH integrated last); ⑥ attribution rule for old runs without projectId + retain post-hoc parent-tree audit as archival fact (not a blocking gate).
- v3 narrowing: Phase 1 delivers only the Claude Code closed loop (project/workspace list → new task → start real claude.exe headless → live display + archive → at end per-file diff + agent self-test output → stop → history → export patch + new start-loom entry). Retain the adapter registry and agent selector structure (Phase 1 UI only shows Claude Code available/one option); Codex/DSH adapter and sandbox/`--json` spike moved out of this round, extended in Phase 2. Time saved is used for real walkthroughs and bug fixing.

## Decision

LOOM is a local shell: **project/workspace list → task sessions within a project → new task (one-sentence goal + select agent) → start the selected agent CLI subprocess (cwd=project directory) → live display and archive of the process → at end show per-file diff and the agent's own command/test output → stop button → history review → export patch**.

**Explicitly out of scope**: LOOM independent verification command/verification panel/verify-detect, directory boundary blocking gate, step/time/stagnation budgets, auto-retry, 2-step plan card; **this phase no Codex / DSH adapter** (retain interface and selector structure, extend in Phase 2).

## 0. Integration (v4): SDK `query()` + Self-built Windows Spawn Layer

- Main path: LOOM starts a Claude session via `@anthropic-ai/claude-agent-sdk`'s `query({ prompt: AsyncIterable<SDKUserMessage>, options })`; prompt is constructed using a streaming queue (`AsyncIterable`) to enqueue user messages, the SDK internally drives the CLI with `-p --input-format stream-json --output-format stream-json`; LOOM only does event translation and archiving.
- Windows spawn layer (LOOM's own, `src/agents/win-spawn.js`): the SDK does not do PATH/PATHEXT lookup and cannot directly start `.cmd`. Resolve `claude.cmd` from PATH/common install locations to the real `claude.exe` (local: `%APPDATA%\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe`) or `node + cli.js`; pass our spawn via `spawnClaudeCodeProcess(options)` hook (`shell:false`, `windowsHide:true`, `cwd`, `env`), record PID and process tree for exit proof and `taskkill /T /F`; **must not run the chat protocol with `shell:true`**.
- Permissions: map SDK `permissionMode` — default profile `acceptEdits` + `canUseTool` callback (auto-allow and record approvals/questions, no popup); advanced profile `bypassPermissions` + `allowDangerouslySkipPermissions:true`. Does not rely on `--permission-prompts`. Copy is truthful: none is an OS sandbox.
- Sessions: LOOM generates stable UUID `sessionId` (first open `options.sessionId`; continued chat `options.resume`), `meta.json` records `agent:{sessionId, nativeThreadId?, providerHandle?}`; does not rely on `--continue`.
- Events: consume SDK-parsed complete messages (system/assistant/user/result) + `stream_event` increments (`message_start` + `text_delta`/`thinking_delta`/`input_json_delta` accumulation), then reconcile with final assistant/user frames by `message.id`+block order; normalize into LOOM entries (see §3): user/assistant messages, reasoning, tool-call (tool_result attached back by `tool_use_id`), command_execution / file_change, approvals/questions listed separately; output header 8KiB+tail 2KiB+sha256 bounded and stored in event, full content separately in `artifacts/`. Keep LOOM event envelope v1.
- Cancellation: first `query.interrupt()`, then close subprocess and kill process tree (Windows `taskkill /T /F`). Background: agent subprocess is hosted inside the local service process, browser close does not interrupt. Same-project mutual exclusion retained (409).
- Fallback: if SDK installation/run is unavailable, fall back to the implemented and tested hand-written path (`src/agents/claude-code.js` directly starting `claude.exe` + self-parsing stream-json, S1/S2 landed, 139/54 tests and real smoke passed). In this measurement the SDK is available, use the SDK main path.

## 1. Agent Adapter Interface (`src/agents/<id>.js`, one implementation per CLI)

| Method | Responsibility |
|---|---|
| `id` / `displayName` | `claude-code`, `codex`, `dsh` |
| `detect()` | Resolve the **real executable entry** and run `--version`: Claude uses real `claude.exe` (or the node package entry .js, run with `process.execPath`), Codex uses `node <codex.js>` (or real exe), DSH uses its real entry (node + .js/exe, TBD); **must not directly spawn `.cmd`/`.bat` shims** (Node 24 `spawn(shell:false)` throws EINVAL for `.cmd`; when `where` finds `.cmd` must resolve along package.json `bin` to real script/exe). Return reason if unavailable |
| `permissionProfiles` | Truthfully named and described per agent (§5): default profile `default` + advanced profile `full-access`; each profile has `label`, `description`, `isSandbox` fields, UI displays the description directly, must not call a non-sandbox profile "workspace-only edits" |
| `buildLaunch({goal, cwd, permission, model?})` | Returns `{command, args, env?, stdin?}`, `command` must be absolute path to real exe or `process.execPath` (node); **directly `spawn(..., {shell:false})`, no shell, no command-string assembly**; goal passed via arg or stdin |
| `createParser()` | Consume stdout line/block by line/block (stderr separate), produce normalized events (§3), extract `sessionId`, `model`, usage, is_error, finalText; non-JSON lines not dropped (converted to `raw`/message) |
| `classifyExit({code, signal, cancelled, parsed})` | Terminal state: `cancelled` (user stop) > `completed` (exit 0 and not is_error) > `failed` (non-zero/error), with `reason` and `exitCode` |
| `resumeArgs({sessionId, prompt?})` | For "continue this session": Claude `--resume <id>`; Codex `codex exec resume <id>`; DSH `--session-id <id>` |
| `capabilities` | `streamJson`, `resume`, `usage`, `approvals` (headless are all non-interactive) |

## 2. Process Lifecycle

1. **Start**: `spawn(command, args, {cwd: project.dir, env: {...process.env, ...adapterEnv}, windowsHide:true, shell:false, stdio:['pipe','pipe','pipe']})`; `command`/`args` come from adapter `buildLaunch`'s real entry (§1, never via `.cmd` shim or shell). LOOM sets no total time/step budget; the only interruption source is the user clicking "Stop".
   **Per-project mutual exclusion**: lock by normalized project directory (server-side in-memory map `activeProjects: Map<normalizedDir, runId>`); when a directory already has a non-terminal run, a new `POST /api/runs` returns `409 {code:"PROJECT_BUSY", activeRunId}`, no queueing; different directories can run in parallel. Released on process exit/terminal/cancellation; after service restart, runs without terminal state are treated as incomplete and do not hold locks.
   `run.queued` persisted (goal, agent, permission, workspace{dir, baselineHead}) → `run.started` → `agent.launched{agentId, version, permission, cwd}`.
2. **Streaming parse**: stdout increments fed line by line to `adapter.createParser()` → each normalized event immediately appended to `events.jsonl` (seq monotonic, v=1) and pushed to UI via SSE; stderr goes to `agent.activity{kind:"raw", stream:"stderr"}` (bounded truncation). Does not wait for a whole step to finish.
3. **Session id archival**: once parsed, send `agent.session{sessionId, model?}` and write to `meta.json.agent.sessionId`, for resume/audit.
4. **Cancel**: `POST /api/runs/:id/cancel` → kill **process tree** (Windows: `taskkill /T /F /PID`; POSIX: process group `kill(-pgid)`) + mark `cancelledByUser` → terminal `run.cancelled{reason}`. Already-produced events and files the agent already changed are retained; `workspace.changed` is still computed after cancellation.
5. **Exit**: wait for subprocess close → `classifyExit` → append `workspace.changed{files, patchSha256, headBefore, headAfter}` (snapshot before run vs snapshot after exit; write `workspace.patch`) → terminal `run.finished{finalText, exitCode}` or `run.failed{error:{code, message, exitCode}}`. **Does not run the LOOM verification gate**.
   **Post-hoc audit (archival fact, not a blocking gate)**: after exit LOOM (not the agent) does one parent-directory/outside-project change audit (bounded parent-tree snapshot + `.git` fingerprint, reusing `workspace.js` audit logic, only once before/after run, not per-command blocking): on discovering changes outside the project directory or `.git` modified (e.g. agent auto-commit), append `workspace.outside_changed{paths[], gitChanged, detail}` as **fact archival** and truthfully display on the results page; **does not block, does not change run terminal state, does not judge failure** (the shell only wraps/displays/archives).
6. **Event output cap**: per-event payload size cap — command/tool_result/raw output retains head 8 KiB + tail 2 KiB (by UTF-8 bytes, truncate on overflow and write `truncated:{omittedBytes}`), `summary`/`finalText` cap 16 KiB, stderr single-line cap 2 KiB; dual-layer guard in parser and persistence layer, preventing oversized output from blowing up logs/pages.
7. **Background/crash**: process hangs off the local Node service, browser close/minimize does not interrupt; terminal state notified via SSE/notification. If the service crashes, the log stops without terminal state (replay `incomplete`); known sessionId archived, can resume later.
8. **Recovery** (interface ready, UI button P2): "continue this session" = new run (`parentRunId` + `resumeOf:{sessionId}`), adapter starts with `resumeArgs`; original run log read-only unchanged.

## 3. Unified Event Vocabulary (v=1, keeping the `{v, seq, ts, runId, type, payload}` envelope and append-only JSONL)

| Event | Timing | payload (frozen fields) |
|---|---|---|
| `run.queued` | before start | `task:{goal, agent:{id}, permission}`, `workspace:{dir, baselineHead}`, `projectId?`, `parentRunId?`, `origin`, `resumeOf?{sessionId}` |
| `run.started` | process spawned | `{}` |
| `agent.launched` | after spawn | `{agent:{id, version}, cwd, permission}` |
| `agent.session` | session id parsed | `{sessionId, model?}` |
| `agent.activity` | during process | `{kind, summary, detail?}`; kind ∈ `message` (assistant text), `thinking`, `tool_use{name,inputSummary}`, `tool_result{name?, ok, outputSummary}`, `command{command, exitCode, output}` (**commands/tests run by the agent itself**), `file_edit{path?, summary}`, `status`, `raw{stream, text}`; large output truncated per §2.6 with `truncated{omittedBytes}` |
| `workspace.changed` | before terminal (runner appends, not agent) | `{files:[{path, change, sha256Before, sha256After}], patchSha256, headBefore, headAfter}` |
| `workspace.outside_changed` | before terminal (post-hoc audit fact, optional) | `{paths:[...], gitChanged:boolean, detail?}`; **archival/display only, does not change terminal state, does not judge failure** |
| `run.finished` | terminal | `{finalText, exitCode}` (succeeded) |
| `run.failed` | terminal | `{error:{code, message, exitCode?, reason?}}` (code ∈ `AGENT_ERROR`/`SPAWN_FAILED`/`ADAPTER_ERROR`) |
| `run.cancelled` | terminal | `{reason}` |

- Compatibility rules retained: new optional fields allowed, unknown passive events ignored, terminal state unique and irreversible, sorted by seq, trailing half-line tolerated `truncatedTail`, no terminal state `incomplete`.
- Old v0 event vocabulary (`step.*`/`llm.responded`/`tool.called`/`verify.completed`/`handoff`/`budget.exceeded`) retired; old run logs kept on disk, marked "old prototype" in history for read-only display, not migrated.

## 4. Session Storage and runs Compatibility

- Directory unchanged: `<dataDir>/runs/<runId>/`: `events.jsonl`, `actions.jsonl`, `meta.json`, `workspace.patch`, `workspace.diff`, `baseline-snapshot.json` (optional).
- `meta.json`: `{runId, goal, agent:{id, version, permission, sessionId, model}, projectId, workspace:{dir, baselineHead}, startedAt, endedAt, durationMs, exitCode, status, usage?}`.
- Project registration: `<dataDir>/projects.json` (`src/projects.js`, from loom-b-pure WIP: id/name/dir/defaultAgent/createdAt/updatedAt; default agent remembers last selection).
- **Old run (no projectId) attribution rule**: do not rewrite old logs; when reading, normalize by `run.queued.workspace.dir` and exact-match against projects' dir — if matched, attributed to that project (read-only display), if not matched attributed to "unassigned / old prototype" group (separate entry at bottom of history page/sidebar); old runs cannot resume and do not participate in project mutual-exclusion locks.
- Routes: `GET/POST /api/projects`; `POST /api/runs {projectId|dir, goal, agent, permission?}`; `GET /api/runs?projectId=`, `GET /api/runs/:id`, `/events`(SSE), `/cancel`, `/actions`, `/patch`; `GET /api/agents` (available agent list/version/default permission).
- API changes are reversible by default; old `/api/runs` response keeps minimal compatibility (summary still includes status/steps?→changed to activityCount).

## 5. Permission Profiles (headless cannot pop approval; naming and descriptions must be truthful)

Profiles are uniformly called `default` (default) and `full-access` (advanced, explicitly enabled, per task); each profile provides `label`/`description`/`isSandbox` from the adapter, UI displays them verbatim, **must not call a non-sandbox profile "workspace-only edits"**.

| Agent | Default profile `default` (truthful description) | Advanced profile `full-access` | Sandbox nature |
|---|---|---|---|
| Claude Code | SDK `query()` + `permissionMode:'acceptEdits'` + `canUseTool` callback (auto-allow and record approvals/questions, no popup); SDK drives CLI via streaming stdin | `permissionMode:'bypassPermissions'` + `allowDangerouslySkipPermissions:true` | **Non-OS sandbox**; description says "can edit and execute commands without approval popups; does not restrict command reach" |
| Codex (**integrated on 2026-12-31**, see implementation status note at top) | `exec --json --skip-git-repo-check -s workspace-write` (stdin ignore); `codex exec` does not stream-append | `--dangerously-bypass-approvals-and-sandbox` (do not mix `-s` / `--approve-for-me`) | Codex CLI built-in sandbox (`isSandbox:true`); default/read-only constrained by Codex sandbox, not a LOOM implementation |
| DSH (**Phase 2**, not implemented this round) | Review measured that its presets lean toward the danger-full-access class; cannot enter default profile before Phase 2 verification | TBD | TBD |

- All profiles do not pop interactive approvals (headless); user "Stop" can kill the process tree anytime.
- Phase 1 only implements Claude Code's two permission profiles; `src/agents/index.js` retains the registry structure, later just add Codex/DSH files; Phase 1 UI agent selector has only Claude Code as one available item (others can be hidden or marked "coming soon"). **2026-12-31 update**: Codex has been integrated into the same registry as the second visible agent (three profiles: `default` / `read-only` / `full-access`, each label/description/isSandbox displayed truthfully); DSH still not integrated.

## 6. Old Module Retirement / Retention

- **Retired**: `providers/anthropic.js`, `llm.js`, `agent-loop.js`, roles/handoff, `verifier.js`, `verify-detect.js` (b-pure WIP, no longer needed), limits/budget/stagnation (`limits.js` deleted), `tools/run_command|file-tools`, workspace guard/deny **blocking** semantics (per-command static check/command deny/blocking flow retired).
- **Retained**: `events.js` (envelope/append/half-line tolerance/seq validation), `projects.js` (tests to be added), workspace snapshot/diff/patch export, **post-hoc audit** (parent-tree snapshot + `.git` fingerprint, only once each before/after run, producing `workspace.outside_changed` archival fact, no blocking, no failure judgement), actions log, UI components (timeline/results area/diff display/history/export/cancel/layout fixes and multi-viewport self-check), `start-loom` launcher and `.env` mechanism, Tauri 2 thin shell measurement.
- Branch: keep using `yobdcdoll/loom-spike-d1d3` (including WIP 3ae09c2 UI fixes and diff display); b-pure branch only takes `src/projects.js`, the rest not merged.

## 7. Pending Spike Verification / Hand-off

1. **Phase 2**: Codex adapter (`exec -s workspace-write` Windows sandbox measurement, `--json` event mapping, `exec resume`) — **implemented on 2026-12-31** (see top note and `boss-trial.md` §14; in-run input unsupported and subagents not reported documented truthfully as limitations); DSH adapter (`--json` events, permission preset verification; review notes its presets lean danger-full-access) still to do.
2. **Claude default profile record** (Phase 1 mandatory): under `--permission-prompts none --permission-mode acceptEdits --allowedTools Read,Edit,Write,Bash`, whether any commands are still denied, and the real `claude.exe` entry path (ban `.cmd`) — confirmed in the S1 batch record.
3. Whether the resume button enters Phase 1 UI (interface ready first; Phase 1 UI only has stop/history/export patch).
4. Results page "agent's own test output" data source definition: the results page displays the `command` event list (all, with truncation markers), does not guess test frameworks.
