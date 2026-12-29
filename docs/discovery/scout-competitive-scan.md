# BATON 竞品与市场侦察（scout）

- 日期：2026-12-29 ｜ 来源：公开信息 ｜ 作者：scout
- 口径：BATON = Bot & Agent Task Orchestration Network；**不只是面向 code，code 是首批场景之一，同时覆盖非 code 多场景**（按 lead 2026-12-29 更正）。
- 取数方式：GitHub API（stars/license/pushed_at，2026-12-29）、官网/定价页 curl 原文；标注「第三方」的条目来自媒体或对比站，未经官方页核实，按低置信度看待。

## 结论先行

1. **这块地很挤**：11 个玩家分布在四层——coding agent IDE（Orca、T3 Code）、开发者框架（CrewAI、AutoGen/MAF、OpenAI Agents SDK、Claude Agent SDK、LangGraph）、可视化工作流/agent 平台（Dify、Coze、n8n）、通用 agent 工具（Manus）。
2. **BATON 最像 Orca Bots**（多 bot + 连接器 + 任务派发 + 群组交接，MIT 免费、BYO 订阅，221.7k★），其次是「T3 Code 的产品形态 + CrewAI 的协作语义 + n8n 的连接器」；「多 bot 协作」「调度 agent」「外部 connector」「极简 UI」都不是空白，单独拿出来不构成差异。
3. **相对空位只剩两个半**：① 面向非工程团队/个人的「数字同事」式多 bot 产品；② 「BYO 订阅 + 中立编排」（不卖积分、不锁模型）；③ 「跨产品 bot 网络 + 可审计交接」目前只是方向，证据最弱。且 2026 年 Databricks/Workato/Lyzr 等企业厂商正涌入①，窗口在收窄。

## 1. 竞品地图（11 个玩家）

| 玩家 | 定位 | 开源/商业（★ 2026-12-29） | 定价（公开页） | 核心能力 | 明显短板 |
|---|---|---|---|---|---|
| **Orca** (stablyai/orca, orca.dev) | "The Agent IDE for Parallel Coding Agents"；现加 Orca Bots 从 chat/email/日程接活 | 开源 MIT（221.7k★，pushed 2026-12-29） | 免费 + BYO 订阅；Enterprise 联系销售；无公开付费档 | 并行 coding agents + worktree；orchestration 层（Runs/Tasks/Dispatches/Messages/决策门）；bots 带名字/记忆/automations，群组房间 @ 交接；Slack/Linear/GitHub/email 连接器；手机端；Skills/plugins | 品牌与心智仍锁在 coding/IDE；Bots 为 beta；功能面宽（CLI、worktree、plugins）与"极简"相反 |
| **T3 Code** (pingdotgg/t3code) | "The best way to manage your agents"；coding agent 的控制台/UI 层，不是 harness | 开源 MIT（116.2k★，pushed 2026-12-29） | 免费 BYO；T3 Connect 中继免费（3 台机器，T3 Chat Pro 10 / Premier 100） | ACP 驱动 Claude Code/Codex/OpenCode/Grok 等；多机多 agent 接力；手机远程；MIT 可 fork | 只面向编码 agent；无通用 connector/业务编排；无多 bot 团队/记忆模型 |
| **CrewAI** (crewAIInc/crewAI) | 角色扮演式多 agent 框架 + 商业控制面（AMP/Enterprise） | 开源 MIT（62.4k★）；商业版 | OSS 免费；Basic 免费 50 workflow executions/月；Enterprise 定制 | Crews + Flows；role/task 抽象；记忆；可视化 Studio；企业治理/部署 | Python 开发者框架，非工程用户门槛高；第三方评测称检查点/错误处理偏弱；档位从免费直跳 Enterprise |
| **AutoGen → Microsoft Agent Framework** | 微软研究型多 agent 框架；2026 并入 MAF（AutoGen+Semantic Kernel） | 开源免费；AutoGen 62.0k★（2026-11 后仅维护）；MAF 1.0 GA 2026-04 | 免费；模型/云费用另计 | 事件驱动 core + Team；MAF 提供类型化图 Workflow、.NET/Python、A2A/MCP 互操作 | AutoGen 仅 bug/security 修复、引导迁移 MAF；API 重写与 AG2/MAF 分叉造成迁移成本；微软 agent stack 被批 "confuses developers" |
| **OpenAI Agents SDK / Swarm** | Swarm 的 production-ready 继任者，轻量多 agent 框架 | 开源 MIT（SDK 31.7k★；Swarm 22.4k★，2026-04 后停更） | 免费；模型 API 付费 | agents / handoffs / guardrails / tracing / sessions；MCP tools；100+ 模型 | 刻意极简：无图编排、无强持久记忆；Swarm 明确"not for production"并被替代（路线 churn）；subagents/sandbox 等 2026 更新仍被第三方标为未证实 |
| **Claude Agent SDK** (Anthropic) | 把 Claude Code 的 agent loop 当库用（Python/TS） | 开源 MIT SDK（8.9k★）；模型商业 | SDK 免费；按 Claude 计划/API 用量计费（2026-06 计费调整暂停，官方帮助中心 2026-10 更新） | 工具循环、subagents（文档：可嵌套至 3 层）、hooks 权限；Managed Agents 多 agent orchestration（subagents/dynamic workflows/advisor） | 单模型厂商绑定；API surface "still settling"；面向开发者；第三方不得随意转售 claude.ai 登录用量 |
| **LangGraph / LangSmith Deployment** | LangChain 有状态 agent 图编排 + 托管部署 | 开源 MIT（47.0k★）；商业平台 | OSS 免费；LangSmith Developer $0、Plus ≈$39/席/月、Enterprise 定制；部署按 run/计算计费 | graph + checkpointing + HITL interrupt/resume + streaming；LangSmith 可观测；HITL/durability 最完整 | 图模型学习曲线最陡（第三方对比常给最低易用分）；LangGraph Platform → LangSmith Deployment 更名、计费方式变动（第三方称 2026-10 转按计算）增加选型不确定性 |
| **Dify** (langgenius/dify) | 开源 agentic workflow / LLM 应用平台 | 开源（Apache-2.0，163.9k★）；商业云+企业 | 社区版免费自托管；Cloud Sandbox 免费≈200 次；Professional ≈$59/月；Team ≈$159/月；Enterprise 定制 | 可视化 workflow、RAG/knowledge pipeline、插件/模型市场、企业治理与私有部署；官网已打 "Consumer Goods & FMCG: Let business teams build their own Agents" | 工作流/画布范式，不是多 bot 团队协作；第三方称多租户 SaaS 需商业授权；强项偏 RAG/应用搭建 |
| **Coze** (coze-dev/coze-studio) | 字节 AI agent 搭建平台（coze.cn / coze.com / 开源 coze-studio） | coze-studio 开源 Apache-2.0（21.9k★，pushed 2026-07）；云商业 | 自托管免费；云按积分订阅（个人档 ¥49–¥699/月，**第三方低可信**） | 可视化 bot/agent 搭建、插件、多渠道发布；2026 年 2.0 转向 Skills / "Coze Coding"（**第三方低可信**） | 2026 组织/品牌反复调整（并入 TRAE Lite、企业档停售——**第三方低可信，需核实**）；开源仓最后推送 2026-07 活跃度下滑；生态偏中国区 |
| **n8n** (n8n-io/n8n) | fair-code 工作流自动化 + AI agent 节点 | fair-code（Sustainable Use License 类，215.9k★，pushed 2026-12-29） | 自托管社区版免费；Starter €20/月(年付, 2.5k 执行)；Pro €50/月(年付, 10k)；Business €667/月(年付, 仅自托管)；Enterprise 定制 | 2,000+ 集成/connector；可视化工作流；Agents/MCP/AI nodes；无限用户与 workflow；内置 MCP server | 按执行次数计费的确定性工作流范式，不是持久 bot 团队；复杂多 agent 协作/自主性弱；Business 仅自托管 |
| **Manus** (manus.im) | 通用 autonomous agent 产品（Manus 2.0） | 闭源商业 | Free 300 credits/天（月封顶 1,500）；Pro $20/月起 4,000 credits（$40 档 8,000）；Team $20/用户/月；Max 40,000；Enterprise 定制 | 单任务 autonomous agent（研究/幻灯片/网站/Wide Research）、20 并发任务、定时自动化、Slack 集成、Manus Flex（BYOK） | 无可编排的 bot 团队/开放 connector 层；积分计费不透明（官方：无固定每任务价格、月度积分过期）；单厂商绑定 |

主要来源：[orca.dev](https://orca.dev/) · [stablyai/orca](https://github.com/stablyai/orca) · [Orca orchestration docs](https://orca.dev/docs/cli/orchestration) · [Orca bots docs](https://orca.dev/docs/bots) · [t3.codes](https://t3.codes/) · [pingdotgg/t3code](https://github.com/pingdotgg/t3code) · [T3 providers](https://t3.codes/docs/providers-acp) · [crewai.com/pricing](https://www.crewai.com/pricing) · [crewAIInc/crewAI](https://github.com/crewAIInc/crewAI) · [AutoGen → MAF migration guide](https://learn.microsoft.com/ms-my/agent-framework/migration-guide/from-autogen/) · [MAF 1.0 GA (Visual Studio Magazine)](https://visualstudiomagazine.com/articles/2026/04/06/microsoft-ships-production-ready-agent-framework-1-0-for-net-and-python.aspx) · [Microsoft agent stack confuses developers](https://tech.yahoo.com/ai/copilot/articles/microsofts-agent-stack-confuses-developers-025520531.html) · [microsoft/autogen](https://github.com/microsoft/autogen) · [openai/openai-agents-python](https://github.com/openai/openai-agents-python) · [OpenAI Swarm guide (Splunk)](https://splunk.com/en_us/blog/learn/openai-swarm-framework.html) · [Agents SDK vs Swarm](https://www.respan.ai/articles/openai-agents-sdk-vs-swarm) · [Use Claude Agent SDK with your Claude plan](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan) · [Claude multiagent orchestration](https://platform.claude.com/docs/en/managed-agents/multiagent-orchestration) · [Claude Code subagents](https://code.claude.com/docs/en/sub-agents) · [anthropics/claude-agent-sdk-python](https://github.com/anthropics/claude-agent-sdk-python) · [langchain-ai/langgraph](https://github.com/langchain-ai/langgraph) · [LangGraph deployment options](https://docs.langchain.com/langgraph-platform/deployment-options) · [LangSmith billing](https://docs.langchain.com/langsmith/billing.md) · [LangGraph pricing guide (ZenML)](https://www.zenml.io/blog/langgraph-pricing) · [dify.ai/pricing](https://dify.ai/pricing) · [Dify Enterprise pricing](https://dify.ai/pricing/dify-enterprise) · [langgenius/dify](https://github.com/langgenius/dify) · [Dify competitive research (third-party)](https://github.com/theexperiencecompany/gaia/blob/02f65893776ebb1d561301851d587fa7e3769fcc/apps/web/src/features/comparisons/data/research/dify.md) · [coze-dev/coze-studio](https://github.com/coze-dev/coze-studio) · [Coze pricing (readaitime, 第三方)](https://www.readaitime.com/tools/coze) · [Dify vs Coze vs n8n 2026 (dev.to, 第三方)](https://dev.to/aiboss88/dify-vs-coze-vs-n8n-in-2026-no-code-ai-agents-and-workflow-platforms-compared-252l) · [n8n.io/pricing](https://n8n.io/pricing) · [n8n-io/n8n](https://github.com/n8n-io/n8n) · [n8n pricing 2026 (CloudZero)](https://www.cloudzero.com/blog/n8n-pricing/) · [Manus pricing help](https://help.manus.im/en/articles/11711111-what-is-the-current-membership-pricing-for-manus) · [manus.im/pricing](https://manus.im/pricing)

## 2. 同质化判断：BATON 与谁最像，差异是不是真差异

**最像 Orca（尤其 Orca Bots + orchestration）。** Orca 已同时具备：多 bot（名字/记忆/automations）、任务派发（Runs/Tasks/Dispatches/Messages/决策门）、群组房间 bot @ 交接、Slack/Linear/GitHub/email 连接器、MIT 免费 + BYO 订阅、221.7k★。BATON 若说"自己做 agent + 调度 agent + 多 bot 协作 + 外部 connector"，与 Orca 的现有描述几乎逐项重合，差别只剩"Orca 是 coding IDE 为主、BATON 不只做 code"。

| BATON 卖点 | 已有覆盖者 | 是否真差异 |
|---|---|---|
| 自己做 agent，同时调度 agent | Orca Bots（bot 跑在 Claude Code/Codex 等上）；CrewAI/MAF 编排层 | 否，形态已存在 |
| 多 bot 协作 | Orca 群组房间 @ 交接；CrewAI Crews；Claude multiagent orchestration | 否；只能往"非工程团队可用"切 |
| 可连接外部 connector | n8n 2,000+ 集成、Dify 插件市场、Orca bots 连接器 | 否；除非 connector 能被 bot 自主调用并参与编排（≈n8n AI Agent + MCP） |
| UI 极简 | T3 Code（"一屏管所有 agent"）；Orca 的复杂正好留出极简缝隙 | 是体验目标，非护城河；易被抄 |
| 不只是 code，多场景 | Orca/T3 心智锁 coding；Dify/Coze/n8n 是 workflow 范式；Manus 是单 agent | **相对差异最大**，但 Databricks Kasal、Workato AIRO、Lyzr Architect 2026 年都在做"非技术用户的多 agent" |
| code 是首批场景之一 | Orca、T3、Claude Agent SDK、OpenAI Agents SDK | 合理验证场景，但 BATON 在 code 上无成本/能力优势，不宜作主卖点 |

## 3. 空位假设（均为假设，待验证；按证据强度排序）

### H1：面向非工程团队/个人的「多 bot 团队」产品缺位——置信度：中低
- **假设**：把持久 bot（名字/职责/记忆）当"数字同事"来雇佣与协作，而不是让用户画 workflow 或写代码；code 只是其中一个部门。
- **证据**：
  - 2026 年多家厂商同时打这个位置：Databricks Kasal 明确为 "skilled-talent shortage" 做 no-code 单/多 agent 编排（[Databricks](https://www.databricks.com/blog/introducing-kasal)）；Lyzr Architect 称 "lets nontechnical users create multi-agent systems"（[SiliconANGLE, 2026-02](https://siliconangle.com/2026/02/06/exclusive-startup-lyzr-ai-launches-app-builder-aimed-moving-agents-production-volume/)）；Workato AIRO 称面向 "anyone, regardless of technical expertise" 的多 agent（[TMCnet, 2026-07](https://www.tmcnet.com/usubmit/-workato-announces-airo-global-availability-redefining-enterprise-software-/2026/07/30/10422826.htm)）。
  - 火山引擎张鑫：中大型企业早期采用者内部平均跑 ~300 个 agent，但"几乎没人说得清谁用了哪个 agent、token 成本、效果如何"；平台主战场从"怎么造 agent"转向"怎么用人/管 agent"（[c114](http://www.c114.net.cn/industry/93787.html)）。
  - 框架侧复杂度与 churn：LangGraph 被评"Steep"学习曲线（[JetBrains 对比](https://www.jetbrains.com/pages/ai-agents/building/agent-framework-comparison/)）；AutoGen 用户 "have been burned by the split"（[agntdev](https://agntdev.com/langchain-vs-crewai-vs-autogen-2026-honest-comparison/)）；"最常见的错误是过早引入编排复杂度"（[MachineLearningMastery](https://machinelearningmastery.com/choosing-the-right-agentic-ai-framework-for-2026-a-decision-tree-approach/)）。
  - 行业数据：63.4% 企业把 tooling gap 列为 agent 采用障碍（[ai-llmops-almanac 2026-06, 第三方汇编](https://github.com/ArdurAI/ai-llmops-almanac/blob/b1301a3c85fbf389a30c7e3e93d74104da10ffd0/editions/2026-06.md)）。
- **它可能不成立的理由**：① 上述企业厂商正用企业预算抢占同一位置；BATON 若做 SMB/个人，付费意愿低 + connector 维护成本高；② Orca Bots 免费 MIT 且已支持 chat/email/Slack/Linear/日程等非 code 工作，直接挤压；③ Dify 官网已打 FMCG "business teams build their own Agents"，可视化平台也在下探。

### H2：「BYO 订阅/模型 + 中立编排」替代积分墙与平台锁定——置信度：中
- **假设**：用户自带 agent（Claude Code/Codex/本地模型）与已有订阅，BATON 只做编排与连接器，不卖积分、不锁模型。
- **证据**：
  - T3 Code 明说 "Built for ... your subscriptions"（[t3.codes](https://t3.codes/)）；Orca GitHub 描述 "run a fleet of bots with your own subscription"（[GitHub](https://github.com/stablyai/orca)）；二者 116.2k★ / 221.7k★，说明需求真实。
  - Manus 官方帮助中心：credits 计费"无固定每任务价格"、月度积分过期 → 成本不可预测（[Manus Help](https://help.manus.im/en/articles/11711111-what-is-the-current-membership-pricing-for-manus)）。
  - Claude Agent SDK 与 Claude 计划的计费关系 2026-06 暂停、2026-10 再更新（[官方帮助中心](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)），平台计费政策不稳定。
  - Dify 开源许可限制多租户 SaaS（[第三方研究](https://github.com/theexperiencecompany/gaia/blob/02f65893776ebb1d561301851d587fa7e3769fcc/apps/web/src/features/comparisons/data/research/dify.md)）。
- **它可能不成立的理由**：① Orca/T3 已把 BYO + MIT 在 code 场景做到极致，BATON 在 code 上无成本优势；② "不卖积分"意味着收入只能靠企业版/托管，商业化路径窄；③ Anthropic/OpenAI 持续把编排吸收进自家 SDK/Managed Agents。

### H3：跨产品/跨组织的「bot 编排网络 + 可审计交接」——置信度：低（方向性证据，缺直接用户抱怨计数）
- **假设**：网络不是"一个 app 里多个 bot"，而是 bot 跨工具/跨供应商按任务交接，人类能看到谁在等谁、花了多少、卡在哪。
- **证据**：
  - 火山引擎：企业 ~300 agents 但责任/成本/效果说不清 → 缺管理与责任层（[c114](http://www.c114.net.cn/industry/93787.html)）。
  - Microsoft Agent Framework 1.0 把 "cross-runtime interoperability via A2A and MCP" 列为核心（[Visual Studio Magazine](https://visualstudiomagazine.com/articles/2026/04/06/microsoft-ships-production-ready-agent-framework-1-0-for-net-and-python.aspx)）。
  - Orca 群组房间 bot @ 交接、Claude Multiagent orchestration（subagents / dynamic workflows / advisor）说明 agent-to-agent 交接是行业方向（[Orca docs](https://orca.dev/docs/bots)、[Claude platform](https://platform.claude.com/docs/en/managed-agents/multiagent-orchestration)）。
  - 微软自家 agent stack 被批 "confuses developers"（[Yahoo Tech](https://tech.yahoo.com/ai/copilot/articles/microsofts-agent-stack-confuses-developers-025520531.html)），多产品线并存给中立层留缝。
- **它可能不成立的理由**：① A2A/MCP 由大厂主导，协议标准化后中立网络价值可能被协议本身吃掉；② 目前只有方向性证据，没有直接的用户抱怨计数；③ 企业治理层是 Workato/Databricks/微软的地盘。

## 4. 独立意见（供参考的 input，不替老板决策）

- **做不做**：不建议以「通用多 bot 编排平台」正面进入——与 Orca（免费 MIT、221.7k★、已覆盖 bots/连接器/群组交接）几乎逐项重合，且 code 场景无优势。可做的前提是选定一个 Orca/T3/Dify/n8n 都不覆盖的窄口：**非工程团队的多 bot 协作 + 真正可用的 connector 编排**，并先证明有人愿意为「省掉 workflow 画布」付费。置信度：中。
- **最大风险**：定位夹在四类玩家中间——coding IDE（Orca/T3）、开发者框架（CrewAI/LangGraph/OpenAI/Anthropic SDK）、workflow 平台（Dify/Coze/n8n）、通用 agent 工具（Manus）；每一类都免费或低价，且都在 2026 年向「多 agent 管理」扩展。最可能的死法是「demo 很顺、没人付费、connector 维护拖死」。
- **一条建议**：写一行代码前，用公开 issue/评论找出 20 条「用户已经在用 ≥2 个 bot/agent + ≥3 个外部工具协作，但现有工具绕不过去」的真实工作流，并验证其中至少 5 条愿意迁移；通过则做，通不过就收紧到单场景（例如 code 的 multi-bot 评审/交接）做深。

---
*边界：本报告只做公开信息侦察，不含 PRD、不碰代码、不代做立项决定。*