import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import { makeTempDir } from './_helpers.js';
import {
  FIXTURE,
  FIXTURE_SECRETS,
  FIXTURE_SENTINELS,
  HUGE_FIXTURE,
  writeHugeTranscriptFixture,
  writeTranscriptFixture,
} from './_transcript-fixture.js';
import {
  buildSessionTranscript,
  serializeTranscriptJsonl,
  serializeTranscriptHtml,
  serializeTranscriptJson,
  redactText,
  resolveReportedModel,
  normalizeUsage,
  formatTokenCount,
  formatContextEstimate,
  formatElapsedMs,
  transcriptStatusLabel,
  DEFAULT_MAX_EXPORT_BYTES,
  RECORDED_SESSION_NOTE,
} from '../src/transcript.js';

function buildFixtureTranscript(t, options = {}) {
  const dataDir = makeTempDir(t, 'loom-transcript-data-');
  writeTranscriptFixture(dataDir);
  return buildSessionTranscript({
    dataDir,
    sessionId: options.sessionId ?? FIXTURE.sessionId,
    projectName: FIXTURE.projectName,
    agentDisplayName: 'Claude Code',
    now: () => Date.parse('2026-12-31T12:00:00.000Z'),
    ...options,
  });
}

function allEventCategories(turn) {
  return turn.events.map((e) => e.category);
}

test('transcript: normalized builder — session meta, two turns (succeeded + failed resume), usage and workspace facts', (t) => {
  const transcript = buildFixtureTranscript(t);

  // meta record
  assert.equal(transcript.meta.kind, 'meta');
  assert.equal(transcript.meta.schemaVersion, 1);
  assert.equal(transcript.meta.spec, 'loom-transcript/1');
  assert.equal(transcript.meta.exportedAt, '2026-12-31T12:00:00.000Z');
  assert.equal(transcript.meta.redaction, 'best-effort');
  assert.ok(transcript.meta.redactions > 0, 'redactions are counted');
  assert.equal(transcript.meta.includesNativeLogs, false);
  assert.equal(transcript.meta.truncated, false);
  assert.equal(transcript.meta.note, RECORDED_SESSION_NOTE);
  assert.match(transcript.meta.warning, /may contain secrets or personal data/i);

  // session record
  const s = transcript.session;
  assert.equal(s.kind, 'session');
  assert.equal(s.schemaVersion, 1);
  assert.equal(s.sessionId, FIXTURE.sessionId);
  assert.equal(s.projectId, FIXTURE.projectId);
  assert.equal(s.projectName, FIXTURE.projectName);
  assert.equal(s.sessionTitle, FIXTURE.sessionTitle);
  assert.deepEqual(s.agent, { id: 'claude-code', displayName: 'Claude Code', version: '2.1.0' });
  assert.equal(s.model, 'sonnet');
  assert.equal(s.permission, 'default');
  assert.equal(s.claudeSessionId, FIXTURE.claudeSessionId);
  assert.equal(s.threadId, FIXTURE.claudeSessionId);
  assert.equal(s.turnCount, 2);
  assert.equal(s.status, 'failed');
  assert.equal(s.statusLabel, 'Failed');
  assert.equal(s.createdAt, '2026-12-31T09:00:00.000Z');
  assert.equal(s.elapsedMs, 23000);
  assert.equal(s.usage.cumulativeTokens, 2550);
  assert.equal(s.usage.turnsWithUsage, 2);
  assert.equal(s.usage.turnsWithoutUsage, 0);
  assert.equal(s.usage.lastRequestContextEstimate, 500);
  assert.equal(s.nativeLogs.included, false);
  assert.equal(s.nativeLogs.available, false);
  assert.equal(
    s.nativeLogs.note,
    "Native logs aren't available for this agent yet. Raw Claude Code / Codex session log files are not located or attached.",
  );
  assert.equal(s.note, RECORDED_SESSION_NOTE);

  // turns
  assert.equal(transcript.turns.length, 2);

  const t1 = transcript.turns[0];
  assert.equal(t1.kind, 'turn');
  assert.equal(t1.schemaVersion, 1);
  assert.equal(t1.turnIndex, 1);
  assert.equal(t1.runId, FIXTURE.run1);
  assert.equal(t1.parentRunId, null);
  assert.equal(t1.resumeOf, null);
  assert.match(t1.goal, /<script>alert\("goal-xss"\)<\/script>/);
  assert.equal(t1.status, 'succeeded');
  assert.equal(t1.statusLabel, 'Completed');
  assert.equal(t1.exitCode, 0);
  assert.equal(t1.startedAt, '2026-12-31T09:00:01.000Z');
  assert.equal(t1.endedAt, '2026-12-31T09:00:19.000Z');
  assert.equal(t1.durationMs, 18000);
  assert.equal(t1.usage.totalTokens, 1950);
  assert.equal(t1.usage.inputTokens, 1200);
  assert.equal(t1.usage.outputTokens, 300);
  assert.equal(t1.usage.cacheReadInputTokens, 400);
  assert.equal(t1.usage.cacheCreationInputTokens, 50);
  assert.equal(t1.usage.contextEstimateTokens, 1650);
  assert.equal(t1.error, null);
  assert.match(t1.finalText, /final-xss/);
  assert.equal(t1.filesChanged.length, 2);
  assert.deepEqual(
    t1.filesChanged.map((f) => [f.path, f.change]),
    [
      ['src/slugify.py', 'modified'],
      ['tests/test_slugify.py', 'added'],
    ],
  );
  assert.equal(t1.workspaceChanged.patchSha256, 'e'.repeat(64));
  assert.equal(t1.workspaceChanged.headBefore, 'headbefore1');
  assert.equal(t1.workspaceChanged.headAfter, 'headafter1');
  assert.equal(t1.outsideChanged.length, 1);
  assert.deepEqual(t1.outsideChanged[0].paths, ['../sibling.txt']);
  assert.equal(t1.outsideChanged[0].gitChanged, false);
  assert.equal(t1.actions.length, 1);
  assert.equal(t1.actions[0].type, 'export_patch');
  assert.ok(t1.artifactRefs.some((a) => a.name === 'tool_outputs/toolu_1.txt'));
  assert.equal(t1.userMessages.length, 1);
  assert.equal(t1.userMessages[0].messageId, 'msg_1');
  assert.equal(t1.userMessages[0].status, 'delivered');
  assert.equal(t1.eventsCount, 23);
  assert.equal(t1.events.length, 23);

  // each event carries ts, original type, turnIndex, runId, seq, kind, schemaVersion
  for (const ev of t1.events) {
    assert.equal(ev.kind, 'event');
    assert.equal(ev.schemaVersion, 1);
    assert.equal(ev.turnIndex, 1);
    assert.equal(ev.runId, FIXTURE.run1);
    assert.equal(typeof ev.ts, 'string');
    assert.equal(typeof ev.type, 'string');
    assert.ok(Number.isInteger(ev.seq));
  }
  const seqs = t1.events.map((e) => e.seq);
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b), 'events keep original seq order');
  assert.deepEqual(seqs, Array.from({ length: 23 }, (_, i) => i + 1), 'no event dropped');

  const categories = new Set(allEventCategories(t1));
  for (const expected of [
    'run_queued',
    'run_started',
    'agent_launched',
    'agent_session',
    'thinking',
    'assistant_message',
    'tool_use',
    'user_message',
    'command',
    'file_edit',
    'tool_result',
    'subagent',
    'status',
    'unknown',
    'workspace_changed',
    'outside_changed',
    'run_finished',
  ]) {
    assert.ok(categories.has(expected), `turn 1 should contain category ${expected}`);
  }

  const byType = (predicate) => t1.events.find(predicate);

  // thinking hides planted token
  const thinking = byType((e) => e.category === 'thinking' && e.seq === 5);
  assert.ok(thinking && thinking.text.includes('[REDACTED]'));
  assert.ok(!thinking.text.includes(FIXTURE_SECRETS.anthropicToken));
  assert.equal(thinking.parentToolUseId, null);

  // tool_use
  const toolUse = byType((e) => e.category === 'tool_use' && e.toolUseId === 'toolu_1');
  assert.equal(toolUse.name, 'Bash');
  assert.equal(toolUse.inputSummary, 'npm test');
  assert.equal(toolUse.toolClass, 'command');
  assert.equal(toolUse.command, 'npm test');
  assert.equal(toolUse.subagent, false);

  // command: exit code, redacted bearer, truncated marker + artifact reference
  const command = byType((e) => e.category === 'command' && e.toolUseId === 'toolu_1');
  assert.equal(command.command, 'npm test');
  assert.equal(command.exitCode, 1);
  assert.equal(command.ok, false);
  assert.ok(command.output.includes('[REDACTED]'));
  assert.ok(!command.output.includes(FIXTURE_SECRETS.bearer));
  assert.ok(command.output.includes('output line'));
  assert.equal(command.artifact, 'tool_outputs/toolu_1.txt');
  assert.equal(command.truncated.omittedBytes, 2048);
  assert.equal(command.truncated.marker, '[truncated: 2048 bytes omitted]');

  // file_edit
  const fileEdit = byType((e) => e.category === 'file_edit');
  assert.equal(fileEdit.path, 'src/slugify.py');
  assert.equal(fileEdit.tool, 'Edit');
  assert.equal(fileEdit.change, 'replace slugify body');
  assert.equal(fileEdit.inputSummary, 'replace slugify body');

  // tool_result
  const toolResult = byType((e) => e.category === 'tool_result' && e.toolUseId === 'toolu_2');
  assert.equal(toolResult.name, 'Edit');
  assert.equal(toolResult.ok, true);
  assert.equal(toolResult.output, 'ok');

  // subagent call + internal activity linked by parentToolUseId
  const subagent = byType((e) => e.category === 'subagent');
  assert.equal(subagent.description, 'inspect tests');
  assert.equal(subagent.subagentType, 'Explore');
  assert.equal(subagent.toolUseId, 'toolu_sub');
  assert.equal(subagent.parentToolUseId, null);
  assert.ok(subagent.prompt.includes('[REDACTED]'));
  assert.ok(!subagent.prompt.includes(FIXTURE_SECRETS.apiKeyValue));

  const childEvents = t1.events.filter((e) => e.parentToolUseId === 'toolu_sub');
  assert.equal(childEvents.length, 4, 'thinking + tool_use + tool_result + command inside subagent');
  for (const child of childEvents) {
    assert.equal(child.subagent, true);
    assert.equal(child.turnIndex, 1);
  }
  const childCommand = childEvents.find((e) => e.category === 'command');
  assert.equal(childCommand.command, 'git status');
  assert.equal(childCommand.exitCode, 0);
  assert.equal(childCommand.output, ' M src/slugify.py');
  const childThinking = childEvents.find((e) => e.category === 'thinking');
  assert.equal(childThinking.text, 'Checking test cases');
  const childRead = childEvents.find((e) => e.category === 'tool_use');
  assert.equal(childRead.name, 'Read');
  assert.equal(childRead.parentToolUseId, 'toolu_sub');

  // user.message appended: both queued and delivered entries kept in event stream, redacted
  const userMsgs = t1.events.filter((e) => e.category === 'user_message');
  assert.equal(userMsgs.length, 2);
  assert.equal(userMsgs[0].status, 'queued');
  assert.equal(userMsgs[1].status, 'delivered');
  for (const m of userMsgs) {
    assert.ok(!m.text.includes(FIXTURE_SECRETS.password));
    assert.ok(m.text.includes('[REDACTED]'));
  }

  // status event with usage
  const status = byType((e) => e.category === 'status');
  assert.equal(status.subtype, 'success');
  assert.equal(status.isError, false);
  assert.equal(status.usage.totalTokens, 1950);
  assert.ok(status.finalText.includes('final-xss'));

  // unknown event preserved with raw payload
  const unknown = byType((e) => e.category === 'unknown');
  assert.equal(unknown.type, 'future.event');
  assert.ok(unknown.raw.includes('keep me'));
  assert.ok(unknown.raw.includes('unknown event payload'));

  // workspace changed facts
  const wc = byType((e) => e.category === 'workspace_changed');
  assert.equal(wc.files.length, 2);
  assert.equal(wc.files[0].path, 'src/slugify.py');
  assert.equal(wc.files[0].sha256After, 'c'.repeat(64));
  assert.equal(wc.patchSha256, 'e'.repeat(64));
  assert.equal(wc.headBefore, 'headbefore1');
  assert.equal(wc.headAfter, 'headafter1');

  const outside = byType((e) => e.category === 'outside_changed');
  assert.deepEqual(outside.paths, ['../sibling.txt']);
  assert.equal(outside.gitChanged, false);

  // Turn 2: resume of turn 1, failed status
  const t2 = transcript.turns[1];
  assert.equal(t2.turnIndex, 2);
  assert.equal(t2.runId, FIXTURE.run2);
  assert.equal(t2.parentRunId, FIXTURE.run1);
  assert.deepEqual(t2.resumeOf, { sessionId: FIXTURE.claudeSessionId, parentRunId: FIXTURE.run1 });
  assert.equal(t2.goal, 'Second turn: run the tests again');
  assert.equal(t2.status, 'failed');
  assert.equal(t2.statusLabel, 'Failed');
  assert.equal(t2.exitCode, 1);
  assert.equal(t2.error.message, 'tests still failing');
  assert.equal(t2.error.code, 'AGENT_ERROR');
  assert.equal(t2.usage.totalTokens, 600);
  assert.equal(t2.usage.contextEstimateTokens, 500);
  assert.equal(t2.events.length, 9);

  const t2Message = t2.events.find((e) => e.category === 'assistant_message');
  for (const secret of [
    FIXTURE_SECRETS.urlPassword,
    FIXTURE_SECRETS.longToken,
    FIXTURE_SECRETS.ghp,
    FIXTURE_SECRETS.skProj,
    FIXTURE_SECRETS.githubPat,
  ]) {
    assert.ok(!t2Message.text.includes(secret), `redacted output must not leak ${secret}`);
  }
  assert.ok(t2Message.text.includes('[REDACTED]'));
  // No false positives on normal counters / prose / paths.
  for (const benign of [
    'maxTokens: 8192',
    'inputTokens: 1200',
    'tokenCount=7',
    'password reset flow',
    'NormalTokenizer',
  ]) {
    assert.ok(t2Message.text.includes(benign), `redaction must keep "${benign}"`);
  }
});

test('transcript: redact=0 keeps raw content and records meta.redaction=none; assets are never embedded', (t) => {
  const transcript = buildFixtureTranscript(t, { redact: false });
  assert.equal(transcript.meta.redaction, 'none');
  assert.equal(transcript.meta.redactions, 0);
  const jsonl = serializeTranscriptJsonl(transcript);
  for (const secret of [
    FIXTURE_SECRETS.anthropicToken,
    FIXTURE_SECRETS.bearer,
    `password=${FIXTURE_SECRETS.password}`,
    FIXTURE_SECRETS.apiKeyValue,
    FIXTURE_SECRETS.urlPassword,
    FIXTURE_SECRETS.longToken,
    FIXTURE_SECRETS.ghp,
    FIXTURE_SECRETS.skProj,
    FIXTURE_SECRETS.githubPat,
  ]) {
    assert.ok(jsonl.includes(secret), `unredacted JSONL should contain the planted sample ${secret.slice(0, 12)}…`);
  }
  // Large artifacts / patch text are referenced, never read or embedded.
  assert.ok(!jsonl.includes(FIXTURE_SENTINELS.artifact));
  assert.ok(!jsonl.includes(FIXTURE_SENTINELS.patch));
  assert.ok(jsonl.includes('tool_outputs/toolu_1.txt'));
  assert.ok(jsonl.includes('workspace.patch'));
});

test('transcript: redaction rules — hits, no false positives, and limits', () => {
  const fakeSk = ['sk', 'ant', 'api03', 'AbCdEfGhIjKlMnOpQrStUvWx'].join('-');
  const fakeGhp = ['ghp', 'AbCdEfGhIjKlMnOpQrStUvWxYz'].join('_');
  const fakePat = ['github', 'pat', 'AbCdEfGhIjKlMnOpQrStUvWxYz'].join('_');
  const fakeAws = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
  const fakeJwt = [['eyJ', 'hbGciOiJIUzI1NiJ9'].join(''), 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'].join('.');
  const fakePem = ['-----BEGIN RSA PRIVATE KEY-----', 'MIIEpAIBAAKCAQEA' + 'A'.repeat(40), '-----END RSA PRIVATE KEY-----'].join('\n');

  const hits = [
    ['ANTHROPIC_AUTH_TOKEN=' + fakeSk, '[REDACTED]'],
    ['OPENAI_API_KEY="my-secret-value"', 'OPENAI_API_KEY="[REDACTED]"'],
    ['password=hunter2', 'password=[REDACTED]'],
    ['"password": "hunter2"', '"password": "[REDACTED]"'],
    ['"token": "abc123def456"', '"token": "[REDACTED]"'],
    ['client_secret=shhh123', 'client_secret=[REDACTED]'],
    ['GITHUB_TOKEN=' + fakeGhp, 'GITHUB_TOKEN=[REDACTED]'],
    ['Authorization: Bearer abcdefghijklmnop1234', 'Bearer [REDACTED]'],
    ['Bearer abcdefghijklmnop1234', 'Bearer [REDACTED]'],
    ['Authorization: Basic dXNlcjpwYXNzd29yZA==', 'Basic [REDACTED]'],
    ['key ' + fakeSk + ' done', 'key [REDACTED] done'],
    [fakeGhp, '[REDACTED]'],
    [fakePat, '[REDACTED]'],
    [fakeAws, '[REDACTED]'],
    ['https://user:hunter2@example.com/repo', 'https://user:[REDACTED]@example.com/repo'],
    ['token-0123456789abcdefghijklmnopqrstuvwxyz01', '[REDACTED]'],
    [fakeJwt, '[REDACTED]'],
    [fakePem, '[REDACTED]'],
  ];
  for (const [input, needle] of hits) {
    const res = redactText(input);
    assert.ok(res.text.includes(needle), `"${input.slice(0, 40)}" -> "${res.text.slice(0, 80)}" should include "${needle}"`);
    assert.ok(res.count >= 1, `"${input.slice(0, 40)}" should count at least one redaction`);
  }
  const pemRes = redactText(fakePem);
  assert.ok(!pemRes.text.includes('MIIEpAIBAAKCAQEA'), 'PEM body is masked');
  assert.ok(pemRes.text.includes('-----BEGIN RSA PRIVATE KEY-----'));

  // Already-redacted values are not double-counted.
  const twice = redactText('password=[REDACTED]');
  assert.equal(twice.text, 'password=[REDACTED]');
  assert.equal(twice.count, 0);

  const misses = [
    'inputTokens: 1200',
    'maxTokens: 8192',
    'MAX_TOKENS=100',
    'TOKEN_COUNT=3',
    'tokenCount=7',
    'input_tokens: 1200',
    'The password reset flow uses NormalTokenizer.',
    'The tokenizer handled tokens without trouble.',
    'src/transcript.js and tests/test_transcript.js',
    'https://example.com:8080/path/to/page',
    'git@github.com:org/repo.git',
    'Authorization flow is documented.',
    'sk-learn is a library, not a key.',
    'a'.repeat(20),
    'sha256:abc123',
    'normal English prose about tokens and secrets',
  ];
  for (const input of misses) {
    const res = redactText(input);
    assert.equal(res.text, input, `"${input}" must not be redacted`);
    assert.equal(res.count, 0, `"${input}" must not count redactions`);
  }
});

test('transcript: JSONL format — one JSON object per line, meta/session/turn/event ordering', (t) => {
  const transcript = buildFixtureTranscript(t);
  const jsonl = serializeTranscriptJsonl(transcript);
  assert.ok(jsonl.endsWith('\n'));
  const lines = jsonl.trimEnd().split('\n');
  assert.equal(lines.length, 2 + 2 + 23 + 9, 'meta + session + (turn+events) x 2');
  const parsed = lines.map((line) => JSON.parse(line));
  assert.equal(parsed[0].kind, 'meta');
  assert.equal(parsed[0].spec, 'loom-transcript/1');
  assert.equal(parsed[1].kind, 'session');
  assert.equal(parsed[2].kind, 'turn');
  assert.equal(parsed[2].turnIndex, 1);
  assert.equal(parsed[2].events, undefined, 'JSONL turn records do not nest events');
  assert.equal(parsed[3].kind, 'event');
  assert.equal(parsed[3].seq, 1);
  assert.equal(parsed[3].type, 'run.queued');
  assert.equal(parsed[3].turnIndex, 1);
  assert.equal(typeof parsed[3].ts, 'string');
  // events of turn 1 are contiguous and ordered by seq
  const turn1Events = parsed.slice(3, 3 + 23);
  assert.ok(turn1Events.every((e) => e.kind === 'event' && e.turnIndex === 1));
  assert.deepEqual(turn1Events.map((e) => e.seq), Array.from({ length: 23 }, (_, i) => i + 1));
  const turn2Index = 3 + 23;
  assert.equal(parsed[turn2Index].kind, 'turn');
  assert.equal(parsed[turn2Index].turnIndex, 2);
  assert.equal(parsed[turn2Index + 1].kind, 'event');
  assert.equal(parsed[turn2Index + 1].turnIndex, 2);
  for (const rec of parsed) assert.equal(rec.schemaVersion, 1);
  // redacted JSONL leaks no planted secret
  for (const secret of [
    FIXTURE_SECRETS.anthropicToken,
    FIXTURE_SECRETS.bearer,
    FIXTURE_SECRETS.apiKeyValue,
    FIXTURE_SECRETS.urlPassword,
    FIXTURE_SECRETS.longToken,
  ]) {
    assert.ok(!jsonl.includes(secret));
  }

  const nested = JSON.parse(serializeTranscriptJson(transcript));
  assert.equal(nested.meta.spec, 'loom-transcript/1');
  assert.equal(nested.turns.length, 2);
  assert.equal(nested.turns[0].events.length, 23);
  assert.equal(nested.turns[1].events.length, 9);
});

test('transcript: self-contained HTML — escaped XSS, no scripts/external resources, collapsed details, honest notes', (t) => {
  const transcript = buildFixtureTranscript(t);
  const html = serializeTranscriptHtml(transcript);

  assert.ok(html.startsWith('<!doctype html>'));
  assert.ok(html.includes('<meta charset="utf-8">'));
  assert.ok(html.includes('Content-Security-Policy'));
  assert.ok(html.includes("default-src 'none'"));
  assert.ok(html.includes('<style>'));
  assert.ok(!html.includes('http-equiv="refresh"'));

  // No scripts, no external resources, no event-handler attributes.
  assert.ok(!/<script\b/i.test(html), 'HTML must not contain any <script> tag');
  assert.ok(!/<link\b/i.test(html), 'HTML must not load external stylesheets');
  assert.ok(!/<img\b/i.test(html), 'HTML must not contain unescaped <img> tags');
  assert.ok(!/<iframe\b/i.test(html), 'HTML must not contain iframes');
  assert.ok(!/<[^>]+\ssrc\s*=/i.test(html), 'HTML tags must not reference external src resources');
  assert.ok(!/@import/i.test(html), 'HTML CSS must not use @import');
  assert.ok(!/url\(/i.test(html), 'HTML CSS must not use url()');
  assert.ok(!/<[^>]+\son[a-z]+\s*=/i.test(html), 'HTML must not contain inline event handlers');
  assert.ok(!/href="javascript:/i.test(html), 'HTML must not contain javascript: links');

  // Injection payloads are escaped, not executable.
  assert.ok(html.includes('&lt;script&gt;alert(&quot;goal-xss&quot;)&lt;/script&gt;'));
  assert.ok(html.includes('&lt;script&gt;alert(&quot;assistant-xss&quot;)&lt;/script&gt;'));
  assert.ok(html.includes('&lt;script&gt;alert(&quot;final-xss&quot;)&lt;/script&gt;'));
  assert.ok(html.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'));
  assert.ok(!html.includes('<script>alert'));
  assert.ok(!html.includes('onerror="alert'));
  assert.ok(html.includes('&lt;b&gt;Fixture&lt;/b&gt; session'), 'session title is HTML-escaped');
  assert.ok(!html.includes('<b>Fixture</b>'));

  // Collapsible details for thinking / tools / commands / subagent / raw; all collapsed by default.
  assert.ok(/<details class="event thinking(?: [^"]*)?">/.test(html));
  assert.ok(/<details class="event tool-use/.test(html));
  assert.ok(/<details class="event tool-result/.test(html));
  assert.ok(/<details class="event command/.test(html));
  assert.ok(/<details class="event subagent">/.test(html));
  assert.ok(/<details class="event raw">/.test(html));
  assert.ok(!/<details[^>]*\sopen\b/i.test(html), 'details start collapsed (no open attribute)');
  assert.ok(html.includes('Subagent activity (4)'));

  // Session header + status badges + usage labels.
  assert.ok(html.includes('Demo Project'));
  assert.ok(html.includes('Claude Code'));
  assert.ok(html.includes(FIXTURE.sessionId));
  assert.ok(html.includes(FIXTURE.claudeSessionId));
  assert.ok(html.includes('Redaction: best-effort'));
  assert.ok(html.includes('≈ 500 tokens in context (estimate)'));
  assert.ok(html.includes('tokens'));
  assert.ok(!html.includes('context window used'));

  // Turn blocks.
  assert.ok(html.includes('id="turn-1"'));
  assert.ok(html.includes('id="turn-2"'));
  assert.ok(html.includes('Turn 1'));
  assert.ok(html.includes('Turn 2'));
  assert.ok(html.includes('Completed'));
  assert.ok(html.includes('Failed'));
  assert.ok(html.includes('tests still failing'));
  assert.ok(html.includes('Final reply'));
  assert.ok(html.includes('Workspace changes · 2 files'));
  assert.ok(html.includes('src/slugify.py'));
  assert.ok(html.includes('tests/test_slugify.py'));
  assert.ok(html.includes('patchSha256'));
  assert.ok(html.includes('[truncated: 2048 bytes omitted]'));
  assert.ok(html.includes('tool_outputs/toolu_1.txt'));
  assert.ok(html.includes('Outside changed'));
  assert.ok(html.includes('../sibling.txt'));
  assert.ok(html.includes('delivered'));
  assert.ok(html.includes('queued'));
  assert.ok(!html.includes('<script>alert("assistant-xss")'));

  // Honest notes and footer.
  assert.ok(html.includes('Recorded session events only. This is not the model&#39;s full context'));
  assert.ok(html.includes('may contain secrets or personal data'));
  assert.ok(html.includes('Generated locally by LOOM at 2026-12-31T12:00:00.000Z. Nothing was uploaded.'));
  assert.ok(html.includes('Best-effort only — patterns can miss secrets. Check the file before sharing.'));
  assert.ok(html.includes('Native logs aren&#39;t available for this agent yet.'));
  assert.ok(html.includes('Native logs: not included'));

  // Redaction applied in HTML too; no artifacts/patch embedded.
  for (const secret of [
    FIXTURE_SECRETS.anthropicToken,
    FIXTURE_SECRETS.bearer,
    FIXTURE_SECRETS.password,
    FIXTURE_SECRETS.apiKeyValue,
    FIXTURE_SECRETS.urlPassword,
    FIXTURE_SECRETS.longToken,
    FIXTURE_SECRETS.ghp,
    FIXTURE_SECRETS.skProj,
    FIXTURE_SECRETS.githubPat,
  ]) {
    assert.ok(!html.includes(secret), 'HTML must not leak planted secrets');
  }
  assert.ok(html.includes('[REDACTED]'));
  assert.ok(!html.includes(FIXTURE_SENTINELS.artifact));
  assert.ok(!html.includes(FIXTURE_SENTINELS.patch));
});

test('transcript: HTML with redaction off marks No redaction', (t) => {
  const transcript = buildFixtureTranscript(t, { redact: false });
  const html = serializeTranscriptHtml(transcript);
  assert.ok(html.includes('No redaction'));
  assert.ok(!html.includes('Redaction: best-effort'));
  assert.ok(html.includes(FIXTURE_SECRETS.bearer));
  assert.ok(html.includes('Redaction: none'));
});

test('transcript: size limit stops adding records, marks meta.truncated and renders a banner', (t) => {
  const full = buildFixtureTranscript(t);
  const fullJsonl = serializeTranscriptJsonl(full);
  const fullBytes = Buffer.byteLength(fullJsonl, 'utf8');
  assert.ok(fullBytes > 2000);
  const maxBytes = Math.max(2048, Math.floor(fullBytes * 0.6));

  const limited = buildFixtureTranscript(t, { maxBytes });
  assert.equal(limited.meta.truncated, true);
  assert.equal(limited.meta.truncation.limitBytes, maxBytes);
  assert.ok(limited.meta.truncation.omittedRecords > 0);
  assert.equal(
    limited.meta.truncation.keptRecords + limited.meta.truncation.omittedRecords,
    limited.meta.truncation.totalRecords,
  );
  assert.ok(limited.meta.truncation.keptRecords < limited.meta.truncation.totalRecords);
  const jsonl = serializeTranscriptJsonl(limited);
  assert.ok(Buffer.byteLength(jsonl, 'utf8') <= maxBytes, 'JSONL respects the byte limit when the session record fits');
  const lines = jsonl.trimEnd().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines[0].kind, 'meta');
  assert.equal(lines[0].truncated, true);
  assert.equal(lines[1].kind, 'session');
  assert.ok(lines.length < fullJsonl.trimEnd().split('\n').length);
  // Every line is still a complete JSON object.
  assert.ok(lines.every((l) => l && typeof l === 'object' && l.kind));
  assert.ok(limited.turns.length < full.turns.length || limited.turns.at(-1).events.length < full.turns.at(-1).events.length);

  const html = serializeTranscriptHtml(limited);
  assert.ok(html.includes('Export truncated: reached the'));
  assert.ok(html.includes(`${maxBytes} byte limit`));
  assert.ok(html.includes('records were omitted') || html.includes('remaining turns/events were omitted'));

  // Tiny limit: the session record and meta are always kept, everything else is omitted.
  const tiny = buildFixtureTranscript(t, { maxBytes: 1024 });
  assert.equal(tiny.meta.truncated, true);
  assert.ok(tiny.meta.truncation.omittedRecords > 0);
  assert.equal(tiny.session.kind, 'session');
  const tinyJsonl = serializeTranscriptJsonl(tiny);
  assert.equal(tinyJsonl.trimEnd().split('\n').length, 2);
});

test('transcript: session with no turns exports metadata only (JSONL + HTML)', (t) => {
  const dataDir = makeTempDir(t, 'loom-transcript-empty-');
  writeTranscriptFixture(dataDir);
  const transcript = buildSessionTranscript({
    dataDir,
    sessionId: FIXTURE.emptySessionId,
    projectName: FIXTURE.projectName,
    agentDisplayName: 'Claude Code',
    now: () => Date.parse('2026-12-31T12:00:00.000Z'),
  });
  assert.equal(transcript.turns.length, 0);
  assert.equal(transcript.session.sessionTitle, 'Empty session');
  assert.equal(transcript.session.turnCount, 0);
  assert.equal(transcript.session.status, 'idle');
  assert.equal(transcript.session.statusLabel, 'Not started');
  assert.equal(transcript.session.usage.cumulativeTokens, null);
  assert.equal(transcript.session.usage.lastRequestContextEstimate, null);
  const jsonl = serializeTranscriptJsonl(transcript);
  const lines = jsonl.trimEnd().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].kind, 'meta');
  assert.equal(lines[1].kind, 'session');
  const html = serializeTranscriptHtml(transcript);
  assert.ok(html.includes('No turns recorded in this session yet'));
  assert.ok(html.includes('Empty session'));
  assert.ok(html.includes('Cumulative tokens'));
  assert.ok(html.includes('—'));
});

test('transcript: missing run events produce a missing turn instead of failing the export', (t) => {
  const dataDir = makeTempDir(t, 'loom-transcript-missing-');
  const now = '2026-12-31T09:00:00.000Z';
  fs.writeFileSync(
    path.join(dataDir, 'sessions.json'),
    JSON.stringify(
      {
        version: 1,
        sessions: [
          {
            id: 'ses_20261231090000_missing1',
            projectId: 'prj_missing',
            title: 'Missing runs',
            agent: 'claude-code',
            permission: 'default',
            model: null,
            claudeSessionId: null,
            createdAt: now,
            updatedAt: now,
            turnCount: 1,
            lastStatus: 'missing',
            runs: ['run_does_not_exist'],
          },
        ],
      },
      null,
      2,
    ),
  );
  const transcript = buildSessionTranscript({
    dataDir,
    sessionId: 'ses_20261231090000_missing1',
    now: () => Date.parse('2026-12-31T12:00:00.000Z'),
  });
  assert.equal(transcript.turns.length, 1);
  const turn = transcript.turns[0];
  assert.equal(turn.status, 'missing');
  assert.equal(turn.statusLabel, 'Missing');
  assert.equal(turn.error.code, 'RUN_EVENTS_MISSING');
  assert.equal(turn.events.length, 0);
  assert.equal(turn.eventsCount, 0);
  assert.equal(transcript.session.status, 'missing');
  const html = serializeTranscriptHtml(transcript);
  assert.ok(html.includes('Missing'));
  assert.ok(html.includes('No agent activity recorded for this turn.'));
});

test('transcript: usage normalization and formatting helpers', () => {
  assert.deepEqual(normalizeUsage({ input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 400, cache_creation_input_tokens: 50 }), {
    inputTokens: 1200,
    outputTokens: 300,
    cacheReadInputTokens: 400,
    cacheCreationInputTokens: 50,
    totalTokens: 1950,
    contextEstimateTokens: 1650,
  });
  assert.deepEqual(normalizeUsage({ input_tokens: 800, output_tokens: 200, total_tokens: 1000, cached_input_tokens: 100 }), {
    inputTokens: 800,
    outputTokens: 200,
    cacheReadInputTokens: 100,
    cacheCreationInputTokens: 0,
    totalTokens: 1000,
    contextEstimateTokens: 800,
  });
  assert.equal(normalizeUsage(null), null);
  assert.equal(normalizeUsage({}), null);

  assert.equal(formatTokenCount(0), '0');
  assert.equal(formatTokenCount(999), '999');
  assert.equal(formatTokenCount(1000), '1.0k');
  assert.equal(formatTokenCount(128400), '128.4k');
  assert.equal(formatTokenCount(1_234_567), '1.23M');
  assert.equal(formatTokenCount(null), '—');
  assert.equal(formatContextEstimate(42000), '≈ 42.0k tokens in context (estimate)');
  assert.equal(formatContextEstimate(500), '≈ 500 tokens in context (estimate)');
  assert.equal(formatContextEstimate(undefined), null);
  assert.equal(formatElapsedMs(0), '0ms');
  assert.equal(formatElapsedMs(18000), '18.0s');
  assert.equal(formatElapsedMs(65000), '1m 5s');
  assert.equal(formatElapsedMs(null), '—');

  assert.equal(transcriptStatusLabel('succeeded'), 'Completed');
  assert.equal(transcriptStatusLabel('failed'), 'Failed');
  assert.equal(transcriptStatusLabel('cancelled'), 'Stopped');
  assert.equal(transcriptStatusLabel('incomplete'), 'Incomplete');
  assert.equal(DEFAULT_MAX_EXPORT_BYTES, 20 * 1024 * 1024);
});

test('transcript: long-token redaction is linear — long letter-only runs stay intact within bounded time', () => {
  // Warm up the regex engine / JIT so the timing assertions measure the scan.
  redactText('X'.repeat(4096));

  const timeRedact = (input) => {
    const t0 = performance.now();
    const res = redactText(input);
    return { res, ms: performance.now() - t0 };
  };

  // Pure-letter runs (no digit) must be left untouched (and used to be O(n²)).
  const x32 = 'X'.repeat(32768);
  const r32 = timeRedact(x32);
  assert.equal(r32.res.text, x32);
  assert.equal(r32.res.count, 0);
  assert.ok(r32.ms < 200, `32k letter run should redact in < 200ms (took ${r32.ms.toFixed(1)}ms)`);

  const x64 = 'X'.repeat(65536);
  const r64 = timeRedact(x64);
  assert.equal(r64.res.text, x64);
  assert.equal(r64.res.count, 0);
  assert.ok(r64.ms < 400, `64k letter run should redact in < 400ms (took ${r64.ms.toFixed(1)}ms)`);

  // Base64-like pure-letter run (no digits).
  const qujd = 'QUJD'.repeat(8000);
  const rq = timeRedact(qujd);
  assert.equal(rq.res.text, qujd);
  assert.equal(rq.res.count, 0);
  assert.ok(rq.ms < 200, `32k base64-like run should redact in < 200ms (took ${rq.ms.toFixed(1)}ms)`);

  // Long tokens that DO contain a letter and a digit are still redacted.
  const token40 = `${'A'.repeat(39)}1`;
  const token32k = `${'X'.repeat(32767)}1`;
  for (const tok of [token40, token32k]) {
    const res = timeRedact(tok);
    assert.equal(res.res.text, '[REDACTED]');
    assert.equal(res.res.count, 1);
    assert.ok(res.ms < 200, `long token redaction should be < 200ms (took ${res.ms.toFixed(1)}ms)`);
  }

  // Boundary semantics preserved: 39-char core is too short; digits-only or
  // letters-only runs are not tokens; leading/trailing '-' stay outside.
  assert.deepEqual(redactText(`${'A'.repeat(38)}1`), { text: `${'A'.repeat(38)}1`, count: 0 });
  assert.deepEqual(redactText('1'.repeat(40)), { text: '1'.repeat(40), count: 0 });
  assert.deepEqual(redactText('a'.repeat(40)), { text: 'a'.repeat(40), count: 0 });
  assert.deepEqual(redactText(`-${'a1'.repeat(20)}-`), { text: '-[REDACTED]-', count: 1 });
  assert.deepEqual(redactText(`${'a1'.repeat(20)}---`), { text: '[REDACTED]---', count: 1 });
  // Hyphenated letter runs (no digit) used to be quadratic via word boundaries.
  const hyphenRun = 'a-b'.repeat(11000); // 33k chars, alternating word/non-word
  const rh = timeRedact(hyphenRun);
  assert.equal(rh.res.text, hyphenRun);
  assert.equal(rh.res.count, 0);
  assert.ok(rh.ms < 200, `33k hyphenated run should redact in < 200ms (took ${rh.ms.toFixed(1)}ms)`);

  const mixed = `${'A'.repeat(30)} ${'QUJD'.repeat(8000)} normal prose with tokens and secrets`;
  const rm = timeRedact(mixed);
  assert.equal(rm.res.text, mixed);
  assert.equal(rm.res.count, 0);

  const hyphenToken = 'a1-'.repeat(11000);
  const rht = timeRedact(hyphenToken);
  assert.equal(rht.res.text, '[REDACTED]-');
  assert.equal(rht.res.count, 1);
  assert.ok(rht.ms < 200, `33k hyphenated token should redact in < 200ms (took ${rht.ms.toFixed(1)}ms)`);
});

test('transcript: budget-first large pure-letter session export is bounded and truncates at 20 MiB', (t) => {
  const dataDir = makeTempDir(t, 'loom-transcript-huge-');
  const eventCount = 700;
  writeHugeTranscriptFixture(dataDir, { eventCount, outputChars: 40 * 1024, withSecret: true });

  const tBuild = performance.now();
  const transcript = buildSessionTranscript({
    dataDir,
    sessionId: HUGE_FIXTURE.sessionId,
    projectName: HUGE_FIXTURE.projectName,
    agentDisplayName: 'Claude Code',
    now: () => Date.parse('2026-12-31T12:00:00.000Z'),
  });
  const buildMs = performance.now() - tBuild;

  // 700 records × ~32 KiB kept output exceeds the 20 MiB budget → stop-and-mark.
  assert.equal(transcript.meta.truncated, true);
  assert.equal(transcript.meta.truncation.limitBytes, DEFAULT_MAX_EXPORT_BYTES);
  assert.ok(transcript.meta.truncation.omittedRecords > 0);
  assert.equal(
    transcript.meta.truncation.keptRecords + transcript.meta.truncation.omittedRecords,
    transcript.meta.truncation.totalRecords,
  );

  const tJsonl = performance.now();
  const jsonl = serializeTranscriptJsonl(transcript);
  const jsonlMs = performance.now() - tJsonl;
  assert.ok(Buffer.byteLength(jsonl, 'utf8') <= DEFAULT_MAX_EXPORT_BYTES, 'JSONL stays within the 20 MiB budget');
  assert.ok(jsonl.includes('[REDACTED]'), 'kept bearer secrets are still redacted');

  const lines = jsonl.trimEnd().split('\n').map((line) => JSON.parse(line));
  assert.equal(lines[0].kind, 'meta');
  assert.equal(lines[0].truncated, true);
  assert.equal(lines[0].truncation.limitBytes, DEFAULT_MAX_EXPORT_BYTES);
  const keptCommandEvents = lines.filter((r) => r.kind === 'event' && r.category === 'command').length;
  assert.ok(keptCommandEvents > 0 && keptCommandEvents < eventCount, 'export stopped before all command events');
  // Budget-first: only kept records are redacted, so the count equals the kept
  // command events (each carries one bearer secret), not the full session.
  assert.equal(transcript.meta.redactions, keptCommandEvents);
  assert.ok(transcript.meta.redactions < eventCount, 'omitted records are never redacted');

  const tHtml = performance.now();
  const html = serializeTranscriptHtml(transcript);
  const htmlMs = performance.now() - tHtml;
  assert.ok(html.includes('Export truncated: reached the 20971520 byte limit'));
  assert.ok(!html.includes('Bearer aaaaaaaaaaaaaaaaaaaaaaaa'), 'no raw bearer secret in HTML');

  assert.ok(buildMs < 5000, `buildSessionTranscript should finish in < 5s (took ${buildMs.toFixed(0)}ms)`);
  assert.ok(jsonlMs < 5000, `JSONL serialization should finish in < 5s (took ${jsonlMs.toFixed(0)}ms)`);
  assert.ok(htmlMs < 5000, `HTML serialization should finish in < 5s (took ${htmlMs.toFixed(0)}ms)`);
});

test('transcript: resolveReportedModel mirrors transcript header precedence (meta → agent.session)', (t) => {
  const dataDir = makeTempDir(t, 'loom-transcript-model-');
  writeTranscriptFixture(dataDir);
  const session = { runs: [FIXTURE.run1, FIXTURE.run2] };

  // No summaries: falls back to run meta.json agent.model.
  assert.equal(resolveReportedModel({ dataDir, session, summaries: [] }), 'claude-sonnet-4-5');
  // agent.session event model (via replay summary) overrides meta values.
  assert.equal(
    resolveReportedModel({ dataDir, session, summaries: [{ agent: { model: 'from-agent-session' } }] }),
    'from-agent-session',
  );
  // Last summary wins.
  assert.equal(
    resolveReportedModel({
      dataDir,
      session,
      summaries: [{ agent: { model: 'first' } }, { agent: { model: 'second' } }],
    }),
    'second',
  );
  // Missing runs / no meta → null (caller falls back to session.model or 'default').
  assert.equal(resolveReportedModel({ dataDir, session: { runs: ['run_does_not_exist'] }, summaries: [] }), null);
});
