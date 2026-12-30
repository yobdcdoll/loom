import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { runTask } from '../src/runner.js';
import { readEvents } from '../src/events.js';
import { replayEvents } from '../src/replay.js';
import { capEventPayload, EVENT_CAPS } from '../src/event-caps.js';
import { makeTempDir, writeScript, makeFakeAdapter, waitFor, isProcessAlive } from './_helpers.js';

const EMIT = "const emit = (o) => process.stdout.write(JSON.stringify(o) + '\\n');\n";

const SUCCESS_SCRIPT = `
const fs = require('fs');
${EMIT}
fs.writeFileSync('hello.txt', 'hello from fake agent\\n');
emit({ type: 'system', subtype: 'init', session_id: 'sess-ok-1', model: 'fake-model', claude_code_version: '9.9.9', permissionMode: 'acceptEdits' });
emit({ type: 'assistant', session_id: 'sess-ok-1', message: { role: 'assistant', model: 'fake-model', content: [{ type: 'text', text: 'working on it' }] } });
emit({ type: 'assistant', session_id: 'sess-ok-1', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'node -v' } }] } });
emit({ type: 'user', session_id: 'sess-ok-1', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: false, content: 'v24.1.0\\n' }] } });
emit({ type: 'result', subtype: 'success', is_error: false, session_id: 'sess-ok-1', result: 'done: created hello.txt', usage: { input_tokens: 10, output_tokens: 5 } });
`;

test('run success: fake Claude stream -> event sequence, summary, workspace.changed, patch, meta', async (t) => {
  const dir = makeTempDir(t, 'baton-run-');
  const scriptPath = writeScript(t, SUCCESS_SCRIPT);
  const dataDir = makeTempDir(t, 'baton-data-');
  const adapter = makeFakeAdapter({ scriptPath });

  const result = await runTask({
    goal: 'create hello.txt',
    dir,
    projectId: 'prj_test',
    dataDir,
    adapter,
    origin: 'test',
  });

  const { events, summary, logPath, metaPath } = result;
  assert.equal(summary.status, 'succeeded');
  assert.equal(summary.legacy, false);
  assert.equal(summary.goal, 'create hello.txt');
  assert.equal(summary.projectId, 'prj_test');
  assert.equal(summary.exitCode, 0);
  assert.equal(summary.finalText, 'done: created hello.txt');
  assert.deepEqual(summary.agent, {
    id: 'claude-code',
    permission: 'default',
    version: '9.9.9',
    sessionId: 'sess-ok-1',
    model: 'fake-model',
  });
  assert.equal(summary.workspace.dir, dir);
  assert.equal(summary.commands.length, 1);
  assert.equal(summary.commands[0].command, 'node -v');
  assert.equal(summary.commands[0].exitCode, 0);
  assert.equal(summary.commands[0].ok, true);
  assert.ok(summary.commands[0].output.includes('v24.1.0'));
  assert.equal(summary.filesChanged.length, 1);
  assert.equal(summary.filesChanged[0].path, 'hello.txt');
  assert.equal(summary.filesChanged[0].change, 'added');
  assert.ok(summary.workspaceChanged.patchSha256);
  assert.equal(summary.usage.input_tokens, 10);
  assert.equal(typeof summary.durationMs, 'number');
  assert.ok(summary.durationMs >= 0);

  // Event order / shape (ADR §3).
  assert.equal(events[0].type, 'run.queued');
  assert.equal(events[0].v, 1);
  assert.equal(events[0].payload.task.goal, 'create hello.txt');
  assert.deepEqual(events[0].payload.task.agent, { id: 'claude-code' });
  assert.equal(events[0].payload.task.permission, 'default');
  assert.equal(events[0].payload.projectId, 'prj_test');
  assert.equal(events[0].payload.origin, 'test');
  assert.equal(events[1].type, 'run.started');
  assert.deepEqual(events[1].payload, {});
  assert.equal(events[2].type, 'agent.launched');
  assert.deepEqual(events[2].payload, {
    agent: { id: 'claude-code', version: '9.9.9' },
    cwd: dir,
    permission: 'default',
  });
  assert.ok(events.some((e) => e.type === 'agent.session' && e.payload.sessionId === 'sess-ok-1'));
  const kinds = events.filter((e) => e.type === 'agent.activity').map((e) => e.payload.kind);
  assert.ok(kinds.includes('message'));
  assert.ok(kinds.includes('command'));
  assert.ok(kinds.includes('status'));
  const changed = events.find((e) => e.type === 'workspace.changed');
  assert.ok(changed);
  assert.equal(changed.payload.files[0].path, 'hello.txt');
  assert.equal(changed.payload.headBefore, null);
  assert.equal(events.at(-1).type, 'run.finished');
  assert.deepEqual(events.at(-1).payload, { finalText: 'done: created hello.txt', exitCode: 0 });
  assert.equal(events.filter((e) => e.type === 'workspace.outside_changed').length, 0);

  // seq monotonic + live summary === replay summary.
  events.forEach((e, i) => assert.equal(e.seq, i + 1));
  const replayed = replayEvents(readEvents(logPath));
  assert.deepEqual(summary, replayed);

  // Artifacts.
  assert.ok(fs.existsSync(path.join(result.runDir, 'workspace.patch')));
  const patch = fs.readFileSync(path.join(result.runDir, 'workspace.patch'), 'utf8');
  assert.ok(patch.includes('hello.txt'));
  assert.ok(fs.existsSync(path.join(result.runDir, 'meta.json')));
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  assert.equal(meta.runId, result.runId);
  assert.equal(meta.goal, 'create hello.txt');
  assert.equal(meta.projectId, 'prj_test');
  assert.equal(meta.status, 'succeeded');
  assert.equal(meta.exitCode, 0);
  assert.equal(meta.agent.id, 'claude-code');
  assert.equal(meta.agent.version, '9.9.9');
  assert.equal(meta.agent.permission, 'default');
  assert.equal(meta.agent.sessionId, 'sess-ok-1');
  assert.equal(meta.agent.model, 'fake-model');
  assert.equal(meta.workspace.dir, dir);
  assert.equal(typeof meta.startedAt, 'string');
  assert.equal(typeof meta.endedAt, 'string');
  assert.equal(typeof meta.durationMs, 'number');
});

test('run success: outside-project write is recorded as workspace.outside_changed fact, never fails the run', async (t) => {
  const dir = makeTempDir(t, 'baton-outside-');
  const scriptPath = writeScript(
    t,
    `
const fs = require('fs');
const path = require('path');
${EMIT}
fs.writeFileSync(path.join('..', 'outside.txt'), 'written outside');
emit({ type: 'system', subtype: 'init', session_id: 'sess-out', model: 'm' });
emit({ type: 'result', subtype: 'success', is_error: false, session_id: 'sess-out', result: 'ok', usage: {} });
`,
  );
  const dataDir = makeTempDir(t, 'baton-data-');
  const result = await runTask({ goal: 'touch outside', dir, dataDir, adapter: makeFakeAdapter({ scriptPath }) });
  const { events, summary } = result;
  assert.equal(summary.status, 'succeeded');
  const outsideEvents = events.filter((e) => e.type === 'workspace.outside_changed');
  assert.equal(outsideEvents.length, 1);
  assert.ok(outsideEvents[0].payload.paths.includes('outside.txt'));
  assert.equal(outsideEvents[0].payload.gitChanged, false);
  assert.equal(summary.outsideChanges.length, 1);
  assert.equal(summary.outsideChanges[0].gitChanged, false);
  // outside_changed is before the terminal event and does not alter it.
  assert.equal(events.at(-1).type, 'run.finished');
  assert.equal(events.at(-2).type, 'workspace.outside_changed');
  assert.equal(events.at(-3).type, 'workspace.changed');
});

test('run failure: agent result is_error -> run.failed AGENT_ERROR (agent_error) even on exit 0', async (t) => {
  const dir = makeTempDir(t, 'baton-iserr-');
  const scriptPath = writeScript(
    t,
    `
${EMIT}
emit({ type: 'system', subtype: 'init', session_id: 'sess-err', model: 'm' });
emit({ type: 'result', subtype: 'error_max_turns', is_error: true, session_id: 'sess-err', result: 'Reached max turns', usage: { input_tokens: 1 } });
`,
  );
  const dataDir = makeTempDir(t, 'baton-data-');
  const result = await runTask({ goal: 'x', dir, dataDir, adapter: makeFakeAdapter({ scriptPath }) });
  assert.equal(result.summary.status, 'failed');
  assert.equal(result.summary.exitCode, 0);
  assert.equal(result.summary.error.code, 'AGENT_ERROR');
  assert.equal(result.summary.error.reason, 'agent_error');
  assert.equal(result.summary.error.exitCode, 0);
  assert.equal(result.summary.error.message, 'agent reported an error (error_max_turns)');
  assert.equal(result.events.at(-1).type, 'run.failed');
  const meta = JSON.parse(fs.readFileSync(result.metaPath, 'utf8'));
  assert.equal(meta.status, 'failed');
  assert.equal(meta.error.code, 'AGENT_ERROR');
});

test('run failure: non-zero exit -> run.failed AGENT_ERROR (nonzero_exit) with exitCode', async (t) => {
  const dir = makeTempDir(t, 'baton-nz-');
  const scriptPath = writeScript(t, 'process.exit(3);\n');
  const dataDir = makeTempDir(t, 'baton-data-');
  const result = await runTask({ goal: 'x', dir, dataDir, adapter: makeFakeAdapter({ scriptPath }) });
  assert.equal(result.summary.status, 'failed');
  assert.equal(result.summary.exitCode, 3);
  assert.equal(result.summary.error.code, 'AGENT_ERROR');
  assert.equal(result.summary.error.reason, 'nonzero_exit');
  assert.equal(result.summary.error.exitCode, 3);
  assert.equal(result.events.at(-1).type, 'run.failed');
  assert.ok(result.events.some((e) => e.type === 'workspace.changed'));
});

test('spawn failures: unavailable detect() and ENOENT spawn -> run.failed SPAWN_FAILED (no run.started)', async (t) => {
  const dir = makeTempDir(t, 'baton-spawn-');
  const dataDir = makeTempDir(t, 'baton-data-');

  const unavailable = makeFakeAdapter({
    scriptPath: writeScript(t, ''),
    detect: { available: false, reason: 'claude executable not found on PATH' },
  });
  const r1 = await runTask({ goal: 'x', dir, dataDir, adapter: unavailable });
  assert.equal(r1.summary.status, 'failed');
  assert.equal(r1.summary.error.code, 'SPAWN_FAILED');
  assert.match(r1.summary.error.message, /claude executable not found/);
  assert.deepEqual(r1.events.map((e) => e.type), ['run.queued', 'run.failed']);
  assert.equal(r1.summary.agent.version, null);

  const missingBin = makeFakeAdapter({
    scriptPath: writeScript(t, ''),
    overrides: {
      buildLaunch: () => ({ command: path.join(dir, 'definitely-not-a-real-binary-12345.exe'), args: [] }),
    },
  });
  const r2 = await runTask({ goal: 'x', dir, dataDir, adapter: missingBin });
  assert.equal(r2.summary.status, 'failed');
  assert.equal(r2.summary.error.code, 'SPAWN_FAILED');
  assert.match(r2.summary.error.message, /failed to spawn/);
  assert.deepEqual(r2.events.map((e) => e.type), ['run.queued', 'run.failed']);
  const meta = JSON.parse(fs.readFileSync(r2.metaPath, 'utf8'));
  assert.equal(meta.status, 'failed');
  assert.equal(meta.error.code, 'SPAWN_FAILED');
});

test('adapter failures: createParser() throwing or parser.feed() throwing -> run.failed ADAPTER_ERROR', async (t) => {
  const dir = makeTempDir(t, 'baton-adapter-');
  const dataDir = makeTempDir(t, 'baton-data-');

  const noParser = makeFakeAdapter({
    scriptPath: writeScript(t, ''),
    overrides: {
      createParser: () => {
        throw new Error('parser boom');
      },
    },
  });
  const r1 = await runTask({ goal: 'x', dir, dataDir, adapter: noParser });
  assert.equal(r1.summary.status, 'failed');
  assert.equal(r1.summary.error.code, 'ADAPTER_ERROR');
  assert.match(r1.summary.error.message, /createParser\(\) failed: parser boom/);
  assert.deepEqual(r1.events.map((e) => e.type), ['run.queued', 'run.failed']);

  const badFeed = makeFakeAdapter({
    scriptPath: writeScript(t, "process.stdout.write('tick\\n'); setTimeout(() => {}, 30000);\n"),
    overrides: {
      createParser: () => ({
        feed() {
          throw new Error('feed boom');
        },
        end() {
          return [];
        },
      }),
    },
  });
  const r2 = await runTask({ goal: 'x', dir, dataDir, adapter: badFeed });
  assert.equal(r2.summary.status, 'failed');
  assert.equal(r2.summary.error.code, 'ADAPTER_ERROR');
  assert.match(r2.summary.error.message, /adapter error: feed boom/);
  assert.equal(r2.events.at(-1).type, 'run.failed');
  assert.ok(r2.events.some((e) => e.type === 'workspace.changed'));
});

test('cancel: abort kills the whole process tree, keeps events, records workspace.changed then run.cancelled', async (t) => {
  const dir = makeTempDir(t, 'baton-cancel-');
  const dataDir = makeTempDir(t, 'baton-data-');
  const scriptPath = writeScript(
    t,
    `
const fs = require('fs');
const { spawn } = require('child_process');
${EMIT}
const grandchild = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
fs.writeFileSync('grandchild.pid', String(grandchild.pid));
emit({ type: 'system', subtype: 'init', session_id: 'sess-cancel', model: 'm' });
setInterval(() => {}, 1000);
`,
  );
  const adapter = makeFakeAdapter({ scriptPath });
  const controller = new AbortController();
  const promise = runTask({
    goal: 'long running',
    dir,
    dataDir,
    adapter,
    signal: controller.signal,
  });

  const pidFile = path.join(dir, 'grandchild.pid');
  await waitFor(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').trim() !== '', { label: 'grandchild pid' });
  const grandchildPid = Number(fs.readFileSync(pidFile, 'utf8').trim());
  assert.ok(Number.isInteger(grandchildPid) && grandchildPid > 0);
  // Wait until the session event has been persisted (agent is running).
  const runId = (await waitFor(() => {
    const runsDir = path.join(dataDir, 'runs');
    if (!fs.existsSync(runsDir)) return null;
    const ids = fs.readdirSync(runsDir);
    return ids.length === 1 ? ids[0] : null;
  }, { label: 'run dir' }));
  await waitFor(() => {
    const log = path.join(dataDir, 'runs', runId, 'events.jsonl');
    return fs.existsSync(log) && fs.readFileSync(log, 'utf8').includes('agent.session');
  }, { label: 'session event' });

  controller.abort('user-cancelled');
  const result = await promise;

  assert.equal(result.summary.status, 'cancelled');
  assert.equal(result.summary.cancelledReason, 'cancelled_by_user');
  assert.equal(result.summary.legacy, false);
  assert.equal(result.summary.agent.sessionId, 'sess-cancel');
  const types = result.events.map((e) => e.type);
  assert.ok(types.includes('agent.session'));
  assert.ok(types.includes('workspace.changed'));
  assert.equal(types.at(-1), 'run.cancelled');
  assert.equal(result.events.at(-1).payload.reason, 'cancelled_by_user');
  // No events after the terminal event.
  assert.equal(types.filter((x) => x === 'run.cancelled').length, 1);
  // Output produced before the stop is preserved (grandchild.pid written before abort).
  assert.ok(result.summary.filesChanged.some((f) => f.path === 'grandchild.pid'));
  const meta = JSON.parse(fs.readFileSync(result.metaPath, 'utf8'));
  assert.equal(meta.status, 'cancelled');

  // Grandchild was killed with the process tree.
  await waitFor(() => !isProcessAlive(grandchildPid), { timeoutMs: 8000, label: 'grandchild exit' });
});

test('resumeArgs are appended and resumeOf/parentRunId are recorded in run.queued', async (t) => {
  const dir = makeTempDir(t, 'baton-resume-');
  const dataDir = makeTempDir(t, 'baton-data-');
  const scriptPath = writeScript(
    t,
    `
const fs = require('fs');
${EMIT}
fs.writeFileSync('argv.json', JSON.stringify(process.argv.slice(2)));
emit({ type: 'system', subtype: 'init', session_id: 'sess-resumed-2', model: 'm' });
emit({ type: 'result', subtype: 'success', is_error: false, session_id: 'sess-resumed-2', result: 'continued', usage: {} });
`,
  );
  const result = await runTask({
    goal: 'continue please',
    dir,
    dataDir,
    adapter: makeFakeAdapter({ scriptPath }),
    parentRunId: 'run_parent_1',
    resumeOf: { sessionId: 'sess-prev-1' },
  });
  assert.equal(result.summary.status, 'succeeded');
  assert.deepEqual(result.events[0].payload.resumeOf, { sessionId: 'sess-prev-1' });
  assert.equal(result.events[0].payload.parentRunId, 'run_parent_1');
  assert.equal(result.summary.resumeOf.sessionId, 'sess-prev-1');
  const argv = JSON.parse(fs.readFileSync(path.join(dir, 'argv.json'), 'utf8'));
  assert.deepEqual(argv.slice(-2), ['--resume', 'sess-prev-1']);
});

test('persistence cap fallback: oversized adapter events and finalText are capped again in the runner', async (t) => {
  const dir = makeTempDir(t, 'baton-cap-');
  const dataDir = makeTempDir(t, 'baton-data-');
  const bigOutput = 'A'.repeat(20000);
  const bigFinal = 'F'.repeat(20000);
  const adapter = makeFakeAdapter({
    scriptPath: writeScript(t, "process.stdout.write('tick\\n');\n"),
    overrides: {
      createParser: () => ({
        feed() {
          return [
            {
              type: 'agent.activity',
              payload: {
                kind: 'command',
                summary: 'big command',
                detail: { command: 'cat big', exitCode: 0, ok: true, output: bigOutput },
              },
            },
            {
              type: 'agent.activity',
              payload: {
                kind: 'tool_result',
                summary: 'big result',
                detail: { name: 'Read', ok: true, outputSummary: bigOutput, toolUseId: 't1' },
              },
            },
          ];
        },
        end() {
          return [];
        },
        summary() {
          return { finalText: bigFinal, isError: false };
        },
      }),
    },
  });
  const result = await runTask({ goal: 'cap', dir, dataDir, adapter });
  assert.equal(result.summary.status, 'succeeded');

  const cmd = result.events.find((e) => e.type === 'agent.activity' && e.payload.kind === 'command');
  assert.equal(Buffer.byteLength(cmd.payload.detail.output, 'utf8'), EVENT_CAPS.outputHeadBytes + EVENT_CAPS.outputTailBytes);
  assert.equal(cmd.payload.detail.truncated.omittedBytes, 20000 - 10240);
  assert.ok(cmd.payload.detail.output.startsWith('A'.repeat(EVENT_CAPS.outputHeadBytes)));
  assert.ok(cmd.payload.detail.output.endsWith('A'.repeat(EVENT_CAPS.outputTailBytes)));

  const tr = result.events.find((e) => e.type === 'agent.activity' && e.payload.kind === 'tool_result');
  assert.equal(Buffer.byteLength(tr.payload.detail.outputSummary, 'utf8'), 10240);
  assert.equal(tr.payload.detail.truncated.omittedBytes, 20000 - 10240);

  const finished = result.events.at(-1);
  assert.equal(finished.type, 'run.finished');
  assert.equal(Buffer.byteLength(finished.payload.finalText, 'utf8'), EVENT_CAPS.summaryMaxBytes);
  assert.equal(finished.payload.truncated.omittedBytes, 20000 - EVENT_CAPS.summaryMaxBytes);
  assert.equal(Buffer.byteLength(result.summary.finalText, 'utf8'), EVENT_CAPS.summaryMaxBytes);
  assert.equal(result.summary.commands[0].output.length, 10240);
  assert.equal(result.summary.commands[0].truncated.omittedBytes, 20000 - 10240);

  // Direct unit checks for raw/message stderr-style caps and UTF-8 boundaries.
  const raw = capEventPayload('agent.activity', {
    kind: 'raw',
    summary: 'raw line',
    detail: { stream: 'stderr', text: '中'.repeat(4000) },
  });
  assert.equal(Buffer.byteLength(raw.detail.text, 'utf8'), 10236); // 8190 head + 2046 tail
  assert.equal(raw.detail.text.includes('\uFFFD'), false);
  assert.equal(raw.detail.truncated.omittedBytes, 12000 - 10236);
});

test('runTask validates inputs before creating a run directory', async (t) => {
  const dir = makeTempDir(t, 'baton-validate-');
  const dataDir = makeTempDir(t, 'baton-data-');

  await assert.rejects(() => runTask({ goal: '', dir, dataDir }), (err) => err.code === 'INVALID_GOAL');
  await assert.rejects(() => runTask({ goal: 'x', dir: path.join(dir, 'missing'), dataDir }), (err) => err.code === 'INVALID_DIR');
  await assert.rejects(() => runTask({ goal: 'x', dir, dataDir, agentId: 'codex' }), (err) => err.code === 'INVALID_AGENT');
  await assert.rejects(
    () => runTask({ goal: 'x', dir, dataDir, adapter: makeFakeAdapter({ scriptPath: writeScript(t, '') }), permission: 'workspace-write' }),
    (err) => err.code === 'INVALID_PERMISSION',
  );
  assert.deepEqual(fs.readdirSync(dataDir).filter((x) => x === 'runs'), []);
});

test('workspace: git project diff patch + post-run git mutation audit (fact only)', async (t) => {
  const { spawnSync } = await import('node:child_process');
  if (spawnSync('git', ['--version'], { encoding: 'utf8' }).status !== 0) {
    t.skip('git is not available');
    return;
  }
  const dir = makeTempDir(t, 'baton-git-');
  const dataDir = makeTempDir(t, 'baton-data-');
  const g = (...args) => {
    const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  };
  g('init', '-q');
  g('config', 'user.email', 'test@example.com');
  g('config', 'user.name', 'Baton Test');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'v1\n');
  g('add', 'a.txt');
  g('commit', '-q', '-m', 'init');

  // Run 1: agent edits a tracked file without committing -> unified diff patch, no gitChanged.
  const editScript = writeScript(
    t,
    `
const fs = require('fs');
${EMIT}
fs.writeFileSync('a.txt', 'v2\\n');
emit({ type: 'system', subtype: 'init', session_id: 'sess-git-1', model: 'm' });
emit({ type: 'result', subtype: 'success', is_error: false, session_id: 'sess-git-1', result: 'edited', usage: {} });
`,
  );
  const r1 = await runTask({ goal: 'edit a.txt', dir, dataDir, adapter: makeFakeAdapter({ scriptPath: editScript }) });
  assert.equal(r1.summary.status, 'succeeded');
  assert.equal(r1.summary.workspaceChanged.headBefore, r1.summary.workspaceChanged.headAfter);
  assert.equal(r1.summary.workspace.baselineHead, r1.summary.workspaceChanged.headAfter);
  assert.ok(r1.summary.filesChanged.some((f) => f.path === 'a.txt' && f.change === 'modified'));
  const patch = fs.readFileSync(path.join(r1.runDir, 'workspace.patch'), 'utf8');
  assert.match(patch, /-v1/);
  assert.match(patch, /\+v2/);
  assert.equal(r1.events.filter((e) => e.type === 'workspace.outside_changed').length, 0);

  // Run 2: agent commits the change -> workspace.outside_changed{gitChanged:true}, still succeeded.
  const commitScript = writeScript(
    t,
    `
const fs = require('fs');
const { spawnSync } = require('child_process');
${EMIT}
fs.writeFileSync('a.txt', 'v3\\n');
const r = spawnSync('git', ['commit', '-am', 'agent commit'], { encoding: 'utf8' });
if (r.status !== 0) { process.stderr.write(r.stderr); process.exit(9); }
emit({ type: 'system', subtype: 'init', session_id: 'sess-git-2', model: 'm' });
emit({ type: 'result', subtype: 'success', is_error: false, session_id: 'sess-git-2', result: 'committed', usage: {} });
`,
  );
  const r2 = await runTask({ goal: 'commit a.txt', dir, dataDir, adapter: makeFakeAdapter({ scriptPath: commitScript }) });
  assert.equal(r2.summary.status, 'succeeded');
  const outside = r2.events.filter((e) => e.type === 'workspace.outside_changed');
  assert.equal(outside.length, 1);
  assert.equal(outside[0].payload.gitChanged, true);
  assert.match(outside[0].payload.detail.git, /git state changed/);
  // The fact never changes the terminal event or fails the run.
  assert.equal(r2.events.at(-1).type, 'run.finished');
});
