# LOOM 仓库协作规则（所有 agent 自动加载）

开工前先读完整流程：`docs/architecture/worktree-workflow.md`。

1. 非琐碎任务 / worker 一律在独立 new-child worktree + 自己的分支工作（worktree 放 `D:\workspace\orca-workspace\loom\<name>`），不在主工作树开发。
2. 主工作树 `D:\workspace\loom` 保持干净、停在 `main`，只做最终 merge / 全量测试 / 冒烟 / 交付物落盘；不在里面切分支、不留在途改动。
3. 合入顺序：worker 分支 → feature 分支（rebase/merge + 全量 `node --test "test/*.test.js"` 全绿）→ 协调者 `--no-ff` 合入 `main`；worker 分支不得直连 `main`。
4. 禁止在 `main` 上直接 commit（`.githooks/pre-commit` 会拦；启用：`git config core.hooksPath .githooks`）；`main` 只收 feature merge commit（验收看 `git log --first-parent main`）。
5. 合 `main` 由协调者串行执行：一次一条 feature，合完跑全量测试再合下一条。
6. 合 `main` 后清理 worker worktree / 分支与 feature 分支，仓库只剩干净的主工作树停在 `main`。
7. 回报必须列分支拓扑：feature 分支名、合入 commit、测试数字、清理结果、证据路径。
8. 不 push（仓库无 remote）；不提交密钥、`.env`、`node_modules`、构建产物或大段无关改动；不改 `docs/discovery/**` 历史归档。
