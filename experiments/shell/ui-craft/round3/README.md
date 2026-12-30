# BATON 第三轮小改（新建会话页精简 / 模型选择器 / 只读档 / 大气 composer）— 证据

日期：2026-12-30。worktree `D:/workspace/orca-workspace/baton/baton-spike-d1d3`（分支 `yobdcdoll/baton-spike-d1d3`，基于 `3b210fc`）。
依据：`docs/ui-craft.md`（2026-12-30 追加 §4①b、§6 第 12–14 条）+ 老板新建会话页反馈。流程（项目互斥、多轮 resume、运行中排队追加、默认折叠过程/diff）不变。

## 1. 怎么复现（本地数据，不真调 Claude）

- 服务：`node bin/baton.js serve --host 127.0.0.1 --port 3761 --data-dir experiments/shell/e2e-s7/work/round3-data`（`round3-data` 是 `experiments/shell/e2e-s7/data` 的 gitignored 拷贝，项目目录指向 `experiments/shell/e2e-s7/work/py-slugify-git`，含 5 轮历史会话 `ses_20261230035217_3479321d`）。
- `/api/agents` 走真实 `claude-code` adapter：`Query.supportedModels()` 在本机返回 `modelsSource: "sdk"`、41 个模型（`Default (recommended)` 归一为 `value:null/isDefault:true`，另有 opus/fable/sonnet/haiku 别名与 routing group）。
- 浏览器：`agent-browser 0.45.1`（headless Chromium，session `r3` / `m1280` / `m1440` / `m960` / `m640` / `r3mock` / `slow`）。
- 多 agent 切换重置：本地 mock 服务（`agents` 注入 Claude Code [默认/Sonnet/Opus] + Codex [默认/GPT-5.1 Codex/o3]），截图 `06-agent-switch-mock-1280.png`。
- 运行中禁用模型选择器：本地 mock slow 会话（`runSession` 阻塞到 abort），切轮后检查 `#model-trigger-session.disabled=true`、title=「这一轮运行中，结束或停止后可切换模型（下一轮生效）」；取消后恢复可点。
- 量尺：`layout-metrics.json`（四视口 new/panel/menu/session 实测）；对比度：`contrast.json`（复用第二轮 token，新增 warn 风险提示/浮层组合）。

## 2. 截图（`round3/`）

| 文件 | 内容 |
| --- | --- |
| `01-new-session-default-{1280,1440,960,640}.png` | 新建会话默认态：标题 + 目录 + 大气 composer（目标 + 工具行 agent chip / 模型选择 / 右「开始」）+ 示例 chips + 一行紧凑摘要 |
| `02-config-panel-{1280,1440,960,640}.png` | 点摘要展开的紧凑配置浮层（340 宽、行高 36）：Agent 单选 + 权限单选（可改文件并运行命令 / 只读查看）+ 二级「高级 · 完全访问（谨慎）」；640 自动向上开不越界 |
| `02b-config-panel-readonly-risk-1280.png` | 选中「只读查看」+ 展开「高级 · 完全访问（谨慎）」：选中 `--bg-selected` + 琥珀 ✓，风险提示一行 warn 字 |
| `02b-config-panel-risk-640.png` | 640 矮屏下展开高级折叠 |
| `03-model-menu-{1280,1440,960,640}.png` | 模型菜单（260 宽、行高 36、默认项标「默认」、别名项标 Opus/Sonnet/Haiku/Fable、选中 ✓；四视口均在视口内） |
| `04-session-composer-{1280,1440,960,640}.png` | 会话页新 composer：agent chip + 模型选择 + 权限只读 chip（人话）+ 圆形发送；模型回显 session.model |
| `05-session-model-menu-1280.png` | 会话页模型菜单；选择后 `PATCH /api/sessions/:id { model }`，刷新/重开回显 |
| `06-agent-switch-mock-1280.png` | mock 双 agent：Claude Code 选 Opus → 切 Codex → 模型重置为默认、菜单只剩 Codex 模型 |

## 3. 实测结果

- **模型来源**：真实 SDK `supportedModels()` 成功（`source: sdk`，41 项，进程内缓存；失败/超时回退 4 项内置清单 `source: fallback`，单测覆盖）。
- **只读档实测**（真实 SDK，`permission=read-only`，临时目录）：模型调用 `Write` 与 `Bash` 均被 `canUseTool` 拒绝（`approval` 记录 decision=deny，`permission_denials` 2 条），目录无新文件；`Glob` 可读；最终回复说明写入/命令被只读模式拦截。
- **权限三档**：`default` / `read-only` / `full-access`（旧数据 `default`/`full-access` 兼容）。
- **单测**：`node --test "test/*.test.js"` = 122 项 / 121 通过 / 1 旧 POSIX skip。
- **四视口自检**（`layout-metrics.json`）：
  - 无横向溢出（四视口 `horizontalOverflow:false`）；
  - 新建页 composer 与摘要首屏可见（1280/1440/960：摘要底 344/344/340；640×427：摘要底 403 < 427）；
  - composer 宽 760 居中（1440 x=476–1236、1280 x=396–1156、960 x=304–928、640 x=12–628）；textarea 高 72（新建）/64（会话）/48（640 矮屏）；
  - 会话页发送 32×32，底栏留白 64px（1280/1440/960）与 48px（640）；
  - 新建页唯一 primary「开始」；会话页唯一 primary 圆形发送；
  - 配置浮层 340×265（640 为 340×239，向上开）、行高 36；模型菜单 260 宽、行高 36，四视口都在视口内。
- **对比度**（`contrast.json`）：`--text-muted` on raised 4.65 / surface 5.16；`--text-2` on raised 7.18；`--accent` on raised/selected 5.76；warn 提示 6.65；占位 3.53（≥3）。
- **静态断言**：`test/ui-static.test.js` 新增第三轮契约（摘要行/配置浮层/模型菜单/共享 composer id、默认文案、函数、PATCH/turns model 透传、CSS 关键规则）；`test/sessions-web.test.js` 新增 `/api/agents` 模型形状（sdk/fallback/无 models 兼容）、session/turns model 校验与持久化、续聊沿用/覆盖、PATCH、只读权限；`test/claude-sdk.test.js` 新增只读 canUseTool 与模型归一/缓存/回退；`test/claude-sdk-runner.test.js` 新增 queryOptions.model + meta.agent.requestedModel/sessionModel + 只读 handler 拒绝写/Bash。

## 4. 遗留 / 说明

- 真实截图里的模型名来自本机 provider `supportedModels()` 实际返回（默认项为 `Default (recommended)`，别名长名来自本机网关配置），未写死型号。
- 运行中切换模型选择器为禁用（而非先记录下一轮）：等本轮结束/停止后在同一位置切换，下一轮生效。
- 不新增模型参数调节（温度/思考档位）；不引入新依赖与浏览器测试依赖。
- 640×427 矮屏下 composer/textarea 高度收紧为 48px、配置浮层改为向上展开（已在 `@media (max-height: 560px)` / `(max-width: 760px)` 处理）。
