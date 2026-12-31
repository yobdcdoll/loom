# ADR: LOOM 一期 = 最薄壳（一会话一外部 agent）

- 状态：提案 v4（v3 收窄为仅 Claude Code；**v4 按 Orca/T3 调研改用 `@anthropic-ai/claude-agent-sdk` 的 `query()` 驱动本机已登录 claude CLI，配自建 Windows spawn 层**，替代手写 spawn claude.exe + 解析 stream-json 的主路径；已实现的手写 adapter 作为回退保留）
- **实现状态注记（2026-12-31）**：第二个运行时 agent **Codex** 已接入（`src/agents/codex.js`，`codex-cli 0.179.0` 实测）：`codex exec --json --skip-git-repo-check -s <sandbox> [-m <model>] <prompt>` / `... resume <thread_id> <prompt>`（选项在 `resume` 之前）；入口 `resolveCodexEntry()` 沿 `@openai/codex` package.json `bin` 解析 `bin/codex.js`（绝不 spawn `.cmd`），`spawnCodex()` stdin=`ignore`；权限档 `default`→`-s workspace-write`、`read-only`→`-s read-only`（两者 `isSandbox:true`，沙箱由 Codex CLI 提供）、`full-access`→`--dangerously-bypass-approvals-and-sandbox`；JSONL 事件归一为同一 LOOM v1 词表（`thread.started`→`agent.session`，`reasoning`→`thinking`，`agent_message`→`message`+finalText，`command_execution`→`tool_use`+`command`，`tool_call`→`tool_use`+`tool_result`，`file_change`→`file_edit`，`turn.completed`→`status`+usage，`turn.failed`/`error`→AGENT_ERROR，未知项→`raw`）；`sessions.claudeSessionId` 对 Codex 存 `thread_id`；`capabilities.supportsFollowup:false`（运行中输入禁用 + 后端 409 `FOLLOWUP_UNSUPPORTED`）、`supportsSubagents:false`（Codex 不上报子代理）、`agentAssignedSessionId:true`；`/api/agents` 返回 `[claude-code, codex]`，含各自 `models`（Codex 只有默认项）/`permissionProfiles`/`capabilities`。DSH 仍未接入。详见 `docs/architecture/boss-trial.md` §14 与 `experiments/shell/codex/`。
- 日期：2026-12-30
- 决策人：老板 / lead；作者：builder
- 背景：老板拍板——「一期是一个会话 = 一个你选的外部 agent（Claude Code / Codex / DSH 之一），壳只负责包装、展示、留档」「全部交给 agent 自测、壳只展示」；随后老板补充：「先只实现 claudecode，其他的可以后面再扩展」。
- v4 SDK 采用结论（实测）：`npm install @anthropic-ai/claude-agent-sdk` 17s、node_modules 约 378MB（含 optional 平台包 win32-x64 自带 claude.exe 约 328MB；可用本机已装 claude.exe 经 `pathToClaudeCodeExecutable`/`spawnClaudeCodeProcess` 指定）；SDK 0.3.358 的 `query()` 本机 smoke 成功（`reply OK`，2637ms，返回 session_id/result）。SDK 提供 `spawnClaudeCodeProcess` 钩子（我们自己做 Windows spawn 解析）、`canUseTool`、`sessionId`/`resume`、`permissionMode`、`includePartialMessages`、`interrupt()`。
- 评审修订记录（v2）：① Windows 下 `.cmd` 垫片不得直接 spawn，必须解析真实可执行文件；② Claude headless 加 `--permission-prompts none`，权限档改名如实、写明非 OS 沙箱；③ 每项目互斥（同目录同一时刻只允许一个 run）；④ 事件输出做大小上限与截断标注；⑤ DSH 默认档不得直接用未核实预设（DSH 最后接）；⑥ 旧 run 无 projectId 的归属规则 + 保留事后父树审计作为留档事实（非拦截门）。
- v3 收窄：一期只交付 Claude Code 闭环（项目/工作区列表 → 新建任务 → 启动真实 claude.exe headless → 实时展示+留档 → 结束每文件 diff + agent 自测输出 → 停止 → 历史 → 导出 patch + 新 start-loom 入口）。保留 adapter 注册表与 agent 选择器结构（一期 UI 只显示 Claude Code 可用/一个选项）；Codex/DSH adapter 与沙箱/`--json` spike 移出本轮，二期再扩展。省下时间用于真实走查与修 bug。

## 决定

LOOM 是本地壳：**项目/工作区列表 → 项目内任务会话 → 新建任务（一句话目标 + 选 agent）→ 启动所选 agent CLI 子进程（cwd=项目目录）→ 实时展示并留档过程 → 结束展示每文件 diff 与 agent 自己的命令/测试输出 → 停止按钮 → 历史回看 → 导出 patch**。

**明确不做**：LOOM 独立验证命令/验证面板/verify-detect、目录边界拦截门、步数/时间/停滞预算、自动重试、2 步计划卡；**本期不做 Codex / DSH adapter**（保留接口与选择器结构，二期扩展）。

## 0. 接法（v4）：SDK `query()` + 自建 Windows spawn 层

- 主路径：LOOM 启动 Claude 会话走 `@anthropic-ai/claude-agent-sdk` 的 `query({ prompt: AsyncIterable<SDKUserMessage>, options })`；prompt 用流式队列（`AsyncIterable`）构造 user message 入队，SDK 内部以 `-p --input-format stream-json --output-format stream-json` 驱动 CLI；LOOM 只做事件翻译与归档。
- Windows spawn 层（LOOM 自己做，`src/agents/win-spawn.js`）：SDK 不做 PATH/PATHEXT 查找、不能直接起 `.cmd`。从 PATH/常见安装位置把 `claude.cmd` 解析到真实 `claude.exe`（本机：`%APPDATA%\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe`）或 `node + cli.js`；通过 `spawnClaudeCodeProcess(options)` 钩子传入我们的 spawn（`shell:false`、`windowsHide:true`、`cwd`、`env`），记录 PID 与进程树用于退出证明与 `taskkill /T /F`；**不得 `shell:true` 跑聊天协议**。
- 权限：映射 SDK `permissionMode`——默认档 `acceptEdits` + `canUseTool` 回调（自动放行并记录审批/提问项，不弹窗）；高级档 `bypassPermissions` + `allowDangerouslySkipPermissions:true`。不依赖 `--permission-prompts`。文案如实：均非 OS 沙箱。
- 会话：LOOM 生成稳定 UUID `sessionId`（首开 `options.sessionId`；续聊 `options.resume`），`meta.json` 记 `agent:{sessionId, nativeThreadId?, providerHandle?}`；不依赖 `--continue`。
- 事件：消费 SDK 解析后的完整消息（system/assistant/user/result）+ `stream_event` 增量（`message_start` + `text_delta`/`thinking_delta`/`input_json_delta` 累加），再用最终 assistant/user 帧按 `message.id`+块序对账；归一为 LOOM 条目（见 §3）：user/assistant 消息、reasoning、tool-call（tool_result 按 `tool_use_id` 挂回）、command_execution / file_change、审批/提问单列；输出头 8KiB+尾 2KiB+sha256 有界存事件，全量另存 `artifacts/`。保留 LOOM 事件信封 v1。
- 取消：先 `query.interrupt()`，再关子进程并杀进程树（Windows `taskkill /T /F`）。后台：agent 子进程在本地服务进程内托管，浏览器关闭不中断。同项目互斥保留（409）。
- 回退：若 SDK 安装/运行不可用，回退到已实现并测试过的手写路径（`src/agents/claude-code.js` 直启 `claude.exe` + 自解析 stream-json，S1/S2 已落地、139/54 测试与真实 smoke 通过）。本次实测 SDK 可用，走 SDK 主路径。

## 1. Agent Adapter 接口（`src/agents/<id>.js`，每个 CLI 一个实现）

| 方法 | 职责 |
|---|---|
| `id` / `displayName` | `claude-code`、`codex`、`dsh` |
| `detect()` | 解析**真实可执行入口**并 `--version`：Claude 用真实 `claude.exe`（或 node 包入口的 .js，用 `process.execPath` 运行），Codex 用 `node <codex.js>`（或真实 exe），DSH 用其真实入口（node + .js/exe，待核实）；**不得直接 spawn `.cmd`/`.bat` 垫片**（Node 24 `spawn(shell:false)` 对 `.cmd` 报 EINVAL；经 `where` 找到 `.cmd` 时必须沿 package.json `bin` 解析到真实脚本/exe）。不可用时返回原因 |
| `permissionProfiles` | 按 agent 如实命名与描述（§5）：默认档 `default` + 高级档 `full-access`；每档带 `label`、`description`、`isSandbox` 字段，UI 直接显示该描述，不得把非沙箱档叫「只改工作区」 |
| `buildLaunch({goal, cwd, permission, model?})` | 返回 `{command, args, env?, stdin?}`，`command` 必须是绝对路径的真实 exe 或 `process.execPath`（node）；**直接 `spawn(..., {shell:false})`，不经 shell、不拼命令字符串**；目标用参数或 stdin 传入 |
| `createParser()` | 按行/块吃 stdout（stderr 另路），产出归一化事件（§3），并抽取 `sessionId`、`model`、usage、is_error、finalText；非 JSON 行不丢（转 `raw`/message） |
| `classifyExit({code, signal, cancelled, parsed})` | 终态：`cancelled`（用户停止）> `completed`（exit 0 且非 is_error）> `failed`（非零/错误），带 `reason` 与 `exitCode` |
| `resumeArgs({sessionId, prompt?})` | 「继续此会话」用：Claude `--resume <id>`；Codex `codex exec resume <id>`；DSH `--session-id <id>` |
| `capabilities` | `streamJson`、`resume`、`usage`、`approvals`（headless 均不交互） |

## 2. 进程生命周期

1. **启动**：`spawn(command, args, {cwd: project.dir, env: {...process.env, ...adapterEnv}, windowsHide:true, shell:false, stdio:['pipe','pipe','pipe']})`；`command`/`args` 来自 adapter `buildLaunch` 的真实入口（§1，绝不经 `.cmd` 垫片或 shell）。LOOM 不设总时限/步数预算；唯一中断来源是用户点「停止」。
   **每项目互斥**：按规范化项目目录加锁（服务端内存表 `activeProjects: Map<normalizedDir, runId>`）；同一目录已有非终态 run 时，新的 `POST /api/runs` 返回 `409 {code:"PROJECT_BUSY", activeRunId}`，不排队；不同目录可并行。进程退出/终态/取消即释放；服务重启后无终态 run 视为 incomplete 不占锁。
   `run.queued` 落盘（goal、agent、permission、workspace{dir, baselineHead}）→ `run.started` → `agent.launched{agentId, version, permission, cwd}`。
2. **流式解析**：stdout 增量按行喂 `adapter.createParser()` → 每个归一化事件立刻追加 `events.jsonl`（seq 单调、v=1）并经 SSE 推给 UI；stderr 进 `agent.activity{kind:"raw", stream:"stderr"}`（有界截断）。不等待整步结束。
3. **会话 id 存档**：解析到即发 `agent.session{sessionId, model?}` 并写入 `meta.json.agent.sessionId`，供 resume/审计。
4. **取消**：`POST /api/runs/:id/cancel` → 杀**进程树**（Windows：`taskkill /T /F /PID`；POSIX：进程组 `kill(-pgid)`）+ 标 `cancelledByUser` → 终态 `run.cancelled{reason}`。已产生的事件、agent 已改文件均保留；取消后仍计算 `workspace.changed`。
5. **退出**：等子进程 close → `classifyExit` → 追加 `workspace.changed{files, patchSha256, headBefore, headAfter}`（run 前快照 vs 退后快照；写 `workspace.patch`）→ 终态 `run.finished{finalText, exitCode}` 或 `run.failed{error:{code, message, exitCode}}`。**不跑 LOOM 验证门**。
   **事后审计（留档事实，非拦截门）**：退出后由 LOOM（非 agent）做一次父目录/项目外变化审计（父树有界快照 + `.git` 指纹，沿用 `workspace.js` 的审计逻辑，仅 run 前/后各一次，不逐命令拦截）：发现项目目录之外有变化或 `.git` 被改动（如 agent 自动 commit）时，追加 `workspace.outside_changed{paths[], gitChanged, detail}` 作为**事实留档**并在结果页如实展示；**不阻断、不改变 run 终态、不判失败**（壳只包装/展示/留档）。
6. **事件输出上限**：单条事件 payload 做大小上限——command/tool_result/raw 的输出保留头 8 KiB + 尾 2 KiB（按 UTF-8 字节，超限截断并写 `truncated:{omittedBytes}`），`summary`/`finalText` 上限 16 KiB，stderr 单行上限 2 KiB；解析器与持久化层双层兜底，避免超大输出撑爆日志/页面。
7. **后台/崩溃**：进程挂在本地 Node 服务上，浏览器关闭/最小化不中断；终态通过 SSE/通知告知。服务崩溃则日志停在无终态（回放 `incomplete`）；已知 sessionId 留档，可后续 resume。
8. **恢复**（接口就绪，UI 按钮 P2）：「继续此会话」= 新 run（`parentRunId` + `resumeOf:{sessionId}`），adapter 用 `resumeArgs` 启动；原 run 日志只读不改。

## 3. 统一事件词表（v=1，沿用 `{v, seq, ts, runId, type, payload}` 信封与追加式 JSONL）

| 事件 | 时机 | payload（冻结字段） |
|---|---|---|
| `run.queued` | 启动前 | `task:{goal, agent:{id}, permission}`、`workspace:{dir, baselineHead}`、`projectId?`、`parentRunId?`、`origin`、`resumeOf?{sessionId}` |
| `run.started` | 进程已 spawn | `{}` |
| `agent.launched` | spawn 后 | `{agent:{id, version}, cwd, permission}` |
| `agent.session` | 解析到会话 id | `{sessionId, model?}` |
| `agent.activity` | 过程 | `{kind, summary, detail?}`；kind ∈ `message`（assistant 文本）、`thinking`、`tool_use{name,inputSummary}`、`tool_result{name?, ok, outputSummary}`、`command{command, exitCode, output}`（**agent 自己跑的命令/测试输出**）、`file_edit{path?, summary}`、`status`、`raw{stream, text}`；大输出按 §2.6 截断并带 `truncated{omittedBytes}` |
| `workspace.changed` | 终态前（runner 追加，非 agent） | `{files:[{path, change, sha256Before, sha256After}], patchSha256, headBefore, headAfter}` |
| `workspace.outside_changed` | 终态前（事后审计事实，可选出现） | `{paths:[...], gitChanged:boolean, detail?}`；**仅留档/展示，不改变终态、不判失败** |
| `run.finished` | 终态 | `{finalText, exitCode}`（succeeded） |
| `run.failed` | 终态 | `{error:{code, message, exitCode?, reason?}}`（code ∈ `AGENT_ERROR`/`SPAWN_FAILED`/`ADAPTER_ERROR`） |
| `run.cancelled` | 终态 | `{reason}` |

- 兼容规则沿用：新增可选字段允许、未知被动事件忽略、终态唯一不可逆、按 seq 排序、末尾半行容忍 `truncatedTail`、无终态 `incomplete`。
- 旧 v0 事件词（`step.*`/`llm.responded`/`tool.called`/`verify.completed`/`handoff`/`budget.exceeded`）退役；旧 run 日志保留在盘上，历史里标「旧原型」只读展示，不迁移。

## 4. 会话存储与 runs 兼容

- 目录不变：`<dataDir>/runs/<runId>/`：`events.jsonl`、`actions.jsonl`、`meta.json`、`workspace.patch`、`workspace.diff`、`baseline-snapshot.json`（可选）。
- `meta.json`：`{runId, goal, agent:{id, version, permission, sessionId, model}, projectId, workspace:{dir, baselineHead}, startedAt, endedAt, durationMs, exitCode, status, usage?}`。
- 项目注册：`<dataDir>/projects.json`（`src/projects.js`，来自 loom-b-pure WIP：id/name/dir/defaultAgent/createdAt/updatedAt；默认 agent 记住上次选择）。
- **旧 run（无 projectId）归属规则**：不改写旧日志；读取时按 `run.queued.workspace.dir` 规范化后与 projects 的 dir 精确匹配——匹配上则归入该项目（只读展示），匹配不上归入「未归属 / 旧原型」分组（历史页底部/侧栏独立入口）；旧 run 不可 resume，不参与项目互斥锁。
- 路由：`GET/POST /api/projects`；`POST /api/runs {projectId|dir, goal, agent, permission?}`；`GET /api/runs?projectId=`、`GET /api/runs/:id`、`/events`(SSE)、`/cancel`、`/actions`、`/patch`；`GET /api/agents`（可用 agent 列表/版本/默认 permission）。
- API 变更属可逆默认；旧 `/api/runs` 响应保持最小兼容（summary 仍含 status/steps?→改为 activityCount）。

## 5. 权限档（headless 不能弹审批；命名与描述必须如实）

档位统一叫 `default`（默认）与 `full-access`（高级、显式开启、逐任务）；每档由 adapter 给出 `label`/`description`/`isSandbox`，UI 原样展示，**不得把非沙箱档叫作「只改工作区」**。

| Agent | 默认档 `default`（如实描述） | 高级档 `full-access` | 沙箱性质 |
|---|---|---|---|
| Claude Code | SDK `query()` + `permissionMode:'acceptEdits'` + `canUseTool` 回调（自动放行并记录审批/提问项，不弹窗）；SDK 经流式 stdin 驱动 CLI | `permissionMode:'bypassPermissions'` + `allowDangerouslySkipPermissions:true` | **非 OS 沙箱**；描述写「可编辑并执行命令，不弹审批；不限制命令触达范围」 |
| Codex（**已于 2026-12-31 接入**，见顶部实现状态注记） | `exec --json --skip-git-repo-check -s workspace-write`（stdin ignore）；`codex exec` 不进流式追加 | `--dangerously-bypass-approvals-and-sandbox`（不混用 `-s` / `--approve-for-me`） | Codex CLI 自带沙箱（`isSandbox:true`）；默认/只读由 Codex 沙箱约束，非 LOOM 实现 |
| DSH（**二期**，本轮不实现） | 评审实测其预设偏 danger-full-access 一类；二期核实前不得进默认档 | 待核实 | 待核实 |

- 所有档位不弹交互审批（headless）；用户「停止」随时可杀进程树。
- 一期只实现 Claude Code 的两个权限档；`src/agents/index.js` 保留注册表结构，后续加 Codex/DSH 文件即可；UI agent 选择器一期只有 Claude Code 一个可用项（其余可隐藏或标「即将支持」）。**2026-12-31 更新**：Codex 已按同一注册表接入为第二个可见 agent（三档：`default` / `read-only` / `full-access`，各自 label/description/isSandbox 如实展示）；DSH 仍未接入。

## 6. 旧模块退役 / 保留

- **退役**：`providers/anthropic.js`、`llm.js`、`agent-loop.js`、roles/handoff、`verifier.js`、`verify-detect.js`（b-pure WIP，不再需要）、限额/预算/停滞（`limits.js` 删除）、`tools/run_command|file-tools`、workspace guard/deny 的**拦截**语义（逐命令静态检查/命令 deny/阻断流程退役）。
- **保留**：`events.js`（信封/追加/半行容忍/seq 校验）、`projects.js`（补测试）、workspace 快照/diff/patch 导出、**事后审计**（父树快照 + `.git` 指纹，只在 run 前/后各做一次，产出 `workspace.outside_changed` 留档事实，不做拦截、不判失败）、actions 日志、UI 组件（时间线/结果区/diff 展示/历史/导出/取消/布局修复与多视口自检）、`start-loom` 启动器与 `.env` 机制、Tauri 2 薄壳测量。
- 分支：沿用 `yobdcdoll/loom-spike-d1d3`（含 WIP 3ae09c2 的 UI 修复与 diff 展示）；b-pure 分支只取 `src/projects.js`，其余不并入。

## 7. 待 spike 验证 / 留下一步

1. **二期**：Codex adapter（`exec -s workspace-write` Windows 沙箱实测、`--json` 事件映射、`exec resume`）——**已于 2026-12-31 实现**（见顶部注记与 `boss-trial.md` §14；运行中输入不支持、子代理不上报按限制如实写）；DSH adapter（`--json` 事件、权限预设核实，评审提示其预设偏 danger-full-access）仍待做。
2. **Claude 默认档实录**（一期必做）：`--permission-prompts none --permission-mode acceptEdits --allowedTools Read,Edit,Write,Bash` 下是否有命令仍被拒、以及 `claude.exe` 真实入口路径（禁 `.cmd`）——S1 批实录确认。
3. resume 按钮是否进一期 UI（接口先就绪；一期 UI 只有停止/历史/导出 patch）。
4. 结果页「agent 自己的测试输出」取数口径：结果页展示 `command` 事件列表（全部，带截断标注），不猜测试框架。
