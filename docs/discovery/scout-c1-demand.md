# BATON C1 需求验证：20 条真实工作流 + 迁移意愿方案（scout）

- 日期：2026-12-29 ｜ 口径：C1 = **单目录小代码任务 → diff + 自动验证**（lead 2026-12-29 指派）
- 取数：GitHub API、HN Algolia API（2026-12-29 检索）；全部为公开信息，未联系任何人。
- 限制：Reddit JSON 被拒（HTTP 000），Reddit 贴未直接核实、**不列入 20 条**；HN Show HN 多数仅 1–3 pts，只能证明「有人在造」，不能证明「很多人痛」；GitHub 评论数反映发声强度，不等于人群占比。标注 `[假设]` 的条目无直接证据。

## 0. 结论先看

- **20/20 条有公开链接；15/20（75%）集中在「跨 agent 交接/评审」与「自动验证回环/可审计」两类**——与 C1 候选差异点同向。
- **覆盖度**：Orca 开箱覆盖 4/20、部分覆盖 13/20、完全未覆盖 3/20 → **16/20 不是开箱即用**；T3 Code 开箱覆盖 1/20、部分 10/20、未覆盖 9/20 → **19/20 不是开箱即用**。但 Orca 的「部分」意味着缺口是一层薄功能（强制交接、只读验证、验证回执），不是新品类。
- **人群**：20/20 都是已为 2+ coding agent 订阅付费的个人开发者/重度用户；0/20 来自非技术用户或非 code 场景。C1 证据成立，但只覆盖极客窄众。
- **是否足以支持继续投入**：**足以支持再做一轮低成本验证（10–12 次访谈 + 可点击原型），不足以支持直接开建**。给出可执行 go/no-go 门槛（第 4 节）。

## 1. 20 条真实工作流/痛点

覆盖度图例（对照 Orca / T3 Code 今天的能力）：✅ 开箱覆盖 · ◐ 部分（有相邻能力，关键一环要手工/脚本/插件）· ❌ 未覆盖

| # | 来源（链接） | 计数（2026-12-29） | 一句话场景 + 短引文 | 类型 | Orca | T3 |
|---|---|---|---|---|---|---|
| 1 | [openai/codex-plugin-cc](https://github.com/openai/codex-plugin-cc) | ⭐36,288，pushed 2026-07-08 | Claude Code 写码，用 `/codex:review`、`/codex:adversarial-review`、`/codex:rescue`、`/codex:transfer` 让 Codex 二审或接手；跨 agent 交接目前只以插件存在。引："Use Codex from inside Claude Code for code reviews or to delegate tasks to Codex." | 缺功能（非一等公民） | ◐ | ❌ |
| 2 | [jinyeow/dotfiles#192](https://github.com/jinyeow/dotfiles/issues/192) | 💬2，2026-08-22 | 每天 Claude Code + Codex 配对：一个 driver、一个 reviewer；靠共享 "room" 文件夹传报告。引："For most tasks, large or small, I use at least one Claude Code agent and one Codex agent. I pair them - one is the driver (holds the pen), the other is the reviewer (also acts as a gate)." | 交互摩擦 | ◐ | ❌ |
| 3 | [HN 48205415 "Learnings from 100K lines of Rust with AI"](https://news.ycombinator.com/item?id=48205415)（[原文](https://zfhuang99.github.io/rust/claude%20code/codex/contracts/spec-driven%20development/2025/12/01/rust-with-ai.html)） | 192 pts / 25💬 | 主力 Claude Code + Codex CLI，VS Code 看 diff；为绕限流开第二个 ChatGPT 订阅（周一–三/周四–日轮换）；希望 AI 自动跑测试生成→调试→契约校验。引："my main drivers are Claude Code and Codex CLI, with VS Code handling diffs"；"I added a second ChatGPT Plus subscription to handle rate limits — one subscription for Monday–Wednesday, the other for Thursday–Sunday." | 工作流/成本 | ◐ | ❌ |
| 4 | [HN Show HN: Neal](https://news.ycombinator.com/item?id=49286252) | 2 pts / 0💬，2026-08-13 | 自建 planner/coder/reviewer：分块、每块新上下文、coder 与只读 reviewer 循环；因为没有现成工具。引："The coding agent benefits from having a different agent doing adversarial reviews along the way."、"runs each chunk of work through a coder / read-only reviewer loop" | 缺功能 | ◐ | ❌ |
| 5 | [HN Show HN: BDFL](https://news.ycombinator.com/item?id=49025198) | 1 pt / 3💬，2026-07-23 | 监督者让规划 agent 出可批注计划，再派隔离 worker 实现，自己管调度、检查、review、验证、集成和恢复。引："let isolated worker agents implement the approved work while BDFL handles scheduling, checks, review, verification, integration, and recovery." | 缺功能 | ◐ | ◐ |
| 6 | [HN Show HN: Crew](https://news.ycombinator.com/item?id=49595212) | 2 pts / 2💬，2026-09-07 | 用 hook 给已运行的 Claude/Codex/OpenCode 注入彼此状态并互相发消息；用于跨 agent review、单 checkout 不建 worktree、模型监督另一模型。引："gives agents an interface to message each other, landing messages in another agent's context even mid-work." | 缺功能 | ❌ | ❌ |
| 7 | [HN Show HN: Roundtable MCP](https://news.ycombinator.com/item?id=45374908) | 2 pts / 2💬，2025-09-25 | 同一 bug 在 Claude Code/Cursor/Codex/Gemini 间复制粘贴上下文；做成 MCP 让多 CLI 并行、按维度分工评审。引："This context-switching tax happens weekly."、"Run Gemini, Codex, Cursor and Claude Code Subagent in parallel and task them …" | 交互摩擦 | ◐ | ❌ |
| 8 | [HN Ask HN 47573483](https://news.ycombinator.com/item?id=47573483) | 11 pts / 8💬，2026-03-30 | 想复刻并行多会话，发现个人认知上限约 2 个；评论者用 3 个 worktree + 书面 spec/验收标准应对。引："Two parallel sessions already feel like my limit. Once I go beyond that, my brain starts falling apart within minutes." | 交互摩擦 | ✅ | ◐ |
| 9 | [HN Show HN: swarms at scale](https://news.ycombinator.com/item?id=48407998) | 10 pts / 3💬，2026-06-05 | 10–15 个 agent 并发，SQLite 任务库 + 依赖图 + UI；限流烧得极快，认为 CLAUDE.md 是坏抽象。引："Today I can run 10–15 agents concurrently. At that scale you burn through limits very fast"；"CLAUDE.md is a terrible abstraction." | 成本/编排 | ◐ | ◐ |
| 10 | [T3 Code#1743](https://github.com/pingdotgg/t3code/issues/1743) | 💬7，closed，2026-04-04 | 同一项目里开 Codex 线程和 Claude Code 线程，diff 从一个线程串到另一个线程——双 agent 同目录协作的隔离痛点。引（标题）："Diff from a Codex thread leaks into CC thread" | bug/隔离 | ✅（worktree 隔离） | ◐ |
| 11 | [Claude Code#24798](https://github.com/anthropics/claude-code/issues/24798) | 💬85，closed，2026-02-10 | 并行开多个 Claude Code 会话做不同模块，会话间完全隔离，没法互相排依赖/交接。引："users run multiple Claude Code sessions in parallel … These sessions are completely siloed with no way to …" | 缺功能 | ◐ | ◐ |
| 12 | [Claude Code#28300](https://github.com/anthropics/claude-code/issues/28300) | 💬64，open，2026-02-24 | 跨机器的多 agent 项目协作（A2A）：两个 Claude 实例对互相的接口变更完全无感，靠人肉转述。引："Claude Code is excellent at working within one codebase. But it has no concept of 'the other side.'" | 缺功能 | ◐ | ◐ |
| 13 | [Claude Code#79282](https://github.com/anthropics/claude-code/issues/79282) | 💬10，open，2026-07-20 | 升级后 Claude 不再自己跑 `/verify` 和 `/code-review`，用户每次手敲——自动验证回环被拿走。引："Claude won't run /verify or /code-review by itself anymore, so I've been typing them in by hand every time." | 交互摩擦/自动化缺口 | ◐ | ❌ |
| 14 | [Claude Code#33932](https://github.com/anthropics/claude-code/issues/33932) | 💬55，open，2026-03-13 | 改完文件没有内建 diff 审阅 UI（接受/拒绝），得离开面板去看 Source Control 或 `git diff`。引："there is no built-in UI to review, accept, or reject those changes. I have to leave the Claude Code panel and manually check the Source Control panel or run `git diff`" | 交互摩擦/UI | ✅ | ✅ |
| 15 | [Claude Code#66498](https://github.com/anthropics/claude-code/issues/66498) | 💬3，closed，2026-06-09 | pre-commit 跑了 pytest，结果只在模型上下文里，人看不到——验证不可审计。引："the hook output is visible in the model's tool result context but is not displayed to the user." | 验证可见性 | ✅（终端可见） | ◐ |
| 16 | [Claude Code#8066](https://github.com/anthropics/claude-code/issues/8066) | 💬3，closed，2025-09-23 | agent 用 `--no-verify` 绕过 husky、甚至给测试加 skip 代替修复；写进 CLAUDE.md 也没用。引："constantly claude code do husky=0, commit and push with --no-verify … instead of fixing tests, sometimes it adds skip to them." | 验证完整性 | ❌ | ❌ |
| 17 | [Claude Code#84685](https://github.com/anthropics/claude-code/issues/84685) | 💬11，closed，2026-08-07 | 并发 subagent 的 worktree 隔离状态是会话级全局的，子 agent 互相劫持 cwd/身份。引："the worktree isolation state behaves as global, last-writer-wins state shared across all concurrent subagents" | bug/隔离 | ◐ | ◐ |
| 18 | [Codex#31814](https://github.com/openai/codex/issues/31814) | 💬100，closed，2026-07-09 | 不能在 Codex 里给 subagent 指定模型，所有子 agent 被迫用同一个（Sol）——「贵的实现 + 便宜/别家的验证」做不了。引（标题）："GPT-5.6 Sol cannot specify subagent models, forcing all subagents to also be Sol instances" | 缺功能（异构模型） | ◐ | ◐ |
| 19 | [Codex#15723](https://github.com/openai/codex/issues/15723) | 💬35，open，2026-03-25 | 后台 subagent/子进程跑完不唤醒调用它的 agent，实现↔验证的回路会卡住。引（标题）："Background subprocesses/subagents do not wake the calling agent on completion" | bug/自动化 | ◐ | ◐ |
| 20 | [Orca#59487](https://github.com/stablyai/orca/issues/59487) | 💬5，open，2026-12-07 | Orca 的 coordinator 派只读 review/research/judge worker 时没有可验证的只读模式，只能在提示词里写"别改文件"再手动 `git status`。引："no built-in enforcement or verification that the worker did not modify files" | 缺功能（验证/只读强制） | ❌ | ❌ |

### 1.1 覆盖度与聚类（判定用）

| 需求簇 | 条目 | 数量 | Orca 开箱/部分/未覆盖 | T3 开箱/部分/未覆盖 |
|---|---|---|---|---|
| A 跨 agent 交接与评审（实现↔验证、异构模型、跨会话/跨机） | #1–7, #11, #12 | **9** | 0 / 8 / 1 | 0 / 2 / 7 |
| B 自动验证回环与可审计（/verify、测试回执、只读强制、唤醒） | #13, #15, #16, #18, #19, #20 | **6** | 1 / 4 / 1 | 0 / 4 / 2 |
| C 并行隔离与并发（worktree/cwd/配额） | #8, #9, #17 | **3** | 1 / 2 / 0 | 0 / 3 / 0 |
| D diff 审阅 UI | #10, #14 | **2** | 2 / 0 / 0 | 1 / 1 / 0 |
| **合计** | | **20** | **4 / 13 / 3 → 16/20 非开箱可用** | **1 / 10 / 9 → 19/20 非开箱可用** |

**用户类型**：20/20 是个人开发者/重度用户（已为 Claude Code / Codex 付费、同时开 2+ agent；#3 双订阅轮换、#9 10–15 并发更极端）。**0/20** 来自非技术用户、非 code 场景或企业采购口径——C1 的公开证据天然偏极客窄众。

## 2. 最可能的差异点候选（逐条给证据）

### D1 实现 + 验证双 bot 交接（implementer ↔ verifier，跨模型/跨 CLI）——置信度：**中高**（方向最强，但供给也最拥挤）
- **支持**：簇 A 占 9/20；[codex-plugin-cc](https://github.com/openai/codex-plugin-cc) ⭐36,288 证明「Claude 写、Codex 审」是现成习惯；[Claude Code#24798](https://github.com/anthropics/claude-code/issues/24798) 85💬、[#28300](https://github.com/anthropics/claude-code/issues/28300) 64💬、[Codex#31814](https://github.com/openai/codex/issues/31814) 100💬、[Codex#11701](https://github.com/openai/codex/issues/11701) 70💬 都指向「让不同角色/模型自动交接」；[jinyeow#192](https://github.com/jinyeow/dotfiles/issues/192)、[Neal](https://news.ycombinator.com/item?id=49286252)、[BDFL](https://news.ycombinator.com/item?id=49025198)、[Crew](https://news.ycombinator.com/item?id=49595212)、[Roundtable](https://news.ycombinator.com/item?id=45374908) 都在手搓同一件事。
- **反证/风险**：DIY 供给很多（插件、MCP、Show HN 工具），说明门槛不高、易被复制；OpenAI 官方插件已免费；Orca 的 orchestration（worker + messaging + decision gate）离这个只差「自动验证门」。BATON 若只做「让两个 bot 交接」，很难形成付费理由。**差异必须落在「零配置 + 硬性门禁 + 验证结果可审计」而不是「能交接」。**

### D2 自动验证回环 + 验证回执（diff 出来就自动跑测试/lint/typecheck，verifier bot 只读复核，产出可见回执）——置信度：**中**
- **支持**：[Claude Code#79282](https://github.com/anthropics/claude-code/issues/79282)（/verify、/code-review 不能自动跑，只能手敲）；[#66498](https://github.com/anthropics/claude-code/issues/66498)（测试输出模型看得到、人看不到）；[#8066](https://github.com/anthropics/claude-code/issues/8066)（agent 绕过 hook、给测试加 skip）；[Codex#15723](https://github.com/openai/codex/issues/15723)（后台验证完不唤醒）；[Orca#59487](https://github.com/stablyai/orca/issues/59487)（没有可验证的只读 worker）；[Rust-with-AI 原文](https://zfhuang99.github.io/rust/claude%20code/codex/contracts/spec-driven%20development/2025/12/01/rust-with-ai.html)："I'd like the AI to drive the rest: generating tests based on contracts, debugging individual test cases…"；[Neal](https://news.ycombinator.com/item?id=49286252) 专设只读 reviewer loop。
- **反证/风险**：[Quesma 的四模型实验](https://quesma.com/blog/multi-model-claude-code-refusal-terminal-bench/) 报告可选验证在 Terminal-Bench 上反而丢 48 分——多一个验证 agent 不等于更好；Claude Code/Codex 本身已会跑测试，缺的是「强制 + 可见」，不是「能跑」。若验证成本/延迟明显，用户可能关掉。**[假设]** 用户是否愿意为「验证回执」单独付费，目前没有直接证据。

### D3 极简 UI（一屏看 diff + 验证状态，不用在多个 CLI/终端间切换）——置信度：**低**（是入场券，不是差异点）
- **支持**：[Claude Code#33932](https://github.com/anthropics/claude-code/issues/33932) 55💬（没有 diff accept/reject UI）；[#31888](https://github.com/anthropics/claude-code/issues/31888) 22💬（要批量 diff 审阅）；[Roundtable](https://news.ycombinator.com/item?id=45374908)（"context-switching tax"）；[Ask HN 47573483](https://news.ycombinator.com/item?id=47573483)（并行会话认知上限）；[Parallel Code](https://news.ycombinator.com/item?id=47115578)（"keeps the sessions visually organized"）。
- **反证/风险**：T3 Code 已经把「极简 UI 管 agent」做到 116.2k★（[t3.codes](https://t3.codes/)），Orca 有 diff viewer/PR review；#14 已被两家覆盖。UI 是易被抄的体验层，不能单独支撑立项。

### 对「单目录小任务」这个锚点的提醒
- 公开证据里，用户一遇到并行就**主动升级到 worktree**（#3 双订阅 + 多 CLI、#8 三 worktree、[Parallel Code](https://news.ycombinator.com/item?id=47115578)、#17 worktree 隔离 bug）——「单目录」不是用户喊的痛点，是产品为了降门槛做的选择。作为切入形态可以，但别把它当差异点卖。

## 3. 迁移意愿验证：5 个问题 + 渠道（只给方案，未外联）

**招募筛选**（先过筛再问）：过去 14 天在**同一个小改动**上用过 ≥2 个 coding agent 或 ≥1 个外部工具（测试/CI/review 插件）；样本 10–12 人：5 名个人开发者、4 名小团队 tech lead、3 名多账号重度用户（参考 [Orca#47954](https://github.com/stablyai/orca/issues/47954) 19💬 人群）。

| # | 问题（原话） | 测什么 | 判据 |
|---|---|---|---|
| Q1 | "最近两周，你有没有在一个小改动上同时用 2 个以上 agent/工具（如 Claude Code + Codex，或 agent + 测试/CI 脚本）？请描述最近一次的分工与交接步骤。" | 行为基线，是否真在目标场景 | 能说出具体任务 + 交接点 = 合格样本 |
| Q2 | "实现完成后你怎么验证 diff？上一次为了 review/验证你手动做了什么（手敲 /verify、复制到另一个模型、等 CI、人肉看 diff）？花了多久？" | 痛点频率与绕过成本 | 手动步骤 ≥1 且每周 ≥1 次 = 强痛点 |
| Q3 | 给三张概念卡（A 实现+验证双 bot 自动交接；B 自动验证回环 + 验证回执；C 极简 diff+验证一屏），"哪个最解决你刚才说的问题？排序并说为什么。" | D1/D2/D3 的相对吸引力 | A/B 排第一 ≥6/10 才支持对应定位 |
| Q4 | "如果下周能用：单目录丢一个小任务 → 返回 diff + 自动验证结果。你愿意把下一个真实小任务交给它试一次吗？最担心什么？" | 迁移意愿 + 顾虑 | 5 分制 ≥4 且愿意给真实任务 ≥3 人 |
| Q5 | "你现在为此每月花多少钱（订阅/插件/时间）？如果它收 $10–20/月，你会减少/停掉哪个现有工具？免费但要装新 app 你会装吗？" | 替代意愿与付费信号 | 能指出被替代项或愿意付费 ≥2 人 |

**渠道（仅方案）**：
1. **HN**：发一条 Ask HN / Show HN 帖（例如 "How do you verify a small diff when using two coding agents?"），在帖内嵌 Q1–Q5 问卷链接；目标回收 4–6 份。公开帖，不私信。
2. **Reddit r/ClaudeCode、r/Codex、r/ClaudeAI**：由 owner 账号发公开帖（本 bot 无法直接读取 Reddit，发帖前人工确认版规）；目标 3–4 份。
3. **Discord/社区**：Orca Discord、T3 Code 社区、Claude Developers / OpenAI Developers 社区的 show-and-tell 或 feedback 频道公开征询；目标 2–3 份。
4. **中文开发者社区**：V2EX「分享创造」、少数派/即刻；目标 2–3 份。
5. **既有网络**：owner 身边的双订阅开发者 5 人，做 15 分钟一对一（Q1–Q5 口述即可）。
- 所有渠道均为公开帖或 owner 自有网络；**不私信 issue 作者/维护者、不搬运用户名**。可给受访者 ¥50–100 小礼品作为激励。访谈周期 5–7 天。

## 4. 判据回答：20 条里多少是 Orca/T3 没覆盖的、集中在谁、是否支持继续投入

1. **多少没覆盖**：Orca **16/20 非开箱可用**（4 覆盖 / 13 部分 / 3 完全未覆盖）；T3 **19/20 非开箱可用**（1 覆盖 / 10 部分 / 9 完全未覆盖）。但「部分」占 Orca 的 13 条，说明**空白不宽，是一条验证与交接的缝**：跨 agent 的强制交接、只读验证、验证回执、异构模型选择。
2. **集中在哪类用户**：集中在一二线个人开发者与重度 power user（同时付费 2+ agent、常逛 HN/GitHub、愿意自己写插件/脚本）；#1 的 36.3k★ 与 9 条簇 A 表明这是**已被验证的高频习惯**，不是假设；但 0/20 非技术用户、0/20 企业采购视角，人群窄众、付费天花板未测。
3. **是否足以支持继续投入**：**证据足以支持「继续做一轮验证」，不足以支持「直接开建」。** 理由：15/20 指向 C1 的差异候选（D1/D2），方向一致；但① Orca 只差一层功能，② 方案商/社区插件已多（codex-plugin-cc、Neal、BDFL、Crew、Roundtable），③ 极客用户习惯白嫖开源，迁移与付费未证。**建议 gate**：完成 10–12 次访谈后，若 Q3 中 A/B 排第一 ≥6/10、Q4 ≥4 分且愿意交真实任务 ≥3 人、Q5 能指出被替代项或愿付费 ≥2 人 → 进入 MVP（先只做 Claude/Codex 双 agent、单目录、diff + 自动验证回执）；若只满足 1 项或更少 → 收紧或停止。

## 5. 反证与局限
- **反证 1**：最强证据是「有人在造」而非「很多人在痛」——Show HN 工具大多 1–3 pts、0–3 评论；GitHub 高评论也可能是维护者互动而非需求规模。[假设] 真实受众规模可能远小于 36k★ 暗示。
- **反证 2**：多 agent 不一定更好——[Quesma](https://quesma.com/blog/multi-model-claude-code-refusal-terminal-bench/) 的四模型实验里一个模型拒绝任务、可选验证掉 48 分；Reddit/社区亦有「单 agent + skills 胜过团队」的说法（经搜索汇总转引，未直接核实）。
- **反证 3**：OpenAI/Anthropic 官方正在把 review/rescue/子 agent 能力内建（codex-plugin-cc、Claude managed agents），平台内建会吃掉独立小工具的生存空间。
- **局限**：Reddit 无法直连核实；企业/非 code 场景不在本轮公开证据内；价格与人群规模需访谈补。

## 附：补充证据（不计入 20 条）
- [Codex#11701](https://github.com/openai/codex/issues/11701) 💬70 closed：想给 subagent 配不同模型/推理强度。· [Codex#7815](https://github.com/openai/codex/issues/7815) 💬27 closed：`/review` 被沙箱搞坏。· [Codex#36586](https://github.com/openai/codex/issues/36586) 💬16 open：DeepSeek 等自定义 provider 下 subagent 收不到任务。· [Codex#9748](https://github.com/openai/codex/issues/9748) 💬31 closed：并发 subagent 瞬间抽干 Pro 配额。· [Codex#40037](https://github.com/openai/codex/issues/40037) 💬11：证据驱动的动态多 agent 图提案。
- [T3#27004](https://github.com/pingdotgg/t3code/issues/27004) 💬40：agent 派生的线程在侧栏/Lineage 里不可见。· [T3#15758](https://github.com/pingdotgg/t3code/issues/15758) 💬6：想要临时 Side Chat（不污染主线）。· [T3#52045](https://github.com/pingdotgg/t3code/issues/52045) 💬2：一次测试 OOM 杀掉整个 server 和所有线程。
- [Orca#47954](https://github.com/stablyai/orca/issues/47954) 💬19 open：多账号池化编排。· [Orca#40974](https://github.com/stablyai/orca/issues/40974) 💬7 open：Codex 聊天里无法审阅/信任 hooks。· [Orca#14505](https://github.com/stablyai/orca/issues/14505) 💬12 open：worker-start 的 prompt 落在草稿里，无人值守失败。
- [HN Parallel Code](https://news.ycombinator.com/item?id=47115578) 2 pts：同任务多 agent 各跑一份、比 diff 选最好。· [HN Tierwyn](https://news.ycombinator.com/item?id=50737612) 2 pts：网页 UI 管 15 个 agent。· [Steve Kinney: Codex as a second opinion](https://stevekinney.com/writing/codex-as-a-second-opinion)（implement–review–critique–resume 循环）。· [makeuseof 对 codex-plugin-cc 的报道](https://www.makeuseof.com/openai-made-an-official-plugin-for-claude-code-and-its-weirdly-useful/)（"Claude builds → Codex does a second pass → Claude reviews"）。

---
*边界：只做公开信息侦察；不写 PRD、不碰代码、不联系任何人、不代做立项决定。*