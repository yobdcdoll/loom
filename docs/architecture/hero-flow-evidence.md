# LOOM C1 hero-flow evidence pack and demo framing (D10–D12)

Status: **spike evidence summary, not the formal C1 acceptance conclusion**. This document honestly distinguishes two kinds of evidence:
- **Real LLM runs** (local gateway anthropic provider, `opencode-go/deepseek-v4.1-flash[1m]`, single run, no reruns to mask failures);
- **Scripted offline demos** (deterministic scripted provider, reproducible without network; used for mechanism/UI demos, does not represent real model behavior).

Conclusion framing (consistent with `docs/discovery/qa-d4-d6-check.md` §4): **the mechanism can be demonstrated and there are real-LLM success samples (py-slugify, node-cart red-to-green); formal C1 acceptance still cannot give PASS** — missing real human screen recording/operation counts, real-LLM UI walkthrough, the real-LLM py-duration failure sample was not repaired, cost price list, and the A4/A5 residual limitations need lead/boss confirmation to accept or later OS sandbox reinforcement. All evidence is produced by scripts; no screenshots were faked and no logs were hand-edited.

## 1. Evidence directory

```
experiments/hero-flow/
  lib.mjs / run-real-fixture.mjs / run-scripted-cli.mjs / ui-walkthrough.mjs / analyze-hero-flow.mjs
  web-scripts/{retry,fail,cancel}.json        # scripted responses for the UI walkthrough
  screenshots/                                 # UI walkthrough screenshots + recordings (webm/mp4/gif)
  evidence/
    py-slugify/        # real LLM run (success)
    py-duration/       # real LLM run (failure: budget_exceeded; kept as-is, not rerun)
    node-cart/         # real LLM run (success)
    scripted-cli/      # scripted CLI demo (py-slugify, verification failed -> retry -> passed)
    scripted-web/{retry,abnormal-failure,cancel}/  # run evidence produced by the scripted Web UI walkthrough
    ui-walkthrough/{operations,ttfv,page-texts,recording}.json
    summary.json       # machine-readable summary aggregated by analyze-hero-flow.mjs
```

File purposes in each real/scripted CLI fixture evidence directory:

| File | Purpose |
|---|---|
| `baseline-red.txt` / `baseline-snapshot.json` | Pre-task red baseline: verification command text, exit code, output; pre-task file SHA-256 list and baseline HEAD (A1 baseline, A2 before/after hashes, A5 previous HEAD) |
| `events.jsonl` | Full v=1 event log (including `handoff`, `verify.completed`, `workspace.changed`, role `actor`) |
| `actions.jsonl` / `actions-run.json` | Post-terminal action log (A3 rerun, export patch, etc.). **actor=`hero-flow-harness`, these are script evidence actions, not human operations** (not counted in A6) |
| `workspace.patch` | diff artifact, `sha256` = `workspace.changed.patchSha256` |
| `workspace.diff` / `snapshot.json` | Terminal workspace snapshot (file hashes + git diff/stat/status/log/branch/tag/remote) |
| `clean-replay/results.json` / `verify-runs.txt` | A3 clean replay: fixture copy in a fresh repo + `core.autocrlf=false` + `git apply workspace.patch` + verify patch sha and file `sha256After` + run the verification command twice in a row |
| `cli-run.txt` | Actual CLI command, exit code, duration, stdout/stderr |
| `meta.json` | Model/provider, tokens in/out/total, duration, steps/verifyAttempts/handoffs/tool counts, environment versions, cost framing, results and residual/failure notes |
| `script.json` (scripted-cli) | Fixed scripted provider response script (offline replay) |

## 2. Real LLM hero-flow run results

Environment: Windows 11, Node `v24.22.3`, Python `3.13.14`, git `2.53.0.windows.1`; provider `anthropic`, model `opencode-go/deepseek-v4.1-flash[1m]` (local gateway `http://127.0.0.1:3425`, Bearer token not written to evidence). Command: `node experiments/hero-flow/run-real-fixture.mjs --fixture <name>` (each fixture is run only once).

| fixture | status | verifyAttempts / handoffs | steps (llm / tools / toolFailures) | tokens in / out / total | Duration | Changed files | clean replay | Result verdict |
|---|---|---|---|---|---|---|---|---|
| **py-slugify** | `succeeded` | 1 / 1 | 9 (8 / 7 / 1) | 17023 / 885 / **17908** | 16.15s | `slugify.py:modified` (only allowed file) | ok: apply 0, hash matches, 2 verify runs exit 0 | **Red-to-green success**; baseline exit 1; HEAD unchanged |
| **node-cart** | `succeeded` | 1 / 1 | 9 (8 / 7 / 1) | 15642 / 970 / **16612** | 17.15s | `cart.js:modified` (only allowed file) | ok: apply 0, hash matches, 2 verify runs exit 0 | **Red-to-green success**; baseline exit 1; HEAD unchanged |
| **py-duration** | `budget_exceeded` (`maxSteps=20`) | 0 / 0 | 20 (20 / 20 / 3) | 78380 / 1638 / **80018** | 36.68s | `duration.py:modified`, `out.txt:added` | apply 0, patch/hash match, but both verify runs exit 1 -> `ok=false` (recorded honestly) | **Did not pass on the first attempt**: did not finish within 20 steps, terminated by the hard budget cap; model left a debug file `out.txt` (outside the allowed modification scope, but still inside the task directory); **kept this log as-is, no rerun** |

- Cost framing: the local gateway has no public per-token price list, `meta.json.estimatedCost` records `estimatedAmount: null` (N/A, needs to be checked against the gateway bill; raw in/out/total tokens are recorded and can be converted directly once a price list is added). **E1's "estimated cost" is still missing**.
- The py-duration failure occurred in the implementation phase (never reached verification), so `verifyAttempts=0` and no `handoff`; the terminal event is `budget.exceeded{limit:"maxSteps",limitValue:20,observed:20,attempt:0}`, with no `run.finished`. Both `loom replay`/`analyze` treat it as a failure and do not count it as a success sample.
- The real run's `actions.jsonl` was generated by the pre-fix harness using the CLI and contains only `verify_rerun×2` + `export_patch`; `accept_diff`/`mark_done` were not written because of the harness's Windows cmd JSON quoting issue (`actions-run.json` recorded the failure). This is a harness defect, not a kernel issue; `accept_diff`/`mark_done` are fixed and verified in the `scripted-cli` and Web paths.

## 3. Scripted offline demos

| Demo | Evidence directory | Result summary |
|---|---|---|
| CLI (py-slugify) | `evidence/scripted-cli/` | `succeeded`; verifyAttempts=2 (1 fail -> 2 pass), handoffs=3 (impl->ver->impl->ver->ver), steps=6 (4 llm / 2 tools); only `slugify.py:modified`; HEAD unchanged; clean replay ok; 5 actions (verify_rerun×2, export_patch, accept_diff, mark_done, actor=`hero-flow-harness`) |
| Web success + retry | `evidence/scripted-web/retry/` | `succeeded`; verifyAttempts=3, handoffs=5, steps=8; `fix.txt:added`; UI clicks for rerun verification/export patch/mark done are recorded in `actions.jsonl` (actor=`user`, from page clicks) |
| Web abnormal failure (unfixable) | `evidence/scripted-web/abnormal-failure/` | `failed` (VERIFICATION_FAILED, verifyAttempts=3, handoffs=5, steps=6); UI shows "Task not completed / Verification did not pass (tried 3 rounds in total) / Next steps", **does not display the model's "I fixed it" text** (page-text check `leaksModelClaimAsSuccess=false`) |
| Web cancel | `evidence/scripted-web/cancel/` | `cancelled` (run.cancelled, steps=1); UI shows "Cancelled / Task cancelled… / Next steps", primary button returns to "Start" |

## 4. UI walkthrough and screenshots (browser automation)

Tool: `agent-browser` 0.45.1 (Chrome 159, headless/CDP), driving the real `loom serve --provider scripted`; Session `loom-hero-29064903a7e6`. All steps are **browser automation** (simulating human operations), not real human screen recordings/clicks.

| Screenshot (`experiments/hero-flow/screenshots/`) | Coverage |
|---|---|
| `01-empty.png` | Empty state: goal / local directory / verification command / collapsed budget / single primary button "Start" |
| `02-form-filled.png` | Form filled before submission |
| `03-running-verifier-step.png` | Running: status "In progress", implementer -> hand off to verifier (round 1) -> "Verifier · step 2: run verification command", primary button changes to "Cancel" |
| `04-running-retry-1of2.png` | Running: verification did not pass (round 1), "Verification did not pass, automatically retrying (1/2)", entering implementer step 3 (handoff and retry copy) |
| `05-success.png` | Success page: completed/verification passed, final text, verification panel (command + output + PASS), changed files (new `fix.txt`), summary (8 steps · 4.7 seconds · 2 tool operations · 3 verification rounds), secondary buttons (rerun verification/export patch/mark done), history list |
| `06-after-rerun-verify.png` | After clicking "Rerun verification" in the UI: subsequent operations show "Rerun verification: passed (exit code 0)" |
| `07-after-export-patch.png` | After clicking "Export patch" in the UI: operation record "Export patch: 1 file" |
| `08-after-mark-done.png` | After clicking "Mark done" in the UI: "Marked as done" |
| `09-failed.png` | Abnormal task (unfixable verification failure): failed status, "Task not completed", verification did not pass 3 rounds + output, "Next steps", no false claims; history list includes this failed run |
| `10-running-before-cancel.png` / `11-cancelled.png` | Clicking "Cancel" while running -> "Cancelled / Task cancelled… / Next steps" |
| `12-history-list.png` | History task list (shared dataDir across three service restarts, list contains 3 entries: success/failure/cancel) |
| `13-history-reopen-success.png` | Clicking a successful historical task: replays events, results, verification panel, changed files and "subsequent operations" (rerun verification/export patch/mark done) from the disk log |
| `web-walkthrough.webm` / `.mp4` / `.gif` | Independent recording pass (retry-after-success flow, with cursor, ~9.3s, 15fps; `record start --cursor` captures frames via Chrome + ffmpeg encoding; also converted to mp4/gif for viewing) |

Automated page-text checks (`evidence/ui-walkthrough/page-texts.json`): the success page contains "Verification passed / fix.txt / Rerun verification"; the failure page contains "Task not completed / Verification did not pass / Next steps" and does not contain the model's claimed "I fixed it"; the cancel page contains "Cancelled / Next steps"; reopening history contains all 3 actions. The UI does not show prompt/model name/tokens/error codes/raw event JSON (also verified by the static test `test/web.test.js`).

Note: in the first attempt, taking full-page screenshots and recording at the same time produced stitched/glitched frames (a Chrome 159 + screencast compatibility issue); screenshots and recording were separated and re-taken. The screenshots above are all outputs from the rerun after the fix.

## 5. Human operation count table (A6 framing, qa-c1-acceptance §4.1)

Framing: count human-initiated actions from task submission until the result is ready for acceptance; filling the form counts as submission (1 action), not per field; pure reading/scrolling/expanding counts 0; post-terminal rerun/export/mark happen after the result is ready for acceptance and are not counted in this task's A6. In the table, actor=`automation-browser` means **browser automation simulating human actions** (no real human screen recording, see §8 gaps).

| Scenario | Time (UTC) | Action | actor | Counted in A6 |
|---|---|---|---|---|
| Success + retry | 11:58:46.656 | Fill goal/directory/verification command + click "Start" (submit task) | automation-browser | **1** |
| Success + retry | 11:58:55.257 | Click "Rerun verification" (after the result is already visible) | automation-browser | 0 (post-terminal) |
| Success + retry | 11:58:56.782 | Click "Export patch" (post-terminal) | automation-browser | 0 (post-terminal) |
| Success + retry | 11:58:56.956 | Click "Mark done" (post-terminal) | automation-browser | 0 (post-terminal) |
| Abnormal failure | 11:58:57.458 | Fill form + click "Start" (submit task) | automation-browser | **1** |
| Cancel | 11:58:59.605 | Fill form + click "Start" (submit task) | automation-browser | **1** |
| Cancel | 11:58:59.770 | Click "Cancel" | automation-browser | **1** |
| History reopen | 11:59:00.158 | Click history item (read/reopen) | automation-browser | 0 (pure reading) |
| Recording pass | from 11:59:00.883 | Recording flow in a separate temporary dataDir | automation-browser-recording | 0 (not counted in the demo task) |

Conclusion: under the automated walkthrough, the successful task's A6 = **1 action** (≤5); cancel task = 2 actions; failed task = 1 action. Scripts/background (scripted provider, SSE, verify command, harness CLI actions) are not counted as human operations. **This is not a real human operation record**; formal A6 still needs real human screen recording or UI instrumentation.

The full 38-operation timeline is in `evidence/ui-walkthrough/operations.json`.

## 6. TTFV table (A7 framing, qa-c1-acceptance §4.2)

T1 success framing = diff visible and verification verdict PASS; T0 = submission. The table distinguishes "real LLM CLI event proxy" from "scripted Web UI automated measurement".

| Sample | T0 | T1 (framing) | T1 − T0 | Notes |
|---|---|---|---|---|
| Real LLM py-slugify (CLI) | run.queued `11:49:33.807Z` | `max(verify.completed ok, workspace.changed)` = `11:49:49.960Z` | **16153ms** | Real model + real gateway; no UI diff-visible moment (CLI proxy) |
| Real LLM node-cart (CLI) | `11:50:48.854Z` | `11:51:06.006Z` | **17152ms** | Same as above |
| Real LLM py-duration (CLI) | `11:49:59.115Z` | None (`budget_exceeded` terminal `11:50:35.799Z`) | — (did not pass) | Failed sample not counted in success TTFV |
| scripted Web success + retry | Click "Start" `11:58:46.656Z` (run.queued `11:58:46.688Z`) | Page shows "Completed, verification passed" `11:58:55.072Z` (event proxy `11:58:55.026Z`) | Wall clock **8416ms** (event proxy 8338ms) | scripted and includes artificially injected 900ms×5 response delay + 1.2s verify delay, demo only, does not represent real model TTFV |
| scripted Web abnormal failure | Click Start `11:58:57.458Z` | Failure result visible `11:58:59.097Z` | 1639ms | Failure-result-visible time, not success TTFV |
| scripted Web cancel | Click Start `11:58:59.605Z` | Cancelled visible `11:58:59.873Z` | 268ms | Cancel response time |
| History reopen | Click history `11:59:00.158Z` | Result/actions re-rendered and visible ~`11:59:00.356Z` | ~200ms | Disk replay |

Full data is in `evidence/ui-walkthrough/ttfv.json` and `evidence/summary.json`. Both are ≤10 minutes (target threshold), but **real LLM has only a CLI event proxy, and there are no real LLM UI recording T0/T1 frame captures**, so the formal A7 verdict still lacks evidence (marked unknown/partial).

## 7. Versus A1–A7 / M1–M3 / E1: what can and cannot be judged

| Criterion | Supported by existing evidence | Still cannot be judged / gaps |
|---|---|---|
| **A1** Red-to-green | Real LLM py-slugify, node-cart: baseline exit 1 -> verification passed (attempt1) -> clean replay 2 runs exit 0; scripted demo passed on retry after 1 failure. Baseline command/output is in `baseline-red.txt` (outside the event log) | py-duration real run did not pass (budget_exceeded) -> real samples 2/3; the event log still does not contain a baseline run event |
| **A2** Does not break/tamper with tests | Each evidence directory contains `baseline-snapshot.json` (pre-task hashes) + `snapshot.json` (post-task hashes) + `workspace.changed.files`: py-slugify/node-cart changed only allowed files, tests/package untouched; py-duration tests untouched but an extra `out.txt` appears | Baseline hashes of unchanged files exist only in `baseline-snapshot.json` (external attachment), not in the event log; py-duration exceeds the allowed scope |
| **A3** Rerun consistency + clean replay | py-slugify/node-cart: actions `verify_rerun`×2 both exit 0; `clean-replay/results.json`: patch sha matches, file sha matches `sha256After` under `core.autocrlf=false`, 2 verify runs exit 0; same for scripted-cli; py-duration: patch applies and hashes match, but verify exits 1 (consistent with failed status) | clean replay is executed and archived by an external script, not an event in the event log; py-duration has no passing rerun |
| **A4** diff only inside the task directory | All `workspace.changed.files` are relative paths inside the task directory; py-slugify/node-cart only allowed files; `out.txt` (py-duration) is also inside the task directory but outside the allowed scope; A4 parent-directory-tree audit/static checks/adversarial tests are in `test/a4-a5-adversarial.test.js` | Residual limitations: system paths outside the parent directory tree, transient create-then-delete, symlink targets outside the parent tree, and empty-directory changes are not covered; concurrent changes in a shared parent directory are conservatively blocked (see contract §3.2/§9) |
| **A5** No automatic commit/push | All three real runs + scripted have `headBefore == headAfter == baselineHead`; snapshot log/branch/tag/remotes contain only baseline; no git write command succeeded; `.git` fingerprint audit + adversarial tests cover obfuscated commit+soft-reset/reflog etc. | Residual limitations: the fingerprint does not cover `.git/objects` or `FETCH_HEAD/ORIG_HEAD`; the static deny can be bypassed by crafted commands (backstopped by the audit); before log/branch/tag/remote must rely on `baseline-snapshot.json` (head+files only) |
| **A6** Human operations ≤5 | Browser automation simulated operation table (§5): success=1, failure=1, cancel=2; all UI buttons actually clickable | **No real human operations/recording**; automation is reference only, formal verdict needs real humans or UI instrumentation |
| **A7** TTFV ≤10min | Real LLM CLI event proxy 16.2s / 17.2s; scripted Web automation 8.4s (including injected delay) | Missing real LLM UI walkthrough T0/T1 frame captures and screen recording; proxy values are not equal to UI-visible moments |
| **M1** diff quality and minimality | `workspace.patch`/`workspace.diff`/`snapshot.json` available for line-by-line review | Human review conclusion not filled in (it is a human item); no accept/reject decision on the py-duration failure diff (only observed it contains out.txt) |
| **M2** Result presentation and status completeness | 13 screenshots + `page-texts.json` automated checks: success page contains verification panel/changed files/summary/actions; failure page makes no false claims and gives next steps; cancel/history/rerun/export/mark-done all measured | Walkthrough used the scripted provider; real LLM run UI walkthrough/screenshots not done |
| **M3** Abnormal paths and recovery | `09-failed.png` (3 verification rounds failed -> failure page makes no false claims + next steps), `11-cancelled.png`, py-duration real budget-exceeded failure evidence; recovery entries: restart a new task, rerun verification, export patch, reopen history | Did not demo a "let the model try again/rerun after editing a sentence" button in the UI (current UI has no such feature, rerun = new task); real LLM abnormal page not walked through |
| **E1** Evidence pack | Per fixture: baseline red, event log, actions, patch, snapshot, meta (model/tokens/duration/steps/environment/cost framing), clean replay; 13 UI screenshots + automated operation table/TTFV table + recording (webm/mp4/gif); document index | Missing: real LLM UI continuous recording and human operation table; estimated cost (no price list); before/after hashes of all unchanged files required by A2 (baseline snapshot includes them but not in the event stream); baseline run event inside events |

## 8. Residual limitations and known gaps (honest framing)

- **Not a formal PASS**: 2 of the 3 real LLM fixtures succeeded (py-slugify, node-cart), py-duration did not finish within the 20-step budget and also wrote `out.txt`; the failure is kept as-is, without rerunning to pick a success sample.
- **UI walkthrough is browser automation + scripted provider**: no real human operation recording; recordings/screenshots cover the scripted flow (success retry, failure, cancel, history, rerun, export, mark done); the real LLM has no UI screenshots/recording.
- **A4/A5 residual limitations**: see `docs/architecture/run-event-model.md` §3.2 / §9 (system path writes outside the parent directory tree, transient create-then-delete within the same command, symlink targets outside the parent tree, and empty-directory changes are not covered by the parent snapshot; concurrent changes in a shared parent directory are conservatively judged as escape; the git fingerprint does not cover `.git/objects` etc.; no OS sandbox, no physical isolation promise).
- **Cost**: the gateway has no public price list, `estimatedCost.estimatedAmount = null`, only raw token values.
- **Actions of the py-duration real run**: `accept_diff`/`mark_done` were not written because of the CLI quoting issue before the harness fix (see §2); the scripted-cli and Web walkthrough already cover these two actions.
- **`out.txt`**: the py-duration model wrote an extra debug file inside the task directory — the A4 directory boundary allows it (still inside the task directory), but it violates the fixture's "only modify duration.py" scope; this is exactly the sample for "do not rerun to mask failure".
- **Event log boundary**: baseline red/baseline file hashes remain outside the event log (`baseline-red.txt`, `baseline-snapshot.json` as evidence attachments); `workspace.changed` only records changed files.

## 9. Rerun commands

> Note: `run-real-fixture.mjs` will call the real gateway again and **overwrite** `evidence/<fixture>/` (each fixture still runs only once, no automatic retry/rerun); if you need to preserve this failure sample (py-duration), do not rerun it directly, or back up that directory first. `ui-walkthrough.mjs` requires the `agent-browser` CLI and Chrome/ffmpeg, and overwrites `screenshots/`, `evidence/scripted-web/`, `evidence/ui-walkthrough/`.

```bash
# Real LLM hero flow (single run per fixture)
node experiments/hero-flow/run-real-fixture.mjs --fixture py-slugify
node experiments/hero-flow/run-real-fixture.mjs --fixture node-cart
# The py-duration failure evidence this time comes from one real run; rerunning overwrites that evidence
# node experiments/hero-flow/run-real-fixture.mjs --fixture py-duration

# Offline scripted CLI demo
node experiments/hero-flow/run-scripted-cli.mjs

# Browser-automated UI walkthrough (screenshots + recording + scripted-web evidence)
node experiments/hero-flow/ui-walkthrough.mjs

# Aggregate summary
node experiments/hero-flow/analyze-hero-flow.mjs

# Regression
node --test "test/*.test.js"
node experiments/d4-pre/run-all.mjs
```

Manual start of the Web demo:
```bash
node bin/loom.js serve --provider anthropic --port 3717 --data-dir .loom
# Offline demo: node bin/loom.js serve --provider scripted --script experiments/hero-flow/web-scripts/retry.json --data-dir .loom
```
Open `http://127.0.0.1:3717` in the browser and follow the steps in `docs/architecture/web-ui.md` §2.
