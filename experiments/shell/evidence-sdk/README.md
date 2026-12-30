# S3 real Claude Agent SDK smoke (one run, 2026-12-30)

Command (thin-shell CLI -> SDK adapter -> `@anthropic-ai/claude-agent-sdk` `query()` ->
BATON `spawnClaudeCodeProcess` hook -> real `claude.exe` via `shell:false`):

```bash
node bin/baton.js run \
  --goal "Run the test suite, fix slugify.py so all tests pass, run the tests again, and summarize." \
  --dir "C:/Users/rose/AppData/Local/Temp/baton-shell-spike/py-slugify-sdk-smoke" \
  --data-dir experiments/shell/evidence-sdk/claude-smoke --json
```

Project directory: throwaway copy of `fixtures/py-slugify` under `%TEMP%`
(fixtures untouched). No `BATON_CLAUDE_BIN` / `BATON_CLAUDE_IMPL` set.

- Resolved entry (`resolveClaudeEntry`):
  `C:\Users\rose\AppData\Roaming\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe`
  (PATH `claude.cmd` shim followed through package.json `bin.claude`; `.cmd` never spawned)
- Agent SDK: `@anthropic-ai/claude-agent-sdk@0.3.358` (`query()` + `includePartialMessages`)
- Claude Code CLI: `2.1.357`
- Permission profile: `default` -> `permissionMode:'acceptEdits'` + `canUseTool` auto-allow callback
- Session id: `0feb5f53-fba8-47e6-9569-7e8ba90eb24c` (BATON UUID passed as `options.sessionId`,
  confirmed by `system/init.session_id`); `meta.agent.providerHandle` records
  `{type:'claude-agent-sdk', sdkVersion:'0.3.358', pid:14640, nativeSessionId, command}`
- Model: `opencode-go/deepseek-v4.1-flash[1m]` (inherited from capturing shell env)

Result: **exit 0, 79.1 s wall clock (`durationMs` 78827), status `succeeded`**

- runId: `run_20261230022112_cf69fa2f`
- 31 events total (25 `agent.activity`): thinking 3, message 3, tool_use 7
  (4 Bash + 3 Read), command 4 (exit 0 / 0 / 1 baseline tests failing / 0 all 7 pass),
  tool_result 4 (3 Read + 1 Edit), approval 2, file_edit 1 (`slugify.py`), status 1
- files changed: `slugify.py` (modified); `workspace.patch` = hash manifest
  (temp copy is not a git repo)
- usage: input 24774, output 1401, cache_read 112000; total_cost_usd reported by SDK
- artifacts: 8 full-output files under `claude-smoke/runs/<runId>/artifacts/`
  (`call_<toolUseId>.txt` for every command + tool_result)
- `workspace.outside_changed`: none
- Approvals: only 2 of the 4 Bash calls reached `canUseTool` (the read-only `ls`
  calls were auto-allowed by CLI permission rules); both recorded as
  `agent.activity{kind:'approval'}` and auto-allowed (`decision:'allow'`).

Artifacts:
- `claude-smoke-result.json` — CLI `--json` output (runId, logPath, metaPath, summary)
- `claude-smoke-stderr.txt` — CLI stderr (empty)
- `claude-smoke/runs/run_20261230022112_cf69fa2f/` — `events.jsonl`, `meta.json`,
  `workspace.patch`, `artifacts/`
