import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { createWebServer } from '../src/web/server.js';
import { makeTempDir, waitFor } from './_helpers.js';
import { extractSubagentsFromEvents, subagentDurationMs, formatSubagentDuration } from '../src/web/public/subagent-model.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeAdapters(t) {
  const profile = { default: { id: 'default', label: 'Edit files and run commands', description: 'desc', isSandbox: false } };
  const noopRun = async () => ({
    status: 'failed',
    errorKind: 'ADAPTER_ERROR',
    error: 'unused',
    isError: true,
    finalText: null,
    exitCode: 1,
    sessionId: null,
    spawned: false,
  });
  const claude = {
    id: 'claude-code',
    displayName: 'Claude Code (fake)',
    permissionProfiles: profile,
    models: [{ value: null, displayName: 'Default model', isDefault: true }],
    capabilities: { supportsFollowup: true, supportsSubagents: true },
    detect: () => ({ available: true, version: '9.9.9' }),
    async runSession(opts) {
      const sid = opts.resume || opts.sessionId;
      opts.onSpawn?.({ pid: 4242, command: 'fake-claude', args: [] });
      opts.onEvent({ type: 'agent.session', payload: { sessionId: sid, model: 'fake-model' } });
      const subUseId = 'toolu_agent_1';
      const emit = async (kind, payload, gap = 25) => {
        opts.onEvent({ type: 'agent.activity', payload: { kind, ...payload } });
        await sleep(gap);
      };
      await emit('message', { summary: 'Dispatching a subagent', detail: { text: 'I will use a subagent to inspect the tests.' } });
      await emit('subagent', {
        summary: 'Subagent: Search files related to slugify',
        parentToolUseId: null,
        toolUseId: subUseId,
        detail: {
          description: 'Search files related to slugify',
          prompt: 'Find the slugify implementation and its tests.\nReport back concisely.',
          name: 'Agent',
          inputSummary: 'Search files related to slugify',
          toolUseId: subUseId,
          subagentType: 'Explore',
          runInBackground: false,
        },
      });
      await emit('thinking', {
        summary: 'Look in src and tests',
        parentToolUseId: subUseId,
        toolUseId: null,
        detail: { text: 'Look in src and tests' },
      });
      await emit('tool_use', {
        summary: 'Bash: ls tests',
        parentToolUseId: subUseId,
        toolUseId: 'toolu_bash_1',
        detail: { name: 'Bash', inputSummary: 'ls tests', toolUseId: 'toolu_bash_1', toolClass: 'command' },
      });
      await emit('command', {
        summary: 'ls tests',
        parentToolUseId: subUseId,
        toolUseId: 'toolu_bash_1',
        detail: {
          command: 'ls tests',
          exitCode: 0,
          ok: true,
          output: 'test_slugify.py\n',
          toolUseId: 'toolu_bash_1',
        },
      });
      await emit('message', {
        summary: 'Found tests/test_slugify.py',
        parentToolUseId: subUseId,
        toolUseId: null,
        detail: { text: 'Found `tests/test_slugify.py` and `src/slugify.js`.' },
      });
      await emit('tool_result', {
        summary: 'Agent ok: Found tests/test_slugify.py and src/slugify.js.',
        parentToolUseId: null,
        toolUseId: subUseId,
        detail: {
          name: 'Agent',
          ok: true,
          outputSummary: 'Found `tests/test_slugify.py` and `src/slugify.js`.',
          toolUseId: subUseId,
        },
      });
      await emit('message', { summary: 'All done', detail: { text: 'The subagent found the slugify code and tests.' } }, 0);
      return {
        status: 'completed',
        isError: false,
        finalText: 'The subagent found the slugify code and tests.',
        exitCode: 0,
        sessionId: sid,
        spawned: true,
        pid: 4242,
      };
    },
  };
  const codex = {
    id: 'codex',
    displayName: 'Codex (fake)',
    permissionProfiles: profile,
    models: [{ value: null, displayName: 'Default model', isDefault: true }],
    capabilities: { supportsFollowup: false, supportsSubagents: false },
    detect: () => ({ available: true, version: '9.9.9' }),
    async runSession(opts) {
      const sid = opts.resume || 'thread_fake';
      opts.onSpawn?.({ pid: 5252, command: 'fake-codex', args: [] });
      opts.onEvent({ type: 'agent.session', payload: { sessionId: sid, model: 'fake-model' } });
      const emit = async (kind, payload) => {
        opts.onEvent({ type: 'agent.activity', payload: { kind, ...payload } });
        await sleep(15);
      };
      await emit('message', { summary: 'working', detail: { text: 'Working on it.' } });
      await emit('tool_use', {
        summary: 'shell: ls',
        detail: { name: 'shell', inputSummary: 'ls', toolUseId: 'cx_1', toolClass: 'command' },
      });
      await emit('command', {
        summary: 'ls',
        detail: { command: 'ls', exitCode: 0, ok: true, output: 'README.md\n', toolUseId: 'cx_1' },
      });
      await emit('message', { summary: 'done', detail: { text: 'Done.' } });
      return {
        status: 'completed',
        isError: false,
        finalText: 'Done.',
        exitCode: 0,
        sessionId: sid,
        spawned: true,
        pid: 5252,
      };
    },
  };
  return [claude, codex];
}

async function startServer(t, { dataDir, adapters }) {
  const app = createWebServer({
    dataDir,
    agents: {
      listAgents: () => adapters,
      getAgent: (id) => adapters.find((a) => a.id === id) ?? null,
    },
  });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  let closed = false;
  t.after(async () => {
    if (closed) return;
    closed = true;
    await app.shutdown();
  });
  return { base, app };
}

async function api(base, pathname, { method = 'GET', body } = {}) {
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, body: json, text };
}

function parseSse(text) {
  const events = [];
  let summary = null;
  for (const block of String(text ?? '').split('\n\n')) {
    if (!block.trim()) continue;
    const lines = block.split('\n');
    const eventName = lines.find((l) => l.startsWith('event: '))?.slice(7) ?? null;
    const dataLines = lines.filter((l) => l.startsWith('data: ')).map((l) => l.slice(6));
    if (!dataLines.length) continue;
    let data;
    try {
      data = JSON.parse(dataLines.join('\n'));
    } catch {
      continue;
    }
    if (eventName === 'summary') summary = data;
    else events.push(data);
  }
  return { events, summary };
}

async function collectSse(url) {
  const res = await fetch(url);
  assert.equal(res.status, 200);
  const text = await res.text();
  return parseSse(text);
}

async function waitTerminal(base, runId, { timeoutMs = 10_000 } = {}) {
  return waitFor(
    async () => {
      const r = await api(base, `/api/runs/${runId}`);
      if (r.status !== 200) return null;
      if (['succeeded', 'failed', 'cancelled', 'incomplete'].includes(r.body.status)) return r.body;
      return null;
    },
    { timeoutMs, label: `run ${runId} terminal` },
  );
}

const shape = (subs) =>
  subs.map((s) => ({
    key: s.key,
    label: s.label,
    status: s.status,
    depth: s.depth,
    parentKey: s.parentKey,
    resultOutput: s.resultOutput,
    resultOk: s.resultOk,
    stepCount: s.stepCount,
    commandCount: s.commandCount,
    runInBackground: s.runInBackground,
    durationMs: subagentDurationMs(s),
  }));

test('subagent view: live SSE run and persisted replay derive identical subagent descriptors (real server, fake SDK adapter)', async (t) => {
  const dataDir = makeTempDir(t, 'loom-subagent-data-');
  const projDir = makeTempDir(t, 'loom-subagent-proj-');
  const adapters = makeAdapters(t);
  const { base } = await startServer(t, { dataDir, adapters });

  // Static model asset is served for the browser view.
  const modelRes = await fetch(`${base}/subagent-model.js`);
  assert.equal(modelRes.status, 200);
  const modelText = await modelRes.text();
  assert.ok(modelText.includes('export function collectSubagents'));
  assert.ok(modelText.includes('export function extractSubagentsFromEvents'));

  const project = await api(base, '/api/projects', { method: 'POST', body: { dir: projDir, name: 'Subagent Demo' } });
  assert.equal(project.status, 201);

  // ---- Claude session with a live subagent (streamed over SSE) ----
  const created = await api(base, `/api/projects/${project.body.id}/sessions`, {
    method: 'POST',
    body: { goal: 'Inspect slugify with a subagent', agent: 'claude-code', permission: 'default' },
  });
  assert.equal(created.status, 201);
  const { sessionId, runId } = created.body;

  const liveSse = await collectSse(`${base}/api/runs/${runId}/events`);
  assert.ok(liveSse.summary, 'live SSE ends with a summary');
  assert.equal(liveSse.summary.status, 'succeeded');
  const liveSubagentEvents = liveSse.events.filter((ev) => ev.type === 'agent.activity' && ev.payload?.kind === 'subagent');
  assert.equal(liveSubagentEvents.length, 1, 'live SSE carried the subagent call');
  assert.equal(liveSubagentEvents[0].payload.parentToolUseId, null);
  assert.equal(liveSubagentEvents[0].payload.detail.toolUseId, 'toolu_agent_1');

  // Prefix of the live stream (before the Agent tool_result): subagent is Running.
  const resultIdx = liveSse.events.findIndex(
    (ev) =>
      ev.type === 'agent.activity' &&
      ev.payload?.kind === 'tool_result' &&
      ev.payload?.detail?.toolUseId === 'toolu_agent_1',
  );
  assert.ok(resultIdx > 0, 'live SSE contains the Agent tool_result');
  const runningPrefix = extractSubagentsFromEvents([
    { runId, turnIndex: 1, active: true, finalized: false, events: liveSse.events.slice(0, resultIdx) },
  ]);
  assert.equal(runningPrefix.length, 1);
  assert.equal(runningPrefix[0].status, 'running');
  assert.equal(runningPrefix[0].label, 'Explore · Search files related to slugify');
  assert.equal(runningPrefix[0].stepCount, 3, 'thinking + Bash tool_use/command + message');
  assert.equal(runningPrefix[0].commandCount, 1);
  assert.equal(runningPrefix[0].result, null);

  // Full live events: subagent completed with its returned result and ts-based duration.
  const liveSubs = extractSubagentsFromEvents([
    { runId, turnIndex: 1, active: true, finalized: false, events: liveSse.events },
  ]);
  assert.equal(liveSubs.length, 1);
  assert.equal(liveSubs[0].status, 'completed');
  assert.equal(liveSubs[0].resultOutput, 'Found `tests/test_slugify.py` and `src/slugify.js`.');
  assert.ok(liveSubs[0].startedAt && liveSubs[0].endedAt, 'event ts recorded for start and end');
  const liveDurationMs = subagentDurationMs(liveSubs[0]);
  assert.ok(liveDurationMs > 0, 'live duration is measured from event timestamps');
  assert.match(formatSubagentDuration(liveDurationMs, { running: false }), /^\d+(ms|s)$/);

  const terminal = await waitTerminal(base, runId);
  assert.equal(terminal.status, 'succeeded');

  // Replay: reading the run's SSE after completion replays persisted events (+ summary).
  const replaySse = await collectSse(`${base}/api/runs/${runId}/events`);
  assert.ok(replaySse.summary);
  const replaySubs = extractSubagentsFromEvents([
    {
      runId,
      turnIndex: 1,
      active: false,
      finalized: true,
      status: replaySse.summary.status,
      events: replaySse.events,
    },
  ]);
  assert.equal(replaySubs.length, 1);
  assert.equal(replaySubs[0].status, 'completed');
  assert.deepEqual(shape(replaySubs), shape(liveSubs), 'replay produces the same descriptor as the live stream');
  assert.equal(replaySubs[0].label, liveSubs[0].label);
  assert.equal(replaySubs[0].startedAt, liveSubs[0].startedAt);
  assert.equal(replaySubs[0].endedAt, liveSubs[0].endedAt);

  // Session detail lists the turn (history replay entry point for the UI).
  const detail = await api(base, `/api/sessions/${sessionId}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.turns.length, 1);
  assert.equal(detail.body.turns[0].runId, runId);
  assert.equal(detail.body.turns[0].status, 'succeeded');

  // Events on disk (what history replay reads) match the live stream.
  const diskEvents = fs
    .readFileSync(path.join(dataDir, 'runs', runId, 'events.jsonl'), 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    shape(
      extractSubagentsFromEvents([
        { runId, turnIndex: 1, active: false, finalized: true, status: 'succeeded', events: diskEvents },
      ]),
    ),
    shape(liveSubs),
    'persisted log replay matches the live SSE descriptor',
  );

  // ---- Codex session (does not report subagent events): no entries fabricated ----
  const codexCreated = await api(base, `/api/projects/${project.body.id}/sessions`, {
    method: 'POST',
    body: { goal: 'List files with codex', agent: 'codex', permission: 'default' },
  });
  assert.equal(codexCreated.status, 201);
  const codexSse = await collectSse(`${base}/api/runs/${codexCreated.body.runId}/events`);
  assert.ok(codexSse.summary);
  const codexSubs = extractSubagentsFromEvents([
    {
      runId: codexCreated.body.runId,
      turnIndex: 1,
      active: false,
      finalized: true,
      status: codexSse.summary.status,
      events: codexSse.events,
    },
  ]);
  assert.deepEqual(codexSubs, [], 'Codex live stream yields no subagents');
  assert.ok(
    codexSse.events.every((ev) => ev.type !== 'agent.activity' || ev.payload?.kind !== 'subagent'),
    'Codex never emits kind=subagent',
  );
});
