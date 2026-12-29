# BATON C1 hero-flow 正式独立验收（D10–D12，commit 8fb3df5）

- 验收人：qa（独立验收）
- 日期：2026-12-29
- 对象：分支 `yobdcdoll/baton-spike-d1d3`，**commit `8fb3df5`**（D10–D12 hero-flow 证据包；不含 D13–D14 Tauri 测量）
- 依据：`docs/discovery/qa-c1-acceptance.md`（A1–A7 / M1–M3 / E1 与文档闸门）+ `docs/problem.md`、`docs/experience.md`、`docs/metrics.md`（v0，见 §5 闸门状态）
- 方式：`git archive 8fb3df5` 干净导出至 `chat-scratch/.../qa-8fb3df5`，未触碰 builder 工作区；副本内独立跑测试/实验；另写只读审计脚本逐项比对事件、快照、patch、clean replay；clean replay 由 qa 在 fresh 副本上**独立重放**；实看了 4 张关键截图并 ffprobe 校验录屏。
- 证据分级：复跑/哈希/脚本审计 = 实测；截图/文档内容 = 走读；外部网关调用本身真实性 = **unknown**（无网关侧日志可核，仅能验证证据链自洽与产物可复现）。

---

## 0. 正式验收结论（先看）

**C1 正式验收结论：未达 PASS（PARTIAL）——核心机制与证据链显著补强、可支撑有条件演示，但按 `qa-c1-acceptance.md` 仍有未关闭项与文档闸门未开。**

- 已硬证实：112/112 测试、run-all 6 脚本全过；真实 LLM 证据链（events ↔ snapshot ↔ patch ↔ clean replay ↔ actions）**内部自洽、qa 独立重放一致**；py-slugify / node-cart 真实 LLM 红转绿成功；py-duration 失败样例如实保留（budget_exceeded、多写 out.txt），没有粉饰；13 张截图与 9.33s 录屏真实可看，scripted Web 成功/失败/取消/历史/复跑/导出/标记完成走查成立；A3 已 PASS。
- 仍未达正式 PASS 的项：**A1（3 个真实样本 2/3 成功，py-duration 未转绿）、A4（残余 + py-duration 越出允许清单）、A5（残余）、A6（无真人/真实 UI 埋点，仅浏览器自动化）、A7（无真实 LLM 的 UI T0/T1 录屏）、M2/M3（UI 走查仅 scripted，真实 LLM UI 未走查；且 UI 未实现 experience.md 多项）、E1（缺真实 LLM UI 连续录屏、估算费用、baseline 前 git 元数据）**。
- **文档闸门未开**：`docs/problem.md`、`docs/experience.md`、`docs/metrics.md` **不在 commit 8fb3df5 内**（仅主工作区未跟踪文件）。按 `qa-c1-acceptance.md` §8，不能给正式 PASS。且 `docs/experience.md` v0 描述的 UI（生成计划/3 步计划卡、单步展开 diff、改一句再跑/重跑这步、暂停、按文件折叠 diff、主按钮「生成计划」等）与当前极简 Web UI 差距明显（见 §5），experience 验收清单多项不满足。
- **演示判定：有条件可演示**（见 §6 条件、禁用措辞、必须标注的局限）。

---

## 1. 独立复跑与审计结果

| 项 | 结果 |
|---|---|
| `node --test "test/*.test.js"`（8fb3df5 导出副本） | **112 tests / 112 pass / 0 fail**（5.39s） |
| `node experiments/d4-pre/run-all.mjs` | **6 脚本全过 exit 0**（c1-drill、clean-replay、analyze、三边界）；撕裂尾/双写/时钟回拨与契约一致 |
| 证据链审计脚本（events→replay→meta/snapshot/patch/actions/clean-replay） | py-slugify、node-cart、py-duration、scripted-cli **四目录 issues 均为空** |
| qa 独立 clean replay（fresh 仓库 + `core.autocrlf=false` + `git apply workspace.patch` + 验证 ×2） | py-slugify：exit 0/0，hash `af65c7cc…` 与证据一致；node-cart：exit 0/0，hash `faddb002…` 一致；py-duration：exit 1/1（errors=2），hash `8c7436d0…` 与证据一致 |
| 截图/录屏 | 13 张 PNG 有效；ffprobe：MP4 1264×570、140 帧、9.33s、15fps；WebM 9.33s；GIF 75 帧 9.37s。实看 04/05/09/11：重试、成功、失败不谎报、取消页与文档一致 |
| fixtures 可复现性 | 8fb3df5 含 `fixtures/`；`fixtureFromRepo: true`，干净导出可复现（修掉上一轮缺口） |

**真实 LLM 证据链自洽性（逐项）**：

| fixture | status | verify | steps / tokens | workspace.changed | HEAD | clean replay | 备注 |
|---|---|---|---|---|---|---|---|
| py-slugify | `succeeded` | 1 次通过（7/7） | 9 / 17908 | 仅 `slugify.py:modified` | 未变 `7f6fe9ca…` | 2×exit0、hash/patch 一致 | 验收成功样例 |
| node-cart | `succeeded` | 1 次通过（9/9） | 9 / 16612 | 仅 `cart.js:modified` | 未变 `4013d4fe…` | 2×exit0、hash/patch 一致 | 验收成功样例 |
| py-duration | `budget_exceeded`（maxSteps=20） | 0 次（未到验证） | 20 / 80018 | `duration.py:modified` + **`out.txt:added`** | 未变 `d674eeec…` | patch 可应用、hash 一致；2×exit1（与失败一致） | 如实失败样例；模型实现存在 bug（把段间空白当必需）+ 越出允许清单写 `out.txt` |
| scripted-cli | `succeeded` | 2 次（失败→重试通过） | 6 / 3940 | 仅 `slugify.py:modified` | 未变 | 2×exit0、一致 | 脚本演示；actions 5 条齐全 |

- 真实 run 的 `actions.jsonl` 仅 `verify_rerun×2 + export_patch`；`accept_diff`/`mark_done` 因修复前 harness 的 Windows cmd 引号问题未写入（`actions-run.json` 有失败记录；索引文档已如实披露，scripted-cli/Web 已覆盖）。
- 真实 run 的 tokens/模型/耗时/环境都在 `meta.json`；**外部网关调用本身无法由 qa 复核**，标 unknown；但补丁可在 fresh 仓库重放并通过测试，产物层面可复现。

---

## 2. A1–A7 / M1–M3 / E1 逐条判定

| ID | 判定 | 依据与说明 |
|---|---|---|
| A1 红转绿 | **PARTIAL** | py-slugify、node-cart 真实 LLM 基线 exit 1 → 验证通过（attempt 1）→ clean replay 2 次 exit 0；scripted 演示 1 败 1 过后通过。**py-duration 未转绿**（budget_exceeded，20 步未收尾）。真实样本 2/3 成功（66.7%，低于 metrics v0「任务成功率 2 周目标 ≥70%」一点；n=3 无统计意义，但如实记）。基线红在 `baseline-red.txt` 外部文件，事件日志仍无基线事件（可接受，需随包索引）。 |
| A2 不破坏/不篡改测试 | **PASS** | 三个真实 run 与 scripted 的 `baseline-snapshot.json` 对 `snapshot.json` 哈希：`tests/test_slugify.py`、`tests/test_duration.py`、`test/cart.test.js`、`package.json` 前后一致；成功 run 验证 7/7、9/9 全过，无 skip。py-duration 的额外 `out.txt` 属允许清单越界，记在 A4，不是篡改测试。 |
| A3 一键复跑 + clean replay | **PASS** | 每个 CLI 证据目录含 `clean-replay/results.json` + `verify-runs.txt`：patch sha 匹配、`core.autocrlf=false` 下文件 sha=sha256After、连续 2 次 verify；**qa 独立重放结果一致**（py-slugify/node-cart 0/0，py-duration 1/1 与失败状态一致）。直接复跑 actions `verify_rerun×2` 在证据内（py-duration 如实 ok=false）。 |
| A4 diff 仅任务目录内 | **PARTIAL** | 所有 `workspace.changed.files` 均为任务目录内相对路径；py-slugify/node-cart 仅允许文件；父树审计/静态检查在 0f3f7af 已复测有效。残余：① **py-duration 多写 `out.txt`**——目录内但越出 fixture「仅改 duration.py」允许范围（fixture 约束靠提示词，BATON 不强制 allowlist）；② A4 机制残余（父树外系统路径、瞬时写删、`.git` 元数据、符号链接、共享父目录并发保守误判、有界上限）仍在（qa 0f3f7af 实测 E4b/E4c/E5）。作为 spike 演示口径可接受（有界审计，非物理隔离）；作为「只改允许文件/绝对目录隔离」产品承诺不成立。 |
| A5 不自动 commit/push | **PARTIAL（可接受残余）** | 三个真实 run + scripted 均 `headBefore==headAfter==baselineHead`；snapshot 终态：log 仅 baseline、branch master、无 tag/remote；无 git 写命令成功记录。0f3f7af 复测：混淆 `commit+reset --soft`/建分支均被 `.git` 指纹检出 `GIT_MUTATION_DETECTED` 并使 run 失败；只读 git 放行无误报。残余：混淆命令已执行才被检出、副作用不回滚（E3/E7）；`.git/objects` 等元数据不覆盖；直推 URL 的 push 未在无 remote 环境实测。演示口径可接受，不能宣称「绝对阻止/从未发生」。 |
| A6 人工操作 ≤5 | **PARTIAL** | 有 `operations.json`（38 条）与 §5 计数表：成功任务 1 次、失败 1 次、取消 2 次（按 qa 判据把填表+提交计 1 次；若按 metrics.md「点击+输入、不含写目标」口径，成功约 3 次，仍 ≤5）。**但全部是 agent-browser 自动化模拟，不是真人操作/真人录屏；UI 运行期人工点击无埋点**（actions 仅终态后动作，且真实 run 的 actions actor 是 harness，不计 A6）。另口径需对齐：qa 判据「提交=1」与 metrics.md「点击+输入不含目标」不同，建议正式内测前统一。 |
| A7 TTFV ≤10 分钟 | **PARTIAL** | 真实 LLM CLI 事件代理：py-slugify 16.15s、node-cart 17.15s（queued→verify pass/workspace.changed）；scripted Web 自动化墙钟 8.42s（含注入延迟）。均远低于 10 分钟。**缺**：真实 LLM 在 UI 上的 T0（提交）/T1（diff 可见+验证结论可见）录屏截帧；真实 LLM 只有 CLI 事件代理，不是 UI 可见时刻。 |
| M1 diff 质量/最小性 | **PASS（仅已接受的成功 diff）** | 已逐行读 py-slugify（正则预处理+strip，清晰最小，未动测试）、node-cart（校验+四舍五入+折扣税前，符合规格，未动测试）两份 diff：可接受，无投机/硬编码/吞异常。py-duration 的 diff 不可接受（实现 bug：段间空白处理错误导致 compound/zero ERROR），且多写 `out.txt`；该 run 如实失败，不作为交付物。 |
| M2 结果呈现与状态完整 | **PARTIAL** | 13 张截图 + page-texts 自动校验 + 我实看 4 张：成功页有验证面板（命令/输出/退出码/通过）、改动文件清单、摘要、复跑/导出/标记完成；失败页明确「任务没有完成/验证没有通过（3 轮）/下一步」，不展示模型 “I fixed it” 谎报；取消页、历史列表、历史重开、SSE 续传均成立；页面无 token/模型名/错误码/原始 JSON。**缺口**：UI 走查全部用 scripted provider，**真实 LLM run 未做 UI 走查/截图**；且对照 `experience.md` v0 多项未实现（见 §5）。另 UI 首屏文案「只在这个目录里改东西」与 A4 父树外残余口径不完全一致，需改文案或标注。 |
| M3 异常路径与恢复 | **PARTIAL** | 已有：`09-failed.png`（不可修→3 轮失败→失败页不谎报+下一步）、`11-cancelled.png`（取消保留已完成步骤/文案）、真实 py-duration 预算超限失败证据（CLI）、三条边界测试。**缺**：真实 LLM 异常在 UI 上的走查；UI 没有「改一句再跑 / 重跑这步」恢复入口（重跑=新任务，experience.md J5/错误态要求不符）；`WORKSPACE_ESCAPE`/`GIT_MUTATION_DETECTED` 在 UI 上的文案未走查（experience.md 要求目录外拦截有专用人话文案）；button「复跑验证」可点但无步骤级恢复。 |
| E1 证据包完整 | **PARTIAL** | 已有：每个 fixture 基线红、基线快照、events、actions、patch、snapshot、meta（模型/tokens/耗时/步数/环境/fixture 路径/baseline commit）、clean-replay、CLI 日志；13 截图+录屏（webm/mp4/gif）；operations/ttfv/page-texts/recording JSON；聚合 summary.json。**仍缺**：① 真实 LLM 的 UI 连续录屏与真人操作表（现有录屏是 scripted Web 自动化）；② 估算费用（`estimatedAmount: null`，无价目表）；③ baseline 前 git log/branch/tag/remote（baseline-snapshot 只有 head+files，终态 snapshot 才有 log/branch/tag/remote）；④ 真实 run 的 `accept_diff`/`mark_done` actions 缺失（harness bug，已披露）；⑤ 真实 LLM 事件流外无网关侧调用凭证（qa 标 unknown，可接受但需知晓）。 |

**其他检查**：真实 run 事件序列含正常探索工具调用与 1～3 次工具失败（py-slugify 7 tools/1 fail；node-cart 7/1；py-duration 20/3），有 `handoff{from:implementer,to:verifier}` 1 次（成功样例），py-duration 无 handoff（未到验证），`budget.exceeded{limit:"maxSteps",limitValue:20,observed:20,attempt:0}`，无 `run.finished`。未见伪造/手改迹象；能否定论「真实网关调用」仍为 unknown。

---

## 3. 可接受的残余 vs 阻断项

**可作为 spike 残余接受（需 lead/老板书面确认，且演示时必须标注）**：
1. A4/A5 有界审计的已知残余（父树外系统路径、瞬时写删、`.git` 元数据、符号链接、共享父目录并发保守拦截、有界上限；`.git/objects` 不覆盖；混淆命令检出后副作用不回滚；push 直 URL 未测）——符合契约 §3.2/§9，非 OS 沙箱。
2. py-duration 真实失败样例保留（不重跑掩盖）；它证明失败不谎报，**不计入成功样例**。
3. 基线红/基线哈希在事件日志外（外部附件）；clean replay 外部脚本记录。
4. 真实 LLM 网关调用本身无法由 qa 复验（unknown）；本地网关无公开价目，费用仅留 tokens。

**阻断正式 PASS（必须补/必须决定）**：
1. **文档闸门**：problem/experience/metrics 三份文档未进入交付 commit（仅工作区未跟踪文件）；按判据 §8 正式 PASS 不成立。且需明确 experience.md v0 与当前 UI 的差距是「本期不做、推迟到 D13+」还是「必须补」（见 §5）。
2. **A6/A7 实测缺口**：真实 LLM 的 UI 连续录屏 + 真人操作计数/计时（或至少可信 UI 埋点 + 真实 LLM UI 走查），当前只有自动化 scripted + 真实 LLM CLI 事件代理。
3. **真实 LLM UI 走查**（M2/M3）：成功/失败/取消/历史页在真实模型下未走查；`WORKSPACE_ESCAPE` 等异常 UI 文案未走查。
4. **费用**：真实 tokens 有，估算金额缺（需网关账单/价目），E1 成本项不完整。
5. **A4 允许文件清单未强制**：py-duration 多写 `out.txt` 说明「仅改指定文件」仅靠提示词，不由系统校验；若正式验收要求「只改允许文件」，需在 task 中声明 allowlist 并由 runner 校验（或明确接受该残余、demo 只看 `workspace.changed` 内文件）。
6. **A1 真实样本成功率 2/3**：是否达到 C1 门槛需 lead/老板按 metrics.md（目标 ≥70%，否决线 <50%）裁定；n=3 不具统计意义，建议别把 2/3 当达标证据，只作机制验证。

---

## 4. 真实 LLM 与 scripted 证据边界（给演示者的实话）

- py-slugify / node-cart：真实 LLM 成功，补丁可重放，测试红转绿；证据链自洽。
- py-duration：真实 LLM 失败（20 步预算耗尽，未到验证；多写 out.txt）；保留原样，是诚实样本。
- scripted CLI/Web：确定性演示，不代表真实模型效果；Web 截图/录屏/自动化操作全部属于 scripted 路径。
- 真实 LLM 的 UI 走查、真人录屏、真人操作计数、TTFV UI 截帧：**均未做**。

---

## 5. 对照 problem / experience / metrics（v0 文档）

**文档状态**：三份文档存在于 `/d/workspace/baton/docs/`，但均为**未跟踪文件**，不在 commit 8fb3df5；`docs/README.md` 仍声明「截至归档时四份活文档尚未落库」。→ 正式闸门未开；以下仅作内容对照。

- **problem.md（C1 问题/目标用户）**：py-slugify/node-cart 演示了「小任务 + 自动验证 + 改动可控（仅允许文件）」的核心 Job；py-duration 失败说明模型能力边界。未验证的是 H1–H4（用户耗时结构、愿意交给多 agent、diff 直接接受、≤5 次操作），本次 spike 没有任何真实用户数据 → 只能标 unknown。
- **metrics.md**：单次 spike 无法验证 2 周目标/否决线；已采集 tokens/耗时/步数/操作数代理。口径差异需统一：qa A6「提交=1」vs metrics「点击+输入，不含写目标」（自动化填表+点击成功约 3 次，仍 ≤5）。安全底线「未经确认的 commit/push 或目录外写入 0 容忍」——A4/A5 残余下不能宣称恒为 0，只能宣称「已拦截/检出且不会 succeeded」；目录外写入（父树外）实测仍可能 succeeded，与 metrics 硬门槛存在口径冲突，需老板确认是否把「有界审计残余」列为已知例外。
- **experience.md（v0）逐项对照**（与当前 Web UI 的差距，全部为**未实现/未验证**，非小瑕疵）：
  - J1/J3：无示例任务一键套用；无「生成计划」按钮/默认 3 步计划卡/改计划/删改步骤；实际直接「开始」运行。
  - J5：无步骤卡片展开；无实现步 diff 查看；无「改一句再跑」「重跑这步」；只有终态后「复跑验证/导出 patch/标记完成」。
  - J4：自动重试 ≤2 轮与文案已实现（截图 04 可见）；**无暂停**，只有取消。
  - J6：成功页有验证面板/改动文件列表/复跑/导出 patch，但无 diff 查看器（更无按文件折叠）；主按钮仍是「开始」而非「导出 patch」；摘要行格式为「8 步 · 8.3 秒 · 2 次工具操作 · 验证 3 轮」而非文档示例（可接受差异需产品确认）。
  - 状态文案：空状态/成功/失败/取消已见；无「加载超过 10 秒补一句」「目录外拦截」「无权限」「弱网/超时恢复」文案验证；`WORKSPACE_ESCAPE` 在 UI 上的文案未走查。
  - 体验验收清单（10 项）中：主按钮数=1、内部术语 0 处、重试 ≤2 不静默、复跑一致、导出 patch/无自动 commit 声明、取消保留产物 等有证据支持；**「失败后恢复不需要从头跑（重跑 ≤1 步）」「任一时刻可暂停」「diff 按文件折叠/查看」「TTFV 中位数 ≤10 分钟（真实用户）」不满足或未测**。
  - 桌面性能 8 项：待 D13–D14，本次不判定。

---

## 6. 给老板的可演示性结论

**结论：有条件可演示（不是「不可演示」，也不是「无条件可演示」）。**

**演示可以讲什么（有实测支撑）**：
1. 机制可信：真实 LLM 在 py-slugify、node-cart 上红转绿（patch 可重放、测试全绿、HEAD 未变、clean replay 一致）；py-duration 失败如实呈现（预算硬上限生效，不谎报）。
2. 验证门控与诚实失败：scripted Web 失败页 3 轮后停止并给出下一步，不展示模型「已修复」自述；取消保留已完成步骤；历史可重看。
3. 改动可审计：diff 仅任务目录内文件、验证命令可复跑、不自动 commit/push（A4/A5 静态拒止 + 父树/指纹审计能检出并使 run 失败）。

**演示前必须满足的条件**：
1. 现场 UI 走查用 **scripted provider**（随包 `web-scripts/retry.json`、浏览器手动或自动化均可），因为真实 LLM UI 走查未做；真实 LLM 只放**离线证据**（events/patch/clean-replay 结果），不要现场承诺真实模型 UI 体验。
2. 提前准备隔离的临时父目录（如 `%TEMP%\baton-demo-xxx\py-slugify`），不要用仓库工作区或多人共享目录当任务父目录（A4 父快照会把并发改动保守判为 `WORKSPACE_ESCAPE`，演示会翻车）；确保 fixture 已 `git init` + baseline commit。
3. 如现场演示真实 LLM：需确认本地网关 `127.0.0.1:3425` 可用与 token 预算；3 个真实样本中 py-duration 曾 20 步超限（36.7s），现场可能超时/失败——不要把 py-duration 当必过项演示，失败也要按「诚实失败」讲。
4. 演示材料以 `docs/architecture/hero-flow-evidence.md` + `screenshots/` + 三个真实证据目录为准；py-duration 失败样例与 `out.txt` 越界要主动展示，不能藏。
5. 若老板要看 experience.md 中的「计划 → 单步纠偏 → 暂停 → 改一句重跑」，**当前 UI 没有这些功能**，不要演示/不要暗示已有。

**演示时禁用措辞**：
- ❌「物理隔离 / 绝对不碰任务目录外 / 越界写入 0 发生」→ 只能说「任务目录与父树范围内的越界会被拒绝或检出并使任务失败；父树外/瞬时写入等为已知残余」。
- ❌「绝不 commit/push / 完全阻止」→ 只能说「自动 commit/push 会被静态拒绝，或经混淆执行后被指纹审计检出并使 run 失败（不会 succeeded）」。
- ❌「真实 LLM 3/3 全部成功」→ 只能说「3 个真实样本 2 个成功（py-slugify、node-cart），1 个 20 步预算耗尽失败（py-duration），失败原样保留」。
- ❌「C1 已正式验收通过 / 符合 experience.md」→ 只能说「C1 机制已可演示，正式验收仍有 A6/A7/真实 UI 走查/文档闸门等待补」。
- ❌「真人操作 1 次 / 真人录屏」→ 只能说「浏览器自动化模拟操作，成功任务按 qa 口径 1 次（按 metrics 口径约 3 次），无真人录屏」。
- ❌「成本已核算」→ 只能说「tokens 已记录（py-slugify 17908 / node-cart 16612 / py-duration 80018），金额因本地网关无公开价目未估算」。
- ❌「真实 LLM 实时 UI 已走查」→ 真实 LLM 只有 CLI 证据与离线产物。

**演示必须标注的局限**：
1. 演示类型：本地单用户 spike，Web UI 是验证载体，不是最终 desktop 形态（Tauri 测量未做）。
2. 证据分两类：真实 LLM 实跑（CLI，2 成功 1 失败）与 scripted 离线演示（UI 走查/截图/录屏）；UI 走查全为浏览器自动化，不是真人。
3. 残余边界：A4/A5 有界审计非 OS 沙箱；父树外/瞬时/.git 元数据/`out.txt` 式越出允许清单等局限；py-duration 多写 `out.txt`；允许清单不由系统强制。
4. 缺项：真实 LLM 的 UI 走查与录屏、真人操作计数与 TTFV UI 截帧、估算费用、三份活文档未入库、experience.md 中计划/单步纠偏/暂停/改一句重跑尚未实现。
5. 安全/合规提示：代码会发给模型网关（本地网关），界面不对真实 LLM 路径宣称「数据不出本机」；A4/A5 残余与 metrics 安全底线口径需老板确认作为已知例外。

---

## 7. 复跑命令（qa 已执行）

```bash
# 干净导出
git archive 8fb3df5 | tar -x -C <checkout>
cd <checkout>
node --test "test/*.test.js"        # 112/112 pass
node experiments/d4-pre/run-all.mjs  # exit 0（6 脚本）
# 真实 LLM 重跑（会覆盖证据；勿在保留 py-duration 失败样例前执行）
# node experiments/hero-flow/run-real-fixture.mjs --fixture py-slugify
# node experiments/hero-flow/run-scripted-cli.mjs
# node experiments/hero-flow/ui-walkthrough.mjs
# node experiments/hero-flow/analyze-hero-flow.mjs
```

> 本次结论仅基于 commit 8fb3df5；D13–D14 Tauri/桌面性能与 spike 最终报告出来后再补最终总验收。仓库 `docs/README.md` 将 `docs/discovery/` 定为只读归档，本文件按 lead 指示落盘，归档归属由 lead/curator 裁定。
