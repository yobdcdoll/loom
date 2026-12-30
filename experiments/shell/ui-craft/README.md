# BATON 第二轮 UI 工艺化（深色近单色，对齐 T3 / Orca）— before / after 证据

日期：2026-12-30。worktree `D:/workspace/orca-workspace/baton/baton-spike-d1d3`（分支 `yobdcdoll/baton-spike-d1d3`；before = `b4de4f4`，after = 本轮本地 commit）。
规范输入：`D:/workspace/baton/docs/ui-craft.md`（第二轮定稿，main `e52b5c1`，285 行，深色默认为主规范）。范围：只改表现层（`src/web/public/{index.html,styles.css,app.js,markdown.js}` + 本地字体/OFL 资产 + 静态资产 MIME/白名单 + 测试断言同步 + 文档）；不改后端流程、数据模型、API、事件；零新依赖。

## 0. 方向与前提

- 产品第二轮 `ui-craft.md` 最终定稿为**深色默认近单色**（画布 `#0B0C0E` / 左栏 `#101113` / 表面 `#15161A` / 表面 2 `#1B1D21` / 浮层选中 `#1E2024`，发丝边 `#222429`，低饱和琥珀 `#D08A4B` 只做小标记，主按钮为中性亮面），与老板/协调者口述的深色方向一致，因此全程以该定稿为唯一主规范（§1 字体、§2 token、§4 逐屏、§5 qa 10 点、§6 验收、§7 顺序）。
- 字体为自托管 Geist Sans + Geist Mono Latin variable woff2（SIL OFL 1.1；29.8 KB + 23.4 KB ≈ 53 KB；`src/web/public/OFL.txt` 随包；无 CDN）。仓库静态服务只允许固定平铺文件，因此字体平铺在 `public/` 并在 `server.js` 的静态 MIME/白名单补了 `.woff2`、`OFL.txt` 与两个字体文件（仅静态资产服务，不改 API/流程/路由语义）。

## 1. 怎么复现（不刷真实 Claude 调用）

使用磁盘上已有的 S7 e2e 数据（`experiments/shell/e2e-s7/data`，gitignored）与两个空 data 目录（`experiments/shell/e2e-s7/work/ui-craft-empty-data`、`.../ui-craft-empty-project-data`，gitignored）：

```bash
node bin/baton.js serve --host 127.0.0.1 --port 3751 --data-dir experiments/shell/e2e-s7/data
node bin/baton.js serve --host 127.0.0.1 --port 3752 --data-dir experiments/shell/e2e-s7/work/ui-craft-empty-data
node bin/baton.js serve --host 127.0.0.1 --port 3753 --data-dir experiments/shell/e2e-s7/work/ui-craft-empty-project-data
```

- 浏览器：`agent-browser 0.45.1`（session `uicraft`）。会话 id `ses_20261230035217_3479321d`（5 轮：成功 / 续聊 / 已停止 / 追加 / 续聊）。
- 运行中 + tray、已暂停 tray、失败轮：本机没有活跃 run 且不调用真实 Claude，用 `records/mock-after.js` 以**与 `renderQueueTray` / 真轮次相同的 DOM 结构与类名**注入（仅改当前页面 DOM，不改文件/接口/后端）：
  - `agent-browser eval "$(cat experiments/shell/ui-craft/records/mock-after.js)"` → 调 `__uicraftRunning()` / `__uicraftPaused()` / `__uicraftFailed()`。
- 量尺：`records/measure-dom.js`（页面内 DOM 量尺，返回 JSON）；对比度：`records/contrast.json`（由 `styles.css :root` 计算）；像素占比：`records/pixel-ratios.py <dir>`（PIL 统计）；文案 grep 在量尺脚本内。
- before 的 01–12 复用第一轮 `experiments/shell/ui-polish/after/`（同一 `b4de4f4` 界面）；before/13-details-menu 与 before/vp-* 在本轮改代码前用旧 UI 重拍（1440×900 / 960×640 / 640×427 的 empty / project / session / diff）。

## 2. 截图对照（before / after，同名文件）

| 状态 | 文件（`before/` → `after/`） | 改前（亮色靛蓝 P0） | 改后（深色近单色） |
| --- | --- | --- | --- |
| 无项目空态 | `01-empty.png` | 白底 + 靛蓝按钮 + `%USERPROFILE%` 开发说明 + 内容偏上 | 深色画布 + 44px 图标圈 + 20/28 标题 + 一句引导 + 中性亮面「添加项目」；块宽 380、主区垂直中心 43.5%；左栏 64px 虚线「添加项目」；开发说明删除 |
| 项目页 + 左栏树 | `02-project-tree.png` | 248 左栏、浅紫选中、靛蓝「新会话」、卡片 860 | 272 左栏（品牌点 + 项目 32px + 会话卡 52px 两行 `5 轮 · 11:55`、选中圆角填充 + 2px 琥珀条）、760 内容列、项目名 20/28、chips、中性亮面主按钮 |
| 新建会话 | `03-new-session.png` | 浅色表单 + 权限大卡 + 说明段落 | 深色大圆角 composer 卡（760）、目标 textarea 15/24、示例 chips、折叠「高级（agent 与权限）」、说明段落默认隐藏、唯一主按钮「开始」 |
| 会话折叠态 | `04-session-folded.png` | 每轮白卡 + 左彩条 + 轮头状态 + 结果行重复「已完成」+ 0 值照念 | 连续文档流无白卡；标题 18/26 + 摘要行无状态 badge；用户右对齐气泡；折叠状态行在回答上方 `第 1 轮 · 已完成 · 工作了 22 秒 · 改动 1 个文件 · 命令 3 条 / 查看过程 (11 步 · 3 条命令)`；agent 扁平 15/24；底部独立 dock + 圆形发送 |
| 展开过程 | `05-process-expanded.png` | 浅底面板 + `exit 0` + 命令整行展开 + 靛蓝链接 | `--bg-surface` 面板（发丝边）`运行记录 run_… · 成功`；work run 折叠；命令默认折叠（单行等宽 + 成功/失败 chip，展开看输出块）；审批转人话、原始记录折叠；去重行保留 |
| diff 展开 | `06-diff.png` | 露出 `diff --git/index/---/+++`；卡脚重复「导出 patch」；mono 细碎 | 从 `@@` 起显示；行号槽 36 + 符号槽 + 整行增删底色（深色半透明）；文件行可点开；卡脚只留「复制 patch」；会话级导出只在顶栏一处 |
| 已停止 | `07-cancelled.png` | 绿卡 + 彩条 + 空 diff/多余按钮 | 中性灰状态点 + 折叠状态行 `第 3 轮 · 已停止 · 工作了 27 秒 · 无改动 · 命令 1 条` + 不折叠人话说明（2px warn 左条，不整卡铺色）；无空卡 |
| 运行中 + tray | `08-running-tray.png` | 浅底运行条 + 白 tray 卡影叠 + 每个卡片 4 个文字按钮 + 红底失败卡 + 跳底大胶囊 | 36px 状态条（2px 琥珀左条 + spinner + `运行中 · 第 6 轮 · 工作了 0:42 · 3 条排队` + 中性次按钮「停止」）；tray 限高 220、露 2 卡、失败卡仅 2px 红左条 + 红字；每卡 1 个图标主操作 + 隐藏「⋯」菜单；composer 显示「追加消息先排队」chip + 圆形发送；无跳底大胶囊 |
| 640×427 窄屏 | `09-narrow-640.png` | 会话内容被旧顶栏/卡片挤压、跳底 pill 压内容 | 左栏折叠为 34vh 顶部条（紧凑），顶栏 48，标题/气泡/独立滚动区/composer 清晰，无横向滚动，无 <28px 点击目标 |
| 项目无会话 | `10-project-empty.png` | 旧空态卡 + 白底 | 深色卡片内 44px 图标圈 + 项目名 overline + 15/22 标题 + 一句引导 + 示例 chips；唯一主按钮「新建会话」在页头 |
| 队列已暂停 | `11-paused-tray.png` | warning 虚线卡片 + 4 文字按钮 | 头行 `队列已暂停 · 3 条未发送`（warn 字）+ Secondary sm「恢复发送」+ ⋯ 菜单；卡片左 2px warn 边、中性「已暂停」pill + 撤回备注、图标主操作 |
| 失败轮 | `12-failed.png` | 红左边框 + 红卡 + 重试按钮 | 结果行整行 `--danger-text`：`第 6 轮 · 失败 · 工作了 35 秒 · <人话原因>` + `查看过程 (4 步)`；无整卡红底 |
| 详情弹层 | `13-details-menu.png` | 白底弹层、路径/权限密行 | `--bg-raised` 300px 弹层（radius 12 + shadow-md）：目录 mono 截断 / agent / 权限 / 会话 id + 底部「复制路径」 |
| 四视口矩阵 | `vp-{1440,960,640}-{empty,project,session,diff}.png` | 同状态旧 UI | 同状态新 UI：1440 左右留白相等（各 204）、960 各 32、640 无横向溢出；1280 另见 01–13 |

## 3. 验收自检（对应 `docs/ui-craft.md` §6）

脚本原始结果：`records/layout-metrics.json`、`records/contrast.json`、`records/pixel-ratios.json`；`node --test "test/*.test.js"` = **116 项 / 115 通过 / 1 旧 skip**。

| §6 判据 | 结果 | 证据 / 说明 |
| --- | --- | --- |
| 1 深色主题一致 | 通过 | 源码 grep `4F46E5|2563EB|EEF2FF` = 0；CSS 除 `:root` 外裸 hex = 0；四档表面 `#0B0C0E/#101113/#15161A/#1E2024` 明度逐级抬升；亮色仅文档登记 |
| 2 近单色比例 | 通过（diff 展开单列） | PIL 像素统计：全部截图琥珀 ≤ 0.45%（<2%）；语义 chrome（点/pill/错误/图标，不含 diff 行）≤ 0.1%；主按钮为中性亮面；展开 diff 截图的增删行底色按 §2.1 token 铺整行约占 8–11%（设计使然） |
| 3 字体落地 | 通过 | `document.fonts.check('15px Geist')` 与 `'13px Geist Mono'` = true（`loaded`）；本地 woff2 + `OFL.txt`，无外链；字重 400/500/600；每屏 (size,line-height) 组合 ≤ 6 组（空态 4 组、会话 6 组：12/18、13/20、13/21、15/22、15/24、18/26）；body 15/24；无 <12px 文字 |
| 4 栅格与居中 | 通过 | 左栏 272；会话列/ composer 760 居中（1440: 204/204，1280: 124/124，960: 32/32，640: 12/12）；顶栏 56（960/1280/1440；≤760 窄屏 48）；空态块宽 380、主区垂直中心 43.3–44.4%；按钮高 28/32（会话卡行 52、空态虚线入口 64、窄屏失败结果行折行 40 为行/块特例）；输入 32 |
| 5 状态唯一性与文案 | 通过 | 运行中只在状态条；已结束只在结果行（含轮次）；页头摘要行/ tray 头无状态词；0 值省略（无改动/仅「查看过程」）；默认界面 innerText 无 `run_id/run_2026/退出码/approval:/%USERPROFILE%/旧原型/权限档/非 OS 沙箱/diff --git`（`records/layout-metrics.json` 的 `forbidden: []`） |
| 6 底栏不遮挡 | 通过 | 会话页 = 固定顶栏 + 独立滚动区 `#session-scroll` + 底部 dock（不覆盖）；滚到底最后内容底距 composer 顶实测 64px（1280/1440/960）与 48px（640），均 ≥ 24px；无悬浮大 pill；「回到最新」仅脱离跟随时以 composer 右上外侧 28px 圆按钮出现，滚到底隐藏 |
| 7 卡片与圆角纪律 | 通过 | 轮块无卡片；卡片只用于本轮改动/过程面板/队列卡/菜单/弹层/项目概览/结果；圆角 4/6/8/12 + full（点/圆形按钮）+ 规范指定的品牌点 5px；失败/暂停卡仅 2px 左语义边；浮层 shadow-md；卡片 1px border + shadow-xs |
| 8 tray 与 composer | 通过 | 可见卡 ≤ 2；tray 总高 193px（1280/1440/960）/ 170px（640）≤ 220；每卡 1 图标主操作 + 1 ⋯ 菜单；composer radius 12 + 32px 圆形发送；占位短句 |
| 9 图标 | 通过 | 全部 16×16 或 20×20（空态）；线性 stroke 1.5、无实心图标/emoji/字符图标（状态点、品牌点、发送箭头除外）；按钮与文字 gap 6 |
| 10 交互态与动效 | 通过 | 全局 `:focus-visible`（2px 暗底 + 2px 琥珀环；卡片/菜单内改内描边避免被裁）；hover/active/disabled 均有可见变化；动效 120–180ms；`prefers-reduced-motion: reduce` 全部关闭 |
| 11 走查量 | 通过 | 13 个 1280 状态 + 12 张四视口矩阵截图；DOM 量尺 + 对比度 + 像素占比 + 文案 grep 记录在 `records/` |

## 4. 自评一轮（看截图后自查并修掉的问题）

1. **字体 404**：首次探针 `document.fonts` 为 `error`——静态服务白名单只有 5 个文件。补了 `geist-*.woff2` / `OFL.txt` 白名单与 `.woff2` MIME 后 `document.fonts.check` 通过。
2. **项目页与会话列没对齐**：项目页列宽 808 而会话列 760（差 24px）。统一 `.page-col` 为 760，与 composer/会话列同左右边。
3. **960×640 空态垂直中心漂到 49.1%**：窄屏 media 里 `.view` padding 覆盖了 `.empty-view`。改为 `.view.empty-view` 提高优先级后四视口 43.3–44.4%。
4. **项目无会话空态块被拉宽到 726px**：`.empty-state.compact` 改为 380 上限。
5. **meta 灰在浮层/队列卡底对比不足**（raised 4.12、surface-2 4.26）：`--text-muted` 由 `#7C8088` 微调为 `#858992`（对五档底 4.65–5.58，仍是最暗一级 meta 灰），记入 `records/contrast.json`。
6. **失败轮结果行只有状态词与原因是红字**：改为整行 meta `--danger-text`，与 §4③ 的字面要求一致。
7. **按钮高度混用**：队列卡图标按钮 26px、Markdown 代码块按钮 24px → 统一到 28px；全站按钮只剩 28/32（除列表行/空态入口等规范特例）。
8. **卡片内焦点环会被 `overflow:hidden` 裁掉**：对 diff 卡/过程面板/代码块/队列卡/菜单/顶栏内的可聚焦元素改用内描边（`outline-offset: -2px`）。
9. **640×427 首屏被左栏吃掉**：窄屏左栏高度收紧到 34vh（矮屏 30vh + 隐藏「项目」分组标题），会话区首屏可见标题 + 首条气泡 + composer。
10. **整体气质对照 T3/Orca**：近黑四档分层 + 发丝边 + 近单色正文；琥珀只出现在品牌点/运行环/当前会话细条/焦点环/排队 pill；主按钮改中性亮面后画面不再有彩色块；导出/发送/停止层级清楚；连续线程 + T3 折叠状态行 + 右侧气泡 + 760 居中后，比第一轮「白卡叠盒子」接近参考图。

## 5. qa 二次视觉走查 10 点落点

| qa 点 | 落点 | 状态 |
| --- | --- | --- |
| 1 底栏遮内容 / 跳底 pill | 会话页独立滚动区 + 底部 dock（非覆盖），实测底距 48–64px；删「跳到底部」大胶囊，换 composer 右上外侧 28px 圆「回到最新」 | 完成 |
| 2 露 runId / exit 0 / 整行命令 | 默认折叠无 runId/exit；过程面板 meta 改 `· 成功/失败`（exit 数值只在 chip tooltip）；命令默认折叠为单行 + 状态 chip，展开看输出 | 完成 |
| 3 页头/托盘/卡头重复状态 | 页头摘要行不再放状态 badge（sr-only 保留给读屏）；tray 头只写队列计数；每轮去掉轮头状态，状态词只在顶部运行条（运行中）或结果行（已结束） | 完成 |
| 4 1440 右空 / 空态开发语 | 760 居中列（1440 左右各 204）；空态 380 宽、主区 43–44%；删 `%USERPROFILE%` 开发说明 | 完成 |
| 5 底色与白卡同亮 | 深色 token：画布 `#0B0C0E` / 侧栏 `#101113` / 表面 `#15161A` / 表面 2 `#1B1D21` + 1px `#222429` 发丝边 | 完成 |
| 6 12px 灰字太多 | body 15/24，title 18/26，section 15/22，body-sm 13/20；12/18 仅 meta/时间/计数/pill；Markdown 统一 15/24 + 13/21 inline code + 干净表格/列表/引用 | 完成 |
| 7 彩框/彩药丸/999 混用 | 语义四套 token 只用于点/pill/结果行/错误/diff；主按钮中性亮面；pill radius 4、卡 8、composer 12；去每轮彩边与整卡红底 | 完成 |
| 8 托盘浮卡 + 4 小钮 | tray 限高 220、2 卡；主操作 1 个图标按钮；编辑/删除/展开/清空收进「⋯」菜单；卡无阴影 | 完成 |
| 9 左栏 240 截断 | 272px；会话卡 52px 两行；标题/项目名截断 + 完整 tooltip | 完成 |
| 10 按钮/图标不一 | 按钮 28/32；图标 16/20、stroke 1.5、gap 6 | 完成 |
| 三杠杆 | ① 底栏分离不遮挡 ② 默认界面无 runId/exit/原始命令 ③ token 统一（底/字级/语义） | 完成 |

## 6. 文件清单

- `src/web/public/styles.css` — 完全重写为深色 token 层 + 全站组件（字体、按钮、左栏树、空态、项目/新建、会话连续流、结果行、过程面板、diff、tray、composer、菜单、单独运行页、响应式与 reduced-motion）。
- `src/web/public/index.html` — 字体预加载；SVG sprite 更新（stop 方块、线性点、folder-open/file/diff/chevron-up）；品牌点改为 CSS 两竖条；会话视图改为顶栏 / 独立滚动区 / dock（新 id：`session-topbar`、`session-scroll`、`session-crumb-title`、`session-copy-dir-btn`、`queue-menu`）；tray 头行 ⋯ 菜单；composer 圆形发送 + `↵`；空态/新建会话/项目页文案与结构微调；旧 id 全部保留。
- `src/web/public/app.js` — 左栏树（新会话按钮文案、空态虚线入口、文件夹开合、`轮数 · 时间`）；结果行/轮次（去掉每轮轮头与重复状态、0 值省略、失败整行人话原因、过程 meta 成功/失败）；过程命令折叠；diff 隐藏原始头 + 行号/符号槽 + 每文件 `<details>` 行；turn-actions 只留复制 patch；tray 卡片图标主操作 + ⋯ 菜单；用户消息气泡/底部 caption；会话滚动改为 `#session-scroll` 容器跟随 + 顶栏滚动底边 + 详情复制路径；新建会话说明默认隐藏；会话权限/摘要调整。
- `src/web/public/markdown.js` — 未改（样式由 CSS 承接）。
- `src/web/public/geist-latin-wght-normal.woff2`、`geist-mono-latin-wght-normal.woff2`、`OFL.txt` — 自托管字体与许可（SIL OFL 1.1）。
- `src/web/server.js` — 静态资产白名单 + `.woff2` MIME（3 行）。
- `test/ui-static.test.js` — 仅同步两处断言：底部留白改为滚动区 24px/ scroll-padding 32px 结构；跳底按钮文案改「回到最新」。
- `docs/architecture/boss-trial.md` — 第 1–7、13 节更新为深色界面与第二轮工艺自检。
- `experiments/shell/ui-craft/{before,after,records,README.md}` — 本目录。

## 7. 未做 / 遗留（如实）

- 亮色主题（v0.1）：按 §2.2 只登记映射，不实现、不提供切换。
- composer「排队 / 直送」segmented：S7 只有排队语义（未新增 steer），运行中显示「追加消息先排队」状态 chip；占位文案写实为「这一轮还在跑，可以接着说（消息先排队）」，未宣称可切直送。
- 左栏拖拽调宽/收起为 56px 图标栏、项目/会话右键菜单、>50 条虚拟化、菜单子菜单：不在本轮范围。
- 「回到最新」按钮的新内容小圆点：未做（按钮仅脱离跟随时出现）。
- 详情弹层不做第二个「导出 patch」（按 §5 只在顶栏保留导出一处）；会话级导出仍导出最近一轮有改动的 patch。
- 会话顶栏在 ≤760 窄屏收紧为 48px（桌面 960/1280/1440 为 56px）。
- 展开 diff 截图中整行增删底色约占画面 8–11%（按 §2.1 token 铺整行），若把「语义色像素 < 5%」严格计入 diff 内容色会超阈值；语义 UI chrome 本身 < 0.1%。
