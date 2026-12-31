# LOOM 改「壳」评估：执行交给 Claude Code / Codex / DSH

状态：评估（不改代码、不动既有文件）。2026-12-30 · builder
**状态注记（2026-12-31）**：**Codex 已接入**为第二个运行时 agent（`src/agents/codex.js`，`codex-cli 0.179.0`）：`codex exec --json --skip-git-repo-check` 首轮 / `resume <thread_id>` 续聊，stdin 置空，绝不 spawn `.cmd`（`resolveCodexEntry()` 解析 `@openai/codex/bin/codex.js`）；权限档 `default`=`-s workspace-write`（Codex 沙箱，`isSandbox:true`）、`read-only`=`-s read-only`（`isSandbox:true`）、`full-access`=`--dangerously-bypass-approvals-and-sandbox`；事件归一为同一 LOOM v1 词表（`thread.started`/`reasoning`/`command_execution`/`agent_message`/`tool_call`/`file_change`/`turn.completed`/`turn.failed`/`error`/未知项 `raw`）；`sessions.claudeSessionId` 存 Codex `thread_id` 并走 `resume`；Codex 不支持运行中追加（UI 禁用 + 409 `FOLLOWUP_UNSUPPORTED`）、不上报子代理（不显示子代理嵌套）；`/api/agents` 现返回 Claude Code + Codex，设置页默认 agent 含 Codex。DSH 尚未接入。详见 `docs/architecture/boss-trial.md` §14、`docs/architecture/adr-agent-shell.md` 实现状态注记、`experiments/shell/codex/`。
口径：LOOM 是壳；真正执行的 agent 可以是 claude code / codex / dsh；步数、时间由 agent 和用户自己决定，不由 LOOM 管。

## 1. 要改哪些（保留 / 替换 / 新增）

### 保留可复用（与「谁在跑 agent」无关）
- 数据与事实源：`dataDir/runs/<runId>/` 布局（events.jsonl、actions.jsonl、meta.json、workspace.patch/diff、snapshot、baseline.json）；事件信封与不变量（v=1、追加式 JSONL、seq 单调、终态唯一、单写者独占 run 目录、末尾半行容忍、回放=live 摘要、按 seq 排序、负时长夹 0）。
- workspace 事实源：目录快照、`workspace.changed{files,patchSha256,headBefore,headAfter}`、patch 导出；A4/A5 的**审计逻辑**（父树快照、git 指纹、volatile 采样）改为 run 前/后（及可选周期）审计；baseline/testCounts/meta/pricing。
- 独立验证（若选方案 B）：`verify-detect.js`（自动探测 package.json test / node --test / pytest / unittest）、验证命令执行器、验证面板（命令/exit/输出/PASS/复跑）、actions 日志、失败不谎报的终态语义。
- UI：时间线、结果区、按文件 diff 展示（+/- 行数与展开）、验证面板、导出 patch、历史、重试（新 run + parentRunId/origin）、通知、布局修复与多视口自检脚本；`loom-b-pure` 的 `src/projects.js`（项目存储，未测）与 `src/verify-detect.js`。
- 启动器与桌面：`start-loom.cmd` 思路、Tauri 2 薄壳 + 测量数据、desktop 选项文档；evidence 纪律（clean replay、ops/TTFV 表）。

### 替换 / 退役（绑定「自研 agent 循环」的部分）
- `providers/anthropic.js`、`llm.js`（自研 LLM 客户端与工具调用循环）、`agent-loop.js`（单实现者循环）、roles/handoff/验证失败回填 LLM 重试的编排（变成：可选 resume agent 会话，或只报告验证结果）。
- `run_command`/`read_file`/`write_file`/`list_files` 与命令级 deny/静态路径检查/逐命令 tool.result 审计：agent 自带工具，LOOM 不再逐命令拦截。
- 预算：maxSteps/maxMs/maxTokens、budget.exceeded、停滞超时（`loom-b-pure` 的 `src/limits.js` 作废）——步数/时间归 agent 与用户；LOOM 只做「用户取消」与进程存活/退出码。
- 事件里的 `step.*`/`llm.responded`/`tool.called`/`handoff` 等词表：不再由 LOOM 产生，改为 adapter 归一化后的 agent 事件。
- scripted provider 可留作 UI 测试替身（fake adapter），不再是产品路径。

### 新增：Agent Adapter 抽象
一个接口，多种实现（claude-code / codex / dsh）：
1) `capabilities()`：结构化输出？会话恢复？权限/沙箱模式？审批交互？成本/token 上报？
2) `launch({goal, cwd, permissionProfile, model?, extraDirs?, env?})`：拼命令行/参数/（stdin 或参数传目标），**spawn 一个子进程**（不再调 LLM API）；不必自己维护 messages。
3) `parseStream(stdout/stderr)`：把各 CLI 的流式输出归一为 LOOM 事件：`agent.session{sessionId}`、`agent.activity{kind: message|tool|file_edit|thinking|status, summary, detail}`、`agent.result{finalMessage, isError}`、未识别原样保留；token/耗时可选。
4) `terminal(exit)`：退出码 + adapter 的 isError → succeeded/failed；被取消 → cancelled。LOOM 不再判「LLM 是否收尾」。
5) `cancel()`：杀进程树（或 agent 原生中断，如支持）；已写文件保留。
6) `resume(sessionId, prompt)`：Claude `--resume <id>` / `-c`；Codex `codex exec resume <id>` / `--last`；DSH `--profile headless --session-id <id>`；会话 id 存 run meta。
7) `permissionProfiles`：把 LOOM 的「只读 / 可写目录 / 完全访问」映射到各家参数（见 §2）。
8) 边界与验收：LOOM 在 run 前后做目录快照 diff、git 指纹、父树审计（事后审计，非逐命令拦截），验证门（可选）仍由 LOOM 跑。
9) 生命周期：后台继续（子进程在本地服务里）、完成通知、重试（新会话）与「继续此会话」（resume）。

## 2. 三家 CLI 现状（本机帮助实测）
| | Claude Code 2.1.357 | Codex CLI 0.179.0 | DSH 0.2.2-rc.5（`D:\tools\dsh\resources\runtime\cli\bin\dsh.cmd`，不在 PATH） |
|---|---|---|---|
| 非交互 | `claude -p "<prompt>"`（`--print`） | `codex exec "<prompt>"`（可 stdin） | `dsh --profile headless "<task>"`（`-` 读 stdin） |
| 结构化输出 | `--output-format {text,json,stream-json}`，`--include-partial-messages`，`--input-format stream-json` | `--json`（stdout JSONL 事件），`-o/--output-last-message <file>`，`--output-schema` | `--json`（newline-delimited run events；字段未文档化，需 spike 抓） |
| 工作目录 | cwd + `--add-dir` | `-C/--cd <dir>` | cwd + `--add-dir <path>` |
| 权限/沙箱 | `--permission-mode {acceptEdits,auto,bypassPermissions,manual,dontAsk,plan}`、`--allowedTools`、`--permission-prompts host|none`、`--dangerously-skip-permissions` | `-s/--sandbox {read-only,workspace-write,danger-full-access}`、`--dangerously-bypass-approvals-and-sandbox` | `--permission-mode <preset>`（如 workspace-write）、`--approval-policy {ask,never}` |
| 会话恢复 | `--resume <session-id>`、`-c/--continue`、`--session-id <uuid>` | `codex exec resume <SESSION_ID> [PROMPT]`、`--last` | `--session-id <id>`（复用已持久化会话） |
| 步数/时间 | 无 max-turns 参数（agent 自定） | 无 | 无 |
| 备注 | 事件 schema 最成熟；支持 append-system-prompt、settings、MCP、hooks | 有真实沙箱策略与非交互 review；JSONL 事件文档化 | profile 启动器（tui/web/headless）；help 未列事件 schema；凭据/profile 在 `~/.dsh` |

共同点：三家都能 headless 启动、传目标、指定工作目录、有权限/沙箱开关、结构化输出、按会话 id 恢复。差异：事件 schema、权限模型命名、认证方式各不同——这正是 adapter 要抹平的部分。

## 3. 方案与代价

- **A. 最薄壳**：只做启动 + 日志/时间线展示 + 结束后的 diff 展示/导出 + 历史。不跑独立验证，不做边界审计（或只做终止 diff）。
  - 代价/收益：最快，Claude adapter 约 2–3 天可点（adapter 0.5–1d、runner 换 spawn 0.5d、UI 适配 0.5–1d、测试）；但「验证通过」完全靠 agent 自述/用户自查，C1 的「diff + 自动验证」卖点只剩 diff。
- **B. 壳 + 统一事件/验证门/目录边界（跨 agent 一致体验）**：A + 归一化事件词表（跨 agent 同一时间线/状态语义）+ LOOM 独立跑验证命令（自动探测或 agent 声明，验证面板/复跑/失败不谎报）+ 结束后目录边界与 git 指纹审计（越界/自动 commit 记为失败或警告）+ 项目/会话列表。
  - 代价/收益：Claude 首接约 4–6 天；每加一个 agent +1–2 天（事件映射、权限 profile、录制 JSONL 测试）；验证器/审计/UI 大部分复用现有 spike 资产；跨 agent 体验一致，保留 C1 信任底线。
- **C. 其它**：
  - C1 PTY 终端嵌入（xterm.js+pty 直接跑 agent TUI）：100% 原样体验但丢掉结构化时间线/diff/验证/导出，跨 agent 零一致性，Tauri/Web 都重——不推荐。
  - C2 用 SDK 替代 CLI（如 Claude Agent SDK、codex app-server）：事件/中断/审批更细，但按 agent 绑定 SDK 版本，锁死风险高；可作为 B 里 Claude adapter 的实现备选（若 CLI stream-json 不够）。

**建议**：选 **B**，首接 **Claude Code**（结构化 stream-json 最成熟、会话恢复/权限模式齐全、本机已有）；随后 Codex（有真沙箱与 JSONL，适合验证「跨 agent 一致」），DSH 最后（先 spike 抓 `--json` 事件）。若老板只想先看「壳」的样子，先做 B 的 Claude 最小闭环（项目列表+新建任务+时间线+diff+导出+独立验证）约 3–4 天可试用，再补 Codex。

## 4. 现有 spike 资产的作废/保留、boss-trial 怎么办
- **作废（不再作为产品证据）**：自研 LLM 循环与其 token/步数数据；roles/handoff/双角色叙事；逐命令 A4/A5 拦截与对抗测试结论（新形态只能事后审计 + 靠 agent 自身沙箱）；预算/maxSteps/停滞（含 WIP `limits.js`）；hero-flow/ dogfooding 的「真实 LLM」演示仅作历史记录，不代表新壳。
- **保留**：事件日志/回放/不变量与单写者/半行/时钟修正；workspace 快照/diff/patch/审计逻辑；verify-detect/验证执行与面板；UI 布局修复、diff 展示、重试/通知、项目存储（WIP `projects.js`/`verify-detect.js` 未测，可用）；Tauri 测量；启动器与 `.env` 机制。
- **boss-trial**：已暂停（WIP 提交 3ae09c2，未 push）。建议**不要继续交付「自研 LLM 版」给老板试用**——它演示的是即将退役的实现，会让老板对「壳」的预期跑偏；`start-loom.cmd`/`.env`/Tauri 壳资产保留。等 B 的 Claude 适配最小闭环出来，用同一启动器让老板试真壳（项目列表 + Claude Code 跑任务 + 时间线/diff/验证）。若老板坚持先摸当前原型，只能明确标注「自研原型，非最终形态」。

## 5. 需要拍板的点
1) 验证门：LOOM 是否仍独立跑验证命令（建议是，方案 B）还是完全交给 agent（方案 A）？
2) 权限默认：headless 下 agent 不能弹审批——默认给「可写工作区 + 不提问」还是按 agent 沙箱（Codex workspace-write / Claude acceptEdits / DSH workspace-write+never）？「完全访问」只做显式高级开关。
3) 是否保留「失败自动重试」：新形态建议只提供「继续此会话（resume + 错误反馈）」按钮，不自动循环。
