# LOOM 阶段一独立验收判据（issue #8 + #11；已按 D1–D18 对齐）

- 作者：qa（独立验收）
- 日期：2026-12-31（v2，按已批准设计文档 `docs/design/phase1-visibility-design.md` D1–D18 对齐）
- 依据：GitHub issue #8（可见性三件套）、issue #11（subagent 只读视图）、`docs/visibility.md`、`docs/design/phase1-visibility-design.md`、issue #17（文档/版本工作流）
- 已批准口径（D1–D18，摘要）：
  - D1 看板列顺序 **Active · Idle · Done · Closed**；D6 只用 `closedAt: string|null`（无 `archived`），Closed 默认隐藏在侧栏，可 Reopen；D3 关闭运行中会话 = `Stop and close` 确认（cancel 后 `closedAt`，Reopen 落 Done·Stopped；不带 stop 调 close 返回 409 `SESSION_RUNNING`）；D7 failed/stopped/incomplete 留在 Done 带徽标；D8 context 仅文本估算 `≈ 42k tokens in context (estimate)`，只在 Active 卡 + Details + transcript，无进度条/百分比；D18 `Waiting for you` 仅结构化信号存在才显示（当前无信号则休眠，不靠文本推断）。
  - D2 右侧面板单面板 tabs **Files · Diff · Preview · Transcript** + `+` picker（Diff 头部读作 `Changes in this session`；Preview 从 Files/Markdown 链接打开）；D9 后端 project-scoped 只读 API + realpath 限制、1 MiB 预览上限、UTF-8 only、不渲染 SVG/HTML、diff 仅来自 archive、测试路径穿越；D12 面板默认关闭，open/width 全局记忆，tabs/active 每 session 记忆（last-session fallback）；D15 纯文本查看器（无高亮/无图片/无 SVG，mono 13/21 + 行号 + wrap toggle）。
  - D4 看板最小客户端搜索（title/project/agent）+ 排序（Last activity 默认 / Title）+ 项目过滤 + 列计数；D5 侧栏最小客户端搜索（项目名 + 会话标题，`/` 聚焦、Esc 清除、空态 `No projects or sessions match.` + Clear、无后端/无全文检索）。
  - D10 子代理视图放 **center Session view 内替换主时间线** + `Main › <subagent>` breadcrumb，右面板保留；内联展开仍是 `View process` 内默认，另有 `Open in view` 目的地；记录 start/end 时间得耗时。D11 **48px rail**（20px icons；Sessions / Board / Running count / Settings + 隐藏 `#rail-bots` `#rail-rooms` reserved issue-9；Running count 为 0 隐藏，点击滚动到侧栏 Running）+ 272px sidebar 可折叠到 56px（单 toggle，不拖动 resize）；D14 Board/Sidebar 实时用 `GET /api/board` 2s 轮询（可见时；hidden 暂停）+ 现有 per-run SSE；D13 native agent logs：slice 2 先做禁用 checkbox + 诚实文案 `Native logs aren't available for this agent yet.`（不猜路径），后续如实现再按附件规则验；D16 搜索/排序按 D4/D5 已批准；D17 顺序 **S2 → S4 → S3 → S5**；D18 如上。
- 排期：老板已放宽；每片 2–3 天，不压缩验收项。每片一个 PR 到 main（英文标题/正文，关联对应 issue；PR 正文写改动范围、测试数字、验收结论），版本修订号 +1；qa 在设计口径更新后同步本文件。
- 通用门槛（每片）：`git archive <merged commit>` 干净导出 + 独立数据目录；`npm test` 全绿（仅既有 1 个 POSIX skip）；真实 Claude Code + Codex 小任务（按片覆盖）；旧数据/旧日志兼容；UI 变化 ≤2s 反映；1440×900/1280×800/960×640/640×427（含 125%/1.5x 等效）无整页横向溢出/遮挡；键盘可达、focus 可见、对比度达标；不泄露目录路径/命令原文/凭据到不该出现的位置；英文默认 copy；证据存 `docs/discovery/qa-stage1-<slice>-evidence/`，报告 `qa-stage1-<slice>-acceptance.md`；结论 PASS/PARTIAL/FAIL/unknown + 逐项证据 + P0–P3；只读不改代码，结论由 lead/builder 写回 issue。

---

## 1. 切片 1（A）：侧栏 Running 分区（issue #8 / PR #16）——已验收 PASS 见 `qa-slice1-acceptance.md`

（保留判据备查）A1 跨项目聚合；A2 行字段（项目、标题、agent/model、耗时、当前活动）；A3 实时更新（activity/elapsed 不回退不重复）；A4 点击直达会话+项目树展开/高亮；A5 空隐藏+徽标精确、结束≤2s 移除；A6 跨视图启动/停止≤2s；A7 陈旧/重启/刷新无重复；A8 数据模型不变；A9 四视口/折叠/键盘/对比度；A10 真实 Claude+Codex 证据。

---

## 2. 切片 2（T）：Session transcript 导出 / 预览（issue #8）

范围：规范化 JSONL + 自包含 HTML（slice 2 可先做 overlay/独立预览，slice 4 再挂到右面板 Transcript tab）；内容来自现有事件流/产物；不宣称重建模型真实上下文；敏感提示、默认脱敏、上限；D13 native logs 在 slice 2 用禁用 checkbox + 诚实文案。

| ID | 判据 | 通过条件 / 证据 |
|---|---|---|
| T1 入口与产物 | 会话页找到 Preview/Export 入口；HTML/JSONL 分别导出与预览 | 入口文案不称"完整上下文"；文件名含 `loom-`/session 标识与格式；下载成功；预览不依赖服务端可本地打开；不上传网络 |
| T2 JSONL 规范 | 逐行解析校验 | UTF-8 无 BOM/无截断；每行合法 JSON；含 schema/version 与 session meta；可被独立脚本重建会话；缺失字段规则明确（null/省略） |
| T3 HTML 自包含 | 断网/新浏览器 profile 以 `file://` 打开 | 单文件、inline CSS、**无脚本**、无外部字体/资源/网络请求；中文/长文本/代码/diff 渲染正常；头部含 redaction 状态徽标 + 时间 + "Generated locally by LOOM… Nothing was uploaded."（或等价） |
| T4 内容完整性 | 2 轮真实会话（含 followup/文件改动/命令/失败或取消）+ scripted 边界，对照 events/actions/patch/meta | 逐项核对：每轮用户输入（含 queued/delivered/cancelled 标识；delivered 才进时间线）、assistant 输出（final+中间，标 final）、tool calls 与结果（名/参数/exitCode/stdout/stderr/truncated）、文件读/改（路径/类型/结果）、会话/轮次 meta（project/session/title/agent/model/permission/turnIndex/timestamps/耗时）、usage（每轮/累计）、final status、workspace diff 摘要、嵌套 subagents 按 `parentToolUseId`。无遗漏关键项、无编造；差异列明 |
| T5 上下文诚实性 | 预览、HTML 头/尾、JSONL 元数据、UI 文案 | 明确说明 "not the model's context"（system prompt、注入 skills/MCP、compaction 摘要不可得）；不出现「完整上下文/真实 context 大小」等误导；context 估算仅文本 `≈ … (estimate)`（见 B 切片） |
| T6 Native logs（D13） | 导出对话框检查，分别以 Claude/Codex 会话打开 | 默认 OFF；slice 2 按 D13：checkbox 禁用并显示 `Native logs aren't available for this agent yet.`（或经批准实现后：单独 `native-logs/` 标 raw/uncleaned/来源，缺失诚实提示，不伪造）；不因不可用阻塞导出 |
| T7 敏感警告与默认脱敏 | 导出前观察警告/确认；取消；用含假 `sk-…`/`Bearer …`/`password=…` 样本导出 | 导出前有敏感内容警告与确认，取消不生成文件；`Redact common secrets` **默认 ON**；JSONL+HTML 都替换为 `[REDACTED]` 且不残留原值；对话框声明 best-effort；结构与可解析性不受影响 |
| T8 上限与截断 | 超长单条输出 + 超大会话 | 单条记录 32 KB 截断并有显式 marker/omitted bytes；25 MB 警告、200 MB hard stop（人话错误，不挂死/OOM）；HTML 打开正常 |
| T9 边界/错误 | 空会话/0 轮、仅 failed/stopped/incomplete、旧 v0 run、缺 patch/产物、超长中文/emoji/特殊字符、服务关闭 | 各有诚实空态/提示；不崩溃、不产生损坏 JSON/HTML；不伪造数据 |
| T10 预览交互（若 slice 2 overlay） | 打开/关闭/Esc/滚动/大内容 | 不打断/不修改会话与 composer；键盘可达、focus 归还；关闭后状态正常；长内容虚拟/分页或按设计性能可接受 |
| T11 语言/布局 | 1440/1280/960/640 四视口 + 对比度 | 新 copy 全英文默认符合 `docs/visibility.md` copy deck；无整页横向溢出/遮挡；对比度达标 |
| T12 真实证据 | 真实 Claude Code + Codex 会话各导出/预览一次 | JSONL 行数/大小、HTML 截图、敏感项核对表、与 events 的对照清单；测试数字 |

---

## 3. 切片 4（P）：右侧工具面板 Files / Diff / Preview / Transcript（issue #8，D2/D9/D12/D15）

范围：T3 风格只读右侧面板（slice 3 可先留 slot + 开关；本片补全能力）；tabs Files · Diff · Preview · Transcript + `+` picker；默认关闭；360–480px、可拖宽（记忆）；窄屏 <960 成 overlay drawer；不打断 center 会话/SSE/composer/tray。

| ID | 判据 | 通过条件 / 证据 |
|---|---|---|
| P1 入口/默认 | 会话页面板按钮、文件路径/`View diff`/`Preview` 触发；首次打开会话 | 默认关闭（D12）；打开后 tab strip 正确；面板只在 Session view（Board 不显示）；关闭/打开记忆；width 360–480 拖动并记忆；刷新/重启保持；非法记忆值回退安全 |
| P2 Tabs 行为 | Files / Diff / Preview / Transcript + `+`；多 tab；`×`；重复打开 | 可同时开 file + diff + preview 等；重复打开同一 path 聚焦已有 tab；per-tab `×`；上限 12 tabs；切换/关闭 tab 不打断 center 会话/输入/排队；每 session 记忆 tabs/active + last-session fallback；键盘可达/`aria` 正确 |
| P3 Files 列表 | 项目文件树/变更文件列表打开文件；长列表；隐藏文件 | 只显示项目内路径；目录/文件层级正确；列表 lazy/上限按设计；不自动打开 `.env`/敏感文件；可键盘导航；空/加载/错误有状态 |
| P4 文件查看器（D15） | 打开新增/修改/未改动文本、空文件、二进制、超 1 MiB、非 UTF-8 | 纯文本 mono 13/21、行号（显示用）、wrap toggle、复制路径、水平滚动；无语法高亮/无图片/无 SVG 渲染（D15）；1 MiB 上限显式截断/提示；二进制/非 UTF-8 显示不可预览提示；只读，不写回，不改工作区 |
| P5 路径安全（D9） | 恶意请求 `..`、`%2e%2e`、绝对路径、UNC、symlink 逃逸、跨项目 id、`/api` 直接访问 | 服务端 project-scoped + realpath 限制拒绝（400/403/404），不能读项目外文件；不泄露服务端绝对路径；测试覆盖全部攻击向量；symlink 不跟随越界 |
| P6 Diff tab | 对照 `workspace.changed` / `workspace.patch`；新增/修改/删除/二进制/no-newline/多文件/无改动/多轮 | 头部 `Changes in this session · N files · +X −Y`（turn 范围时 `Changes in Turn N`，注明 vs session start）；每文件行 status badge + mono path + `+N −M`；逐行 +/- 高亮 `--diff-add-bg/--diff-del-bg`、hunk 头、无 raw `diff --git` 头；二进制/无换行正确；`Copy patch` + `Export patch`（唯一 export 位置，会话顶栏 export 打开此 tab）；空态 `No changes yet in this session.`；与 patch 一致；无改动不伪造 |
| P7 Preview tab | Markdown 文件渲染 + 源文切换；非 md；表格/代码/链接/中文；恶意 HTML | 复用 `markdown.js` 规则；escaped HTML、不执行 `<script>`/`onerror`/`javascript:`、不加载外部图片/iframe；外链点击才开且安全属性；源码 toggle 与渲染一致；frontmatter 处理按设计；非 Markdown 显示 `Preview is available for Markdown files.`；缺失/越界文件给出行内提示 |
| P8 Transcript tab | 打开右面板 Transcript tab 与 slice 2 预览/导出联动 | 复用 slice 2 渲染器；内容与导出 JSONL/HTML 一致；tab 内预览不触发下载；不含模型上下文宣称；敏感警告/脱敏范围与 slice 2 一致 |
| P9 触发联动 | 时间线文件路径/`View diff`/Markdown 本地链接/看板卡 `View diff` | 点击按设计打开对应 tab/文件（md 预览或 Files 查看器）；解析相对于项目根；越界面路径显示 `This file is outside the project directory.`；打开后 focus 到 panel tab/viewer heading；关闭 panel focus 回触发器；不打断 center 滚动/SSE |
| P10 只读隔离 | 面板内所有交互尝试编辑/快捷键；对比工作区/会话 | 无编辑/保存/删除/终端/发送入口；文件与 git status 不变；不阻断 composer/tray/停止/导出/续聊；运行中 SSE 继续更新 timeline；关闭面板后 center 布局恢复，无内容丢失 |
| P11 实时/回放 | 真实/scripted 运行中改文件、新 Markdown 输出；结束后刷新/历史重开/重启 | 文件/diff 按 workspace.changed/轮次结束刷新（不闪烁不丢）；Markdown 随输出更新（按设计）；history 重开内容一致；per-session 内容不串；刷新后 tab/状态按记忆恢复 |
| P12 大文件/性能 | 数 MB 文件、大 diff、长 md、多 tab、快速切换 | 1 MiB/上限截断或 lazy render，无主线程卡死/OOM；加载态/错误提示清晰；不拖慢 center SSE；`Show more`/分页按设计 |
| P13 布局/四视口 | 1440/1280/960/640（含 125%/1.5x 等效）；窄屏 overlay | 48+272+panel(400)+center 在 1280 仍可用：composer/停止/导出不被遮挡，无整页横向溢出（允许面板/diff 内部滚动）；<960 成 overlay drawer（按设计），可关闭/回退；对比度/键盘/focus/滚动正常 |
| P14 状态/异常 | 无文件/无 diff/无 md、服务重启、删除中的文件、权限错误、旧会话 | 各空态/错误人话 copy；不白屏/不崩溃；旧会话无新字段正常；不向未验证路径发请求 |
| P15 真实证据 | 真实 Claude 与 Codex 会话各一次：Files/Diff/Preview/Transcript 截图、越界/恶意 md/大文件测试 | 截图 + DOM/API + 网络 0 外链核对；测试数字；与设计文档一致 |

---

## 4. 切片 3（B）：页面骨架（48px rail + 272 sidebar）+ 看板 + 侧栏最小搜索（issue #8，D1/D4/D5/D6/D7/D8/D11/D14/D18）

范围：左侧 48px icon rail + 272px sidebar（可折叠 56）+ center 在 Session/Board 间切换；Board 四列（Active · Idle · Done · Closed）；Board 头部最小搜索/排序/项目过滤；sidebar 最小搜索；Closed 闭环（`closedAt`）；Running 与 Board Active 同 predicate；轮询实时；context 估算文本。

| ID | 判据 | 通过条件 / 证据 |
|---|---|---|
| B1 48px rail（D11） | 打开页面；检查 rail/侧栏/主区几何；点击图标 | rail 宽 **48px**、20px icons、tooltip；含 brand、Sessions、Board、Running count（=0 隐藏；点击滚到侧栏 Running）、Settings 底部；隐藏 `#rail-bots`/`#rail-rooms`（`data-reserved="issue-9"`，不可见）；当前项 `--bg-selected` + 2px accent tick；键盘可达/focus；侧栏 272px、折叠到 56px toggle 并记忆；原 sidebar brand/gear 迁移后功能仍可用（Add project/Settings 入口可达） |
| B2 Board 入口/视图切换 | 点 rail Board / Sessions；侧栏与 Running 保持 | Board 为主区 view（非 modal）；切换只改 center；侧栏 Running/树保持可见；返回 Sessions 恢复原会话/项目；Board 默认不显示右面板；`#hash`/刷新保持合理 |
| B3 四列与精确顺序（D1） | 构造各状态会话并看列顺序/归属 | 列从左到右 **Active · Idle · Done · Closed**；每列头部计数；每会话仅一列；Active=有活跃 run（与侧栏 Running 同集合、同 count）；Idle=未开始首轮 或 仅结构化等待信号（D18；无信号不显示 Waiting，不靠文本猜）；Done=最近轮结束（成功 Completed/失败 Failed/用户 Stop→Stopped/incomplete→Incomplete，D7）；Closed=显式 closedAt；列按最后活动倒序；无卡片拖拽 |
| B4 卡片字段（D8） | 逐卡对照 session/turn/usage/meta | 标题、项目、agent & model、状态徽标、last activity、累计 tokens（`128.4k tokens` 风格；缺失 `—`，绝不 0 误导）、elapsed（定义清楚一致）；Active 卡另显当前活动 + 实时计时；无 `undefined/NaN`；长标题截断+tooltip；卡可键盘打开/菜单 |
| B5 Context usage 诚实（D8） | Active 卡、Details、transcript header；构造缺 usage | 仅文本 `≈ 42k tokens in context (estimate)`（`≈` + `(estimate)` 均在，依据最后请求 input+cache tokens）；只在 Active 卡 + Details + transcript（不刷满所有卡）；无进度条/百分比/分母/任何进度可视化（UI、board、preview、JSONL/HTML 全局 grep 验证）；缺 usage 显示 `—`/`Unknown`，不猜 |
| B6 状态流转矩阵 | Active→Done（成功/失败/停止/incomplete）、Idle→Active、Done→Active（续聊/恢复队列）、自动排队下一轮保持 Active 不闪 Done（按 spec）、Closed 重开→Done/Idle | 每格截图/API/DOM 核对；失败/停止/incomplete 留 Done 正确徽标；无自动 close；`Waiting for you` 仅在结构化信号出现时显示（无则不显示） |
| B7 Close/Reopen 闭环（D3/D6） | 关闭 Done 会话；重开；刷新/重启；对 Active 会话菜单关闭 | Close 写入 `closedAt`（ISO string）并持久化；卡移 Closed；侧栏默认隐藏 Closed（选中/Waiting? 按 spec）；Reopen 清除/置 null 并回派生列（latest Done 保持子徽标；未跑→Idle）；刷新/重启保持；Active 显式 **Stop and close** 确认→停止 run（保留部分输出/改动）→closedAt，Reopen 显示 Done·Stopped；不带 `stop:true` 调 close 返回 409 `SESSION_RUNNING`；失败乐观回滚/人话报错；无 `archived` 字段 |
| B8 数据兼容/API | 旧 `sessions.json`（无 closedAt）、非法 PATCH、旧日志；API session list/detail | 旧存储加载不报错、缺省未关闭；`closedAt` 类型校验（string|null/undefined → null；其他 400/corrupt）；新字段向后兼容；旧 run/session 正常显示；非法 close/reopen 请求 400/404/409 正确；不会静默清空 store |
| B9 侧栏最小搜索（D5） | 输入项目名/会话标题片段；`/`；Esc；Clear；大小写/中文；无匹配 | 纯客户端、不发请求；大小写不敏感子串匹配项目名 + 会话标题；匹配项目自动展开、非匹配行隐藏、项目名命中显示全部其会话；清除后恢复原展开/选中；空态 `No projects or sessions match.` + `Clear filter`；`/` 聚焦（输入框/composer/IME 中不触发）；Esc 清除并回焦点；搜索时不干扰 Running 行点击/键盘 |
| B10 Board 最小搜索/排序/过滤（D4） | Board 头部输入搜索、切换 sort、项目过滤 | 客户端过滤 title/project/agent（与侧栏共享代码/行为一致）；排序默认 Last activity、可切 Title（若仅一项则隐藏，按设计）；项目过滤 `All projects ▾` 与侧栏选择联动（手动 pick 优先）；列计数随过滤更新；空态 copy；不请求后端搜索；状态按设计记忆 |
| B11 实时/轮询（D14） | 运行中/结束/停止/close/reopen；hidden 标签页；多项目 | 可见时 ≤2s 状态流转（`GET /api/board` 2s 轮询 + 现有 SSE；与侧栏 Running 同步，无闪烁/重复/幽灵卡）；`document.hidden` 暂停轮询（恢复后补齐）；服务重启从磁盘恢复；与侧栏 Running 计数一致 |
| B12 布局/响应/可达 | 1440/1280/960/640；四列/卡片/rail/搜索；键盘/focus/对比度 | 四列在宽屏完整；<960 允许看板列横向滚动、不整页溢出；侧栏搜索/rail/卡片菜单/过滤/排序键盘可达、focus 可见（`--focus-ring`）、对比度达标；文案全英文默认（含错误/空态） |
| B13 旧数据/回归 | 旧 v0 runs、旧 sessions、Codex/Claude 会话、导出 patch、subagent 内联 | 既有功能不回归（新建/续聊/停止/导出/设置/主题/主题跟随/subagent 内联）；`npm test` 全绿 + 新测试；版本号按 PR +1 |
| B14 真实证据 | 真实 Claude + Codex 会话各进入四列流转（含 close/reopen/stop and close）、搜索过滤、四视口截图 | 截图 + DOM/API + `sessions.json` 对照；轮询延迟测量；无伪造卡片；证据路径 |
| B15 语言/文案 | 全部新增 copy 英文默认，匹配 `docs/visibility.md`/设计 copy deck | 无中文残留（除既有/产品要求）、无内部错误码裸露、空态/菜单/确认文案核对 |
| B16 设计文档对齐 | 对照 `phase1-visibility-design.md` §4.6/§9 与 D1–D18 | 每项标注对应设计条款；未定/冲突项标 unknown 并回 lead，不硬判 PASS |

---

## 5. 切片 5（S）：Subagent 只读视图 + breadcrumb（issue #11，D10）

范围：在 Session view 内以独立只读视图替换主时间线展示一个子代理；breadcrumb `Main › <subagent>` 切换；内联展开仍为 `View process` 默认，另有 `Open in view` 进入该视图；Codex 不显示（不伪造）。

| ID | 判据 | 通过条件 / 证据 |
|---|---|---|
| S1 入口 | 主时间线过程内子代理行（Claude 真实含子代理会话）；Codex 会话对照 | 子代理行保留内联展开默认；提供清楚可点的 `Open in view`/等价入口（按钮/链接，键盘可达）；Codex 或无子代理时不出现入口/空视图（不伪造） |
| S2 视图替换（D10） | 点击 Open in view | 子代理视图替换 center 时间线（不是内联展开/抽屉/右侧面板）；主时间线 DOM 不并存；右侧工具面板（若开）保留；返回 Main 恢复主视图；`#hash`/刷新按设计可恢复或回 Main |
| S3 子代理视图内容 | 对照 events `parentToolUseId` 核对 | 头部：`subagentType · description`（fallback `Subagent`）、状态徽标（Running/Completed/Failed/Stopped/Incomplete）、耗时（startedAt/endedAt 记录得出，缺则 — 不编造）、origin `Turn N`（不暴露 raw `run_...` ID）；content：input prompt（可折叠，保留换行）、background badge（如 true）、thinking/messages、tool calls/commands+输出、返回结果（`Subagent result`）；无主代理内容混入；空内部过程如实显示 |
| S4 只读与限制文案 | 检查视图内可交互控件/快捷键；DOM 文案 | 无输入框/发送/续聊/恢复/编辑/重试/删除子代理入口；显示「一次性子代理，不能直接向子代理发消息或单独恢复；可继续当前会话让主代理再派发」等价英文 copy（与 #11 要求）；不能通过快捷键/URL/旧入口绕过；无假对话 |
| S5 Breadcrumb | 检查顶部 breadcrumb（设计 `Main › Explore — Search files…`）；点击 Main；多子代理 | 顶层含 `Main` + 当前子代理段（type — description，长名截断+tooltip），当前段 `aria-current="page"`；可点 Main 返回；多个子代理可切换/选择且命名可区分；屏幕阅读器 label `Breadcrumb: loom / <session title> / Main / <subagent>` 等价；键盘可达/focus 可见 |
| S6 状态保留 | 运行中进入子代理视图→切回 Main→切另一个；主时间线展开/滚动/输入草稿/排队 | 返回 Main 后主时间线内容不丢、展开/折叠/滚动状态保持、composer 可用、草稿/排队不丢；子代理运行中实时更新（新命令/消息出现，状态完成后变 Completed/Failed/Stopped）；切换不重复事件/不产生新 run；切另一子代理各视图内容独立 |
| S7 实时 vs 历史一致 | 真实 live 子代理；结束后刷新/历史重开；服务重启 | live 与 replay 内容/状态/耗时/结果一致；历史重开按设计默认视图（Main 或记忆）并可进入子代理视图；incomplete/取消/失败如实显示；刷新不丢不重 |
| S8 多子代理/嵌套/乱序 | 2+ 子代理、多级 parentToolUseId、内部事件先于 Agent 调用到达 | 各自独立视图与 breadcrumb 切换；父子归属正确不串；占位后补全不重复；时长/状态/计数正确归属 |
| S9 Codex/无子代理 | 真实 Codex 会话 | 无 subagent 入口/视图；无伪造空页；主会话正常；不出现 #11 文案噪声 |
| S10 布局/可达/四视口 | 1440/1280/960/640（含 125%/1.5x）；长内容/长输出 | 子代理视图/breadcrumb 无整页横向溢出/遮挡；长 prompt/输出截断按既有规范（omitted bytes 标注）；键盘可达、focus 可见、对比度达标；右面板打开时布局按设计可用 |
| S11 异常/空态 | 无内部过程、失败/出错、incomplete、旧日志、服务重启、快速切换 | 如实 `Subagent recorded no inner steps.` 等价空态；状态徽标正确；无白屏/崩溃；旧日志正常主视图；快速切换无竞态错位 |
| S12 真实证据 | 真实 Claude Code 派子代理的 live + history 截图；真实 Codex 无子代理截图；测试 | 截图（主→子代理→回 Main）+ events/parentToolUseId + tests；若真实模型未稳定派子代理，加固定测试脚本并在报告标明；不伪造 live |

---

## 6. 执行顺序与每片验收流程

- **执行顺序（D17）**：S2 Transcript → S4 右侧工具面板 → S3 骨架+看板/搜索 → S5 Subagent 视图；S3 可在 S4 之后/并行（按 lead 排期）。
1. PR 合入 main 后，qa 以合入 commit 干净导出（不动 builder 工作区）；复跑 `npm test` 记录数字；核 VERSION +1 与 PR/issue 关联。
2. 真实 Claude Code + Codex 小任务；scripted 补边界（失败/取消/长输出/敏感串/恶意 md/路径穿越/大量会话）；按上表逐项打 PASS/PARTIAL/FAIL/unknown。
3. 每项附：复现步骤、期望 vs 实际、截图/日志路径、严重级别（P0–P3）。P0/P1 直接回 lead 转 builder；修复后复验。
4. 结论 PASS/PARTIAL/FAIL 给 lead，由 lead/builder 写回对应 issue（#8/#11）；报告落 `docs/discovery/qa-stage1-<slice>-acceptance.md` + 证据目录。
5. 阶段一总验收：五片均合入且 PASS/PARTIAL 关闭；`npm test` 全绿；版本逐片 +1；阶段二/三（#9）等 product 口径另排。
6. 设计文档或 D1–D18 口径更新时，qa 先同步本文件再验收；未定项标 unknown。
