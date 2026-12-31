import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { createWebServer } from '../src/web/server.js';
import { makeTempDir } from './_helpers.js';
import { FIXTURE, FIXTURE_SECRETS, FIXTURE_SENTINELS, writeTranscriptFixture } from './_transcript-fixture.js';

async function startServer(t, { dataDir, adapter }) {
  const registry = {
    listAgents: () => [adapter],
    getAgent: (id) => (id === adapter.id ? adapter : null),
  };
  const app = createWebServer({ dataDir, agents: registry });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await app.shutdown();
  };
  t.after(close);
  return { base, close, app };
}

const fakeAdapter = { id: 'claude-code', displayName: 'Claude Code' };

function snapshotTree(dir) {
  const out = {};
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      const rel = path.relative(dir, full).split(path.sep).join('/');
      if (entry.isDirectory()) {
        out[`${rel}/`] = 'dir';
        walk(full);
      } else {
        out[rel] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
      }
    }
  };
  walk(dir);
  return out;
}

test('transcript API: GET /api/sessions/:id/transcript — jsonl/html/json, redact default ON, headers, read-only', async (t) => {
  const dataDir = makeTempDir(t, 'loom-transcript-web-');
  writeTranscriptFixture(dataDir);
  const before = snapshotTree(dataDir);
  const { base } = await startServer(t, { dataDir, adapter: fakeAdapter });

  // Default: JSONL attachment, best-effort redaction ON.
  const jsonlRes = await fetch(`${base}/api/sessions/${FIXTURE.sessionId}/transcript`);
  assert.equal(jsonlRes.status, 200);
  assert.match(jsonlRes.headers.get('content-type'), /^application\/x-ndjson/);
  assert.equal(jsonlRes.headers.get('content-disposition'), `attachment; filename="loom-${FIXTURE.sessionId}-transcript.jsonl"`);
  assert.equal(jsonlRes.headers.get('x-loom-transcript-spec'), 'loom-transcript/1');
  assert.equal(jsonlRes.headers.get('x-loom-transcript-redaction'), 'best-effort');
  assert.equal(jsonlRes.headers.get('x-loom-transcript-truncated'), '0');
  const jsonlText = await jsonlRes.text();
  const lines = jsonlText.trimEnd().split('\n').map((line) => JSON.parse(line));
  assert.equal(lines[0].kind, 'meta');
  assert.equal(lines[0].spec, 'loom-transcript/1');
  assert.equal(lines[0].redaction, 'best-effort');
  assert.equal(lines[0].includesNativeLogs, false);
  assert.equal(lines[1].kind, 'session');
  assert.equal(lines[1].projectName, 'Demo Project');
  assert.equal(lines[1].agent.displayName, 'Claude Code');
  assert.equal(lines[1].sessionId, FIXTURE.sessionId);
  assert.equal(lines.length, 2 + 2 + 23 + 9);
  assert.ok(!jsonlText.includes(FIXTURE_SECRETS.bearer));
  assert.ok(!jsonlText.includes(FIXTURE_SECRETS.anthropicToken));
  assert.ok(jsonlText.includes('[REDACTED]'));
  assert.ok(!jsonlText.includes(FIXTURE_SENTINELS.artifact));
  assert.ok(!jsonlText.includes(FIXTURE_SENTINELS.patch));

  // redact=0 keeps the raw samples and records meta.redaction=none.
  const rawRes = await fetch(`${base}/api/sessions/${FIXTURE.sessionId}/transcript?format=jsonl&redact=0`);
  assert.equal(rawRes.status, 200);
  assert.equal(rawRes.headers.get('x-loom-transcript-redaction'), 'none');
  const rawText = await rawRes.text();
  assert.ok(rawText.includes(FIXTURE_SECRETS.bearer));
  assert.ok(rawText.includes(FIXTURE_SECRETS.anthropicToken));
  const rawLines = rawText.trimEnd().split('\n').map((line) => JSON.parse(line));
  assert.equal(rawLines[0].redaction, 'none');
  assert.equal(rawLines[0].redactions, 0);

  // HTML preview: inline, self-contained, CSP header, escaped, no scripts.
  const htmlRes = await fetch(`${base}/api/sessions/${FIXTURE.sessionId}/transcript?format=html&redact=1`);
  assert.equal(htmlRes.status, 200);
  assert.match(htmlRes.headers.get('content-type'), /^text\/html; charset=utf-8$/);
  assert.equal(htmlRes.headers.get('content-disposition'), `inline; filename="loom-${FIXTURE.sessionId}-transcript.html"`);
  assert.match(htmlRes.headers.get('content-security-policy') ?? '', /default-src 'none'/);
  assert.equal(htmlRes.headers.get('x-content-type-options'), 'nosniff');
  const htmlText = await htmlRes.text();
  assert.ok(htmlText.startsWith('<!doctype html>'));
  assert.ok(!/<script\b/i.test(htmlText));
  assert.ok(!/<[^>]+\son[a-z]+\s*=/i.test(htmlText));
  assert.ok(htmlText.includes('&lt;script&gt;alert(&quot;goal-xss&quot;)&lt;/script&gt;'));
  assert.ok(htmlText.includes('Redaction: best-effort'));
  assert.ok(htmlText.includes('Nothing was uploaded.'));
  assert.ok(htmlText.includes('This is not the model&#39;s full context'));
  assert.ok(htmlText.includes('Native logs aren&#39;t available for this agent yet.'));
  assert.ok(htmlText.includes('Native logs: not included'));
  assert.ok(!htmlText.includes(FIXTURE_SECRETS.bearer));
  assert.ok(!htmlText.includes(FIXTURE_SECRETS.apiKeyValue));

  const htmlRawRes = await fetch(`${base}/api/sessions/${FIXTURE.sessionId}/transcript?format=html&redact=0`);
  const htmlRaw = await htmlRawRes.text();
  assert.ok(htmlRaw.includes('No redaction'));
  assert.ok(htmlRaw.includes(FIXTURE_SECRETS.bearer));

  // JSON (nested) format.
  const jsonRes = await fetch(`${base}/api/sessions/${FIXTURE.sessionId}/transcript?format=json&redact=1`);
  assert.equal(jsonRes.status, 200);
  assert.match(jsonRes.headers.get('content-type'), /^application\/json; charset=utf-8$/);
  assert.equal(jsonRes.headers.get('content-disposition'), `inline; filename="loom-${FIXTURE.sessionId}-transcript.json"`);
  const json = await jsonRes.json();
  assert.equal(json.meta.spec, 'loom-transcript/1');
  assert.equal(json.session.sessionId, FIXTURE.sessionId);
  assert.equal(json.turns.length, 2);
  assert.equal(json.turns[0].events.length, 23);
  assert.equal(json.turns[1].status, 'failed');

  // Session with no runs: metadata-only export works in every format.
  const emptyRes = await fetch(`${base}/api/sessions/${FIXTURE.emptySessionId}/transcript?format=html&redact=1`);
  assert.equal(emptyRes.status, 200);
  const emptyHtml = await emptyRes.text();
  assert.ok(emptyHtml.includes('No turns recorded in this session yet'));
  assert.ok(emptyHtml.includes('Empty session'));
  const emptyJsonlRes = await fetch(`${base}/api/sessions/${FIXTURE.emptySessionId}/transcript?format=jsonl&redact=1`);
  assert.equal(emptyJsonlRes.status, 200);
  const emptyLines = (await emptyJsonlRes.text()).trimEnd().split('\n').map((l) => JSON.parse(l));
  assert.equal(emptyLines.length, 2);
  assert.equal(emptyLines[1].turnCount, 0);

  // Session detail exposes the agent-reported model (dialog summary matches transcript header).
  const detailRes = await fetch(`${base}/api/sessions/${FIXTURE.sessionId}`);
  assert.equal(detailRes.status, 200);
  const detail = await detailRes.json();
  assert.equal(detail.model, 'sonnet', 'explicit session model is preserved');
  assert.equal(detail.reportedModel, 'claude-sonnet-4-5', 'agent.session model is reported for the dialog');

  // Nothing in the data directory was modified or created (read-only).
  const after = snapshotTree(dataDir);
  assert.deepEqual(after, before);
});

test('transcript API: size limit via maxBytes, 400 validation, 404, 405, isolation', async (t) => {
  const dataDir = makeTempDir(t, 'loom-transcript-web-errors-');
  writeTranscriptFixture(dataDir);
  const { base } = await startServer(t, { dataDir, adapter: fakeAdapter });
  const url = `${base}/api/sessions/${FIXTURE.sessionId}/transcript`;

  // Truncation through the API (opt-in small maxBytes).
  const limited = await fetch(`${url}?format=jsonl&redact=1&maxBytes=2048`);
  assert.equal(limited.status, 200);
  assert.equal(limited.headers.get('x-loom-transcript-truncated'), '1');
  const limitedLines = (await limited.text()).trimEnd().split('\n').map((l) => JSON.parse(l));
  assert.equal(limitedLines[0].truncated, true);
  assert.equal(limitedLines[0].truncation.limitBytes, 2048);
  assert.ok(limitedLines[0].truncation.omittedRecords > 0);
  assert.ok(limitedLines.length < 36);

  const limitedHtml = await fetch(`${url}?format=html&maxBytes=2048`);
  assert.equal(limitedHtml.status, 200);
  assert.equal(limitedHtml.headers.get('x-loom-transcript-truncated'), '1');
  assert.ok((await limitedHtml.text()).includes('Export truncated: reached the'));

  // 404 missing session (JSON error body, existing format).
  const missing = await fetch(`${base}/api/sessions/ses_20260101000000_deadbeef/transcript`);
  assert.equal(missing.status, 404);
  assert.match(missing.headers.get('content-type'), /application\/json/);
  const missingBody = await missing.json();
  assert.equal(missingBody.code, 'SESSION_NOT_FOUND');
  assert.match(missingBody.error, /session not found/);

  // Invalid parameters → 400 with explicit codes.
  const cases = [
    ['?format=xml', 'INVALID_FORMAT'],
    ['?redact=yes', 'INVALID_REDACT'],
    ['?redact=2', 'INVALID_REDACT'],
    ['?native=1', 'NATIVE_LOGS_UNAVAILABLE'],
    ['?native=yes', 'INVALID_NATIVE'],
    ['?maxBytes=abc', 'INVALID_MAX_BYTES'],
    ['?maxBytes=100', 'INVALID_MAX_BYTES'],
    ['?maxBytes=999999999999', 'INVALID_MAX_BYTES'],
  ];
  for (const [query, code] of cases) {
    const res = await fetch(`${url}${query}`);
    assert.equal(res.status, 400, `${query} should be 400`);
    const body = await res.json();
    assert.equal(body.code, code, `${query} should carry code ${code}`);
    assert.ok(typeof body.error === 'string' && body.error.length > 0);
  }
  // native=0 is accepted (v0 compatible parameter).
  const native0 = await fetch(`${url}?native=0&redact=0&format=jsonl`);
  assert.equal(native0.status, 200);

  // Invalid session id → 400; unsupported method → 405.
  const badId = await fetch(`${base}/api/sessions/not-a-session/transcript`);
  assert.equal(badId.status, 400);
  const post = await fetch(url, { method: 'POST' });
  assert.equal(post.status, 405);

  // Unknown session in another project id is still 404 and never leaks data.
  const other = await fetch(`${base}/api/sessions/ses_20260101000000_deadbeef/transcript?format=json`);
  assert.equal(other.status, 404);
});
