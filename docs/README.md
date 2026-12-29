# docs/ 文档入口与单一事实源

本目录是 BATON 文档的唯一入口。同一结论只允许有一个权威位置；其他地方只能链接，不能复制。

## 文档分层

### 活文档（唯一权威，product 维护）

| 文件 | 内容 | 维护者 |
|---|---|---|
| `docs/problem.md` | 问题、目标用户、范围 | product |
| `docs/experience.md` | 体验结论与验收口径 | product |
| `docs/metrics.md` | 成功指标与度量方式 | product |
| `docs/prd.md` | 产品需求（现行版本） | product |

状态：截至 2026-12-29 归档提交时，以上四份活文档尚未落库，由 product 补齐；补齐后以它们为准。

### 只读归档（冻结，不改内容）

`docs/discovery/` 是立项期 discovery 输入，保留原貌作为背景与证据，**不再更新**：

| 文件 | 作者 | 性质 |
|---|---|---|
| `docs/discovery/product-prd-v0.md` | product | PRD v0 立项稿（已被 `docs/prd.md` 取代） |
| `docs/discovery/builder-feasibility.md` | builder | 技术可行性与 MVP 路径选项 |
| `docs/discovery/qa-red-team.md` | qa | 立项反方审查 |
| `docs/discovery/scout-competitive-scan.md` | scout | 竞品与市场侦察 |

## 冲突处理

- 归档与活文档冲突时，**以活文档为准**。
- 需要修订归档中的结论时，改对应的活文档，不回头改归档。
- 新结论写入对应活文档，不新增平行文档；确实需要新文档时，在本文登记归属与维护者。

## 维护归属

- product：四份活文档的内容。
- curator：本文件（文档地图与归属规则）、结构说明、删除与合并提案。
- builder / qa / scout：只读引用归档，不再改归档内容。
