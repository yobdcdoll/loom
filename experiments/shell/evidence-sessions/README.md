# S6 real 2-turn session smoke (API + real Claude Code SDK)

Date: 2026-12-30. One smoke run, not looped (2 real Claude calls total; kept in
the 3–5 call budget together with the UI walkthrough).

Command:

```bash
node experiments/shell/evidence-sessions/smoke.mjs
```

The script starts the real local Web server (`src/web/server.js`) on an
ephemeral port with `--data-dir experiments/shell/evidence-sessions/data`,
copies `fixtures/py-slugify` to a throwaway temp directory (fixtures untouched),
loads `ANTHROPIC_MODEL` from the repo `.env` (only key names printed), then:

1. `POST /api/projects {dir, name}` → project `prj_1798599750592_94362d58`
2. `POST /api/projects/:id/sessions {goal, permission:'default'}` → session
   `ses_20261230030230_4e1d3225`, turn 1 `run_20261230030230_a616fde3`
3. wait terminal, then `POST /api/sessions/:id/turns {goal}` → turn 2
   `run_20261230030241_cee4b8fc`
4. wait terminal, write `smoke-result.json`

Environment: Claude Code 2.1.357 via `@anthropic-ai/claude-agent-sdk@0.3.358`,
permission `default`, model `opencode-go/deepseek-v4.1-flash[1m]` (from `.env`).

## Result

- **Turn 1** (`run_20261230030230_a616fde3`): `succeeded`, **11.0 s**
  (`durationMs` 11029), 22 events (16 activities: tool_use 5, tool_result 5,
  thinking 1, file_edit 1 (`slugify.py`), approval 1, command 1 (`python -m
  unittest …`, exit 0), message 1, status 1). BATON generated Claude session id
  `0d609ccb-9192-42c3-b415-c16bd98c2237` (passed as SDK `sessionId`), written to
  `sessions.json` → `claudeSessionId` only after the turn succeeded.
  Final reply: "已按要求实现 slugify 函数…使 tests/ 中的 7 个测试全部通过。"
- **Turn 2** (`run_20261230030241_cee4b8fc`, goal "刚才你改了什么文件？用一句话回答（只回答文件名）。"):
  `succeeded`, **5.8 s** (`durationMs` 5805), 8 events (2 activities: message 1,
  status 1). `run.queued` carries `parentRunId: run_20261230030230_a616fde3`,
  `turnIndex: 2`, `sessionId`,
  `resumeOf: { sessionId: "0d609ccb-9192-42c3-b415-c16bd98c2237", parentRunId: "run_20261230030230_a616fde3" }`.
  `meta.json` records `sessionId`, `turnIndex: 2`, `parentRunId`,
  `claudeSessionId: 0d609ccb-…`, `agent.sessionId: 0d609ccb-…`.
  Final reply: **"slugify.py"** — it names the file edited in turn 1 with no
  tools/commands in turn 2, i.e. context was carried by the Claude Code session
  resume. SDK usage also shows `cache_read_input_tokens: 22784` on turn 2.
- **Resume verified**: yes (`resumeOf` passed to SDK `resume`, not `--continue`;
  same Claude session id; turn-2 answer depends on turn-1 edits).
- Library keeps turns separately: `data/runs/<runId>/events.jsonl` +
  `meta.json` per turn, `data/sessions.json` lists `runs: [run1, run2]`,
  `turnCount: 2`, `lastStatus: "succeeded"`.

## Files

- `smoke.mjs` — the reproducible smoke script (everything above).
- `smoke-result.json` — full record (project, session, both turn summaries,
  event/kind counts, `resumeOf`, final texts, `resumeVerifiedByText: true`).
- `data/sessions.json`, `data/projects.json`.
- `data/runs/run_20261230030230_a616fde3/` — turn 1 log, meta, patch manifest
  (`workspace.patch`), artifacts.
- `data/runs/run_20261230030241_cee4b8fc/` — turn 2 log, meta, patch manifest.
