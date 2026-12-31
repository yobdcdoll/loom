# LOOM Minimal Web UI Run Guide (D4–D6 / Contract v0)

Status: spike run guide (reversible implementation, not an external contract decision). Zero runtime dependencies: `node:http` + static HTML/CSS/JS (`src/web/`), bound to `127.0.0.1`.
For the event model see `docs/architecture/run-event-model.md`.

## 1. Starting

Requirement: Node.js ≥ 24.

### 1.1 Real LLM (Anthropic Messages API compatible)

Environment variables (choose one credential method):

| Variable | Description |
|---|---|
| `ANTHROPIC_BASE_URL` | Gateway base URL, default `https://api.anthropic.com`; requests go to `{base}/v1/messages` |
| `ANTHROPIC_AUTH_TOKEN` | When set, use `Authorization: Bearer <token>` |
| `ANTHROPIC_API_KEY` | Used when `ANTHROPIC_AUTH_TOKEN` is not set, as `x-api-key: <key>` |
| `ANTHROPIC_MODEL` | Model name; defaults back to `ANTHROPIC_DEFAULT_SONNET_MODEL` (if both are missing, startup reports a config error) |

Keys do not go into code/events/logs/error messages; the model name is recorded per contract in `run.queued.provider.model` (for evidence packs/cost accounting), UI does not display it.

```bash
node bin/loom.js serve --provider anthropic --port 3717 --data-dir .loom
# open http://127.0.0.1:3717
```

Optional default budgets: `--max-steps 20 --max-ms 600000 --tool-timeout-ms 30000` (single task can be overridden on the page).

### 1.2 Offline / Demo (scripted provider)

```bash
# script.json: deterministic response array (one per request)
cat > script.json <<'EOF'
[
  { "type": "tool_call", "name": "list_files", "arguments": {} },
  { "type": "tool_call", "name": "write_file", "arguments": { "path": "notes/hello.txt", "content": "hello loom" } },
  { "type": "text", "text": "Wrote notes/hello.txt." }
]
EOF
node bin/loom.js serve --provider scripted --script script.json --port 3717 --data-dir .loom
```

Note: the scripted provider restarts from the first script entry for each new run; if the script is exhausted the task fails (`scripted provider exhausted`).

## 2. Page and Manual Verification Steps

1. Open `http://127.0.0.1:3717` (empty state: goal, local directory, verification command, collapsed budget section, single primary button "Start").
2. Fill in a one-sentence goal + local directory (task workspace) + verification command (e.g. `python -m unittest discover -s tests -v` or `node --test`), keep the budget defaults.
3. Click "Start": the primary button changes to "Cancel", inputs are disabled; below, the step area shows events in real time via SSE, displayed by role:
   - Implementer step: "Implementer · Step N: think about what to do next / preparing to write file (…)" and tool results;
   - Handoff: "Hand to verifier: run verification command (round k)" / when verification failed and retryable "Verification failed, automatically retrying once (k/max retries)" (default max 2 rounds, e.g. 1/2, 2/2);
   - Verifier step: "Verifier · Step N: run verification command" and "Verification passed / Verification failed (round k): …";
   - Role names come from the task's `roles` (default implementer → "Implementer", verifier → "Verifier"; custom role names displayed as-is).
4. Clicking "Cancel" during a run: sends a cancel request, the task shows "Cancelled" in terminal state, completed steps and changes are preserved.
5. Terminal results area:
   - Success: "Done, verification passed" + final text + verification panel (command, pass/fail, raw output) + changed file list (added/modified/deleted) + summary line (steps · duration · tool operations count; when multiple verification rounds occurred, add "verification N rounds");
   - Verification failed: "Task not completed" + plain-language reason (verification did not pass, how many rounds were tried) + next-step suggestion + verification output; do not display the LLM's unverified "fixed" text;
   - Budget exceeded / cancelled / incomplete history each have an explanation and next step;
   - Out-of-bounds or git write block: "Task not completed" + plain-language reason (blocked for changing things outside the task directory / blocked for changing version history) + next step; do not display error codes;
   - Secondary buttons: "Re-run verification" (executes `verify_rerun` action and refreshes the action list), "Export patch" (records `export_patch` and downloads `workspace.patch`), "Mark done" (`mark_done`).
6. Historical task list: shows all historical runs in `data/runs/*` (goal, status, steps, time); click any entry to view its event stream and result; still viewable after page refresh/service restart (replayed from disk logs).
7. Disconnect recovery: SSE frames carry `id: <seq>`, browser `EventSource` automatically reconnects with `Last-Event-ID`, the server only sends newer events.

Page copy follows the `docs/experience.md` minimalism principle: only show "what to do, where it is, what was produced"; do not show prompt, model name, token counts, DAG/agent loop and other internal terms, do not show error codes, do not show raw event JSON. Verification commands and tool output are user language, shown directly.

For UI walkthrough screenshots/recordings and automated action records see `docs/architecture/hero-flow-evidence.md` and `experiments/hero-flow/screenshots/` (agent-browser driven scripted flow: success+retry, error failure, cancel, history review, re-run verification, export patch, mark done).

## 3. HTTP API (`src/web/server.js`)

All endpoints are local only (default `127.0.0.1`, no auth).

| Method and path | Request | Response |
|---|---|---|
| `POST /api/runs` | `{ goal, dir, verifyCommand?, verify?, budget?: {maxSteps,maxMs,maxTokens?}, parentRunId?, roles?: {implementer?, verifier?} }` | `201 { runId, status }`; parameter/directory/budget/role error `400`; model service config unavailable `503`. When `verifyCommand` is missing, per contract creates a run with `run.failed{code:"VERIFICATION_REQUIRED"}` (the UI form requires it) |
| `GET /api/runs` | — | `200 { runs: [summary...] }`, sorted by `queuedAt` descending (scan disk replay) |
| `GET /api/runs/:id` | — | `200 summary` (while running `status:"incomplete"`, terminal state is the terminal name); not found `404` |
| `GET /api/runs/:id/events` | SSE; supports `Last-Event-ID` header or `?after=<seq>` | `text/event-stream`. Each event `id: <seq>\ndata: <event json>\n\n`; after terminal sends `event: summary\ndata: <summary>\n\n` and ends; heartbeat while running `: ping`. Historical/incomplete runs also end with summary after replay |
| `POST /api/runs/:id/cancel` | — | Active run: `202 { runId, status:"cancelling", cancelled:true }`; already terminal: `200 { cancelled:false, status }`; inactive and non-terminal (crash remnant): `409`; not found `404` |
| `GET /api/runs/:id/actions` | — | `200 { runId, actions: [...] }` (reads `actions.jsonl`) |
| `POST /api/runs/:id/actions` | `{ type: "verify_rerun"\|"export_patch"\|"accept_diff"\|"mark_done", payload?, actor? }` | `201 { action }`; non-terminal `409`; unknown type `400`; not found `404` |
| `GET /api/runs/:id/patch` | — | `200 text/plain` (`workspace.patch`); no patch file `404` |
| `GET /api/health` | — | `200 { ok: true }` |
| `GET /`, `/app.js`, `/styles.css` | — | Static UI |

Service shutdown (`close()` / Ctrl+C) aborts all active runs and writes `run.cancelled{reason:"server-shutdown"}`.

## 4. CLI Related Commands Quick Reference

```bash
# single run (C1: must provide --verify-cmd)
node bin/loom.js run --goal "<goal>" --dir <task directory> --verify-cmd "<verification command>" \
  [--provider scripted|anthropic] [--script file.json] [--verify-retries 2] \
  [--max-steps 20] [--max-ms 600000] [--max-tokens N] [--roles '{"implementer":"implementer","verifier":"verifier"}'] \
  [--parent-run-id id] [--origin cli] [--data-dir .loom] [--transport human|ndjson] [--json]

# replay event log
node bin/loom.js replay --file <events.jsonl> [--json]

# actions after terminal state (written to separate actions.jsonl; events.jsonl read-only)
node bin/loom.js action --run <runId> --type verify_rerun|export_patch|accept_diff|mark_done \
  [--payload '{"k":"v"}'] [--actor user] [--timeout-ms 30000] [--data-dir .loom] [--json]
node bin/loom.js actions --run <runId> [--data-dir .loom] [--json]

# web service
node bin/loom.js serve --port 3717 --host 127.0.0.1 --provider anthropic|scripted [--script file.json] \
  [--data-dir .loom] [--max-steps 20] [--max-ms 600000] [--tool-timeout-ms 30000]
```

## 5. Data Layout and Tests

```
<dataDir>/runs/<runId>/
  events.jsonl      # v=1 append-only event log (read-only after terminal state)
  workspace.patch   # patch generated before terminal state (unified diff for git workspace; hash list for non-git)
  actions.jsonl     # optional: user actions/results after terminal state (v=1)
```

```bash
node --test "test/*.test.js"   # contract v0 + provider mock + file tools + Web API/SSE/cancel/history
node experiments/d4-pre/run-all.mjs   # contract v0 C1 drill + A1–A7/E1 read-only analysis + three boundaries
```

## 6. Known Limitations (consistent with run-event-model.md §9)

- Non-streaming LLM; single-step single-tool; `maxTokens` checked cumulatively.
- Non-git workspace patch is a hash list rather than an applicable diff; workspace snapshot does not follow symlinks.
- Directory boundary (A4) and git write protection (A5) are bounded parent-directory tree audit + git fingerprint audit + command static check, not an OS sandbox: writes to system paths outside the task parent tree, transitively created-then-deleted files, and symlink targets outside the parent tree are out of scope; concurrent external changes in a shared parent directory are conservatively blocked. See `run-event-model.md` §3.2 / §9.
- Directory is entered via text input (no system directory picker); no auth, no multi-user; no pause/resume (only cancel).
- Manual operations during a run (edit a sentence / re-run a single step) are not yet modeled as actions; re-running the whole task = new run (`parentRunId`+`origin`).
- The Web history list scans and replays disk logs each time (sufficient at spike scale; large-scale history needs index/summary cache, see contract §10).
