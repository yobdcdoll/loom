#!/usr/bin/env node
/**
 * Evidence generator for the slice-2 P2/P3 fixes (QA F2-01 / F2-03 / F2-05).
 *
 * Benchmarks:
 *   1. Legacy (pre-fix) redaction regexes vs the linear implementation in
 *      src/transcript.js on long single-token runs.
 *   2. A synthetic huge session (700 command events × 40 KB pure-letter output,
 *      ~28 MB events.jsonl) exported through buildSessionTranscript + serializer
 *      AND through the real HTTP API (GET /api/sessions/:id/transcript), showing
 *      the 20 MiB stop-and-mark truncation and kept-only redaction count.
 *
 * No Claude/Codex calls are made (synthetic fixture only).
 *
 * Usage: node experiments/shell/transcript-fix/benchmark.mjs [--write]
 *        --write writes results.json next to this script.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { createWebServer } from '../../../src/web/server.js';
import {
  buildSessionTranscript,
  serializeTranscriptHtml,
  serializeTranscriptJsonl,
  redactText,
  DEFAULT_MAX_EXPORT_BYTES,
} from '../../../src/transcript.js';
import { HUGE_FIXTURE, writeHugeTranscriptFixture } from '../../../test/_transcript-fixture.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// Pre-fix rules (kept here only for the before/after benchmark).
const LEGACY_LONG_TOKEN =
  /\b(?=[A-Za-z0-9_-]{40,}\b)(?=[A-Za-z0-9_-]*[0-9])(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{40,}\b/g;
const LEGACY_URL_CREDENTIALS = /([a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:)([^\s/@]+)(@)/gi;

function legacyRedact(input) {
  let text = String(input ?? '');
  let count = 0;
  text = text.replace(LEGACY_URL_CREDENTIALS, (...args) => {
    count += 1;
    return `${args[1]}[REDACTED]${args[3]}`;
  });
  text = text.replace(LEGACY_LONG_TOKEN, () => {
    count += 1;
    return '[REDACTED]';
  });
  return { text, count };
}

function timeIt(fn) {
  const t0 = performance.now();
  const result = fn();
  return { ms: Number((performance.now() - t0).toFixed(2)), result };
}

const adapter = { id: 'claude-code', displayName: 'Claude Code' };

async function main() {
  const write = process.argv.includes('--write');

  const cases = [
    { name: 'X * 32768 (pure letters)', input: 'X'.repeat(32768) },
    { name: 'X * 65536 (pure letters)', input: 'X'.repeat(65536) },
    { name: 'QUJD * 8000 (base64-like)', input: 'QUJD'.repeat(8000) },
    { name: 'a-b * 11000 (hyphenated)', input: 'a-b'.repeat(11000) },
    { name: "A*39 + '1' (long token with digit)", input: `${'A'.repeat(39)}1` },
    { name: "X*32767 + '1' (32k token with digit)", input: `${'X'.repeat(32767)}1` },
    { name: 'Normal prose with spaces', input: 'The quick brown fox jumps over the lazy dog. '.repeat(400) },
  ];

  const redaction = [];
  for (const c of cases) {
    // Warm up on a small input first so the first case is not penalised.
    legacyRedact('warmup');
    redactText('warmup');
    const legacy = timeIt(() => legacyRedact(c.input));
    const fixed = timeIt(() => redactText(c.input));
    redaction.push({
      case: c.name,
      chars: c.input.length,
      legacyMs: legacy.ms,
      fixedMs: fixed.ms,
      legacyCount: legacy.result.count,
      fixedCount: fixed.result.count,
      sameCount: legacy.result.count === fixed.result.count,
      fixedTextSample: fixed.result.text.length <= 80 ? fixed.result.text : `${fixed.result.text.slice(0, 40)}…(${fixed.result.text.length} chars)`,
    });
  }

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-transcript-fix-bench-'));
  const dataDir = path.join(tempRoot, 'data');
  let huge;
  try {
    const eventCount = 700;
    const outputChars = 40 * 1024;
    const tWrite = performance.now();
    writeHugeTranscriptFixture(dataDir, { eventCount, outputChars, withSecret: true });
    const writeMs = performance.now() - tWrite;
    const eventsBytes = fs.statSync(path.join(dataDir, 'runs', HUGE_FIXTURE.runId, 'events.jsonl')).size;

    const tBuild = performance.now();
    const transcript = buildSessionTranscript({
      dataDir,
      sessionId: HUGE_FIXTURE.sessionId,
      projectName: HUGE_FIXTURE.projectName,
      agentDisplayName: 'Claude Code',
      now: () => Date.parse('2026-12-31T12:00:00.000Z'),
    });
    const buildMs = performance.now() - tBuild;

    const tJsonl = performance.now();
    const jsonl = serializeTranscriptJsonl(transcript);
    const jsonlMs = performance.now() - tJsonl;
    const tHtml = performance.now();
    const html = serializeTranscriptHtml(transcript);
    const htmlMs = performance.now() - tHtml;
    const keptCommandEvents = jsonl
      .trimEnd()
      .split('\n')
      .map((l) => JSON.parse(l))
      .filter((r) => r.kind === 'event' && r.category === 'command').length;

    // Real HTTP API export of the same huge session.
    const app = createWebServer({ dataDir, agents: { listAgents: () => [adapter], getAgent: (id) => (id === adapter.id ? adapter : null) } });
    await new Promise((resolve, reject) => {
      app.server.once('error', reject);
      app.server.listen(0, '127.0.0.1', resolve);
    });
    const base = `http://127.0.0.1:${app.server.address().port}`;
    let api;
    try {
      const tApiJsonl = performance.now();
      const resJsonl = await fetch(`${base}/api/sessions/${HUGE_FIXTURE.sessionId}/transcript?format=jsonl&redact=1`);
      const bodyJsonl = await resJsonl.text();
      const apiJsonlMs = performance.now() - tApiJsonl;

      const tApiHtml = performance.now();
      const resHtml = await fetch(`${base}/api/sessions/${HUGE_FIXTURE.sessionId}/transcript?format=html&redact=1`);
      const bodyHtml = await resHtml.text();
      const apiHtmlMs = performance.now() - tApiHtml;

      api = {
        jsonl: {
          status: resJsonl.status,
          ms: Number(apiJsonlMs.toFixed(2)),
          bytes: Buffer.byteLength(bodyJsonl, 'utf8'),
          truncatedHeader: resJsonl.headers.get('x-loom-transcript-truncated'),
          redactionHeader: resJsonl.headers.get('x-loom-transcript-redaction'),
        },
        html: {
          status: resHtml.status,
          ms: Number(apiHtmlMs.toFixed(2)),
          bytes: Buffer.byteLength(bodyHtml, 'utf8'),
          truncatedHeader: resHtml.headers.get('x-loom-transcript-truncated'),
          containsBanner: bodyHtml.includes('Export truncated: reached the 20971520 byte limit'),
        },
      };
    } finally {
      await app.shutdown();
    }

    huge = {
      eventCount,
      outputChars,
      eventsBytes,
      fixtureWriteMs: Number(writeMs.toFixed(2)),
      buildMs: Number(buildMs.toFixed(2)),
      jsonlMs: Number(jsonlMs.toFixed(2)),
      jsonlBytes: Buffer.byteLength(jsonl, 'utf8'),
      htmlMs: Number(htmlMs.toFixed(2)),
      htmlBytes: Buffer.byteLength(html, 'utf8'),
      truncated: transcript.meta.truncated,
      truncation: transcript.meta.truncation,
      totalCommandEvents: eventCount,
      keptCommandEvents,
      redactions: transcript.meta.redactions,
      defaultLimitBytes: DEFAULT_MAX_EXPORT_BYTES,
      api,
    };
  } finally {
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  const results = {
    capturedAt: new Date().toISOString(),
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    note: 'Synthetic data only; no Claude/Codex calls. legacyMs reproduces the pre-fix lookahead/scheme regexes; fixedMs uses redactText from src/transcript.js.',
    redaction,
    hugeSession: huge,
  };

  if (write) {
    fs.writeFileSync(path.join(HERE, 'results.json'), `${JSON.stringify(results, null, 2)}\n`, 'utf8');
  }
  process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
}

main().catch((err) => {
  process.stderr.write(`${err?.stack ?? err}\n`);
  process.exit(1);
});
