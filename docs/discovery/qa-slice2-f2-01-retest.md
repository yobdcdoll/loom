# LOOM 切片 2 F2-01 复测报告（PR #28 → main `9a45d79` / `0.0.16`）

- 验收人：qa（独立验收，只读）
- 日期：2026-12-31
- 对象：main `9a45d79`（`0.0.16`；PR #28 修复 F2-01/F2-03/F2-05）
- 原判定参照：`docs/discovery/qa-slice2-acceptance.md`（v1 为 PARTIAL，唯一阻塞项 F2-01）
- 方式：`git archive 9a45d79` 干净导出 `chat-scratch/.../qa-loom-slice4`（同 commit 导出副本），`npm test`；独立合成数据 `qa-loom-slice2-synth-data`（含原 `ses_s2_huge` 700×40KB 纯字母输出、`ses_s2_huge2` 22k 正常输出、多轮/子代理/敏感串/XSS 会话）；服务 `bin/loom.js serve`；基准脚本 + HTTP 实测；重跑 qa 独立 64 项 transcript 审计（仅更新 F2-03/F2-05 文案断言）。
- 证据：`docs/discovery/qa-slice2-f2-01-evidence/{audit-results.json,perf-f2-01.json}`；原 v1 证据 `qa-slice2-evidence/`。

---

## 0. 结论：**F2-01 修复通过；切片 2 升级为 PASS**

- **性能有界**：`redactText('X'.repeat(n))`：8k=0ms、16k=0ms、32k=0ms、64k=1ms、131k=1ms（修复前 32k=420ms、64k=1698ms、呈 O(n²)）。
- **原卡死大会话恢复**：`ses_s2_huge`（700 条命令事件，各 40KB 纯字母输出，events 文件 28,164,717 B，原 v1 请求 >180s 未返回、CPU ~194s）→ **HTTP 200、0.256s、20,945,454 bytes**、`x-loom-transcript-truncated: 1`、meta `truncated=true`、limit=20971520、keptRecords=636 / totalRecords=706 / omittedRecords=70；`ses_s2_huge2`（22k 正常输出，28,226,349 B events）→ HTTP 200、**0.363s**、20,970,607 bytes、truncated=1。两次均远低于有界要求，服务事件循环不再被长时间阻塞。
- **安全行为不变**：重跑独立 64 项审计 **64/64 PASS**（`audit-results.json`）：合成会话植入的 `sk-ant-…`、`ghp_…`、`Bearer …`、`Authorization`、`password=…`、`API_KEY=…`、URL 凭据、JWT 在默认 redact=1 的 JSONL/JSON/HTML 中全部被 `[REDACTED]`（敏感模式匹配 raw>0 → redacted=0，meta.redactions>0）；`redact=0` 保留原值且 meta.redaction=none；XSS 转义、HTML 无 script/外链、32KiB 单条截断 marker、UTF-8 边界、空/失败/取消/incomplete/legacy、真实 Claude/Codex 会话均仍通过。
- **附带 P3 修复复核**：
  - F2-03：transcript dialog 摘要行对真实 Claude 会话现在显示实际模型 `… · Claude Code · opencode-go/deepseek-v4.1-flash[1m]`（原 `default`）；transcript header/JSON 一致。
  - F2-05：native logs 文案现在为 `Native logs aren't available for this agent yet. LOOM does not locate or attach raw Claude Code / Codex session log files. The transcript contains recorded session events only.`（checkbox 仍 disabled、不附文件）。
  - F2-02（默认文件名）与 F2-04（Preview 无 Show more 分页）本次 PR 未改，保留为 P3 backlog（不阻塞 PASS）。
- 回归：`npm test`（9a45d79 clean）**236 tests / 235 pass / 0 fail / 1 skip**（既有 POSIX-only），连续 3 次干净运行通过（首次运行曾有一次未复现断言失败，已在 slice4 报告中记观察项）。

---

## 1. 复测项对照（原 F2-01 判据）

| 项 | 结果 | 证据 |
|---|---|---|
| 32k 纯字母 redact 耗时 | ✅ 0ms（原 420ms） | 基准脚本输出；`perf-f2-01.json` |
| 64k 纯字母 redact 耗时 | ✅ 1ms（原 1,698ms） | 同上 |
| 700×40KB 纯字母大会话导出 | ✅ 0.256s、HTTP 200、20.95MB、truncated=1（原 >180s 无响应） | curl `-w` 计时 + 响应头/首行 meta；`perf-f2-01.json` |
| 22k 正常输出大会话导出 | ✅ 0.363s、20.97MB、truncated=1 | 同上 |
| 20MiB 停止标记不变 | ✅ `x-loom-transcript-truncated:1`、meta.truncated=true、limit=20971520、kept/total/omitted 字段完整 | 响应头 + JSONL 首行 |
| 密钥仍 REDACTED | ✅ 64 项审计中脱敏检查全过（raw matches>0 → redacted 0；HTML 同；`[REDACTED]` 出现） | `audit-results.json` |
| redact=0 保留原值 | ✅ meta.redaction=none、rawMatches>0、HTML `No redaction` | 同上 |
| 32KiB/HTML XSS/CSP/离线/边界回归 | ✅ 逐项 PASS（64/64） | `audit-results.json` |
| F2-03 摘要模型 | ✅ dialog 摘要显示真实模型 | 浏览器实测 |
| F2-05 D13 文案 | ✅ 精确句已出现 | 浏览器实测 + HTML footer |

---

## 2. 结论

**切片 2（transcript 导出/预览，issue #8 / PR #25）经 F2-01 修复后复测：PASS。** 原唯一阻塞项 F2-01 已解决；安全/内容/边界行为未回归；残留 F2-02、F2-04 为 P3 backlog（不阻塞）。切片 2 状态从 PARTIAL 升级 PASS。
