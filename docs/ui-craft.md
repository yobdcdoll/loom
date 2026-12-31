# BATON UI 工艺规范（第二轮：深色近单色，对齐 T3 / Orca 观感）

日期：2026-12-30 ｜ 作者：product ｜ 状态：活文档（product 维护）· 只改表现层，不改流程 / 功能  
前置：`docs/ui-polish.md`（第一轮 P0 已做）。本文件解决「比之前好一点但没到精致」——**换气质，不是补条目**。  
基准截图：T3 `D:/workspace/t3code/.github/readme/hero.webp`；Orca `git show HEAD:docs/assets/readme-hero.jpg` 与 `chat-or-terminal.poster.jpg`（已导出 hero.jpg / chat.jpg）；现状对照 `baton-spike-d1d3/experiments/shell/ui-polish/after/01–14*.png`。

---

## 0. 一句话方向

**BATON 要像 Orca / T3 那样的深色近单色工作台：近黑分层表面 + 发丝细边 + 亮墨文字 + 一条低饱和琥珀只做小标记。**  
主参照 **Orca 本体**（左侧项目/会话树 + 主区会话，密度与信息结构最像 BATON）；**T3 Code 只借输入区与折叠状态行**（`Worked for 2m 14s ›`、大圆角 composer、`3 changed files +71 −2 · Open diff` 汇总卡、右侧弹层菜单）。**不做营销风大留白**，不做渐变 / 玻璃 / 彩虹 / 大色块。

从参照截图看到的共同气质（照做）：

- **近黑分层**：画布 #0B0C0E、侧栏 #101113、卡/表面 #15161A、浮层/选中 #1E2024；**层次靠明度差 3–6% + 1px 低对比细边 #222429**，不靠彩色边框。
- **近单色**：正文亮灰白、次级 13px 灰、meta 12px 更暗；**强调色极少且低饱和**（Orca 的琥珀星号 / T3 的暖橙），只出现在运行 spinner、品牌点、焦点环；主按钮是**中性亮面**（近白底深字，T3 的发送）而不是彩色按钮。
- **左栏 = 项目分组 + 会话卡**：卡内标题亮、次级信息（agent / 分支 / 时间）用灰 mono 小字，时间靠右，小状态点 / 旋转；**选中是圆角填充表面（#1E2024），不是左竖条、不是紫底**；分组标题小号、大写字母间距。
- **会话区**：顶部面包屑 `项目 / 会话标题`；内容列**窄居中 760px**；用户消息 = 中性灰圆角气泡（不整行拉伸）；**`Worked for 2m 14s ›` 折叠状态行在回答上方**（可点开过程）；回答是纯散文无气泡、行高舒适、内联代码微底色；表格/清单只有发丝分隔线；文件改动用汇总卡 `3 个文件 +71 −2 · 查看 diff`。
- **输入区（借 T3）**：大圆角 16 深色 composer（min-h 68、padding 16 18 10），短占位 + 底部工具行左右分布：左 = agent chip + 模型选择器（随 agent 变）+ 权限；右 = 圆形发送 / 开始按钮；底部留白克制。
- **字体**：无衬线正文 + 等宽代码；字号不大（正文 15、meta 12–13、标题 16–18 semibold），层级靠字重与明度拉开；图标细线统一 16px；动效少而短。

**亮暗取舍（2026-12-31 更新）**：**默认深色**（老板 + 两家参照的观感 + 近单色最能压住默认组件感 + 深色与代码/diff 同域）；**同时提供一套完整亮色 token（§2.2）并支持「跟随系统 / 深色 / 浅色」**（设置 → 外观，默认 深色；选「跟随系统」时按系统 `prefers-color-scheme` 切换）。两套共用同一语义 token，只换值。

---

## 1. 字体

**结论：自托管开源西文字体 Geist Sans + Geist Mono（SIL OFL 1.1，不走 CDN），中文回退系统字体。** 许可核过：Geist / Geist Mono、Inter、JetBrains Mono 均为 **SIL OFL 1.1**，允许自托管、随包分发、商用；随包附 `OFL.txt` 与版权行，不修改字体名。

| 项 | 选择 | 体积 / 做法 |
| --- | --- | --- |
| 西文 UI / 正文 | Geist Sans 400 / 500 / 600（Latin subset woff2，或 variable） | 合计 < 120 KB；`@font-face` 放本地 `assets/fonts/`；`font-display: swap` |
| 代码 / diff / 次级 mono 信息 | Geist Mono 400（+500 可选） | < 40 KB；用于命令、diff、路径、分支名、时间数字可不用（数字用 tabular sans） |
| 中文 | `"PingFang SC", "Microsoft YaHei UI", "Noto Sans SC", sans-serif` | 不打包 CJK（5–15 MB / 字重不合算）；中文只用 400 / 600，`font-synthesis-weight: none` 防伪粗体 |
| 备选 | Inter（OFL 1.1）/ JetBrains Mono（OFL 1.1） | 任一即可，不混两个西文家族 |

### 字阶（固定 6 档；深色下靠明度 + 字重拉层级）

| Token | 字号 / 行高 | 字重 | 字距 | 用途 |
| --- | --- | --- | --- | --- |
| `--type-display` | 20 / 28 | 600 | -0.01em（仅西文） | 空态标题、项目名 |
| `--type-title` | 18 / 26 | 600 | -0.01em（仅西文） | 会话标题（最多 2 行） |
| `--type-section` | 15 / 22 | 600 | 0 | 分组/面板标题、最终回复里的 h2/h3 降一档 |
| `--type-body` | **15 / 24**（1.6） | 400（强调 500） | 0 | 正文、最终输出、输入框、气泡 |
| `--type-body-sm` | 13 / 20 | 400 / 500 | 0 | 左栏、按钮、辅助说明、次级信息 |
| `--type-meta` | 12 / 18 | 400（数字 500） | 0 | 时间、轮数、结果行、pill（**只用于时间/计数/徽章，不再满屏 12px 灰字**）；分组标题 11/16 600 + `letter-spacing: .06em` 大写感 |
| `--type-mono` | 13 / 21 | 400 | 0 | 代码、diff、命令、路径、分支名 |

规则：一屏字号 ≤ 4 档；字重只用 400 / 500 / 600；中文不设负字距；不用斜体；数字 tabular；按钮 13/20 500。

---

## 2. 色彩 token（深色默认；替换 #4F46E5 整套）

### 2.1 深色 token（v0 唯一主题）

```css
:root {
  /* 近黑分层表面（明度差 3–6%） */
  --bg-app: #0B0C0E;          /* 画布 */
  --bg-sidebar: #101113;      /* 左栏 */
  --bg-surface: #15161A;      /* 会话内卡片、composer、气泡外表面 */
  --bg-surface-2: #1B1D21;    /* 代码块底、过程面板、输入底、队列卡 */
  --bg-raised: #1E2024;       /* 浮层菜单 / 弹层 / 选中填充 */
  --bg-hover: #191B1F;
  --bg-active: #22252A;
  --bg-selected: #1E2024;     /* 选中 = 圆角填充，不用彩色底/左竖条 */

  /* 发丝边 */
  --border: #222429;
  --border-strong: #2E3137;
  --border-subtle: #1A1C20;

  /* 亮墨文字（靠明度分层） */
  --text: #ECEDEF;            /* 主文字（对 #0B0C0E ≈ 15:1） */
  --text-2: #A9ACB3;          /* 次级（≈ 7:1） */
  --text-muted: #7C8088;      /* meta / 时间（对表面 ≈ 4.6:1） */
  --text-placeholder: #6A6E76;
  --text-disabled: #4E525A;

  /* 低饱和强调色：琥珀（只做小标记：运行 spinner、品牌点、焦点环、当前会话左侧 2px） */
  --accent: #D08A4B;
  --accent-hover: #E09A5A;
  --accent-soft: rgba(208, 138, 75, .14);
  --accent-border: rgba(208, 138, 75, .34);
  --accent-text: #E3A567;

  /* 主按钮 = 中性亮面（T3 式），不是彩色按钮 */
  --btn-primary-bg: #E9E9EC;
  --btn-primary-hover: #FFFFFF;
  --btn-primary-active: #D9D9DE;
  --btn-primary-text: #141518;

  /* 语义色（低饱和；只出现在点 / pill / 结果行 / 错误 / diff） */
  --success: #5FB98A;  --success-bg: rgba(95,185,138,.13);  --success-border: rgba(95,185,138,.30);  --success-text: #7ECDA3;
  --warn: #D4A049;     --warn-bg: rgba(212,160,73,.13);     --warn-border: rgba(212,160,73,.30);     --warn-text: #E0B36A;
  --danger: #E0705F;   --danger-bg: rgba(224,112,95,.13);   --danger-border: rgba(224,112,95,.32);   --danger-text: #EC8B7D;
  --stopped: #8A8E96;  --stopped-bg: #1A1C20;               --stopped-border: #2A2D33;               --stopped-text: #9FA3AB;

  /* diff（深色半透明底，不刺眼） */
  --diff-add-bg: rgba(63,143,95,.22);  --diff-add-gutter: rgba(63,143,95,.30);  --diff-add-text: #86D3A6;
  --diff-del-bg: rgba(196,86,74,.20);  --diff-del-gutter: rgba(196,86,74,.28);  --diff-del-text: #F0958A;
  --diff-hunk-bg: #17191D; --diff-gutter-text: #5E626A;

  /* 阴影（深色下几乎只用发丝边；浮层才给大阴影） */
  --shadow-xs: 0 1px 2px rgba(0, 0, 0, .35);
  --shadow-md: 0 12px 32px rgba(0, 0, 0, .55), 0 0 0 1px #2A2D33;
  --shadow-composer: 0 -1px 0 var(--border), 0 -12px 28px rgba(0, 0, 0, .35);

  /* 焦点：2px 暗底 + 2px 琥珀环 */
  --focus-ring: 0 0 0 2px var(--bg-app), 0 0 0 4px rgba(208, 138, 75, .65);
}
```

规则：**画面里琥珀（accent）像素占比 < 2%**；语义色只用在 6px 状态点、pill、结果行状态字、错误 banner、diff 行；**不再整卡刷红/刷绿、不再左竖条绿色框**；失败卡只用 2px 左 `--danger` 边；选中用 `--bg-selected` 圆角填充；主按钮永远是中性亮面。

### 2.2 亮色 token（与深色同一套语义，随主题切换）

```css
:root[data-theme="light"] {
  --bg-app: #F4F5F6; --bg-sidebar: #FAFAFA; --bg-surface: #FFFFFF; --bg-surface-2: #F6F7F8;
  --bg-raised: #FFFFFF; --bg-hover: #F1F2F4; --bg-active: #E9EBEF; --bg-selected: #E9F3F0;
  --border: #E4E6EA; --border-strong: #D2D5DB; --border-subtle: #EFF0F3;
  --text: #17191C; --text-2: #4B5563; --text-muted: #6B7280; --text-placeholder: #8A919C; --text-disabled: #B5BAC3;
  --accent: #B06A2C; --accent-hover: #965A24; --accent-soft: rgba(176,106,44,.12); --accent-border: rgba(176,106,44,.34); --accent-text: #8A5322;
  --btn-primary-bg: #1D1F23; --btn-primary-hover: #111214; --btn-primary-active: #2B2E34; --btn-primary-text: #FFFFFF;
  --success: #1F7A4D; --success-bg: #E7F4EC; --success-border: #B7DCC6; --success-text: #1C6B45;
  --warn: #9A620E; --warn-bg: #FBF1E3; --warn-border: #EBD1A8; --warn-text: #8A5A12;
  --danger: #B4422F; --danger-bg: #FBEDEA; --danger-border: #EFC7BF; --danger-text: #A33D2C;
  --stopped: #6B655E; --stopped-bg: #F0EEEA; --stopped-border: #DDD9D1; --stopped-text: #6B655E;
  --diff-add-bg: #EAF5EE; --diff-add-text: #1F6B45; --diff-del-bg: #FBEDEA; --diff-del-text: #A33D2C;
  --diff-hunk-bg: #F4F3EF; --diff-gutter-text: #8B857D;
  --shadow-xs: 0 1px 2px rgba(28,25,23,.05); --shadow-sm: 0 1px 2px rgba(28,25,23,.05), 0 2px 6px rgba(28,25,23,.04);
  --shadow-md: 0 2px 4px rgba(28,25,23,.05), 0 10px 28px rgba(28,25,23,.10);
  --focus-ring: 0 0 0 2px var(--bg-app), 0 0 0 4px rgba(176,106,44,.55);
}
```

**主题切换（2026-12-31 老板要求）**：`html[data-theme="dark|light"]`；设置 → 外观三选一：**跟随系统（按 `prefers-color-scheme` 实时切换）/ 深色 / 浅色**；**默认 = 深色**（不是跟随系统）；选择持久化到本地；切换即时生效无闪烁（启动时在首帧前定好主题）；亮色下 §0 的「近单色 + 单一琥珀 + 中性亮面主按钮变深色亮面」原则不变，对比度同样达标（正文 ≥ 4.5:1）。

### 2.3 qa 二次走查亮色数值 → 深色 token 对照

| qa 点亮色建议 | 深色落地 |
| --- | --- |
| 底 `#f3f4f6`、卡白 + 细边 + 轻影 | `--bg-app #0B0C0E`、`--bg-surface #15161A`（明度差约 4%）+ 1px `--border #222429` + `--shadow-xs` |
| 语义 token、8px 圆角、2px 框 | 见 §2.1；圆角只用 4/6/8/12；失败/暂停卡 2px 左 `--danger` / `--warn` 边 |
| 状态色收敛 | 上面四组语义色（success / warn / danger / stopped），各只成套出现在点/pill/结果行/错误 |
| 正文 15 / 1.65、标题 16–18 | `--type-body 15/24`（1.6）、`--type-title 18/26`、`--type-section 15/22` |

---

## 3. 其它 token

```css
--space-1: 4px; --space-2: 8px; --space-3: 12px; --space-4: 16px;
--space-5: 20px; --space-6: 24px; --space-8: 32px;
--radius-xs: 4px;   /* 行内代码、badge、pill（不再用 999 胶囊） */
--radius-sm: 6px;   /* 结果行 hover、菜单项、小按钮 */
--radius-md: 8px;   /* 卡片、diff、过程面板、队列卡、按钮 md、输入框、示例 chips */
--radius-lg: 12px;  /* composer、浮层菜单、弹层、空态图标圈 */
--radius-full: 999px; /* 只给 6px 状态点与圆形图标按钮 */
--dur-fast: 120ms; --dur-base: 180ms; --ease: cubic-bezier(.2,.8,.2,1);
```

尺寸统一：**按钮高度只有两档 28（sm）/ 32（md）**（空态 CTA 也用 32；删除 36）；输入 32；composer 圆角 12；左栏 **272**；主内容列 **760** 居中；顶栏 56。

---

## 4. 逐屏工艺清单（按 Orca 主区 + T3 输入区；深色；基准 1280×800，1440/960/640 另验）

### ① 空状态首页（无项目 / 项目无会话）

- 左栏照常（272，深色 `--bg-sidebar`）；主区画布 `--bg-app`；空态块宽 380，**在主区水平居中，垂直光学中心 ≈ 主区 44%**（不顶在上方，也不偏左）。
- 图标圈 44×44：`--bg-surface-2` 底 + 1px `--border` + 20px 琥珀线性图标；下 20px。
- 标题 `--type-display`「还没有项目」/「这个项目还没有会话」；下 8px 说明 `--type-body-sm` `--text-2` 最多两行：「添加一个本地代码目录，我会记住它。」/「说一件事，让 agent 开始干活。」。
- 主按钮 = 中性亮面 md（高 32、padding 0 14、radius 8、icon 16）；下 16px 三个示例 chips（高 28、radius 8、`--bg-surface-2`、1px `--border`、13/20 `--text-2`，hover `--bg-hover`）。
- **删除**任何开发说明（`%USERPROFILE%\.baton-trial…` 等）；无视觉重心之外的装饰。
- 加载：44 圆骨架 + 60%/40% 两条骨架。

### ①b 新建会话页（2026-12-31 老板：composer 锚定页面底部，类似 Orca / T3；上方为内容区）

- **布局（上下两段）**：上部内容区（手风琴/可滚动、留白充足）— 居中 760 列：顶部小字项目名 `12/18 --text-muted`、下方 20/28 600 「新会话」或一句轻提示（可选，不堆说明）；中部放 **3 个示例 chips**（高 28、radius 8，`--bg-surface-2` + 1px `--border`）靠内容区中下位置；其余留空。**下部 composer 锚定主区底部**（sticky bottom 0，底距 24px，宽 760 居中，同 ④ 控件）——占位「要完成什么？说结果，不用说步骤。」；**不再垂直居中悬空**。
- composer 为空时**所有配置收在底部工具行 + 摘要行**：底部工具行（高 36，左右分布）左 = agent chip + **模型选择器**（`模型名 ▾`，T3 式，随所选 agent 变，见 ④）+ 权限摘要；右 = **「开始」按钮**（md 32、中性亮面、icon 16）。**一行紧凑摘要**（composer 外下方 8px，12/18 `--text-muted` 居中）：`Claude Code · 可改文件并运行命令 · 默认模型 ›`。
- **不再默认展开「高级（agent 与权限）」大卡**；不出现平铺的 agent 大卡、权限大卡（三个选项卡）、说明段落。
- **摘要 / agent chip 点开紧凑浮层**（宽 340、`--bg-raised`、1px `--border`、radius 12、`--shadow-md`、padding 8，向上弹出紧贴 composer 底缘）：
  - 第 1 段 `Agent`：行高 32–36，左 20 图标 + 名称 13/20 + 状态 12/18 `--text-muted`（如 `可用`）；选中行右侧 16px `✓`（`--accent`），**选中态 = `--bg-selected` 圆角填充，不用琥珀大块**；未安装置灰 + 一句「未检测到，请先安装并登录」。
  - 第 2 段 `权限`：行高 32–36 单选：`只读查看` / `可改文件并运行命令`（默认，一句说明 12/18 `--text-muted`：改代码、跑命令） / `完全访问（谨慎）`——**完全访问收在「风险」折叠里**（点击才展开，展开后一行 `--warn-text` 12/18 风险说明「不弹审批，Bash 可触达项目目录之外」），默认不露出。
  - 底部一行 11/16 `--text-muted`：「模型在本页底部输入框里选；切换 agent 会重置模型列表。」
  - 切换 agent：模型选择器列表立即换成该 agent 可用模型并回到该 agent 默认模型；已选模型若不在新列表 → 回到默认。切换权限不重置模型。
- 摘要行随选择实时更新（`Claude Code · 可改文件并运行命令 · Opus 5.5 ›`）；底部固定区（composer + 摘要行）占主区下方约 1/3，上方内容区不被遮挡；小视口（640×427 宽）下内容区可滚、composer 始终可见。

### ② 左栏「项目 → 会话」树（Orca 式）

- 宽 **272**（240–280 内可拖，可收起为 56 仅图标）；底 `--bg-sidebar`；右 1px `--border`；padding 12 8。
- 品牌行高 36：20px 圆角 5 品牌点（`--accent` 底 + 两条白竖条）+ `BATON` 14.5/20 600；右 Secondary sm「添加项目」（icon 16 + 文字；点击**打开「添加项目」对话框**，见 ②b，不再内联输入）；最右 ghost 28 gear「设置」（tooltip，打开设置，见 ⑧）。
- 分组标题：11/16 600 `--text-muted` + `letter-spacing: .06em`（「项目」）；上 12 下 4；左 8。
- 项目行高 32（padding 0 8，gap 6，radius 6）：chevron 16 `--text-muted` + folder 16 + 名称 13.5/20 500 截断（tooltip 全名）；hover `--bg-hover`，右侧显「新会话」按钮（icon+文字 sm，或带 tooltip 的图标按钮）+ ⋯；选中 `--bg-selected`，名称 `--text`。
- **会话卡**（高 52，padding `6 8 6 28`，两行，radius 6）：第 1 行 = 6px 状态点 + 标题 13.5/20 500 亮色截断（hover tooltip 全名；未查看的已结束 600）；第 2 行 = 11.5/16 `--text-muted` mono-ish：`5 轮 · 11:55`（时间/计数），靠左缩进到标题；当前会话 = `--bg-selected` 圆角填充 + 左 2px `--accent` 细条（y 8–44，radius 1）；hover `--bg-hover`。
- 状态点：运行中 = 6px 描边环 `--accent` 900ms 旋转；失败 `--danger`；已停止 `--stopped`；已完成 `--success`。
- 菜单（右键 / ⋯）：宽 224、`--bg-raised`、1px `--border`、radius 12、`--shadow-md`、padding 4；项高 32、padding 0 8、radius 6、13/20、icon 16 `--text-muted`、右侧快捷键 11/16 `--text-muted`；hover `--bg-hover`；危险项 `--danger-text`；分隔线 1px `--border-subtle`。
- 列表滚动条 6px `#2E3137`；> 50 条虚拟化；无项目空态：左栏顶部保留品牌行 + 下方 64 高虚线框「添加项目」（1px dashed `--border-strong`，radius 8，13/20 `--text-muted`）。

### ②b 「添加项目」对话框（2026-12-31 老板：点开用对话框）

- 触发：左栏品牌行「添加项目」、无项目空态主按钮、项目行菜单「添加项目」——一律打开**模态对话框**（不再内联输入 / 不再直接弹系统目录选择即完事）。
- 规格：宽 480、`--bg-raised`、1px `--border`、radius 12、`--shadow-md`；遮罩 `rgba(0,0,0,.55)`（亮色主题 `rgba(28,25,23,.35)`）；内边距 20；Esc 关闭 = 取消；焦点进入路径输入框；Tab 在框内循环（focus trap）。
- 内容（自上而下，间距 12）：
  1. 标题 16/24 600「添加项目」+ 右上 ghost 24 关闭 ×；副标题 13/20 `--text-muted`：「选一个本地代码目录或粘贴路径。只在这个目录里工作。」
  2. 路径输入（h36、radius 8、1px `--border`、focus 边框 `--accent` + focus ring；占位 `例如 D:\work\my-project`；mono 13/21 或 15/24 等宽？用 body-sm 13/20 普通字体，路径长时横向滚动）+ 右侧 Secondary sm「选择目录…」（调用系统目录选择，回填路径）。
  3. 一行错误位（默认空；出错时 12/18 `--danger-text` + 16 alert 图标）：`找不到这个目录，检查路径是否正确` / `这个目录读不了，检查权限` / `这个项目已经添加过了` / `路径不能为空`。
  4. 底行（右对齐，gap 8）：Secondary「取消」+ Primary「添加项目」（提交中 200ms 后才转 spinner，文案「添加中…」禁用）。
- 成功：对话框关闭 → 左栏出现项目行并自动展开、选中，焦点回主区。

### ③ 会话页（Orca 主区 + T3 会话元素）

- 顶栏 56 sticky `--bg-app/95`（滚动后加 1px `--border-subtle` 底边）：左 ghost 28 返回 + 面包屑 `项目名 / 会话标题`（项目 12/18 `--text-muted`，`/` 更暗，标题 12/18 `--text-2` 截断）；右 Secondary sm「导出 patch」（icon 16）+ ghost 28「⋯」。
- 内容列 **760 居中**（左右留白相等，1440 下左白 == 右白；不再右空 250px）。
- 标题块：标题 **18/26 600** 最多 2 行（line-clamp 2；hover ghost 24 铅笔就地编辑：h32 输入框、focus 边框 `--accent` + focus ring，Enter 保存 / Esc 取消）；下 6px **摘要行** 12/18 `--text-muted`：`Claude Code · 5 轮 · 12-30 11:55`（**不放状态 badge**——状态只在全局一处，见下）；目录 / 权限 / run 在「⋯ → 详情」。
- **轮块（连续文档流，无白卡、无彩条）**：padding `20 0 24`；轮间 1px `--border-subtle` 发丝线；首轮前无线。
  - 用户消息：右对齐气泡？**Orca 式右对齐**（气泡 `--bg-surface-2`、1px `--border-subtle`、radius 12、padding 10 14、max-width 560、15/24 `--text`；底部 caption 11/16 `--text-muted` 右对齐「11:55」）。
  - **`工作了 7 秒 ›` 折叠状态行在回答上方**（T3 `Worked for 2m 14s ›`）：12/18 `--text-muted`，整行按钮 hover `--bg-hover` radius 6，高 28；**运行中**此处替换为运行中状态条（见 ④，唯一全局状态）；**已结束**点击展开 → 紧接下方显示本轮的「查看过程」面板 + 「本轮改动」diff 卡；默认折叠。
  - agent 标识行：20px 圆 `--bg-surface-2` 1px `--border` + 字母 10/600 `--accent-text`（或 6px 琥珀点）+ `12/18 --text-muted`「Claude Code · 11:55」。
  - 最终输出：**纯散文无气泡**，15/24 `--text`；Markdown：h2 18/26 600（上 18 下 8）、h3 15/22 600（上 14 下 6）、段落间距 10、列表缩进 20 行高 24、行内代码 mono 13（`--bg-surface-2` + 1px `--border-subtle` + radius 4 + padding 1 5px、`--text` 略暖）、引用左 2px `--border-strong` + `--text-2` + 左 12、表格表头 13/20 `--text-2` + 行间 1px `--border-subtle`（无竖线）、链接 `--accent-text` 下划线。
  - 结果行（**状态唯一出口，仅已结束轮**）：高 32，hover `--bg-hover` radius 6；左 6px 状态点 + 12.5/18 `--text-2`（状态词 500）：`第 5 轮 · 已完成 · 工作了 7 秒 · 无改动`（为 0 的项省略：无改动写「无改动」、0 条命令省略）；失败轮这里直接写 `第 5 轮 · 失败 · 工作了 35 秒 · <人话原因>`（`--danger-text`）；右 ghost `查看过程 (6 步 · 1 条命令)` + chevron 16；0 值括号省略（只写 `查看过程`）。
  - 查看过程面板：`--bg-surface` 1px `--border` radius 8 padding 8 10 上距 8；work run 行高 28 13/20 500 + chevron 16 + 计数 12/18 `--text-muted`（失败数 `--danger-text`）；工具行 mono 13/21 `--text-2` padding 4 2 hover `--bg-hover` radius 4；命令输出块 `--bg-app` 1px `--border-subtle` radius 6 padding 8 10、max-h 240 内滚、可复制；**run_id / 退出码 / 原始命令只在这里**。
  - **状态只出现一处**：运行中 → 运行中状态条；结束后 → 结果行。页头、托盘头、轮头不再重复状态词。

### ④ Composer + 排队 tray + 运行中状态条（T3 式输入区）

- **运行中状态条**（内容列顶 sticky，顶栏下 8px，高 36）：`--bg-surface` 1px `--border` radius 8 `--shadow-xs`，左 2px `--accent` 细条；左 14px 琥珀旋转环 + `运行中 · 第 4 轮 · 工作了 0:42` 13/20 500 + `· 3 条排队` 12/18 `--text-muted`；右**停止** = 中性次按钮 `--bg-surface-2` 1px `--border-strong` 文字 `--danger-text`（icon 10px 方块 + 停止，h28 radius 6，hover `--danger-bg`）；**不出现红底实心、不出现蓝底整条**。
- **队列 tray**（composer 上方，同宽 760，gap 8；**限高 220、内部滚动、最多露 2 张卡**）：
  - 头行高 28：左 12/18 500 `--text-2`「3 条等待发送」/「队列已暂停 · 5 条未发送」；右：暂停时 Secondary sm「恢复发送」；「展开全部」「清空」收进头行 ghost「⋯」菜单。
  - 卡：`--bg-surface-2` 1px `--border` radius 8 padding 10 12，卡间 6；**无浮动阴影**；草稿/等待卡不铺色（靠边框）；失败卡仅左 2px `--danger` 细条 + 文案 `--danger-text`（不整卡刷红）。
  - 卡首行：消息文本 13/20 `--text` 最多 2 行截断；次行 11.5/16 `--text-muted`：`11:58 · #1` + 状态 pill（高 20、padding 0 6、**radius 4**、11/16 500）：`等待发送`（`--bg-surface`/`--border`/`--text-2`）、`排队中`（`--accent-soft`/`--accent-border`/`--accent-text`）、`发送失败`（`--danger-bg`/`--danger-border`/`--danger-text`）、`已送达`（`--success-bg`/`--success-border`/`--success-text`）、`已暂停`（`--stopped-bg`/`--stopped-border`/`--stopped-text`）。
  - 操作：**主操作一个图标按钮**（h26 28×26 radius 6：等待 → 发送图标「立即发送」；失败 → 重试图标），**次操作收进「⋯」菜单**（编辑 / 删除 / 发送现在）；hover 才显示「⋯」，键盘 focus 可见；不排 4 个文字按钮。
- **Composer**（老板 2026-12-30：输入要大气，模型选择放输入框底部；新建会话页与会话页同一控件）：宽 760、`--bg-surface`、1px `--border-strong`、**radius 16**、`--shadow-sm`（无重影）；**padding `16 18 10`**；textarea 无框 15/24、**min-h 68**（空时 68，一行；长到 200 内 auto-grow）、占位 `--text-placeholder` 短句（新建页「要完成什么？说结果，不用说步骤。」/ 会话空闲「继续说点什么…」/ 运行中「这一轮还在跑，可以接着说（默认排队，可切直送）」）。
  - **底部工具行**（高 36、上距 10，**左右分布**）：
    - **左组**（gap 6，可换行到第二行而不折行内文字）：
      1. **agent chip**：h28、`--bg-surface-2`、1px `--border-subtle`、radius 8、padding 0 8、12/18 `--text-2` + 16px agent 图标 + `▾`（新建页点击开 ①b 同一浮层；会话页只读展示或切 agent 需新建会话）；
      2. **模型选择器**（T3 式，与 agent chip 并排）：h28、透明底、hover `--bg-hover`、radius 8、padding 0 8、`模型名 ▾` 13/20 `--text-2`（`▾` 用 16 chevron-down，不是字符）；**随所选 coding agent 变化**——Claude Code 列 SDK 可用模型 / 别名的友好名（如 `默认（Opus 5.5）`、`Sonnet`、`Haiku`，以 provider 实际返回为准，不写死型号），Codex / DSH 各列各自可用模型；**切换 agent 时立即重置为新 agent 的列表并选其默认模型**；点开为紧凑浮层（宽 260、`--bg-raised`、radius 12、`--shadow-md`，行高 32–36、选中右侧 `✓` `--accent`、选中态 `--bg-selected`，当前项顶部标注「默认」）；无可用模型列表的 agent 显示只读 `默认`；
      3. 会话页额外：权限只读 chip（12/18 `--text-muted`，人话档位；点击看详情，不在会话中改）。
    - **右组**：模式提示（运行中显示 `排队/直送` segmented h28，空闲不显示）→ `↵` 提示 11/16 `--text-muted` → **圆形发送按钮 32×32 `--radius-full` `--btn-primary-bg` 底、`--btn-primary-text` 箭头 16**；新建会话页同一位置换成 **「开始」md（h32、icon 16 + 文字）**；运行中主发送钮仍可用（追加），停止在状态条上。
  - **模型记忆**：新建会话时选择后写入会话；续聊 / 重开该会话沿用同一模型（工具行显示 `Claude Code · Opus 5.5`）；换模型在该会话底部选择器改，下一轮生效；新会话默认 = 该 agent 的默认模型。BATON 只展示和传递用户选的模型名，不写参数调节（温度 / 思考档位等）——那是 v0.1 的事。
  - 不放大段说明；快捷键底部提示只在 hover 时以 tooltip 出现。
- **底部避让（qa 点 1）**：composer 外层 sticky bottom 0，渐变 `linear-gradient(to top, var(--bg-app) 72%, transparent)` 高 28；内容滚动区 `padding-bottom: 156px`；**滚到底时最后一条结果行 / diff 卡底距 composer 顶 ≥ 24px**。**删除浮在内容上的跳底大 pill**——脱离跟随时的「↓ 回到最新」改为 composer 右上角外侧的小圆图标按钮（28，仅脱离时出现，不遮正文；有新内容显示小圆点）。
- 切走 / 最小化不中断；输入法 composing 时 Enter 不提交。

### ⑤ 结果区：diff 卡 / 文件 rollup / 代码块

- **本轮改动卡**（默认折叠；唯一嵌套卡）：`--bg-surface`（不是纯白）1px `--border` radius 8 overflow hidden；卡头高 36 padding 0 10：chevron 16 + `本轮改动` 13/20 500 + `1 个文件` 12/18 `--text-muted` + 右 `+7` `--success-text` / `−1` `--danger-text`（12.5/18 500 tabular）。无改动轮不渲染。
- **文件行**（T3 `3 changed files +71 −2` 式）：高 32 padding 0 10 border-top 1px `--border-subtle`；左：动词 badge（高 18 padding 0 5 **radius 4** 11/16 500：修改 = warn 套 / 新增 = success 套 / 删除 = danger 套）+ 文件名 mono 13/21 `--text` + `+N −M` 着色 12/18；右 ghost 24 复制路径；hover `--bg-hover`；点开该文件 diff。
- **diff 正文**：**不显示 `diff --git / index / --- / +++` 原始头**（从首个 `@@` 起；要原始 patch 用「复制 patch」）；hunk 行高 24 `--diff-hunk-bg` mono 12/18 `--text-muted` padding 0 10；代码行 min-h 20 mono 13/21（深色浅底已按 §2.1）：行号槽 36 右对齐 tabular `--diff-gutter-text`，符号槽 16（`+` `--diff-add-text` / `−` `--diff-del-text`）；新增 `--diff-add-bg`、删除 `--diff-del-bg`，无硬边拼接（整行铺底）；max-h 360 内滚；圆角裁切。
- **卡脚**高 36 border-top 1px `--border-subtle` padding 0 10：左 ghost sm「复制 patch」（icon 16）；**不再出现第二个「导出 patch」**（会话级只在顶栏一处）。
- **代码块**（最终输出 fenced）：1px `--border` radius 8 `--bg-app` 底 overflow hidden；头行高 28 `--bg-surface-2` border-bottom 1px `--border-subtle` padding 0 10：左语言 11/16 500 `--text-muted`、右 ghost 12/18「复制」「自动换行」（icon 16）；代码区 mono 13/21 padding 10 12 横向滚动。

### ⑥ 菜单 / 详情弹层 / 错误 banner / 骨架屏

- **菜单**：见 ②（`--bg-raised` + 1px `--border` + radius 12 + `--shadow-md`）；打开 120ms 淡入 + 2px 上移；关闭即时；子菜单同规格。
- **「⋯ → 详情」弹层**（宽 300）：`--bg-raised` 1px `--border` radius 12 `--shadow-md` padding 12 14；标题 13/20 600 + 关闭 ghost 24；行高 28：左标签 12/18 `--text-muted`（宽 56）右值 12.5/18 `--text`（路径 mono 13 中间截断 + 复制 icon 16）；行间 1px `--border-subtle`；底部 ghost sm「导出 patch」「复制路径」。
- **tooltip**：`--bg-raised` 底、1px `--border-strong`、白字 12/18、radius 6、padding 4 8、`--shadow-md`、400ms 延迟。
- **错误 banner**：`--bg-surface` 底 + 1px `--border` + 左 2px `--danger` 细条（**不再左 4px 或整卡红底**）+ radius 8 + padding 10 12；icon 16 `--danger-text`；标题 13/20 600 `--text` + 正文 13/20 `--text-2`（≤ 2 行）；右 Secondary sm「重试」、ghost「详情」。
- **骨架屏**：色 `#1A1C20`，radius 4（行）/ 6（块）/ 12（卡），1.6s 脉冲（.55→1 透明）；左栏 5 行（32/52/32/52/32）、内容列：标题 60%×26 + 两行 80%/50%×24 + 一块 100%×120；composer 位置不放骨架；`prefers-reduced-motion` 静止。
- **toast**（若有）：底部居中距 composer 72px，`--bg-raised` 1px `--border-strong` 白字 13/20 radius 8 padding 8 12 `--shadow-md`，2.5s；不用于复制。

### ⑦ 图标一致性与 16 / 20 规则

- **只有两档尺寸：16（几乎所有场景）与 20（空态图标圈内、弹层/标题前引导、agent 标识）**；取消 14/12/18 混用；chevron 一律 16。
- 单一线性 SVG 集：`stroke="currentColor"`、`stroke-width="1.5"`、round cap/join、`fill="none"`；**禁止实心图标与 emoji**（状态点、品牌点、圆形发送按钮的箭头除外）。
- 颜色：默认 `currentColor`；弱化 `--text-muted`；hover/选中 `--text`；危险 `--danger-text`。
- 对齐：图标与 13/20 文本垂直居中偏 0.5px，图标与文字 gap 6（按钮内）/ 8（菜单）；图标按钮点击区 ≥ 28×28。
- 必备图标：plus、send（线形箭头）、stop（圆角方块）、back、chevron-{down,right,left,up}、folder、folder-open、message-square、copy、check、x、alert-triangle、info、download、pencil、trash、more-horizontal、rotate-ccw、clock、file、diff、wrap-text、arrow-down、loader-ring（CSS）、gear、sun、moon、monitor、search、external-link。
- 品牌点：20×20 圆角 5，`--accent` 实心 + 两条 2×10 白色圆角竖条（baton 接力棒意象）；不用紫色四点。

### ⑧ 设置页（最小范围，2026-12-31 老板：以后可能会有设置页）

- 入口：左栏品牌行 ghost 28 gear「设置」；会话页「⋯」菜单里也有「设置」。形态：**模态面板**（宽 560、`--bg-raised`、1px `--border`、radius 12、`--shadow-md`；头高 48：标题 15/22 600「设置」+ 右侧 ghost 24 关闭 ×；内容 padding 16 20；分块间距 20；每块标题 12/18 600 `--text-muted` + 行高 40，左标签 13/20 `--text`、右控件）。
- **v0 必须（四块）**：
  1. **外观 · 主题**：三选一 segmented（跟随系统 / 深色 / 浅色），**默认深色**；即时生效；选「跟随系统」时跟 `prefers-color-scheme`。一行说明 12/18 muted：`跟随系统会在系统切换深/浅色时自动切换`。
  2. **默认 · 默认 agent 与默认模型**：新建会话预选的 agent 下拉（Claude Code / Codex / DSH，未检测到置灰注明）+ 该 agent 的默认模型下拉（随默认 agent 变，切 agent 重置——与 composer 模型选择器同一语义）；一行说明：`新会话用这套默认值，可在输入框底部临时改。`
  3. **数据 · 数据目录**：显示留档 / 配置所在目录（mono 13 路径，中间截断 + ghost 复制）+ Secondary sm「打开目录」（系统文件管理器打开）；v0 不提供更改目录。
  4. **关于**：`BATON <版本号>`；开源许可入口（含 Geist / Geist Mono 的 OFL.txt）；不做检查更新。
- **v0 不做 / 延后**：各 agent 配置（Codex / DSH 接入后再扩：可执行路径、默认权限、环境变量）、模型参数（温度 / 思考档位）、快捷键自定义、通知开关、账号 / 登录、语言切换、数据导出 / 清理、更改数据目录、检查更新。
- 交互：所有设置即时保存、无「保存」按钮；每行控件 hover / focus 可见；Esc 关闭并回焦点到触发处。

---

## 5. 第一轮改完仍粗糙 + qa 二次走查 10 点 → 本规范落点

| qa 二次走查点 | 落点 / 改法 |
| --- | --- |
| 1 底栏遮 diff / 消息尾 → 留 24px 底距、删跳底钮 | ④：内容 `padding-bottom 156px`，最后元素距 composer 顶 ≥ 24px；删除内容上的悬浮大 pill，改 composer 右上角外侧 28 圆图标「回到底部」 |
| 2 卡头露 runId · exit 0 + 整行命令 → 藏 runId、exit 0→成功、命令折 | ③⑤：默认只显示人话状态与结果行；run_id / 退出码 / 原始命令只在查看过程；工具行默认折叠 |
| 3 页头 / 托盘 / 卡头重复状态 → 全局一条，卡内只轮次 | ③：页头摘要行不放状态 badge；托盘头不放状态；轮头不放状态；**运行中 = 状态条唯一；结束后 = 结果行唯一**（结果行含轮次） |
| 4 1440 右空 250px、空态巨空 + 开发语 → 限宽居中 | ③ 内容列 760 居中（左右留白相等）；① 空态 380 宽居中、光学中心 44%，删开发说明 |
| 5 底 #fafafa 与白卡同亮 → 底 #f3f4f6、卡细边 + 轻阴影 | 深色映射：`--bg-app #0B0C0E` vs `--bg-surface #15161A`（差 ~4% 明度）+ 1px `--border` + `--shadow-xs` |
| 6 12px 灰字太多 → 正文 15/1.65、标题 16–18、统一 md | §1：body 15/24、title 18/26、section 15/22、次级 13/20；12/18 只给时间/计数/pill |
| 7 绿左框 / 绿药丸 / 红卡 / 紫钮 / 999 圆角混用 → 语义 token、2px 框、8px 圆角 | §2：删每轮绿左框、删整卡刷红、主按钮改中性亮面、pill radius 4、卡 radius 8、composer 12、999 只给状态点 |
| 8 托盘 3 层浮卡 + 4 小钮 → 限高、主操作图标、次收 ⋯ | ④：tray max-h 220、最多 2 卡；卡 `--bg-surface-2` 无浮动影；主操作 1 个图标按钮，次操作收 ⋯ 菜单 |
| 9 左栏 240 截断 → 272px、会话两行、hover 全名 | ②：宽 272；会话卡高 52 两行；标题截断 + tooltip 全名（项目行同） |
| 10 按钮 32/36 混用、图标粗细不一 → 统一高度 + 16px 线性 | §3：按钮只有 28 / 32；图标只有 16 / 20、stroke 1.5 |

第一轮 after 截图的直接观感问题（对应 after/01–12）：

| 图 | 仍显粗糙 | 本规范改法 |
| --- | --- | --- |
| 01-empty | 空态顶在 y≈70 且左偏；下方仍挂 `%USERPROFILE%\.baton-trial` 开发语 | ① 居中光学 44%、删开发语 |
| 全部 | 亮底 + 默认靛蓝按钮 / 淡紫选中 / 淡绿 pill，默认组件味 | §0 §2 深色近单色 + 琥珀小标记 + 中性亮面主按钮 |
| 04-session | 每轮一张白卡 + 左 2px 彩条 = 叠盒子；一轮里「已完成」两处、轮号两处；卡底空 40px | ③ 连续文档流 + 发丝线；状态/轮次只一处；20/24 节奏 |
| 04/06 | 0 值照念：`改动 0 个文件 · 命令 0 条`、`查看过程 (1 步 · 0 条命令)` | ③ 0 值省略，无改动写「无改动」 |
| 04 | 用户灰块 + 12px 灰字 "C" 头像弱；标题 16 在 820 列显小 | ③ 标题 18/26、气泡右对齐 Orca 式、头像 20 圆 `--bg-surface-2` + 字母 |
| 08-running-tray | tray 信息过载（时间戳 + #1 + pill + 4 个文字按钮 + 红字删除）；失败卡整张红底红框；卡影叠成补丁；「展开全部 / 清空」纯文字；跳底 pill 压内容 | ④ tray 限高 2 卡、仅 2px 左边、主操作图标 + ⋯ 菜单、头行收进 ⋯、回到底部移到 composer 外 |
| 06-diff | 露 `diff --git/index/---/+++` 原始头；「导出 patch」在顶栏与卡脚重复；mono 用 Consolas 细碎；composer 盖住最后两行 | ⑤ 从 `@@` 起显示；只留顶栏导出；mono 13/21 Geist Mono；④ 底部 156 留白 + 24 间距 |
| 全部 | 字重偏重无 400 呼吸；无西文字体；中英混排间距不一 | §1 Geist 400/500/600 + 中文 400/600 + 数字 tabular + 统一「数字前后不空格、中英之间不手动加空格」 |
| 左栏 | 选中整行淡紫过显；logo 紫底四点占位；「项目」与「添加项目」同排局促 | ② 选中 `--bg-selected` 圆角填充 + 2px 琥珀细条；琥珀 baton 品牌点；品牌行放「添加项目」 |
| 全部 | 图标实心/线性混用、尺寸 14/16/20 混 | ⑦ 只 16 / 20，线形 stroke 1.5 |
| 全部 | 圆角 12/10/8/6、阴影轻重不一 | §3 圆角 4/6/8/12、阴影 xs/sm/md 三档 |

---

## 6. 「什么算精致」验收判据（可检查）

1. **深色主题一致**：全站无旧亮色/靛蓝 `/4F46E5|2563EB|EEF2FF/` 残留（源码 grep 为 0）；画布 `#0B0C0E`、侧栏 `#101113`、表面 `#15161A`、选中/浮层 `#1E2024` 的四档明度差可量（相邻 ≥ 3% 相对明度）；除 `:root` 外 0 个裸 hex。
2. **近单色比例**：任一截图里琥珀（accent）像素 < 2%；语义色像素 < 5%；主按钮为中性亮面（非彩色）；状态色成套出现在 6px 点 / pill / 结果行 / 错误 / diff。
3. **字体落地**：`document.fonts.check('15px Geist')` 与 `13px Geist Mono` 为 true；无 CDN/外链字体；`OFL.txt` 随包；字重 ∈ {400,500,600}；页面出现的 (size,line-height) ≤ 6 组且全部在 §1 表；body 为 15/24；没有满屏 12px 灰字（12px 只出现在时间 / 计数 / pill / 分组标题）。
4. **栅格与居中**：左栏 272±1；主内容列 ≤ 760 且在主区内水平居中（1440 下左右留白差 ≤ 4px）；顶栏 56；空态块宽 ≤ 380 且垂直中心 ∈ 主区 40–48%；按钮高 ∈ {28,32}；输入 32；间距全为 4 的倍数。
5. **状态唯一性与文案**：同一轮内状态词只出现 1 次（运行中→状态条；已结束→结果行）；轮次只在结果行；页头 / tray 头无状态词；0 值省略；默认界面搜不到 `run_id|run_2026|退出码|approval:|%USERPROFILE%|旧原型|权限档|非 OS 沙箱|diff --git`。
6. **底栏不遮挡**：滚到底时最后一条消息 / 结果行 / diff 卡底部距 composer 顶 ≥ 24px（1440/1280/960/640 四视口脚本量）；无悬浮大 pill 盖正文；「回到最新」只在脱离跟随时以 composer 外 28px 圆图标出现。
7. **卡片与圆角纪律**：轮块无白卡；卡片只用于 diff / 过程面板 / 队列卡 / 菜单 / 弹层；圆角 ∈ {4,6,8,12,full(仅点/圆按钮)}；失败 / 暂停卡仅 2px 左语义边、无整卡色底；卡片 1px border + 至少 `--shadow-xs`，浮层 `--shadow-md`；无双层边框与硬边拼接。
8. **tray 与 composer**：tray 可见卡 ≤ 2、总高 ≤ 220；每卡 ≤ 1 个图标主操作 + 1 个 ⋯；composer 深色大圆角 12 + 圆形发送钮 32；占位一句短句。
9. **图标**：全部 16 或 20、线形 stroke 1.5、无实心/emoji/字符图标；按钮与文字 gap 6；视觉居中误差 ≤ 1px。
10. **交互态与动效**：每交互元素 hover / active / focus-visible（2px 暗底 + 2px 琥珀环）/ disabled 四态可见；动效 ≤ 180ms；`prefers-reduced-motion` 下为 0；无布局跳动。
11. **走查方法**：截 12 状态（无项目 / 项目无会话 / 新建会话 / 运行中 / 排队 tray / 暂停 tray / 失败 / 已停止 / 已完成折叠 / 查看过程展开 / diff 展开 / 详情弹层）× 4 视口（1440 / 1280 / 960 / 640），跑 DOM 量尺 + 对比度（正文 ≥ 7:1 于深底更佳、meta ≥ 4.5:1、占位 ≥ 3:1）+ 文案 grep；1–10 全过 = 精致门槛。
12. **新建会话页简洁**：首屏**不出现平铺的 agent / 权限大卡**（选择题卡、说明段落、版本号列表都不得平铺）；主题 = 大输入框（宽 760、min-h ≥ 68、radius 16）+ 示例 chips + **一行摘要**（`agent · 权限 · 模型 ›`）+ 开始按钮；点摘要才弹紧凑浮层（宽 ≤ 340、行高 32–36、选中 `--bg-selected` + ✓ 不是琥珀大块）；「完全访问」默认收起在风险折叠里；全屏说明文字 ≤ 1 行。
13. **模型选择器**：位于 composer 底部工具行左侧、与 agent chip 并排（`模型名 ▾`，16 chevron，不是字符）；**随所选 agent 变化**——切 agent 立即重置为该 agent 的可用模型列表并回到默认模型（脚本/走查：切 Claude Code→Codex→DSH，列表项随之变、不残留上一个 agent 的模型）；新建会话页与会话页使用同一控件；会话创建后记住模型，续聊与重开沿用（工具行显示同一模型名）；默认 = 该 agent 默认模型；无模型列表时显示只读「默认」。
14. **Composer 是视觉主体**：新建会话页与会话页的输入框宽 760、空时高度 ≥ 68（不露出大块高级配置）、radius 16、padding 16 18 10、底部工具行 36 高左右分布（左 agent/模型/权限，右 发送/开始 圆钮或按钮）；输入框是首屏最大、最亮的表面块（面积 ≥ 空态块 / 列表块）。
15. **新会话 composer 锚底**：新建会话页 composer **锚定主区底部**（底距 24px、sticky bottom 0、宽 760 居中），上方为内容区（项目名 + 示例 chips + 留白）；不再垂直居中悬空；小视口（640×427）内容可滚、composer 与摘要行始终可见；保留 agent chip + 模型选择器 + 摘要行 + 开始按钮。
16. **添加项目对话框**：点「添加项目」弹模态对话框（宽 480、radius 12、`--shadow-md`、遮罩），含路径输入 +「选择目录…」+ 取消 / 添加项目；错误提示有三种（找不到目录 / 读不了 / 已添加过）且为 `--danger-text` 行内文案；Esc = 取消、焦点进入输入框、焦点圈在框内；**不再内联输入或直接弹系统目录选择即完成**；成功后关闭并展开新项目。
17. **主题**：默认深色；设置 → 外观可选 跟随系统 / 深色 / 浅色；切到浅色后全部 token（§2.2）生效——画布 #F4F5F6、表面 #FFFFFF、文字 #17191C、主按钮深色亮面、正文对比 ≥ 4.5:1；「跟随系统」下改系统 `prefers-color-scheme` 即时切换；选择持久化；刷新无白闪；两套主题下同一截图检查无残留硬编码颜色。
18. **设置页**：从左栏 gear 或会话「⋯ → 设置」可打开；最小四块 = 外观（主题）/ 默认（默认 agent + 默认模型，模型随 agent 变）/ 数据（数据目录路径 + 打开目录）/ 关于（版本 + 许可）；即时保存无保存按钮；不含 agent 配置、快捷键、通知、账号、语言、检查更新（列为延后）。

---

## 7. 落地顺序（建议一天）

1. **换主题**：§2 深色 token + §1 字体（全局观感立刻变 T3/Orca 气质）。
2. **底栏避让 + 状态唯一**（qa 杠杆 ①③）：内容 padding-bottom 156、删跳底 pill、状态只在状态条 / 结果行、去 0 值。
3. **左栏 272 + 两行会话卡**（②）；空态居中 + 删开发说明（①）。
4. **会话页改连续文档流**：去每轮卡 / 彩条、标题 18/26、`工作了 X 秒 ›` 折叠行、用户右气泡、散文 15/24（③）。
5. **composer + tray 减负**（④）：大圆角 composer + 圆形发送；tray 限高 2 卡 + 图标主操作 + ⋯。
6. **diff / 代码块 / 菜单 / 错误 / 骨架**（⑤⑥）与 **图标统一 16/20**（⑦）。
7. **隐藏技术暴露**（qa 杠杆 ②）：run_id / 退出码 / 原始命令只进查看过程 / 详情；权限人话档位。
8. 按 §6 跑量尺、对比度、文案 grep 与 12×4 截图验收。

### 2026-12-30 老板追加（新建会话页 / 模型选择 / 大气输入框）

- 新建会话页去平铺大卡，改「大输入框 + 示例 + 一行摘要（agent · 权限 · 模型 ›）+ 开始」；摘要点开紧凑浮层选 agent / 权限；完全访问收风险折叠（①b）。
- 模型选择器放 composer 底部工具行、与 agent chip 并排，随 agent 变、切 agent 重置；新建页与会话页同一控件；会话记住模型、续聊沿用（④）。
- composer 大圆角 16、min-h 68、padding 16 18 10、底部工具行高 36 左右分布（④）；验收见 §6 第 12–14 条。

### 2026-12-31 老板第 4 轮试用反馈（已并入）

- 新建会话页 composer **锚定页面底部**（①b，验收 §6-15）；添加项目改成**对话框**（②b，验收 §6-16）；亮色 token 补全 + 主题「跟随系统 / 深色 / 浅色」，默认深色（§2.2，验收 §6-17）；设置页最小四块与延后清单（⑧，验收 §6-18）。subagent 显示与直聊边界、桌面里程碑见 `docs/experience.md`。
