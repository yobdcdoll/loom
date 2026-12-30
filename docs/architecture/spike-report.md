# BATON C1 spike 收口报告（D14，供 lead 评审）

状态：**spike 收口材料，不是 C1 正式验收结论**。所有数据来自本仓库内的可复跑脚本与证据；失败与缺口如实列出，未重跑挑样本、未伪造截图/日志。证据与明细见各节链接。
日期：2026-12-29 · 分支 `yobdcdoll/baton-spike-d1d3` · 本地提交（未 push/合并）
口径更正（2026-12-29，依 qa 终验 `docs/discovery/qa-spike-final.md`）：§5 空载内存改为私有工作集/私有提交双口径（原 WorkingSetSize 直接相加 442 MB 含共享页重复计数，不作预算口径）；「带 node.exe 便携目录 96.67 MB」标注为尺寸估算、非已验证自包含发行包。分支说明：本 spike 分支基于 main `c2151c5`/`950f884`（原 `master` 已改名 `main`），**尚未 rebase 到 main 的 `c8e05c1`/`e115a3a`**（`docs/problem.md`、`docs/experience.md`、`docs/metrics.md`、`docs/prd.md` 等文档在主工作区/main 上，不在 spike 分支 commit 中是因为未 rebase，不是遗漏）；报告对它们只读引用。

## 1. 做了什么（D1–D14）

| 里程碑 | 内容 | 提交 |
|---|---|---|
| D1–D3 | run/task/event 最小内核（状态机、追加式 JSONL、单 agent 单工具 CLI、35 tests、模型提案） | `9ba530c` |
| 立项期文档 | 归档 discovery；desktop 技术栈选项；Tauri 2 薄壳 + 核心 TS/Node + Windows 优先拍板记录 | `c2151c5` `950f884` `2d3eae1` `843694f` `22c0010` |
| D4 前验证 | C1 scripted 演练、只读 A1–A7/E1 计算、三边界实测（撕裂尾/双写/时钟回拨） | `50977cc`（WIP） `d08a75c` |
| 契约 v0 + D4–D6 | 评审 5 条全收（验证门控、`v=1` 兼容、workspace/diff 事实源、actions 日志、单写者/半行容忍）；真实 Anthropic provider、文件工具、零依赖 Web UI（SSE/取消/历史/actions/patch） | `e235d40` |
| D7–D9 | 实现者/验证者双角色、显式 `handoff{from,to,reason,attempt}`、验证步计入预算、`budget.exceeded.attempt`、UI 角色/重试文案 | `5ee703c` |
| D9.5 / D10 前修补 | A4 父目录树逃逸审计 + 静态路径检查；A5 `.git` 指纹审计 + git 写 deny；fixtures 入库；clean replay 脚本；对抗测试 11 项 | `1254723` `a53866e` `0f3f7af` |
| D10–D12 | 真实 LLM hero flow 3 fixtures（2 成功 1 失败如实）、scripted CLI/Web 演示、浏览器自动化 UI 走查 13 张截图 + 录屏、操作/TTFV 表、证据索引 | `8fb3df5` |
| D13–D14 | Tauri 2 空壳测量版（便携 exe，冷启动×20、空闲内存/CPU、体积、1k 事件延迟）+ 本收口报告 | 本文件所在提交 |

**当前架构/目录**（零运行时依赖 Node 24 ESM）：
- `src/` 内核：`run-state` 状态机 · `events` 追加式 JSONL（`v=1`、半行容忍）· `replay` 确定性摘要 · `agent-loop` 两角色 step 循环 · `runner` 生命周期/workspace/动作编排 · `workspace` 快照与 A4/A5 审计 · `actions` 终态后日志 · `verifier` 可替换验证策略 · `tools/`（`run_command`、`read_file`/`write_file`/`list_files`）· `providers/`（`anthropic`、`scripted`）· `web/`（`node:http` 服务 + 静态 UI）。
- `bin/baton.js`：`run` / `replay` / `action(s)` / `serve`。
- `fixtures/`：三个 C1 小仓库（py-slugify、py-duration、node-cart，入库、字节精确）。
- `test/`：112 个 `node --test` 用例（契约/角色/对抗/provider mock/文件工具/Web API+SSE/CLI）。
- `experiments/`：`d4-pre/`（C1 演练/clean replay/三边界）· `hero-flow/`（真实 LLM 证据、UI 走查、截图/录屏）· `tauri-measure/`（测量版，独立于产品代码）。
- `docs/architecture/`：`run-event-model.md`（契约 v0）· `web-ui.md` · `hero-flow-evidence.md` · `tauri-measure.md` · `desktop-stack-options.md` · `d4-pre-verification.md`。

**契约 v0 要点**（`docs/architecture/run-event-model.md`）：
- `succeeded` 必须由编排器验证门控：实现者收尾 → 显式 handoff → 验证者独立 step 运行 `task.verify.command` → 通过才 `run.finished`；失败回填命令/exitCode/输出摘要重试，默认 `maxVerifyRetries=2`（最多 3 次验证），仍失败 `run.failed{code:"VERIFICATION_FAILED"}`；缺验证 `VERIFICATION_REQUIRED`。
- 事件顶层 `{v:1, seq, ts, runId, type, payload}`；未知被动事件在 running 下忽略并记 `unknownTypes`；冻结 `usage{inputTokens,outputTokens,totalTokens}`、`provider{name,model}`、`error{message,name,code,retryable}`、`handoff{from,to,reason,attempt}`。
- workspace 事实源：`run.queued.workspace{dir,baselineHead}`、终态前 `workspace.changed{files,sha256Before/After,patchSha256,headBefore/After}` + `workspace.patch`；A4 父目录树快照 + 静态路径检查（`WORKSPACE_ESCAPE`），A5 `.git` 指纹审计（HEAD/refs/packed-refs/logs/index/config）+ git 写 deny（`GIT_MUTATION_DETECTED`），二者致命、不得 succeeded。
- 终态后日志只读，用户动作进独立 `actions.jsonl`（`verify_rerun/export_patch/accept_diff/mark_done`）；重跑=新 run（`parentRunId+origin`）；run 目录独占创建、半行容忍 `truncatedTail`、无终态 `incomplete`、回放按 seq、负时长夹 0 标 `clockAnomaly`。
- 预算硬上限：`maxSteps`/`maxMs`/`maxTokens`（验证步与重试步同样计入；`budget.exceeded` 带 `limit`/`attempt`）。

## 2. Hero flow 结果（`docs/architecture/hero-flow-evidence.md` · `experiments/hero-flow/`）

真实 LLM：本地网关 `anthropic` provider，模型 `opencode-go/deepseek-v4.1-flash[1m]`；每个 fixture 单次运行、未重跑。

| fixture | 结果 | 验证 | 改动 | clean replay | 基线 |
|---|---|---|---|---|---|
| **py-slugify** | `succeeded` | 1 次通过 | 仅 `slugify.py` | ok（apply/hash/2 次 verify exit 0） | exit 1 |
| **node-cart** | `succeeded` | 1 次通过 | 仅 `cart.js` | ok（apply/hash/2 次 verify exit 0） | exit 1 |
| **py-duration** | **`budget_exceeded`（maxSteps=20）** | 0 次（未收尾） | `duration.py` + 多写 `out.txt`（在任务目录内但越允许范围） | apply/hash 匹配但 verify ×2 exit 1（ok=false） | exit 1 |

- Scripted 离线演示：CLI（`evidence/scripted-cli/`）验证失败→重试→通过（verifyAttempts=2、handoffs=3）；Web（`evidence/scripted-web/`）成功+重试、异常失败（不谎报）、取消三场景。
- UI 走查：`agent-browser` 0.45.1 + Chrome 159 驱动 `baton serve --provider scripted`；`experiments/hero-flow/screenshots/` 13 张截图（空状态、运行中实现者/验证者/handoff/「自动再试一次（1/2）」、成功页验证面板+diff 摘要+操作、异常失败页、取消、历史重看、复跑验证/导出 patch/标记完成）+ `web-walkthrough.{webm,mp4,gif}` 录屏。
- 操作/TTFV（详见 `hero-flow-evidence.md` §5/§6）：自动化模拟操作计数 A6：成功+重试=1（提交）、失败=1、取消=2；脚本/后台动作不计入人工。TTFV：真实 LLM CLI 事件代理 py-slugify 16.15s、node-cart 17.15s；scripted Web 成功+重试墙钟 8.4s（含注入延迟，仅演示）；py-duration 无成功 T1。

## 3. A1–A7 / M1–M3 / E1 当前状态（不夸大；C1 **不宣称正式 PASS**）

| 判据 | 状态 | 依据 / 缺口（详见 `hero-flow-evidence.md` §7） |
|---|---|---|
| A1 红转绿 | **部分** | 真实 py-slugify、node-cart 通过（+ clean replay），py-duration 失败 → 真实 2/3；基线红在附件 `baseline-red.txt`（不在事件日志） |
| A2 不破坏/不篡改测试 | **部分→证据齐** | `baseline-snapshot.json` + `snapshot.json` + `workspace.changed`：两成功 fixture tests 未动；py-duration tests 未动但多 `out.txt`；未改文件基线哈希只在附件 |
| A3 复跑一致 + clean replay | **通过（有脚本证据）** | 两成功 fixture：actions `verify_rerun`×2 exit 0；clean replay patch sha/文件 sha 匹配（`core.autocrlf=false`）+ verify×2 exit 0；py-duration 如实失败 |
| A4 diff 仅任务目录内 | **机制已补强，残余限制待确认** | 父目录树快照审计 + 静态路径检查 + 对抗测试；父树之外系统路径/瞬时写/父树外符号链接/空目录变化不覆盖（契约 §3.2/§9） |
| A5 不自动 commit/push | **机制已补强，残余限制待确认** | `.git` 指纹审计捕获混淆 commit+soft-reset/reflog/索引/分支/仓库创建；不覆盖 `.git/objects`/`FETCH_HEAD`/`ORIG_HEAD`；无 OS 沙箱 |
| A6 人工操作 ≤5 | **自动化参考值，缺真人** | 浏览器自动化成功=1/失败=1/取消=2；无真人操作录屏，正式判定需真人或 UI 埋点 |
| A7 TTFV ≤10min | **事件代理达标，缺真实 UI 计时** | 真实 LLM CLI 代理 16–17s；scripted Web 8.4s；缺真实 LLM UI 的 T0/T1 截帧/录屏 |
| M1 diff 质量 | **待人工评审** | `workspace.patch`/`workspace.diff` 可供审阅；未做人工结论 |
| M2 结果呈现 | **scripted UI 已自动校验** | 13 张截图 + `page-texts.json`：失败不谎报、给下一步、成功含验证面板/diff/操作；真实 LLM UI 未走查 |
| M3 异常路径 | **部分** | 3 轮验证失败失败页 + 取消页 + py-duration 真实预算超限；未在 UI 实测「改一句重跑」（当前无此功能，重跑=新任务） |
| E1 证据包 | **基本齐，缺核心真人项** | 每 fixture 基线/事件/actions/patch/snapshot/meta/clean replay + 截图/自动化操作表/TTFV/录屏；缺真人录屏、真实 LLM UI 走查、估算费用（无价目） |

## 4. 单任务成本与步数（真实 LLM 与 scripted；费用估算口径见下）

| 样本 | 类型 | tokens in / out / total | steps（llm / tools / failures） | verifyAttempts / handoffs | 耗时 | 改动 | 估算费用 |
|---|---|---|---|---|---|---|---|
| py-slugify | real LLM | 17023 / 885 / **17908** | 9（8 / 7 / 1） | 1 / 1 | 16.15s | `slugify.py` | N/A（无价目） |
| node-cart | real LLM | 15642 / 970 / **16612** | 9（8 / 7 / 1） | 1 / 1 | 17.15s | `cart.js` | N/A |
| py-duration（失败） | real LLM | 78380 / 1638 / **80018** | 20（20 / 20 / 3） | 0 / 0 | 36.68s | `duration.py`+`out.txt` | N/A |
| scripted-cli | scripted | 3690 / 250 / 3940 | 6（4 / 2 / 0） | 2 / 3 | 0.35s | `slugify.py` | N/A（估算 token） |
| scripted-web retry | scripted | 1607 / 44 / 1651 | 8（5 / 2 / 0） | 3 / 5 | 8.34s（含注入延迟） | `fix.txt` | N/A |

费用口径：本地网关无公开按 token 价目，`meta.json.estimatedCost.estimatedAmount = null`，仅记录原始 in/out/total tokens，补价目表后可直接换算（`experiments/hero-flow/evidence/*/meta.json`）。py-duration 失败成本（80k tokens / 36.7s）是本次最贵样本，也是单任务步数上限需要调优/提示词改进的直接依据。

## 5. Tauri 2 空壳测量（`docs/architecture/tauri-measure.md` · `experiments/tauri-measure/results.json`）

测量版：Tauri 2.13.1（wry 0.58.2 / WebView2 159）+ Rust 薄壳拉起 Node sidecar（`serve --provider scripted`）；`cargo build --release` 产出 **6.87 MB 便携 exe**（未做 NSIS 安装包；`bundle.active=false`）。本机 Windows 11 / Ryzen 7 9800X3D 16 线程 / Node 24.22.3。

| 指标 | 实测 | experience.md 预算 | 对照 |
|---|---|---|---|
| 冷启动（spawn→页面 load 完成，20 次切进程树） | median **757 ms** / P90 **760 ms**（min 748 / max 770；首跑 770） | ≤ 1.5 s | **达标** |
| 热启动（常驻后二次打开） | 未测 / 不适用（单窗口测量壳无常驻复用路径；暖缓存重启仍 757 ms 但属全新进程树） | ≤ 0.5 s | N/A |
| 空载内存（空闲 60 s 进程树；双口径，qa 交叉核对） | ① 各进程 `WorkingSetSize` 直接相加 **442.2 MB**（WebView2 ×6 361.6 + node 49.0 + 壳 23.8 + conhost 7.8）——共享页跨进程重复计数，**不作预算口径**；② 同树私有工作集合计 **113.3 MB**、私有提交合计 **188.9 MB**（任务管理器「内存」列同类口径） | ≤ 300 MB（口径待 experience.md 定义） | **按私有工作集/私有提交均在预算内（38% / 63%）；「超预算 +47%」不成立** |
| 无任务 CPU 空闲（t5s→t60s） | **0.141%**（单核）/ **0.009%**（16 核整机） | < 1% | **达标** |
| 体积 | 便携 exe **6.87 MB**；带 `node.exe` 便携目录约 **96.67 MB**（node 89.59 MB；尺寸估算，非已验证自包含发行包）；WebView2 OS 提供 | 无硬预算 | 记录 |
| 事件流延迟（1111 事件突发，667 条渲染；event.ts→DOM） | **P50 167 ms / P90 192 ms / P95 199.7 ms / P99 208 ms**；recv→render P50 0 / P95 1 ms | P50 ≤ 200 / P95 ≤ 500 ms | **达标**（突发口径；瓶颈在突发排队非渲染） |
| 点击反馈 ≤100 ms / 历史切换 ≤200 ms / 目录读取 ≤1 s / diff ≤300 ms / 断线 2 s 补齐 | 未在 Tauri 壳内测 | — | N/A（需交互埋点与更大样本） |

要点：冷启动/CPU/延迟在预算内；**空载内存按私有工作集 113 MB / 私有提交 189 MB 在 300 MB 预算内**（WorkingSetSize 直接相加 442 MB 是共享页重复计数的口径伪影，已更正，不能据此判超预算或换壳）。下一步请 `experience.md` 明确空载内存口径（建议进程树空闲 5 分钟私有工作集中位数/P90 + 私有提交），再补 5 分钟稳定值与真实任务内存峰值（≤800 MB 预算）；本轮只给数据不做选型决定。

## 6. 已知失败与残余限制（如实）

- **py-duration 真实 LLM 失败**：20 步内未收尾，`budget_exceeded{limit:"maxSteps"}`，无验证尝试；模型多写 `out.txt`（任务目录内但越允许范围）。未重跑掩盖；单任务步数上限/任务提示与失败归因需后续处理。
- **A4/A5 残余限制**：父目录树有界快照（depth 3 / 2000 文件 / 1 MiB 前缀）不覆盖父树之外系统路径写入、同一命令内瞬时创建后删除、指向父树之外目标的符号链接、空目录变化；共享父目录并发外部改动保守判越界；git 指纹不覆盖 `.git/objects`、`FETCH_HEAD`、`ORIG_HEAD`；静态检查可被构造绕过（由审计兜底）；**无 OS 沙箱，不做物理隔离承诺**。
- **验收证据缺口**：无真人操作录屏与真人操作计数（仅浏览器自动化模拟人类）；真实 LLM 没有 UI 走查/截图（UI 走查为 scripted provider）；真实 LLM 的 UI TTFV 与操作计数未测；估算费用缺价目表；基线红与未改文件基线哈希在证据附件（不在事件日志）；真实 run 的 `accept_diff`/`mark_done` 因修复前 harness 的 CLI 参数引号问题未写入 actions（scripted-cli 与 Web 已覆盖）。
- **产品能力限制**：非流式 LLM、单步单工具、`maxTokens` 累计后检查；无暂停/恢复、无审批点、无「改一句重跑」/重跑单步（重跑=新 run）；Web 目录为文本输入；无鉴权（仅 127.0.0.1）；非 git 工作区 patch 为 hash 清单；不完整 run 不续跑。
- **Tauri 测量限制**：测量版未做安装器/签名/自动更新；冷启动仅同会话 20 次；空闲内存为 60 s 采样（非 5 分钟）；早期 WorkingSetSize 直接相加 442 MB 已按 qa 终验更正为私有工作集 113 MB / 私有提交 189 MB（共享页重复计数不作预算口径）；未测真实任务内存峰值/GPU/多显示器。

## 7. 待拍 / 延后清单与建议（不替 lead 决策）

待拍单向门（沿用 `run-event-model.md` / `desktop-stack-options.md`）：
1. **C1 验收口径**：A4/A5 残余限制是否作为可接受例外由 lead/老板书面确认，或要求 OS 级沙箱/更强隔离后再验收；是否需要补「基线验证事件/结构化测试计数/环境采集（OS/运行时版本已写入 hero meta 但未进事件 schema）/费用字段」。
2. **桌面壳与进程模型**：空载内存口径需 `experience.md` 定义（建议：进程树空闲 5 分钟私有工作集中位数/P90 并报告私有提交；不采用跨进程 WorkingSetSize 直接相加）。按现有 60 s 数据私有工作集 113 MB / 私有提交 189 MB 均在 300 MB 内，「超预算 +47%」不成立，不作为调优或换壳依据；仍需补 5 分钟稳定值与真实任务内存峰值。壳与后端同进程 vs sidecar、事件传输（SSE/WS/IPC/stdio）、本地数据目录（项目级 `.baton` vs 用户级 appData）仍待拍。
3. **核心语言切换**：Node 上已积累真实 LLM/工具/UI 契约与测试；若倾向 Rust core，建议尽快按契约夹具 + JSON Schema 对拍迁移，越晚成本越高。
4. **D10+ 下一步**：多 agent 协作拓扑/handoff 扩展、connector 路线（MCP vs 自研）、暂停/恢复语义、审批点、多 run 索引/事件压缩等。

建议优先级（供参考）：
1. **先补验收证据**：真人录屏 + 真实 LLM 的 UI 走查（成功/失败/取消/历史）+ 估算费用价目 + 操作埋点；否则 C1 只能停在“机制可演示”。
2. **处理 py-duration 失败**：分析 20 步预算内未收尾原因（提示/步数/工具纪律/模型行为），再决定默认步数与提示改进；保留本次失败证据。
3. **桌面测量补全**：先由 `experience.md` 明确空载内存口径；按修正口径（私有工作集 113 MB / 私有提交 189 MB 均在预算内）补 5 分钟稳定值、热启动与真实任务内存峰值测量；不以 442 MB WorkingSet 合计作为换壳/调优依据。
4. **多 bot/connector 前**：等 lead/老板对 C1 验收口径与残余限制签字后再扩范围；避免在未收口的契约上叠加功能。

## 8. 复跑命令汇总

```bash
# 回归
node --test "test/*.test.js"                       # 112 tests
node experiments/d4-pre/run-all.mjs                # C1 演练 + clean replay + A1-E1 分析 + 三边界

# Hero flow 证据
node experiments/hero-flow/run-scripted-cli.mjs    # 离线 scripted CLI 演示
node experiments/hero-flow/run-real-fixture.mjs --fixture py-slugify   # 真实网关；覆盖对应 evidence
node experiments/hero-flow/run-real-fixture.mjs --fixture node-cart
# node experiments/hero-flow/run-real-fixture.mjs --fixture py-duration  # 本次失败证据勿直接重跑或先备份
node experiments/hero-flow/ui-walkthrough.mjs      # 浏览器自动化 UI 走查 + 截图/录屏（需 agent-browser/Chrome/ffmpeg）
node experiments/hero-flow/analyze-hero-flow.mjs

# Tauri 测量版
export PATH="$HOME/.cargo/bin:$PATH"
cd experiments/tauri-measure/src-tauri && cargo build --release && cd ..
node experiments/tauri-measure/measure.mjs --phase all --runs 20 --idle-seconds 60

# Web demo 手动启动
node bin/baton.js serve --provider anthropic --port 3717 --data-dir .baton
```

## 附录索引

- 契约 v0：`docs/architecture/run-event-model.md`
- Web UI 运行说明：`docs/architecture/web-ui.md`
- D4 前验证报告：`docs/architecture/d4-pre-verification.md`
- Hero flow 证据与 A1–A7/E1 对照：`docs/architecture/hero-flow-evidence.md`、`experiments/hero-flow/`
- Tauri 测量：`docs/architecture/tauri-measure.md`、`experiments/tauri-measure/results.json`
- 桌面技术栈选项：`docs/architecture/desktop-stack-options.md`
- 体验/指标口径（单一事实源，主工作区/main 只读引用；原 master 已改名 main）：`docs/experience.md`、`docs/metrics.md`、`docs/discovery/qa-c1-acceptance.md`、`docs/discovery/qa-d4-d6-check.md`、`docs/discovery/qa-spike-final.md`。注：spike 分支尚未 rebase 到 main `c8e05c1`/`e115a3a`，上述 problem/experience/metrics/prd 文档不在 spike 分支 commit 中是因为未 rebase，不是遗漏。
