# BATON C1 内部 dogfooding 体验记录（scout）

- 日期：2026-12-30 ｜ 原型：`D:/workspace/orca-workspace/baton/baton-spike-d1d3`（HEAD `444c740`），CLI `node bin/baton.js` 与 Web `serve`
- 模型：`provider=anthropic`，本地网关 `http://127.0.0.1:3425`，`opencode-go/deepseek-v4.1-flash[1m]`（真实 LLM，非 scripted）
- 环境：Windows 11、Node v24.22.3、Python 3.13.14；任务全部在仓库外的独立 scratch 目录（`C:/Users/rose/AppData/Roaming/orca/chat-scratch/361cda03d78ff21b013eecf3ed4629e0/dogfooding/`）运行，未改仓库代码，未找外部用户。
- 口径：C1 = 单目录小代码任务 → diff + 自动验证；对照文档 `docs/discovery/scout-c1-demand.md` 的 20 条真实痛点。

## 0. 结论先看

1. **主流程跑通且产物可用**：3 个真实任务（1 个 fixture `py-slugify` + 2 个自己的小任务 `link_report` / `run_stats`）全部一次验证通过，8 步、约 13–33 秒、12.6k–15.6k tokens；除了一个由我触发的 guard 误报 run 外，其余都 succeeded。两个自写任务的产物我当场用在真实数据上（见 §1.2），可直接用。
2. **当前是「单 LLM 实现者 + 确定性验证命令」，不是「双 bot 交接」**：4 次运行都只有 1 次 `handoff`（implementer→verifier），verifier 没有一次 `llm.responded`，只跑了验证命令。scout 20 条里簇 A「跨 agent 交接/评审」9 条一条没解决。
3. **真正做到的是窄验证闭环**：verify 自动在实现后运行、结果（命令/判定/完整输出）在 Web 面板与事件日志可见、失败可配重试（本轮真实 LLM 全部一次过，未实际触发重试）；对应 20 条里 #13、#14、#15 的薄层，1 条完全解决、4 条部分解决。
4. **最大的体验问题**（按严重度）：① 父目录有**任何**其他进程写入（我在任务目录的父目录写 run 日志）→ `WORKSPACE_ESCAPE` 直接判失败，模型其实已改对、测试已通过；② `run_command` 在 Windows 走 cmd.exe，模型写 POSIX `;` / `2>&1;` / `rm` 连踩 3 次坑（Web 同任务 12 步 / 28.3k tokens vs CLI 8 步 / 12.6k）；③ 验证只跑测试命令：Web 版 `slugify` 测试 7/7 通过，但违反 README 规则 3（`foo.bar` 得 `foo-bar` 而非 `foobar`）——「验证通过」≠「符合规格」；④ UI 的「改动的文件」只列文件名与修改类型，**没有 diff 内容**，要导出 patch 或自己开文件看。

## 1. 实跑记录

### 1.1 运行总表（真实 LLM，均单次运行、未重跑掩盖）

| # | 任务 | 入口 | 结果 | 时长* | steps（llm/tool） | verify（次数/结果） | handoff | tokens | 改动 | 产物可用性 |
|---|---|---|---|---|---|---|---|---|---|---|
| A | py-slugify（CLI 第 1 次，**我误操作触发失败**） | CLI | `failed`（`WORKSPACE_ESCAPE`） | 15.1s | 6（6/6，toolFailures=1） | 0 / — | 0 | 10,515 | `slugify.py` | 文件其实已改对，事后跑测试 7/7 OK；但 run 判失败、未进入 verify、无终态文本 |
| 1 | py-slugify（fixture，干净重跑） | CLI | `succeeded` | 12.9s | 8（7/6，0 失败） | 1 / 通过 | 1 | 12,618 | 仅 `slugify.py` | **可直接用**：7/7 通过，实现符合 README 全部规则，未提交 |
| 2 | link_report（自写：Markdown 提取 HTTP 链接去重） | CLI | `succeeded` | 25.4s | 8（7/6，0 失败） | 1 / 通过 | 1 | 14,060 | 仅 `link_report.py` | **可直接用**：6/6 通过；我拿它跑了两份真实 scout 报告，分别抽出 44 / 39 条唯一链接，域名统计正常 |
| 3 | run_stats（自写：汇总 BATON events.jsonl） | CLI | `succeeded` | 33.4s | 8（7/6，0 失败） | 1 / 通过 | 1 | 15,582 | 仅 `run_stats.py` | **可直接用**：4/4 通过；我用它汇总了本轮全部 4 条真实 run 的日志（即本表数据），计数与 builder 证据一致 |
| 4 | py-slugify（同一 fixture，Web UI 对照） | Web UI | `succeeded` | 19.2s | 12（11/10，3 失败） | 1 / 通过 | 1 | 28,301 | 仅 `slugify.py` | 测试 7/7 通过，但**规格有偏差**：`foo.bar` → `foo-bar`（README 规则 3 要求 drop 非 `[a-z0-9-]`，应为 `foobar`）；CLI 版产出为 `foobar` |

\* 时长取自事件日志首末 ts（queued→finish），与我的外部计时相差 ≤0.2s。runId：A `run_20261230011918_9e7a43f8`；1 `run_20261230011955_0084b2d3`；2 `run_20261230012126_8ed7cbd0`；3 `run_20261230012202_d1062922`；4 `run_20261230012421_4bf7ac61`。原始日志与输出：`dogfooding/data1`、`data-t1`、`data-t2`、`data-t3`、`data-web`、`logs/`。

### 1.2 逐条体验

- **任务 1（py-slugify，CLI）**：8 步里前 4 步是 `list_files` / `read_file` 摸清 `slugify.py`、`README.md`、`tests/`，第 5 步 `write_file`，第 6 步自己跑了一次测试，第 7 步收尾文本，第 8 步 verifier 运行验证命令通过。**零卡顿、零重试、零失败工具调用**。CLI 的人类输出是「编号事件 + 截断 JSON」的日志流（`#03 step.started {...}`），可读性一般；末尾 `── summary ──` 清楚给出 status / steps / verify / changes / finalText / log 路径。
- **任务 2（link_report，自己的真实任务）**：按 fixture 的 README 格式写了任务书 + 6 个测试（基线 4 fail）+ 空 stub。模型同样用 5 步读题读测、写实现、跑测试、收尾。产物 43 行、code 干净，我直接 import 到真实报告上验证通过（`foo.bar` 等边界不影响此任务）。
- **任务 3（run_stats，自己的真实任务）**：基线 2 fail + 2 error；模型 8 步一次通过；实现正确处理了「空列表 / 非 dict 条目 / 多次 verify 取最后一次 ok / 多文件 changedFiles / tool.result ok=False 计数」这些我在 README 里写的边界。我把它当工具汇总了本轮 4 份真实 `events.jsonl`，输出与人工核对一致。**这两个任务证明：C1 的小任务形态（单文件、有明确测试、分钟级）是真能交付可用产物的。**
- **任务 4（py-slugify，Web UI）**：打开 `baton serve --provider anthropic --port 3799` → 浏览器（agent-browser）填 3 个字段（目标、目录、验证命令）→ 点「开始」。界面确实极简：标题一句「说结果，不用说步骤。只在这个目录里改东西，不自动提交、不推送。」+ 3 个输入框 + 折叠的「预算（默认即可）」+ 唯一主按钮「开始」。运行中时间线中文可读：「实现者 · 第 N 步：准备写入文件…」「交给验证者：运行验证命令（第 1 轮）」「验证通过（第 1 轮）」。结果页：**完成，验证通过** + 最终文本 + 验证面板（命令、退出码 0、完整 unittest 输出）+「改动的文件（1）：修改 slugify.py」+「12 步 · 用时 19.2 秒 · 10 次工具操作」+ 按钮「复跑验证 / 导出 patch / 标记完成」。**但同一任务走了 12 步、28.3k tokens，是 CLI 的 2.2 倍**：模型连续 3 次写出 cmd.exe 不认的 POSIX 组合命令（`cat README.md slugify.py; ls tests; cat tests/*` → `cat: 'slugify.py;' No such file`；`python -m unittest ... 2>&1; git status --short 2>&1` → `unrecognized arguments: --shor…`；`rm -rf ...; ...` 退出 1），每次失败后自己换写法，白烧 3 步。并且这版最终实现把「不允许字符」替换成了 `-` 而不是丢弃，7 个测试全过但 README 规则 3 的边界语义错了。

### 1.3 卡点/失败/重试明细

- **A 的失败完全是我触发的，但暴露了真实的产品边界**：我第一次跑 CLI 时把 stdout 重定向到 `.../dogfooding/task1-out.txt`，而任务目录是它的子目录 `.../dogfooding/task1-py-slugify/`。原型「父目录树快照必须零变化」的 guard 检测到 `task1-out.txt` 新增，先让该步 `run_command` 返回 `ok:false`（exit 0 但带 `workspace escape detected ... modified: task1-out.txt`），随后在 verify 之前直接 `run.failed`（`WORKSPACE_ESCAPE`，不可重试，stopReason:error）。模型当时已写出正确 `slugify.py`（我事后跑 7/7 OK），patch 也落盘了，但 run 记失败、没有验证、没有最终回答。**给用户的提示不够**：报错只点名被改文件，不会告诉用户「这是你/别的程序在父目录写文件触发的，不是模型越界」；对「单目录小任务」这种把任务目录放在某个活跃工作目录下面的常见用法，很容易踩。
- **shell 语法坑**：工具描述写 "Run a shell command inside the task directory"，Windows 实际 `spawn(..., shell:true)` 走 cmd.exe；模型按 POSIX 习惯写 `;`、`2>&1;`、`rm -rf`，cmd 下要么把 `;` 当参数、要么串命令，失败信息对模型没有纠正提示（它只能自己试出来）。CLI 那次同一模型没有踩（单命令写法），说明是概率性踩坑，但在 Web 这次直接造成 3 次工具失败 + 4 步额外开销。
- **重试路径未被我实测到**：3 次 CLI/Web 成功 run 全部 `verifyAttempts=1`、`verify.retries` 机制存在（默认 2）但真实 LLM 没触发过「验证失败→回实现者改→再验」；失败 UI（「任务没有完成」）本轮我只在 builder 的 scripted 证据里看到，没有亲历。诚实标注。
- **小摩擦**：`node bin/baton.js serve --help` 不显示帮助而是直接起服务（让我不小心挂了个后台进程）；`--model` 只能靠 `ANTHROPIC_MODEL` / `ANTHROPIC_DEFAULT_SONNET_MODEL` 环境变量（无 CLI 参数）；CLI 人类输出对普通用户不友好，summary 才是给人看的。

## 2. 对照 scout 20 条痛点：真的解决了吗

| 解决度 | 条目（scout-c1-demand.md 编号） | 数量 | 说明 |
|---|---|---|---|
| ✅ 已解决 | #15（pre-commit/测试输出模型看得到、人看不到） | 1 | 验证面板与事件日志完整展示 verify 命令输出；本轮 Web/CLI 都可见 |
| ◐ 部分解决 | #5（监督者规划→隔离 worker→review/verify/集成/恢复）、#13（/verify、/code-review 不能自动跑）、#14（diff 审阅 UI）、#20（只读 review/judge worker 无强制） | 4 | #5 只有「实现者+固定验证命令」，无审批计划/恢复/集成；#13 只自动跑了**用户给的测试命令**，不是 /verify、/code-review 或 LLM 评审；#14 只有文件名列表，无 diff 文本审阅；#20 由确定性命令绕开，不是解决了只读 LLM worker |
| ❌ 未解决 | #1 codex-plugin-cc 跨 agent review/交接、#2 每日 driver/reviewer 配对、#3 两模型互评 spec/实现、#4 Neal planner/coder/reviewer、#6 Crew 互发消息、#7 Roundtable 多 CLI 评审、#8 并行多会话/3 worktree、#9 10–15 并发 swarms、#11 多 Claude 会话互通、#12 跨机 A2A、#16 绕过 husky/给测试加 skip、#18 子 agent 异构模型 | 12 | 原型单 run 单模型单目录；没有第二 LLM agent、没有跨会话/跨机通信、没有并发隔离；也没有防「模型改测试就能过验证」的机制（README 只写在提示词里） |
| — 不适用 | #10 T3 双线程 diff 串台、#17 并发 subagent 劫持 cwd、#19 后台 subagent 完成不唤醒 | 3 | 单 agent 单线程下这些并发问题不存在 |

- **对差异点候选的实测判定**（对照 `scout-c1-demand.md` §2）：
  - **D1 实现+验证双 bot 交接**：本轮原型**未实现**。所有 run 的 `handoff` 目标 `verifier` 没有一次 LLM 调用，verifier 只是运行 `--verify-cmd` 确定性步骤；跨模型/跨 CLI 交接（#1/#2/#18）完全没碰。
  - **D2 自动验证回环 + 验证回执**：**部分成立**。自动跑 verify、结果入事件日志/UI、失败重试机制存在——这是原型最像样的差异点；但「回执」只等于用户给的命令退出码 0，测试没覆盖的规格违反（Web 版 `foo.bar`）照样显示「完成，验证通过」，也拦不住模型改测试。要成为真差异，至少要有：测试文件完整性校验（模型不许改 tests/verify 命令）或第二意见 verifier，以及「规格边界」用例。
  - **D3 极简 UI**：**成立但薄**。3 字段 + 折叠预算 + 一条时间线 + 验证面板，确实比在 4 个 CLI 之间复制粘贴舒服；但「diff」那一环只是文件名列表，点不了、看不了内容，与 C1 锚点里「diff + 自动验证」的 diff 体验不匹配。T3 Code 已在 UI 上很强，单靠极简不够。
  - **「单目录」**：confine 生效（只改 `slugify.py`，未提交）；但父目录 guard 的误报边缘比想象中锋利（见 A）。

## 3. 建议（只给体验侧输入，不改代码、不替决策）

1. **给 shell 一个明确约定**：工具描述/系统提示里写明 Windows 用 cmd.exe（`&&` 可用、`;` 不可用），或在启动时把 shell 类型注入提示词；失败时把「cmd 不识别 ;」的提示回给模型，能直接省掉本次 4 步/一半 token。
2. **guard 误报的可用性**：至少启动时/错误信息里说明「任务目录的父目录不要有别的写入」；或给「父目录由我控制」的显式开关（仍保持任务目录内强制）；否则把任务目录建在活跃项目下的普通用户会莫名 failed 且已改好的文件不进入验证。
3. **验证要配得上「验证通过」四个字**：至少加「tests/ 与 verify 命令前后哈希不变，模型改了测试直接判异常」；更理想是允许 `--verify-cmd` 多条或追加一个只读 LLM verifier（对应 D1/D2 的候选差异）。
4. **把 diff 真显示出来**：结果页的 `diff-box` 现在只有文件名；直接渲染 unified diff（至少增删行数 + 查看），否则用户还要导出 patch/开编辑器，C1 的「diff」卖点站不住。
5. **本轮局限**：3+1 个任务全部一次验证通过，未实测失败→重试→回实现者的真实 LLM 路径；任务由我自拟且偏简单（单文件 ≤60 行、有现成单测）；模型是本地网关 deepseek，不代表 Claude/Codex 的表现。补测建议由 builder/qa 用 py-duration 或我这两个任务在失败注入下走一遍。

## 附：证据位置

- 原始事件日志 / patch：`.../dogfooding/data1/runs/run_20261230011918_9e7a43f8/`、`data-t1/runs/run_20261230011955_0084b2d3/`、`data-t2/runs/run_20261230012126_8ed7cbd0/`、`data-t3/runs/run_20261230012202_d1062922/`、`data-web/runs/run_20261230012421_4bf7ac61/`
- CLI 文本日志：`.../dogfooding/logs/t1.txt`、`t2.txt`、`t3.txt`；Web 截图：`.../dogfooding/logs/web-result.png`
- 我自写的两个任务（README+stub+tests+最终产物）：`.../dogfooding/t2/link_report/`、`.../dogfooding/t3/run_stats/`、`.../dogfooding/t4web/py-slugify/`

*边界：只做内部体验记录与公开/内部证据对照；未改仓库代码、未联系外部用户、未写 PRD。*