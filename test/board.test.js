import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  BOARD_COLUMNS,
  badgeFromRunStatus,
  countBoardCards,
  deriveSessionCard,
} from '../src/board.js';
import {
  appendSessionRun,
  closeSession,
  createSession,
  getSession,
  listSessions,
  reopenSession,
  updateSession,
  updateSessionRun,
  SessionStoreError,
} from '../src/sessions.js';
import { makeTempDir } from './_helpers.js';

const ISO = (seconds) => new Date(Date.UTC(2026, 11, 31, 12, 0, seconds)).toISOString();

function makeSession(overrides = {}) {
  return {
    id: 'ses_20261231120000_board1',
    projectId: 'prj_board',
    title: 'Fix the board',
    agent: 'claude-code',
    permission: 'default',
    model: null,
    claudeSessionId: null,
    closedAt: null,
    createdAt: ISO(0),
    updatedAt: ISO(10),
    turnCount: 0,
    lastStatus: null,
    runs: [],
    ...overrides,
  };
}

test('board: deriveSessionCard state/badge matrix (Active/Idle/Done/Closed)', () => {
  assert.deepEqual([...BOARD_COLUMNS], ['active', 'idle', 'done', 'closed']);

  // Idle — never ran.
  const idle = deriveSessionCard({ session: makeSession(), summaries: [], projectName: 'loom', agentDisplayName: 'Claude Code' });
  assert.equal(idle.state, 'idle');
  assert.equal(idle.statusBadge, 'never_run');
  assert.equal(idle.cumulativeTokens, null);
  assert.equal(idle.elapsedMs, 0);
  assert.equal(idle.active, undefined);
  assert.equal(idle.lastRunId, null);
  assert.equal(idle.lastRunStatus, null);
  assert.equal(idle.projectName, 'loom');
  assert.equal(idle.agentDisplayName, 'Claude Code');
  assert.ok(idle.lastActivity && idle.lastActivity.ts === ISO(10));
  assert.ok(idle.startedAt === ISO(0));

  // Active — running run with live activity, model and context estimate.
  const active = deriveSessionCard({
    session: makeSession({ runs: ['run_active'], turnCount: 1, lastStatus: 'running' }),
    summaries: [{ status: 'running', startedAt: ISO(5), queuedAt: ISO(4) }],
    activeRunId: 'run_active',
    activeRun: {
      runId: 'run_active',
      startedAt: ISO(5),
      model: 'claude-opus-real',
      lastActivity: { kind: 'reading', summary: 'Reading file…', ts: ISO(8) },
    },
    activeUsage: { input_tokens: 30000, cache_read_input_tokens: 12000, output_tokens: 500 },
  });
  assert.equal(active.state, 'active');
  assert.equal(active.statusBadge, 'running');
  assert.equal(active.model, 'claude-opus-real');
  assert.equal(active.cumulativeTokens, null, 'active run is not counted in cumulative finished-turn tokens');
  assert.deepEqual(active.active, {
    runId: 'run_active',
    startedAt: ISO(5),
    currentActivity: { summary: 'Reading file…', ts: ISO(8) },
    lastRequestContextTokens: 42000,
  });
  assert.equal(active.lastActivity.summary, 'Reading file…');
  assert.equal(active.lastRunStatus, 'running');

  // Done · Completed.
  const doneOk = deriveSessionCard({
    session: makeSession({ runs: ['run_ok'], turnCount: 1, lastStatus: 'succeeded' }),
    summaries: [
      {
        status: 'succeeded',
        durationMs: 5000,
        endedAt: ISO(15),
        usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 500, cache_creation_input_tokens: 100 },
        agent: { model: 'claude-opus-5-5' },
      },
    ],
    projectName: 'loom',
  });
  assert.equal(doneOk.state, 'done');
  assert.equal(doneOk.statusBadge, 'succeeded');
  assert.equal(doneOk.model, 'claude-opus-5-5');
  assert.equal(doneOk.elapsedMs, 5000);
  assert.deepEqual(doneOk.cumulativeTokens, { input: 1000, output: 200, total: 1800 });
  assert.equal(doneOk.lastRunStatus, 'succeeded');
  assert.equal(doneOk.errorCode, null);
  assert.equal(doneOk.lastActivity.ts, ISO(15));

  // Done · Failed.
  const doneFailed = deriveSessionCard({
    session: makeSession({ runs: ['run_fail'], turnCount: 1 }),
    summaries: [{ status: 'failed', durationMs: 1200, endedAt: ISO(12), error: { code: 'AGENT_ERROR', message: 'boom' } }],
  });
  assert.equal(doneFailed.state, 'done');
  assert.equal(doneFailed.statusBadge, 'failed');
  assert.equal(doneFailed.errorCode, 'AGENT_ERROR');
  assert.equal(JSON.stringify(doneFailed).includes('boom'), false, 'error message text is not exposed on cards');

  // Done · Stopped (cancelled / legacy budget_exceeded).
  const doneCancelled = deriveSessionCard({
    session: makeSession({ runs: ['run_stop'], turnCount: 1 }),
    summaries: [{ status: 'cancelled', durationMs: 300, endedAt: ISO(12) }],
  });
  assert.equal(doneCancelled.state, 'done');
  assert.equal(doneCancelled.statusBadge, 'cancelled');
  const doneBudget = deriveSessionCard({
    session: makeSession({ runs: ['run_budget'], turnCount: 1 }),
    summaries: [{ status: 'budget_exceeded', durationMs: 300, endedAt: ISO(12) }],
  });
  assert.equal(doneBudget.state, 'done');
  assert.equal(doneBudget.statusBadge, 'cancelled');

  // Done · Incomplete (no terminal event / missing run log / queued without an active hub).
  for (const summary of [{ status: 'incomplete' }, null, { status: 'running' }, { status: 'queued' }]) {
    const card = deriveSessionCard({
      session: makeSession({ runs: ['run_inc'], turnCount: 1 }),
      summaries: [summary],
    });
    assert.equal(card.state, 'done');
    assert.equal(card.statusBadge, 'incomplete', `summary ${JSON.stringify(summary)} -> incomplete`);
  }

  // Closed · Done outcome preserved for Reopen.
  const closedDone = deriveSessionCard({
    session: makeSession({ closedAt: ISO(30), runs: ['run_ok'], turnCount: 1, lastStatus: 'succeeded' }),
    summaries: [{ status: 'succeeded', durationMs: 5000, endedAt: ISO(15) }],
  });
  assert.equal(closedDone.state, 'closed');
  assert.equal(closedDone.statusBadge, 'succeeded');
  assert.equal(closedDone.closedAt, ISO(30));
  assert.equal(closedDone.active, undefined);

  // Closed · never ran -> Reopen returns to Idle · Not started.
  const closedIdle = deriveSessionCard({ session: makeSession({ closedAt: ISO(20) }), summaries: [] });
  assert.equal(closedIdle.state, 'closed');
  assert.equal(closedIdle.statusBadge, 'never_run');

  // Closed while stopping (Stop and close): closed wins over active; outcome is Stopped.
  const stopping = deriveSessionCard({
    session: makeSession({ closedAt: ISO(31), runs: ['run_active'], turnCount: 1 }),
    summaries: [{ status: 'running', startedAt: ISO(5) }],
    activeRunId: 'run_active',
    activeRun: { runId: 'run_active', startedAt: ISO(5), lastActivity: { summary: 'Running command…', ts: ISO(9) } },
  });
  assert.equal(stopping.state, 'closed');
  assert.equal(stopping.statusBadge, 'cancelled');
  assert.equal(stopping.active, undefined);
});

test('board: cumulative tokens and elapsed aggregate finished turns only; context estimate uses last report', () => {
  const session = makeSession({ runs: ['r1', 'r2', 'r3'], turnCount: 3 });
  const card = deriveSessionCard({
    session,
    summaries: [
      {
        status: 'succeeded',
        durationMs: 3000,
        endedAt: ISO(10),
        usage: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 4000, cache_creation_input_tokens: 500 },
      },
      { status: 'failed', durationMs: 1500, endedAt: ISO(20) },
      {
        status: 'succeeded',
        durationMs: 2000,
        endedAt: ISO(30),
        usage: { input_tokens: 500, output_tokens: 50, total_tokens: 550, cached_input_tokens: 200 },
      },
    ],
  });
  assert.equal(card.state, 'done');
  assert.equal(card.statusBadge, 'succeeded');
  assert.equal(card.elapsedMs, 6500);
  // First turn: 1000+100+4000+500 = 5600; second: total_tokens=550; input 1000+500, output 100+50.
  assert.deepEqual(card.cumulativeTokens, { input: 1500, output: 150, total: 6150 });
  assert.equal(card.turnCount, 3);

  // Active card: finished turns contribute tokens; active request supplies the context estimate.
  const activeCard = deriveSessionCard({
    session: makeSession({ runs: ['r1', 'r2'], turnCount: 2 }),
    summaries: [
      { status: 'succeeded', durationMs: 1000, endedAt: ISO(10), usage: { input_tokens: 100, output_tokens: 10 } },
      { status: 'running', startedAt: ISO(20) },
    ],
    activeRunId: 'r2',
    activeRun: { runId: 'r2', startedAt: ISO(20), lastActivity: { summary: 'Thinking…', ts: ISO(21) } },
    activeUsage: { input_tokens: 800, cache_read_input_tokens: 200, output_tokens: 5 },
  });
  assert.equal(activeCard.state, 'active');
  assert.deepEqual(activeCard.cumulativeTokens, { input: 100, output: 10, total: 110 });
  assert.equal(activeCard.elapsedMs, 1000);
  assert.equal(activeCard.active.lastRequestContextTokens, 1000);

  // No active usage yet: fall back to the last finished turn's estimate.
  const fallback = deriveSessionCard({
    session: makeSession({ runs: ['r1', 'r2'], turnCount: 2 }),
    summaries: [
      { status: 'succeeded', durationMs: 1000, endedAt: ISO(10), usage: { input_tokens: 900, cache_read_input_tokens: 100 } },
      { status: 'running', startedAt: ISO(20) },
    ],
    activeRunId: 'r2',
    activeRun: { runId: 'r2', startedAt: ISO(20), lastActivity: null },
  });
  assert.equal(fallback.active.lastRequestContextTokens, 1000);
  assert.equal(fallback.active.currentActivity, null);

  // Badge mapping helper.
  assert.equal(badgeFromRunStatus('succeeded'), 'succeeded');
  assert.equal(badgeFromRunStatus('failed'), 'failed');
  assert.equal(badgeFromRunStatus('cancelled'), 'cancelled');
  assert.equal(badgeFromRunStatus('budget_exceeded'), 'cancelled');
  assert.equal(badgeFromRunStatus('incomplete'), 'incomplete');
  assert.equal(badgeFromRunStatus('missing'), 'incomplete');
  assert.equal(badgeFromRunStatus('queued'), 'incomplete');
  assert.equal(badgeFromRunStatus(undefined), 'incomplete');

  assert.deepEqual(
    countBoardCards([{ state: 'active' }, { state: 'idle' }, { state: 'done' }, { state: 'closed' }, { state: 'closed' }]),
    { active: 1, idle: 1, done: 1, closed: 2 },
  );
});

test('sessions store: closedAt optional field, close/reopen idempotent, validation', (t) => {
  const dir = makeTempDir(t, 'loom-board-store-');
  const created = createSession(dir, {
    id: 'ses_20261231120000_store1',
    projectId: 'prj_store',
    title: 'Close me',
    now: ISO(0),
  });
  assert.equal(created.closedAt, null);

  const closed = closeSession(dir, created.id, { now: ISO(5) });
  assert.equal(closed.closedAt, ISO(5));
  assert.equal(closed.updatedAt, ISO(0), 'closing does not rewrite last activity');
  const closedAgain = closeSession(dir, created.id, { now: ISO(9) });
  assert.equal(closedAgain.closedAt, ISO(5), 'second close keeps the first closedAt (idempotent)');

  const reopened = reopenSession(dir, created.id);
  assert.equal(reopened.closedAt, null);
  const reopenedAgain = reopenSession(dir, created.id);
  assert.equal(reopenedAgain.closedAt, null);
  assert.equal(getSession(dir, created.id).closedAt, null);

  assert.throws(() => closeSession(dir, 'ses_missing'), (err) => err.code === 'SESSION_NOT_FOUND');
  assert.throws(() => reopenSession(dir, 'ses_missing'), (err) => err.code === 'SESSION_NOT_FOUND');

  // Old store without closedAt loads as null; corrupt closedAt types are rejected.
  const file = path.join(dir, 'sessions.json');
  const writeRaw = (session) => {
    fs.writeFileSync(
      file,
      JSON.stringify({ version: 1, sessions: [{ ...created, ...session }] }, null, 2),
      'utf8',
    );
  };
  for (const bad of [123, '', 'not-a-date', {}, true]) {
    writeRaw({ closedAt: bad });
    assert.throws(
      () => getSession(dir, created.id),
      (err) => err instanceof SessionStoreError && err.code === 'SESSION_STORE_CORRUPT',
      `closedAt=${JSON.stringify(bad)} must be rejected`,
    );
  }
  writeRaw({ closedAt: undefined });
  const loaded = getSession(dir, created.id);
  assert.equal(loaded.closedAt, null);
});

test('sessions store: unknown top-level and session fields round-trip through read-modify-write', (t) => {
  const dir = makeTempDir(t, 'loom-board-extra-');
  const file = path.join(dir, 'sessions.json');
  fs.writeFileSync(
    file,
    JSON.stringify(
      {
        version: 1,
        futureStoreMeta: { schemaHint: 'keep-me', nested: [1, 2, 3] },
        sessions: [
          {
            id: 'ses_20261231120000_extra1',
            projectId: 'prj_extra',
            title: 'Has extra fields',
            agent: 'claude-code',
            permission: 'default',
            model: null,
            claudeSessionId: null,
            createdAt: ISO(0),
            updatedAt: ISO(0),
            turnCount: 0,
            lastStatus: null,
            runs: [],
            botId: 'bot_123',
            futureSessionField: { keep: true, tags: ['a', 'b'] },
          },
        ],
      },
      null,
      2,
    ),
    'utf8',
  );

  const loaded = getSession(dir, 'ses_20261231120000_extra1');
  assert.equal(loaded.closedAt, null);
  assert.equal(loaded.botId, 'bot_123');
  assert.deepEqual(loaded.futureSessionField, { keep: true, tags: ['a', 'b'] });

  // Every mutation path must preserve unknown keys and the unknown top-level field.
  closeSession(dir, 'ses_20261231120000_extra1', { now: ISO(5) });
  updateSession(dir, 'ses_20261231120000_extra1', { title: 'Renamed' });
  appendSessionRun(dir, 'ses_20261231120000_extra1', { runId: 'run_extra_1', status: 'queued' });
  updateSessionRun(dir, 'ses_20261231120000_extra1', { runId: 'run_extra_1', status: 'succeeded' });
  reopenSession(dir, 'ses_20261231120000_extra1');

  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(raw.futureStoreMeta, { schemaHint: 'keep-me', nested: [1, 2, 3] });
  const stored = raw.sessions[0];
  assert.equal(stored.botId, 'bot_123');
  assert.deepEqual(stored.futureSessionField, { keep: true, tags: ['a', 'b'] });
  assert.equal(stored.title, 'Renamed');
  assert.equal(stored.closedAt, null);
  assert.deepEqual(stored.runs, ['run_extra_1']);
  assert.equal(listSessions(dir).length, 1);
});
