# D4-pre verification experiments

Read-only spike scripts for the C1 drill, A1–A7/E1 computation attempt, and the
three boundary tests, updated for **contract v0** (event `v:1`, orchestrator
verification + ≤2 retries, `workspace.changed`, separate `actions.jsonl`,
exclusive run directory, torn-tail tolerance, clamped duration).
See `docs/architecture/d4-pre-verification.md` for the original pre-contract
report and `docs/architecture/run-event-model.md` for contract v0.

- These scripts do **not** modify `src/` or the original `fixtures/` files.
- `c1-drill.mjs` copies `fixtures/py-slugify` to a temp directory and runs one
  `baton run --provider scripted --verify-cmd "python -m unittest discover -s tests -v"`.
  The kernel now owns verification and retry: the scripted provider writes a
  partial implementation, gives a final answer → verify attempt 1 fails →
  the failure is fed back → provider writes the complete implementation →
  final answer → verify attempt 2 passes. Afterwards the drill records
  post-terminal actions (`verify_rerun` ×2, `export_patch`, `mark_done`) in
  `actions.jsonl`.
- `analyze-a1-e1.mjs` reads ONLY `events.jsonl` + `snapshot.json` +
  `actions.jsonl` (contract v0's post-terminal log) and reports which
  A1–A7 / M1–M3 / E1 fields can now be derived from the logs and which are
  still missing (baseline red, screen recording/UI timestamps, clean replay
  executions, pre-run git log/branch/tag/remote, env versions, pricing).
- Boundary scripts now demonstrate contract v0 behavior:
  - crash tail: torn last line tolerated with `truncatedTail=true`, replay gives
    `incomplete` (mid-run) or keeps the terminal state; mid-file corruption still throws;
  - double write: two processes with the same runId -> exclusive run directory
    lock lets exactly one win, the other gets `RUN_ID_CONFLICT`;
  - clock rollback: replay orders by seq, `durationMs` is clamped to 0 with
    `clockAnomaly=true`.

## Re-run

```bash
# from the repository root
node experiments/d4-pre/run-all.mjs

# or run each step individually
node experiments/d4-pre/c1-drill.mjs
node experiments/d4-pre/analyze-a1-e1.mjs
node experiments/d4-pre/boundary-crash-tail.mjs
node experiments/d4-pre/boundary-double-write.mjs
node experiments/d4-pre/boundary-clock-rollback.mjs
```

### Fixture path

`py-slugify` is resolved from (in order): `--fixture <dir>`,
`BATON_FIXTURE_DIR`, `<repo>/fixtures/py-slugify`,
`D:/workspace/baton/fixtures/py-slugify`. The original fixture is only read
and copied; the copy is created under `os.tmpdir()` and removed afterwards.

## Evidence layout

| Path | Content |
|---|---|
| `evidence/c1-drill/events.jsonl` | Full contract-v0 event log of the scripted C1 run (v=1; implementer/verifier steps + handoffs) |
| `evidence/c1-drill/actions.jsonl` | Post-terminal actions log (verify_rerun ×2, export_patch, mark_done) |
| `evidence/c1-drill/workspace.patch` | Patch artifact whose sha256 is in `workspace.changed.patchSha256` |
| `evidence/c1-drill/snapshot.json` | Final workspace snapshot (file list + SHA-256 + git diff/status) |
| `evidence/c1-drill/baseline-red.txt` | Baseline red run (command/output) — still external to the event log |
| `evidence/c1-drill/git-evidence.json` | Auxiliary before/after git evidence — external |
| `evidence/c1-drill/workspace.diff` | Unified diff text |
| `evidence/c1-drill/script.json` | Scripted provider responses |
| `evidence/a1-e1-analysis.json` | Read-only A1–A7/M1–M3/E1 rows computed from events + snapshot + actions |
| `evidence/boundary-crash-tail/results.json` | Torn-tail replay results (contract v0) |
| `evidence/boundary-double-write/results.json` | Two-process same-runId lock results |
| `evidence/boundary-clock-rollback/results.json` | Clock rollback replay results (clamped + flagged) |
