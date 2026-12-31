# LOOM Shell-Assessment: Execution Handed to Claude Code / Codex / DSH

Status: assessment (no code change, no modification to existing files). 2026-12-30 · builder
**Status note (2026-12-31)**: **Codex has been integrated** as the second runtime agent (`src/agents/codex.js`, `codex-cli 0.179.0`): `codex exec --json --skip-git-repo-check` first turn / `resume <thread_id>` continued chat, stdin set empty, never spawn `.cmd` (`resolveCodexEntry()` resolves `@openai/codex/bin/codex.js`); permission profiles `default`=`-s workspace-write` (Codex sandbox, `isSandbox:true`), `read-only`=`-s read-only` (`isSandbox:true`), `full-access`=`--dangerously-bypass-approvals-and-sandbox`; events normalized to the same LOOM v1 vocabulary (`thread.started`/`reasoning`/`command_execution`/`agent_message`/`tool_call`/`file_change`/`turn.completed`/`turn.failed`/`error`/unknown items `raw`); `sessions.claudeSessionId` stores Codex `thread_id` and uses `resume`; Codex does not support in-run append (UI disabled + 409 `FOLLOWUP_UNSUPPORTED`), does not report subagents (no subagent nesting display); `/api/agents` now returns Claude Code + Codex, settings page default agent includes Codex. DSH not yet integrated. See `docs/architecture/boss-trial.md` §14, the implementation status note in `docs/architecture/adr-agent-shell.md`, and `experiments/shell/codex/`.
Definition: LOOM is the shell; the agent actually executing can be claude code / codex / dsh; step count and time are decided by the agent and user themselves, not managed by LOOM.

## 1. What to Change (Keep / Replace / Add)

### Keep Reusable (independent of "who is running the agent")
- Data and source of truth: `dataDir/runs/<runId>/` layout (events.jsonl, actions.jsonl, meta.json, workspace.patch/diff, snapshot, baseline.json); event envelope and invariants (v=1, append-only JSONL, monotonic seq, unique terminal state, single-writer exclusive run directory, trailing half-line tolerance, replay = live summary, sorted by seq, negative durations clamped to 0).
- Workspace source of truth: directory snapshot, `workspace.changed{files,patchSha256,headBefore,headAfter}`, patch export; A4/A5 **audit logic** (parent-tree snapshot, git fingerprint, volatile sampling) changed to audit before/after run (and optionally periodically); baseline/testCounts/meta/pricing.
- Independent verification (if choosing option B): `verify-detect.js` (auto-detects package.json test / node --test / pytest / unittest), verification command executor, verification panel (command/exit/output/PASS/re-run), actions log, honest terminal semantics (failures don't claim success).
- UI: timeline, results area, per-file diff display (+/- line counts and expand), verification panel, export patch, history, retry (new run + parentRunId/origin), notification, layout fixes and multi-viewport self-check script; `loom-b-pure`'s `src/projects.js` (project storage, untested) and `src/verify-detect.js`.
- Launcher and desktop: `start-loom.cmd` approach, Tauri 2 thin shell + measurement data, desktop options document; evidence discipline (clean replay, ops/TTFV table).

### Replace / Retire (parts bound to the "self-built agent loop")
- `providers/anthropic.js`, `llm.js` (self-built LLM client and tool-call loop), `agent-loop.js` (single-implementer loop), roles/handoff/verification-failure-feedback-to-LLM retry orchestration (becomes: optionally resume agent session, or just report verification result).
- `run_command`/`read_file`/`write_file`/`list_files` and command-level deny/static path check/per-command tool.result audit: the agent has its own tools, LOOM no longer intercepts per command.
- Budgets: maxSteps/maxMs/maxTokens, budget.exceeded, stagnation timeout (`loom-b-pure`'s `src/limits.js` void) — steps/time belong to the agent and user; LOOM only does "user cancel" and process liveness/exit code.
- Event vocabulary like `step.*`/`llm.responded`/`tool.called`/`handoff`: no longer produced by LOOM, replaced by adapter-normalized agent events.
- scripted provider can stay as a UI test double (fake adapter), no longer a product path.

### Added: Agent Adapter Abstraction
One interface, multiple implementations (claude-code / codex / dsh):
1) `capabilities()`: structured output? session resume? permission/sandbox mode? approval interaction? cost/token reporting?
2) `launch({goal, cwd, permissionProfile, model?, extraDirs?, env?})`: assemble command line/args/(pass goal via stdin or args), **spawn one subprocess** (no longer calling LLM API); no need to maintain messages yourself.
3) `parseStream(stdout/stderr)`: normalize each CLI's streaming output into LOOM events: `agent.session{sessionId}`, `agent.activity{kind: message|tool|file_edit|thinking|status, summary, detail}`, `agent.result{finalMessage, isError}`, unrecognized kept as-is; token/duration optional.
4) `terminal(exit)`: exit code + adapter's isError → succeeded/failed; cancelled → cancelled. LOOM no longer judges "whether the LLM wrapped up".
5) `cancel()`: kill process tree (or agent native interrupt, if supported); already written files are kept.
6) `resume(sessionId, prompt)`: Claude `--resume <id>` / `-c`; Codex `codex exec resume <id>` / `--last`; DSH `--profile headless --session-id <id>`; session id stored in run meta.
7) `permissionProfiles`: map LOOM's "read-only / writable directory / full access" to each vendor's parameters (see §2).
8) Boundary and acceptance: LOOM does directory snapshot diff, git fingerprint, parent-tree audit before and after run (post-hoc audit, not per-command blocking); verification gate (optional) still run by LOOM.
9) Lifecycle: continue in background (subprocess inside local service), completion notification, retry (new session) and "continue this session" (resume).

## 2. Current State of the Three CLIs (local help measurement)
| | Claude Code 2.1.357 | Codex CLI 0.179.0 | DSH 0.2.2-rc.5 (`D:\tools\dsh\resources\runtime\cli\bin\dsh.cmd`, not in PATH) |
|---|---|---|---|
| Non-interactive | `claude -p "<prompt>"` (`--print`) | `codex exec "<prompt>"` (can stdin) | `dsh --profile headless "<task>"` (`-` reads stdin) |
| Structured output | `--output-format {text,json,stream-json}`, `--include-partial-messages`, `--input-format stream-json` | `--json` (stdout JSONL events), `-o/--output-last-message <file>`, `--output-schema` | `--json` (newline-delimited run events; fields undocumented, need spike capture) |
| Working directory | cwd + `--add-dir` | `-C/--cd <dir>` | cwd + `--add-dir <path>` |
| Permissions/sandbox | `--permission-mode {acceptEdits,auto,bypassPermissions,manual,dontAsk,plan}`, `--allowedTools`, `--permission-prompts host|none`, `--dangerously-skip-permissions` | `-s/--sandbox {read-only,workspace-write,danger-full-access}`, `--dangerously-bypass-approvals-and-sandbox` | `--permission-mode <preset>` (e.g. workspace-write), `--approval-policy {ask,never}` |
| Session resume | `--resume <session-id>`, `-c/--continue`, `--session-id <uuid>` | `codex exec resume <SESSION_ID> [PROMPT]`, `--last` | `--session-id <id>` (reuse persisted session) |
| Steps/time | No max-turns parameter (agent decides) | No | No |
| Notes | Most mature event schema; supports append-system-prompt, settings, MCP, hooks | Has real sandbox policy and non-interactive review; JSONL events documented | profile launcher (tui/web/headless); help does not list event schema; credentials/profile in `~/.dsh` |

Commonalities: all three can start headless, take a goal, specify working directory, have permission/sandbox switches, structured output, and resume by session id. Differences: event schema, permission model naming, and authentication method vary — this is exactly what the adapter needs to smooth over.

## 3. Options and Costs

- **A. Thinnest shell**: only start + log/timeline display + post-completion diff display/export + history. No independent verification, no boundary audit (or only terminal diff).
  - Cost/benefit: fastest, Claude adapter clickable in about 2–3 days (adapter 0.5–1d, replace runner spawn 0.5d, UI adaptation 0.5–1d, tests); but "verification passed" relies entirely on agent self-report/user self-check, and C1's "diff + auto verification" selling point reduces to diff only.
- **B. Shell + unified events/verification gate/directory boundary (consistent cross-agent experience)**: A + normalized event vocabulary (same timeline/status semantics across agents) + LOOM independently runs verification command (auto-detected or agent declared, verification panel/re-run/failures don't lie) + post-completion directory boundary and git fingerprint audit (out-of-bounds/auto-commit recorded as failure or warning) + project/session list.
  - Cost/benefit: Claude first integration about 4–6 days; each additional agent +1–2 days (event mapping, permission profile, recorded JSONL tests); verifier/audit/UI mostly reuse existing spike assets; consistent cross-agent experience, retains C1 trust baseline.
- **C. Others**:
  - C1 PTY terminal embedding (xterm.js+pty directly running agent TUI): 100% native experience but loses structured timeline/diff/verification/export, zero cross-agent consistency, heavy for both Tauri/Web — not recommended.
  - C2 Using SDK instead of CLI (e.g. Claude Agent SDK, codex app-server): finer events/interruption/approvals, but bound to agent SDK version per agent, high lock-in risk; can be an implementation alternative for the Claude adapter in B (if CLI stream-json is insufficient).

**Recommendation**: choose **B**, integrate **Claude Code** first (most mature structured stream-json, complete session resume/permission modes, already on this machine); then Codex (has real sandbox and JSONL, suitable for validating "cross-agent consistency"), DSH last (spike to capture `--json` events first). If the boss only wants to see what the "shell" looks like first, build B's Claude minimal loop first (project list + new task + timeline + diff + export + independent verification) about 3–4 days to try, then add Codex.

## 4. What Happens to Existing Spike Assets, boss-trial
- **Void (no longer product evidence)**: self-built LLM loop and its token/step data; roles/handoff/dual-role narrative; per-command A4/A5 blocking and adversarial test conclusions (new form can only post-hoc audit + rely on agent's own sandbox); budget/maxSteps/stagnation (including WIP `limits.js`); hero-flow/dogfooding's "real LLM" demo is historical record only, does not represent the new shell.
- **Keep**: event log/replay/invariants and single-writer/half-line/clock correction; workspace snapshot/diff/patch/audit logic; verify-detect/verification execution and panel; UI layout fixes, diff display, retry/notification, project storage (WIP `projects.js`/`verify-detect.js` untested, usable); Tauri measurement; launcher and `.env` mechanism.
- **boss-trial**: paused (WIP commit 3ae09c2, not pushed). Recommend **not continuing to deliver the "self-built LLM version" to the boss for trial** — it demonstrates the soon-to-retire implementation, which would skew the boss's expectations for the "shell"; `start-loom.cmd`/`.env`/Tauri shell assets retained. Wait until B's Claude adaptation minimal loop is out, then use the same launcher to let the boss try the real shell (project list + Claude Code running tasks + timeline/diff/verification). If the boss insists on trying the current prototype first, it must be clearly marked "self-built prototype, not final form".

## 5. Points Needing Decision
1) Verification gate: should LOOM still independently run the verification command (recommended yes, option B) or hand it entirely to the agent (option A)?
2) Permission defaults: under headless the agent cannot pop approvals — default to "writable workspace + no questions" or per-agent sandbox (Codex workspace-write / Claude acceptEdits / DSH workspace-write+never)? "Full access" only as an explicit advanced switch.
3) Whether to keep "auto-retry on failure": the new form recommends only providing a "continue this session (resume + error feedback)" button, no automatic loop.
