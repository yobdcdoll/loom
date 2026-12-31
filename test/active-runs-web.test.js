import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { createWebServer } from '../src/web/server.js';
import { makeTempDir, waitFor } from './_helpers.js';

const SNAPSHOT_KEYS = [
  'agentDisplayName',
  'agentId',
  'lastActivity',
  'model',
  'projectId',
  'projectName',
  'runId',
  'sessionId',
  'sessionTitle',
  'startedAt',
];

const PERMISSION_PROFILES = {
  default: { id: 'default', label: 'Edit files and run commands', description: 'desc', isSandbox: false },
  'read-only': { id: 'read-only', label: 'Read-only', description: 'ro', isSandbox: false },
  'full-access': { id: 'full-access', label: 'Full access (use with care)', description: 'risk', isSandbox: false },
};

function createControllableAdapter({
  id = 'claude-code',
  displayName = 'Claude Code (fake)',
  model = 'fake-model',
} = {}) {
  const controls = [];
  const adapter = {
    id,
    displayName,
    permissionProfiles: PERMISSION_PROFILES,
    models: [
      { value: null, displayName: 'Default model', isDefault: true },
      { value: 'sonnet', displayName: 'Sonnet' },
    ],
    capabilities: { supportsFollowup: true, resume: true, agentAssignedSessionId: false },
    detect: () => ({ available: true, version: '9.9.9' }),
    async runSession(opts) {
      let resolveDone;
      const finished = new Promise((resolve) => {
        resolveDone = resolve;
      });
      const ctl = {
        opts,
        emit: (type, payload) => opts.onEvent({ type, payload }),
        done: () => resolveDone(),
        finished,
      };
      controls.push(ctl);
      if (opts.signal) opts.signal.addEventListener('abort', () => resolveDone(), { once: true });
      opts.onSpawn?.({ pid: 4242, command: 'fake' });
      const payload = { sessionId: opts.resume || opts.sessionId };
      if (model !== null) payload.model = model;
      opts.onEvent({ type: 'agent.session', payload });
      await finished;
      const sessionId = opts.resume || opts.sessionId;
      if (opts.signal?.aborted) {
        return {
          status: 'cancelled',
          isError: false,
          finalText: null,
          exitCode: null,
          sessionId,
          spawned: true,
          pid: 4242,
        };
      }
      return {
        status: 'completed',
        isError: false,
        finalText: 'done',
        exitCode: 0,
        sessionId,
        spawned: true,
        pid: 4242,
      };
    },
  };
  return { adapter, controls };
}

async function startServer(t, { dataDir, adapters }) {
  const registry = {
    listAgents: () => adapters,
    getAgent: (id) => adapters.find((a) => a.id === id) ?? null,
  };
  const app = createWebServer({ dataDir, agents: registry });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const port = app.server.address().port;
  const base = `http://127.0.0.1:${port}`;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await app.shutdown();
  };
  t.after(close);
  return { base, close, app };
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

function openSnapshotStream(base) {
  const events = [];
  let buffer = '';
  let response = null;
  let resolveResponse;
  const responseReady = new Promise((resolve) => {
    resolveResponse = resolve;
  });
  const req = http.get(`${base}/api/active-runs/events`, (res) => {
    response = res;
    resolveResponse(res);
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (frame.startsWith(':')) continue;
        let event = 'message';
        const dataLines = [];
        for (const line of frame.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
        }
        if (dataLines.length) {
          try {
            events.push({ event, data: JSON.parse(dataLines.join('\n')) });
          } catch {
            /* ignore malformed frame */
          }
        }
      }
    });
  });
  req.on('error', () => {});
  const waitForSnapshot = (predicate, { timeoutMs = 5000, label = 'active-runs snapshot' } = {}) =>
    waitFor(() => events.find((e) => e.event === 'snapshot' && predicate(e.data.runs)), { timeoutMs, label });
  const close = async () => {
    req.destroy();
    if (response) response.destroy();
    await new Promise((resolve) => setTimeout(resolve, 50));
  };
  return { events, waitForSnapshot, responseReady, close };
}

test('active-runs API: snapshot fields, live activity summaries, title sync, no sensitive fields, removal on finish', async (t) => {
  const dataDir = makeTempDir(t, 'loom-active-web-data-');
  const projDir = makeTempDir(t, 'loom-active-web-proj-');
  const { adapter, controls } = createControllableAdapter();
  const { base } = await startServer(t, { dataDir, adapters: [adapter] });

  const empty = await api(base, '/api/active-runs');
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body, { runs: [] });

  const project = (await api(base, '/api/projects', { method: 'POST', body: { dir: projDir, name: 'Demo' } })).body;
  const created = await api(base, `/api/projects/${project.id}/sessions`, {
    method: 'POST',
    body: { goal: 'Build the feature\nsk-secret-second-line', model: 'sonnet' },
  });
  assert.equal(created.status, 201);
  const { sessionId, runId } = created.body;

  const entry = await waitFor(
    async () => {
      const r = await api(base, '/api/active-runs');
      const run = (r.body?.runs ?? []).find((x) => x.runId === runId);
      return run && run.lastActivity?.summary === 'Connecting to agent…' ? run : null;
    },
    { label: 'active run visible in snapshot' },
  );
  assert.deepEqual(Object.keys(entry).sort(), SNAPSHOT_KEYS);
  assert.equal(entry.projectId, project.id);
  assert.equal(entry.projectName, 'Demo');
  assert.equal(entry.sessionId, sessionId);
  assert.equal(entry.sessionTitle, 'Build the feature');
  assert.equal(entry.agentId, 'claude-code');
  assert.equal(entry.agentDisplayName, 'Claude Code (fake)');
  assert.equal(entry.model, 'fake-model');
  assert.match(entry.startedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(entry.lastActivity.kind, 'connecting');
  assert.match(entry.lastActivity.ts, /^\d{4}-\d{2}-\d{2}T/);

  let json = JSON.stringify(entry);
  assert.ok(!json.includes(projDir), 'project directory path must not leak');
  assert.ok(!json.includes('sk-secret-second-line'), 'sensitive goal content must not leak');

  // Thinking -> generic label, never the raw reasoning text.
  controls[0].emit('agent.activity', { kind: 'thinking', summary: 'chain-of-thought sk-secret-reasoning' });
  const thinking = await waitFor(
    async () => {
      const r = await api(base, '/api/active-runs');
      const run = r.body?.runs?.[0];
      return run && run.lastActivity?.kind === 'thinking' ? run : null;
    },
    { label: 'thinking activity' },
  );
  assert.equal(thinking.lastActivity.summary, 'Thinking…');
  assert.ok(!JSON.stringify(thinking).includes('sk-secret-reasoning'));

  // Reply text is surfaced (bounded), whitespace collapsed.
  controls[0].emit('agent.activity', {
    kind: 'message',
    summary: 'Writing the parser now',
    detail: { text: 'Writing the parser now' },
  });
  const replying = await waitFor(
    async () => {
      const r = await api(base, '/api/active-runs');
      const run = r.body?.runs?.[0];
      return run && run.lastActivity?.kind === 'message' ? run : null;
    },
    { label: 'message activity' },
  );
  assert.equal(replying.lastActivity.summary, 'Writing the parser now');

  // Commands are summarized, never echoed.
  controls[0].emit('agent.activity', {
    kind: 'command',
    summary: 'curl -H "Authorization: Bearer sk-live-command-secret" https://example.test',
    detail: {
      command: 'curl -H "Authorization: Bearer sk-live-command-secret" https://example.test',
      exitCode: 0,
      output: 'sk-live-output-secret',
    },
  });
  const command = await waitFor(
    async () => {
      const r = await api(base, '/api/active-runs');
      const run = r.body?.runs?.[0];
      return run && run.lastActivity?.kind === 'command' ? run : null;
    },
    { label: 'command activity' },
  );
  assert.equal(command.lastActivity.summary, 'Running command…');
  json = JSON.stringify(command);
  assert.ok(!json.includes('sk-live-command-secret'));
  assert.ok(!json.includes('sk-live-output-secret'));
  assert.ok(!json.includes('curl'));

  // File edits are summarized too.
  controls[0].emit('agent.activity', {
    kind: 'file_edit',
    summary: 'Write C:\\secret\\project\\app.js',
    detail: { tool: 'Write', path: 'C:\\secret\\project\\app.js' },
  });
  const editing = await waitFor(
    async () => {
      const r = await api(base, '/api/active-runs');
      const run = r.body?.runs?.[0];
      return run && run.lastActivity?.kind === 'file_edit' ? run : null;
    },
    { label: 'file_edit activity' },
  );
  assert.equal(editing.lastActivity.summary, 'Writing file…');
  assert.ok(!JSON.stringify(editing).includes('C:\\\\secret'));

  // Renaming the session while running updates the snapshot title.
  const renamed = await api(base, `/api/sessions/${sessionId}`, {
    method: 'PATCH',
    body: { title: 'Renamed while running' },
  });
  assert.equal(renamed.status, 200);
  const retitled = await waitFor(
    async () => {
      const r = await api(base, '/api/active-runs');
      const run = r.body?.runs?.[0];
      return run && run.sessionTitle === 'Renamed while running' ? run : null;
    },
    { label: 'session title updated' },
  );
  assert.equal(retitled.sessionTitle, 'Renamed while running');

  // Finishing removes the row automatically.
  controls[0].done();
  await waitFor(
    async () => {
      const r = await api(base, '/api/active-runs');
      return r.status === 200 && Array.isArray(r.body?.runs) && r.body.runs.length === 0;
    },
    { label: 'active run removed' },
  );
  const after = await api(base, `/api/runs/${runId}`);
  assert.equal(after.status, 200);
  assert.equal(after.body.status, 'succeeded');
});

test('active-runs SSE: initial snapshot, live push on start/activity/finish, disconnect cleanup, server shutdown cleanup', async (t) => {
  const dataDir = makeTempDir(t, 'loom-active-sse-data-');
  const projDir = makeTempDir(t, 'loom-active-sse-proj-');
  const { adapter, controls } = createControllableAdapter();
  const { base, app, close } = await startServer(t, { dataDir, adapters: [adapter] });

  const stream = openSnapshotStream(base);
  const res = await stream.responseReady;
  assert.equal(res.statusCode, 200);
  assert.match(String(res.headers['content-type']), /text\/event-stream/);
  const initial = await stream.waitForSnapshot((runs) => Array.isArray(runs) && runs.length === 0, {
    label: 'initial empty snapshot',
  });
  assert.deepEqual(initial.data, { runs: [] });
  assert.equal(app.activeRunSubscriberCount(), 1);

  const project = (await api(base, '/api/projects', { method: 'POST', body: { dir: projDir, name: 'SSE Demo' } })).body;
  const created = await api(base, `/api/projects/${project.id}/sessions`, {
    method: 'POST',
    body: { goal: 'Stream me' },
  });
  assert.equal(created.status, 201);
  const { sessionId, runId } = created.body;

  const started = await stream.waitForSnapshot((runs) => runs.length === 1 && runs[0].runId === runId, {
    label: 'run start pushed over SSE',
  });
  assert.deepEqual(Object.keys(started.data.runs[0]).sort(), SNAPSHOT_KEYS);
  assert.equal(started.data.runs[0].sessionId, sessionId);
  assert.equal(started.data.runs[0].sessionTitle, 'Stream me');
  assert.equal(started.data.runs[0].projectName, 'SSE Demo');

  controls[0].emit('agent.activity', { kind: 'thinking', summary: 'pondering' });
  const thinking = await stream.waitForSnapshot(
    (runs) => runs.length === 1 && runs[0].lastActivity?.summary === 'Thinking…',
    { label: 'activity pushed over SSE' },
  );
  assert.equal(thinking.data.runs[0].lastActivity.kind, 'thinking');

  // A second subscriber receives the current snapshot too, then closing it leaves only one listener.
  const second = openSnapshotStream(base);
  await second.waitForSnapshot((runs) => runs.length === 1 && runs[0].runId === runId, {
    label: 'second subscriber initial snapshot',
  });
  assert.equal(app.activeRunSubscriberCount(), 2);
  await second.close();
  await waitFor(() => app.activeRunSubscriberCount() === 1, { label: 'second subscriber cleaned up' });

  // The first stream still receives later updates.
  controls[0].emit('agent.activity', { kind: 'message', summary: 'Almost done' });
  await stream.waitForSnapshot(
    (runs) => runs.length === 1 && runs[0].lastActivity?.summary === 'Almost done',
    { label: 'first subscriber still live' },
  );

  controls[0].done();
  const finished = await stream.waitForSnapshot((runs) => runs.length === 0, {
    label: 'finish pushed over SSE',
  });
  assert.deepEqual(finished.data, { runs: [] });

  await stream.close();
  await waitFor(() => app.activeRunSubscriberCount() === 0, { label: 'closed stream cleaned up' });
  assert.equal(app.activeRunSubscriberCount(), 0);

  // Events written after the client disconnected must not throw or leave listeners behind.
  controls.length = 0;
  const secondCreated = await api(base, `/api/projects/${project.id}/sessions`, {
    method: 'POST',
    body: { goal: 'After disconnect' },
  });
  assert.equal(secondCreated.status, 201);
  await waitFor(() => controls.length === 1, { label: 'second run started' });
  controls[0].emit('agent.activity', { kind: 'thinking', summary: 'x' });
  controls[0].done();
  await waitFor(
    async () => {
      const r = await api(base, '/api/active-runs');
      return r.body?.runs?.length === 0;
    },
    { label: 'second run finished with no SSE subscribers' },
  );
  assert.equal(app.activeRunSubscriberCount(), 0);

  // Server shutdown ends open snapshot streams and unsubscribes them.
  const third = openSnapshotStream(base);
  await third.waitForSnapshot((runs) => Array.isArray(runs), { label: 'third subscriber connected' });
  assert.equal(app.activeRunSubscriberCount(), 1);
  await close();
  await waitFor(() => app.activeRunSubscriberCount() === 0, { label: 'shutdown cleaned up subscribers' });
  assert.equal(app.activeRunSubscriberCount(), 0);
  await third.close();
});

test('active-runs across projects: sorted by startedAt, standalone run included, cancel removes row', async (t) => {
  const dataDir = makeTempDir(t, 'loom-active-sort-data-');
  const dirA = makeTempDir(t, 'loom-active-sort-a-');
  const dirB = makeTempDir(t, 'loom-active-sort-b-');
  const { adapter, controls } = createControllableAdapter();
  const { base } = await startServer(t, { dataDir, adapters: [adapter] });

  const alpha = (await api(base, '/api/projects', { method: 'POST', body: { dir: dirA, name: 'Alpha' } })).body;
  const beta = (await api(base, '/api/projects', { method: 'POST', body: { dir: dirB, name: 'Beta' } })).body;

  const runA = await api(base, `/api/projects/${alpha.id}/sessions`, {
    method: 'POST',
    body: { goal: 'Alpha work' },
  });
  assert.equal(runA.status, 201);
  await waitFor(
    async () => {
      const r = await api(base, '/api/active-runs');
      return r.body?.runs?.some((x) => x.runId === runA.body.runId);
    },
    { label: 'Alpha run active' },
  );

  const runB = await api(base, `/api/projects/${beta.id}/sessions`, {
    method: 'POST',
    body: { goal: 'Beta work' },
  });
  assert.equal(runB.status, 201);
  await waitFor(
    async () => {
      const r = await api(base, '/api/active-runs');
      return r.body?.runs?.length === 2;
    },
    { label: 'both runs active' },
  );

  let snap = (await api(base, '/api/active-runs')).body.runs;
  assert.deepEqual(
    snap.map((r) => r.runId),
    [runA.body.runId, runB.body.runId],
    'startedAt ascending',
  );
  assert.deepEqual(
    snap.map((r) => r.projectName),
    ['Alpha', 'Beta'],
  );
  assert.ok(String(snap[0].startedAt) <= String(snap[1].startedAt));

  // Stopping one run removes only that row.
  const cancelB = await api(base, `/api/runs/${runB.body.runId}/cancel`, { method: 'POST' });
  assert.equal(cancelB.status, 202);
  await waitFor(
    async () => {
      const r = await api(base, '/api/active-runs');
      return r.body?.runs?.length === 1 && r.body.runs[0].runId === runA.body.runId;
    },
    { label: 'cancelled run removed from snapshot' },
  );

  const cancelA = await api(base, `/api/runs/${runA.body.runId}/cancel`, { method: 'POST' });
  assert.equal(cancelA.status, 202);
  await waitFor(
    async () => {
      const r = await api(base, '/api/active-runs');
      return r.body?.runs?.length === 0;
    },
    { label: 'all runs removed after cancel' },
  );

  // Standalone run (no session) still appears with projectName and null session fields.
  controls.length = 0;
  const standalone = await api(base, '/api/runs', {
    method: 'POST',
    body: { projectId: alpha.id, goal: 'Standalone goal' },
  });
  assert.equal(standalone.status, 201);
  const standaloneEntry = await waitFor(
    async () => {
      const r = await api(base, '/api/active-runs');
      return r.body?.runs?.find((x) => x.runId === standalone.body.runId) ?? null;
    },
    { label: 'standalone run active' },
  );
  assert.equal(standaloneEntry.projectName, 'Alpha');
  assert.equal(standaloneEntry.sessionId, null);
  assert.equal(standaloneEntry.sessionTitle, null);
  assert.equal(standaloneEntry.agentDisplayName, 'Claude Code (fake)');
  assert.ok(!JSON.stringify(standaloneEntry).includes('Standalone goal'));

  const cancelStandalone = await api(base, `/api/runs/${standalone.body.runId}/cancel`, { method: 'POST' });
  assert.equal(cancelStandalone.status, 202);
  await waitFor(
    async () => {
      const r = await api(base, '/api/active-runs');
      return r.body?.runs?.length === 0;
    },
    { label: 'standalone run removed after cancel' },
  );
});
