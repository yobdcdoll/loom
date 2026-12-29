import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createScriptedProvider } from '../src/providers/scripted.js';
import { runTask } from '../src/runner.js';
import { EventLog, readEvents } from '../src/events.js';
import { replayEvents } from '../src/replay.js';
import {
  nextState,
  isTerminalState,
  StateTransitionError,
  EVENT_TYPES,
  PASSIVE_EVENT_TYPES,
  describeTransitions,
} from '../src/run-state.js';
import { makeTempDir, nodeCommand } from './_helpers.js';

const PASS_VERIFY = { command: nodeCommand('process.exit(0)') };

const TERMINAL_EVENT_TYPES = new Set(['run.finished', 'run.failed', 'run.cancelled', 'budget.exceeded']);

function setup(t) {
  const workDir = makeTempDir(t, 'baton-work-');
  const dataDir = makeTempDir(t, 'baton-data-');
  return { workDir, dataDir };
}

test('replaying the events file reproduces the live run summary exactly and deterministically', async (t) => {
  const { workDir, dataDir } = setup(t);
  const provider = createScriptedProvider([
    { type: 'tool_call', name: 'run_command', arguments: { command: nodeCommand("console.log('replay-me')") } },
    { type: 'text', text: 'Replayed.' },
  ]);
  const result = await runTask({
    goal: 'Replay check',
    verify: PASS_VERIFY,
    inputs: [workDir],
    context: { any: 'free-form json', nested: { a: [1, 2, 3] } },
    budget: { maxSteps: 4, maxMs: 15_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });

  const fromFile = readEvents(result.logPath);
  assert.deepEqual(fromFile, result.events);

  const replayed = replayEvents(fromFile);
  const replayedAgain = replayEvents(fromFile);
  assert.deepEqual(replayed, result.summary);
  assert.equal(JSON.stringify(replayed), JSON.stringify(result.summary));
  assert.deepEqual(replayedAgain, replayed);

  // The replayed summary is a pure function of events: mutating the returned
  // object doesn't affect later replays.
  replayed.goal = 'mutated';
  assert.equal(replayEvents(fromFile).goal, 'Replay check');

  // File is JSONL with exactly one JSON object per line and the mandated fields.
  const rawLines = fs.readFileSync(result.logPath, 'utf8').split(/\r?\n/).filter((l) => l.trim() !== '');
  assert.equal(rawLines.length, result.events.length);
  for (const [index, line] of rawLines.entries()) {
    const parsed = JSON.parse(line);
    assert.deepEqual(Object.keys(parsed).sort(), ['payload', 'runId', 'seq', 'ts', 'type', 'v']);
    assert.equal(parsed.v, 1);
    assert.equal(parsed.seq, index + 1);
    assert.equal(parsed.runId, result.runId);
    assert.equal(Number.isNaN(Date.parse(parsed.ts)), false);
  }
});

test('event seq is strictly monotonic (1..N, step 1) for every outcome', async (t) => {
  const { workDir, dataDir } = setup(t);

  const scenarios = [
    {
      name: 'succeeded',
      provider: () => createScriptedProvider([{ type: 'text', text: 'done' }]),
      budget: { maxSteps: 3, maxMs: 10_000 },
    },
    {
      name: 'budget_exceeded',
      provider: () => createScriptedProvider([{ type: 'text', text: 'done' }]),
      budget: { maxSteps: 0, maxMs: 10_000 },
    },
    {
      name: 'failed',
      provider: () => createScriptedProvider([]),
      budget: { maxSteps: 3, maxMs: 10_000 },
    },
    {
      name: 'cancelled',
      provider: () => createScriptedProvider([{ type: 'text', text: 'done' }]),
      budget: { maxSteps: 3, maxMs: 10_000 },
      aborted: true,
    },
  ];

  for (const scenario of scenarios) {
    const controller = new AbortController();
    if (scenario.aborted) controller.abort('pre-aborted');
    const result = await runTask({
      goal: `seq monotonic: ${scenario.name}`,
      verify: PASS_VERIFY,
      budget: scenario.budget,
      provider: scenario.provider(),
      toolContext: { dir: workDir },
      dataDir,
      signal: controller.signal,
    });

    assert.equal(result.summary.status, scenario.name);
    const seqs = result.events.map((e) => e.seq);
    assert.deepEqual(seqs, seqs.map((_, i) => i + 1), `seqs for ${scenario.name}`);
    const terminals = result.events.filter((e) => TERMINAL_EVENT_TYPES.has(e.type));
    assert.equal(terminals.length, 1, `exactly one terminal event for ${scenario.name}`);
    assert.equal(result.events.at(-1).type, terminals[0].type, 'terminal event must be last');
    assert.equal(result.summary.durationMs >= 0, true);
    for (const ev of result.events) {
      assert.equal(ev.v, 1);
      assert.equal(typeof ev.ts, 'string');
      assert.equal(ev.runId, result.runId);
      assert.equal(typeof ev.payload, 'object');
      assert.ok(ev.payload !== null && !Array.isArray(ev.payload));
    }
  }
});

test('replay orders by seq (reordered array replays identically); duplicates/gaps still reject', () => {
  const base = [
    { seq: 1, ts: new Date().toISOString(), runId: 'r1', type: 'run.queued', payload: { task: { goal: 'g', inputs: [], context: {} }, budget: {}, provider: 'p' } },
    { seq: 2, ts: new Date().toISOString(), runId: 'r1', type: 'run.started', payload: {} },
    { seq: 3, ts: new Date().toISOString(), runId: 'r1', type: 'step.started', payload: { step: 1 } },
    { seq: 4, ts: new Date().toISOString(), runId: 'r1', type: 'run.finished', payload: { finalText: 'x' } },
  ];
  // Legacy pre-v0 events (no `v` field) are treated as v=1.
  assert.equal(replayEvents(base).status, 'succeeded');

  // Consumers order by seq: a shuffled array yields the same summary.
  const swapped = [base[3], base[1], base[0], base[2]];
  assert.deepEqual(replayEvents(swapped), replayEvents(base));

  const duplicated = base.map((e) => ({ ...e }));
  duplicated[3].seq = 3;
  assert.throws(() => replayEvents(duplicated), /non-monotonic seq/);

  const skipped = base.map((e) => ({ ...e }));
  skipped[2].seq = 7;
  assert.throws(() => replayEvents(skipped), /non-monotonic seq/);

  assert.throws(() => replayEvents([]), /empty event log/);
  assert.throws(() => replayEvents(base.map((e, i) => (i === 1 ? { ...e, runId: 'other' } : e))), /runId mismatch/);
});

test('terminal states are unique and irreversible on replay: any event after a terminal event rejects', () => {
  const ts = new Date().toISOString();
  const prefix = [
    { seq: 1, ts, runId: 'r1', type: 'run.queued', payload: { task: { goal: 'g', inputs: [], context: {} }, budget: {}, provider: 'p' } },
    { seq: 2, ts, runId: 'r1', type: 'run.started', payload: {} },
  ];
  const terminals = [
    ['run.finished', { finalText: 'ok' }],
    ['run.failed', { error: { message: 'bad' } }],
    ['run.cancelled', { reason: 'bye' }],
    ['budget.exceeded', { limit: 'maxSteps', limitValue: 1, observed: 1 }],
  ];

  for (const [type, payload] of terminals) {
    const log = [...prefix, { seq: 3, ts, runId: 'r1', type, payload }];
    const summary = replayEvents(log);
    assert.equal(isTerminalState(summary.status), true);
    assert.equal(summary.endedAt, ts);

    const withSecondTerminal = [...log, { seq: 4, ts, runId: 'r1', type: 'run.failed', payload: { error: { message: 'second' } } }];
    assert.throws(() => replayEvents(withSecondTerminal), StateTransitionError);

    const withPassive = [...log, { seq: 4, ts, runId: 'r1', type: 'step.started', payload: { step: 2 } }];
    assert.throws(() => replayEvents(withPassive), StateTransitionError);
  }

  // In-progress logs replay as status "incomplete" with no endedAt.
  const inProgress = replayEvents([...prefix, { seq: 3, ts, runId: 'r1', type: 'step.started', payload: { step: 1 } }]);
  assert.equal(inProgress.status, 'incomplete');
  assert.equal(inProgress.lastState, 'running');
  assert.equal(inProgress.endedAt, null);
  assert.equal(inProgress.durationMs, null);
  assert.equal(inProgress.stopReason, null);
});

test('state machine table: legal transitions allowed, everything else rejected', () => {
  assert.equal(nextState(null, 'run.queued'), 'queued');
  assert.equal(nextState('queued', 'run.started'), 'running');
  assert.equal(nextState('running', 'run.finished'), 'succeeded');
  assert.equal(nextState('queued', 'run.failed'), 'failed');
  assert.equal(nextState('running', 'run.failed'), 'failed');
  assert.equal(nextState('queued', 'run.cancelled'), 'cancelled');
  assert.equal(nextState('running', 'run.cancelled'), 'cancelled');
  assert.equal(nextState('running', 'budget.exceeded'), 'budget_exceeded');

  for (const type of PASSIVE_EVENT_TYPES) {
    assert.equal(nextState('running', type), 'running');
    assert.throws(() => nextState('queued', type), StateTransitionError);
  }

  assert.throws(() => nextState(null, 'run.started'), StateTransitionError);
  assert.throws(() => nextState(null, 'step.started'), StateTransitionError);
  assert.throws(() => nextState('queued', 'run.finished'), StateTransitionError);
  assert.throws(() => nextState('queued', 'budget.exceeded'), StateTransitionError);
  assert.throws(() => nextState('running', 'run.queued'), StateTransitionError);
  assert.throws(() => nextState('running', 'run.started'), StateTransitionError);
  assert.throws(() => nextState('running', 'nope'), StateTransitionError);

  // Every terminal state rejects every known event type.
  for (const state of ['succeeded', 'failed', 'cancelled', 'budget_exceeded']) {
    assert.equal(isTerminalState(state), true);
    for (const type of EVENT_TYPES) {
      assert.throws(() => nextState(state, type), StateTransitionError, `${state} + ${type}`);
    }
  }

  const transitions = describeTransitions();
  assert.deepEqual(
    transitions.running.map((t) => `${t.event}->${t.to}`).sort(),
    [
      'budget.exceeded->budget_exceeded',
      'run.cancelled->cancelled',
      'run.failed->failed',
      'run.finished->succeeded',
    ].sort(),
  );
});

test('EventLog refuses to append after a terminal event and keeps seq monotonic', () => {
  const log = new EventLog({ runId: 'r1' });
  log.append('run.queued', { task: { goal: 'g', inputs: [], context: {} }, budget: {}, provider: 'p' });
  log.append('run.started', {});
  log.append('run.finished', { finalText: 'ok' });
  assert.equal(log.state, 'succeeded');
  assert.throws(() => log.append('step.started', { step: 1 }), StateTransitionError);
  assert.throws(() => log.append('run.failed', { error: { message: 'x' } }), StateTransitionError);
  assert.throws(() => log.append('budget.exceeded', { limit: 'maxMs' }), StateTransitionError);
  assert.deepEqual(log.events.map((e) => e.seq), [1, 2, 3]);
  assert.throws(() => log.append('run.queued', null), TypeError);
  assert.throws(() => new EventLog({ runId: '' }), TypeError);
});

test('event log paths are confined to dataDir/runs/<runId>/events.jsonl and never overwrite', async (t) => {
  const { workDir, dataDir } = setup(t);
  const provider = createScriptedProvider([{ type: 'text', text: 'once' }]);
  const first = await runTask({
    goal: 'first',
    verify: PASS_VERIFY,
    budget: { maxSteps: 2, maxMs: 10_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
    runId: 'run_fixed_id',
  });
  assert.equal(first.logPath, path.join(dataDir, 'runs', 'run_fixed_id', 'events.jsonl'));

  await assert.rejects(
    () =>
      runTask({
        goal: 'second',
        verify: PASS_VERIFY,
        budget: { maxSteps: 2, maxMs: 10_000 },
        provider: createScriptedProvider([{ type: 'text', text: 'twice' }]),
        toolContext: { dir: workDir },
        dataDir,
        runId: 'run_fixed_id',
      }),
    /already exists/,
  );
  // Original log untouched.
  assert.equal(replayEvents(readEvents(first.logPath)).finalText, 'once');
});
