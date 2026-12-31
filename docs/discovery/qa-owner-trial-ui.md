# BATON 老板试用前 UI 检查（A 段：布局几何 + 八态基线）

- 验收人：qa（独立验收）
- 日期：2026-12-30
- 复核对象：分支 `yobdcdoll/baton-spike-d1d3` 当前最新 `444c740`（**仅 docs 修正空载内存口径；UI 代码与 `45fb9f6` 完全相同**），以 `45fb9f6` 干净导出（`chat-scratch/.../qa-45fb9f6`）运行 Web UI；未改任何代码。
- 方式：`baton serve --provider scripted --script ...`（可复现）+ `agent-browser 0.45.1`（Chrome headless CDP）自动驱动；自写页面几何/对比度/目标尺寸审计脚本逐视口采集；截图基线与原始数据存 `docs/discovery/qa-ui-baseline/`。
- 局限（如实声明）：① 缩放 125%/150% 采用**等效 CSS 视口**模拟（1280×800@125%=1024×640、@150%=853×533；960×640@150%=640×427），未改 Windows 真实 DPI/WebView2 文本缩放；② 中文 IME 为合成 composition 事件 + 中文 fill，不是真人在系统输入法下逐字候选测试；③ Chrome headless 与 Tauri WebView2 同为 Chromium，但 Tauri 壳内未单独截图。

---

## 0. A 段结论（先看）

- **几何整体健康**：12 组视口（1920×1080 / 1440×900 / 1280×800 及各自 125%、150% 等效、960×640 及 125%/150% 等效）下，八态+长文本**全部无横向滚动、无元素重叠、无元素越出视口**；文本换行正常（goal/结果/timeline `word-break` 生效）；Tab 顺序符合 DOM 顺序、输入框/主按钮/历史项 focus 清晰可见；中文 IME 合成测试通过。
- **但有 3 个 P1、3 个 P2、4 个 P3 问题**，其中两个会直接影响老板试用第一印象：① **结果/验证/操作区在常见视口（1280×800、1440×900、960×640）首屏不可见**（结果标题 y≈830，需下滑才看到「验证通过」与「导出 patch」）；② **无「步骤展开」态**（时间线是纯静态 `<li>`，0 个可交互/可聚焦元素，无法展开单步 diff 或改一句重跑，experience.md J5 未实现）；③ **最小窗口 960×640 在 150% 缩放下（CSS 640×427）「开始」主按钮落在首屏外**（y 440–482 > 427）。
- 无 P0 级布局破损（无横向滚动/重叠/遮挡）。A 段问题清单已可直接交 builder；**B 段（真实 LLM 一键试用版 UI 走查 + 补证据复核）待 builder 交付后执行**（截至本报告最新提交无真实 LLM 专用 UI 改动）。

---

## 1. 测试矩阵与八态基线

### 1.1 视口矩阵（12 组，等效 CSS 像素）

| 视口 | 口径 |
|---|---|
| 1920×1080 / 1536×864 / 1280×720 | 1920×1080 @100% / @125% / @150% |
| 1440×900 / 1152×720 / 960×600 | 1440×900 @100% / @125% / @150% |
| 1280×800 / 1024×640 / 853×533 | 1280×800 @100% / @125% / @150% |
| 960×640 / 768×512 / 640×427 | 最小窗口 960×640 @100% / @125% / @150% |

### 1.2 八态截图基线（`docs/discovery/qa-ui-baseline/screens/`）

| 要求态 | 实际可得 | 基线文件（1280×800 / 其他关键视口） | 说明 |
|---|---|---|---|
| 空 | ✅ | `empty-1280x800.png`（另 8 个视口） | 初始空状态、历史为空 |
| 加载 | ⚠️ 勉强 | `loading-1280x800.png`、`history-loading-1280x800.png` | 提交后仅按钮变「准备中…」（禁用、变淡），面板不出现进度句；历史重开显示「载入中…」 |
| 运行中 | ✅ | `running-1280x800.png`、`running-960x640.png`、`running-640x427.png`、`running-retry-1280x800.png` | 含实现者/验证者/handoff/「验证没过，自动再试一次（1/2）」 |
| 步骤展开 | ❌ **不存在** | —（最近似为 running/success 的静态 timeline） | `#timeline` 内 `button/details/summary/a/[aria-expanded]` 数为 0，tabbable=0；点击首项 html 长度前后均 1073、无任何变化；无单步 diff/输出展开，无「改一句再跑/重跑这步」 |
| 成功 | ✅ | `success-1280x800.png`（+`-full`，另 8 视口） | 结果区在 1280×800 首屏之外（见 UI-02） |
| 失败 | ✅ | `failed-1280x800.png`（+`-full`，另 8 视口） | 3 轮验证失败→不谎报+下一步 |
| 取消 | ✅ | `cancelled-1280x800.png`（另 8 视口） | 「已取消」+ 下一步；保留已完成步骤 |
| 历史 | ✅ | `history-1280x800.png`（+full，另 8 视口）、`history-reopen-1280x800.png` | 3 条历史（成功/失败/取消）、点击重开、加载态 |

附：`focus-tab4-1280x800.png`（主按钮 focus 环）、`focus-tab5-1280x800.png`、`longtext-640x427.png`、`longtext-960x640.png`、`ime-1280x800.png`。

原始数据：`docs/discovery/qa-ui-baseline/results.json`（每视口每态指标）；审计脚本 `audit.js`、驱动 `driver.mjs`。

---

## 2. 几何/可达性实测汇总

| 检查项 | 结果 | 证据 |
|---|---|---|
| 横向滚动 | **12 视口 × 7 态全部 `overflowX=false`**（scrollWidth==innerWidth） | results.json 各态；最小 640×427 仍 640 |
| 元素重叠 | 全部 `overlaps=[]`（key 区块/按钮/历史项两两检测） | results.json |
| 元素越出视口横向 | 全部 `offscreen=[]` | results.json |
| 卡片内文本裁切 | 除单行 `#dir` 输入框外，无 `clipped` 文本；timeline/result/verify 输出均换行正常 | `clipped` 仅 `#dir`（长路径，见 UI-09） |
| 主按钮首屏可见 | 960×640@100%、853×533、768×512、1440/1920 及 1280 等均可见；**仅 640×427（=960×640@150%）空页首屏不可见**：`#primary-btn` y=440.8–482 > 427，scrollHeight=702 | `empty-640x427.png`、`longtext-640x427.png` |
| 点击目标 ≥32px | 多数达标：inputs 43.3px、primary 41.3px、secondary（复跑/导出/标记）34px、历史项 62.3px；**`summary`「预算（默认即可）」高 20.1px 不达标**（宽 846） | results.json smallTargets 全态仅此 1 项 |
| 对比度（WCAG AA） | 正常文字（<24px / 非粗体 18.66px）需 ≥4.5：**`.top .sub` 4.40:1**（#6b7484 on #f6f7f9，13px，全页出现）；**取消态 `#run-status` 4.16:1**（#6b7484 on #eef1f5，12.5px）。其余（成功/失败徽章、错误框、muted 提示等）未见 <4.5 | results.json contrastViolations |
| Tab 顺序 | 观察到的循环：`#goal → #dir → #verify → summary(预算) → #primary-btn → 历史项1/2/3 → body → #goal…`，符合 DOM 与视觉顺序，无焦点陷阱，历史项在有空时可达 | results.tabOrder（记录从 dir 开始；完整循环含 goal） |
| Focus 可见 | 输入框/主按钮/次按钮/历史项：`outline: 2px solid rgb(33,86,214), offset 1px`，截图 `focus-tab4` 清晰可见；**`summary` 仅浏览器默认 `1px auto` 黑框**，与其余不一致（见 UI-07） | results.tabOrder、截图 |
| 中文 IME | 合成 compositionstart/update/end + 中文 fill：`#goal` 值保持「中文输入测试」，html lang=zh-CN，无报错 | results.ime；真实系统输入法仍需人工确认 |
| 长文本 | 长中文目标在 640×427 textarea 内纵向滚动，不撑破布局；长目录路径单行输入框内部滚动（scrollWidth 1838 vs 559），页面不溢出 | `longtext-640x427.png`、`longtext-960x640.png` |
| 运行中/取消/失败关键文案 | 运行中：实现者/验证者/handoff/「自动再试一次（1/2）」正常；失败：「任务没有完成」「验证没有通过（共试了 3 轮）」不出现模型「I fixed it」；取消：「已取消」+下一步 | 截图 + 文本审计 |

### 2.1 结果区首屏位置实测（历史重开页，与当次结果页同 DOM 顶部结构）

| 视口 | 结果标题 y | 验证面板 y | 结果操作按钮 y | 结论 |
|---|---|---|---|---|
| 1280×800（成功） | 830 | 896 | 1171 | 结果/验证/操作**全在首屏外**（>800） |
| 1440×900（成功） | 830 | 896 | 1171 | 标题勉强可见，验证面板以下在首屏外 |
| 1920×1080（成功） | 830 | 896 | 1171 | 标题/验证可见，操作按钮仍在首屏外 |
| 960×640（成功） | 830 | 896 | 1171 | 全在首屏外 |
| 640×427（成功） | 943 | 1009 | 1283 | 全在首屏外 |
| 1280×800 / 1440×900 / 1920×1080（失败） | 830 | 921 | 1196 | 失败原因/下一步/验证输出/操作均在首屏外 |

说明：提交后页面停在顶部表单，不自动滚动到结果区；面板头部的「完成/失败」状态徽章在 1280×800 可见（约 y 450），但**验证结论、改动文件、复跑/导出/标记完成按钮都要下滑**才能看到。

---

## 3. A 段问题清单（交 lead 与 builder）

> 严重级别：P0 阻断 / P1 高（影响老板试用主体验或验收判据）/ P2 中 / P3 低。每条含复现、期望 vs 实际、证据；**均只报告，未改代码**。

### P1

**UI-01【P1】无「步骤展开」态；时间线不可交互，无单步 diff/输出查看与纠偏入口**
- 复现：任意运行/成功页（如 `success-1280x800.png`）检查 `#timeline` 的子项；尝试点击任一时间线项。
- 期望：按八态要求与 `docs/experience.md` J5：步骤可展开看实现步 diff / 验证步命令与输出；有「改一句再跑」「重跑这步」。评审要求基线含「步骤展开」态。
- 实际：`#timeline` 内可交互/可聚焦元素 = 0（button/details/summary/a/[aria-expanded]/tabindex 全为 0）；点击第一项前后 DOM html 长度均 1073、无变化；页面只有终态后的「复跑验证/导出 patch/标记完成」，无步骤级展开/重跑。**八态中「步骤展开」无法截图，属功能缺失而非布局问题。**
- 证据：`results.json -> stepExpandProbe`；`success-1280x800.png`。
- 建议：若老板试用只验 C1 最小链路，可由产品明确「步骤展开」延后并改八态清单；否则 builder 需实现步骤可展开（至少展示每步命令/输出/改动）并保证可聚焦、键盘可达。

**UI-02【P1】成功/失败的结果、验证面板与操作按钮在常见视口首屏不可见，且无自动滚动**
- 复现：1280×800 或 960×640 提交任意任务直到终态（成功/失败/取消），页面保持在顶部。
- 期望：终态后用户首屏就能看到「完成，验证通过 / 任务没有完成」、验证结论与主要下一步（至少自动滚动到结果区，或把结果/验证前置、压缩或折叠时间线）。
- 实际：1280×800 成功页结果标题 y=830、验证面板 y=896、复跑/导出/标记 y=1171（均超出 800 视口）；失败页 y=830/921/1196；960×640 更甚；1920×1080 下操作按钮 y=1171 仍不可见。首屏只看到面板头「完成/失败」徽章与时间线尾部，用户需要自行滚动才发现验证输出与操作按钮。
- 证据：`success-1280x800.png`（首屏截到「验证通过（第 3 轮）」为止）、`failed-1280x800.png`、`history-reopen-640x427.png` 与 `empty-640x427.png` 几乎逐像素相同（结果全在首屏外）；§2.1 坐标表。
- 建议：终态后 `result.scrollIntoView()`（尊重 reduced-motion）；或把结果摘要/验证结论提到 panel 头部，时间线默认折叠为「最近 3 条 + 展开全部」；把主操作（导出 patch 等）放到结果区顶部可见。

**UI-03【P1/P2】960×640 最小窗口在 150% 缩放下「开始」主按钮首屏不可见**
- 复现：视口设为 640×427（等价 960×640 窗口 @150% 缩放），打开空状态（或填长目标后）。
- 期望：评审要求「主按钮首屏可见」在最小窗口 + 150% 缩放下也成立。
- 实际：`#primary-btn` y=440.8–482，视口高 427；scrollHeight=702（长目标更长）；空状态首屏看不到提交按钮，需要向下滚动。100% 的 960×640 与 125% 的 768×512 正常（按钮 y≈347 可见）；1280×800@150%（853×533）也正常。
- 证据：`empty-640x427.png`、`longtext-640x427.png`、results.json `empty.640x427.primaryInFirstViewport=false`。
- 建议：窄高视口（max-height: 560px 或 max-width: 680px）压缩顶部间距/卡片 padding、把「开始」与表单操作固定/吸底或移入首屏；至少保证 640×427 空状态下 CTA 可见。

### P2

**UI-04【P2】预算折叠触发器点击目标高度仅 20.1px（<32px）**
- 复现：任意视口测量 `details.budget > summary` rect。
- 期望：所有可交互点击目标 ≥32px（评审明确要求）。
- 实际：`summary "预算（默认即可）"` 高 20.1px（宽 846，全宽可点但垂直命中区仅 20px）；其余按钮/输入/历史项均 ≥32px（secondary 34px、primary 41.3px、inputs 43.3px）。
- 证据：results.json `smallTargets`（全态）。
- 建议：`summary { min-height: 36px; display:flex; align-items:center; padding: 6px 0; }` 或等效。

**UI-05【P2】两处文字对比度低于 WCAG AA 4.5:1**
- 复现：任意页看顶部副标题 `p.sub`；取消态看状态徽章 `#run-status`。
- 期望：正常字号（13px/12.5px）对比度 ≥4.5:1。
- 实际：`p.sub` #6b7484 on #f6f7f9 = **4.40:1**（13px，全页每屏都有）；取消态徽章 #6b7484 on #eef1f5 = **4.16:1**（12.5px）。成功/失败徽章及正文未见不达标。
- 证据：results.json `contrastViolations`（各态均有 p.sub，cancelled 多一条 #run-status）。
- 建议：muted 色加深（如 #5c6575）或提高背景对比；取消状态徽章文字用更深灰/提高底色对比。

**UI-06【P2】终态页的视觉主按钮仍是顶部「开始」，「导出 patch」等结果操作是次要按钮且首屏外，主次层级与 experience.md J6 不符**
- 复现：成功页 1280×800；视觉焦点（蓝色主按钮）是顶部「开始」（新任务），结果区的导出 patch/复跑/标记完成是白底 secondary 且 y=1171 在首屏外。
- 期望：experience.md J6：交付阶段主按钮「导出 patch」；摘要行与验证面板是视觉重点。
- 实际：顶部「开始」保持蓝色主按钮样式；结果操作次要且不可见；摘要/验证在首屏外（与 UI-02 叠加）。用户可能误以为要重新开始而非导出 diff。
- 证据：`success-1280x800.png`、`success-960x640.png`。
- 建议：终态后弱化/隐藏表单主按钮或把「导出 patch」升为主按钮；统一与产品确认 experience.md 当前版本是否仍为验收口径。

### P3

**UI-07【P3】预算 summary 的 focus 样式与其余控件不一致（仅浏览器默认 1px auto 黑框）**
- 复现：Tab 到「预算（默认即可）」。
- 期望：与输入框/按钮一致 2px 品牌蓝 focus-visible 外框，便于键盘用户识别。
- 实际：`summary` computed `outline: 1px auto rgb(16,16,16)`；其他控件 `2px solid rgb(33,86,214), offset 1px`（截图 focus-tab4 清晰）。
- 证据：results.json `tabOrder`。
- 建议：加 `summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; border-radius: 4px; }`。

**UI-08【P3】加载态只有按钮文字「准备中…」，面板无进度句；慢请求无「超过 10 秒」提示**
- 复现：提交任务时网络/接口慢（用延迟 POST 1.8s 复现）。
- 期望：加载态有明确「发生什么」句子（experience.md 状态表：超过 10 秒补一句进展），不只按钮变淡。
- 实际：点击后按钮禁用显示「准备中…」，面板尚未出现；请求返回后才出现「任务已提交/开始处理」。历史重开有「载入中…」状态与 `#run-goal` 占位。
- 证据：`loading-1280x800.png`、`results.json -> states.loading`（statusText 仍为「进行中」/按钮文本「准备中…」）。
- 建议：提交中在面板显示「正在准备任务…」；>10s 追加进展句。

**UI-09【P3】长目录路径在单行输入框内被截断且无省略号/title/复制入口**
- 复现：960×640 / 640×427 填入长路径（或运行后页面回显临时目录）。
- 期望：长文本可完整确认（省略号 + title/复制，或悬停显示全路径）。
- 实际：`#dir` scrollWidth 1838 vs clientWidth 544/395，输入框内不换行、无 `text-overflow: ellipsis`，视觉上路径被硬截断；页面整体无横向滚动、布局不破。
- 证据：`longtext-640x427.png`、`longtext-960x640.png`、results.json `clipped`/`inputClip`。
- 建议：给目录/命令输入加 title 或可展开查看，或只读回显行使用省略号+复制按钮。

**UI-10【P3】成功/失败页时间线较长导致页面高度 1433–1708px；历史列表永远在页面最底部（首屏不可见）**
- 复现：1280×800 成功页 scrollHeight=1433；历史任务在结果/操作之后，首屏看不到「刚完成的任务」历史；页面很长，无回到结果/锚点。
- 期望：信息层级更集中；历史与结果不互相挤压。
- 实际：表单 ~425px + 时间线 max-height 300px + 结果 ~340px + 历史；全页滚动长。纯观察，非阻断。
- 证据：results.json scrollHeight；`success-1280x800-full.png`。

---

## 4. 对照 experience.md 的体验项（与 UI 相关，供 lead 判断是否本期修）

- J5「单步展开 diff / 改一句再跑 / 重跑这步」→ 未实现（UI-01）。
- J6「主按钮导出 patch / 摘要行格式 / diff 按文件折叠」→ 主按钮不符（UI-06），diff 只展示改动文件清单（无内容查看/折叠）。
- 状态表「加载态 >10s 补一句 / 目录外拦截文案 / 弱网恢复」→ 未实现/未走查；`WORKSPACE_ESCAPE` 等在 UI 上的文案仍未实测（上一轮 M3 缺口延续）。
- 体验验收项「点击+输入 ≤5」：按自动化表成功提交 1 次（qa 口径）/ 约 3 次（metrics 口径）；但无真人录屏，仍 PARTIAL；界面本身是单表单+开始按钮，无 approval 打断。
- 体验验收项「首屏主按钮数=1」：空状态满足（仅「开始」一个 `.primary`）；终态页顶部仍一个 `.primary`（开始）——满足数量但语义与 J6 不符。
- 体验验收项「内部术语 0 处」：页面文本未见 token/prompt/DAG/agent loop；通过。
- 中文 IME：合成测试通过；**建议老板试用前由真人在 Windows 中文输入法下实际打字确认**（光标/候选框不被遮挡；textarea 正常）。

---

## 5. A 段交付物与复现

- 报告：`docs/discovery/qa-owner-trial-ui.md`（本文件）
- 基线：`docs/discovery/qa-ui-baseline/screens/*.png`（62 个文件含各态各视口 + full）、`results.json`、`audit.js`、`driver.mjs`
- 复现思路：干净导出 45fb9f6/444c740（UI 相同）→ 启 `baton serve --provider scripted --script experiments/hero-flow/web-scripts/{retry,fail,cancel}.json --port ... --data-dir <temp>` → 按 `driver.mjs` 视口矩阵驱动（或直接看 `qa-ui-baseline/results.json`）。
- 证据分级：几何/对比度/目标/位置 = **实测**；截图 = **实测**；IME = 合成事件实测、真人输入法 **未知**；Windows 真实 125%/150% DPI 下的字体渲染/WebView2 缩放 = **未实测**（用等效 CSS 视口模拟）。

---

## 6. B 段（待 builder 交付真实 LLM 一键试用版后执行）

截至 2026-12-30，分支最新提交为 `444c740`（仅修正空载内存文档），**未见 builder 交付「真实 LLM 一键试用版」**，故 B 段尚未开始。待交付后更新本节并复核：
1. 真实 LLM（非 scripted）UI 走查：成功 / 失败重试 / 失败 / 取消 / 历史 / 复跑 / 导出 / 标记完成；真实 LLM 的 UI 录屏 + 真人操作计数 + TTFV 截帧；
2. 上一轮 `qa-d10-d12-acceptance.md` 中 PARTIAL 项（A1/A4/A5/A6/A7/M2/M3/E1）是否关闭、哪些升 PASS、剩余什么；
3. 本文件 A 段问题（UI-01..UI-10）修复复核（重点 UI-01/02/03/04/05）；
4. 三份活文档 problem/experience/metrics 入库与文档闸门状态；
5. 更新最终验收结论。
