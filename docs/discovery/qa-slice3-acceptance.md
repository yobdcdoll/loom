# LOOM 切片 3 独立验收：页面骨架（48px rail + 272 sidebar）+ 看板 + 侧栏最小搜索（issue #8 / PR #30，main `bcfccec` / `0.0.17`）

- 验收人：qa（独立验收，只读，不改业务代码）
- 日期：2026-12-31
- 对象：`bcfccec`（slice 3 合入；VERSION `0.0.17`，PR #30 关联 issue #8）。按 `docs/discovery/qa-stage1-acceptance.md` 切片 3 判据 B1–B16 与 `docs/design/phase1-visibility-design.md` §3/§4/§9（D1/D4/D5/D6/D7/D8/D11/D14/D18）独立实测。
- 方式：`git archive bcfccec` 干净导出到 `chat-scratch/.../qa-loom-slice3`（复制 `node_modules`）→ `npm test`；`bin/loom.js serve` 起独立服务：
  - 真实数据 `qa-loom-slice2-data/data`（39480）：真实 Claude Code 2.1.357 会话 `ses_20261231073906_b4608e7e`（S2 Claude Project）与真实 Codex 0.179.0 会话 `ses_20261231073906_432462e6`（S2 Codex Project），2 个项目；
  - 合成数据 `qa-loom-slice2-synth-data`（39481）：idle（未跑）、done succeeded/failed/cancelled/incomplete、legacy、大输出等 8 个会话，含未知字段 `futureTop`、`futureField` 标记；
  - 性能夹具 `qa-loom-slice3-boardperf2`（100 个带真实 run 的会话）、`qa-loom-slice3-boardperf`（520 个空会话）。
- 实测手段：直接 HTTP/API 检查（`api-results.json`）、`agent-browser` 真实浏览器走查/截图/量尺（`ui-results.json`）、真实 Claude/Codex turn 的看板流转、真实后台标签页可见性测试、`git`/文件级未知字段核对。
- 证据：`docs/discovery/qa-slice3-evidence/`（20 张截图 + `api-results.json` + `ui-results.json` + 2 个 `perf-*.json`）；原始数据/脚本在 scratch `qa-loom-slice3`、`qa-s3-tools`。

---

## 0. 结论：**PARTIAL（无 P0/P1；P2 缺陷 3 个、P3 5 个；骨架/看板主体通过）**

- `npm test`（干净导出）：**249 项 / 248 通过 / 0 失败 / 1 skipped**。注：干净导出后首跑曾出现 1 次断言失败（`actual: 1, expected: 0`，未保存堆栈），随后复跑全绿；与切片 4 F4-04 同类瞬态观察项，非本次判定依据（main 0.0.19 已另修 Windows lock 竞争，见 PR #33）。
- 骨架/看板核心全部可用：48px rail（20px 图标、tooltip、active tick、隐藏 `#rail-bots/#rail-rooms`）、Sessions↔Board 切换与刷新持久化、272px 侧栏折叠+记忆、侧栏客户端搜索（`/` 聚焦、Esc 清空、无匹配空态+Clear、恢复展开）、Board 四列 Active·Idle·Done·Closed 顺序/计数/徽标（Failed/Stopped/Incomplete 留 Done）、卡片字段与 tooltip、缺 tokens 显示 `—`、无拖拽、无进度条/百分比、`GET /api/board` 只读 405/字段白名单/`?projectId`/500 上限+truncated、Close/Reopen 幂等与重启持久化、Active 不带 `stop` 关闭 409 `SESSION_RUNNING`、真实后台标签页隐藏暂停轮询+恢复立即刷新、4 视口无整页横向溢出、真实 Claude/Codex 会话流转。
- **阻塞 PASS 的 P2**：
  1. **F3-01**：真实 Claude 会话在 Bash 工具执行中，`Stop and close` / cancel 后 run 实际终止耗时 **5.78–5.93s**（> 判据 ≤3s）；关闭瞬间卡片已进 Closed 且 Active=0，但 rail Running 徽标与侧栏 Running 行仍显示 1 约 6s（状态短暂不一致）。Codex 取消仅 162ms，为 Claude adapter/运行器侧问题。
  2. **F3-02**：看板 Active 卡 context 估算文案为 `≈ 22.1k (~ est.)`，不符合 D8/B5 规定文案 `≈ 42k tokens in context (estimate)`（缺 `tokens in context` 与精确 `(estimate)`；与切片 2 transcript 已用正确文案不一致）。
  3. **F3-03**：Board 项目过滤器未与侧栏项目选择联动（选侧栏 S2 Claude Project 后回看板仍停留在手动选的 S2 Codex Project 且只显示 Codex 卡），与 B10 / 设计 §4.3 不符。
- **P3**：F3-04 卡片菜单缺设计 §4.6 的 `Preview transcript` / `Export patch`；F3-05 Board 搜索词不持久化（设计 §3.8 `loom.ui.board` 含 query）；F3-06 侧栏折叠后为 48px rail（整体隐藏 sidebar），非 56px 图标条；F3-07 两个搜索框 placeholder 对比度 3.30:1（暗）/3.61:1（亮）低于 4.5:1；F3-08 100 会话含真实 run 首次冷请求 57–81ms 超过 50ms 目标（热 5–6ms）；F3-09 干净导出首跑一次瞬态断言失败。

---

## 1. B1–B16 判定

| ID | 判定 | 证据与说明 |
|---|---|---|
| B1 48px rail（D11） | **PASS**（含 P3 F3-06） | 实测 `#rail` 宽 48、`#rail-sessions/#rail-board/#sidebar-toggle/#settings-btn` 均 36×36 命中区、SVG 图标 20×20、`title`/`aria-label` 齐全（`LOOM / Sessions / Board / Running, N sessions / Collapse sidebar / Settings`）；`#rail-bots/#rail-rooms` 为 `hidden` + `data-reserved="issue-9"` 不可见；当前项 `--bg-selected` + 2px accent tick（computed `rgb(208,138,75)`，active 16.13:1）；侧栏 272px；`#sidebar-toggle` 折叠/展开、`aria-expanded` 切换、`loom.ui.sidebarCollapsed=1` 刷新后保持；Add project（`＋ Add`）与 Settings（rail 齿轮打开 `#settings-dialog`）可达。P3：折叠后 sidebar 整体隐藏，仅余 48px rail（非 56px 图标条，见 F3-06）。 |
| B2 Board 入口/视图切换 | **PASS** | 点 `#rail-board` → `#view-board` 为主区 view（非 modal）、`#hash=#board`、`loom.ui.view=board`；仅 center 切换，侧栏树与 Running 保持；返回 Sessions 恢复原 project/session（打开过 session 后回 Sessions 恢复该会话）；Board 时 `#right-panel.hidden=true`、display:none；刷新保持 Board；`#hash` 合理。真实 Active 时 rail Running 点击从 Board 跳回 Sessions 并聚焦侧栏 Running 行（`runningRows[0].focused=true`）。 |
| B3 四列与精确顺序（D1） | **PASS** | 合成数据四列从左到右 `Active(0) · Idle(1) · Done(7) · Closed(0)`；每列计数；状态互斥且由服务端派生（`state/statusBadge` 单一来源）；Idle=未开始（`Not started`）；Done 含 `Completed/Failed/Stopped/Incomplete`（实测 `ses_s2_failed→Failed`、`ses_s2_cancel→Stopped`、`ses_s2_incomplete→Incomplete`）；Closed 仅显式 `closedAt`；列内按最后活动倒序（Title 排序可切）；`draggable=false` 且无 drag 处理器；`Waiting for you` 未渲染（D18 休眠，无文本推断）。真实 Active 时 Board Active 计数 1 = rail Running 1 = 侧栏 Running 1（`ui-results.json`；Stop and close 后 ~6s 窗口不一致见 F3-01）。 |
| B4 卡片字段（D8） | **PASS**（含 P3 观察） | 逐卡核对：标题+徽标、`project · agent · model`（真实 Claude：`S2 Claude Project · Claude Code · DeepSeek V4.1 Flash 1214 · OpenCode Go`；Codex：`S2 Codex Project · Codex · Default`）、相对时间 · elapsed · 累计 tokens（`57s · 132.2k tokens`、`58s · 201.4k tokens`）；缺失 tokens 显示 `—`（tooltip `The agent did not report token usage.`），从不显示 0；elapsed tooltip `Cumulative elapsed across finished turns`；无 `undefined/NaN`；长标题 CSS 截断+`title` 全文；Active 卡另显活动（`Starting agent… / Connecting to agent… / Running command…`）与 `0:00→0:33` 实时计时；卡 open 按钮 243×86、菜单按钮 32×32；键盘 focus ring（`rgb(11,12,14) 0 0 0 2px, rgba(208,138,75,.65) 0 0 0 4px`）、Enter 开卡/开菜单、Tab+Enter 激活菜单项实测可用。观察：1280/1440 侧栏展开时卡片宽 223–263px，超长标题（`Create a file named…`）仅显示约 10–15 字符（有意截断，tooltip 可读），建议后续收紧徽标/菜单占位或允许两行。 |
| B5 Context usage 诚实（D8） | **PARTIAL**（**F3-02 P2**） | 仅文本、仅在 Active 卡出现（Done/Idle/Closed 无 `.board-card-context`），无进度条/百分比/分母（`#view-board progress/[role=progressbar]`=0；`src/` 全局 grep 无 context 百分比/进度可视化）；未报告 usage 时元素不渲染（不猜）；真实 Claude Active 卡实测 `≈ 22.1k (~ est.)`、`≈ 44.5k (~ est.)`；hover/aria 说明 `Estimate from the last reported request input tokens… no exact percentage is available.`。**文案不符 D8/B5**：规定 `≈ 42k tokens in context (estimate)`（`≈` 与精确 `(estimate)` 均在）；当前写成 `(~ est.)` 且无 `tokens in context`；切片 2 `src/transcript.js` 已是正确格式，两处不一致。 |
| B6 状态流转矩阵 | **PASS**（2 格 unknown） | 实测：Idle 显示 `Not started`；Done→Active（真实 Claude 会话在 Done 后发 followup Turn 4，看板 302ms 内出现在 Active，`Running` + 活动 + 实时计时 + context）；Active→Done 成功（Turn 4 完成，`Completed`，累计 `57s · 132.2k tokens`）；Active→Done 停止（Stop and close 后取消，Reopen 后 `Done · Stopped`，Turn 5 显示 `Stopped · worked for 32s · No changes · 1 command` 与 `You stopped the task; any changes and output remain.`）；失败/停止/incomplete 留 Done 正确徽标（合成）；无自动 close；无 Waiting。**未 live 实测**：Idle→Active（新会话起跑，切片 1 已覆盖 Running）、排队消息自动接续下一轮「不闪 Done」（仅 `test/board*.test.js` 覆盖派生逻辑，标 unknown）。 |
| B7 Close/Reopen 闭环（D3/D6） | **PARTIAL**（**F3-01 P2**） | Close/Reopen 主流程通过：Done 卡菜单 `Close` → 确认框 `Close session?` / `Close this session? It moves to Closed and leaves the sidebar; you can reopen it anytime.` / `Cancel`+`Close`（初始焦点 Cancel）→ `Session closed.`；Closed 列卡徽标 `Closed`；侧栏该会话隐藏（项目下 `No sessions yet`）；刷新后 Closed 保持；Reopen（无确认）→ `Session reopened.`，回 Done 且恢复 `Completed` 徽标，侧栏恢复该会话；重启服务后 Closed 仍保持（合成 `ses_s2_legacy` 关→杀进程→重启：`closed:1`、`closedAt` 不变）；idempotent close 保留首个 `closedAt`、reopen 幂等；无 `archived` 字段。Active 不带 stop 关闭 → 409 `SESSION_RUNNING` + `activeRunId` 匹配；Stop and close 确认文案 `Stop and close?` / `Stop the running turn and close this session? Partial output and changes are kept.` / `Stop and close` 正确，卡片 159ms 进 Closed。**但**：真实 Claude 在 Bash `sleep` 工具运行中，点击确认到 run 真正 `cancelled` 耗时 **5932ms**（closedAt 151ms；+1.2s 时 rail Running 仍为 1）；独立 API 复测取消耗时 **5783ms**（`cancel` 202 立即返回 `cancelling`，到终态 5.78s）；均超过「≤3s」判据；期间 Board Active=0/Closed=1 而 rail/侧栏 Running 仍计 1（同一根因）。Codex 取消仅 162ms（API）。 |
| B8 数据兼容/API | **PASS** | 旧 `sessions.json`（无 `closedAt`、含 legacy 会话）正常加载并显示 Done·Completed；`closedAt` 校验/非法 close 请求 400 `INVALID_STOP`；未知会话 close/reopen 404 `SESSION_NOT_FOUND`；旧 run 正常；未知字段保留：`futureTop={keep:true}`、`ses_s2_empty.futureField={a:1}` 经 close/reopen/重启仍在磁盘（`api-results.json`）；不静默清空 store；`GET /api/board` 只读：POST/PUT/DELETE/PATCH 均 405 `METHOD_NOT_ALLOWED`；`?projectId=prj_s2_synth` 8 卡/未知 0 卡；520 会话 → 500 卡 + `limit:500` + `truncated:true`；卡片字段白名单 21 键，无 `goal/command/output/patch/prompt/transcript` 泄露（`forbiddenKeys=[]`）。 |
| B9 侧栏最小搜索（D5） | **PASS** | 纯客户端（输入处理只更新 `state.sidebarQuery`+`renderProjectTree`，无搜索请求/无后端搜索端点）；大小写不敏感（`LEGACY`→Legacy Session；`failed`→Failed Session）；项目名命中显示其全部会话；命中项目自动展开、非命中隐藏；无匹配显示 `No projects or sessions match.` + `Clear filter`，点击后恢复全部 8 会话并回焦搜索框；Esc 清空并保留焦点；清空后恢复原折叠状态（先折叠项目→搜 `LEGACY` 自动展开 1 行→Esc 后恢复折叠）；`/` 聚焦（真实按键 `key="/"`：BODY→`#sidebar-search` 聚焦且未输入 `/`）；在输入框内按 `/` 正常输入字面 `/` 不抢焦点；Running 行与键盘不受影响；中文与英文共用 `toLowerCase().includes` 子串逻辑（无中文夹具，代码走读）。 |
| B10 Board 搜索/排序/过滤（D4） | **PARTIAL**（**F3-03 P2**、**F3-05 P3**） | 通过部分：搜索 title/project/agent（`failed`→仅 Failed Session，各列计数 `0/0/1/0`、空列 `No matching sessions.`；`claude code`→仅 Claude 会话；`codex` 等）；无匹配 `No sessions match.` + `Clear search and filters` 可一键清 query+projectFilter；Esc 清空保留焦点；Board 上 `/` 聚焦 board-search；排序 `Last activity`/`Title (A–Z)` 实测切 Title 后 Done 列顺序 `<b>Synth</b> Session → Cancelled → Failed → Huge Normal → Huge Pure-letter → Incomplete → Legacy`，`loom.ui.board` 记录 `sort`；项目过滤 `All projects / S2 Codex Project / S2 Claude Project` 选 Codex→仅 1 卡、各列计数更新、刷新后过滤保持。**缺陷**：侧栏选中 `S2 Claude Project` 后回 Board，过滤器仍为 `S2 Codex Project` 且仅显示 Codex 卡（无联动，F3-03）；搜索词不写入 `loom.ui.board`，刷新后 query 清空（F3-05）；列数 ≥2 故「仅一项隐藏排序」不适用。 |
| B11 实时/轮询（D14） | **PASS**（Stop and close 窗口见 F3-01） | 可见时 `/api/board` 每 2s 轮询（实测 t=205,2200,4726,6727,8732…ms 间隔 2s）；真实后台标签页（新建 about:blank 标签并停留 12.2s）：`visibilitychange hidden=true` 期间 **0 次** `/api/board`、`/api/active-runs`、sessions 请求；切回可见 t=12233ms 立即并发 `/api/board`+`/api/active-runs`+2 个 sessions 请求（恢复补齐，不等待 2s）；另用 `document.hidden` 覆盖独立验证隐藏 5.2s 0 请求、恢复 0ms 立即刷新。真实 Claude Active 出现延迟 302ms（turn POST 到 Active 卡出现），rail Running 经 SSE 205ms；Active→Done 在下一次 2s 轮询可见；与侧栏 Running 计数一致（正常状态）；服务重启从磁盘恢复；无重复/幽灵卡。 |
| B12 布局/响应/可达 | **PASS**（含 P3 F3-07） | 四视口量尺（`ui-results.json`）：1440×900 grid 4 列 263px、无溢出；1280×800 grid 4 列 223px、无溢出；960×640 转横向滚动条（`display:flex`、列 240、scrollW 1020/clientW 640）整页无溢出；640×800 `shell-body` 纵向：rail 48×800 居左、sidebar 顶部条 592×179、Board 592×621，内部横向滚动、无整页溢出，3 控件单行放下（177/197/177px）。控件尺寸：rail 36×36、Board select/input 高 32、卡菜单 32×32、会话面板 toggle 28×28；focus ring 可见（卡、菜单项 outline 2px accent、rail/输入 focus ring）；键盘可达（Tab/Enter/Space、菜单项）；新增文案全英文。对比度：暗色正文/徽标 4.81–16.7:1（Completed 7.76、Failed 6.23、Incomplete 7.37、Not started 6.74、rail inactive 5.39）；亮色 4.97–17.61:1；**唯一不达标**：两处搜索框 placeholder `#6A6E76` 13px 对输入底 3.30:1（暗）/3.61:1（亮）（F3-07）。 |
| B13 旧数据/回归 | **PASS** | 旧 v0/legacy 会话显示正常；真实 Claude/Codex 会话看板/会话页正常；会话页回归：breadcrumb `S2 Claude Project / Create a file…`、`#session-view-slot` 隐藏（`data-reserved="slice-5"`）、右面板默认关闭、Ctrl+B/按钮打开 400px（tabs `Files/Diff/Preview/Transcript`）后 composer 仍可见（672×134，无整页溢出）、Board 隐藏面板；Export patch 按钮存在；停止后 Turn 5 部分内容保留；`npm test` 249/248/1（新测试 `board*.test.js` 4 个文件）；版本 0.0.16→0.0.17（+1）。 |
| B14 真实证据 | **PASS** | 真实 Claude：Done 初始（04）→ followup Active（05：`Running`、`Running command…`、`0:20`、`≈ 22.1k (~ est.)`）→ Completed（06：`57s · 132.2k tokens`）→ 新 run Stop and close（07/08）→ Closed（09）→ Reopen 后会话页 Turn 5 Stopped 保留（10）→ Done·Stopped（11）→ 再次 followup 完成后 Done·Completed。真实 Codex：Done·Completed 卡（04/06）→ 卡菜单 Close 确认（12）→ Closed + 侧栏隐藏 + 刷新保持 → Reopen 回 Done·Completed；Codex Active 经 API 实测（`state:active/statusBadge:running/currentActivity:Starting agent…/lastRequestContextTokens:116972`）并验证 409；UI 未单独截到 Codex Active 卡截图（如实标注）。四视口截图 13-*，亮色截图 14；合成看板/空态/侧栏搜索空态 01–03。 |
| B15 语言/文案 | **PASS** | 所有新增 copy 为英文：列名 `Active/Idle/Done/Closed`、徽标 `Running/Completed/Failed/Stopped/Incomplete/Not started/Closed`、空态 `Nothing running. / No sessions waiting. / No finished sessions yet. / No closed sessions. / No sessions match. / No projects or sessions match.`、确认与状态文案（见 B7）、菜单 `Open/View diff/Stop/Stop and close/Close/Reopen`、错误 toast `This session is still running…`；UI 不暴露内部错误码；无中文残留。context 估算文案偏差记入 F3-02（B5）。 |
| B16 设计文档对齐 | **PARTIAL** | 对齐：D1 列顺序、D3 Stop and close、D6 仅 `closedAt`、D7 失败/停止/incomplete 留 Done、D11 48px rail（collapse 实现为 48px rail，见 F3-06）、D14 2s 轮询+hidden 暂停、D18 不推断 Waiting、§4.1 派生列/边界、§4.2 卡字段、§4.4 API、§3.8 键名 `loom.ui.view`/`loom.ui.sidebarCollapsed`/`loom.ui.board`。偏差：D8 context 文案（F3-02）、§4.3/§4.6 卡菜单缺 `Preview transcript`/`Export patch`（F3-04）、§4.3 侧栏项目选择联动过滤（F3-03）、§3.8 `loom.ui.board` 未含/未持久化 `query`（F3-05）、§3.3 折叠至 56px 图标条（F3-06）、§4.2 冷性能 50ms 目标（F3-08）。 |

---

## 2. 问题清单

**F3-01【P2｜功能/数据一致性】真实 Claude 会话 Stop and close / cancel 后 run 终止耗时 5.78–5.93s（> ≤3s 判据），关闭瞬间 Board 与 rail/侧栏 Running 状态不一致约 6s**
- 位置：Claude 运行器取消路径（`src/runner.js` / Claude adapter abort；服务端 `handleCloseSession` 已立即写入 `closedAt` 并返回，取消由 hub 异步完成）；前端 `rail-running`/侧栏 Running 读 `activeRuns`（SSE），Board 卡按 `closedAt` 优先派生为 Closed。
- 复现 A（UI）：真实 Claude 会话发起 turn「Use the Bash tool to run: sleep 20; echo BOARD_STOP_CLOSE…」→ 看板 Active 卡出现（`Running command…`）→ 卡菜单 `Stop and close` → 确认框点 `Stop and close`。结果：+151ms 写入 `closedAt`，+159ms Closed 卡出现、状态条 `Stopped the running turn and closed the session.`；但 +1.2s 时 `#rail-running` 仍 `hidden=false count=1`、侧栏 Running 仍在，直到 run 在点击后 **5932ms** 变 `cancelled`（`startedAt 09:04:38.142Z → endedAt 09:05:10.301Z`）才消失；Turn 5 时长记为 32s。
- 复现 B（API，独立复测）：对真实 Claude 会话发 turn（Bash `sleep 30`），9.02s 后 `POST /api/runs/:id/cancel` → 202 `cancelling`（93ms 内）；run 到 `cancelled` 终态耗时 **5783ms**（`durationMs 14700`）；对照真实 Codex 同法取消 **162ms** 到 `cancelled`。即非网络/关闭逻辑，而是 Claude run 取消时未及时终止正在运行的 Bash 工具/子进程（固定约 5.8s，疑似等待中断超时后强杀）。
- 影响：违反判据 B7「Stop and close … stops within ≤ 3 s」；用户在 6s 窗口内看到卡片已 Closed/Active=0、Running 徽标仍为 1，可能误以为未停止而重复操作；期间后台命令继续耗资源。
- 建议：Claude 运行器在收到 cancel/close 时主动终止当前工具子进程（kill 进程树）并尽快产出 `run.cancelled`；或至少统一 Board 与 Running 的派生口径（停止中窗口的处理需与设计 §4.1「Active 包含 stopping 窗口」一致）；补一条真实/脚本化长工具取消 ≤3s 的回归测试。
- 证据：`ui-results.json` `closeReopenUI.stopAndCloseActive`、`claudeCancelLatencyWhileBashTool`；截图 `07`–`10`；`api-results.json` `activeClose409`（Codex 取消 162ms/93ms 响应）。

**F3-02【P2｜文案/诚实性】Active 卡 context 估算文案不符 D8/B5：`≈ 22.1k (~ est.)`，应为 `≈ 42k tokens in context (estimate)`**
- 位置：`src/web/public/board-model.js` `formatContextEstimate()` 返回 `` `≈ ${formatTokenCount(n)} (~ est.)` ``（注释亦写 `~ est.`）；切片 2 `src/transcript.js` 同函数已是 `` `≈ ${n} tokens in context (estimate)` ``。
- 复现：真实 Claude 会话 Active 卡 → `.board-card-context` 文本 `≈ 22.1k (~ est.)` / `≈ 44.5k (~ est.)`；hover aria 补充说明存在，但可见文本既无 `tokens in context` 也无精确 `(estimate)`。
- 影响：违反 owner 决策 D8/B5（`≈` + `(estimate)` 必须均在）且与 transcript 文案不一致，用户看到缩写 `~ est.` 不如规定文案明确。
- 建议：改为与 `transcript.js` 一致 `≈ 22.1k tokens in context (estimate)`（或共享同一 helper），同步更新 `BOARD_COPY`/测试。
- 证据：`ui-results.json` `boardModel.contextEstimateTextObserved`；截图 `05`/`07`；`src/web/public/board-model.js:109-116`。

**F3-03【P2｜功能/规格】Board 项目过滤器不与侧栏项目选择联动**
- 位置：`src/web/public/app.js` `state.board.projectFilter` 仅在 `#board-project-filter` change / `clearBoardFilters` / 启动读取 `loom.ui.board` 时更新；`selectProject()` 未同步；设计 §4.3「choosing a project filters；sidebar project click syncs filter unless the user manually picked（manual choice wins until the sidebar selection changes）」。
- 复现：Board 下拉选 `S2 Codex Project`（保存 `loom.ui.board.projectFilter=prj_1798702746324_955ffcc0`）→ rail Sessions → 侧栏点击 `S2 Claude Project`（`loom.selectedProject=prj_1798702746319_1ee3d4b5`，视图 project）→ rail Board：过滤器仍 `S2 Codex Project`，只显示 Codex 1 张卡；侧栏选中与看板过滤内容矛盾。
- 影响：违反 B10 与设计 §4.3；用户从侧栏切项目后误以为该项目的会话丢失。
- 建议：侧栏项目选择变化时（未手动改下拉或按下拉手选优先直到侧栏变化规则）同步 `state.board.projectFilter`，并保存/重绘；补 UI 测试。
- 证据：`ui-results.json` `boardSearchSortFilter.sidebarProjectSelectionSyncsBoardFilter=false` + 上下文值。

**F3-04【P3｜设计对齐】Board 卡片菜单缺 `Preview transcript`、`Export patch`（设计 §4.3/§4.6）**
- 现状：Active 菜单 `Open/View diff/Stop/Stop and close`；Done 菜单 `Open/View diff/Close`；Closed 菜单 `Open/View diff/Reopen`。设计 §4.6「menu actions per state (Open / Preview transcript / Export patch / Stop / Close / Stop and close / Reopen / View diff) work」，且 §4.3 要求 Closed 会话也可从看板 Preview/Export transcript。当前仅能从会话页顶栏/右面板 Transcript 触达。
- 建议：至少为 Done/Closed 卡补 `Preview transcript`、`Export patch` 菜单项（复用现有入口）；或在设计与判据中明确 v0 范围。

**F3-05【P3｜规格】Board 搜索词未按设计记忆**
- 现状：`saveBoardPrefs`/`normalizeBoardPrefs` 只保留 `projectFilter`、`sort`；输入 `claude` 后 `localStorage['loom.ui.board'] = {"projectFilter":"all","sort":"activity"}`；刷新后 `#board-search` 为空、恢复 2 卡。设计 §3.8 `loom.ui.board = { projectFilter, sort, query }`；B10「状态按设计记忆」。
- 建议：持久化 `query`（或明确设计改为不持久化并回写文档）。

**F3-06【P3｜规格措辞】侧栏折叠为整体隐藏（仅 48px rail），非 56px 图标条**
- 现状：`applySidebarCollapsed` 设 `sidebar.hidden=true`；折叠后 Board x=48、rail 宽 48；非设计 §3.3/§3.6「collapsible to 56 / <960 collapses to 56 icon strip」。D11 推荐 (a)「48 rail, collapse toggle only」可解释为当前实现；功能（收起、记忆、展开、键盘可达）正常。建议统一文案/设计说明，或在需要时实现 56px 图标条。

**F3-07【P3｜可达/对比度】侧栏与看板搜索框 placeholder 对比度 3.30:1（暗）/3.61:1（亮）低于 AA 4.5:1**
- 现状：`--text-placeholder:#6A6E76`，13px 正常字重，输入底 `rgb(27,29,33)`（暗）/`rgb(246,247,248)`（亮）；实测 `getComputedStyle(::placeholder)`。其余看板/rail/徽标/正文均 ≥4.5:1（暗色最低 4.81，亮色最低 4.97）。placeholder 是搜索框唯一可见提示（另有 sr-only/aria-label）。
- 建议：将 placeholder 色提高至 ≥4.5:1（如接近 `--text-muted` 或略暗于正文）。

**F3-08【P3｜性能】100 会话（真实 run）首次冷请求 `/api/board` 57–81ms，高于设计 50ms 目标**
- 实测（`perf-qa-loom-slice3-boardperf2.json`）：100 会话/100 run、57,261 bytes：冷 81.16ms（早先同夹具一次 56.95ms），热 5.06–5.71ms；520 会话空 run（`perf-qa-loom-slice3-boardperf.json`）：返回 500 卡（`limit:500, truncated:true`）冷 35.05ms、热 4.37–6.16ms、261,012 bytes。轮询热路径很快；冷启动首次略超目标，建议预热 summary cache 或接受为 P3。

**F3-09【P3｜验证/瞬态】干净导出首跑 `npm test` 一次断言失败未复现**
- 现象同切片 4 F4-04：首跑 `actual: 1, expected: 0`，未保存堆栈；随后复跑 249/248/1 全绿。main 0.0.19 的 PR #33 已针对 Windows sessions lock 瞬态竞争做加固，本观察保留供 lead 判断是否已覆盖。

**观察（非问题）**
- 1280/1440 默认展开侧栏时 Done 卡宽 223–263px，长标题仅显示前 10–15 字符（tooltip 全文）；可读性可后续优化（例如徽标移到第二行或标题两行）。
- `Stop and close` 后累计 elapsed/tokens 包含被取消 run 的完整时长/已报告 usage（Turn 5 +32s / +45.5k tokens；Turn 6 +14.7s / +23k tokens）；与「finished turns」定义一致，但取消 run 计入累计值建议在产品口径确认（标 unknown）。
- Codex context 估算取 `lastRequestContextTokens=116972`（含 cached input），Active 卡应显示 `≈ 117k (~ est.)`（文案问题同 F3-02）。
- 合成会话标题含 `<b>Synth</b>` 按纯文本渲染（title 使用 textContent，无 HTML 注入）。
- 关闭/重开期间修正了测试脚本自身的 fetch 包装器导致 inFlight 卡死（非产品缺陷，已用干净 reload 复测）；所有记录数据来自修复后的干净页面/直接 API。

---

## 3. 结论与建议

**切片 3（页面骨架 + 看板 + 侧栏搜索，PR #30，main `bcfccec` / `0.0.17`）：PARTIAL。** 骨架、看板四列派生/字段/徽标、只读 API、搜索/排序/过滤（除联动）、Close/Reopen 幂等与重启持久化、真实后台标签页轮询暂停/恢复、四视口布局与真实 Claude/Codex 流转主体均通过，无 P0/P1。阻塞 PASS 的为 3 个 P2：**F3-01（Claude 运行中 Stop and close/cancel 终止 5.8–5.9s > 3s，且约 6s 内 Board 与 Running 计数不一致）**、**F3-02（Active 卡 context 文案不符 D8/B5）**、**F3-03（Board 项目过滤未与侧栏选择联动）**；另 F3-04 为设计 §4.6 菜单项缺失。修复 F3-01/02/03（并建议顺手补 F3-04、F3-05、F3-07）后 qa 复测即可升 PASS；F3-06/F3-08/F3-09 可排 backlog/由 lead 裁定口径。

**给 lead 的待决**：① F3-01 的取消延迟属 Claude adapter/运行器行为，请确认由 builder 在运行器侧修（推荐）还是调整 ≤3s 判据；② F3-06 折叠到 48px rail 是否按 D11(a) 接受；③ 取消 run 是否计入累计 elapsed/tokens（当前计入）。
