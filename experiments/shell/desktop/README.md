# LOOM desktop (portable) — 实测与验收证据

日期：2026-12-31 ｜ 交付形态：**便携版本地 app**（`desktop/dist-portable/LOOM/`，双击 `LOOM.exe`，不构建/不交付安装包）
文档：`docs/architecture/desktop-app.md` ｜ 测量工具：`measure.mjs` ｜ `scripts/` 为 PowerShell 进程采样 / 原生对话框驱动脚本

## 目录

- `evidence-r5/` — **R5 重建包（含 Codex + 原生选择文件夹 + R5-02 降噪）的最终实测证据**（2026-12-31 12:29 冷构建，源码 commit `16b08fc`，基于 main `cfc6792`）
- `evidence/` — R5 之前（10:45 旧构建）的历史证据，保留作对照；旧包缺 Codex 与「选择文件夹…」UI，已被 `evidence-r5/` 取代
- `scripts/procsample.ps1` — 单次进程表采样（qa 口径：`Win32_PerfFormattedData_PerfProc_Process.WorkingSetPrivate`、`Get-Process.PrivateMemorySize64`、CPU 时间；**不**相加 `WorkingSetSize`）
- `scripts/sampler.ps1` — 连续采样（~500ms–5s 间隔，JSONL；cmdline 捕获含 node/claude/codex/loom/msedgewebview/conhost）
- `scripts/native-folder-dialog.ps1` — 驱动 Tauri 原生「选择文件夹」窗口（`#32770`）：wait / screenshot（`PrintWindow`）/ set 文件夹编辑框（id 1152）+ 点「选择文件夹」（id 1）/ cancel（`WM_CLOSE`）/ list
- `measure.mjs` — CDP 驱动 WebView2 的测量/验收脚本（`--out-dir evidence-r5` 指定输出目录）：
  - `--phase cold --runs 20`：启动 `LOOM.exe` → ready 标记与 CDP 确认首屏可交互，每次关闭并确认 sidecar 退出
  - `--phase idle --idle-seconds 300`：空载私有工作集/私有提交 + CPU
  - `--phase task`：CDP 驱动真实 UI（添加项目 → 新建会话 → 真实 Claude Code 小任务 → diff/导出 patch），峰值内存 + 退出清理
  - `--phase r5`：R5 验收——添加项目弹窗 →「选择文件夹…」真实原生窗口（取消/选择回填）→ Agent 列表含 Claude Code + Codex → 选 Codex → 真实 Codex 小任务（流式时间线/diff/patch/MCP 噪声过滤）→ 退出清理校验
  - `--phase error`：强制启动失败，验证错误窗口明确文案不白屏
  - `--phase stale`：强杀壳留下 pid/port 文件 + node sidecar，重启验证清理
  - `--phase relocate`：便携目录拷到含空格/中文路径后启动、第二实例聚焦、退出清理
  - `--phase env`：默认数据目录 `%USERPROFILE%\.loom` 与 `.env` 注入（只记录键数量）
- `work/` — 运行时临时数据（已 gitignore）

## 复跑（R5 包）

```bash
# 构建便携版（干净=先删 dist/dist-portable/target）；自动生成 SHA256SUMS.txt + README 溯源 + build-manifest.json
node scripts/build-desktop.mjs --clean    # 冷构建（本机 ~54 s）
node scripts/build-desktop.mjs            # 热构建（~21 s）
# 测量（默认 exe = desktop/dist-portable/LOOM/LOOM.exe；R5 证据写到 evidence-r5）
node experiments/shell/desktop/measure.mjs --phase cold --runs 20 --out-dir evidence-r5
node experiments/shell/desktop/measure.mjs --phase idle --idle-seconds 300 --out-dir evidence-r5
node experiments/shell/desktop/measure.mjs --phase task --out-dir evidence-r5
node experiments/shell/desktop/measure.mjs --phase r5 --out-dir evidence-r5
node experiments/shell/desktop/measure.mjs --phase relocate --out-dir evidence-r5
node experiments/shell/desktop/measure.mjs --phase error --out-dir evidence-r5
node experiments/shell/desktop/measure.mjs --phase stale --out-dir evidence-r5
```

注：`--phase r5` 与 `--phase task` 会真实调用一次本机 Codex / Claude Code（使用 fixture 副本，不碰 `fixtures/` 原目录）。

## R5 证据索引（`evidence-r5/`，详见 `docs/architecture/desktop-app.md`）

| 文件 | 内容 |
|---|---|
| `build-timing.txt`、`build-manifest.json` | R5 冷构建耗时、commit/时间/体积/关键文件 SHA-256、treeSha256 |
| `01-app-ready.png` | R5 新包冷启动首屏 |
| `01-add-project-modal.png`、`02-modal-picker-waiting.png`、`03-native-folder-dialog.png` | 添加项目弹窗 → 点击「选择文件夹…」等待 → 真实系统「选择文件夹」原生窗口（`#32770`） |
| `04-after-cancel.png`、`05-picked-path-filled.png`、`06-project-added.png` | 原生弹窗取消（返回 null 不报错）→ 选中回填 → 添加项目成功 |
| `07-agents-claude-codex.png`、`08-agent-codex-selected.png` | 新建会话 Agent 列表（Claude Code / Codex 均可用）→ 选中 Codex |
| `09-codex-goal.png`、`10-codex-running.png`、`11-codex-completed.png`、`12-codex-diff.png` | Codex 真实小任务目标 / 运行中流式时间线 / 完成 / diff（`codex-note.txt` +1） |
| `codex-task.patch` | Codex 真实任务 patch（135 B，git unified diff） |
| `r5-ui.json` | R5 UI/Codex/原生弹窗/清理逐项检查（`checks` 全 true、`pass:true`） |
| `02-project-added.png`、`03-new-session-goal.png`、`04-real-task-running.png`、`05-real-task-completed.png`、`06-real-task-diff.png` | 真实 Claude Code 小任务（`--phase task`）运行中 / 完成 / diff |
| `real-task.patch`、`real-task-downloaded.patch`、`real-task.json`、`real-task-memory.json` | Claude 真实任务 patch（504 B）、导出下载、状态/耗时/峰值内存 |
| `cold-start.json` | 20 次冷启动逐次记录与统计（ready/interactive/sidecar 就绪） |
| `idle-memory.json` | 60 s 空载私有工作集/私有提交/CPU |
| `exit-cleanup.json`、`task-exit-cleanup.txt`、`tasklist-images.txt` | Codex 任务后退出清理；Claude 任务后清理；LOOM.exe/codex.exe tasklist |
| `portable-relocation.json`、`08-portable-relocated.png` | 含空格/中文路径启动 + 单实例 |
| `final-smoke.json`、`13-final-native-folder-dialog.png`、`14-final-agents-claude-codex.png` | **最终交付构建**（`de9c2b6`，exe `88a1a74a…`）冒烟：原生文件夹窗口（取消/选择回填）+ Agent 列表 Claude Code & Codex 可用 + 退出清理（不调用模型） |

## 旧证据索引（`evidence/`，R5 之前历史，仅供参考）

| 文件 | 内容 |
|---|---|
| `build-timing.txt` | 早期构建耗时与体积 |
| `01-app-ready.png` … `08-portable-relocated.png` | 早期构建 UI / 任务 / 错误窗 / relocation 截图 |
| `real-task.patch`、`real-task-downloaded.patch`、`real-task.json`、`real-task-memory.json` | 早期构建 Claude 任务（18.5 s） |
| `cold-start.json`、`idle-memory.json`、`idle-memory-300s.json` | 早期构建冷启动/空载（含 5 分钟扩展轮） |
| `task-exit-cleanup.txt`、`stale-cleanup.json`、`error-window.json`、`portable-relocation.json`、`env-and-default-datadir.json`、`uninstall-test-install.json` | 旧构建清理/健壮性/卸载记录 |
