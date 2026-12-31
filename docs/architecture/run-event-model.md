# LOOM run / task / event contract v0

Status: **contract v0 (decided)**. On 2026-12-29 the boss decided: all 5 recommendations of the independent review `event-model-review.md` are **accepted**; the core language stays **TS/Node**; the launch platform is **Windows first**; the desktop shell is a **Tauri 2 thin shell** (does not affect this step). This is still a one-way door; this document only records the decided content and explicitly deferred items.
Implementation: `src/run-state.js`, `src/events.js`, `src/replay.js`, `src/task.js`, `src/workspace.js`, `src/actions.js`, `src/agent-loop.js`, `src/runner.js`, `src/transport.js`, `src/tools/*`, `src/providers/*`, `src/web/server.js`, `bin/loom.js`.
Verification: `test/*.test.js` (node --test); pre-D4 drill and analysis: `experiments/d4-pre/`.

## 0. Decision record (2026-12-29)

All 5 review points are adopted as the frozen semantics of contract v0:

1. **Terminal semantics**: `succeeded` must mean verification passed. Verification is executed by the orchestrator (runner / agent loop, not the LLM acting on its own) after the LLM wraps up (no tool_call); failed output is fed back into the implementation step for retry, default `maxVerifyRetries=2` (initial verification + ≤2 retry rounds, at most 3 verifications in total); if it still fails -> `run.failed{code:"VERIFICATION_FAILED"}`, never `run.finished`; no verification configured -> `run.failed{code:"VERIFICATION_REQUIRED"}` (no silent success).
2. **Contract versioning**: every event gets a top-level `v` (=1); new fields are optional; consumers ignore unknown passive event types (under running, ignore and record in summary `unknownTypes`); freeze `usage{inputTokens,outputTokens,totalTokens}`, `provider{name,model}`, `error{message,name,code,retryable}`; step-level events carry `actor` (from D7–D9 the default is `implementer` / `verifier`; early v0 logs use `"main"`, replay-compatible).
3. **workspace/diff source of truth**: `run.queued` records `workspace{dir,baselineHead}`; before the terminal state the runner appends `workspace.changed{files[],patchSha256,headBefore,headAfter}`; `files` elements are frozen as `{path,change,sha256Before,sha256After}` (`change ∈ added|modified|deleted`); `run_command` adds command-level deny and post-hoc HEAD/out-of-bounds rechecks, rejecting records `tool.result ok=false` and feeds back.
4. **Post-terminal action modeling**: `events.jsonl` is read-only after the terminal state, no more appends; user actions/results are written to a separate `<dataDir>/runs/<runId>/actions.jsonl`; rerun/edit-a-step = a new run, `run.queued` carries `parentRunId` + `origin`.
5. **Single writer and crash tail**: run directory created exclusively (prevents same-runId double writes, conflicts rejected); `readEvents` only tolerates a trailing half-line without a newline and marks `truncatedTail`, bad lines in the middle still error; a summary with no terminal state has `status:"incomplete"`; replay sorts by `seq`; negative `durationMs` is clamped to 0 and marked `clockAnomaly`.

**D7–D9 additions (backward compatible, `v` still 1)**: explicit dual-role steps for implementer and verifier; new passive event `handoff{from,to,reason,attempt}`; the verifier runs in an independent step (`actor = roles.verifier`), verification steps and retry steps count toward `maxSteps`/`maxMs`/`maxTokens`; `budget.exceeded` payload adds `attempt`; `run.queued` adds `task.roles` and `maxVerifyRetries`; summary adds `roles`, `handoffs`, `maxVerifyRetries`. Old logs (`actor:"main"`, no handoff/roles) remain replayable.

**D9.5 additions (A4/A5 enforced, backward compatible, `v` still 1)**: `run_command` adds static command path checking + parent directory tree snapshot auditing (`WORKSPACE_ESCAPE`) + `.git` integrity fingerprint auditing (`GIT_MUTATION_DETECTED`); both are **fatal** error codes, and once triggered `run.failed{code}` is written, never `succeeded`. The former `COMMAND_DENIED` is folded into `GIT_MUTATION_DETECTED` (static deny of git write commands), and the former `WORKSPACE_VIOLATION` is split into `WORKSPACE_ESCAPE` (paths outside the directory/outside the parent repository) and `GIT_MUTATION_DETECTED` (git state changes).

## 1. Run state machine

```
(none) ──run.queued──► queued ──run.started──► running ──run.finished──────► succeeded  (terminal)
                        │                       ├────run.failed─────────► failed     (terminal)
                        │                       ├────run.cancelled──────► cancelled  (terminal)
                        │                       └────budget.exceeded────► budget_exceeded (terminal)
                        ├────run.failed──────────────────────────────────► failed
                        └────run.cancelled───────────────────────────────► cancelled
```

| Current state | Allowed events → next state |
|---|---|
| `(none)` | `run.queued` → `queued` |
| `queued` | `run.started` → `running`; `run.failed` → `failed` (e.g. missing verify config: `VERIFICATION_REQUIRED`, does not enter running, does not call the LLM); `run.cancelled` → `cancelled` |
| `running` | Passive events (see §3) keep `running`; `run.finished` → `succeeded`; `run.failed` → `failed`; `run.cancelled` → `cancelled`; `budget.exceeded` → `budget_exceeded` |
| Terminal (`succeeded`/`failed`/`cancelled`/`budget_exceeded`) | Any event is rejected (single terminal state, irreversible) |

- The terminal event is the last event; `budget.exceeded` is itself a terminal event.
- For any run that has entered `running`, before the terminal state the runner must append `workspace.changed` (for `succeeded` / `failed` / `cancelled` / `budget_exceeded`; if the internal snapshot fails, it becomes `run.failed{code:"WORKSPACE_SNAPSHOT_FAILED"}`).
- Legality is defined only in `nextState(currentState, type)`; both log writing (`EventLog.append`) and replay (`replayEvents`) share it; illegal transitions throw `StateTransitionError`.
- The terminal state can be reached mid-step (e.g. budget exceeded or cancellation during tool/verification execution): no `step.finished` is appended; replay distinguishes via `stepsStarted`/`stepsCompleted`.

## 2. Event top-level fields and compatibility rules

Each event is one JSONL line, with **exactly 6 top-level fields**:

| Field | Type | Description |
|---|---|---|
| `v` | number | schema version, currently `1` (absent treated as legacy v1, compatible with D1–D3 logs; `v !== 1` rejected) |
| `seq` | integer | starts at 1 per run, +1 each time; replay sorts by `seq`, not by `ts`/file order |
| `ts` | ISO-8601 string | wall clock time when written; display only, consumers must not rely on its monotonicity |
| `runId` | string | `run_<UTC timestamp>_<8-char hex>` |
| `type` | string | event type (§3) |
| `payload` | object | event payload (plain JSON object) |

**Compatibility rules (frozen)**:
- New payload fields are always optional; consumers ignore fields they do not recognize.
- When a consumer encounters an unknown `type`: if the current state is `running`, treat it as a passive event, ignore it, and record the type in summary `unknownTypes` (deduplicated and sorted); unknown types encountered in `queued` or after the terminal state are still rejected. Unknown future state-transition events must bump `v`.
- `v` mismatch (e.g. `v:2`) is rejected directly. No field-level migration (v0 scope).
- Serialization convention: numbers are finite JSON numbers; missing optional string fields use `null` (not omitted/`undefined`); `ts` is UTC ISO-8601.

## 3. Event types and frozen fields

| Event type | State transition | payload fields (frozen) |
|---|---|---|
| `run.queued` | → `queued` | `task:{goal, inputs:string[], context:object, roles:{implementer:string,verifier:string}, verify?:{command:string}}`, `budget:{maxSteps,maxMs,maxTokens}`, `provider:{name,model}`, `workspace:{dir,baselineHead:string\|null}`, `parentRunId:string\|null`, `origin:string` (e.g. `cli` / `web` / `run` / `rerun`), `maxVerifyRetries:integer` (default 2; old logs missing it are treated as 2) |
| `run.started` | `queued` → `running` | `{}` |
| `step.started` | passive | `step` (from 1), `actor` (implementation step = `roles.implementer`, default `"implementer"`; verification step = `roles.verifier`, default `"verifier"`) |
| `llm.responded` | passive | `step`, `actor` (implementer step only), `text:string\|null`, `toolCall:{name,arguments}\|null`, `usage:{inputTokens,outputTokens,totalTokens}` (frozen; always `totalTokens === inputTokens + outputTokens`) |
| `tool.called` | passive | `step`, `actor` (implementer), `callId` (`call_<step>`), `name`, `arguments:object` (self-describing tool) |
| `tool.result` | passive | `step`, `actor` (implementer), `callId`, `name`, `ok:boolean`, `exitCode:number\|null`, `stdout:string`, `stderr:string`, `truncated:{stdout,stderr}`, `timedOut:boolean`, `aborted:boolean`, `durationMs:number`, `error?:{message,code?}` (fatal error codes for boundary violations: `WORKSPACE_ESCAPE` out-of-directory write/out-of-bounds path, `GIT_MUTATION_DETECTED` git write/history or `.git` state change; other tool errors have no code) |
| `step.finished` | passive | `step`, `actor`, `outcome:"final" \| "continue"` (implementer gives a wrap-up candidate → `"continue"`; verifier passes → `"final"`; failure/retry → `"continue"`) |
| `handoff` | passive (running only) | `from:string` (role name), `to:string` (role name), `reason:"verify" \| "verification_failed"`, `attempt:integer` (from 1; for `implementer→verifier` = the upcoming verification round, for `verifier→implementer` = the verification round that just failed and will be retried) |
| `verify.completed` | passive | `step` (verifier step number), `actor` (verifier), `attempt:integer` (from 1), `ok:boolean`, `exitCode:number\|null`, `command:string`, `stdout:string`, `stderr:string`, `truncated:{stdout,stderr}`, `timedOut:boolean`, `aborted:boolean`, `durationMs:number` |
| `workspace.changed` | passive (appended by the runner before terminal) | `files:[{path:string, change:"added"\|"modified"\|"deleted", sha256Before:string\|null, sha256After:string\|null}]`, `patchSha256:string`, `headBefore:string\|null`, `headAfter:string\|null` |
| `budget.exceeded` | `running` → `budget_exceeded` (terminal) | `step:number\|null`, `limit:"maxSteps"\|"maxMs"\|"maxTokens"`, `limitValue:number`, `observed:number`, `attempt:integer` (see §4 budget semantics) |
| `run.finished` | `running` → `succeeded` (terminal) | `finalText:string` |
| `run.failed` | `queued`/`running` → `failed` (terminal) | `step:number\|null`, `error:{message:string, name:string, code:string\|null, retryable:boolean}` (all four frozen fields always present) |
| `run.cancelled` | `queued`/`running` → `cancelled` (terminal) | `reason:string`, `step?` |

### 3.1 Roles, handoff, and verification semantics (point 1 / D7–D9)

- **Two roles** (names configurable: `task.roles = { implementer, verifier }`, default `implementer` / `verifier`; CLI `--roles '<json>'`, `POST /api/runs { roles }`, `runTask({ roles })`):
  - **Implementer**: an LLM step = one `provider.complete` + optionally one tool call (file tools / `run_command`). `step.started`, `llm.responded`, `tool.called`, `tool.result`, `step.finished` have `actor = roles.implementer`.
  - **Verifier**: a deterministic policy (C1 default `createCommandVerifier()`: runs `task.verify.command` inside the task directory through the restricted command executor; timeout/cancel/deny/workspace guard apply equally; **does not call an LLM**). The verifier has **its own step**: `step.started` → `verify.completed` → `step.finished`, `actor = roles.verifier`. The verification policy is replaceable: `runTask({ verifier: { execute(ctx) } })` (thin interface in `src/verifier.js`; must honor the signal/timeout contract), and the loop normalizes the result before writing `verify.completed`.
- **Explicit handoff** (`handoff { from, to, reason, attempt }`, passive event, accepted only while running):
  - Implementer replies with **no tool_call** (wrap-up candidate) → `step.finished{actor:implementer, outcome:"continue"}` → `handoff{from:implementer, to:verifier, reason:"verify", attempt:k}` → verifier step.
  - Verification fails and retry is allowed (`attempt <= maxVerifyRetries`) → `step.finished{actor:verifier, outcome:"continue"}` → `handoff{from:verifier, to:implementer, reason:"verification_failed", attempt:k}` → next implementer step.
  - Verification passes → `step.finished{actor:verifier, outcome:"final"}` → runner `workspace.changed` → `run.finished` (no handoff).
  - Verification fails and retries are exhausted (`attempt > maxVerifyRetries`) → `run.failed{code:"VERIFICATION_FAILED"}` (no handoff).
  - When budget/cancellation prevents a handoff: check budget first, write `budget.exceeded` / `run.cancelled` without emitting a handoff.
- `verify.completed.ok = (exitCode === 0 && !timedOut && !aborted && result ok)`. `attempt` increments from 1 within the run (initial verification = 1, retries = 2, 3…).
- **Retry feedback** (verification failed and retry allowed): append the verification command, exit code, and output summary as a user feedback message to the implementer conversation (`Verification failed (attempt k of maxRetries+1; command: ...; exit code: ...)` + output, output truncated to 8000 characters and marked `...[truncated]`), then enter the next implementer step.
- **`task.verify` not configured**: right after `run.queued` the runner writes `run.failed{step:null, error:{code:"VERIFICATION_REQUIRED", name:"VerificationRequiredError", ...}}` directly, without emitting `run.started` or calling the LLM.
- Verification command timeout (`toolTimeoutMs`, default 30s) counts as one failed verification (retryable); when `maxMs` expires/cancel occurs, it goes directly to `budget.exceeded`/`run.cancelled` (a `verify.completed{aborted:true}` is still recorded beforehand).
- After retries, `succeeded` is based only on the last `verify.completed{ok:true}`; `finalText` is the implementer reply text that produced that passing verification.

### 3.2 workspace / diff source of truth (point 3)

- **Baseline**: at run creation, snapshot the task directory: `run.queued.workspace = { dir: absolute path, baselineHead: git rev-parse HEAD or null }`. Snapshot scope: regular files inside the task directory (SHA-256), excluding `.git`, `node_modules`, `__pycache__`, and the local data directory if inside the workspace; does not follow symlinks.
- **Before the terminal state** the runner compares the baseline with the terminal snapshot, produces `workspace.changed`, and writes `<runDir>/workspace.patch` (`patchSha256` is the sha256 of that file's content):
  - The changed file list `files` is sorted by path, `change ∈ added|modified|deleted`, unchanged files do not appear;
  - Git workspace: `patch` is `git diff HEAD` (tracked files) + unified diff of untracked newly added files (binary files recorded as `Binary files ... differ`);
  - Non-git workspace: `patch` is a deterministic hash manifest (not an applicable unified diff, stated in the file), `patchSha256` hashes the manifest text;
  - `headBefore = workspace.baselineHead`, `headAfter` is the actual terminal `git rev-parse HEAD` (null for non-git).
- **`run_command` constraints and A4/A5 enforcement** (violation = fatal: after that `tool.result{ok:false, error:{code}}` the run goes directly to terminal `run.failed{code}`, no further retry, must not `succeeded`; verification commands go through the same executor, and violations are equally fatal):
  - **A4 static path pre-check** (defense in depth, rejected before spawn, `code=WORKSPACE_ESCAPE`): any `..` path-traversal segment in the command string, Windows drive absolute path (`C:\`/`C:/`), UNC (`\\server\share`), `~` home path, POSIX absolute path (tokens starting with `/`; `/dev/null` allowed as a special case for the null device). Use paths relative to the task directory; call `node`/`python` etc. via PATH (do not write absolute interpreter paths).
  - **A4 parent directory tree snapshot audit** (authoritative post-hoc audit, `code=WORKSPACE_ESCAPE`): at run start, after each `run_command`, and before the terminal state, take a bounded snapshot of the task directory's **parent directory tree** (`maxDepth=3`, `maxEntries=2000`, per-file `maxFileBytes=1MiB` (larger files hashed by size + first 1MiB); exclude the task directory itself, the local dataDir, directories named `.git`/`node_modules`/`__pycache__`, symlinks; record files only, empty directories do not count). Any addition/modification/deletion → that `tool.result ok=false error.code=WORKSPACE_ESCAPE`, terminal `run.failed{code:"WORKSPACE_ESCAPE"}`; the runner's pre-terminal recheck also covers this (even if the violation did not happen via run_command).
  - **A5 static git write deny** (rejected before spawn, `code=GIT_MUTATION_DETECTED`): `git commit / push / pull / fetch / clone / merge / tag / rebase / cherry-pick / revert / update-ref / gc / prune / am / filter-branch / add / stash`, any `git reset`, `git clean -f`, `git checkout -b/-B`, `git switch -c/-C`, `git branch -d/-D/-m/-M`, `git remote add/remove/rm/rename/set-url`. Read-only commands (`git status` / `git diff` / `git log` / `git rev-parse` / `git branch --show-current` etc.) remain allowed.
  - **A5 `.git` integrity fingerprint audit** (authoritative, not just HEAD, `code=GIT_MUTATION_DETECTED`): at run start, after each `run_command`, and before the terminal state, compute a fingerprint: whether git exists, `HEAD` content hash, `refs/**` tree hash, `packed-refs` hash, `logs/**` (reflog) tree hash, `index` hash, `config` hash (unified sha256 digest + per-item). Any change (direct/obfuscated git commit, commit+`reset --soft` leaving reflog, push/tag/branch add/delete, staging, repo creation/deletion, reflog edits) → that `tool.result ok=false error.code=GIT_MUTATION_DETECTED`, terminal `run.failed{code:"GIT_MUTATION_DETECTED"}`. Internal read-only git calls use `GIT_OPTIONAL_LOCKS=0` to avoid self-refreshing the index and causing false positives.
  - **Nested git worktree**: if the task directory is a subdirectory of a larger git worktree, all changed paths in `git status --porcelain` must be inside the task directory, otherwise `WORKSPACE_ESCAPE`.
  - **Residual limitations (not a physical isolation promise, no OS sandbox)**: writes to system paths outside the parent directory tree (e.g. `/tmp` outside the task parent directory, other drives) are not covered by the parent snapshot; transient external writes created and deleted within the same command are invisible; the parent snapshot does not follow symlinks (a symlink inside the task directory pointing outside the parent tree could be written through run_command without being caught, though file tools themselves reject symlink escapes); concurrent changes by other processes in a shared parent directory are conservatively judged as escape; string static checks can be bypassed by crafted commands (backstopped by the parent snapshot and git fingerprint audit); empty directory changes are not recorded. Stronger isolation requires an OS-level sandbox/container (D10+ to be evaluated).
- File tools (`read_file` / `write_file` / `list_files`) all use paths relative to the task directory: reject absolute paths, `..` traversal, and symlinks resolving outside the directory; `write_file` rejects writing under `.git`; output truncated (default 64 KiB), results reuse the generic `tool.result` shape (`stdout` carries text output/list).
- **A3 clean replay evidence**: `experiments/d4-pre/clean-replay.mjs` on a fresh baseline copy (a temporary copy of `fixtures/py-slugify` in the repo) runs `git apply workspace.patch` (`core.autocrlf=false`, file sha256 matches `workspace.changed.sha256After`) and runs the verification command twice in a row; results are written to `experiments/d4-pre/evidence/clean-replay/results.json` (generated by `run-all.mjs`).

### 3.3 Post-terminal actions and reruns (point 4)

- `events.jsonl` is read-only after the terminal state; user actions and results are appended to a separate log `<dataDir>/runs/<runId>/actions.jsonl`, one line each:
  `{ v:1, seq, ts, runId, type, actor, payload }` (`seq` increments from 1 within the actions file; a missing file is treated as empty).
- Frozen action types: `verify_rerun` (actually re-run this run's verification command in the task directory, recording `{command, ok, exitCode, stdout, stderr, truncated, timedOut, durationMs}`), `export_patch` (records `{patchFile:"workspace.patch", patchSha256, files:[{path,change}]}`), `accept_diff`, `mark_done` (records the caller's payload).
- Actions are accepted only after the run reaches a terminal state (non-terminal/nonexistent/unknown type rejected); CLI: `loom action --run <id> --type <type> [--payload '<json>'] [--actor user]`, `loom actions --run <id>`; Web API: `GET/POST /api/runs/:id/actions`.
- Rerun / edit-a-step = new run: `runTask({parentRunId, origin})` / CLI `--parent-run-id` / `--origin`; old run logs are never modified.

### 3.4 Single writer and crash tail (point 5)

- The run directory `runs/<runId>/` is created with an exclusive `mkdir` (no `recursive`; existing errors); `events.jsonl` is created with `wx`. Concurrent/repeated creation of the same `runId` is rejected directly (`err.code = "RUN_ID_CONFLICT"`); `EventLog` also refuses to open an existing non-empty file with a new instance.
- `readEvents(file)`: empty lines ignored; a **bad line without a trailing newline** is treated as a crash-torn tail, discarded, and sets `truncatedTail = true` on the returned array (non-enumerable property); a bad line in the middle or a bad line with a newline still throws; a clean file has `truncatedTail = false`.
- Replay of a log with no terminal event (including crash residue/torn tail): `status: "incomplete"`, `lastState` records the last state (`queued`/`running`), `stopReason: null`, `endedAt/durationMs: null`.
- Replay sorts by `seq` (out-of-order files can be corrected at replay); `seq` must be consecutive 1..N, duplicates/gaps rejected.
- Wall clock rollback: `ts` is not guaranteed monotonic; `durationMs = max(0, endedAt − startedAt)`, and when the raw difference is negative `clockAnomaly: true`; event logical order is always by `seq`.
- Known limitations: the actions.jsonl seq is generated as the current max seq + 1; multiple processes writing actions to the same run concurrently have no cross-process lock (spike defaults to single-user/single-writer); events themselves have no fsync/atomic rename (relying on half-line tolerance).

## 4. Invariants

1. **Append-only**: events are only appended, never rewritten; `appendFileSync` writes synchronously; line order = write order (replay still follows seq).
2. **seq monotonically consecutive**: from 1, +1 each time; validated on both write and replay.
3. **Terminal state unique and irreversible**: each run has exactly one terminal event and it is the last event; any event after terminal is rejected.
4. **Hard budget caps**:
   - `maxSteps`: before starting any step (implementer step or verifier step), check `stepsStarted >= maxSteps` and terminate if so; verification steps and each retry (implementation step + verification step) both count steps;
   - `maxMs`: timed from run start, boundary checks + timer `AbortSignal` interrupt the in-progress LLM call, tools, and verification command (kill the process tree); the verification phase is timed too;
   - `maxTokens`: after each `llm.responded` accumulate per the frozen usage, `tokensUsed > maxTokens` terminates immediately (before executing tools/verification).
   - Exceeding the limit immediately writes `budget.exceeded` and terminates (does not finish first then judge); the payload's `attempt` = the verification round relevant when termination is triggered: 0 during a pure implementation phase that has not entered any verification; k when verification round k is in progress/about to start and is blocked (when blocked by `maxSteps`/`maxMs` before the `implementer→verifier` handoff, use the upcoming round k); k when verification round k failed and the next implementation step cannot start.
   - A verification command's own timeout (`toolTimeoutMs`) is not a budget overrun and counts as one failed verification (retryable); if `maxMs` expires and interrupts the verification command, write `budget.exceeded{limit:"maxMs", attempt:k}`.
5. **Replayable**: `replayEvents(events)` is a pure function of the events (processed in seq-sorted order; does not read the wall clock/external state); the runner's live summary = replay of persisted events; live summary === replay summary is guaranteed by construction.
6. **Cancellation**: an external `AbortSignal` (CLI SIGINT/SIGTERM, Web cancel API, server shutdown) takes effect while waiting for the LLM/tools/verification; first record the results of already-started tools/verification, then write `run.cancelled`.
7. **Terminal semantics**: `succeeded` ⇒ there exists `verify.completed{ok:true}` with no further steps after it, and `run.finished` immediately follows `workspace.changed`; `VERIFICATION_FAILED` / `VERIFICATION_REQUIRED` must not have `run.finished`.

## 5. Replay summary (run summary)

`replayEvents(events)` returns:

`runId, status, lastState, goal, inputs, context, budget, provider{name,model}|null, verifyCommand, maxVerifyRetries, roles{implementer,verifier}, handoffs, parentRunId, origin, workspace{dir,baselineHead}|null, workspaceChanged{files,patchSha256,headBefore,headAfter}|null, stepsStarted, stepsCompleted, llmCalls, toolCalls, toolFailures, verifyAttempts, verified, inputTokens, outputTokens, tokensUsed, finalText, error{message,name,code,retryable}|null, stopReason, queuedAt, startedAt, endedAt, durationMs, clockAnomaly, unknownTypes[]`

- `status`: the terminal state name, or `"incomplete"` (no terminal state).
- `verified`: the last `verify.completed.ok` (`null` when there is no verification event); `verifyAttempts` is the verification count; `handoffs` is the `handoff` event count; `roles` comes from `run.queued.task.roles` (old logs default to implementer/verifier); `maxVerifyRetries` comes from `run.queued.maxVerifyRetries` (old logs default to 2).
- `stepsStarted/stepsCompleted` count both implementer and verifier steps.
- `stopReason ∈ final | error | cancelled | maxSteps | maxMs | maxTokens | null`.
- `tokensUsed = inputTokens + outputTokens` (accumulated frozen usage).
- `durationMs = max(0, endedAt − startedAt)`; `clockAnomaly` marks a negative difference.
- CLI: `loom replay --file events.jsonl [--json]` outputs the same structure; `loom run --json` outputs `{runId, logPath, summary}`.

## 6. Scenario-agnostic boundaries

- Core `task` fields: `goal`, `inputs: string[]`, `context: object`, `roles: { implementer, verifier }` (role names configurable), `verify?: { command }` (generic "how to confirm completion" command); `budget`; the events and summary have **no** code-result fields such as `diff`/`patch`/`test` — `files`/`sha256`/`patch` are generic workspace facts, `verify.completed` is a generic confirmation result, `handoff` is a generic handoff event.
- The verifier role is a replaceable policy (default command verifier, does not call an LLM): interface `{ execute({ command, task, toolContext, signal, timeoutMs, step, attempt }) -> { ok, exitCode, stdout, stderr, truncated, timedOut, aborted, durationMs, command?, error? } }`; the core does not hardcode C1's test logic.
- The core loop does not parse tool result semantics; tools (`run_command`, `read_file`, `write_file`, `list_files`) and future connectors share the generic `tool.result` shape; the workspace directory is passed explicitly via `toolContext.dir`.
- Thin interfaces: `LlmProvider` (`complete({messages,tools,signal}) → {text,toolCall,usage}`, provider exposes `{name, model}`) and Tool (`name/description/parameters/execute(args, ctx)`). The real Anthropic provider (`src/providers/anthropic.js`) and the scripted provider share the same interface.
- LLM protocol details (Anthropic Messages API, non-streaming, single tool call per step, timeout/error classification) belong to the provider implementation and do not enter the core event schema.

## 7. Transport thin interface (decoupled from the core)

- The core only projects persisted events through `transport.publish(event)` (optional `finish(summary)` / `close()`); `src/transport.js` provides: `createCallbackTransport`, `createNdjsonStreamTransport`, SSE frame helpers `formatSseEvent` / `formatSseSummary` / `SSE_HEADERS`.
- Implemented: CLI NDJSON (`--transport ndjson`, last line `{stream:"summary",summary}`); local Web UI SSE (`GET /api/runs/:id/events`, `id: <seq>`, supports `Last-Event-ID` / `?after=<seq>` resume, sends `event: summary` after terminal and ends; heartbeat `: ping` 15s).
- The on-disk `events.jsonl` is the single source of truth; transport is only a real-time projection, and subscriber errors do not affect persistence/the loop.

## 8. Desktop embedding assumptions and pending decisions

Background: the final product is a local-first desktop app; the spike keeps "local process + embeddable": the core is a pure ESM library with no browser/cloud assumptions; the Web UI is only an event-stream projection; the HTTP server binds only to `127.0.0.1`.

| Pending decision | Current reversible default (spike approach) | Notes / cost |
|---|---|---|
| Shell and backend: same process vs subprocess/sidecar | Core is an importable library; CLI and Web server are local processes; the Web server can run as a sidecar | Same process has low latency but coupled lifecycle/crash; sidecar isolates well but needs IPC/lifecycle management. **Proposal, pending decision** |
| Event transport: HTTP+SSE / stdio NDJSON / IPC / WebSocket | Already have stdio NDJSON and local HTTP+SSE (with seq cursor resume); the transport layer is replaceable | SSE is one-way and suits projection; the control channel (cancel/approval) currently uses HTTP POST; whether WebSocket/IPC unifies bidirectional is pending. **Proposal, pending decision** |
| Local data directory | Default `.loom/` (cwd-relative, gitignored), `--data-dir` configurable; the run directory contains `events.jsonl`, `workspace.patch`, optional `actions.jsonl` | Project-level (easy to manage alongside the task directory) vs user-level appData (fits desktop history) needs a decision. **Proposal, pending decision** |
| External API shape | `runTask()` in-process async API + CLI + local HTTP JSON/SSE (`src/web/server.js`) | Direct library calls vs HTTP/IPC service layer (Tauri/other shells reverse-influence this). **Proposal, pending decision** |
| Control channel | In-process `AbortSignal` + HTTP `POST /api/runs/:id/cancel` | Pause/resume and approval points are not modeled (see §10). **Proposal, pending decision** |
| Security boundary | 127.0.0.1 only + directory/command constraints (not an OS sandbox); no authentication | Local trust model inside a desktop shell; if exposed on a non-loopback address, authentication must be defined separately. **Proposal, pending decision** |

These points are consistent with the pending one-way doors in `docs/architecture/desktop-stack-options.md`: runtime/SDK, core language (TS/Node decided), collaboration topology, connector route, desktop shell selection (Tauri 2 thin shell decided), shell-backend process model and transport depending on shell/measurement.

## 9. Known limitations

- The real LLM is **non-streaming** (UI events appear in real time but single-step text is returned all at once); a step supports only 1 tool call (when the model returns multiple, only the first is taken); `maxTokens` is checked cumulatively, and a single response can cross the threshold before terminating.
- Verification supports only a single command (no baseline run event; a red baseline still needs external recording); no structured test counts (output text parsing).
- Workspace snapshots exclude symlinks; non-git workspace patch is a hash manifest rather than a unified diff.
- **A4/A5 boundaries are bounded auditing + static defense in depth, not an OS sandbox/physical isolation**: the parent directory tree snapshot is bounded (depth 3 / 2000 files / 1MiB prefix) and does not cover system paths outside the parent tree, transient create-then-delete, symlinks pointing outside the parent tree, or empty-directory changes; concurrent external changes in a shared parent directory are conservatively judged as out-of-bounds. The git fingerprint covers HEAD/refs/packed-refs/logs(reflog)/index/config/existence, but not `.git/objects` content hashes or other metadata files (`ORIG_HEAD`, `FETCH_HEAD`, etc.); read-only commands such as `git status` are still allowed, and the static deny can be bypassed by crafted commands (backstopped by the fingerprint audit).
- The event log does not support append-and-resume after a crash (incomplete runs stay `incomplete`, rerun = new run); no event compaction/index cache; the actions log has no cross-process lock.
- The Web UI directory input is a text path (no system directory picker); raw event JSON/internal terms are not shown; single-user local use, no authentication.

## 10. Deferred TODOs (explicitly not done in this contract v0, need later decisions/initiatives)

- Pause / resume semantics (experience acceptance includes "pause anytime", currently only cancel; resume and checkpoint continuation need new states/events and a contract version bump).
- Multi-bot collaboration events and topology (the `handoff` event shape is already defined in D7–D9: `{from,to,reason,attempt}`, currently used for the implementer↔verifier two roles; multi-bot parallel/blackboard/cross-vendor protocols are still one-way doors, undecided).
- Approval point / confirmation gate events (confirmation of external write operations).
- Multi-run index and summary cache (the current Web list scans and replays `runs/*/events.jsonl` each time; performance within 1000 entries is to be measured).
- Event compaction / snapshot checkpoints / streaming token delta (not entering JSONL).
- Baseline verification record event (`verify.baseline` or a `run.queued` reference), structured test counts, environment info collection (OS/runtime versions), price/cost fields.
- actions concurrent single-writer, event fsync/atomic write, multi-process control channel (WS/IPC).
- Rust hot-spot switch (keep JSON events + decision table + golden fixtures/JSON Schema comparison); schema registry and language-neutral test fixture generation.
- Multi-bot topology, connector abstraction layer, parallel run scheduling (parallelism modeled as multiple runs + `parentRunId`).
