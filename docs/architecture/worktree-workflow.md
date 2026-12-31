# LOOM Branch and Worktree Workflow (Hard Rules)

> For the short auto-loaded rules see repo root `AGENTS.md` (`CLAUDE.md` loads automatically via `@AGENTS.md`); this document is the full explanation and examples.

Source: boss's 2026-12-31 instruction — not merging directly to main, but merging to a feature branch first; workers always use independent worktrees. This document is the sole authority for the LOOM repository branch process; violations are treated as process defects (guarded by `.githooks/pre-commit`).

## 1. Branch Model (Three Levels)

```
main  ←(only --no-ff merge, serially executed by coordinator)  feat/<batch>  ←(rebase/merge + full tests)  <worker branch>
```

- **main**: the only integration branch. **Only accepts merge commits from feature branches** (`--no-ff`); `git log --first-parent main` should only show release/feature merge commits and initial history. Worker branches must not connect directly to main; direct `git commit` on main is rejected by the pre-commit hook (see §4).
- **feature branch** (e.g. `feat/round5-portable-rebuild`): cut one per milestone/batch from latest main. May contain merges of multiple workers; after full tests + acceptance on the feature branch, the coordinator merges it into main in one go.
- **worker branch** (e.g. `yobdcdoll/<task>`): one independent worktree + its own branch per worker, cut from main or the current feature branch; when done, first merge into its feature branch, **not main**.
- **Pull requests (GitHub)**: each feature branch is pushed to `origin` and opened as a PR to `main` with an English title and body linking the issue (`Closes #n` / `Refs #n`); each PR maps to one issue or a related group. After PR checks/tests pass, the PR is merged with a merge commit (no-ff semantics) and the branches are cleaned up.

## 2. Directory Conventions

- **Main worktree** `D:\workspace\loom`: **stays on `main`, kept clean**; only used for final merge / full tests / smoke / deliverables landing (gitignored outputs). **Do not start long tasks in the main worktree, do not switch to other branches, do not leave uncommitted changes**.
- **worker worktree**: always a `new-child` independent worktree, placed at `D:\workspace\orca-workspace\loom\<name>` (`orca orchestration worker-start --worktree new-child --repo path:D:/workspace/loom --base-branch <main or feature> --name <name> ...`). Multiple workers can run in parallel without competing for files.
- Build outputs (`desktop/dist-portable/` etc.) are in `.gitignore`, not committed; delivery directories can still be placed under the main worktree's agreed paths.

## 3. Standard Process (One Batch)

1. **Cut feature branch** (from latest main, without occupying the main worktree):
   ```bash
   cd D:/workspace/loom && git checkout main && git pull --ff-only 2>/dev/null || true
   git branch feat/<batch> main
   ```
2. **Dispatch worker**: `worker-start --worktree new-child --repo path:D:/workspace/loom --base-branch main --name <name> ...` (or based on an existing feature branch). In the spec state clearly: after completion, inside the worker worktree run `git checkout feat/<batch> && git merge --no-ff <worker-branch>` (or rebase), run full `node --test "test/*.test.js"` on the feature branch all green, report feature branch HEAD; **must not checkout/merge main**.
3. **Merge into feature branch** (when the worker finishes or the coordinator executes serially): `git checkout feat/<batch> && git merge --no-ff <worker-branch>` → full tests → acceptance (screenshots/real tests/evidence).
4. **feature → main** (**coordinator/builder only, serial execution**, one feature at a time): push the feature branch to `origin` and open a PR to `main` with an English title/body linking the issue (`Closes #n` / `Refs #n`); each PR maps to one issue or a related group. After PR checks/tests pass, merge the PR with a merge commit (no-ff semantics), then run `node --test "test/*.test.js"` all green + key smoke → if passed continue to next; if failed fix on feature, do not merge main. A local `git checkout main && git merge --no-ff feat/<batch> -m "merge: ..."` is equivalent when a PR is not used.
5. **Cleanup**: after merging main, delete worker worktree and worker branch, feature branch (local and, for PRs, remote) (`git worktree remove`, `git branch -d`); the repository only has the clean main worktree on main. Temporary build/measurement outputs cleaned per .gitignore or kept in the delivery directory.

## 4. Technical Guardrail: .githooks/pre-commit

- In-repo `.githooks/pre-commit`: if current branch is `main` and not in a merge (no `MERGE_HEAD`), rejects direct commit and prompts to use a feature branch + `--no-ff` merge into main; merge commits allowed.
- Enable (repo local config, shared by all worktrees):
  ```bash
  git -C D:/workspace/loom config core.hooksPath .githooks
  ```
  New clones/new machines need to run once. Emergency bypass can only use `git commit --no-verify` (avoid daily use; acceptance checks first-parent).
- Acceptance criteria: `git log --first-parent --oneline main` only contains feature/release merge commits; `git status` clean and on main; `git worktree list` only has the main worktree.

## 5. FAQ

- **main has advanced after worker finishes**: first rebase the worker branch onto latest `feat/<batch>` (or re-cut feature from latest main), then merge feature; resolve conflicts on feature/worker branch, do not touch main.
- **Multiple workers in parallel**: each has independent worktrees; merge feature serially (one branch at a time, run full tests after merging before the next).
- **Urgent hotfix**: still goes through a small feature branch `feat/hotfix-<desc>` → full tests → `--no-ff` merge main; never commit directly to main.
