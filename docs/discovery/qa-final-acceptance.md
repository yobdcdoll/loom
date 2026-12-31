# LOOM 三线合入 main 终验（`b1cffe6`）

- 验收人：qa（独立验收，只读）
- 日期：2026-12-31
- 对象：`D:/workspace/loom` main `b1cffe6`（合并 Codex / 文件夹选择 / Desktop portable / QA R4 修复；工作区干净）
- 方式：`git archive b1cffe6` 干净导出 `chat-scratch/.../qa-loom-final` 跑 `npm test`；用 `start-loom.mjs`（真实 Claude Code + Codex）与独立 `bin/loom.js serve` 起服务；`agent-browser 0.45.1`（Chrome headless + CDP）实测 Web UI；Windows UI Automation/原生 API 驱动真实文件夹对话框；便携版 `desktop/dist-portable/LOOM` 拷贝到干净目录后运行并用 WebView2 CDP 实测；所有旧数据/修复场景用临时数据目录实测。
- 证据：截图/补丁/日志在 `docs/discovery/qa-final-evidence/`；完整脚本/数据/日志在 `chat-scratch/.../qa-loom-final-data/`。
- 证据分级：跑测/接口/截图/DOM = 实测；代码/文档 = 走读；外部 CLI 内部行为（Codex/Claude 模型输出）为真实调用产生、可复现但不逐 token 审计。

---

## 0. 总评

| # | 项目 | 判定 | 一句话 |
|---|---|---|---|
| 1 | 文件夹选择窗口 | **PASS** | 真实 Windows 对话框弹出（powershell EncodedCommand）；取消无报错保持原样；选择后回填只读路径、复制可用；添加成功自动展开；无残留 picker powershell |
| 2 | Codex（真实 CLI） | **PASS** | 真实 Codex 0.179.0 建任务成功（流式时间线、19 步/4 命令、diff、导出 `loom-run_*.patch`）；第 2 轮 resume 同一 `thread_id` 成功；运行中追加 UI 禁用 + 后端 409 `FOLLOWUP_UNSUPPORTED` |
| 3 | 桌面便携版 `LOOM.exe` | **PARTIAL** | 干净目录拷贝、启动、UI、真实 Claude 小任务、导出 patch、关窗无残留、数据保留全部通过；**但当前便携包是旧构建（早于 Codex / 文件夹选择合入），且不在 git commit 内**（详见 R5-01） |
| 4 | QA 修复复核（R4-02/03/04） | **PASS** | 旧 `baton.themeMode=light` 迁移后保持 light 且写入 settings；子代理限制文案已在 UI 显示；`·`/`/` 分隔符对比度 light/dark 审计均 0 违规 |
| 5 | 全量测试 | **PASS** | `npm test` 179 项 / 178 通过 / 0 失败 / 1 skip（POSIX-only `resolveClaudeEntry (posix)`，Windows 预期） |

**交付前必须处理（P1）**：R5-01 —— `desktop/dist-portable/LOOM` 未从 `b1cffe6` 重建，桌面版缺 Codex 与「选择文件夹…」UI，而且该目录被 gitignore、`git archive b1cffe6` 不含它；老板双击桌面版会看不到本轮两项新功能。

---

## 1. 文件夹选择窗口 —— PASS

服务：`start-loom.mjs --port 39466 --no-open --trial-dir <scratch> --data-dir <scratch>`（真实 agent detect：Claude Code 2.1.357 / Codex 0.179.0 均 available）。

| 检查 | 结果 | 证据 |
|---|---|---|
| 添加项目 dialog 新形态 | ✅ 主按钮「选择文件夹…」`#pick-folder-btn`（40px 高），只读路径 `#new-project-dir` + 复制按钮（初始 disabled），折叠「手动输入路径」`#manual-path-details` 默认收起，名称可选 | 浏览器 DOM 实测；`qa-final-evidence/add-project-folder-picker.png` |
| 点击「选择文件夹…」真实 Windows 弹窗 | ✅ 后端 `POST /api/fs/pick-directory` 启动 `powershell.exe -NoProfile -NonInteractive -STA -ExecutionPolicy Bypass -EncodedCommand ...`，真实窗口标题「选择项目文件夹」（MainWindowTitle 实测）；按钮进入「等待选择…」禁用 | Win32 进程/窗口列表实测 |
| 取消不报错 | ✅ 对对话框窗口发 WM_CLOSE（等价取消/关闭）：按钮恢复「选择文件夹…」、dialog 保持打开、无错误红字、路径不变（空） | 浏览器 DOM 实测 |
| **回填**（选择成功） | ✅ 通过 Windows 对话框选择当前文件夹（`C:\Users\rose\Documents`）→ 对话框返回 `{cancelled:false,path:"C:\\Users\\rose\\Documents"}`；`#new-project-dir` 回填该路径、复制按钮 enabled | 浏览器 DOM 实测（注：自动化仅驱动到当前文件夹，未在对话框内导航到任意子目录；回填逻辑与路径无关） |
| **添加成功自动展开** | ✅ 以回填路径点「添加项目」→ dialog 关闭；左栏出现「QA Picked Folder」，`aria-expanded="true"`，切到 `view-project`，标题/路径正确 | 浏览器 DOM 实测 |
| 无残留 powershell | ✅ 操作结束后无 `-EncodedCommand` 的 powershell 进程（只剩 Orca 自身 computer-use runtime）；picker 进程随对话框关闭退出 | 进程列表实测 |
| 错误/手动路径退路（走读+静态） | 后端有 PICKER_BUSY 409 / PICKER_TIMEOUT 504 / PICKER_UNSUPPORTED 501 / 手动输入兜底，前端对应人话提示；测试 `pick-directory.test.js` 覆盖 | 代码走读 + 测试通过 |

- 小瑕疵（非阻断）：自动化用键盘 SendKeys 未能关闭/操作对话框，最终用 Win32 `WM_CLOSE`（取消）与 `WM_COMMAND IDOK`（确认当前文件夹）完成交互；真实鼠标/Esc 行为取决于 Windows 原生对话框，未由真人点按验证。
- 证据截图：`docs/discovery/qa-final-evidence/add-project-folder-picker.png`。

---

## 2. Codex 真实任务 —— PASS

环境：真实 Codex CLI `codex-cli 0.179.0`（`/api/agents` codex available；模型列表仅「默认（由 Codex 配置决定）」）；项目 `qa-loom-final-data/codex-proj`（git 基线，仅 README.md）；设置 `defaultAgent=codex` 后新建会话页自动预选 `Codex / Codex 沙箱：可写当前项目 / 默认（由 Codex 配置决定）`。

| 检查 | 结果 | 证据 |
|---|---|---|
| 真实 Codex 新建小任务 | ✅ goal「Create a file named codex-note.txt ... exactly CODEX_QA_OK...」→ 运行 40s 完成；`codex-note.txt` 实际内容 `CODEX_QA_OK`（11 bytes，无换行）；项目其他文件未动 | 文件 + API |
| 流式时间线 | ✅ UI 第 1 轮「已完成 · 工作了 40 秒 · 改动 1 个文件 · 命令 4 条 · 查看过程 (19 步 · 4 条命令)」；运行中可见运行条/过程；`events.jsonl` 含 agent.launched/agent.activity/command/workspace.changed/run.finished | UI DOM + run 日志 |
| diff / 导出 patch | ✅ 本轮改动 1 个文件 `codex-note.txt`；点「导出 patch」捕获下载名 `loom-run_20261231040844_20968db3.patch`，写 `actions.jsonl`（export_patch, actor=user）；patch 文本合规（`qa-final-evidence/codex-turn1.patch`） | 浏览器 + actions.jsonl |
| 续聊 resume 同 thread | ✅ 第 2 轮 goal「Reply with exactly RESUMED_OK...」：API `parentRunId=turn1`、`resumeOf.sessionId=01a2ca49-35b2-7981-9a14-9c0fa33258b1`（= 第 1 轮 thread_id）、`turnIndex=2`；`finalText=RESUMED_OK`，status succeeded；meta/agent.sessionId 两轮均为同一 thread | API + UI 截图 `codex-session-resumed.png` |
| 运行中追加不可用 | ✅ 运行中：`#turn-goal` disabled、placeholder「Codex 暂不支持运行中追加，本轮结束后可继续聊天」、发送按钮 disabled、工具行 chip「不支持运行中追加」；`POST /api/runs/<active>/messages` 返回 **409** `{code:"FOLLOWUP_UNSUPPORTED", error:"Codex 暂不支持运行中追加，本轮结束后可继续聊天", agent:"codex"}` | 浏览器 + curl |
| 完成后输入恢复 | ✅ 第 1 轮完成后 composer enabled（placeholder「继续说点什么…」），可发第 2 轮 | 浏览器实测 |
| 观察（非缺陷） | Codex CLI 每次运行把 `WARN codex_mcp_startup: MCP server unavailable server_name="amap-maps"` 打到 stderr，LOOM 如实记为时间线 stderr raw（本机 Codex 配置的 MCP 警告）；不影响任务、不伪造过滤 | run 日志/UI |

- 证据：`qa-final-evidence/codex-session-resumed.png`、`codex-turn1.patch`；`chat-scratch/.../qa-loom-final-data/{codex-proj,data/runs/run_20261231040844_20968db3,run_20261231040949_4f415502}`。

---

## 3. 桌面便携版 `desktop/dist-portable/LOOM` —— PARTIAL（运行链路 PASS；交付物陈旧）

做法：把 `D:/workspace/loom/desktop/dist-portable/LOOM` 整个复制到干净目录 `qa-loom-final-data/desktop-copy/LOOM`（165 MB）；设置 `LOOM_DESKTOP_DATA_DIR` 指向临时数据目录（含 `.env`，键值数 3 仅日志报个数不打印值）与 `LOOM_DESKTOP_CDP_PORT=9336`；启动 `LOOM.exe`，通过 WebView2 CDP 实际操作。

| 检查 | 结果 | 证据 |
|---|---|---|
| 干净目录拷贝后启动 | ✅ exe 自定位 `app/` + `node/node.exe`；log：`sidecar spawned pid=32556 port=58917`、`sidecar healthy in 450 ms`；WebView2 页面 title=LOOM、`window.__TAURI_INTERNALS__` 存在、url `http://127.0.0.1:58917/` | `desktop.log`（已复制入证据） |
| UI 添加项目/新建会话 | ✅ （旧版对话框，输入路径 + 名称）添加 `desktop-proj` 成功并自动展开；新建会话页默认 `Claude Code / 可改文件并运行命令 / Default (recommended)` | CDP DOM 实测 |
| 真实 Claude 小任务 | ✅ goal 创建 `desktop-note.txt` 内容 `DESKTOP_QA_OK` → 5 秒 `已完成`；文件实际内容 `DESKTOP_QA_OK`；UI 最终回复正常；diff 1 文件 +1 | 文件 + UI + `desktop-claude.patch` |
| 导出 patch | ✅ 顶栏导出捕获下载名 `loom-run_20261231041254_daf83f4a.patch`，按钮反馈「已复制」 | CDP hook 实测 |
| 退出无残留 | ✅ 对 LOOM 主窗口发 WM_CLOSE 后：LOOM.exe / 便携包 node sidecar（pid 32556）/ 相关子进程全部退出（进程列表为空），端口 58917 health 不可达，`%TEMP%/loom-desktop.pid` 已删除 | 进程/端口/pid 文件实测 |
| 数据持久化 | ✅ 退出后 `desktop-data/` 保留 `projects.json`、`sessions.json`（1 session/1 run succeeded）、`runs/run_.../workspace.patch`、`desktop.log` | 文件实测 |
| **便携包版本与 commit 一致性** | ❌ **陈旧**：`desktop/dist-portable/LOOM/app/src` 是旧构建（builtAt 2026-12-31T03:48Z / 本地 10:45，早于 main 合入 11:58）。`app/src/agents/` 只有 `claude-code.js / claude-sdk.js / index.js / win-spawn.js`（**无 codex.js**）；bundle 的 `index.html/app.js` **无 `pick-folder-btn` / 手动输入折叠 / 选择文件夹文案**（仍是旧「本地目录路径」文本框）；`LOOM.exe` 内含 `pick_directory` 命令但旧前端不调用。桌面版里看不到本轮 Codex 与文件夹选择。 | 文件对比 `desktop/dist-portable/LOOM/app/src/...` vs `D:/workspace/loom/src/...` |
| **可复现性** | ❌ `desktop/dist-portable/` 与 `desktop/dist/` 均不在 `b1cffe6` tree（gitignore）；`git archive b1cffe6` 导出的干净目录**不含便携包**，`desktop/scripts/build-desktop.mjs` 才可重建；交付物只存在于本机工作区，无法从 commit 复现/审计来源。 | `git ls-files desktop/dist-portable` 为空；`git archive` 对比 |

- 判定：**PARTIAL**。便携版运行/任务/导出/退出链路本身通过；但**不是 b1cffe6 的构建产物**，缺少本轮两条新线（Codex、文件夹选择），且未入库/未锁版本，属于交付物不一致（R5-01）。
- 证据：`qa-final-evidence/desktop.log`、`desktop-claude.patch`；`chat-scratch/.../qa-loom-final-data/desktop-copy`、`desktop-data`。

---

## 4. QA 修复复核（R4-02 / R4-03 / R4-04） —— PASS

用全新空数据目录（无 settings.json）启动 `bin/loom.js serve --port 39467`：

- **R4-02（旧 `baton.themeMode=light` 不被 dark 覆盖）**：清空 localStorage → 设 `baton.themeMode=light`、`baton.theme=light` → 加载页面：`data-theme=light`、`data-theme-mode=light`、`localStorage.loom.themeMode=light`、`loom.theme=light`、`loom.legacyThemeMigrated=1`；服务端自动落盘 `settings.json` `{theme:"light", defaultAgent:"claude-code", defaultModel:null}`；背景 `rgb(244,245,246)`；**PASS**（修复 R4-02）。
- **R4-03（子代理限制文案）**：在 39467 数据目录构造合法含 `parentToolUseId` 的会话并打开：展开「查看过程」→ 展开子代理行，`.subagent-body` 显示「子代理是一次性任务：不能直接向子代理发消息或单独恢复；可继续当前会话让主代理再派发。」；`document.body.innerText` 命中限制文案；**PASS**（修复 R4-03）。
- **R4-04（分隔符对比度）**：同一会话页用对比度审计脚本（遍历可见文字 + 有效背景，WCAG AA 4.5:1/3:1）：亮色 `theme=light, violations=0`；切 `dark` 后 `theme=dark, violations=0`（此前 14 处 `·`/`/` 1.79/2.5:1 已消失；CSS 已改 `--text-muted`）；**PASS**（修复 R4-04）。
- 附带：设置页/主题/新会话等 R4 功能未回归（npm test 179 项通过；39466 服务新会话 Codex 预选、39467 新页面均正常）。

---

## 5. 全量测试 —— PASS

- 在 `git archive b1cffe6` 干净导出副本执行 `npm test`：**tests 179 / pass 178 / fail 0 / skipped 1**（skip = `resolveClaudeEntry (posix): plain claude on PATH`，Windows 平台预期）；与 builder 报 179 项 178 过 1 skip 一致。
- 额外冒烟：`start-loom.mjs` 启动、`/api/health`、`/api/agents`（Claude Code 2.1.357 + Codex 0.179.0 均 available）、Web UI 添加项目/新建 Codex 会话/resume/导出均实测通过。

---

## 6. 问题清单（按严重度）

**R5-01【P1｜交付物陈旧/不可复现】`desktop/dist-portable/LOOM` 未随 `b1cffe6` 重建，桌面版不含 Codex 与文件夹选择；且产物不在 commit 内**
- 位置：`D:/workspace/loom/desktop/dist-portable/LOOM/`（被 `.gitignore`；`git ls-files` 为空；`git archive b1cffe6` 不含）。
- 现状：`app/src/agents/` 无 `codex.js`；bundle `src/web/public/{index.html,app.js}` 无 `pick-folder-btn` / `manual-path-details` / `选择文件夹`，仍是旧文本框对话框；builtAt 03:48Z 早于 Codex/文件夹选择合入（工作区文件 11:58）。
- 影响：老板用便携桌面版试用时，看不到本轮 Codex 与「选择文件夹…」，会误以为两条线没合入；也无法从 commit 重建同一交付物审计。
- 期望：从 `b1cffe6`（或最终 main）重新执行 `node scripts/build-desktop.mjs --clean` 重建 `desktop/dist-portable/LOOM`，核对新 UI 含 Codex/选择文件夹，记录新 build-manifest；同时明确交付物归档/校验方式（commit 或发布附件 + SHA-256/来源说明）。
- 证据：bundle 文件对比、build-manifest、desktop 实测（第 3 节）。

**R5-02【P3｜噪声】Codex 每次运行把本机 MCP 启动警告（amap-maps unavailable）显示为时间线 stderr raw**
- 位置：Codex 会话过程/运行日志首行 `stderr：... WARN codex_mcp_startup: MCP server unavailable server_name="amap-maps"`。
- 影响：观感略吵，不影响任务；非 LOOM 逻辑错误（本机 Codex 配置的 MCP 不可用）。可考虑像 Codex approval 警告模板一样过滤已知启动 WARN，或保留但在 UI 折叠为次要信息。
- 证据：第 2 节 run 日志与截图。

**验证限制（非缺陷）**
- 文件夹选择对话框的自动化通过 Win32 `WM_CLOSE`（取消）与 `WM_COMMAND IDOK`（确认当前文件夹）完成；键盘 Esc/鼠标点选目标子目录未由真人逐一点击验证（原生 Windows 对话框行为）。
- 便携版在干净目录拷贝后通过 `LOOM_DESKTOP_DATA_DIR` 指向临时数据目录（含 `.env`）测试，未直接写真实 `%USERPROFILE%\.loom`；`desktop.log` 显示 3 个 env key 加载（未打印值）。
- 真实 Claude Code 仅用便携版做小任务验证（5s 成功）；真实 Codex 做两轮（首轮+resume）验证；未重复跑大模型长任务矩阵。

---

## 7. 证据路径

- 报告：`docs/discovery/qa-final-acceptance.md`
- 证据目录：`docs/discovery/qa-final-evidence/`
  - `add-project-folder-picker.png`（Web 添加项目新对话框）
  - `codex-session-resumed.png`（Codex 两轮会话）
  - `codex-turn1.patch`、`desktop-claude.patch`
  - `desktop.log`（便携版启动/健康检查日志）
- 原始数据/脚本（scratch，本轮实测现场）：
  - `C:/Users/rose/AppData/Roaming/orca/chat-scratch/458e5d4c7f732ce914a08062dbb057d2/qa-loom-final/`（b1cffe6 导出 + npm test）
  - `.../qa-loom-final-data/`（start-loom 试用/数据、`codex-proj`、`desktop-copy`、`desktop-data`、`desktop-proj`）
  - `.../qa-loom-final-fix-data/`（R4-02/03/04 空白数据目录实测）
