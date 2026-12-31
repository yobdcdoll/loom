# LOOM 切片 4 复测：F4-01 / F4-02 / F4-03（P3）修复验证（issue #8，main `532d962` / `0.0.19`；修复 PR #32 → `6ecebc5` / `0.0.18`）

- 验收人：qa（独立验收，只读，不改业务代码）
- 日期：2026-12-31
- 对象：最新 main `532d962`（`0.0.19`；包含切片 4 修复合并 `6ecebc5`/`0.0.18` 与 PR #33 Windows lock 加固）。干净导出 `git archive 532d962` → `chat-scratch/.../qa-loom-slice4-retest` + `npm test`；用 `bin/loom.js serve --port 39490` 接真实数据 `qa-loom-slice2-data/data` 与真实项目目录 `trial/py-slugify`（真实 Claude 会话 `ses_20261231073906_b4608e7e`）。
- 夹具：在原有 slice4 夹具（`binary-nul.bin`、`bad-utf8.bin`、`big-over.txt`、`exact-1m.txt`、`image.png`、`link-out` junction 等）上新增完整 `.gitignore` 语义夹具：根 `.gitignore`（注释/空行、`ignored-secret.env`、`*.log` + `!keep.log`、`/root-only.txt`、`build/`、`secret/` + `!secret/keep.txt`、`**/cache.tmp`、`temp?`、`docs/**`）与嵌套 `sub/.gitignore`（`local-only.txt`、`!nested-keep.log`），共 31 个受检路径；以 `git check-ignore -q` 为 ground truth。
- 证据：`docs/discovery/qa-slice4-retest-evidence/`（`01`–`06` 截图 + `api-results.json` + `ui-results.json`）；原始夹具与脚本在 scratch `qa-loom-slice2-data/trial/py-slugify`、`qa-s3-tools/slice4-retest-api.mjs`。

---

## 0. 结论：**PASS —— 切片 4 由 PARTIAL 升为 PASS**

- `npm test`（干净导出 `532d962`）：**259 项 / 258 通过 / 0 失败 / 1 skipped**，首跑即全绿（切片 4 报告中的 F4-04 瞬态首跑失败未再复现；PR #33 已加固 Windows sessions lock 竞争）。
- **F4-01（原 P1）：修复确认。** `binary-nul.bin`、`bad-utf8.bin` 走 415 → Preview 稳定显示占位 `Preview not available / Binary/image preview is not available in this version. (4 B)`；3s 内 `/file` 请求数 **1**、0 骨架屏、0 console/window 错误；重复点击已缓存文件 0 新请求；4 次快速连点同一文件仅 **1** 次请求（in-flight 去重）；`preview-test.md` 就绪态 `Reload file` 显式重取恰好 1 次。**遗留 P3（F4-R1）**：415 占位态没有 `Retry`/`Reload file` 控件（仅 Copy path），与文档/复测要点的「Retry 才重取」不符；不影响无循环/稳定性主结论。
- **F4-02（原 P2）：修复确认。** `.gitignore` 语义与 `git check-ignore` 对比 **31/31 路径零差异**（注释/否定/目录/锚定/`?`/`**/`/`docs/**`/嵌套覆盖/父目录被忽略不可反选）；Files 默认隐藏忽略项（20 项）；`Show ignored (.gitignore)` 开启后请求 `?ignored=1` 显示 31 项（11 项带 `ignored` 徽标）；默认 `/file` 对忽略路径 **403 `IGNORED_FILE`** 且响应/DOM 无内容泄露；`&ignored=1` 可读；`ignored=1` 下 realpath 越界 403、1MiB+ 413、1MiB 恰好 200、二进制 415、目录 400、穿越/绝对/UNC/NUL 400 全部仍生效；非法 `ignored` 参数（`2/yes/空/01/-1/true`）对 `/files` 与 `/file` 均 400 `INVALID_IGNORED`；未知 session 404、POST `/files` 405；UI `Ignored file` 错误块 + `Show ignored and reload` 动作一次点击完成开启+单次重取；Show ignored 记忆在刷新后恢复。
- **F4-03（原 P3）：修复确认。** 1440 拖到 480px → 1280 保持 480（center 480，无溢出）→ 实时缩到 960 面板即时 clamp 到 **360**（center 280，无整页溢出，存储偏好仍 480）→ 640 切 `is-drawer` fixed 420px（center 592，无溢出）→ 回 1280 恢复 480（无溢出）。

---

## 1. 复测项判定

| 项 | 判定 | 证据 |
|---|---|---|
| ① F4-01 415 占位/请求数/无骨架/无错误/in-flight | **PASS**（遗留 P3 F4-R1） | `ui-results.json` `f4_01`；截图 `01-f4-01-binary-nul-placeholder-1280x800.png`。`binary-nul.bin`：`fileReqs=[/file?path=binary-nul.bin]` 共 1 次/3s，skeleton=0，placeholder=true，errs=[]，consoleErrs=[]；`bad-utf8.bin`：3.5s 共 1 次，placeholder=true，errs=[]；再次点击 `binary-nul.bin` 0 请求且占位保持；快速 4 连点 `preview-test.md` 仅 1 次请求且 Markdown 正常渲染；就绪态 `Reload file` 点击仅 +1 次请求。**F4-R1**：415 占位面板按钮仅 `Copy path`，无 `Retry`/`Reload file`（`rpRenderPreviewTab` 的 placeholder 分支在 controls 前 return），与 `docs/architecture/right-panel.md`「Only an explicit Reload file (icon) or Retry action passes force: true」及复测要点「Retry 才重取」不一致。 |
| ② F4-02 `.gitignore` 语义 + Files 默认隐藏 + Show ignored + `/file` 403 无泄露 + ignored=1 仍走安全检查 + 非法参数 400 | **PASS** | `api-results.json`：默认列表 20 项、`ignored=1` 31 项（11 项 ignored），与 `git check-ignore` 全量对比 `mismatches=[]`；13 个被忽略路径默认全部 403 `IGNORED_FILE`、`leaksContent=false`，`ignored=1` 全部 200 且内容正确；7 个未忽略路径（`keep.log`、`sub/root-only.txt`、`sub/nested-keep.log`、`sub/deep/keep.log`、`temp10`、`sub/deep/docs/a.txt`、`README.md`）默认/`ignored=1` 均 200；`ignored=1` 下 `link-out/win.ini`→403 `OUTSIDE_PROJECT`、`big-over.txt`→413 `FILE_TOO_LARGE`、`exact-1m.txt`→200、`binary-nul.bin`/`bad-utf8.bin`→415 `BINARY_FILE`、`build`/`sub`→400 `IS_DIRECTORY`、`..`/编码穿越/绝对/UNC/NUL/缺 path→400 `INVALID_PATH`；6 种非法 ignored 参数全部 400 `INVALID_IGNORED`（`/files` 与 `/file`）；未知 session 404，POST `/files` 405；`previewSanity`: image.png 415、README.md 200、preview-test.md 200。UI：默认 checkbox=false、20 项且无 ignored-secret/build；开启后请求 `/files?ignored=1`、31 项、11 个 `[data-ignored="true"]` 带 `ignored` 徽标；toggle on 点击 ignored-secret.env → 请求带 `&ignored=1` 显示内容；toggle off 后经 Open by path 打开 `ignored-secret.env` → `/file?path=ignored-secret.env` 403，DOM 显示 `Ignored file` + 文案 + `Show ignored and reload`，无 `SECRET_CONTENT` 泄露；点击该按钮 → 自动开启 switch 并仅 1 次 `&ignored=1` 请求后显示内容；刷新后 right panel 恢复 Files + checkbox=true + 31 项。截图 `02-f4-02-files-show-ignored-badges-1280x800.png`、`03-f4-02-ignored-file-403-block-1280x800.png`。 |
| ③ F4-03 P3 实时 resize clamp | **PASS** | `ui-results.json` `resizeClamp`；截图 `04-resize-clamp-1280x800.png`、`05-resize-clamp-960x640.png`、`06-resize-clamp-640x800.png`。1440 拖到 480 → 1280 480/center 480/无溢出 → 960 面板 360、center 280、aria-valuenow 360、docScrollW=960、无溢出 → 640 `right-panel is-drawer` fixed 420、x=220、center 592、无溢出 → 回 1280 面板 480、center 480、stored 480、无溢出；composer 始终可见（432→248→568→432）。 |
| 回归 | **PASS** | `npm test` 259/258/1 首跑全绿；真实会话右面板默认关闭/打开 400、tabs 正常；`preview-test.md` 渲染正常；无 console/window 错误。 |

---

## 2. 问题清单

**F4-R1【P3｜体验/文档一致】415 占位态没有 `Retry` / `Reload file` 显式重取控件**
- 位置：`src/web/public/app.js` `rpRenderPreviewTab()`：`entry.status === 'placeholder'` 分支直接 `return`，controls（含 `Reload file` 图标）在其后才创建；`rpRenderPreviewTab` 仅对 error（非 403/404/413）渲染 Retry。文档 `docs/architecture/right-panel.md`「Cache / no request loop (F4-01)」称「Only an explicit Reload file (icon) or Retry action passes force: true and re-fetches once」。
- 复现：Files → `binary-nul.bin` → Preview 显示 `Preview not available` 占位；面板内按钮仅 `Copy path`（无 `Reload file`/`Retry`）；复测要点要求的「Retry 才重取」无法在占位态触发（ready 态 `Reload file` 存在且实测有效；413/403/404 同样无 Retry，属终端态设计）。
- 影响：二进制/非法 UTF-8 文件修复后若磁盘内容变为文本，用户只能刷新页面或再点其他文件/切换 Show ignored 才能重新取；且与文档表述不一致。
- 建议：在占位态也渲染 `Reload file`（调用 `rpLoadFile(sessionId, selected, { force: true })`），或修正文档/复测要点明确「仅就绪/可重试错误态提供显式重取」。非阻塞。

**观察（非问题）**
- 终端态 413/403/404 不提供 Retry（代码 `retryable` 排除 403/404/413），与 `Ignored file` 提供 `Show ignored and reload` 的路径互补，合理。
- 被忽略路径默认 `/files` 不遍历 `build/`、`secret/`、`docs/` 等被忽略目录，`ignored=1` 时列出其内全部文件并逐个标 `ignored`；`sub/.gitignore` 本身不被忽略正常列出。
- 夹具中 `secret/` 被目录忽略后 `!secret/keep.txt` 不能反选，实测与 `git check-ignore` 一致（`secret/keep.txt` 仍 ignored）。
- 文档声明限制（无 `[abc]` 字符类、无 `\` 转义、无 tracked-file 例外、不读 symlink `.gitignore`）未本次实测，标 unknown（与文档自述一致）。

---

## 3. 结论与建议

**切片 4（右侧工具面板，原 PARTIAL）复测：PASS —— 升为 PASS。** F4-01（P1 预览死循环/请求风暴）已修复并验证单次请求、稳定占位、无骨架/无 console 错误、缓存/in-flight 去重；F4-02（P2 `.gitignore`）完整实现并与 git 语义 31/31 对齐、默认隐藏/403 无泄露/ignored=1 仍走全部安全边界；F4-03（P3 实时 resize clamp）已修复（960 即时 360、640 drawer、回 1280 恢复）。遗留 1 个 P3（F4-R1：415 占位无 Retry/Reload 控件，文档与实现不一致）建议排 backlog 或随手补一个 Reload 图标；不阻塞切片 4 PASS。
