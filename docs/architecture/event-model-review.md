# BATON run/task/event 事件模型独立评审

**结论先行**：内核的**状态机与追加式 JSONL 本身实现干净**（35/35 测试实测通过，回放=live 摘要由构造保证），但**它只证明了「agent 做了什么」，没有证明 C1 对用户承诺的东西**——验证通过、diff 在目录内、人工操作数、TTFV 的 T1 都不在事件里，D4–D6 的 UI/验收证据会被迫在日志外重算。**可放行 D4 的前提是先把 4–5 个契约点拍死（尤其终态语义、版本化、workspace/diff 事实源）**；多进程、幂等、压缩、handoff 拓扑等大多数分布式议题现在属于 YAGNI。

---

## 1. 契约完整性【走读，置信度高】

**真正会返工的问题（按严重度）：**
- **`succeeded` 语义过弱**：`run.finished` 只表示 LLM 不再调工具，不表示任务验证通过。`run.failed` 只在 provider/内部异常时出现。与 experience「失败不谎报已修复」、M2、A1 直接冲突。【高】
- **终态后不可追加 → 交付后的用户动作无处记录**：experience 的「复跑验证」「导出 patch」「标记完成」「重跑这步」「审 diff 接受/拒绝」全部发生在终态之后；metrics 最小埋点集（人工操作计数、导出、复跑）也都需要它们。当前模型要么把这些丢出事实源，要么破坏「终态唯一」。这是**结构性**漏洞，不是字段缺失。【高】
- **无 schema 版本 + 未知事件类型硬抛**：`replay` 对未知 `type` 直接 `StateTransitionError`；契约文档自己说 D4–D9 会改名加事件。任何 UI/Rust 消费者与旧日志都会被演进打断。【高】
- **半行/崩溃恢复**：`readEvents` 对坏行零容忍，`appendFileSync` 无 fsync、非原子；崩溃若撕裂最后一行，整条 run 无法回放（§8 的「读半截日志得 running」在撕裂时是假的）。无终态日志摘要一直是 `status: running`，无法区分活进程与崩溃遗留。【高】
- **单写者仅靠约定**：`runTask` 的 `existsSync` 检查与随后 append 是 TOCTOU；同 runId 双进程会交叉写坏 seq。`runId` 仅 24 bit 随机 + 秒级时间戳，作为外部标识与证据目录名偏弱。【中】
- **只校验 run 级状态，不校验 step 级顺序**：`llm.responded`/`step.finished` 可无前置 `step.started`、可重复、step 可乱号，回放照样出摘要；payload 字段（usage、error 等）完全没有运行时校验。近终态一步可缺 `step.finished`，消费者需自己推导【中】。
- **时间与预算**：`ts` 取墙钟，NTP 回拨可致 `durationMs` 为负、ts 与 seq 不同序（未声明「按 seq 不按 ts」）；`maxTokens` 只在调用后判定，单次可超支无上限，估算仅算响应不算 prompt；**终态回答本身触线会被判 `budget_exceeded` 而丢掉有效结果**——成功与预算的优先级未定；`runTask` 兜底路径会**伪造一条 `run.started`** 再 `run.failed`（queued 直接失败时事件叙事失真）。【中】
- 取消竞态实现基本正确（工具先记 `tool.result(aborted)` 再 `run.cancelled`，无 await 窗口）【走读，中】；但核心不 `race` 工具 promise，`maxMs` 硬保证依赖工具遵守 signal 契约，第三方工具/connector 进来即失效。

## 2. 可验证性（A1–A7 与证据包）【走读，置信度高】

- **A1/A3（红转绿、复跑一致）**：没有基线红记录、没有「验证执行/结论」事件；`tool.result` 里能找到命令输出，但**哪一次是验证命令、结论是 PASS/FAIL 全靠外部匹配**；「复跑验证」发生在终态后（见上）。A1 无法从 run 状态推导。
- **A2/A4（不改测试、diff 仅目录内）**：**没有文件哈希/基线 commit/diff 事件**。`run_command` 只校验 spawn 时的 `cwd`，shell 里 `cd ..`、绝对路径、符号链接均可越界——「越界即拦」目前不成立；A4 只能靠 qa 外部 git 比对。
- **A5（不自动 commit/push）**：核心不提供 git 工具，但 LLM 可通过 `run_command` 直接跑 `git commit/push`，无 deny-list/无 HEAD 快照，安全底线是「靠模型自觉」。
- **A6（操作 ≤5）**：事件日志无任何用户动作事件（提交/批准/澄清/改一句/重跑/导出）；目前只能靠录屏，产品化后 metrics 埋点无数据源。
- **A7/E1**：`ts` 有、步骤/工具/tokens 可算；但**模型名/版本、输入/输出 token 拆分与计费口径、基线 HEAD、环境信息、diff sha256** 全缺（`provider` 只有一个字符串；`usage` 只有 `totalTokens` 且仅响应侧）。E1 要求的「成本与步数机器可读」目前只能半自动凑出来。

## 3. 延展性（双 bot handoff / 更多 bot/connector）

- **现在必须加（成本极低）**：① schema 版本 + 明确的兼容规则（否则加 `handoff` 等新事件就是破坏性变更）；② 在 step 级事件上留 `actor`（默认 `"main"`）与 `parentRunId/origin`——顺序式「实现 → 验证」handoff 用线性 step + actor 就已够，不必上 DAG；③ 验证作为**编排器拥有的显式阶段**（attempt 1..2）而非指望 LLM 自觉。
- **可延后**：`handoff` 具体事件形态、审批点、暂停/恢复状态（注意 experience 验收含「随时暂停」，需在 D6 UI 前定语义，D4 不必）、多 run 索引/摘要缓存、事件压缩、流式 token delta（**不要进 JSONL**，会破坏 seq/体积，必要时走非持久通道）。
- **YAGNI（现在做了是过度设计）**：图/黑板拓扑、分布式 seq、向量时钟、多 agent 并行调度、connector 抽象层、事件溯源重建工作区内容、哈希链。并行 bot 建议建模为多 run + `parentRunId`，而非把单 run 写成并发日志。

## 4. 与 TS→Rust / Tauri+sidecar 的兼容性

- **够薄的部分**：JSONL 事件 + `publish(event)` 投影接口是语言中立的，Rust core 复刻可行；磁盘日志作唯一事实源是对的。
- **不够薄/边界问题**：① transport 只有 `publish/finish/close`，**没有带 `afterSeq` 的订阅游标**，撑不起 experience 的「断线 2 秒补齐」；② `publish` 在 `appendFileSync` 之后**同步调用**，慢消费者会阻塞 agent loop（P50 200ms 目标），背压策略未定义；NDJSON 写 stdout 遇 EPIPE 会以流 `error` 事件炸进程、写满不理会返回值；③ 缺**控制通道**（取消/暂停/审批）与**语言中立的一致性夹具**（用录制的 JSONL golden fixtures + JSON Schema 做 Rust 实现的对拍，比 JS 测试更值钱）；④ 时间、数字精度、`undefined` 省略 vs `null`、error.code 类型等序列化约定未书面化。结论：**作为「只读投影」够薄，作为「UI 契约 + 控制面」还不够**，建议把契约拆成「持久事件流」与「瞬时通道/控制命令」两层再冻结。

## 5. 给老板/lead 的取舍建议

**现在必须拍死（≤5）：**
1. **终态语义**：推荐 `succeeded` 必须意味验证通过——C1 编排器在 LLM 收尾后跑验证，≤2 轮失败回实现，仍失败则 `run.failed{code:"VERIFICATION_FAILED"}`；新增 `verify.completed{attempt,ok,exitCode}` 事件。代价：+1 事件、少量循环改造；不拍则 UI 只能信 LLM，M2/A1 必返工。
2. **契约版本化**：推荐每条事件加顶层 `v`（或 queued 内 `schemaVersion`）并声明「新增字段可选、消费者忽略未知被动事件」。代价：几乎为零；不拍则每次加事件都破坏旧读端。同时冻结 `usage{inputTokens,outputTokens,totalTokens}`、`provider{name,model}`、`error{message,name,code,retryable}`。
3. **workspace/diff 事实源**：推荐 `run.queued` 记 `workspace{dir,baselineHead}`，终态前由 runner（非 LLM）追加 `workspace.changed{files[],patchSha256,headBefore,headAfter}`；`run_command` 加命令级 deny（commit/push/外写）与事后越界复核。代价：中等（快照/校验），但它是 A2/A4/A5、diff 面板、clean replay 的唯一可靠来源。
4. **终态之后的动作建模**：保留「run 日志终态后只读」，用户动作与结果进独立 `actions/outcomes` 日志（或 task 级日志）；重跑/改一步=新 run，`run.queued` 加 `parentRunId`+`origin`。代价：一字段+一约定；不拍则 metrics 埋点散落或要破坏终态规则。
5. **单写者与崩溃尾部**：独占创建占位 run 目录防双写；`readEvents` 仅容忍文件末尾无换行的半行（标记 `truncatedTail`），中间坏行仍报错；无终态摘要标 `incomplete`；消费者按 seq 排序、负 duration 夹为 0。代价：小（events.js 几十行）；不拍则桌面崩溃/SSE 重连会丢整条历史。

**可延后**：暂停/恢复状态、handoff 事件与审批点、run 索引与摘要缓存、事件压缩、SSE/WS 适配器、多 bot 拓扑、Rust 切换时机（但契约夹具/Schema 建议在 D4 前生成）。

**最强反对意见**：提案用「核心场景无关 + 工具自解释」的优雅，换掉了 C1 产品可验证性——核心刻意不理解 diff/验证/目录边界，导致「唯一事实源」只能证明过程、不能证明承诺；在 D4 真 LLM + Web UI 一上，diff 面板、失败重试、证据包、metrics 都会在日志外重建，届时再补事件等于同时返工日志、UI 和已产出的证据格式。其次是「succeeded = LLM 说完了」在真实模型下会稳定产出「谎报成功」。

**D4 开工前必须补的最小验证**：用 scripted provider 在真实 fixture 副本上跑一个 C1 演练（红基线 → 实现 → 验证失败 → 自动重试 → 绿），然后**只读事件日志 + workspace 快照**尝试计算 A1–A7 与 E1 的每个字段，列出缺项；同时实测三个边界：进程被 kill 后末尾半行的读/回放行为、同 runId 双写、墙钟回拨下回放摘要。若这三项与字段缺口清单成立，再动 D4 代码；否则返工不可避免。

---

**仍然存疑**：① 真实 LLM（D4）能否稳定遵守 `run_command` 的目录语义与工具调用纪律，决定「工具层兜底」是否够用；② 封印 Rust 时 UI/control 面到底是同进程调用还是 sidecar，会反向影响 transport 是否必须带游标与背压（本文只给最小兼容建议）；③ 「验证」应由编排器硬编码还是做成可替换的 verifier 工具/策略，两种路线对多场景延展的影响尚无数据；④ 35 个测试全部基于 scripted provider 与本地短命令，真实网络故障/限流下的取消、超时与 token 计费行为未经实测；⑤ spawn 的 `run_command` 在 Windows 上对符号链接与 `cmd /c` 转义的边界未实测。
