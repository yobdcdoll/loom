# LOOM 切片 4 独立验收：右侧工具面板 Files / Diff / Preview / Transcript（issue #8 / PR #27，main `9a45d79` / `0.0.16`）

- 验收人：qa（独立验收，只读）
- 日期：2026-12-31
- 对象：main `9a45d79`（切片 4 合入 `4b93c4d` / `0.0.15`；本报告按 `qa-stage1-acceptance.md` 右侧面板判据 P1–P15 独立实测）
- 方式：`git archive 9a45d79` 干净导出 `chat-scratch/.../qa-loom-slice4` + `npm test`；用 `bin/loom.js serve` 起独立服务（真实 Claude Code 2.1.357 会话 `ses_20261231073906_b4608e7e`、真实 Codex 会话 `ses_20261231073906_432462e6`，真实数据目录 `qa-loom-slice2-data/data`）；在真实项目目录放入测试夹具（README.md、new .md、1MiB/1MiB+1、CRLF/BOM、NUL 二进制、非法 UTF-8、PNG、.gitignore+ignored-secret.env、junction link-out→C:\Windows、sub/nested.txt）后：直接 API 测试 32 项 + `agent-browser` UI 走查/截图/量尺。
- 证据：`docs/discovery/qa-slice4-evidence/`（截图、`api-results.json`、`perf-f2-01.json`）；原始数据/脚本在 `qa-loom-slice4`、`qa-loom-slice2-data` scratch。

---

## 0. 结论：**PARTIAL（P1 缺陷 1 个、P2 1 个；其余核心能力通过）**

- `npm test`（干净导出）：**236 项 / 235 通过 / 0 失败 / 1 skipped**（既有 POSIX-only）；连续 3 次干净运行均全绿。注：首次导出后首跑曾出现一次断言失败（actual 1 expected 0），未保存堆栈、随后 3 次未复现，记为测试瞬态观察项（非本次判定依据）。
- API 32/32 安全/边界/错误测试全过：realpath 限定、1MiB 413/1MiB 恰好 200、二进制 415、`..`/编码/绝对/UNC/符号链接 400/403、缺文件 404、目录 400、未知 session 404、POST 405、changes 校验全部符合。
- UI 真实会话走查：默认面板关闭、tabs Files/Diff/Preview/Transcript、按会话记忆、360–480 拖动、<960 抽屉、中心会话/续聊不被中断、时间线文件/`View diff` 打开面板、Diff 高亮与 raw toggle、Copy/Export patch 单一出口、Preview Markdown↔源码与 XSS 安全、Transcript iframe 预览+导出 — 均通过。
- **但发现 P1 缺陷 F4-01**：非图片扩展名的二进制/非法 UTF-8 文件（如 `binary-nul.bin`、`bad-utf8.bin`）在 Preview 中永不显示占位/错误，永久骨架屏并**无限重发 `/file` 请求**（实测 2 秒内 208 次请求）；因 `rpLoadFile` 缓存守卫漏了 `placeholder` 状态，`finally → rpRenderBody → rpLoadFile` 循环。需修复后复验。

---

## 1. P1–P15 判定

| ID | 判定 | 证据与说明 |
|---|---|---|
| P1 入口/默认 | **PASS** | 首次打开真实 Claude 会话 `#right-panel.hidden=true`、toggle `aria-expanded=false`、composer 可见；点击 toggle 打开宽 400、tabs Files/Diff/Preview/Transcript，默认 Files active；宽度可在 360–480 调整（实际 400→462）；`localStorage.loom.rightPanel.sessions` 按会话保存 open/width/tabs/activeId/selectedFile/diffScope/wrapLines；会话 A（Claude）打开 Preview+width462 后切到新会话 B（Codex）默认关闭，返回 A 恢复 Preview/462；非法值回退由模型 normalize 处理（tests）。P3：从 1440 实时缩到 960 时已存 462 宽仍保持 462（fresh load at 960 会夹到 360），见 F4-03。 |
| P2 Tabs 行为 | **PASS** | 4 tabs + `+` 菜单（已开 tab 不在菜单；全部已开时显示 `All tabs are open.`）；关闭 Preview 后可从 `+` 重新添加；每 tab 带 `×`；重复添加同一 kind 复用；切换 tab 不重载/不打断中心会话；tabs 可键盘可达（role=tab/tabindex，实现 ↑↓ 支持）；tab 状态按会话记忆（Claude 恢复 4 tabs+active preview，Codex 默认）。 |
| P3 Files 列表 | **PARTIAL** | 列表返回项目内路径、大小、changed 标注（`claude-transcript.txt (Added)`）、忽略 `.git/node_modules/...`、不跟随 junction（`link-out` 未出现）、≤2000/深度 12 上限（代码+测试）；筛选/Open by path/Refresh 按钮存在。**缺陷 F4-02**：未遵循 `.gitignore` —— 被 `.gitignore` 明确忽略的 `ignored-secret.env` 仍出现在列表且可点击查看；`git check-ignore` 证实其被忽略。 |
| P4 文件查看器 | **PARTIAL** | 文本：README.md/crlf-bom.txt 等正常展示（`lineCount`、CRLF 标记、Wrap lines、Copy path、Read-only）；1MiB+1 文件 413 → UI 「File too large / This file is too large to preview (max 1 MB).」；1MiB 恰好允许；`.md` 点击自动进入 Preview（渲染↔源码）；图片扩展名 `image.png` 走占位「Preview not available / Binary/image preview is not available in this version.」。**但 `.bin` 二进制/非法 UTF-8 走 415 时 UI 永久骨架屏并无限请求（F4-01）**。 |
| P5 路径安全 | **PASS** | API 32/32：valid README/nested 200；`..%2f`、`..\`、`../`、`%2e%2e`、双编码、`C:\`、`C:/`、`/etc`、`\\server\share`、空/缺 path、NUL 均 400；目录 `tests` 400；缺失 404；junction `link-out/win.ini` 403 OUTSIDE_PROJECT；未知 session 404；POST 405；不泄露服务端绝对路径。 |
| P6 Diff tab | **PASS** | 真实 Claude 会话：`Changes in this session` · `1 file` · `+1 −0`、`vs session start`；文件行 Added/claude-transcript.txt/+1−0；展开后 hunk `@@ -0,0 +1,1 @@` + 行号 + `+` 行高亮（`.dl.add`）；默认无 `diff --git`；`Show raw patch` 才显示 raw；`Hide raw patch` 可收；`Copy patch` 反馈 `Copied`；`Export patch` 下载 `loom-ses_…patch` 并写 action；`Open in Preview` 可切文件；turn 范围 `Changes in Turn 1` 与 `Show session changes` 正常；无变更 `No changes…`。 |
| P7 Preview tab | **PARTIAL** | Markdown `preview-test.md`：`Preview Title` h1、粗体、列表渲染；`<script>`/`<img onerror>` 均只显示为转义文本（DOM scripts=0/imgs=0/onerror=0），图片替换为「Image not shown in preview: image.png」，外链 target=_blank rel=noopener，本地 `[local](README.md)` 点击在面板切到 README（不新开 tab）；Source/Rendered 切换正常；非 md 文本（crlf-bom.txt）纯文本行号 + CRLF + Wrap lines；图片扩展名占位。**F4-01** 使非图片二进制/非法 UTF-8 卡骨架屏。 |
| P8 Transcript tab | **PASS** | Transcript tab 显示 `Transcript preview`、`Redaction: best-effort`、not-model-context 说明、`Generated locally by LOOM. Nothing was uploaded.`；预览在 `iframe srcdoc sandbox=""`（无脚本）；按钮 `Preview transcript`/`Export transcript…`/`Reload transcript preview`；与 slice2 导出联动。 |
| P9 触发联动 | **PASS** | 会话顶栏 `Export patch`（面板关闭时）→ 自动打开右面板并切 Diff、下载 patch、正文「Exported … Recorded in the action log.」；时间线文件链接 `claude-transcript.txt — open in right panel` 点击→面板 Preview 显示该文件（localStorage selectedFile=claude-transcript.txt）；时间线 `View diff`→ 打开 Diff `Changes in Turn 1`；本地 Markdown 链接在面板内切换文件；不新开 tab。 |
| P10 只读隔离 | **PASS** | 面板无编辑/保存/删除/终端入口；操作后项目文件未被改；面板打开时向会话发真实 followup（`PANEL_LIVE_OK`，真实 Claude 15s 完成），composer 仍可用、面板保持打开（462px, Diff active），中心会话正常更新；关闭面板 focus 回 toggle 逻辑存在；无网络上传（仅本地 API）。 |
| P11 实时/回放 | **PASS** | 面板打开状态下会话完成新 turn 且面板持续同步（Diff 保持会话范围、Transcript 可刷新）；刷新/重新打开页面按 localStorage 恢复会话面板（Claude 恢复 preview+README+462；Codex 默认关闭）；per-session 缓存隔离（files/changes/transcript 按 sessionId 键）；turn 结束触发面板数据失效重载（代码走读 + 实测 Transcript/Diff 刷新按钮可用）。 |
| P12 大文件/性能 | **PASS** | API 1MiB 判定在读取前（`stat.size > maxBytes` 413）；文本行渲染上限 5000 行（`MAX_PREVIEW_LINES`，超出显示 Showing first…）；patch 4MiB 上限；清单 2000/深度 12；大文件 UI 不加载内容只显示错误块；未观察到主线程卡死/整页横向溢出。 |
| P13 布局/四视口 | **PASS（含 P3）** | 1440×900：inline 462px，center 706；1280×800：inline 462/360（实测两种状态均无 overflow，center 546/648）；960×640：inline 360（fresh），center 328，无 overflow；640×427：`is-drawer` 420px overlay + scrim，center 640 完整，无 overflow；composer/顶栏/时间线不被遮挡；抽屉打开/关闭可用 scrim 点击。截图 01–08。P3：实时从 1440→960 resize 时已开面板宽度不即时 clamp（462→center 226，仍无溢出）；fresh 960 load 正确 360。 |
| P14 状态/异常 | **PARTIAL** | 无文件选择提示 `Select a file in Files to preview it`/Open Files；非 md 提示；413 错误块 + 无 Retry；403/404/非法路径有文案；missing session API 404；空文件可渲染；旧会话/无 log 由测试覆盖；**415 非图片二进制 UI 骨架死循环（F4-01）**；changes/文件接口错误均人话不白屏。 |
| P15 真实证据 | **PASS** | 真实 Claude Code 会话走查（文件列表/文本/Markdown 预览↔源码/Diff 展开高亮/raw/Export/Transcript/时间线 `View diff`/文件链接/面板打开续聊）；真实 Codex 会话 files/changes API 返回 `codex-transcript.txt` Added 1/0 正确；API 32/32 `qa-slice4-evidence/api-results.json`；UI 截图 `01-panel-open-files-1440x900.png`…`08-panel-640x427.png`；性能/F2-01 数据 `perf-f2-01.json`。 |

---

## 2. 问题清单

**F4-01【P1｜功能缺陷 + 请求风暴】非图片扩展名的二进制/非法 UTF-8 文件预览永久骨架屏并无限重发 `/file` 请求**
- 位置：`src/web/public/app.js` `rpLoadFile`（缓存守卫 `existing.status === 'loading' || 'ready' || 'error'` 漏 `placeholder`）与 `rpRenderPreviewTab`。
- 复现：打开真实会话 → 打开右面板 Files → 点击 `binary-nul.bin`（或 `bad-utf8.bin`，扩展名非 IMAGE_EXTS，API 返回 415 BINARY_FILE）。等待 1.5s：`#right-panel-body` 只有文件名 + 5 个 skeleton，`active=preview`；`performance.getEntriesByType('resource').filter(entry=>entry.name.includes('/file?'))` 在 ~2s 内累计 **208 次**请求，全部为 `file?path=binary-nul.bin`；切到其他 tab 后停止。图片扩展名 `image.png`（走本地 image 分支）正常显示 placeholder，对比说明仅 415 分支受影响。
- 影响：用户看不到 `Binary file — preview not available.` 占位（visibility §8 要求），且对本地服务形成持续请求风暴/CPU 占用；网络/资源消耗与体验均不可接受。
- 建议：`rpLoadFile` 缓存守卫加入 `existing.status === 'placeholder'`（或 placeholder 不再触发 fetch）；补一个 UI 单测/走查断言 415 后只请求 1 次并显示 placeholder；同时确认 `error` 状态不会因 retry 逻辑循环。
- 证据：浏览器实测 `binary-nul.bin`/`bad-utf8.bin` resource entries 计数 208；`qa-slice4-evidence/` 未截到稳定态（因无法稳定停留）。

**F4-02【P2｜规格/隐私】Files 列表未遵循 `.gitignore`，被忽略的敏感文件仍列出并可查看**
- 位置：`src/files.js` `listProjectFiles` 只用 `DEFAULT_IGNORED_DIRS`（.git/node_modules/__pycache__ 等），未解析项目 `.gitignore`（visibility §8 要求 `project file tree … respects .gitignore`）。
- 复现：项目放入 `.gitignore` 含 `ignored-secret.env`，`git check-ignore -v ignored-secret.env` 命中；`GET /api/sessions/:id/files` 与 Files tab 仍列出 `ignored-secret.env`（9 B），点击即可查看内容。
- 影响：常见被忽略的 `.env`/密钥/本地产物会出现在 UI 文件树；虽仅本地只读、不自动打开，但与规格不符且提高误点/演示泄露风险。
- 建议：解析项目 `.gitignore`（或至少支持根 `.gitignore` 常用模式/常见敏感文件排除策略，按 D9 与 visibility §8），并在 changed 列表仍保留被忽略但已改动的文件提示（如需）。
- 证据：`GET /api/sessions/ses_.../files` 返回列表含 `ignored-secret.env`；`git check-ignore` 输出 `.gitignore:1:ignored-secret.env`。

**F4-03【P3｜响应式】从宽屏实时缩到 960px 时已存 462px 面板未即时 clamp，center 被压到 226px**
- 现状：fresh load at 960 → width 360 / center 328（正确）；但先 1440 加载（width 462）再拖窗口到 960（仍 inline，`<960` 才是 drawer）→ 面板保持 462，center 226、composer 194px；无横向溢出。
- 建议：窗口 resize 时重算 `rpEffectiveWidth` 并应用到 inline 面板（已 clamp 逻辑存在，只缺 resize 时更新 style）。

**F4-04【P3｜验证/瞬态】`npm test` 首跑一次断言失败未复现**
- 干净导出后首次 `npm test` 出现一次 `actual: 1, expected: 0` 断言失败（未保留堆栈日志）；随后连续 3 次 `npm test` 均 236 tests / 235 pass / 1 skip 全绿。作为测试瞬态观察项记录，建议 builder 留意是否存在端口/临时目录/时序相关 flaky。

**观察（非问题）**
- `.md` 文件在 Files 列表点击直接跳 Preview（渲染），不是留在 Files 以纯文本显示；符合 lead 交办「Preview 纯文本 + md 渲染↔源码」的便捷路径；Source 可看源码。
- `Copy patch` 在自动化中首次选择器未见按钮但 helper 点击后状态为 `Copied`/`is-copied`；功能可用（剪贴板权限限制未读系统剪贴板）。
- Preview 的本地链接 `[local](README.md)` 在面板内打开（不新 tab），外链 target=_blank rel=noopener；XSS 有效转义。
- `changes?scope=session` 对真实 Claude 返回 `claude-transcript.txt` Added +1 −0；真实 Codex 返回 `codex-transcript.txt` Added +1 −0。

---

## 3. 结论与建议

**切片 4（右侧工具面板，PR #27，main 9a45d79）：PARTIAL。** 安全边界、Diff、Transcript、Markdown 预览、时间线联动、面板状态/响应式主体均通过；阻塞 PASS 的为 **F4-01（P1：非图片二进制 415 预览死循环请求风暴）**，另有 **F4-02（P2：未遵循 .gitignore）**。修复 F4-01（最小一行守卫）+ 处理 F4-02 后 qa 复测即可升 PASS；无需回滚已合代码。P3（F4-03/F4-04）可排 backlog。
