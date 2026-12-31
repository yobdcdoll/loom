# LOOM

LOOM — Lines · Orchestrate · Observe · Multi-agent (Chinese: Weaving · Orchestrate · Observe · Multi-agent)

LOOM is a local shell around local coding agents: multiple sessions under one project, and each session can continue over multiple turns; the shell only wraps, displays, and archives, while actual execution is handed to Claude Code or Codex (currently the two runtime agents; DSH pending integration).

## Repository structure and documentation entry points

- `docs/README.md` — single-source-of-truth rules for docs, ownership, and conflict handling (read this first; includes current / archived status for each document)

**Current living documents** (maintained by product; authoritative)
- `docs/problem.md`, `docs/experience.md`, `docs/metrics.md`, `docs/prd.md` — problem, experience, metrics, PRD
- `docs/ui-craft.md`, `docs/ui-polish.md` — UI specs (`ui-craft.md` takes priority for the second round; for `ui-polish.md`, only the copy and debug-residue removal requirements remain in effect)
- `docs/visibility.md` — session visibility product spec (issue #8: Running section, session board, transcript preview / export, context usage)
- `docs/bot-group-chat.md` — bot identity & group chat product spec v0 (issue #9; product definitions only, architecture pending review)
**Current engineering documents** (shell v0)
- `docs/architecture/shell-v0-status.md` — shell v0 status: what works / known legacy / not done
- `docs/architecture/adr-agent-shell.md` — current architecture ADR (phase-1 thinnest shell)
- `docs/architecture/boss-trial.md` — internal trial operation guide

**Historical archives** (read-only, no longer maintained)
- Other files in `docs/architecture/` — self-built kernel era (`run-event-model.md`, `event-model-review.md`, `d4-pre-verification.md`, `hero-flow-evidence.md`, `spike-report.md`, `web-ui.md`) and shell transition decisions (`agent-shell-assessment.md`, `desktop-stack-options.md`, `tauri-measure.md`)
- `docs/discovery/` — project inception and spike reports from the BATON era (including PRD v0 snapshot `product-prd-v0.md`; per-document status in `docs/README.md`)
- `fixtures/` — small task sample repositories for C1 acceptance (initial tests are red; do not fix in place)
