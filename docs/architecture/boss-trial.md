# BATON（壳版）试用步骤 — 多轮会话版

状态：内部试用版（薄壳，ADR v4 一期 + S6 多轮会话）。BATON 现在是一个套在本机 coding agent 外面的**本地壳**：左侧树形列出项目与项目下的会话 → 新建会话（一句话目标 + agent + 权限档）→ 实时看这一轮过程 → 在同一会话底部「继续这个会话…」发下一轮（Claude Code 续聊，上下文延续）→ 每一轮都有分隔、结果、每文件 diff、agent 自己跑的命令/测试输出与导出 patch → 停止 → 历史回看（从磁盘重放所有轮次）→ 多会话管理。**一个项目下可以有多个会话；一个会话可以持续多轮交流。**

**一句话口径**：BATON 不设步数/时间预算、不做独立验证，测试由 Claude Code 自己跑，壳只展示它的输出；没有验证命令输入框、没有验证面板、没有「验证通过/未通过」结论、没有自动重试、没有 2 步计划卡。同一项目目录同一时刻只允许一个活跃 run（项目互斥保留）。

## 1. 准备（需要什么）

- **Node.js 24 或更高版本**（`node --version` 能看到版本号即可）。**首次使用先在仓库根目录运行一次 `npm install`**：BATON 通过 `@anthropic-ai/claude-agent-sdk`（`query()`）驱动 Claude Code，需要 `node_modules` 里的 SDK 依赖（约 375 MB；`node_modules` 已加入 `.gitignore`，不会入库）。不需要 Docker，也不用改系统环境变量。
- **本机已安装并登录 Claude Code**：命令行能运行 `claude`（BATON 会解析到真实的 `claude.exe` 并通过自己的 Windows spawn 层启动，不会直接启动 `.cmd` 垫片）。页面上 agent 会显示名称、版本和「可用/不可用」；不可用时选项会禁用并说明原因。
- **可选配置 `.env`**：Claude Code 默认用自己已有的登录配置。如果要走自定义网关/模型，在仓库根目录放 `.env`，或放到 `%USERPROFILE%\.baton\.env`（已加入 `.gitignore`，不会入库）：
  ```ini
  ANTHROPIC_BASE_URL=http://127.0.0.1:3425
  ANTHROPIC_AUTH_TOKEN=你的真实令牌
  ANTHROPIC_MODEL=你的模型名
  # 也可写 ANTHROPIC_API_KEY=...（x-api-key 鉴权）或 ANTHROPIC_DEFAULT_SONNET_MODEL=...
  ```
  模板见仓库根目录 `.env.example`（只含占位符）。优先级：仓库根 `.env` > `%USERPROFILE%\.baton\.env` > 当前进程环境变量。启动脚本只显示「读了哪些键」（键名），**不打印任何密钥或令牌**。
- 样例里 Python 任务需要本机有 `python`（Python 3 标准库即可）；`node-cart` 只需要 Node。

## 2. 双击入口

1. 打开仓库目录，双击 `start-baton.cmd`（PowerShell 也可以用 `powershell -ExecutionPolicy Bypass -File .\start-baton.ps1`）。
2. 脚本会：
   - 可选读取 `.env`（只报键名）；
   - 把 3 个样例复制到试用目录（默认 `%USERPROFILE%\baton-trial\`，不覆盖你已改过的副本；有 git 时会建一个 baseline 提交，这样结束后能看到 unified diff）；
   - 启动本地壳服务：`node bin/baton.js serve --port 3717 --data-dir %USERPROFILE%\baton-trial\data`；
   - 等 `/api/health` 就绪、检查 `/api/agents` 里 Claude Code 的可用性，然后自动打开浏览器 `http://127.0.0.1:3717`（如果 3717 已被另一个 BATON 占用，直接打开已有页面；被其他程序占用则自动换下一个空闲端口，并把地址打印在启动窗口里）。
3. 命令行等价写法：
   ```bat
   start-baton.cmd
   start-baton.cmd --no-open
   start-baton.cmd --port 3800
   start-baton.cmd --prepare-only
   ```
4. 如果没找到 Node.js，窗口会提示安装地址；Claude Code 不可用时页面 agent 选项会变灰并说明原因（启动窗口也会打印）。

## 3. 左侧树形：添加项目、展开/折叠、会话列表

- 首次打开还没有项目时，主页会提示「选一个本地代码目录，我会记住它。」并给一个「添加项目」主按钮；左侧栏也一直有「＋ 添加项目」。
- 点开后填：
  - **本地目录路径**：例如 `%USERPROFILE%\baton-trial\py-slugify`（启动脚本自动准备的样例副本），或者你自己任意一个本地小仓库/空目录；可以直接粘贴资源管理器地址栏里的完整路径。
  - **名称（可选）**：不填就用文件夹名。
- 点「添加」：成功后左侧树里出现项目并自动选中、展开；右侧显示项目概览。重复添加同一目录不会建第二个项目（会内联提示已经添加过）；目录不存在/不是文件夹会在表单里用人话提示。
- **左栏树形**：
  - 每个项目是一行：`▸/▾` 展开/折叠按钮 + 项目名 + 行内「＋」（新建会话）入口。
  - **点项目名**：展开/折叠该项目下的会话列表并选中项目（右侧显示项目概览）；展开状态记在浏览器 localStorage 里，下次打开保持；默认展开当前/最近项目。
  - 展开后缩进显示该项目下的**会话列表**：状态点（运行中/已完成/失败/已停止/未完成）、标题（过长截断，鼠标悬停显示全名）、轮数（`N 轮`）与最近时间；点会话打开会话页；当前选中的会话高亮；会话多时左栏可滚动。
  - 运行中会话的状态点会自动刷新（轻量轮询 + 会话页 SSE 推送）。
  - 项目行里同一目录可以建多个会话；不同会话彼此独立，但同一时刻同一项目只能有一个会话在跑（项目互斥）。
- 启动脚本会在 `%USERPROFILE%\baton-trial\<样例名>` 放好 3 个样例副本（`py-slugify`、`node-cart`、`py-duration`，初始测试是失败的，这是故意的），清单也写在 `%USERPROFILE%\baton-trial\TRIAL-TASKS.txt`。

## 4. 项目概览与新建会话

- 项目概览只保留必要信息：项目目录、默认权限档（如实展示文案）、agent（Claude Code 版本与可用性）、示例目标，以及「新建会话」按钮。会话完整列表在左侧树里，不再在右侧重复。
- 点左侧项目行的「＋」或概览里的「新建会话」进入新建会话表单：
  - **一句话目标**（textarea，说结果不用说步骤；下方有示例目标可一键填入）；第一轮的目标也会自动成为会话标题（可在会话页改标题）。
  - **选一个 agent**：这一期只有 Claude Code，显示名称、版本、可用性；不可用时禁用并说明；
  - **权限档**：来自 agent 自己提供的 `permissionProfiles`，每档显示 `label` + `description` 原文，默认选 `default`；会话后续每一轮都沿用这个权限档；
    - 高级档 `full-access` 收在折叠的「高级（有风险）：完全访问权限」里，展开后醒目提示风险；选中后表单里还会再提示一次「已跳过全部权限检查」；
    - 注意：默认档也不是 OS 沙箱，描述文案如实写着「不限制命令触达范围（非 OS 沙箱，Bash 可触达项目目录之外）」，BATON 不改写它。
- **没有**预算输入、没有步数/时间、没有验证命令输入、没有计划卡。点主按钮「开始」。
- 提交时按钮显示「正在启动…」，旁边有加载句；如果同一项目目录已经有会话在跑，会内联提示并给「打开正在运行的会话」按钮（同一个项目目录同一时刻只能有一个活跃 run，不同目录可以并行）。
- 第一轮启动时 BATON 为会话生成一个 Claude 会话 id；这里**第一轮失败/没产生会话 id 的会话不能续聊**（底部输入框会禁用并说明），下一轮只能等第一轮成功后再发，或新建会话。

## 5. 会话页：连续时间线、实时追加、停止

- 会话页头部：可改的会话标题（点「改标题」→ 修改 → 保存/回车；取消或 Esc 放弃）、项目目录、agent、权限档、会话状态（运行中/已完成/失败/已停止）、总轮数；运行中有显眼的「停止」按钮。
- **连续时间线跨轮拼接**：每一轮是一张卡片，按轮次顺序排列（第 1 轮、第 2 轮…），轮与轮之间用「第 N 轮 · 状态 · 耗时」分隔：
  - 用户消息 = 本轮 goal（纯文本，保留换行）；
  - agent 活动：`message`（Markdown 渲染）、`thinking/reasoning`（纯文本弱化显示）、`tool_use` / `tool_result`、`command`（命令 + 退出码 + 输出预览）、`file_edit`、`approval` / `question`、`status`、`raw`；未知 kind 当普通行展示；长输出可展开看完整内容并标注截断省略字节数；
  - 当前轮通过 SSE 实时追加（`/api/runs/:id/events`，先回放已落盘事件再续播）；已完成的轮次从磁盘事件重放，历史回放与实时用同一套渲染器；
  - 每轮结果：状态标题（完成/未完成/已取消）、人话原因、agent/权限档/耗时/exit code、失败时的技术详情、agent 的最终回复（**Markdown 渲染**）；消息正文只在新内容到达时重渲染，不闪烁不丢内容；
  - 每轮可折叠查看：**文件改动**（git 目录按文件 unified diff，显示 `+N −M` 行数，点「展开 diff」看带颜色标记的 diff；非 git 目录如实展示文件清单 + 修改/新增/删除 + sha256 哈希记录，并标注「这个目录不是 git 仓库：没有 unified diff」）、**agent 命令 / 测试输出**（command + 退出码 + 输出，等宽纯文本；退出码非 0 默认展开；标注「以下是 agent 自报的命令与输出，不是 BATON 的独立判定」）、**每轮导出 patch**（下载 `baton-<runId>.patch` 并记 `export_patch` 操作）与「复制 patch」；
  - `workspace.outside_changed` 事实行：agent 改了项目目录外文件或动了 `.git`/提交时，单独一行提示「agent 在项目目录外有改动/改了 git（仅记录，不拦截）」并列出路径，不改变状态、不判失败。
- **停止**：运行中点会话页头部「停止」→ 服务端杀掉 agent 进程树（Windows 用 `taskkill /T /F`）→ 本轮状态变「已取消」；已产生的改动和输出都保留，仍会计算/展示 diff；该会话之后仍可继续聊（如果之前已成功建立过 Claude 会话）。
- 浏览器关掉/最小化不会中断运行（agent 子进程挂在本地服务里跑）；重新打开页面在左侧树里点回该会话即可继续看实时或重放。

## 6. 续聊（多轮 resume）

- 会话页底部固定输入框「**继续这个会话…**」+「发送」按钮；运行中发送按钮禁用，同时头部显示「停止」。
- 发送 → `POST /api/sessions/:id/turns { goal }` → 在同一会话里创建下一轮（`turnIndex = 上一轮 + 1`，`parentRunId = 上一轮 runId`），用第一次成功时记录的 Claude 会话 id 走 SDK `resume`（不是 `--continue`），cwd 仍是项目目录，权限档沿用会话的权限档；Claude Code 自己延续上下文。
- 新轮次实时追加到同一时间线的末尾（同一轮分隔/结果/diff/命令/导出能力与第一轮完全一致）。
- 首轮失败的会话没有可续聊的 Claude 会话 id，发送会被拒绝并提示 `SESSION_NOT_RESUMABLE`（底部会说明不能续聊）。
- 同一项目目录同一时刻只允许一个活跃 run：会话运行中或同项目其他会话运行中再发新轮/新建会话会收到 `PROJECT_BUSY`（内联提示并给「打开正在运行的会话」按钮）。
- 历史回看 = 在左侧树点会话，从磁盘重放所有轮次（时间线 + 每轮结果 + 每轮 diff + 每轮命令输出）。

## 7. Markdown 渲染

- agent 的消息正文与本轮最终回复/摘要按 Markdown 渲染；支持标题、段落、无序/有序列表（含嵌套）、表格、加粗/斜体/删除线、行内代码、围栏代码块、链接、引用、分隔线。
- **安全**：原始 HTML 一律转义（`<script>` 等不会执行，只显示为文本）；链接只允许 http(s)/mailto/tel 与相对地址，新标签打开并带 `rel="noopener"`。
- 代码块等宽字体 + 横向滚动 + 「复制」按钮。
- thinking/reasoning 保持纯文本弱化；用户消息保持纯文本并保留换行；diff/patch 与 command 输出保持等宽纯文本，不渲染 Markdown。
- 渲染器在 `src/web/public/markdown.js`（ES module，浏览器与 `node:test` 共用，无新依赖），测试见 `test/markdown.test.js`。

## 8. 历史回看、未归属 / 旧原型与单次运行

- 左侧底部「未归属 / 旧原型」：没有匹配到已添加项目目录的旧 run 都在这里（`GET /api/runs?projectId=unassigned`）。**旧原型**（旧 v0 事件词的任务）只读展示基本信息（目标、状态、时间、耗时、exit code、改动文件清单、最终回复），标「旧原型」，不解析旧时间线/命令输出，也不迁移日志。
- 兼容旧版单次运行：`POST /api/runs`（不带会话）仍是旧式单个 run，**不归入任何会话**；项目概览底部若存在这类记录，会在「单独运行（未归入会话）」里列出，点开仍可看到旧版单次运行页面（时间线 + 结果 + diff + 命令 + 操作记录）。这些记录不出现在左侧会话树里。
- 项目没有会话时，项目概览仍给示例目标，点一下带入新建会话表单。

## 9. 样例任务（复制目标即可）

3 个样例已在 `%USERPROFILE%\baton-trial\<名字>` 复制好（初始测试失败，属于预期；不要直接在仓库 `fixtures/` 上改）：

| 样例 | 添加项目时的目录 | 目标（复制到「要完成什么」） |
|---|---|---|
| **py-slugify**（Python） | `%USERPROFILE%\baton-trial\py-slugify` | 实现 slugify.py 里的 slugify(text)，让 tests/ 里的测试全部通过。只改 slugify.py，不要修改测试，不要提交。 |
| **node-cart**（Node） | `%USERPROFILE%\baton-trial\node-cart` | 实现 cart.js 里的 orderTotal(items, options)，让 node --test 全部通过。只改 cart.js，不要修改 test/ 或 package.json，不要提交。 |
| **py-duration**（Python，较难） | `%USERPROFILE%\baton-trial\py-duration` | 实现 duration.py 里的 parse_duration(text)，让 tests/ 里的测试全部通过。只改 duration.py，不要修改测试，不要提交。 |

续聊示例（同一会话底部输入）：`刚才你改了什么文件？用一句话回答。`

页面里**不需要填验证命令**：Claude Code 会自己在目录里跑测试（Bash），结果作为它自己的命令输出展示在每轮结果区；想自己手动核对也可以在对应目录运行 `python -m unittest discover -s tests -v`（`node-cart` 是 `node --test`）。

也可以添加你自己任意一个本地小仓库/空目录（目录在 git 仓库内就有 unified diff；完全不在 git 仓库内就导出哈希清单）。

## 10. 怎么停、怎么重置

- **停止服务**：在启动窗口按 **Ctrl+C**，或直接关闭该窗口。历史仍保存在数据目录 `%USERPROFILE%\baton-trial\data\`（`projects.json`、`sessions.json`、`runs/<runId>/`），下次启动还能在项目/会话树里点开重看。
- **只清历史/项目列表/会话**：关闭 BATON 后删除 `%USERPROFILE%\baton-trial\data` 文件夹，再启动即可。
- **全部恢复干净样例**：关闭 BATON 后删除整个 `%USERPROFILE%\baton-trial` 文件夹，再双击 `start-baton.cmd`，脚本会重新复制 3 个样例并建 git baseline。
- **只重置某一个样例**：删除 `%USERPROFILE%\baton-trial\<样例名>` 后重新启动脚本，只会重新复制缺失的那个。

## 11. 常见问题

| 现象 | 处理 |
|---|---|
| 双击后提示找不到 Node.js | 安装 Node.js 24+（https://nodejs.org/），重新打开窗口再双击 `start-baton.cmd` |
| 页面打不开 / 端口被占用 | 启动窗口会打印实际地址（可能不是 3717，而是 3718 等）；被 BATON 自己占用时脚本会直接打开已有页面 |
| 页面上 Claude Code 显示「不可用」并被禁用 | 确认本机装了 Claude Code 且命令行能运行 `claude`；需要自定义网关时按第 1 节配 `.env`；然后刷新页面 |
| 点「开始」或「发送」提示这个项目已经有会话在跑 | 同一个项目目录同一时刻只能跑一轮；点内联错误里的「打开正在运行的会话」，或等它结束后再继续（不同项目目录可以并行） |
| 底部「继续这个会话…」发送按钮是灰的 | 首轮还没成功（没有 Claude 会话 id，`SESSION_NOT_RESUMABLE`），这个会话不能续聊；等首轮成功或新建会话 |
| 某一轮显示「未完成」 | 该轮结果区有一句人话原因和 agent 输出、已产生的改动；看 agent 自己的命令输出后在本会话继续发下一轮，或新建会话 |
| 历史里的会话/任务点开看不到实时 | 历史是从磁盘事件完整回放的；如果记录没有终态会显示「未完成/进行中」并说明可能服务被关闭或中断了 |
| 想确认样例没被改坏 | 样例都在 `%USERPROFILE%\baton-trial\` 副本里，原始 `fixtures/` 未动；按第 10 节重置 |

## 12. 已知限制与口径（如实）

- **不是 OS 沙箱**：两个权限档都**不是**系统级沙箱。默认档也会自动放行编辑和命令、不弹审批（CLI 无界面运行），描述里写明「不限制命令触达范围（非 OS 沙箱，Bash 可触达项目目录之外）」；高级档 `full-access` 更会跳过全部权限检查。BATON 只做事后事实留档（diff 文件清单 + `workspace.outside_changed`），**不拦截、不判失败**；BATON 自身不 commit/push/合并/部署。
- **同项目同时只能一个活跃 run**：按规范化项目目录加锁（同项目/同会话同时只允许一个活跃 run），第二个会收到 409 `PROJECT_BUSY`（带 `activeRunId` 与 `activeSessionId`）并在页面提示；不同目录可以并行。服务重启后没跑到终态的 run 不占锁，历史里显示未完成/进行中。
- **续聊靠 Claude Code 自己的会话上下文**：第 1 轮由 BATON 生成 Claude 会话 id 传给 SDK；成功后才写入会话记录；第 N 轮用 `resumeOf:{sessionId, parentRunId}` 走 SDK `resume` 并沿用会话权限档。首轮失败或没有 Claude 会话 id 的会话不能续聊（409 `SESSION_NOT_RESUMABLE`）。只有 Claude Code 一个 agent。
- **没有计划卡、没有预算、没有自动重试、没有独立验证/复跑验证**：这些都是旧原型的退役功能；页面里也没有验证命令输入。
- **agent 输出是 agent 自报的**：每轮结果区显示的是 Claude Code 自己的命令退出码与输出，BATON 不重新跑测试、不判定 PASS/FAIL，也不美化或隐藏输出；超长输出按头 8 KiB + 尾 2 KiB 截断并标注省略字节数。
- **非 git 目录没有 unified diff**：目录本身是 git 仓库、或位于某个 git 仓库内时按该仓库生成 unified diff；目录不在任何 git 仓库内时（例如纯临时目录），只有文件清单（修改/新增/删除）与 sha256 哈希记录；导出 patch 得到的也是这份清单文本，不能直接 `git apply`。
- **旧原型记录只读**：旧 v0 事件词的任务标「旧原型」，只展示基本信息，不做时间线/命令输出回放，不迁移日志。
- **单次运行不归会话**：旧式 `POST /api/runs`（以及旧版「任务」）保留兼容，但没有会话归属；左侧树只显示会话。会话每轮仍复用 `/api/runs/:id*`（events/SSE/cancel/patch/actions）。
- **只在本机使用**：Web 服务默认绑定 `127.0.0.1`，无登录/鉴权，不要暴露到公网或共享网络。
- **服务停止/崩溃**：浏览器关闭不中断正在跑的轮次（子进程挂在服务里）；但直接关掉启动窗口/服务进程会终止 agent 进程，日志停在无终态（回放显示未完成/进行中），已知 sessionId 留档。
- **历史列表**：每次扫描磁盘日志回放（spike 规模够用，没有索引/分页）；左侧会话列表来自 `sessions.json`。
- **桌面形态**：真正的桌面壳（Tauri 测量壳等）与系统通知、快捷键、diff 虚拟滚动等不在本轮试用范围。
