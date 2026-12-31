# LOOM

LOOM — Lines · Orchestrate · Observe · Multi-agent（中文：织线 · 编排 · 观察 · 多 agent）

LOOM 是套在本机 coding agent 外面的本地壳：一个项目下多个会话，一个会话可多轮续聊；壳只负责包装、展示、留档，实际执行交给 Claude Code。

## 仓库结构与文档入口

- `docs/README.md` — 文档单一事实源规则、归属与冲突处理（先读这个）
- `docs/problem.md`、`docs/experience.md`、`docs/metrics.md`、`docs/prd.md`、`docs/ui-polish.md`、`docs/ui-craft.md` — 活文档，product 维护；结论以它们为准
- `docs/discovery/` — 立项与 C1 spike 期归档（只读，含 PRD v0 快照 `product-prd-v0.md`；现行 PRD 见 `docs/prd.md`）
- `fixtures/` — C1 验收用的小任务样例仓库（初始测试为红，勿在原地修）
