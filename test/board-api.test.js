import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { createWebServer } from '../src/web/server.js';
import { addProject } from '../src/projects.js';
import { closeSession, createSession, getSession } from '../src/sessions.js';
import { makeTempDir, waitFor } from './_helpers.js';

const PERMISSION_PROFILES = {
  default: { id: 'default', label: 'Edit files and run commands', description: 'desc', isSandbox: false },
  'read-only': { id: 'read-only', label: 'Read-only', description: 'ro', isSandbox: false },
  'full-access': { id: 'full-access', label: 'Full access (use with care)', description: 'risk', isSandbox: false },
};

function createControllableAdapter({ model = 'fake-model' } = {}) {
  const controls = [];
  const adapter = {
    id: 'claude-code',
    displayName: 'Claude Code (fake)',
    permissionProfiles: PERMISSION_PROFILES,
    models: [{ value: null, displayName: 'Default model', isDefault: true }],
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
        finish: () => resolveDone(),
        finished,
      };
      controls.push(ctl);
      if (opts.signal) opts.signal.addEventListener('abort', () => resolveDone(), { once: true });
      opts.onSpawn?.({ pid: 4242, command: 'fake' });
      opts.onEvent({ type: 'agent.session', payload: { sessionId: opts.resume || opts.sessionId, model } });
      opts.onEvent({
        type: 'agent.activity',
        payload: {
          kind: 'status',
          summary: 'result: success',
          detail: { usage: { input_tokens: 1000, cache_read_input_tokens: 200, output_tokens: 50 } },
        },
      });
      opts.onEvent({
        type: 'agent.activity',
        payload: { kind: 'command', summary: 'echo hi', detail: { command: 'echo hi', exitCode: 0, output: 'hi\n' } },
      });
      await finished;
      const sessionId = opts.resume || opts.sessionId;
      if (opts.signal?.aborted) {
        return { status: 'cancelled', isError: false, finalText: null, exitCode: null, sessionId, spawned: true, pid: 4242 };
      }
      return { status: 'completed', isError: false, finalText: 'done', exitCode: 0, sessionId, spawned: true, pid: 4242 };
    },
  };
  return { adapter, controls };
}

async function startServer(t, { dataDir, adapters = [] }) {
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
  return { status: res.status, body: json, text, headers: res.headers };
}

const T0 = Date.UTC(2026, 11, 31, 12, 0, 0);
const at = (ms) => new Date(T0 + ms).toISOString();
const SESSION_ID = (suffix) => `ses_20261231120000_${suffix}`;

function writeSessions(dataDir, sessions) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(
    path.join(dataDir, 'sessions.json'),
    `${JSON.stringify({ version: 1, sessions }, null, 2)}\n`,
    'utf8',
  );
}

function makeSessionRecord({
  id,
  projectId,
  title,
  runs = [],
  closedAt = null,
  model = null,
  agent = 'claude-code',
  createdAt = at(0),
  updatedAt = at(0),
}) {
  return {
    id,
    projectId,
    title,
    agent,
    permission: 'default',
    model,
    claudeSessionId: null,
    closedAt,
    createdAt,
    updatedAt,
    turnCount: runs.length,
    lastStatus: null,
    runs,
  };
}

function writeRun(dataDir, runId, opts = {}) {
  const {
    projectId,
    projectDir,
    sessionId,
    goal = `Goal for ${runId}`,
    finalText = `Final for ${runId}`,
    status = 'succeeded',
    startedAtMs = T0 + 1000,
    durationMs = 2000,
    usage = null,
    model = null,
    turnIndex = 1,
    emitTerminal = true,
  } = opts;
  const dir = path.join(dataDir, 'runs', runId);
  fs.mkdirSync(dir, { recursive: true });
  const events = [];
  let seq = 0;
  const add = (type, payload, tsMs) => {
    seq += 1;
    events.push({ v: 1, seq, ts: new Date(tsMs).toISOString(), runId, type, payload });
  };
  add(
    'run.queued',
    {
      task: { goal, agent: { id: 'claude-code' }, permission: 'default' },
      workspace: { dir: projectDir },
      projectId,
      sessionId,
      turnIndex,
      origin: 'web',
    },
    startedAtMs - 200,
  );
  add('run.started', {}, startedAtMs);
  add('agent.launched', { agent: { id: 'claude-code', version: '1.0.0' }, permission: 'default' }, startedAtMs);
  if (model) add('agent.session', { sessionId: `agent-${runId}`, model }, startedAtMs);
  if (usage) {
    add(
      'agent.activity',
      { kind: 'status', summary: 'result: success', detail: { usage, finalText } },
      startedAtMs + Math.max(1, durationMs - 1),
    );
  }
  if (emitTerminal) {
    if (status === 'succeeded') {
      add('run.finished', { finalText, exitCode: 0 }, startedAtMs + durationMs);
    } else if (status === 'failed') {
      add('run.failed', { error: { message: 'boom', code: 'AGENT_ERROR', exitCode: 1 } }, startedAtMs + durationMs);
    } else if (status === 'cancelled') {
      add('run.cancelled', { reason: 'user-cancelled' }, startedAtMs + durationMs);
    }
  }
  fs.writeFileSync(
    path.join(dir, 'events.jsonl'),
    `${events.map((e) => JSON.stringify(e)).join('\n')}\n`,
    'utf8',
  );
  fs.writeFileSync(path.join(dir, 'meta.json'), `${JSON.stringify({ runId, goal, turnIndex }, null, 2)}\n`, 'utf8');
}

function buildBoardFixture(t) {
  const dataDir = makeTempDir(t, 'loom-board-data-');
  const dirA = makeTempDir(t, 'loom-board-pa-');
  const dirB = makeTempDir(t, 'loom-board-pb-');
  const projectA = addProject(dataDir, { dir: dirA, name: 'Alpha' });
  const projectB = addProject(dataDir, { dir: dirB, name: 'Beta' });

  const ids = {
    idle: SESSION_ID('idle01'),
    ok: SESSION_ID('ok0001'),
    failed: SESSION_ID('fail01'),
    cancelled: SESSION_ID('stop01'),
    incomplete: SESSION_ID('inc001'),
    closed: SESSION_ID('clsd01'),
    missing: SESSION_ID('miss01'),
  };
  const runIds = {
    ok: 'run_20261231120001_ok0001',
    failed: 'run_20261231120001_fail01',
    cancelled: 'run_20261231120001_stop01',
    incomplete: 'run_20261231120001_inc001',
    closed: 'run_20261231120001_clsd01',
    missing: 'run_20261231120001_miss01',
  };
  const SECRET_GOAL = 'SECRET_GOAL_SENTINEL_DO_NOT_LEAK';
  const SECRET_FINAL = 'SECRET_FINAL_SENTINEL_DO_NOT_LEAK';

  writeRun(dataDir, runIds.ok, {
    projectId: projectA.id,
    projectDir: dirA,
    sessionId: ids.ok,
    goal: `${SECRET_GOAL} ok`,
    finalText: `${SECRET_FINAL} ok`,
    status: 'succeeded',
    startedAtMs: T0 + 1000,
    durationMs: 5000,
    model: 'claude-opus-real',
    usage: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 4000, cache_creation_input_tokens: 500 },
    turnIndex: 1,
  });
  writeRun(dataDir, runIds.failed, {
    projectId: projectA.id,
    projectDir: dirA,
    sessionId: ids.failed,
    goal: `${SECRET_GOAL} failed`,
    finalText: `${SECRET_FINAL} failed`,
    status: 'failed',
    startedAtMs: T0 + 10_000,
    durationMs: 1500,
    turnIndex: 1,
  });
  writeRun(dataDir, runIds.cancelled, {
    projectId: projectA.id,
    projectDir: dirA,
    sessionId: ids.cancelled,
    status: 'cancelled',
    startedAtMs: T0 + 20_000,
    durationMs: 800,
    turnIndex: 1,
  });
  writeRun(dataDir, runIds.incomplete, {
    projectId: projectA.id,
    projectDir: dirA,
    sessionId: ids.incomplete,
    status: 'incomplete',
    startedAtMs: T0 + 30_000,
    durationMs: 200,
    emitTerminal: false,
    turnIndex: 1,
  });
  writeRun(dataDir, runIds.closed, {
    projectId: projectB.id,
    projectDir: dirB,
    sessionId: ids.closed,
    goal: `${SECRET_GOAL} closed`,
    status: 'succeeded',
    startedAtMs: T0 + 40_000,
    durationMs: 2000,
    usage: { input_tokens: 500, output_tokens: 50 },
    turnIndex: 1,
  });

  writeSessions(dataDir, [
    {
      ...makeSessionRecord({ id: ids.idle, projectId: projectA.id, title: 'Idle draft', runs: [], createdAt: at(100), updatedAt: at(100) }),
    },
    makeSessionRecord({
      id: ids.ok,
      projectId: projectA.id,
      title: 'Completed session',
      runs: [runIds.ok],
      createdAt: at(1000),
      updatedAt: at(6000),
    }),
    makeSessionRecord({
      id: ids.failed,
      projectId: projectA.id,
      title: 'Failed session',
      runs: [runIds.failed],
      createdAt: at(10_000),
      updatedAt: at(11_500),
    }),
    makeSessionRecord({
      id: ids.cancelled,
      projectId: projectA.id,
      title: 'Stopped session',
      runs: [runIds.cancelled],
      createdAt: at(20_000),
      updatedAt: at(20_800),
    }),
    makeSessionRecord({
      id: ids.incomplete,
      projectId: projectA.id,
      title: 'Incomplete session',
      runs: [runIds.incomplete],
      createdAt: at(30_000),
      updatedAt: at(30_200),
    }),
    makeSessionRecord({
      id: ids.closed,
      projectId: projectB.id,
      title: 'Closed session',
      runs: [runIds.closed],
      closedAt: at(50_000),
      createdAt: at(40_000),
      updatedAt: at(42_000),
    }),
    makeSessionRecord({
      id: ids.missing,
      projectId: projectB.id,
      title: 'Missing log session',
      runs: [runIds.missing],
      createdAt: at(60_000),
      updatedAt: at(61_000),
    }),
  ]);

  return { dataDir, projectA, projectB, dirA, dirB, ids, runIds, SECRET_GOAL, SECRET_FINAL };
}

test('board API: GET /api/board — state matrix, shape, tokens/elapsed, project filter, read-only, no goal leak', async (t) => {
  const fx = buildBoardFixture(t);
  const { base } = await startServer(t, { dataDir: fx.dataDir });

  const res = await api(base, '/api/board');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), null, 'no CORS headers');
  const board = res.body;
  assert.deepEqual(board.columns, ['active', 'idle', 'done', 'closed']);
  assert.equal(typeof board.generatedAt, 'string');
  assert.equal(board.cards.length, 7);
  assert.deepEqual(board.counts, { active: 0, idle: 1, done: 5, closed: 1 });
  assert.equal(board.total, 7);
  assert.equal(board.truncated, false);

  // No goal / final text / raw error message leaks.
  assert.equal(res.text.includes(fx.SECRET_GOAL), false, 'goal text must not appear on the board');
  assert.equal(res.text.includes(fx.SECRET_FINAL), false, 'final text must not appear on the board');
  assert.equal(res.text.includes('Goal for '), false);

  const byId = new Map(board.cards.map((c) => [c.sessionId, c]));
  for (const card of board.cards) {
    for (const key of [
      'sessionId',
      'projectId',
      'projectName',
      'title',
      'agentId',
      'agentDisplayName',
      'model',
      'permission',
      'state',
      'statusBadge',
      'lastRunId',
      'lastRunStatus',
      'errorCode',
      'lastActivity',
      'startedAt',
      'updatedAt',
      'createdAt',
      'turnCount',
      'closedAt',
      'cumulativeTokens',
      'elapsedMs',
    ]) {
      assert.ok(Object.prototype.hasOwnProperty.call(card, key), `card has ${key}`);
    }
  }

  const idle = byId.get(fx.ids.idle);
  assert.equal(idle.state, 'idle');
  assert.equal(idle.statusBadge, 'never_run');
  assert.equal(idle.projectName, 'Alpha');
  assert.equal(idle.cumulativeTokens, null);
  assert.equal(idle.elapsedMs, 0);
  assert.equal(idle.active, undefined);

  const ok = byId.get(fx.ids.ok);
  assert.equal(ok.state, 'done');
  assert.equal(ok.statusBadge, 'succeeded');
  assert.equal(ok.projectName, 'Alpha');
  assert.equal(ok.agentDisplayName, 'claude-code');
  assert.equal(ok.model, 'claude-opus-real', 'reported model is preferred over session.model');
  assert.equal(ok.permission, 'default');
  assert.equal(ok.lastRunId, fx.runIds.ok);
  assert.equal(ok.lastRunStatus, 'succeeded');
  assert.equal(ok.errorCode, null);
  assert.equal(ok.elapsedMs, 5000);
  assert.deepEqual(ok.cumulativeTokens, { input: 1000, output: 100, total: 5600 });
  assert.equal(ok.turnCount, 1);
  assert.equal(ok.closedAt, null);
  assert.equal(ok.lastActivity.ts, at(6000));
  assert.equal(ok.active, undefined);

  const failed = byId.get(fx.ids.failed);
  assert.equal(failed.state, 'done');
  assert.equal(failed.statusBadge, 'failed');
  assert.equal(failed.errorCode, 'AGENT_ERROR');
  assert.equal(failed.cumulativeTokens, null);
  assert.equal(failed.elapsedMs, 1500);

  const cancelled = byId.get(fx.ids.cancelled);
  assert.equal(cancelled.state, 'done');
  assert.equal(cancelled.statusBadge, 'cancelled');

  const incomplete = byId.get(fx.ids.incomplete);
  assert.equal(incomplete.state, 'done');
  assert.equal(incomplete.statusBadge, 'incomplete');

  const missing = byId.get(fx.ids.missing);
  assert.equal(missing.state, 'done');
  assert.equal(missing.statusBadge, 'incomplete');
  assert.equal(missing.lastRunStatus, 'missing');

  const closed = byId.get(fx.ids.closed);
  assert.equal(closed.state, 'closed');
  assert.equal(closed.statusBadge, 'succeeded');
  assert.equal(closed.closedAt, at(50_000));
  assert.equal(closed.lastActivity.ts, at(50_000), 'lastActivity includes the close timestamp');
  assert.deepEqual(closed.cumulativeTokens, { input: 500, output: 50, total: 550 });

  // Project filter.
  const onlyA = await api(base, `/api/board?projectId=${encodeURIComponent(fx.projectA.id)}`);
  assert.equal(onlyA.status, 200);
  assert.equal(onlyA.body.cards.length, 5);
  assert.ok(onlyA.body.cards.every((c) => c.projectId === fx.projectA.id));
  assert.deepEqual(onlyA.body.counts, { active: 0, idle: 1, done: 4, closed: 0 });
  const onlyB = await api(base, `/api/board?projectId=${encodeURIComponent(fx.projectB.id)}`);
  assert.equal(onlyB.body.cards.length, 2);
  assert.deepEqual(onlyB.body.counts, { active: 0, idle: 0, done: 1, closed: 1 });
  const none = await api(base, '/api/board?projectId=prj_nope');
  assert.equal(none.status, 200);
  assert.equal(none.body.cards.length, 0);
  assert.deepEqual(none.body.counts, { active: 0, idle: 0, done: 0, closed: 0 });

  // Read-only.
  const post = await api(base, '/api/board', { method: 'POST', body: {} });
  assert.equal(post.status, 405);
  assert.equal(post.body.code, 'METHOD_NOT_ALLOWED');

  // Run summary cache invalidates when events.jsonl changes (rewrite incomplete -> succeeded).
  writeRun(fx.dataDir, fx.runIds.incomplete, {
    projectId: fx.projectA.id,
    projectDir: fx.dirA,
    sessionId: fx.ids.incomplete,
    status: 'succeeded',
    startedAtMs: T0 + 30_000,
    durationMs: 900,
    usage: { input_tokens: 10, output_tokens: 2 },
    turnIndex: 1,
  });
  const updated = await api(base, '/api/board');
  const nowOk = updated.body.cards.find((c) => c.sessionId === fx.ids.incomplete);
  assert.equal(nowOk.state, 'done');
  assert.equal(nowOk.statusBadge, 'succeeded');
  assert.equal(nowOk.elapsedMs, 900);

  // Session detail / project list expose closedAt.
  const detail = await api(base, `/api/sessions/${fx.ids.closed}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.closedAt, at(50_000));
  const list = await api(base, `/api/projects/${fx.projectB.id}/sessions`);
  const listedClosed = list.body.sessions.find((s) => s.id === fx.ids.closed);
  assert.equal(listedClosed.closedAt, at(50_000));
});

test('board API: active card, Stop and close (D3), Reopen, idempotency and errors', async (t) => {
  const dataDir = makeTempDir(t, 'loom-board-active-');
  const projectDir = makeTempDir(t, 'loom-board-active-proj-');
  const project = addProject(dataDir, { dir: projectDir, name: 'Active Demo' });
  const { adapter, controls } = createControllableAdapter();
  const { base } = await startServer(t, { dataDir, adapters: [adapter] });

  const created = await api(base, `/api/projects/${project.id}/sessions`, {
    method: 'POST',
    body: { goal: 'Active demo run\nSECRET_ACTIVE_GOAL_DO_NOT_LEAK more detail', permission: 'default' },
  });
  assert.equal(created.status, 201);
  const { sessionId, runId } = created.body;

  await waitFor(() => controls.length === 1, { label: 'adapter started' });
  // Let the runner publish the activity events before asserting.
  await waitFor(
    async () => {
      const res = await api(base, '/api/board');
      const card = res.body.cards.find((c) => c.sessionId === sessionId);
      return card && card.state === 'active' && card.active?.currentActivity ? res : null;
    },
    { label: 'active card visible' },
  );

  const activeRes = await api(base, '/api/board');
  assert.equal(activeRes.text.includes('SECRET_ACTIVE_GOAL_DO_NOT_LEAK'), false, 'active goal text never appears on the board');
  const activeCard = activeRes.body.cards.find((c) => c.sessionId === sessionId);
  assert.equal(activeCard.state, 'active');
  assert.equal(activeCard.statusBadge, 'running');
  assert.equal(activeCard.active.runId, runId);
  assert.equal(typeof activeCard.active.startedAt, 'string');
  assert.equal(activeCard.active.currentActivity.summary, 'Running command…');
  assert.equal(activeCard.active.lastRequestContextTokens, 1200, 'input + cache read of the active request');
  assert.equal(activeCard.cumulativeTokens, null, 'active turn is not counted as finished-token cumulative');
  assert.equal(activeCard.model, 'fake-model');
  assert.equal(activeCard.lastRunStatus, 'running');
  assert.deepEqual(activeRes.body.counts, { active: 1, idle: 0, done: 0, closed: 0 });

  // Running section predicate agrees with board Active.
  const running = await api(base, '/api/active-runs');
  assert.ok(running.body.runs.some((r) => r.runId === runId && r.sessionId === sessionId));

  // Close without stop is refused.
  const refused = await api(base, `/api/sessions/${sessionId}/close`, { method: 'POST', body: {} });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, 'SESSION_RUNNING');
  assert.equal(refused.body.activeRunId, runId);
  const stillActive = await api(base, '/api/board');
  assert.equal(stillActive.body.cards.find((c) => c.sessionId === sessionId).state, 'active');

  // Stop and close: cancels the active run and sets closedAt.
  const closedRes = await api(base, `/api/sessions/${sessionId}/close`, { method: 'POST', body: { stop: true } });
  assert.equal(closedRes.status, 200);
  assert.equal(closedRes.body.closing, true);
  assert.equal(closedRes.body.activeRunId, runId);
  assert.equal(typeof closedRes.body.session.closedAt, 'string');
  assert.ok(closedRes.body.session.closedAt.length > 0);

  const afterClose = await api(base, '/api/board');
  const closedCard = afterClose.body.cards.find((c) => c.sessionId === sessionId);
  assert.equal(closedCard.state, 'closed');
  assert.equal(closedCard.closedAt, closedRes.body.session.closedAt);
  assert.equal(closedCard.active, undefined);

  // Run ends as cancelled (Stopped) and keeps its recorded events.
  const summary = await waitFor(
    async () => {
      const r = await api(base, `/api/runs/${runId}`);
      return r.status === 200 && r.body.status === 'cancelled' ? r.body : null;
    },
    { label: 'cancelled run summary' },
  );
  assert.equal(summary.status, 'cancelled');
  assert.ok(fs.existsSync(path.join(dataDir, 'runs', runId, 'events.jsonl')), 'partial run events are kept');
  const eventsText = fs.readFileSync(path.join(dataDir, 'runs', runId, 'events.jsonl'), 'utf8');
  assert.ok(eventsText.includes('run.cancelled'));

  await waitFor(
    async () => {
      const res = await api(base, '/api/board');
      const card = res.body.cards.find((c) => c.sessionId === sessionId);
      return card && card.state === 'closed' && card.statusBadge === 'cancelled' && card.lastRunStatus === 'cancelled'
        ? card
        : null;
    },
    { label: 'closed card with stopped outcome' },
  );
  const runningAfter = await api(base, '/api/active-runs');
  assert.equal(runningAfter.body.runs.some((r) => r.runId === runId), false, 'stopped run leaves the Running section');

  // Reopen derives Done · Stopped (same outcome badge).
  const reopened = await api(base, `/api/sessions/${sessionId}/reopen`, { method: 'POST', body: {} });
  assert.equal(reopened.status, 200);
  assert.equal(reopened.body.session.closedAt, null);
  const boardReopened = await api(base, '/api/board');
  const doneCard = boardReopened.body.cards.find((c) => c.sessionId === sessionId);
  assert.equal(doneCard.state, 'done');
  assert.equal(doneCard.statusBadge, 'cancelled');
  assert.equal(doneCard.lastRunStatus, 'cancelled');
  assert.equal(doneCard.active, undefined);
  // Reopen is idempotent.
  const reopenedAgain = await api(base, `/api/sessions/${sessionId}/reopen`, { method: 'POST', body: {} });
  assert.equal(reopenedAgain.status, 200);
  assert.equal(reopenedAgain.body.session.closedAt, null);

  // Close a Done session directly (no stop needed) and reopen keeps Completed.
  const closeDone = await api(base, `/api/sessions/${sessionId}/close`, { method: 'POST', body: {} });
  assert.equal(closeDone.status, 200);
  assert.equal(closeDone.body.closing, false);
  const closedAt = closeDone.body.session.closedAt;
  assert.equal(typeof closedAt, 'string');
  const closeAgain = await api(base, `/api/sessions/${sessionId}/close`, { method: 'POST', body: {} });
  assert.equal(closeAgain.status, 200);
  assert.equal(closeAgain.body.session.closedAt, closedAt, 'close is idempotent and keeps the first closedAt');
  await api(base, `/api/sessions/${sessionId}/reopen`, { method: 'POST', body: {} });

  // Never-run session: Close -> Closed · Not started; Reopen -> Idle · Not started.
  const idleSession = createSession(dataDir, {
    id: SESSION_ID('idleclose'),
    projectId: project.id,
    title: 'Never ran',
  });
  const closeIdle = await api(base, `/api/sessions/${idleSession.id}/close`, { method: 'POST', body: {} });
  assert.equal(closeIdle.status, 200);
  const idleBoardClosed = await api(base, '/api/board');
  const idleClosedCard = idleBoardClosed.body.cards.find((c) => c.sessionId === idleSession.id);
  assert.equal(idleClosedCard.state, 'closed');
  assert.equal(idleClosedCard.statusBadge, 'never_run');
  const reopenIdle = await api(base, `/api/sessions/${idleSession.id}/reopen`, { method: 'POST', body: {} });
  assert.equal(reopenIdle.status, 200);
  const idleBoardReopened = await api(base, '/api/board');
  const idleReopenedCard = idleBoardReopened.body.cards.find((c) => c.sessionId === idleSession.id);
  assert.equal(idleReopenedCard.state, 'idle');
  assert.equal(idleReopenedCard.statusBadge, 'never_run');

  // Error paths.
  const missingClose = await api(base, '/api/sessions/ses_20261231120000_nope/close', { method: 'POST', body: {} });
  assert.equal(missingClose.status, 404);
  assert.equal(missingClose.body.code, 'SESSION_NOT_FOUND');
  const missingReopen = await api(base, '/api/sessions/ses_20261231120000_nope/reopen', { method: 'POST', body: {} });
  assert.equal(missingReopen.status, 404);
  const badStop = await api(base, `/api/sessions/${sessionId}/close`, { method: 'POST', body: { stop: 'yes' } });
  assert.equal(badStop.status, 400);
  assert.equal(badStop.body.code, 'INVALID_STOP');
  const getClose = await api(base, `/api/sessions/${sessionId}/close`);
  assert.equal(getClose.status, 405);
  assert.equal(getClose.body.code, 'METHOD_NOT_ALLOWED');
  const getReopen = await api(base, `/api/sessions/${sessionId}/reopen`);
  assert.equal(getReopen.status, 405);
  assert.equal(getReopen.body.code, 'METHOD_NOT_ALLOWED');

  // closedAt survives a PATCH of title/model.
  await api(base, `/api/sessions/${sessionId}/close`, { method: 'POST', body: {} });
  const patched = await api(base, `/api/sessions/${sessionId}`, { method: 'PATCH', body: { title: 'Renamed closed' } });
  assert.equal(patched.status, 200);
  assert.equal(typeof patched.body.closedAt, 'string');
  assert.equal(getSession(dataDir, sessionId).closedAt.length > 0, true);
  // direct store helper sanity: closeSession/reopenSession available for tests
  assert.equal(typeof closeSession, 'function');
});

test('board API: 100-session synthetic benchmark and response cap', async (t) => {
  const dataDir = makeTempDir(t, 'loom-board-bench-');
  const projectDir = makeTempDir(t, 'loom-board-bench-proj-');
  const project = addProject(dataDir, { dir: projectDir, name: 'Bench' });
  const sessions = [];
  for (let i = 0; i < 100; i += 1) {
    const sid = `ses_20261231120000_b${String(i).padStart(5, '0')}`;
    const rid = `run_20261231120001_b${String(i).padStart(5, '0')}`;
    writeRun(dataDir, rid, {
      projectId: project.id,
      projectDir,
      sessionId: sid,
      status: i % 5 === 0 ? 'failed' : 'succeeded',
      startedAtMs: T0 + i * 1000,
      durationMs: 1000 + i,
      usage: { input_tokens: 100 + i, output_tokens: 10 + i },
      model: 'claude-opus-bench',
      turnIndex: 1,
    });
    sessions.push(
      makeSessionRecord({
        id: sid,
        projectId: project.id,
        title: `Bench session ${String(i).padStart(3, '0')}`,
        runs: [rid],
        createdAt: at(i * 1000),
        updatedAt: at(i * 1000 + 1500),
      }),
    );
  }
  writeSessions(dataDir, sessions);
  const { base } = await startServer(t, { dataDir });

  // Warm-up call fills the per-run disk summary cache.
  const warm = await api(base, '/api/board');
  assert.equal(warm.status, 200);
  assert.equal(warm.body.cards.length, 100);
  assert.equal(warm.body.counts.done, 100);
  assert.equal(warm.body.counts.active, 0);

  const durations = [];
  let lastBody = null;
  for (let i = 0; i < 5; i += 1) {
    const start = performance.now();
    const res = await api(base, '/api/board');
    durations.push(performance.now() - start);
    assert.equal(res.status, 200);
    lastBody = res.body;
  }
  assert.equal(lastBody.cards.length, 100);
  durations.sort((a, b) => a - b);
  const median = durations[Math.floor(durations.length / 2)];
  const max = durations[durations.length - 1];
  t.diagnostic(`GET /api/board 100 sessions (warm): median=${median.toFixed(1)}ms max=${max.toFixed(1)}ms`);
  assert.ok(median < 300, `100-session board poll should stay cheap (median ${median.toFixed(1)}ms)`);
  assert.ok(max < 1000, `100-session board poll worst case < 1s (max ${max.toFixed(1)}ms)`);
  assert.equal(lastBody.limit, 500);
  assert.equal(lastBody.truncated, false);
});
