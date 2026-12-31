import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { createWebServer } from '../src/web/server.js';
import { getSession, listSessions } from '../src/sessions.js';
import { readEvents } from '../src/events.js';
import { makeTempDir, waitFor } from './_helpers.js';

function makeFakeSessionAdapter(t) {
  const calls = [];
  const profiles = {
    default: { id: 'default', label: 'Edit files and run commands', description: 'desc', isSandbox: false },
    'read-only': { id: 'read-only', label: 'Read-only', description: 'ro desc', isSandbox: false },
    'full-access': { id: 'full-access', label: 'Full access (use with care)', description: 'risk', isSandbox: false },
  };
  const models = [
    { value: null, displayName: 'Default model', isDefault: true },
    { value: 'sonnet', displayName: 'Sonnet' },
    { value: 'opus', displayName: 'Opus' },
  ];
  const adapter = {
    id: 'claude-code',
    displayName: 'Claude Code (fake SDK)',
    permissionProfiles: profiles,
    models,
    detect: () => ({ available: true, version: '9.9.9' }),
    async runSession(opts) {
      calls.push({
        goal: opts.goal,
        cwd: opts.cwd,
        permission: opts.permission,
        model: opts.model,
        sessionId: opts.sessionId,
        resume: opts.resume,
      });
      const sid = opts.resume || opts.sessionId;
      opts.onSpawn?.({ pid: 4242, command: 'fake-claude', args: [] });
      opts.onEvent({ type: 'agent.session', payload: { sessionId: sid, model: 'fake-model' } });
      if (String(opts.goal).includes('slow')) {
        await new Promise((resolve) => {
          if (opts.signal?.aborted) return resolve();
          opts.signal?.addEventListener('abort', resolve, { once: true });
        });
        return {
          status: opts.signal?.aborted ? 'cancelled' : 'completed',
          isError: false,
          finalText: 'slow done',
          exitCode: 0,
          sessionId: sid,
          spawned: true,
          pid: 4242,
        };
      }
      if (String(opts.goal).includes('fail')) {
        return {
          status: 'failed',
          errorKind: 'AGENT_ERROR',
          error: 'fake boom',
          isError: true,
          finalText: null,
          exitCode: 1,
          sessionId: sid,
          spawned: true,
          pid: 4242,
        };
      }
      fs.writeFileSync(path.join(opts.cwd, 'turn.txt'), `goal:${opts.goal}\n`, 'utf8');
      opts.onEvent({
        type: 'agent.activity',
        payload: { kind: 'message', summary: 'done', detail: { text: `done: ${opts.goal}` } },
      });
      opts.onEvent({
        type: 'agent.activity',
        payload: {
          kind: 'command',
          summary: 'echo hi',
          detail: { command: 'echo hi', exitCode: 0, output: 'hi\n' },
        },
      });
      return {
        status: 'completed',
        isError: false,
        finalText: `done: ${opts.goal}`,
        exitCode: 0,
        sessionId: sid,
        spawned: true,
        pid: 4242,
      };
    },
  };
  return { adapter, calls };
}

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

function readMeta(dataDir, runId) {
  return JSON.parse(fs.readFileSync(path.join(dataDir, 'runs', runId, 'meta.json'), 'utf8'));
}

test('sessions API: create session (turn 1), list, detail, rename, resume (turn 2+), metadata + resume args', async (t) => {
  const dataDir = makeTempDir(t, 'loom-ses-web-data-');
  const projDir = makeTempDir(t, 'loom-ses-web-proj-');
  const { adapter, calls } = makeFakeSessionAdapter(t);
  const { base } = await startServer(t, { dataDir, adapter });

  const project = (await api(base, '/api/projects', { method: 'POST', body: { dir: projDir, name: 'Demo' } })).body;

  // Empty list
  const emptyList = await api(base, `/api/projects/${project.id}/sessions`);
  assert.equal(emptyList.status, 200);
  assert.deepEqual(emptyList.body, { sessions: [] });

  // Create session -> turn 1 starts
  const created = await api(base, `/api/projects/${project.id}/sessions`, {
    method: 'POST',
    body: { goal: '第一轮：创建 note.txt\n第二行说明', permission: 'default' },
  });
  assert.equal(created.status, 201);
  assert.match(created.body.sessionId, /^ses_\d{14}_[0-9a-f]{8}$/);
  assert.match(created.body.runId, /^run_/);
  assert.equal(created.body.turnIndex, 1);
  const { sessionId, runId: run1 } = created.body;

  // Immediately running: list/detail show running + activeRunId.
  const runningList = await api(base, `/api/projects/${project.id}/sessions`);
  assert.equal(runningList.body.sessions.length, 1);
  const listedRunning = runningList.body.sessions[0];
  assert.equal(listedRunning.id, sessionId);
  assert.equal(listedRunning.title, '第一轮：创建 note.txt');
  assert.equal(listedRunning.permission, 'default');
  assert.equal(listedRunning.agent, 'claude-code');

  const run1Done = await waitTerminal(base, run1);
  assert.equal(run1Done.status, 'succeeded');
  assert.equal(run1Done.sessionId, sessionId);
  assert.equal(run1Done.turnIndex, 1);
  assert.equal(run1Done.parentRunId, null);
  assert.equal(run1Done.resumeOf, null);
  assert.equal(run1Done.claudeSessionId, run1Done.agent.sessionId);
  assert.equal(run1Done.finalText, 'done: 第一轮：创建 note.txt\n第二行说明');

  // Session recorded claudeSessionId after success
  const sessionAfter1 = getSession(dataDir, sessionId);
  assert.equal(sessionAfter1.claudeSessionId, run1Done.agent.sessionId);
  assert.equal(sessionAfter1.turnCount, 1);
  assert.equal(sessionAfter1.lastStatus, 'succeeded');
  assert.deepEqual(sessionAfter1.runs, [run1]);

  // Turn 1 run artifacts: events + meta carry session/turn fields; SDK session id was LOOM-generated.
  const run1Events = readEvents(path.join(dataDir, 'runs', run1, 'events.jsonl'));
  assert.equal(run1Events[0].type, 'run.queued');
  assert.equal(run1Events[0].payload.sessionId, sessionId);
  assert.equal(run1Events[0].payload.turnIndex, 1);
  const run1Meta = readMeta(dataDir, run1);
  assert.equal(run1Meta.sessionId, sessionId);
  assert.equal(run1Meta.turnIndex, 1);
  assert.equal(run1Meta.parentRunId, null);
  assert.equal(run1Meta.claudeSessionId, run1Done.agent.sessionId);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].sessionId, run1Done.agent.sessionId);
  assert.match(run1Done.agent.sessionId, /^[0-9a-f-]{36}$/); // crypto.randomUUID()
  assert.equal(calls[0].resume, null);
  assert.equal(calls[0].cwd, projDir);

  // Detail with turns
  const detail1 = await api(base, `/api/sessions/${sessionId}`);
  assert.equal(detail1.status, 200);
  assert.equal(detail1.body.id, sessionId);
  assert.equal(detail1.body.resumable, true);
  assert.equal(detail1.body.running, false);
  assert.equal(detail1.body.lastStatus, 'succeeded');
  assert.equal(detail1.body.turns.length, 1);
  assert.equal(detail1.body.turns[0].turnIndex, 1);
  assert.equal(detail1.body.turns[0].runId, run1);
  assert.equal(detail1.body.turns[0].goal, '第一轮：创建 note.txt\n第二行说明');
  assert.equal(detail1.body.turns[0].status, 'succeeded');
  assert.equal(detail1.body.turns[0].finalText, 'done: 第一轮：创建 note.txt\n第二行说明');
  assert.equal(detail1.body.turns[0].filesChanged, 1);
  assert.equal(detail1.body.turns[0].commandsCount, 1);
  assert.equal(typeof detail1.body.turns[0].durationMs, 'number');

  // Turn 2: resume
  const turn2 = await api(base, `/api/sessions/${sessionId}/turns`, {
    method: 'POST',
    body: { goal: '第二轮：刚才你改了什么文件？' },
  });
  assert.equal(turn2.status, 201);
  assert.equal(turn2.body.turnIndex, 2);
  assert.equal(turn2.body.sessionId, sessionId);
  const run2 = turn2.body.runId;
  const run2Done = await waitTerminal(base, run2);
  assert.equal(run2Done.status, 'succeeded');
  assert.equal(run2Done.sessionId, sessionId);
  assert.equal(run2Done.turnIndex, 2);
  assert.equal(run2Done.parentRunId, run1);
  assert.deepEqual(run2Done.resumeOf, { sessionId: run1Done.agent.sessionId, parentRunId: run1 });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].resume, run1Done.agent.sessionId);
  assert.equal(calls[1].sessionId, run1Done.agent.sessionId);
  assert.equal(calls[1].permission, 'default');
  assert.equal(calls[1].cwd, projDir);
  const run2Events = readEvents(path.join(dataDir, 'runs', run2, 'events.jsonl'));
  assert.equal(run2Events[0].payload.sessionId, sessionId);
  assert.equal(run2Events[0].payload.turnIndex, 2);
  assert.equal(run2Events[0].payload.parentRunId, run1);
  assert.deepEqual(run2Events[0].payload.resumeOf, { sessionId: run1Done.agent.sessionId, parentRunId: run1 });
  const run2Meta = readMeta(dataDir, run2);
  assert.equal(run2Meta.sessionId, sessionId);
  assert.equal(run2Meta.turnIndex, 2);
  assert.equal(run2Meta.parentRunId, run1);
  assert.equal(run2Meta.claudeSessionId, run1Done.agent.sessionId);

  const detail2 = await api(base, `/api/sessions/${sessionId}`);
  assert.equal(detail2.body.turns.length, 2);
  assert.equal(detail2.body.turnCount, 2);
  assert.equal(detail2.body.turns[1].turnIndex, 2);
  assert.equal(detail2.body.turns[1].goal, '第二轮：刚才你改了什么文件？');
  assert.equal(detail2.body.turns[1].status, 'succeeded');
  assert.deepEqual(detail2.body.turns[1].resumeOf, { sessionId: run1Done.agent.sessionId, parentRunId: run1 });

  // Rename
  const patched = await api(base, `/api/sessions/${sessionId}`, { method: 'PATCH', body: { title: '  多轮会话  ' } });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.title, '多轮会话');
  assert.equal(getSession(dataDir, sessionId).title, '多轮会话');
  const badPatch = await api(base, `/api/sessions/${sessionId}`, { method: 'PATCH', body: { title: '   ' } });
  assert.equal(badPatch.status, 400);
  const badPatch2 = await api(base, `/api/sessions/${sessionId}`, { method: 'PATCH', body: { title: 5 } });
  assert.equal(badPatch2.status, 400);

  // List shows updated title/turnCount/status
  const listed = await api(base, `/api/projects/${project.id}/sessions`);
  assert.equal(listed.body.sessions.length, 1);
  assert.equal(listed.body.sessions[0].title, '多轮会话');
  assert.equal(listed.body.sessions[0].turnCount, 2);
  assert.equal(listed.body.sessions[0].lastStatus, 'succeeded');
  assert.equal(listed.body.sessions[0].running, false);

  // Per-turn patch endpoints still work
  const patch2 = await fetch(`${base}/api/runs/${run2}/patch`);
  assert.equal(patch2.status, 200);
  assert.ok((await patch2.text()).includes('turn.txt'));

  // Existing /api/runs?projectId lists both runs with sessionId/turnIndex
  const runsList = await api(base, `/api/runs?projectId=${encodeURIComponent(project.id)}`);
  const byId = new Map(runsList.body.runs.map((r) => [r.runId, r]));
  assert.equal(byId.get(run1).sessionId, sessionId);
  assert.equal(byId.get(run1).turnIndex, 1);
  assert.equal(byId.get(run2).sessionId, sessionId);
  assert.equal(byId.get(run2).turnIndex, 2);
});

test('sessions API: multiple sessions per project; busy 409 carries activeRunId + activeSessionId; stop works per turn', async (t) => {
  const dataDir = makeTempDir(t, 'loom-ses-web-data-');
  const projDir = makeTempDir(t, 'loom-ses-web-proj-');
  const { adapter } = makeFakeSessionAdapter(t);
  const { base } = await startServer(t, { dataDir, adapter });
  const project = (await api(base, '/api/projects', { method: 'POST', body: { dir: projDir } })).body;

  // Two sessions can exist under one project.
  const a = await api(base, `/api/projects/${project.id}/sessions`, { method: 'POST', body: { goal: '快速任务 A' } });
  assert.equal(a.status, 201);
  await waitTerminal(base, a.body.runId);
  const b = await api(base, `/api/projects/${project.id}/sessions`, { method: 'POST', body: { goal: '快速任务 B' } });
  assert.equal(b.status, 201);
  await waitTerminal(base, b.body.runId);
  const list = await api(base, `/api/projects/${project.id}/sessions`);
  assert.equal(list.body.sessions.length, 2);

  // Start a slow turn in session A -> project busy; creating a new session or a turn in B returns PROJECT_BUSY with both ids.
  const slow = await api(base, `/api/sessions/${a.body.sessionId}/turns`, { method: 'POST', body: { goal: 'slow job' } });
  assert.equal(slow.status, 201);
  await waitFor(
    async () => {
      const r = await api(base, `/api/runs/${slow.body.runId}`);
      return r.status === 200 && r.body.status === 'running';
    },
    { label: 'slow turn running' },
  );

  const busyNewSession = await api(base, `/api/projects/${project.id}/sessions`, { method: 'POST', body: { goal: 'x' } });
  assert.equal(busyNewSession.status, 409);
  assert.equal(busyNewSession.body.code, 'PROJECT_BUSY');
  assert.equal(busyNewSession.body.activeRunId, slow.body.runId);
  assert.equal(busyNewSession.body.activeSessionId, a.body.sessionId);

  const busyTurn = await api(base, `/api/sessions/${b.body.sessionId}/turns`, { method: 'POST', body: { goal: 'y' } });
  assert.equal(busyTurn.status, 409);
  assert.equal(busyTurn.body.code, 'PROJECT_BUSY');
  assert.equal(busyTurn.body.activeRunId, slow.body.runId);
  assert.equal(busyTurn.body.activeSessionId, a.body.sessionId);

  // Busy did not create an extra session or run.
  assert.equal(listSessions(dataDir, { projectId: project.id }).length, 2);

  const detailRunning = await api(base, `/api/sessions/${a.body.sessionId}`);
  assert.equal(detailRunning.body.running, true);
  assert.equal(detailRunning.body.activeRunId, slow.body.runId);
  assert.equal(detailRunning.body.lastStatus, 'running');
  assert.equal(detailRunning.body.turns.at(-1).status, 'running');
  assert.equal(detailRunning.body.turns.at(-1).active, true);

  // Standalone POST /api/runs is still busy too (same project dir lock).
  const legacyBusy = await api(base, '/api/runs', { method: 'POST', body: { projectId: project.id, goal: 'legacy while busy' } });
  assert.equal(legacyBusy.status, 409);
  assert.equal(legacyBusy.body.code, 'PROJECT_BUSY');
  assert.equal(legacyBusy.body.activeRunId, slow.body.runId);
  assert.equal(legacyBusy.body.activeSessionId, a.body.sessionId);

  // Stop the slow turn -> cancelled, lock released, session resumable again (claudeSessionId kept from earlier).
  const cancel = await api(base, `/api/runs/${slow.body.runId}/cancel`, { method: 'POST' });
  assert.equal(cancel.status, 202);
  const cancelled = await waitTerminal(base, slow.body.runId);
  assert.equal(cancelled.status, 'cancelled');
  const afterCancel = await api(base, `/api/sessions/${a.body.sessionId}`);
  assert.equal(afterCancel.body.running, false);
  assert.equal(afterCancel.body.lastStatus, 'cancelled');
  assert.equal(afterCancel.body.resumable, true);
  assert.equal(afterCancel.body.turns.at(-1).status, 'cancelled');

  // Now another turn in B can start.
  const ok = await api(base, `/api/sessions/${b.body.sessionId}/turns`, { method: 'POST', body: { goal: 'after cancel' } });
  assert.equal(ok.status, 201);
  const okDone = await waitTerminal(base, ok.body.runId);
  assert.equal(okDone.status, 'succeeded');
});

test('sessions API: first turn failure -> no claudeSessionId -> 409 SESSION_NOT_RESUMABLE; validation errors', async (t) => {
  const dataDir = makeTempDir(t, 'loom-ses-web-data-');
  const projDir = makeTempDir(t, 'loom-ses-web-proj-');
  const { adapter } = makeFakeSessionAdapter(t);
  const { base } = await startServer(t, { dataDir, adapter });
  const project = (await api(base, '/api/projects', { method: 'POST', body: { dir: projDir } })).body;

  const failed = await api(base, `/api/projects/${project.id}/sessions`, {
    method: 'POST',
    body: { goal: 'please fail' },
  });
  assert.equal(failed.status, 201);
  const failedDone = await waitTerminal(base, failed.body.runId);
  assert.equal(failedDone.status, 'failed');
  const session = getSession(dataDir, failed.body.sessionId);
  assert.equal(session.claudeSessionId, null);
  assert.equal(session.lastStatus, 'failed');
  const detail = await api(base, `/api/sessions/${failed.body.sessionId}`);
  assert.equal(detail.body.resumable, false);
  assert.equal(detail.body.turns[0].status, 'failed');

  const notResumable = await api(base, `/api/sessions/${failed.body.sessionId}/turns`, {
    method: 'POST',
    body: { goal: 'continue?' },
  });
  assert.equal(notResumable.status, 409);
  assert.equal(notResumable.body.code, 'SESSION_NOT_RESUMABLE');

  // Validation
  const missingProject = await api(base, '/api/projects/prj_missing/sessions', { method: 'POST', body: { goal: 'x' } });
  assert.equal(missingProject.status, 404);
  assert.equal(missingProject.body.code, 'PROJECT_NOT_FOUND');
  const missingList = await api(base, '/api/projects/prj_missing/sessions');
  assert.equal(missingList.status, 404);

  const noGoal = await api(base, `/api/projects/${project.id}/sessions`, { method: 'POST', body: {} });
  assert.equal(noGoal.status, 400);
  const badAgent = await api(base, `/api/projects/${project.id}/sessions`, { method: 'POST', body: { goal: 'x', agent: 'codex' } });
  assert.equal(badAgent.status, 400);
  assert.equal(badAgent.body.code, 'INVALID_AGENT');
  const badPerm = await api(base, `/api/projects/${project.id}/sessions`, { method: 'POST', body: { goal: 'x', permission: 'workspace-write' } });
  assert.equal(badPerm.status, 400);
  assert.equal(badPerm.body.code, 'INVALID_PERMISSION');

  const missingSession = await api(base, '/api/sessions/ses_20260101000000_deadbeef');
  assert.equal(missingSession.status, 404);
  assert.equal(missingSession.body.code, 'SESSION_NOT_FOUND');
  const invalidId = await api(base, '/api/sessions/not-a-session');
  assert.equal(invalidId.status, 400);
  const missingTurnSession = await api(base, '/api/sessions/ses_20260101000000_deadbeef/turns', { method: 'POST', body: { goal: 'x' } });
  assert.equal(missingTurnSession.status, 404);
  const turnNoGoal = await api(base, `/api/sessions/${failed.body.sessionId}/turns`, { method: 'POST', body: { goal: '  ' } });
  assert.equal(turnNoGoal.status, 400);
  const patchMissing = await api(base, '/api/sessions/ses_20260101000000_deadbeef', { method: 'PATCH', body: { title: 'x' } });
  assert.equal(patchMissing.status, 404);

  // Standalone POST /api/runs stays a single run NOT attached to any session (compat).
  const standalone = await api(base, '/api/runs', { method: 'POST', body: { projectId: project.id, goal: 'standalone run' } });
  assert.equal(standalone.status, 201);
  await waitTerminal(base, standalone.body.runId);
  assert.equal(listSessions(dataDir, { projectId: project.id }).length, 1);
});

test('sessions API: agents models shape; session/turns model validation, persistence, inherit/override + PATCH', async (t) => {
  const dataDir = makeTempDir(t, 'loom-ses-web-data-');
  const projDir = makeTempDir(t, 'loom-ses-web-proj-');
  const { adapter, calls } = makeFakeSessionAdapter(t);
  const { base } = await startServer(t, { dataDir, adapter });
  const project = (await api(base, '/api/projects', { method: 'POST', body: { dir: projDir } })).body;

  // /api/agents carries models + defaultModel + modelsSource, compat fields kept.
  const agents = await api(base, '/api/agents');
  assert.equal(agents.status, 200);
  const a = agents.body[0];
  assert.equal(a.id, 'claude-code');
  assert.equal(a.available, true);
  assert.equal(a.defaultPermission, 'default');
  assert.deepEqual(a.models, [
    { value: null, displayName: 'Default model', isDefault: true },
    { value: 'sonnet', displayName: 'Sonnet' },
    { value: 'opus', displayName: 'Opus' },
  ]);
  assert.equal(a.defaultModel, null);
  assert.equal(a.modelsSource, 'fallback');
  assert.deepEqual(a.permissionProfiles.map((p) => p.id), ['default', 'read-only', 'full-access']);

  // Create session with explicit model -> persisted, passed to runSession + meta.
  const created = await api(base, `/api/projects/${project.id}/sessions`, {
    method: 'POST',
    body: { goal: 'model test', model: 'sonnet' },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.model, 'sonnet');
  const sid = created.body.sessionId;
  const run1 = created.body.runId;
  await waitTerminal(base, run1);
  assert.equal(calls[0].model, 'sonnet');
  const s1 = getSession(dataDir, sid);
  assert.equal(s1.model, 'sonnet');
  let meta = readMeta(dataDir, run1);
  assert.equal(meta.sessionModel, 'sonnet');
  assert.equal(meta.agent.requestedModel, 'sonnet');
  assert.equal(meta.agent.model, 'fake-model'); // init/agent.session supplies the actual model
  const detail = await api(base, `/api/sessions/${sid}`);
  assert.equal(detail.body.model, 'sonnet');

  // Turn without model inherits session.model.
  const turn2 = await api(base, `/api/sessions/${sid}/turns`, { method: 'POST', body: { goal: 'inherit model' } });
  assert.equal(turn2.status, 201);
  assert.equal(turn2.body.model, 'sonnet');
  await waitTerminal(base, turn2.body.runId);
  assert.equal(calls[1].model, 'sonnet');
  assert.equal(readMeta(dataDir, turn2.body.runId).agent.requestedModel, 'sonnet');

  // Turn with explicit model overrides + updates session.model for later turns.
  const turn3 = await api(base, `/api/sessions/${sid}/turns`, {
    method: 'POST',
    body: { goal: 'override model', model: 'opus' },
  });
  assert.equal(turn3.status, 201);
  assert.equal(turn3.body.model, 'opus');
  await waitTerminal(base, turn3.body.runId);
  assert.equal(calls[2].model, 'opus');
  assert.equal(getSession(dataDir, sid).model, 'opus');
  meta = readMeta(dataDir, turn3.body.runId);
  assert.equal(meta.sessionModel, 'opus');
  assert.equal(meta.agent.requestedModel, 'opus');
  const turn4 = await api(base, `/api/sessions/${sid}/turns`, { method: 'POST', body: { goal: 'after override' } });
  await waitTerminal(base, turn4.body.runId);
  assert.equal(calls[3].model, 'opus');

  // PATCH model only / title+model / model:null clears to default.
  const p1 = await api(base, `/api/sessions/${sid}`, { method: 'PATCH', body: { model: 'sonnet' } });
  assert.equal(p1.status, 200);
  assert.equal(p1.body.model, 'sonnet');
  assert.equal(p1.body.title, 'model test');
  const p2 = await api(base, `/api/sessions/${sid}`, { method: 'PATCH', body: { title: ' 新标题 ', model: 'haiku' } });
  assert.equal(p2.status, 200);
  assert.equal(p2.body.title, '新标题');
  assert.equal(p2.body.model, 'haiku');
  const p3 = await api(base, `/api/sessions/${sid}`, { method: 'PATCH', body: { model: null } });
  assert.equal(p3.status, 200);
  assert.equal(p3.body.model, null);
  assert.equal(getSession(dataDir, sid).model, null);
  // Next turn after clear uses agent default (no model passed to adapter).
  const turn5 = await api(base, `/api/sessions/${sid}/turns`, { method: 'POST', body: { goal: 'after clear' } });
  await waitTerminal(base, turn5.body.runId);
  assert.equal(calls[4].model, undefined);

  // Validation errors.
  for (const body of [{ goal: 'x', model: '' }, { goal: 'x', model: '   ' }, { goal: 'x', model: 5 }, { goal: 'x', model: 'm'.repeat(101) }]) {
    const bad = await api(base, `/api/projects/${project.id}/sessions`, { method: 'POST', body });
    assert.equal(bad.status, 400, JSON.stringify(body));
    assert.equal(bad.body.code, 'INVALID_MODEL');
  }
  const badPatch = await api(base, `/api/sessions/${sid}`, { method: 'PATCH', body: {} });
  assert.equal(badPatch.status, 400);
  const badPatchModel = await api(base, `/api/sessions/${sid}`, { method: 'PATCH', body: { model: 'm'.repeat(101) } });
  assert.equal(badPatchModel.status, 400);
  const badTurnModel = await api(base, `/api/sessions/${sid}/turns`, { method: 'POST', body: { goal: 'x', model: '' } });
  assert.equal(badTurnModel.status, 400);
  // Old permission ids still work alongside the new read-only tier.
  const ro = await api(base, `/api/projects/${project.id}/sessions`, {
    method: 'POST',
    body: { goal: 'read-only session', permission: 'read-only' },
  });
  assert.equal(ro.status, 201);
  await waitTerminal(base, ro.body.runId);
  assert.equal(calls.at(-1).permission, 'read-only');
});

test('GET /api/agents: models from adapter.listModels (sdk source) and fallback when it throws', async (t) => {
  const dataDir = makeTempDir(t, 'loom-agents-data-');
  const sdkAdapter = {
    id: 'claude-code',
    displayName: 'Claude Code (sdk models)',
    permissionProfiles: {
      default: { id: 'default', label: 'Edit files and run commands', description: 'd', isSandbox: false },
    },
    detect: () => ({ available: true, version: '1.0.0' }),
    listModels: async () => ({
      source: 'sdk',
      models: [
        { value: null, displayName: 'Default (recommended)', isDefault: true },
        { value: 'sonnet', displayName: 'Sonnet' },
      ],
    }),
    runSession: async () => ({ status: 'failed', isError: true, error: 'unused', finalText: null, exitCode: 1 }),
  };
  const fallbackAdapter = {
    id: 'other-agent',
    displayName: 'Other',
    permissionProfiles: { default: { id: 'default', label: 'x', description: 'y', isSandbox: false } },
    detect: () => ({ available: true }),
    listModels: async () => {
      throw new Error('probe failed');
    },
    runSession: async () => ({ status: 'failed', isError: true, error: 'unused', finalText: null, exitCode: 1 }),
  };
  const app = createWebServer({
    dataDir,
    agents: {
      listAgents: () => [sdkAdapter, fallbackAdapter],
      getAgent: (id) => (id === sdkAdapter.id ? sdkAdapter : id === fallbackAdapter.id ? fallbackAdapter : null),
    },
  });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => app.shutdown());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const res = await api(base, '/api/agents');
  assert.equal(res.status, 200);
  const byId = new Map(res.body.map((a) => [a.id, a]));
  const sdkAgent = byId.get('claude-code');
  assert.equal(sdkAgent.modelsSource, 'sdk');
  assert.deepEqual(sdkAgent.models, [
    { value: null, displayName: 'Default (recommended)', isDefault: true },
    { value: 'sonnet', displayName: 'Sonnet' },
  ]);
  assert.equal(sdkAgent.defaultModel, null);
  const fb = byId.get('other-agent');
  assert.equal(fb.modelsSource, 'fallback');
  assert.deepEqual(fb.models, [{ value: null, displayName: 'Default model', isDefault: true }]);
  assert.equal(fb.defaultModel, null);
});

test('sessions API: corrupt sessions.json surfaces 500 and never silently resets', async (t) => {
  const dataDir = makeTempDir(t, 'loom-ses-web-data-');
  const projDir = makeTempDir(t, 'loom-ses-web-proj-');
  const { adapter } = makeFakeSessionAdapter(t);
  const { base } = await startServer(t, { dataDir, adapter });
  const project = (await api(base, '/api/projects', { method: 'POST', body: { dir: projDir } })).body;
  fs.writeFileSync(path.join(dataDir, 'sessions.json'), '{broken', 'utf8');

  const list = await api(base, `/api/projects/${project.id}/sessions`);
  assert.equal(list.status, 500);
  assert.equal(list.body.code, 'SESSION_STORE_CORRUPT');
  const create = await api(base, `/api/projects/${project.id}/sessions`, { method: 'POST', body: { goal: 'x' } });
  assert.equal(create.status, 500);
  assert.equal(create.body.code, 'SESSION_STORE_CORRUPT');
  assert.equal(fs.readFileSync(path.join(dataDir, 'sessions.json'), 'utf8'), '{broken');
});
