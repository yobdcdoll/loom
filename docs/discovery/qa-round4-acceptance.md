# LOOM 第四轮独立验收（main `4f2e5f2`）

- 验收人：qa（独立验收，只读）
- 日期：2026-12-31
- 对象：仓库 `D:/workspace/loom`，main `4f2e5f2`（合并 `2e0afa7` / `f1970c0` / 改名轮 `73815d0`）
- 方式：`git archive 4f2e5f2` 导出到独立目录 `chat-scratch/.../qa-loom-r4`（复制 `node_modules`，不触碰 builder 工作区）；独立跑 `npm test`；用**自写的脚本化假 agent**（`qa-server.mjs` + `qa-agent-script.mjs`，输出真实 Claude stream-json 帧，走 `createWebServer` + `claude-code.js` 解析器）启动独立服务；用 `agent-browser 0.45.1`（Chrome headless）逐项实测 UI/API/持久化；旧数据与改名兼容全部在临时目录独立构造验证；除 `qa-server` 外另用真实 `bin/loom.js serve` 与 `start-loom.cmd/.ps1` 验证入口。
- 证据：截图在 `docs/discovery/qa-round4-evidence/`；原始脚本/日志在 `chat-scratch/.../qa-loom-r4/`。证据分级：跑测/接口/截图=实测；代码走读=走读；真实 Claude Code 本轮未重跑（只验证 detect 可用 v2.1.357）标 **未实测**。

---

## 0. 总评（先看）

**第四轮验收结论：PARTIAL（有条件通过）——5 项功能主体成立，2 项有明确缺口。**

| # | 验收项 | 判定 | 一句话 |
|---|---|---|---|
| 1 | 新会话页 composer 底部固定 | **PASS** | 9 组视口（含 125%/150% 等效）全部底部锚定、首屏可见、不遮挡、无横向溢出 |
| 2 | 添加项目 modal | **PARTIAL** | 路径/确认/取消/Esc/焦点循环/无效路径报错/成功后自动展开均成立；**缺 ui-craft 要求的「选择目录…」系统目录选择器**（只有文本输入） |
| 3 | subagent 嵌套显示 | **PARTIAL** | 解析保留 parentToolUseId；主时间线子代理行、点开嵌套过程、主 finalText 不被污染、历史回放一致均实测成立；**UI 无「不能向子代理发消息/恢复」的如实文案**（只在 docs），实时路径未用真实 SDK 帧独立复跑 |
| 4 | 主题跟随系统 | **PASS** | 跟随系统/深/浅三档、系统切换跟随、手动覆盖持久化、亮色 token 完整均实测通过；仅 `·`/`/` 分隔符对比度 1.79/2.5:1（P3 瑕疵） |
| 5 | 设置页 | **PASS** | 四块齐全；默认 agent+模型生效并预选到新会话；数据目录显示/打开（只对服务端 dataDir）/复制入口；关于版本/许可；非法值全 400 |
| 6 | 改名完整性（BATON→LOOM） | **PASS** | 用户可见界面/README/入口/报错无 BATON 残留；仅注释与兼容回退保留 BATON 字样 |
| 7 | 旧数据兼容 | **PARTIAL** | `.baton` 数据目录、`baton-trial` 迁移、`BATON_*` env、旧 manifest 头回退、`baton.selectedProject/Session/expanded` 均通过；**旧 `baton.themeMode/theme` 会迁移后被服务端默认 dark 覆盖（旧浅色偏好丢失）** |
| 8 | 回归 | **PASS** | `npm test` 136/135 pass/1 skip（POSIX-only 用例）；scripted 新会话、多轮续聊、停止、导出 patch（`loom-run_*.patch`）实测通过；入口可启动 |

**阻断项（建议修完再给老板复测）**：R4-01 缺目录选择器（要求项缺失）、R4-02 旧 baton 主题偏好丢失（兼容性数据丢失）、R4-03 子代理限制文案未在界面出现。其余为 P3 小瑕疵/验证缺口。

---

## 1. 入口与基础回归

- `node bin/loom.js serve --port 39777 --data-dir <temp>`：正常打印 LOOM web UI、health `{ok:true}`、`/api/agents` 检出真实 Claude Code `available:true version:2.1.357`。**实测 PASS**。
- `start-loom.cmd --prepare-only --trial-dir <temp>` 与 `start-loom.ps1` 路径：正常输出 LOOM 启动器、复制 3 个 fixtures 并建 git 基线（`TRIAL-TASKS.txt` 生成）。`powershell & start-loom.cmd --port 39778 --no-open`：服务启动、health `{ok:true}`。**实测 PASS**。
- `npm test`（4f2e5f2 干净导出）：**tests 136 / pass 135 / fail 0 / skipped 1**（skip 为 `resolveClaudeEntry (posix): plain claude on PATH`，Windows 下预期跳过）；与 builder 报 136/135/1 一致。
- 真实 Claude Code 本轮未重跑（只读验收，沿用已检定可用）；scripted 路径全部实测。

---

## 2. 逐项实测

### 2.1 新会话页 composer 底部固定 —— PASS

做法：打开项目 → 新建会话页，逐视口测 `#new-session-composer` / `#new-session-dock` / `#new-session-scroll` 的几何（`getBoundingClientRect` + computed style）。

| 视口（CSS px） | 口径 | composer y..bottom | dock bottom | visible | 横向溢出 | scroll 与 dock 重叠 |
|---|---|---|---|---|---|---|
| 1440×900 | 100% | 706..848 | 900 | ✅ | 无 | 无（scroll bottom 698 = dock top） |
| 1280×800 | 100% | 606..748 | 800 | ✅ | 无 | 无 |
| 1152×720 | 1440@125% | 526..668 | 720 | ✅ | 无 | 无 |
| 960×600 | 1440@150% | 406..548 | 600 | ✅ | 无 | 无 |
| 1024×640 | 1280@125% | 446..588 | 640 | ✅ | 无 | 无 |
| 853×533 | 150% | 343..485 | 533 | ✅ | 无 | 无 |
| 960×640 | 最小窗口 100% | 446..588 | 640 | ✅ | 无 | 无 |
| 768×512 | 最小@125% | 288..464 | 512 | ✅ | 无 | 无 |
| 640×427 | 最小@150% | 237..379 | 427 | ✅ | 无 | 无（composer 宽 616，dock 640） |

- 主按钮 `#primary-btn` 在所有视口位于 composer 内可见（78×32，y 334..366 @640×427）；无横向滚动（scrollWidth==innerWidth）；scroll 区域底部 = dock 顶部，内容不压在 composer 下；<=760 断点下工具行换行后 composer 高 176、仍底部可见。
- 截图：`qa-round4-evidence/new-session-{1440x900,1280x800,1024x640,960x640,853x533,640x427}-light.png`。
- 备注：dock 用 flex 底部定位（`position: static` 于底部 dock），效果等同固定；在 640×427 下 dock 占 198px/427（~46%）但满足可见/不遮挡/无溢出。

### 2.2 添加项目 modal —— PARTIAL

| 检查 | 结果 | 证据 |
|---|---|---|
| 入口打开原生 dialog | ✅ `#add-project-dialog open=true`，初始焦点 `#new-project-dir` | 浏览器实测 |
| 路径输入 + 可选名称 + 确认/取消 | ✅ 填入有效路径 `proj-a` + 名称 `Proj A` → 关闭、项目出现在左栏 | 浏览器实测 |
| 成功后自动展开/选中 | ✅ 出现 `aria-expanded="true"` 项目行 + active class，主区切 `view-project` | DOM 实测 |
| Esc 关闭 + 焦点回到触发按钮 | ✅ Esc 后 open=false，activeElement=`empty-add-project` | 浏览器实测 |
| 取消按钮 | ✅ cancel 后 open=false，焦点回 `add-project-toggle` | 浏览器实测 |
| 焦点循环（focus trap） | ✅ 连续 Tab 8 次：dir→name→cancel→submit→close→dir… 始终在 dialog 内 | 浏览器实测 |
| 无效路径报错 | ✅ 填 `C:\does\not\exist\qa-nope` → 行内红字「找不到这个目录，检查路径是否正确。」，dialog 保持打开 | 浏览器实测 |
| 重复路径报错 | ✅ 再次添加 proj-a → 「这个项目已经添加过了，左侧列表里应该能找到它。」；API `POST /api/projects` 返回 409 `PROJECT_EXISTS` | 浏览器 + curl |
| **目录选择（选择目录… 系统 picker）** | ❌ **缺失**：dialog 内只有 2 个 `input[type=text]`（路径、名称），无 `input[type=file]`、无「选择目录…」按钮、无 browse 控件（`hasBrowse=false`）；ui-craft §②b 明确要求「路径输入 + 右侧 Secondary sm『选择目录…』（调用系统目录选择，回填路径）」；副标题却写「选一个本地代码目录或粘贴路径」，用户只能手打/粘贴 | `index.html` 545-576；浏览器 DOM 实测 |

- 截图：`qa-round4-evidence/add-project-modal-dark.png`。
- 判定：**PARTIAL**。其余交互质量好；目录选择是明确规格/任务要求缺口（P2，影响非技术用户添加项目；不会损坏数据）。

### 2.3 subagent 嵌套显示 —— PARTIAL

独立构造了一份含 `parentToolUseId` 的会话 run（`run_qa_subagent_demo`，通过仓库 `EventLog` 写入合法 v1 事件，模拟真实归一化后的形态：主线程 message → kind=subagent 调用 → parented thinking/command/message → 主线程 Agent tool_result → 主 final → run.finished），并在独立服务中加载会话（走正常磁盘回放/SSE 渲染路径）。

| 检查 | 结果 | 证据 |
|---|---|---|
| 事件/回放保留 parentToolUseId | ✅ `replay.js` 单独统计 `subagentCount`/`subagentActivityCount`/`subagentCommands`，子代理命令不进入主 commands（源码走读 + 测试 `claude-sdk.test.js` 覆盖；本次合成事件 replay 同样归类） | 源码 + 浏览器 |
| 主时间线显示子代理调用行 | ✅ `.subagent-step` 数量 1；行内显示「子代理 · 检查测试结构 · Explore · 3 步 · 1 条命令 · 完成」 | 浏览器 DOM + 截图 `subagent-expanded-dark.png` |
| 点开嵌套展开内部过程 | ✅ 展开后 `.subagent-body` 高度 96px，含 thinking（「先看 tests 目录」）、命令（`ls tests` / 成功 / 输出 `tests/test_slugify.py`）、子代理 message、可折叠「子代理返回结果」；主线程不重复显示子代理内部命令 | 浏览器 DOM |
| 主 finalText 不被污染 | ✅ 最终回复只显示「主代理最终回答。」；子代理 message「找到 tests/test_slugify.py」不出现在最终回复；重复主 message 显示「与上方最终回复相同，已合并显示」 | 浏览器 DOM |
| 历史回放一致 | ✅ 上述为磁盘会话重开（历史回放）实测；`applyTurnEvent`/`addActivityStep` 为 live/history 共用路径（源码走读） | 浏览器 + 源码 |
| **限制文案如实（不能向子代理发消息/恢复）** | ❌ **UI 无此文案**：全页 `document.body.innerText.includes('不能向子代理') === false`；`app.js` 仅在 docs/boss-trial.md 有说明，界面无任何提示/说明入口；虽无「和子代理对话」输入框（正确），但用户看不到为何不能续聊子代理 | 浏览器实测 + `grep src/web/public` 无匹配 |
| 实时与回放一致（真实 live parent 帧） | ⚠️ 未独立实测：本轮 fake 走 direct parser，不产生 parentToolUseId；仅历史回放+共用渲染器代码验证。现有测试 `claude-sdk.test.js` 覆盖归一化 parent 保留；真实 Claude SDK live 未在本轮重跑 | 验证缺口 |

- 判定：**PARTIAL**（嵌套显示/主文本隔离成立；限制文案 UI 缺失；live 验证有缺口）。

### 2.4 主题跟随系统 —— PASS（附 P3 对比度瑕疵）

实测（独立服务，`settings.json` 与 localStorage 双向验证）：

- 打开设置，三档 segmented：跟随系统/深色/浅色，角色 radio、`aria-checked` 正确。
- 点「浅色」：`html[data-theme=light][data-theme-mode=light]`，body 背景 `rgb(244,245,246)`，`localStorage.loom.themeMode=light`，`PATCH /api/settings` 落盘 `settings.json` theme=light；刷新后保持浅色。
- 点「跟随系统」：`data-theme-mode=system`；Chrome `set media dark` → `data-theme=dark`（bg rgb(11,12,14)）；`set media light` → `data-theme=light`（实时跟随，无需刷新）。
- 系统为 light 时手动点「深色」：`data-theme=dark, data-theme-mode=dark`，localStorage+服务端落盘 dark；刷新后仍 dark（不被系统 light 覆盖）——**手动覆盖持久化成立**。
- 亮色 token 检查：`styles.css :root[data-theme="light"]` 完整定义 bg/sidebar/surface/border/text/accent/success/warn/danger/stopped/diff/shadow/focus token；页面无暗色残留（截图 `settings-light.png`、`new-session-1440x900-light.png`）。
- 对比度审计（自定义脚本遍历可见文字+有效背景）：主页/项目/新会话/会话/设置（浅/深）**正文、muted、accent、语义文字均无 <4.5:1 违规**；唯一违规为 14 处分隔符 `crumb-sep` `/`、`dot-sep` `·`、`turn-summary-sep` `·`，使用 `--text-disabled`：浅色 1.79:1、深色 2.5:1（**P3**，装饰性标点，可改 `--text-muted` 或 aria-hidden）。
- 默认 dark 与 `docs/ui-craft.md §2.2` / boss-trial.md 一致，不算缺陷。
- 判定：**PASS**（核心要求全过；分隔符对比度记 P3）。

### 2.5 设置页 —— PASS

- 入口：左栏底部 gear `#settings-btn` 打开原生 dialog（宽 560，四块完整）；会话页「⋯」菜单内也有设置入口（DOM 存在 `#session-settings-btn`）。
- 四块内容：
  1. 外观·主题：三档 segmented（见 2.4）。
  2. 默认·默认 agent+模型：下拉显示「Claude Code (qa fake)」+ 模型列表（默认/QA Model A/QA Model B）；选 QA Model A → PATCH 落盘 `settings.json.defaultModel="qa-model-a"`；新建会话页自动预选「QA Model A」，摘要行「Claude Code ... · QA Model A」。
  3. 数据·数据目录：显示服务端真实 dataDir（mono，title 全路径）；点「打开文件夹」调用 `POST /api/settings/open-data-dir`，stub 记录路径 = 服务端 dataDir；带恶意 body `{dir:'C:\\Windows'}` 请求仍只打开服务端 dataDir；点「复制」按钮切换为 `is-copied`（headless 无法读系统剪贴板，内容确认受浏览器权限限制，记验证限制）。
  4. 关于：`LOOM v0.0.0`（与 package.json 一致）；许可链接指向 `/OFL.txt`（GET 200），文案「Geist / Geist Mono（SIL OFL 1.1）」。
- 无保存按钮（即时保存）。
- API 校验（curl 实测）：`{"theme":"blue"}`→400 `INVALID_THEME`；`{"defaultAgent":"nope"}`→400 `INVALID_AGENT`；`{"defaultModel":""}`→400 `INVALID_MODEL`；`{}`→400 `INVALID_SETTINGS`；非法 JSON→400。未知路径/方法未逐一测（测试覆盖）。
- 判定：**PASS**（复制按钮实际剪贴板内容受 headless 权限限制未逐字验证）。

### 2.6 改名完整性 —— PASS

- 全仓 `grep -RIn "BATON|baton" src bin scripts README.md package.json start-loom.*`：仅剩兼容字符串/注释/兼容旧键（`BATON_CLAUDE_*` fallback、`LEGACY_DATA_DIR='.baton'`、`baton.*` storage 兼容、旧 manifest 头、`~/.baton/.env`、`~/baton-trial` 迁移），全部有注释说明；**用户可见界面/README/启动器/报错无 BATON 残留**。
- 实测：页面 `<title>` = LOOM、品牌 logo LOOM、页面可见文本无 BATON；`start-loom.cmd` 输出全为 LOOM；`bin/loom.js --help` 全为 loom；README 仅 LOOM。
- 判定：**PASS**。

### 2.7 旧数据兼容 —— PARTIAL

| 兼容项 | 结果 | 实测证据 |
|---|---|---|
| 旧 `.baton` 数据目录 | ✅ PASS | 临时 cwd 仅含 `.baton/projects.json`（LegacyProj）→ `loom projects list`（无 --data-dir）列出 LegacyProj；`loom serve` 默认 data dir 显示 `...\.baton`，`/api/projects` 返回 LegacyProj；再创建 `.loom` 后优先 `.loom`（空列表） |
| 旧 `baton-trial` | ✅ PASS | 临时 USERPROFILE 下仅存在 `baton-trial/existing-user-file.txt`：`start-loom --prepare-only` 将 `baton-trial` 改名为 `loom-trial`，sentinel 文件保留，另补齐 3 个 fixture 副本 |
| 旧 `BATON_*` env | ✅ PASS | `selectAdapter`：`BATON_CLAUDE_IMPL=direct` / `BATON_CLAUDE_BIN=...` 回退 direct；`LOOM_CLAUDE_IMPL=sdk` 优先于 `BATON_*`；legacy `~/.baton/.env` 被 start-loom 读取（只显示键名 `ANTHROPIC_BASE_URL`，不打印值） |
| 旧 manifest 头回退 | ✅ PASS | 合成一个 patch 文件以 `# BATON workspace patch manifest ...` 开头的 non-git run：会话「本轮改动」显示 1 文件 `a.txt` + 「哈希清单」，未丢数据 |
| 旧 `baton.*` storage key | ⚠️ **PARTIAL / 有 bug** | 迁移函数复制 `baton.expandedProjects`/`baton.selectedProject`/`baton.selectedSession`/`baton.expandedTurns:*` 成功（浏览器实测：清空 loom.* 后设 baton.selectedSession → 刷新自动打开对应会话；展开状态保留）。**但 `baton.themeMode=light` / `baton.theme` 迁移后立刻被 `loadSettings()` 返回的服务端默认 `{theme:'dark'}` 覆盖**：实测删除 `settings.json`、清空 loom key、设 `baton.themeMode=light` 后刷新 → `data-theme=dark`、`localStorage.loom.themeMode=dark`、`loom.theme=dark`（旧浅色偏好丢失，且首帧被内联脚本涂成 light 后闪回 dark）。原因：`applyTheme(data.theme)` 在 settings 返回默认值后无条件写缓存，未区分「用户曾显式设置」与「默认值」。 |

- 判定：**PARTIAL**。数据目录/试用目录/env/manifest/项目与会话选择均不丢；主题偏好（localStorage）在无 settings.json 的旧用户上丢失（P2 兼容 bug）。

### 2.8 回归（新建会话 / 多轮续聊 / 导出 patch / 停止）—— PASS

- 脚本化新会话：新建会话页提交目标 → 会话页第 1 轮「已完成 · 改动 1 个文件 · 命令 1 条」；会话/项目/run 日志正常落盘。
- 多轮续聊：在同一会话 composer 发第二轮 → `sessions.json.turnCount=2`、runs 2 条；第二 run `run.queued` 带 `parentRunId` + `resumeOf`（续聊上下文参数）；UI 显示第 1/2 轮、摘要 3 轮后正确累计。
- 停止：运行中点击 `#session-stop-btn` → 状态变「已停止」，保留已完成步骤，`sessions.json.lastStatus='cancelled'`，无残留 active。
- 导出 patch：点击会话顶栏 `#session-export-btn` → 捕获下载名 `loom-run_20261231025846_86a9a762.patch`（命中 `loom-*.patch`），action 记录 export_patch；blob URL 生成。（headless 下载被 Chrome 取消，文件名与触发已实测。）
- 运行中追加消息/排队区、导出 patch 文件内容等 S7 既有能力未逐条重测（仅回归本清单项）。
- `npm test` 136/135/1 skip 通过（见 §1）。
- 判定：**PASS**（真实 Claude Code 未重跑；scripted 全链路通过）。

---

## 3. 问题清单（交 builder，按严重度）

**R4-01【P2｜要求项缺失】添加项目 modal 无「选择目录…」目录选择器**
- 位置：`src/web/public/index.html` `#add-project-dialog`；`app.js` addProject 相关。
- 现状：只有「本地目录路径」文本框 + 名称；无系统目录选择按钮；副标题写「选一个本地代码目录或粘贴路径」但无法「选」，只能手打/粘贴。`docs/ui-craft.md §②b` 明确要求路径输入 + 右侧 Secondary sm「选择目录…」（调用系统目录选择并回填）。
- 期望：路径输入旁加「选择目录…」按钮（或等价原生目录选择），回填到 `#new-project-dir`；保留粘贴路径可用。验收复核需覆盖：选中目录→确认→自动展开。
- 证据：DOM `hasBrowse:false`；`qa-round4-evidence/add-project-modal-dark.png`。

**R4-02【P2｜兼容数据丢失】旧 `baton.themeMode/theme` 迁移后被服务端默认 dark 覆盖**
- 复现：在无 `settings.json` 的数据目录，`localStorage` 设 `baton.themeMode=light`（清空 loom.*），加载页面。
- 期望：旧浅色偏好保留（`loom.themeMode=light`、`data-theme=light`），与旧 BATON 行为一致。
- 实际：首帧脚本读 baton 设 light，随后 `loadSettings()` 取到服务端默认 theme=dark 并 `applyTheme('dark')`，写入 `loom.themeMode=dark`；旧偏好丢失且出现浅→深闪烁。`migrateLegacyBatonStorage` 的复制本身生效（其余 baton 键已实测保留），但被默认设置覆盖。
- 建议：`loadSettings` 仅在服务端 settings 明确存在用户设置/非默认，或优先沿用已迁移的本地缓存；/ 在 `settings.json` 不存在时让迁移后的本地 themeMode 生效（并把默认值写回服务端或保持无 settings 不清缓存）。
- 证据：浏览器实测（见 §2.7 表）；`app.js` `migrateLegacyBatonStorage` vs `loadSettings/applyTheme`。

**R4-03【P2/P3｜文案缺失】subagent 限制（不能向子代理发消息/恢复）在 UI 不可见**
- 位置：会话页子代理折叠行/查看过程区域。
- 现状：`.subagent-step` 只显示「子代理 · 描述 · 类型 · N步 · M命令 · 状态」；页面无任何「子代理是一次性、不能直接发消息或单独恢复；请在主会话续聊」的提示；只有 `docs/architecture/boss-trial.md` / `docs/experience.md` 写了限制。全页文本匹配「不能向子代理」为 false。
- 期望：在子代理行 tooltip、子代理展开区底部、或会话 composer 旁给出如实的一句说明（不增加对话输入框）。
- 证据：浏览器 DOM + `grep src/web/public` 无匹配。

**R4-04【P3｜对比度】分隔符 `/`、`·` 使用 `--text-disabled`，浅色 1.79:1 / 深色 2.5:1**
- 位置：会话面包屑 `crumb-sep`、`dot-sep`、回合摘要 `turn-summary-sep`（14 处）。
- 现状：文字颜色继承 `--text-disabled`（亮 #B5BAC3 / 暗 #4E525A），低于 4.5:1；主内容文字全部达标。
- 期望：分隔符用 `--text-muted`（亮 #5C6370 / 暗 #858992）或标记 aria-hidden（但仍建议提高对比）。
- 证据：`contrast.js` 审计结果（见 §2.4）；截图 `session-dark.png`。

**R4-05【P3｜验证缺口】subagent 实时渲染未在真实 parent 流式帧下独立复跑**
- 本轮独立验证覆盖：历史回放嵌套渲染 + 主 final 隔离 + 共用渲染器代码走读；`claude-sdk.test.js` 覆盖归一化保留 parent。未用真实 Claude Code 跑一次带 subagent 的 live session；建议回归/上线前补一条真实 SDK subagent 用例或录屏。

**已确认无问题（避免误报）**
- 新会话 composer 底部固定：9 组视口全过，无遮挡/无横向溢出。
- modal 焦点循环、Esc、取消、无效/重复路径报错、成功后自动展开：均过。
- 子代理嵌套：`.subagent-step`、展开内部 thinking/command/message/result、子代理命令不污染主线程命令计数、主 finalText 不被污染：均过。
- 主题三档：跟随系统实时切换、手动覆盖持久化、浅色 token 完整、非法 PATCH 400：均过。
- 设置页默认模型预选到新会话、open-data-dir 忽略请求体、关于版本/许可：均过。
- 旧 `.baton`/`baton-trial`/`BATON_* env`/旧 manifest 头：均过。
- 入口 start-loom.cmd / bin/loom.js serve：均能启动；名称无可见 BATON 残留。

---

## 4. 复跑/证据位置

- 导出与实测环境：`C:/Users/rose/AppData/Roaming/orca/chat-scratch/458e5d4c7f732ce914a08062dbb057d2/qa-loom-r4/`
  - `qa-server.mjs` / `qa-agent-script.mjs`（独立假 agent 服务，走 createWebServer+claude-code 解析器）
  - `qa-data/`（含真实 scripted 会话 3 轮、合成 subagent run `run_qa_subagent_demo`、合成 legacy manifest run `run_qa_manifest_demo`）
  - `qa-projects/proj-a`、`qa-trial*`、`qa-legacy-datadir/`、`qa-fakehome/`
  - `/tmp/loom_entry.log`、`/tmp/loom-start.log`、`/tmp/loom-legacy-serve.log`
- 截图：`docs/discovery/qa-round4-evidence/`
  - `new-session-{1440x900,1280x800,1024x640,960x640,853x533,640x427}-light.png`
  - `add-project-modal-dark.png`、`settings-light.png`、`settings-dark.png`
  - `session-dark.png`、`subagent-expanded-dark.png`
- 备注：`docs/discovery/qa-round4-evidence/` 为交付证据；未改任何产品代码；仓库 `docs/README.md` 对 discovery 归档规则与本文件路径如有冲突，由 lead/curator 裁定。
