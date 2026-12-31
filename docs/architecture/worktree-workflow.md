# LOOM 分支与 worktree 工作流（硬性规矩）

> 简短版自动加载规则见仓库根 `AGENTS.md`（`CLAUDE.md` 以 `@AGENTS.md` 自动载入）；本文是完整说明与示例。

来源：老板 2026-12-31 指示——不是直接 merge 到 main，而是先 merge 到 feature 分支；worker 一律独立 worktree。本文是 LOOM 仓库分支流程的唯一权威，违例视为流程缺陷（有 `.githooks/pre-commit` 护栏）。

## 1. 分支模型（三级）

```
main  ←(仅 --no-ff merge，由协调者串行执行)  feat/<批次>  ←(rebase/merge + 全量测试)  <worker 分支>
```

- **main**：唯一集成分支。**只收 feature 分支的 merge commit**（`--no-ff`）；`git log --first-parent main` 只应看到 release/feature 的 merge 提交与初始历史。worker 分支不得直连 main；在 main 上直接 `git commit` 被 pre-commit 钩子拒绝（见 §4）。
- **feature 分支**（如 `feat/round5-portable-rebuild`）：每个里程碑/批次从最新 main 切一条。可包含多个 worker 的合并；在 feature 分支上完成全量测试 + 验收后，由协调者一次性合入 main。
- **worker 分支**（如 `yobdcdoll/<task>`）：每个 worker 一个独立 worktree + 自己的分支，从 main 或当前 feature 分支切出；做完后先合入所在 feature 分支，**不合 main**。

## 2. 目录约定

- **主工作树** `D:\workspace\loom`：**停在 `main`、保持干净**；只用于最终 merge / 全量测试 / 冒烟 / 交付物落盘（gitignored 产物）。**不在主工作树开长任务、不切别的分支、不留未提交改动**。
- **worker worktree**：一律 `new-child` 独立 worktree，放在 `D:\workspace\orca-workspace\loom\<name>`（`orca orchestration worker-start --worktree new-child --repo path:D:/workspace/loom --base-branch <main 或 feature> --name <name> ...`）。多个 worker 可并行，互不抢文件。
- 构建产物（`desktop/dist-portable/` 等）在 `.gitignore` 内，不入库；交付目录仍可放在主工作树约定路径。

## 3. 标准流程（一个批次）

1. **切 feature 分支**（从最新 main，不占用主工作树）：
   ```bash
   cd D:/workspace/loom && git checkout main && git pull --ff-only 2>/dev/null || true
   git branch feat/<batch> main
   ```
2. **派 worker**：`worker-start --worktree new-child --repo path:D:/workspace/loom --base-branch main --name <name> ...`（或基于已有 feature 分支）。spec 里写明：完成后在 worker worktree 内 `git checkout feat/<batch> && git merge --no-ff <worker-branch>`（或 rebase），在 feature 分支跑全量 `node --test "test/*.test.js"` 全绿，回报 feature 分支 HEAD；**不得 checkout/merge main**。
3. **合入 feature 分支**（worker 完成时或协调者串行执行）：`git checkout feat/<batch> && git merge --no-ff <worker-branch>` → 全量测试 → 验收（截图/实测/证据）。
4. **feature → main**（**仅协调者/builder 串行执行**，一次一条 feature）：主工作树 `git checkout main`（应已在 main 且干净）→ `git merge --no-ff feat/<batch> -m "merge: ..."` → `node --test "test/*.test.js"` 全绿 + 关键冒烟 → 通过后继续下一条；失败则回 feature 修复，不合 main。
5. **清理**：合 main 后删除 worker worktree 与 worker 分支、feature 分支（`git worktree remove`、`git branch -d`）；仓库只剩干净的主工作树停在 main。临时构建/测量产物按 .gitignore 清理或保留在交付目录。

## 4. 技术护栏：.githooks/pre-commit

- 仓库内 `.githooks/pre-commit`：若当前分支为 `main` 且不是 merge 进行中（无 `MERGE_HEAD`），拒绝直接提交并提示走 feature 分支 + `--no-ff` 合 main；merge commit 放行。
- 启用（仓库本地配置，所有 worktree 共享）：
  ```bash
  git -C D:/workspace/loom config core.hooksPath .githooks
  ```
  新克隆/新机器需执行一次。紧急绕过只能 `git commit --no-verify`（避免日常使用；验收会查 first-parent）。
- 验收口径：`git log --first-parent --oneline main` 只含 feature/release merge 提交；`git status` 干净且停在 main；`git worktree list` 只剩主工作树。

## 5. 常见问题

- **worker 完成后 main 已前进**：先把 worker 分支 rebase 到最新 `feat/<batch>`（或最新 main 后重新切 feature），再合 feature；冲突在 feature/worker 分支解决，不碰 main。
- **多个 worker 并行**：各自独立 worktree；合 feature 串行（一次一个分支，合完跑全量测试再合下一个）。
- **紧急 hotfix**：仍走 `feat/hotfix-<desc>` 小 feature 分支 → 全量测试 → `--no-ff` 合 main；不走 main 直提。
