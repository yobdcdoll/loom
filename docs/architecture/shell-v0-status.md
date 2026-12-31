# LOOM 壳版 v0 现状

日期：2026-12-31 ｜ 作者：curator ｜ 状态：现状速查页（活页，随壳版进展更新）
口径：LOOM 是套在本机 coding agent 外面的**本地壳**——一个项目下多个会话、一个会话可多轮续聊；壳只负责包装、展示、留档，实际执行交给外部 agent（当前只接 Claude Code）。产品口径以 `docs/prd.md`、`docs/experience.md`、`docs/metrics.md`、`docs/problem.md` 为准，本页只汇总「现在到哪了」。

## 能用（claude-code 单 agent 闭环）

| 能力 | 现状 | 依据 |
|---|---|---|
| Claude Code 接入 | 经 `@anthropic-ai/claude-agent-sdk` 的 `query()` 驱动本机已登录 Claude Code CLI；自建 Windows spawn 层解析真实可执行入口（不直接 spawn `.cmd`）；权限三档（可改文件并运行命令 / 只读查看 / 完全访问），均非 OS 沙箱 | `docs/architecture/adr-agent-shell.md` §0、§5 |
| 项目 / 多会话 / 多轮续聊 | 左栏「项目 → 会话」可展开树；新建会话只问一句话目标；同一会话可继续对话，走 SDK `resume` 延续同一 agent 上下文；每项目同时只允许一个活跃 run | `docs/architecture/boss-trial.md` §3–§5、§12 |
| 运行中追加消息 | 底部输入框始终可用；运行中发送先进入输入框上方排队区（tray），送达后进入时间线，由同一 `query()` 接着处理；停止时未送达消息暂停留在 tray | `docs/architecture/boss-trial.md` §6 |
| 停止 | 运行中状态条「停止」→ 服务端 interrupt + 杀 agent 进程树；已产生改动与输出保留，仍计算 diff | `docs/architecture/boss-trial.md` §5、§6 |
| diff / 导出 patch | 每轮展示每文件 diff；会话可导出 patch；项目目录外改动只做事后留档（`workspace.outside_changed`），不拦截 | `docs/architecture/adr-agent-shell.md` §3、§6；`boss-trial.md` §12 |
| 子代理嵌套显示（只读） | 子代理调用在主过程里是一行可折叠行，点开看嵌套过程与返回结果；实时与历史回放共用渲染器；**不能向子代理发消息或单独恢复** | `docs/architecture/boss-trial.md` §13.2③ |
| 主题三档 | 跟随系统 / 深色 / 浅色，默认深色；`<dataDir>/settings.json` 持久化，首帧前应用避免白闪 | `docs/architecture/boss-trial.md` §13.2④ |
| 设置页（最小版） | 外观·主题、默认 agent 与模型、数据目录（复制 / 打开文件夹）、关于（版本 + 开源许可）；即时保存 | `docs/architecture/boss-trial.md` §13.2⑤ |
| 入口 `start-loom.cmd` | 仓库根 `start-loom.cmd`（配套 `start-loom.ps1`、`bin/loom.js`）；需 Node.js ≥ 24 且根目录已 `npm install` | `README.md`；`docs/architecture/boss-trial.md` §1–§2 |

## 已知遗留（能用但有缺口）

- **排队卡刷新丢失**：输入中、发送失败、停止后暂停的排队卡片保存在当前浏览器会话内存里，刷新页面会丢；已送达/已取消的消息在事件日志里可回放。依据：`docs/architecture/boss-trial.md` §12「排队区（tray）是本地 UI 状态」。
- **Retry 未在真实失败验证**：排队卡的「重试」把发送失败的卡片重新发送，该路径未在真实失败场景下验证。
- **AskUserQuestion 自动放行**：headless 下不弹审批，默认档 `canUseTool` 自动放行并记录审批/提问项；不是交互式问答。依据：`docs/architecture/adr-agent-shell.md` §0、§5。
- **真实 SDK subagent 留档未做**：第四轮子代理嵌套显示用本地合成事件 + normalizer 单测覆盖，可选的真实 SDK 子代理小任务留档（≤1 次真实调用）未做。依据：`experiments/shell/round4/README.md`。

## 未做（后续计划）

- **Codex 接入**：进行中（adapter 接口与选择器结构已保留）。
- **DSH 接入**：待排（ADR 明确放最后，核实其 `--json` 事件与权限预设前不进默认档）。
- **桌面版**：进行中。现有 `experiments/tauri-measure/` 只是 Tauri 2 空壳测量版（只出数据，不接入产品代码）；真正的桌面壳不在本轮试用范围。依据：`docs/architecture/tauri-measure.md`、`boss-trial.md` §12「桌面形态」。
- **设置页延后项**：agent 配置、快捷键、通知、账号、语言、检查更新。依据：`docs/architecture/boss-trial.md` §13.2⑤。

## 旧自研内核的结论

旧自研内核中**为自研 agent 服务的部分（独立验证门、步数/时间预算、验证命令探测与面板、2 步计划卡、自研事件模型里的任务/验证语义等）已按壳化口径归档、不再维护**；壳只保留可复用底座（事件信封/追加式 JSONL/回放、workspace 快照/diff/patch、事后审计、启动器与 Tauri 测量）。历史文档见：`docs/architecture/run-event-model.md`、`event-model-review.md`、`d4-pre-verification.md`、`hero-flow-evidence.md`、`spike-report.md`、`tauri-measure.md`、`web-ui.md`，以及 `docs/discovery/` 各份 BATON 时期报告。现行口径见 `docs/architecture/adr-agent-shell.md` 与 `docs/architecture/boss-trial.md`。
