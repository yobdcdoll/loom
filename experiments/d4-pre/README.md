# D4-pre verification experiments

Read-only spike scripts for the C1 drill, A1–A7/E1 computation attempt, clean
replay, and the three boundary tests, updated for **contract v0** (event `v:1`,
implementer/verifier roles + `handoff`, orchestrator verification + ≤2 retries,
`workspace.changed`, separate `actions.jsonl`, exclusive run directory,
torn-tail tolerance, clamped duration) and the **A4/A5 hardening** (parent-tree
escape audit, git fingerprint audit).

See `docs/architecture/d4-pre-verification.md` for the original pre-contract
report and `docs/architecture/run-event-model.md` for the current contract.

- These scripts do **not** modify `src/` or `fixtures/` original files.
- `fixtures/` is committed in this repository (`fixtures/py-slugify`,
  `fixtures/py-duration`, `fixtures/node-cart`). Scripts resolve the fixture
  from (in order): `--fixture`, `BATON_FIXTURE_DIR`, **repo `fixtures/`**, then
  legacy external fallbacks. `run-all.mjs` self-checks that repository
  fixtures exist and that the default resolution uses the in-repo copy (each
  run works on a temporary copy under `os.tmpdir()`).
- `c1-drill.mjs` copies `fixtures/py-slugify` to a temp directory and runs one
  `baton run --provider scripted --verify-cmd "python -m unittest discover -s tests -v"`.
  The kernel owns verification and retry: the scripted provider writes a
  partial implementation, gives a final answer → verify attempt 1 fails →
  the failure is fed back → provider writes the complete implementation →
  final answer → verify attempt 2 passes. Implementer and verifier steps are
  separate (`actor` + `handoff` events). Afterwards the drill records
  post-terminal actions (`verify_rerun` ×2, `export_patch`, `mark_done`) in
  `actions.jsonl`.
- `clean-replay.mjs` is the A3 clean-replay evidence: fresh baseline copy →
  `git apply workspace.patch` with `core.autocrlf=false` (resulting file
  sha256 matches `workspace.changed.sha256After`; patch sha256 matches
  `workspace.changed.patchSha256`) → run the verification command twice.
  Output: `evidence/clean-replay/results.json` + `verify-runs.txt`.
- `analyze-a1-e1.mjs` reads `events.jsonl` + `snapshot.json` +
  `actions.jsonl` + `clean-replay/results.json` and reports which A1–A7 /
  M1–M3 / E1 fields can be derived and which are still missing (baseline red,
  screen recording/UI timestamps, pre-run git log/branch/tag/remote, env
  versions, pricing).
- Boundary scripts demonstrate contract v0 behavior:
  - crash tail: torn last line tolerated with `truncatedTail=true`, replay gives
    `incomplete` (mid-run) or keeps the terminal state; mid-file corruption still throws;
  - double write: two processes with the same runId -> exclusive run directory
    lock lets exactly one win, the other gets `RUN_ID_CONFLICT`;
  - clock rollback: replay orders by seq, `durationMs` is clamped to 0 with
    `clockAnomaly=true`.
- A4/A5 adversarial cases live in `test/a4-a5-adversarial.test.js` (outside this
  directory): `..`/absolute path commands, dynamic escape paths, symlink
  escapes, git write deny, obfuscated commit+soft-reset (reflog), branch/index
  staging, repo creation, read-only git commands still allowed.

## Re-run

```bash
# from the repository root (uses in-repo fixtures/)
node experiments/d4-pre/run-all.mjs

# or run each step individually
node experiments/d4-pre/c1-drill.mjs
node experiments/d4-pre/clean-replay.mjs
node experiments/d4-pre/analyze-a1-e1.mjs
node experiments/d4-pre/boundary-crash-tail.mjs
node experiments/d4-pre/boundary-double-write.mjs
node experiments/d4-pre/boundary-clock-rollback.mjs
```

### Fixture path

`py-slugify` is resolved from (in order): `--fixture <dir>`,
`BATON_FIXTURE_DIR`, `<repo>/fixtures/py-slugify` (default), legacy external
fallbacks. The fixture is only read and copied; the copy is created under
`os.tmpdir()` and removed afterwards.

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
| `evidence/clean-replay/results.json` | A3 clean replay: patch sha match, file hash match (`core.autocrlf=false`), 2 verify runs |
| `evidence/clean-replay/verify-runs.txt` | Raw stdout/stderr of the 2 clean-replay verify runs |
| `evidence/a1-e1-analysis.json` | Read-only A1–A7/M1–M3/E1 rows computed from events + snapshot + actions + clean replay |
| `evidence/boundary-crash-tail/results.json` | Torn-tail replay results (contract v0) |
| `evidence/boundary-double-write/results.json` | Two-process same-runId lock results |
| `evidence/boundary-clock-rollback/results.json` | Clock rollback replay results (clamped + flagged) |
