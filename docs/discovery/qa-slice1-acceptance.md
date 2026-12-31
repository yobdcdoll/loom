# LOOM 切片 1 独立验收：侧栏 Running 分区（issue #8 / PR #16，main `6eb84ad`）

- 验收人：qa（独立验收，只读）
- 日期：2026-12-31
- 对象：main `6eb84ad` / `0.0.8`（切片 1 合入 commit `d968b82`；设计文档 `docs/design/phase1-visibility-design.md` 已合）
- 判据：`docs/discovery/qa-stage1-acceptance.md` §1 切片 A（A1–A10）
- 方式：`git archive 6eb84ad` 干净导出 `chat-scratch/.../qa-loom-slice1` + `npm test`；`start-loom.mjs --port 39470 --no-open --trial-dir <scratch> --data-dir <scratch>`（真实 Claude Code 2.1.357 + Codex 0.179.0）；`agent-browser` Chrome headless 实测 DOM/几何/截图；真实双 agent 跨项目同时运行；API 对照 `/api/active-runs` 与 run/session 状态。
- 证据：`docs/discovery/qa-slice1-evidence/`（截图 + 实测 JSON）；原始脚本/数据 `chat-scratch/.../qa-loom-slice1-data/`。

---

## 0. 结论：**PASS**（无 P0/P1；2 条 P3 观察项）

- `npm test`：**203 项 / 202 通过 / 0 失败 / 1 skipped**（既有 POSIX-only `resolveClaudeEntry (posix)`），全绿。
- 真实 Claude Code 与 Codex 均跑通；两个不同项目（Trial Node Cart→Codex、Trial Py Slugify→Claude Code）可同时活跃；Running 分区聚合、字段、点击、隐藏、徽标、实时（~0.1s）、无重复/无陈旧均通过；四视口（含 125%/150% 等效）无横向溢出/遮挡。
- 未发现数据模型变更：merge diff 仅新增 `src/active-runs.js`、改动 runner/server 与前端 UI/CSS、测试/文档/证据；未改 `sessions.js`/`events.js`/`replay.js` schema。

---

## 1. A1–A10 逐条判定

| ID | 判定 | 证据与说明 |
|---|---|---|
| A1 跨项目聚合 | **PASS** | 同时启动 2 个真实 run：Trial Node Cart（Codex，`run_..._925a12ca`，startedAt 07:06:29.748Z）与 Trial Py Slugify（Claude Code，`run_..._5c962829`，07:06:29.864Z）；`/api/active-runs` 返回 2 行；DOM `.running-row` = 2，徽标=2；排序 Codex 在前（startedAt 升序，稳定）。实测见 `both-active-metrics.json` |
| A2 行字段完整准确 | **PASS** | 每行：项目名（`Trial Node Cart` / `Trial Py Slugify`）、会话标题（长标题截断 + title tooltip 全文）、agent+model（`Codex · Default`；`Claude Code · DeepSeek V4.1 Flash 1214 · OpenCode Go`，后于 agent.session 更新为真实模型）、已用时间（0:00→0:01/0:02，逐秒递增）、当前活动一句话（`Starting agent…`→`Connecting to agent…`→`Thinking…`→`Running command…`，来自真实事件）；无 undefined/JSON 泄漏；行高 40px、结构符合 spec |
| A3 实时更新 | **PASS** | 跨视口采样期间 activity 由 `Connecting to agent…` 变 `Thinking…`/`Waiting for your input…`（真实 Codex/Claude 事件驱动）；elapsed 2.1s 间隔从 `0:00`→`0:02`（Claude `0:00`→`0:01`），不回退；~5 轮真实 turn 未出现重复行；SSE `/api/active-runs/events` 推送 snapshot（浏览器不刷新即更新） |
| A4 点击直达 | **PASS** | 在根项目页（当前未打开该会话）真实点击 Running 行：`view` 从 `view-project` 变 `view-session`，`location.hash=#session/ses_20261231070457_449d032c`，项目树自动展开（aria-expanded=true）且触发项目高亮/选中；`session-title-text` 与对应会话一致；不新开标签；node: 之前 5 轮点击也成功进入会话 |
| A5 空态隐藏+徽标 | **PASS** | 初始/全部结束后：`#running-section.hidden=true`、无空标题行/占位、DOM `running-row`=0、徽标文本清空、API `/api/active-runs`=`{"runs":[]}`；结束后 DOM 在终态后 **14ms** 内隐藏（≤2s）；刷新后仍隐藏、无残留；已完成/失败/取消不进入 Running |
| A6 实时跨视图 | **PASS** | 页面停留在项目页/会话页时，通过 API 启动另一项目 run：DOM 出现行 **129ms**（Codex 首次）、双 run 同时出现 **14ms**（第二次测量）；启动/结束均无需刷新；断线/隐藏页有 SSE 失败回退轮询（代码走读 + 页面刷新恢复） |
| A7 陈旧/重入边界 | **PASS** | 刷新后不重复（2 行仍 2 行；结束后 0 行）；服务端 registry 为内存态、per-server 实例、终态/异常 finalize 时 `finish(runId)`（runner 代码走读 + 结束后 `/api/active-runs` 为空）；无已结束/incomplete run 被误显示（只有活跃 run 进入 registry；`run.started` 前不注册、终态即移除） |
| A8 数据模型不变 | **PASS** | `git diff d968b82^1..d968b82 --name-only`：无 `src/sessions.js`、`src/events.js`、`src/run-state.js`、`src/replay.js`；仅有新 `src/active-runs.js`、`runner.js`（feed registry）、`web/server.js`（2 只读 GET/SSE）、前端/样式/测试/文档/证据；`/api/active-runs` snapshot 仅白名单字段（runId/projectId/projectName/sessionId/sessionTitle/agentId/agentDisplayName/model/startedAt/lastActivity），无目录路径/原始命令/工具输出 |
| A9 布局/可达 | **PASS** | 实测 1440×900、1280×800、1024×640(1280@125)、960×640、853×533(1.5x scale)、640×427（含 960@150）：`overflowX=false`；section 固定在侧栏顶部（y=54），rows 40px，`rowOutOfSec=false`；两行 Running 占 111px（≤184 上限），项目树从 y=205 开始无重叠；640×427 侧栏转横向条时 Running 仍完整可见；行是原生 `<button>` 可 focus（`tabIndex=0`），实现支持 ↑/↓ 移动 + Enter 打开；截图 `running-*-two-active.png`；`layout-metrics` 见 `viewports-metrics.json` |
| A10 真实证据 | **PASS** | 真实 Codex（0.179.0）与真实 Claude Code（2.1.357）各多轮真实任务，真实跨项目同时运行截图/DOM/API 记录；证据：`qa-slice1-evidence/{both-active-metrics.json, viewports-metrics.json, running-1440x900-two-active.png, running-1280x800-two-active.png, running-960x640-two-active.png, running-640x427-two-active.png}` |

---

## 2. 问题清单（无 P0/P1；P3 观察项）

**S1-01【P3｜视觉截断】272px 侧栏下 Running 行第二行 meta 在长模型名下被截断（activity 空间被挤压）**
- 位置：`.running-meta` / `.running-activity`（272px 侧栏，row 251px；meta 可用 225px）。
- 现状：实测 `meta.scrollWidth=233 > clientWidth=225`；项目名 max 72 + agent max 120 + activity min 64 + 分隔符总最小宽度 >225；截图 `running-1440x900-two-active.png` 中 Claude 行显示为 `Trial Py Slug... · Claude Code · ...`，当前活动一句话（如 `Thinking…`/`Waiting for your input…`）被压缩或省略，Codex 行活动显示 `Connectin...`。tooltip/row.title 有全量文本。
- 期望：spec 要求第二行包含 project · agent/model · elapsed + current activity 一句话；建议缩短模型标签（如 `Claude Code · DeepSeek V4.1`）、降低 `running-agent` max-width 或把 activity 给更高优先级（项目/模型可 truncate，activity 至少保留可读片段 + ellipsis）。
- 证据：`viewports-metrics.json` 的 `metaClipped`、截图。

**S1-02【P3｜无障碍小瑕疵】Running 隐藏后 `aria-label` 仍保留上次 `Running, N session(s)`**
- 位置：`renderRunningSection` 隐藏分支只清空 badge/list，没有重置 `aria-label`（`#running-section` hidden 时不可见，但属性残留；空态初始为默认 `Running sessions`）。
- 现状：结束隐藏后 `aria-label="Running, 1 session"` 而 hidden=true/无行；不影响视觉/交互；建议隐藏分支重置为默认或删除属性。
- 证据：`qa-jump` 输出 `afterEnd.aria` 与 `afterRefresh`。

**说明/未列为问题**
- 模型显示：Claude 在 agent.session 前短暂显示 `Default` 后更新实际模型；Codex 默认项按 spec 显示 `Default`（由 Codex 配置决定）；与 spec 一致。
- Codex/Claude 启动后即时出现/结束移除分别 92–144ms / 14ms，远优于 ≤2s 要求。

---

## 3. 验收结论
**切片 1（侧栏 Running 分区，issue #8 / PR #16）独立验收：PASS。** 无 P0/P1；S1-01/S1-02 为 P3 体验/可访问性改进建议，可排 backlog，不阻塞合入与后续切片。结论由 lead 写回 issue #8（或本条已附）。
