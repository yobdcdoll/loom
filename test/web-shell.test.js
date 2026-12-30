import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { createWebServer } from '../src/web/server.js';
import { makeTempDir, writeScript, makeFakeAdapter, waitFor } from './_helpers.js';

const SUCCESS_SCRIPT = `
const fs = require('fs');
const emit = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
fs.writeFileSync('out.txt', 'web shell output\\n');
emit({ type: 'system', subtype: 'init', session_id: 'sess-web-1', model: 'fake-model', claude_code_version: '9.9.9' });
emit({ type: 'assistant', session_id: 'sess-web-1', message: { role: 'assistant', model: 'fake-model', content: [{ type: 'text', text: 'working' }] } });
emit({ type: 'assistant', session_id: 'sess-web-1', message: { content: [{ type: 'tool_use', id: 'c1', name: 'Bash', input: { command: 'echo hi' } }] } });
emit({ type: 'user', session_id: 'sess-web-1', message: { content: [{ type: 'tool_result', tool_use_id: 'c1', is_error: false, content: 'hi\\n' }] } });
emit({ type: 'result', subtype: 'success', is_error: false, session_id: 'sess-web-1', result: 'web done', usage: { input_tokens: 4 } });
`;

const LONG_SCRIPT = `
const emit = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
emit({ type: 'system', subtype: 'init', session_id: 'sess-long-1', model: 'fake-model' });
emit({ type: 'assistant', session_id: 'sess-long-1', message: { content: [{ type: 'text', text: 'working slowly' }] } });
setInterval(() => {}, 1000);
`;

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

function makeRouterAdapter(t) {
  const successScript = writeScript(t, SUCCESS_SCRIPT);
  const longScript = writeScript(t, LONG_SCRIPT);
  return makeFakeAdapter({
    scriptPath: successScript,
    overrides: {
      buildLaunch: ({ goal, cwd, permission }) => ({
        command: process.execPath,
        args: [String(goal).includes('slow') ? longScript : successScript, '--goal', goal, '--cwd', cwd, '--permission', permission],
      }),
    },
  });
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

async function collectSse(url) {
  const res = await fetch(url);
  const text = await res.text();
  const blocks = text.split('\n\n').filter((b) => b.trim() !== '');
  const events = [];
  let summary = null;
  for (const block of blocks) {
    const lines = block.split('\n');
    const eventName = lines.find((l) => l.startsWith('event: '))?.slice(7) ?? null;
    const dataLines = lines.filter((l) => l.startsWith('data: ')).map((l) => l.slice(6));
    if (dataLines.length === 0) continue;
    const data = JSON.parse(dataLines.join('\n'));
    if (eventName === 'summary') summary = data;
    else events.push(data);
  }
  return { status: res.status, events, summary, text, blocks };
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

test('web: health, agents listing, static UI', async (t) => {
  const dataDir = makeTempDir(t, 'baton-web-data-');
  const adapter = makeRouterAdapter(t);
  const { base } = await startServer(t, { dataDir, adapter });

  const health = await api(base, '/api/health');
  assert.equal(health.status, 200);
  assert.deepEqual(health.body, { ok: true });

  const agents = await api(base, '/api/agents');
  assert.equal(agents.status, 200);
  assert.ok(Array.isArray(agents.body));
  assert.equal(agents.body.length, 1);
  const a = agents.body[0];
  assert.equal(a.id, 'claude-code');
  assert.equal(a.displayName, 'Claude Code (fake)');
  assert.equal(a.available, true);
  assert.equal(a.version, '9.9.9');
  assert.equal(a.defaultPermission, 'default');
  assert.deepEqual(a.permissionProfiles.map((p) => p.id), ['default', 'full-access']);
  assert.equal(a.permissionProfiles[0].isSandbox, false);
  assert.equal(typeof a.permissionProfiles[0].label, 'string');
  assert.equal(typeof a.permissionProfiles[0].description, 'string');
  // Compat: agents without a model list report a single default option + fallback source.
  assert.deepEqual(a.models, [{ value: null, displayName: '默认模型', isDefault: true }]);
  assert.equal(a.defaultModel, null);
  assert.equal(a.modelsSource, 'fallback');

  const html = await fetch(`${base}/`);
  assert.equal(html.status, 200);
  assert.match(await html.text(), /<html|<!doctype/i);
});

test('web: projects CRUD via API', async (t) => {
  const dataDir = makeTempDir(t, 'baton-web-data-');
  const dirA = makeTempDir(t, 'baton-proj-');
  const adapter = makeRouterAdapter(t);
  const { base } = await startServer(t, { dataDir, adapter });

  const empty = await api(base, '/api/projects');
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body, { projects: [] });

  const created = await api(base, '/api/projects', { method: 'POST', body: { dir: dirA, name: 'Alpha' } });
  assert.equal(created.status, 201);
  assert.equal(created.body.name, 'Alpha');
  assert.equal(created.body.dir, path.resolve(dirA));
  assert.equal(created.body.defaultAgent, 'claude-code');

  const dup = await api(base, '/api/projects', { method: 'POST', body: { dir: dirA } });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.code, 'PROJECT_EXISTS');
  assert.equal(dup.body.existingId, created.body.id);

  const bad = await api(base, '/api/projects', { method: 'POST', body: { dir: path.join(dirA, 'nope') } });
  assert.equal(bad.status, 400);
  const missing = await api(base, '/api/projects', { method: 'POST', body: {} });
  assert.equal(missing.status, 400);

  const list = await api(base, '/api/projects');
  assert.equal(list.status, 200);
  assert.equal(list.body.projects.length, 1);
  assert.equal(list.body.projects[0].id, created.body.id);
});

test('web: POST /api/runs by projectId E2E (SSE live, summary, patch, actions)', async (t) => {
  const dataDir = makeTempDir(t, 'baton-web-data-');
  const dirA = makeTempDir(t, 'baton-proj-');
  const adapter = makeRouterAdapter(t);
  const { base } = await startServer(t, { dataDir, adapter });

  const project = (await api(base, '/api/projects', { method: 'POST', body: { dir: dirA } })).body;
  const created = await api(base, '/api/runs', { method: 'POST', body: { projectId: project.id, goal: 'do the thing' } });
  assert.equal(created.status, 201);
  assert.match(created.body.runId, /^run_/);
  const runId = created.body.runId;

  const sse = await collectSse(`${base}/api/runs/${runId}/events`);
  assert.equal(sse.status, 200);
  assert.ok(sse.events.length >= 6);
  assert.equal(sse.events[0].type, 'run.queued');
  assert.deepEqual(sse.events[0].payload.task.agent, { id: 'claude-code' });
  assert.equal(sse.events[0].payload.projectId, project.id);
  assert.ok(sse.events.some((e) => e.type === 'agent.session' && e.payload.sessionId === 'sess-web-1'));
  assert.ok(sse.events.some((e) => e.type === 'workspace.changed'));
  assert.equal(sse.events.at(-1).type, 'run.finished');
  assert.ok(sse.summary);
  assert.equal(sse.summary.status, 'succeeded');
  assert.equal(sse.summary.finalText, 'web done');
  assert.equal(sse.summary.projectId, project.id);
  assert.equal(sse.summary.agent.sessionId, 'sess-web-1');
  assert.equal(sse.summary.filesChanged[0].path, 'out.txt');
  assert.equal(sse.summary.commands[0].command, 'echo hi');
  assert.equal(sse.summary.commands[0].exitCode, 0);

  const summary = await api(base, `/api/runs/${runId}`);
  assert.equal(summary.status, 200);
  assert.equal(summary.body.status, 'succeeded');
  assert.equal(summary.body.goal, 'do the thing');

  const patch = await fetch(`${base}/api/runs/${runId}/patch`);
  assert.equal(patch.status, 200);
  assert.match(await patch.text(), /out\.txt/);

  const beforeActions = await api(base, `/api/runs/${runId}/actions`);
  assert.deepEqual(beforeActions.body.actions, []);

  const exportPatch = await api(base, `/api/runs/${runId}/actions`, { method: 'POST', body: { type: 'export_patch' } });
  assert.equal(exportPatch.status, 201);
  assert.equal(exportPatch.body.action.type, 'export_patch');
  assert.equal(exportPatch.body.action.payload.patchSha256, sse.summary.workspaceChanged.patchSha256);
  assert.deepEqual(exportPatch.body.action.payload.files, [{ path: 'out.txt', change: 'added' }]);

  const verifyRerun = await api(base, `/api/runs/${runId}/actions`, { method: 'POST', body: { type: 'verify_rerun' } });
  assert.equal(verifyRerun.status, 400);

  const markDone = await api(base, `/api/runs/${runId}/actions`, { method: 'POST', body: { type: 'mark_done', payload: { note: 'ok' } } });
  assert.equal(markDone.status, 201);

  const afterActions = await api(base, `/api/runs/${runId}/actions`);
  assert.equal(afterActions.body.actions.length, 2);

  // ?after= filters replayed SSE events.
  const after = await collectSse(`${base}/api/runs/${runId}/events?after=${sse.events.length - 2}`);
  assert.equal(after.events.length, 2);
  assert.equal(after.summary.status, 'succeeded');

  // History after server restart (disk-only path): new server instance, same dataDir.
  await new Promise((r) => setTimeout(r, 20));
  const second = await startServer(t, { dataDir, adapter });
  const history = await collectSse(`${second.base}/api/runs/${runId}/events`);
  assert.ok(history.events.length >= 6);
  assert.equal(history.events[0].type, 'run.queued');
  assert.equal(history.summary.status, 'succeeded');
  await second.close();

  // No projectId -> no lock leak, lists by projectId filter.
  const listed = await api(base, `/api/runs?projectId=${encodeURIComponent(project.id)}`);
  assert.equal(listed.status, 200);
  assert.equal(listed.body.runs.length, 1);
  assert.equal(listed.body.runs[0].runId, runId);
});

test('web: POST /api/runs validation errors', async (t) => {
  const dataDir = makeTempDir(t, 'baton-web-data-');
  const dirA = makeTempDir(t, 'baton-proj-');
  const adapter = makeRouterAdapter(t);
  const { base } = await startServer(t, { dataDir, adapter });

  const cases = [
    [{ dir: dirA }, 400],
    [{ dir: dirA, goal: 'x', agent: 'codex' }, 400],
    [{ dir: dirA, goal: 'x', permission: 'workspace-write' }, 400],
    [{ dir: path.join(dirA, 'missing'), goal: 'x' }, 400],
    [{ projectId: 'prj_missing', goal: 'x' }, 404],
    [{ goal: 'x' }, 400],
  ];
  for (const [body, status] of cases) {
    const r = await api(base, '/api/runs', { method: 'POST', body });
    assert.equal(r.status, status, JSON.stringify(body));
  }
  const badAgent = await api(base, '/api/runs', { method: 'POST', body: { dir: dirA, goal: 'x', agent: 'codex' } });
  assert.equal(badAgent.body.code, 'INVALID_AGENT');
  const badPerm = await api(base, '/api/runs', { method: 'POST', body: { dir: dirA, goal: 'x', permission: 'workspace-write' } });
  assert.equal(badPerm.body.code, 'INVALID_PERMISSION');
});

test('web: PROJECT_BUSY 409 for same dir, parallel dirs allowed, lock released after cancel/terminal', async (t) => {
  const dataDir = makeTempDir(t, 'baton-web-data-');
  const dirA = makeTempDir(t, 'baton-proj-a-');
  const dirB = makeTempDir(t, 'baton-proj-b-');
  const adapter = makeRouterAdapter(t);
  const { base } = await startServer(t, { dataDir, adapter });

  const projA = (await api(base, '/api/projects', { method: 'POST', body: { dir: dirA } })).body;
  const projB = (await api(base, '/api/projects', { method: 'POST', body: { dir: dirB } })).body;

  const slow = await api(base, '/api/runs', { method: 'POST', body: { projectId: projA.id, goal: 'slow job' } });
  assert.equal(slow.status, 201);
  const slowRunId = slow.body.runId;

  // Wait until the slow run is actually running.
  await waitFor(
    async () => {
      const r = await api(base, `/api/runs/${slowRunId}`);
      return r.status === 200 && r.body.status === 'running';
    },
    { label: 'slow run running' },
  );

  // Same project dir -> 409 PROJECT_BUSY (by projectId and by raw dir).
  const busy = await api(base, '/api/runs', { method: 'POST', body: { projectId: projA.id, goal: 'second' } });
  assert.equal(busy.status, 409);
  assert.equal(busy.body.code, 'PROJECT_BUSY');
  assert.equal(busy.body.activeRunId, slowRunId);
  const busyByDir = await api(base, '/api/runs', { method: 'POST', body: { dir: dirA, goal: 'second' } });
  assert.equal(busyByDir.status, 409);
  assert.equal(busyByDir.body.activeRunId, slowRunId);

  // Actions are rejected while the run is not terminal.
  const earlyAction = await api(base, `/api/runs/${slowRunId}/actions`, { method: 'POST', body: { type: 'mark_done' } });
  assert.equal(earlyAction.status, 409);
  assert.equal(earlyAction.body.code, 'RUN_NOT_TERMINAL');

  // A different project directory runs in parallel and finishes while A is still active.
  const fast = await api(base, '/api/runs', { method: 'POST', body: { projectId: projB.id, goal: 'fast job' } });
  assert.equal(fast.status, 201);
  const fastDone = await waitTerminal(base, fast.body.runId);
  assert.equal(fastDone.status, 'succeeded');
  const stillRunning = await api(base, `/api/runs/${slowRunId}`);
  assert.equal(stillRunning.body.status, 'running');

  // Cancel the slow run -> lock released -> new run in A accepted.
  const cancel = await api(base, `/api/runs/${slowRunId}/cancel`, { method: 'POST' });
  assert.equal(cancel.status, 202);
  assert.equal(cancel.body.cancelled, true);
  const cancelled = await waitTerminal(base, slowRunId);
  assert.equal(cancelled.status, 'cancelled');

  const next = await api(base, '/api/runs', { method: 'POST', body: { projectId: projA.id, goal: 'after cancel' } });
  assert.equal(next.status, 201);
  const nextDone = await waitTerminal(base, next.body.runId);
  assert.equal(nextDone.status, 'succeeded');
});

test('web: cancel during run -> SSE ends with run.cancelled summary and run.cancelled terminal event', async (t) => {
  const dataDir = makeTempDir(t, 'baton-web-data-');
  const dirA = makeTempDir(t, 'baton-proj-');
  const adapter = makeRouterAdapter(t);
  const { base } = await startServer(t, { dataDir, adapter });

  const created = await api(base, '/api/runs', { method: 'POST', body: { dir: dirA, goal: 'slow cancel me' } });
  assert.equal(created.status, 201);
  const runId = created.body.runId;

  const ssePromise = collectSse(`${base}/api/runs/${runId}/events`);
  await waitFor(
    async () => {
      const r = await api(base, `/api/runs/${runId}`);
      return r.status === 200 && r.body.status === 'running' && r.body.agent?.sessionId === 'sess-long-1';
    },
    { label: 'slow run running with session' },
  );
  const cancel = await api(base, `/api/runs/${runId}/cancel`, { method: 'POST' });
  assert.equal(cancel.status, 202);
  assert.deepEqual(cancel.body, { runId, status: 'cancelling', cancelled: true });

  const sse = await ssePromise;
  assert.equal(sse.summary.status, 'cancelled');
  assert.equal(sse.summary.cancelledReason, 'cancelled_by_user');
  assert.equal(sse.events.at(-1).type, 'run.cancelled');
  assert.equal(sse.events.at(-1).payload.reason, 'cancelled_by_user');

  const again = await api(base, `/api/runs/${runId}/cancel`, { method: 'POST' });
  assert.equal(again.status, 200);
  assert.equal(again.body.cancelled, false);
  assert.equal(again.body.status, 'cancelled');

  const missing = await api(base, '/api/runs/run_missing/cancel', { method: 'POST' });
  assert.equal(missing.status, 404);
});

function legacyEvents(runId, dir, goal) {
  const events = [
    {
      type: 'run.queued',
      payload: {
        task: { goal, inputs: [dir], context: {}, roles: { implementer: 'implementer', verifier: 'verifier' }, verify: { command: 'npm test' } },
        budget: { maxSteps: 20, maxMs: 600000, maxTokens: null },
        provider: { name: 'anthropic', model: 'claude-old' },
        workspace: { dir, baselineHead: null },
        origin: 'cli',
      },
    },
    { type: 'run.started', payload: {} },
    { type: 'step.started', payload: { step: 1 } },
    { type: 'step.finished', payload: { step: 1 } },
    { type: 'run.finished', payload: { finalText: 'legacy finished' } },
  ];
  return events.map((e, i) => ({
    v: 1,
    seq: i + 1,
    ts: new Date(Date.parse('2026-12-29T00:00:00.000Z') + i * 100).toISOString(),
    runId,
    type: e.type,
    payload: e.payload,
  }));
}

function writeLegacyRun(dataDir, runId, events) {
  const dir = path.join(dataDir, 'runs', runId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'events.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
}

test('web: legacy v0 logs are readable with legacy:true and grouped by workspace.dir / unassigned', async (t) => {
  const dataDir = makeTempDir(t, 'baton-web-data-');
  const projDir = makeTempDir(t, 'baton-proj-');
  const otherDir = makeTempDir(t, 'baton-other-');
  const adapter = makeRouterAdapter(t);
  const { base } = await startServer(t, { dataDir, adapter });

  const project = (await api(base, '/api/projects', { method: 'POST', body: { dir: projDir } })).body;
  writeLegacyRun(dataDir, 'run_legacy_match', legacyEvents('run_legacy_match', projDir, 'legacy matched'));
  writeLegacyRun(dataDir, 'run_legacy_other', legacyEvents('run_legacy_other', otherDir, 'legacy other'));

  const all = await api(base, '/api/runs');
  assert.equal(all.status, 200);
  const match = all.body.runs.find((r) => r.runId === 'run_legacy_match');
  const other = all.body.runs.find((r) => r.runId === 'run_legacy_other');
  assert.ok(match && other);
  assert.equal(match.legacy, true);
  assert.equal(match.status, 'succeeded');
  assert.equal(match.goal, 'legacy matched');
  assert.equal(match.projectId, project.id);
  assert.equal(match.assignedByDir, true);
  assert.equal(other.legacy, true);
  assert.equal(other.projectId, null);

  const byProject = await api(base, `/api/runs?projectId=${encodeURIComponent(project.id)}`);
  assert.deepEqual(byProject.body.runs.map((r) => r.runId), ['run_legacy_match']);
  const unassigned = await api(base, '/api/runs?projectId=unassigned');
  assert.deepEqual(unassigned.body.runs.map((r) => r.runId), ['run_legacy_other']);

  const one = await api(base, '/api/runs/run_legacy_match');
  assert.equal(one.status, 200);
  assert.equal(one.body.legacy, true);
  assert.equal(one.body.projectId, project.id);
  assert.equal(one.body.verifyCommand, 'npm test');
  assert.equal(one.body.finalText, 'legacy finished');

  const sse = await collectSse(`${base}/api/runs/run_legacy_match/events`);
  assert.equal(sse.events.length, 5);
  assert.equal(sse.summary.legacy, true);
  assert.equal(sse.summary.status, 'succeeded');
  // Legacy log file is untouched by reading.
  const onDisk = JSON.parse(fs.readFileSync(path.join(dataDir, 'runs', 'run_legacy_match', 'events.jsonl'), 'utf8').split('\n')[0]);
  assert.equal(onDisk.type, 'run.queued');
});

test('web: new run created with raw dir is attributed to a registered project by workspace.dir', async (t) => {
  const dataDir = makeTempDir(t, 'baton-web-data-');
  const dirA = makeTempDir(t, 'baton-proj-');
  const adapter = makeRouterAdapter(t);
  const { base } = await startServer(t, { dataDir, adapter });
  const project = (await api(base, '/api/projects', { method: 'POST', body: { dir: dirA } })).body;

  const created = await api(base, '/api/runs', { method: 'POST', body: { dir: dirA, goal: 'raw dir run' } });
  assert.equal(created.status, 201);
  const done = await waitTerminal(base, created.body.runId);
  assert.equal(done.status, 'succeeded');
  assert.equal(done.projectId, project.id); // attributed at read time by matching workspace.dir
  // The stored log itself was never rewritten with a projectId.
  const firstEvent = JSON.parse(
    fs.readFileSync(path.join(dataDir, 'runs', created.body.runId, 'events.jsonl'), 'utf8').split('\n')[0],
  );
  assert.equal(firstEvent.payload.projectId, undefined);

  const listed = await api(base, `/api/runs?projectId=${encodeURIComponent(project.id)}`);
  assert.equal(listed.body.runs.length, 1);
  assert.equal(listed.body.runs[0].runId, created.body.runId);
  assert.equal(listed.body.runs[0].projectId, project.id);
  assert.equal(listed.body.runs[0].assignedByDir, true);

  const one = await api(base, `/api/runs/${created.body.runId}`);
  assert.equal(one.body.projectId, project.id);
});
