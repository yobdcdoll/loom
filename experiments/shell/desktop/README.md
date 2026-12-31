# LOOM desktop (portable) — 实测与验收证据

日期：2026-12-31 ｜ 交付形态：**便携版本地 app**（`desktop/dist-portable/LOOM/`，双击 `LOOM.exe`，不构建/不交付安装包）
文档：`docs/architecture/desktop-app.md` ｜ 测量工具：`measure.mjs` ｜ `scripts/` 为 PowerShell 进程采样脚本 ｜ `evidence/` 为本目录所有原始产物

## 目录

- `scripts/procsample.ps1` — 单次进程表采样（qa 口径：`Win32_PerfFormattedData_PerfProc_Process.WorkingSetPrivate`、`Get-Process.PrivateMemorySize64`、CPU 时间；**不**相加 `WorkingSetSize`）
- `scripts/sampler.ps1` — 连续采样（~500ms–5s 间隔，JSONL）
- `measure.mjs` — CDP 驱动 WebView2 的测量/验收脚本：
  - `--phase cold --runs 20`：启动 `LOOM.exe` → ready 标记（PageLoadEvent::Finished）与 CDP 确认首屏可交互，每次关闭窗口并确认 node sidecar 退出
  - `--phase idle --idle-seconds 300`：空载私有工作集/私有提交 + CPU
  - `--phase task`：CDP 驱动真实 UI（添加项目 → 新建会话 → 真实 Claude Code 小任务 → diff/导出 patch），全程采样内存峰值并验证退出清理
  - `--phase error`：强制启动失败（数据目录是文件），验证错误窗口明确文案不白屏
  - `--phase stale`：强杀壳留下 pid/port 文件 + node sidecar，重启验证清理
  - `--phase relocate`：把便携目录拷到含空格/中文的路径后启动、第二实例聚焦、退出清理
- `work/` — 运行时临时数据（已 gitignore）
- `evidence/` — 结果 JSON、截图、补丁、退出后进程清单、卸载记录

## 复跑

```bash
# 构建便携版（干净=先删 dist/dist-portable/target）
node scripts/build-desktop.mjs --clean    # 冷构建
node scripts/build-desktop.mjs            # 热构建
# 测量（默认 exe = desktop/dist-portable/LOOM/LOOM.exe）
node experiments/shell/desktop/measure.mjs --phase cold --runs 20
node experiments/shell/desktop/measure.mjs --phase idle --idle-seconds 300
node experiments/shell/desktop/measure.mjs --phase task
node experiments/shell/desktop/measure.mjs --phase error
node experiments/shell/desktop/measure.mjs --phase stale
node experiments/shell/desktop/measure.mjs --phase relocate
```

## 证据索引（详见 `docs/architecture/desktop-app.md`）

| 文件 | 内容 |
|---|---|
| `evidence/build-timing.txt` | 冷暖构建耗时与便携目录体积（构建脚本输出；manifest 在 `desktop/dist-portable/build-manifest.json`，不入库） |
| `evidence/01-app-ready.png` | 便携版冷启动后首屏（LOOM UI） |
| `evidence/02-project-added.png`、`03-new-session-goal.png` | 桌面 app 内添加项目 / 新建会话填写目标 |
| `evidence/04-real-task-running.png`、`05-real-task-completed.png`、`06-real-task-diff.png` | 真实 Claude Code 小任务运行中 / 完成折叠视图 / 展开 diff |
| `evidence/real-task.patch`（及 `real-task-downloaded.patch` 如浏览器下载落地） | 真实任务 patch 留证 |
| `evidence/real-task.json`、`real-task-memory.json` | 真实任务状态、diff、导出记录、内存峰值与时间序列 |
| `evidence/cold-start.json` | 20 次冷启动逐次记录与统计 |
| `evidence/idle-memory.json` | 空载私有工作集/私有提交/CPU 统计与序列 |
| `evidence/task-exit-cleanup.txt` | 退出后 tasklist / 进程树清理证据 |
| `evidence/error-window.json` + `07-error-window.png` | 启动失败错误窗口 |
| `evidence/stale-cleanup.json` | 遗留进程清理 |
| `evidence/portable-relocation.json` + `08-portable-relocated.png` | 拷贝到含空格/中文路径运行 + 单实例 |
| `evidence/uninstall-test-install.json` | 早期测试安装的 NSIS 卸载验证（目录/快捷方式/注册表清空） |
| `evidence/env-and-default-datadir.json` | 默认数据目录 `%USERPROFILE%\.loom` 与 `.env` 注入（仅记录键数量、不泄漏值） |
