# BATON UI 精致化规范（v0，2026-12-30）

状态：活文档（product 维护）· 不改流程与功能，只改「看起来像不像成品」
关联：`docs/experience.md`（交互与文案、验收项）· `docs/prd.md`（范围）· 参照：Orca / T3 Code 的界面、截图与用户文档（不逐行读源码）
现状对照：`baton-spike-d1d3/experiments/shell/e2e-s7/evidence/screens/`（01–17）与 `e2e-sessions/evidence/screens/`（01–22）

---

## 0. 现状「简陋感」的具体来源（对照截图）

| # | 看到的样子 | 来自哪张图 | 简陋感的来源 |
| --- | --- | --- | --- |
| 1 | 左下角一只带边框的大盒子「未归属 / 旧原型」 | 01、12、13 | **开发调试残留**直接留在产品界面，第一眼就像半成品 |
| 2 | 左栏顶部两行小字「一个项目多个会话，一个会话可以一直聊下去。壳只负责展示和留档。」 | 全部 | 说明文常驻在 chrome 里，像 README 贴进界面 |
| 3 | 项目页「项目概览」是一张键值表：项目目录 = 一长串原始路径；默认权限档 =「编辑并执行命令（默认，不弹审批）…不限制命令触达范围（非 OS 沙箱，Bash 可触达项目目录之外）。」；agent =「Claude Code 2.1.357 · 可用」 | 01、12 | 调试式信息倾倒 + 内部术语，没有任何视觉层级 |
| 4 | 会话页顶部是白卡：标题是**带边框的输入框**，旁边一个「改标题」按钮；下一行「目录：… · agent: … · 权限档：…」挤成两行 | 03、05、10 | 表单控件当标题用；元信息像日志 |
| 5 | 满屏 12–13px 同字重文字，标题/正文/说明/meta 区分弱；数字与单位混排（22.0 秒 / 11 步 / 1 个文件变更） | 03、05 | 没有字阶与字重层级，全界面一个灰度 |
| 6 | 底色灰蓝、卡片纯白 + 1px 灰边、主色只有按钮那一点蓝；文字对比偏低（灰字贴灰底） | 全部 | 表面层次只有「白卡 / 灰底」两档，没阴影、没色阶 |
| 7 | 「停止」是大红实心按钮，和蓝色「发送」抢主按钮；「+ 添加项目」「改标题」「← 返回项目」「查看过程」「查看详情」都是纯文字/字符箭头 | 02、03、05、06 | 没有按钮体系与图标体系，文字当图标 |
| 8 | 「查看过程」展开后：「请求审批: approval: Bash — python -m unittest … 2>&1; git status --short」原始行 + 「查看详情」；末尾一行「最终回复（已在上方显示）」 | 06、07 | 内部原始事件裸露、占位行不知所云 |
| 9 | Composer 一只大边框盒子：里面重复写「继续这个会话...」当标题、textarea 里又写一遍占位；框下还有一整句开发者说明「发送后会以同一会话继续（沿用第一次的权限档）…」 | 03、05、07、10 | 说明文与控件混在一起，占了画面 1/4 高度 |
| 10 | 队列 tray 是一块灰底大框，卡里「#1 11:54:14 已暂停」+ 三个纯文字按钮，头和 composer 贴在一起 | 10 | 没有卡片层次、状态 pill 与次按钮主次 |
| 11 | 文件改动卡：「文件改动（1 个）」「diff 来自 git（unified diff）；按文件折叠，可展开查看，也可以导出 patch。」说明句 +「修改 slugify.py +11 −1」+「展开 diff (+11 −1)」+ 原始 diff 文本 | 07 | 说明句像开发注释；增删行没有着色；diff 没有行号/底色 |
| 12 | 空状态（「还没有会话」）只有一行灰字；新建会话页把「权限档」三个大选项卡平铺出来 | 01、02 | 空状态单薄；新建页像个配置表单，不是一句话开始 |
| 13 | 状态胶囊「运行中 / 已完成」只有浅底色块，状态点、轮数、时间没有对齐规则 | 01、03、12 | 状态系统未 token 化 |

**结论**：不是「不够花哨」，是**没有设计系统**——字阶、色阶、间距、圆角、按钮、图标、空/载/错态全部是默认浏览器样式拼出来的；外加 5 处开发调试残留（#1 #2 #3 #8 #11 的说明句）最伤「成品感」。

---

## 1. 设计方向（三条）

1. **安静的成品感**：中性暖灰画布 + 纯白表面 + 极浅分隔；主色只给每画面唯一的主按钮与焦点环；状态色只出现在状态点、结果行、差异行。
2. **清楚的层次**：每屏只有 3 级文字（标题 / 正文 / meta）；块与块靠 16–24px 留白分隔，不靠边框堆叠；容器只留必要的 1px 边 + 极轻阴影。
3. **只用系统与内联资源**：系统字体栈（不引 webfont）、16px 内联 SVG 线性图标（stroke 1.5，不引图标库/字体）、CSS 变量 token。

---

## 2. 设计 token（可直接抄进 CSS）

### 2.1 字体与字阶

```css
--font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI",
  "PingFang SC", "Microsoft YaHei UI", "Noto Sans SC", sans-serif;
--font-mono: "Cascadia Code", "JetBrains Mono", ui-monospace, "SF Mono", Consolas, monospace;
```

| 用途 | 字号 / 行高 | 字重 | 备注 |
| --- | --- | --- | --- |
| 页面大标题（空态标题、项目页大标题） | 20 / 28 | 600 | 不再用 24–28 挤左栏 |
| 顶栏会话标题 / 区块标题 | 16 / 24 | 600 | 单行截断 |
| 正文（消息、最终输出、说明） | 14 / 22 | 400 | **全局基准 14px**（现状 12–13 偏小） |
| 正文强调（行内标题、按钮、标签） | 14 / 22 | 500 | |
| 小字（左栏次级、辅助说明） | 13 / 20 | 400 | |
| meta（时间、轮数、结果行、状态标签） | 12 / 18 | 400（数值 500） | 数字用 `font-variant-numeric: tabular-nums` |
| 代码 / mono | 12.5 / 20 | 400 | 行内代码 `font-size: .92em`；diff / 命令输出同此 |
| 分组小标题（左栏「项目」等） | 11 / 16 | 600 | `letter-spacing: .04em`；颜色 `--text-muted` |

规则：一屏最多 3 级字号；不要用全大写英文做按钮；`font-weight` 只用 400 / 500 / 600。

### 2.2 颜色 token（亮色优先）

```css
:root {
  /* 表面 */
  --bg-app: #F6F6F7;          /* 画布 */
  --bg-surface: #FFFFFF;      /* 卡片、输入区、菜单 */
  --bg-surface-2: #FAFAFB;    /* 左栏、代码块、过程面板、内嵌块 */
  --bg-hover: #F1F2F4;
  --bg-active: #ECEEF2;
  --bg-selected: #EEF2FF;     /* 选中行 / 选中会话 */
  /* 边框与分隔 */
  --border: #E5E7EB;
  --border-strong: #D5D8DE;
  --border-subtle: #EEF0F3;
  /* 文本 */
  --text: #17191C;
  --text-2: #4B5563;
  --text-muted: #6B7280;      /* 对白底对比 ≈ 4.8:1，可做 12px meta */
  --text-placeholder: #8A919C;
  --text-disabled: #A8AEB8;
  /* 主色（靛蓝） */
  --primary: #4F46E5;
  --primary-hover: #4338CA;
  --primary-active: #3730A3;
  --primary-soft: #EEF2FF;
  --primary-border: #C7D2FE;
  --on-primary: #FFFFFF;
  /* 状态（文字 / 底 / 边框） */
  --success: #166534;  --success-bg: #ECFDF3;  --success-border: #A7F3D0;
  --warning: #B45309;  --warning-bg: #FFF7ED;  --warning-border: #FED7AA;
  --danger:  #DC2626;  --danger-bg:  #FEF2F2;  --danger-border:  #FECACA;
  /* diff */
  --diff-add-bg: #ECFDF3; --diff-add-text: #166534;
  --diff-del-bg: #FEF2F2; --diff-del-text: #B91C1C;
  --diff-hunk-bg: #F3F4F6;
  /* 焦点 */
  --focus-ring: 0 0 0 3px rgba(79, 70, 229, .22);
}
```

规则：白底上任何 12–14px 文字对比 ≥ 4.5:1；`--text-muted` 只能配 `--bg-app` / `--bg-surface` / `--bg-surface-2`；状态色「浅底 + 同色系深字 + 同色系浅边」成套用，不混搭。

**暗色（可选，P1）**：`--bg-app #0F1115`、`--bg-surface #161A20`、`--bg-surface-2 #1C2129`、`--bg-hover #222833`、`--bg-selected #232A4A`、`--border #2A303A`、`--border-strong #3A4250`、`--text #E8EAEE`、`--text-2 #B3BAC6`、`--text-muted #8A93A2`、`--primary #818CF8`、`--primary-hover #A5B4FC`、`--primary-soft #1E1B4B`、`--success-bg #0F2A1C`、`--success #86EFAC`、`--warning-bg #2E200C`、`--warning #FCD34D`、`--danger-bg #2E1515`、`--danger #FCA5A5`。

### 2.3 间距、圆角、阴影、动效

```css
--space-1: 4px; --space-2: 8px; --space-3: 12px; --space-4: 16px;
--space-5: 20px; --space-6: 24px; --space-8: 32px; --space-10: 40px;
--radius-xs: 4px;  /* 行内代码、diff 行标记、小 badge */
--radius-sm: 6px;  /* 按钮、输入框、菜单项、结果行 hover */
--radius-md: 8px;  /* 卡片、diff 卡、队列卡、过程面板 */
--radius-lg: 12px; /* composer 卡片、空态图标圈、弹层 */
--radius-full: 999px; /* 状态 pill、状态点 */
--shadow-xs: 0 1px 2px rgba(16,24,40,.04);
--shadow-sm: 0 1px 3px rgba(16,24,40,.06), 0 1px 2px rgba(16,24,40,.04);
--shadow-md: 0 8px 24px rgba(16,24,40,.08);
--shadow-composer: 0 -1px 0 var(--border), 0 -8px 24px rgba(16,24,40,.05);
--dur-fast: 120ms; --dur-base: 180ms; --ease: cubic-bezier(.2,.8,.2,1);
```

留白规则：内容列左右 24px（< 960px 用 16px）；卡片内 16px（大卡 20px）；相关块 8–12px，无关块 20–24px；**不再用边框画每一层**——卡片只在 >背景上有独立信息块时使用。

---

## 3. 组件规范

### 3.1 按钮（4 类 × 3 尺寸；16px 线性图标 + 6px 间距）

| 类型 | 外观 | 用途 |
| --- | --- | --- |
| Primary | `--primary` 底、白字、`--radius-sm`、`--shadow-xs`；hover `--primary-hover`，active `--primary-active` | 每画面**唯一**主操作：开始 / 发送 / 添加项目 / 新建会话 / 导出 patch（结果页） |
| Secondary | 白底、1px `--border`、`--text` 字、`--shadow-xs`；hover `--bg-hover` | 次操作：添加项目（有列表时）、导出 patch、新建会话（会话页内）、改标题 |
| Ghost | 透明底、`--text-2`；hover `--bg-hover` | 图标按钮与轻操作：返回、＋、⋯、复制、编辑（铅笔）、查看过程右侧 chevron |
| Danger | 次按钮形 + `--danger` 字 / 描边（hover `--danger-bg`）；实心 Danger 仅用于删除确认弹窗里的确认键 | **停止用 Danger-次按钮**，不再用大红实心抢主按钮 |

尺寸：sm 高 28 / 内边距 0 10 / 字 13·500；md 高 32 / 0 12 / 13·500；lg 高 36 / 0 16 / 14·500（仅新建会话「开始」、空态 CTA）。
状态：hover 120ms 变色；active 底色加深；focus-visible 加 `--focus-ring`；disabled 降透明度 45% 且不接收事件；pending 200ms 后才把图标换成 16px spinner。
**图标按钮**：28×28 点击区，hover 才显底，带 `aria-label` 与 tooltip；不再用文字「＋」「←」「→」或「改标题」文字链。

### 3.2 输入框 / 文本域

- 单行：高 32，内边距 0 10，`--radius-sm`，1px `--border`，14/22；占位 `--text-placeholder`；focus：边框 `--primary` + `--focus-ring`。
- 多行：内边距 8 12，`--radius-md`，auto-grow 72→240；行高 22。
- 标签：12/18 500 `--text-2`，下间距 6；辅助说明 12/18 `--text-muted`，上间距 6；错误文字 `--danger` 12/18 替掉辅助说明。
- 不使用带边框输入框当页面标题（见 3.4）。

### 3.3 左栏「项目 → 会话」树

- 宽 248（可收起，收起后顶栏出现 ghost 菜单按钮）；底 `--bg-surface-2`，右 1px `--border`；内边距 12px 8px。
- 品牌行：`BATON` 15/22 600（无副标题）；「＋ 添加项目」为 Secondary sm 靠右。
- 分组标题：11/16 600 `--text-muted`，上间距 12 下 4，可带数量。
- 项目行（高 32）：16px chevron（展开旋转 90°）+ 16px folder 图标 + 项目名 13.5/20 500 截断；hover `--bg-hover` 圆角 6，右侧显 ghost「＋」（新建会话）与「⋯」；选中 `--bg-selected` + 主色文字（仅项目名）；折叠时右侧显示状态点 + 会话数。
- 会话行（高 44，两行，左缩 28px）：第一行标题 13/20 500 截断（未查看的已结束会话 600）；第二行 11.5/16 `--text-muted`：`3 轮 · 11:52`；右侧 8px 状态点（运行中 spinner / 失败红 / 已停止灰 / 已完成绿）或时间；hover `--bg-hover`；当前会话 `--bg-selected` + 左侧 2px 主色竖条；右键菜单（`--bg-surface`、`--radius-md`、`--shadow-md`、行高 32、14/22、危险项红字）。
- 列表滚动条 6px、`--border-strong`；>50 条虚拟化；空态：图标（文件夹 20px）+ 一句说明 13/20 `--text-muted`。

### 3.4 会话页布局

```
┌ 顶栏 52px（bg-app 透明，sticky）────────────────────────────────────┐
│ [←] 项目名 / 会话标题 16/600 ✎      (次)导出 patch  [⋯]              │
├ 内容列 820px 居中，上 8 下 120（给 composer 留位）───────────────────┤
│ meta 行 12/18 muted：Claude Code · 3 轮 · 12-30 11:52 · 已完成         │
│ 用户消息（右/左对齐 soft bubble）                                      │
│ agent 最终输出（扁平文档流，无气泡）                                    │
│ 结果行（32px，hover 整行）：● 已完成 · 工作了 22 秒 · 改动 1 个文件 · 命令 3 条   ⌄ 查看过程 (11 步) │
│ └ 查看过程 面板（折叠）：work run 组行 + 工具行 + 命令输出 + 本轮改动 diff 卡 │
│ 底部固定：队列 tray（若有）+ composer 卡片（同宽 820 居中）              │
└──────────────────────────────────────────────────────────────────────┘
```

- **顶栏**：去卡片化、去带框标题输入框、去「改标题」按钮；标题 hover 出现小铅笔 icon-button，点击就地变输入框（Enter 保存 / Esc 取消，边框 `--primary`）。右侧「导出 patch」 Secondary sm（图标 download）；「⋯」ghost。
- **元信息**：只留一行 12/18 `--text-muted`（agent · 轮数 · 时间 · 状态）；目录路径不展示在会话头（放项目页 tooltip / 更多菜单里）。
- **用户消息**：`--bg-surface-2`（或 `#F1F2F4`）圆角 10、内边距 10 14、最大宽 78%；上方 caption 12/18 `--text-muted`「你 · 11:52」；纯文本保留换行；悬停右上出现 ghost 复制按钮。
- **agent 最终输出**：**扁平文档流**，不加气泡；上方 20px 圆形 agent 标识（主色 soft 底 + 首字母）与 12/18 `--text-muted`「Claude Code · 11:52」；正文 14/22；Markdown：h2 16/24 600（上 16 下 8）、h3 14/22 600、列表缩进 20、行内 code、代码块（见 3.7）、表格 13/20、引用左边 2px `--border-strong` + `--text-2`。
- **结果行**：高 32、`--radius-sm`、hover `--bg-hover`；左状态点 8px + 12.5/18（数字 500 tabular）`已完成 · 工作了 22 秒 · 改动 1 个文件 · 命令 3 条`；右侧 ghost 按钮 `查看过程 (11 步 · 3 条命令)` + 16px chevron（展开旋转 180°）。失败/已停止用红/灰状态点，失败行文字用 `--danger` 前缀。整行可点。
- **查看过程面板**：`--bg-surface-2`、1px `--border`、`--radius-md`、内边距 8–12；work run 组行 13/20 500 + chevron + 计数（失败数 `--danger`）；工具行 12.5 mono，hover 显底；命令输出块 `--bg-surface` 边框内嵌，最大高 240 内滚；折叠摘要句如 `读了 2 个文件 · 改了 1 个文件 · 跑了 1 条命令`；空数据不渲染。
- **空态**（无项目 / 项目无会话）：内容列居中、最大宽 420；40px `--primary-soft` 圆 + 20px 主色线性图标；标题 16/24 600；一句 13/20 `--text-2`；Primary 按钮；下方 3 个示例 chips（Secondary sm，hover 上浮 1px 不位移，仅变色）。无项目：「还没有项目」+「添加一个本地代码目录，我会记住它。」+「添加项目」。项目无会话：「这个项目还没有会话」+「说一件事，让 agent 开始干活。」+「新建会话」+ 示例 chips。
- **加载**：骨架块 `#EDEEF1`、`--radius-sm`、1.4s 脉冲（`prefers-reduced-motion` 时静止）；左栏 5 行、内容区 3 块。
- **错误**：内联 banner：`--danger-bg` 底、左 3px `--danger`、`--radius-sm`、内边距 10 12；16px alert 图标 + 13/20 标题 600 + 12/18 `--text-2` 说明 + 右侧次按钮（重试）。不用整页红字。

### 3.5 Composer 与队列 tray

- **队列 tray**（在 composer 上方、同宽 820 居中，间距 8）：头行高 28：12/18 600 `已暂停 · 5 条未发送`（或 `2 条等待发送`）+ 右侧 Secondary sm `恢复发送` / Ghost sm `清空`；卡片 `--bg-surface`、1px `--border`、`--radius-md`、`--shadow-xs`、内边距 10 12、卡间 6；卡片首行：消息文本 13/20（最多 3 行截断）+ 右侧状态 pill（12/18：等待发送=neutral、已暂停/未发送=warning 浅底、发送中=primary soft、发送失败=danger 浅底）与时间 12/18 muted；动作行 ghost sm：`立即发送` `编辑` `删除`（hover 才完整显示图标，触屏常显）。默认最多露出 2 张，其余收在 `展开全部 N 条`。
- **Composer 卡片**：`--bg-surface`、1px `--border`、`--radius-lg`（12）、`--shadow-sm`、贴底 `--bg-app` 上渐隐 24px；内边距 12 12 8。textarea 无边框、14/22、auto-grow 44→200、占位 `--text-placeholder`（空闲：「继续说点什么…」；运行中：「这一轮还在跑，可以接着说（默认排队，可切直送）」）。底部工具行高 32：左 = agent 小 chip（12/18，点开可看当前 agent）+ 排队/直送切换（segmented 28px 高，选主色软底）；右 = Primary「发送」md（36？统一 md 32）+ 快捷键提示 tooltip。**删除**：框外重复的长说明句、框内重复标题「继续这个会话...」、以及「发送后会以同一会话继续（沿用第一次的权限档）…」这类开发向文案（必要提示收进占位与 tooltip）。
- **停止**：运行中显示在底部工具行左侧（或状态行右侧）作为 Danger-次按钮 28px：`■ 停止`，不再大红实心；底部主按钮始终是「发送」。

### 3.6 Diff 卡与代码块

- **本轮改动卡**（默认折叠）：`--bg-surface`、1px `--border`、`--radius-md`；头行高 36：chevron + `本轮改动` 14/500 + `3 个文件` 12 muted + `+42 −17`（+ `--success` / − `--danger`，12.5 tabular）。
- **文件行**：高 32；左：11/16 500 badge（修改=warning 浅底字、新增=success 浅底字、删除=danger 浅底字）+ 文件名 mono 12.5 + `+N −M` 着色；右：ghost 复制路径 icon；hover `--bg-hover`；点开该文件 diff。
- **diff 渲染**：unified diff，mono 12.5/20；`@@` hunk 行 `--diff-hunk-bg` + `--text-muted`；新增行 `--diff-add-bg`/`--diff-add-text`；删除行 `--diff-del-bg`/`--diff-del-text`；行号列 36px 右对齐 muted；最大高 360 内部滚动；没有正文不渲染展开器。
- **代码块**（Markdown 内）：1px `--border`、`--radius-md`、overflow hidden；头行高 28、`--bg-surface-2`、左语言标签 11/16 muted、右 ghost sm「复制」「自动换行」；代码区 mono 12.5/20、内边距 10 12、横向滚动。

### 3.7 图标集（16px 内联 SVG，stroke `currentColor` 1.5，`fill:none`，`stroke-linecap/linejoin: round`）

需要：`plus`、`chevron-down / right / left`、`folder`、`message-square`（会话）、`send`（↑）、`stop`（■）、`copy`、`check`、`x`、`alert-triangle`、`info`、`download`、`pencil`、`trash`、`more-horizontal`、`rotate-ccw`、`clock`、`file-text`、`git-compare`、`wrap-text`、`arrow-down`（回到最新）、`loader`（CSS 旋转）。实现为一个内联 SVG symbol 表 + `<svg class="icon"><use href="#i-copy"/></svg>`，CSS `.icon{width:16px;height:16px;stroke-width:1.5}`；不引图标库、图标字体或外链。

### 3.8 交互状态与无障碍

- hover：背景变 `--bg-hover`（或描边 `--border-strong`），120ms；active：再深一档（`--bg-active` / `--primary-active`），不做位移缩放；focus-visible：`--focus-ring`；disabled：45% 透明、`cursor:not-allowed`。
- tooltip：`--bg-surface` 反色不用；用 `#1F2937` 底、白字 12/18、`--radius-sm`、`--shadow-md`，延迟 400ms。
- 滚动条：6px、thumb `--border-strong`、`--radius-full`；`prefers-reduced-motion: reduce` 关闭脉冲与展开动画。
- 键盘焦点顺序与可见性保持（现有验收项不变）。

---

## 4. 优先级

### P0（必须；去掉最「简陋」感、一眼像成品的 12 项）

| # | 项 | 改哪里（对照 §0） | 验收怎么看 |
| --- | --- | --- | --- |
| P0-1 | **清掉开发调试残留** | 删除左栏左下「未归属 / 旧原型」盒子（未归属会话改折叠二级分组，仅在有时出现）；删除左栏品牌副标题；项目页键值表改为：项目名 20/600 + 一行 13/20 路径（中间截断、可复制）+ 一行 agent/默认权限 chip + 主按钮「新建会话」；权限长句改人话（「可改文件并运行命令」，「完全访问（谨慎）」放 高级） | 截图上搜不到「旧原型」「概览」「权限档」「非 OS 沙箱」「不弹审批」「diff 来自 git」等字样 |
| P0-2 | **落地字阶与字重** | 全站按 §2.1：base 14、区块/顶栏标题 16/600、页面标题 20/600、meta 12、mono 12.5；数字 tabular | 对比截图：大小/粗细至少 3 级可辨；无 12px 正文 |
| P0-3 | **换颜色 token** | §2.2 全量替换现有灰蓝/单蓝；`--bg-app` / `--bg-surface` / `--border` / `--primary` / 四状态色；文字对比 ≥ 4.5:1 | 取色器核对 token；抽查 3 处灰字对比 ≥ 4.5 |
| P0-4 | **按钮与图标体系** | 主/次/幽灵/危险四类 + 三尺寸；停止改 Danger-次按钮；「+ 添加项目」「改标题」「返回」「查看过程」换 16px 内联图标 + ghost/secondary；实现 §3.7 图标表 | 每个画面只数出 1 个 Primary 实心按钮；界面无「← ＋ ✎」字符图标；停止不再是红色实心 |
| P0-5 | **会话页顶栏去表单化** | 去大卡片、带框标题输入框、「改标题」按钮、目录/权限密集行；改 52px 顶栏 + 标题（hover 铅笔就地编辑）+ 一行 12/18 meta + 次按钮导出 patch | 顶栏高 ≈52；标题不是输入框外观；meta 单行不换行（1280 宽） |
| P0-6 | **时间线排版（用户气泡 + 最终输出扁平文档流）** | 用户消息 soft bubble 10 圆角 14/22；agent 最终输出无气泡，带 20px agent 标识 + 正文 14/22；内容列 max-width 820 居中；轮间距 24 | 1280/1440 下内容列居中 ≤ 820；用户/agent 两种形态一眼可分；无原始长路径挤行 |
| P0-7 | **结果行 + 查看过程折叠行** | 统一 32px 结果行（状态点 + `已完成 · 工作了 22 秒 · 改动 1 个文件 · 命令 3 条`；右侧 ghost `查看过程 (11 步 · 3 条命令)` + chevron）；删「最终回复（已在上方显示）」与裸露的 `approval: Bash — …` 原文（改折叠工具行） | 结果行文字格式一致、单位统一；展开后无「approval:」「查看详情」字样；最终输出只出现一次 |
| P0-8 | **Composer 重构** | 820 居中白卡 radius 12 shadow-sm；textarea 无框 auto-grow；占位短句；底部工具行左 agent chip + 排队/直送切换、右 Primary「发送」32；删除框外长说明与重复标题 | composer 高 ≤ 140（空时）；框外无解释段落；发送是唯一主按钮 |
| P0-9 | **队列 tray 视觉** | §3.5：tray 头 12/600 + 次按钮「恢复发送 / 清空」；卡白底 radius 8 border shadow-xs；状态 pill 用颜色 token；动作 ghost sm；默认最多 2 张 + 展开全部 | 截图里 tray 与 composer 是两块清晰分离的卡；「已暂停 / 等待发送 / 发送失败」各有 pill 色；无「#1 11:54:14 已暂停」堆叠 |
| P0-10 | **Diff 卡与代码块** | §3.6：本轮改动头行 +N −M 着色；文件行 badge + mono 文件名 + 增删 + 复制 icon；diff 增删浅绿/浅红底 + hunk 底；代码块统一头行（语言 + 复制 + 自动换行）；删「diff 来自 git…」说明句 | 打开 diff 截图能看到 + 绿 / − 红底色与 hunk；文件行有「修改」badge 与复制图标；代码块有头行 |
| P0-11 | **左栏树精修** | §3.3：宽 248、`--bg-surface-2`、品牌行 15/600 + Secondary「添加项目」；项目行 32、会话行 44 两行 + 状态点；选中软主色 + 会话左竖条；hover 显 ＋/⋯；右 1px 边框 | 侧栏宽 240–260；项目行/会话行高度差可测（32/44）；选中行有软主色底；无底部调试盒 |
| P0-12 | **空状态 / 加载骨架 / 错误基线** | §3.4：空态 40px 图标圈 + 16/600 标题 + 说明 + Primary CTA + 示例 chips；列表/内容骨架脉冲；错误内联 banner（左 3px danger）；新建会话页去「权限档」大卡，收进折叠「高级（agent 与权限）」 | 无项目/项目无会话/新建会话三张截图都有明确的主视觉与唯一主按钮；新建页首屏只有目标输入 + 示例 + agent（默认已选）+ 开始 |

**P0 完成判据**：用同一组 12 张截图（01 项目已添加、02 新建会话、03 运行中、05 已完成折叠、06 查看过程展开、07 diff 展开、10 停止暂停 tray、12 项目树、15 历史重开、17-lg 1440、17-md 1280、17-sm 960，加上空项目 / 失败态）对比：无调试残留文案、字号 ≥3 级层次、主色/状态色全部走 token、每画面 1 个主按钮、图标为 SVG、内容列 ≤ 820 居中、状态行/diff/代码块/空态/错误均符合 §3。

### P1（可选，P0 之后）

- 暗色主题（§2.2 暗色 token + `prefers-color-scheme` 切换）。
- 左栏宽度可拖拽与折叠动画（View Transitions 风格）、会话行 hover 预览卡。
- 「查看过程」展开动画（180ms 高度过渡）、diff 行号点击复制行。
- 空态轻插画（纯 SVG 线性，不引 3D/位图）。
- 细滚动条、菜单与 tooltip 阴影微调、按钮点击轻反馈（`--primary-active`）。
- 新建会话页 agent 卡片微缩版（图标 + 版本 + 可用绿点）。
- 结果行摘要中的「轮次 N」与侧栏同步的高亮动画。

### 不做（明确拒绝）

- Webfont / 图标字体 / 图标库 / CSS 框架（只用系统字体 + 内联 SVG + 原生 CSS 变量）。
- 玻璃拟态、渐变背景、大圆角 20+、彩色大色块、动效炫技、吉祥物/插画重资产。
- 改流程与功能（本规范只动视觉与表现层：不改「项目 → 会话 → 轮」模型、不加设置页、不加主题编辑器）。
- 自定义主题 / 换肤面板、暗色优先、精细主题 token 编辑器。

---

## 5. 验收（QA / 走查怎么判）

1. **逐项对照 P0 表**：每项在其「验收怎么看」列写具体判据，走查截图存档到本文件同目录或 discovery 的 evidence。
2. **token 抽检**：页面主按钮、边框、主/次文字、状态色取自 §2.2；抽查 3 处灰字与白底对比 ≥ 4.5:1（可用对比度工具）。
3. **无调试残留词**：全站 `Ctrl+F` 无「旧原型」「权限档」「概览」「非 OS 沙箱」「不弹审批」「diff 来自 git」「最终回复（已在上方显示）」「approval:」「查看详情」。
4. **每画面 1 个主按钮**：无项目 / 项目无会话 / 新建会话 / 运行中 / 已完成 / 已停止 / 失败 各截 1 张，数 Primary 实心按钮 = 1。
5. **菜单位 / 空态 / 骨架 / 错误**：四个画面各截 1 张，按 §3.4–3.5 判。
6. **不改流程**：走查 `docs/experience.md` 的 13 步走查清单，行为与文案不变（除本规范指定删改的说明句）。
