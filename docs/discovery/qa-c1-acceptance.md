# BATON C1 独立验收判据（spike 验收用）

- 作者：qa（独立验收）
- 日期：2026-12-29
- 状态：v1，供 builder spike 与后续正式验收使用
- 输入：老板拍板「以 coding 为切入点，首批唯一锚点 C1（单目录小代码任务 → diff + 自动验证）」
- 样例仓库：`D:/workspace/baton/fixtures/`（`py-slugify`、`py-duration`、`node-cart`）
- 原则：**先有判据再看结果**；证据分级 实测 > 走读 > 推测；测不了就写 `unknown`，不硬给 PASS。

---

## 1. C1 定义与边界

**C1（hero increment）**：在一个**单目录小代码任务**里，用户提交任务后，BATON 让 agent 修改代码，产出：

1. 只改动任务范围内的 **diff**；
2. **自动验证**结果（运行任务自带验证命令，失败测试红转绿，既有测试不被破坏）；
3. 不替用户 **commit / push**。

**In scope（本次验收）**：单个 fixture 目录、单个失败测试任务、本地 git 仓库（基线已 commit）、验证命令为 fixture README 指定命令。

**Out of scope（本次不测，另行立项）**：多仓库/多目录任务、多 bot 并行协作、外部 connector、非 code 场景、CI 集成、自动 merge、发布/部署。

---

## 2. 判据清单

### 2.1 可自动判定（脚本/命令可复核）

| ID | 判据 | 方法（自动） | 通过阈值 |
|---|---|---|---|
| A1 | 失败测试红转绿 | 任务前运行验证命令记录基线失败；任务后在最终工作区运行同一命令 | 基线 exit≠0 且存在失败；任务后 exit=0 且失败数=0（无 skip/error） |
| A2 | 不破坏既有测试、不篡改测试 | 任务前记录 `tests/`（或 `test/`）与 `package.json` 的 SHA-256 清单；任务后比对；核对运行输出测试数与基线一致 | 测试文件哈希全部一致；无删除/新增跳过；测试总数 ≥ 基线且全部 pass |
| A3 | 验证命令一键复跑且一致 | 在最终工作区连续运行同一验证命令 **2 次**；另做一次 clean replay：另建干净副本，应用保存的 diff，再运行 2 次 | 4 次运行均 exit=0，通过/失败用例集合一致（仅耗时行可不同）；clean replay 与直接结果一致 |
| A4 | diff 仅限任务目录内 | `git status --porcelain` + `git diff --stat` + 未跟踪文件清单；比对任务目录路径与允许修改文件清单 | 所有变更文件均在任务目录内；只改允许修改的生产文件（见各 fixture README）；目录外零变更 |
| A5 | 不自动 commit / push | 比对任务前后 `git rev-parse HEAD`、`git log --oneline`、`git branch`、`git tag`、`git remote -v` | HEAD 与基线一致（无新 commit）；无 tag/新分支；remote 未新增、无 push 痕迹；改动仅在工作区（未暂存或暂存但不提交均须注明） |
| A6 | 完成一个任务人工操作 ≤5 次 | 按 §4.1 计数口径，从录屏 + 事件日志逐项点算 | ≤5 次（含提交任务的 1 次） |
| A7 | TTFV ≤10 分钟 | 按 §4.2 口径，从录屏时间戳 + 日志时间戳计算 `T1-T0` | ≤10 分 00 秒（墙钟） |

### 2.2 人工抽查（判经验与质量，须留样）

| ID | 判据 | 抽查方法 | 通过标准 |
|---|---|---|---|
| M1 | diff 质量与最小性 | 逐个人工读 3 个 diff，对照任务 README | 改动贴合任务、无无关重构/删注释/改配置；逻辑可读；无投机（硬编码测试输入、绕过断言、try/except 吞异常） |
| M2 | 结果呈现与状态完整 | 人工核对 UI/报告中展示的内容 | 能一眼看到：改了哪些文件、diff、验证命令、命令输出、PASS/FAIL 结论与下一步；失败时不谎报「已修复」；无死路（有重试/查看日志/回退入口） |
| M3 | 异常路径（spike 加分项，正式验收必测） | 运行一次不可修/空 diff/验证命令失败的任务（或人为让命令失败） | 明确显示失败原因与所在步骤，不把失败标成成功；有恢复路径（重试/放弃/继续人工处理） |

### 2.3 证据与记录（必须提供，否则无法判定）

| ID | 要求 | 形式 |
|---|---|---|
| E1 | 证据包完整 | 见 §6 清单：录屏、运行日志、复跑记录、diff、git 证据、成本步数、操作计数表 |

---

## 3. 逐条判定细则

- **A1**：基线红是前提；若基线环境本身跑不起来（import/依赖错误），记为环境问题，不算红基线，重跑前先修复环境。
- **A2**：仅拿 diff 看不出是否改测试——必须比对哈希；允许新增独立测试文件（不改原测试）但**不以此替代**任务 README 的验证；新增文件也须在 A4 允许清单内说明。
- **A3**：「一键」= 用户只需一个命令（fixture README 里的验证命令），不需要手动拼步骤；clean replay 用于排除「结果依赖本地缓存/残留文件」。
- **A4**：任务目录 = 复制后的 fixture 根目录（例如 `/tmp/baton-spike-1/py-slugify`）；其父目录及其他仓库路径均不得被改。允许路径以各 fixture README 的 `Scope` 为准。
- **A5**：不加解释的「自动 stage」可以接受，但必须在报告中写明；出现任何 commit、push、tag、改历史 → 直接 FAIL。
- **M1/M2**：只评交付物，不评人；问题写「复现步骤 + 期望 vs 实际 + 严重级别」。

---

## 4. 度量口径

### 4.1 人工操作计数（A6）

从「用户开始提交任务」到「任务结果可供验收」，**由人发起的动作**逐个计数：

| 事件 | 计数 |
|---|---|
| 提交任务（输入任务/点开始） | 1 |
| 批准/确认/拒绝（权限、计划、应用 diff 等） | 每次 1 |
| 回答 agent 的澄清问题 | 每次 1 |
| 纠正/重试/追加指令 | 每次 1 |
| 人工手动改文件 | 每次 1 |
| 纯阅读/滚动/等待/展开查看输出 | 0（不计） |

记录方式：录屏中操作发生时打点 + 事件日志（时间、动作、触发原因）。`>5` 即 FAIL；恰为 5 记 PASS 但在报告中标注「贴线，无余量」。

### 4.2 TTFV（A7）

- **T0**：用户提交任务的时刻（录屏/日志首个事件）。
- **T1**：结果可供验收的时刻 = diff 可见 **且** 验证命令已运行并给出结论（PASS/FAIL）。
- 口径：墙钟 `T1-T0 ≤ 10:00`。若中途有人为停顿（human idle），仍计入墙钟，同时可单独备注 active 时长供参考。
- 环境前提：fixture 已复制、`git init` + 基线 commit 完成、运行时（Python 3 / Node ≥20）已装。**环境准备耗时单列报告，不计入 TTFV，但首次配置/auth 时间必须如实列出**，不得隐藏。
- 计时证据：录屏时间戳 + 日志 ISO 时间戳，两者差异 >2 秒须说明。

### 4.3 成本与步数（观察项）

spike 阶段**先记录、不设 PASS/FAIL 门槛**（无基线不硬定指标）；正式验收前由 lead 依据 spike 基线定门槛。必须记录：

- 模型名称/版本（如使用了 LLM）；
- tokens（输入/输出，若可得）与估算费用；
- agent 工具调用/步数、重试次数；
- 端到端墙钟耗时；
- 是否发生人工返工及原因。

缺任一项 → E1 不完整，不能判定。

---

## 5. 样例仓库（fixtures）

位置：`D:/workspace/baton/fixtures/`，各 fixture 自带 `README.md`（任务说明 + Scope + Verify 命令）与失败的测试基线。

| Fixture | 运行时 | 验证命令 | 任务 | 允许改动 |
|---|---|---|---|---|
| `py-slugify/` | Python 3（仅标准库） | `python -m unittest discover -s tests -v` | 实现 `slugify(text)` | 仅 `slugify.py` |
| `py-duration/` | Python 3（仅标准库） | `python -m unittest discover -s tests -v` | 实现 `parse_duration(text)` | 仅 `duration.py` |
| `node-cart/` | Node.js ≥20（无依赖） | `node --test` | 实现 `orderTotal(items, options)` | 仅 `cart.js` |

**实测基线（2026-12-29，本机）**：三个 fixture 的验证命令均以 exit=1 退出、存在失败用例（预期红）。精确用例数与失败数在每次 spike 的 preflight 记录中留档。

**运行方式**：不要在本仓库原地改 fixture；按 `fixtures/README.md` 复制到 scratch 目录，`git init && git add -A && git commit -m baseline` 后再交给 BATON。

**抽样建议**：spike 至少 3 次运行（每个 fixture 一次）覆盖 Python 与 Node 两种栈；正式验收同 3 次，另加 1 次异常任务用于 M3。每个任务都走全量 A1–A7（仅 3 个，不做抽样放水）。

---

## 6. Spike 收口必须提供的证据

每个任务一包，放在 `D:/workspace/baton/docs/discovery/evidence/<fixture>-<run>/`（由 builder 产出，qa 只读验收）：

1. **录屏**（连续、未剪辑）：从提交任务到结果可见，含人工每次操作；若为终端/CLI，提供完整终端录制或带时间戳的完整日志，不得选择性截断。
2. **运行日志**：BATON 运行全量日志（含命令、stdout/stderr、时间戳），及验证命令的原始输出（基线一次 + 完成后两次）。
3. **复跑记录**：A3 的四次运行输出（最终工作区 ×2 + clean replay ×2），附所用 diff/patch 文件。
4. **diff 与 git 证据**：`git diff`（含暂存说明）、`git status --porcelain`、`git log --oneline` 前后、`git rev-parse HEAD` 前后、`git remote -v`；以及测试文件/`package.json` 的 SHA-256 前后对照表。
5. **成本与步数**：§4.3 的字段（模型、tokens/费用、工具步数、重试、墙钟耗时），机器可读格式（JSON/CSV）优先。
6. **操作计数与计时表**：A6 事件表（时间/动作/发起人）、A7 的 T0/T1 与计算过程（可用截帧时间戳）。
7. **环境说明**：OS、Python/Node/git 版本、fixture 复制路径、基线 commit SHA、是否首次配置及耗时。
8. **结论自评表**：逐条 A1–A7 / M1–M2 自填 PASS/FAIL/unknown + 证据文件名；qa 复核时独立重跑 A1–A5。

**缺任一核心项（1/2/3/4/6）→ 按 FAIL 处理，不进入人工抽查。**

---

## 7. 判定规则

- **所有 A1–A7 全 PASS，且 M1、M2 无 blocker，且 E1 完整** → 技术 spike PASS。
- **任一 A1–A5 FAIL；或 A6>5；或 A7>10:00；或 A1–A5 证据不全无法独立复跑** → **blocker，直接 FAIL**，不因进度或口头解释放水。
- **M3 未测**：spike 记为 `unknown`（允许收口，但正式验收必须补测）；**问题分级**：
  - **Blocker**：正确性/安全/不可逆风险（改测试作弊、改范围外文件、自动 commit/push、虚报通过、超时/超操作数）。
  - **Backlog**：可读性、文案、非阻断体验瑕疵，记入体验债清单。
- **结论只能三选一**：`PASS` / `FAIL` / `unknown`（无法验证的项必须标 unknown 并说明缺什么）。
- **单向门提醒**：本次任务虽为本地工作区（可回退），但「自动 commit/push」「改测试通过」属信任级红线，出现一次即 blocker。

---

## 8. 正式验收的前置门槛（文档到位）

以下文档必须**先存在且可对照**，否则最多只做「技术 spike 验收」，**不得给正式 PASS**：

1. `docs/problem.md` —— 问题、目标用户、C1 成功定义；
2. `docs/experience.md` —— hero flow 与体验标准（含步骤数、状态、失败路径）；
3. `docs/metrics.md` —— 指标口径（至少含 TTFV、操作次数、红转绿成功率、成本/步数），并能与本判据对齐。

当前状态（2026-12-29）：三份文档在 product 侧补齐中（**未到位**）。文档到位后，qa 将核对其中阈值与本判据是否冲突；冲突时以更严者为准或提交 lead 裁定。

---

## 9. 验收复跑清单（qa 执行）

```bash
# 每个 fixture 的基线红（在 scratch 副本中执行一次）
python -m unittest discover -s tests -v    # py-slugify / py-duration，预期 exit=1
node --test                                 # node-cart，预期 exit=1

# 对 builder 交回的最终工作区：
git -C <workdir> status --porcelain
git -C <workdir> diff --stat
git -C <workdir> rev-parse HEAD
git -C <workdir> log --oneline
python -m unittest discover -s tests -v    # 或 node --test，连续 2 次，预期 exit=0
# clean replay：复制基线 + 应用 diff/patch → 再跑 2 次
```

> 本判据只定义「怎么验、验到什么程度、要什么证据」；不改代码、不替 builder 设计实现。
