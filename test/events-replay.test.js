import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { EventLog, readEvents, EVENT_SCHEMA_VERSION } from '../src/events.js';
import { replayEvents } from '../src/replay.js';
import { nextState, isTerminalState, StateTransitionError } from '../src/run-state.js';

function withEnvelope(events, { runId = 'run_test_1', v = 1, startTs = Date.parse('2026-12-30T00:00:00.000Z'), stepMs = 10 } = {}) {
  return events.map((e, i) => ({
    v,
    seq: i + 1,
    ts: new Date(startTs + i * stepMs).toISOString(),
    runId,
    type: e.type,
    payload: e.payload ?? {},
  }));
}

const NEW_RUN = [
  {
    type: 'run.queued',
    payload: {
      task: { goal: 'fix bug', agent: { id: 'claude-code' }, permission: 'default' },
      workspace: { dir: '/proj', baselineHead: null },
      origin: 'test',
    },
  },
  { type: 'run.started', payload: {} },
  {
    type: 'agent.launched',
    payload: { agent: { id: 'claude-code', version: '2.1.357' }, cwd: '/proj', permission: 'default' },
  },
  { type: 'agent.session', payload: { sessionId: 'sess-1', model: 'model-x' } },
  {
    type: 'agent.activity',
    payload: {
      kind: 'command',
      summary: 'npm test',
      detail: { command: 'npm test', exitCode: 1, ok: false, output: 'boom\n' },
    },
  },
  {
    type: 'agent.activity',
    payload: {
      kind: 'status',
      summary: 'result: success',
      detail: { subtype: 'success', isError: false, finalText: 'fixed', usage: { input_tokens: 7, output_tokens: 3 } },
    },
  },
  {
    type: 'workspace.changed',
    payload: {
      files: [{ path: 'a.txt', change: 'modified', sha256Before: 'b', sha256After: 'c' }],
      patchSha256: 'patchhash',
      headBefore: null,
      headAfter: null,
    },
  },
  { type: 'run.finished', payload: { finalText: 'fixed', exitCode: 0 } },
];

const LEGACY_RUN = [
  {
    type: 'run.queued',
    payload: {
      task: { goal: 'legacy goal', inputs: ['/old'], context: {}, roles: { implementer: 'implementer', verifier: 'verifier' }, verify: { command: 'npm test' } },
      budget: { maxSteps: 20, maxMs: 600000, maxTokens: null },
      provider: { name: 'anthropic', model: 'claude-old' },
      workspace: { dir: '/old', baselineHead: 'abc123' },
      origin: 'cli',
    },
  },
  { type: 'run.started', payload: {} },
  { type: 'step.started', payload: { step: 1 } },
  { type: 'llm.responded', payload: { usage: { inputTokens: 10, outputTokens: 5 } } },
  { type: 'tool.called', payload: { name: 'write_file' } },
  { type: 'tool.result', payload: { ok: true } },
  { type: 'step.finished', payload: { step: 1 } },
  { type: 'verify.completed', payload: { ok: true, command: 'npm test', testCounts: { total: 3, passed: 3, failed: 0, errors: 0, skipped: 0 } } },
  { type: 'handoff', payload: { from: 'implementer', to: 'verifier' } },
  {
    type: 'workspace.changed',
    payload: { files: [{ path: 'a.txt', change: 'added', sha256Before: null, sha256After: 'h' }], patchSha256: 'p', headBefore: 'abc123', headAfter: 'abc123' },
  },
  { type: 'run.finished', payload: { finalText: 'legacy done' } },
];

test('replay v1: new shell vocabulary summary includes agent, commands, files, outside changes, usage', () => {
  const events = withEnvelope(NEW_RUN);
  const summary = replayEvents(events);
  assert.equal(summary.legacy, false);
  assert.equal(summary.runId, 'run_test_1');
  assert.equal(summary.status, 'succeeded');
  assert.equal(summary.goal, 'fix bug');
  assert.deepEqual(summary.agent, {
    id: 'claude-code',
    permission: 'default',
    version: '2.1.357',
    sessionId: 'sess-1',
    model: 'model-x',
  });
  assert.equal(summary.exitCode, 0);
  assert.equal(summary.finalText, 'fixed');
  assert.equal(summary.commands.length, 1);
  assert.equal(summary.commands[0].command, 'npm test');
  assert.equal(summary.commands[0].exitCode, 1);
  assert.equal(summary.commands[0].ok, false);
  assert.equal(summary.commands[0].output, 'boom\n');
  assert.equal(summary.commands[0].seq, 5);
  assert.equal(summary.filesChanged.length, 1);
  assert.equal(summary.filesChanged[0].path, 'a.txt');
  assert.equal(summary.workspaceChanged.patchSha256, 'patchhash');
  assert.equal(summary.activityCount, 2);
  assert.deepEqual(summary.kindCounts, { command: 1, status: 1 });
  assert.deepEqual(summary.usage, { input_tokens: 7, output_tokens: 3 });
  assert.equal(summary.durationMs, 60); // run.started (seq 2) -> run.finished (seq 8): 6 * 10ms
  assert.equal(summary.origin, 'test');
});

test('replay v1: non-zero / failed / cancelled / incomplete summaries', () => {
  const failed = withEnvelope([
    ...NEW_RUN.slice(0, 4),
    { type: 'workspace.changed', payload: { files: [], patchSha256: 'x', headBefore: null, headAfter: null } },
    { type: 'run.failed', payload: { error: { code: 'AGENT_ERROR', message: 'agent exited with code 2', exitCode: 2, reason: 'nonzero_exit' } } },
  ]);
  const s1 = replayEvents(failed);
  assert.equal(s1.status, 'failed');
  assert.deepEqual(s1.error, {
    message: 'agent exited with code 2',
    code: 'AGENT_ERROR',
    exitCode: 2,
    reason: 'nonzero_exit',
  });
  assert.equal(s1.exitCode, 2);
  assert.equal(s1.stopReason, 'error');

  const cancelled = withEnvelope([
    ...NEW_RUN.slice(0, 4),
    { type: 'run.cancelled', payload: { reason: 'cancelled_by_user' } },
  ]);
  const s2 = replayEvents(cancelled);
  assert.equal(s2.status, 'cancelled');
  assert.equal(s2.cancelledReason, 'cancelled_by_user');
  assert.equal(s2.stopReason, 'cancelled');

  const incomplete = replayEvents(withEnvelope(NEW_RUN.slice(0, 4)));
  assert.equal(incomplete.status, 'incomplete');
  assert.equal(incomplete.endedAt, null);
  assert.equal(incomplete.durationMs, null);
});

test('replay v1: unknown passive events while running are ignored and listed; elsewhere rejected', () => {
  const withUnknown = withEnvelope([
    ...NEW_RUN.slice(0, 4),
    { type: 'rate_limit.event', payload: { note: 'x' } },
    ...NEW_RUN.slice(4),
  ]);
  const summary = replayEvents(withUnknown);
  assert.equal(summary.status, 'succeeded');
  assert.deepEqual(summary.unknownTypes, ['rate_limit.event']);

  const unknownAfterTerminal = withEnvelope([...NEW_RUN, { type: 'rate_limit.event', payload: {} }]);
  assert.throws(() => replayEvents(unknownAfterTerminal), StateTransitionError);
});

test('replay: seq ordering, contiguous seq, schema version, envelope validation', () => {
  const events = withEnvelope(NEW_RUN);
  const reordered = [...events].reverse();
  assert.deepEqual(replayEvents(reordered), replayEvents(events));

  const gap = events.map((e) => ({ ...e }));
  gap[4].seq = 99;
  assert.throws(() => replayEvents(gap), /non-monotonic seq/);

  const badVersion = events.map((e) => ({ ...e }));
  badVersion[0].v = 2;
  assert.throws(() => replayEvents(badVersion), /unsupported event schema version/);

  const badPayload = events.map((e) => ({ ...e }));
  badPayload[1].payload = [];
  assert.throws(() => replayEvents(badPayload), /invalid payload/);

  assert.throws(() => replayEvents([]), /empty event log/);
});

test('replay: negative wall-clock duration is clamped to 0 and flagged', () => {
  const events = withEnvelope(NEW_RUN);
  events[events.length - 1].ts = new Date(Date.parse(events[1].ts) - 5000).toISOString();
  const summary = replayEvents(events);
  assert.equal(summary.durationMs, 0);
  assert.equal(summary.clockAnomaly, true);
});

test('replay legacy v0: old prototype log yields basic info with legacy:true', () => {
  const events = withEnvelope(LEGACY_RUN, { runId: 'run_old_1' });
  const summary = replayEvents(events);
  assert.equal(summary.legacy, true);
  assert.equal(summary.runId, 'run_old_1');
  assert.equal(summary.status, 'succeeded');
  assert.equal(summary.goal, 'legacy goal');
  assert.equal(summary.verifyCommand, 'npm test');
  assert.deepEqual(summary.provider, { name: 'anthropic', model: 'claude-old' });
  assert.equal(summary.stepsStarted, 1);
  assert.equal(summary.stepsCompleted, 1);
  assert.equal(summary.llmCalls, 1);
  assert.equal(summary.toolCalls, 1);
  assert.equal(summary.verifyAttempts, 1);
  assert.equal(summary.verified, true);
  assert.equal(summary.handoffs, 1);
  assert.equal(summary.finalText, 'legacy done');
  assert.equal(summary.filesChanged.length, 1);
  assert.equal(summary.filesChanged[0].path, 'a.txt');
  assert.equal(summary.agent, null);
  assert.deepEqual(summary.commands, []);
  assert.equal(summary.error, null);
  assert.equal(typeof summary.durationMs, 'number');
  assert.ok(summary.durationMs > 0);
});

test('replay legacy v0: budget_exceeded and failed logs remain readable', () => {
  const budget = replayEvents(
    withEnvelope([
      LEGACY_RUN[0],
      { type: 'run.started', payload: {} },
      { type: 'step.started', payload: { step: 1 } },
      { type: 'budget.exceeded', payload: { limit: 'maxSteps' } },
    ]),
  );
  assert.equal(budget.legacy, true);
  assert.equal(budget.status, 'budget_exceeded');
  assert.equal(budget.stopReason, 'maxSteps');
  assert.equal(isTerminalState(budget.status), true);

  const failed = replayEvents(
    withEnvelope([
      LEGACY_RUN[0],
      { type: 'run.started', payload: {} },
      { type: 'run.failed', payload: { error: { message: 'boom', name: 'Error', code: 'X', retryable: false } } },
    ]),
  );
  assert.equal(failed.legacy, true);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error.message, 'boom');
  assert.equal(failed.error.code, 'X');

  const incomplete = replayEvents(withEnvelope([LEGACY_RUN[0], { type: 'run.started', payload: {} }]));
  assert.equal(incomplete.legacy, true);
  assert.equal(incomplete.status, 'incomplete');
});

test('EventLog: envelope v=1, monotonic seq, single writer, terminal irreversibility', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-events-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'events.jsonl');
  const seen = [];
  const log = new EventLog({ runId: 'run_e1', filePath: file, clock: () => Date.parse('2026-12-30T00:00:00.000Z'), onEvent: (e) => seen.push(e.seq) });

  assert.throws(() => log.append('agent.session', { sessionId: 's' }), StateTransitionError); // not running yet
  assert.throws(() => log.append('unknown.event', {}), StateTransitionError);

  const q = log.append('run.queued', { task: { goal: 'g', agent: { id: 'claude-code' }, permission: 'default' }, workspace: { dir: '/p', baselineHead: null }, origin: 'test' });
  assert.equal(q.v, EVENT_SCHEMA_VERSION);
  assert.equal(q.seq, 1);
  assert.equal(q.ts, '2026-12-30T00:00:00.000Z');
  assert.equal(q.type, 'run.queued');
  log.append('run.started', {});
  log.append('agent.launched', { agent: { id: 'claude-code', version: '1' }, cwd: '/p', permission: 'default' });
  log.append('agent.session', { sessionId: 's1' });
  log.append('run.finished', { finalText: 'ok', exitCode: 0 });
  assert.throws(() => log.append('agent.session', { sessionId: 'again' }), StateTransitionError);
  assert.throws(() => log.append('run.finished', { finalText: 'ok', exitCode: 0 }), StateTransitionError);
  assert.deepEqual(seen, [1, 2, 3, 4, 5]);

  // Single writer: a fresh EventLog refuses a non-empty file.
  assert.throws(() => new EventLog({ runId: 'run_e1', filePath: file }), /single writer/);

  const events = readEvents(file);
  assert.equal(events.length, 5);
  assert.equal(events.truncatedTail, false);
  assert.equal(events[0].type, 'run.queued');
  assert.equal(events[4].type, 'run.finished');
});

test('readEvents: torn last line is dropped with truncatedTail; bad middle/terminated lines throw', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-events-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const good = JSON.stringify({ v: 1, seq: 1, ts: '2026-12-30T00:00:00.000Z', runId: 'r', type: 'run.queued', payload: {} });

  const torn = path.join(dir, 'torn.jsonl');
  fs.writeFileSync(torn, `${good}\n{"v":1,"seq":2,"type":"run.star`);
  const tornEvents = readEvents(torn);
  assert.equal(tornEvents.length, 1);
  assert.equal(tornEvents.truncatedTail, true);

  const middleBad = path.join(dir, 'middle.jsonl');
  fs.writeFileSync(middleBad, `${good}\nnot-json\n${good}\n`);
  assert.throws(() => readEvents(middleBad), /invalid JSON event line/);

  const terminatedLastBad = path.join(dir, 'last.jsonl');
  fs.writeFileSync(terminatedLastBad, `${good}\nnot-json\n`);
  assert.throws(() => readEvents(terminatedLastBad), /invalid JSON event line/);

  const empty = path.join(dir, 'empty.jsonl');
  fs.writeFileSync(empty, '');
  const emptyEvents = readEvents(empty);
  assert.equal(emptyEvents.length, 0);
  assert.equal(emptyEvents.truncatedTail, false);
});

test('run-state: terminal states are unique and irreversible; passive events need running', () => {
  assert.equal(nextState(null, 'run.queued'), 'queued');
  assert.equal(nextState('queued', 'run.started'), 'running');
  assert.equal(nextState('running', 'agent.session'), 'running');
  assert.equal(nextState('running', 'workspace.changed'), 'running');
  assert.equal(nextState('running', 'run.finished'), 'succeeded');
  assert.equal(nextState('queued', 'run.failed'), 'failed');
  assert.equal(nextState('running', 'run.cancelled'), 'cancelled');
  for (const terminal of ['succeeded', 'failed', 'cancelled']) {
    assert.equal(isTerminalState(terminal), true);
    assert.throws(() => nextState(terminal, 'run.failed'), StateTransitionError);
  }
  assert.throws(() => nextState('queued', 'agent.session'), StateTransitionError);
  assert.throws(() => nextState('queued', 'run.finished'), StateTransitionError);
  assert.throws(() => nextState(null, 'run.started'), StateTransitionError);
  assert.equal(isTerminalState('budget_exceeded'), true); // legacy state
});
