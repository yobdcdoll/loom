# D4-pre verification experiments

Read-only spike scripts for the C1 drill, A1–A7/E1 computation attempt, and the
three boundary tests. See `docs/architecture/d4-pre-verification.md` for the
report and conclusions.

- These scripts do **not** modify `src/` or the original `fixtures/` files.
- `c1-drill.mjs` copies `fixtures/py-slugify` to a temp directory and runs one
  `baton run` with the existing scripted provider. The kernel has no native
  verifier/orchestrator/retry: the drill's fixed script simulates the C1
  sequence (implement → verify fail → re-implement → verify pass).
- Generated evidence lives in `experiments/d4-pre/evidence/` and is refreshed
  on every run (runId/timestamps change when re-run).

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
| `evidence/c1-drill/events.jsonl` | Full event log of the scripted C1 run |
| `evidence/c1-drill/snapshot.json` | Final workspace snapshot (file list + SHA-256 + git diff/status) |
| `evidence/c1-drill/baseline-red.txt` | Baseline red run (command/output) — external to the event log |
| `evidence/c1-drill/git-evidence.json` | Auxiliary before/after git evidence — external to the event log |
| `evidence/c1-drill/workspace.diff` | Unified diff text |
| `evidence/c1-drill/script.json` | Scripted provider responses |
| `evidence/a1-e1-analysis.json` | Read-only A1–A7/M1–M3/E1 rows computed from events + snapshot only |
| `evidence/boundary-crash-tail/results.json` | Torn-tail replay results |
| `evidence/boundary-double-write/results.json` | Two-process interleaved write results |
| `evidence/boundary-clock-rollback/results.json` | Clock rollback replay results |
