# BATON 壳版 UI 精致化 — before / after 证据

日期：2026-12-30。worktree `D:/workspace/orca-workspace/baton/baton-spike-d1d3`（分支 `yobdcdoll/baton-spike-d1d3`，before = `c013622`，after = 本地 UI 精致化 commit）。
范围：只改 `src/web/public/{index.html,styles.css,app.js,markdown.js}` 与文档/测试；不改后端/API/事件/数据模型/流程；零新依赖（手写 CSS + 内联 SVG symbol）。
规范输入：`D:/workspace/baton/docs/ui-polish.md`（§2 token、§3 组件、§4 P0-1..P0-12）、`docs/experience.md`、qa 视觉走查 7 条。

## 1. 怎么复现（不刷真实 Claude 调用）

两个本地服务都用磁盘上**已存在**的 S7 e2e 数据（`experiments/shell/e2e-s7/data`，gitignored）或临时空数据目录（gitignored 的 `experiments/shell/e2e-s7/work/ui-polish-*`），不发起任何真实 Claude 调用：

```bash
# 1) 主数据：已有 1 个项目 + 1 个会话（5 轮：成功/续聊/已停止/追加/续聊）
node bin/baton.js serve --host 127.0.0.1 --port 3741 --data-dir experiments/shell/e2e-s7/data

# 2) 空状态（无项目）
mkdir -p experiments/shell/e2e-s7/work/ui-polish-empty-data
node bin/baton.js serve --host 127.0.0.1 --port 3742 --data-dir experiments/shell/e2e-s7/work/ui-polish-empty-data

# 3) 项目无会话（projects.json 指向已有样例副本，sessions.json 为空）
#    目录：experiments/shell/e2e-s7/work/ui-polish-empty-project-data
node bin/baton.js serve --host 127.0.0.1 --port 3743 --data-dir experiments/shell/e2e-s7/work/ui-polish-empty-project-data
```

浏览器：`agent-browser 0.45.1`（Chrome，session `uipolish`，`--hide-scrollbars` 默认）。常用命令：

```bash
agent-browser --session uipolish set viewport 1280 800
agent-browser --session uipolish eval "sessionStorage.clear(); location.href='http://127.0.0.1:3741/?v=N#session/ses_20261230035217_3479321d'"
sleep 3
agent-browser --session uipolish screenshot experiments/shell/ui-polish/after/04-session-folded.png
```

- 会话折叠态：清 `sessionStorage` 后打开 `#session/ses_20261230035217_3479321d`（5 轮默认折叠；`aria-expanded=false`）。
- 展开过程 / diff / 已停止：在页面上点第 1 轮结果行 + work-run 组行、打开「本轮改动」+ 文件 diff、滚到第 3 轮（`cancelled`）。
- 运行中 + tray（`08`）/ 已停止 tray（`11`）/ 失败态（`12`）：本机没有活跃 run 且不能调用真实 Claude，所以用与 `renderQueueTray` 相同 DOM 结构的**本地 mock 注入**（`/tmp/inject-*.cjs`，仅改当前页面 DOM，不改文件/接口/后端）模拟运行中状态条、排队/发送失败/已暂停卡片、失败轮次与重试按钮；大小、颜色、文案与真实渲染路径一致，before/after 用同一套注入逻辑。
- 窄屏（`09`）：`set viewport 640 427`，同上打开会话页并 `window.scrollTo(0,0)`。
- `before/10-paused-tray.png` 直接复用 `c013622` 真实走查截图 `experiments/shell/e2e-s7/evidence/screens/10-stop-paused-tray.png`（同版本界面，停止后排队区已暂停状态）。

## 2. 视口自检（脚本记录在 `records/layout-metrics.json`）

| 视口 | 文档横向溢出 | 溢出元素 | 可点击目标 < 32px | 内容列宽 / 居中偏移 | 唯一主按钮 | composer 高度 | 内容底部留白 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1280×800 | 无（scrollWidth=clientWidth=1280） | 0 | 0 | 820px / 0 | 发送 | 108px | 160px |
| 1440×900 | 无 | 0 | 0 | 820px / 0 | 发送 | 108px | 160px |
| 960×640 | 无 | 0 | 0 | 656px（≈容器满宽）/ 0 | 发送 | 108px | 160px |
| 640×427 | 无 | 0 | 0 | 616px（窄屏铺满）/ 0 | 发送 | 96px | 160px |

其它画面（1280×800）：项目页（view 860，主按钮「新建会话」）、无项目空态（view 720，空态块 420 居中，主按钮「添加项目」）、项目无会话（view 860，主按钮「新建会话」）均无横向溢出、无 <32px 目标、主按钮 = 1。

对比度（`records/contrast.json`，全部 ≥ 4.5:1）：`--text-muted #626C7D` 对白底 5.30 / 对 `--bg-app` 4.91 / 对 `--bg-surface-2` 5.08 / 对选中底 4.74；`--text-2` 7.56；`--primary` 对主色浅底 5.62；`--success #166534` 对 `--success-bg` 6.76；`--warning #B45309` 对 `--warning-bg` 4.73；`--danger-text #B91C1C` 对 `--danger-bg` 5.91；diff 增/删行 6.76 / 5.91。
（`docs/ui-polish.md` 的 `--text-muted #6B7280` 在 `--bg-app` 上只有 4.48:1，按「白底/灰底 ≥ 4.5:1」要求微调为 `#626C7D`；`--danger` 保留 `#DC2626` 给边框/图标，浅底上的文字用同色系 `--danger-text #B91C1C` 保证 ≥ 4.5:1。）

自检同时确认：默认会话页/项目页/新建会话页/空态/展开过程里搜不到「旧原型 / 概览 / 权限档 / 非 OS 沙箱 / 不弹审批 / diff 来自 git / run_id / 退出码 / 最终回复（已在上方显示） / approval: / 查看详情」；界面按钮里没有 `＋ ← → ▸ ▾` 字符图标；默认会话页里 run_id 与 exit 只出现在展开的「查看过程」顶部 meta 行与「⋯ → 会话详情」侧。

## 3. 截图对照（before / after）

| 状态 | before（`before/`） | after（`after/`） | 主要差异（对照 `docs/ui-polish.md`） |
| --- | --- | --- | --- |
| 无项目空态 | `01-empty.png` | `01-empty.png` | 旧：白卡 + 说明框 + 12–13px 同字重；新：40px 主色浅底图标圈 + 20/600 标题 + 一句引导 + 唯一主按钮「添加项目」+ 弱化提示，内容 420 居中（P0-12） |
| 项目页 + 左栏树展开 | `02-project-tree.png` | `02-project-tree.png` | 旧：键值表「项目概览」（路径/权限长句/agent）+ 常驻品牌副标题 + 底部「未归属 / 旧原型」盒子 + 裸「＋」；新：项目名 20/600 + 一行中间截断可复制路径 + 人话 chip（agent、可改文件并运行命令）+ 示例目标卡；左栏 248、品牌只留 BATON、项目行 32（chevron+folder+名称，悬停/选中出现「新会话」图标按钮）、会话行固定两行 `11:55 · 5 轮`、无调试残留（P0-1/2/3/11） |
| 新建会话 | `03-new-session.png` | `03-new-session.png` | 旧：权限档大选项卡平铺 + 技术描述（非 OS 沙箱/不弹审批）；新：首屏只有目标 + 示例 + 折叠的「高级（agent 与权限）」（右侧摘要 `Claude Code 2.1.357 · 可改文件并运行命令`）+ 唯一主按钮「开始」；完全访问收进嵌套折叠（P0-4/12） |
| 已结束折叠态 | `04-session-folded.png` | `04-session-folded.png` | 旧：头部是大白卡 + 带框标题输入框 + 「改标题」文字按钮 + 目录/权限密行 + run_id；新：sticky 顶栏（返回图标 + 面包屑 + 两行标题 + 悬停铅笔就地编辑 + 状态 pill 摘要行 + 次按钮导出/⋯详情）、用户浅灰气泡、agent 最终回复扁平文档流、32px 结果行 `已完成 · 工作了 7 秒 · 改动 0 个文件 · 命令 0 条` + 右侧「查看过程 (1 步 · 0 条命令)」chevrond、文件改动为 0 时不渲染空卡（P0-2/5/6/7） |
| 展开过程 | `05-process-expanded.png` | `05-process-expanded.png` | 旧：裸白底 timeline + 纯文字「查看详情」+ 退出码 chip；新：浅底内嵌面板 + 顶部 `运行记录 run_… · exit 0`（run_id/退出码只在过程中）+ work run 行 `改了 1 个文件 · 跑了 3 条命令 · 思考 1 次`（chevron 旋转）+ 命令/输出块 mono 12.5 带「复制输出」ghost 按钮 + 成功/失败 chip（数值在 tooltip）+ 去重提示改为「与上方最终回复相同，已合并显示」（P0-7/10） |
| diff 展开 | `06-diff.png` | `06-diff.png` | 旧：「文件改动（1 个）」+「diff 来自 git…」说明句 + 未着色 `+7 −1` + 无行号 diff；新：「本轮改动 1 个文件 +7 −1」（绿/红）+ 文件行（修改 badge + 文件图标 + mono 路径 + 着色增删 + 复制路径图标）+ 行号列 36px + hunk 灰底 + 新增浅绿底/删除浅红底 + 去掉开发说明句（P0-10） |
| 已停止 / 取消 | `07-cancelled.png` | `07-cancelled.png` | 旧：标题「已中断」+ 0 文件空 diff 卡 + 导出/复制按钮；新：统一「已停止」中性灰状态点/左侧灰边 + 人话原因行 + 无空 diff/无多余按钮 + 结果行右对齐查看过程（P0-7/12） |
| 运行中 + 排队 tray（mock） | `08-running-tray.png` | `08-running-tray.png` | 旧：tray 与 composer 挤在一只大框里，卡片是 `#1 11:58:12 已暂停` 纯文字堆叠；新：sticky 顶栏下出现主色浅底运行状态条（spinner + `运行中 · 第 4 轮 · 工作了 0:42 · 3 条排队` + 危险-次按钮「停止」白底红字）；tray 与 composer 拆成两块卡（间距 8）；tray 头「3 条等待发送」+「展开全部 3 条」/「清空」；卡片白底 radius 8 + 状态 pill（排队中中性/发送失败红底+警示图标/已暂停 warning）+ ghost 动作按钮；composer 无框 textarea + agent chip + 排队提示 + 唯一主按钮「发送」（P0-4/7/8/9） |
| 640×427 窄屏 | `09-narrow-640.png` | `09-narrow-640.png` | 旧：顶栏/标题/结果挤成一列，输入框贴底；新：顶栏静态、标题两行 clamp、结果行折行不破版、composer 贴底不再压住内容（底部留白 160px）、无横向滚动、可点击目标均 ≥32px（P0-8/12） |
| 项目无会话 + 排队已暂停 + 失败态 | （无对应 before；`10-paused-tray.png` 为 before 既有真实截图） | `10-project-empty.png`、`11-paused-tray.png`、`12-failed.png` | 项目无会话：图标 +「这个项目还没有会话」+ 引导 + 示例 chips + 唯一主按钮「新建会话」；已暂停 tray：`已暂停 · 3 条未发送` warning 色头 + 「恢复发送」次按钮 + 虚线 warning 卡片；失败轮：红边 + 红 pill/状态点「失败」+ 人话原因不折叠 + 次按钮「重试」（P0-9/12） |
| 1440×900 / 960×640 | — | `13-viewport-1440.png`、`14-viewport-960.png` | 内容列始终 ≤820 居中（960 时随容器收缩为 656），无横向滚动；主按钮仍只有「发送」 |

## 4. 文件清单

- `src/web/public/index.html` — SVG symbol 图标表；空态/项目页/新建页/会话顶栏/运行状态条/dock 结构；全部原有 id 保留。
- `src/web/public/styles.css` — 重写为亮色 token 体系 + 组件规范；暗色 token 以注释预留；响应式断点 760 / 560 / 480。
- `src/web/public/app.js` — 图标/按钮标签/复制反馈/人话权限映射、左栏树、会话顶栏与就地改标题、运行状态条、结果行/过程/输出复制、diff 行号与着色、tray 两卡与展开全部、页面滚动跟随与内容底部留白、骨架/空/错状态、错误 banner 图标。
- `src/web/public/markdown.js` — 代码块头行：语言 + 复制（内联 ✓）+ 自动换行；共享渲染与转义逻辑不变。
- `test/ui-static.test.js` — 去重标记文案改为「与上方最终回复相同，已合并显示」（流程/其他断言不变）。
- `docs/architecture/boss-trial.md` — 第 3/4/5/6/7/8 节界面描述更新 + 新增第 13 节（token/图标/P0/自检/未做项）。
- `experiments/shell/ui-polish/{before,after,records}` — 本目录截图与度量记录。

## 5. 未做项

- 暗色主题：只按规范在 `styles.css` 顶部以注释预留 dark token，不启用。
- 队列「直送（steer）/ 排队↔直送切换」与 `Ctrl/⌘+Enter`：本壳 S7 只有排队语义，未新增流程；运行中 composer 用「追加消息先排队」提示。
- 用户消息悬停复制按钮、按钮 pending 200ms 后图标换 spinner：当前保持文字「正在启动…/正在停止…」，spinner 用在运行状态条与发送中 tray 卡（200ms 延迟）。
- 会话级累计导出 patch：后端只有 per-run patch 接口，会话头「导出 patch」导出最近一轮有改动的 patch，并记录操作。
- 左栏项目右键菜单、>50 条虚拟化、拖拽收折、展开高度动画、diff 行号复制等 P1 项。
