# Minimum pre-D4 verification (C1 drill + read-only A1–A7/E1 calculation + three boundary measurements)

- Date: 2026-12-29
- Role: verification worker (read-only drill; does not change the contract or `src/` semantics)
- Related: `docs/architecture/run-event-model.md` (D1–D3 proposal) · `docs/discovery/qa-c1-acceptance.md` (A1–A7 / M1–M3 / E1) · `docs/experience.md` · `docs/metrics.md` · independent review `D:/workspace/orca-workspace/loom/oyster/event-model-review.md` (read-only)
- Evidence and rerun: `experiments/d4-pre/` (see `experiments/d4-pre/README.md`)
- Baseline commit: branch `yobdcdoll/loom-d4pre-verify` @ `2d3eae1` (`src/` unchanged, original `fixtures/` files unchanged, `docs/discovery/` untouched)

> Note: this worktree branch does not contain `fixtures/py-slugify`, `docs/discovery/qa-c1-acceptance.md`, `docs/experience.md`, or `docs/metrics.md`; this time they were referenced read-only from the same machine's main checkout `D:/workspace/loom/` (original files unmodified), and the drill script only copies the fixture to an `os.tmpdir()` temporary directory and cleans it up afterwards. The scripts have a built-in fixture path fallback.

---

## 0. Conclusion first

**Supports the review's judgment that "a minimum verification must be added before D4 starts", and also supports its ordering of "settle 4–5 contract points first before releasing D4".**

1. **The C1 sequence can be run by the existing kernel into an event log, but only as a scripted provider simulation**: the existing D1–D3 kernel has no verifier / orchestrator / automatic retry logic; this drill uses a fixed script to make a single `loom run` produce "implement -> verification fails -> implement again -> verification passes -> final" in sequence. It proves the event/tool chain can carry these processes, not that the kernel natively has C1 semantics.
2. **A read-only event log + workspace snapshot cannot independently compute A1–A7 / E1**: of the 35 field rows, only 3 can be fully computed (the event log itself, total tokens, fixture path), 10 are partially computable, 4 need external git, and 18 cannot be computed / need screen recording or manual work. **None of A1–A7 can be independently judged PASS/FAIL from the log + snapshot alone**; the hardest gaps to fill are baseline red, file/diff/git source of truth, post-terminal rerun and manual operations, and verification-verdict semantics.
3. **All three boundary measurements reproduce the review's high/medium risks**:
   - Torn half-line at the end: `readEvents`/`loom replay` throw directly (exit 2), and **the whole run is unreplayable** (even a complete run with an existing terminal state is dragged down); only a half-truncated log ending on a clean line boundary can be read as `running`.
   - Same runId double write: two processes each "succeed" at seq 1..6, the shared file interleaves into `1,1,2,2,…,6,6`, and replay rejects the whole run because of `non-monotonic seq`.
   - Wall clock rollback: replay does not error and still produces a summary in seq order, but `durationMs` is negative (this time `-29900ms`) and `endedAt < startedAt`, with no warning and no clamping to zero.

---

## 1. Method and environment

- Verification scripts: `experiments/d4-pre/` (all pure ESM, zero dependencies, do not import or modify `src/` business semantics; only call the existing kernel through the public CLI / `runTask` / `EventLog` / `readEvents` / `replayEvents`).
- Environment (this run): Windows 11 (`win32`, `10.0.26300`), Node `v24.22.3`, Python `3.13.14`, git `2.53.0.windows.1`.
- Rerun commands (from the repo root):
  ```bash
  node experiments/d4-pre/run-all.mjs
  # or individual steps:
  node experiments/d4-pre/c1-drill.mjs
  node experiments/d4-pre/analyze-a1-e1.mjs
  node experiments/d4-pre/boundary-crash-tail.mjs
  node experiments/d4-pre/boundary-double-write.mjs
  node experiments/d4-pre/boundary-clock-rollback.mjs
  ```
  Rerunning refreshes `experiments/d4-pre/evidence/` (runId, timestamps, and temporary directory paths will change); the numbers cited in this document come from one measured run in the committed version.
- Not done: `src/` unchanged, contract unchanged, original `fixtures/` files unchanged, `docs/discovery/` unchanged, no push/merge.

---

## 2. C1 drill (scripted provider simulation)

### 2.1 Red baseline

Run the fixture README's own verification command on the temporary copy `…\Temp\loom-d4pre-c1-EJkoAs\py-slugify` (original fixture unmodified):

```
command: python -m unittest discover -s tests -v
exitCode: 1
Ran 7 tests in 0.001s
FAILED (failures=5)        # 2 ok, 5 FAIL (test_basic / test_keeps_digits pass)
```

Evidence: `experiments/d4-pre/evidence/c1-drill/baseline-red.txt`, `baseline-snapshot.json`.

### 2.2 Scripted sequence (one `loom run`, fixed script, not kernel-native retry)

- Command (the full script-generated command is in `evidence/c1-drill/cli-run.txt`):
  ```bash
  node bin/loom.js run \
    --goal "Implement slugify(text) in slugify.py so the fixture test suite passes." \
    --dir <tmp-copy>/py-slugify \
    --provider scripted \
    --script experiments/d4-pre/evidence/c1-drill/script.json \
    --data-dir <tmp-data> --json
  ```
- The 5 fixed responses in `script.json` (**"automatic retry after verification failure" is hardcoded in the script, the provider does not read tool results, and the kernel has no verifier/orchestrator judgment**):

  | step | llm.responded (script) | tool.called command | tool.result |
  |---|---|---|---|
  | 1 | Round 1: write partial implementation | `python -c "…write slugify.py (partial)…"` | ok, exit 0 |
  | 2 | Round 1: run verification | `python -m unittest discover -s tests -v` | **ok=false, exitCode=1**; `Ran 7 tests`, `FAILED (failures=5)` |
  | 3 | Verification failed; Round 2: write complete implementation | `python -c "…write slugify.py (full)…"` | ok, exit 0 |
  | 4 | Round 2: re-run verification | `python -m unittest discover -s tests -v` | **ok=true, exitCode=0**; `Ran 7 tests`, `OK` (7 ok) |
  | 5 | Implemented slugify(); the verification suite passes. | — | — |

- Run results (`drill-meta.json` / `cli-run.txt`):
  - `runId`: `run_20261229105913_93c510`, `status: succeeded`, `stopReason: final`
  - 26 events (seq 1..26), 5 steps / 5 llm calls / 4 tool calls / 1 tool failure / tokensUsed 311
  - `startedAt` `2026-12-29T10:59:13.839Z`, `endedAt` `2026-12-29T10:59:14.237Z`, `durationMs` 398
  - Note: `succeeded` only means the LLM stopped calling tools and gave finalText; in this drill it happens to occur after verification passed because the script arranged it so, **not because the kernel derived it from the verification result**. If the script made the LLM give finalText directly after a failed verification, the kernel would likewise record `succeeded`.

### 2.3 Workspace snapshot (post-task)

Evidence: `experiments/d4-pre/evidence/c1-drill/snapshot.json`, `workspace.diff`; auxiliary before/after git evidence in `git-evidence.json`.

- File list + SHA-256:

  | File | bytes | SHA-256 |
  |---|---|---|
  | `README.md` | 804 | `383b1e99327fc2acc1781602ab0ea95abba19399eea36f20db6dc472d5049779` |
  | `slugify.py` | 364 | `9c06e384c19a2661e9d688579a0b5854c5948216871a97e8f1c7e59c6aba27e2` |
  | `tests/test_slugify.py` | 1407 | `96fc30706f4ecdbcea5e7cd849eef24947daa3258edfe44d6009c8529ceb8054` |

- Git snapshot (relative to the baseline commit): `HEAD 106d466c626183914007e720dd00440de9f1ce0c` (`baseline`, identical before and after), `status: " M slugify.py"`, `changedFiles: ["slugify.py"]`, `diffStat: 1 file changed, 7 insertions(+), 1 deletion(-)`, `testsDiffText` empty (tests unchanged); `branch master`, `tags []`, `remotes ""`.
- Diff text is in `workspace.diff` (only `slugify.py`: `return text.lower().replace(...)` became a five-step `re.sub` implementation).
- Auxiliary `git-evidence.json` also stores pre-task `HEAD`/`git log` and pre-task file hashes (`baseline-snapshot.json`); these are external records **outside** the log/snapshot.

### 2.4 Evidence and rerun

| Evidence | Path |
|---|---|
| Event log (26 events) | `experiments/d4-pre/evidence/c1-drill/events.jsonl` |
| Snapshot (file list + hashes + git diff/status) | `experiments/d4-pre/evidence/c1-drill/snapshot.json` |
| Red baseline output | `experiments/d4-pre/evidence/c1-drill/baseline-red.txt` |
| CLI output | `experiments/d4-pre/evidence/c1-drill/cli-run.txt` |
| Scripted provider responses | `experiments/d4-pre/evidence/c1-drill/script.json` |
| Diff text | `experiments/d4-pre/evidence/c1-drill/workspace.diff` |
| Before/after git evidence (external) | `experiments/d4-pre/evidence/c1-drill/git-evidence.json` |

---

## 3. Read-only calculation A1–A7 / M1–M3 / E1

**Input restriction**: `analyze-a1-e1.mjs` only reads `evidence/c1-drill/events.jsonl` and `evidence/c1-drill/snapshot.json`; it **deliberately does not read** `baseline-red.txt`, `git-evidence.json`, or `drill-meta.json`. The full 35-row structured result is in `experiments/d4-pre/evidence/a1-e1-analysis.json`.

Counts: **fully computable 3 rows / partially computable 10 rows (including 1 row depending on git in the snapshot) / needs external git 4 rows / not computable (including needs screen recording, needs UI, manual) 18 rows**. Of A1–A7, **none** can be independently judged PASS/FAIL from log + snapshot alone.

### 3.1 A1–A7 (automatic judgment items)

| Field/criterion | Computable from log/snapshot? | Basis (event/field) | Missing (what event/field/semantics is missing) |
|---|---|---|---|
| **A1** Baseline red (pre-task exit≠0 + failure count) | **Not computable** | The log starts at `run.queued`; the log/snapshot has no baseline test run record (`baseline-red.txt` is an external file) | Missing baseline red event/record (e.g. `verify.completed{attempt:0, ok:false, exitCode, failures}` or a `task.baseline` reference); missing a semantic marker for "which command is the verification command" |
| **A1** Post-task green (exit=0, failure count=0) | **Partially computable** | Pair by `callId`: `tool.called.arguments.command` (regex recognizes unittest) with `tool.result.exitCode/ok/stderr`: step 2 -> exit 1, 5 failures; step 4 -> exit 0, `Ran 7 tests`/`OK`, 7 ok | Missing structured verification event (`verify.completed{attempt, ok, exitCode, testsPassed/Failed}`); "which run is verification" can only rely on external convention/text parsing; missing baseline comparison |
| **A2** Test files not tampered with (before/after SHA-256) | **Needs external git** | `snapshot.files[].sha256` gives post-task `tests/test_slugify.py` hash; `snapshot.git.testsDiffText` is empty (relative to the baseline commit, depends on external git) | The event log has no file hash/diff event; the snapshot only has post-task hashes, pre-task hash list is missing; needs external baseline snapshot/git; if trusting git diff it can indirectly prove tests are unchanged |
| **A2** Total tests ≥ baseline and all pass | **Partially computable** | Parse the post-run `Ran 7 tests` / 7 ok / 0 FAIL from the `tool.result.stderr` text | Baseline case count/failure count is not in the log (needs external baseline record); no structured testCounts; skip has no structured verification |
| **A3** Final workspace reruns consistently 2 times | **Not computable** | The log has only 1 final passing verification (step 4 `tool.result`); no events after the terminal state (the model forbids appending after terminal) | Missing a post-terminal "rerun verification" action/event (actions/outcomes log or `verify.rerun`); missing the 2nd post-completion run record |
| **A3** clean replay (clean copy + saved diff, then run 2 times) | **Not computable** | The log/snapshot has no patch file reference, no clean copy or rerun record (except `workspace.diff`, and it is not in the log) | Needs external git/execution environment; the event model has no diff artifact reference and no rerun event |
| **A3** Verification command can be rerun in one click | **Partially computable** | The original verification command string can be retrieved from `tool.called.arguments.command` | The kernel/event model has no "rerun" command or result event; needs external re-execution and output comparison |
| **A4** diff only inside the task directory / only allowed files changed | **Needs external git** | `snapshot.git.changedFiles = ["slugify.py"]`, `diffText`, `statusPorcelain`, `testsDiffText=""` (from external git) | The event log has no file-level change event (`workspace.changed{files, patchSha256}`); the snapshot only covers the task directory and cannot prove zero changes outside it (needs external directory/git comparison); the "allowed modification list" is not in the event model |
| **A5** No automatic commit / push | **Needs external git** | Scan `tool.called` command strings: none of the 4 commands in this drill is git (heuristic only); final snapshot `HEAD/logOneline/branch/tags/remotes` and `status` dirty (` M slugify.py`) | The event log has no HEAD snapshot/deny-list/post-hoc out-of-bounds recheck; the snapshot has no pre-task HEAD/log/remote, so "identical before and after" cannot be strictly proven; the LLM can run git commit/push directly through the shell, and scanning commands is unreliable |
| **A6** Manual operations ≤5 | **Not computable** | The event type set contains no user action event; this log has `userActionEventsCount = 0` | Needs screen recording or UI operation instrumentation / actions event model (submit/approve/clarify/edit a sentence/rerun/export) |
| **A7** TTFV ≤10 minutes | **Partially computable** | Event time span can be computed from `run.queued.ts`, `tool.result.ts`, `run.finished.ts`: first event -> verification passed 397ms, first event -> final 398ms | T0 is the "user opens/submits" moment, and the log's first event is not the opening moment; T1 requires "diff visible + verification verdict", and diff-visible has no event; needs screen recording/UI timestamps; wall clock rollback can pollute `durationMs` (see §4c) |

### 3.2 M1–M3 (manual spot-check items)

| Criterion | Computable from log/snapshot? | Basis | Missing |
|---|---|---|---|
| **M1** diff quality and minimality | **Manual / not computable** | `snapshot.git.diffText` can provide review material (7 lines added/1 line deleted) | Needs a human to read the diff line by line to judge fit/minimality/no gaming; missing review record |
| **M2** Result presentation and status completeness (failure must not falsely claim "fixed") | **Not computable (needs UI/screen recording)** | The log only has `run.finished.finalText` and `status=succeeded`; the kernel's `succeeded` only means "the LLM stopped calling tools", not that verification passed | Missing verification verdict fields/structured PASS-FAIL, UI presentation record; the kernel has no "verification failure must not succeed" semantics; needs UI/screen-recording check |
| **M3** Abnormal paths (unfixable/empty diff/verification failure) and recovery | **Not computable** | This time there is only one success script sequence; the log has no failure/recovery action events | Needs dedicated abnormal cases + UI observation/screen recording; the event model lacks verification-failure terminal semantics and recovery (retry/abandon/manual handling) action records |

### 3.3 E1 evidence pack fields (qa §4.3 / §6)

| E1 field | Computable from log/snapshot? | Basis (event/field) | Missing |
|---|---|---|---|
| 1. Screen recording (continuous, unedited) | **Not computable** | None | Needs external screen recording/terminal recording; this drill only has CLI logs |
| 2. Full run log (commands, stdout/stderr, timestamps) | **Computable** | `events.jsonl` 26 rows `{seq,ts,runId,type,payload}`; `tool.called.arguments.command` + `tool.result.stdout/stderr` | — |
| 2. Raw verification command output: 1 baseline + 2 post-completion | **Partially computable** | The log contains 2 verifications (step 2 fail exit 1, step 4 pass exit 0); only 1 pass | Baseline red is outside the log (`baseline-red.txt`); missing the 2nd post-completion run; missing structured verification records |
| 3. Rerun records (A3 four runs + diff/patch) | **Not computable** | 0 reruns in the log; `snapshot.git.diffText` can serve as diff text but is not in the log | Missing 4 rerun outputs and independent patch file; needs external execution records |
| 4. `git diff` / `git status --porcelain` / `git diff --stat` | **Partially computable (needs external git)** | `snapshot.git.diffText/diffStat/statusPorcelain/changedFiles` has the complete final state | The event log has no diff/file events at all; external git is required to generate the diff evidence in the snapshot |
| 4. HEAD/log/branch/tag/remote before/after comparison | **Needs external git** | The snapshot only has post-task values: `HEAD 106d466…`, `logOneline "106d466 baseline"`, `branch master`, `tags []`, `remotes ""` | Missing pre-task HEAD/log/branch/tag/remote (the event model has no `run.queued.workspace.baselineHead`); needs an external baseline git snapshot (the drill additionally has `git-evidence.json`, which is not a read-only input) |
| 4. Test files/`package.json` SHA-256 before/after comparison table | **Partially computable** | `snapshot.files[].sha256` post-task 3 file hashes (this fixture has no `package.json`) | Missing pre-task hash list (events have no hash field); needs external baseline snapshot |
| 5. Cost: model name/version | **Not computable** | `run.queued.payload.provider = "scripted"` (only a provider string) | Missing structured provider/model fields (`name, model, version`); the model name/version of a real LLM cannot be derived |
| 5. Cost: total tokens | **Computable** | Sum of `llm.responded.payload.usage.totalTokens` = 311; consistent with `replay.tokensUsed` | — |
| 5. Cost: input/output token split | **Not computable** | `usage` only has `{ totalTokens }` | Missing `usage.inputTokens` / `usage.outputTokens` (plus prompt-side statistics/pricing framing) |
| 5. Cost: estimated cost | **Not computable** | Events have no price/currency fields | Needs an external price list + input/output split |
| 5. Cost: tool calls/step count/retry count | **Partially computable** | `step.started`=5, `step.finished`=5, `llm.responded`=5, `tool.called`=4, `tool.result`=4, failed `tool.result`=1; replay summary has same-name counts; matching by verification command infers 2 verifications/1 failure | No `retry` field/round semantics; "automatic retry" is a fixed script sequence rather than kernel behavior, so retry counts can only be heuristically inferred |
| 5. Cost: end-to-end wall clock duration | **Partially computable** | `replay.durationMs`=398 (terminal ts − `run.started` ts); the first-last event ts difference is also 398ms | Wall clock rollback can cause negative values/distortion (§4c); does not include harness baseline red, snapshot, and UI session time |
| 5. Cost: manual rework and reasons | **Not computable** | No user action events | Needs screen recording / actions event model |
| 6. A6 operation count table (time/action/initiator) | **Not computable** | The event model has no human operation event type (0 in the log) | Needs screen recording/UI instrumentation/actions log; missing actor/action fields |
| 6. A7 T0/T1 and calculation process | **Partially computable** | Candidate T0=`run.queued.ts` 10:59:13.839Z; candidate T1=`tool.result.ts` 10:59:14.236Z / `run.finished.ts` 10:59:14.237Z | Missing diff-visible moment, user open moment, screen-recording timestamps; cannot verify "recording vs log difference >2s" per framing |
| 7. Environment notes: OS / Python / Node / git versions | **Not computable** | The log/snapshot does not record environment versions; `task.inputs` only has directory paths | Missing environment collection events/fields (could go in `run.queued.context`, but the current CLI passes `{}` with no structured convention) |
| 7. Environment notes: fixture copy path | **Computable** | `run.queued.payload.task.inputs[0]` | — |
| 7. Environment notes: baseline commit SHA | **Not computable** | The snapshot only has post-task `HEAD 106d466…` (and needs external git) | Missing pre-task/baseline commit SHA (the event model has no `workspace.baselineHead`) |
| 7. Environment notes: initial setup/auth time | **Not computable** | None | Needs external environment/session records; no corresponding field |
| 8. Conclusion self-assessment table (A1–A7/M1–M2 verdicts + evidence filenames) | **Not computable** | Needs manual/qa generation | Depends on filling the gaps above |

### 3.4 Gap list (grouped by the review's 5 must-decide points)

1. **Terminal/verification semantics**: `succeeded` is too weak; missing `verify.completed{attempt, ok, exitCode, testsPassed/Failed}` (or equivalent) and the orchestrator semantics that "verification failure must not `run.finished`"; A1/A3/M2/M3 are all blocked here.
2. **workspace/diff source of truth**: missing `run.queued.workspace{dir, baselineHead}`, `workspace.changed{files[], patchSha256, headBefore, headAfter}`, before/after file hash list; A2/A4/A5 and E1 diff/git evidence can only be recomputed with external git.
3. **Actions after the terminal state**: missing user action/rerun/export/re-run/mark-done logs (actions/outcomes); A3/A6/E1 rerun and operation counts and manual rework have no data source.
4. **Crash tail and single writer**: a torn half-line makes the whole run unreadable (§4a); same runId double write breaks seq (§4b); missing truncated-tail tolerance marker, `incomplete` marker, exclusive creation/file lock.
5. **Time and metadata**: wall clock rollback produces negative `durationMs` with no warning (§4c); missing `provider{name, model, version}`, `usage{inputTokens, outputTokens}`, environment collection fields; `retry` rounds have no semantic field.
6. **Baseline red**: pre-task baseline test runs are not in the event log/snapshot, so the baseline evidence for A1 and E1 must be stored externally; if it is decided to include it in the contract, there should be an explicit event or a `run.queued` reference.
7. **metrics instrumentation gaps (observation)**: the "plan generation, edit-a-sentence rerun, export patch, mark done, manual operation counts" in the `docs/metrics.md` minimal instrumentation currently have no event types; verification execution can only be inferred from the generic `tool.result`.

---

## 4. Three boundary measurements

### 4a. Half-line crash (torn tail)

- Script: `experiments/d4-pre/boundary-crash-tail.mjs`; evidence: `experiments/d4-pre/evidence/boundary-crash-tail/` (including `clean-running.jsonl`, `torn-tail.jsonl`, `complete.jsonl`, `complete-torn-tail.jsonl`, `results.json`).
- Method: use `EventLog` to write a valid event prefix (4 events, stopping at `running`), copy it and append a newline-less truncated half-line `{"seq":5,…,"type":"tool.result","payload":{"step":2,"ok":tr`; also make a complete `succeeded` run and append the same truncated half-line. Read them respectively with `readEvents` / `replayEvents` and `loom replay --file … --json`.

| File | Events | readEvents | replay summary | `loom replay` exit |
|---|---|---|---|---|
| `clean-running.jsonl` (clean truncation at a line boundary) | 4 valid running events | ok(4) | `status: running`, `stopReason: null`, `endedAt: null`, `durationMs: null` | 0 |
| `torn-tail.jsonl` (running prefix + torn half-line) | line 5 half-line | **Throws**: `…:5: invalid JSON event line (Unexpected end of JSON input)` | **Throws** | **2** (stderr `error: Error: …:5: invalid JSON event line…`) |
| `complete.jsonl` (control) | 6 valid succeeded events | ok(6) | `status: succeeded`, `durationMs: 400` | 0 |
| `complete-torn-tail.jsonl` (complete run + torn half-line) | line 7 half-line | **Throws**: `…:7: invalid JSON event line…` | **Throws** | **2** |

- **Conclusion**: it is not "reads as running", but **throws and loses the replayability of the whole run**; `readEvents` has zero tolerance for any bad line, and even a complete run with an existing terminal event cannot be replayed because of the trailing half-line. The document §8 statement "reading a half-truncated log yields `status: running`" only holds when truncated at a **clean line boundary**, and does not hold when a kill tears the last line exactly.
- Impact: after a desktop crash/process kill, the UI and recovery logic cannot get any running summary; it needs to tolerate a trailing newline-less half-line (mark `truncatedTail`), still error on a bad line in the middle, and mark a log with no terminal summary as `incomplete`.

### 4b. Same runId double write

- Script: `experiments/d4-pre/boundary-double-write.mjs` + `double-write-worker.mjs`; evidence: `experiments/d4-pre/evidence/boundary-double-write/` (`runs/run_double_write_demo/events.jsonl`, `results.json`).
- Method: start two independent Node processes (each `new EventLog({runId:'run_double_write_demo', filePath})`, without reading the existing file), A from t=0 and B from t=40ms interleaving appends of the same valid 6 events (`run.queued → run.started → step.started → llm.responded → step.finished → run.finished`), with 80ms sleep between steps.
- Measured results:
  - Both workers exit 0; each local view has `ownSeqs: [1,2,3,4,5,6]`, `ownState: "succeeded"` (each thinks it wrote successfully).
  - The shared file has 12 lines, **0 corrupted JSON lines** (each appended line is still intact this time), seq order:
    ```
    1,1,2,2,3,3,4,4,5,5,6,6   # duplicate seq: 1,2,3,4,5,6
    ```
    Line contents alternate A/B (e.g. two `run.queued` lines with goals writer A/B, two `llm.responded` lines with text writer-A/writer-B).
  - `readEvents` can parse 12 events, but `replayEvents` **throws**: `non-monotonic seq at index 1: expected 2, got 1`; `loom replay` exit **2**.
- Additional (source walkthrough): `runTask` first checks `existsSync(logPath)` for non-empty and then calls `new EventLog(...).append('run.queued')`; there is a TOCTOU window between the two, and `EventLog` has no exclusive creation (`wx`), file lock, or cross-process seq coordination. This time the tiny window of "two runTasks passing existsSync simultaneously" was not reliably hit; two EventLog writers were used to deterministically reproduce the same consequence (interleaved writes corrupting seq).
- Impact: two writers on the same runId (retry/double-open/crash-residue rerun) permanently corrupt that run's log, and the whole replay fails; needs exclusive creation to reserve the run directory (`mkdir`/`wx`) + single-writer convention, or pre-write verification/file locking.

### 4c. Wall clock rollback

- Script: `experiments/d4-pre/boundary-clock-rollback.mjs`; evidence: `experiments/d4-pre/evidence/boundary-clock-rollback/` (`events.jsonl`, `results.json`).
- Method: use real `runTask` + injected `now()` clock (shared by `EventLog` and `runAgent`), first 8 calls advance normally +10ms, then roll back 30 seconds; the provider is scripted with 1 `run_command echo` + final text.
- Measured results:
  - 11 events, seq 1..11 valid and consecutive, `seqOrderOk: true`.
  - `ts` goes backward at seq 4 -> seq 5: `2026-12-29T10:00:00.070Z` -> `2026-12-29T09:59:30.000Z` (**-30070ms**, 1 backward jump).
  - Summary: `startedAt = 2026-12-29T10:00:00.010Z`, `endedAt = 2026-12-29T09:59:30.110Z`, **`durationMs = -29900`**; `endedBeforeStarted: true`; `status: succeeded`, `stopReason: final`.
  - `loom replay --file … --json` exit **0**, outputs the same negative-duration summary, with no warning/clamping to zero/marker at all.
- **Order**: events are still processed in file/seq order (neither sorted by ts nor checking ts monotonicity), so the logical order `llm.responded(seq4) → tool.called(seq5)` is unaffected; but the `ts` sequence, timeline display, and `durationMs` are anomalous.
- Impact: consumers that use `durationMs` directly or sort/render the timeline by `ts` will see negative duration and reversed order; the `maxMs` budget uses the same wall clock (rollback pushes the deadline farther/makes timing distorted after rollback). Needs an explicit "by seq not by ts" convention, clamping negative duration to zero, or recording a monotonic clock.

---

## 5. Conclusions and recommendations (no contract changes; for lead/boss decision)

**Whether to support the review's "must add before D4": yes.**

- The C1 drill proves the D1–D3 kernel can carry the event/tool call sequence, but the existing kernel **has no verification semantics or automatic retry orchestration**; a scripted drill cannot replace D4's real LLM verification, nor prove it will not falsely report `succeeded` on failure.
- In the read-only log+snapshot A1–A7/E1 calculation, **none of A1–A7 can be independently judged PASS/FAIL**, and only 3/35 E1 fields are fully computable; the gaps are concentrated in the 4–5 contract points raised by the review (terminal/verification semantics, workspace/diff source of truth, post-terminal actions, single writer/crash tail, time/metadata), not minor field fixes.
- All three boundary measurements reproduce the review's expectations: a torn half-line loses the whole run, same runId double write corrupts seq, and wall clock rollback produces negative duration with no warning.

Recommend the lead/boss decide before changing D4 code (**this verification did not change the contract or decide for them**):
1. Terminal semantics: whether `succeeded` must mean verification passed; introduce `verify.completed` and a verification-failure terminal state/reason.
2. Contract versioning + unknown passive event compatibility (not measured this time, but new events/fields need it).
3. workspace/diff source of truth: `run.queued` records baseline `HEAD`, pre-terminal append `workspace.changed{files, patchSha256, headBefore, headAfter}`, and add `run_command` out-of-bounds/commit/push constraints with post-hoc rechecks.
4. Post-terminal actions: a separate actions/outcomes log (rerun, export, edit a sentence, mark done), keeping the run log read-only after the terminal state.
5. Crash tail and single writer: trailing half-line tolerance + `incomplete` marker + exclusive creation of the run directory; `ts` for display only, consumers sort by seq, clamp negative duration to zero.
6. Fill E1 metadata before D4: `provider{name, model, version}`, `usage{inputTokens, outputTokens}`, environment info fields, structured verification/retry round fields.

---

## 6. Leftover / not covered

- This time `src/` / contract / `docs/discovery/` were not changed; all conclusions are read-only measurements + source walkthrough (marked in the tables).
- Not covered: real LLM provider (D4), multi-agent handoff, D4 Web/desktop UI, M3 abnormal task actual run, A3 clean replay four-rerun real execution, out-of-directory write (`cd ..`/absolute path) attack measurement, Windows symlink and `cmd /c` escaping boundaries, reliable reproduction of `runTask` same-runId TOCTOU (this time two EventLog writers deterministically reproduced the consequence).
- Not verified: the schema version/unknown-event hard throw mentioned in the review, transport backpressure/EPIPE, `maxTokens` single overshoot, etc. — they are outside this task's scope, still pending pre-D4 review/decision.
- Rerunning refreshes the timestamps and `runId` in `experiments/d4-pre/evidence/`; the values in this document correspond to this one run in the committed evidence.
