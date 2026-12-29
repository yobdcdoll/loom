# BATON Desktop 技术栈选项与代价（一页）

状态：D3 交付物之一，选项与量级估算；**壳已拍板为 Tauri 2 薄壳、核心语言留 TS/Node、Windows 优先（见 §E）**；性能目标待 D13–D14 实测校准。
日期：2026-12-29 · 作者：builder（同日补充：纳入 Rust 系方案；记录老板拍板）

前提：BATON 最终形态是高性能 desktop app；spike 阶段只做「本地进程 + 可嵌入」的后端与最小 Web UI，不做打包与桌面壳。

## 共同前提

- 后端（agent runtime、事件日志、工具执行）跑在本机进程；LLM 调用可走远端 API。
- 事件流通过可替换的 transport 暴露（本地 HTTP + SSE 起步，可换 stdio/IPC）。
- 只要 UI 是标准 Web 前端、后端是本地进程，壳选型就是可后置的双向门——这是 spike 阶段不做壳的理由。
- 下表的性能数字均为公开经验量级 **[估]**，不是本机实测；选型前应补同机 benchmark。

## A. 壳与 UI 选项总览

| 选项 | 壳 + UI | 打包体量 [估] | 冷启动 [估] | 常驻内存 [估] | 主要代价 |
|---|---|---|---|---|---|
| A1. Tauri 2（Rust 壳 + 系统 WebView） | Rust 壳 + Web 前端 | 壳 3–10 MB；带 Node sidecar 再 +40–90 MB；Rust core 内嵌约 +10–20 MB | 壳 0.2–1 s；+Node sidecar 0.1–0.5 s；+Rust core < 0.1 s | WebView 80–200 MB + core 10–80 MB ≈ 100–280 MB | 需 Rust 工具链与各平台 WebView 差异测试（WebKitGTK 兼容性坑）；sidecar 生命周期/签名打包；跨平台 CI 成本 |
| A2. Electron（Chromium + Node） | Chromium + Node 主进程 | 100–200 MB | 0.5–2 s（优化后 0.3–0.8 s） | 基线 150–300 MB，随 renderer 增长 | 体量和内存最大；但单语言（TS/JS）、打包/自动更新/崩溃上报成熟，迭代最快 |
| A3. 跨平台原生 UI（Flutter desktop / Compose Multiplatform） | 原生渲染 + 原生壳 | Flutter 20–40 MB | 0.2–0.8 s | 80–150 MB | 要重写 UI（非 Web 技术栈）或分平台维护；迭代较慢；性能上限好 |
| A4. PWA / 本地服务 + 浏览器 app 模式 | 浏览器渲染本地 Web UI | 0（仅后端） | 浏览器打开 0.5–1.5 s | 浏览器标签 100–200 MB + 后端 40–80 MB | 无托盘/自启动/系统集成，本地目录授权受限；零打包成本，将来可直接套 A1/A2 壳 |

## B. Rust 系方案对比（老板补充）

### B1. Tauri（Rust 壳 + Web 前端）
- 冷启动 / 内存 / 事件流延迟 [估]：壳 0.2–1 s（冷缓存偏 0.5–1 s）；内存 = WebView 80–200 MB + Rust core 10–40 MB；事件流走 WebView IPC/本地 SSE，单事件 ~1–10 ms，p95 可 < 50 ms。
- 开发成本与迭代速度：UI 保持 Web（热更新快、CSS/DevTools 成熟）；后端用 Rust 编译，改 core 的反馈在秒级到十秒级（增量编译视 crate 规模）；要同时维护 Rust + 前端两套工具链。
- 跨平台打包成熟度：中高。Tauri 2 支持 Win/macOS/Linux、签名与自动更新；Linux WebKitGTK 行为差异和 macOS notarization 需实测；单文件体量小是卖点。
- 生态与 debug 体验：插件生态（fs/shell/tray/updater）可用但比 Electron 小；UI 侧有完整 DevTools，Rust 侧靠 `tracing`/`tauri dev` 日志；跨 IPC 的问题定位要两边看。
- 团队上手门槛：中高。Rust 所有权/异步（tokio）有学习曲线；前端若已是 Web 栈则无额外成本。
- 与当前 spike 薄接口的兼容性：**兼容**。spike 后端若保持 JSON 事件 + 可替换 transport，Rust core 可直接内嵌进 Tauri 壳（去掉 Node sidecar），只需实现同一事件契约。

### B2. 纯 Rust 原生 UI（egui / iced / slint / GPUI）
- 冷启动 / 内存 / 事件流延迟 [估]：三者同进程，无 WebView 与 IPC——冷启动 0.1–0.5 s（slint/iced 偏 0.1–0.3 s，egui 0.2–0.5 s）；内存 20–120 MB（slint 最低 ~20–60 MB，iced 40–120 MB，egui 50–120 MB 视场景）；事件流延迟 < 1–5 ms。
- 开发成本与迭代速度：最高。所有控件（diff 视图、步骤卡、流式输出、中文输入法、滚动虚拟化）都要自己搭；没有 CSS/DevTools 式调试；egui 是即时模式，改 UI 快但复杂布局/文本编辑弱；iced 偏 Elm 架构、控件少；slint 有声明式 UI 语言（注意桌面端许可：GPL 或商业授权，需法务确认）；GPUI 是 Zed 的 GPU UI 框架，性能强但 API 变动大、文档少、生态小。**中文 IME 与无障碍**是 egui 等框架的已知弱项，需专项验证。
- 跨平台打包成熟度：中低。cargo-bundle / cargo-packager / cargo-dist 可用，但签名、notarization、安装器体验不如 Electron/Tauri 成熟，需自测各平台。
- 生态与 debug 体验：纯 Rust 单进程，cargo/clippy/tracing 调试体验好；但 UI 组件生态小、第三方控件少，遇到渲染/IME 问题可求助资料少。
- 团队上手门槛：高。要同时会 Rust 和所选 UI 框架，且框架本身在快速演进。
- 与当前 spike 薄接口的兼容性：**兼容**。Rust core 直接进程内调用（channel），无 transport 开销；事件模型可直接用 Rust 类型实现。

### B3. Rust core/runtime + 任意前端/壳
- 形态：Rust 写核心（run 状态机、事件日志、工具执行、LLM 客户端），以库 + JSON 事件契约暴露；前端可为 Tauri WebView、Electron、原生 UI（FFI）或浏览器 PWA；core 可作为子进程（stdio/SSE）或 `napi` 插件嵌入。
- 冷启动 / 内存 / 事件流延迟 [估]：core 本体冷启动 5–30 ms、内存 10–40 MB（tokio + reqwest + serde）；端到端取决于壳：+Tauri ≈ 0.3–1 s / 100–250 MB，+原生 UI ≈ 0.2–0.5 s / 30–120 MB，+Electron ≈ 0.5–2 s / 150–300 MB。进程内 channel < 1 ms，本地 SSE/stdio ~1–10 ms，p95 < 50 ms。
- 开发成本与迭代速度：core 逻辑（状态机 + JSON + HTTP/SSE 客户端）不算重，tokio/serde/reqwest 都成熟；但 Rust 编译反馈慢于 TS。LLM/MCP 的官方 Rust SDK 成熟度低于 TS/Python（Anthropic 官方 SDK 以 TS/Python 为主；MCP 有 `rmcp`），不过 LLM API 就是 HTTP+SSE，手写不重。
- 跨平台打包成熟度：core 是单个静态二进制，好打包；跨平台发布可用 cargo-dist；复杂度在壳那一侧。
- 生态与 debug 体验：cargo/clippy/tracing 体验一流；但 LLM 应用生态（SDK、示例、社区）以 TS/Python 为主，遇问题要自己看 HTTP 层。
- 团队上手门槛：中高（Rust）；团队当前 Rust 熟练度未知，需 lead 确认。
- 与当前 spike 薄接口的兼容性：**兼容的前提是契约先定**。spike 的薄接口如果就是「JSON 事件 + 命令/订阅 transport」，Rust core 实现同一契约即可替换；代价是从 Node 迁到 Rust 要重写 core（估 1–2 周，有测试和契约兜底）。若打算走 Rust core，越早切越省：D4 之后 Node 上的 LLM/工具代码会越写越多。

## C. 一句话对比（不做结论，只给判断依据）

| 维度 | Tauri（B1） | 纯 Rust UI（B2） | Rust core + 任意壳（B3） | Electron（A2） |
|---|---|---|---|---|
| 冷启动/内存上限 | 好（WebView 是下限） | 最好 | 取决于壳 | 最差 |
| 开发/迭代速度 | 中 | 慢 | 中（core 慢、UI 可快） | 最快 |
| 打包成熟度 | 中高 | 中低 | core 好 / 壳另算 | 最高 |
| 生态与 debug | 中 | 低–中 | 中 | 高 |
| 上手门槛 | 中高 | 高 | 中高 | 低 |

需要老板/lead 拍板：**核心语言现在定还是 D6 之后定**。如果倾向 Rust core，D4 前切换成本最低（现在只有 D1–D3 的模型与 CLI）；如果先看 D6 demo 数据，则 Node 继续，契约文档作为将来重写的依据。

## D. 性能目标（以 `docs/experience.md` 为单一事实源）

以下数值直接对齐 `docs/experience.md`「桌面性能原则与预算」（建议值，待 v0 spike 实测验证）；本文件不另立口径。

| 指标 | 体验要求 | 建议值（与 experience.md 一致） | 测量方法 |
|---|---|---|---|
| 冷启动 | 双击到可输入目标 | 冷启动 ≤ 1.5 s；热启动（已常驻）≤ 0.5 s | 桌面壳重复启动 20 次取中位数与 P90 |
| 内存 / 资源占用 | 待机不占资源，跑任务不拖垮机器 | 空载常驻 ≤ 300 MB；单 C1 任务执行中界面进程 ≤ 800 MB（测试/构建子进程另计）；无任务 CPU 空闲 < 1% | 任务管理器/进程树采样，空载 5 分钟、任务全程各记峰值 |
| 操作响应 | 每次点击/按键立即有反馈 | 点击或按键 → 界面反馈 ≤ 100 ms；切换/打开历史任务（1000 条内）≤ 200 ms | 录制交互时间线 |
| 事件流延迟 | agent 每步进展实时上屏 | 步骤事件产生到界面显示：P50 ≤ 200 ms，P95 ≤ 500 ms；断线恢复后 2 s 内补齐漏掉事件 | 埋点对比事件时间戳与渲染时间戳 |
| 本地目录访问 | 目录直读、diff 秒开 | 选目录后 ≤ 1 s 开始读取；≤ 500 文件 / 1 万行 diff 渲染 ≤ 300 ms | 500 文件 / 1 万行样本仓库 |

**与本文早期草稿的差异（已按 experience.md 修正，旧值作废）**：
- 冷启动：旧提案 1.0 s / 2.0 s → 现行 1.5 s（冷）/ 0.5 s（热）。
- 空载内存：旧提案 150 MB / 250 MB → 现行 300 MB；新增单任务执行中界面进程 ≤ 800 MB、无任务 CPU 空闲 < 1%。
- 事件流延迟：旧提案 p95 ≤ 100 ms / 250 ms → 现行 P50 ≤ 200 ms、P95 ≤ 500 ms；新增断线恢复 2 s 补齐。
- 新增：操作响应（≤ 100 ms / 切换 ≤ 200 ms）、本地目录访问（≤ 1 s 开始读取 / diff ≤ 300 ms）。
- 保留的测量项（experience.md 未列，仅作 spike 内核实测）：事件写入开销 ≤ 5 ms/条、1k 事件回放 ≤ 1 s。

### D13–D14 测量版（≤ 1 天，老板补充）

Tauri 2 空壳包现有 Web UI + Node sidecar，只出数据不做架构承诺：
- 冷启动：20 次取中位数与 P90；
- 空载 RSS：进程树（壳 + WebView + sidecar）汇总；
- 安装包体积；
- 事件流延迟：1k 事件下的 P50 / P95（与 experience.md 同口径）。

## E. 待拍单向门与拍板记录

### 已拍板（2026-12-29，老板）

- **desktop 壳：先用 Tauri 2 薄壳**——Rust 只做薄壳，UI 用 Web 前端，内核先用 Node sidecar；**Electron 留作书面预案**；**不做纯 Rust 原生 UI**。D13–D14 的 Tauri 2 空壳 + Node sidecar 实测按此执行。
- **核心语言：留 TS/Node**（D14 后按实测触发线决定是否热点模块增量 Rust 化；D4 前不切 Rust）。
- **首发平台：Windows 优先**，macOS 后续。

### 仍待拍

1. run/task/event 核心数据模型与对外契约；
2. runtime 选型：自研 vs SDK vs 薄接口；~~核心语言（TS vs Rust）~~ → 已拍：留 TS/Node，D14 后按实测触发线再定是否热点模块增量 Rust 化；
3. 多 bot 协作拓扑（中心化 vs 黑板 vs 分层）及是否引入跨厂商协议；
4. connector 接入路线：MCP vs 自研 vs 托管平台；
5. ~~desktop 壳选型~~ → 已拍：Tauri 2 薄壳（Electron 书面预案；不做纯 Rust 原生 UI）；性能目标口径以 `docs/experience.md` 为准（建议值，待 D13–D14 实测校准）；
6. 壳与后端进程模型 → 已拍：Tauri 2 薄壳 + Node sidecar；事件传输细节（HTTP+SSE vs stdio vs IPC）随 D4–D6 落地验证。

## F. 证据边界

- 体量/冷启动/内存/延迟为量级估算，未实测；需在选型前用同机 benchmark 校准。
- 不构成架构决策。
