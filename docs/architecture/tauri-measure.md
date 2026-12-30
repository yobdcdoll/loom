# Tauri 2 空壳测量版结果（D13–D14，≤1 天测量版）

状态：**只出数据，不做架构承诺**。测量版位于 `experiments/tauri-measure/`，不接入产品代码、不被 Node 内核依赖；性能口径以 `docs/experience.md` 为单一事实源（下表中的“预算”列即该文档「桌面性能原则与预算」建议值）。
原始数据：`experiments/tauri-measure/results.json`、`event-latency-samples.json`；复跑：`node experiments/tauri-measure/measure.mjs --phase all --runs 20 --idle-seconds 60`。

## 构型与构建

- Rust 薄壳（Tauri `2.13.1`，wry `0.58.2`，系统 WebView2 `159.0.4402.78`）：启动时选空闲端口、`spawn` Node sidecar（`node bin/baton.js serve --provider scripted --port <port> --data-dir %TEMP%/baton-tauri-measure-data`），等端口就绪后在 `WebviewUrl::External` 打开 `http://127.0.0.1:<port>/`（现有 BATON Web UI）；退出/窗口销毁时 kill sidecar（`src-tauri/src/main.rs`）。`--ready-file` 在 WebView2 `PageLoadEvent::Finished` 时写就绪标记（含 epoch ms、sidecar 就绪耗时、pid）。
- 构建：`cargo build --release`（Rust 1.101.0、MSVC BuildTools 14.44、rsproxy 镜像），产物 `experiments/tauri-measure/src-tauri/target/release/baton-tauri-measure.exe`（**6.87 MB**）。**未做 NSIS 安装包**：`bundle.active=false`，测量版以 portable exe 形式运行（需要本机 Node 24；若要做成便携目录需另带 `node.exe`，见体积）。首次全量依赖编译约数分钟，增量重建 ~10s。构建成功后 20 次启动全部清理干净（exe + sidecar pid 树均退出，`cleanupOk=true`）。
- 说明：为做 1k 事件延迟探针，壳仅在设置 `BATON_TAURI_CDP_PORT` 时给 WebView2 附加 `--remote-debugging-port=<port>`（测量用；默认不开启）。sidecar 可用 `BATON_TAURI_SCRIPT` 指向测量用 scripted 脚本。

## 测量结果与预算对照（本机：Windows 11 10.0.26300、Ryzen 7 9800X3D 16 逻辑核、Node 24.22.3）

| 指标 | 实测 | experience.md 预算（建议值） | 对照 / 口径 |
|---|---|---|---|
| **冷启动** 启动 exe → 首屏可输入目标 | 20 次：**median 757 ms / P90 760.1 ms**（min 748、max 770、mean 756.25）；首跑 770 ms；第 2–20 次暖缓存重启 median 757 / P90 760 ms；sidecar 就绪约 504–517 ms | 冷启动 ≤ 1.5 s | **达标**（约为预算一半）。口径：harness spawn exe → shell 写完 `readyEpochMs`（WebView2 load Finished；module 脚本已执行、表单输入框存在可交互），含进程创建 + Node sidecar 启动 + 页面加载；每次 `taskkill /T /F` 杀 exe 与 sidecar 进程树后再启动下一次 |
| **热启动**（常驻后二次打开） | **未测 / 不适用**：本测量壳是单窗口、无托盘常驻、无复用 sidecar 的 hot-start 路径；上表“暖缓存重启”仍是全新进程树（只省 OS 文件缓存），不等同热启动 | 热启动 ≤ 0.5 s | N/A（需要常驻进程模型，待壳/后端进程模型拍板后测） |
| **空载内存**（空闲 60 s 后进程树） | **双口径并列（qa 终验交叉核对，2026-12-29）**：① 各进程 `WorkingSetSize` 直接相加 **442.2 MB**（WebView2 ×6 = 361.6 MB、node 49.0 MB、壳 23.8 MB、conhost 7.8 MB；t5s 431.7 → t30s 441.8 → t60s 442.2 MB 平稳）——**此口径含跨进程重复计入的共享页（WebView2 多进程共享 DLL/共享段），不能当作物理内存占用或预算口径**；② 同进程树私有工作集合计 **113.3 MB**、私有提交合计 **188.9 MB**（qa 同机同窗口独立实测，任务管理器「内存」列同类口径） | 空载常驻 ≤ 300 MB（口径待 `experience.md` 定义） | **按私有工作集/私有提交口径均在 300 MB 预算内（38% / 63%）；「WorkingSet 合计超预算 +47%」不成立**。60 s 采样（非 5 分钟）；未做 WebView2 参数调优；真实任务内存峰值（≤800 MB 预算）未测 |
| **无任务 CPU 空闲** | t5s→t60s 55.3 s 窗口内进程树 CPU 合计 78 ms：**0.141%（单核口径）/ 0.009%（16 核整机口径）** | < 1% | **达标**（两种口径均 <1%） |
| **体积** | 便携 exe **6.87 MB**（7,201,280 B，前端 dist 占位嵌入可忽略）；若随包携带 `node.exe`：便携目录约 **96.67 MB**（node 89.59 MB + exe 6.87 MB + 服务端 JS 212 KB；**尺寸估算，不是已验证的自包含发行包**）；WebView2 运行时由 OS 提供（159.0.4402.78，不计入）；**无 NSIS 安装包** | 无硬预算（参考桌面栈选项量级） | 6.87 MB 仅含薄壳；实际“免装 Node”的便携包约 97 MB（估算）。NSIS 安装包需 `tauri-cli` 打包，本轮未做 |
| **事件流延迟**（1k+ 事件突发） | 一次 scripted run：**1111 个事件**（222 步；UI 收到 1111 条 EventSource 消息，渲染 667 条时间线项）。`event.ts → DOM 渲染 ts`：**P50 167 ms、P90 192 ms、P95 199.7 ms、P99 208 ms**（min 107、max 211、mean 170.48）。客户端 `收到帧 → DOM 渲染`：P50 0 ms、P95 1 ms | 事件流延迟 P50 ≤ 200 ms、P95 ≤ 500 ms；断线恢复 2 s 内补齐 | **达标**（该突发口径下）；但注意 ~170 ms 主要来自 1111 事件在 ~0.3 s 内涌出时 WebView2/EventSource 的排队与主线程渲染积压，`recv→render` 仅 0–1 ms；不代表常规慢节奏步骤的端到端延迟。口径：真实 Tauri WebView2 窗口 + CDP 注入 observer（包装 `EventSource` message、MutationObserver 监听 `#timeline`），通过真实 UI 表单点「开始」触发 run；只统计 UI 实际渲染的 667 条（UI 有意跳过 step.finished/tool.called/workspace.changed/run.finished/run.failed/run.cancelled/budget.exceeded）。断线重连 2 s 未在 Tauri 壳内测 |
| 点击反馈 ≤100 ms / 历史切换 ≤200 ms | 未在 Tauri 壳内单独测（浏览器自动化走查中历史重开约 200 ms，仅参考） | ≤ 100 ms / ≤ 200 ms | N/A（需交互埋点/录屏时间线） |
| 本地目录读取 ≤1 s / 1 万行 diff ≤300 ms | 未测（本轮 C1 任务为小 fixture） | ≤ 1 s / ≤ 300 ms | N/A |

## 结论与建议（供 lead 参考，不做选型决定）

- **冷启动（757 ms）与空闲 CPU（0.01–0.14%）明显达标**；**空载内存按私有工作集 113 MB / 私有提交 189 MB 在 300 MB 预算内**。早期「WorkingSetSize 直接相加 442 MB 超预算 +47%」的口径不成立（共享页被 WebView2 多进程重复计数），已按 qa 终验更正，不能据此下「超预算」或换壳结论。下一步：请 `experience.md` 明确「空载常驻」口径（建议进程树空闲 5 分钟私有工作集的中位数/P90 并同时报告私有提交），再补 5 分钟稳定值与真实任务内存峰值（≤800 MB 预算）。本次数据只说明「薄壳 + Node sidecar + WebView2」这一组合的测量量级，不构成最终选型结论。
- 事件流延迟在 **1k 事件突发**下 P50 167 ms / P95 200 ms，预算内；`recv→render` 0–1 ms 说明瓶颈主要在突发排队而非渲染本身。断线补齐与常规步骤延迟需在 D10+ 真实任务里补测。
- 体积：exe 6.87 MB 很轻；但 Node sidecar 是重项（+89.6 MB），与“Rust core 替换 Node sidecar 可减重”的判断一致（待核心语言/切换时机拍板）。
- 测量限制：20 次冷启动在同一登录会话内（仅首跑冷文件缓存）；空闲内存为 60 s 采样而非 5 分钟；早期 WorkingSetSize 直接相加口径已由 qa 交叉核对更正为私有工作集/私有提交双口径（见上表）；WebView2 子进程按 exe/sidecar pid 祖先树归属；Node 子进程伴随一个 `conhost.exe`；未测 GPU/显存、安装器、签名、真实 LLM 任务下的内存峰值。

## 复跑

```bash
export PATH="$HOME/.cargo/bin:$PATH"
# 1) 构建（测量版，不接入产品代码）
cd experiments/tauri-measure/src-tauri && cargo build --release && cd ..
# 2) 测量（size / cold x20 / idle 60s / 1k latency）
node experiments/tauri-measure/measure.mjs --phase all --runs 20 --idle-seconds 60
# 3) 只重跑某一阶段
node experiments/tauri-measure/measure.mjs --phase cold --runs 20
node experiments/tauri-measure/measure.mjs --phase rss --idle-seconds 60
node experiments/tauri-measure/measure.mjs --phase latency
```
输出覆盖 `experiments/tauri-measure/results.json` 与 `event-latency-samples.json`。`src-tauri/target/`、`release/`、`measure-temp/` 已在 `.gitignore` 中（构建产物与临时 ready 文件不入库）；脚本需本机有 Node 24、Rust/MSVC、WebView2。
