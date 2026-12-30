# Hero-flow evidence (D10–D12)

C1 hero-flow real-LLM runs, offline scripted demos, browser-UI walkthrough
screenshots/recording, operation-count and TTFV tables, and the evidence index.
See **`docs/architecture/hero-flow-evidence.md`** for the full report, A1–A7 /
M1–M3 / E1 mapping, residual limitations and rerun caveats.

## Layout

- `evidence/py-slugify/` — real LLM run (succeeded, 1 verify attempt, clean replay ok)
- `evidence/py-duration/` — real LLM run (failed: `budget_exceeded` maxSteps=20; kept as-is, not rerun)
- `evidence/node-cart/` — real LLM run (succeeded, 1 verify attempt, clean replay ok)
- `evidence/scripted-cli/` — offline scripted C1 demo (verify fail → retry → verify pass)
- `evidence/scripted-web/{retry,abnormal-failure,cancel}/` — scripted runs produced by the UI walkthrough
- `evidence/ui-walkthrough/` — `operations.json`, `ttfv.json`, `page-texts.json`, `recording.json`
- `evidence/summary.json` — aggregated machine-readable summary
- `screenshots/` — 13 PNG screenshots + `web-walkthrough.{webm,mp4,gif}` (browser automation, scripted provider)
- `web-scripts/` — scripted provider scripts used by the UI walkthrough
- `lib.mjs`, `run-real-fixture.mjs`, `run-scripted-cli.mjs`, `ui-walkthrough.mjs`, `analyze-hero-flow.mjs`

## Run

```bash
node experiments/hero-flow/run-real-fixture.mjs --fixture py-slugify   # real LLM; overwrites evidence/py-slugify
node experiments/hero-flow/run-scripted-cli.mjs                        # offline scripted CLI demo
node experiments/hero-flow/ui-walkthrough.mjs                          # requires agent-browser + Chrome/ffmpeg
node experiments/hero-flow/analyze-hero-flow.mjs
```

Fixtures are copied from the repo `fixtures/` to temp dirs and never modified in place.
Harness actions (`actor=hero-flow-harness`) are evidence actions, not human operations;
the UI walkthrough is browser automation simulating a human user, not a human recording.
