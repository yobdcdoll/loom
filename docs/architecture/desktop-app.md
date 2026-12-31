# LOOM Windows 桌面版（便携版：Tauri 2 薄壳 + Node sidecar）

日期：2026-12-31 ｜ 分支：`feat/round5-portable-rebuild`（基于 main `cfc6792`）｜ 实现：`desktop/src-tauri`（crate `loom-desktop`，Tauri 2，identifier `com.loom.desktop`）
交付形态：**便携版本地 app**（`desktop/dist-portable/LOOM/`，双击 `LOOM.exe` 即启动；不构建、不交付安装包）。
**R5 重建说明（2026-12-31 12:29）**：原 10:45 交付包早于 Codex + 「选择文件夹…」合入（b1cffe6 之前），已**从干净 main 源码重建并覆盖**；本文件所有实测/哈希均对应 R5 新包（证据 `experiments/shell/desktop/evidence-r5/`，旧构建证据保留在 `evidence/` 作历史参考）。

## 1. 交付物与快速开始

### 1.1 便携目录（唯一交付形态，不入库）

```
desktop/dist-portable/LOOM/          (总 145.6 MB（152,633,568 B）)
  LOOM.exe                           双击启动；9.1 MB（9,531,392 B）
  LOOM.ico                           快捷方式图标（exe 内也嵌入了同一图标）
  README.txt                         便携版说明 + 构建溯源（命令/commit/时间/耗时/体积/关键 SHA-256）
  SHA256SUMS.txt                     全部 9,158 个交付文件的 SHA-256 清单（构建脚本自动生成）
  app/                               46.4 MB（48,623,435 B）
    bin/loom.js, src/（含 Web UI、Geist 字体 OFL）, package.json, package-lock.json, README.md, OFL.txt
    node_modules/                    45.5 MB（仅生产依赖；不含 314 MB 可选平台包）
  node/                              89.7 MB（94,105,203 B）
    node.exe                         Node.js v24.22.3（MIT，89.6 MB）
    LICENSE                          Node.js v24.22.3 LICENSE（MIT，160,555 B）
```

- **启动**：双击 `LOOM.exe`（或命令行运行）。窗口标题/应用名 `LOOM`，默认 1280×800，最小 960×640；无菜单。
- **可拷到任意目录**：资源解析只相对 exe 自身（同类目录 `app/`、`node/`），不依赖仓库或构建机绝对路径；R5 包实测拷贝到含空格与中文的路径可正常启动（`evidence-r5/portable-relocation.json`）。
- **不写便携目录**：运行数据全部在数据目录 `<home>/.loom`（Windows：`%USERPROFILE%\.loom`），便携目录可只读放置。
- **便携版卸载**：先关闭 LOOM 窗口（会终止 node 及子进程），直接删除 `LOOM` 文件夹；如需清除留档/配置，再删 `%USERPROFILE%\.loom`。不写注册表、不建快捷方式。
- **NSIS 安装包（后续可选，本次不构建/不交付）**：`tauri.conf.json` 的 `bundle` 配置与 `--installer` 入口保留；早期中间构建的测试安装已卸载干净（`evidence/uninstall-test-install.json`）。

### 1.2 构建命令与耗时

前置：Node ≥ 24、Rust 1.101 + MSVC BuildTools、WebView2 Runtime（运行期）。`@tauri-apps/cli` 2.13.1 为 devDependency（`npm install` 一次）。

```bash
npm install                                   # 仅开发机首次（安装 @tauri-apps/cli）
node scripts/build-desktop.mjs --clean       # 冷构建：删 desktop/dist、desktop/dist-portable、desktop/src-tauri/target 后从零构建
node scripts/build-desktop.mjs               # 热构建：重新 stage + 增量编译 + 组装便携目录
node scripts/build-desktop.mjs --skip-tauri  # 只准备 desktop/dist/{app,node}
node scripts/build-desktop.mjs --installer   # 可选，后续：构建 NSIS 安装包（本次不执行、不交付）
```

实测（本机 Ryzen 7 9800X3D / 32 GB / Windows 11 10.0.26300；cargo 走 rsproxy 镜像）：

| 阶段 | R5 冷构建（`--clean`，04:29:35Z 起） | R5 热构建（无改动重跑） |
|---|---|---|
| 总计 | **53.6 s** | **21.5 s** |
| 其中 Cargo/tauri build | 45.0 s | 14.5 s |
| stage app（`npm ci --omit=dev --omit=optional`）+ node 复制 | 3.6 s + 0.2 s | ~3.7 s + 0.2 s |
| 组装便携目录（含 SHA-256 清单） | 2.3 s | 2.9 s |

构建耗时明细见 `experiments/shell/desktop/evidence-r5/build-timing.txt`、`build-manifest.json`。构建脚本保持可复现（无硬编码旧路径，worktree 内直接可用）。  
说明：Node 的 Windows MSI 安装目录没有附带 `LICENSE` 文件，构建脚本优先复制本机 `LICENSE`，其次使用仓库内置 `desktop/licenses/NODE_LICENSE.txt`（nodejs `v24.22.3` tag 的 MIT LICENSE 原文），最后才尝试联网下载。

### 1.3 构建溯源与可复现（R5-01）

`scripts/build-desktop.mjs` 在组装完成后自动生成三项溯源产物（产物目录仍 gitignore，不入库）：

1. `desktop/dist-portable/LOOM/SHA256SUMS.txt`：除自身外**全部 9,158 个文件**的 SHA-256（`<sha256>  <相对路径>`，POSIX 分隔符、按路径排序）。
2. `desktop/dist-portable/LOOM/README.txt` 内「构建溯源」段：构建命令、源 commit/分支/是否 dirty、构建开始/完成时间（UTC+本地）、总耗时与 tauri 耗时、体积、11 个关键文件 SHA-256。
3. `desktop/dist-portable/build-manifest.json`：结构化记录（含 `treeSha256` = 对 SHA256SUMS 内容再取 SHA-256）。

**R5 重建时记录**：

| 项 | 值 |
|---|---|
| 构建命令 | `node scripts/build-desktop.mjs --clean`（冷） / `node scripts/build-desktop.mjs`（热） |
| 重建时 main HEAD | `cfc6792`（`merge: root AGENTS.md / CLAUDE.md short workflow rules`） |
| 冷构建源码 commit | `16b08fc771073d6bb0ae98e1b371ce1413a0bb44`（feature 分支合并 R5 worker `7cedfda` 后的 HEAD；含 Codex、folder picker、R5-02）；冷构建 53.6 s（04:29:35Z → 04:30:28Z），`LOOM.exe` sha256 `8d405aff…` |
| 最终交付构建 commit | `de9c2b6788f1fcb9b00e9611d270931c9a18424a`（feature 合并 docs+evidence 后，**dirty=false**）；热构建 20.5 s（04:37:41Z → 04:38:02Z），`LOOM.exe` sha256 `88a1a74a85a5b4c806fa0905f6882f6e50ebfc6c5d4a8e33f39704d06f643f87`，`treeSha256` `aa3b25c7e9e2ab24878cea986abd6117be84b5eca8ef46738ff38de97732b07a` |
| 便携目录体积 | 152,633,568 B（145.6 MB）；LOOM.exe 9,531,392 B + app 48,623,435 B + node 94,105,203 B |
| 文件数 | 9,158（SHA256SUMS.txt 覆盖除自身外全部文件） |

**关键文件 SHA-256（交付目录实测；app/node 内容跨重建逐字节一致）**：

| 文件 | SHA-256 |
|---|---|
| `LOOM.exe`（交付构建 `de9c2b6`） | `88a1a74a85a5b4c806fa0905f6882f6e50ebfc6c5d4a8e33f39704d06f643f87`（重建会变：Tauri/Rust 链接时间戳；交付包以目录内 `README.txt`/`SHA256SUMS.txt` 为准） |
| `app/bin/loom.js` | `8e6033c7b4f0f12abc083dcba7f56ac3a73bb7287df59d6ecc5823c065227051` |
| `app/src/agents/codex.js` | `e67742e6e3eafe82ee2ad1d49acd8fc879b4ce36a3e1c3350b129b167c7542ea` |
| `app/src/agents/claude-code.js` | `4b629cfaf7cd98ef261537012d73751233b1ec45b441c05bc6ca5ddd125c4c2d` |
| `app/src/web/public/index.html` | `597bc150c35b5eeffac3de14582c4e908b1b84623168a7abf9bd6b8c327e82e6` |
| `app/src/web/public/app.js` | `4f9f2380e86808e95c40f77538975cbf10252502f1d192b7c51271b74ef5587d` |
| `app/package.json` | `7ff60d4c3c99361fe19c5bf9f760adf4b8243f3fa5d8d6ae7ec24da29974caf3` |
| `app/package-lock.json` | `ec60bff5100b09d1b38918a79148a67b4ede366235c9747bda199531453b5d8e` |
| `node/node.exe` | `86fc4785327db5f5c7558dc6156c543b433c313e813a222e088086222ab4afa6` |
| `node/LICENSE` | `ed34dd8e3f0a78dbaf00d0444ce8e285b015b765379c2e17880455f70370f8e9` |
| `LOOM.ico` | `718e540b2627d44dfcc7a9538b8f51aaa66afb719a723d1f74f77d7aa2314fc6` |

可复现性边界：app/ 与 node/ 内容逐字节可复现（`npm ci` 锁文件 + Node 版本固定）；`LOOM.exe` 每次重建哈希不同（Rust/Tauri 链接产物含构建时间戳，且 Tauri 构建会在工作树重写 `desktop/src-tauri/permissions/autogenerated/pick_directory.toml` 的行尾状态），因此**完整清单以交付目录的 `SHA256SUMS.txt` 为准**，不要跨重建比对 exe 哈希。重建时若 git 工作树有未提交文件，`README.txt`/manifest 的 `dirty` 字段会如实标出。

## 2. 运行架构（薄壳只做生命周期）

`desktop/src-tauri/src/main.rs`（约 800 行 Rust，无业务逻辑）：

1. **单实例**：`tauri-plugin-single-instance`（identifier `com.loom.desktop` 命名互斥）。第二次双击只聚焦已有窗口并立即退出（R5 实测 29 ms），不会再起 node sidecar。
2. **清上次遗留**：读 `%TEMP%\loom-desktop.pid`（JSON：`pid`、`sidecar_pid`、`port`、`started_at`、`data_dir`）。若记录的壳进程仍在且映像名为 `LOOM.exe`/`loom-desktop.exe`，`taskkill /T /F` 清理整树；若壳已不在但记录到 `node.exe` 且命令行含 `loom.js` + `serve`，也清理该遗留 sidecar（`evidence/stale-cleanup.json`）。
3. **解析资源**：按 exe 相对路径查找 `app/bin/loom.js` 与 `node/node.exe`（`resource_dir`、exe 所在目录、`resources/` 等候选；不含仓库绝对路径）。找不到/不完整时进入错误窗口。
4. **选端口 + spawn sidecar**：`TcpListener::bind("127.0.0.1:0")` 取空闲端口后 `Command::new(<resources>/node/node.exe).arg(<resources>/app/bin/loom.js).args(["serve","--port",p,"--host","127.0.0.1","--data-dir", dataDir])`；`cwd` = 资源 `app/` 目录；`shell:false`；`CREATE_NO_WINDOW`；stdout/stderr 追加到 `<dataDir>/desktop.log`。
5. **`.env` 注入**：若 `<dataDir>/.env` 存在则解析注入子进程环境；只把键数量写入 desktop.log，不打印值。
6. **就绪检查**：轮询 `GET /api/health`，默认超时 20 s（`LOOM_DESKTOP_HEALTH_TIMEOUT_MS` 可调），同时检测子进程提前退出；失败则清理 child 并显示错误窗口。
7. **窗口**：系统 WebView2 打开 `http://127.0.0.1:<port>/`（现有 LOOM Web UI 原样使用）。
8. **退出清理**：窗口 `CloseRequested` / `ExitRequested` / `Exit` 任一触发都 `taskkill /T /F /PID <sidecar pid>` 杀整棵进程树（node + conhost + claude / codex 及其子孙），`child.wait()` 回收并删除 pid 文件。
9. **错误提示（不白屏）**：资源缺失、数据目录不可建、node 启动失败、sidecar 提前退出、健康检查超时、窗口创建失败都会显示「LOOM 无法启动」+ 具体错误文本 + 日志位置（`evidence/07-error-window.png`）。
10. **文件夹选择命令（给「添加项目 → 选择文件夹…」用）**：注册 `tauri-plugin-dialog` + 应用命令 `pick_directory(initial_dir: Option<String>) -> Option<String>`（`blocking_pick_folder()`，取消返回 `null`），`capabilities/default.json` 放行本地 UI 的 `allow-pick-directory`。前端调用 `window.__TAURI_INTERNALS__.invoke("pick_directory", { initialDir })`；没有该命令时自动回退 Web 接口 `POST /api/fs/pick-directory`。R5 包桌面实测：真实 `#32770` 原生「选择文件夹」窗口弹出（截图 `evidence-r5/03-native-folder-dialog.png`），取消返回 `null`（输入保持空、无报错），选择 `fixtures/py-slugify` 副本后回填只读路径框并可成功添加项目；调用与结果写入 `desktop.log`。
11. **测量钩子（默认关）**：`--ready-file <path>`、`LOOM_DESKTOP_CDP_PORT`（WebView2 remote debugging，供 CDP 测量/自动化）；测试用环境覆盖：`LOOM_DESKTOP_DATA_DIR`、`LOOM_DESKTOP_RESOURCES_DIR`、`LOOM_DESKTOP_APP_DIR`、`LOOM_DESKTOP_NODE_EXE`、`LOOM_DESKTOP_PID_FILE`、`LOOM_DESKTOP_HEALTH_TIMEOUT_MS`。

**数据目录**：默认 `%USERPROFILE%\.loom`，内含 `projects.json`、`sessions/`、`runs/<runId>/`（events/meta/patch/diff/artifacts…）、`settings.json`、`desktop.log`、可选 `.env`。

**与网页版关系**：`start-loom.cmd` / `start-loom.ps1` / `scripts/start-loom.mjs` 未改动；桌面版只是把同一套 `bin/loom.js serve` + Web UI 装进 Tauri 壳并用随包 node 运行。

## 3. 资源打包、sidecar 裁剪与许可

- **app 资源**（`desktop/dist/app/`）：`bin/loom.js`、`src/`（含 `src/web/public` 全部前端与 Geist 字体 + `OFL.txt`）、`package.json`、`package-lock.json`、`README.md`、`OFL.txt`。`node_modules` 用 `npm ci --omit=dev --omit=optional --ignore-scripts` 安装，107 个包、**45.5 MB**。
- **裁剪掉的可选平台包**：`@anthropic-ai/claude-agent-sdk-win32-x64` 自带 `claude.exe`（314 MB）；`--omit=optional` 后不进包（构建脚本断言不存在）。
- **裁剪后实测**：
  - `detect()` 解析本机已装 Claude Code：`C:\Users\rose\AppData\Roaming\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe`（2.1.357，`available:true`）；Codex 由 `src/agents/codex.js` `resolveCodexEntry()` 解析本机 `codex-cli 0.179.0`（`available:true`）。
  - `supportedModels()`：`listModels()` 已传入本机 claude 入口 + spawn hook，裁剪后返回 `source:'sdk'`、41 个模型。
  - **真实小任务**：R5 包内真实 Claude Code 完成 `fixtures/py-slugify`（§4.3），真实 Codex 完成 `codex-note.txt` 创建任务（§4.5）；两者均不依赖内置 claude.exe。
- **Node 运行时**：`node/node.exe`（v24.22.3，89.6 MB）+ `node/LICENSE`（MIT）。不捆绑 npm/corepack。
- **许可说明**：Node.js MIT（随包 LICENSE）；Geist / Geist Mono SIL OFL 1.1（`app/src/web/public/OFL.txt` 与 `app/OFL.txt`）；`@anthropic-ai/claude-agent-sdk` 0.3.358 及生产依赖原样随包；Claude Code CLI 与 Codex CLI **不随包**，由用户本机安装/登录；WebView2 为系统组件。
- **未入包**：`fixtures/`、`test/`、`docs/`、`.env`、可选平台包、`@tauri-apps/cli`、本地数据。

## 4. 实测数据（R5 新包，对照 `docs/experience.md` 预算）

机器：Windows 11 Home China 10.0.26300、Ryzen 7 9800X3D（16 逻辑核）、32 GB、WebView2 159.0.4402.78、Node v24.22.3、Claude Code 2.1.357、Codex CLI 0.179.0。
被测包：R5 重建包 `desktop/dist-portable/LOOM/`。冷启动在**最终交付构建**（`de9c2b6`，exe `88a1a74a…`，dirty=false）上实测；空载 / Claude 任务 / Codex 任务在新包冷构建（`16b08fc`，exe `8d405aff…`）上实测，其 `app/` 与 `node/` 文件与最终交付构建**逐字节一致**（SHA-256 相同，仅 exe 链接时间戳不同）。所有测量用 `LOOM_DESKTOP_DATA_DIR` 隔离数据目录。证据目录 `experiments/shell/desktop/evidence-r5/`。

### 4.1 冷启动（20 次，最终交付构建实测）

口径：启动 `LOOM.exe`（最小环境 + CDP 端口）→ ① `readyMs` = 壳在 WebView2 `PageLoadEvent::Finished` 写下的 `readyEpochMs` 减 harness spawn 时间；② `interactiveMs` = CDP 确认页面 `complete` 且首屏可交互元素已可见；每次关闭窗口并确认 sidecar 退出、pid 文件删除（20/20 `cleanupOk=true`）。

| 口径 | n | min | median | mean | P90 | max |
|---|---|---|---|---|---|---|
| `readyMs` | 20 | 531 ms | **536 ms** | 572.4 ms | **567.8 ms** | 1180 ms |
| `interactiveMs` | 20 | 883 ms | **900 ms** | 939.7 ms | **984.7 ms** | 1543 ms |
| sidecar 就绪（spawn → `/api/health`） | 20 | 304 ms | **306.5 ms** | 328.4 ms | 308.1 ms | 746 ms |

- 预算（≤ **1.5 s**，中位数与 P90）：**达标**（ready 中位 536 / P90 567.8 ms；首屏可交互 900 / 984.7 ms）。
- 第 1 次启动为首次运行/Defender 扫描（ready 1180 ms、interactive 1543 ms），其余 19 次 ready 531–584 ms；20 次全部 `cleanupOk=true`。逐次记录见 `evidence-r5/cold-start.json`。
- 说明：R5 开发中同源码冷构建（`16b08fc`）也跑过 20 次（ready 中位 540.5 / P90 551.6 ms，interactive 902.5 / 925.9 ms），数值一致。
- 首屏截图 `evidence-r5/01-app-ready.png`。

### 4.2 空载内存与 CPU（60 s，R5 新包实测；5 分钟为旧构建扩展参考）

口径（与 `docs/experience.md` 一致）：无会话、窗口可见、静置采样，每 5 s 采样整个应用进程树的逐 PID **私有工作集**（`Win32_PerfFormattedData_PerfProc_Process.WorkingSetPrivate`）与**私有提交**（`PrivateMemorySize64`）求和。

| 轮次 / 口径 | 采样窗口 | n | min | median | mean | P90 | max |
|---|---|---|---|---|---|---|---|
| **R5 新包 60 s 静置** 私有工作集 | 10–55 s | 10 | 128.2 MB | **131.1 MB** | 130.1 MB | **131.2 MB** | 131.2 MB |
| **R5 新包 60 s 静置** 私有提交 | 10–55 s | 10 | 208.0 MB | **210.7 MB** | 210.0 MB | **211.5 MB** | 211.5 MB |
| 5 分钟扩展（旧构建，同壳/sidecar，历史参考）私有工作集 | 10–296 s | 58 | 125.5 MB | 130.8 MB | 130.7 MB | 132.2 MB | 133.6 MB |
| 5 分钟扩展（旧构建，历史参考）私有提交 | 10–296 s | 58 | 204.7 MB | 216.8 MB | 218.0 MB | 222.4 MB | 256.5 MB |

- R5 新包（`evidence-r5/idle-memory.json`）：55.3 s 快照 131.2 MB / 211.5 MB；CPU（10.2–55.3 s，45.1 s 窗口）树合计 140 ms → 0.31% 单核 / 0.02% 整机（16 逻辑核）。关闭窗口后 257 ms 退出（exit 0），sidecar 退出、pid 文件删除。进程构成（最后样本）：WebView2×6 95.7 MB / 168.2 MB；node sidecar 30.1 MB / 36.4 MB；LOOM.exe 3.2 MB / 4.1 MB；conhost 0.9 MB / 1.2 MB。
- 预算（私有工作集中位数与 P90 ≤ **300 MB**；无会话 CPU 空闲 < 1%）：**达标**。5 分钟扩展轮在本轮 R5 未重跑（R5 主要变化在 app 源码而非壳/sidecar；旧构建 5 分钟曲线与本次 60 s 数值相近且无增长趋势，`evidence/idle-memory-300s.json` 仅作历史参考）。

### 4.3 真实任务（Claude Code，R5 新包实测）与峰值内存

CDP 驱动真实 UI（`evidence-r5/02-project-added.png` → `03-new-session-goal.png` → `04-real-task-running.png` → `05-real-task-completed.png` → `06-real-task-diff.png`）：

- 项目：`fixtures/py-slugify` 副本（临时 git 仓库）；目标：「实现 slugify.py 里的 slugify(text)，让 tests/ 里的测试全部通过。只改 slugify.py，不要修改测试，不要提交。」Agent 列表中 Claude Code 显示**可用**并被选中。
- 结果：第 1 轮 **succeeded**，耗时 **18.1 s**；改动 1 个文件 `slugify.py`（+7 −1），patch 504 B，点击「导出 patch」下载 `loom-run_20261231043406_f8f3bf8b.patch`（与 API patch 字节一致，已存 `evidence-r5/real-task.patch` / `real-task-downloaded.patch`）。runId `run_20261231043406_f8f3bf8b`。
- 峰值内存（36 样本）：界面进程树（LOOM.exe + node sidecar + conhost + WebView2×6，不含 claude.exe 子树）私有工作集峰值 **166.4 MB** / 私有提交峰值 **320.0 MB**（WebView2 121.6 MB、node 40.7 MB、LOOM.exe 3.3 MB、conhost 0.9 MB）；外部 agent（claude.exe 子树）私有工作集峰值 68.5 MB / 私有提交 294.3 MB；整树私有工作集峰值 230.9 MB / 私有提交 586.4 MB。
- 预算（单会话界面进程树私有工作集峰值 ≤ **800 MB**）：**达标**（166.4 MB ≈ 21%）。
- 说明：真实任务由本机 Claude Code 执行（LOOM 不调用模型）；测试结果由 agent 自报。

### 4.4 退出后进程清理（R5 新包实测）

- **Claude 任务后**（`evidence-r5/task-exit-cleanup.txt`、`real-task.json`）：关闭窗口 261 ms 退出（exit 0）；追踪的 3 个 PID（壳、sidecar、claude）`tasklist` 均不存在；按数据目录/项目目录定向扫描 0 条残留；pid 文件删除。
- **Codex 任务后**（`evidence-r5/exit-cleanup.json`、`task-exit-cleanup.txt`、`tasklist-images.txt`）：关闭窗口 239 ms 退出（exit 0）；追踪的 6 个 PID（壳、sidecar、任务期间采样到的 4 个 codex 相关进程）`tasklist` 均不存在；定向扫描 0 条残留；`LOOM.exe`/`codex.exe` 无运行实例。
- 20 次冷启动全部 `cleanupOk=true`（sidecar 退出、pid 文件删除）；relocation 运行后同样清理干净；最终交付构建冒烟（`final-smoke.json`）关闭后壳/sidecar 退出、pid 文件删除、0 残留。
- 口径说明：本机同时运行用户/Orca 的其它会话与进程，残留判断按本次桌面运行追踪的 PID 以及命令行含本次隔离数据目录/项目目录的进程，不误杀其它会话。

### 4.5 R5 功能验收：Codex UI + 原生文件夹选择 + 真实 Codex 任务（R5 新包实测）

证据：`evidence-r5/r5-ui.json`、`evidence-r5/codex-task.patch` 与截图 `01`–`12`。`measure.mjs --phase r5` 驱动真实便携版 UI：

| 检查 | 结果 | 证据 |
|---|---|---|
| 新建会话 Agent 选择列出两 agent | **PASS**：`claude-code`「Claude Code 可用」、`codex`「Codex 可用」，均可选；默认选中 Claude Code | `evidence-r5/07-agents-claude-codex.png`、`r5-ui.json.agents` |
| 点击 Codex 选中 | **PASS**：摘要 `Codex · Codex 沙箱：可写当前项目 · 默认（由 Codex 配置决定）`；权限档展示 Codex 沙箱（可写当前项目 / 只读 / 高级完全访问） | `08-agent-codex-selected.png`、`r5-ui.json.codexConfig` |
| 添加项目 →「选择文件夹…」真实原生弹窗 | **PASS**：弹出系统「选择文件夹」窗口（class `#32770`，960×540，`PrintWindow` 截图），标题栏/按钮为中文系统样式 | `03-native-folder-dialog.png`、`02-modal-picker-waiting.png` |
| 取消原生弹窗 | **PASS**：WM_CLOSE 后返回 `null`；路径框保持空、弹窗保持打开、无错误提示、按钮恢复「选择文件夹…」 | `04-after-cancel.png`、`r5-ui.json.picker.afterCancel` |
| 选中文件夹回填 + 添加项目 | **PASS**：选中 fixture 副本路径后只读路径框回填、复制按钮启用；提交后项目添加成功 | `05-picked-path-filled.png`、`06-project-added.png` |
| 真实 Codex 任务（fixture 副本，1 次真实调用） | **PASS**：`run_20261231043321_42078603`，状态 **succeeded**，耗时 **9.0 s**（thread `01a2ca5f-bda2-74b3-9a58-d8ad485facbd`）；事件：thinking 1 / file_edit 1 / message 1 / status 1；运行中时间线可见（`maxTimelineWhileRunning=2`，`10-codex-running.png`） | `10-codex-running.png`、`11-codex-completed.png`、`r5-ui.json.codexTask` |
| Codex diff / patch | **PASS**：UI「本轮改动」展开显示 `codex-note.txt +1 −0` 与 unified diff（`12-codex-diff.png`）；`/api/runs/:id/patch` 135 B，含 `codex-note.txt` 与 `hello from codex`；工作区文件实际写入 | `12-codex-diff.png`、`codex-task.patch`、`r5-ui.json.codexTask.patch` |
| R5-02 MCP 噪声过滤（真实运行） | **PASS**：本次真实 Codex 运行产生 4 行 MCP 噪声（1×WARN `codex_mcp_startup`、2×`node_repl`、1×`cua_repl` `tool="turn_ended"`）**未**进入 `events.jsonl` 的 raw 时间线（raw stderr = 0 条），全部落盘到 `artifacts/stderr-mcp-noise.log` | `r5-ui.json.codexTask.noiseLogLines`、`artifactFiles` |
| Claude Code 路径仍可用 | **PASS**：Agent 列表 Claude Code 可用（本次）；§4.3 真实 Claude 任务成功 | `07-agents-claude-codex.png`、§4.3 |
| 退出清理（壳/sidecar/codex） | **PASS**：见 §4.4 | `exit-cleanup.json` |

说明：真实 Codex 调用共 2 次（开发构建验证 1 次 + 最终源码构建 1 次，均成功；按「尽量 ≤2」控制）。首次运行耗时 27.3 s（含初始化/命令路径），最终构建本次 9.0 s。

**最终交付构建冒烟**（`evidence-r5/final-smoke.json`，不调用模型）：在交付 exe（`88a1a74a…`）上启动 → 添加项目弹窗 → 真实原生「选择文件夹」窗口（`13-final-native-folder-dialog.png`）取消无报错、选择 fixture 回填 → 添加项目成功 → 新建会话 Agent 列表显示 **Claude Code + Codex 均可用**（`14-final-agents-claude-codex.png`）→ 关闭后壳/sidecar 退出、pid 文件删除、无残留；`checks` 全 true。

**峰值内存（Codex 任务，同一进程树口径）**：18 个样本，界面进程树（此时含 Codex 子进程，`measure.mjs` 的 `splitAgent` 仅单独拆分 claude.exe 子树）私有工作集峰值 **228.9 MB** / 私有提交 567.6 MB。

### 4.6 其他健壮性（沿用旧构建证据，壳逻辑未变）

- 单实例：第二实例 29 ms 退出、聚焦已有窗口、不新增 sidecar（`evidence-r5/portable-relocation.json`）。
- 启动失败错误页：数据目录指向文件时显示「LOOM 无法启动」+ 具体原因（`evidence/error-window.json`、`evidence/07-error-window.png`）。
- 遗留清理：强杀壳后重启自动清理遗留 sidecar（`evidence/stale-cleanup.json`）。
- 拷贝到含空格/中文路径运行：`evidence-r5/portable-relocation.json`、`evidence-r5/08-portable-relocated.png`。

## 5. 验收结果（逐条，R5）

| 项 | 结果 | 证据 |
|---|---|---|
| a) 干净构建一次成功 + 溯源 | **PASS**：`node scripts/build-desktop.mjs --clean` 53.6 s 成功；自动生成 `SHA256SUMS.txt`（9,158 文件）、README 溯源段、`build-manifest.json`；源码 commit `16b08fc`（基于 main `cfc6792`） | `evidence-r5/build-timing.txt`、`build-manifest.json`、便携目录 `SHA256SUMS.txt` |
| b) 启动 exe 看到 LOOM UI（含 Codex + 选择文件夹 UI） | **PASS**：新包 UI 出现；Agent 选择列出 Claude Code + Codex；添加项目弹窗含「选择文件夹…」；最终交付 exe 冒烟复验通过；便携目录可 relocation 启动 | `evidence-r5/01-app-ready.png`、`07-agents-claude-codex.png`、`14-final-agents-claude-codex.png`、`01-add-project-modal.png`、`final-smoke.json`、`portable-relocation.json` |
| c) 原生文件夹选择（真实弹窗/取消/回填） | **PASS**：真实系统「选择文件夹」窗口弹出；取消返回 null 不报错；选择 fixture 回填并成功添加项目 | `03-native-folder-dialog.png`、`04-after-cancel.png`、`05-picked-path-filled.png`、`r5-ui.json` |
| d) 桌面内真实 Claude Code 小任务 + diff + 导出 patch | **PASS**：18.1 s succeeded；diff `slugify.py` +7 −1；导出下载 patch 504 B 与 API 一致 | `evidence-r5/02..06-*.png`、`real-task.json`、`real-task.patch` |
| e) 桌面内真实 Codex 小任务 + 流式时间线 + diff | **PASS**：9.0 s succeeded；时间线可见；diff `codex-note.txt` +1；patch 135 B；MCP 噪声过滤且诊断落盘 | `evidence-r5/10..12-*.png`、`codex-task.patch`、`r5-ui.json` |
| f) 退出后进程清理干净 | **PASS**：Claude 与 Codex 任务后壳/sidecar/agent 进程树全部退出（239/261 ms，exit 0），pid 文件删除，`tasklist` 无残留；20/20 冷启动清理 | `evidence-r5/task-exit-cleanup.txt`、`exit-cleanup.json`、`cold-start.json` |
| g) R5-02 Codex MCP 警告降噪 | **PASS**：窄匹配过滤 MCP 启动/收尾噪声→`artifacts/stderr-mcp-noise.log`（debug 环境变量可恢复 raw）；真错误仍进 raw；单测 3 项 + 真实运行验证 | `src/agents/codex.js`、`test/codex.test.js`、`experiments/shell/codex/README.md` |

测试：`node --test "test/*.test.js"` = **182 项 / 181 通过 / 1 旧 POSIX-only skip**（新增 3 项：MCP 噪声 handler + debug、fake Codex runner E2E）。main 基线 179 项。

## 6. 已知限制与未做项

- **无代码签名**：便携 exe 未签名，首次运行可能触发 SmartScreen；无自动更新、无版本校验。
- **WebView2 前置**：依赖系统 WebView2 Runtime（Win11 自带；Win10 缺失需安装）。
- **依赖本机 agent**：桌面包不携带 `claude.exe` / `codex`；AI 任务由用户本机已安装并登录的 Claude Code 与/或 Codex CLI 执行，缺失时 UI 如实显示不可用。`.env` 仅支持 `<数据目录>/.env`。
- **便携版无系统集成**：不写注册表、不建快捷方式、无托盘/协议/自启；卸载 = 删除文件夹（+ 可选删 `%USERPROFILE%\.loom`）。
- **单实例是全局的**（按 identifier）：同机不同路径的两份便携副本不能同时运行。
- **任务中退出**：关闭窗口直接杀进程树，任务不保留中间状态，无确认框。
- **NSIS 可选安装器**：配置与 `--installer` 入口保留但未构建/不交付。
- **性能测量范围**：单机单次采样；R5 空载只重测 60 s（5 分钟曲线沿用旧构建参考）；未测 GPU/显存、高 DPI/多显示器、并发/长任务；真实任务各只跑 1 个极小 fixture。
- **Windows x64 only**：未做 macOS/Linux/ARM64。
- **构建可复现性边界**：app/node 字节可复现；`LOOM.exe` 哈希随重建变化（链接时间戳）；完整文件清单以交付包 `SHA256SUMS.txt` 为准。
- **R5-02 过滤范围**：仅过滤已实测的两类 MCP 启动/收尾模板（`codex_mcp_startup` WARN、`codex_mcp::connection_manager` 的 `tool="turn_ended"` ERROR）；其它 `codex_mcp` 错误（如真实工具调用失败）仍进入 raw 时间线；诊断保留在 `artifacts/stderr-mcp-noise.log`，`LOOM_CODEX_DEBUG_STDERR=1` 可让噪声重新进时间线。
- 网页版 `start-loom.cmd` 行为不变；桌面版默认数据目录 `%USERPROFILE%\.loom`。

## 7. 文件清单

- `desktop/src-tauri/Cargo.toml` / `Cargo.lock` / `build.rs` / `tauri.conf.json` / `capabilities/default.json`
- `desktop/src-tauri/src/main.rs`、`desktop/src-tauri/frontend/index.html`、`desktop/src-tauri/icons/*`
- `desktop/licenses/NODE_LICENSE.txt`
- `scripts/build-desktop.mjs`（stage + `tauri build --no-bundle` + 组装 + SHA256SUMS/README 溯源/build-manifest）
- `src/agents/claude-sdk.js`、`src/agents/codex.js`（R5-02 MCP 噪声过滤 + 诊断 artifact）
- `test/desktop-static.test.js`、`test/claude-sdk.test.js`、`test/codex.test.js`
- `experiments/shell/desktop/{measure.mjs,scripts/native-folder-dialog.ps1,scripts/procsample.ps1,scripts/sampler.ps1,evidence-r5/,evidence/,README.md}`
- `experiments/shell/codex/README.md`（R5-02 说明）
- `docs/architecture/desktop-app.md`（本文件）
- `.gitignore`（`desktop/dist/`、`desktop/dist-portable/`、`desktop/src-tauri/target/`、`desktop/src-tauri/gen/`、`experiments/shell/desktop/work/`）
