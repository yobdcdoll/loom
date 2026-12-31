# 添加项目：系统文件夹选择窗口 — 实测记录与截图

日期：2026-12-31。分支 `yobdcdoll/loom-folder-picker`（基于 `main` @ `4f2e5f2`）。本目录是 R4-01（添加项目缺目录选择器）的修复证据，同时包含并入本分支的 QA 小修（R4-02 / R4-03 / R4-04）实测。

## 1. 做了什么

- **Web 本机接口**：`POST /api/fs/pick-directory`（`src/web/server.js` + `src/web/pick-directory.js`），可选 body `{ initialDir? }`，只作初始目录提示；服务端校验其为已存在目录后经子进程环境变量 `LOOM_PICK_INITIAL_DIR` 传入，绝不拼进命令行/shell。
  - 成功 `200 { path: "C:\\...\\dir" }`；取消/关窗 `200 { path: null }`。
  - 已有窗口在开 `409 { code: "PICKER_BUSY", message: "文件夹选择窗口已打开，请先完成或取消它" }`（错误响应同时带 `error` 同文）。
  - 超时 `504 PICKER_TIMEOUT`（默认 300s，`LOOM_PICK_DIR_TIMEOUT_MS` 可配；`taskkill /PID <pid> /T /F` 杀进程树）；非 Windows `501 PICKER_UNSUPPORTED`；脚本/进程失败 `500 PICKER_FAILED`。
  - 非 POST `405`；非法 JSON / 非对象 body / `initialDir` 非字符串 `400`，且不弹窗。
- **PowerShell 5.1 方案**：固定脚本以 `powershell.exe -NoProfile -NonInteractive -STA -ExecutionPolicy Bypass -EncodedCommand <base64 utf16le>` 启动（`shell:false`、`windowsHide:true`）。优先 `Add-Type` 内嵌 C# P/Invoke 调 COM `IFileOpenDialog`（`FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_NOCHANGEDIR`、`SHCreateItemFromParsingName` + `SetFolder`、`Show(hwnd=0)`、`GetResult` → `GetDisplayName(SIGDN_FILESYSPATH)`）；任何失败回退 `System.Windows.Forms.FolderBrowserDialog`（`-STA`，`SelectedPath`）。stdout 仅一行 JSON，诊断走 stderr。
  - 实测 `-NonInteractive` **不影响**弹窗（对话框正常出现并返回路径）。
  - 单飞锁在进程内共享；`shutdown()` 会取消在开的窗口；每次请求结束后无残留 `powershell.exe` 进程。
  - 测试注入：`LOOM_PICK_DIR_SCRIPT`（Node 脚本）或 `LOOM_PICK_DIR_CMD`（可执行文件），单测不弹真窗。
- **前端（添加项目弹窗）**：主按钮「选择文件夹…」（`#pick-folder-btn`，40px 高，打开弹窗自动聚焦）；选中路径回填到只读 `#new-project-dir`（等宽字体 + title 完整路径 + 复制按钮）；「手动输入路径」折叠在 `<details id="manual-path-details">` 里（默认收起，展开是可编辑输入框）；取消保持弹窗原样不报错；忙/超时/不支持/失败在弹窗内联人话提示。`pickProjectFolder()` 先检测 `window.__TAURI_INTERNALS__` 并 `invoke('pick_directory', { initialDir })`（桌面端契约：参数 `initialDir: string|null`，返回 `string|null`），否则 `POST /api/fs/pick-directory`；旧桌面壳没有该命令时自动落回 Web 接口。
- **文档**：`docs/architecture/boss-trial.md` §3、§13.2 ②/③/④、新增 §13.3。

## 2. 真实弹窗实测（Windows 11 + PowerShell 5.1 + `node bin/loom.js serve`）

服务：`node bin/loom.js serve --port 38271 --data-dir %TEMP%\loom-fp-data`，浏览器 `agent-browser`（headless Chromium），原生窗口用 Win32 `PrintWindow` 截取、用 `WM_SETTEXT` + `BM_CLICK` 驱动。

| 步骤 | 操作 | 结果 |
| --- | --- | --- |
| 1. 打开弹窗 | 点左栏「添加项目」 | 原生 `<dialog>` 打开；主按钮「选择文件夹…」获得焦点；路径框为空显示「尚未选择文件夹」，手动输入折叠收起（`02-modal-dark.png`） |
| 2. 弹出系统窗口 | 点「选择文件夹…」 | 服务端 spawn `powershell.exe`（`Get-Process` 显示 PID 主窗口标题 **选择项目文件夹**，`IsWindowVisible=True`）；现代 `IFileOpenDialog` 成功（非 FolderBrowserDialog 兜底）；截图 `01-dialog-native.png` / `01-dialog-direct.png`（带 `initialDir` 时自动定位到目标目录） |
| 3. 选中回填 | 在对话框底部「文件夹:」输入 `...\loom-fp-target\demo-project` 并点「选择文件夹」 | `POST /api/fs/pick-directory` 返回 `200 {"path":"C:\\Users\\rose\\AppData\\Local\\Temp\\loom-fp-target\\demo-project"}`；弹窗只读路径框回填该路径、复制按钮启用、无错误（`03-filled-dark.png`） |
| 4. 添加成功 | 点「添加项目」 | `POST /api/projects` 201；左栏出现 `demo-project` 且 **自动展开、选中**（`折叠 demo-project 的会话列表 [expanded=true]`），右侧进入项目概览「这个项目还没有会话」（`04-added-dark.png`） |
| 5. 取消 | 再次打开弹窗 → 点「选择文件夹…」→ `WM_CLOSE` 关窗 | 返回 `200 {"path":null}`；弹窗保持打开、路径为空、错误位隐藏、按钮恢复「选择文件夹…」（`05-cancel-dark.png`） |
| 6. 手打无效路径 | 展开「手动输入路径」→ 填 `C:\definitely-not-here-xyz-123` → 点「添加项目」 | 内联错误「找不到这个目录，检查路径是否正确。」（`06-manual-error-dark.png`） |
| 7. 清理 | 每次请求后 `Get-Process powershell` | 无残留选择窗口/进程；关停服务时在开的窗口会被杀进程树 |
| 8. 浅色弹窗 | 设置切浅色 → 打开弹窗并展开手动输入 | 深浅两套 token 正常（`07-modal-light.png`） |

另用接口直接验证了 `initialDir` 提示（对话框起始目录即 `loom-fp-target`，筛选出 `demo-project`）与取消返回 `{path:null}`；`409 PICKER_BUSY`、超时 `504`、进程树清理、畸形输出、405/400 由 `test/pick-directory.test.js` 覆盖。

### 桌面（Tauri）分支浏览器实测

在当前页面注入 `window.__TAURI_INTERNALS__ = { invoke }` 桩后点「选择文件夹…」：

- 返回字符串 `C:\...\demo-project` → 路径框回填，调用记录为 `invoke('pick_directory', { initialDir: <当前输入> })`，未发 Web 请求。
- 返回 `null`（取消）→ 弹窗保持原样、路径不变、无错误。
- 删除桩后点击 → 自动走 `POST /api/fs/pick-directory` 真实弹窗；旧桌面壳没有 `pick_directory` 命令抛错时也会落回 Web 接口。

## 3. QA 第 4 轮小修实测

- **R4-02 旧 `baton.themeMode=light` 迁移**：干净数据目录（无 `settings.json`），`localStorage` 仅 `baton.themeMode=light` → 加载后 `data-theme=light`、`data-mode=light`、`loom.legacyThemeMigrated=1`、服务端 `settings.json` 写入 `theme: "light"`。随后在设置里点「深色」并刷新：`data-theme=dark`、`settings.json` 仍 `theme: "dark"`（旧 key 不再覆盖手动设置）。静态断言见 `test/ui-static.test.js`。
- **R4-03 子代理限制文案**：子代理行展开区顶部新增 `.subagent-note`「子代理是一次性任务：不能直接向子代理发消息或单独恢复；可继续当前会话让主代理再派发。」；静态断言见 `test/ui-static.test.js`。
- **R4-04 分隔符对比度**：`.crumb-sep` / `.dot-sep` / `.turn-summary-sep` / `.final-time::before` 改用 `--text-muted`；`experiments/shell/round4/contrast.json` 新增 `separators`（深 4.65–5.58:1，浅 5.54–6.05:1，均 ≥ 4.5:1）。

## 4. 测试

- 全量 `node --test "test/*.test.js"`：**148 项 / 147 通过 / 1 旧 skip**（`resolveClaudeEntry (posix)`，Windows 预期跳过；main 基线 136 / 135 / 1）。
- 新增 `test/pick-directory.test.js` 11 项：脚本/参数/编码固定与 `initialDir` 校验；成功（含 env 传递、无 body、无效 initialDir 忽略、文件路径忽略）；取消；非零退出/畸形输出/缺命令 500 `PICKER_FAILED`；并发 409 `PICKER_BUSY` 且只 spawn 一次；超时 504 并验证父子进程树都死亡；路由 405/400 且不 spawn；非 Windows 501；shutdown 取消。
- 扩展 `test/ui-static.test.js`：主按钮「选择文件夹…」、只读路径框+复制、手动输入 `<details>` 默认折叠、Web/Tauri 分支与内联文案、缓冲区样式（≥32px）、R4-02/03/04 断言。

## 5. 截图清单

| 文件 | 内容 |
| --- | --- |
| `01-dialog-native.png` | 真实系统文件夹选择窗口（`IFileOpenDialog`，标题「选择项目文件夹」，按钮「选择文件夹」） |
| `01-dialog-direct.png` | 带 `initialDir` 的真实系统窗口（起始目录 `loom-fp-target`，列出 `demo-project`） |
| `02-modal-dark.png` | 深色：添加项目弹窗初始态（主按钮「选择文件夹…」聚焦，路径「尚未选择文件夹」，手动输入折叠） |
| `03-filled-dark.png` | 深色：系统窗口选完回填后的路径显示 + 复制按钮 |
| `04-added-dark.png` | 深色：添加成功，左栏 `demo-project` 自动展开、选中，右侧项目概览 |
| `05-cancel-dark.png` | 深色：取消系统窗口后弹窗保持原样、无报错 |
| `06-manual-error-dark.png` | 深色：手动输入无效路径的内联错误 |
| `07-modal-light.png` | 浅色：弹窗 + 展开的手动输入路径 |

## 6. 遗留

- 非 Windows 平台只返回 `501 PICKER_UNSUPPORTED`（桌面端 Tauri 分支走原生 `pick_directory`，不受影响）。
- 真实 Windows 超时 300s 路径未实际等待 5 分钟；用 `LOOM_PICK_DIR_TIMEOUT_MS=350` + 假 picker 验证了 504 与进程树清理，真实弹窗的取消/选择/回填/无残留均已实测。
- 若用户机器禁用 PowerShell 执行策略由组策略锁定且无法 `-ExecutionPolicy Bypass`，会走 `500 PICKER_FAILED` 内联提示，仍可用折叠的手动输入路径。
