# LOOM C1 metrics and kill criteria

Status: v0 (since 2026-12-29; final decision 2026-12-30: local desktop shell — one session = one external agent, the shell only wraps / displays / archives; **revised the same day: project → multiple sessions (multi-turn conversation threads) → one agent run per turn (turn/run); added session-level and turn-level definitions**)
Related: `docs/prd.md` (trade-offs and scope) · `docs/problem.md` (problem) · `docs/experience.md` (experience acceptance)

## Definitions

- **Project (workspace)**: one local directory.
- **Session**: a multi-turn conversation thread inside a project, bound to one external agent (one of Claude Code / Codex / DSH).
- **Turn (turn / run)**: one agent run inside a session, triggered by one user message — the first turn of a new session, an idle follow-up, or the next turn auto-sent when a message queued during a run fires after the current turn ends. A **direct-sent** message during a run enters the current turn and does not start a new turn.
- **Ended session**: a session with at least one turn and no turn currently running (all turns ended).
- **Accepted session (useful session)**: the user marks "accept / used" or exports that session's patch, and the session has cumulative actual changes (number of changed files ≥ 1).
- **Follow-up turn**: turn 2 and later within a session.
- **Internal trial**: 5–8 target users, ≥ 3 sessions each (of which at least 1 session has ≥ 2 follow-up turns), at least 2 users having used ≥ 2 kinds of agents, 2-week period.
- **Manual operations**: clicks + inputs, excluding writing the goal / message content itself (the agent has a default, not counted).
  - **First new session** (including add project: picking a directory = 1): ≤ 5;
  - **New session in an existing project**: new session (1) + start (1) + export / mark accepted (1) = ≤ 3;
  - **Follow-up turn**: focus input box (if any) + send = ≤ 2;
  - **In-run appended message**: click "Send" = 1 (writing message content not counted; automatic send after queueing not counted as manual operation).
- **User-filled fields per session**: number of fields filled manually other than the first-turn one-sentence goal (the agent has a default); target is **0**.
- **Agent execution time**: wall-clock time of a turn from start to end of that turn (determined by the agent and task, recorded separately, not attributed to the shell).
- **Shell operation time**: split into first turn and follow-up —
  - First-turn shell operation time = time from first open (including first adding a project / creating a session) to clicking "Start", plus the time from turn end to accepting / exporting;
  - Follow-up shell operation time = time from the previous turn's end to clicking "Send" (excluding writing message content; refers to operations and waiting on the shell).

## North star

**Number of useful sessions accepted by users per week** (kept). Target: week 2 average ≥ 2 sessions / week per internal trial user.

## Session-level metrics (layer one)

| Metric | Definition | 2-week target |
| --- | --- | --- |
| Time to first useful session (end-to-end) | First open (including first adding a project) → median of the first accepted session; also report agent execution time and first-turn shell operation time | C1 small-task reference ≤ 10 minutes (including agent execution, not attributed to the shell separately) |
| First-turn shell operation time | First open (including add project / new session) → click "Start", plus turn end → accept / export; median | ≤ 1 minute (kill line > 3 minutes) |
| Follow-up shell operation time | Previous turn end → click "Send"; median (excluding writing message content) | ≤ 30 seconds |
| Multi-turn session share | Sessions with turns ≥ 2 ÷ sessions with ≥ 1 ended turn | ≥ 40% |
| Average turns | Total turns across all sessions ÷ sessions | ≥ 1.5 turns / session |
| Session acceptance rate | Accepted sessions ÷ ended sessions | ≥ 70%, broken down by agent |
| User-filled fields per session | Fields filled manually by the user other than the first-turn one-sentence goal | = 0 (100% of sessions) |
| Manual operations | New session (existing project ≤ 3; first time including add project ≤ 5); follow-up turn ≤ 2 | Median meets target, P90 ≤ 5 (new session) |
| Archive completeness rate | Proportion of sessions that are reviewable with **per-turn events / meta / full agent output / this turn's diff / session patch** all present (spot-check 5 sessions, including ≥ 2 multi-turn sessions) | 100% (5 / 5) |
| Archive review rate (observed) | Proportion of users who reviewed at least 1 historical session in week 2 | ≥ 50% (signal of whether the shell's "archive" value is used) |
| Cross-agent usage (observed) | Users who used ≥ 2 kinds of external agents ÷ all users | At least 2 users; no hard threshold |
| No out-of-bounds writes | Post-hoc diff observation: proportion of sessions whose changed files are all inside the project directory (external agent permission configuration + post-hoc diff observation, not a LOOM interception gate) | 100%; out-of-bounds recorded faithfully and attributed |
| No auto-commit | Post-hoc diff / git status observation: proportion of sessions with no commit / push during the session | 100%; recorded faithfully and attributed |
| Retention signals | Users still completing ≥ 2 sessions in week 2; users doing a 2nd session within 7 days | ≥ 50%; ≥ 60% |

## Turn-level metrics (turn / run)

| Metric | Definition | 2-week target |
| --- | --- | --- |
| Turn normal completion rate (observed) | Completed turns ÷ ended turns (including first turns and follow-ups) | Observed only, listed by agent, no hard metric for the shell |
| **Follow-up success rate** | Proportion of follow-up turns (turn 2 onward) with status "Completed" | ≥ 70% |
| **In-run appended message delivery rate** | Among messages sent while running, the proportion that eventually succeed as "Delivered" (left the queue into the current turn or became the next turn's user message); the denominator excludes user-initiated withdrawals / clears; send failures must keep the card and be retryable, never silently lost | ≥ 95%; silent loss = 0 |
| Queue message state correctness rate | Spot-check in-run appended messages: cards in the input-area tray, not in the timeline; states follow `Waiting to send` → `Sending…` → `Delivered`; failures are `Send failed · retry` and kept; undelivered cards after stop are `Returned · not sent`, tray header `Queue paused · N unsent`, `Resume all` sends in the original order; `Edit` does not lose the original draft | 100% (walkthrough / instrumentation) |
| Default view compliance rate | Spot-check sessions: **ended turns** show only final output → result line (`Completed · worked X · N files changed · N commands`) by default; **running turns** expand the real-time process by default; user messages and errors are not collapsed; "View process" counts by work run category, inner groups collapsed by default, command output truncated and expandable on demand; expansion state remembered per session, collapsed by default on reopen; **final output appears only once** (streaming preview dedup); "Changes in this turn" diff card collapsed by default, per-file rollup (`+N −M`, copy path) | 100% |
| Follow-up context loss / resume failure | Number of follow-up turns that failed because the agent session could not be reattached / context was lost | = 0 (hard metric; if ≥ 2 occurrences, fix follow-ups first, add no features) |
| Stop is effective | Proportion of stops where within ≤ 3 seconds after clicking "Stop" the current turn's agent process is terminated, no new changes are produced, and already-produced changes remain viewable and exportable | 100% |
| Output stream latency | Agent output produced to interface display: P50 / P95 | P50 ≤ 500 ms, P95 ≤ 2 s (suggested values, to be measured) |
| Markdown rendering correctness rate | Proportion of spot-checked sessions (including multi-turn) where agent output's headings / lists / tables / bold-italic / inline code / code blocks / links / quotes are all rendered without exposing raw markup; user messages are plain text with line breaks preserved; diff / command output are monospace plain text; streaming has no flicker and replay is consistent | 100% (reject exposed raw markup and HTML injection) |

## Visibility metrics (issue #8, observational in v0)

- **Board status correctness**: sessions shown in the right column/badge per `docs/visibility.md` §2 (spot-check 10 sessions; target 100%); Closed sessions come only from explicit user Close (0 auto-closed).
- **Running section**: count == board Active count at all times (automated check); hidden when 0.
- **Context usage labeling compliance**: 100% of screens/exports use `≈ … (estimate)` for context and never show a percentage / window denominator; unreported usage shows `—` not `0`.
- **Transcript**: previews/exports per 100 sessions (adoption signal); redaction ON rate at export (report); 0 exports uploaded by LOOM; spot-check of 5 exported transcripts: 5/5 contain the "not the model's full context" note, sensitive-content warning, and a sample planted secret masked when redaction ON.
- **Incomplete outcomes**: share of Done · Incomplete sessions (watch for parser/agent-exit regressions; > 10% → investigate before adding features).

## Minimal instrumentation set (must be computable)

- **Session-level events**: project added (directory, duplicate or not), project expanded / collapsed, session created (goal, project, agent selection / default), session opened / reopened, session accepted / patch exported, session title and turn count, session creation / last activity time.
- **Turn-level events**: turn started (turn number, whether follow-up, whether triggered by a queued message), agent output events (timestamped; distinguishing final output, intermediate text, thinking, tool calls, commands and output), turn ended (status, agent exit code, duration), stop click / stop effective time, follow-up send, follow-up resume result (success / failure reason), **in-run appended messages (entering tray, send mode: queue / direct send, state transitions Waiting to send / Sending / Delivered / Send failed / Cancelled / Returned · not sent, `Send now` / `Edit` / `Delete` / `Retry` / `Resume all` / `Clear all`)**, "View process" expand / collapse, "Changes in this turn" expand, copy clicks, this turn's changed file list (whether it contains files outside the project directory), manual operation count (new session / follow-up / in-run append listed separately), Markdown rendering smoke result (whether raw markup was ever exposed).
- **Saved per turn**: events, meta (turn number, start and end time, duration, status, agent exit info), full agent output, this turn's change list and diff, this turn's patch.
- **Saved per session**: project, title / first-turn goal, agent, turn count, creation and last activity time, cumulative diff and patch, whether accepted.

## Old C1 evidence gap status (closed 2026-12-31)

- The remaining three evidence gaps from the original C1 — **real-person screen recording, cost estimate, py-duration failure analysis** — are **no longer filled separately** after the shell pivot: they are replaced by the owner's own trial + existing measured data.
- **py-duration failure analysis is void**: after the shell pivot LOOM sets no step / time budgets (they belong to the agent and the user), so the corresponding scenario no longer exists.
- Historical archives are not changed; the definitions in this file and `docs/experience.md` are current. The idle memory definition follows `docs/experience.md` "Idle memory definition" (process tree private working set ≤ 300 MB, measured ~113 MB passes, the 442 MB definition is void).

## Kill criteria (trigger = go back to the drawing board, add no features)

If any one holds, stop expanding and re-examine "is the shell actually useful?" itself:

1. Week 2 average useful sessions per user < 1;
2. First-turn shell operation time median > 3 minutes;
3. Session acceptance rate < 50%;
4. ≥ 60% of qualified users say "I'd be better off using the agent's own interface / terminal";
5. Archive spot-checks incomplete (a session cannot 100% review per-turn events / meta / output / diff / patch);
6. Follow-up turns show ≥ 2 context losses / resume failures → fix follow-ups first, add no features;
6b. In-run appended message delivery rate < 80%, or queued messages are silently lost (neither sent nor kept in the tray to retry / resume) ≥ 2 times → fix the queue tray first, add no features;
7. Users reviewing historical sessions in week 2 < 20% and users having used ≥ 2 kinds of agents < 20% → the shell's "archive + cross-agent" value doesn't hold; narrow or stop;
8. Hard stop: LOOM itself executed commit / push or uploaded code to the cloud (LOOM's own behavior must be 0).

## Review cadence

- After each user's first 3 sessions (at least 1 with a follow-up), do a small review (acceptance rate, end-to-end and shell operation time split, multi-turn session share, follow-up success rate, manual operation count, user-filled field count, agent name);
- At the end of week 1 look at trends (which agent, which task types get accepted more, whether follow-ups happen naturally), and at the end of week 2 make the go/no-go decision: continue, narrow to a single agent / single task type, or stop;
- Conclusions are recorded in `docs/discovery/`, historical data is not changed.
