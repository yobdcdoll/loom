import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ACTIVITY_SUMMARY_MAX,
  clipText,
  createActiveRunRegistry,
  summarizeActivity,
} from '../src/active-runs.js';
import { runTask } from '../src/runner.js';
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

function makeControlledAdapter({ id = 'claude-code', displayName = 'Claude Code (fake)', model = 'fake-model' } = {}) {
  const runs = [];
  const permissionProfiles = {
    default: { id: 'default', label: 'Edit files and run commands', description: 'desc', isSandbox: false },
  };
  const adapter = {
    id,
    displayName,
    permissionProfiles,
    capabilities: { supportsFollowup: true, resume: true },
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
      runs.push(ctl);
      if (opts.signal) opts.signal.addEventListener('abort', () => resolveDone(), { once: true });
      opts.onSpawn?.({ pid: 4242, command: 'fake' });
      opts.onEvent({
        type: 'agent.session',
        payload: { sessionId: opts.resume || opts.sessionId, model },
      });
      await finished;
      const sessionId = opts.resume || opts.sessionId;
      if (opts.signal?.aborted) {
        return { status: 'cancelled', isError: false, finalText: null, exitCode: null, sessionId, spawned: true, pid: 4242 };
      }
      return { status: 'completed', isError: false, finalText: 'done', exitCode: 0, sessionId, spawned: true, pid: 4242 };
    },
  };
  return { adapter, runs };
}

test('active-run activity summaries: existing event vocabulary maps to short English one-liners', () => {
  const activity = (kind, payload = {}) => summarizeActivity({ type: 'agent.activity', payload: { kind, ...payload } });

  assert.deepEqual(summarizeActivity({ type: 'run.started', payload: {} }), { kind: 'starting', summary: 'Starting…' });
  assert.deepEqual(summarizeActivity({ type: 'agent.launched', payload: {} }), {
    kind: 'starting',
    summary: 'Starting agent…',
  });
  assert.deepEqual(summarizeActivity({ type: 'agent.session', payload: {} }), {
    kind: 'connecting',
    summary: 'Connecting to agent…',
  });
  assert.deepEqual(summarizeActivity({ type: 'user.message', payload: {} }), {
    kind: 'message',
    summary: 'Reading your message…',
  });
  assert.deepEqual(summarizeActivity({ type: 'workspace.changed', payload: {} }), {
    kind: 'finishing',
    summary: 'Wrapping up…',
  });
  assert.equal(summarizeActivity({ type: 'run.queued', payload: {} }), null);
  assert.equal(summarizeActivity({ type: 'run.finished', payload: {} }), null);
  assert.equal(summarizeActivity({ type: 'run.failed', payload: {} }), null);
  assert.equal(summarizeActivity({ type: 'run.cancelled', payload: {} }), null);

  assert.deepEqual(activity('thinking', { summary: 'private chain of thought' }), {
    kind: 'thinking',
    summary: 'Thinking…',
  });
  assert.deepEqual(activity('message', { summary: '  Working   on the fix  ' }), {
    kind: 'message',
    summary: 'Working on the fix',
  });
  assert.deepEqual(activity('message', { summary: '' }), { kind: 'message', summary: 'Responding…' });

  // Commands never echo the raw command line (only the generic label).
  const command = activity('command', {
    summary: 'curl -H "Authorization: Bearer sk-live-secret" https://example.test',
    detail: { command: 'curl -H "Authorization: Bearer sk-live-secret" https://example.test', output: 'secret' },
  });
  assert.deepEqual(command, { kind: 'command', summary: 'Running command…' });
  assert.ok(!JSON.stringify(command).includes('sk-live-secret'));
  assert.ok(!JSON.stringify(command).includes('curl'));

  // Tool kinds: Bash/PowerShell and codex command tool_use -> command; edit -> file; read/search -> generic.
  assert.deepEqual(
    activity('tool_use', { summary: 'Bash: rm -rf /secret/path', detail: { name: 'Bash', toolClass: 'command', inputSummary: 'rm -rf /secret/path' } }),
    { kind: 'command', summary: 'Running command…' },
  );
  assert.deepEqual(
    activity('tool_use', { summary: 'PowerShell: Get-Content C:\\secret.txt', detail: { name: 'PowerShell' } }),
    { kind: 'command', summary: 'Running command…' },
  );
  assert.deepEqual(
    activity('tool_use', { summary: 'Edit /secret/file.js', detail: { name: 'Edit', toolClass: 'file_edit' } }),
    { kind: 'file_edit', summary: 'Writing file…' },
  );
  assert.deepEqual(activity('file_edit', { summary: 'Write /secret/file.js' }), {
    kind: 'file_edit',
    summary: 'Writing file…',
  });
  assert.deepEqual(activity('tool_use', { detail: { name: 'Read' } }), { kind: 'reading', summary: 'Reading file…' });
  assert.deepEqual(activity('tool_use', { detail: { name: 'Grep' } }), {
    kind: 'searching',
    summary: 'Searching files…',
  });
  assert.deepEqual(activity('tool_use', { detail: { name: 'SomethingNew' } }), {
    kind: 'tool',
    summary: 'Using tool…',
  });
  assert.deepEqual(activity('tool_result', { summary: 'Bash ok: secret output' }), {
    kind: 'tool_result',
    summary: 'Reviewing tool output…',
  });
  assert.deepEqual(activity('subagent', { summary: 'Subagent: stuff' }), {
    kind: 'subagent',
    summary: 'Running subagent…',
  });
  assert.deepEqual(activity('status', { summary: 'result: success' }), { kind: 'finishing', summary: 'Wrapping up…' });
  assert.deepEqual(activity('question', {}), { kind: 'waiting', summary: 'Waiting for your input…' });
  assert.deepEqual(activity('raw', { summary: 'raw stdout with token sk-123' }), {
    kind: 'working',
    summary: 'Working…',
  });
  assert.deepEqual(activity('brand-new-kind', { summary: 'whatever' }), {
    kind: 'working',
    summary: 'Working…',
  });
  assert.deepEqual(summarizeActivity({ type: 'some.unknown.event', payload: {} }), {
    kind: 'working',
    summary: 'Working…',
  });
  assert.deepEqual(summarizeActivity(null), { kind: 'working', summary: 'Working…' });

  // Bounded message summary.
  const long = activity('message', { summary: 'a'.repeat(500) });
  assert.equal(long.kind, 'message');
  assert.equal(long.summary.length, ACTIVITY_SUMMARY_MAX);
  assert.ok(long.summary.endsWith('…'));
  assert.equal(clipText('  a   b  ', 10), 'a b');
});

test('active-run registry: whitelisted fields, sorting by startedAt, updates, title sync, removal', () => {
  const registry = createActiveRunRegistry();
  const seen = [];
  const unsubscribe = registry.subscribe((runs) => seen.push(runs));

  registry.start({
    runId: 'run_b',
    projectId: 'prj_2',
    projectName: 'Second',
    sessionId: 'ses_b',
    sessionTitle: 'Later run',
    agentId: 'codex',
    agentDisplayName: 'Codex',
    model: null,
    startedAt: '2026-12-31T10:00:05.000Z',
    lastActivity: { kind: 'thinking', summary: 'Thinking…', ts: '2026-12-31T10:00:06.000Z' },
    // Sensitive / unlisted fields must never enter the public snapshot.
    goal: 'deploy with sk-secret-goal',
    dir: 'C:\\Users\\secret\\project',
    dataDir: '/secret/data',
    command: 'rm -rf /',
    token: 'sk-secret-token',
  });
  registry.start({
    runId: 'run_a',
    projectId: 'prj_1',
    projectName: 'First',
    sessionId: 'ses_a',
    sessionTitle: 'Earlier run',
    agentId: 'claude-code',
    agentDisplayName: 'Claude Code',
    model: 'sonnet',
    startedAt: '2026-12-31T10:00:01.000Z',
    lastActivity: { kind: 'command', summary: 'Running command…', ts: '2026-12-31T10:00:02.000Z' },
  });

  let snap = registry.snapshot();
  assert.deepEqual(
    snap.map((r) => r.runId),
    ['run_a', 'run_b'],
    'sorted by startedAt ascending',
  );
  for (const entry of snap) {
    assert.deepEqual(Object.keys(entry).sort(), SNAPSHOT_KEYS);
    assert.ok(!('goal' in entry) && !('dir' in entry) && !('dataDir' in entry) && !('command' in entry) && !('token' in entry));
  }
  const json = JSON.stringify(snap);
  for (const secret of ['sk-secret-goal', 'sk-secret-token', 'C:\\\\Users\\\\secret', '/secret/data', 'rm -rf']) {
    assert.ok(!json.includes(secret), `snapshot must not leak ${secret}`);
  }
  assert.deepEqual(snap[1].lastActivity, {
    kind: 'thinking',
    summary: 'Thinking…',
    ts: '2026-12-31T10:00:06.000Z',
  });

  // Same startedAt ties break by runId.
  registry.start({ runId: 'run_c', startedAt: '2026-12-31T10:00:01.000Z' });
  assert.deepEqual(
    registry.snapshot().map((r) => r.runId),
    ['run_a', 'run_c', 'run_b'],
  );
  registry.finish('run_c');

  // update(): changes notify; identical values do not.
  const before = seen.length;
  const updated = registry.update('run_a', {
    model: 'opus',
    lastActivity: { kind: 'thinking', summary: 'Thinking…', ts: '2026-12-31T10:00:09.000Z' },
  });
  assert.equal(updated.model, 'opus');
  assert.equal(seen.length, before + 1);
  registry.update('run_a', {
    model: 'opus',
    lastActivity: { kind: 'thinking', summary: 'Thinking…', ts: '2026-12-31T10:00:09.000Z' },
  });
  assert.equal(seen.length, before + 1, 'no notification when nothing changed');

  // Activity summaries are bounded and sanitized on update too.
  registry.update('run_a', {
    lastActivity: { kind: 'message', summary: 'z'.repeat(400), ts: '2026-12-31T10:00:10.000Z' },
  });
  const bounded = registry.get('run_a').lastActivity.summary;
  assert.ok(bounded.length <= ACTIVITY_SUMMARY_MAX);
  assert.ok(bounded.endsWith('…'));

  // Session rename updates matching active runs only.
  assert.equal(registry.updateSessionTitle('ses_a', 'Renamed session'), 1);
  assert.equal(registry.get('run_a').sessionTitle, 'Renamed session');
  assert.equal(registry.get('run_b').sessionTitle, 'Later run');
  assert.equal(registry.updateSessionTitle('ses_missing', 'Nope'), 0);

  // Subscriber errors never break updates or other subscribers.
  const broken = registry.subscribe(() => {
    throw new Error('boom');
  });
  assert.equal(registry.listenerCount(), 2);
  registry.update('run_b', { model: 'gpt-5' });
  assert.equal(registry.get('run_b').model, 'gpt-5');
  broken();
  assert.equal(registry.listenerCount(), 1);

  // finish() removes the row and notifies once; repeating is a no-op.
  const countBeforeFinish = seen.length;
  assert.equal(registry.finish('run_a'), true);
  assert.equal(registry.finish('run_a'), false);
  assert.equal(seen.length, countBeforeFinish + 1);
  assert.deepEqual(
    registry.snapshot().map((r) => r.runId),
    ['run_b'],
  );
  assert.equal(seen.at(-1).length, 1);

  unsubscribe();
  assert.equal(registry.listenerCount(), 0);
  registry.finish('run_b');
  assert.equal(seen.length, countBeforeFinish + 1, 'no callbacks after unsubscribe');
});

test('runner publishes live active-run metadata (start, activity, model) and removes it on finish', async (t) => {
  const dataDir = makeTempDir(t, 'loom-active-data-');
  const projDir = makeTempDir(t, 'loom-active-proj-');
  const registry = createActiveRunRegistry();
  const { adapter, runs } = makeControlledAdapter();
  const snapshots = [];
  const unsubscribe = registry.subscribe((runsSnap) => snapshots.push(runsSnap));

  const pending = runTask({
    goal: 'Fix the failing test with sk-secret-goal',
    dir: projDir,
    projectId: 'prj_demo',
    projectName: 'Demo Project',
    sessionId: 'ses_demo123',
    sessionTitle: 'Fix the failing test',
    agentId: 'claude-code',
    agentDisplayName: 'Claude Code (fake)',
    adapter,
    dataDir,
    activeRunRegistry: registry,
  });

  await waitFor(() => registry.size() === 1, { label: 'active run registered' });
  let entry = registry.snapshot()[0];
  assert.deepEqual(Object.keys(entry).sort(), SNAPSHOT_KEYS);
  assert.equal(entry.runId.startsWith('run_'), true);
  assert.equal(entry.projectId, 'prj_demo');
  assert.equal(entry.projectName, 'Demo Project');
  assert.equal(entry.sessionId, 'ses_demo123');
  assert.equal(entry.sessionTitle, 'Fix the failing test');
  assert.equal(entry.agentId, 'claude-code');
  assert.equal(entry.agentDisplayName, 'Claude Code (fake)');
  assert.equal(entry.model, 'fake-model');
  assert.match(entry.startedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(entry.lastActivity.kind, 'connecting');
  assert.equal(entry.lastActivity.summary, 'Connecting to agent…');
  assert.match(entry.lastActivity.ts, /^\d{4}-\d{2}-\d{2}T/);

  let json = JSON.stringify(registry.snapshot());
  assert.ok(!json.includes(projDir), 'project dir path must not leak');
  assert.ok(!json.includes('sk-secret-goal'), 'goal text must not leak');

  runs[0].emit('agent.activity', { kind: 'thinking', summary: 'private reasoning' });
  entry = registry.snapshot()[0];
  assert.equal(entry.lastActivity.kind, 'thinking');
  assert.equal(entry.lastActivity.summary, 'Thinking…');
  assert.ok(!JSON.stringify(registry.snapshot()).includes('private reasoning'));

  runs[0].emit('agent.activity', {
    kind: 'command',
    summary: 'curl -H "Authorization: Bearer sk-live-secret" https://example.test',
    detail: { command: 'curl -H "Authorization: Bearer sk-live-secret" https://example.test', exitCode: 0, output: 'secret' },
  });
  entry = registry.snapshot()[0];
  assert.equal(entry.lastActivity.kind, 'command');
  assert.equal(entry.lastActivity.summary, 'Running command…');
  json = JSON.stringify(registry.snapshot());
  assert.ok(!json.includes('sk-live-secret'));
  assert.ok(!json.includes('curl'));

  runs[0].emit('agent.activity', { kind: 'message', summary: 'm'.repeat(300), detail: { text: 'm'.repeat(300) } });
  entry = registry.snapshot()[0];
  assert.equal(entry.lastActivity.kind, 'message');
  assert.equal(entry.lastActivity.summary.length, ACTIVITY_SUMMARY_MAX);
  assert.ok(entry.lastActivity.summary.endsWith('…'));

  runs[0].done();
  const result = await pending;
  assert.equal(result.summary.status, 'succeeded');
  assert.deepEqual(registry.snapshot(), []);
  assert.equal(snapshots.at(-1).length, 0);

  unsubscribe();
  assert.equal(registry.listenerCount(), 0);
});

test('runner removes cancelled runs from active-run registry', async (t) => {
  const dataDir = makeTempDir(t, 'loom-active-cancel-data-');
  const projDir = makeTempDir(t, 'loom-active-cancel-proj-');
  const registry = createActiveRunRegistry();
  const { adapter } = makeControlledAdapter();
  const controller = new AbortController();

  const pending = runTask({
    goal: 'Cancel me',
    dir: projDir,
    projectId: 'prj_cancel',
    projectName: 'Cancel Project',
    sessionId: 'ses_cancel',
    sessionTitle: 'Cancel session',
    adapter,
    dataDir,
    activeRunRegistry: registry,
    signal: controller.signal,
  });

  await waitFor(() => registry.size() === 1, { label: 'cancellable run registered' });
  controller.abort('user-cancelled');
  const result = await pending;
  assert.equal(result.summary.status, 'cancelled');
  assert.deepEqual(registry.snapshot(), []);
  await waitFor(() => registry.size() === 0, { label: 'cancelled run removed' });
});

test('concurrent active runs across projects are ordered by startedAt and removed independently', async (t) => {
  const dataDir = makeTempDir(t, 'loom-active-multi-data-');
  const projA = makeTempDir(t, 'loom-active-multi-a-');
  const projB = makeTempDir(t, 'loom-active-multi-b-');
  const registry = createActiveRunRegistry();
  let clock = 1_700_000_000_000;
  const now = () => {
    clock += 1000;
    return clock;
  };
  const a = makeControlledAdapter({ id: 'claude-code', displayName: 'Claude Code' });
  const b = makeControlledAdapter({ id: 'codex', displayName: 'Codex', model: null });

  const pendingA = runTask({
    goal: 'Run A',
    dir: projA,
    projectId: 'prj_a',
    projectName: 'Alpha',
    sessionId: 'ses_a',
    sessionTitle: 'Alpha session',
    agentId: 'claude-code',
    agentDisplayName: 'Claude Code',
    adapter: a.adapter,
    dataDir,
    runId: 'run_a',
    now,
    activeRunRegistry: registry,
  });
  await waitFor(() => registry.size() === 1, { label: 'run A registered' });

  const pendingB = runTask({
    goal: 'Run B',
    dir: projB,
    projectId: 'prj_b',
    projectName: 'Beta',
    sessionId: 'ses_b',
    sessionTitle: 'Beta session',
    agentId: 'codex',
    agentDisplayName: 'Codex',
    adapter: b.adapter,
    dataDir,
    runId: 'run_b',
    now,
    activeRunRegistry: registry,
  });
  await waitFor(() => registry.size() === 2, { label: 'run B registered' });

  assert.deepEqual(
    registry.snapshot().map((r) => r.runId),
    ['run_a', 'run_b'],
    'oldest startedAt first, across projects',
  );
  assert.equal(registry.snapshot()[1].agentDisplayName, 'Codex');
  assert.equal(registry.snapshot()[1].model, null);

  b.runs[0].done();
  await pendingB;
  assert.deepEqual(
    registry.snapshot().map((r) => r.runId),
    ['run_a'],
    'finished run disappears while the other keeps running',
  );

  a.runs[0].done();
  await pendingA;
  assert.deepEqual(registry.snapshot(), []);
});
