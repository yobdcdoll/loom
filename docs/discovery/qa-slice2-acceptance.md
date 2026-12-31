# LOOM 切片 2 独立验收：Session transcript 导出 / 预览（issue #8 / PR #25，main `31204d8`）

- 验收人：qa（独立验收，只读）
- 日期：2026-12-31
- 对象：main `31204d8` / `0.0.13`（切片 2 合入 PR #25；`docs/design/phase1-visibility-design.md` §7）
- 判据：`docs/discovery/qa-stage1-acceptance.md` §2 切片 2（T1–T12）+ 本次 lead 交办口径（默认脱敏开、20MiB 停止标记、32KiB 记录上限、404/400、HTML 自包含无脚本/CSP/XSS、UI dialog + 预览、真实 Claude/Codex）。
- 方式：`git archive 31204d8` 干净导出 `chat-scratch/.../qa-loom-slice2`，`npm test`；`start-loom.mjs` 起真实服务（Claude Code 2.1.357 + Codex 0.179.0）跑真实任务与续聊；另建独立合成数据目录（EventLog 生成合法事件）覆盖多轮/子代理/敏感串/XSS/超长输出/空/失败/取消/incomplete/legacy/20MiB 上限；`agent-browser` 实测导出 dialog、下载、HTML 预览（在线 + `file://` 离线）；脚本审计 64 项 + 实测。
- 证据：`docs/discovery/qa-slice2-evidence/`（截图、真实/合成 transcript、审计结果）；现场数据在 `chat-scratch/.../qa-loom-slice2-data`、`qa-loom-slice2-synth-data`。

---

## 0. 结论：**PARTIAL（核心功能通过；1 个 P2 性能缺陷）**

- `npm test`：**216 项 / 215 通过 / 0 失败 / 1 skipped**（既有 POSIX-only skip），与 builder 报一致。
- 64 项独立审计全过：API 格式/头/校验、JSONL 结构、内容完整性（events 逐条对得上）、脱敏（默认开/关均核）、HTML 安全与离线、32KiB 截断、20MiB 停止标记（普通大输出 0.44s）、边界会话（空/失败/取消/incomplete/legacy）、只读不改 dataDir、真实 Claude 两轮 + Codex 会话。
- **P2 缺陷（使整体为 PARTIAL）**：默认脱敏的 `long-token` 正则对超长**无数字单 token** 呈 O(n²) 行为，导致长输出会话导出极慢并阻塞 Node 事件循环；28MB（700×40KB 长 token）导出 >180s 未返回（CPU 194s）；普通 28MB 输出会话 0.44s 完成。详见 §3 F2-01。
- 未发现 P0/P1；脱敏安全、XSS、路径/内容边界、上下文诚实性均实测通过。

---

## 1. T1–T12 逐条判定

| ID | 判定 | 证据与说明 |
|---|---|---|
| T1 入口与产物 | **PASS** | 会话 `⋯` 菜单含 `Preview transcript`（新 tab 打开）与 `Export transcript…`（dialog）；dialog 内 JSONL/HTML 单选 + Download；下载文件名 `loom-<sessionId>-transcript.jsonl/.html`；无 Markdown 导出；下载后状态「Downloaded … Nothing was uploaded.」；接口 `GET /api/sessions/:id/transcript?format=jsonl|html|json&redact=1|0&maxBytes=N`。P3：文件名未按 visibility §6 默认 `loom-transcript-<project>-<session>-<time>`（实现为 `loom-<sid>-transcript`）。 |
| T2 JSONL 规范 | **PASS** | 真实 Claude/Codex、合成会话逐行 JSON.parse 通过；UTF-8 无 BOM；首行 `kind:meta, spec:"loom-transcript/1", schemaVersion:1, redaction, includesNativeLogs:false, note,warning`；第 2 行 `kind:session`；随后 `kind:turn` + `kind:event`（按 turn/seq 顺序）；空会话 2 行；`maxBytes` 截断后仍每行合法 JSON。 |
| T3 HTML 自包含 | **PASS** | 下载/服务端 HTML 单文件、inline CSS、**0 个 `<script>`/`<link>`/`<img>`/`<iframe>`、无 `@import`/`url()`/外链 src**；`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">` + API CSP 头；`file://` 离线打开正常（0 scripts、0 imgs、内容完整）；header 有 `Completed`、`Redaction: best-effort`、`Native logs: not included (v0)`；footer 有 `Generated locally by LOOM at … Nothing was uploaded.`、best-effort 说明、native logs 不可用说明、`Recorded session events only… not the model's full context…`。 |
| T4 内容完整性 | **PASS** | 合成会话逐项核对：session meta/标题/agent/model/permission/turnCount/elapsed/cumulative+context estimate；turn1 goal + queued/delivered 追加消息（保留 status 与文本）、thinking、assistant message、tool_use、command（exitCode=1/ok=false/输出/truncated/artifact 引用）、file_edit/tool_result、subagent（`toolUseId=toolu_agent_sub`，其下 3 个 `parentToolUseId` 事件 thinking/command/message）、workspace.changed（2 files/patchSha256）、usage（input/output/cache 1950，context 1650）；turn2 `parentRunId=run_s2_turn1`、`resumeOf.sessionId=claudeSessionId`、finalText FOLLOWUP_SYNTH_OK；真实 Claude 两轮 raw events 12+8 = transcript events 12+8、真实 Codex 23=23（逐事件计数一致，类别齐全：run_queued/run_started/agent_launched/agent_session/thinking/assistant_message/tool_use/command/tool_result/file_edit/status/workspace_changed/outside_changed/run_finished）；assets 与 patch 文本**未嵌入**（sentinel 不出现，仅相对 artifact 名/sha 引用）。 |
| T5 上下文诚实性 | **PASS** | dialog `#transcript-context-note`、HTML header/footer、JSONL `meta.note`/`session.note` 均含原文 `Recorded session events only. This is not the model's full context: system prompt, injected skills/MCP and compaction summaries are not exposed by the agent.`；UI 与导出均不出现"完整上下文/真实 context 大小/百分比"；context 仅 `≈ 22.1k tokens in context (estimate)` / `≈ 900…` 文本，无进度条/百分比/分母。 |
| T6 Native logs（D13） | **PASS** | dialog checkbox `#transcript-native-logs` disabled=true、未勾选、外层 `.is-disabled`；文案「Include raw native agent logs (uncleaned; may contain more) — not available in v0」+ 说明「Native agent logs are not available in v0: LOOM does not locate or attach raw Claude Code / Codex session log files. The transcript contains recorded session events only.」；API `native=1` → 400 `NATIVE_LOGS_UNAVAILABLE`；`native=0` 接受；`meta.includesNativeLogs=false`、`nativeLogs.included/available=false`。P3：与 D13 精确句 `Native logs aren't available for this agent yet.` 措辞略不同但同等诚实。 |
| T7 敏感警告与默认脱敏 | **PASS** | dialog 默认 `Redact common secrets (best-effort)` checked；敏感警告原文可见；best-effort 提示在 checkbox 下；取消/Esc 不生成下载；合成会话植入 `sk-ant-…`、`ghp_…`、`Bearer …`、`Authorization: Bearer …`、`password=…`、`API_KEY=…`、URL 凭据、JWT：默认（redact 未传/1）JSONL/HTML/JSON 均无原值（敏感模式匹配从 raw 的 >0 降为 0，meta.redactions=10+，出现 `[REDACTED]`）；redact=0 保持原值且 meta.redaction=none；HTML 徽标分别 `Redaction: best-effort` / `No redaction`；不出现 sanitized/safe 措辞。 |
| T8 上限与截断 | **PARTIAL** | ✅ 32KiB 单条上限：40KB 命令输出被截到 ≤32768 bytes，`truncated.omittedBytes` + marker 正确，UTF-8 多字节/emoji 边界无 U+FFFD；✅ 20MiB 停止：22k 条普通输出（events 28MB）在 **0.44s** 返回 20,970,601 bytes、`x-loom-transcript-truncated:1`、meta.truncated/truncation（limit=20971520）正确，HTML 含 `Export truncated: reached the … byte limit`；✅ maxBytes=6000 截断、HTML banner、1024 tiny 保留 meta+session 两行。**❌ 长 token 性能缺陷**：默认脱敏对超长无数字单 token 呈 O(n²)，见 §3 F2-01，使长输出大双会话无法在合理时间返回。 |
| T9 边界/错误 | **PASS** | 空会话（0 turns）：JSONL 2 行、HTML `No turns recorded in this session yet…`；failed → `Failed` + error code；cancelled → `Stopped`；incomplete → `Incomplete`；legacy v0（无 task.agent）正常导出 `Completed`；非法参数全部 400（format/redact/native/maxBytes 各 code 正确），未知 session 404、POST 405；dataDir 目录树哈希前后一致（只读）；XSS 内容在 HTML 均转义；空/异常不崩溃。 |
| T10 预览交互（slice2 HTML 新 tab） | **PASS** | `Preview transcript` 菜单项打开新 tab（实测 active tab t2）；dialog `Preview HTML` 链接按 redact 开关动态生成 `format=html&redact=1/0`；HTML details 全默认收起（可点开子代理详情）；离线 `file://` 可读；dialog 在 1280×800/960×640/640×427 无页面横向溢出，高度 403–658 屏幕内可操作；Esc 可关闭。P3：按设计推荐 slice2 overlay 可先不实现 20-turn/100KB Show more，当前预览打开完整 HTML（最大 20MiB 页面），大 session 浏览器渲染成本较高。 |
| T11 语言/布局 | **PASS** | 新 UI/copy 全英文默认，符合 `docs/visibility.md` copy deck；dialog 640×427 仍完整可操作；无整页横向溢出；对比度沿用现有 tokens（未见明显违规）。 |
| T12 真实证据 | **PASS** | 真实 Claude Code（2 轮含 followup，CLAUDE_TRANSCRIPT_OK → FOLLOWUP_OK）与真实 Codex（1 轮，CODEX_TRANSCRIPT_OK）均成功导出/预览；证据 `qa-slice2-evidence/{real-claude.jsonl,real-claude.html,real-codex.jsonl,real-codex.html,html-preview-claude-1280x800.png,html-preview-codex-1280x800.png}`；UI 截图 `ui-export-dialog-{1280x800,960x640}.png`；合成离线预览截图 `html-preview-synth-offline-file-1280x800.png`；64 项审计 `audit-results.json`。 |

---

## 2. 关键实测数字

- `npm test`（31204d8 干净导出）：**216 tests / 215 pass / 0 fail / 1 skip**（POSIX-only `resolveClaudeEntry`）。
- 独立审计：**64/64 项 PASS**（`audit-results.json`）。
- 真实会话：Claude 2 turns / 65,449 cumulative tokens / context estimate 22,070 → HTML `≈ 22.1k tokens in context (estimate)`；Codex 1 turn / 83,234 tokens / estimate 82,252；transcript event 数与 events.jsonl 逐 run 完全相等（12+8、23）。
- 20MiB 截断：normal-output 合成会话（28MB events）→ HTTP 200、0.444s、20,970,601 bytes、truncated=1。
- UI 下载：JSONL/HTML 下载名 `loom-ses_…-transcript.{jsonl,html}`；状态提示已脱敏/未上传；dialog 默认 JSONL + redact ON + native disabled。

---

## 3. 问题清单

**F2-01【P2｜性能/可用性】默认脱敏 `long-token` 正则在超长无数字单 token 上 O(n²)，可阻塞导出与整个本地服务**
- 位置：`src/transcript.js` `REDACTION_RULES` → `long-token` 正则（多个 lookahead 扫描）以及 `redactText`；且 `buildSessionTranscript` 先对**全部** records 脱敏再按 20MiB 预算截断。
- 复现/实测：
  - `redactText('X'.repeat(n))`：8,000 → 27ms；16,000 → 108ms；32,000 → 420ms；64,000 → 1,698ms（每翻倍约 4×，典型二次回溯）；`QUJD`×8000（32KB 纯字母 base64-like）→ 429ms；正常带空格内容无影响。
  - 合成会话 `ses_s2_huge`：700 条命令事件各 40KB 纯字母输出（events 28MB）→ `curl` 导出 >180s 无响应，服务端 Node CPU 累计 ~194s、RSS ~199MB；请求期间本地服务事件循环被占满。对比 `ses_s2_huge2`（22k 条普通带空格输出、events 28MB）**0.44s** 返回并正确在 20MiB 截断。
- 影响：真实 agent 若输出/读取长 base64-like 文本、长无分隔字符串（≥32KB 单 token 已可造成 0.4s/条），导出变慢甚至卡死服务；20MiB 上限在脱敏之后才执行，无法保护 CPU/内存。
- 建议：将 `long-token` 改成线性扫描（先按字符类取 token，单次判断长度/含字母/含数字，或限制扫描窗口），或对每个 token 只做一次线性检查；先按 20MiB 预算截断再做脱敏；补一个 32KB 无数字 token 的性能回归测试（阈值如 <50ms）。
- 证据：本机基准命令结果；`qa-slice2` scratch 中 `ses_s2_huge/huge2` 数据与请求日志；正常/异常大输出对照。

**F2-02【P3｜规格偏差】默认导出文件名未按 `visibility.md §6` 格式**
- 现状：`loom-<sessionId>-transcript.{jsonl,html}`；spec 为 `loom-transcript-<project-slug>-<session-slug>-<YYYYMMDD-HHmm>.*`。内容/可识别性可用；建议对齐或在文档说明。

**F2-03【P3｜一致性】导出 dialog 摘要行显示 `Claude Code · default`，而同会话 transcript header 显示真实模型**
- 现状：`openTranscriptDialog` 用 `session.model || 'default'`（session.model 为 null，真实模型由 run meta/agent.session 提供）；transcript 本身显示 `opencode-go/deepseek-v4.1-flash[1m]`。建议 dialog 摘要使用 transcript/session reported model，避免用户误以为未用模型。

**F2-04【P3｜预览分页】`Preview transcript` 打开完整 HTML，未实现 spec §7.1 的 20 turns/100KB `Show more` 分页**
- 现状：slice2 预览直接新 tab 打开 `?format=html`（仍受 20MiB 上限），超大 session 会一次加载完整页面；当前真实/常规会话快（18–22KB HTML）；建议 slice4 面板 Transcript tab 或后续加预览分页/流式。

**F2-05【P3｜措辞】native logs 禁用文案与 D13 精确句略有差异**
- 现状：`Native agent logs are not available in v0: …` / checkbox `… — not available in v0`；D13 指定句 `Native logs aren't available for this agent yet.`。语义诚实、checkbox disabled 且不附文件；可对齐文案。

**说明（非问题）**
- 子代理在 JSONL/JSON 中为**扁平 event 记录 + `parentToolUseId`/`toolUseId` 字段**（非嵌套 children 数组），HTML 渲染时按 parent 嵌套为 `<details class="subagent">`；属合法结构化表示，回放/导出字段一致。
- Redaction 为 best-effort：合成测试中被植入的密钥全部 `[REDACTED]`；`long-token` 对长随机串偏保守（可能遮蔽非密钥长串），符合"privacy over-redaction"取舍，可在文档提示。
- 20MiB 停止 vs visibility.md 原 200MB 文案：按本次 lead 交办口径（20MiB 停止标记）执行，通过；建议文档同步口径避免后续歧义。

---

## 4. 结论与建议

**切片 2（transcript 导出/预览，issue #8 / PR #25，main 31204d8）：PARTIAL。** 功能、内容完整性、脱敏安全、自包含 HTML/XSS、边界与真实会话证据均达标；唯一阻塞 PASS 的为 **F2-01（默认脱敏 O(n²) 导致长 token 大输出导出可卡死，P2）**。建议 builder 修复 F2-01 并补性能测试后，qa 复测该项即可升 PASS；F2-02–F2-05 可排 backlog/顺手对齐。无 P0/P1，不建议回滚已合功能。
