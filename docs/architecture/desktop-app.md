# LOOM Windows 桌面版（便携版：Tauri 2 薄壳 + Node sidecar）

日期：2026-12-31 ｜ 分支：`feat/desktop` ｜ 实现：`desktop/src-tauri`（crate `loom-desktop`，Tauri 2，identifier `com.loom.desktop`）
交付形态：**便携版本地 app**（`desktop/dist-portable/LOOM/`，双击 `LOOM.exe` 即启动；不构建、不交付安装包）。  
证据目录：`experiments/shell/desktop/`（`evidence/` 为原始结果，复跑见 `experiments/shell/desktop/README.md`）；测量口径以 `docs/experience.md`「桌面性能原则与预算」为准。

## 1. 交付物与快速开始

### 1.1 便携目录（唯一交付形态，不入库）

```
desktop/dist-portable/LOOM/          (总 145.5 MB（152,544,341 B；`du -sh` 162M）)
  LOOM.exe                           双击启动；9.1 MB（9,531,392 B）
  LOOM.ico                           快捷方式图标（exe 内也嵌入了同一图标）
  README.txt                         便携版说明（启动/环境/数据目录/删除）
  app/                               46.3 MB（48,537,167 B）
    bin/loom.js, src/（含 Web UI、Geist 字体 OFL）, package.json, package-lock.json, README.md, OFL.txt
    node_modules/                    45.5 MB（仅生产依赖；不含 314 MB 可选平台包）
  node/                              89.7 MB（94,102,257 B）
    node.exe                         Node.js v24.22.3（MIT）
    LICENSE                          Node.js v24.22.3 LICENSE（MIT，157,609 B）
```

- **启动**：双击 `LOOM.exe`（或命令行运行）。窗口标题/应用名 `LOOM`，默认 1280×800，最小 960×640；无菜单。
- **可拷到任意目录**：资源解析只相对 exe 自身（同类目录 `app/`、`node/`），不依赖仓库或构建机绝对路径；实测拷贝到含空格与中文的路径 `…\portable relocation 测试 目录\LOOM 便携 版\` 可正常启动（见 §5.2）。
- **不写便携目录**：运行数据全部在数据目录 `<home>/.loom`（Windows：`%USERPROFILE%\.loom`），便携目录可只读放置。
- **便携版卸载**：先关闭 LOOM 窗口（会终止 node 及子进程），直接删除 `LOOM` 文件夹；如需清除留档/配置，再删 `%USERPROFILE%\.loom`。不写注册表、不建快捷方式（用户可自建快捷方式指向 `LOOM.exe`，`LOOM.ico` 可用）。
- **NSIS 安装包（后续可选，本次不构建/不交付）**：`desktop/src-tauri/tauri.conf.json` 的 `bundle` 配置（`targets: ["nsis"]`、`webviewInstallMode: downloadBootstrapper`、`installMode: currentUser`）与 `node scripts/build-desktop.mjs --installer` 保留备用；默认 `node scripts/build-desktop.mjs` 只产出便携目录（`tauri build --no-bundle`），不会触发 NSIS 下载/打包。早期中间构建曾产出过一次安装包（29.16 MiB，测试安装到 `%LOCALAPPDATA%\LOOM`），已用 `uninstall.exe /S` 卸载并验证目录/开始菜单/桌面快捷方式/HKCU Uninstall 注册表项全部清空（`evidence/uninstall-test-install.json`）；当前系统无 LOOM 安装残留。

### 1.2 构建命令与耗时

前置：Node ≥ 24、Rust 1.101 + MSVC BuildTools、WebView2 Runtime（运行期）。`@tauri-apps/cli` 2.13.1 作为 devDependency 写在 `package.json`（`npm install` 一次；构建脚本不依赖全局安装，测试不依赖构建）。

```bash
npm install                                   # 仅开发机首次（安装 @tauri-apps/cli）
node scripts/build-desktop.mjs --clean       # 冷构建：删 desktop/dist、desktop/dist-portable、desktop/src-tauri/target 后从零构建
node scripts/build-desktop.mjs               # 热构建：重新 stage + 增量编译 + 组装便携目录
node scripts/build-desktop.mjs --skip-tauri  # 只准备 desktop/dist/{app,node}
node scripts/build-desktop.mjs --installer   # 可选，后续：构建 NSIS 安装包（本次不执行、不交付）
```

实测（本机 Ryzen 7 9800X3D / 32 GB / Windows 11 10.0.26300；cargo 走 rsproxy 镜像）：

| 阶段 | 冷构建（`--clean`） | 热构建（无改动重跑） |
|---|---|---|
| 总计 | **54.6 s** | **21.5 s** |
| 其中 Cargo/tauri build | 46.5 s | 14.1 s |
| stage app（`npm ci --omit=dev --omit=optional`）+ node 复制 | ~4.5 s + 0.2 s | 4.7 s |
| 组装便携目录 | 2.3 s | 2.6 s |

构建耗时明细见 `experiments/shell/desktop/evidence/build-timing.txt`。干净构建一次成功（验收 a，见 §5）。  
说明：Node 的 Windows MSI 安装目录没有附带 `LICENSE` 文件（`C:\Program Files\nodejs\LICENSE` 不存在），构建脚本优先复制本机 `LICENSE`，其次使用仓库内置的 `desktop/licenses/NODE_LICENSE.txt`（取自 nodejs/node `v24.22.3` tag 的 MIT LICENSE 原文），最后才尝试联网下载。

## 2. 运行架构（薄壳只做生命周期）

`desktop/src-tauri/src/main.rs`（约 800 行 Rust，无业务逻辑）：

1. **单实例**：`tauri-plugin-single-instance`（identifier `com.loom.desktop` 命名互斥）。第二次双击只聚焦已有窗口并立即退出（实测 20–21 ms 退出），不会再起 node sidecar；插件在 Tauri `setup` 之前完成检查，因此第二实例不会 spawn 任何进程。
2. **清上次遗留**：读 `%TEMP%\loom-desktop.pid`（JSON：`pid`、`sidecar_pid`、`port`、`started_at`、`data_dir`）。若记录的壳进程仍在且映像名为 `LOOM.exe`/`loom-desktop.exe`，`taskkill /T /F` 清理整树；若壳已不在但记录到 `node.exe` 且命令行含 `loom.js` + `serve`，也清理该遗留 sidecar。实测强杀壳后重启能清掉遗留 sidecar（`evidence/stale-cleanup.json`）。
3. **解析资源**：按 exe 相对路径查找 `app/bin/loom.js` 与 `node/node.exe`（`resource_dir`、exe 所在目录、`resources/` 等候选；不含仓库绝对路径；`desktop/src-tauri` 编译期 `../dist` 仅作开发 fallback）。找不到/不完整时进入错误窗口。
4. **选端口 + spawn sidecar**：`TcpListener::bind("127.0.0.1:0")` 取空闲端口后 `Command::new(<resources>/node/node.exe).arg(<resources>/app/bin/loom.js).args(["serve","--port",p,"--host","127.0.0.1","--data-dir", dataDir])`；`cwd` = 资源 `app/` 目录；`shell:false`（直接 spawn，不依赖 shell / `.cmd`）；`CREATE_NO_WINDOW`；stdout/stderr 追加到 `<dataDir>/desktop.log`（不弹控制台窗口）。
5. **`.env` 注入**：若 `<dataDir>/.env` 存在则解析（`KEY=VALUE`、`export ` 前缀、`#` 注释、单/双引号去引号、空值跳过、覆盖继承环境），注入子进程环境；**只把键数量写入 desktop.log，不打印任何值**。桌面版不读仓库根 `.env`（`start-loom` 网页版仍按其原逻辑读仓库根 / `~/.loom/.env`）。
6. **就绪检查**：轮询 `GET /api/health`（手写 `TcpStream` HTTP，200 + `{"ok":true}`）；默认超时 20 s（`LOOM_DESKTOP_HEALTH_TIMEOUT_MS` 可调），同时检测子进程提前退出；失败则清理 child 并显示错误窗口。
7. **窗口**：系统 WebView2 打开 `http://127.0.0.1:<port>/`（现有 LOOM Web UI 原样使用，不改交互）。
8. **退出清理**：窗口 `CloseRequested` / `ExitRequested` / `Exit` 任一触发都 `taskkill /T /F /PID <sidecar pid>` 杀整棵进程树（node + conhost + claude 及其子孙），`child.wait()` 回收并删除 pid 文件（幂等，只执行一次）。关闭窗口时若任务在跑，随进程树终止，不做额外确认。
9. **错误提示（不白屏）**：资源缺失、数据目录不可建、node 启动失败、sidecar 提前退出、健康检查超时、窗口创建失败都会在 `frontend/index.html`（内嵌的 LOOM 深色错误页）显示「LOOM 无法启动」+ 具体错误文本 + 日志位置，并写 `desktop.log` / `--ready-file` `{ready:false,error}`（截图 `evidence/07-error-window.png`）。
10. **文件夹选择命令（给「添加项目 → 选择文件夹…」用）**：注册 `tauri-plugin-dialog` + 应用命令 `pick_directory(initial_dir: Option<String>) -> Option<String>`（`blocking_pick_folder()`，取消返回 `null`），并在 `build.rs` 生成 `allow-pick-directory` 权限、`capabilities/default.json` 放行 `remote.urls: ["http://127.0.0.1:*", "http://localhost:*"]` 的 `main` 窗口。前端在 Tauri WebView 中可直接：
    ```js
    await window.__TAURI_INTERNALS__.invoke("pick_directory", { initialDir })
    ```
    `__TAURI_INTERNALS__` 在外部 localhost 页面默认注入，无需 `withGlobalTauri`。已在便携版实测：弹出原生「选择文件夹」对话框，选 `D:\workspace\loom\fixtures\py-slugify` 返回同一路径，取消（Esc/WM_CLOSE）返回 `null`，调用与结果写入 `desktop.log`。
11. **测量钩子（默认关）**：`--ready-file <path>`（页面 `PageLoadEvent::Finished` 写 `readyEpochMs`/`sinceMainStartMs`/`sidecarReadyMs`/`exePid`/`sidecarPid`/`port`/`dataDir`）；`LOOM_DESKTOP_CDP_PORT` 环境变量附加 WebView2 `--remote-debugging-port`（仅供 CDP 测量/自动化）。测试用环境覆盖：`LOOM_DESKTOP_DATA_DIR`、`LOOM_DESKTOP_RESOURCES_DIR`、`LOOM_DESKTOP_APP_DIR`、`LOOM_DESKTOP_NODE_EXE`、`LOOM_DESKTOP_PID_FILE`、`LOOM_DESKTOP_HEALTH_TIMEOUT_MS`。

**数据目录**：默认 `%USERPROFILE%\.loom`，内含 `projects.json`、`sessions/`、`runs/<runId>/`（events/meta/patch/diff…）、`settings.json`、`desktop.log`、可选 `.env`。设置页「打开目录」仍由 node 服务端打开该数据目录。

**与网页版关系**：`start-loom.cmd` / `start-loom.ps1` / `scripts/start-loom.mjs` 未改动，仍可独立启动网页版（读仓库根 `.env` 优先级不变）；桌面版只是把同一套 `bin/loom.js serve` + Web UI 装进 Tauri 壳并用随包 node 运行。

## 3. 资源打包、sidecar 裁剪与许可

- **app 资源**（`desktop/dist/app/`）：`bin/loom.js`、`src/`（含 `src/web/public` 全部前端与 Geist 字体 + `OFL.txt`）、`package.json`、`package-lock.json`、`README.md`、`OFL.txt`。`node_modules` 用 `npm ci --omit=dev --omit=optional --ignore-scripts` 安装，107 个包、**45.5 MB**（极大头是 `@anthropic-ai/claude-agent-sdk` 5.6 MB + `@anthropic-ai/sdk` 30 MB 及 peer 依赖）。
- **裁剪掉的可选平台包**：`@anthropic-ai/claude-agent-sdk` 的 optionalDependencies 之一 `@anthropic-ai/claude-agent-sdk-win32-x64` 自带 `claude.exe`（仓库根 `node_modules` 中 **314 MB**）。默认 `--omit=optional` 后不进入桌面包（构建脚本断言不存在该包）。
- **裁剪后实测（能否起本机 claude.exe）**：
  - `detect()` 走 `src/agents/win-spawn.js` 解析本机已装 Claude Code：`C:\Users\rose\AppData\Roaming\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe`，版本 `2.1.357`，`available:true`。
  - `supportedModels()`：原始 `listModels()` 调 SDK `query()` 时没有传 `pathToClaudeCodeExecutable`/`spawnClaudeCodeProcess`，裁剪后会因找不到内置二进制直接回退静态模型表。已修 `src/agents/claude-sdk.js` 的 `listModels()`：解析本机 claude 入口并传入与 `runSession()` 相同的 `pathToClaudeCodeExecutable` + `spawnClaudeCodeProcess`（退出时清理子进程）。裁剪后实测 `listModels()` 返回 `source:'sdk'`、**41 个模型**（与完整安装一致），新增单测覆盖。
  - **真实小任务**：在便携版桌面 app 内通过真实 Claude Code 完成 `fixtures/py-slugify` 任务并产出 diff/patch（§4.3、§5c）——**裁剪可行，无需回退包含 314 MB 平台包**。桌面包不携带 `claude.exe`，目标机器需已安装并登录 Claude Code（与网页版一致）。
- **Node 运行时**：`node/node.exe`（v24.22.3，89.6 MB）+ `node/LICENSE`（MIT）。不捆绑 npm/corepack。
- **许可说明**：
  - Node.js：MIT，随包附完整 `LICENSE`。
  - Geist / Geist Mono 字体：SIL OFL 1.1，随包 `app/src/web/public/OFL.txt` 与 `app/OFL.txt`（设置页「关于」同链接）。
  - `@anthropic-ai/claude-agent-sdk`：0.3.358，许可证见包内 `README.md`（`SEE LICENSE IN README.md`），随包在 `app/node_modules/@anthropic-ai/claude-agent-sdk/`；`@anthropic-ai/sdk` / `@modelcontextprotocol/sdk` 等生产依赖原样随包。
  - **Claude Code CLI 不随包**：由用户本机安装/登录，使用其自己的许可与配置。
  - WebView2：Windows 11 自带、Windows 10 需安装 Microsoft Edge WebView2 Runtime（系统组件，不随包）。
- **未入包**：`fixtures/`、`test/`、`docs/`、`.env`（真实凭据）、`node_modules` 里的可选平台包与 `@tauri-apps/cli` devDependency、本地数据。

## 4. 实测数据（对照 `docs/experience.md` 预算）

机器：Windows 11 Home China 10.0.26300、Ryzen 7 9800X3D（16 逻辑核）、32 GB、WebView2 159.0.4402.78、Node v24.22.3、Claude Code 2.1.357；被测 exe = 便携版 `desktop/dist-portable/LOOM/LOOM.exe`（sha256 `ffa650100eaf3ea1076ab3628ad41d16583ea623a356a22cee3196d196dac551`）。所有测量用 `LOOM_DESKTOP_DATA_DIR` 隔离数据目录（默认仍是 `%USERPROFILE%\.loom`，另已单独验证默认路径）。

### 4.1 冷启动（20 次）

口径：启动 `LOOM.exe`（继承最小环境 + CDP 端口）→ ① `readyMs` = 壳在 WebView2 `PageLoadEvent::Finished` 写下的 `readyEpochMs` 减 harness spawn 时间；② `interactiveMs` = harness 通过 CDP 轮询确认页面 `complete` 且首屏可交互元素（空态「添加项目」/新建会话 composer/添加项目对话框输入框）已有非零尺寸的时间。每次关闭窗口并确认 sidecar 进程退出、pid 文件删除后才开始下一次（20 次全部 `cleanupOk=true`）。

| 口径 | n | min | median | mean | P90 | max |
|---|---|---|---|---|---|---|
| `readyMs`（spawn → 壳写入 ready 标记，WebView2 `PageLoadEvent::Finished`） | 20 | 519 ms | **526.5 ms** | 528.1 ms | **536.1 ms** | 539 ms |
| `interactiveMs`（spawn → CDP 确认首屏可点击元素已可见） | 20 | 850 ms | **870.5 ms** | 877.8 ms | **907.2 ms** | 915 ms |
| 壳内部 `sinceMainStartMs`（main → ready，不含进程创建） | 20 | 511 ms | 517.5 ms | 520.0 ms | 528 ms | 532 ms |
| sidecar 就绪（spawn → `/api/health` 通过） | 20 | 302 ms | 307.5 ms | 306.2 ms | 309 ms | 309 ms |

20 次全部 `cleanupOk=true`（关闭窗口后 sidecar 退出、pid 文件删除）；逐次记录见 `evidence/cold-start.json`。

- `experience.md` 预算：冷启动 ≤ **1.5 s**（20 次中位数与 P90）。**达标**：ready 中位数 526.5 ms / P90 536.1 ms；即使按含 CDP 轮询延迟的「首屏可交互」口径，中位数 870.5 ms / P90 907.2 ms，均在预算内。sidecar 就绪约 307.5 ms。
- 注：CDP 轮询确认会比真实用户首次可点击晚约 300 ms（WebSocket 建连 + `Runtime.evaluate` 往返）；`readyMs` 已含进程创建 + node sidecar 启动 + 页面加载。首屏截图 `evidence/01-app-ready.png`。

### 4.2 空载内存与 CPU（60 s 最终构建 + 5 分钟扩展）

口径（与 `docs/experience.md`「空载内存口径」一致）：无会话、窗口可见、静置采样（最终构建跑 60 s 轮；另跑 5 分钟扩展轮），每 5 s 采样一次整个应用进程树（`LOOM.exe` + 其子进程 node sidecar + conhost + WebView2 浏览器/渲染/GPU/utility 进程 + `vctip.exe` 等常驻辅助，不含外部 agent 进程）的逐 PID **私有工作集**（`Win32_PerfFormattedData_PerfProc_Process.WorkingSetPrivate`，任务管理器「内存」同类口径）与**私有提交**（`Get-Process.PrivateMemorySize64`）后求和；**不**相加 `WorkingSetSize`（会重复计入共享页）。

| 轮次 / 口径 | 采样窗口 | n | min | median | mean | P90 | max |
|---|---|---|---|---|---|---|---|
| **60 s 静置（最终构建）** 应用进程树私有工作集 | 10–55 s | 10 | 126.2 MB | **128.0 MB** | 127.5 MB | **128.4 MB** | 128.4 MB |
| **60 s 静置（最终构建）** 应用进程树私有提交 | 10–55 s | 10 | 204.4 MB | **206.5 MB** | 205.8 MB | **206.9 MB** | 206.9 MB |
| 5 分钟扩展（前序构建，同壳/同 sidecar/同资源）私有工作集 | 10–296 s | 58 | 125.5 MB | **130.8 MB** | 130.7 MB | **132.2 MB** | 133.6 MB |
| 5 分钟扩展（前序构建）私有提交 | 10–296 s | 58 | 204.7 MB | **216.8 MB** | 218.0 MB | **222.4 MB** | 256.5 MB |

- 60 s 轮（最终构建，`evidence/idle-memory.json`）：静置 55.3 s 时快照私有工作集 128.0 MB / 私有提交 206.3 MB；全程平稳（126.2–128.4 MB）。CPU（10.2–55.3 s，45.1 s 窗口）树合计 63 ms → 0.14% 单核 / 0.01% 整机（16 逻辑核）。关闭窗口后 248 ms 退出（exit 0），sidecar 退出、pid 文件删除。
- 5 分钟扩展轮（`evidence/idle-memory-300s.json`）：300 s 窗口 60 样本；300 s 内私有工作集 125.5–133.6 MB、私有提交 204.7–256.5 MB，无增长趋势；CPU（285.6 s 窗口）树合计 1250 ms → 0.44% 单核 / 0.03% 整机。该轮采样结束时由测量脚本强制结束（harness 的窗口关闭调用未命中，属于测量脚本侧问题，不代表应用清理；清理结论以 60 s 轮 + 20 次冷启动 + 真实任务 + relocation 为准）。

- `experience.md` 预算：静置 ≥ 5 分钟，私有工作集和中位数与 P90 均 ≤ **300 MB**，同时报告私有提交；无会话 CPU 空闲 < **1%**。**达标**（60 s 最终构建与 5 分钟扩展轮均远低于预算）：私有工作集中位数 128.0 MB / P90 128.4 MB；私有提交中位数 206.5 MB / P90 206.9 MB；CPU 0.14% 单核 / 0.01% 整机（16 逻辑核；10.2–55.3 s 窗口）。60 s 时快照：私有工作集 128.0 MB、私有提交 206.3 MB。5 分钟扩展轮：私有工作集中位 130.8 MB / P90 132.2 MB、私有提交中位 216.8 MB / P90 222.4 MB、CPU 0.44% 单核 / 0.03% 整机（285.6 s 窗口）。
- 进程构成（最后样本）：WebView2×6 私有工作集 93.9 MB / 私有提交 164.5 MB；node sidecar×1 29.5 MB / 36.0 MB；LOOM.exe 3.2 MB / 4.2 MB；conhost 0.8 MB / 1.2 MB（合计 128.0 MB / 206.3 MB，60 s 轮最后样本）。

### 4.3 真实任务（Claude Code）与峰值内存

在便携版桌面 app 内用 CDP 驱动真实 UI（`evidence/02-project-added.png` → `03-new-session-goal.png` → `04-real-task-running.png` → `05-real-task-completed.png` → `06-real-task-diff.png`）：

- 项目：`fixtures/py-slugify` 的副本（`experiments/shell/desktop/work/task/fixture/py-slugify`）；目标：「实现 slugify.py 里的 slugify(text)，让 tests/ 里的测试全部通过。只改 slugify.py，不要修改测试，不要提交。」
- 结果：第 1 轮状态 **succeeded**，耗时 18.5 s（UI 显示 agent 工作约 11 秒、3 条命令）；改动 1 个文件 `slugify.py`（+7 −1），agent 自报 7 个测试全部通过（非 LOOM 独立验证）。runId `run_20261231034856_f299e243`；会话 turns 记录一致。
- diff/patch：`workspace.changed` 含 `slugify.py`；patch 504 B 保存为 `evidence/real-task.patch`；点击会话头部「导出 patch」后 WebView2 实际下载了 `loom-run_20261231034856_f299e243.patch` 到用户 Downloads（与 `/api/runs/:id/patch` 字节一致，已复制为 `evidence/real-task-downloaded.patch`），同时写入操作记录 `export_patch`（`files:[slugify.py modified]`、patchSha256）；操作记录含 `export_patch`（`evidence/real-task.json`）。
- 峰值内存（`sampler.ps1` 约 500 ms 间隔全程采样；口径：界面进程树 = 应用进程树去掉 `claude.exe` 及其后代；外部 agent 进程另计）：采样 29 个样本。**界面进程树**（LOOM.exe + node sidecar + conhost + WebView2×6）私有工作集峰值 **163.6 MB**（私有提交峰值 **316.0 MB**，发生在任务后段约 7.6 s）：其中 WebView2 118.9 MB、node 40.5 MB、LOOM.exe 3.3 MB、conhost 0.9 MB。外部 agent 进程（claude.exe + 其子进程）私有工作集峰值 **70.0 MB**（私有提交 291.9 MB）。整棵应用+agent 进程树（含 agent）私有工作集峰值 226.6 MB / 私有提交 580.8 MB。逐样本序列见 `evidence/real-task-memory.json`。
- `experience.md` 预算：单会话进行中界面进程树私有工作集峰值 ≤ **800 MB**（外部 agent 进程另计）。**达标**：163.6 MB 仅为预算的 20%。即使把外部 agent 算进合计（226.6 MB）也远低于 800 MB。。
- 说明：真实任务由本机已安装并登录的 Claude Code 执行（LOOM 不调用模型）；测试结果由 agent 自报，非 LOOM 独立验证。

### 4.4 退出后进程清理

**PASS**：真实任务结束后关闭窗口（`CloseMainWindow`）251 ms 内退出（exit code 0），sidecar 进程树被 `taskkill /T /F` 终止，pid 文件删除；被追踪的 3 个 PID（壳 13932、sidecar 24656、claude 27176）`tasklist` 均不存在，定向扫描 node(loom.js serve 含本次数据/项目目录) 0 条、残留 claude 0 条。20 次冷启动与 relocation 运行同样全部清理干净（`close.sidecarAliveAfter=false`、`pidFileExistsAfter=false`）；强杀壳的遗留场景由下次启动自动清理（`stale-cleanup.json`，`staleCleaned=true`）。`evidence/task-exit-cleanup.txt` 保存了完整 `tasklist` 输出。

- 口径说明：本机同时运行着用户的 Orca/其它 Claude 会话（`claude.exe`/`node.exe`），因此残留判断按本次桌面运行追踪到的 PID（壳、sidecar、任务期间采样到的 claude 进程）以及命令行含本次隔离数据目录/项目目录的 node 进程，不误杀也区分于其它会话。`evidence/task-exit-cleanup.txt` 存有每个被追踪 PID 的 `tasklist` 条目（均不存在）与定向扫描结果（0 条）。

## 5. 验收结果（逐条）

| 项 | 结果 | 证据 |
|---|---|---|
| a) 干净构建一次成功 | **PASS**：删除 `desktop/dist`、`desktop/dist-portable`、`desktop/src-tauri/target` 后 `node scripts/build-desktop.mjs --clean` 一次成功，总耗时 54.6 s（含 Cargo 全量编译 46.5 s + 组装），产物 `desktop/dist-portable/LOOM/`；随后无改动重跑热构建 21.5 s | `evidence/build-timing.txt`、`evidence/build-manifest.json` |
| b) 启动 exe 看到 LOOM UI | **PASS**：双击/启动 `LOOM.exe` 后窗口显示 LOOM 深色 UI（空态 / 添加项目）；便携目录拷到含空格+中文路径亦可启动 | `evidence/01-app-ready.png`、`evidence/08-portable-relocated.png`、`evidence/portable-relocation.json` |
| c) 桌面 app 内真实 Claude Code 小任务 + diff + 导出 patch | **PASS**：在便携版桌面 app 内通过 CDP 驱动真实 UI 完成添加项目（`02-project-added.png`）→ 新建会话填写目标（`03-new-session-goal.png`）→ 真实 Claude Code 运行（`04-real-task-running.png`，状态 succeeded，18.5 s）→ 完成折叠视图（`05-real-task-completed.png`）→ 展开「本轮改动」显示 `slugify.py` +7 −1 与 unified diff（`06-real-task-diff.png`）→ 点「导出 patch」下载 `loom-run_….patch`（与 API patch 相同，504 B，`evidence/real-task.patch` / `real-task-downloaded.patch`，action `export_patch` 已记录）；patch 为标准 git unified diff。 | `evidence/02..06-*.png`、`evidence/real-task.patch`、`evidence/real-task.json`、`evidence/real-task-memory.json` |
| d) 退出后进程清理干净 | **PASS**：关闭窗口后壳/sidecar/agent 进程树全部退出（`taskkill /T /F`），pid 文件删除；`tasklist` 复核无本次运行残留 | `evidence/task-exit-cleanup.txt`、`evidence/cold-start.json`(20/20 cleanupOk)、`evidence/portable-relocation.json` |
| e) 安装包（已按老板决定改为便携版） | **N/A（改为便携交付，不构建/不交付 NSIS）**；早期中间构建的测试安装已用 `uninstall.exe /S` 卸载：安装目录 `%LOCALAPPDATA%\LOOM`、桌面/开始菜单快捷方式、HKCU Uninstall 注册表项均清空（`clean:true`）；当前系统无 LOOM 安装痕迹 | `evidence/uninstall-test-install.json` |

其他验收/健壮性（非任务 5 条但已实测）：
- 单实例：第二实例 20 ms 退出、聚焦已有窗口，不新增 sidecar（`evidence/portable-relocation.json`）。
- 启动失败错误页：数据目录指向文件时显示「LOOM 无法启动」+ 具体原因，不白屏（`evidence/error-window.json`、`07-error-window.png`）。
- 遗留清理：强杀壳后重启自动清理遗留 sidecar 并正常拉起新 sidecar（`evidence/stale-cleanup.json`）。
- 文件夹选择命令：CDP 调用 `pick_directory` 弹出原生对话框并返回 `D:\workspace\loom\fixtures\py-slugify`；取消返回 `null`。
- 全量测试：`node --test "test/*.test.js"` = 141 项 / 140 通过 / 1 旧 POSIX-only skip（含新增 `test/desktop-static.test.js` 4 项与 `claude-sdk.test.js` 的 `listModels` 本地入口单测）。

## 6. 已知限制与未做项

- **无代码签名**：便携 exe 未签名，从网络下载/拷贝后首次运行可能触发 SmartScreen「Windows 已保护你的电脑」；需用户自行确认（「更多信息 → 仍要运行」）。无自动更新、无版本校验。
- **WebView2 前置**：依赖系统 WebView2 Runtime（Win11 自带；Win10 缺失时需先安装 Microsoft Edge WebView2 Runtime，便携包不携带 bootstrapper/离线安装器）。
- **依赖本机 Claude Code**：桌面包不携带 `claude.exe`，AI 任务由用户本机已安装、已登录/配置好的 Claude Code 执行；未安装时 UI 如实显示不可用，无法新建会话。`.env` 仅支持 `<数据目录>/.env` 覆盖（不读仓库 `.env`）。
- **便携版无系统集成**：不写注册表、不建开始菜单/桌面快捷方式、无托盘、无协议关联、无开机自启；卸载 = 删除文件夹（+ 可选删 `%USERPROFILE%\.loom`）。
- **单实例是全局的**（按 identifier）：同一台机器/会话里两个不同路径的 LOOM 便携副本不能同时运行，第二份会聚焦第一份。
- **任务中退出**：关闭窗口直接杀进程树，任务不保留中间状态（已落盘事件和已改文件保留），无退出确认框（按需求）。
- **NSIS 可选安装器**：配置与 `--installer` 入口保留但本次未构建/不交付；`webviewInstallMode: downloadBootstrapper` 需联网下载 WebView2 引导器（旧实测仅作历史参考，不属本次交付）。
- **性能测量范围**：单机（9800X3D / 32GB / Win11）单次采样；空载 5 分钟；未测 GPU/显存、未测 1000 会话历史、未测高 DPI/多显示器、未测任务并发或长任务；任务峰值只跑了 1 个 py-slugify 小任务。
- **Windows x64 only**：未做 macOS/Linux 构建或 ARM64。
- 其他：文件夹选择命令的前端 UI 按钮由另一 worker 的 Web 分支接入（本分支提供命令/权限/契约并实测 invoke 可用）；网页版 `start-loom.cmd` 行为不变。

## 7. 文件清单

- `desktop/src-tauri/Cargo.toml` / `Cargo.lock` / `build.rs` / `tauri.conf.json` / `capabilities/default.json`
- `desktop/src-tauri/src/main.rs`（薄壳全部逻辑）
- `desktop/src-tauri/frontend/index.html`（错误页 + frontendDist 占位）
- `desktop/src-tauri/icons/*`（LOOM 图标：琥珀圆角方块 + 两条白色经线，由 `desktop/scripts/gen-icons.mjs` 生成）
- `desktop/licenses/NODE_LICENSE.txt`（Node.js v24.22.3 MIT LICENSE 原文）
- `scripts/build-desktop.mjs`（stage + `tauri build --no-bundle` + 组装 `desktop/dist-portable/LOOM/`；`--installer` 可选）
- `src/agents/claude-sdk.js`（`listModels()` 改用本机 Claude 入口 + spawn hook，裁剪安装也可取模型列表）
- `test/desktop-static.test.js`、`test/claude-sdk.test.js`（新增桌面静态契约与 `listModels` 单测）
- `experiments/shell/desktop/{measure.mjs,scripts/,evidence/,README.md}`
- `docs/architecture/desktop-app.md`（本文件）
- `.gitignore`（新增 `desktop/dist/`、`desktop/dist-portable/`、`desktop/src-tauri/target/`、`desktop/src-tauri/gen/`、`experiments/shell/desktop/work/`）
