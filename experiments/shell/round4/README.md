# LOOM 第四轮（底部 composer / 添加项目对话框 / 子代理嵌套显示 / 主题三档 / 设置页）— 证据

日期：2026-12-31。分支 `yobdcdoll/baton-spike-d1d3` 已 rebase 到改名后的 `main`（`73815d0` rename BATON→LOOM、`a8a07b9` 归档）；本目录 `before/` 保留 rebase 前（第三轮）旧态截图，`after/` 为 LOOM 命名下的第四轮正式截图。

## 1. 怎么复现（本地数据，不刷真实 Claude 调用）

- 本地数据由 `work/make-data.mjs` 生成（`work/` 已 gitignore）：1 个项目 `py-slugify` + 1 个 2 轮会话，第 1 轮含 2 个子代理调用（`Explore`：Glob/Read/Bash/消息 + 返回结果；`Plan`：Read/Read/消息 + 返回结果）与 1 个文件改动，第 2 轮为续聊；`work/data/settings.json` 默认缺省（= 深色）。
- 服务：`node bin/loom.js serve --host 127.0.0.1 --port 3764 --data-dir experiments/shell/round4/work/data`（LOOM 入口 `bin/loom.js`）。`/api/agents` 走真实 Claude Code adapter（仅探测版本与模型列表，未发起对话）。
- 浏览器：`agent-browser 0.45.1`（headless Chromium，session `r4`）；每个视口用 `set viewport` 切换；主题切「跟随系统」时用 `set media dark|light` 模拟 `prefers-color-scheme`。
- 量尺脚本：`work/measure-new.js`、`work/measure-panel.js`（经 `agent-browser eval --stdin` 执行）；对比度：`work/contrast.mjs` 从 `styles.css` 的深/亮 token 计算 WCAG 相对亮度比，写入 `contrast.json`。

## 2. before / after 截图

| 文件 | 内容 |
| --- | --- |
| `before/01-new-session-{1280,960}.png` | 第三轮：新建会话页 composer 垂直居中悬空（旧态，保留） |
| `before/02-add-project-inline-1280.png` | 第三轮：左栏内联「添加项目」表单 |
| `before/03-subagent-flat-1280.png` | 第三轮：子代理过程平铺在主时间线，无嵌套归组 |
| `before/04-session-folded-1280.png` | 第三轮：会话默认折叠 |
| `before/05-theme-dark-only-1280.png` | 第三轮：仅深色主题 |
| `after/01-new-session-1280.png` | 第四轮 1280×800：新建会话页 composer 锚定主区底部（同会话页 composer 控件），上方为标题/目录/示例 chips |
| `after/01-new-session-1440x900.png` / `960x640` | 1440×900、960×640 首屏全部可见，无横向滚动 |
| `after/01-new-session-1024x640.png` / `853x533.png` | 125%（1280×800→1024×640）与 150%（→853×533）等效视口：composer/开始/摘要仍在首屏 |
| `after/02-add-project-dialog-1280.png` | 添加项目原生 `<dialog>`（480 宽，遮罩，路径输入自动聚焦） |
| `after/02b-add-project-error-1280.png` | 无效路径提示「找不到这个目录，检查路径是否正确。」 |
| `after/03-session-subagent-expanded-1280.png` | 会话页第 1 轮展开：主时间线里 2 个子代理折叠行（描述 + Explore/Plan + 步数/命令数 + 完成 chip），第 1 个点开展开嵌套过程与消息 |
| `after/03b-subagent-nested-details-1280.png` | 子代理嵌套过程分组展开 + 「子代理返回结果」展开 |
| `after/04-session-folded-1280.png` | 第四轮会话默认折叠（结果行 `查看过程 (11 步 · 2 条命令)`，子代理内部活动不计入主线程步数/命令） |
| `after/05-session-light-1280.png` | 浅色主题会话页（完整亮色 token） |
| `after/05b-new-session-light-1280.png` | 浅色主题新建会话页（composer 锚底） |
| `after/06-settings-dialog-dark-1280.png` | 设置页（深色，默认）：外观·主题 / 默认·agent 与模型 / 数据·数据目录（复制+打开文件夹）/ 关于（LOOM v0.0.0 + OFL 许可链接） |
| `after/07-settings-dialog-light-1280.png` | 设置页（浅色） |
| `after/08-settings-system-light-1280.png` | 主题选「跟随系统」且系统为浅色时即时切到浅色 |
| `after/09-session-menu-settings-1280.png` | 会话页「⋯」详情菜单里的「设置」入口 |

## 3. 实测结果

- **新建会话页（`layout-metrics.json` → `newSession`）**：1440×900 / 1280×800 / 960×640 / 1024×640（125%）/ 853×533（150%）五视口：`composerVisible=true`、`summaryVisible=true`、`samplesVisible=true`、`startVisible=true`、`horizontalOverflow=false`、`dockDoesNotOverlapScroll=0`（dock 与滚动区上下紧贴不重叠）；composer 水平居中（`composerCentered=0`），1440/1280 宽 760，960 宽 656（受主区 688 − 左右 16 内边距约束）；853×533 下权限 chip 换行，composer 仍完整在首屏内。
- **配置浮层（`configPanel`）**：340 宽、265 高，五视口全部向上弹出（`aboveComposer=true`）且在视口内（`withinViewport=true`；853×533 下 y=38 不越界）。
- **对话框（`dialogs`）**：添加项目对话框 480 宽（桌面 480×294；实测 y 居中），设置对话框 560 宽（桌面 560×539，960×640 下 y=51 仍在视口；853×533 下 body 内部滚动 `bodyScrolls=true`）；两者五视口 `within=true`。添加项目打开后焦点在 `new-project-dir`；Esc 关闭后焦点回到触发按钮（实测 `add-project-toggle`）；Tab 在对话框内循环（`trapDialogFocus`，实测 7 次 Tab 全部落在 dialog 内）。
- **子代理嵌套**：实时与历史回放一致——实测实时/刷新重放后均为 2 个 `.subagent-step`、嵌套过程 9 项，折叠摘要文本完全一致（`子代理 搜索 slugify 相关文件与测试范围 Explore · 4 步 · 1 条命令 完成` / `子代理 核对 slugify 边界条件 Plan · 3 步 完成`）；子代理内部 1 条命令计入子代理行、不计入主线程结果行（主线程 `命令 2 条`）。`test/claude-sdk.test.js` 覆盖 normalizer 的 `parentToolUseId`/`toolUseId` 与主线程 finalText 只取主线程；`test/claude-sdk-runner.test.js` 覆盖 runner 写入 `meta.subagentCount/subagentActivityCount`；`test/events-replay.test.js` 覆盖回放侧 `subagentCount/subagentActivityCount/subagentCommands` 不污染主线程计数。
- **主题三档**：默认 `theme=dark`（`settings.json` 缺省与 `DEFAULT_SETTINGS` 均为 `dark`，`npm test` 断言）；设置里点「浅色」后 `html[data-theme="light"]`、`data-theme-mode="light"`、`localStorage['loom.themeMode']="light"`、body 背景 `rgb(244,245,246)`；点「跟随系统」后 `set media dark` → `theme=dark`，`set media light` → `theme=light`；首帧前内联脚本按 `loom.themeMode`（兼容读取旧 `baton.themeMode`）定主题避免白闪；切换即时 `PATCH /api/settings` 持久化。
- **设置页/API**：`GET /api/settings` 返回 `{theme:'dark', defaultAgent:'claude-code', defaultModel:null, dataDir, version:'0.0.0', defaults}`；UI 选择默认模型 `opus` → `PATCH` 持久化，随后进入新建会话页模型选择器预选该模型（`opencode-go/deepseek-v4.1-flash[1m]`）；重置回默认（`defaultModel:null`）成功；`POST /api/settings/open-data-dir` 只打开服务端 dataDir；未知设置路径/方法 404 且不写文件；校验失败 400 + `INVALID_*`；损坏文件 500 `SETTINGS_STORE_CORRUPT` 且不覆盖（`test/settings.test.js` 7 项）。
- **对比度（`contrast.json`，深/亮各 31 组）**：全部 `allTextPairsPass=true`。亮色关键值：`--text` 对 app/sidebar/surface/raised 16.14–17.61；`--text-2` 6.67–7.56；`--text-muted` 5.34–6.05；`--accent-text` 5.55–6.29；主按钮 16.5；语义文字 5.29–5.73；占位 ≥ 3。深色维持第二轮口径（muted 4.65–5.58，`--diff-gutter-text` 提到 `#858992` 后 ≥ 4.5）。
- **测试**：分支 `node --test "test/*.test.js"` = 136 项 / 135 通过 / 1 旧 POSIX skip（main 原 126 项 / 125 过 / 1 skip；新增 `test/settings.test.js` 7 项 + claude-sdk/runner/ui-static 第四轮契约）。合入 main 后复跑同数。
- **重命名口径**：rebase 中 `app.js`（theme 缓存、过期文案）、`index.html`（title/icon/theme key/settings about/对话框占位路径）、`settings.js` 注释与测试临时目录前缀、`ui-static.test.js` 断言均改为 `loom` / `LOOM`；`baton.*` 仅保留在一次性迁移（`migrateLegacyBatonStorage`、首帧脚本回退读取）与旧 manifest 正则中；`BATON_CLAUDE_*` / `.baton` / `baton-trial` 兼容回退未动。

## 4. 遗留 / 说明

- 可选的真实 SDK 子代理小任务留档（≤1 次真实调用）**未做**：本轮按「不刷真实 Claude 调用」用本地合成事件 + normalizer 单测覆盖；真实 SDK 行为依据 `docs/experience.md` 2026-12-31 实测结论（`parent_tool_use_id` 已随 Claude Code 2.1.357 进入输出流）。
- 子代理按协议只读展示：**不能向子代理发消息**，也不能恢复某个子代理；要追加要求需在主会话续聊，让主代理再派一次新的子代理。
- 设置页不含 agent 配置 / 快捷键 / 通知 / 账号 / 语言 / 检查更新（按 `docs/ui-craft.md` §4⑧ 延后）；「打开文件夹」在真实 Windows 上会调用 `explorer.exe`（曾有实测，本轮自动化测试用注入的 opener，避免截图时弹出资源管理器）。
- 截图里的模型列表来自本机 provider 实际 `supportedModels()`（41 项，含 routing group 与别名），未写死型号。
- `experiments/shell/round4/work/` 为本地运行数据（已 gitignore），不在仓库证据里。

## 5. 后续 QA 小修（并入 folder-picker 分支，2026-12-31）

- **R4-02 旧 `baton.themeMode=light` 迁移**：`app.js` 的 `migrateLegacyBatonStorage()` 返回一次性迁移值，`loadSettings()` → `migrateLegacyThemeToServer()` 在首次加载时 `PATCH /api/settings { theme: legacyMode }` 并写入 `localStorage['loom.legacyThemeMigrated']='1'`；此后旧 key 不再覆盖手动设置。实测：干净数据目录 + 仅 `baton.themeMode=light` → 首屏 `data-theme=light`、`settings.json` 落盘 `theme: light`；随后手动点「深色」并刷新 → 保持深色（`loom.legacyThemeMigrated=1`，server `theme: dark`）。静态断言见 `test/ui-static.test.js`。
- **R4-03 子代理限制文案**：展开子代理行（`.subagent-body` 顶部）新增一行 `.subagent-note`：`子代理是一次性任务：不能直接向子代理发消息或单独恢复；可继续当前会话让主代理再派发。`（CSS `--text-muted` 12px）。静态断言见 `test/ui-static.test.js`。
- **R4-04 分隔符对比度**：`.crumb-sep`、`.dot-sep`、`.turn-summary-sep`、`.final-time::before` 的 `·`/`/` 从 `--text-disabled` 改为 `--text-muted`（深 `#858992` / 浅 `#5C6370`）。比值记录在 `contrast.json` 的 `separators`：深色 4.65–5.58:1，浅色 5.54–6.05:1（均 ≥ 4.5:1；此前浅 1.79 / 深 2.5）。静态断言见 `test/ui-static.test.js`。
- **R4-01 添加项目目录选择器**：见 `experiments/shell/folder-picker/README.md`（本文档 `after/02-add-project-dialog-1280.png` 为第四轮旧态，新弹窗截图以 `folder-picker/` 为准）。
