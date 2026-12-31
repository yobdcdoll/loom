# LOOM repository collaboration rules (auto-loaded by all agents)

Read the full workflow before starting: `docs/architecture/worktree-workflow.md`.

1. Non-trivial tasks / workers always work in a separate new-child worktree + own branch (worktrees go in `D:\workspace\orca-workspace\loom\<name>`), not in the main worktree.
2. The main worktree `D:\workspace\loom` stays clean, on `main`, and only does final merge / full test run / smoke / delivery artifact writing; do not switch branches or leave in-progress changes there.
3. Merge order: worker branch → feature branch (rebase/merge + full `node --test "test/*.test.js"` all green) → coordinator `--no-ff` merge into `main`; worker branches must not go directly to `main`.
4. Direct commits on `main` are forbidden (`.githooks/pre-commit` blocks them; enable with: `git config core.hooksPath .githooks`); `main` only accepts feature merge commits (acceptance checks `git log --first-parent main`).
5. Merging into `main` is done serially by the coordinator: one feature at a time, run the full test suite after each merge before the next.
6. After merging into `main`, clean up worker worktrees / branches and feature branches; the repository is left with only a clean main worktree on `main`.
7. Reports must include branch topology: feature branch name, merge commit, test numbers, cleanup results, evidence paths.
8. GitHub PR workflow: each feature branch is pushed to `origin` and opened as a PR to `main` with an English title and body linking the issue (`Closes #n` / `Refs #n`); each PR maps to one issue or a related group. After PR checks/tests pass, the PR is merged with a merge commit (no-ff semantics) and the branches are cleaned up. Local `--no-ff` merge into `main` may be replaced by merging the GitHub PR.
9. Do not push or open PRs unless the coordinator asks; do not commit secrets, `.env`, `node_modules`, build artifacts, or large unrelated changes; do not modify the `docs/discovery/**` historical archive.
