# Claude Code stream-json captures (S1 spike evidence)

Captured 2026-12-30 on Windows 11 (Git Bash), Node v24.22.3, Claude Code `2.1.357`.
All runs used throwaway copies of `fixtures/py-slugify` under
`%TEMP%\baton-shell-spike\` (fixtures themselves were not modified).
Model in captures: `opencode-go/deepseek-v4.1-flash[1m]` (inherited from the
capturing Claude Code session's environment; stderr also carries
`[claude-code:unrecognized_model] ... generate_session_title`). Normal BATON
launches inherit the user's own Claude settings instead.

## Captures

| File | Command (abridged) | Exit | Elapsed | Stdout | Notes |
|---|---|---|---|---|---|
| `claude-basic.jsonl` (+ `.stderr.txt`) | `claude -p "Read README.md and reply with the first line only." --output-format stream-json --verbose` | 0 | 8102 ms | 21 lines / 20501 B | Session `3904421a-e413-4a6b-9682-2d613e749dbc`; Read tool_use + tool_result; final `# Task: implement \`slugify(text)\`` |
| `claude-tools.jsonl` (+ `.stderr.txt`) | `claude -p "Run the test suite, fix slugify.py so all tests pass, run the tests again, and summarize." --output-format stream-json --verbose --permission-mode acceptEdits --allowedTools Read,Edit,Write,Bash` | 0 | 21257 ms | 54 lines / 53329 B | Session `f0048b61-5928-4b7b-a3db-d1ff92692d20`; 4 Bash (exit 0/0/1/0), 3 Read, 1 Edit, `permission_denials: []`; slugify.py fixed, 7/7 tests pass |
| `claude-default-profile.jsonl` (+ `.stderr.txt`) | same tools task with ADR v2 default profile: `--permission-prompts none --permission-mode acceptEdits --allowedTools Read,Edit,Write,Bash` | 0 | 18809 ms | 52 lines / 47775 B | Session `664c36e2-037d-4590-b8c9-6c897a1c2f07`; 3 Bash, 3 Read, 1 Edit, `permission_denials: []`; `init.permissionMode: acceptEdits` |
| `claude-full-access.jsonl` (+ `.stderr.txt`) | `claude -p "Reply with exactly: ok" --output-format stream-json --verbose --permission-mode bypassPermissions --dangerously-skip-permissions` | 0 | 2308 ms | 7 lines / 14180 B | `init.permissionMode: bypassPermissions`; result `ok` |
| `claude-resume.jsonl` (+ `.stderr.txt`) | `claude -p "Reply with exactly: resumed-ok" --resume f0048b61-5928-4b7b-a3db-d1ff92692d20 --output-format stream-json --verbose` | 0 | 3694 ms | 7 lines / 14168 B | Same session id returned; result `resumed-ok` |
| `claude-adapter-spawn.jsonl` (+ `.stderr.txt`) | end-to-end via adapter: `spawn(buildLaunch(...).command, .args, {shell:false})` | 0 | 3481 ms | 11 lines / 15367 B | Real `claude.exe` resolved by `detect()`, spawned without shell; parser `classifyExit` -> `completed`; result `adapter-ok` |

## Parser event counts (normalized ADR §3 vocabulary)

| File | agent.session | thinking | message | tool_use | tool_result | command | file_edit | status | raw |
|---|---|---|---|---|---|---|---|---|---|
| claude-basic | 1 | 1 | 1 | 1 | 1 | 0 | 0 | 1 | 0 |
| claude-tools | 1 | 3 | 2 | 3 | 4 | 4 | 1 | 1 | 0 |
| claude-default-profile | 1 | 4 | 1 | 3 | 4 | 3 | 1 | 1 | 0 |
| claude-full-access | 1 | 0 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |
| claude-resume | 1 | 0 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |
| claude-adapter-spawn | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |

All stdout lines parsed as JSON (raw = 0). Passive `system` subtypes
(`hook_started`, `hook_response`, `session_state_changed`, `thinking_tokens`)
are ignored; `system/init` supplies `session_id`, `model`, `claude_code_version`,
`permissionMode`.

## Permission profile findings (ADR §5 / v2)

- Default profile (`--permission-prompts none --permission-mode acceptEdits --allowedTools Read,Edit,Write,Bash`):
  headless run executed Bash commands and Edit without any prompt;
  `permission_denials: []`, exit 0, tests went 5 failed -> 7 passed. The
  `--permission-prompts none` flag is accepted by 2.1.357.
- `--allowedTools Read,Edit,Write,Bash` is NOT an OS sandbox: Bash can run
  arbitrary commands (and reach outside the project). Description says so.
- Full-access profile (`--permission-mode bypassPermissions --dangerously-skip-permissions`):
  accepted together, exit 0.
- `--resume <session-id>` with `-p <prompt>` works and keeps the session id.
- Real entry on this machine: `C:\Users\rose\AppData\Roaming\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe`
  (`package.json` `bin.claude = "bin/claude.exe"`). The PATH `claude` / `claude.cmd`
  shims cannot be spawned with `shell:false` on Node 24 (`ENOENT` / `EINVAL`),
  so `resolveExecutable()` resolves the real exe (or a package `.js` bin via
  `process.execPath`) and never returns `.cmd`.

## Gotchas

- Bash tool_result text prefixes the exit code as `Exit code N\n...`; a piped
  command (`... | tail`) reports exit 0 even when python tests failed
  (`claude-default-profile.jsonl` has a Traceback under exit 0). `command`
  events carry `exitCode`, `ok`, and output; UI must not infer pass/fail from
  output alone (and per ADR, BATON does not verify independently).
- Tool results arrive batched and out of order relative to tool_use; the parser
  correlates them by `tool_use_id`.
- `system/hook_*` events carry `session_id` before `system/init`; the parser
  intentionally ignores passive system events for session detection so the
  first `agent.session` carries `{sessionId, model}`.
- stderr is a single warning line in all captures; runner should still route
  stderr lines to `agent.activity{kind:"raw", stream:"stderr"}` capped at 2 KiB.
