# Transcript slice-2 P2/P3 fixes — QA F2-01 / F2-03 / F2-05 (issue #8)

Date: 2026-12-31 · Synthetic data only (no Claude/Codex calls; fixture from
`test/_transcript-fixture.js`). Source: `src/transcript.js`,
`src/web/server.js`, `src/web/public/{index.html,app.js}`.

## What changed

- **F2-01 (P2) linear redaction.** Replaced the quadratic redaction paths with
  linear scans that keep the exact matching semantics:
  - `long-token`: single-pass `/[A-Za-z0-9_-]{40,}/g` run match + O(len)
    core check (≥ 40 chars, ≥ 1 letter, ≥ 1 digit; leading/trailing `-` kept
    as in the original `\b` boundaries).
  - `url-credentials`: single `indexOf('://')` scan + backward scheme run +
    forward `user:pass@` parse (the `[a-z][a-z0-9+.-]*` scheme prefix was the
    actual source of the `redactText('X'.repeat(n))` / `QUJD` quadratic
    timings; the old `long-token` lookaheads were quadratic on hyphenated
    runs such as `a-b` repeated).
- **F2-01 (P2) budget first, then redaction.** `buildSessionTranscript` now
  evaluates the byte budget on raw records and stops before redacting records
  that cannot fit; only kept records are redacted, and the redacted line is
  re-checked against the budget. Truncation markers, `meta.truncated`,
  `x-loom-transcript-truncated`, the HTML banner and `meta.redactions`
  (kept-only count) are preserved.
- **F2-03 (P3) dialog model.** `transcriptSessionModel` in `app.js` mirrors
  the transcript header: explicit `session.model` → server `reportedModel`
  (run meta / `agent.session`) → latest turn model → `'default'`. Session
  detail now exposes `reportedModel` via `resolveReportedModel`.
- **F2-05 (P3) D13 copy.** Native logs disabled checkbox/note, exported
  `nativeLogs.note`/footer and the `native=1` API error now use the exact D13
  sentence `Native logs aren't available for this agent yet.`; checkbox stays
  disabled/unchecked.
- **Not changed (backlog, documented in `docs/architecture/transcript-export.md`
  §10):** F2-02 export filename format, F2-04 preview 20 turns / 100 KB
  `Show more` pagination (with slice 4 Transcript tab).

## Reproduce

```bash
node experiments/shell/transcript-fix/benchmark.mjs --write   # rewrites results.json
node experiments/shell/transcript-export/make-samples.mjs     # refreshes old samples/copy
node --test test/transcript.test.js test/transcript-web.test.js test/ui-static.test.js
node --test "test/*.test.js"
```

`benchmark.mjs` compares the pre-fix regexes (`legacyMs`) with `redactText`
(`fixedMs`) and exports the synthetic huge session through
`buildSessionTranscript`/serializers and the real
`GET /api/sessions/:id/transcript` route.

## Redaction benchmarks (node v24.22.3, win32 x64; `results.json` → `redaction`)

| Case | Chars | Pre-fix (legacyMs) | Fixed (fixedMs) | Output |
| --- | ---: | ---: | ---: | --- |
| `X` × 32768 | 32,768 | 448.81 ms (QA: ~420 ms) | 0.74 ms | unchanged, count 0 |
| `X` × 65536 | 65,536 | 1771.24 ms (QA: ~1698 ms) | 0.33 ms | unchanged, count 0 |
| `QUJD` × 8000 | 32,000 | 421.39 ms (QA: ~429 ms) | 0.18 ms | unchanged, count 0 |
| `a-b` × 11000 | 33,000 | 883.66 ms | 0.60 ms | unchanged, count 0 |
| `A`×39 + `1` | 40 | 0.06 ms | 0.03 ms | `[REDACTED]`, count 1 |
| `X`×32767 + `1` | 32,768 | 449.66 ms | 0.19 ms | `[REDACTED]`, count 1 |
| Normal prose with spaces | 18,000 | 0.14 ms | 0.15 ms | unchanged, count 0 |

Legacy/fixed counts match in every case (semantics preserved). Fuzz checks
(20k–50k random strings) against the original regexes produced zero
mismatches for both `long-token` and `url-credentials`.

## Huge pure-letter session (700 command events × 40 KB; `results.json` → `hugeSession`)

Synthetic session `ses_20261231120000_huge1`: 700 command events, each output
40 KB of `Q` (+ one bearer secret line, redacted). `events.jsonl` = 28,902,101
bytes. No real agent calls.

| Measurement | Value |
| --- | ---: |
| Fixture write | 47.21 ms |
| `buildSessionTranscript` (redact ON, default 20 MiB) | 219.62 ms |
| `serializeTranscriptJsonl` | 15.03 ms → 20,950,173 bytes |
| `serializeTranscriptHtml` | 9.41 ms → 20,792,872 bytes |
| API `GET …transcript?format=jsonl&redact=1` | 200, 295.92 ms, 20,950,173 bytes |
| API `GET …transcript?format=html&redact=1` | 200, 277.32 ms, 20,792,872 bytes |
| `meta.truncated` / limit | `true` / 20,971,520 bytes |
| Records kept / total / omitted | 637 / 707 / 70 |
| Kept command events | 631 of 700 |
| `meta.redactions` | 631 (equals kept command events → omitted records never redacted) |
| `X-Loom-Transcript-Truncated` / `X-Loom-Transcript-Redaction` | `1` / `best-effort` |
| HTML truncation banner | present (`Export truncated: reached the 20971520 byte limit…`) |

QA baseline for the same shape (700 × 40 KB pure-letter, 28 MB events):
`curl` export > 180 s, Node CPU ~194 s (blocked event loop). After the fix the
whole build + serialization + HTTP round trip is well under 1 s.

## Regression tests

- `test/transcript.test.js`:
  - `transcript: long-token redaction is linear — long letter-only runs stay
    intact within bounded time`: `X`×32768 (< 200 ms), `X`×65536 (< 400 ms),
    `QUJD`×8000 (< 200 ms), `a-b`×11000 (< 200 ms), `a1-`×11000 (< 200 ms,
    `[REDACTED]-`), 40-char/32k tokens with a digit still `[REDACTED]`, 39-char
    core / digits-only / letters-only unchanged, prose unchanged.
  - `transcript: budget-first large pure-letter session export is bounded and
    truncates at 20 MiB`: 700 × 40 KB pure-letter session; build/JSONL/HTML each
    < 5 s; JSONL ≤ 20 MiB; stop-and-mark truncation fields; `meta.redactions`
    equals kept command events (< total); HTML banner; no raw bearer secret.
  - `transcript: resolveReportedModel mirrors transcript header precedence
    (meta → agent.session)`.
- `test/transcript-web.test.js`: session detail exposes `reportedModel`
  (`claude-sonnet-4-5` for the fixture) alongside explicit `model`.
- `test/ui-static.test.js`: `transcriptSessionModel` precedence/usage, exact
  D13 native logs copy in dialog + API error, checkbox still disabled.

## Full suite

```text
node --test "test/*.test.js"
# tests 219 / pass 218 / fail 0 / skipped 1 (existing POSIX-only resolveClaudeEntry) / duration_ms ~3418
```

Baseline on main (e5a973e): 216 tests / 215 pass / 1 skipped; +3 new tests.

## Files

| Path | What it is |
| --- | --- |
| `benchmark.mjs` | Reproduces legacy vs fixed redaction timings and the huge-session export/API timings. |
| `results.json` | Captured output of `node experiments/shell/transcript-fix/benchmark.mjs --write`. |
| `README.md` | This summary (tables, commands, test numbers). |
