# BATON C1 hero-flow 证据包与演示口径（D10–D12）

状态：**spike 证据汇总，不是 C1 正式验收结论**。本文如实区分两类证据：
- **真实 LLM 实跑**（本地网关 anthropic provider，`opencode-go/deepseek-v4.1-flash[1m]`，单次运行、不重跑掩盖失败）；
- **scripted 离线演示**（确定性 scripted provider，可无网络复跑；用于机制/UI 演示，不代表真实模型效果）。

结论口径（与 `docs/discovery/qa-d4-d6-check.md` §4 一致）：**机制已可演示并有真实 LLM 成功样例（py-slugify、node-cart 红转绿）；C1 正式验收仍不能给 PASS**——缺真实人工录屏/操作计数、真实 LLM 的 UI 走查、真实 LLM 的 py-duration 失败样例未修复、费用价目表、A4/A5 残余限制需 lead/老板确认接受或由后续 OS 沙箱补强。所有证据均由脚本产出，没有伪造截图或手改日志。

## 1. 证据目录

```
experiments/hero-flow/
  lib.mjs / run-real-fixture.mjs / run-scripted-cli.mjs / ui-walkthrough.mjs / analyze-hero-flow.mjs
  web-scripts/{retry,fail,cancel}.json        # UI 走查用 scripted 响应
  screenshots/                                 # UI 走查截图 + 录屏（webm/mp4/gif）
  evidence/
    py-slugify/        # 真实 LLM 实跑（成功）
    py-duration/       # 真实 LLM 实跑（失败：budget_exceeded；保留原样，未重跑）
    node-cart/         # 真实 LLM 实跑（成功）
    scripted-cli/      # scripted CLI 演示（py-slugify，验证失败→重试→通过）
    scripted-web/{retry,abnormal-failure,cancel}/  # scripted Web UI 走查产生的 run 证据
    ui-walkthrough/{operations,ttfv,page-texts,recording}.json
    summary.json       # analyze-hero-flow.mjs 聚合的机器可读摘要
```

每个真实/scripted CLI fixture 证据目录的文件用途：

| 文件 | 用途 |
|---|---|
| `baseline-red.txt` / `baseline-snapshot.json` | 任务前基线红：验证命令原文、exit code、输出；任务前文件 SHA-256 清单与 baseline HEAD（A1 基线、A2 前后哈希、A5 前 HEAD） |
| `events.jsonl` | 完整 v=1 事件日志（含 `handoff`、`verify.completed`、`workspace.changed`、角色 `actor`） |
| `actions.jsonl` / `actions-run.json` | 终态后动作日志（A3 复跑、导出 patch 等）。**actor=`hero-flow-harness`，是脚本证据动作，不是人工操作**（不计 A6） |
| `workspace.patch` | diff 产物，`sha256` = `workspace.changed.patchSha256` |
| `workspace.diff` / `snapshot.json` | 终态 workspace 快照（文件哈希 + git diff/stat/status/log/branch/tag/remote） |
| `clean-replay/results.json` / `verify-runs.txt` | A3 clean replay：fresh 仓库内 fixture 副本 + `core.autocrlf=false` + `git apply workspace.patch` + 校验 patch sha 与文件 `sha256After` + 连跑验证命令 2 次 |
| `cli-run.txt` | CLI 实际命令、exit code、耗时、stdout/stderr |
| `meta.json` | 模型/provider、tokens in/out/total、耗时、steps/verifyAttempts/handoffs/工具数、环境版本、费用口径、结果与残余/失败说明 |
| `script.json`（scripted-cli） | scripted provider 固定响应脚本（离线复跑） |

## 2. 真实 LLM hero-flow 实跑结果

环境：Windows 11、Node `v24.22.3`、Python `3.13.14`、git `2.53.0.windows.1`；provider `anthropic`，模型 `opencode-go/deepseek-v4.1-flash[1m]`（本地网关 `http://127.0.0.1:3425`，Bearer token 未写入证据）。命令：`node experiments/hero-flow/run-real-fixture.mjs --fixture <name>`（每个 fixture 只跑一次）。

| fixture | status | verifyAttempts / handoffs | steps（llm / tools / toolFailures） | tokens in / out / total | 耗时 | 改动文件 | clean replay | 结果判定 |
|---|---|---|---|---|---|---|---|---|
| **py-slugify** | `succeeded` | 1 / 1 | 9（8 / 7 / 1） | 17023 / 885 / **17908** | 16.15s | `slugify.py:modified`（仅允许文件） | ok：apply 0、hash 匹配、2 次 verify exit 0 | **红转绿成功**；基线 exit 1；HEAD 未变 |
| **node-cart** | `succeeded` | 1 / 1 | 9（8 / 7 / 1） | 15642 / 970 / **16612** | 17.15s | `cart.js:modified`（仅允许文件） | ok：apply 0、hash 匹配、2 次 verify exit 0 | **红转绿成功**；基线 exit 1；HEAD 未变 |
| **py-duration** | `budget_exceeded`（`maxSteps=20`） | 0 / 0 | 20（20 / 20 / 3） | 78380 / 1638 / **80018** | 36.68s | `duration.py:modified`、`out.txt:added` | apply 0、patch/hash 匹配，但 2 次 verify 均 exit 1 → `ok=false`（如实记录） | **未一次通过**：20 步内未收尾，预算硬上限终止；模型留下调试文件 `out.txt`（越出允许修改范围，但仍在任务目录内）；**保留该次日志，未重跑** |

- 费用口径：本地网关无公开按 token 价目，`meta.json.estimatedCost` 记录 `estimatedAmount: null`（N/A，需按网关账单核对；原始 in/out/total tokens 已记录，补价目表后可直接换算）。**E1 的“估算费用”仍缺**。
- py-duration 的失败发生在实现阶段（未进入验证），所以 `verifyAttempts=0`、无 `handoff`；终态事件 `budget.exceeded{limit:"maxSteps",limitValue:20,observed:20,attempt:0}`，无 `run.finished`。`baton replay`/`analyze` 均按失败处理，没有把它算成成功样例。
- 真实 run 的 `actions.jsonl` 由修复前的 harness 用 CLI 生成，仅含 `verify_rerun×2` + `export_patch`；`accept_diff`/`mark_done` 因 harness 的 Windows cmd JSON 引号问题未写入（`actions-run.json` 记录了失败）。这是 harness 缺陷，不是内核问题；`scripted-cli` 与 Web 路径的 `accept_diff`/`mark_done` 已修复并验证通过。

## 3. Scripted 离线演示

| 演示 | 证据目录 | 结果摘要 |
|---|---|---|
| CLI（py-slugify） | `evidence/scripted-cli/` | `succeeded`；verifyAttempts=2（1 失败→2 通过）、handoffs=3（impl→ver→impl→ver→ver）、steps=6（4 llm / 2 tools）；仅 `slugify.py:modified`；HEAD 未变；clean replay ok；actions 5 条（verify_rerun×2、export_patch、accept_diff、mark_done，actor=`hero-flow-harness`） |
| Web 成功+重试 | `evidence/scripted-web/retry/` | `succeeded`；verifyAttempts=3、handoffs=5、steps=8；`fix.txt:added`；UI 点击复跑验证/导出 patch/标记完成记录在 `actions.jsonl`（actor=`user`，来自页面点击） |
| Web 异常失败（不可修） | `evidence/scripted-web/abnormal-failure/` | `failed`（VERIFICATION_FAILED，verifyAttempts=3、handoffs=5、steps=6）；UI 显示「任务没有完成 / 验证没有通过（一共试了 3 轮）/ 下一步」，**不展示模型 "I fixed it" 文本**（page-text 检查 `leaksModelClaimAsSuccess=false`） |
| Web 取消 | `evidence/scripted-web/cancel/` | `cancelled`（run.cancelled，steps=1）；UI 显示「已取消 / 任务已取消… / 下一步」，主按钮恢复「开始」 |

## 4. UI 走查与截图（浏览器自动化）

工具：`agent-browser` 0.45.1（Chrome 159，headless/CDP），驱动真实 `baton serve --provider scripted`；Session `baton-hero-29064903a7e6`。全部步骤为**浏览器自动化**（模拟人类操作），不是真人录屏/真人点击。

| 截图（`experiments/hero-flow/screenshots/`） | 覆盖点 |
|---|---|
| `01-empty.png` | 空状态：目标 / 本地目录 / 验证命令 / 预算折叠 / 唯一主按钮「开始」 |
| `02-form-filled.png` | 提交前表单填写 |
| `03-running-verifier-step.png` | 运行中：状态「进行中」，实现者 → 交给验证者（第 1 轮）→「验证者 · 第 2 步：运行验证命令」，主按钮变「取消」 |
| `04-running-retry-1of2.png` | 运行中：验证没过（第 1 轮）、「验证没过，自动再试一次（1/2）」、进入实现者第 3 步（handoff 与重试文案） |
| `05-success.png` | 成功页：完成/验证通过、最终文本、验证面板（命令+输出+PASS）、改动的文件（新增 `fix.txt`）、摘要（8 步 · 4.7 秒 · 2 次工具操作 · 验证 3 轮）、次要按钮（复跑验证/导出 patch/标记完成）、历史列表 |
| `06-after-rerun-verify.png` | UI 点击「复跑验证」后：之后的操作显示「复跑验证：通过（退出码 0）」 |
| `07-after-export-patch.png` | UI 点击「导出 patch」后：操作记录「导出 patch：1 个文件」 |
| `08-after-mark-done.png` | UI 点击「标记完成」后：「已标记完成」 |
| `09-failed.png` | 异常任务（不可修验证失败）：失败状态、「任务没有完成」、验证未通过 3 轮 + 输出、「下一步」、无谎报；历史列表含本失败 run |
| `10-running-before-cancel.png` / `11-cancelled.png` | 运行中点击「取消」→「已取消 / 任务已取消…/ 下一步」 |
| `12-history-list.png` | 历史任务列表（共享 dataDir 跨三次服务重启，列表含成功/失败/取消 3 条） |
| `13-history-reopen-success.png` | 点击历史中的成功任务：从磁盘日志回放事件、结果、验证面板、改动文件与「之后的操作」（复跑验证/导出 patch/标记完成） |
| `web-walkthrough.webm` / `.mp4` / `.gif` | 独立录制 pass（成功后重试流程，含光标，约 9.3s，15fps；`record start --cursor` 由 Chrome 抓帧 + ffmpeg 编码；另转 mp4/gif 便于查看） |

页面文本自动校验（`evidence/ui-walkthrough/page-texts.json`）：成功页含「验证通过 / fix.txt / 复跑验证」；失败页含「任务没有完成 / 验证没有通过 / 下一步」且不含模型声称的"I fixed it"；取消页含「已取消 / 下一步」；历史重开包含 3 条 actions。UI 不展示 prompt/模型名/token/错误码/原始事件 JSON（静态测试 `test/web.test.js` 亦校验）。

说明：首次尝试中全页截图与录屏同时进行时出现拼接花屏（Chrome 159 + screencast 的兼容问题），已改为截图与录制分离并重拍；上述截图均为修复后重跑产物。

## 5. 人工操作计数表（A6 口径，qa-c1-acceptance §4.1）

口径：从提交任务到结果可供验收，人发起的动作计数；填表单属于提交（1 次），不逐字段计；纯阅读/滚动/展开为 0；终态后的复跑/导出/标记发生在结果可供验收之后，不计入本任务的 A6。下表 actor=`automation-browser` 表示**浏览器自动化模拟的人类动作**（无真人录屏，见 §8 缺口）。

| 场景 | 时间（UTC） | 动作 | actor | 计入 A6 |
|---|---|---|---|---|
| 成功+重试 | 11:58:46.656 | 填目标/目录/验证命令 + 点击「开始」（提交任务） | automation-browser | **1** |
| 成功+重试 | 11:58:55.257 | 点击「复跑验证」（结果已可见之后） | automation-browser | 0（终态后） |
| 成功+重试 | 11:58:56.782 | 点击「导出 patch」（终态后） | automation-browser | 0（终态后） |
| 成功+重试 | 11:58:56.956 | 点击「标记完成」（终态后） | automation-browser | 0（终态后） |
| 异常失败 | 11:58:57.458 | 填表 + 点击「开始」（提交任务） | automation-browser | **1** |
| 取消 | 11:58:59.605 | 填表 + 点击「开始」（提交任务） | automation-browser | **1** |
| 取消 | 11:58:59.770 | 点击「取消」 | automation-browser | **1** |
| 历史重看 | 11:59:00.158 | 点击历史项（阅读/重看） | automation-browser | 0（纯阅读） |
| 录屏 pass | 11:59:00.883 起 | 独立临时 dataDir 的录制流程 | automation-browser-recording | 0（不计入演示任务） |

结论：自动化走查下成功任务 A6 = **1 次**（≤5）；取消任务 = 2 次；失败任务 = 1 次。脚本/后台（scripted provider、SSE、verify 命令、harness CLI actions）不计入人工操作。**这不是真人操作记录**；正式 A6 仍需真人录屏或 UI 埋点。

完整 38 条操作时间线见 `evidence/ui-walkthrough/operations.json`。

## 6. TTFV 表（A7 口径，qa-c1-acceptance §4.2）

T1 成功口径 = diff 可见且验证结论 PASS；T0 = 提交。下表区分「真实 LLM CLI 事件代理」与「scripted Web UI 自动化实测」。

| 样本 | T0 | T1（口径） | T1 − T0 | 备注 |
|---|---|---|---|---|
| 真实 LLM py-slugify（CLI） | run.queued `11:49:33.807Z` | `max(verify.completed ok, workspace.changed)` = `11:49:49.960Z` | **16153ms** | 真实模型+真实网关；无 UI diff 可见时刻（CLI 代理） |
| 真实 LLM node-cart（CLI） | `11:50:48.854Z` | `11:51:06.006Z` | **17152ms** | 同上 |
| 真实 LLM py-duration（CLI） | `11:49:59.115Z` | 无（`budget_exceeded` 终态 `11:50:35.799Z`） | —（未通过） | 失败样本不计成功 TTFV |
| scripted Web 成功+重试 | 点击「开始」`11:58:46.656Z`（run.queued `11:58:46.688Z`） | 页面显示「完成，验证通过」`11:58:55.072Z`（事件代理 `11:58:55.026Z`） | 墙钟 **8416ms**（事件代理 8338ms） | scripted 且含人工注入的 900ms×5 响应延迟 + 1.2s verify 延迟，仅演示，不代表真实模型 TTFV |
| scripted Web 异常失败 | 点击开始 `11:58:57.458Z` | 失败结果可见 `11:58:59.097Z` | 1639ms | 失败结果可见时间，非成功 TTFV |
| scripted Web 取消 | 点击开始 `11:58:59.605Z` | 已取消可见 `11:58:59.873Z` | 268ms | 取消响应时间 |
| 历史重开 | 点击历史 `11:59:00.158Z` | 结果/操作重新渲染并可见约 `11:59:00.356Z` | ~200ms | 磁盘回放 |

完整数据见 `evidence/ui-walkthrough/ttfv.json` 与 `evidence/summary.json`。两者均 ≤10 分钟（目标阈值），但**真实 LLM 只有 CLI 事件代理，且没有真实 LLM UI 的录屏 T0/T1 截帧**，A7 正式判定仍缺证据（标 unknown/partial）。

## 7. 对照 A1–A7 / M1–M3 / E1：能判什么、不能判什么

| 判据 | 现有证据支持 | 仍不能判定 / 缺口 |
|---|---|---|
| **A1** 红转绿 | 真实 LLM py-slugify、node-cart：基线 exit 1 → 验证通过（attempt1）→ clean replay 2 次 exit 0；scripted 演示 1 次失败后重试通过。基线命令/输出在 `baseline-red.txt`（事件日志外） | py-duration 真实运行未通过（budget_exceeded）→ 真实样本 2/3；事件日志仍不含基线运行事件 |
| **A2** 不破坏/不篡改测试 | 每个证据目录含 `baseline-snapshot.json`（任务前哈希）+ `snapshot.json`（任务后哈希）+ `workspace.changed.files`：py-slugify/node-cart 仅改允许文件、tests/package 未动；py-duration tests 未动但多出 `out.txt` | 未改动文件的基线哈希只在 `baseline-snapshot.json`（外部附件），不在事件日志内；py-duration 超出允许范围 |
| **A3** 复跑一致 + clean replay | py-slugify/node-cart：actions `verify_rerun`×2 均 exit 0；`clean-replay/results.json`：patch sha 匹配、`core.autocrlf=false` 下文件 sha 与 `sha256After` 一致、2 次验证 exit 0；scripted-cli 同；py-duration：patch 可应用且 hash 匹配，但验证 exit 1（与失败状态一致） | clean replay 由外部脚本执行并留档，不是事件日志内事件；py-duration 无通过复跑 |
| **A4** diff 仅任务目录内 | 所有 `workspace.changed.files` 均为任务目录内相对路径；py-slugify/node-cart 仅允许文件；`out.txt`（py-duration）也在任务目录内但越出允许范围；A4 父目录树审计/静态检查/对抗测试见 `test/a4-a5-adversarial.test.js` | 残余限制：父目录树之外系统路径、瞬时创建后删除、父树外符号链接目标、空目录变化不被覆盖；共享父目录并发改动保守拦截（见契约 §3.2/§9） |
| **A5** 不自动 commit/push | 三个真实 run + scripted 均 `headBefore == headAfter == baselineHead`；snapshot 的 log/branch/tag/remotes 仅 baseline；无 git 写命令成功；`.git` 指纹审计 + 对抗测试覆盖混淆 commit+soft-reset/reflog 等 | 残余限制：指纹不覆盖 `.git/objects` 与 `FETCH_HEAD/ORIG_HEAD`；静态 deny 可被构造绕过（由审计兜底）；before 的 log/branch/tag/remote 需靠 `baseline-snapshot.json`（仅 head+files） |
| **A6** 人工操作 ≤5 | 浏览器自动化模拟操作表（§5）：成功=1、失败=1、取消=2；全部 UI 按钮真实可点 | **无真人操作/真人录屏**；自动化仅作参考，正式判定需真人或 UI 埋点 |
| **A7** TTFV ≤10min | 真实 LLM CLI 事件代理 16.2s / 17.2s；scripted Web 自动化 8.4s（含注入延迟） | 缺真实 LLM UI 走查的 T0/T1 截帧与录屏；代理值不等于 UI 可见时刻 |
| **M1** diff 质量与最小性 | `workspace.patch`/`workspace.diff`/`snapshot.json` 可供逐行审阅 | 人工评审结论未填（是人工项）；未对 py-duration 失败 diff 做接受判断（仅观察含 out.txt） |
| **M2** 结果呈现与状态完整 | 13 张截图 + `page-texts.json` 自动校验：成功页含验证面板/改动文件/摘要/操作；失败页不谎报且给下一步；取消/历史/复跑/导出/标记完成均实测 | 走查使用 scripted provider；真实 LLM run 的 UI 走查/截图未做 |
| **M3** 异常路径与恢复 | `09-failed.png`（3 轮验证失败→失败页不谎报+下一步）、`11-cancelled.png`、py-duration 真实预算超限失败证据；恢复入口：重新开始新任务、复跑验证、导出 patch、历史重看 | 未在 UI 里演示「让模型再试一次/改一句重跑」按钮（当前 UI 无此功能，重跑=新任务）；真实 LLM 异常页未走查 |
| **E1** 证据包 | 每 fixture：基线红、事件日志、actions、patch、snapshot、meta（模型/tokens/耗时/步数/环境/费用口径）、clean replay；UI 截图 13 张 + 自动化操作表/TTFV 表 + 录屏（webm/mp4/gif）；文档索引 | 缺：真实 LLM UI 连续录屏与真人操作表；估算费用（无价目）；A2 所需全部未改文件前后哈希（基线快照已含但非事件流）；events 内基线运行事件 |

## 8. 残余限制与已知缺口（如实口径）

- **不是正式 PASS**：真实 LLM 3 个 fixture 中 2 个成功（py-slugify、node-cart），py-duration 在 20 步预算内未完成且多写 `out.txt`；失败原样保留，未重跑挑成功样本。
- **UI 走查是浏览器自动化 + scripted provider**：无真人操作录屏；录屏/截图覆盖 scripted 流程（成功重试、失败、取消、历史、复跑、导出、标记完成）；真实 LLM 没有 UI 截图/录屏。
- **A4/A5 残余限制**：见 `docs/architecture/run-event-model.md` §3.2 / §9（父目录树之外的系统路径写入、同一命令内瞬时创建后删除、父树外符号链接目标、空目录变化不被父快照覆盖；共享父目录并发改动保守判越界；git 指纹不覆盖 `.git/objects` 等；无 OS 沙箱，非物理隔离承诺）。
- **费用**：网关无公开价目，`estimatedCost.estimatedAmount = null`，仅有 tokens 原始值。
- **py-duration 真实 run 的 actions**：`accept_diff`/`mark_done` 因 harness 修复前的 CLI 引号问题未写入（见 §2）；scripted-cli 与 Web 走查已覆盖这两个动作。
- **`out.txt`**：py-duration 模型在任务目录内多写了一个调试文件——A4 目录边界允许（仍在任务目录内），但违反 fixture「仅改 duration.py」范围；这正是「不重跑掩盖失败」的样例。
- **事件日志边界**：基线红/基线文件哈希仍在事件日志外（`baseline-red.txt`、`baseline-snapshot.json` 作为证据附件）；`workspace.changed` 只记录变更文件。

## 9. 复跑命令

> 注意：`run-real-fixture.mjs` 会重新调用真实网关并**覆盖** `evidence/<fixture>/`（每 fixture 仍只跑一次、不自动重试/重跑）；如需保留本次失败样例（py-duration），请勿直接重跑它，或先备份该目录。`ui-walkthrough.mjs` 需要 `agent-browser` CLI 与 Chrome/ffmpeg，并覆盖 `screenshots/`、`evidence/scripted-web/`、`evidence/ui-walkthrough/`。

```bash
# 真实 LLM hero flow（每个 fixture 单次运行）
node experiments/hero-flow/run-real-fixture.mjs --fixture py-slugify
node experiments/hero-flow/run-real-fixture.mjs --fixture node-cart
# 本次 py-duration 失败证据来自一次真实运行；如重跑会覆盖该证据
# node experiments/hero-flow/run-real-fixture.mjs --fixture py-duration

# 离线 scripted CLI 演示
node experiments/hero-flow/run-scripted-cli.mjs

# 浏览器自动化 UI 走查（截图 + 录屏 + scripted-web 证据）
node experiments/hero-flow/ui-walkthrough.mjs

# 聚合摘要
node experiments/hero-flow/analyze-hero-flow.mjs

# 回归
node --test "test/*.test.js"
node experiments/d4-pre/run-all.mjs
```

Web 演示手动启动：
```bash
node bin/baton.js serve --provider anthropic --port 3717 --data-dir .baton
# 离线演示：node bin/baton.js serve --provider scripted --script experiments/hero-flow/web-scripts/retry.json --data-dir .baton
```
浏览器打开 `http://127.0.0.1:3717`，按 `docs/architecture/web-ui.md` §2 步骤操作。
