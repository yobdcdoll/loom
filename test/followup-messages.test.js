import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import * as claudeSdk from '../src/agents/claude-sdk.js';
import { runTask, getActiveRun } from '../src/runner.js';
import { readEvents } from '../src/events.js';
import { replayEvents } from '../src/replay.js';
import { nextState, StateTransitionError } from '../src/run-state.js';
import { createWebServer } from '../src/web/server.js';
import { makeTempDir, waitFor } from './_helpers.js';

const INIT = {
  type: 'system',
  subtype: 'init',
  cwd: '/proj',
  session_id: 'sess-followup-1',
  model: 'model-followup',
  claude_code_version: '2.1.357',
  permissionMode: 'acceptEdits',
  tools: ['Read', 'Bash'],
};
const assistantFrame = (messageId, content) => ({
  type: 'assistant',
  message: { id: messageId, role: 'assistant', model: 'model-followup', content },
  parent_tool_use_id: null,
  session_id: 'sess-followup-1',
  uuid: 'u',
});
const resultMsg = (overrides = {}) => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  session_id: 'sess-followup-1',
  result: 'done',
  usage: { input_tokens: 5, output_tokens: 2 },
  total_cost_usd: 0.01,
  duration_ms: 500,
  num_turns: 1,
  permission_denials: [],
  ...overrides,
});
const FAKE_ENTRY = { command: 'C:/fake/claude.exe', prefixArgs: [], kind: 'native', sourcePath: 'C:/fake/claude.exe', via: 'test' };

function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function makeSpawnMock() {
  const state = { interrupts: 0, closes: 0, killed: [], spawns: 0, queryCalls: 0 };
  const spawnClaude = () => {
    state.spawns += 1;
    return { pid: 7000 + state.spawns, once: () => {} };
  };
  const wrapQuery = (queryFactory) => (params) => {
    state.queryCalls += 1;
    const q = queryFactory(params, state);
    return {
      interrupt() {
        state.interrupts += 1;
        return q.interrupt ? q.interrupt() : Promise.resolve();
      },
      close() {
        state.closes += 1;
        if (q.close) q.close();
      },
      [Symbol.asyncIterator]() {
        return q[Symbol.asyncIterator]();
      },
    };
  };
  return { state, spawnClaude, wrapQuery };
}

function makeSdkAdapter({ query, spawnClaude, state }) {
  return {
    ...claudeSdk,
    detect: () => ({
      id: 'claude-code',
      available: true,
      command: FAKE_ENTRY.command,
      version: '2.1.357',
      kind: 'native',
      sdkVersion: claudeSdk.SDK_VERSION,
    }),
    runSession: (opts) =>
      claudeSdk.runSession({
        ...opts,
        deps: { query, spawnClaude, killTree: (pid) => state.killed.push(pid), entry: FAKE_ENTRY, exitWaitMs: 5 },
      }),
  };
}

function userEvents(events) {
  return events.filter((e) => e.type === 'user.message');
}

// ---------------------------------------------------------------------------
// prompt queue unit
// ---------------------------------------------------------------------------

test('createPromptQueue: goal first, push queues then delivers in order, close ends, cancelPending withdraws undelivered', async () => {
  const log = [];
  const q = claudeSdk.createPromptQueue('goal text', {
    onQueued: (item) => log.push(`queued:${item.messageId}:${item.text}`),
    onDelivered: (item) => log.push(`delivered:${item.messageId}:${item.text}`),
    onCancelled: (item) => log.push(`cancelled:${item.messageId}:${item.text}`),
  });
  const it = q.iterable[Symbol.asyncIterator]();
  const first = await it.next();
  assert.equal(first.value.message.content[0].text, 'goal text');
  assert.equal(first.value.priority, undefined);

  const id1 = q.push('first extra');
  const id2 = q.push('second extra');
  assert.match(id1, /^umsg_/);
  assert.match(id2, /^umsg_/);
  assert.notEqual(id1, id2);
  assert.equal(q.pendingCount, 2);
  assert.deepEqual(log, [`queued:${id1}:first extra`, `queued:${id2}:second extra`]);

  const m1 = await it.next();
  assert.equal(m1.value.message.content[0].text, 'first extra');
  const m2 = await it.next();
  assert.equal(m2.value.message.content[0].text, 'second extra');
  assert.equal(q.pendingCount, 0);
  assert.equal(q.deliveredCount, 2);
  assert.deepEqual(log.slice(2), [`delivered:${id1}:first extra`, `delivered:${id2}:second extra`]);

  // Pending message withdrawn on cancel; delivered ones untouched.
  const id3 = q.push('third extra');
  assert.deepEqual(q.cancelPending(), [id3]);
  assert.equal(q.pendingCount, 0);
  assert.ok(log.includes(`cancelled:${id3}:third extra`));

  // Empty text / closed queue reject pushes.
  assert.equal(q.push('   '), null);
  q.close();
  assert.equal(q.push('after close'), null);
  const done = await it.next();
  assert.equal(done.done, true);
});

test('run-state: user.message is passive — only allowed while running', () => {
  assert.equal(nextState('running', 'user.message'), 'running');
  assert.throws(() => nextState('queued', 'user.message'), StateTransitionError);
  assert.throws(() => nextState('succeeded', 'user.message'), StateTransitionError);
  assert.throws(() => nextState(null, 'user.message'), StateTransitionError);
});

// ---------------------------------------------------------------------------
// runSession + runner: streamed follow-ups within the same query()
// ---------------------------------------------------------------------------

test('follow-up while running: queued -> delivered; result with pending keeps same query; result with empty queue closes input', async (t) => {
  const dir = makeTempDir(t, 'baton-follow-sdk-');
  const dataDir = makeTempDir(t, 'baton-follow-data-');
  const firstReady = deferred();
  const releaseFirst = deferred();
  const secondTaken = deferred();
  const observed = { prompts: [], endedAfterSecondResult: false };
  const { state, spawnClaude, wrapQuery } = makeSpawnMock();

  const query = wrapQuery((params) => ({
    async *[Symbol.asyncIterator]() {
      params.options.spawnClaudeCodeProcess({ command: 'ignored', args: [], cwd: params.options.cwd, env: {} });
      const it = params.prompt[Symbol.asyncIterator]();
      const goal = await it.next();
      observed.prompts.push(goal.value);
      yield INIT;
      firstReady.resolve();
      await releaseFirst.promise;
      // First result arrives while the appended message is still pending.
      yield resultMsg({ result: 'first done', num_turns: 1 });
      const extra = await it.next();
      observed.prompts.push(extra.value);
      secondTaken.resolve();
      yield assistantFrame('msg_follow', [{ type: 'text', text: 'extra handled' }]);
      yield resultMsg({ result: 'first done + extra handled', num_turns: 2 });
      const end = await it.next();
      observed.endedAfterSecondResult = end.done === true;
    },
  }));

  const runId = 'run_follow_1';
  const taskPromise = runTask({
    runId,
    goal: 'first goal',
    dir,
    dataDir,
    adapter: makeSdkAdapter({ query, spawnClaude, state }),
    origin: 'test',
  });

  await firstReady.promise;
  const active = await waitFor(() => getActiveRun(runId), { label: 'active run registered' });
  const messageId = active.pushMessage('also check Y');
  assert.match(messageId, /^umsg_/);
  assert.equal(active.sessionId, 'sess-followup-1');

  releaseFirst.resolve();
  const result = await taskPromise;

  assert.equal(state.queryCalls, 1, 'same query() used for the appended message');
  assert.equal(observed.prompts.length, 2);
  assert.equal(observed.prompts[0].message.content[0].text, 'first goal');
  assert.equal(observed.prompts[1].message.content[0].text, 'also check Y');
  assert.equal(observed.prompts[1].type, 'user');
  assert.equal(observed.prompts[1].parent_tool_use_id, null);
  assert.equal(observed.prompts[1].priority, undefined);
  assert.equal(observed.endedAfterSecondResult, true, 'input stream closes after result with empty queue');

  assert.equal(result.summary.status, 'succeeded');
  assert.equal(result.summary.finalText, 'first done + extra handled');
  const statusEvents = result.events.filter((e) => e.type === 'agent.activity' && e.payload.kind === 'status');
  assert.equal(statusEvents.at(-1).payload.detail.numTurns, 2);
  assert.equal(statusEvents.length, 2);
  assert.deepEqual(
    result.summary.userMessages.map((m) => ({ messageId: m.messageId, text: m.text, status: m.status })),
    [{ messageId, text: 'also check Y', status: 'delivered' }],
  );

  const um = userEvents(result.events);
  assert.deepEqual(
    um.map((e) => e.payload.status),
    ['queued', 'delivered'],
  );
  assert.ok(um.every((e) => e.payload.messageId === messageId && e.payload.text === 'also check Y'));
  assert.equal(result.events[0].type, 'run.queued');
  assert.equal(result.events.at(-1).type, 'run.finished');
  assert.equal(result.events.at(-1).payload.finalText, 'first done + extra handled');

  // Live summary === replay summary.
  assert.deepEqual(replayEvents(readEvents(result.logPath)), result.summary);
  assert.equal(getActiveRun(runId), null, 'active run unregistered after finalize');
});

test('result with empty queue ends the query immediately and closes the prompt stream', async (t) => {
  const dir = makeTempDir(t, 'baton-follow-sdk-');
  const dataDir = makeTempDir(t, 'baton-follow-data-');
  const observed = { endedAfterResult: false };
  const { state, spawnClaude, wrapQuery } = makeSpawnMock();
  const query = wrapQuery((params) => ({
    async *[Symbol.asyncIterator]() {
      params.options.spawnClaudeCodeProcess({ command: 'ignored', args: [], cwd: params.options.cwd, env: {} });
      const it = params.prompt[Symbol.asyncIterator]();
      await it.next(); // goal
      yield INIT;
      yield resultMsg({ result: 'only turn', num_turns: 1 });
      const end = await it.next();
      observed.endedAfterResult = end.done === true;
    },
  }));

  const result = await runTask({
    goal: 'only goal',
    dir,
    dataDir,
    adapter: makeSdkAdapter({ query, spawnClaude, state }),
  });
  assert.equal(result.summary.status, 'succeeded');
  assert.equal(result.summary.finalText, 'only turn');
  assert.equal(observed.endedAfterResult, true);
  assert.deepEqual(userEvents(result.events), []);
  assert.deepEqual(result.summary.userMessages, []);
});

test('delivered follow-up folded into the same single result still ends the query (real SDK: one result, num_turns++)', async (t) => {
  const dir = makeTempDir(t, 'baton-follow-sdk-');
  const dataDir = makeTempDir(t, 'baton-follow-data-');
  const firstReady = deferred();
  const taken = deferred();
  const observed = { prompts: [], ended: false };
  const { state, spawnClaude, wrapQuery } = makeSpawnMock();
  const query = wrapQuery((params) => ({
    async *[Symbol.asyncIterator]() {
      params.options.spawnClaudeCodeProcess({ command: 'ignored', args: [], cwd: params.options.cwd, env: {} });
      const it = params.prompt[Symbol.asyncIterator]();
      observed.prompts.push(await it.next());
      yield INIT;
      firstReady.resolve();
      // The SDK pulls (delivers) the appended message before any result, and
      // the CLI folds it into the SAME turn: exactly one result, num_turns 2.
      const extra = await it.next();
      observed.prompts.push(extra);
      taken.resolve();
      yield assistantFrame('msg_fold', [{ type: 'text', text: 'folded reply' }]);
      yield resultMsg({ result: 'folded reply', num_turns: 2 });
      const end = await it.next();
      observed.ended = end.done === true;
    },
  }));

  const runId = 'run_follow_fold';
  const taskPromise = runTask({ runId, goal: 'base goal', dir, dataDir, adapter: makeSdkAdapter({ query, spawnClaude, state }) });
  await firstReady.promise;
  const active = await waitFor(() => getActiveRun(runId), { label: 'active run registered' });
  const id = active.pushMessage('folded in');
  await taken.promise;
  const result = await taskPromise;
  assert.equal(observed.ended, true);
  assert.equal(result.summary.status, 'succeeded');
  assert.equal(result.summary.finalText, 'folded reply');
  assert.deepEqual(
    result.summary.userMessages.map((m) => ({ messageId: m.messageId, text: m.text, status: m.status })),
    [{ messageId: id, text: 'folded in', status: 'delivered' }],
  );
  assert.deepEqual(
    userEvents(result.events).map((e) => e.payload.status),
    ['queued', 'delivered'],
  );
  assert.equal(state.queryCalls, 1);
  assert.deepEqual(replayEvents(readEvents(result.logPath)), result.summary);
});

test('two queued follow-ups deliver in order and are processed in the same query', async (t) => {
  const dir = makeTempDir(t, 'baton-follow-sdk-');
  const dataDir = makeTempDir(t, 'baton-follow-data-');
  const firstReady = deferred();
  const releaseFirst = deferred();
  const observed = { prompts: [], texts: [] };
  const { state, spawnClaude, wrapQuery } = makeSpawnMock();
  const query = wrapQuery((params) => ({
    async *[Symbol.asyncIterator]() {
      params.options.spawnClaudeCodeProcess({ command: 'ignored', args: [], cwd: params.options.cwd, env: {} });
      const it = params.prompt[Symbol.asyncIterator]();
      observed.prompts.push((await it.next()).value);
      yield INIT;
      firstReady.resolve();
      await releaseFirst.promise;
      yield resultMsg({ result: 'one', num_turns: 1 });
      for (const n of ['two', 'three']) {
        const next = await it.next();
        observed.prompts.push(next.value);
        yield resultMsg({ result: n, num_turns: observed.prompts.length });
      }
      observed.ended = (await it.next()).done === true;
    },
  }));

  const runId = 'run_follow_2';
  const taskPromise = runTask({
    runId,
    goal: 'goal 0',
    dir,
    dataDir,
    adapter: makeSdkAdapter({ query, spawnClaude, state }),
  });
  await firstReady.promise;
  const active = await waitFor(() => getActiveRun(runId), { label: 'active run registered' });
  const id1 = active.pushMessage('msg one');
  const id2 = active.pushMessage('msg two');
  releaseFirst.resolve();
  const result = await taskPromise;

  assert.equal(state.queryCalls, 1);
  assert.deepEqual(
    observed.prompts.map((m) => m.message.content[0].text),
    ['goal 0', 'msg one', 'msg two'],
  );
  assert.equal(observed.ended, true);
  assert.equal(result.summary.status, 'succeeded');
  assert.equal(result.summary.finalText, 'three');
  assert.equal(
    result.events.filter((e) => e.type === 'agent.activity' && e.payload.kind === 'status').at(-1).payload.detail.numTurns,
    3,
  );
  assert.deepEqual(
    result.summary.userMessages.map((m) => ({ messageId: m.messageId, text: m.text, status: m.status })),
    [
      { messageId: id1, text: 'msg one', status: 'delivered' },
      { messageId: id2, text: 'msg two', status: 'delivered' },
    ],
  );
  const um = userEvents(result.events);
  assert.deepEqual(
    um.map((e) => `${e.payload.messageId}:${e.payload.status}`),
    [`${id1}:queued`, `${id2}:queued`, `${id1}:delivered`, `${id2}:delivered`],
  );
  assert.deepEqual(replayEvents(readEvents(result.logPath)), result.summary);
});

test('stop: delivered follow-up stays delivered, undelivered queued follow-up becomes cancelled; interrupt + kill still happen', async (t) => {
  const dir = makeTempDir(t, 'baton-follow-sdk-');
  const dataDir = makeTempDir(t, 'baton-follow-data-');
  const firstReady = deferred();
  const keepTaken = deferred();
  const { state, spawnClaude, wrapQuery } = makeSpawnMock();
  const query = wrapQuery((params) => ({
    async *[Symbol.asyncIterator]() {
      params.options.spawnClaudeCodeProcess({ command: 'ignored', args: [], cwd: params.options.cwd, env: {} });
      const it = params.prompt[Symbol.asyncIterator]();
      await it.next(); // goal
      yield INIT;
      firstReady.resolve();
      const keep = await it.next(); // pulls 'keep me' -> delivered
      assert.equal(keep.value.message.content[0].text, 'keep me');
      keepTaken.resolve();
      await new Promise((resolve, reject) => {
        const sig = params.options.abortController.signal;
        const fail = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        if (sig.aborted) fail();
        else sig.addEventListener('abort', fail, { once: true });
      });
    },
  }));

  const runId = 'run_follow_cancel';
  const taskPromise = runTask({
    runId,
    goal: 'long goal',
    dir,
    dataDir,
    sessionId: 'ses_20260101000000_abcdef01',
    turnIndex: 2,
    adapter: makeSdkAdapter({ query, spawnClaude, state }),
  });
  await firstReady.promise;
  const active = await waitFor(() => getActiveRun(runId), { label: 'active run registered' });
  assert.equal(active.sessionId, 'sess-followup-1');
  assert.equal(active.sessionRecordId, 'ses_20260101000000_abcdef01');

  const keepId = active.pushMessage('keep me');
  await keepTaken.promise;
  const dropId = active.pushMessage('drop me');
  active.cancel();
  const result = await taskPromise;

  assert.equal(result.summary.status, 'cancelled');
  assert.equal(result.summary.cancelledReason, 'cancelled_by_user');
  assert.equal(state.interrupts >= 1, true);
  assert.deepEqual(state.killed, [7001]);
  assert.deepEqual(
    result.summary.userMessages.map((m) => ({ messageId: m.messageId, text: m.text, status: m.status, turnIndex: m.turnIndex })),
    [
      { messageId: keepId, text: 'keep me', status: 'delivered', turnIndex: 2 },
      { messageId: dropId, text: 'drop me', status: 'cancelled', turnIndex: 2 },
    ],
  );
  const um = userEvents(result.events);
  assert.deepEqual(
    um.map((e) => `${e.payload.messageId}:${e.payload.status}`),
    [`${keepId}:queued`, `${keepId}:delivered`, `${dropId}:queued`, `${dropId}:cancelled`],
  );
  assert.ok(um.every((e) => e.payload.turnIndex === 2));
  assert.equal(result.events.at(-1).type, 'run.cancelled');
  assert.equal(result.events.at(-2).type, 'workspace.changed');
  assert.deepEqual(replayEvents(readEvents(result.logPath)), result.summary);
  assert.equal(getActiveRun(runId), null);
});

// ---------------------------------------------------------------------------
// replay: old logs + user.message statuses
// ---------------------------------------------------------------------------

function envelope(events, { runId = 'run_replay_msg', startTs = Date.parse('2026-12-30T00:00:00.000Z') } = {}) {
  return events.map((e, i) => ({
    v: 1,
    seq: i + 1,
    ts: new Date(startTs + i * 10).toISOString(),
    runId,
    type: e.type,
    payload: e.payload ?? {},
  }));
}

test('replay: old logs without user.message still replay as single goal; user.message statuses fold in order', () => {
  const oldLog = envelope([
    { type: 'run.queued', payload: { task: { goal: 'old goal', agent: { id: 'claude-code' }, permission: 'default' }, workspace: { dir: '/p' } } },
    { type: 'run.started', payload: {} },
    { type: 'agent.activity', payload: { kind: 'status', summary: 'result: success', detail: { subtype: 'success', isError: false, finalText: 'old final' } } },
    { type: 'run.finished', payload: { finalText: 'old final', exitCode: 0 } },
  ]);
  const oldSummary = replayEvents(oldLog);
  assert.equal(oldSummary.status, 'succeeded');
  assert.equal(oldSummary.goal, 'old goal');
  assert.equal(oldSummary.finalText, 'old final');
  assert.deepEqual(oldSummary.userMessages, []);

  const newLog = envelope([
    { type: 'run.queued', payload: { task: { goal: 'goal', agent: { id: 'claude-code' }, permission: 'default' }, workspace: { dir: '/p' }, turnIndex: 1 } },
    { type: 'run.started', payload: {} },
    { type: 'user.message', payload: { messageId: 'm1', text: 'one', status: 'queued', turnIndex: 1 } },
    { type: 'user.message', payload: { messageId: 'm2', text: 'two', status: 'queued' } },
    { type: 'user.message', payload: { messageId: 'm1', text: 'one', status: 'delivered' } },
    { type: 'user.message', payload: { messageId: 'm2', text: 'two', status: 'cancelled' } },
    { type: 'run.cancelled', payload: { reason: 'cancelled_by_user' } },
  ]);
  const summary = replayEvents(newLog);
  assert.equal(summary.status, 'cancelled');
  assert.equal(summary.userMessages.length, 2);
  assert.deepEqual(
    summary.userMessages.map((m) => ({ messageId: m.messageId, text: m.text, status: m.status, turnIndex: m.turnIndex })),
    [
      { messageId: 'm1', text: 'one', status: 'delivered', turnIndex: 1 },
      { messageId: 'm2', text: 'two', status: 'cancelled', turnIndex: undefined },
    ],
  );
});

// ---------------------------------------------------------------------------
// HTTP API: POST /api/runs/:id/messages
// ---------------------------------------------------------------------------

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
  t.after(() => app.shutdown());
  return { base };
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

test('API POST /api/runs/:id/messages: active enqueue, invalid text 400, inactive 409 RUN_NOT_ACTIVE, parallel run unaffected', async (t) => {
  const dataDir = makeTempDir(t, 'baton-follow-web-data-');
  const dir1 = makeTempDir(t, 'baton-follow-proj1-');
  const dir2 = makeTempDir(t, 'baton-follow-proj2-');
  const gates = new Map(); // goal -> { ready, release, state }
  const { state, spawnClaude, wrapQuery } = makeSpawnMock();

  const query = wrapQuery((params) => {
    const gate = gates.get(params.options.cwd);
    return {
      async *[Symbol.asyncIterator]() {
        params.options.spawnClaudeCodeProcess({ command: 'ignored', args: [], cwd: params.options.cwd, env: {} });
        const it = params.prompt[Symbol.asyncIterator]();
        const goal = await it.next();
        yield INIT;
        gate?.ready?.resolve();
        if (gate) await gate.release.promise;
        yield resultMsg({ result: `base:${goal.value.message.content[0].text}`, num_turns: 1 });
        let turnNo = 1;
        for (;;) {
          const extra = await it.next();
          if (extra.done) break;
          turnNo += 1;
          yield resultMsg({
            result: `combined:${extra.value.message.content[0].text}`,
            num_turns: turnNo,
          });
        }
      },
    };
  });
  const adapter = makeSdkAdapter({ query, spawnClaude, state });
  const { base } = await startServer(t, { dataDir, adapter });

  for (const dir of [dir1, dir2]) {
    gates.set(dir, { ready: deferred(), release: deferred() });
  }
  const g1 = gates.get(dir1);
  const g2 = gates.get(dir2);

  const r1 = await api(base, '/api/runs', { method: 'POST', body: { dir: dir1, goal: 'g1' } });
  assert.equal(r1.status, 201);
  const run1 = r1.body.runId;
  await g1.ready.promise;
  await waitFor(() => getActiveRun(run1), { label: 'run1 active' });

  // Invalid input on an active run -> 400.
  for (const body of [{}, { text: '' }, { text: '   ' }, { text: 5 }]) {
    const bad = await api(base, `/api/runs/${run1}/messages`, { method: 'POST', body });
    assert.equal(bad.status, 400, `body ${JSON.stringify(body)} should be 400`);
  }

  // Active run accepts the message; returns 200 { messageId }.
  const m1 = await api(base, `/api/runs/${run1}/messages`, { method: 'POST', body: { text: '追加一' } });
  assert.equal(m1.status, 200);
  assert.match(m1.body.messageId, /^umsg_/);

  // Another run in a different dir is active simultaneously; run1 still accepts appends.
  const r2 = await api(base, '/api/runs', { method: 'POST', body: { dir: dir2, goal: 'g2' } });
  assert.equal(r2.status, 201);
  const run2 = r2.body.runId;
  await g2.ready.promise;
  await waitFor(() => getActiveRun(run2), { label: 'run2 active' });
  const m1b = await api(base, `/api/runs/${run1}/messages`, { method: 'POST', body: { text: '追加二' } });
  assert.equal(m1b.status, 200);
  const m2 = await api(base, `/api/runs/${run2}/messages`, { method: 'POST', body: { text: '另一条' } });
  assert.equal(m2.status, 200);

  // Release both; appended message processed within the same query.
  g1.release.resolve();
  g2.release.resolve();
  const done1 = await waitFor(async () => {
    const r = await api(base, `/api/runs/${run1}`);
    return r.status === 200 && r.body.status === 'succeeded' ? r.body : null;
  }, { label: 'run1 succeeded' });
  const done2 = await waitFor(async () => {
    const r = await api(base, `/api/runs/${run2}`);
    return r.status === 200 && r.body.status === 'succeeded' ? r.body : null;
  }, { label: 'run2 succeeded' });
  assert.equal(done1.finalText, 'combined:追加二');
  assert.equal(done1.userMessages.length, 2);
  assert.deepEqual(
    done1.userMessages.map((m) => ({ messageId: m.messageId, text: m.text, status: m.status })),
    [
      { messageId: m1.body.messageId, text: '追加一', status: 'delivered' },
      { messageId: m1b.body.messageId, text: '追加二', status: 'delivered' },
    ],
  );
  assert.equal(done2.finalText, 'combined:另一条');
  assert.equal(done2.userMessages[0].text, '另一条');

  // SSE-style event replay from disk contains queued then delivered events.
  const evRes = await api(base, `/api/runs/${run1}/events`);
  assert.equal(evRes.status, 200);
  const parsed = evRes.text
    .split('\n\n')
    .map((block) => block.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n'))
    .filter((s) => s && s.includes('"type":"user.message"'))
    .map((s) => JSON.parse(s).payload);
  const statusesForM1 = parsed.filter((p) => p.messageId === m1.body.messageId).map((p) => p.status);
  assert.deepEqual(statusesForM1, ['queued', 'delivered']);

  // Finished run -> 409 RUN_NOT_ACTIVE. Unknown run -> 409 RUN_NOT_ACTIVE.
  const inactive = await api(base, `/api/runs/${run1}/messages`, { method: 'POST', body: { text: 'too late' } });
  assert.equal(inactive.status, 409);
  assert.equal(inactive.body.code, 'RUN_NOT_ACTIVE');
  const unknown = await api(base, '/api/runs/run_does_not_exist/messages', { method: 'POST', body: { text: 'x' } });
  assert.equal(unknown.status, 409);
  assert.equal(unknown.body.code, 'RUN_NOT_ACTIVE');
  const badId = await api(base, '/api/runs/bad%20id/messages', { method: 'POST', body: { text: 'x' } });
  assert.equal(badId.status, 400);
});
