# docs/ documentation entry point and single source of truth

This directory is the sole entry point for LOOM documentation. A given conclusion may have only one authoritative location; elsewhere it may only be linked, not copied.

> In historical archives, BATON is the former name of LOOM; the historical body text in `docs/discovery/` and `experiments/**` retains the original BATON wording unchanged. The current product has moved from a "self-built agent kernel" to an "external agent shell", so historical documents only have their status marked and their body text is not changed.

## 1. Current living documents (sole authority, maintained by product)

| File | Content | Owner |
|---|---|---|
| `docs/problem.md` | Problem, target users, scope (C1 · local desktop shell) | product |
| `docs/experience.md` | Experience spec and acceptance criteria (project → multiple sessions → multiple turns, external agent shell) | product |
| `docs/metrics.md` | Metric definitions, instrumentation and kill criteria (session-level / turn-level) | product |
| `docs/prd.md` | Product requirements (current sole authoritative PRD, revised 2026-12-30 · local desktop shell) | product |
| `docs/ui-craft.md` | UI craft spec (round two, priority): dark near-monochrome direction, typography, color tokens, per-screen checklist and acceptance | product |
| `docs/ui-polish.md` | UI polish spec (round one, P0): visual direction / palette / sizing superseded by `ui-craft.md`, with ui-craft winning on conflicts; copy and debug-residue removal requirements remain in effect | product |
| `docs/visibility.md` | Session visibility product spec (issue #8): Running section, session board statuses, transcript preview / export, context usage display; English default | product |
| `docs/bot-group-chat.md` | Bot identity & group chat product spec v0 (issue #9): one persistent bot per project, project rooms, @mention trigger, limits/stop, archive, not-doing, metrics; product only — architecture pending review | product |
Current state of definition: on 2026-12-30 the four living documents were changed to "local desktop shell — one session = one external agent (one of Claude Code / Codex / DSH); the shell only wraps / displays / archives; all verification is left to the agent's own testing and the shell only displays it", mutually consistent in their links and with no conflict with `docs/prd.md`. **Status note 2026-12-31: the runtime now supports Claude Code + Codex (DSH pending integration); see `docs/architecture/boss-trial.md` §14 and `experiments/shell/codex/` for details.** `docs/discovery/product-prd-v0.md` is a snapshot of the inception discussion, read-only archive.

## 2. Engineering documents `docs/architecture/`

### Current (shell v0)

| File | Nature | Owner |
|---|---|---|
| `docs/architecture/shell-v0-status.md` | **LOOM shell v0 status quick reference**: what works / known legacy / not done / old kernel archive conclusions | curator (living page) |
| `docs/architecture/adr-agent-shell.md` | Current architecture ADR (v4): phase-1 thinnest shell, SDK `query()` + self-built Windows spawn layer, permission profiles, old modules retired / kept | builder |
| `docs/architecture/boss-trial.md` | Shell internal trial operation guide (current features, known limitations, interface notes from rounds 1–4 + §14 Codex integration) | builder |

### Historical archive — self-built kernel era (body text unchanged, no longer maintained)

| File | Status | Notes |
|---|---|---|
| `docs/architecture/run-event-model.md` | Archived | Self-built kernel run/task/event contract v0; the event envelope / append-only JSONL / replay / workspace diff foundations were carried over to the shell, while task / verification semantics are retired |
| `docs/architecture/event-model-review.md` | Archived | Independent review of contract v0 (self-built kernel era) |
| `docs/architecture/d4-pre-verification.md` | Archived | Minimal pre-D4 verification (C1 drill, A1–A7 read-only computations, self-built kernel era) |
| `docs/architecture/hero-flow-evidence.md` | Archived | D10–D12 hero-flow evidence pack (self-built kernel era) |
| `docs/architecture/spike-report.md` | Archived | C1 spike wrap-up report (D14, self-built kernel era) |
| `docs/architecture/web-ui.md` | Archived | Old minimal Web UI run guide (D4–D6, self-built kernel era); see `boss-trial.md` for the current interface and entry points |

### Historical archive — shell transition decisions (body text unchanged, conclusions already reflected in current documents)

| File | Status | Notes |
|---|---|---|
| `docs/architecture/agent-shell-assessment.md` | Archived | Assessment of switching from self-built to a "shell"; conclusions were written into `adr-agent-shell.md` |
| `docs/architecture/desktop-stack-options.md` | Archived | Desktop tech stack options assessment; the "Tauri 2 thin shell" conclusion is still cited, and the actual desktop version is in progress (see `shell-v0-status.md`) |
| `docs/architecture/tauri-measure.md` | Archived | Tauri 2 empty-shell measurement build data (D13–D14, data only, not wired into product code; see `shell-v0-status.md` for desktop status) |

## 3. Historical archive `docs/discovery/` (read-only, content unchanged)

| File | Author | Status / nature |
|---|---|---|
| `docs/discovery/product-prd-v0.md` | product | Archived: PRD v0 inception discussion snapshot (current PRD in `docs/prd.md`) |
| `docs/discovery/builder-feasibility.md` | builder | Archived: inception technical feasibility and MVP path options |
| `docs/discovery/qa-red-team.md` | qa | Archived: inception adversarial review |
| `docs/discovery/qa-c1-acceptance.md` | qa | Archived: independent C1 acceptance criteria (for spike acceptance, self-built kernel era) |
| `docs/discovery/qa-d4-d6-check.md` | qa | Archived: D4–D6 mid-term independent review (self-built kernel era) |
| `docs/discovery/qa-d10-d12-acceptance.md` | qa | Archived: D10–D12 hero-flow formal independent acceptance (self-built kernel era) |
| `docs/discovery/qa-spike-final.md` | qa | Archived: spike final verification (D13–D14, commit 45fb9f6, self-built kernel era) |
| `docs/discovery/qa-owner-trial-ui.md` | qa | Archived: pre-owner-trial UI check (section A layout geometry + eight-state baseline, self-built kernel era) |
| `docs/discovery/qa-final-acceptance.md` | qa | Archived: final acceptance of the three-line merge into `main` (`b1cffe6`, 2026-12-31); body kept in its original Chinese. R5-01/R5-02 were fixed in `63068f2` and the portable build was rebuilt at `d711f2e` |
| `docs/discovery/qa-final-evidence/` | qa | Archived: qa final acceptance evidence (screenshots `add-project-folder-picker.png`, `codex-session-resumed.png`, patches `codex-turn1.patch`, `desktop-claude.patch`, log `desktop.log`) |
| `docs/discovery/qa-ui-baseline/` | qa | Archived: qa acceptance evidence directory (`audit.js`, `driver.mjs`, `results.json`, `screens/`) |
| `docs/discovery/scout-competitive-scan.md` | scout | Archived: competitor and market scan (inception period) |
| `docs/discovery/scout-c1-demand.md` | scout | Archived: C1 demand validation (20 real workflows, inception period) |
| `docs/discovery/scout-dogfooding.md` | scout | Archived: C1 internal dogfooding experience notes (self-built kernel prototype `444c740`) |
| `docs/discovery/owner-trial-kit.md` | product | Archived: owner trial kit; superseded by the 2026-12-30 final decision, kept as a process record only |
| `docs/discovery/workspace-shell-proposal.md` | product | Archived: information architecture revision proposal; the project → session workbench part was kept, the rest is void, kept as a process record |
| `docs/discovery/experience-detail-benchmark.md` | product | Archived: Orca / T3 experience detail comparison table; conclusions already landed in `experience.md` / `prd.md` |
| `docs/discovery/orca-chat-ui-spec-for-baton.md` | research | Archived: Orca chat/session UI spec (BATON follow-along version), research reference |
| `docs/discovery/research-orca-t3.md` | research | Archived: Orca and T3 Code implementation research, research reference |

## Conflict handling

- When archives and living documents conflict, **the living documents win**.
- When a conclusion in an archive needs revision, change the corresponding living document; do not go back and edit the archive.
- New conclusions go into the corresponding living document; do not create parallel documents; if a new document is truly needed, register its ownership and owner in this file.

## Ownership

- product: the eight living documents (`problem.md` / `experience.md` / `metrics.md` / `prd.md` / `ui-craft.md` / `ui-polish.md` / `visibility.md` / `bot-group-chat.md`).
- builder: `docs/architecture/adr-agent-shell.md`, `boss-trial.md`.
- curator: this file (document map and ownership rules), `docs/architecture/shell-v0-status.md`, structural notes, deletion and merge proposals.
- qa / scout / research: each report is read-only once archived in `docs/discovery/`; revised conclusions are written into living documents.
