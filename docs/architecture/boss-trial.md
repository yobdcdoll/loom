# LOOM（壳版）试用步骤 — 多轮会话 + 运行中追加版

状态：内部试用版（薄壳，ADR v4 一期 + S6 多轮会话 + S7 运行中追加/默认折叠 + 第二轮 UI 工艺化：深色近单色工作台 + 第三轮：新建会话页精简 / 模型选择器随 agent 变化 / 只读权限档 / 大气 composer + 第四轮：新建会话页 composer 锚定底部 / 添加项目对话框 / 子代理嵌套显示 / 主题三档（跟随系统 / 深色 / 浅色，默认深色）/ 设置页最小版 + **Codex 接入（第二个运行时 agent）**：新建会话/设置可选 Claude Code 或 Codex，Codex 走 `codex exec --json`，权限三档由 Codex 沙箱提供，续聊用 thread_id，运行中不支持追加、不上报子代理，见第 14 节）。LOOM 现在是一个套在本机 coding agent 外面的**本地壳**：左侧树形列出项目与项目下的会话 → 新建会话（大气 composer 锚定页面底部写一句话目标 → 底部工具行选 agent、模型与权限，摘要行可点开改）→ 实时看这一轮过程（默认折叠，点开看完整过程，子代理调用可点开看嵌套过程；当前可见 agent = Claude Code + Codex）→ **运行中也能在底部输入框继续追加消息**（先进入输入框上方排队区，送达后进入时间线，由 Claude Code 在同一轮里接着处理；Codex 会话运行中禁用输入并如实提示）→ 不运行时在同一会话底部发下一轮（agent 续聊，上下文延续：Claude Code 走 SDK `resume`，Codex 走 `codex exec resume <thread_id>`）→ 每一轮都有分隔、最终回复、状态耗时行、每文件 diff、导出 patch → 停止（未送达的排队消息暂停留在排队区，可恢复发送/立即发送/编辑/删除/重试）→ 历史回看（从磁盘重放所有轮次，默认折叠）→ 设置页（主题 / 默认 agent 与模型 / 数据目录 / 关于）。**一个项目下可以有多个会话；一个会话可以持续多轮交流；两者在同一项目里不能并行（项目互斥保留）。** 界面按 `docs/ui-craft.md`（第二轮 + 2026-12-30 追加 §4①b / §6 第 12–14 条 + 2026-12-31 第四轮反馈 §2.2 / ①b / ②b / ⑧）重做（见第 13 节）；权限档与模型列表由所选 agent 的 `permissionProfiles` / `models` 决定（见第 4、6、12、14 节）。

**一句话口径**：LOOM 不设步数/时间预算、不做独立验证，测试由所选 agent（Claude Code / Codex）自己跑，壳只展示它的输出；没有验证命令输入框、没有验证面板、没有「验证通过/未通过」结论、没有自动重试、没有 2 步计划卡。同一项目目录同一时刻只允许一个活跃 run（项目互斥保留）。

## 1. 准备（需要什么）

- **Node.js 24 或更高版本**（`node --version` 能看到版本号即可）。**首次使用先在仓库根目录运行一次 `npm install`**：LOOM 通过 `@anthropic-ai/claude-agent-sdk`（`query()`）驱动 Claude Code，需要 `node_modules` 里的 SDK 依赖（约 375 MB；`node_modules` 已加入 `.gitignore`，不会入库）。不需要 Docker，也不用改系统环境变量。
- **本机已安装并登录 Claude Code**：命令行能运行 `claude`（LOOM 会解析到真实的 `claude.exe` 并通过自己的 Windows spawn 层启动，不会直接启动 `.cmd` 垫片）。页面上 agent 会显示名称、版本和「可用/不可用」；不可用时选项会禁用并说明原因。
- **第二个运行时 agent：Codex CLI（可选）**：本机已安装并登录 `codex`（如 `codex-cli 0.179.0`）。`codex` 命令是 npm 垫片 `codex.cmd` 时，LOOM 会沿 `%APPDATA%\npm\node_modules\@openai\codex` 的 package.json `bin` 解析到 `bin/codex.js` 并用 `node` 启动（绝不 spawn `.cmd`），也可用 `LOOM_CODEX_BIN` 指定真实入口；启动时 stdin 置空（`ignore`），避免 Codex 等 stdin。未安装时 Codex 选项显示「不可用」并禁用，不影响 Claude Code。
- **可选配置 `.env`**：Claude Code 默认用自己已有的登录配置。如果要走自定义网关/模型，在仓库根目录放 `.env`，或放到 `%USERPROFILE%\.loom\.env`（已加入 `.gitignore`，不会入库）：
  ```ini
  ANTHROPIC_BASE_URL=http://127.0.0.1:3425
  ANTHROPIC_AUTH_TOKEN=你的真实令牌
  ANTHROPIC_MODEL=你的模型名
  # 也可写 ANTHROPIC_API_KEY=...（x-api-key 鉴权）或 ANTHROPIC_DEFAULT_SONNET_MODEL=...
  ```
  模板见仓库根目录 `.env.example`（只含占位符）。优先级：仓库根 `.env` > `%USERPROFILE%\.loom\.env` > 当前进程环境变量。启动脚本只显示「读了哪些键」（键名），**不打印任何密钥或令牌**。
- 样例里 Python 任务需要本机有 `python`（Python 3 标准库即可）；`node-cart` 只需要 Node。

## 2. 双击入口

1. 打开仓库目录，双击 `start-loom.cmd`（PowerShell 也可以用 `powershell -ExecutionPolicy Bypass -File .\start-loom.ps1`）。
2. 脚本会：
   - 可选读取 `.env`（只报键名）；
   - 把 3 个样例复制到试用目录（默认 `%USERPROFILE%\loom-trial\`，不覆盖你已改过的副本；有 git 时会建一个 baseline 提交，这样结束后能看到 unified diff）；
   - 启动本地壳服务：`node bin/loom.js serve --port 3717 --data-dir %USERPROFILE%\loom-trial\data`；
   - 等 `/api/health` 就绪、检查 `/api/agents` 里 Claude Code 与 Codex 的可用性，然后自动打开浏览器 `http://127.0.0.1:3717`（如果 3717 已被另一个 LOOM 占用，直接打开已有页面；被其他程序占用则自动换下一个空闲端口，并把地址打印在启动窗口里）。
3. 命令行等价写法：
   ```bat
   start-loom.cmd
   start-loom.cmd --no-open
   start-loom.cmd --port 3800
   start-loom.cmd --prepare-only
   ```
4. 如果没找到 Node.js，窗口会提示安装地址；Claude Code / Codex 不可用时页面 agent 选项会变灰并说明原因（启动窗口也会打印）。

## 3. 左侧树形：添加项目、展开/折叠、会话列表

- 首次打开还没有项目时，主页是居中空状态：图标 +「还没有项目」+ 一句引导 + 唯一主按钮「添加项目」；左侧栏也一直有次按钮「添加项目」（图标 + 文案，不再是裸字符）。
- 点开「添加项目」对话框后，主入口是**系统原生文件夹选择窗口**：
  - 点主按钮「选择文件夹…」：Web 版调用本机服务 `POST /api/fs/pick-directory`（Windows PowerShell 弹出 Vista 风格系统文件夹选择器）；桌面版（Tauri）优先调用原生命令 `pick_directory({ initialDir })`。选中后路径回填到只读路径框（可点旁边复制按钮复制完整路径）；取消/关窗保持对话框原样不报错。
  - **名称（可选）**：不填就用文件夹名。
  - **手动输入路径**：折叠在「手动输入路径」`<details>` 里（默认收起，点开是可编辑输入框，例如 `%USERPROFILE%\loom-trial\py-slugify` 或任意本地仓库/空目录的完整路径；手打后同样可点「添加项目」）。
- 点「添加项目」：成功后左侧树里出现项目并自动选中、展开；右侧显示项目概览。重复添加同一目录不会建第二个项目（会内联提示已经添加过）；目录不存在/不是文件夹会在表单里用人话提示。系统选择器忙/超时/不可用时在对话框内联提示（如「文件夹选择窗口已打开，请先完成或取消它」「无法打开系统文件夹窗口，可改用手动输入」）。
- **左栏树形**（第二轮工艺化后，Orca 式深色）：
  - 左栏 272px，`--bg-sidebar` 深底 + 右侧 1px 发丝边；品牌行 36px：20px 琥珀品牌点（两条白竖条）+ `LOOM`，右侧 ghost sm「添加项目」；分组标题「项目」12/18 600 字距 .06em。
  - 每个项目是一行（32px 高）：chevron 16 + folder 16 + 项目名（截断，tooltip 全名）；悬停或选中时右侧出现 ghost sm「新会话」（icon + 文案，带 tooltip）。选中项目用 `--bg-selected` 圆角填充。
  - **点项目名**：展开/折叠该项目下的会话列表并选中项目（右侧显示项目页）；展开状态记在浏览器 localStorage 里，下次打开保持；默认展开当前/最近项目。
  - 展开后缩进显示该项目下的**会话卡**（52px 两行）：第一行 6px 状态点（运行中 = 琥珀描边旋转环、已完成 = 绿、失败 = 红、已停止 = 灰）+ 标题 13.5/20 500 亮色截断（tooltip 全名）；第二行 `5 轮 · 11:52`（轮数 · 时间，12/18 meta）。当前会话 = `--bg-selected` 圆角填充 + 左侧 2px 琥珀细条；悬停轻微提亮；会话多时左栏可滚动（细滚动条）。
  - 无项目时左栏只保留品牌行 + 一个 64px 高虚线框「添加项目」；**未归属 / 旧原型** 不再常驻：只有真的存在未归属/旧版记录时，才在左栏底部显示一个弱化的入口「未归属记录（N）」，点开进入只读列表；没有记录时完全隐藏。
  - 运行中会话的状态点会自动刷新（轻量轮询 + 会话页 SSE 推送）；展开/折叠状态与上次选中的会话记在浏览器 localStorage 里，刷新后会回到上次打开的会话（找不到则回项目页）。
  - 项目行里同一目录可以建多个会话；不同会话彼此独立，但同一时刻同一项目只能有一个会话在跑（项目互斥）。
- 启动脚本会在 `%USERPROFILE%\loom-trial\<样例名>` 放好 3 个样例副本（`py-slugify`、`node-cart`、`py-duration`，初始测试是失败的，这是故意的），清单也写在 `%USERPROFILE%\loom-trial\TRIAL-TASKS.txt`。

## 4. 项目页与新建会话

- 项目页不再是键值设置表：顶部是项目名（20/600）+ 一行路径（中间截断，悬停看全路径，旁边有复制图标按钮）+ 一行人话 chip（agent 名称/版本/可用性；权限用「可改文件并运行命令」/「完全访问（谨慎）」）+ 主按钮「新建会话」。项目没有会话时，卡片显示空状态图标 +「这个项目还没有会话」+ 一句引导 + 示例目标；已有会话时显示「开始新的一轮」+ 示例目标。会话完整列表只在左侧树里，不在右侧重复。
- 点左侧项目行的「新会话」图标或页面里的「新建会话」进入新建会话页（第三轮精简后）：
  - **首屏顺序**：标题（18/26）+ 目录行（mono 截断）→ **大输入框 composer**（宽 760、radius 16、padding 14 16 10、textarea min-height 72、auto-grow 到 200，占位短句「要完成什么？」）→ 示例目标 chips（一键填入）→ **一行紧凑摘要**（12/18 `--text-muted`：`Claude Code · 可改文件并运行命令 · 模型名 ›`）→ 主按钮「开始」在 composer 右下角（全屏唯一 primary）。
  - composer 底部工具行（左）有 **agent chip**（点开同一配置浮层）和 **模型选择器**（`模型名 ▾`，16px chevron；点开深色菜单列出该 agent 的模型，选中右侧 ✓、`默认` 标在默认项，Esc / 点外关闭）；模型列表来自 `GET /api/agents` 的每个 agent `models`。
  - **不再有整块「高级（agent 与权限）」卡片**；点摘要行或 agent chip 展开紧凑浮层（宽 340、`--bg-raised`、`--shadow-md`、行高 36）：Agent 单选（图标 + 名称 + 可用状态 + ✓，选中 `--bg-selected` 而不是琥珀大块）、权限单选（来自所选 agent 的 `permissionProfiles`，每项一行短说明）；高级档收在「高级 · 完全访问…」二级折叠里，展开先显示一行 warn 风险提示，再是选项行。切换 agent 会把模型列表与已选模型重置为新 agent 的默认；切权限不动模型。
  - **一句话目标**（第一轮目标自动成为会话标题，可在会话页改标题）；提交时把 `model`（默认项传 `null`，即不传 model 参数）一起 POST 到 `/api/projects/:id/sessions`。
  - **选一个 agent**：当前可见两个运行时 agent——**Claude Code**（SDK `query()`）与 **Codex**（`codex exec --json`）；列表来自 `GET /api/agents` 数据驱动（图标 + 名称如实，不再有「即将支持」占位）；不可用时禁用并说明「未检测到，请先安装并登录」；
  - **权限**：来自 agent 自己提供的 `permissionProfiles`，默认选 `default`，会话后续每一轮都沿用；界面直接展示 agent 的人话 `label`/`description`（Claude Code：`可改文件并运行命令` / `只读查看` / `完全访问（谨慎）`，默认档如实说明「不是系统级沙箱」；Codex：`Codex 沙箱：可写当前项目` / `只读沙箱` / `完全访问（跳过审批与沙箱）`，前两档 `isSandbox: true`，沙箱由 Codex CLI 提供而非 LOOM）；
    - 高级档 `full-access` 收在二级折叠的「高级 · 完全访问（谨慎）」（Codex 为「高级 · 完全访问（跳过审批与沙箱）」）里，展开后显示该 agent 的风险提示；选中后浮层里还会再提示一次；
    - 默认权限档在文档与底层仍叫 `default`（`permissionProfiles` 原文保留在 agent/接口层），界面只展示人话档位；旧数据 `permission=default/full-access` 兼容不变。
- **没有**预算输入、没有步数/时间、没有验证命令输入、没有计划卡。点主按钮「开始」。
- 提交时按钮显示「正在启动…」，旁边有加载句；如果同一项目目录已经有会话在跑，会内联提示并给「打开正在运行的会话」按钮（同一个项目目录同一时刻只能有一个活跃 run，不同目录可以并行）。
- 第一轮启动时 Claude Code 由 LOOM 生成一个会话 uuid；Codex 由 CLI 自己分配 `thread_id`（`thread.started` 事件，LOOM 收到后写入会话记录）。**第一轮失败/没产生 agent 会话 id 的会话不能续聊**（底部输入框会禁用并说明），下一轮只能等第一轮成功后再发，或新建会话。

## 5. 会话页：连续时间线、运行中追加、默认折叠、停止

- **会话页顶栏**（56px、顶部固定、深色 `--bg-app`；滚动后加 1px 发丝底边）：左侧 ghost 返回 + 面包屑 `项目名 / 会话标题`（12/18，标题截断）；右侧次按钮「导出 patch」（icon 16）和「⋯」菜单；目录、权限、会话 id 收进「⋯ → 会话详情」（含「复制路径」）。标题块在 **760px 居中内容列**：标题 18/26 600 最多两行（line-clamp 2），悬停出现铅笔图标按钮就地编辑（Enter 保存 / Esc 取消）；下方 6px 摘要行 12/18 `--text-muted`：`Claude Code · N 轮 · 12/30 11:55`——**不放状态 badge**（状态只出现一处：运行中看状态条，已结束看结果行）。
- **运行中状态条**：运行中时在内容列顶 sticky 出现一条 36px 状态条（`--bg-surface` + 1px 发丝边 + 左侧 2px 琥珀细条）：琥珀 spinner + `运行中 · 第 N 轮 · 工作了 0:42` + `· 3 条排队`（如有）+ 中性次按钮「停止」（白底/表面 2、描边、红字 + 10px 方块图标，h28，不是大红实心块）。
- **连续时间线跨轮拼接**（深色文档流，**无每轮白卡、无彩色边**）：每轮 padding `20 0 24`，轮与轮之间 1px `--border-subtle` 发丝线（首轮前无）：
  - **用户消息（不折叠）**：Orca 式**右对齐**气泡（最大宽 560，`--bg-surface-2`、1px `--border-subtle`、radius 12、padding 10 14、15/24）；气泡下方右对齐 caption 12/18 `--text-muted`（目标消息「11:52」；运行中追加并**已送达**的消息标「追加 #N · 你 · 时间 · 已送达」）。排队中/已暂停/已取消的卡片只留在输入区排队区，不算进时间线（见第 6 节）。
  - **折叠状态行在回答上方**（T3 `Worked for 2m 14s ›` 式）：已结束轮先出现一行 32px 结果行（整行按钮，hover 浅底）：左 6px 状态点 + `第 N 轮 · 已完成 · 工作了 7 秒 · 无改动`（0 值省略：无改动写「无改动」、0 条命令省略；成功写完 `命令 N 条`），右侧 ghost 小字 `查看过程 (N 步 · M 条命令)` + chevron 16（0 值括号省略，只写 `查看过程`）。**失败轮**直接写 `第 N 轮 · 失败 · 工作了 35 秒 · <人话原因>`（`--danger-text`）；已停止轮保持中性灰状态点 + 下方不折叠的人话说明。运行中的轮没有结果行（状态只在顶部状态条），过程区默认展开。
  - **agent 最终回复**：扁平文档流（无气泡），上方是 20px 圆形 agent 标识（`--bg-surface-2` + 发丝边 + 琥珀字母）+ 12/18 `--text-muted`「Claude Code · 11:52」；Markdown 正文 15/24。失败/已停止的轮次不会把 SDK 诊断文本当成最终回复显示。
  - **点结果行展开「查看过程」**：紧接结果行下方显示 `--bg-surface` 内嵌面板（1px 发丝边、radius 8、padding 8 10）；顶部小字 `运行记录 run_… · 成功/失败`（run_id / 退出码只在展开的过程与详情里出现，退出码以人话成功/失败显示，原始数值在命令 chip tooltip）；work run 行 28px 用分类计数（如「读了 1 个文件 · 改了 1 个文件 · 跑了 3 条命令 · 思考 1 次」），默认折叠；**命令默认折叠**——命令行只露一行等宽命令 + 成功/失败 chip，展开后才看输出块（`--bg-app` 底、max-h 240 内滚、可复制输出，长输出可「展开全部输出」）；tool_use 与 tool_result 按 id 配对成一行，工具详情默认折叠；thinking 保持纯文本折叠；approval 行显示人话「agent 请求审批：…」/「agent 提问：…」，原始 JSON 收在「查看原始记录」里。
  - **去重**：最终回复只显示一份；展开过程时，与 finalText 空白归一后相等的 assistant 文本不再重复渲染，只留一行弱化说明「与上方最终回复相同，已合并显示」。
  - **本轮改动**：默认折叠的嵌套卡片（`--bg-surface` + 1px 发丝边 + radius 8，卡头 36px）：chevron 16 +「本轮改动」+ `N 个文件` + 右侧着色 `+N −M`；文件行 32px = 动词 badge（修改/新增/删除）+ 文件图标 + mono 路径 + `+N −M` + ghost 复制路径按钮，点开该文件 diff：**不显示 `diff --git / index / --- / +++` 原始头**（从第一个 `@@` 起），hunk 灰底、行号槽 36px + 符号槽 + 等宽 13/21 代码，新增/删除整行铺 `--diff-add-bg` / `--diff-del-bg`，max-h 360 内滚；卡脚 36px 只留 ghost「复制 patch」（会话级「导出 patch」只在顶栏一处，点击后 1.5 秒内联 ✓ 反馈）。无改动轮不渲染空卡。
  - 当前轮通过 SSE 实时追加（`/api/runs/:id/events`，先回放已落盘事件再续播）；已完成的轮次从磁盘事件重放，历史回放与实时用同一套渲染器、同样默认折叠；
  - `workspace.outside_changed` 事实行：agent 改了项目目录外文件或动了 `.git`/提交时，单独一行提示「agent 在项目目录外有改动/改了 git（仅记录，不拦截）」并列出路径，不改变状态、不判失败。
- **停止**：运行中点运行状态条右侧的「停止」→ 服务端 abort + 杀掉 agent 进程树（Windows 用 `taskkill /T /F`，Codex 的子进程一并终止）→ 本轮状态变「已停止」；已产生的改动和输出都保留，仍会计算/展示 diff。**已送达的追加消息保留在时间线里；未送达的排队卡片撤回并暂停自动发送，留在输入区排队区显示「已暂停」**（见第 6 节）。停止后该会话仍可继续聊（如果之前已成功建立过 agent 会话 id）。
- 浏览器关掉/最小化不会中断运行（agent 子进程挂在本地服务里跑）；重新打开页面在左侧树里点回该会话即可继续看实时或重放。

## 6. 运行中追加对话（输入区 tray）+ 续聊（多轮 resume）

- **运行中也可以继续在底部输入框发消息（仅支持追加的 agent，当前为 Claude Code）**：输入框在运行中保持可用；回车发送（Enter 发送、Shift+Enter 换行，输入法 composing 期间不提交）。**Codex 会话运行中禁用输入**：输入框与发送按钮置灰，显示「Codex 暂不支持运行中追加，本轮结束后可继续聊天」，工具行显示「不支持运行中追加」chip；后端 `POST /api/runs/:id/messages` 对 Codex 运行中的 run 返回 409 `{ code: 'FOLLOWUP_UNSUPPORTED', error: 'Codex 暂不支持运行中追加，本轮结束后可继续聊天' }`，不假成功。
- **追加消息先进入输入框上方的排队区（tray），不算进时间线**；只有被 host 取走（送达 SDK 队列）那一刻，才从 tray 移入时间线成为用户气泡。这与底层的 `POST /api/runs/:id/messages { text }` 对应：运行中入队（返回 `{ messageId }`）；run 不活跃时返回 409 `RUN_NOT_ACTIVE`；空文本 400。项目互斥不变（同一项目目录同一时刻仍只有一个活跃 run；另一个 run 活跃不影响对本 run 追加）。
- **卡片五态**：`queued`（排队中，琥珀浅底 pill + 时钟图标）/ `sending`（发送中，琥珀浅底 pill，POST 超过 200ms 才显示转圈）/ `delivered`（已送达 → 移入时间线）/ `failed`（发送失败，红底 pill + 警告图标，卡片仅左 2px 红边 + 红字说明，不整卡刷红，可重试）/ `cancelled`（停止撤回）。事件 `user.message { messageId, text, status, turnIndex? }` 按此落盘；tray 还支持「已暂停」显示（停止后卡片留在 tray，卡片左 2px warn 边 + 中性 pill「已暂停」 + 备注「停止时未送达，已撤回」）。tray 在 composer 上方（同宽 760、间距 8），**限高 220 内部滚动、默认最多露 2 张卡**，其余收进头行 ghost「⋯」菜单；卡片 `--bg-surface-2` 无浮动阴影；每张卡只有 1 个图标主操作（等待/暂停 → 发送图标「立即发送」，失败 → 重试图标）+ 1 个 hover/聚焦才显的「⋯」菜单（编辑 / 删除）。
- **串行一次一卡**：当前卡被取走（送达）后才发下一张；多条按顺序显示序号 `#N` 与时间。
- **停止（Stop）时**：撤销未送达卡片并暂停自动发送，卡片留在 tray 显示「已暂停」（备注「停止时未送达，已撤回」），不弹错误也不丢；已送达的消息保留在时间线。tray 头部显示「已暂停 · N 条未发送」（未暂停时「N 条等待发送」），并提供：
  - **恢复发送**（暂停时头行 Secondary sm）：恢复自动发送全部卡片；若当前没有活跃 run，会把第一张卡作为新的一轮发送（续聊），其余卡片随后自动追加进这一轮；
  - **立即发送**（卡片主图标按钮）：只放行该卡（当前有活跃 run 时追加进当前轮；没有活跃 run 时作为新一轮发送）；
  - **编辑 / 删除 / 重试**（卡片「⋯」菜单）：编辑把卡片文本放回底部输入框并移除该卡；删除移除该卡；重试把发送失败的卡片重新发送。
  - 开始新的一轮（不运行状态下从输入框发送）也会自动恢复暂停的排队队列。
- **送达进时间线**：卡片送达后，时间线里该轮用户气泡显示「追加 #N · 你 · 时间 · 已送达」；最终回复（finalText）反映追加内容。底层是同一个 `query()` 的 prompt 流保持打开，在运行中继续推入 `SDKUserMessage`（不设 `priority:'now'`，不打断当前轮）；收到 result 且没有待发队列时关闭输入流结束 query。取消/停止时未送达的排队消息落 `cancelled`。
- **Composer**（T3 式大气输入框，新建页与会话页共用控件）：760px 同宽、`--bg-surface`、1px `--border-strong`、**radius 16**、padding 14 16 10、轻阴影；textarea 无边框 15/24、min-height 64（新建页 72；640×427 矮屏 48）、auto-grow 到 200、占位短句（新建「要完成什么？」/ 会话空闲「继续说点什么…」/ 运行中「这一轮还在跑，可以接着说（消息先排队）」；框外说明段落已删）。**底部工具行 36px 左右分布**：左 = agent chip（h32，新建页点击开配置浮层，会话页只读展示）+ **模型选择器**（`模型名 ▾`，h32，与 agent chip 并排，点击开深色菜单，随 agent 变化）+ 会话页权限只读 chip（人话 label，hover 看说明）+ 运行中「追加消息先排队」chip；右 = `↵` 提示 + **32×32 圆形发送按钮**（中性亮面底 + 深色箭头图标，新建页同一位置是「开始」md 按钮）；运行中主按钮仍是发送，停止在状态条上。**模型记忆**：新建时选择的 `model` 写入 `sessions.json` 的 `session.model`；会话页工具行显示同一模型，切换后立即 `PATCH /api/sessions/:id { model }`（下一轮生效），刷新/重开回显；**会话运行中模型选择器禁用**（title 提示「这一轮运行中，结束或停止后可切换模型（下一轮生效）」，运行中追加消息不改当前 query 模型）。**底栏与内容滚动区真正分离**：会话页用 flex 列（顶栏固定 + `#session-scroll` 独立滚动 + 底部 dock），滚到底时最后一条结果行/消息底距 composer 顶 ≥ 24px，不存在被底栏遮挡；脱离跟随时在 composer 右上角外侧出现 28px 圆形「回到最新」按钮（旧版压在内容上的「跳到底部」大胶囊已删除），滚回底部 4px 内恢复跟随且按钮隐藏。
- **不运行状态发下一轮（resume）**：底部输入框发送 → `POST /api/sessions/:id/turns { goal }` → 在同一会话里创建下一轮（`turnIndex = 上一轮 + 1`，`parentRunId = 上一轮 runId`），用第一次成功时记录的 agent 会话 id 续聊，cwd 仍是项目目录，权限档沿用会话的权限档：Claude Code 走 SDK `resume`（不是 `--continue`）；Codex 走 `codex exec --json --skip-git-repo-check <沙箱参数> [-m <model>] resume <thread_id> <prompt>`（选项在 `resume` 子命令之前，不用 `--last`）。agent 自己延续上下文。
- **首轮失败**的会话没有可续聊的 agent 会话 id（Claude 的 UUID 或 Codex 的 `thread_id`），底部会说明不能续聊（409 `SESSION_NOT_RESUMABLE`）。
- **同一项目目录同一时刻只允许一个活跃 run**：会话运行中或同项目其他会话运行中再发新轮/新建会话会收到 `PROJECT_BUSY`（内联提示并给「打开正在运行的会话」按钮）；但运行中的那个会话可以继续在输入框追加消息（仅支持追加的 agent）。
- **历史回看** = 在左侧树点会话（或刷新页面），从磁盘重放所有轮次（用户消息含已送达的追加消息 + 最终回复 + 状态耗时行 + 默认折叠过程 + 默认折叠 diff）；排队区卡片是本次浏览器会话内的本地状态，输入中或停止后暂停的卡片不会写入磁盘。

## 7. Markdown 渲染

- agent 的消息正文与本轮最终回复/摘要按 Markdown 渲染；支持标题、段落、无序/有序列表（含嵌套）、表格、加粗/斜体/删除线、行内代码、围栏代码块、链接、引用、分隔线。
- **安全**：原始 HTML 一律转义（`<script>` 等不会执行，只显示为文本）；链接只允许 http(s)/mailto/tel 与相对地址，新标签打开并带 `rel="noopener"`。
- 代码块等宽字体 + 横向滚动；头行左侧语言标签，右侧 ghost 按钮「复制」（1.5 秒内联 ✓）和「自动换行」（切换折行）；表格 12/13px 无竖线、引用左边 2px 灰线、行内代码暗底微圆角。
- thinking/reasoning 保持纯文本弱化；用户消息保持纯文本并保留换行；diff/patch 与 command 输出保持等宽纯文本，不渲染 Markdown。
- 渲染器在 `src/web/public/markdown.js`（ES module，浏览器与 `node:test` 共用，无新依赖），测试见 `test/markdown.test.js`。

## 8. 历史回看、未归属 / 旧原型与单次运行

- 左侧底部「未归属 / 旧原型」入口只在真的有未归属记录时出现（虚线弱化二级入口「未归属记录（N）」，没有记录时隐藏）：没有匹配到已添加项目目录的旧 run 都在这里（`GET /api/runs?projectId=unassigned`）。**旧原型**（旧 v0 事件词的任务）只读展示基本信息（目标、状态、时间、耗时、exit code、改动文件清单、最终回复），界面标「旧版记录」，不解析旧时间线/命令输出，也不迁移日志。
- 兼容旧版单次运行：`POST /api/runs`（不带会话）仍是旧式单个 run，**不归入任何会话**；项目概览底部若存在这类记录，会在「单独运行（未归入会话）」里列出，点开仍可看到旧版单次运行页面（时间线 + 结果 + diff + 命令 + 操作记录）。这些记录不出现在左侧会话树里。
- 项目没有会话时，项目概览仍给示例目标，点一下带入新建会话表单。

## 9. 样例任务（复制目标即可）

3 个样例已在 `%USERPROFILE%\loom-trial\<名字>` 复制好（初始测试失败，属于预期；不要直接在仓库 `fixtures/` 上改）：

| 样例 | 添加项目时的目录 | 目标（复制到「要完成什么」） |
|---|---|---|
| **py-slugify**（Python） | `%USERPROFILE%\loom-trial\py-slugify` | 实现 slugify.py 里的 slugify(text)，让 tests/ 里的测试全部通过。只改 slugify.py，不要修改测试，不要提交。 |
| **node-cart**（Node） | `%USERPROFILE%\loom-trial\node-cart` | 实现 cart.js 里的 orderTotal(items, options)，让 node --test 全部通过。只改 cart.js，不要修改 test/ 或 package.json，不要提交。 |
| **py-duration**（Python，较难） | `%USERPROFILE%\loom-trial\py-duration` | 实现 duration.py 里的 parse_duration(text)，让 tests/ 里的测试全部通过。只改 duration.py，不要修改测试，不要提交。 |

续聊示例（同一会话底部输入）：`刚才你改了什么文件？用一句话回答。`

页面里**不需要填验证命令**：所选 agent（Claude Code 或 Codex）会自己在目录里跑测试，结果作为它自己的命令输出展示在每轮结果区；想自己手动核对也可以在对应目录运行 `python -m unittest discover -s tests -v`（`node-cart` 是 `node --test`）。

也可以添加你自己任意一个本地小仓库/空目录（目录在 git 仓库内就有 unified diff；完全不在 git 仓库内就导出哈希清单）。

## 10. 怎么停、怎么重置

- **停止服务**：在启动窗口按 **Ctrl+C**，或直接关闭该窗口。历史仍保存在数据目录 `%USERPROFILE%\loom-trial\data\`（`projects.json`、`sessions.json`、`runs/<runId>/`），下次启动还能在项目/会话树里点开重看。
- **只清历史/项目列表/会话**：关闭 LOOM 后删除 `%USERPROFILE%\loom-trial\data` 文件夹，再启动即可。
- **全部恢复干净样例**：关闭 LOOM 后删除整个 `%USERPROFILE%\loom-trial` 文件夹，再双击 `start-loom.cmd`，脚本会重新复制 3 个样例并建 git baseline。
- **只重置某一个样例**：删除 `%USERPROFILE%\loom-trial\<样例名>` 后重新启动脚本，只会重新复制缺失的那个。

## 11. 常见问题

| 现象 | 处理 |
|---|---|
| 双击后提示找不到 Node.js | 安装 Node.js 24+（https://nodejs.org/），重新打开窗口再双击 `start-loom.cmd` |
| 页面打不开 / 端口被占用 | 启动窗口会打印实际地址（可能不是 3717，而是 3718 等）；被 LOOM 自己占用时脚本会直接打开已有页面 |
| 页面上 Claude Code 显示「不可用」并被禁用 | 确认本机装了 Claude Code 且命令行能运行 `claude`；需要自定义网关时按第 1 节配 `.env`；然后刷新页面 |
| 页面上 Codex 显示「不可用」并被禁用 | 确认本机装了 Codex CLI 且命令行能运行 `codex`（`codex --version`）；npm 安装的 `codex.cmd` 会自动解析到 `@openai/codex/bin/codex.js`；也可用 `LOOM_CODEX_BIN` 指定真实入口；然后刷新页面 |
| 点「开始」或「发送」提示这个项目已经有会话在跑 | 同一个项目目录同一时刻只能跑一轮；点内联错误里的「打开正在运行的会话」，或等它结束后再继续（不同项目目录可以并行） |
| 底部「继续这个会话…」发送按钮是灰的 | 首轮还没成功（没有 agent 会话 id，`SESSION_NOT_RESUMABLE`），这个会话不能续聊；等首轮成功或新建会话 |
| 运行中想补充要求 | 直接在底部输入框发送（Claude Code 会话）：消息先出现在输入框上方的排队区（排队中），送达后进入时间线并标「追加 #N · 已送达」，Claude 会在同一轮里接着处理，不会另起一轮。**Codex 会话运行中输入框禁用**，提示「Codex 暂不支持运行中追加，本轮结束后可继续聊天」；等本轮结束后在底部发下一轮即可（会 resume 同一 thread_id） |
| 点了「停止」后输入框上方的卡片显示「已暂停」 | 停止会撤回未送达的排队消息并暂停自动发送；点「恢复发送」发送全部、点「立即发送」只放行某一张，或「编辑」/「删除」；已送达的消息仍在时间线里 |
| 为什么只看到最终回复，过程去哪了 | 已结束的轮次默认折叠内部调用；点状态耗时行（「查看过程（N 步 · M 条命令 · K 个文件变更）」）即可展开完整过程、work run 分组、命令与输出、中间文本；再点收起。运行中的轮次默认展开 |
| 某一轮显示「未完成」 | 该轮结果区有一句人话原因和 agent 输出、已产生的改动；看 agent 自己的命令输出后在本会话继续发下一轮，或新建会话 |
| 历史里的会话/任务点开看不到实时 | 历史是从磁盘事件完整回放的；如果记录没有终态会显示「未完成/进行中」并说明可能服务被关闭或中断了 |
| 想确认样例没被改坏 | 样例都在 `%USERPROFILE%\loom-trial\` 副本里，原始 `fixtures/` 未动；按第 10 节重置 |

## 12. 已知限制与口径（如实）

- **权限与沙箱（按 agent 如实区分）**：
  - **Claude Code**：三个权限档都**不是**系统级沙箱。默认档 `default`（「可改文件并运行命令」）也会自动放行编辑和命令、不弹审批（CLI 无界面运行），描述里写明「不是 OS 沙箱，命令可触达项目目录之外」；`read-only`（「只读查看」）映射 SDK `permissionMode: 'default'` + `canUseTool` 只 allow 只读工具（Read/Grep/Glob/LS/NotebookRead 等），对 Edit/Write/MultiEdit/NotebookEdit/Bash/PowerShell/Task 等返回 `{behavior:'deny', message}`（不执行对应工具；实测于本机真实 SDK：Write/Bash 均被拒、目录无新文件、`permission_denials` 记录两条）；`full-access`（「完全访问（谨慎）」）映射 `bypassPermissions` 并跳过全部权限检查。
  - **Codex**：`default`「Codex 沙箱：可写当前项目」→ `-s workspace-write`；`read-only`「只读沙箱」→ `-s read-only`；前两档 `isSandbox: true`（沙箱由 Codex CLI 自己提供，不是 LOOM 的沙箱）；`full-access`「完全访问（跳过审批与沙箱）」→ `--dangerously-bypass-approvals-and-sandbox`（不与 `-s` 混用，也不用 `--approve-for-me`），`isSandbox: false`。
  - LOOM 只做事后事实留档（diff 文件清单 + `workspace.outside_changed`），**不拦截、不判失败**；LOOM 自身不 commit/push/合并/部署。
- **模型来源与记忆**：Claude adapter 在进程内缓存一次 `Query.supportedModels()` 探测结果（`/api/agents` 返回 `models:[{value, displayName, isDefault?}]`、`defaultModel`、`modelsSource: 'sdk'|'fallback'`；SDK 的 `default` 行归一为 `value:null, isDefault:true`，默认不传 `model`）；探测失败/超时回退内置清单（默认 + Sonnet/Opus/Haiku 别名）。**Codex** 没有 `supportedModels()`：`/api/agents` 中 Codex 的 `models` 只有默认项 `[{ value: null, displayName: '默认（由 Codex 配置决定）', isDefault: true }]`（`modelsSource: 'fallback'`）；选中默认项不传 `-m`，由 `~/.codex/config.toml` 决定模型；若用户在会话里显式给 `model`，则透传为 `-m <model>`。`POST /api/projects/:id/sessions`、`POST /api/sessions/:id/turns` 接受 `model?`（宽松校验：非空字符串、≤100 字符；取消/缺省=继承会话或 agent 默认），`PATCH /api/sessions/:id` 支持 `{title?, model?}`（`model:null` 清回默认）；`sessions.json` 记 `session.model`，每轮 run 的 `meta.json` 记 `sessionModel`、`meta.agent.requestedModel`（请求值）与 `meta.agent.model`（init 后为实际模型）。本次实测本机 Claude `supportedModels()` 返回 41 项（`modelsSource: 'sdk'`）。
- **同项目同时只能一个活跃 run**：按规范化项目目录加锁（同项目/同会话同时只允许一个活跃 run），第二个会收到 409 `PROJECT_BUSY`（带 `activeRunId` 与 `activeSessionId`）并在页面提示；不同目录可以并行。服务重启后没跑到终态的 run 不占锁，历史里显示未完成/进行中。
- **续聊靠 agent 自己的会话上下文（按 agent 不同）**：Claude Code 第 1 轮由 LOOM 生成 Claude 会话 id 传给 SDK，成功后才写入会话记录，第 N 轮用 `resumeOf:{sessionId, parentRunId}` 走 SDK `resume`；Codex 第 1 轮由 CLI 在 `thread.started` 里分配 `thread_id`（LOOM 不预生成 UUID），成功后才写入 `sessions.claudeSessionId`（语义为「agent 会话 id」）与 `meta.agent.sessionId`/`meta.agent.providerHandle.nativeSessionId`，第 N 轮用 `codex exec ... resume <thread_id> <prompt>` 续聊同一 thread；两者都沿用会话权限档。首轮失败或没有 agent 会话 id 的会话不能续聊（409 `SESSION_NOT_RESUMABLE`）。**当前已接入两个可见 agent：Claude Code 与 Codex；DSH 尚未接入。**
- **运行中追加 = 同一个 query()（仅 Claude Code）**：追加消息推入同一会话打开着的 prompt 流（不设 `priority:'now'`，不打断当前轮），CLI 在下一个模型/工具间隙消费并纳入同一轮（单个 RESULT、`num_turns` 递增）；收到 result 且待发队列为空时关闭输入流结束 query。同一会话仍不能并行两个 query，项目互斥不变。未送达的排队消息在停止时记 `cancelled`；已送达的保留。`queued`/`sending`/`failed` 等中间态主要在输入区 tray 体现，落盘的 `user.message` 事件以 `queued`/`delivered`/`cancelled` 为主，历史回放只把 `delivered` 渲染进时间线。**Codex 不支持运行中追加**：`codex exec` 是单 prompt 参数模式，运行中输入框禁用并如实提示，后端 `/api/runs/:id/messages` 返回 409 `FOLLOWUP_UNSUPPORTED`。
- **排队区（tray）是本地 UI 状态**：输入中、发送失败、停止后暂停的卡片保存在当前浏览器会话内存里（切换会话保留在内存 Map；刷新页面会丢），不会写进事件日志；已送达/已取消的消息事件在事件日志与 run 摘要 `userMessages[]` 里可回放。旧日志没有 `user.message` 事件时按单条 goal 正常回放。
- **没有计划卡、没有预算、没有自动重试、没有独立验证/复跑验证**：这些都是旧原型的退役功能；页面里也没有验证命令输入。
- **agent 输出是 agent 自报的**：每轮结果区显示的是所选 agent 自己的命令退出码与输出（Claude Code 与 Codex 一致），LOOM 不重新跑测试、不判定 PASS/FAIL，也不美化或隐藏输出；超长输出按头 8 KiB + 尾 2 KiB 截断并标注省略字节数。Codex 的 JSONL 事件（`thread.started` / `item.completed` 的 `reasoning`、`agent_message`、`command_execution`、`tool_call`、`file_change` / `turn.completed` / `turn.failed` / `error`）归一成与 Claude 相同的 LOOM v1 事件词表；unknown item / 未知事件 / 非 JSON 行以 `raw` 保留不丢；Codex 的 stderr 只忽略 `Reading additional input from stdin` 与 approval 警告模板行，其余按 `raw` 记录。**Codex 不上报子代理事件**，因此 Codex 会话不显示子代理嵌套（如实不伪造）；Claude Code 的子代理显示保持原样。
- **非 git 目录没有 unified diff**：目录本身是 git 仓库、或位于某个 git 仓库内时按该仓库生成 unified diff；目录不在任何 git 仓库内时（例如纯临时目录），只有文件清单（修改/新增/删除）与 sha256 哈希记录；导出 patch 得到的也是这份清单文本，不能直接 `git apply`。
- **旧原型记录只读**：旧 v0 事件词的任务标「旧原型」，只展示基本信息，不做时间线/命令输出回放，不迁移日志。
- **单次运行不归会话**：旧式 `POST /api/runs`（以及旧版「任务」）保留兼容，但没有会话归属；左侧树只显示会话。会话每轮仍复用 `/api/runs/:id*`（events/SSE/cancel/patch/actions）。
- **只在本机使用**：Web 服务默认绑定 `127.0.0.1`，无登录/鉴权，不要暴露到公网或共享网络。
- **服务停止/崩溃**：浏览器关闭不中断正在跑的轮次（子进程挂在服务里）；但直接关掉启动窗口/服务进程会终止 agent 进程，日志停在无终态（回放显示未完成/进行中），已知 sessionId 留档。
- **历史列表**：每次扫描磁盘日志回放（spike 规模够用，没有索引/分页）；左侧会话列表来自 `sessions.json`。
- **桌面形态**：真正的桌面壳（Tauri 测量壳等）与系统通知、快捷键、diff 虚拟滚动等不在本轮试用范围。

## 13. 界面视觉规范与证据（第二轮工艺化：深色近单色，对齐 T3 / Orca）

状态：已完成 `docs/ui-craft.md`（第二轮定稿，深色默认）的 §1–§7 可落地项（不改流程、数据模型、路由、事件；零新依赖）。设计 token 定义在 `src/web/public/styles.css` 顶部 `:root`：近黑分层表面 `--bg-app #0B0C0E` / `--bg-sidebar #101113` / `--bg-surface #15161A` / `--bg-surface-2 #1B1D21` / `--bg-raised #1E2024`、发丝边 `--border #222429`、三级文字 `--text #ECEDEF` / `--text-2 #A9ACB3` / `--text-muted #858992`（自定稿 #7C8088 微调，保证在浮层/队列卡底上仍 ≥ 4.5:1）、低饱和琥珀 `--accent #D08A4B`（仅品牌点、运行 spinner、焦点环、当前会话 2px 细条、排队 pill）、中性亮面主按钮 `--btn-primary-bg #E9E9EC` + 深字 `#141518`、语义色四套（success / warn / danger / stopped）与 diff 增删 token；字阶固定 6 档（display 20/28、title 18/26、section 15/22、body 15/24、body-sm 13/20、meta 12/18、mono 13/21）；圆角只用 4/6/8/12 与点/圆按钮的 full；动效 120/180ms `cubic-bezier(.2,.8,.2,1)` 且 `prefers-reduced-motion` 全关。亮色（v0.1）只按 `docs/ui-craft.md` §2.2 登记映射，不启用；组件全部消费语义 token。
- **字体**：自托管 Geist Sans + Geist Mono Latin variable woff2（`src/web/public/geist-latin-wght-normal.woff2` 29.8 KB、`geist-mono-latin-wght-normal.woff2` 23.4 KB，合计约 53 KB < 160 KB；`OFL.txt` 随包；`@font-face` 本地加载、`font-display: swap`，不走 CDN）；中文回退 `"PingFang SC", "Microsoft YaHei UI", "Noto Sans SC"`，`font-synthesis-weight: none`；字重只用 400 / 500 / 600。
- **图标**：`index.html` 顶部内联 SVG symbol sprite，统一 `stroke-width: 1.5`、`stroke: currentColor`、round cap/join、`fill: none`；只有 16 与 20 两档（chevron 一律 16；空态图标圈内 20）；新增 `i-folder-open` / `i-file` / `i-diff` / `i-chevron-up`；品牌点是 20px 琥珀圆角 5 + 两条白竖条（CSS 绘制，不再用紫色四点）。
- **左栏 272px**：品牌行（品牌点 + `LOOM` + ghost「添加项目」）→ 分组标题「项目」→ 项目行 32px（chevron 16 + folder + 名称截断 + 悬停/选中显「新会话」）→ 会话卡 52px 两行（6px 状态点 + 标题截断；次行 `N 轮 · 时间`）；当前会话 = `--bg-selected` 圆角填充 + 左 2px 琥珀细条；无项目时 64px 虚线框「添加项目」。
- **空态**：无项目/项目无会话均为图标圈 44px（`--bg-surface-2` + 发丝边 + 20px 琥珀图标）+ 20/28 标题 + 一句人话引导；无项目空态块宽 380、在主区水平居中且垂直光学中心约 43–44%；开发说明（`%USERPROFILE%\.loom-trial…`）已删除。
- **项目页 / 新建会话**：760px 居中内容列；项目名 20/28、路径 mono 截断 + 复制、配置 chips、唯一主按钮「新建会话」；新建会话首屏只有标题 + 目录行 + 大气 composer（目标 + 底部工具行：agent chip / 模型选择器 / 右「开始」）+ 示例 chips + 一行紧凑摘要（`Claude Code · 可改文件并运行命令 · 模型名 ›`）；点摘要才展开紧凑配置浮层（宽 340、行高 36、选中 `--bg-selected` + ✓、`完全访问（谨慎）` 收在二级折叠并带一行风险提示）；不再有平铺的「高级」大卡。
- **会话页**：顶栏 56（返回 + 面包屑 `项目 / 会话标题` + 导出 patch + ⋯ 详情，滚动后出现 1px 底边）；标题块 18/26 两行 clamp + 就地编辑；摘要行 `Claude Code · N 轮 · 时间`（不放状态 badge）；内容列 760px 居中（1440 左右留白相等）；轮块连续文档流无白卡，发丝线分隔；用户消息右对齐气泡（max 560、radius 12、`--bg-surface-2`）下方右对齐时间 caption；**折叠状态行在回答上方**（`第 N 轮 · 已完成 · 工作了 X · 无改动/改动 N 个文件 · 命令 N 条` + 右 `查看过程 (N 步 · M 条命令)`，0 值省略；失败轮整行 `--danger-text` 写人话原因）；agent 回复无气泡 15/24，Markdown 标题/列表/表格/引用/行内代码/代码块成套；点开过程面板显示 `运行记录 run_… · 成功/失败`、work run 折叠组、**命令默认折叠**（单行等宽命令 + 成功/失败 chip，展开看输出块）；本轮改动卡从首个 `@@` 起显示 diff（隐藏 `diff --git/index/---/+++`），行号 36px + 符号槽 + 整行增删底色 + 卡脚只留「复制 patch」。
- **Composer + tray + 运行中状态条**：运行中状态条 36px sticky（左 2px 琥珀条 + 14px 旋转环 + `运行中 · 第 N 轮 · 工作了 0:42` + 排队数 + 中性次按钮「停止」）；tray 在 composer 上方同宽 760，限高 220、默认最多 2 卡，失败卡/暂停卡仅 2px 左语义边不整卡铺色，每卡 1 个图标主操作（立即发送/重试）+ hover/聚焦才显的「⋯」菜单（编辑/删除），「展开全部」「清空队列」收进头行 ⋯ 菜单；composer 大圆角 16（第三轮）、`--bg-surface`、`--border-strong` 发丝边、无框 textarea 15/24（min-height 64，新建页 72；空闲占位「继续说点什么…」/ 新建「要完成什么？」，运行中「这一轮还在跑，可以接着说（消息先排队）」）、底部工具行 36px 左右分布：左 agent chip（h32）+ 模型选择器（`模型名 ▾`）+ 会话页权限只读 chip / 运行中模式 chip，右 `↵` 提示 + 32px 圆形发送按钮（中性亮面）。**底栏不遮挡**：会话视图 = 固定顶栏 + 独立滚动区 `#session-scroll` + 底部 dock（非覆盖），滚到底时最后内容底距 composer 顶 ≥ 24px（实测 48–64px）；脱离跟随时仅在 composer 右上角外侧出现 28px 圆形「回到最新」按钮（旧版压在内容上的「跳到底部」大胶囊已移除）。
- **状态唯一**：运行中只在状态条出现状态词；已结束只在每轮结果行出现状态词；页头摘要行不放状态 badge，tray 头只写「等待发送 / 已暂停 · N 条未发送」；run_id / 退出码 / 原始命令只出现在展开的「查看过程」与「⋯ → 会话详情」里，退出码默认以「成功/失败」人话显示。
- **自检**（脚本与原始记录见 `experiments/shell/ui-craft/records/`）：
  - `node --test "test/*.test.js"`：122 项，121 通过 + 1 旧 POSIX skip（第三轮新增模型/权限/只读 UI 静态与 API 测试；见 13.1）。
  - 四视口 1280×800 / 1440×900 / 960×640 / 640×427：空态、项目页、会话折叠、会话运行中+tray 均无横向溢出；字体 `document.fonts.check('15px Geist')` / `'13px Geist Mono'` 为 true，body 15/24，可见文字 (size,line-height) 组合每屏 ≤ 6 组（12/18、13/20、13/21、15/22、15/24、18/26 或空态 20/28），无 <12px 文字；左栏 272（窄屏折叠为顶部条）、内容列/ composer 760 居中（1440 左右各 204、1280 各 124、960 各 32）；顶栏 56（≤760 窄屏 48）；空态块宽 380、垂直中心 43.3–44.4%；按钮高度仅 28/32（另：会话卡行 52、空态虚线入口 64、窄屏失败结果行折行 40 为行高）；图标 16/20；小目标（<28px）0 个。
  - 对比度（`records/contrast.json`）：正文 `--text` 对四档表面 13.9–16.7:1；`--text-2` 7.2–8.6:1；`--text-muted #858992` 对 app/sidebar/surface/surface-2/raised = 5.58 / 5.39 / 5.16 / 4.81 / 4.65；占位 `#6A6E76` 3.19–3.82:1（≥3）；主按钮 15.07:1；语义文字 6.5–10.4:1。
  - 像素占比（`records/pixel-ratios.json`，PIL 统计）：全部截图琥珀 ≤ 0.45%（<2%）；语义 chrome（状态点/pill/错误/图标，不含 diff 行）≤ 0.25%；展开 diff 截图中 diff 增删底色按 §2.1 token 铺整行约占 8–11%（设计使然，单列说明）。
  - 文案 grep：默认折叠会话 / 项目 / 新会话 / 空态 innerText 中无 `run_id`、`run_2026`、`退出码`、`approval:`、`%USERPROFILE%`、`旧原型`、`权限档`、`非 OS 沙箱`、`diff --git`；默认界面无 0 值（无改动/0 条命令省略）；无旧亮色/靛蓝残留（`4F46E5|2563EB|EEF2FF` = 0）；CSS 除 `:root` 外 0 个裸 hex。
  - before/after 截图（1280 关键 13 态 + 1440/960/640 四态矩阵）在 `experiments/shell/ui-craft/{before,after}/`，对照与自评见 `experiments/shell/ui-craft/README.md`。
- **未做 / 明确说明**：
  - 亮色主题（v0.1）：第二轮仅登记 token 映射；**第四轮已实现完整亮色 token 与三档主题切换**（默认深色，见 13.2）。
  - composer 的「排队 / 直送」分段切换：S7 流程只有排队语义（未新增 steer），因此运行中只显示「追加消息先排队」状态 chip，占位写实为「这一轮还在跑，可以接着说（消息先排队）」，未宣称可切直送。
  - 左栏可拖拽调宽 / 收起为 56px 图标栏、项目与会话右键菜单、>50 条虚拟化：不在本轮范围（项目行已有「新会话」入口，会话详情在 ⋯ 菜单）。
  - 顶部「回到最新」按钮的「有新内容小圆点」：未做（按钮本身仅在脱离跟随时出现）。
  - 详情弹层底部「导出 patch」快捷：会话级导出已固定在顶栏一处，详情弹层只保留「复制路径」避免重复主操作。
  - 会话级「导出 patch」仍导出最近一轮有改动的 patch（后端只有 per-run patch 接口，未新增累计 patch 计算）。
  - 会话顶栏高度在 ≤760 窄屏收紧为 48px（桌面四视口基准 960/1280/1440 仍为 56px）。

### 13.1 第三轮小改（新建会话页精简 / 模型选择器 / 只读权限档 / 大气 composer）

状态：已完成老板 2026-12-30 新建会话页反馈（`docs/ui-craft.md` 的 2026-12-30 追加 §4①b 与 §6 第 12–14 条），流程（每项目单活跃 run、多轮 resume、运行中排队追加、默认折叠过程/diff）不变，只动表现层 + 模型参数透传 + 新增一个只读权限档。
- **后端 / API**：
  - `GET /api/agents` 每个 agent 增加 `models: [{ value, displayName, isDefault? }]`、`defaultModel`、`modelsSource: 'sdk'|'fallback'`；兼容原有 `id/displayName/available/version/permissionProfiles/defaultPermission`。Claude adapter 用 `Query.supportedModels()` 探测并**按进程缓存**；失败/超时回退内置清单（`默认模型` + sonnet/opus/haiku 别名）；SDK 的 `default` 项归一为 `value:null, isDefault:true`，即默认不传 `model` 参数。本机实测 `modelsSource: 'sdk'`、41 个模型（含 provider 的 routing group 与别名）。
  - `POST /api/projects/:id/sessions { goal, agent?, permission?, model? }`、`POST /api/sessions/:id/turns { goal, model? }`、`PATCH /api/sessions/:id { title?, model? }`（单改 model 或 title+model 均可，`model:null` 清回默认）；`model` 宽松校验为非空字符串且 ≤100 字符；`sessions.json` 记 `session.model`（缺省 `null`）；turns 不传沿用 `session.model`，传了则更新会话并用于本轮及之后；运行中追加消息（`/api/runs/:id/messages`）不接 model、不改当前 query 模型。旧 `permission=default/full-access` 数据不变。
  - runner 把 `model` 透传到 `queryOptions.model`，并在 `meta.json` 记 `sessionModel`、`agent.requestedModel`（请求值）与 `agent.model`（init/agent.session 后为实际模型）；`run.queued` 在有 model 时带 `task.agent.model` 与 `model`。
  - 权限三档（`claude-sdk.js`）：`default`「可改文件并运行命令」（`acceptEdits` + canUseTool 自动放行）；`read-only`「只读查看」（`permissionMode:'default'` + canUseTool 只 allow `Read/Grep/Glob/LS/NotebookRead/TodoRead/ListMcpResources/ReadMcpResource`，其余含 `Edit/Write/MultiEdit/NotebookEdit/Bash/PowerShell/Task` 一律 `{behavior:'deny', message}`；实测真实 SDK 下 Write/Bash 均被拒，目录无新文件，`permission_denials` 记 2 条）；`full-access`「完全访问（谨慎）」（`bypassPermissions` + `allowDangerouslySkipPermissions`，原映射不变）。
- **UI**：
  - 新建会话页去整块「高级（agent 与权限）」卡片：首屏 = 标题 + 目录行 + 大气 composer（目标 textarea + 底部工具行 + 右下「开始」）+ 示例 chips + 一行紧凑摘要；摘要/agent chip 点开紧凑浮层（宽 340、`--bg-raised`、行高 36、选中 `--bg-selected` + ✓），权限 3 档单选，`完全访问（谨慎）` 在二级折叠「高级 · 完全访问（谨慎）」内并先显一行 warn 风险提示。
  - 模型选择器位于 composer 底部工具行左侧（新建页与会话页共用同一菜单 `#model-menu`：宽 260、`--bg-raised`、行 36、选中 ✓ `--accent`、默认项标「默认」、别名项标 Opus/Sonnet/Haiku/Fable、点外/Esc 关闭）；切换 agent 立即重置为该 agent 默认模型并换列表（mock 双 agent 走查验证：Claude Code 选 Opus → 切 Codex → 回默认且菜单只剩 Codex 模型）；会话页切换走 `PATCH` 并回显，运行中禁用并提示下一轮生效。
  - composer 大气化：radius 16、padding 14 16 10、textarea min-height 72（新建）/ 64（会话，640×427 矮屏 48）auto-grow 到 200、短占位「要完成什么？」/「继续说点什么…」、工具行 36px 左右分布、发送/开始 32px 中性亮面按钮。
- **自检与证据**：
  - `node --test "test/*.test.js"` 结果与四视口（1280×800 / 1440×900 / 960×640 / 640×427）量尺、对比度记录在 `experiments/shell/ui-craft/round3/`（`README.md`、`layout-metrics.json`、`contrast.json`、`01`–`06` 截图）。
  - 四视口均无横向溢出；新建页 composer/摘要首屏可见（640 矮屏摘要底 403 < 427）；composer 760 居中（1440/1280/960），会话页发送 32×32、底部留白 48–64px；浮层 340 宽行高 36、模型菜单 260 宽行高 36 且四视口都在视口内（640 自动向上开）。
  - 对比度（复用第二轮 token）：`--text-muted` 对 raised 4.65、surface 5.16；`--text-2` 对 raised 7.18；`--accent` 对 raised 5.76；warn 提示文字 6.65；占位 3.53（≥3）。
  - 截图：`01-new-session-default-{1280,1440,960,640}.png`、`02-config-panel-{1280,1440,960,640}.png`、`02b-config-panel-readonly-risk-1280.png`、`03-model-menu-{1280,1440,960,640}.png`、`04-session-composer-{1280,1440,960,640}.png`、`05-session-model-menu-1280.png`、`06-agent-switch-mock-1280.png`。
- **未做 / 说明**：不新增参数调节（温度/思考档位）；不新增第二个真实 agent（双 agent 切换用本地 mock 验证）；不引入浏览器测试依赖（ui-static 仅静态断言 + 静态资产契约）；真实截图里模型名来自本机 provider 实际 `supportedModels()`（默认项显示 `Default (recommended)`，别名长名来自本机网关配置）。

### 13.2 第四轮（底部 composer / 添加项目对话框 / 子代理嵌套显示 / 主题三档 / 设置页）

状态：已完成 2026-12-31 老板第四轮试用反馈（`docs/ui-craft.md` §2.2、§4①b、§4②b、§4⑧、§6 第 15–18 条）；流程（每项目单活跃 run、多轮 resume、运行中排队追加、默认折叠过程/diff）不变。产品名已由 BATON 改为 **LOOM**（旧名仅在兼容回退 / 旧数据迁移里保留，见 13.2 末尾）。

- **① 新建会话页：composer 锚定底部（同会话页风格）**
  - 新建会话视图改为上下两段 flex 列：上方 `#new-session-scroll` 独立滚动（标题、目录行、3 个示例 chips），下方 `#new-session-dock` 固定在主区底部（`padding 8 0 12`，不遮挡内容、不与内容重叠），底部 dock 内放与会话页共用的 `.composer` 控件（`#new-session-composer`）：目标 textarea「要完成什么？」+ 底部工具行（左：agent chip `#new-agent-chip`、模型选择器 `#model-trigger-new`、权限 chip `#new-permission-chip`；右：`开始` 主按钮 `#primary-btn`）。
  - 摘要行 `#config-summary`（`Claude Code · 可改文件并运行命令 · 默认模型 ›`）与配置浮层 `#config-panel` 仍在 dock 内；浮层改为**向上弹出**（`bottom: calc(100% + 6px)`，限高 `calc(100dvh - 140px)` 内部滚动），点摘要 / agent chip / 权限 chip 均可开关；Esc / 点外关闭。
  - 桌面三视口 1280×800 / 960×640 / 1440×900（以及 125% / 150% 等效视口——视口 CSS 像素更小但布局相同）首屏可见：composer、开始按钮、摘要、示例 chips 都在首屏内，不遮挡、无横向滚动；窄屏（≤760）与矮屏（≤560）沿用既有断点收紧内边距。
- **② 添加项目对话框（替代内联表单）**
  - 左侧品牌行「添加项目」、无项目空态主按钮、项目行菜单入口统一打开原生 `<dialog id="add-project-dialog" class="modal add-project-dialog">`（`showModal()`，宽 480，`--bg-raised` + 1px `--border` + radius 12 + `--shadow-md`；遮罩深色 `rgba(0,0,0,.55)` / 亮色 `rgba(28,25,23,.35)`）。内联表单已删除。
  - 内容：标题「添加项目」+ 关闭 ×；副标题「选择本机的项目文件夹，只在这个目录里工作。」；主按钮「选择文件夹…」（`#pick-folder-btn`，folder 图标，40px 高；打开弹窗自动聚焦）+ 只读路径显示 `#new-project-dir`（等宽字体、title 显示完整路径、旁边 `#new-project-dir-copy` 复制按钮）+ 可选名称 + 折叠的「手动输入路径」`<details id="manual-path-details">`（默认收起，展开后是可编辑输入 `#manual-project-dir`，手打即时写入路径显示与状态）+ 错误位 `#add-project-error`；底行「取消」+「添加项目」。
  - 错误人话文案：`还没有选择文件夹`、`找不到这个目录，检查路径是否正确`、`这个目录读不了，检查权限`、`这个路径不是文件夹，检查路径是否正确`、`这个项目已经添加过了`、`文件夹选择窗口已打开，请先完成或取消它`、`无法打开系统文件夹窗口，可改用手动输入`、`系统文件夹选择窗口超时未响应`、`当前系统不支持系统文件夹选择窗口`。Esc 或点遮罩 = 取消；关闭时焦点回到触发按钮（`close` 事件 → `onAddProjectClosed`）；Tab 在原生 dialog 内循环。
  - 成功后关闭对话框 → 左侧树出现项目并自动展开、选中；表单复位（路径/名称清空、手动输入区重新折叠）。
- **③ 子代理（subagent）嵌套显示**
  - SDK 归一化（`src/agents/claude-sdk.js`）：`Agent` / `Task` 工具调用发出 `agent.activity` 且 `kind: 'subagent'`，`detail` 保留 `description / prompt / subagentType / runInBackground / toolUseId`；所有活动事件带 `parentToolUseId`（来自 SDK 消息的 `parent_tool_use_id`，流式帧与 assistant 帧都取）与 `toolUseId`。
  - 主时间线：子代理调用作为主过程里的一行可折叠行（`.subagent-step` / `.subagent-summary`：`子代理` + 描述 + 类型 badge + `N 步 · M 条命令` + 状态 chip 进行中 / 完成 / 出错）；点开在行内展示嵌套过程（`.subagent-body` > `.subagent-timeline`，子代理内部的工具调用 / 命令 / 消息 / 结果），以及「子代理返回结果」折叠块（`tool_result` 输出）。子代理内部活动不进入主线程步数 / 命令计数，主线程最终回复只取主线程文本。
  - 历史回放与实时共用同一渲染器（`applyTurnEvent` → `addActivityStep`），重放事件里同样按 `parentToolUseId` 归入对应子代理行（支持多级嵌套查找），结果一致；`replay.js` 单独统计 `subagentCount` / `subagentActivityCount` / `subagentCommands`，`runner.js` 在 `meta.json` 写入 `subagentCount` / `subagentActivityCount`（有值时）。若事件先到（子代理内部活动早于 Agent 调用行），前端按 `toolUseId` 先建占位行、随后就地补全，不重复渲染。
  - **限制（如实）**：协议上 Agent 工具是一次性子代理，只把最终结果返回给主代理，**不支持直接寻址输入或单独恢复**；因此 LOOM **不能向子代理发消息**、没有「和子代理对话」的输入框，也不能恢复某个子代理。要追加要求请在**主会话**续聊（主会话可正常续聊），让主代理再派一次新的子代理。若某个 agent 不上报子代理事件，如实不显示，不伪造。展开子代理行时在内部过程上方有一行小字说明：`子代理是一次性任务：不能直接向子代理发消息或单独恢复；可继续当前会话让主代理再派发。`（`.subagent-note`）。
- **④ 主题三档（跟随系统 / 深色 / 浅色，默认深色）**
  - `settings.json` 的 `theme`（`dark` | `light` | `system`，缺少文件时默认 **`dark`**）；`html[data-theme="dark|light"]` + `data-theme-mode`。亮色 token 完整落地在 `styles.css` 的 `:root[data-theme="light"]`（按 `docs/ui-craft.md` §2.2：画布 `#F4F5F6`、表面 `#FFFFFF`、文字 `#17191C`、主按钮深色亮面 `#1D1F23`、语义色与 diff token 成套；`--text-muted #5C6370` / `--text-placeholder #7A828F` 在 §2.2 基础上加深以保证对比度 ≥ 4.5:1），并附 `@media (prefers-color-scheme: light)` + `:root[data-theme="system"]` 的纯 CSS 回退。`--diff-gutter-text` 也调到 ≥ 4.5:1（深色 `#858992` / 亮色 `#5C6370`）。
  - 「跟随系统」通过 `matchMedia('(prefers-color-scheme: light)')` 的 `change` 监听实时切换（`wireThemeMedia`）；深色 / 浅色为显式固定。首帧前由 `index.html` 内联脚本依据 `localStorage['loom.themeMode']`（兼容读取迁移前的 `baton.themeMode`）设置 `data-theme`，避免白闪；切换即时生效并 `PATCH /api/settings` 持久化，同时缓存到 localStorage。
  - **旧 BATON 主题偏好迁移（R4-02）**：`migrateLegacyBatonStorage()` 在发现旧 `baton.themeMode`（且 LOOM 侧没有与之不同的手动选择）时返回迁移值；`loadSettings()` 通过 `migrateLegacyThemeToServer()` 一次性 `PATCH /api/settings { theme: legacyMode }` 落到服务端，并在 localStorage 记 `loom.legacyThemeMigrated=1`，此后永不再用旧值覆盖手动设置（服务端不可达时不打标记，下次加载重试）。
  - 对比度与色值记录见 `experiments/shell/round4/contrast.json`（正文 / 次级 / muted / accent / 语义文字在亮色各表面 ≥ 4.5:1，占位 ≥ 3:1）。**R4-04**：分隔符 `.crumb-sep` `/`、`.dot-sep` `·`、`.turn-summary-sep` `·` 与 `.final-time::before` 的 `·` 统一改用 `--text-muted`（深 `#858992` / 浅 `#5C6370`），在深/亮各表面 ≥ 4.5:1（取代此前浅 1.79:1 / 深 2.5:1 的 `--text-disabled`）。
- **⑤ 设置页（最小版）**
  - 入口：左栏底部 gear「设置」按钮（`#settings-btn`）与会话页「⋯」详情菜单里的「设置」（`#session-settings-btn`）；形态为原生 `<dialog id="settings-dialog" class="modal settings-dialog">`（宽 560，头高 48，内容 padding 16 20，分块间距 20），Esc / 关闭 × / 点遮罩关闭，焦点回到触发处。
  - 四块（v0 必须）：**外观 · 主题**（三选一 segmented：跟随系统 / 深色 / 浅色，默认深色，即时保存）；**默认 · 默认 agent 与默认模型**（下拉；模型列表随默认 agent 变，切换 agent 重置为该 agent 默认模型；新建会话预选这套默认值，可在 composer 底部临时改）；**数据 · 数据目录**（mono 显示数据目录 + 「复制」+「打开文件夹」按钮；`POST /api/settings/open-data-dir` 只打开服务端自己的 dataDir，忽略请求体里的任何路径）；**关于**（`LOOM v<package.json version>` + 开源许可入口 `Geist / Geist Mono（SIL OFL 1.1）` → `/OFL.txt`）。所有设置即时保存，没有「保存」按钮；不含 agent 配置、快捷键、通知、账号、语言、检查更新（列为延后）。
  - 存储：`<dataDir>/settings.json`（`src/settings.js`）：`{ "version": 1, "theme": "dark", "defaultAgent": "claude-code", "defaultModel": null }`；缺失 = 默认值；损坏 / 版本不支持抛 `SETTINGS_STORE_CORRUPT`（不静默清空或覆盖）；写入为同目录临时文件 + fsync + rename 原子替换；校验主题枚举、非空 agent（且必须在已注册 agent 列表中）、`null` 或非空 ≤100 字符模型。
  - API：`GET /api/settings` → `{ theme, defaultAgent, defaultModel, dataDir, version, defaults }`；`PATCH /api/settings` 接受 `{ theme?, defaultAgent?, defaultModel? }`，校验失败返回 **400** + `{ code: INVALID_THEME|INVALID_AGENT|INVALID_MODEL|INVALID_SETTINGS }`，存储损坏返回 **500** + `SETTINGS_STORE_CORRUPT`；未知设置路径或方法（如 `GET /api/settings/nope`、`POST /api/settings`）返回 **404** 且不写文件；`POST /api/settings/open-data-dir` 失败返回 500 `OPEN_FAILED`。
- **命名与兼容（BATON → LOOM）**：第四轮改动已 rebase 到改名后的 main，全部按 LOOM 命名落地：新增设置存储为 `<dataDir>/settings.json`（不再新建 `.baton`）；环境变量沿用 `LOOM_CLAUDE_*`（旧 `BATON_CLAUDE_*` 回退）；主题缓存 `loom.themeMode` / `loom.theme`（一次性迁移旧 `baton.themeMode` / `baton.theme` 与 `baton.expanded*` / `baton.selected*`）；manifest 解析同时接受 `# LOOM` 与旧 `# BATON` 头；导出 / 临时前缀 `loom-`；图标 `#i-loom`；入口 `bin/loom.js`、`scripts/start-loom.mjs`、`start-loom.cmd/.ps1`。
- **自检与证据**：见 `experiments/shell/round4/README.md`（before 在 `before/`、after 截图在 `after/`、量尺 `layout-metrics.json`、对比度 `contrast.json`）。

### 13.3 添加项目：系统文件夹选择窗口（Web 本机接口 + 桌面原生 dialog 对接）

- **Web 接口**（`src/web/server.js` + `src/web/pick-directory.js`）：`POST /api/fs/pick-directory`，可选 body `{ initialDir? }`（仅作为初始目录提示；服务端先校验存在且为目录，否则忽略；绝不拼进命令行/shell）。
  - 成功 → `200 { path: "C:\\...\\dir" }`；用户取消/关窗 → `200 { path: null }`（不是错误）。
  - 已有选择窗口在开 → `409 { code: "PICKER_BUSY", message: "文件夹选择窗口已打开，请先完成或取消它" }`。
  - 超时（默认 300s，`LOOM_PICK_DIR_TIMEOUT_MS` 可配）→ 杀掉进程树，`504 { code: "PICKER_TIMEOUT", message }`；非 Windows 无注入 → `501 PICKER_UNSUPPORTED`；脚本/进程失败 → `500 PICKER_FAILED`。错误响应同时带 `error`（与 `message` 同文）和 `code`。
  - 非 `POST` → 405；非法 JSON / 非对象 body / `initialDir` 非字符串 → 400，且不会弹出选择窗口。
- **PowerShell 5.1 方案**：固定脚本经 `powershell.exe -NoProfile -NonInteractive -STA -ExecutionPolicy Bypass -EncodedCommand <base64 utf16le>` 启动（`shell:false`、`windowsHide:true`、`stdio:['ignore','pipe','pipe']`，实测 `-NonInteractive` 不影响弹窗）。脚本优先用 `Add-Type` 内嵌 C# P/Invoke 调 COM `IFileOpenDialog`（`FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_NOCHANGEDIR`；`SHCreateItemFromParsingName` + `SetFolder` 应用 initialDir；`Show(hwnd=0)`；`GetResult` → `IShellItem.GetDisplayName(SIGDN_FILESYSPATH)`；标题「选择项目文件夹」，确认按钮「选择文件夹」）；任何异常回退 `System.Windows.Forms.FolderBrowserDialog`（`-STA`，`SelectedPath`）。stdout 仅输出一行 JSON（`{"cancelled":false,"path":"..."}` / `{"cancelled":true,"path":null}`，UTF-8），诊断走 stderr。initialDir 只通过子进程环境变量 `LOOM_PICK_INITIAL_DIR` 传递。
- **进程与测试**：进程内单飞锁（同时只允许一个选择窗口）；超时 `taskkill /PID <pid> /T /F` 杀进程树；服务 `shutdown()` 取消在开的窗口；请求结束后无残留 powershell 进程。测试注入：`LOOM_PICK_DIR_SCRIPT`（Node 脚本）或 `LOOM_PICK_DIR_CMD`（可执行文件）输出同样 JSON，单测不弹真实窗口；真实 PowerShell 弹窗路径由 `experiments/shell/folder-picker/` 的真实实测覆盖（见该目录 README）。
- **前端分支**：`pickProjectFolder()` 先看 `window.__TAURI_INTERNALS__`，存在则 `await invoke('pick_directory', { initialDir })` 取 `string|null`；否则 `POST /api/fs/pick-directory` 取 `{ path }`。取消保持弹窗原样；失败/超时/409/501 内联人话提示并保留「手动输入路径」退路。桌面版（Tauri）按同一契约提供 `pick_directory(initial_dir) -> Option<String>`（`tauri-plugin-dialog`）；桌面包未合入时 `window.__TAURI_INTERNALS__` 不存在，自动走 Web 接口。
- **测试与证据**：`test/pick-directory.test.js`（成功/取消/失败退出码/畸形输出/超时杀进程树/409 单飞/initialDir 校验与传递/405/400/非 Windows 501/关停取消）；`test/ui-static.test.js` 覆盖主按钮、折叠手动输入、Tauri/Web 分支与文案；截图与实测记录见 `experiments/shell/folder-picker/README.md`。

### 14. Codex 接入（第二个运行时 agent，2026-12-31）

状态：已完成。当前可见 agent = **Claude Code**（SDK `query()`）+ **Codex**（`codex exec --json`，实测本机 `codex-cli 0.179.0`）；`src/agents/index.js` 中两者均为 `visible: true`，`listAgents()` / `GET /api/agents` 返回两个 agent（各自的 `models` / `permissionProfiles` / `capabilities`）；DSH 尚未接入。Claude Code 路径保持零改动（事件词表、SDK 路径、运行中追加均原样）。

- **入口解析（绝不 spawn `.cmd`）**：`resolveCodexEntry()`（`src/agents/win-spawn.js`）按以下顺序解析真实入口：`LOOM_CODEX_BIN`（旧 `BATON_CODEX_BIN` 回退；`.cmd` 只作面包屑→解析同目录 `node_modules/@openai/codex` 的 package.json `bin`；`.js` 用 `process.execPath` 运行；其它文件直接作为 native）→ PATH 上的 `codex.exe` → PATH 中 `codex.cmd`/`codex` 旁的 `@openai/codex` 包 `bin` → `%APPDATA%\npm`（npm 全局根）→ `%USERPROFILE%\.local\bin\codex.exe`。本机命中 `%APPDATA%\npm\node_modules\@openai\codex\bin\codex.js`（`kind: 'node-bin'`）。`spawnCodex()` 用 `shell:false`、`windowsHide:true`、`stdio:['ignore','pipe','pipe']`——**stdin 必须 ignore**（否则 Codex 会等 stdin）；`detect()` 运行 `--version` 时同样忽略 stdin。
- **命令**：
  - 首轮：`codex exec --json --skip-git-repo-check -s <sandbox> [-m <model>] <prompt>`（`cwd`=项目目录）
  - 续聊：`codex exec --json --skip-git-repo-check -s <sandbox> [-m <model>] resume <thread_id> <prompt>`（所有选项必须在 `resume` 子命令之前；不用 `--last`）
  - `-m` 仅在 `model` 非空时传；空/缺省 = `默认（由 Codex 配置决定）`。
- **权限档**（`src/agents/codex.js` `permissionProfiles`；`isSandbox` 如实）：

  | LOOM 档位 | 界面 label | Codex 参数 | `isSandbox` | 说明 |
  |---|---|---|---|---|
  | `default` | Codex 沙箱：可写当前项目 | `-s workspace-write` | true | 可读写当前项目；沙箱由 Codex CLI 提供，不是 LOOM 的沙箱 |
  | `read-only` | 只读沙箱 | `-s read-only` | true | 只读，不能修改文件或运行写命令 |
  | `full-access` | 完全访问（跳过审批与沙箱） | `--dangerously-bypass-approvals-and-sandbox` | false | 跳过审批与沙箱，仅明确授权时使用；不与 `-s` / `--approve-for-me` 混用 |

- **JSONL 事件 → LOOM v1 词表**（`createParser()`，输出与 Claude 共用同一词表/截断规则）：

  | Codex 事件 | LOOM 事件/活动 |
  |---|---|
  | `thread.started{thread_id}` | `agent.session{sessionId: thread_id, model?}`（只发一次；`model` 仅在显式传入时带） |
  | `item.completed` `reasoning{text}` | `agent.activity{kind:'thinking', detail:{text, sha256, truncated?, artifact?}}` |
  | `item.completed` `agent_message{text, phase}` | `agent.activity{kind:'message', ...}`；`phase=final_answer` 优先作为 `finalText`，否则最后一个 message |
  | `item.started` / `item.completed` `command_execution` | 开始发 `tool_use`（`toolClass:'command'`, `command`），完成发 `command{command, exitCode, ok, output, sha256, truncated?, artifact, toolUseId}` |
  | `item.started` / `item.completed` `tool_call` | `tool_use` + `tool_result{name, ok, outputSummary, sha256, artifact, toolUseId}`（按 id 配对） |
  | `item.completed` `file_change{changes}` | 每个改动路径一条 `file_edit`（`tool:'file_change'`） |
  | 其它未知 item / 未知顶层事件 / 非 JSON stdout 行 | `agent.activity{kind:'raw', detail:{stream, itemType/eventType, text, sha256, truncated?, artifact?}}`，不丢 |
  | `turn.completed{usage}` | `agent.activity{kind:'status', detail:{subtype:'success', isError:false, finalText, usage}}`；usage 归一为 `{input_tokens, output_tokens, total_tokens, cached_input_tokens?, reasoning_output_tokens?, ...}`（与现有 `input_tokens`/`output_tokens` 字段兼容，`total_tokens = input + output`） |
  | `turn.failed` / `error` | `agent.activity{kind:'status', isError:true, ...}` 并置失败 → runner 落 `run.failed AGENT_ERROR` |

  输出超长按头 8 KiB + 尾 2 KiB 截断（`truncated:{omittedBytes}`、完整 sha256、完整输出写 `runDir/artifacts/`，命令/tool_result 一律落 artifact）。stderr 忽略 `Reading additional input from stdin` 与 approval 警告模板行，其余作为 `agent.activity{kind:'raw', stream:'stderr'}` 记录。判定：`exit 0` + `turn.completed` 且无 `turn.failed`/`error` → 成功；非零退出 / `turn.failed` / `error` / exit0 无 `turn.completed` → 失败（`AGENT_ERROR`）；入口不可用或 spawn 失败 → `SPAWN_FAILED`；用户停止 → `cancelled`（杀进程树，Codex 子进程一并终止）。
- **状态与续聊**：`capabilities = { streamJson: true, resume: true, usage: true, approvals: false, sdk: false, sandbox: true, supportsFollowup: false, supportsSubagents: false, agentAssignedSessionId: true }`。`sessions.claudeSessionId` 语义是「agent 会话 id」：Codex 用 `thread_id`（首轮 `thread.started` 后写入；LOOM 不预生成随机 UUID），`meta.agent.sessionId` / `meta.agent.providerHandle`（`type:'codex-cli', nativeSessionId, pid, command, version`）同记 `thread_id`；续聊 turn 走 `resume <thread_id>`。无 `thread_id`（或首轮失败未写入会话）→ 409 `SESSION_NOT_RESUMABLE`。多会话、项目互斥、停止、历史回放、折叠、Markdown、diff、导出 patch 全部沿用现有机制。
- **运行中追加**：`codex exec` 单 prompt 模式不支持流式追加 → Codex 会话运行中输入框/发送按钮禁用，占位与提示均为「Codex 暂不支持运行中追加，本轮结束后可继续聊天」，工具行显示「不支持运行中追加」chip；后端 `POST /api/runs/:id/messages` 对 Codex 活跃 run 返回 **409** `{ code: 'FOLLOWUP_UNSUPPORTED', error: 'Codex 暂不支持运行中追加，本轮结束后可继续聊天', agent: 'codex' }`，不假成功。Claude Code 的运行中排队追加保持不变。
- **子代理**：Codex 不上报子代理事件 → 不做 Codex 子代理 UI（现有 `subagent` 行只对 Claude 出现；如实不显示、不伪造）。
- **设置默认值**：`settings.json` 的 `defaultAgent` 校验由已注册可见 agent 列表驱动，现允许 `claude-code` 与 `codex`；设置页默认 agent 下拉含 Codex，默认模型随 agent 切换为 `默认（由 Codex 配置决定）`；新建会话页预选 `settings.defaultAgent`（实测设为 Codex 后新建页摘要为 `Codex · Codex 沙箱：可写当前项目 · 默认（由 Codex 配置决定）`）。
- **真实 Codex 验收**（fixture 副本 `py-slugify` 的 git 副本；干净验收用 2 次真实调用：首轮 + resume 第 2 轮，详见 `experiments/shell/codex/README.md`）：
  - 第 1 轮：`run_20261231031017_14e10adb`（`thread_id = 01a2ca13-afe6-7aa3-a01e-6869470b11ee`，耗时 46 秒，status `succeeded`；47 条事件：`agent.session` 1、`thinking` 7、`message` 1、`tool_use` 11、`command` 11、`file_edit` 1、`status` 1、`raw` 8（stderr 诊断行原样保留），另有 `run.queued/started`、`agent.launched`、`workspace.changed`、`workspace.outside_changed`（验收脚本写入同级的 `create1.json` 被正确记为项目外改动事实，不影响状态）、`run.finished`；只改 `slugify.py`，7 个测试通过，git unified diff `+9 −1`，`export_patch` 动作成功记录 `patchSha256`）。
  - 第 2 轮 resume：`run_20261231031108_d5c6fcf3`（同一 `thread_id`，`resumeOf:{sessionId: 01a2ca13-afe6-7aa3-a01e-6869470b11ee, parentRunId: run_…14e10adb}`，6 秒，`succeeded`，13 条事件：`agent.session` 1、`message` 1、`status` 1、`raw` 4；回答引用了上一轮改的文件与测试结果，无改动）。
  - 历史回放：服务重启后同数据目录重新打开会话，两轮折叠/展开、命令输出、思考、diff 逐行、最终回复与实时一致；截图与 `data/runs` 证据在 `experiments/shell/codex/`（`after/01`–`11`、`exported-turn1.patch`、`data/`）。
- **测试**：新增 `test/codex.test.js` 26 项（入口解析/绝不返回 .cmd、命令构造首轮 vs resume 顺序/三档权限/model、JSONL 解析器全部事件类型与非 JSON/分块边界/UTF-8、事件映射与 artifacts cap、fake Codex CLI runner E2E（不联网）、sessions resume 同 thread_id、`/api/agents` 两 agent + capabilities、settings `defaultAgent=codex`、运行中追加 409、取消杀进程树）；并更新 `claude-adapter.test.js`（可见列表 `[claude-code, codex]`）、`shell-runner.test.js`（未知 agent 用 `no-such-agent`）、`ui-static.test.js`（允许 Codex 图标/文案，仍禁止 DSH）。全量 `node --test "test/*.test.js"` = **162 项 / 161 通过 / 1 旧 POSIX skip**。
