# LOOM

LOOM — Lines · Orchestrate · Observe · Multi-agent（中文：织线 · 编排 · 观察 · 多 agent）

LOOM 是套在本机 coding agent 外面的本地壳：一个项目下多个会话，一个会话可多轮续聊；壳只负责包装、展示、留档，实际执行交给 Claude Code 或 Codex（当前两个运行时 agent；DSH 待接入）。

## 仓库结构与文档入口

- `docs/README.md` — 文档单一事实源规则、归属与冲突处理（先读这个；含逐份文档的现行 / 归档标注）

**现行活文档**（product 维护；结论以它们为准）
- `docs/problem.md`、`docs/experience.md`、`docs/metrics.md`、`docs/prd.md` — 问题、体验、指标、PRD
- `docs/ui-craft.md`、`docs/ui-polish.md` — UI 规范（`ui-craft.md` 为第二轮优先；`ui-polish.md` 仅文案与去调试残留要求继续有效）

**现行工程文档**（壳版 v0）
- `docs/architecture/shell-v0-status.md` — 壳版 v0 现状：能用的 / 已知遗留 / 未做
- `docs/architecture/adr-agent-shell.md` — 现行架构 ADR（一期最薄壳）
- `docs/architecture/boss-trial.md` — 内部试用操作说明

**历史归档**（只读，不再维护）
- `docs/architecture/` 其余文件 — 自研内核时期（`run-event-model.md`、`event-model-review.md`、`d4-pre-verification.md`、`hero-flow-evidence.md`、`spike-report.md`、`web-ui.md`）与壳化过渡决策（`agent-shell-assessment.md`、`desktop-stack-options.md`、`tauri-measure.md`）
- `docs/discovery/` — BATON 时期立项与 spike 报告（含 PRD v0 快照 `product-prd-v0.md`；逐份状态见 `docs/README.md`）
- `fixtures/` — C1 验收用的小任务样例仓库（初始测试为红，勿在原地修）
