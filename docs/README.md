# docs/ 文档入口与单一事实源

本目录是 LOOM 文档的唯一入口。同一结论只允许有一个权威位置；其他地方只能链接，不能复制。

> 历史归档中 BATON 为 LOOM 的曾用名；`docs/discovery/` 与 `experiments/**` 内历史正文保留原 BATON 字样不改。当前产品已从「自研 agent 内核」转为「外部 agent 壳」，历史文档只标状态、不改正文。

## 一、现行活文档（唯一权威，product 维护）

| 文件 | 内容 | 维护者 |
|---|---|---|
| `docs/problem.md` | 问题、目标用户、范围（C1 · 本地桌面壳） | product |
| `docs/experience.md` | 体验规范与验收口径（项目 → 多会话 → 多轮，外部 agent 壳） | product |
| `docs/metrics.md` | 指标口径、埋点与否决线（会话级 / 轮次级） | product |
| `docs/prd.md` | 产品需求（现行唯一权威 PRD，2026-12-30 修订 · 本地桌面壳） | product |
| `docs/ui-craft.md` | UI 工艺规范（第二轮，优先）：深色近单色方向、字体、色彩 token、逐屏清单与验收 | product |
| `docs/ui-polish.md` | UI 精致化规范（第一轮 P0）：视觉方向/配色/尺寸已被 `ui-craft.md` 取代，冲突以 ui-craft 为准；文案与去调试残留要求继续有效 | product |

口径现状：四份活文档已于 2026-12-30 改为「本地桌面壳——一个会话 = 一个外部 agent（Claude Code / Codex / DSH 之一），壳只包装 / 展示 / 留档；全部验证交 agent 自测、壳只展示」，彼此链接一致、与 `docs/prd.md` 无冲突。**2026-12-31 现状注记：运行时已接入 Claude Code + Codex（DSH 待接入），细节见 `docs/architecture/boss-trial.md` §14 与 `experiments/shell/codex/`。** `docs/discovery/product-prd-v0.md` 为立项讨论快照，只读归档。

## 二、工程文档 `docs/architecture/`

### 现行（壳版 v0）

| 文件 | 性质 | 维护者 |
|---|---|---|
| `docs/architecture/shell-v0-status.md` | **LOOM 壳版 v0 现状速查**：能用的 / 已知遗留 / 未做 / 旧内核归档结论 | curator（活页） |
| `docs/architecture/adr-agent-shell.md` | 现行架构 ADR（v4）：一期最薄壳，SDK `query()` + 自建 Windows spawn 层，权限档，旧模块退役/保留 | builder |
| `docs/architecture/boss-trial.md` | 壳版内部试用操作说明（当前功能、已知限制、第 1–4 轮界面记录 + §14 Codex 接入） | builder |

### 历史归档 — 自研内核时期（不改正文，不再维护）

| 文件 | 状态 | 说明 |
|---|---|---|
| `docs/architecture/run-event-model.md` | 归档 | 自研内核 run/task/event 契约 v0；事件信封 / 追加式 JSONL / 回放 / workspace diff 等底座被壳沿用，任务 / 验证语义已退役 |
| `docs/architecture/event-model-review.md` | 归档 | 对契约 v0 的独立评审（自研内核时期） |
| `docs/architecture/d4-pre-verification.md` | 归档 | D4 前最小验证（C1 演练、A1–A7 只读计算，自研内核时期） |
| `docs/architecture/hero-flow-evidence.md` | 归档 | D10–D12 hero-flow 证据包（自研内核时期） |
| `docs/architecture/spike-report.md` | 归档 | C1 spike 收口报告（D14，自研内核时期） |
| `docs/architecture/web-ui.md` | 归档 | 旧最小 Web UI 运行说明（D4–D6，自研内核时期）；当前界面与入口见 `boss-trial.md` |

### 历史归档 — 壳化过渡决策（不改正文，结论已入现行文档）

| 文件 | 状态 | 说明 |
|---|---|---|
| `docs/architecture/agent-shell-assessment.md` | 归档 | 从自研改「壳」的评估；结论已落成 `adr-agent-shell.md` |
| `docs/architecture/desktop-stack-options.md` | 归档 | 桌面技术栈选项评估；「Tauri 2 薄壳」结论仍被引用，实际桌面版进行中（见 `shell-v0-status.md`） |
| `docs/architecture/tauri-measure.md` | 归档 | Tauri 2 空壳测量版数据（D13–D14，只出数据、不接入产品代码；桌面版现状见 `shell-v0-status.md`） |

## 三、历史归档 `docs/discovery/`（BATON 时期，只读、不改内容）

| 文件 | 作者 | 状态 / 性质 |
|---|---|---|
| `docs/discovery/product-prd-v0.md` | product | 归档：PRD v0 立项讨论快照（现行 PRD 见 `docs/prd.md`） |
| `docs/discovery/builder-feasibility.md` | builder | 归档：立项技术可行性与 MVP 路径选项 |
| `docs/discovery/qa-red-team.md` | qa | 归档：立项反方审查 |
| `docs/discovery/qa-c1-acceptance.md` | qa | 归档：C1 独立验收判据（spike 验收用，自研内核时期） |
| `docs/discovery/qa-d4-d6-check.md` | qa | 归档：D4–D6 中期独立复核（自研内核时期） |
| `docs/discovery/qa-d10-d12-acceptance.md` | qa | 归档：D10–D12 hero-flow 正式独立验收（自研内核时期） |
| `docs/discovery/qa-spike-final.md` | qa | 归档：spike 终验（D13–D14，commit 45fb9f6，自研内核时期） |
| `docs/discovery/qa-owner-trial-ui.md` | qa | 归档：老板试用前 UI 检查（A 段布局几何 + 八态基线，自研内核时期） |
| `docs/discovery/qa-ui-baseline/` | qa | 归档：qa 验收证据目录（`audit.js`、`driver.mjs`、`results.json`、`screens/`） |
| `docs/discovery/scout-competitive-scan.md` | scout | 归档：竞品与市场侦察（立项期） |
| `docs/discovery/scout-c1-demand.md` | scout | 归档：C1 需求验证（20 条真实工作流，立项期） |
| `docs/discovery/scout-dogfooding.md` | scout | 归档：C1 内部 dogfooding 体验记录（自研内核原型 `444c740`） |
| `docs/discovery/owner-trial-kit.md` | product | 归档：老板试用包；已被 2026-12-30 最终定调取代，仅作过程记录 |
| `docs/discovery/workspace-shell-proposal.md` | product | 归档：信息架构修订提案；项目 → 会话工作台部分已保留，其余口径已作废，保留过程记录 |
| `docs/discovery/experience-detail-benchmark.md` | product | 归档：Orca / T3 体验细节对照表；结论已落进 `experience.md` / `prd.md` |
| `docs/discovery/orca-chat-ui-spec-for-baton.md` | 调研 | 归档：Orca 聊天/会话 UI 规范（BATON 照做版），调研参考 |
| `docs/discovery/research-orca-t3.md` | 调研 | 归档：Orca 与 T3 Code 实现调研，调研参考 |

## 冲突处理

- 归档与活文档冲突时，**以活文档为准**。
- 需要修订归档中的结论时，改对应的活文档，不回头改归档。
- 新结论写入对应活文档，不新增平行文档；确实需要新文档时，在本文登记归属与维护者。

## 维护归属

- product：六份活文档（`problem.md` / `experience.md` / `metrics.md` / `prd.md` / `ui-craft.md` / `ui-polish.md`）。
- builder：`docs/architecture/adr-agent-shell.md`、`boss-trial.md`。
- curator：本文件（文档地图与归属规则）、`docs/architecture/shell-v0-status.md`、结构说明、删除与合并提案。
- qa / scout / 调研：各自报告在 `docs/discovery/` 归档后只读；修订结论写入活文档。
