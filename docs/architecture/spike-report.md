# LOOM C1 spike closeout report (D14, for lead review)

Status: **spike closeout material, not the formal C1 acceptance conclusion**. All data comes from reproducible scripts and evidence in this repository; failures and gaps are listed honestly, without rerunning to pick samples or faking screenshots/logs. Evidence and details are linked in each section.
Date: 2026-12-29 · Branch `yobdcdoll/loom-spike-d1d3` · local commits (not pushed/merged)
Framing correction (2026-12-29, per qa final verification `docs/discovery/qa-spike-final.md`): §5 idle memory changed to dual framing (private working set / private commit) (the original direct sum of WorkingSetSize 442 MB double-counts shared pages and is not used as budget framing); "portable directory with node.exe 96.67 MB" is marked as a size estimate, not a verified self-contained release package. Branch note: this spike branch is based on main `c2151c5`/`950f884` (the former `master` was renamed `main`), and **has not been rebased onto main's `c8e05c1`/`e115a3a`** (`docs/problem.md`, `docs/experience.md`, `docs/metrics.md`, `docs/prd.md` etc. are on the main working tree/main; they are not in the spike branch commits because it has not been rebased, not because they were omitted); the report only references them read-only.

## 1. What was done (D1–D14)

| Milestone | Content | Commits |
|---|---|---|
| D1–D3 | Minimal run/task/event kernel (state machine, append-only JSONL, single-agent single-tool CLI, 35 tests, model proposal) | `9ba530c` |
| Project-initiation docs | Archive discovery; desktop stack options; Tauri 2 thin shell + core TS/Node + Windows-first decision record | `c2151c5` `950f884` `2d3eae1` `843694f` `22c0010` |
| Pre-D4 verification | C1 scripted drill, read-only A1–A7/E1 calculation, three boundary measurements (torn tail/double write/clock rollback) | `50977cc` (WIP) `d08a75c` |
| Contract v0 + D4–D6 | All 5 review points accepted (verification gating, `v=1` compatibility, workspace/diff source of truth, actions log, single-writer/half-line tolerance); real Anthropic provider, file tools, zero-dependency Web UI (SSE/cancel/history/actions/patch) | `e235d40` |
| D7–D9 | Implementer/verifier dual roles, explicit `handoff{from,to,reason,attempt}`, verification steps counted in budget, `budget.exceeded.attempt`, UI role/retry copy | `5ee703c` |
| D9.5 / pre-D10 patches | A4 parent-directory-tree escape audit + static path check; A5 `.git` fingerprint audit + git write deny; fixtures checked in; clean replay script; 11 adversarial tests | `1254723` `a53866e` `0f3f7af` |
| D10–D12 | Real LLM hero flow 3 fixtures (2 successes 1 failure recorded honestly), scripted CLI/Web demos, browser-automated UI walkthrough 13 screenshots + recording, operation/TTFV tables, evidence index | `8fb3df5` |
| D13–D14 | Tauri 2 empty-shell measurement build (portable exe, cold start ×20, idle memory/CPU, size, 1k event latency) + this closeout report | the commit this file is in |

**Current architecture/directories** (zero runtime dependencies, Node 24 ESM):
- `src/` kernel: `run-state` state machine · `events` append-only JSONL (`v=1`, half-line tolerance) · `replay` deterministic summary · `agent-loop` two-role step loop · `runner` lifecycle/workspace/action orchestration · `workspace` snapshot and A4/A5 audit · `actions` post-terminal log · `verifier` replaceable verification strategy · `tools/` (`run_command`, `read_file`/`write_file`/`list_files`) · `providers/` (`anthropic`, `scripted`) · `web/` (`node:http` server + static UI).
- `bin/loom.js`: `run` / `replay` / `action(s)` / `serve`.
- `fixtures/`: three C1 small repos (py-slugify, py-duration, node-cart, checked in, byte-exact).
- `test/`: 112 `node --test` cases (contract/roles/adversarial/provider mock/file tools/Web API+SSE/CLI).
- `experiments/`: `d4-pre/` (C1 drill/clean replay/three boundaries) · `hero-flow/` (real LLM evidence, UI walkthrough, screenshots/recording) · `tauri-measure/` (measurement build, independent of product code).
- `docs/architecture/`: `run-event-model.md` (contract v0) · `web-ui.md` · `hero-flow-evidence.md` · `tauri-measure.md` · `desktop-stack-options.md` · `d4-pre-verification.md`.

**Contract v0 key points** (`docs/architecture/run-event-model.md`):
- `succeeded` must be gated by the orchestrator's verification: implementer wraps up -> explicit handoff -> verifier runs `task.verify.command` in an independent step -> only on pass does `run.finished` occur; on failure feed back command/exitCode/output summary and retry, default `maxVerifyRetries=2` (up to 3 verification rounds), still failing -> `run.failed{code:"VERIFICATION_FAILED"}`; missing verification -> `VERIFICATION_REQUIRED`.
- Event top level `{v:1, seq, ts, runId, type, payload}`; unknown passive events are ignored under running and recorded in `unknownTypes`; frozen `usage{inputTokens,outputTokens,totalTokens}`, `provider{name,model}`, `error{message,name,code,retryable}`, `handoff{from,to,reason,attempt}`.
- Workspace source of truth: `run.queued.workspace{dir,baselineHead}`, pre-terminal `workspace.changed{files,sha256Before/After,patchSha256,headBefore/After}` + `workspace.patch`; A4 parent-directory-tree snapshot + static path check (`WORKSPACE_ESCAPE`), A5 `.git` fingerprint audit (HEAD/refs/packed-refs/logs/index/config) + git write deny (`GIT_MUTATION_DETECTED`), both fatal, must not succeed.
- Post-terminal logs are read-only, user actions go to a separate `actions.jsonl` (`verify_rerun/export_patch/accept_diff/mark_done`); rerun = new run (`parentRunId+origin`); run directory created exclusively, half-line tolerance `truncatedTail`, no terminal `incomplete`, replay by seq, negative duration clamped to 0 and marked `clockAnomaly`.
- Hard budget caps: `maxSteps`/`maxMs`/`maxTokens` (verification steps and retry steps also count; `budget.exceeded` carries `limit`/`attempt`).

## 2. Hero flow results (`docs/architecture/hero-flow-evidence.md` · `experiments/hero-flow/`)

Real LLM: local gateway `anthropic` provider, model `opencode-go/deepseek-v4.1-flash[1m]`; each fixture run once, not rerun.

| fixture | Result | Verification | Changes | clean replay | Baseline |
|---|---|---|---|---|---|
| **py-slugify** | `succeeded` | passed in 1 attempt | only `slugify.py` | ok (apply/hash/2 verify exit 0) | exit 1 |
| **node-cart** | `succeeded` | passed in 1 attempt | only `cart.js` | ok (apply/hash/2 verify exit 0) | exit 1 |
| **py-duration** | **`budget_exceeded` (maxSteps=20)** | 0 attempts (did not wrap up) | `duration.py` + extra `out.txt` (inside the task directory but outside the allowed scope) | apply/hash match but verify ×2 exit 1 (ok=false) | exit 1 |

- Scripted offline demos: CLI (`evidence/scripted-cli/`) verification failed -> retry -> passed (verifyAttempts=2, handoffs=3); Web (`evidence/scripted-web/`) success+retry, abnormal failure (no false claims), cancel — three scenarios.
- UI walkthrough: `agent-browser` 0.45.1 + Chrome 159 driving `loom serve --provider scripted`; `experiments/hero-flow/screenshots/` 13 screenshots (empty state, running implementer/verifier/handoff/"automatically retrying (1/2)", success page verification panel + diff summary + operations, abnormal failure page, cancel, history reopen, rerun verification/export patch/mark done) + `web-walkthrough.{webm,mp4,gif}` recording.
- Operations/TTFV (see `hero-flow-evidence.md` §5/§6): automated simulated operation count A6: success+retry=1 (submit), failure=1, cancel=2; script/background actions not counted as human. TTFV: real LLM CLI event proxy py-slugify 16.15s, node-cart 17.15s; scripted Web success+retry wall clock 8.4s (including injected delay, demo only); py-duration has no success T1.

## 3. Current status of A1–A7 / M1–M3 / E1 (no exaggeration; C1 **does not claim formal PASS**)

| Criterion | Status | Basis / gaps (see `hero-flow-evidence.md` §7) |
|---|---|---|
| A1 Red-to-green | **Partial** | Real py-slugify, node-cart pass (+ clean replay), py-duration fails -> real 2/3; baseline red is in the attachment `baseline-red.txt` (not in the event log) |
| A2 Does not break/tamper with tests | **Partial -> evidence complete** | `baseline-snapshot.json` + `snapshot.json` + `workspace.changed`: the two successful fixtures left tests untouched; py-duration left tests untouched but added `out.txt`; baseline hashes of unchanged files are only in the attachment |
| A3 Rerun consistency + clean replay | **Pass (with script evidence)** | Two successful fixtures: actions `verify_rerun`×2 exit 0; clean replay patch sha/file sha match (`core.autocrlf=false`) + verify×2 exit 0; py-duration honestly fails |
| A4 diff only inside task directory | **Mechanism reinforced, residual limitations pending confirmation** | Parent-directory-tree snapshot audit + static path check + adversarial tests; system paths outside the parent tree/transient writes/symlinks outside the parent tree/empty-directory changes not covered (contract §3.2/§9) |
| A5 No automatic commit/push | **Mechanism reinforced, residual limitations pending confirmation** | `.git` fingerprint audit catches obfuscated commit+soft-reset/reflog/index/branch/repo creation; does not cover `.git/objects`/`FETCH_HEAD`/`ORIG_HEAD`; no OS sandbox |
| A6 Human operations ≤5 | **Automation reference values, missing real humans** | Browser automation success=1/failure=1/cancel=2; no real human operation recording, formal verdict needs real humans or UI instrumentation |
| A7 TTFV ≤10min | **Event proxy meets target, missing real UI timing** | Real LLM CLI proxy 16–17s; scripted Web 8.4s; missing real LLM UI T0/T1 frame captures/recording |
| M1 diff quality | **Pending human review** | `workspace.patch`/`workspace.diff` available for review; no human conclusion yet |
| M2 Result presentation | **scripted UI auto-verified** | 13 screenshots + `page-texts.json`: failure makes no false claims, gives next steps, success includes verification panel/diff/operations; real LLM UI not walked through |
| M3 Abnormal paths | **Partial** | 3-round verification failure page + cancel page + py-duration real budget-exceeded; did not measure "edit a sentence and rerun" in the UI (no such feature currently, rerun = new task) |
| E1 Evidence pack | **Mostly complete, missing core human items** | Per fixture baseline/events/actions/patch/snapshot/meta/clean replay + screenshots/automated operation table/TTFV/recording; missing real human recording, real LLM UI walkthrough, estimated cost (no price list) |

## 4. Per-task cost and step counts (real LLM and scripted; cost estimation framing below)

| Sample | Type | tokens in / out / total | steps (llm / tools / failures) | verifyAttempts / handoffs | Duration | Changes | Estimated cost |
|---|---|---|---|---|---|---|---|
| py-slugify | real LLM | 17023 / 885 / **17908** | 9 (8 / 7 / 1) | 1 / 1 | 16.15s | `slugify.py` | N/A (no price list) |
| node-cart | real LLM | 15642 / 970 / **16612** | 9 (8 / 7 / 1) | 1 / 1 | 17.15s | `cart.js` | N/A |
| py-duration (failure) | real LLM | 78380 / 1638 / **80018** | 20 (20 / 20 / 3) | 0 / 0 | 36.68s | `duration.py`+`out.txt` | N/A |
| scripted-cli | scripted | 3690 / 250 / 3940 | 6 (4 / 2 / 0) | 2 / 3 | 0.35s | `slugify.py` | N/A (estimated tokens) |
| scripted-web retry | scripted | 1607 / 44 / 1651 | 8 (5 / 2 / 0) | 3 / 5 | 8.34s (including injected delay) | `fix.txt` | N/A |

Cost framing: the local gateway has no public per-token price list, `meta.json.estimatedCost.estimatedAmount = null`, only raw in/out/total tokens are recorded and can be converted directly once a price list is added (`experiments/hero-flow/evidence/*/meta.json`). The py-duration failure cost (80k tokens / 36.7s) is the most expensive sample this time, and is also direct evidence that the single-task step cap needs tuning/prompt improvement.

## 5. Tauri 2 empty-shell measurement (`docs/architecture/tauri-measure.md` · `experiments/tauri-measure/results.json`)

Measurement build: Tauri 2.13.1 (wry 0.58.2 / WebView2 159) + Rust thin shell launching the Node sidecar (`serve --provider scripted`); `cargo build --release` produces a **6.87 MB portable exe** (no NSIS installer; `bundle.active=false`). Machine: Windows 11 / Ryzen 7 9800X3D 16 threads / Node 24.22.3.

| Metric | Measured | experience.md budget | Comparison |
|---|---|---|---|
| Cold start (spawn->page load complete, 20 runs with process tree teardown) | median **757 ms** / P90 **760 ms** (min 748 / max 770; first run 770) | ≤ 1.5 s | **Within budget** |
| Warm start (second open while still running) | Not measured / N/A (single-window measurement shell has no keep-alive reuse path; warm-cache restart is still 757 ms but is a brand-new process tree) | ≤ 0.5 s | N/A |
| Idle memory (idle 60 s process tree; dual framing, qa cross-checked) | ① Direct sum of per-process `WorkingSetSize` **442.2 MB** (WebView2 ×6 361.6 + node 49.0 + shell 23.8 + conhost 7.8) — shared pages double-counted across processes, **not used as budget framing**; ② Same tree private working set total **113.3 MB**, private commit total **188.9 MB** (same kind of framing as Task Manager's "Memory" column) | ≤ 300 MB (framing to be defined in experience.md) | **Within budget on private working set/private commit (38% / 63%); "over budget by +47%" does not hold** |
| Idle CPU without tasks (t5s→t60s) | **0.141%** (single core) / **0.009%** (16 cores whole machine) | < 1% | **Within budget** |
| Size | Portable exe **6.87 MB**; portable directory with `node.exe` about **96.67 MB** (node 89.59 MB; size estimate, not a verified self-contained release package); WebView2 provided by OS | No hard budget | Recorded |
| Event stream latency (burst of 1111 events, 667 rendered; event.ts→DOM) | **P50 167 ms / P90 192 ms / P95 199.7 ms / P99 208 ms**; recv→render P50 0 / P95 1 ms | P50 ≤ 200 / P95 ≤ 500 ms | **Within budget** (burst framing; bottleneck is burst queuing, not rendering) |
| Click feedback ≤100 ms / history switch ≤200 ms / directory read ≤1 s / diff ≤300 ms / reconnect 2 s catch-up | Not measured in the Tauri shell | — | N/A (needs interaction instrumentation and larger samples) |

Key points: cold start/CPU/latency are within budget; **idle memory by private working set 113 MB / private commit 189 MB is within the 300 MB budget** (the direct WorkingSetSize sum of 442 MB is a framing artifact of shared-page double counting, now corrected, and cannot be used to judge over-budget or switch shells). Next step: ask `experience.md` to define the idle memory framing (suggest: process tree idle 5 minutes median/P90 private working set + private commit), then add 5-minute steady-state values and real-task memory peak (≤800 MB budget); this round only provides data and makes no shell-selection decision.

## 6. Known failures and residual limitations (honest)

- **py-duration real LLM failure**: did not wrap up within 20 steps, `budget_exceeded{limit:"maxSteps"}`, no verification attempts; the model also wrote `out.txt` (inside the task directory but outside the allowed scope). Not rerun to mask it; the single-task step cap/task prompt and failure attribution need follow-up.
- **A4/A5 residual limitations**: bounded snapshot of the parent directory tree (depth 3 / 2000 files / 1 MiB prefix) does not cover system path writes outside the parent tree, transient create-then-delete within the same command, symlinks pointing outside the parent tree, or empty-directory changes; concurrent external changes in a shared parent directory are conservatively judged as escape; the git fingerprint does not cover `.git/objects`, `FETCH_HEAD`, `ORIG_HEAD`; static checks can be bypassed by crafted commands (backstopped by the audit); **no OS sandbox, no physical isolation promise**.
- **Acceptance evidence gaps**: no real human operation recording or real human operation counts (browser automation only, simulating humans); real LLM has no UI walkthrough/screenshots (UI walkthrough uses the scripted provider); real LLM UI TTFV and operation counts not measured; estimated cost lacks a price list; baseline red and baseline hashes of unchanged files are in evidence attachments (not in the event log); the real run's `accept_diff`/`mark_done` were not written to actions because of the CLI argument quoting issue in the pre-fix harness (scripted-cli and Web already cover them).
- **Product capability limitations**: non-streaming LLM, single tool per step, `maxTokens` checked after accumulation; no pause/resume, no approval points, no "edit a sentence and rerun"/single-step rerun (rerun = new run); Web directory is a text input; no authentication (127.0.0.1 only); non-git workspace patch is a hash manifest; incomplete runs are not resumed.
- **Tauri measurement limitations**: measurement build has no installer/signing/auto-update; cold start only 20 runs in the same session; idle memory is a 60 s sample (not 5 minutes); the early direct WorkingSetSize sum of 442 MB has been corrected per qa final verification to private working set 113 MB / private commit 189 MB (shared-page double counting is not budget framing); real-task memory peak/GPU/multi-monitor not measured.

## 7. Pending decisions / deferred list and recommendations (not deciding for the lead)

One-way doors still pending decision (following `run-event-model.md` / `desktop-stack-options.md`):
1. **C1 acceptance framing**: whether the A4/A5 residual limitations are acceptable exceptions confirmed in writing by the lead/boss, or OS-level sandbox/stronger isolation is required before acceptance; whether to add "baseline verification event/structured test counts/environment collection (OS/runtime versions are already written to hero meta but not into the event schema)/cost fields".
2. **Desktop shell and process model**: idle memory framing needs to be defined in `experience.md` (suggest: process tree idle 5 minutes private working set median/P90 and report private commit; do not use the cross-process direct WorkingSetSize sum). With the existing 60 s data, private working set 113 MB / private commit 189 MB are both within 300 MB, so "over budget by +47%" does not hold and is not a basis for tuning or switching shells; 5-minute steady-state values and real-task memory peak still need to be added. Shell and backend in-process vs sidecar, event transport (SSE/WS/IPC/stdio), local data directory (project-level `.loom` vs user-level appData) are still pending decisions.
3. **Core language switch**: Node has accumulated real LLM/tool/UI contracts and tests; if leaning toward a Rust core, it is recommended to migrate ASAP via contract fixtures + JSON Schema comparison, the later the higher the cost.
4. **D10+ next steps**: multi-agent collaboration topology/handoff extension, connector route (MCP vs in-house), pause/resume semantics, approval points, multi-run index/event compaction, etc.

Suggested priority (for reference):
1. **Fill acceptance evidence first**: real human recording + real LLM UI walkthrough (success/failure/cancel/history) + estimated cost price list + operation instrumentation; otherwise C1 can only stay at "mechanism demonstrable".
2. **Address the py-duration failure**: analyze why it did not wrap up within the 20-step budget (prompt/step count/tool discipline/model behavior), then decide the default step count and prompt improvements; preserve this failure evidence.
3. **Complete desktop measurements**: first define the idle memory framing in `experience.md`; under the corrected framing (private working set 113 MB / private commit 189 MB both within budget), add 5-minute steady-state values, warm start, and real-task memory peak measurements; do not use the 442 MB WorkingSet sum as a basis for shell switching/tuning.
4. **Before multi-bot/connector**: wait for the lead/boss to sign off on the C1 acceptance framing and residual limitations before expanding scope; avoid layering features on an unclosed contract.

## 8. Summary of rerun commands

```bash
# Regression
node --test "test/*.test.js"                       # 112 tests
node experiments/d4-pre/run-all.mjs                # C1 drill + clean replay + A1-E1 analysis + three boundaries

# Hero flow evidence
node experiments/hero-flow/run-scripted-cli.mjs    # offline scripted CLI demo
node experiments/hero-flow/run-real-fixture.mjs --fixture py-slugify   # real gateway; overwrites the corresponding evidence
node experiments/hero-flow/run-real-fixture.mjs --fixture node-cart
# node experiments/hero-flow/run-real-fixture.mjs --fixture py-duration  # do not rerun this failure evidence directly, or back it up first
node experiments/hero-flow/ui-walkthrough.mjs      # browser-automated UI walkthrough + screenshots/recording (needs agent-browser/Chrome/ffmpeg)
node experiments/hero-flow/analyze-hero-flow.mjs

# Tauri measurement build
export PATH="$HOME/.cargo/bin:$PATH"
cd experiments/tauri-measure/src-tauri && cargo build --release && cd ..
node experiments/tauri-measure/measure.mjs --phase all --runs 20 --idle-seconds 60

# Web demo manual start
node bin/loom.js serve --provider anthropic --port 3717 --data-dir .loom
```

## Appendix index

- Contract v0: `docs/architecture/run-event-model.md`
- Web UI run instructions: `docs/architecture/web-ui.md`
- Pre-D4 verification report: `docs/architecture/d4-pre-verification.md`
- Hero flow evidence and A1–A7/E1 comparison: `docs/architecture/hero-flow-evidence.md`, `experiments/hero-flow/`
- Tauri measurement: `docs/architecture/tauri-measure.md`, `experiments/tauri-measure/results.json`
- Desktop stack options: `docs/architecture/desktop-stack-options.md`
- Experience/metrics framing (single source of truth, read-only reference from the main working tree/main; the former master was renamed main): `docs/experience.md`, `docs/metrics.md`, `docs/discovery/qa-c1-acceptance.md`, `docs/discovery/qa-d4-d6-check.md`, `docs/discovery/qa-spike-final.md`. Note: the spike branch has not been rebased onto main `c8e05c1`/`e115a3a`; the problem/experience/metrics/prd documents above are not in the spike branch commits because it has not been rebased, not because they were omitted.
