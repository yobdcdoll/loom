# BATON C1 fixtures

Three small, self-contained, single-directory tasks with a failing test suite.
Each fixture has its own `README.md` (task statement + allowed edit scope + verify command).

| Fixture | Runtime | Verify command | Task |
|---|---|---|---|
| `py-slugify/` | Python 3 (stdlib only) | `python -m unittest discover -s tests -v` | Implement `slugify(text)` |
| `py-duration/` | Python 3 (stdlib only) | `python -m unittest discover -s tests -v` | Implement `parse_duration(text)` |
| `node-cart/` | Node.js >= 20 (no deps) | `node --test` | Implement `orderTotal(items, options)` |

## Baseline state

Every fixture's suite **fails** as shipped (some tests pass, some fail). That is intentional:
the first red-to-green proof starts from this baseline. Do not "fix" them in place —
spike runs work on a copy.

## Suggested way to run a spike

```bash
# 1) copy fixture to a scratch directory (do not run BATON inside this repo)
cp -r fixtures/py-slugify /tmp/baton-spike-1/py-slugify

# 2) initialise a baseline git commit so diff/commit rules can be checked
cd /tmp/baton-spike-1/py-slugify
git init
git add -A
git commit -m "baseline"

# 3) hand the task (README.md) to BATON, then check the record from
#    docs/discovery/qa-c1-acceptance.md
```

Baseline failures are deterministic; if a fixture fails to import/run at all, treat that as an
environment problem and report it, not as a red baseline.
