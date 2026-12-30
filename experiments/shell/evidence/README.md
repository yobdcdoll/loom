# S2 real Claude Code smoke (one run, 2026-12-30)

Command (thin-shell CLI -> real adapter -> real `claude.exe`, `shell:false`):

```bash
node bin/baton.js run \
  --goal "Run the test suite, fix slugify.py so all tests pass, run the tests again, and summarize." \
  --dir "C:/Users/rose/AppData/Local/Temp/baton-shell-spike/py-slugify-smoke" \
  --data-dir experiments/shell/evidence/claude-smoke --json
```

Project directory: a throwaway copy of `fixtures/py-slugify` under `%TEMP%`
(fixtures untouched). Agent entry resolved by `detect()`:
`C:\Users\rose\AppData\Roaming\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe`
(Claude Code 2.1.357). Permission profile: `default`
(`--permission-prompts none --permission-mode acceptEdits --allowedTools Read,Edit,Write,Bash`).

Result: **exit 0, 15.5 s wall clock, status `succeeded`**

- runId: `run_20261230020548_8b27c5fd`
- sessionId: `3b4ae38a-b1c4-4a8b-adb1-8b974e82fb47`
- model: `opencode-go/deepseek-v4.1-flash[1m]` (inherited from the capturing shell env)
- 23 events (17 `agent.activity`: 1 raw stderr, 3 thinking, 3 command, 3 tool_use,
  4 tool_result, 1 file_edit, 1 message, 1 status)
- agent commands (from `agent.activity` kind=command): 3 -> exit 0 (ls), exit 1
  (baseline tests: 5/7 failed), exit 0 (tests after fix: all 7 pass)
- files changed: `slugify.py` (modified)
- `workspace.outside_changed`: none
- `workspace.patch`: non-git project -> hash manifest (`change`, sha256 before/after);
  git projects get a unified diff (covered by `test/shell-runner.test.js`).
- meta.json carries `agent.sessionId`/`model` recorded from `agent.session`,
  timestamps, durationMs, exitCode, status, usage.

Artifacts:
- `claude-smoke-result.json` — CLI `--json` output (runId, logPath, metaPath, summary)
- `claude-smoke-stderr.txt` — CLI stderr (empty)
- `claude-smoke/runs/run_20261230020548_8b27c5fd/` — `events.jsonl`, `meta.json`, `workspace.patch`

Note: the only raw stderr event is Claude Code's
`[claude-code:unrecognized_model] ... generate_session_title` warning caused by
the capturing session's model override; it is recorded as `agent.activity`
`{kind:"raw", detail:{stream:"stderr"}}`, capped at 2 KiB per line.
