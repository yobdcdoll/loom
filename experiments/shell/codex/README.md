# LOOM 接入 Codex（第二个运行时 agent）— 证据

日期：2026-12-31 ｜ 分支：`yobdcdoll/loom-codex`（基于 main @ `4f2e5f2`）  
实测：本机 `codex-cli 0.179.0`，真实 Codex 调用经 LOOM 的 `src/agents/codex.js` 发起。

## 1. 真实 Codex 验收（fixture 副本，真实调用 2 次）

项目：`fixtures/py-slugify` 的临时 git 副本（`experiments/shell/codex/work/py-slugify-codex`，已 gitignore；baseline commit `4d2bc07 baseline fixture`，原 `fixtures/` 未动）。  
服务：`node bin/loom.js serve --host 127.0.0.1 --port 3765 --data-dir experiments/shell/codex/data`（真实 registry：Claude Code + Codex）。  
权限档：`default`（Codex 参数 `-s workspace-write`）；`model` 缺省（不传 `-m`，由 `~/.codex/config.toml` 决定）。

| 步骤 | runId / session | 真实调用 | 结果 |
|---|---|---|---|
| 新建 Codex 会话（第 1 轮） | `ses_20261231031017_2c637e42` / `run_20261231031017_14e10adb` | 1 次 | `succeeded`，耗时 46 s；`thread_id = 01a2ca13-afe6-7aa3-a01e-6869470b11ee`（`agent.session` → `sessions.claudeSessionId`） |
| 底部续聊（第 2 轮 resume） | 同会话 `/turns` → `run_20261231031108_d5c6fcf3` | 1 次 | `succeeded`，耗时 6 s；`resumeOf = { sessionId: 01a2ca13-afe6-7aa3-a01e-6869470b11ee, parentRunId: run_20261231031017_14e10adb }`，同一 `thread_id`，回答引用了上一轮改的文件与测试结果 |

- 第 1 轮目标：请 Codex 按 `README.md` 规则实现 `slugify.py`（只改 `slugify.py`、跑 `python -m unittest discover -s tests -v`、不提交）。
- 事件统计（`data/runs/run_20261231031017_14e10adb/events.jsonl`，47 条）：`run.queued`、`run.started`、`agent.launched`、`agent.session` 1、`thinking` 7、`message` 1、`tool_use` 11、`command` 11、`file_edit` 1、`status` 1、`raw` 8（stderr 诊断行原样保留）、`workspace.changed`、`workspace.outside_changed`（验收脚本在项目同级写 `create1.json` 被正确记为项目外改动事实，仅记录不判失败）、`run.finished`。第 2 轮 13 条：`agent.session` 1、`message` 1、`status` 1、`raw` 4。
- 任务成功产生 diff：工作区是 git 副本，`workspace.patch` 为真实 unified diff（`slugify.py +9 −1`，`filesChanged = [{path:'slugify.py', change:'modified'}]`）；`POST /api/runs/:runId/actions {type:'export_patch'}` 成功，记录 `patchSha256 = 7a167fadade8cc233970bcdb20db0679c22589b150e547e83898b39c71e68883`，导出文本见 `exported-turn1.patch`。
- 历史回放：重启服务（同 `dataDir`）重新打开会话，两轮从磁盘重放：折叠结果行、展开过程（思考 / 命令 / 命令输出 / 文件改动）、逐行 unified diff、Markdown 最终回复、续聊输入与第二轮回答均与实时一致。
- 真实调用次数说明：干净验收本身用了 **2 次**真实调用（上表）。此前还发生过：1 次最简 JSONL 试探调用（确认 `codex exec --json` 事件形状与 stderr 提示），以及 1 次因 Git Bash `curl` 命令行中文被转成非 UTF-8 导致 goal 乱码而作废的验收尝试（2 次调用，数据已移到 `work/attempt1-mojibake-data` 不入库）；**合计真实调用 5 次**，超出「≤2–3 次」的预期，原因是 shell 编码问题需要重做一次干净验收（之后改用 UTF-8 JSON 文件 `--data-binary @file` 发送）。
- 说明：`__pycache__/` 是 Codex 跑 Python 测试产生、被 Codex 沙箱拒绝删除（最终回复里如实告知用户）；LOOM 的 workspace 快照默认排除 `__pycache__`，所以 diff/改动文件只有 `slugify.py`。

## 2. 截图（`after/`，1280×800，agent-browser headless Chromium）

| 文件 | 内容 |
|---|---|
| `after/01-new-session-agents-1280.png` | 新建会话配置浮层：Agent 单选列出 **Claude Code / Codex**（图标 + 可用状态，数据来自 `/api/agents`），默认选中 Claude Code |
| `after/02-new-session-codex-config-1280.png` | 选中 Codex：摘要 `Codex · Codex 沙箱：可写当前项目 · 默认（由 Codex 配置决定）`；权限档 `Codex 沙箱：可写当前项目`（默认，`-s workspace-write`）/ `只读沙箱`（`-s read-only`）/ 二级折叠 `高级 · 完全访问（跳过审批与沙箱）` |
| `after/03-session-codex-folded-1280.png` | Codex 会话历史（服务重启后从磁盘回放）：两轮默认折叠结果行 + 最终回复 + diff 卡；`workspace.outside_changed` 事实行（`create1.json`） |
| `after/04-session-codex-expanded-process-1280.png` | 展开第 1 轮「查看过程 (39 步 · 11 条命令)」：work run 分组（改了 1 个文件 · 跑了 10 条命令 · 思考 6 次 · 失败 5 次）、`file_edit`、思考折叠行、命令折叠行（成功/失败 chip）、raw stderr 行 |
| `after/05-session-codex-command-output-1280.png` | 展开测试命令输出：`test_basic ... ok` … `Ran 7 tests ... OK`（命令默认折叠、展开看输出块、可复制输出） |
| `after/06-session-codex-diff-1280.png` | 本轮改动卡展开 `slugify.py +9 −1`，真实 git unified diff 逐行（`@@ -3,7 +3,15 @@`，绿增红删，隐藏 `diff --git/index/---/+++` 头） |
| `after/07-session-codex-turn2-resume-1280.png` | 第 2 轮 resume：同一会话续聊、过程展开、最终回复引用上轮上下文；底部 composer 继续可用 |
| `after/08-codex-running-followup-disabled-1280.png` | **Codex 运行中**（本地 fake Codex 脚本，仅做 UI 证据、不联网）：输入框/发送禁用、占位「Codex 暂不支持运行中追加，本轮结束后可继续聊天」、工具行 chip「不支持运行中追加」；同时验证 `POST /api/runs/:id/messages` 返回 409 `FOLLOWUP_UNSUPPORTED` |
| `after/09-settings-default-agent-1280.png` | 设置页：默认 agent 下拉含 Claude Code / Codex（当前 Claude Code） |
| `after/10-settings-codex-default-1280.png` | 设置页选 Codex 后：默认模型切换为唯一项 `默认（由 Codex 配置决定）（默认）`，`settings.json` 持久化 `defaultAgent:"codex"`、`defaultModel:null` |
| `after/11-new-session-default-codex-1280.png` | 新建会话页按 `settings.defaultAgent` 预选 Codex（摘要/模型/权限均为 Codex 的列表） |

（`08` 的运行中截图用 `LOOM_CODEX_BIN=work/fake-codex.js` 启动的本地假 Codex 会话，避免额外真实调用；其余截图均来自上面的真实验收数据。）

## 3. 数据与产物

- `data/`：真实验收的 LOOM 数据目录（`projects.json`、`sessions.json`、`settings.json`、`runs/run_…14e10adb` 与 `runs/run_…d5c6fcf3`；含 `events.jsonl`、`meta.json`、`workspace.patch`、`artifacts/`、`actions.jsonl`）。
- `exported-turn1.patch`：从 `GET /api/runs/run_20261231031017_14e10adb/patch` 取得的 unified diff。
- `work/`（gitignore）：fixture git 副本、UTF-8 goal JSON、fake Codex 脚本、作废的乱码尝试数据与日志。

## 3.5 R5-02：MCP 启动/收尾 stderr 噪声过滤

真实 Codex（codex-cli 0.179.0）每次运行都会在 stderr 打印以下无害的 MCP 噪声（见 `data/runs/*/events.jsonl` 中旧 `agent.activity{kind:'raw', stream:'stderr'}` 记录）：

- `… WARN codex_mcp_startup: MCP server unavailable server_name="amap-maps" reason="initialization failed"`（本机未启用的 MCP server）
- `… ERROR codex_mcp::connection_manager: MCP tool call failed during startup server=node_repl|cua_repl tool="turn_ended"`（回合收尾时的合成 `turn_ended` 工具调用被拒）

处理（`src/agents/codex.js`）：

- 新增窄匹配 `MCP_NOISE_STDERR_RE`（仅匹配带时间戳、模块为 `codex_mcp_startup` 的 WARN，以及 `codex_mcp::connection_manager` 中 `tool="turn_ended"` 的 ERROR）。这些行**不再**进入 `agent.activity{kind:'raw'}` 过程时间线，而是追加写入 run 产物 `artifacts/stderr-mcp-noise.log` 保留诊断；设置 `LOOM_CODEX_DEBUG_STDERR=1`（或 `createStderrHandler({ debug: true })`）时同时照旧发 raw 事件。
- 真实错误仍原样进 raw 时间线：其它模块（如 `codex_core::tools::router`、`codex_app_server::…`）、其它 tool 的 MCP 调用失败、非模板文本都不匹配；原有 `Reading additional input from stdin` 与 approval 警告模板保持不变。
- 单测（`test/codex.test.js` 新增 3 项）：handler 级噪声过滤 + artifact 落盘 + 真错误保留 + `tool="shell"` 不误杀；debug 开关恢复 raw；fake Codex runner E2E 验证 `events.jsonl` 无 MCP 噪声、`artifacts/stderr-mcp-noise.log` 有两行、真错误仍为 raw，`LOOM_CODEX_DEBUG_STDERR=1` 时 3 行全部进 raw。

## 4. 测试与自检

- `node --test "test/*.test.js"`：**162 项 / 161 通过 / 1 旧 POSIX skip**（新增 `test/codex.test.js` 26 项；更新 `claude-adapter.test.js`、`shell-runner.test.js`、`ui-static.test.js` 的旧断言）。
- `test/codex.test.js` 覆盖：`resolveCodexEntry`（codex.cmd 面包屑→`@openai/codex/bin/codex.js`、PATH exe、APPDATA、home、shim-only→null、`LOOM_CODEX_BIN` / `BATON_CODEX_BIN`，绝不返回 `.cmd`）、`spawnCodex`（`shell:false`、`stdio:['ignore','pipe','pipe']`）、`buildCodexArgs`（首轮 vs resume 选项顺序、三档权限、model 可选、不混用 `--approve-for-me` / `-s`）、JSONL 解析器（`thread.started` / reasoning / `command_execution` 成功失败 / `agent_message` final_answer / `tool_call` / `file_change` / 未知 item/event / 非 JSON 行 / `turn.completed` usage / `turn.failed` / `error` / 字节级 chunk 边界含多字节 UTF-8）、事件映射与 artifacts cap（头 8 KiB + 尾 2 KiB + sha256 + artifact）、stderr 忽略 stdin/approval 警告、fake Codex CLI runner E2E（成功、超长输出 cap、失败模式 AGENT_ERROR/SPAWN_FAILED、无 thread_id 不预生成 UUID、取消/杀进程树）、sessions API 续聊同一 `thread_id` 与 `resume` 参数顺序、首轮失败 409 `SESSION_NOT_RESUMABLE`、运行中追加 409 `FOLLOWUP_UNSUPPORTED`、`/api/agents` 两 agent 与 capabilities、settings `defaultAgent=codex`、UI 静态断言（`i-codex` 图标、`agent.capabilities` / `supportsFollowup`、禁用追加文案）。
- Claude Code 回归：既有 `claude-*` / `sessions*` / `settings` / `ui-static` / `web-shell` 等测试全部通过（未改 Claude 事件词表、SDK 路径与运行中追加逻辑）；真实 Claude 冒烟未重跑（沿用 `experiments/shell/evidence/claude-smoke/`）。
