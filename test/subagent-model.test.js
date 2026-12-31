import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SUBAGENT_COPY,
  SUBAGENT_STATUS_LABELS,
  SUBAGENT_STATUS_TONES,
  buildSubagentLabel,
  collectSubagents,
  createSubagentNavState,
  deriveSubagentStatus,
  extractSubagentsFromEvents,
  findSubagent,
  formatSubagentDuration,
  groupSubagentsForMenu,
  reduceSubagentNav,
  resolveSubagentNav,
  subagentChain,
  subagentDurationMs,
  subagentKey,
  subagentsButtonLabel,
  truncateSubagentLabel,
} from '../src/web/public/subagent-model.js';

const T = (sec) => new Date(Date.parse('2026-12-31T14:00:00.000Z') + sec * 1000).toISOString();

function act(kind, payload, sec) {
  return {
    v: 1,
    seq: sec + 1,
    ts: T(sec),
    runId: 'run_1',
    type: 'agent.activity',
    payload: { kind, ...payload },
  };
}

function subagentEvent(sec, { toolUseId, description, prompt = '', subagentType = '', parentToolUseId = null, runInBackground = false }) {
  const detail = { description, prompt, toolUseId };
  if (subagentType) detail.subagentType = subagentType;
  if (runInBackground !== false) detail.runInBackground = runInBackground;
  return act('subagent', { detail, parentToolUseId, toolUseId }, sec);
}

function toolResultEvent(sec, { toolUseId, ok = true, outputSummary = '', parentToolUseId = null, name = 'Agent' }) {
  return act('tool_result', { detail: { toolUseId, ok, outputSummary, name }, parentToolUseId, toolUseId }, sec);
}

test('subagent model: labels, fallbacks, type chip text and truncation', () => {
  assert.equal(
    buildSubagentLabel({ subagentType: 'Explore', description: 'Search files related to slugify' }),
    'Explore · Search files related to slugify',
  );
  assert.equal(buildSubagentLabel({ description: 'Only a description' }), 'Only a description');
  assert.equal(buildSubagentLabel({ subagentType: 'Plan' }), 'Plan');
  assert.equal(buildSubagentLabel({ subagentType: 'Plan', prompt: 'First line of the task\nsecond line' }), 'Plan · First line of the task');
  assert.equal(buildSubagentLabel({}), 'Subagent');
  assert.equal(buildSubagentLabel({ prompt: 'Prompt-only task' }), 'Prompt-only task');
  assert.equal(buildSubagentLabel({ subagentType: 'Explore', description: '  spaces\n collapse  ' }), 'Explore · spaces collapse');

  const long = 'Explore · ' + 'x'.repeat(100);
  const clipped = truncateSubagentLabel(long, 20);
  assert.equal(clipped.length, 20);
  assert.ok(clipped.endsWith('…'));
  assert.equal(truncateSubagentLabel('short', 20), 'short');
  assert.equal(subagentsButtonLabel(0), 'Subagents (0)');
  assert.equal(subagentsButtonLabel(3), 'Subagents (3)');
  assert.equal(subagentKey('run_a', 'toolu_1'), 'run_a:toolu_1');
});

test('subagent model: status derivation (running/completed/failed/stopped/incomplete), never pending', () => {
  assert.equal(deriveSubagentStatus({ status: 'pending', result: null, turnActive: true, turnFinalized: false }), 'running');
  assert.equal(deriveSubagentStatus({ status: 'pending', result: { ok: true, output: 'done' }, turnActive: true, turnFinalized: false }), 'completed');
  assert.equal(deriveSubagentStatus({ status: 'ok', result: { ok: true, output: '' }, turnActive: false, turnFinalized: true, turnStatus: 'succeeded' }), 'completed');
  assert.equal(deriveSubagentStatus({ status: 'error', result: { ok: false, output: 'boom' }, turnFinalized: true, turnStatus: 'succeeded' }), 'failed');
  assert.equal(deriveSubagentStatus({ status: 'pending', result: { ok: false, output: '' }, turnFinalized: true, turnStatus: 'failed' }), 'failed');
  assert.equal(deriveSubagentStatus({ status: 'error', result: null, turnFinalized: true, turnStatus: 'failed' }), 'failed');
  assert.equal(deriveSubagentStatus({ status: 'pending', result: null, turnActive: false, turnFinalized: true, turnStatus: 'succeeded' }), 'incomplete');
  assert.equal(deriveSubagentStatus({ status: 'pending', result: null, turnActive: false, turnFinalized: true, turnStatus: 'failed' }), 'incomplete');
  assert.equal(deriveSubagentStatus({ status: 'pending', result: null, turnActive: false, turnFinalized: true, turnStatus: 'cancelled' }), 'stopped');
  assert.equal(deriveSubagentStatus({ status: 'pending', result: null, turnActive: false, turnFinalized: true, turnStatus: 'budget_exceeded' }), 'stopped');
  // Live turn with no result -> Running; replay not finalized/not active -> Incomplete (never pending).
  assert.equal(deriveSubagentStatus({ status: 'pending', result: null, turnActive: true }), 'running');
  assert.equal(deriveSubagentStatus({ status: 'pending', result: null }), 'incomplete');
  for (const status of ['running', 'completed', 'failed', 'stopped', 'incomplete']) {
    assert.ok(SUBAGENT_STATUS_LABELS[status], `label for ${status}`);
    assert.ok(SUBAGENT_STATUS_TONES[status], `tone for ${status}`);
  }
  assert.equal(SUBAGENT_STATUS_LABELS.completed, 'Completed');
  assert.equal(SUBAGENT_STATUS_LABELS.cancelled, undefined, 'cancelled maps to Stopped');
});

test('subagent model: duration from timestamps, live elapsed, missing timestamps never fabricated', () => {
  const base = { startedAt: '2026-12-31T14:00:00.000Z', endedAt: '2026-12-31T14:00:08.000Z', status: 'completed' };
  assert.equal(subagentDurationMs(base), 8000);
  assert.equal(formatSubagentDuration(8000, { running: false }), '8s');
  assert.equal(formatSubagentDuration(42_000, { running: true }), '0:42');
  assert.equal(formatSubagentDuration(62_000, { running: false }), '1m 2s');
  assert.equal(formatSubagentDuration(400, { running: false }), '400ms');
  assert.equal(formatSubagentDuration(null), '');
  assert.equal(formatSubagentDuration(NaN), '');

  const running = { startedAt: '2026-12-31T14:00:00.000Z', endedAt: null, status: 'running' };
  assert.equal(subagentDurationMs(running, { now: Date.parse('2026-12-31T14:00:42.000Z') }), 42_000);
  assert.equal(formatSubagentDuration(subagentDurationMs(running, { now: Date.parse('2026-12-31T14:00:42.000Z') }), { running: true }), '0:42');

  // Missing startedAt / endedAt (not running) -> null, no invented n/a or 0s.
  assert.equal(subagentDurationMs({ startedAt: null, endedAt: null, status: 'completed' }), null);
  assert.equal(subagentDurationMs({ startedAt: '2026-12-31T14:00:00.000Z', endedAt: null, status: 'incomplete' }), null);
  assert.equal(formatSubagentDuration(subagentDurationMs({ startedAt: null, status: 'running' }, { now: Date.now() }), { running: true }), '');
});

test('subagent model: collectSubagents from the client step model (cross-turn, multiple, nested, background, missing result)', () => {
  const turns = [
    {
      runId: 'run_2',
      turnIndex: 2,
      active: false,
      finalized: true,
      summary: { status: 'succeeded' },
      steps: [
        { type: 'message', text: 'main output' },
        {
          type: 'subagent',
          toolUseId: 'sub_root_2',
          subagentType: 'Explore',
          description: 'Second turn task',
          prompt: 'Find things',
          runInBackground: true,
          status: 'ok',
          startedAt: T(10),
          endedAt: T(18),
          result: { ok: true, output: 'Done in turn 2' },
          steps: [
            { type: 'command', toolClass: 'command', command: 'ls' },
            {
              type: 'subagent',
              toolUseId: 'sub_nested_2',
              subagentType: 'Plan',
              description: 'Nested plan',
              status: 'ok',
              startedAt: T(11),
              endedAt: T(16),
              result: { ok: true, output: 'Nested result' },
              steps: [{ type: 'command', toolClass: 'command', command: 'pwd' }],
            },
          ],
        },
      ],
    },
    {
      runId: 'run_1',
      turnIndex: 1,
      active: false,
      finalized: true,
      summary: { status: 'succeeded' },
      steps: [
        {
          type: 'subagent',
          toolUseId: 'sub_a',
          subagentType: 'Explore',
          description: 'Search files related to slugify',
          status: 'ok',
          startedAt: T(0),
          endedAt: T(8),
          result: { ok: true, output: 'Found tests' },
          steps: [
            { type: 'thinking', text: 'look' },
            { type: 'command', toolClass: 'command', command: 'ls tests' },
          ],
        },
        {
          type: 'subagent',
          toolUseId: 'sub_b',
          subagentType: 'Plan',
          description: 'Check edge cases',
          status: 'pending',
          startedAt: T(1),
          endedAt: null,
          result: null,
          steps: [],
        },
      ],
    },
  ];
  const subs = collectSubagents(turns);
  assert.deepEqual(
    subs.map((s) => [s.turnIndex, s.toolUseId, s.key, s.status]),
    [
      [1, 'sub_a', 'run_1:sub_a', 'completed'],
      [1, 'sub_b', 'run_1:sub_b', 'incomplete'],
      [2, 'sub_root_2', 'run_2:sub_root_2', 'completed'],
      [2, 'sub_nested_2', 'run_2:sub_nested_2', 'completed'],
    ],
    'ordered by turn then parent before nested children',
  );
  const first = subs[0];
  assert.equal(first.label, 'Explore · Search files related to slugify');
  assert.equal(first.stepCount, 2);
  assert.equal(first.commandCount, 1);
  assert.equal(first.startedAt, T(0));
  assert.equal(first.endedAt, T(8));
  assert.equal(first.statusLabel, 'Completed');
  assert.equal(first.resultOutput, 'Found tests');

  const missing = subs[1];
  assert.equal(missing.result, null);
  assert.equal(missing.endedAt, null);
  assert.equal(subagentDurationMs(missing, { now: Date.parse(T(100)) }), null, 'missing result on finalized turn -> no fabricated duration');

  const root = subs[2];
  assert.equal(root.runInBackground, true);
  assert.equal(root.stepCount, 2, 'direct child steps include the nested subagent');
  assert.equal(root.commandCount, 1, 'the direct ls command belongs to the root subagent');
  assert.equal(subs[3].depth, 1);
  assert.equal(subs[3].parentKey, 'run_2:sub_root_2');
  assert.deepEqual(subs[3].pathKeys, ['run_2:sub_root_2', 'run_2:sub_nested_2']);

  // Chain for nested breadcrumb; findSubagent by key.
  assert.deepEqual(
    subagentChain(subs, 'run_2:sub_nested_2').map((d) => d.toolUseId),
    ['sub_root_2', 'sub_nested_2'],
  );
  assert.equal(findSubagent(subs, 'run_1:sub_a').description, 'Search files related to slugify');
  assert.equal(findSubagent(subs, 'nope'), null);
  assert.deepEqual(subagentChain(subs, 'nope'), []);
});

test('subagent model: collectSubagents running vs stopped for active/cancelled turns', () => {
  const runningTurn = {
    runId: 'run_live',
    turnIndex: 1,
    active: true,
    finalized: false,
    steps: [
      {
        type: 'subagent',
        toolUseId: 'sub_live',
        subagentType: 'Explore',
        description: 'Live task',
        status: 'pending',
        startedAt: T(0),
        endedAt: null,
        result: null,
        steps: [{ type: 'thinking', text: 'working' }],
      },
    ],
  };
  const subs = collectSubagents([runningTurn]);
  assert.equal(subs[0].status, 'running');
  assert.equal(subs[0].statusLabel, 'Running');
  assert.equal(
    formatSubagentDuration(subagentDurationMs(subs[0], { now: Date.parse(T(42)) }), { running: true }),
    '0:42',
  );

  const stoppedTurn = {
    runId: 'run_stop',
    turnIndex: 1,
    active: false,
    finalized: true,
    summary: { status: 'cancelled' },
    steps: [
      {
        type: 'subagent',
        toolUseId: 'sub_stop',
        subagentType: 'Plan',
        description: 'Cancelled task',
        status: 'pending',
        startedAt: T(0),
        endedAt: null,
        result: null,
        steps: [],
      },
    ],
  };
  assert.equal(collectSubagents([stoppedTurn])[0].status, 'stopped');
});

test('subagent model: extractSubagentsFromEvents associates toolUseId/parentToolUseId, tool_result, nested, background, missing result', () => {
  const turn1Events = [
    subagentEvent(0, {
      toolUseId: 'toolu_agent_1',
      description: 'Search files related to slugify',
      prompt: 'Find the slugify implementation and tests',
      subagentType: 'Explore',
    }),
    act('thinking', { detail: { text: 'Look in src and tests' }, parentToolUseId: 'toolu_agent_1' }, 1),
    act('tool_use', { detail: { name: 'Read', inputSummary: 'src/slugify.js', toolUseId: 'toolu_read_1' }, parentToolUseId: 'toolu_agent_1', toolUseId: 'toolu_read_1' }, 2),
    toolResultEvent(3, { toolUseId: 'toolu_read_1', outputSummary: 'export function slugify...', parentToolUseId: 'toolu_agent_1', name: 'Read' }),
    act('command', { detail: { command: 'ls tests', exitCode: 0, ok: true, output: 'test_slugify.py', toolUseId: 'toolu_bash_1' }, parentToolUseId: 'toolu_agent_1', toolUseId: 'toolu_bash_1' }, 4),
    act('message', { detail: { text: 'Found tests/test_slugify.py.' }, parentToolUseId: 'toolu_agent_1' }, 5),
    toolResultEvent(8, { toolUseId: 'toolu_agent_1', outputSummary: 'Found tests/test_slugify.py.' }),
    subagentEvent(9, { toolUseId: 'toolu_agent_2', description: 'Check existing tests', subagentType: 'Plan' }),
  ];
  const turn2Events = [
    subagentEvent(20, { toolUseId: 'toolu_agent_3', description: 'Cross-turn task', subagentType: 'Explore', runInBackground: true }),
    subagentEvent(21, { toolUseId: 'toolu_agent_4', description: 'Nested plan', subagentType: 'Plan', parentToolUseId: 'toolu_agent_3' }),
    act('command', { detail: { command: 'pwd', exitCode: 0, ok: true, toolUseId: 'toolu_nested_bash' }, parentToolUseId: 'toolu_agent_4', toolUseId: 'toolu_nested_bash' }, 22),
    toolResultEvent(23, { toolUseId: 'toolu_nested_bash', parentToolUseId: 'toolu_agent_4', name: 'Bash', outputSummary: '/repo' }),
    toolResultEvent(25, { toolUseId: 'toolu_agent_4', parentToolUseId: 'toolu_agent_3', outputSummary: 'Nested done' }),
    act('message', { detail: { text: 'Root summary' }, parentToolUseId: 'toolu_agent_3' }, 26),
    toolResultEvent(28, { toolUseId: 'toolu_agent_3', outputSummary: 'Root done' }),
  ];
  const turns = [
    { runId: 'run_b', turnIndex: 2, active: false, finalized: true, status: 'succeeded', events: turn2Events },
    { runId: 'run_a', turnIndex: 1, active: false, finalized: true, status: 'succeeded', events: turn1Events },
  ];
  const subs = extractSubagentsFromEvents(turns);
  assert.deepEqual(
    subs.map((s) => [s.turnIndex, s.toolUseId, s.label, s.status, s.depth]),
    [
      [1, 'toolu_agent_1', 'Explore · Search files related to slugify', 'completed', 0],
      [1, 'toolu_agent_2', 'Plan · Check existing tests', 'incomplete', 0],
      [2, 'toolu_agent_3', 'Explore · Cross-turn task', 'completed', 0],
      [2, 'toolu_agent_4', 'Plan · Nested plan', 'completed', 1],
    ],
  );
  const first = subs[0];
  assert.equal(first.key, 'run_a:toolu_agent_1');
  assert.equal(first.startedAt, T(0));
  assert.equal(first.endedAt, T(8));
  assert.equal(subagentDurationMs(first), 8000);
  assert.equal(first.resultOutput, 'Found tests/test_slugify.py.');
  assert.equal(first.resultOk, true);
  assert.equal(first.stepCount, 4, 'thinking + Read + ls command + message');
  assert.equal(first.commandCount, 1);
  assert.equal(first.prompt, 'Find the slugify implementation and tests');

  const open = subs[1];
  assert.equal(open.result, null);
  assert.equal(open.endedAt, null);
  assert.equal(open.status, 'incomplete', 'turn finalized without tool_result');

  const root = subs[2];
  assert.equal(root.runInBackground, true);
  assert.equal(root.resultOutput, 'Root done');
  assert.equal(root.stepCount, 2, 'message + nested subagent');
  assert.equal(root.commandCount, 0, 'nested command belongs to the nested subagent');
  const nested = subs[3];
  assert.equal(nested.parentKey, 'run_b:toolu_agent_3');
  assert.deepEqual(nested.pathKeys, ['run_b:toolu_agent_3', 'run_b:toolu_agent_4']);
  assert.equal(nested.commandCount, 1);
  assert.equal(nested.stepCount, 1);
  assert.equal(nested.resultOutput, 'Nested done');
});

test('subagent model: event extraction handles out-of-order nested activity, failure, and Codex (no subagent events)', () => {
  // Internal activity arrives before the subagent call row (placeholder case in app.js).
  const outOfOrder = [
    act('thinking', { detail: { text: 'early' }, parentToolUseId: 'toolu_late', toolUseId: null }, 0),
    subagentEvent(1, { toolUseId: 'toolu_late', description: 'Late row', subagentType: 'Explore' }),
    toolResultEvent(4, { toolUseId: 'toolu_late', ok: false, outputSummary: 'failed' }),
  ];
  const subs = extractSubagentsFromEvents([
    { runId: 'run_late', turnIndex: 1, active: false, finalized: true, status: 'succeeded', events: outOfOrder },
  ]);
  assert.equal(subs.length, 1);
  assert.equal(subs[0].status, 'failed');
  assert.equal(subs[0].statusLabel, 'Failed');
  assert.equal(subs[0].resultOutput, 'failed');
  assert.equal(subagentDurationMs(subs[0]), 3000);

  // A child whose subagent call arrives after nested activity still resolves its parent.
  const parentAfterChild = [
    subagentEvent(0, { toolUseId: 'toolu_root', description: 'Root', subagentType: 'Explore' }),
    act('thinking', { detail: { text: 'child work' }, parentToolUseId: 'toolu_child' }, 1),
    subagentEvent(2, { toolUseId: 'toolu_child', description: 'Child', subagentType: 'Plan', parentToolUseId: 'toolu_root' }),
    toolResultEvent(3, { toolUseId: 'toolu_child', parentToolUseId: 'toolu_root', outputSummary: 'child done' }),
    toolResultEvent(5, { toolUseId: 'toolu_root', outputSummary: 'root done' }),
  ];
  const nested = extractSubagentsFromEvents([
    { runId: 'run_nest', turnIndex: 1, active: false, finalized: true, status: 'succeeded', events: parentAfterChild },
  ]);
  assert.deepEqual(
    nested.map((s) => [s.toolUseId, s.depth, s.parentKey]),
    [
      ['toolu_root', 0, null],
      ['toolu_child', 1, 'run_nest:toolu_root'],
    ],
  );

  // Codex / agents that never emit subagent activities -> empty list (no fabrication).
  const codexEvents = [
    act('message', { detail: { text: 'working' }, parentToolUseId: null, toolUseId: null }, 0),
    act('tool_use', { detail: { name: 'shell', inputSummary: 'ls', toolUseId: 'cx_1' }, parentToolUseId: null, toolUseId: 'cx_1' }, 1),
    act('command', { detail: { command: 'ls', exitCode: 0, ok: true, toolUseId: 'cx_1' }, parentToolUseId: null, toolUseId: 'cx_1' }, 2),
    act('message', { detail: { text: 'done' }, parentToolUseId: null, toolUseId: null }, 3),
  ];
  assert.deepEqual(
    extractSubagentsFromEvents([
      { runId: 'run_codex', turnIndex: 1, active: false, finalized: true, status: 'succeeded', events: codexEvents },
    ]),
    [],
  );
  assert.deepEqual(extractSubagentsFromEvents([]), []);
});

test('subagent model: live running -> completed through the event extractor; menu groups and live additions', () => {
  const liveEvents = [
    subagentEvent(0, { toolUseId: 'toolu_run', description: 'Running now', subagentType: 'Explore' }),
    act('thinking', { detail: { text: 'working' }, parentToolUseId: 'toolu_run' }, 1),
  ];
  const running = extractSubagentsFromEvents([
    { runId: 'run_live', turnIndex: 1, active: true, finalized: false, events: liveEvents },
  ]);
  assert.equal(running[0].status, 'running');
  assert.equal(
    formatSubagentDuration(subagentDurationMs(running[0], { now: Date.parse(T(42)) }), { running: true }),
    '0:42',
  );

  const groupedRunning = groupSubagentsForMenu(running, 'run_live:toolu_run', { now: Date.parse(T(42)) });
  assert.equal(groupedRunning.length, 1);
  assert.equal(groupedRunning[0].turnIndex, 1);
  assert.equal(groupedRunning[0].items[0].selected, true);
  assert.equal(groupedRunning[0].items[0].statusLabel, 'Running');
  assert.equal(groupedRunning[0].items[0].durationText, '0:42');

  const completed = extractSubagentsFromEvents([
    {
      runId: 'run_live',
      turnIndex: 1,
      active: true,
      finalized: false,
      events: [...liveEvents, toolResultEvent(8, { toolUseId: 'toolu_run', outputSummary: 'All set' })],
    },
  ]);
  assert.equal(completed[0].status, 'completed');
  assert.equal(completed[0].resultOutput, 'All set');
  assert.equal(completed[0].endedAt, T(8));

  // A new subagent appearing live is added to the next menu grouping.
  const withNew = extractSubagentsFromEvents([
    { runId: 'run_live', turnIndex: 1, active: true, finalized: false, events: [...liveEvents, subagentEvent(9, { toolUseId: 'toolu_new', description: 'New one', subagentType: 'Plan' })] },
    { runId: 'run_prev', turnIndex: 0, active: false, finalized: true, status: 'succeeded', events: [subagentEvent(0, { toolUseId: 'toolu_old', description: 'Older', subagentType: 'Explore' })] },
  ]);
  const menu = groupSubagentsForMenu(withNew, null, { now: Date.parse(T(20)) });
  assert.deepEqual(menu.map((g) => g.turnIndex), [0, 1], 'cross-turn ordering by turn');
  assert.deepEqual(menu[1].items.map((i) => i.key), ['run_live:toolu_run', 'run_live:toolu_new']);
  assert.equal(menu[1].items[1].selected, false);
  assert.equal(menu[0].items[0].statusLabel, 'Incomplete');
});

test('subagent model: breadcrumb navigation state machine (open/switch/main/reset/missing)', () => {
  let nav = createSubagentNavState();
  assert.deepEqual(nav, { activeKey: null, notice: '' });

  nav = reduceSubagentNav(nav, { type: 'open', key: 'run_1:sub_a' });
  assert.equal(nav.activeKey, 'run_1:sub_a');
  assert.equal(nav.notice, '');

  nav = reduceSubagentNav(nav, { type: 'switch', key: 'run_2:sub_b' });
  assert.equal(nav.activeKey, 'run_2:sub_b');

  nav = reduceSubagentNav(nav, { type: 'open', key: '' });
  assert.equal(nav.activeKey, 'run_2:sub_b', 'empty key ignored');

  nav = reduceSubagentNav(nav, { type: 'main' });
  assert.equal(nav.activeKey, null);
  assert.equal(nav.notice, '');

  // Session switch / view switch reset back to Main.
  nav = reduceSubagentNav({ activeKey: 'x', notice: 'n' }, { type: 'session-changed' });
  assert.deepEqual(nav, { activeKey: null, notice: '' });
  nav = reduceSubagentNav({ activeKey: 'x', notice: 'n' }, { type: 'view-changed' });
  assert.deepEqual(nav, { activeKey: null, notice: '' });

  // Missing target -> Main + notice; open clears notice.
  nav = reduceSubagentNav({ activeKey: 'gone', notice: '' }, { type: 'target-missing' });
  assert.deepEqual(nav, { activeKey: null, notice: SUBAGENT_COPY.missing });
  nav = reduceSubagentNav(nav, { type: 'dismiss-notice' });
  assert.deepEqual(nav, { activeKey: null, notice: '' });
  nav = reduceSubagentNav({ activeKey: null, notice: SUBAGENT_COPY.missing }, { type: 'open', key: 'k' });
  assert.deepEqual(nav, { activeKey: 'k', notice: '' });
  assert.deepEqual(reduceSubagentNav(nav, { type: 'bogus' }), nav);

  const subs = [
    { key: 'r:a', parentKey: null },
    { key: 'r:b', parentKey: 'r:a' },
  ];
  assert.deepEqual(resolveSubagentNav({ activeKey: null, notice: '' }, subs), {
    activeKey: null,
    active: null,
    chain: [],
    missing: false,
  });
  const resolved = resolveSubagentNav({ activeKey: 'r:b', notice: '' }, subs);
  assert.equal(resolved.missing, false);
  assert.equal(resolved.active.key, 'r:b');
  assert.deepEqual(resolved.chain.map((d) => d.key), ['r:a', 'r:b']);
  const missing = resolveSubagentNav({ activeKey: 'r:gone', notice: '' }, subs);
  assert.equal(missing.missing, true);
  assert.equal(missing.active, null);
});

test('subagent copy: exact one-shot notice from docs/experience.md (English, default)', () => {
  assert.equal(
    SUBAGENT_COPY.notice,
    "Read-only subagent view. This subagent ran once and returned its result to the main agent — it can't be messaged, resumed, or dispatched again from here. To try again, go back to Main and ask the main agent.",
  );
  assert.equal(SUBAGENT_COPY.backToMain, 'Back to Main');
  assert.equal(SUBAGENT_COPY.resultTitle, 'Subagent result');
  for (const value of Object.values(SUBAGENT_COPY)) {
    assert.equal(/[\u3000-\u9fff]/.test(value), false, `English-only copy: ${value}`);
  }
});
