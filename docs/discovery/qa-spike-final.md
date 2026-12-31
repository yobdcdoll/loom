# BATON spike 终验（commit 45fb9f6，D13–D14）

- 验收人：qa（独立验收）
- 日期：2026-12-29
- 对象：分支 `yobdcdoll/baton-spike-d1d3`，**commit `45fb9f6`**（D13–D14 Tauri 2 测量版 + `docs/architecture/spike-report.md`）
- 依据：`docs/discovery/qa-c1-acceptance.md`、`docs/discovery/qa-d10-d12-acceptance.md`、`docs/experience.md`（v0，主工作区未跟踪文件）、`docs/architecture/spike-report.md`、`docs/architecture/tauri-measure.md`
- 方式：`git archive 45fb9f6` 干净导出至 `chat-scratch/.../qa-45fb9f6`，未触碰 builder 工作区；副本内独立跑测试/实验、独立 `cargo build --release` 重建 Tauri 测量 exe 并重跑 size/cold/RSS/latency 四阶段；另写独立脚本测量进程树 WorkingSet、私有工作集与私有提交，交叉核对 RSS 口径。
- 证据分级：复跑/哈希/脚本审计/实测 = 实测；报告/文档内容 = 走读；真实 LLM 外部网关调用本身仍为 **unknown**（无网关侧日志）。

---

## 0. Spike 收口独立结论（先看这段）

1. **C1 状态：未达正式 PASS（延续 `qa-d10-d12-acceptance.md`）；可作为「技术 spike 有条件收口」。**
   - 已有硬证据：112/112 测试、`run-all.mjs` 6 脚本全过；真实 LLM 三样本 2 成功（py-slugify、node-cart 红转绿，patch 可重放、HEAD 未变）+ 1 失败如实保留（py-duration `budget_exceeded(20 步)`，多写 `out.txt`）；证据链自洽且独立 clean replay 一致；脚本化 CLI/Web 演示与 13 张截图/9.3s 录屏真实可看。
   - 未闭合：A1（2/3 真实成功）、A4（残余 + `out.txt` 越允许清单）、A5（残余）、A6（无真人/真实 UI 埋点）、A7（无真实 LLM UI T0/T1 录屏）、M2/M3（真实 LLM UI 未走查；experience.md 多项未实现）、E1（缺真实 LLM UI 录屏、估算费用、baseline 前 git 元数据）。
2. **文档闸门仍未开**：`docs/problem.md`、`docs/experience.md`、`docs/metrics.md` **仍不在 commit 45fb9f6 内**（仅主工作区未跟踪文件）。按 `qa-c1-acceptance.md` §8，正式 PASS 不成立；spike 收口材料可以，正式验收不行。
3. **Tauri 测量可信度**：
   - 冷启动、1k 事件延迟、空闲 CPU **qa 独立重建并复跑，数值复现、可信**（详见 §2）。
   - 空载内存**数据本身可复现（WS 合计 438.9–442.2 MB）**，但「超 300 MB 预算 +47%」的结论**口径不成立**：builder 用的是 `Win32_Process.WorkingSetSize` 跨进程直接相加，共享页被多个 WebView2 进程重复计数；qa 实测同树**私有工作集合计 113.3 MB、私有提交合计 188.9 MB，均低于 300 MB 预算**。这是**度量口径误导**，不是数据造假；报告必须改口径后才能作为「超预算」结论。
   - 测量范围仍有限（且报告已如实列出大部分）：未测热启动、真实任务内存峰值、点击/历史/diff 延迟、断线 2s 补齐、NSIS 安装包/签名/自动更新；「带 node.exe 便携目录 96.67MB」是尺寸估算，不是已验证的自包含发行包（见 §2.4）。
4. **报告准确性**：`spike-report.md` 对 C1 失败/残余/缺口总体**诚实、无粉饰**；需修正/降级两处表述：① 空载 RSS「超预算 +47%」；② 便携包体积表述。另 M1 仍写「待人工评审」未吸收 qa 已完成的 diff 评审（轻微过时）。

---

## 1. 独立复跑结果（45fb9f6 导出副本）

| 项 | 结果 |
|---|---|
| `node --test "test/*.test.js"` | **112 / 112 pass，0 fail**（5.38s） |
| `node experiments/d4-pre/run-all.mjs` | **6 脚本全过 exit 0**（c1-drill、clean-replay、analyze、三边界） |
| `cargo build --release`（干净导出、离线缓存） | **成功**，45.9s；产物 `baton-tauri-measure.exe` **7,201,280 B = 6.87 MB**，与证据逐字节大小一致 |
| `measure.mjs --phase size` | exe **6.87 MB** / 带 node.exe 便携目录 **96.67 MB**（与证据一致） |
| `measure.mjs --phase cold --runs 20` | min 748 / max **847** / mean 759.8 / **median 755 ms** / P90 760.2 / P95 766.3；首跑 847 ms（builder 770）；runs 2–20 median 755 / P90 760（builder 757 / 760）→ **可达标（≤1.5s）**，数值可复现 |
| `measure.mjs --phase rss --idle-seconds 60` | WS 合计 **438.9 MB**（t5 428.5 → t60 438.9；WebView2×6 358.8 + node 48.5 + 壳 23.8 + conhost 7.8）；CPU 0.481% 单核 / 0.03% 整机（builder 442.2 MB / 0.141% / 0.009%）→ **数据量级可复现，CPU 均 <1% 达标** |
| `measure.mjs --phase latency` | 1111 事件 / 渲染 667；**median 167 ms / P90 195.4 / P95 203 / P99 213**（builder 167 / 192 / 199.7 / 208）→ **达标（≤200 / ≤500），数值可复现** |
| 原始样本重算 | 由 `results.json`/`event-latency-samples.json` 重算 cold/latency 统计与报告一致；latency 每条 `latencyMs=renderTs-eventTs` 零误差、seq 严格递增、eventTs 单调；RSS 9 个 PID 唯一（无同 PID 重复计入） |

---

## 2. Tauri 测量深度核查（重点：空载内存口径）

### 2.1 进程树计数本身：**没有重复计 PID**，但**共享内存被重复计**
- `measure.mjs` 的 `treeOf([exePid, sidecarPid], all)` 用 BFS + `seen` 去重；root 为壳 exe + Node sidecar（sidecar 本身也是壳的子进程），9 个进程 PID 两两唯一（`msedgewebview2 ×6、node ×1、壳 ×1、conhost ×1`）。**不存在同一进程被算两次。**
- 问题在 `summarizeTree` 把每个进程的 `Win32_Process.WorkingSetSize` 直接相加。Working Set 包含**共享页**（WebView2 多进程共享的 DLL、共享内存、浏览器共享段），同一物理页会在多个进程的 Working Set 中各算一遍。WebView2 的 6 个进程（browser/GPU/renderer/utility/crashpad 等）共享量很大，直接相加会显著虚高。
- qa 在同一测量 exe、同一 60s 空闲窗口下，用独立脚本对同一进程树同时取：① CIM `WorkingSetSize`（builder 用的指标）② `Win32_PerfFormattedData_PerfProc_Process.WorkingSetPrivate`（私有工作集，Windows 任务管理器「内存」列的同类口径）③ `Get-Process.PrivateMemorySize64`（私有提交字节）：

| 进程 | WorkingSetSize (RSS) | 私有工作集 (Private WS) | 私有提交 (Private Bytes) |
|---|---|---|---|
| msedgewebview2 ×6 合计 | 360.3 MB | 89.9 MB | 156.9 MB |
| node.exe | 49.2 MB | 19.5 MB | 26.9 MB |
| baton-tauri-measure.exe | 23.8 MB | 2.9 MB | 3.9 MB |
| conhost.exe | 7.8 MB | 0.8 MB | 1.2 MB |
| **合计** | **441.5 MB** | **113.3 MB** | **188.9 MB** |

（qa 60s 独立实测，2026-12-29；6s 短测同向：WS 428.5 MB / private WS 109.5 MB。）

- **结论**：`442.2 MB` 不是「应用占用约 442 MB 物理内存」的可靠近似，而是「各进程工作集之和」，其中约 320+ MB 是跨进程重复计入的共享页。按 Windows 用户/任务管理器通常理解的私有工作集口径，**空载约 113 MB（300 MB 预算的 38%）；按私有提交约 189 MB（63%），两者都在预算内**。
- **需要说清的边界**：私有工作集也不等于「唯一物理内存占用」（未计压缩内存/共享页），但它是 experience.md「空载常驻内存」最贴近用户感知和任务管理器的口径；无论取私有 WS 还是私有提交，当前数据都**不支持**「超 300 MB +47%」的结论。Windows 也没有一个官方单数指标叫「进程树 RSS」；把 RSS 求和当预算口径需在 experience.md 明确定义，否则不能直接用 300 MB 去比。

### 2.2 冷启动口径
- 口径：`spawn exe → Rust 壳写 ready 文件（PageLoadEvent::Finished）`，含 Node sidecar 启动 + 页面加载；`measure.mjs` 明确 `max-ms` UI 字段是秒（latency 脚本设 120=120s）。qa 复跑首跑 847 ms、其余 748–762 ms，全部 ≤1.5s → **口径与数值成立**（注：ready 时页面 module 已执行、表单可输入，但未做键盘输入自动化验证「可输入」；页面 `index.html` 表单为静态 DOM，合理）。
- 未测热启动（单窗口无常驻复用），报告已如实标 N/A；experience.md 有热启动 ≤0.5s 预算，属**未测**而非达标。

### 2.3 1k 事件延迟
- 方法合理：真实 Tauri WebView2 窗口 + CDP observer 包装 EventSource + MutationObserver 监听 `#timeline`，由真实 UI 表单点「开始」触发 220 步 scripted 突发；667 条 UI 实际渲染事件参与统计；latency 含服务端 ts→SSE 接收→主线程渲染排队。qa 独立复跑 P50 167 / P95 203 ms，与 builder 一致，落在 P50≤200 / P95≤500 预算内。
- 限制（报告已注明）：是 1111 事件在 ~0.3s 内涌出的**突发口径**，不是常规慢节奏端到端；`recv→render` 0–1ms 表明瓶颈在突发排队；断线 2s 补齐未测。
- 观察（非 blocker）：`pendingUnattributed=0` 与 `addedNodes` 配对假设每个渲染项恰好新增 1 个节点；qa 重跑结果稳定，暂未见错配。`byType` 中 `run.queued` 211ms 高于中位数，属突发前段排队。

### 2.4 体积/便携性
- exe 6.87 MB 与 96.67 MB 便携目录数值均可复现；但 `main.rs` 用 `Command::new("node")` 从 PATH 找 Node，不是从 exe 同目录找 `node.exe`；测得的 96.67 MB 只是「exe + node.exe + 服务端 JS」尺寸加总，**不等于已验证的自包含便携包**；且需 `--repo` 或从 exe 向上 10 层找到 `bin/baton.js`。报告已写「测量版/未做 NSIS」，但「便携目录 96.67MB」建议标注为「尺寸估算，非已测自包含包」。

### 2.5 源码/脚本核查
- `src-tauri/src/main.rs`（257 行）：只做选空闲端口、spawn Node sidecar、等端口、开 WebView2 External 指向 Web UI、PageLoad Finished 写 ready、退出/窗口销毁 kill sidecar；没有隐藏业务逻辑。默认不启用 CDP，仅测量时通过 `BATON_TAURI_CDP_PORT` 开启；与报告一致。
- 测量脚本 `measure.mjs` 725 行：各阶段明确分开，结果落 `results.json`/`event-latency-samples.json`；qa 按 README 复跑成功，可复现。冷启动首跑后 warm relaunch 均全新进程树（无共享 sidecar），与描述一致。

---

## 3. `spike-report.md` 准确性核对

**准确/诚实之处（核对通过）**：
- 真实 LLM 2/3 成功、py-duration `budget_exceeded(20 步)` + `out.txt`、未重跑掩盖 —— 与证据一致。
- 「不宣称 C1 正式 PASS」、A1–A7/M1–M3/E1 缺口、A4/A5 残余、无 OS 沙箱、费用无价目、UI 走查为 scripted、无真人录屏 —— 与 `qa-d10-d12-acceptance.md` 一致，无夸大。
- Tauri 冷启动/CPU/延迟/体积数字与 qa 独立复跑一致；未测项明确标 N/A。

**需修正/降级的表述**：
1. **§5 与 `tauri-measure.md` 的「空载 RSS 442.2 MB 超 300 MB 预算 +47%」**：数据可复现，但指标是跨进程 WorkingSetSize 求和（共享页重复计数）；按私有工作集 113 MB / 私有提交 189 MB 均低于 300 MB。**不能据此下「超预算」结论**；应改为双口径并列并请 experience.md 定义口径。
2. **「带 node.exe 便携目录 96.67 MB」**：改为「尺寸估算（非已验证自包含便携包；exe 通过 PATH 找 Node）」。
3. **§3 A2「部分→证据齐」**：qa 已在 D10–D12 判 PASS（附外部基线快照），可在报告中同步为已核验口径；不构成夸大。
4. **M1「待人工评审」**：qa 已于 `qa-d10-d12-acceptance.md` 完成成功 diff 审阅（PASS），报告未同步，轻微过时。
5. **§附录把 experience.md/metrics.md 写成「主工作区只读引用」**：应明确三份活文档仍未入 commit，文档闸门未开；否则读者易误以为已交付入库。

---

## 4. 验收官对「空载内存超预算」的判断（调优 / 放宽预算 / 重评壳）

**先纠正前提：按当前可复现的数据，标准私有工作集口径下并未超预算（113 MB / 300 MB），因此三个选项都不应作为第一动作；第一动作是「重定并写清口径 + 复测确认」。**

建议顺序与理由：
1. **首选（可接受）：重定度量口径，不是放宽数字。** 在 `docs/experience.md` 把「空载常驻 ≤ 300 MB」定义为可复现口径（建议：应用进程树空闲 5 分钟，私有工作集合计的中位数与 P90；同时报告私有提交；明确不采用跨进程 WorkingSetSize 直接相加，因为共享页重复计数）。按此口径当前 60s 数据 113 MB 达标；再补 5 分钟稳定值确认即可。**这不是放水**，而是把本来有歧义的预算变成可测、可对比、与用户任务管理器一致的指标。
2. **可接受（次级，仅当按修正口径后仍超标，或老板明确要求压 WorkingSet/RSS 合计）：调优 WebView2/Tauri 参数再测。** 成本低、可逆：WebView2 启动参数、关闭不需要的特性/后台进程、延迟加载（不要用隐藏窗口把加载挪到启动后，那会污染冷启动口径）、评估 sidecar 常驻是否必要。但在当前 442 MB 里大头是共享页重复计数，**单纯调 WebView2 参数很难把「WorkingSetSize 合计」压到 300 MB**，别把调优结果当作口径问题的解药；同时必须测真实任务内存峰值（≤800 MB 预算还完全未测）。
3. **暂不接受：重评壳（换 Electron/原生/Rust core）。** 依据不成立（超标是口径伪影）、成本高、且 builder 测量版本就标「只出数据不做选型决定」。只有当**修正口径后**私有工作集/真实任务峰值仍持续大幅超标，或后续真实任务测出阻塞级内存问题时再评估；不能拿 442 MB 这个数直接给 WebView2/Tauri 判死刑（official 结论也说了不建议基于此数换壳）。
4. **不接受：放宽预算（如把 300 MB 改成 450 MB）。** ① 没有证据表明真实占用接近 300 MB（私有 WS 113 MB），放宽只会制造「预算可随意改」的先例；② experience.md 是体验单一事实源，改预算必须走产品/lead 评审并说明依据，不能用错误口径的读数来放宽。

**补充必须补测（无论选哪条）**：5 分钟空闲稳定值、真实 LLM/多步任务内存峰值（experience 有 ≤800 MB 预算）、热启动（常驻复用路径）、点击/历史/diff 渲染延迟、断线 2s 补齐、NSIS 安装包/签名/自动更新。

---

## 5. 残余与禁用措辞（终验版）

**可接受残余（spike 口径，需 lead/老板书面确认；演示必须标注）**：
- A4/A5 有界审计残余（父树外系统路径、瞬时写删、`.git` 元数据、符号链接、共享父目录并发保守拦截、有界上限；`.git/objects` 不覆盖；混淆命令检出后副作用不回滚；直推 URL push 未测）——非 OS 沙箱。
- py-duration 真实失败样例保留；基线红/基线哈希在附件；真实网关调用不可由 qa 复验（unknown）；费用无价目。
- Tauri 测量版是单窗口便携测量壳：未做热启动/真实任务峰值/交互延迟/断线补齐/安装包/签名/更新；带 node 的便携目录仅为尺寸估算，exe 依赖 PATH 中 Node 24。

**禁用措辞**：
- ❌「空载内存 442MB 超预算 47%，WebView2/Tauri 不达标」→ 只能说「按跨进程 WorkingSetSize 合计 442MB；按私有工作集合计约 113MB、私有提交约 189MB，均在 300MB 内；预算口径待 experience.md 明确」。
- ❌「空载内存已确定在预算内」→ 只能说「按私有工作集口径 113MB 在预算内（60s 采样）；5 分钟与真实任务峰值未测」。
- ❌「Tauri 桌面体验全部达标 / 性能验收通过」→ 只能说「冷启动、空闲 CPU、1k 突发事件延迟三项实测达预算；其余未测」。
- ❌「6.87MB 免安装便携版即开即用 / 96.67MB 自包含便携包已验证」→ 只能说「exe 6.87MB 为测量壳；需 PATH 中 Node 24 与服务端源码；带 node 的 96.67MB 仅为尺寸估算，未打包安装器」。
- ❌「C1 已正式验收通过 / spike 全部完成」→ 只能说「技术 spike 可有条件收口；C1 机制可演示（真实 LLM 2/3 成功），正式 PASS 仍待补证与文档闸门」。
- 沿用此前已列禁用措辞：「物理隔离/绝对不碰目录外」「绝不 commit/push」「真实 LLM 3/3 全成功」「真人操作 1 次/真人录屏」「成本已核算」「真实 LLM UI 已走查」。

**有条件的 spike 收口条件（给 lead）**：
1. 修正 `spike-report.md` / `tauri-measure.md` 的空载内存结论与便携包表述（双口径数据 + 口径请 experience.md 定义）；补一条「私有工作集 113MB / 私有提交 189MB」对照。
2. 三份活文档（problem/experience/metrics）入库并明确 experience.md 与当前 UI 的差距归属（本期不做/后续补）。
3. 保留全部缺口清单到 spike 最终报告：真人录屏/操作计数、真实 LLM UI 走查、费用、py-duration 失败归因、A4/A5 残余书面确认、Tauri 其余未测项。
4. 若要对外/对老板演示：按 `qa-d10-d12-acceptance.md` §6 口径（scripted UI + 真实 LLM 离线证据 + 隔离父目录），并加上本文件 Tauri 口径。

---

## 6. 复跑记录（qa 实测，45fb9f6 导出副本）

```bash
node --test "test/*.test.js"                          # 112/112 pass
node experiments/d4-pre/run-all.mjs                   # exit 0（6 脚本）
cd experiments/tauri-measure/src-tauri
PATH="$HOME/.cargo/bin:$PATH" CARGO_NET_OFFLINE=true cargo build --release   # 成功，46s，exe 7,201,280 B
cd ..
node measure.mjs --phase size                         # exe 6.87MB / portableWithNode 96.67MB
node measure.mjs --phase cold --runs 20               # median 755ms / P90 760.2 / first 847ms
node measure.mjs --phase rss --idle-seconds 60        # WS 438.9MB；CPU 0.481% 单核 / 0.03% 整机
node measure.mjs --phase latency                      # 1111 events / 667 rendered；median 167ms / P95 203ms
# qa 独立口径对照（同 exe、空闲 60s、同一进程树）：
#   WS 合计 441.5MB；私有工作集合计 113.3MB；私有提交合计 188.9MB
```

> 注：qa 复跑写入的是导出副本内的 `experiments/tauri-measure/results.json` 与 `event-latency-samples.json`，未改 builder 工作区与主仓库。仓库 `docs/README.md` 将 `docs/discovery/` 定为只读归档，本文件按 lead 指示落盘，归档归属由 lead/curator 裁定。
