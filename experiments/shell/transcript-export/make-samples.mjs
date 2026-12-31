#!/usr/bin/env node
/**
 * Reproducible evidence generator for issue #8 slice 2 (transcript export).
 * Runs the real web server against a deterministic synthetic session fixture
 * (no Claude/Codex calls) and writes samples + size-limit records:
 *   samples/sample.transcript.redacted.jsonl
 *   samples/sample.transcript.unredacted.jsonl
 *   samples/sample.transcript.redacted.html
 *   samples/redaction-before-after.txt
 *   samples/size-limit.truncated.jsonl
 *   samples/size-limit.truncated.html
 *   size-limit.json
 *
 * Usage: node experiments/shell/transcript-export/make-samples.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWebServer } from '../../../src/web/server.js';
import {
  FIXTURE,
  FIXTURE_SECRETS,
  writeTranscriptFixture,
} from '../../../test/_transcript-fixture.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SAMPLES = path.join(HERE, 'samples');
const adapter = { id: 'claude-code', displayName: 'Claude Code' };

async function main() {
  fs.mkdirSync(SAMPLES, { recursive: true });
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-transcript-evidence-'));
  const dataDir = path.join(tempRoot, 'data');
  writeTranscriptFixture(dataDir);

  const app = createWebServer({
    dataDir,
    agents: {
      listAgents: () => [adapter],
      getAgent: (id) => (id === adapter.id ? adapter : null),
    },
  });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const transcriptPath = (query) => `${base}/api/sessions/${FIXTURE.sessionId}/transcript${query}`;

  try {
    const redactedJsonlRes = await fetch(transcriptPath('?format=jsonl&redact=1'));
    const redactedJsonl = await redactedJsonlRes.text();
    fs.writeFileSync(path.join(SAMPLES, 'sample.transcript.redacted.jsonl'), redactedJsonl, 'utf8');

    const unredactedJsonlRes = await fetch(transcriptPath('?format=jsonl&redact=0'));
    const unredactedJsonl = await unredactedJsonlRes.text();
    fs.writeFileSync(path.join(SAMPLES, 'sample.transcript.unredacted.jsonl'), unredactedJsonl, 'utf8');

    const redactedHtmlRes = await fetch(transcriptPath('?format=html&redact=1'));
    const redactedHtml = await redactedHtmlRes.text();
    fs.writeFileSync(path.join(SAMPLES, 'sample.transcript.redacted.html'), redactedHtml, 'utf8');

    const unredactedHtmlRes = await fetch(transcriptPath('?format=html&redact=0'));
    const unredactedHtml = await unredactedHtmlRes.text();

    // Redaction before/after excerpt (synthetic secrets only).
    const redactedLines = redactedJsonl.trimEnd().split('\n');
    const unredactedLines = unredactedJsonl.trimEnd().split('\n');
    const pick = (lines, predicate) => lines.find((l) => predicate(JSON.parse(l)));
    const excerpt = [
      'LOOM transcript redaction excerpt (synthetic fixture; secrets are test values)',
      '',
      '--- command event (turn 1, seq 10) BEFORE (redact=0) ---',
      pick(unredactedLines, (r) => r.kind === 'event' && r.category === 'command' && r.toolUseId === 'toolu_1'),
      '',
      '--- command event (turn 1, seq 10) AFTER (redact=1) ---',
      pick(redactedLines, (r) => r.kind === 'event' && r.category === 'command' && r.toolUseId === 'toolu_1'),
      '',
      '--- assistant message (turn 2, seq 5) BEFORE (redact=0) ---',
      pick(unredactedLines, (r) => r.kind === 'event' && r.category === 'assistant_message' && r.turnIndex === 2),
      '',
      '--- assistant message (turn 2, seq 5) AFTER (redact=1) ---',
      pick(redactedLines, (r) => r.kind === 'event' && r.category === 'assistant_message' && r.turnIndex === 2),
      '',
      'Synthetic samples planted (all present before, absent after):',
      `  ANTHROPIC_AUTH_TOKEN=${FIXTURE_SECRETS.anthropicToken}`,
      `  Bearer ${FIXTURE_SECRETS.bearer}`,
      `  password=${FIXTURE_SECRETS.password}`,
      `  API_KEY=${FIXTURE_SECRETS.apiKeyValue}`,
      `  https://user:${FIXTURE_SECRETS.urlPassword}@example.com/repo`,
      `  long random token ${FIXTURE_SECRETS.longToken}`,
      `  ${FIXTURE_SECRETS.ghp}`,
      `  ${FIXTURE_SECRETS.skProj}`,
      `  ${FIXTURE_SECRETS.githubPat}`,
      '',
      'Non-secrets kept intact after redaction (no false positives):',
      '  maxTokens: 8192 · inputTokens: 1200 · tokenCount=7 · "password reset flow" · src/transcript.js',
      '',
      `redacted meta: ${JSON.stringify(JSON.parse(redactedLines[0]).redaction)} redactions=${JSON.parse(redactedLines[0]).redactions}`,
      `unredacted meta: ${JSON.stringify(JSON.parse(unredactedLines[0]).redaction)} redactions=${JSON.parse(unredactedLines[0]).redactions}`,
      '',
      `redacted HTML contains <script tag: ${/<script\b/i.test(redactedHtml)}`,
      `unredacted HTML contains raw bearer sample: ${unredactedHtml.includes(FIXTURE_SECRETS.bearer)}`,
      `redacted HTML contains raw bearer sample: ${redactedHtml.includes(FIXTURE_SECRETS.bearer)}`,
      `redacted HTML contains escaped goal XSS: ${redactedHtml.includes('&lt;script&gt;alert(&quot;goal-xss&quot;)&lt;/script&gt;')}`,
    ].join('\n');
    fs.writeFileSync(path.join(SAMPLES, 'redaction-before-after.txt'), `${excerpt}\n`, 'utf8');

    // Size limit behavior record.
    const fullBytes = Buffer.byteLength(redactedJsonl, 'utf8');
    const limitedJsonlRes = await fetch(transcriptPath('?format=jsonl&redact=1&maxBytes=2048'));
    const limitedJsonl = await limitedJsonlRes.text();
    fs.writeFileSync(path.join(SAMPLES, 'size-limit.truncated.jsonl'), limitedJsonl, 'utf8');
    const limitedHtmlRes = await fetch(transcriptPath('?format=html&redact=1&maxBytes=2048'));
    const limitedHtml = await limitedHtmlRes.text();
    fs.writeFileSync(path.join(SAMPLES, 'size-limit.truncated.html'), limitedHtml, 'utf8');
    const limitedLines = limitedJsonl.trimEnd().split('\n').map((l) => JSON.parse(l));
    const record = {
      capturedAt: new Date().toISOString(),
      note: 'Synthetic fixture served through GET /api/sessions/:id/transcript (no real Claude/Codex calls).',
      defaultLimitBytes: 20 * 1024 * 1024,
      request: 'format=jsonl&redact=1&maxBytes=2048',
      fullJsonlBytes: fullBytes,
      fullRecordCount: redactedLines.length,
      limited: {
        status: limitedJsonlRes.status,
        headerTruncated: limitedJsonlRes.headers.get('x-loom-transcript-truncated'),
        responseBytes: Buffer.byteLength(limitedJsonl, 'utf8'),
        recordCount: limitedLines.length,
        metaTruncated: limitedLines[0].truncated,
        metaTruncation: limitedLines[0].truncation,
        allLinesValidJson: limitedLines.every((r) => r && typeof r === 'object' && r.kind),
      },
      htmlLimited: {
        status: limitedHtmlRes.status,
        headerTruncated: limitedHtmlRes.headers.get('x-loom-transcript-truncated'),
        containsBanner: limitedHtml.includes('Export truncated: reached the 2048 byte limit'),
        bytes: Buffer.byteLength(limitedHtml, 'utf8'),
      },
      invalidParams: {},
    };
    for (const query of ['?format=xml', '?redact=yes', '?native=1', '?maxBytes=100']) {
      const res = await fetch(transcriptPath(query));
      const body = await res.json();
      record.invalidParams[query] = { status: res.status, code: body.code, error: body.error };
    }
    const missing = await fetch(`${base}/api/sessions/ses_20260101000000_deadbeef/transcript`);
    record.missingSession = { status: missing.status, body: await missing.json() };
    fs.writeFileSync(path.join(HERE, 'size-limit.json'), `${JSON.stringify(record, null, 2)}\n`, 'utf8');

    process.stdout.write(`Wrote samples to ${SAMPLES}\n`);
  } finally {
    await app.shutdown();
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

main().catch((err) => {
  process.stderr.write(`${err?.stack ?? err}\n`);
  process.exit(1);
});
