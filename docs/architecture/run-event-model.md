# BATON run / task / event 契约 v0

状态：**契约 v0（已拍板）**。2026-12-29 老板拍板：独立评审 `event-model-review.md` 的 5 条建议**全收**；核心语言留 **TS/Node**；首发平台 **Windows 优先**；desktop 壳 **Tauri 2 薄壳**（不影响本步）。仍属单向门、本文件只记录已拍板内容与明确延后的条目。
实现：`src/run-state.js`、`src/events.js`、`src/replay.js`、`src/task.js`、`src/workspace.js`、`src/actions.js`、`src/agent-loop.js`、`src/runner.js`、`src/transport.js`、`src/tools/*`、`src/providers/*`、`src/web/server.js`、`bin/baton.js`。
验证：`test/*.test.js`（node --test）；D4 前演练与分析：`experiments/d4-pre/`。

## 0. 拍板记录（2026-12-29）

评审 5 条全部采纳，作为契约 v0 的冻结语义：

1. **终态语义**：`succeeded` 必须意味验证通过。验证由编排器（runner / agent loop，不是 LLM 自觉）在 LLM 收尾（无 tool_call）后执行；失败输出回填实现步重试，默认 `maxVerifyRetries=2`（初始验证 + ≤2 轮重试，共最多 3 次验证）；仍失败 `run.failed{code:"VERIFICATION_FAILED"}`，不得 `run.finished`；未配置验证 → `run.failed{code:"VERIFICATION_REQUIRED"}`（不静默成功）。
2. **契约版本化**：每条事件加顶层 `v`（=1）；新增字段可选；消费者忽略未知被动事件类型（running 状态下忽略并记入摘要 `unknownTypes`）；冻结 `usage{inputTokens,outputTokens,totalTokens}`、`provider{name,model}`、`error{message,name,code,retryable}`；step 级事件带 `actor`（D7–D9 起默认 `implementer` / `verifier`，v0 早期日志为 `"main"`，回放兼容）。
3. **workspace/diff 事实源**：`run.queued` 记 `workspace{dir,baselineHead}`；终态前由 runner 追加 `workspace.changed{files[],patchSha256,headBefore,headAfter}`；`files` 元素冻结为 `{path,change,sha256Before,sha256After}`（`change ∈ added|modified|deleted`）；`run_command` 加命令级 deny 与事后 HEAD/越界复核，拒绝时记 `tool.result ok=false` 并回填。
4. **终态后动作建模**：`events.jsonl` 终态后只读、不再追加；用户动作/结果写入独立 `<dataDir>/runs/<runId>/actions.jsonl`；重跑/改一步 = 新 run，`run.queued` 带 `parentRunId` + `origin`。
5. **单写者与崩溃尾部**：run 目录独占创建（防同 runId 双写，冲突拒绝）；`readEvents` 仅容忍末尾无换行的半行并标记 `truncatedTail`，中间坏行仍报错；无终态摘要 `status:"incomplete"`；回放按 `seq` 排序；负 `durationMs` 夹为 0 并标 `clockAnomaly`。

**D7–D9 增补（向后兼容，`v` 仍为 1）**：实现者（implementer）与验证者（verifier）显式双角色步骤；新增被动事件 `handoff{from,to,reason,attempt}`；验证者在独立 step 中执行（`actor = roles.verifier`），验证步与重试步计入 `maxSteps`/`maxMs`/`maxTokens`；`budget.exceeded` payload 增加 `attempt`；`run.queued` 增加 `task.roles` 与 `maxVerifyRetries`；摘要增加 `roles`、`handoffs`、`maxVerifyRetries`。旧日志（`actor:"main"`、无 handoff/roles）继续可回放。

**D9.5 增补（A4/A5 强制，向后兼容，`v` 仍为 1）**：`run_command` 增加命令静态路径检查 + 父目录树快照审计（`WORKSPACE_ESCAPE`）+ `.git` 完整性指纹审计（`GIT_MUTATION_DETECTED`）；二者为**致命**错误码，触发后 `run.failed{code}`，不得 `succeeded`。原 `COMMAND_DENIED` 归并为 `GIT_MUTATION_DETECTED`（git 写命令静态拒绝），原 `WORKSPACE_VIOLATION` 拆分为 `WORKSPACE_ESCAPE`（目录外/父仓库外路径）与 `GIT_MUTATION_DETECTED`（git 状态变化）。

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
| `queued` | `run.started` → `running`；`run.failed` → `failed`（例如缺少 verify 配置：`VERIFICATION_REQUIRED`，不进入 running、不调用 LLM）；`run.cancelled` → `cancelled` |
| `running` | 被动事件（见 §3）保持 `running`；`run.finished` → `succeeded`；`run.failed` → `failed`；`run.cancelled` → `cancelled`；`budget.exceeded` → `budget_exceeded` |
| 终态（`succeeded`/`failed`/`cancelled`/`budget_exceeded`） | 任何事件都被拒绝（终态唯一、不可逆） |

- 终态事件即最后一个事件；`budget.exceeded` 本身即终态事件。
- 进入过 `running` 的 run，终态前必定由 runner 追加 `workspace.changed`（含 `succeeded` / `failed` / `cancelled` / `budget_exceeded`；内部快照失败则改为 `run.failed{code:"WORKSPACE_SNAPSHOT_FAILED"}`）。
- 合法性只在 `nextState(currentState, type)` 定义；写日志（`EventLog.append`）与回放（`replayEvents`）共用；非法迁移抛 `StateTransitionError`。
- 终态可在一步中途到达（如工具/验证执行中预算超限或取消）：不补发 `step.finished`；回放以 `stepsStarted`/`stepsCompleted` 区分。

## 2. 事件顶层字段与兼容规则

每条事件 JSONL 一行，顶层**恰好 6 个字段**：

| 字段 | 类型 | 说明 |
|---|---|---|
| `v` | number | schema 版本，当前 `1`（缺省视为 legacy v1，兼容 D1–D3 日志；`v !== 1` 拒绝） |
| `seq` | integer | 每个 run 从 1 开始、逐个 +1；回放按 `seq` 排序，不按 `ts`/文件顺序 |
| `ts` | ISO-8601 string | 写入时的墙钟时间；仅展示用，消费者不得依赖其单调性 |
| `runId` | string | `run_<UTC时间戳>_<8位hex>` |
| `type` | string | 事件类型（§3） |
| `payload` | object | 事件负载（普通 JSON 对象） |

**兼容规则（冻结）**：
- 新增 payload 字段一律可选；消费者忽略不认识的字段。
- 消费者遇到未知 `type`：若当前状态为 `running`，视为被动事件忽略，并把 type 记入摘要 `unknownTypes`（去重排序）；在 `queued` 或终态之后遇到的未知 type 仍拒绝。未知的未来状态迁移事件必须升 `v`。
- `v` 不匹配（如 `v:2`）直接拒绝。不做字段级迁移（v0 范围）。
- 序列化约定：数字为有限 JSON number；缺失的可选字符串字段用 `null`（不是省略/`undefined`）；`ts` 为 UTC ISO-8601。

## 3. 事件类型与冻结字段

| 事件类型 | 状态迁移 | payload 字段（冻结） |
|---|---|---|
| `run.queued` | → `queued` | `task:{goal, inputs:string[], context:object, roles:{implementer:string,verifier:string}, verify?:{command:string}}`、`budget:{maxSteps,maxMs,maxTokens}`、`provider:{name,model}`、`workspace:{dir,baselineHead:string\|null}`、`parentRunId:string\|null`、`origin:string`（如 `cli` / `web` / `run` / `rerun`）、`maxVerifyRetries:integer`（默认 2；旧日志缺省按 2） |
| `run.started` | `queued` → `running` | `{}` |
| `step.started` | 被动 | `step`（1 起）、`actor`（实现步 = `roles.implementer` 默认 `"implementer"`；验证步 = `roles.verifier` 默认 `"verifier"`） |
| `llm.responded` | 被动 | `step`、`actor`（仅实现者步）、`text:string\|null`、`toolCall:{name,arguments}\|null`、`usage:{inputTokens,outputTokens,totalTokens}`（冻结；恒有 `totalTokens === inputTokens + outputTokens`） |
| `tool.called` | 被动 | `step`、`actor`（实现者）、`callId`（`call_<step>`）、`name`、`arguments:object`（工具自解释） |
| `tool.result` | 被动 | `step`、`actor`（实现者）、`callId`、`name`、`ok:boolean`、`exitCode:number\|null`、`stdout:string`、`stderr:string`、`truncated:{stdout,stderr}`、`timedOut:boolean`、`aborted:boolean`、`durationMs:number`、`error?:{message,code?}`（边界违规的致命错误码：`WORKSPACE_ESCAPE` 目录外写入/越界路径、`GIT_MUTATION_DETECTED` git 写/历史或 `.git` 状态变化；其余工具错误无 code） |
| `step.finished` | 被动 | `step`、`actor`、`outcome:"final" \| "continue"`（实现者给出收尾候选 → `"continue"`；验证者通过 → `"final"`；失败/重试 → `"continue"`） |
| `handoff` | 被动（仅 running） | `from:string`（角色名）、`to:string`（角色名）、`reason:"verify" \| "verification_failed"`、`attempt:integer`（1 起；`implementer→verifier` 时 = 即将进行的验证轮次，`verifier→implementer` 时 = 刚失败且将重试的验证轮次） |
| `verify.completed` | 被动 | `step`（验证者步号）、`actor`（验证者）、`attempt:integer`（1 起）、`ok:boolean`、`exitCode:number\|null`、`command:string`、`stdout:string`、`stderr:string`、`truncated:{stdout,stderr}`、`timedOut:boolean`、`aborted:boolean`、`durationMs:number` |
| `workspace.changed` | 被动（终态前 runner 追加） | `files:[{path:string, change:"added"\|"modified"\|"deleted", sha256Before:string\|null, sha256After:string\|null}]`、`patchSha256:string`、`headBefore:string\|null`、`headAfter:string\|null` |
| `budget.exceeded` | `running` → `budget_exceeded`（终态） | `step:number\|null`、`limit:"maxSteps"\|"maxMs"\|"maxTokens"`、`limitValue:number`、`observed:number`、`attempt:integer`（见 §4 预算语义） |
| `run.finished` | `running` → `succeeded`（终态） | `finalText:string` |
| `run.failed` | `queued`/`running` → `failed`（终态） | `step:number\|null`、`error:{message:string, name:string, code:string\|null, retryable:boolean}`（冻结四字段恒在） |
| `run.cancelled` | `queued`/`running` → `cancelled`（终态） | `reason:string`、`step?` |

### 3.1 角色、handoff 与验证语义（点 1 / D7–D9）

- **两个角色**（名称可配置：`task.roles = { implementer, verifier }`，默认 `implementer` / `verifier`；CLI `--roles '<json>'`、`POST /api/runs { roles }`、`runTask({ roles })`）：
  - **实现者（implementer）**：LLM 步 = 一次 `provider.complete` + 可选一次工具调用（文件工具 / `run_command`）。`step.started`、`llm.responded`、`tool.called`、`tool.result`、`step.finished` 的 `actor = roles.implementer`。
  - **验证者（verifier）**：确定性策略（C1 默认 `createCommandVerifier()`：在任务目录内经受限命令执行器运行 `task.verify.command`，超时/取消/deny/workspace guard 同样生效；**不额外调用 LLM**）。验证者拥有**自己的 step**：`step.started` → `verify.completed` → `step.finished`，`actor = roles.verifier`。验证策略可替换：`runTask({ verifier: { execute(ctx) } })`（薄接口见 `src/verifier.js`；必须遵守 signal/timeout 契约），结果由循环归一化后写 `verify.completed`。
- **显式 handoff**（`handoff { from, to, reason, attempt }`，被动事件，仅 running 可接受）：
  - 实现者回复**无 tool_call**（收尾候选）→ `step.finished{actor:implementer, outcome:"continue"}` → `handoff{from:implementer, to:verifier, reason:"verify", attempt:k}` → 验证者步。
  - 验证失败且允许重试（`attempt <= maxVerifyRetries`）→ `step.finished{actor:verifier, outcome:"continue"}` → `handoff{from:verifier, to:implementer, reason:"verification_failed", attempt:k}` → 实现者下一 step。
  - 验证通过 → `step.finished{actor:verifier, outcome:"final"}` → runner `workspace.changed` → `run.finished`（无 handoff）。
  - 验证失败且重试耗尽（`attempt > maxVerifyRetries`）→ `run.failed{code:"VERIFICATION_FAILED"}`（无 handoff）。
  - 预算/取消阻止交接时：先检查预算，不发出 handoff 即落 `budget.exceeded` / `run.cancelled`。
- `verify.completed.ok = (exitCode === 0 && !timedOut && !aborted && 结果 ok)`。`attempt` 在 run 内从 1 递增（初始验证 = 1，重试 = 2、3…）。
- **重试反馈**（验证失败且允许重试）：把验证命令、退出码与输出摘要作为一条 user 反馈消息追加到实现者对话（`Verification failed (attempt k of maxRetries+1; command: ...; exit code: ...)` + 输出，输出截断至 8000 字符并标记 `...[truncated]`），随后进入下一实现者步。
- **未配置 `task.verify`**：runner 在 `run.queued` 后直接 `run.failed{step:null, error:{code:"VERIFICATION_REQUIRED", name:"VerificationRequiredError", ...}}`，不发出 `run.started`、不调用 LLM。
- 验证命令超时（`toolTimeoutMs`，默认 30s）计为一次失败验证（可重试）；`maxMs` 到点/取消则直接进入 `budget.exceeded`/`run.cancelled`（此前仍会记一条 `verify.completed{aborted:true}`）。
- 重试后 `succeeded` 只依据最后一次 `verify.completed{ok:true}`；`finalText` 是产生该次通过验证的实现者回复文本。

### 3.2 workspace / diff 事实源（点 3）

- **基线**：run 创建时快照任务目录：`run.queued.workspace = { dir: 绝对路径, baselineHead: git rev-parse HEAD 或 null }`。快照范围：任务目录内普通文件（SHA-256），排除 `.git`、`node_modules`、`__pycache__` 及位于工作区内的本地数据目录；不跟随符号链接。
- **终态前** runner 比较基线与终态快照，生成 `workspace.changed` 并写 `<runDir>/workspace.patch`（`patchSha256` 即该文件内容 sha256）：
  - 变更文件清单 `files` 按 path 排序，`change ∈ added|modified|deleted`，未改动文件不出现；
  - git 工作区：`patch` 为 `git diff HEAD`（受跟踪文件）+ 未跟踪新增文件的 unified diff（二进制文件记 `Binary files ... differ`）；
  - 非 git 工作区：`patch` 为确定性 hash 清单（不是可应用的 unified diff，文件注明），`patchSha256` 对清单文本取哈希；
  - `headBefore = workspace.baselineHead`，`headAfter` 为终态实际 `git rev-parse HEAD`（非 git 为 null）。
- **`run_command` 约束与 A4/A5 强制**（违反 = 致命：该 `tool.result{ok:false, error:{code}}` 后 run 直接终态 `run.failed{code}`，不继续重试、不得 `succeeded`；验证命令走同一执行器，违反同样致命）：
  - **A4 静态路径前置检查**（纵深防御，spawn 前拒绝，`code=WORKSPACE_ESCAPE`）：命令字符串中任何 `..` 路径穿越段、Windows 盘符绝对路径（`C:\`/`C:/`）、UNC（`\\server\share`）、`~` 家目录路径、POSIX 绝对路径（以 `/` 开头的 token；`/dev/null` 作为空设备例外允许）。要求使用相对任务目录路径；`node`/`python` 等通过 PATH 调用（不要写绝对解释器路径）。
  - **A4 父目录树快照审计**（权威事后审计，`code=WORKSPACE_ESCAPE`）：run 开始、每次 `run_command` 之后、终态前，对任务目录的**父目录树**做有界快照（`maxDepth=3`、`maxEntries=2000`、单文件 `maxFileBytes=1MiB`（更大文件按 size+前 1MiB 哈希）；排除任务目录自身、本地 dataDir、名为 `.git`/`node_modules`/`__pycache__` 的目录、符号链接；只记录文件，空目录不算）。任何新增/修改/删除 → 该 `tool.result ok=false error.code=WORKSPACE_ESCAPE`，终态 `run.failed{code:"WORKSPACE_ESCAPE"}`；runner 终态前复核同样覆盖（即使违规不是经 run_command 发生）。
  - **A5 git 写静态 deny**（spawn 前拒绝，`code=GIT_MUTATION_DETECTED`）：`git commit / push / pull / fetch / clone / merge / tag / rebase / cherry-pick / revert / update-ref / gc / prune / am / filter-branch / add / stash`、任意 `git reset`、`git clean -f`、`git checkout -b/-B`、`git switch -c/-C`、`git branch -d/-D/-m/-M`、`git remote add/remove/rm/rename/set-url`。只读命令（`git status` / `git diff` / `git log` / `git rev-parse` / `git branch --show-current` 等）保留允许。
  - **A5 `.git` 完整性指纹审计**（权威，不只看 HEAD，`code=GIT_MUTATION_DETECTED`）：run 开始、每次 `run_command` 之后、终态前计算指纹：git 是否存在、`HEAD` 内容哈希、`refs/**` 树哈希、`packed-refs` 哈希、`logs/**`（reflog）树哈希、`index` 哈希、`config` 哈希（统一 sha256 摘要 + 分项）。任何变化（直接/混淆 git commit、commit+`reset --soft` 留下 reflog、push/tag/branch 增删、staging、repo 创建/删除、改 reflog）→ 该 `tool.result ok=false error.code=GIT_MUTATION_DETECTED`，终态 `run.failed{code:"GIT_MUTATION_DETECTED"}`。内部只读 git 调用使用 `GIT_OPTIONAL_LOCKS=0`，避免自身刷新 index 造成误报。
  - **嵌套 git worktree**：若任务目录位于更大的 git worktree 子目录，`git status --porcelain` 中所有变更路径必须位于任务目录内，否则 `WORKSPACE_ESCAPE`。
  - **残余限制（非物理隔离承诺，无 OS 沙箱）**：父目录树之外的系统路径写入（如任务父目录外部的 `/tmp`、其他盘）不被父快照覆盖；同一命令内创建又删除的瞬时外部写入不可见；父快照不跟随符号链接（任务目录内指向父树之外的符号链接经 run_command 写入可能不被捕获，文件工具自身会拒绝符号链接越界）；共享父目录中其他进程的并发改动会被保守判为逃逸；字符串静态检查可被构造绕过（由父快照与 git 指纹审计兜底）；空目录变化不记录。更严格隔离需 OS 级沙箱/容器（D10+ 待评估）。
- 文件工具（`read_file` / `write_file` / `list_files`）全部使用相对任务目录路径：拒绝绝对路径、`..` 穿越、解析到目录外的符号链接；`write_file` 拒绝写入 `.git` 下；输出截断（默认 64 KiB），结果复用 `tool.result` 通用形状（`stdout` 承载文本输出/清单）。
- **A3 clean replay 证据**：`experiments/d4-pre/clean-replay.mjs` 在 fresh 基线副本（仓库内 `fixtures/py-slugify` 临时副本）上 `git apply workspace.patch`（`core.autocrlf=false`，文件 sha256 与 `workspace.changed.sha256After` 一致）并连跑验证命令 2 次；结果写入 `experiments/d4-pre/evidence/clean-replay/results.json`（由 `run-all.mjs` 生成）。

### 3.3 终态后动作与重跑（点 4）

- `events.jsonl` 终态后只读；用户动作与结果追加到独立日志 `<dataDir>/runs/<runId>/actions.jsonl`，每行：
  `{ v:1, seq, ts, runId, type, actor, payload }`（`seq` 按 actions 文件从 1 递增；文件不存在视为空）。
- 冻结 action 类型：`verify_rerun`（在任务目录内实际复跑该 run 的验证命令，记录 `{command, ok, exitCode, stdout, stderr, truncated, timedOut, durationMs}`）、`export_patch`（记录 `{patchFile:"workspace.patch", patchSha256, files:[{path,change}]}`）、`accept_diff`、`mark_done`（记录调用方 payload）。
- action 只在 run 终态后接受（非终态/不存在/未知类型拒绝）；CLI：`baton action --run <id> --type <type> [--payload '<json>'] [--actor user]`、`baton actions --run <id>`；Web API：`GET/POST /api/runs/:id/actions`。
- 重跑 / 改一步 = 新 run：`runTask({parentRunId, origin})` / CLI `--parent-run-id` / `--origin`；旧 run 日志永不修改。

### 3.4 单写者与崩溃尾部（点 5）

- run 目录 `runs/<runId>/` 用独占 `mkdir` 创建（不加 `recursive` 的已存在报错）；`events.jsonl` 以 `wx` 创建。同 `runId` 并发/重复创建直接拒绝（`err.code = "RUN_ID_CONFLICT"`）；`EventLog` 也拒绝以新实例打开已存在非空文件。
- `readEvents(file)`：空行忽略；**末尾无换行的坏行**视为崩溃撕裂尾，丢弃并令返回数组 `truncatedTail = true`（非枚举属性）；中间坏行或带换行的坏行仍抛错；干净文件 `truncatedTail = false`。
- 无终态事件（含崩溃残留/撕裂尾）的日志回放：`status: "incomplete"`，`lastState` 记录最后状态（`queued`/`running`），`stopReason: null`，`endedAt/durationMs: null`。
- 回放按 `seq` 排序（文件乱序可在回放时纠正）；`seq` 必须连续 1..N，重复/缺口拒绝。
- 墙钟回拨：`ts` 不保证单调；`durationMs = max(0, endedAt − startedAt)`，原始差为负时 `clockAnomaly: true`；事件逻辑顺序始终按 `seq`。
- 已知限制：actions.jsonl 的 seq 由读取现有最大 seq +1 生成，多进程同时写同一 run 的 actions 无跨进程锁（spike 默认单用户/单写者）；事件本身无 fsync/原子 rename（依赖半行容忍）。

## 4. 不变量

1. **追加式**：事件只追加不改写；`appendFileSync` 同步写；行序=写入序（回放仍按 seq）。
2. **seq 单调连续**：从 1 起逐个 +1；写入与回放都校验。
3. **终态唯一且不可逆**：每个 run 恰好一个终态事件且为最后一个事件；终态后拒绝任何事件。
4. **预算硬上限**：
   - `maxSteps`：开始任何一步（实现者步或验证者步）之前检查 `stepsStarted >= maxSteps` 即终止；验证步与每次重试（实现步+验证步）都计步；
   - `maxMs`：从 run 开始计时，边界检查 + 定时器 `AbortSignal` 打断进行中的 LLM 调用、工具与验证命令（杀进程树）；验证阶段同样计时；
   - `maxTokens`：每次 `llm.responded` 后按冻结 usage 累加，`tokensUsed > maxTokens` 立即终止（在执行工具/验证之前）。
   - 超限立即落 `budget.exceeded` 并终止（不先跑完再判）；payload 的 `attempt` = 触发终止时相关的验证轮次：尚未进入任何验证的纯实现阶段为 0；验证轮 k 进行中/即将开始被阻止为 k（`implementer→verifier` 交接前被 `maxSteps`/`maxMs` 阻止时用即将开始的轮次 k）；验证轮 k 失败后无法开始下一实现步时为 k。
   - 验证命令自身超时（`toolTimeoutMs`）不算预算超限，计为一次失败验证（可重试）；`maxMs` 到点打断验证命令则落 `budget.exceeded{limit:"maxMs", attempt:k}`。
5. **可重放**：`replayEvents(events)` 是事件的纯函数（按 seq 排序后的顺序处理；不读墙钟/外部状态）；runner 的 live 摘要 = 回放落盘事件；live 摘要 === 回放摘要 由构造保证。
6. **取消**：外部 `AbortSignal`（CLI SIGINT/SIGTERM、Web 取消接口、服务关闭）在 LLM/工具/验证等待中生效；先记已启动工具/验证的结果再落 `run.cancelled`。
7. **终态语义**：`succeeded` ⇒ 存在 `verify.completed{ok:true}` 且其后无进一步步骤、且 `run.finished` 紧跟 `workspace.changed`；`VERIFICATION_FAILED` / `VERIFICATION_REQUIRED` 不得出现 `run.finished`。

## 5. 回放摘要（run summary）

`replayEvents(events)` 返回：

`runId, status, lastState, goal, inputs, context, budget, provider{name,model}|null, verifyCommand, maxVerifyRetries, roles{implementer,verifier}, handoffs, parentRunId, origin, workspace{dir,baselineHead}|null, workspaceChanged{files,patchSha256,headBefore,headAfter}|null, stepsStarted, stepsCompleted, llmCalls, toolCalls, toolFailures, verifyAttempts, verified, inputTokens, outputTokens, tokensUsed, finalText, error{message,name,code,retryable}|null, stopReason, queuedAt, startedAt, endedAt, durationMs, clockAnomaly, unknownTypes[]`

- `status`：终态名，或 `"incomplete"`（无终态）。
- `verified`：最后一次 `verify.completed.ok`（无验证事件为 `null`）；`verifyAttempts` 为验证次数；`handoffs` 为 `handoff` 事件数；`roles` 来自 `run.queued.task.roles`（旧日志默认 implementer/verifier）；`maxVerifyRetries` 来自 `run.queued.maxVerifyRetries`（旧日志默认 2）。
- `stepsStarted/stepsCompleted` 同时计入实现者步与验证者步。
- `stopReason ∈ final | error | cancelled | maxSteps | maxMs | maxTokens | null`。
- `tokensUsed = inputTokens + outputTokens`（累计冻结 usage）。
- `durationMs = max(0, endedAt − startedAt)`；`clockAnomaly` 标记负差。
- CLI：`baton replay --file events.jsonl [--json]` 输出同一结构；`baton run --json` 输出 `{runId, logPath, summary}`。

## 6. 场景无关的边界

- 核心 `task` 字段：`goal`、`inputs: string[]`、`context: object`、`roles: { implementer, verifier }`（角色名可配置）、`verify?: { command }`（通用"如何确认完成"命令）；`budget`；事件与摘要中**没有** `diff`/`patch`/`test` 等 code 结果字段——`files`/`sha256`/`patch` 是通用工作区事实，`verify.completed` 是通用确认结果，`handoff` 是通用交接事件。
- 验证者角色是可替换策略（默认命令验证器，不额外调用 LLM）：接口 `{ execute({ command, task, toolContext, signal, timeoutMs, step, attempt }) -> { ok, exitCode, stdout, stderr, truncated, timedOut, aborted, durationMs, command?, error? } }`；核心不写死 C1 的测试逻辑。
- 核心循环不解析工具结果语义；工具（`run_command`、`read_file`、`write_file`、`list_files`）与后续 connector 共用 `tool.result` 通用形状；工作区目录经 `toolContext.dir` 显式传入。
- 薄接口：`LlmProvider`（`complete({messages,tools,signal}) → {text,toolCall,usage}`，provider 暴露 `{name, model}`）与 Tool（`name/description/parameters/execute(args, ctx)`）。真实 Anthropic provider（`src/providers/anthropic.js`）与 scripted provider 共用同一接口。
- LLM 协议细节（Anthropic Messages API、非流式、单步单工具调用、超时/错误分类）属 provider 实现，不进入核心事件 schema。

## 7. 传输薄接口（与核心解耦）

- 核心仅通过 `transport.publish(event)`（可选 `finish(summary)` / `close()`）投影已落盘事件；`src/transport.js` 提供：`createCallbackTransport`、`createNdjsonStreamTransport`、SSE 帧辅助 `formatSseEvent` / `formatSseSummary` / `SSE_HEADERS`。
- 已实现：CLI NDJSON（`--transport ndjson`，末行 `{stream:"summary",summary}`）；本地 Web UI 的 SSE（`GET /api/runs/:id/events`，`id: <seq>`，支持 `Last-Event-ID` / `?after=<seq>` 续传，终态后发送 `event: summary` 并结束；心跳 `: ping` 15s）。
- 磁盘 `events.jsonl` 是唯一事实源；transport 只是实时投影，订阅者异常不影响落盘/循环。

## 8. Desktop 嵌入假设与待拍板点

背景：最终产品为本地优先 desktop app；spike 保持「本地进程 + 可嵌入」：核心是纯 ESM 库，无浏览器/云假设；Web UI 只是事件流投影；HTTP 服务仅绑定 `127.0.0.1`。

| 待拍板点 | 当前可逆默认（spike 做法） | 说明 / 代价 |
|---|---|---|
| 壳与后端：同进程 vs 子进程/sidecar | 核心为可 import 的库；CLI 与 Web 服务是本地进程；Web 服务可作为 sidecar 运行 | 同进程延迟低但生命周期/崩溃耦合；sidecar 隔离好但需 IPC/生命周期管理。**提案，待拍板** |
| 事件传输：HTTP+SSE / stdio NDJSON / IPC / WebSocket | 已有 stdio NDJSON 与本地 HTTP+SSE（带 seq 游标续传）；传输层可替换 | SSE 单向适合投影；控制通道（取消/审批）目前走 HTTP POST；WebSocket/IPC 是否统一双向待定。**提案，待拍板** |
| 本地数据目录 | 默认 `.baton/`（cwd 相对，gitignore），`--data-dir` 可改；run 目录含 `events.jsonl`、`workspace.patch`、可选 `actions.jsonl` | 项目级（便于随任务目录管理）vs 用户级 appData（贴合 desktop 历史）需定。**提案，待拍板** |
| 对外 API 形态 | `runTask()` 进程内 async API + CLI + 本地 HTTP JSON/SSE（`src/web/server.js`） | 直接库调用 vs HTTP/IPC 服务层（Tauri/其他壳反向影响）。**提案，待拍板** |
| 控制通道 | 进程内 `AbortSignal` + HTTP `POST /api/runs/:id/cancel` | 暂停/恢复、审批点未建模（见 §10）。**提案，待拍板** |
| 安全边界 | 仅 127.0.0.1 + 目录/命令约束（非 OS 沙箱）；无认证 | desktop 壳内本地信任模型；若暴露非回环地址需另定鉴权。**提案，待拍板** |

这些点与 `docs/architecture/desktop-stack-options.md` 的待拍单向门一致：runtime/SDK、核心语言（已拍板 TS/Node）、协作拓扑、connector 路线、desktop 壳选型（已拍板 Tauri 2 薄壳）、壳与后端进程模型与传输依赖壳/实测。

## 9. 已知限制

- 真实 LLM 为**非流式**（UI 事件实时上屏但单步文本一次性返回）；单步只支持 1 个工具调用（模型返回多个时仅取第一个）；`maxTokens` 为累计检查，单次响应可越过阈值后才终止。
- 验证仅支持单条命令（无基线运行事件；基线红仍需外部记录）；无结构化测试计数（输出文本解析）。
- 工作区快照不含符号链接；非 git 工作区 patch 为 hash 清单而非 unified diff。
- **A4/A5 边界为有界审计 + 静态纵深防御，不是 OS 沙箱/物理隔离**：父目录树快照有界（深度 3 / 2000 文件 / 1MiB 前缀），不覆盖父树之外的系统路径、瞬时创建后删除、符号链接指向父树之外、空目录变化；共享父目录的并发外部改动会被保守判为越界。git 指纹覆盖 HEAD/refs/packed-refs/logs(reflog)/index/config/存在性，不覆盖 `.git/objects` 内容哈希与其他元数据文件（`ORIG_HEAD`、`FETCH_HEAD` 等）；`git status` 等只读命令仍允许，静态 deny 可被构造命令绕过（由指纹审计兜底）。
- 事件日志不支持崩溃后追加续跑（不完整 run 保持 `incomplete`，重跑=新 run）；无事件压缩/索引缓存；actions 日志无跨进程锁。
- Web UI 目录输入为文本路径（未做系统目录选择器）；不展示原始事件 JSON/内部术语；单用户本地使用，无鉴权。

## 10. 可延后待办（本契约 v0 显式不做，需后续拍板/立项）

- 暂停 / 恢复语义（experience 验收含「随时暂停」，当前仅取消；恢复与断点续跑需新状态/事件，升契约版本）。
- 多 bot 协作事件与拓扑（`handoff` 事件形态已在 D7–D9 定义：`{from,to,reason,attempt}`，当前用于实现者↔验证者两角色；多 bot 并行/黑板/跨厂商协议仍属单向门，未定）。
- 审批点 / 确认门事件（对外写操作确认）。
- 多 run 索引与摘要缓存（当前 Web 列表每次扫描 `runs/*/events.jsonl` 回放；1000 条内性能待实测）。
- 事件压缩 / 快照检查点 / 流式 token delta（不进入 JSONL）。
- 基线验证记录事件（`verify.baseline` 或 `run.queued` 引用）、结构化测试计数、环境信息采集（OS/运行时版本）、价格/费用字段。
- actions 并发单写者、事件 fsync/原子写、多进程控制通道（WS/IPC）。
- Rust 热点切换（保持 JSON 事件 + 裁决表 + golden fixtures/JSON Schema 对拍）；schema 注册表与语言中立测试夹具生成。
- 多 bot 拓扑、connector 抽象层、并行 run 调度（并行建模为多 run + `parentRunId`）。
