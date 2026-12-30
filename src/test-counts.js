/**
 * Structured test counts parsed from common test runner output (heuristic).
 *
 * Supported (best effort, from stdout+stderr text):
 *   1. Python unittest      (`python -m unittest ...`):  "Ran N tests in X.XXXs" + OK / FAILED (...)
 *   2. Node built-in runner (`node --test`):             spec reporter "ℹ tests N / ℹ pass N / ..."
 *                                                         or TAP "# tests N / # pass N / ..."
 *   3. pytest               (`pytest`):                  summary line "N passed, M failed, ... in 0.12s"
 *
 * Returns `{ total, passed, failed, errors, skipped }` or `null` when the output
 * cannot be parsed reliably. Limitations:
 *   - Only the summary counts are parsed; individual test names are not matched.
 *   - pytest: xpassed -> passed, xfailed -> skipped, errors (incl. collection
 *     errors) -> errors; deselected/warnings are ignored.
 *   - node --test: "cancelled" -> errors, "skipped" + "todo" -> skipped.
 *   - unittest: expected failures -> skipped, unexpected successes -> failed.
 *   - Output that is truncated before the summary, or custom runners, yields null.
 */

const ANSI_RE = /\u001b\[[0-9;]*m/g;

function toCount(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
}

function parsePythonUnittest(text) {
  const ran = /Ran (\d+) tests? in [\d.]+s/i.exec(text);
  if (!ran) return null;
  const total = Number(ran[1]);
  // Last status line: OK / OK (skipped=1) / FAILED (failures=2, errors=1)
  const statusMatches = [...text.matchAll(/(?:^|\n)(OK|FAILED)(?: \(([^)]*)\))?[ \t]*(?=\n|$)/g)];
  if (statusMatches.length === 0) return null;
  const last = statusMatches[statusMatches.length - 1];
  const status = last[1];
  const detail = last[2] ?? '';
  let failed = 0;
  let errors = 0;
  let skipped = 0;
  for (const m of detail.matchAll(/([a-z][a-z ]*?)=(\d+)/gi)) {
    const label = m[1].trim().toLowerCase();
    const n = toCount(m[2]);
    if (label === 'failures') failed += n;
    else if (label === 'errors') errors += n;
    else if (label === 'skipped') skipped += n;
    else if (label === 'expected failures') skipped += n;
    else if (label === 'unexpected successes') failed += n;
  }
  if (status === 'OK') {
    failed = 0;
    errors = 0;
  }
  const passed = Math.max(0, total - failed - errors - skipped);
  return { total, passed, failed, errors, skipped };
}

function parseNodeTest(text) {
  const fields = {};
  const re = /(?:^|\n)[ \t]*(?:#|ℹ)[ \t]*(tests|pass|fail|cancelled|skipped|todo)[ \t]+(\d+)[ \t]*(?=\n|$)/g;
  for (const m of text.matchAll(re)) {
    // Keep the LAST block if output contains multiple summaries (e.g. nested runs).
    fields[m[1]] = Number(m[2]);
  }
  if (fields.tests === undefined || (fields.pass === undefined && fields.fail === undefined)) return null;
  const total = toCount(fields.tests);
  const passed = toCount(fields.pass);
  const failed = toCount(fields.fail);
  const errors = toCount(fields.cancelled);
  const skipped = toCount(fields.skipped) + toCount(fields.todo);
  return { total, passed, failed, errors, skipped };
}

function parsePytest(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!/\bin \d+(?:\.\d+)?s\b/.test(line) && !/^=+.*=+$/.test(line)) continue;
    const counts = {};
    for (const m of line.matchAll(/(\d+)\s+(passed|failed|errors?|skipped|xfailed|xpassed|deselected|warnings?)\b/gi)) {
      const n = Number(m[1]);
      const key = m[2].toLowerCase();
      counts[key] = (counts[key] ?? 0) + n;
    }
    if (counts.passed === undefined && counts.failed === undefined && counts.error === undefined && counts.errors === undefined) {
      continue;
    }
    const passed = toCount(counts.passed) + toCount(counts.xpassed);
    const failed = toCount(counts.failed);
    const errors = toCount(counts.error) + toCount(counts.errors);
    const skipped = toCount(counts.skipped) + toCount(counts.xfailed);
    const total = passed + failed + errors + skipped;
    return { total, passed, failed, errors, skipped };
  }
  return null;
}

/**
 * @param {string} output combined stdout + stderr text
 * @returns {{total:number,passed:number,failed:number,errors:number,skipped:number}|null}
 */
export function parseTestCounts(output) {
  if (typeof output !== 'string' || output.trim() === '') return null;
  const text = output.replace(ANSI_RE, '');
  if (/Ran \d+ tests? in /i.test(text)) {
    const r = parsePythonUnittest(text);
    if (r) return r;
  }
  const node = parseNodeTest(text);
  if (node) return node;
  const pytest = parsePytest(text);
  if (pytest) return pytest;
  return null;
}
