# LOOM problem definition (C1 · local desktop shell)

Status: hypothesis, unvalidated; evidence to be filled after a 2-week internal trial (inception 2026-12-29; **final owner decision 2026-12-30: phase 1 is one session = one external agent (one of Claude Code / Codex / DSH); the shell is only responsible for wrapping, displaying, and archiving; all verification is left to the agent's own testing and the shell only displays it**)
Related: `docs/prd.md` (trade-offs and scope) · `docs/experience.md` (experience) · `docs/metrics.md` (metrics)

## Problem in one sentence

Developers / semi-technical users have several small code tasks each week and already hand the work to a local coding agent (Claude Code / Codex / DSH), but **there is no single place that keeps the project, agent, process, changes, and results together**: each agent has its own interface and records, so switching agents means switching everything; terminal output is tedious to scroll through, you have to read the changes yourself, results scatter once they go stale, and rerunning or comparing side by side means starting over.

## Target users (C1 sole primary user)

- **Who**: developers + semi-technical users (data analysis, operations/tech roles, indie developers, small-team full-stack). They write some code or use AI to write code, have a local working directory, and their tasks are in the 10–100 line range, single-directory, and judgeable by tests or run results.
- **Not who**: pure knowledge workers who don't touch code; teams doing large-scale refactors, multiple repositories, CI pipelines, or a full IDE; people who want unattended auto-commit / deploy.
- **Three profile traits**:
  1. At least 2–3 small code tasks per week;
  2. Already using or wanting to use at least one local coding agent (Claude Code / Codex / DSH), and willing to try a second one or switch between two;
  3. Choose their own tools, no procurement approval needed.

## Scenarios and job

**Scenarios**:

- a) a repository has a failing test / error: have a local agent fix it;
- b) write a 10–50 line script to process a batch of local files (CSV merge, rename, format cleanup);
- c) add a small feature to an existing small tool.

**Job**: "I have a small, well-defined code task; I want to pick a local agent to do it, see in real time what it's doing, see at a glance what changed and its own test output when it finishes, and later review and export a patch — instead of rummaging between several terminals / interfaces, copying things around, or forgetting which agent ran it last time."

**How it's done now (existing alternatives)**:

1. **Use the agent's own CLI / IDE directly** (Claude Code / Codex / DSH): execution is strong, but each agent's interface and records are siloed; switching agents for the same project switches the whole history; reviewing changes means scrolling through the terminal yourself; exporting a patch / not auto-committing relies on self-discipline.
2. **Conversational AI + paste it yourself** (ChatGPT / Claude / Kimi, etc.): get a snippet, paste it into the project yourself, install dependencies, run it, and paste errors back.
3. **Write it yourself**: most controllable, but slow.

**Cost of current approaches (hypothesis, to be quantified)**: switching between agents, hunting for changes, recalling which agent was used last time, and rerunning to compare cost an extra 10–20 minutes per task; history doesn't stick around, and results scatter once stale.

## Why now

- Coding agent capability is already sufficient and will keep improving: the shell does not compete with agents on execution, it only does what the agents don't do or each does differently — a unified cross-agent entry point, session record archiving, diff review, no auto-commit, and patch export.
- Multiple local agents (Claude Code / Codex / DSH) coexist, and users pick one by task, price, and habit, creating the need for a neutral unified entry point and archive.
- A local-first desktop app can directly read/write local project directories and run agents locally, so code never leaves the machine.

## Current state of evidence

- **Confirmed (owner decision, 2026-12-30)**: phase 1 is "one session = one external agent (one of Claude Code / Codex / DSH); the shell only wraps, displays, and archives"; all verification is left to the agent's own testing and the shell only displays it; LOOM does not build its own agent, does not set step / time budgets, and does not control retries.
- **Unvalidated hypotheses**:
  - H1: target users have ≥ 2 small code tasks per week and use / are willing to use at least 2 local coding agents, or frequently review past sessions;
  - H2: users are willing to manage projects, create sessions, and pick an agent to run in a local shell instead of using the agent's native interface directly;
  - H3: "real-time process + per-file diff + agent's own test output + archive" makes reviewing changes and recovering results easier than scrolling terminals / chat logs;
  - H4: session acceptance rate ≥ 70%, shell operation time ≤ 1 minute, and manually filled fields per task = 0 (other than the goal) are achievable.
- **How evidence will be gathered within 2–4 weeks** (5–8 internal trial users, ≥ 3 real sessions each, at least 2 users using ≥ 2 kinds of agents, see metrics.md):
  - Before a session, ask: "How do you do this now, and where do you get stuck"; after a session, compare end-to-end duration, shell operation time, and manual operation count;
  - Record session acceptance rate (broken down by agent), archive review rate, cross-agent usage, and the share of users who say "I'd be better off using the agent's native interface / terminal directly";
  - Week-2 follow-up: are they still willing to use it again, and what kind of task is the second session (to decide whether to narrow to a single agent / single task type).
