# docs/ 文档入口与单一事实源

本目录是 BATON 文档的唯一入口。同一结论只允许有一个权威位置；其他地方只能链接，不能复制。

## 文档分层

### 活文档（唯一权威，product 维护）

| 文件 | 内容 | 维护者 |
|---|---|---|
| `docs/problem.md` | 问题、目标用户、范围（C1） | product |
| `docs/experience.md` | 体验规范与验收口径（C1） | product |
| `docs/metrics.md` | 指标口径、埋点与否决线（C1） | product |
| `docs/prd.md` | 产品需求（现行版本） | product |

PRD 现状（2026-12-29）：`docs/prd.md` 尚未单独落库；现行 PRD 为 `docs/discovery/product-prd-v0.md`（2026-12-29 修订为 C1 单一锚点版，product 维护），其细节口径以 `problem.md` / `experience.md` / `metrics.md` 三份活文档为准。product 拆出 `docs/prd.md` 后，本表与根 `README.md` 一并改指。

### discovery 归档（只读；product-prd-v0 例外）

`docs/discovery/` 保存立项与 C1 spike 期的报告与判据，默认只读、不改内容；`product-prd-v0.md` 是现行 PRD（见上，随 product 修订）。

| 文件 | 作者 | 性质 |
|---|---|---|
| `docs/discovery/product-prd-v0.md` | product | 现行 PRD：C1 单一锚点版（随 product 修订） |
| `docs/discovery/builder-feasibility.md` | builder | 技术可行性与 MVP 路径选项 |
| `docs/discovery/qa-red-team.md` | qa | 立项反方审查 |
| `docs/discovery/qa-c1-acceptance.md` | qa | C1 独立验收判据（spike 验收用） |
| `docs/discovery/qa-d4-d6-check.md` | qa | D4–D6 中期独立复核 |
| `docs/discovery/qa-d10-d12-acceptance.md` | qa | D10–D12 hero-flow 正式独立验收 |
| `docs/discovery/scout-competitive-scan.md` | scout | 竞品与市场侦察 |
| `docs/discovery/scout-c1-demand.md` | scout | C1 需求验证（20 条真实工作流） |

## 冲突处理

- 归档与活文档冲突时，**以活文档为准**。
- 需要修订归档中的结论时，改对应的活文档，不回头改归档。
- 新结论写入对应活文档，不新增平行文档；确实需要新文档时，在本文登记归属与维护者。

## 维护归属

- product：四份活文档（`problem.md` / `experience.md` / `metrics.md` / `prd.md`）与 `product-prd-v0.md`。
- curator：本文件（文档地图与归属规则）、结构说明、删除与合并提案。
- builder / qa / scout：各自报告归档后只读；修订结论写入活文档。
