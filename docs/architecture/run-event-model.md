# run / task / event 最小模型（D1–D3 提案）

状态：**提案，待拍板**（spike 实现已按此落地于 `src/`，但数据模型对外契约属于单向门，需 lead / 老板拍板）。
范围：D1–D3 单 agent 单工具内核。真实 LLM（D4）、多 agent（D7–D9）、Web UI 均未在此文档定案。
实现：`src/run-state.js`、`src/events.js`、`src/replay.js`、`src/agent-loop.js`、`src/runner.js`、`src/tools/run-command.js`、`src/transport.js`、`bin/baton.js`。

## 1. Run 状态机

```
(无) ──run.queued──► queued ──run.started──► running ──run.finished──────► succeeded  (终态)
                        │                       ├────run.failed─────────► failed     (终态)
                        │                       ├────run.cancelled──────► cancelled  (终态)
                        │                       └────budget.exceeded────► budget_exceeded (终态)
                        ├────run.failed──────────────────────────────────► failed
                        └────run.cancelled───────────────────────────────► cancelled
```

| 当前状态 | 允许的事件 → 下一状态 |
|---|---|
| `(无)` | `run.queued` → `queued` |
| `queued` | `run.started` → `running`；`run.failed` → `failed`；`run.cancelled` → `cancelled` |
| `running` | 被动事件（见 §2）保持 `running`；`run.finished` → `succeeded`；`run.failed` → `failed`；`run.cancelled` → `cancelled`；`budget.exceeded` → `budget_exceeded` |
| `succeeded` / `failed` / `cancelled` / `budget_exceeded` | 任何事件都被拒绝（终态唯一、不可逆） |

- 终态事件就是最后一个事件：`run.finished` / `run.failed` / `run.cancelled` / `budget.exceeded`。
  `budget.exceeded` **本身即终态事件**，不再追加 `run.finished`。
- 合法性由 `nextState(currentState, type)` 在一处定义；写日志（`EventLog.append`）和回放（`replayEvents`）共用同一张表，非法迁移抛 `StateTransitionError`。
- 终态可能在一步中途到达（如工具执行中预算超限）：不补发 `step.finished`，回放以 `stepsStarted` / `stepsCompleted` 区分。

## 2. 事件类型与字段

每条事件是 JSONL 一行，**恰好 5 个字段**：`{ seq, ts, runId, type, payload }`
- `seq`：从 1 开始连续递增的整数（每个 run 独立）。
- `ts`：ISO-8601 时间戳（写入时取时钟）。
- `runId`：`run_<UTC时间戳>_<随机hex>`。
- `type`：见下表。
- `payload`：普通 JSON 对象（场景无关的通用字段；工具参数/结果在 `arguments` / 结果对象中视为不透明 JSON）。

| 事件类型 | 状态迁移 | payload 字段 |
|---|---|---|
| `run.queued` | → `queued` | `task: { goal, inputs: string[], context: object }`、`budget: { maxSteps, maxMs, maxTokens }`、`provider: string` |
| `run.started` | `queued` → `running` | `{}` |
| `step.started` | 被动（仅 `running`） | `step`（1 起） |
| `llm.responded` | 被动 | `step`、`text: string\|null`、`toolCall: { name, arguments }\|null`、`usage: { totalTokens }` |
| `tool.called` | 被动 | `step`、`callId`（`call_<step>`）、`name`、`arguments: object`（工具自解释，核心不解释） |
| `tool.result` | 被动 | `step`、`callId`、`name`、`ok: boolean`、`exitCode: number\|null`、`stdout: string`、`stderr: string`、`truncated: { stdout, stderr }`、`timedOut: boolean`、`aborted: boolean`、`durationMs: number`、`error?: { message }`（工具通用结果形状；`run_command` 与后续工具共用） |
| `step.finished` | 被动 | `step`、`outcome: "final" \| "continue"` |
| `budget.exceeded` | `running` → `budget_exceeded`（终态） | `step: number\|null`、`limit: "maxSteps" \| "maxMs" \| "maxTokens"`、`limitValue`、`observed` |
| `run.finished` | `running` → `succeeded`（终态） | `finalText: string` |
| `run.failed` | `queued`/`running` → `failed`（终态） | `step: number\|null`、`error: { message, name?, code? }` |
| `run.cancelled` | `queued`/`running` → `cancelled`（终态） | `reason: string`、`step?` |

一步 = 一次 LLM 调用 + 可选的一次工具调用。工具非零退出 / 超时（工具级）记 `tool.result.ok=false` 并把结果回填给 LLM，循环继续；工具本身不决定 run 成败。

## 3. 不变量

1. **追加式**：事件只追加不改写；`fs.appendFileSync` 同步写，文件行序 = `seq` 序；`readEvents` 严格解析，坏行直接报错（spike 不做截断恢复）。
2. **seq 单调**：`seq` 从 1 起逐个 +1；写入与回放都校验，错位/跳号/重复/乱序直接拒绝。
3. **终态唯一且不可逆**：每个 run 恰好一个终态事件且为最后一个事件；终态后 `EventLog.append` 与 `replayEvents` 均拒绝任何后续事件。
4. **预算硬上限**：
   - `maxSteps`：开始新一步之前检查 `stepsStarted >= maxSteps` 即终止；
   - `maxMs`：从 `run.started` 起算，每个边界检查 + 定时器通过 `AbortSignal` 打断进行中的 LLM 调用和工具命令（命令进程树被杀），到点即 `budget.exceeded`；
   - `maxTokens`：每次 `llm.responded` 后累加（provider 上报值，否则按字符数/4 估算），`tokensUsed > maxTokens` 即终止，**在执行工具之前**。
   - 超限一律立刻落 `budget.exceeded` 并结束，不再有下一步。
5. **可重放**：`replayEvents(events)` 是事件的纯函数（不读墙钟/外部状态；`durationMs = 终态 ts − run.started ts`）。runner 的 live 摘要就是"写完文件后回放文件"得到的，因此 **live 摘要 === 回放摘要** 由构造保证；摘要无隐藏字段。
6. **取消**：外部 `AbortSignal`（CLI 收到 SIGINT/SIGTERM 会触发）在 LLM 等待或工具执行中均生效；中断先记 `tool.result`（若工具已启动）再落 `run.cancelled`。

## 4. 回放摘要（run summary）

`replayEvents(events)` 返回：`runId, status, goal, inputs, context, budget, provider, stepsStarted, stepsCompleted, llmCalls, toolCalls, toolFailures, tokensUsed, finalText, error, stopReason, startedAt, endedAt, durationMs`。`stopReason ∈ final | error | cancelled | maxSteps | maxMs | maxTokens | null`（未终态）。CLI `baton replay --file events.jsonl` 输出同一结构。

## 5. 场景无关的边界

- 核心 `task` 只有 `goal`、`inputs: string[]`（如目录路径提示）、`budget`、`context: object`（自由 JSON）。**事件 schema / 状态机不含 `diff` / `patch` / `test` 等 code 专用字段**。
- 工具结果只有通用形状（`ok/exitCode/stdout/stderr/...`），核心不解析业务语义；`run_command` 的命令、参数、目录约束都在工具层（`src/tools/run-command.js`），可由其他工具替换。
- 核心循环不把 `task.inputs` 当目录；目录通过 `toolContext: { dir }` 显式传给工具。
- 单步 `step` 循环只依赖两个薄接口：`LlmProvider`（`complete({messages, tools, signal}) → {text, toolCall, usage}`，`src/llm.js`）和 Tool（`name/description/parameters/execute(args, ctx)`）。D4 接真实 LLM 时只换 provider（`anthropic` 当前为抛 `NOT_IMPLEMENTED` 的占位）。

## 6. 传输薄接口（与核心解耦）

- 核心只通过 `transport.publish(event)`（可选 `finish(summary)` / `close()`）把已落盘事件实时投影出去，见 `src/transport.js`。
- 已实现：`createCallbackTransport`（CLI 人类可读输出）、`createNdjsonStreamTransport`（每行一个事件 JSON，末行 `{ "stream": "summary", "summary": ... }`，走 stdio/管道）；CLI `--transport ndjson` 已可用。
- 未实现（留口）：SSE / WebSocket 适配器（`createSseTransportPlaceholder` 占位）——后续只需包同一 `publish(event)`，不改编排核心。
- 磁盘 `events.jsonl` 是唯一事实源；transport 只是事件流的实时投影，订阅者异常不影响落盘。

## 7. Desktop 嵌入假设与待拍板点（提案，待拍板）

背景：BATON 最终形态是高性能 desktop app；本 spike 不打包、不做桌面壳，但后端按「本地进程 + 可嵌入」约束实现：无浏览器/云部署假设，核心与传输解耦，CLI 只是 transport 的一个消费者。

| 待拍板点 | 当前可逆默认（spike 做法） | 选项与代价 |
|---|---|---|
| 壳与后端：同进程 vs 子进程 | 核心是纯 ESM 库，既可被壳进程直接 `import` 同进程运行，也可作为独立 Node 子进程运行；CLI 走子进程方式 | 同进程：延迟低、调试简单，但壳崩溃/GC 影响 run，且 Node/原生边界耦合；子进程：隔离好、可独立升级/重启，但需 IPC 协议与生命周期管理。**提案，待拍板** |
| 事件传输：IPC / stdio / SSE / WebSocket | 传输抽象为 `transport.publish(event)`；当前提供 stdio NDJSON + 回调；D4 可加 SSE/WS | stdio NDJSON：零依赖、只适合父子进程；SSE：简单单向、适合 Web UI，但重连/补齐需额外 seq 游标；WebSocket：双向、适合控制（取消/审批），复杂些；壳内 IPC：性能最好但锁定壳技术。**提案，待拍板** |
| 本地数据目录 | 默认 `.baton/`（cwd 相对，已 gitignore），run 日志在 `.baton/runs/<runId>/events.jsonl`，`--data-dir` 可改 | 项目级 vs 用户级目录（如 appData）二选一；项目级便于随任务目录管理，用户级更贴合 desktop 多任务历史；需定迁移/清理/隐私策略。**提案，待拍板** |
| 后续 API 形态 | `runTask()` 进程内 async API + CLI；尚无 HTTP/JSON-RPC 服务层 | 直接库调用 vs 本地 HTTP/IPC 服务（D4 Web UI 若独立进程则需要后者）。**提案，待拍板** |
| 取消/审批控制通道 | 当前仅进程内 `AbortSignal`（CLI SIGINT/SIGTERM） | desktop 需要从 UI 向 run 发取消（及未来审批点），需定控制通道（WS/IPC 消息）与事件通道是否复用。**提案，待拍板** |

这些点与立项文档的单向门清单一致：**runtime 选型、run/task/event 核心数据模型与对外契约、多 agent 协作拓扑、connector 路线、desktop 壳选型（由 lead/老板另行撰文）** 均不在本 spike 擅自决定。

## 8. 刻意留空 / 已知限制

- 真实 LLM provider（D4 接）；`maxTokens` 目前是估算/上报值，不是精确计费口径。
- 事件日志只支持新建 run；不支持崩溃后从半截日志续跑/追加恢复（`runTask` 对已存在非空日志直接拒绝，重复跑请用新 runId）。回放可以读半截日志得到 `status: running` 摘要。
- 不做事件版本迁移（无 `schemaVersion` 字段）；若对外契约拍板需演进，再补字段与兼容策略。
- 工具隔离仅做 cwd 约束 + 超时/取消杀进程树 + 输出截断；不是安全沙箱（无权限/网络隔离），目录包含性基于路径规范化、未解析符号链接。
- 多 agent handoff、审批点、并行步骤、run 列表/索引、事件压缩均未实现。
- `docs/README.md` 的新文档登记（本文件归属与维护者）留给 curator。
- 本模型为**提案**：命名、字段和终态集合都可能在拍板后调整；调整成本被限制在 `src/run-state.js` / `src/events.js` / `src/replay.js` 三个文件内。
