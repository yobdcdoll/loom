# BATON 最小 Web UI 运行说明（D4–D6 / 契约 v0）

状态：spike 运行说明（可逆实现，不是对外契约拍板）。零运行时依赖：`node:http` + 静态 HTML/CSS/JS（`src/web/`），绑定 `127.0.0.1`。
事件模型见 `docs/architecture/run-event-model.md`。

## 1. 启动

要求：Node.js ≥ 24。

### 1.1 真实 LLM（Anthropic Messages API 兼容）

环境变量（任选凭据一种）：

| 变量 | 说明 |
|---|---|
| `ANTHROPIC_BASE_URL` | 网关基地址，缺省 `https://api.anthropic.com`；请求发往 `{base}/v1/messages` |
| `ANTHROPIC_AUTH_TOKEN` | 设置后使用 `Authorization: Bearer <token>` |
| `ANTHROPIC_API_KEY` | 未设置 `ANTHROPIC_AUTH_TOKEN` 时使用 `x-api-key: <key>` |
| `ANTHROPIC_MODEL` | 模型名；缺省回退 `ANTHROPIC_DEFAULT_SONNET_MODEL`（两者都缺则启动报配置错误） |

密钥不进代码/事件/日志/错误消息；模型名按契约记录在 `run.queued.provider.model`（供证据包/成本统计），UI 不展示。

```bash
node bin/baton.js serve --provider anthropic --port 3717 --data-dir .baton
# 打开 http://127.0.0.1:3717
```

可选默认预算：`--max-steps 20 --max-ms 600000 --tool-timeout-ms 30000`（单次任务可在页面里覆盖）。

### 1.2 离线 / 演示（scripted provider）

```bash
# script.json：确定性响应数组（每个请求一条）
cat > script.json <<'EOF'
[
  { "type": "tool_call", "name": "list_files", "arguments": {} },
  { "type": "tool_call", "name": "write_file", "arguments": { "path": "notes/hello.txt", "content": "hello baton" } },
  { "type": "text", "text": "已写入 notes/hello.txt。" }
]
EOF
node bin/baton.js serve --provider scripted --script script.json --port 3717 --data-dir .baton
```

注意：scripted provider 每次新 run 从脚本第一条重新开始；脚本耗尽则任务失败（`scripted provider exhausted`）。

## 2. 页面与手动验证步骤

1. 打开 `http://127.0.0.1:3717`（空状态：目标、本地目录、验证命令、预算折叠区，唯一主按钮「开始」）。
2. 填一句话目标 + 本地目录（任务工作区）+ 验证命令（如 `python -m unittest discover -s tests -v` 或 `node --test`），预算保持默认即可。
3. 点「开始」：主按钮变为「取消」，输入框禁用；下方步骤区实时出现事件，由 SSE 推送，并按角色显示：
   - 实现者步：「实现者 · 第 N 步：想一想接下来做什么 / 准备写入文件（…）」与工具结果；
   - 交接：「交给验证者：运行验证命令（第 k 轮）」/ 验证失败且可重试时「验证没过，自动再试一次（k/最大重试数）」（默认最多 2 轮，如 1/2、2/2）；
   - 验证者步：「验证者 · 第 N 步：运行验证命令」与「验证通过 / 验证没过（第 k 轮）：…」；
   - 角色名称来自任务的 `roles`（默认 implementer →「实现者」、verifier →「验证者」；自定义角色名按原名显示）。
4. 运行中点「取消」：发出取消请求，任务在终态显示「已取消」，已完成步骤与改动保留。
5. 终态结果区：
   - 成功：「完成，验证通过」+ 最终文本 + 验证面板（命令、通过/未通过、原始输出）+ 改动的文件清单（新增/修改/删除）+ 摘要行（步数 · 用时 · 工具操作次数；经历多轮验证时加「验证 N 轮」）；
   - 验证未通过：「任务没有完成」+ 人话原因（验证没通过、试了几轮）+ 下一步建议 + 验证输出；不展示 LLM 未经证实的"已修复"文本；
   - 预算超限 / 取消 / 不完整历史记录各有说明与下一步；
   - 越界或 git 写拦截：「任务没有完成」+ 人话原因（改动了任务目录以外的东西被拦下 / 改动了版本历史被拦下）+ 下一步；不展示错误码；
   - 次要按钮：「复跑验证」（执行 `verify_rerun` 动作并刷新 action 列表）、「导出 patch」（记录 `export_patch` 并下载 `workspace.patch`）、「标记完成」（`mark_done`）。
6. 历史任务列表：显示所有 `data/runs/*` 的历史 run（目标、状态、步数、时间）；点击任意一条重看其事件流与结果；刷新页面/重启服务后仍可查看（从磁盘日志回放）。
7. 断开恢复：SSE 帧带 `id: <seq>`，浏览器 `EventSource` 自动带 `Last-Event-ID` 重连，服务端只补发更新的事件。

页面文案遵循 `docs/experience.md` 极简原则：只露「做什么、到哪了、拿到什么」；不展示 prompt、模型名、token 数、DAG/agent loop 等内部术语，不展示错误码，不显示原始事件 JSON。验证命令与工具输出属于用户语言，直接展示。

UI 走查截图/录屏与自动化操作记录见 `docs/architecture/hero-flow-evidence.md` 与 `experiments/hero-flow/screenshots/`（agent-browser 驱动 scripted 流程：成功+重试、异常失败、取消、历史重看、复跑验证、导出 patch、标记完成）。

## 3. HTTP API（`src/web/server.js`）

所有接口仅本地使用（默认 `127.0.0.1`，无鉴权）。

| 方法与路径 | 请求 | 响应 |
|---|---|---|
| `POST /api/runs` | `{ goal, dir, verifyCommand?, verify?, budget?: {maxSteps,maxMs,maxTokens?}, parentRunId?, roles?: {implementer?, verifier?} }` | `201 { runId, status }`；参数/目录/预算/角色错误 `400`；模型服务配置不可用 `503`。缺少 `verifyCommand` 时按契约生成 `run.failed{code:"VERIFICATION_REQUIRED"}` 的 run（UI 表单要求必填） |
| `GET /api/runs` | — | `200 { runs: [summary...] }`，按 `queuedAt` 倒序（扫描磁盘回放） |
| `GET /api/runs/:id` | — | `200 summary`（运行中 `status:"incomplete"`，终态为终态名）；不存在 `404` |
| `GET /api/runs/:id/events` | SSE；支持 `Last-Event-ID` 头或 `?after=<seq>` | `text/event-stream`。每个事件 `id: <seq>\ndata: <event json>\n\n`；终态后发送 `event: summary\ndata: <summary>\n\n` 并结束；运行中心跳 `: ping`。历史/不完整 run 回放后同样以 summary 结束 |
| `POST /api/runs/:id/cancel` | — | 活跃 run：`202 { runId, status:"cancelling", cancelled:true }`；已终态：`200 { cancelled:false, status }`；非活跃且未终态（崩溃残留）：`409`；不存在 `404` |
| `GET /api/runs/:id/actions` | — | `200 { runId, actions: [...] }`（读取 `actions.jsonl`） |
| `POST /api/runs/:id/actions` | `{ type: "verify_rerun"\|"export_patch"\|"accept_diff"\|"mark_done", payload?, actor? }` | `201 { action }`；非终态 `409`；未知类型 `400`；不存在 `404` |
| `GET /api/runs/:id/patch` | — | `200 text/plain`（`workspace.patch`）；无 patch 文件 `404` |
| `GET /api/health` | — | `200 { ok: true }` |
| `GET /`、`/app.js`、`/styles.css` | — | 静态 UI |

服务关闭（`close()` / Ctrl+C）会中止所有活跃 run 并落 `run.cancelled{reason:"server-shutdown"}`。

## 4. CLI 相关命令速查

```bash
# 单次运行（C1：必须给 --verify-cmd）
node bin/baton.js run --goal "<目标>" --dir <任务目录> --verify-cmd "<验证命令>" \
  [--provider scripted|anthropic] [--script file.json] [--verify-retries 2] \
  [--max-steps 20] [--max-ms 600000] [--max-tokens N] [--roles '{"implementer":"implementer","verifier":"verifier"}'] \
  [--parent-run-id id] [--origin cli] [--data-dir .baton] [--transport human|ndjson] [--json]

# 回放事件日志
node bin/baton.js replay --file <events.jsonl> [--json]

# 终态后的动作（写入独立 actions.jsonl；events.jsonl 只读）
node bin/baton.js action --run <runId> --type verify_rerun|export_patch|accept_diff|mark_done \
  [--payload '{"k":"v"}'] [--actor user] [--timeout-ms 30000] [--data-dir .baton] [--json]
node bin/baton.js actions --run <runId> [--data-dir .baton] [--json]

# Web 服务
node bin/baton.js serve --port 3717 --host 127.0.0.1 --provider anthropic|scripted [--script file.json] \
  [--data-dir .baton] [--max-steps 20] [--max-ms 600000] [--tool-timeout-ms 30000]
```

## 5. 数据布局与测试

```
<dataDir>/runs/<runId>/
  events.jsonl      # v=1 追加式事件日志（终态后只读）
  workspace.patch   # 终态前生成的 patch（git 工作区为 unified diff；非 git 为 hash 清单）
  actions.jsonl     # 可选：终态后用户动作/结果（v=1）
```

```bash
node --test "test/*.test.js"   # 契约 v0 + provider mock + 文件工具 + Web API/SSE/取消/历史
node experiments/d4-pre/run-all.mjs   # contract v0 C1 演练 + A1–A7/E1 只读分析 + 三边界
```

## 6. 已知限制（与 run-event-model.md §9 一致）

- 非流式 LLM；单步单工具；`maxTokens` 为累计后检查。
- 非 git 工作区的 patch 是 hash 清单而非可应用 diff；工作区快照不跟随符号链接。
- 目录边界（A4）与 git 防写（A5）为有界父目录树审计 + git 指纹审计 + 命令静态检查，不是 OS 沙箱：任务父目录树之外的系统路径写入、瞬时创建后删除、父树外符号链接目标不在覆盖范围；共享父目录的并发外部改动会被保守拦下。详见 `run-event-model.md` §3.2 / §9。
- 目录通过文本输入（无系统目录选择器）；无鉴权、无多用户；无暂停/恢复（仅取消）。
- 运行中人工操作（改一句/重跑单步）尚未建模为 actions；重跑整任务 = 新 run（`parentRunId`+`origin`）。
- Web 历史列表每次扫描并回放磁盘日志（spike 规模足够；大规模历史需索引/摘要缓存，见契约 §10）。
