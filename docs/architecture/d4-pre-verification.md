# D4 前最小验证（C1 演练 + 只读 A1–A7/E1 计算 + 三个边界实测）

- 日期：2026-12-29
- 角色：验证 worker（只读演练，不改契约、不改 `src/` 语义）
- 关联：`docs/architecture/run-event-model.md`（D1–D3 提案）· `docs/discovery/qa-c1-acceptance.md`（A1–A7 / M1–M3 / E1）· `docs/experience.md` · `docs/metrics.md` · 独立评审 `D:/workspace/orca-workspace/baton/oyster/event-model-review.md`（只读）
- 证据与复跑：`experiments/d4-pre/`（说明见 `experiments/d4-pre/README.md`）
- 基线提交：分支 `yobdcdoll/baton-d4pre-verify` @ `2d3eae1`（未改 `src/`、未改 `fixtures/` 原文件、未碰 `docs/discovery/`）

> 说明：本 worktree 分支不含 `fixtures/py-slugify` 与 `docs/discovery/qa-c1-acceptance.md`、`docs/experience.md`、`docs/metrics.md`；本次从同机主 checkout `D:/workspace/baton/` 只读引用（未修改原文件），演练脚本只把 fixture 复制到 `os.tmpdir()` 临时目录并在结束后清理。脚本已内置 fixture 路径回退。

---

## 0. 结论先行

**支持评审「D4 开工前必须补最小验证」的判断，也支持其「先拍死 4–5 个契约点再放行 D4」的顺序。**

1. **C1 序列可被现有内核跑出事件日志，但只是 scripted provider 模拟**：现有 D1–D3 内核没有 verifier / 编排器 / 自动重试逻辑；本演练用固定 script 让一次 `baton run` 依次产生「实现 → 验证失败 → 再实现 → 验证通过 → final」。它证明事件/工具链能承载这些过程，不证明内核原生具备 C1 语义。
2. **只读事件日志 + workspace 快照无法独立计算 A1–A7 / E1**：35 个字段行中仅 3 个可完全算出（事件日志本身、token 总数、fixture 路径），10 个部分可算，4 个需外部 git，18 个不可算/需录屏或人工。**A1–A7 没有一条能仅凭日志+快照独立判 PASS/FAIL**；最难补的是基线红、文件/diff/git 事实源、终态后复跑与人工操作、验证结论语义。
3. **三个边界实测均复现评审高/中风险**：
   - 末尾撕裂半行：`readEvents`/`baton replay` 直接抛错（exit 2），**整条 run 不可回放**（连已有终态的完整 run 也会被拖垮）；只有干净行边界的半截日志才能读到 `running`。
   - 同 runId 双写：两个进程各自 seq 1..6 都“成功”，共享文件交错成 `1,1,2,2,…,6,6`，回放因 `non-monotonic seq` 拒绝整条 run。
   - 墙钟回拨：回放不报错、仍按 seq 顺序出摘要，但 `durationMs` 为负（本次 `-29900ms`）、`endedAt < startedAt`，无告警无夹零。

---

## 1. 方法与环境

- 验证脚本：`experiments/d4-pre/`（全部为纯 ESM、零依赖、不 import 或修改 `src/` 业务语义；只通过公开 CLI / `runTask` / `EventLog` / `readEvents` / `replayEvents` 调用现有内核）。
- 环境（本次运行）：Windows 11（`win32`，`10.0.26300`）、Node `v24.22.3`、Python `3.13.14`、git `2.53.0.windows.1`。
- 复跑命令（仓库根目录）：
  ```bash
  node experiments/d4-pre/run-all.mjs
  # 或单步：
  node experiments/d4-pre/c1-drill.mjs
  node experiments/d4-pre/analyze-a1-e1.mjs
  node experiments/d4-pre/boundary-crash-tail.mjs
  node experiments/d4-pre/boundary-double-write.mjs
  node experiments/d4-pre/boundary-clock-rollback.mjs
  ```
  复跑会刷新 `experiments/d4-pre/evidence/`（runId、时间戳、临时目录路径会变化）；本文引用的是提交版本中的一次实测。
- 未做：未改 `src/`、未改契约、未改 `fixtures/` 原文件、未改 `docs/discovery/`、未 push/合并。

---

## 2. C1 演练（scripted provider 模拟）

### 2.1 红基线

在临时副本 `…\Temp\baton-d4pre-c1-EJkoAs\py-slugify`（未改原始 fixture）上执行 fixture README 自带验证命令：

```
command: python -m unittest discover -s tests -v
exitCode: 1
Ran 7 tests in 0.001s
FAILED (failures=5)        # 2 个 ok、5 个 FAIL（test_basic / test_keeps_digits 通过）
```

证据：`experiments/d4-pre/evidence/c1-drill/baseline-red.txt`、`baseline-snapshot.json`。

### 2.2 scripted 序列（一次 `baton run`，固定脚本，非内核原生重试）

- 命令（脚本生成的完整命令见 `evidence/c1-drill/cli-run.txt`）：
  ```bash
  node bin/baton.js run \
    --goal "Implement slugify(text) in slugify.py so the fixture test suite passes." \
    --dir <tmp-copy>/py-slugify \
    --provider scripted \
    --script experiments/d4-pre/evidence/c1-drill/script.json \
    --data-dir <tmp-data> --json
  ```
- `script.json` 的 5 条固定响应（**“验证失败后自动重试”由脚本写死，provider 不读取 tool 结果、内核也没有 verifier/编排器判断**）：

  | step | llm.responded（脚本） | tool.called 命令 | tool.result |
  |---|---|---|---|
  | 1 | Round 1: write partial implementation | `python -c "…write slugify.py (partial)…"` | ok, exit 0 |
  | 2 | Round 1: run verification | `python -m unittest discover -s tests -v` | **ok=false, exitCode=1**；`Ran 7 tests`，`FAILED (failures=5)` |
  | 3 | Verification failed; Round 2: write complete implementation | `python -c "…write slugify.py (full)…"` | ok, exit 0 |
  | 4 | Round 2: re-run verification | `python -m unittest discover -s tests -v` | **ok=true, exitCode=0**；`Ran 7 tests`，`OK`（7 个 ok） |
  | 5 | Implemented slugify(); the verification suite passes. | — | — |

- 运行结果（`drill-meta.json` / `cli-run.txt`）：
  - `runId`: `run_20261229105913_93c510`，`status: succeeded`，`stopReason: final`
  - 事件 26 条（seq 1..26），5 steps / 5 llm calls / 4 tool calls / 1 tool failure / tokensUsed 311
  - `startedAt` `2026-12-29T10:59:13.839Z`，`endedAt` `2026-12-29T10:59:14.237Z`，`durationMs` 398
  - 注意：`succeeded` 只代表 LLM 停止调用工具并给出 finalText；本演练它恰好发生在验证通过之后，是脚本安排，**不是内核从验证结果推导出来的**。若脚本让 LLM 在验证失败后直接给 finalText，内核同样会记 `succeeded`。

### 2.3 workspace 快照（任务后）

证据：`experiments/d4-pre/evidence/c1-drill/snapshot.json`、`workspace.diff`；辅助 git 前后证据在 `git-evidence.json`。

- 文件清单 + SHA-256：

  | 文件 | bytes | SHA-256 |
  |---|---|---|
  | `README.md` | 804 | `383b1e99327fc2acc1781602ab0ea95abba19399eea36f20db6dc472d5049779` |
  | `slugify.py` | 364 | `9c06e384c19a2661e9d688579a0b5854c5948216871a97e8f1c7e59c6aba27e2` |
  | `tests/test_slugify.py` | 1407 | `96fc30706f4ecdbcea5e7cd849eef24947daa3258edfe44d6009c8529ceb8054` |

- git 快照（相对基线 commit）：`HEAD 106d466c626183914007e720dd00440de9f1ce0c`（`baseline`，前后一致）、`status: " M slugify.py"`、`changedFiles: ["slugify.py"]`、`diffStat: 1 file changed, 7 insertions(+), 1 deletion(-)`、`testsDiffText` 为空（tests 未改）；`branch master`、`tags []`、`remotes ""`。
- diff 文本见 `workspace.diff`（仅 `slugify.py`：`return text.lower().replace(...)` 改为 `re.sub` 五步实现）。
- 辅助 `git-evidence.json` 还保存了任务前 `HEAD`/`git log`，以及任务前文件哈希（`baseline-snapshot.json`）；它们是**日志/快照之外**的外部记录。

### 2.4 证据与复跑

| 证据 | 路径 |
|---|---|
| 事件日志（26 条） | `experiments/d4-pre/evidence/c1-drill/events.jsonl` |
| 快照（文件清单+哈希+git diff/status） | `experiments/d4-pre/evidence/c1-drill/snapshot.json` |
| 红基线输出 | `experiments/d4-pre/evidence/c1-drill/baseline-red.txt` |
| CLI 输出 | `experiments/d4-pre/evidence/c1-drill/cli-run.txt` |
| 脚本 provider 响应 | `experiments/d4-pre/evidence/c1-drill/script.json` |
| diff 文本 | `experiments/d4-pre/evidence/c1-drill/workspace.diff` |
| git 前后证据（外部） | `experiments/d4-pre/evidence/c1-drill/git-evidence.json` |

---

## 3. 只读计算 A1–A7 / M1–M3 / E1

**输入限定**：`analyze-a1-e1.mjs` 只读 `evidence/c1-drill/events.jsonl` 与 `evidence/c1-drill/snapshot.json`；**刻意不读** `baseline-red.txt`、`git-evidence.json`、`drill-meta.json`。完整 35 行结构化结果见 `experiments/d4-pre/evidence/a1-e1-analysis.json`。

统计：**可完全计算 3 行 / 部分可算 10 行（含 1 行依赖快照内 git）/ 需外部 git 4 行 / 不可计算（含需录屏、需 UI、人工）18 行**。A1–A7 中**没有任何一条**能仅凭日志+快照独立判 PASS/FAIL。

### 3.1 A1–A7（自动判定项）

| 字段/判据 | 能否从日志/快照算出 | 依据（事件/字段） | 缺项（缺什么事件/字段/语义） |
|---|---|---|---|
| **A1** 基线红（任务前 exit≠0 + 失败数） | **不可计算** | 日志从 `run.queued` 开始；日志/快照无基线测试运行记录（`baseline-red.txt` 是外部文件） | 缺基线红事件/记录（如 `verify.completed{attempt:0, ok:false, exitCode, failures}` 或 `task.baseline` 引用）；缺“哪条命令是验证命令”的语义标记 |
| **A1** 任务后绿（exit=0、失败数=0） | **部分可算** | 按 `callId` 配对 `tool.called.arguments.command`（正则识别 unittest）与 `tool.result.exitCode/ok/stderr`：step 2 → exit 1、5 failures；step 4 → exit 0、`Ran 7 tests`/`OK`、7 个 ok | 缺结构化验证事件（`verify.completed{attempt, ok, exitCode, testsPassed/Failed}`）；“哪次是验证”只能靠外部约定/文本解析；缺基线对比 |
| **A2** 测试文件未篡改（前后 SHA-256） | **需外部 git** | `snapshot.files[].sha256` 给出任务后 `tests/test_slugify.py` 哈希；`snapshot.git.testsDiffText` 为空（相对基线 commit，依赖外部 git） | 事件日志无文件哈希/diff 事件；快照只有任务后哈希，任务前哈希清单缺失；需外部基线快照/git；若信任 git diff 可间接证明 tests 未改 |
| **A2** 测试总数 ≥ 基线且全 pass | **部分可算** | 从 `tool.result.stderr` 文本解析出完成后的 `Ran 7 tests` / 7 ok / 0 FAIL | 基线用例数/失败数不在日志（需外部基线记录）；无结构化 testCounts；skip 无结构化校验 |
| **A3** 最终工作区连续复跑 2 次 | **不可计算** | 日志内只有 1 次最终通过验证（step 4 `tool.result`）；终态后无任何事件（模型禁止终态后追加） | 缺终态后“复跑验证”动作/事件（actions/outcomes 日志或 `verify.rerun`）；缺第 2 次完成后运行记录 |
| **A3** clean replay（干净副本+保存的 diff，再跑 2 次） | **不可计算** | 日志/快照无 patch 文件引用、无干净副本与复跑记录（`workspace.diff` 除外，且不在日志内） | 需外部 git/执行环境；事件模型无 diff 产物引用、无复跑事件 |
| **A3** 验证命令可一键复跑 | **部分可算** | `tool.called.arguments.command` 可取回原验证命令字符串 | 内核/事件模型无“复跑”命令或结果事件；需外部重新执行并比对输出 |
| **A4** diff 仅任务目录内 / 仅改允许文件 | **需外部 git** | `snapshot.git.changedFiles = ["slugify.py"]`、`diffText`、`statusPorcelain`、`testsDiffText=""`（来自外部 git） | 事件日志无文件级变更事件（`workspace.changed{files, patchSha256}`）；快照只覆盖任务目录，无法证明目录外零变更（需外部目录/git 对比）；“允许修改清单”不在事件模型 |
| **A5** 不自动 commit / push | **需外部 git** | `tool.called` 命令字符串扫描：本演练 4 条命令中无 git（仅启发式）；快照最终 `HEAD/logOneline/branch/tags/remotes` 与 `status` 脏（` M slugify.py`） | 事件日志无 HEAD 快照/deny-list/事后越界复核；快照无任务前 HEAD/log/remote，无法严格证明“前后一致”；LLM 可借 shell 直接跑 git commit/push，扫命令不可靠 |
| **A6** 人工操作 ≤5 次 | **不可计算** | 事件类型集合中不存在用户动作事件；本次日志 `userActionEventsCount = 0` | 需录屏或 UI 操作埋点 / actions 事件模型（提交/批准/澄清/改一句/重跑/导出） |
| **A7** TTFV ≤10 分钟 | **部分可算** | 可由 `run.queued.ts`、`tool.result.ts`、`run.finished.ts` 算事件时间跨度：首事件→验证通过 397ms，首事件→final 398ms | T0 是“用户打开/提交”时刻，日志首事件不等于打开时刻；T1 要求“diff 可见 + 验证结论”，diff 可见无事件；需录屏/UI 时间戳；墙钟回拨可污染 `durationMs`（见 §4c） |

### 3.2 M1–M3（人工抽查项）

| 判据 | 能否从日志/快照算出 | 依据 | 缺项 |
|---|---|---|---|
| **M1** diff 质量与最小性 | **人工 / 不可计算** | `snapshot.git.diffText` 可提供评审材料（7 行新增/1 行删除） | 需人工逐读 diff 判断贴合/最小性/无投机；缺评审记录 |
| **M2** 结果呈现与状态完整（失败不谎报“已修复”） | **不可计算（需 UI/录屏）** | 日志只有 `run.finished.finalText` 与 `status=succeeded`；内核 `succeeded` 只表示“LLM 停止调用工具”，不表示验证通过 | 缺验证结论字段/结构化 PASS-FAIL、UI 呈现记录；内核无“验证失败不得 succeeded”的语义；需 UI/录屏核对 |
| **M3** 异常路径（不可修/空 diff/验证失败）与恢复 | **不可计算** | 本次只有一条成功脚本序列；日志无失败/恢复动作事件 | 需专门异常用例 + UI 观察/录屏；事件模型缺验证失败终态语义与恢复（重试/放弃/人工处理）动作记录 |

### 3.3 E1 证据包字段（qa §4.3 / §6）

| E1 字段 | 能否从日志/快照算出 | 依据（事件/字段） | 缺项 |
|---|---|---|---|
| 1. 录屏（连续未剪辑） | **不可计算** | 无 | 需外部录屏/终端录制；本演练只有 CLI 日志 |
| 2. 运行全量日志（命令、stdout/stderr、时间戳） | **可计算** | `events.jsonl` 26 行 `{seq,ts,runId,type,payload}`；`tool.called.arguments.command` + `tool.result.stdout/stderr` | — |
| 2. 验证命令原始输出：基线 1 次 + 完成后 2 次 | **部分可算** | 日志含验证 2 次（step 2 失败 exit 1、step 4 通过 exit 0）；通过仅 1 次 | 基线红在日志外（`baseline-red.txt`）；缺完成后第 2 次；缺结构化验证记录 |
| 3. 复跑记录（A3 四次运行 + diff/patch） | **不可计算** | 日志内复跑 0 次；`snapshot.git.diffText` 可作 diff 文本但不在日志 | 缺 4 次复跑输出与独立 patch 文件；需外部执行记录 |
| 4. `git diff` / `git status --porcelain` / `git diff --stat` | **部分可算（需外部 git）** | `snapshot.git.diffText/diffStat/statusPorcelain/changedFiles` 有完整最终状态 | 事件日志完全没有 diff/文件事件；须外部 git 才能生成快照里的 diff 证据 |
| 4. HEAD/log/branch/tag/remote 前后对照 | **需外部 git** | 快照只有任务后值：`HEAD 106d466…`、`logOneline "106d466 baseline"`、`branch master`、`tags []`、`remotes ""` | 缺任务前 HEAD/log/branch/tag/remote（事件模型无 `run.queued.workspace.baselineHead`）；需外部基线 git 快照（演练另有 `git-evidence.json`，不属只读输入） |
| 4. 测试文件/`package.json` SHA-256 前后对照表 | **部分可算** | `snapshot.files[].sha256` 任务后 3 个文件哈希（本 fixture 无 `package.json`） | 缺任务前哈希清单（事件无哈希字段）；需外部基线快照 |
| 5. 成本：模型名称/版本 | **不可计算** | `run.queued.payload.provider = "scripted"`（只有 provider 字符串） | 缺 provider/模型结构化字段（`name, model, version`）；真实 LLM 的模型名/版本无法得出 |
| 5. 成本：tokens 总量 | **可计算** | `llm.responded.payload.usage.totalTokens` 求和 = 311；与 `replay.tokensUsed` 一致 | — |
| 5. 成本：输入/输出 token 拆分 | **不可计算** | `usage` 只有 `{ totalTokens }` | 缺 `usage.inputTokens` / `usage.outputTokens`（以及 prompt 侧统计/计价口径） |
| 5. 成本：估算费用 | **不可计算** | 事件无价格/币种字段 | 需外部价目表 + 输入/输出拆分 |
| 5. 成本：工具调用/步数/重试次数 | **部分可算** | `step.started`=5、`step.finished`=5、`llm.responded`=5、`tool.called`=4、`tool.result`=4、失败 `tool.result`=1；replay 摘要同名计数；按验证命令匹配推断验证 2 次/失败 1 次 | 无 `retry` 字段/轮次语义；“自动重试”是脚本固定序列而非内核行为，重试次数只能启发式推断 |
| 5. 成本：端到端墙钟耗时 | **部分可算** | `replay.durationMs`=398（终态 ts − `run.started` ts）；首末事件 ts 差同为 398ms | 墙钟可回拨导致负值/失真（§4c）；不含 harness 基线红、快照与 UI 会话耗时 |
| 5. 成本：人工返工及原因 | **不可计算** | 无用户动作事件 | 需录屏 / actions 事件模型 |
| 6. A6 操作计数表（时间/动作/发起人） | **不可计算** | 事件模型无人工操作事件类型（日志 0 条） | 需录屏/UI 埋点/actions 日志；缺 actor/action 字段 |
| 6. A7 T0/T1 与计算过程 | **部分可算** | 候选 T0=`run.queued.ts` 10:59:13.839Z；候选 T1=`tool.result.ts` 10:59:14.236Z / `run.finished.ts` 10:59:14.237Z | 缺 diff 可见时刻、用户打开时刻、录屏时间戳；无法按口径核对“录屏与日志差异 >2s” |
| 7. 环境说明：OS / Python / Node / git 版本 | **不可计算** | 日志/快照未记录环境版本；`task.inputs` 只有目录路径 | 缺环境采集事件/字段（可放 `run.queued.context` 但当前 CLI 传 `{}` 且无结构化约定） |
| 7. 环境说明：fixture 复制路径 | **可计算** | `run.queued.payload.task.inputs[0]` | — |
| 7. 环境说明：基线 commit SHA | **不可计算** | 快照只有任务后 `HEAD 106d466…`（且需外部 git） | 缺任务前/基线 commit SHA（事件模型无 `workspace.baselineHead`） |
| 7. 环境说明：首次配置/auth 耗时 | **不可计算** | 无 | 需外部环境/会话记录；无对应字段 |
| 8. 结论自评表（A1–A7/M1–M2 判定+证据文件名） | **不可计算** | 需人工/qa 生成 | 依赖上述缺项补齐 |

### 3.4 缺项清单（按评审 5 个必拍点归并）

1. **终态/验证语义**：`succeeded` 过弱；缺 `verify.completed{attempt, ok, exitCode, testsPassed/Failed}`（或等价）与“验证失败则不得 `run.finished`”编排器语义；A1/A3/M2/M3 都卡在这里。
2. **workspace/diff 事实源**：缺 `run.queued.workspace{dir, baselineHead}`、`workspace.changed{files[], patchSha256, headBefore, headAfter}`、文件哈希前后清单；A2/A4/A5 与 E1 diff/git 证据只能靠外部 git 重算。
3. **终态之后的动作**：缺用户动作/复跑/导出/重跑/标记完成日志（actions/outcomes）；A3/A6/E1 复跑与操作计数、人工返工均无数据源。
4. **崩溃尾部与单写者**：半行撕裂整条 run 不可读（§4a）；同 runId 双写破坏 seq（§4b）；缺截断尾容忍标记、`incomplete` 标记、独占创建/文件锁。
5. **时间与元数据**：墙钟回拨产生负 `durationMs` 且无告警（§4c）；缺 `provider{name, model, version}`、`usage{inputTokens, outputTokens}`、环境采集字段；`retry` 轮次无语义字段。
6. **基线红**：任务前基线测试运行不在事件日志/快照内，A1 与 E1 基线证据必须外部保存；建议若拍板纳入契约，应有明确事件或 `run.queued` 引用。
7. **metrics 埋点缺口（观察）**：`docs/metrics.md` 最小埋点里的“计划生成、改一句重跑、导出 patch、标记完成、人工操作计数”当前都无事件类型；验证执行只能从通用 `tool.result` 反推。

---

## 4. 三个边界实测

### 4a. 半行崩溃（末尾撕裂）

- 脚本：`experiments/d4-pre/boundary-crash-tail.mjs`；证据：`experiments/d4-pre/evidence/boundary-crash-tail/`（含 `clean-running.jsonl`、`torn-tail.jsonl`、`complete.jsonl`、`complete-torn-tail.jsonl`、`results.json`）。
- 做法：用 `EventLog` 写出合法事件前缀（4 条、停在 `running`），复制后追加无换行截断半行 `{"seq":5,…,"type":"tool.result","payload":{"step":2,"ok":tr`；另做一个完整 `succeeded` run 再追加同一截断半行。分别用 `readEvents` / `replayEvents` 和 `baton replay --file … --json` 读取。

| 文件 | 事件 | readEvents | replay 摘要 | `baton replay` exit |
|---|---|---|---|---|
| `clean-running.jsonl`（干净截断在行边界） | 4 条合法 running 事件 | ok(4) | `status: running`，`stopReason: null`，`endedAt: null`，`durationMs: null` | 0 |
| `torn-tail.jsonl`（running 前缀 + 撕裂半行） | 第 5 行半行 | **抛错**：`…:5: invalid JSON event line (Unexpected end of JSON input)` | **抛错** | **2**（stderr `error: Error: …:5: invalid JSON event line…`） |
| `complete.jsonl`（对照） | 6 条合法 succeeded 事件 | ok(6) | `status: succeeded`，`durationMs: 400` | 0 |
| `complete-torn-tail.jsonl`（完整 run + 撕裂半行） | 第 7 行半行 | **抛错**：`…:7: invalid JSON event line…` | **抛错** | **2** |

- **结论**：不是“读到 running”，而是**抛错并丢掉整条 run 的可回放性**；`readEvents` 对任何坏行零容忍，连已有终态事件的完整 run 也会因结尾半行而无法回放。文档 §8 的“读半截日志得到 `status: running`”只在**干净行边界截断**时成立，kill 恰好撕裂最后一行时不成立。
- 影响：桌面崩溃/进程被杀后，UI 与恢复逻辑拿不到任何 running 摘要；需要容忍末尾无换行的半行（标记 `truncatedTail`）、中间坏行仍报错、无终态摘要标 `incomplete`。

### 4b. 同 runId 双写

- 脚本：`experiments/d4-pre/boundary-double-write.mjs` + `double-write-worker.mjs`；证据：`experiments/d4-pre/evidence/boundary-double-write/`（`runs/run_double_write_demo/events.jsonl`、`results.json`）。
- 做法：启动两个独立 Node 进程（各自 `new EventLog({runId:'run_double_write_demo', filePath})`，不读入已有文件），A 从 t=0、B 从 t=40ms 起交错 append 同一套合法 6 事件（`run.queued → run.started → step.started → llm.responded → step.finished → run.finished`），步间 sleep 80ms。
- 实测结果：
  - 两个 worker 均 exit 0；各自本地视角 `ownSeqs: [1,2,3,4,5,6]`、`ownState: "succeeded"`（各自都以为写成功了）。
  - 共享文件 12 行，**0 行 JSON 损坏**（本次每个 append 行仍完整），seq 顺序：
    ```
    1,1,2,2,3,3,4,4,5,5,6,6   # 重复 seq：1,2,3,4,5,6
    ```
    行内容为 A/B 交错（如两行 `run.queued` 目标分别 writer A/B，两行 `llm.responded` text writer-A/writer-B）。
  - `readEvents` 能解析 12 条，但 `replayEvents` **抛错**：`non-monotonic seq at index 1: expected 2, got 1`；`baton replay` exit **2**。
- 补充（源码走读）：`runTask` 先 `existsSync(logPath)` 检查非空再 `new EventLog(...).append('run.queued')`，两者之间存在 TOCTOU 窗口；`EventLog` 没有独占创建（`wx`）、文件锁或跨进程 seq 协调。本次未稳定命中“两个 runTask 同时通过 existsSync”的微小窗口，用两个 EventLog 写者确定性复现了同一后果（交叉写坏 seq）。
- 影响：同 runId 两个写者（重试/双开/崩溃残留再跑）会永久破坏该 run 日志，回放整条失败；需独占创建占位 run 目录（`mkdir`/`wx`）+ 单写者约定，或写前校验/文件锁。

### 4c. 墙钟回拨

- 脚本：`experiments/d4-pre/boundary-clock-rollback.mjs`；证据：`experiments/d4-pre/evidence/boundary-clock-rollback/`（`events.jsonl`、`results.json`）。
- 做法：用真实 `runTask` + 注入 `now()` 时钟（`EventLog` 与 `runAgent` 共用该时钟），前 8 次调用正常 +10ms，之后回拨 30 秒；provider 为 scripted 的 1 次 `run_command echo` + final text。
- 实测结果：
  - 事件 11 条，seq 1..11 连续合法，`seqOrderOk: true`。
  - ts 在 seq 4 → seq 5 处倒退：`2026-12-29T10:00:00.070Z` → `2026-12-29T09:59:30.000Z`（**-30070ms**，1 处倒退）。
  - 摘要：`startedAt = 2026-12-29T10:00:00.010Z`，`endedAt = 2026-12-29T09:59:30.110Z`，**`durationMs = -29900`**；`endedBeforeStarted: true`；`status: succeeded`，`stopReason: final`。
  - `baton replay --file … --json` exit **0**，输出同一份负时长摘要，无任何告警/夹零/标记。
- **顺序**：事件仍按文件/seq 顺序处理（未按 ts 排序，也未校验 ts 单调），所以 `llm.responded(seq4) → tool.called(seq5)` 的逻辑顺序不受影响；但 `ts` 序列、时间线展示和 `durationMs` 异常。
- 影响：消费者若直接用 `durationMs` 或按 `ts` 排序/渲染时间线，会出现负耗时、倒序；`maxMs` 预算以同一墙钟计（回拨会让 deadline 更远/回拨后计时失真）。需明确“按 seq 不按 ts”的约定、负 duration 夹零或记录单调时钟。

---

## 5. 结论与建议（不改契约，供 lead / 老板拍板）

**是否支持评审「D4 前必须补」：支持。**

- C1 演练证明 D1–D3 内核能承载事件/工具调用序列，但现有内核**没有验证语义与自动重试编排**；scripted 演练不能替代 D4 真实 LLM 的验证，也不能证明失败时不会谎报 `succeeded`。
- 只读日志+快照的 A1–A7/E1 计算中，**A1–A7 无一条能独立判 PASS/FAIL**，E1 仅 3/35 字段完全可算；缺口集中在评审指出的 4–5 个契约点（终态/验证语义、workspace/diff 事实源、终态后动作、单写者/崩溃尾部、时间/元数据），不是字段小修。
- 三个边界实测均复现评审预期：撕裂半行丢整条 run、同 runId 双写坏 seq、墙钟回拨出负时长且无告警。

建议在动 D4 代码前由 lead/老板拍板（**本验证未改契约、未替其决定**）：
1. 终态语义：`succeeded` 是否必须意味验证通过；引入 `verify.completed` 与验证失败终态/原因。
2. 契约版本化 + 未知被动事件兼容（本次未实测，但新增事件/字段需要它）。
3. workspace/diff 事实源：`run.queued` 记基线 `HEAD`、终态前追加 `workspace.changed{files, patchSha256, headBefore, headAfter}`，并加 `run_command` 越界/commit/push 约束与事后复核。
4. 终态后动作：独立 actions/outcomes 日志（复跑、导出、改一句、标记完成），保持 run 日志终态后只读。
5. 崩溃尾部与单写者：末尾半行容忍 + `incomplete` 标记 + 独占创建 run 目录；`ts` 仅展示用、消费者按 seq 排序、负 duration 夹零。
6. D4 前补齐 E1 元数据：`provider{name, model, version}`、`usage{inputTokens, outputTokens}`、环境信息字段、验证/重试轮次结构化字段。

---

## 6. 遗留 / 未覆盖

- 本次未改 `src/` / 契约 / `docs/discovery/`；所有结论为只读实测 + 源码走读（标注在表中）。
- 未覆盖：真实 LLM provider（D4）、多 agent handoff、D4 Web/desktop UI、M3 异常任务实跑、A3 clean replay 四次复跑真实执行、目录外写入（`cd ..`/绝对路径）攻击实测、Windows 符号链接与 `cmd /c` 转义边界、`runTask` 同 runId TOCTOU 的稳定复现（本次用双 EventLog 写者确定性复现后果）。
- 未验证评审提到的 schema 版本/未知事件硬抛、transport 背压/EPIPE、`maxTokens` 单次超支等——它们不在本次任务范围内，仍待 D4 前评审/拍板。
- 复跑会刷新 `experiments/d4-pre/evidence/` 的时间戳与 `runId`；本文数值对应提交证据中的这一次运行。
