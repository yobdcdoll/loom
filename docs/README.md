# docs/ 文档入口与单一事实源

本目录是 BATON 文档的唯一入口。同一结论只允许有一个权威位置；其他地方只能链接，不能复制。

> 历史归档中 BATON 为 LOOM 的曾用名；`docs/discovery/` 与 `experiments/**` 内历史正文保留原 BATON 字样不改。

## 文档分层

### 活文档（唯一权威，product 维护）

| 文件 | 内容 | 维护者 |
|---|---|---|
| `docs/problem.md` | 问题、目标用户、范围（C1） | product |
| `docs/experience.md` | 体验规范与验收口径（C1） | product |
| `docs/metrics.md` | 指标口径、埋点与否决线（C1） | product |
| `docs/prd.md` | 产品需求（现行唯一权威 PRD，C1 单一锚点版） | product |
| `docs/ui-polish.md` | UI 精致化规范（第一轮）：视觉 token、组件样式、P0 优先级与验收 | product |
| `docs/ui-craft.md` | UI 工艺规范（第二轮，优先）：深色近单色方向、字体、色彩 token、逐屏工艺清单与「精致」验收判据 | product |

PRD 现状（2026-12-29）：`docs/prd.md` 为现行唯一权威 PRD（C1 单一锚点版，product 维护），细节口径以 `problem.md` / `experience.md` / `metrics.md` 三份活文档为准。`docs/discovery/product-prd-v0.md` 为立项讨论时的快照，转只读归档，不再修订。

### discovery 归档（只读）

`docs/discovery/` 保存立项与 C1 spike 期的报告与判据，只读、不改内容。

| 文件 | 作者 | 性质 |
|---|---|---|
| `docs/discovery/product-prd-v0.md` | product | PRD v0 立项讨论快照（只读归档；现行 PRD 见 `docs/prd.md`） |
| `docs/discovery/builder-feasibility.md` | builder | 技术可行性与 MVP 路径选项 |
| `docs/discovery/qa-red-team.md` | qa | 立项反方审查 |
| `docs/discovery/qa-c1-acceptance.md` | qa | C1 独立验收判据（spike 验收用） |
| `docs/discovery/qa-d4-d6-check.md` | qa | D4–D6 中期独立复核 |
| `docs/discovery/qa-d10-d12-acceptance.md` | qa | D10–D12 hero-flow 正式独立验收 |
| `docs/discovery/scout-competitive-scan.md` | scout | 竞品与市场侦察 |
| `docs/discovery/scout-c1-demand.md` | scout | C1 需求验证（20 条真实工作流） |
| `docs/discovery/owner-trial-kit.md` | product | 老板试用包：试用说明、观察表、最小体验交互清单（试用材料，不替代活文档） |
| `docs/discovery/workspace-shell-proposal.md` | product | 信息架构修订提案：任务表单 → 项目/工作区工作台壳（待老板确认；确认后落进活文档） |
| `docs/discovery/experience-detail-benchmark.md` | product | 体验细节对照表：Orca / T3 Code 用户可见做法 → BATON 采纳与否与文案（已落进 experience.md / prd.md） |

## 冲突处理

- 归档与活文档冲突时，**以活文档为准**。
- 需要修订归档中的结论时，改对应的活文档，不回头改归档。
- 新结论写入对应活文档，不新增平行文档；确实需要新文档时，在本文登记归属与维护者。

## 维护归属

- product：四份活文档（`problem.md` / `experience.md` / `metrics.md` / `prd.md`）。
- curator：本文件（文档地图与归属规则）、结构说明、删除与合并提案。
- builder / qa / scout：各自报告归档后只读；修订结论写入活文档。
