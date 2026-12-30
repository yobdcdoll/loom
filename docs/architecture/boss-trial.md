# BATON（壳版）试用步骤

状态：内部试用版（薄壳，ADR v4 一期）。BATON 现在是一个套在本机 coding agent 外面的**本地壳**：左侧项目/工作区 → 项目内新建任务（一句话目标 + 选 agent）→ 启动外部 agent（这一期只有 Claude Code）→ 实时展示并留档过程 → 结束展示每文件 diff 与 agent 自己跑的命令/测试输出 → 停止 → 历史回看 → 导出 patch。

**一句话口径**：BATON 不设步数/时间预算、不做独立验证，测试由 Claude Code 自己跑，壳只展示它的输出；没有验证命令输入框、没有验证面板、没有「验证通过/未通过」结论、没有自动重试、没有 2 步计划卡。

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

## 3. 添加项目（左侧「＋ 添加项目」）

- 首次打开还没有项目时，主页会提示「选一个本地代码目录，我会记住它。」并给一个「添加项目」主按钮；左侧栏也一直有「＋ 添加项目」。
- 点开后填：
  - **本地目录路径**：例如 `%USERPROFILE%\baton-trial\py-slugify`（启动脚本自动准备的样例副本），或者你自己任意一个本地小仓库/空目录；可以直接粘贴资源管理器地址栏里的完整路径。
  - **名称（可选）**：不填就用文件夹名。
- 点「添加」：成功后左侧出现项目并自动选中，右侧显示该项目和它的历史会话。重复添加同一目录不会建第二个项目（会内联提示已经添加过）；目录不存在/不是文件夹会在表单里用人话提示。
- 启动脚本会在 `%USERPROFILE%\baton-trial\<样例名>` 放好 3 个样例副本（`py-slugify`、`node-cart`、`py-duration`，初始测试是失败的，这是故意的），清单也写在 `%USERPROFILE%\baton-trial\TRIAL-TASKS.txt`。

## 4. 新建任务（选 Claude Code、默认权限档）

- 在项目页点「新建任务」（项目没有会话时，空状态里也能直接点一句示例目标）。
- 表单里只有：
  - **一句话目标**（textarea，说结果不用说步骤；下方有示例目标可一键填入）；
  - **选一个 agent**：这一期只有 Claude Code，显示名称、版本、可用性；不可用时禁用并说明；
  - **权限档**：来自 agent 自己提供的 `permissionProfiles`，每档显示 `label` + `description` 原文，默认选 `default`；
    - 高级档 `full-access` 收在折叠的「高级（有风险）：完全访问权限」里，展开后醒目提示风险；选中后表单里还会再提示一次「已跳过全部权限检查」；
    - 注意：默认档也不是 OS 沙箱，描述文案如实写着「不限制命令触达范围（非 OS 沙箱，Bash 可触达项目目录之外）」，BATON 不改写它。
- **没有**预算输入、没有步数/时间、没有验证命令输入、没有计划卡。点主按钮「开始」。
- 提交时按钮显示「正在启动…」，旁边有加载句；如果同一项目目录已经有任务在跑，会内联提示并给「打开正在运行的任务」按钮（同一个项目目录同一时刻只能有一个任务，不同目录可以并行）。

## 5. 看时间线、停止

- 启动后进入任务页：顶部是目标、状态（进行中）和显眼的「停止」按钮；下面是实时时间线（SSE 订阅 `/api/runs/:id/events`），按顺序展示 v1 事件：
  - 任务已提交 / agent 进程已启动 / 已启动 Claude Code（版本、权限档）/ 已连接；
  - agent 的 `message`（回复文字）、`thinking/reasoning`（思考）、`tool_use`（使用工具）、`tool_result`（工具结果）、`command`（运行命令 + 退出码 + 输出预览）、`file_edit`（修改文件）、`approval` / `question`（请求审批/提问）、`status`、`raw`（原始输出）；未知 kind 当普通行展示；消息/思考/输出较长时可展开看完整内容，并标注截断省略字节数。
- 运行中会显示已运行时间（只读）；时间线限高可滚动，不会把页面拉得很长。
- **停止**：点顶部「停止」→ 服务端杀掉 agent 进程树（Windows 用 `taskkill /T /F`）→ 状态变「已取消」；已产生的改动和输出都保留，仍会计算/展示 diff。
- 浏览器关掉/最小化不会中断任务（agent 子进程挂在本地服务里跑）；重新打开页面在左侧项目的历史里点回该任务即可继续看实时。

## 6. 结束看结果：状态、每文件 diff、agent 自己的命令输出

任务到达终态后，结果区会出现在任务页顶部（自动滚到结果处，首屏就能看到）：

- **状态标题**：完成 / 未完成（失败时有一句人话原因）/ 已取消；下面一行显示：目标、agent（名称/版本）、权限档 `label`、耗时、exit code。失败时还可展开「技术详情」看原始报错信息（不给用户抛错误码）。
- **agent 的回复**：agent 最后一段回复全文（可滚动，限高）。
- **每文件 diff**（读 `/api/runs/:id/patch`）：
  - 目录本身是 git 仓库、或位于某个 git 仓库内（例如仓库子目录）时：按文件分组的 **unified diff**，显示每个文件 新增/修改/删除 徽章与 `+N −M` 行数，点「展开 diff」可看带颜色标记的 diff 文本（超长会限高滚动并提示截断；完整内容用导出 patch）。
  - 目录不在任何 git 仓库内时：没有 unified diff，如实展示**文件清单 + 修改/新增/删除 + sha256 哈希记录**，并在区域里明确标注「这个目录不是 git 仓库：没有 unified diff」。
- **agent 自己跑的命令 / 测试输出**：列出所有 `command` 类事件（命令、退出码、输出），可展开看完整输出（超长按头尾截断并标注省略字节数；退出码非 0 的默认展开）。区域标题写明「agent 自己跑的命令 / 测试输出」，并标注「以下是 agent 自报的命令与输出，不是 BATON 的独立验证」；**不叫「验证通过」，不判定 PASS/FAIL，只显示 agent 自己的退出码和输出**。没有 verify 面板，也没有「复跑验证」按钮。
- **目录外改动提示**：如果事件里有 `workspace.outside_changed`（agent 改了项目目录外的文件，或动了 `.git`/提交了），结果区会单独一行提示「agent 在项目目录外有改动/改了 git（仅记录，不拦截）」，并列出路径。这只是留档事实，不改变任务状态、不判失败。
- **结果区按钮**：主按钮「导出 patch」下载 `baton-<runId>.patch`（同时把 `export_patch` 记到操作记录）；次按钮「复制 patch」把 patch 文本复制到剪贴板；「标记完成」记录 `mark_done`；「再跑一次」会用同样的目标和选择打开新建任务表单（是一次新任务，不会续聊）。操作记录列在结果区「操作记录」里。

## 7. 历史回看与「未归属 / 旧原型」

- 项目页右侧列出该项目的任务会话（时间倒序）：每条显示 goal 摘要、状态（完成/失败/已取消/进行中）、时间、agent、改动文件数；点任意一条会从磁盘事件完整重放：时间线 + 结果 + 每文件 diff + agent 命令输出。
- 进行中的任务也能点开看实时（SSE 先回放已落盘事件再续播）。
- 左侧底部有「未归属 / 旧原型」分组：没匹配到已添加项目目录的旧 run 都在这里（`GET /api/runs?projectId=unassigned`）。**旧原型**（旧 v0 事件词的任务）只读展示基本信息（目标、状态、时间、耗时、exit code、改动文件清单、最终回复），标「旧原型」，不解析旧时间线/命令输出，也不迁移日志。
- 项目没有会话时，空状态会给 2–3 个示例目标（点一下填入新建任务）。

## 8. 样例任务（复制目标即可）

3 个样例已在 `%USERPROFILE%\baton-trial\<名字>` 复制好（初始测试失败，属于预期；不要直接在仓库 `fixtures/` 上改）：

| 样例 | 添加项目时的目录 | 目标（复制到「要完成什么」） |
|---|---|---|
| **py-slugify**（Python） | `%USERPROFILE%\baton-trial\py-slugify` | 实现 slugify.py 里的 slugify(text)，让 tests/ 里的测试全部通过。只改 slugify.py，不要修改测试，不要提交。 |
| **node-cart**（Node） | `%USERPROFILE%\baton-trial\node-cart` | 实现 cart.js 里的 orderTotal(items, options)，让 node --test 全部通过。只改 cart.js，不要修改 test/ 或 package.json，不要提交。 |
| **py-duration**（Python，较难） | `%USERPROFILE%\baton-trial\py-duration` | 实现 duration.py 里的 parse_duration(text)，让 tests/ 里的测试全部通过。只改 duration.py，不要修改测试，不要提交。 |

页面里**不需要填验证命令**：Claude Code 会自己在目录里跑测试（Bash），结果作为它自己的命令输出展示在结果区；想自己手动核对也可以在对应目录运行 `python -m unittest discover -s tests -v`（`node-cart` 是 `node --test`）。

也可以添加你自己任意一个本地小仓库/空目录（目录在 git 仓库内就有 unified diff；完全不在 git 仓库内就导出哈希清单）。

## 9. 怎么停、怎么重置

- **停止服务**：在启动窗口按 **Ctrl+C**，或直接关闭该窗口。历史仍保存在数据目录 `%USERPROFILE%\baton-trial\data\runs\`，下次启动还能在项目/历史里点开重看。
- **只清历史/项目列表**：关闭 BATON 后删除 `%USERPROFILE%\baton-trial\data` 文件夹，再启动即可。
- **全部恢复干净样例**：关闭 BATON 后删除整个 `%USERPROFILE%\baton-trial` 文件夹，再双击 `start-baton.cmd`，脚本会重新复制 3 个样例并建 git baseline。
- **只重置某一个样例**：删除 `%USERPROFILE%\baton-trial\<样例名>` 后重新启动脚本，只会重新复制缺失的那个。

## 10. 常见问题

| 现象 | 处理 |
|---|---|
| 双击后提示找不到 Node.js | 安装 Node.js 24+（https://nodejs.org/），重新打开窗口再双击 `start-baton.cmd` |
| 页面打不开 / 端口被占用 | 启动窗口会打印实际地址（可能不是 3717，而是 3718 等）；被 BATON 自己占用时脚本会直接打开已有页面 |
| 页面上 Claude Code 显示「不可用」并被禁用 | 确认本机装了 Claude Code 且命令行能运行 `claude`；需要自定义网关时按第 1 节配 `.env`；然后刷新页面 |
| 点「开始」提示这个项目已经有任务在跑 | 同一个目录同时只能跑一个任务；点内联错误里的「打开正在运行的任务」，或等它结束后再开始（不同目录可以并行） |
| 任务显示「未完成」 | 结果区有一句人话原因和 agent 输出、已产生的改动；看 agent 自己的命令输出后重新新建任务（重跑 = 新任务，不会自动重试） |
| 历史里的任务点开看不到实时 | 历史是从磁盘事件完整回放的；如果记录没有终态会显示「未完成/进行中」并说明可能服务被关闭或中断了 |
| 想确认样例没被改坏 | 样例都在 `%USERPROFILE%\baton-trial\` 副本里，原始 `fixtures/` 未动；按第 9 节重置 |

## 11. 已知限制与口径（如实）

- **不是 OS 沙箱**：两个权限档都**不是**系统级沙箱。默认档也会自动放行编辑和命令、不弹审批（CLI 无界面运行），描述里写明「不限制命令触达范围（非 OS 沙箱，Bash 可触达项目目录之外）」；高级档 `full-access` 更会跳过全部权限检查。BATON 只做事后事实留档（diff 文件清单 + `workspace.outside_changed`），**不拦截、不判失败**；BATON 自身不 commit/push/合并/部署。
- **同项目同时只能一个任务**：按规范化项目目录加锁，第二个会收到 409 并在页面提示；不同目录可以并行。服务重启后没跑到终态的 run 不占锁，历史里显示未完成/进行中。
- **没有多轮续聊按钮**：后端已经有 `resumeOf`/sessionId 接口和 `agent.session` 留档，但这一期 UI 没有「继续此会话」按钮；「再跑一次」是重新开始一个新任务。
- **没有计划卡、没有预算、没有自动重试、没有独立验证/复跑验证**：这些都是旧原型的退役功能；页面里也没有验证命令输入。
- **agent 输出是 agent 自报的**：结果区显示的是 Claude Code 自己的命令退出码与输出，BATON 不重新跑测试、不判定 PASS/FAIL，也不美化或隐藏输出；超长输出按头 8 KiB + 尾 2 KiB 截断并标注省略字节数。
- **非 git 目录没有 unified diff**：目录不在任何 git 仓库内时（例如纯临时目录），只有文件清单（修改/新增/删除）与 sha256 哈希记录；导出 patch 得到的也是这份清单文本，不能直接 `git apply`。位于 git 仓库内的子目录仍按该仓库生成 unified diff。
- **旧原型记录只读**：旧 v0 事件词的任务标「旧原型」，只展示基本信息，不做时间线/命令输出回放，不迁移日志。
- **只在本机使用**：Web 服务默认绑定 `127.0.0.1`，无登录/鉴权，不要暴露到公网或共享网络。
- **服务停止/崩溃**：浏览器关闭不中断正在跑的任务（子进程挂在服务里）；但直接关掉启动窗口/服务进程会终止 agent 进程，日志停在无终态（回放显示未完成/进行中），已知 sessionId 留档，可后续用 CLI/接口 resume。
- **历史列表**：每次扫描磁盘日志回放（spike 规模够用，没有索引/分页）。
- **桌面形态**：真正的桌面壳（Tauri 测量壳等）与系统通知、快捷键、diff 虚拟滚动等不在本轮试用范围。
