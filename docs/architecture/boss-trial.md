# BATON 老板试用说明（Windows 一键启动）

状态：内部试用版（spike 分支 `yobdcdoll/baton-spike-d1d3`，基于 main `c2151c5`/`950f884`，原 `master` 已改名 `main`；未 push/合并）。本说明只覆盖「在 Windows 上双击试用」需要知道的事情；不夸大能力，已知限制见第 8 节。

## 1. 准备（需要什么）

- **只需要 Node.js 24 或更高版本**（`node --version` 能看到版本号即可）。不需要 `npm install`（零依赖），不需要 Docker，不需要改系统环境变量。
- 运行夹具里的 Python 任务需要本机有 `python`（Python 3，标准库即可）；`node-cart` 只需要 Node。
- 模型服务配置：在仓库根目录放一个 `.env`（已加入 `.gitignore`，不会入库），或放在 `%USERPROFILE%\.baton\.env`：
  ```ini
  ANTHROPIC_BASE_URL=http://127.0.0.1:3425
  ANTHROPIC_AUTH_TOKEN=你的真实令牌
  ANTHROPIC_MODEL=你的模型名
  # 也可以写 ANTHROPIC_DEFAULT_SONNET_MODEL=你的模型名
  # 如果使用 x-api-key 鉴权，写 ANTHROPIC_API_KEY=...
  ```
  模板见仓库根目录 `.env.example`（只含占位符，不含真值）。
  - 优先级：仓库根 `.env` > `%USERPROFILE%\.baton\.env` > 当前进程环境变量；没有 `.env` 时直接使用进程环境变量。
  - 启动脚本只显示「读了哪些键」，**不打印任何密钥或令牌**。
  - 本机试用版已按当前进程环境生成好本地 `.env`（gitignored）。

## 2. 双击启动

1. 打开仓库目录，双击 `start-baton.cmd`（PowerShell 也可以用 `powershell -ExecutionPolicy Bypass -File .\start-baton.ps1`）。
2. 脚本会：
   - 读取 `.env`；
   - 把 3 个样例复制到试用目录（默认 `%USERPROFILE%\baton-trial\`，不会改写仓库里的 `fixtures/`，也不会覆盖你已改过的副本）；
   - 启动 `node bin/baton.js serve --provider anthropic --port 3717 --data-dir %USERPROFILE%\baton-trial\data`；
   - 等页面就绪后自动打开浏览器 `http://127.0.0.1:3717`（如果 3717 已被别的 BATON 占用，会直接打开已有页面；被其他程序占用会自动换下一个空闲端口并把地址打印在窗口里）。
3. 命令行等价写法：
   ```bat
   start-baton.cmd
   start-baton.cmd --no-open
   start-baton.cmd --port 3800
   start-baton.cmd --prepare-only
   ```
4. 如果没找到 Node.js，窗口会提示安装地址；凭据/模型没配好时，服务会在启动窗口打印明确原因（不会显示密钥）。

## 3. 打开页面后的操作

在页面上填 3 项，点「开始」：

- **要完成什么？**（一句话目标）
- **本地目录**（只在这个目录里改东西）
- **验证命令**（跑什么来确认做好了，例如测试命令）

预算默认即可（最多 20 步 / 最多 600 秒）。运行中主按钮变成「取消」；结束后结果区会显示「完成，验证通过 / 任务没有完成」、验证结论与输出、改动的文件、摘要，以及「复跑验证 / 导出 patch / 标记完成」。

## 4. 2–3 个试用任务（样例）

下面 3 个任务首次启动时已自动复制到 `%USERPROFILE%\baton-trial\<name>`（也可在仓库里手动 `cp -r fixtures/py-slugify <你的目录>`，不要直接在 `fixtures/` 上改）。每个样例初始都是**测试失败**状态（这是故意的，红转绿才是目标）。

| 样例 | 本地目录 | 目标（复制到页面） | 验证命令 |
|---|---|---|---|
| **py-slugify**（Python） | `%USERPROFILE%\baton-trial\py-slugify` | 实现 slugify.py 里的 slugify(text)，让 tests/ 里的测试全部通过。只改 slugify.py，不要修改测试，不要提交。 | `python -m unittest discover -s tests -v` |
| **node-cart**（Node） | `%USERPROFILE%\baton-trial\node-cart` | 实现 cart.js 里的 orderTotal(items, options)，让 node --test 全部通过。只改 cart.js，不要修改 test/ 或 package.json，不要提交。 | `node --test` |
| **py-duration**（Python，较难） | `%USERPROFILE%\baton-trial\py-duration` | 实现 duration.py 里的 parse_duration(text)，让 tests/ 里的测试全部通过。只改 duration.py，不要修改测试，不要提交。 | `python -m unittest discover -s tests -v` |

也可以把「本地目录」换成你自己任意一个本地小仓库/空目录，验证命令换成对应的测试或检查命令（如 `node --test`、`python -m pytest`、`npm test`）。目录里没有 git 仓库也能用（此时导出的是文件哈希清单而不是可 `git apply` 的补丁）。

每个样例的手动验证（在对应目录里运行）：

```bat
cd /d %USERPROFILE%\baton-trial\py-slugify && python -m unittest discover -s tests -v
cd /d %USERPROFILE%\baton-trial\node-cart && node --test
cd /d %USERPROFILE%\baton-trial\py-duration && python -m unittest discover -s tests -v
```

试用清单也写在 `%USERPROFILE%\baton-trial\TRIAL-TASKS.txt` 里。

## 5. 怎么停

- 在启动窗口按 **Ctrl+C**，或直接关闭该窗口。
- 停止后历史任务仍保存在数据目录 `%USERPROFILE%\baton-trial\data\runs\` 里，下次启动还能在「历史任务」里点开重看。

## 6. 怎么重置

- **只清历史记录**：关闭 BATON 后删除 `%USERPROFILE%\baton-trial\data` 文件夹，再启动即可（历史列表变空）。
- **全部恢复干净样例**：关闭 BATON 后删除整个 `%USERPROFILE%\baton-trial` 文件夹，再双击 `start-baton.cmd`，脚本会重新复制 3 个失败状态的样例并建好 git 基线。
- **只重置某一个样例**：删除 `%USERPROFILE%\baton-trial\<样例名>` 后重新启动脚本，只会重新复制缺失的那个样例，不影响其它目录。

## 7. 常见问题

| 现象 | 处理 |
|---|---|
| 双击后提示找不到 Node.js | 安装 Node.js 24+（https://nodejs.org/），重新打开窗口再双击 `start-baton.cmd` |
| 页面打不开 / 端口被占用 | 启动窗口会打印实际地址（可能不是 3717，而是 3718 等）；被 BATON 自己占用时脚本会直接打开已有页面 |
| 页面提示「模型服务还没有配置好」或启动失败 | 检查仓库根 `.env` 或 `%USERPROFILE%\.baton\.env` 里的 `ANTHROPIC_BASE_URL`、`ANTHROPIC_AUTH_TOKEN`/`ANTHROPIC_API_KEY`、`ANTHROPIC_MODEL`（或 `ANTHROPIC_DEFAULT_SONNET_MODEL`）；本机网关 3425 需在运行状态 |
| 任务失败，提示验证没通过 | 结果区会显示验证命令的退出码与输出；看输出调整目标或验证命令后重新开始（重跑 = 新任务） |
| 想确认样例是否被改坏 | 样例都在 `%USERPROFILE%\baton-trial\` 副本里，原始 `fixtures/` 未动；按第 6 节重置即可 |
| 历史里能看到旧任务但本机没有对应目录 | 历史是磁盘日志回放；重新跑验证需要原目录仍在，否则会提示失败 |

## 8. 已知限制与口径（如实）

- **不是物理隔离 / 没有 OS 沙箱**：BATON 用命令静态检查 + 父目录树快照审计 + git 指纹审计来约束「只在任务目录里改、不自动提交/推送」，能拦住常见越界与 git 写操作，但**不覆盖**任务父目录树之外的系统路径写入、同一命令内瞬时创建后删除、指向父树之外的符号链接、空目录变化，也不覆盖 `.git/objects` 等；共享父目录的并发外部改动会被保守拦下。更严格的隔离需要 OS 级沙箱/容器，尚未实现。
- **只在本机使用**：Web 服务默认绑定 `127.0.0.1`，无登录/鉴权，不要暴露到公网或共享网络。
- **模型调用是非流式的**：单步只支持一个工具调用；运行中时间线按事件实时更新，但模型单步文本一次性返回。
- **单步只能看时间线，不能展开 diff/改一句重跑**：结果区的 diff 以改动文件清单 + 可下载 patch 呈现，时间线不可逐步展开（UI-01，v0 延后项）；「暂停/恢复」「让模型再试一次」「改一句重跑」未实现，重跑 = 新任务。
- **基线检查**：开始任务前编排器会先用同一条验证命令跑一次基线（记录到事件日志 `baseline.completed` 与 `baseline.json`），因此每个任务会多花一次测试命令的时间。
- **失败不重试掩盖**：验证失败最多自动重试 2 轮（共 3 次验证），仍失败就以「任务没有完成」结束，不会谎报成功。
- **费用估算**：默认没有价目表，`meta.json` 里 `estimatedCost.amount = null`（`reason: "no price table"`），只记录原始 tokens；配置 `BATON_PRICE_*` 或 `BATON_PRICE_TABLE` 后才会给出估算金额。
- **历史列表**：每次扫描磁盘日志回放（spike 规模够用，没有索引/分页）。
- **真实 LLM 证据与已知问题**：见 `docs/architecture/hero-flow-evidence.md`、`docs/architecture/spike-report.md` 与 `experiments/boss-trial/evidence/`。

## 9. 本机实测（一键启动）

- 入口：`D:\workspace\orca-workspace\baton\baton-spike-d1d3\start-baton.cmd`
- 实测：读取仓库根 `.env`（键名 `ANTHROPIC_BASE_URL`、`ANTHROPIC_AUTH_TOKEN`、`ANTHROPIC_MODEL`，未打印值）→ 启动 `serve --provider anthropic --port 3717 --data-dir C:\Users\rose\baton-trial\data` → `GET /api/health` 返回 `{"ok":true}`、`GET /` 返回 200（`<title>BATON</title>`）、`GET /app.js` 200、`GET /api/runs` 200 → 真实 LLM 通过 `POST /api/runs` + SSE 跑通 py-slugify（`succeeded`，验证 1 次通过，8 步，13,256 tokens，15.2s，改动仅 `slugify.py:modified`）。
- 详细走查与多视口截图见 `experiments/boss-trial/evidence/`。
