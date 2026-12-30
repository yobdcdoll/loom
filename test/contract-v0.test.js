import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createScriptedProvider } from '../src/providers/scripted.js';
import { runTask } from '../src/runner.js';
import { EventLog, readEvents } from '../src/events.js';
import { replayEvents } from '../src/replay.js';
import { initWorkspace, checkWorkspaceGuard } from '../src/workspace.js';
import { createRunCommandTool, checkCommandDenied } from '../src/tools/run-command.js';
import { createFileTools } from '../src/tools/file-tools.js';
import { performAction, appendAction, readActions, actionsFilePath } from '../src/actions.js';
import { StateTransitionError } from '../src/run-state.js';
import { makeTempDir, nodeCommand } from './_helpers.js';

const PASS_VERIFY = { command: nodeCommand('process.exit(0)') };

function setup(t) {
  const workDir = makeTempDir(t, 'baton-work-');
  const dataDir = makeTempDir(t, 'baton-data-');
  return { workDir, dataDir };
}

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function gitRun(cwd, args) {
  const res = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
  }
  return res.stdout.trim();
}

function initGitRepo(dir) {
  gitRun(dir, ['init']);
  gitRun(dir, ['add', '-A']);
  gitRun(dir, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'baseline']);
  return gitRun(dir, ['rev-parse', 'HEAD']);
}

function winningToolCall(name, args) {
  return { type: 'tool_call', name, arguments: args };
}

/* =========================================================================
 * 1. Terminal semantics: succeeded must mean verification passed
 * ========================================================================= */

test('verification required: missing task.verify fails with VERIFICATION_REQUIRED from queued (no LLM call, no silent success)', async (t) => {
  const { workDir, dataDir } = setup(t);
  const provider = createScriptedProvider([{ type: 'text', text: 'done' }]);
  const result = await runTask({
    goal: 'No verifier configured',
    budget: { maxSteps: 5, maxMs: 10_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });

  assert.deepEqual(
    result.events.map((e) => e.type),
    ['run.queued', 'run.failed'],
  );
  assert.equal(result.summary.status, 'failed');
  assert.equal(result.summary.stopReason, 'error');
  assert.deepEqual(Object.keys(result.summary.error).sort(), ['code', 'message', 'name', 'retryable']);
  assert.equal(result.summary.error.code, 'VERIFICATION_REQUIRED');
  assert.equal(result.summary.error.name, 'VerificationRequiredError');
  assert.equal(result.summary.error.retryable, false);
  assert.equal(result.summary.verified, null);
  assert.equal(result.summary.llmCalls, 0);
  assert.equal(provider.calls, 0);
  // No run.started / workspace.changed for a run that never entered running.
  assert.equal(result.events.some((e) => e.type === 'run.started'), false);
  assert.equal(result.events.some((e) => e.type === 'workspace.changed'), false);
});

test('verification gates succeeded: orchestrator runs verify after LLM final; events order and frozen shapes', async (t) => {
  const { workDir, dataDir } = setup(t);
  const verifyCommand = nodeCommand("console.log('checked-ok'); process.exit(0)");
  const provider = createScriptedProvider([{ type: 'text', text: 'All done.' }]);

  const result = await runTask({
    goal: 'Verify before finishing',
    inputs: [workDir],
    verify: { command: verifyCommand },
    budget: { maxSteps: 5, maxMs: 15_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
    origin: 'test',
    parentRunId: 'run_parent_1',
  });

  assert.equal(result.summary.status, 'succeeded');
  assert.equal(result.summary.verified, true);
  assert.equal(result.summary.verifyAttempts, 1);
  assert.equal(result.summary.verifyCommand, verifyCommand);
  assert.equal(result.summary.stopReason, 'final');
  assert.equal(result.summary.parentRunId, 'run_parent_1');
  assert.equal(result.summary.origin, 'test');

  assert.deepEqual(
    result.events.map((e) => e.type),
    [
      'run.queued',
      'run.started',
      'baseline.completed',
      'step.started',
      'llm.responded',
      'step.finished',
      'handoff',
      'step.started',
      'verify.completed',
      'step.finished',
      'workspace.changed',
      'run.finished',
    ],
  );

  // Every event has v:1 and exactly the six top-level fields.
  for (const ev of result.events) {
    assert.equal(ev.v, 1);
    assert.deepEqual(Object.keys(ev).sort(), ['payload', 'runId', 'seq', 'ts', 'type', 'v']);
  }

  const queued = result.events[0].payload;
  assert.deepEqual(Object.keys(queued.provider).sort(), ['model', 'name']);
  assert.deepEqual(queued.provider, { name: 'scripted', model: 'scripted' });
  assert.deepEqual(queued.workspace, { dir: path.resolve(workDir), baselineHead: null });
  assert.equal(queued.parentRunId, 'run_parent_1');
  assert.equal(queued.origin, 'test');
  assert.deepEqual(queued.task.verify, { command: verifyCommand });

  const llm = result.events.find((e) => e.type === 'llm.responded').payload;
  assert.deepEqual(Object.keys(llm.usage).sort(), ['inputTokens', 'outputTokens', 'totalTokens']);
  assert.ok(llm.usage.inputTokens > 0);
  assert.ok(llm.usage.outputTokens > 0);
  assert.equal(llm.usage.totalTokens, llm.usage.inputTokens + llm.usage.outputTokens);
  assert.equal(llm.actor, 'implementer');
  assert.equal(result.summary.tokensUsed, llm.usage.totalTokens);
  assert.equal(result.summary.inputTokens, llm.usage.inputTokens);
  assert.equal(result.summary.outputTokens, llm.usage.outputTokens);

  const verifyEv = result.events.find((e) => e.type === 'verify.completed');
  const p = verifyEv.payload;
  assert.deepEqual(Object.keys(p).sort(), [
    'aborted',
    'actor',
    'attempt',
    'command',
    'durationMs',
    'exitCode',
    'ok',
    'stderr',
    'stdout',
    'step',
    'testCounts',
    'timedOut',
    'truncated',
  ]);
  assert.equal(p.attempt, 1);
  assert.equal(p.ok, true);
  assert.equal(p.exitCode, 0);
  assert.equal(p.command, verifyCommand);
  assert.match(p.stdout, /checked-ok/);
  assert.equal(p.timedOut, false);
  assert.equal(p.aborted, false);
  assert.equal(p.actor, 'verifier');
  assert.equal(p.step, 2);

  // Each role gets its own step: implementer step -> handoff -> verifier step (verify.completed -> step.finished final).
  const types = result.events.map((e) => e.type);
  assert.ok(types.indexOf('step.finished') < types.indexOf('handoff'));
  assert.ok(types.indexOf('handoff') < types.indexOf('verify.completed'));
  assert.equal(types.lastIndexOf('step.finished'), types.indexOf('verify.completed') + 1);
  assert.ok(types.lastIndexOf('step.finished') < types.indexOf('workspace.changed'));
  assert.ok(types.indexOf('workspace.changed') < types.indexOf('run.finished'));
  const handoff = result.events.find((e) => e.type === 'handoff').payload;
  assert.deepEqual(handoff, { from: 'implementer', to: 'verifier', reason: 'verify', attempt: 1 });
  assert.equal(result.summary.handoffs, 1);
  assert.deepEqual(result.summary.roles, { implementer: 'implementer', verifier: 'verifier' });
  assert.equal(result.summary.maxVerifyRetries, 2);
});

test('verification failure feeds output back to the LLM and retries; passes on attempt 2 (default maxVerifyRetries=2)', async (t) => {
  const { workDir, dataDir } = setup(t);
  const verifyCommand = nodeCommand(
    "if(!require('fs').existsSync('fix.txt')){console.error('missing fix.txt');process.exit(1)} console.log('all good')",
  );
  const seenRequests = [];
  const base = createScriptedProvider([
    { type: 'text', text: 'Done (but forgot the file).' },
    winningToolCall('write_file', { path: 'fix.txt', content: 'fixed' }),
    { type: 'text', text: 'Fixed now.' },
  ]);
  const provider = {
    name: 'scripted',
    model: 'scripted',
    async complete(request) {
      seenRequests.push(request.messages.map((m) => ({ ...m })));
      return base.complete(request);
    },
  };

  const result = await runTask({
    goal: 'Create fix.txt or verification fails',
    verify: { command: verifyCommand },
    budget: { maxSteps: 10, maxMs: 20_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });

  assert.equal(result.summary.status, 'succeeded');
  assert.equal(result.summary.finalText, 'Fixed now.');
  assert.equal(result.summary.verifyAttempts, 2);
  assert.equal(result.summary.verified, true);
  // Steps: impl final -> verifier (fail) -> impl tool -> impl final -> verifier (pass) = 5 steps.
  assert.equal(result.summary.stepsStarted, 5);
  assert.equal(result.summary.stepsCompleted, 5);
  assert.equal(result.summary.handoffs, 3);

  const verifyEvents = result.events.filter((e) => e.type === 'verify.completed');
  assert.equal(verifyEvents.length, 2);
  assert.equal(verifyEvents[0].payload.attempt, 1);
  assert.equal(verifyEvents[0].payload.ok, false);
  assert.equal(verifyEvents[0].payload.actor, 'verifier');
  assert.equal(verifyEvents[0].payload.step, 2);
  assert.equal(verifyEvents[0].payload.exitCode, 1);
  assert.match(verifyEvents[0].payload.stderr, /missing fix\.txt/);
  assert.equal(verifyEvents[1].payload.attempt, 2);
  assert.equal(verifyEvents[1].payload.ok, true);
  assert.equal(verifyEvents[1].payload.step, 5);
  assert.equal(verifyEvents[1].payload.exitCode, 0);
  assert.deepEqual(
    result.events.filter((e) => e.type === 'handoff').map((e) => e.payload),
    [
      { from: 'implementer', to: 'verifier', reason: 'verify', attempt: 1 },
      { from: 'verifier', to: 'implementer', reason: 'verification_failed', attempt: 1 },
      { from: 'implementer', to: 'verifier', reason: 'verify', attempt: 2 },
    ],
  );

  // The second LLM call received the verification failure as a user feedback message.
  assert.equal(seenRequests.length, 3);
  const feedback = seenRequests[1].filter((m) => m.role === 'user' && /Verification failed/.test(m.content));
  assert.equal(feedback.length, 1);
  assert.match(feedback[0].content, /attempt 1 of 3/);
  assert.match(feedback[0].content, /missing fix\.txt/);
  assert.match(feedback[0].content, /exit code: 1/);

  // workspace.changed still precedes the terminal event and lists the added file.
  assert.deepEqual(
    result.summary.workspaceChanged.files.map((f) => ({ path: f.path, change: f.change })),
    [{ path: 'fix.txt', change: 'added' }],
  );
  assert.equal(result.events.at(-1).type, 'run.finished');
});

test('verification still failing after 3 attempts (1 initial + 2 retries) -> run.failed VERIFICATION_FAILED, never run.finished', async (t) => {
  const { workDir, dataDir } = setup(t);
  const verifyCommand = nodeCommand("console.log('still broken'); process.exit(2)");
  const provider = createScriptedProvider([
    { type: 'text', text: 'attempt one' },
    { type: 'text', text: 'attempt two' },
    { type: 'text', text: 'attempt three' },
    { type: 'text', text: 'never consumed' },
  ]);

  const result = await runTask({
    goal: 'Unfixable task',
    verify: { command: verifyCommand },
    budget: { maxSteps: 10, maxMs: 20_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });

  assert.equal(result.summary.status, 'failed');
  assert.equal(result.summary.stopReason, 'error');
  assert.equal(result.summary.finalText, null);
  assert.equal(result.summary.verifyAttempts, 3);
  assert.equal(result.summary.verified, false);
  assert.equal(result.summary.error.code, 'VERIFICATION_FAILED');
  assert.equal(result.summary.error.name, 'VerificationFailedError');
  assert.equal(result.summary.error.retryable, false);
  assert.match(result.summary.error.message, /verification failed after 3 attempt\(s\)/);
  assert.deepEqual(Object.keys(result.summary.error).sort(), ['code', 'message', 'name', 'retryable']);
  assert.equal(provider.calls, 3);

  const verifyEvents = result.events.filter((e) => e.type === 'verify.completed');
  assert.deepEqual(verifyEvents.map((e) => e.payload.attempt), [1, 2, 3]);
  assert.deepEqual(verifyEvents.map((e) => e.payload.ok), [false, false, false]);
  assert.equal(result.events.some((e) => e.type === 'run.finished'), false);
  assert.equal(result.events.at(-1).type, 'run.failed');
  assert.equal(result.events.at(-2).type, 'workspace.changed');
});

test('maxVerifyRetries override: 0 retries means exactly one verify attempt then VERIFICATION_FAILED', async (t) => {
  const { workDir, dataDir } = setup(t);
  const provider = createScriptedProvider([{ type: 'text', text: 'only try' }, { type: 'text', text: 'unused' }]);
  const result = await runTask({
    goal: 'No retries',
    verify: { command: nodeCommand('process.exit(1)') },
    budget: { maxSteps: 10, maxMs: 15_000 },
    maxVerifyRetries: 0,
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });
  assert.equal(result.summary.status, 'failed');
  assert.equal(result.summary.error.code, 'VERIFICATION_FAILED');
  assert.equal(result.summary.verifyAttempts, 1);
  assert.equal(provider.calls, 1);
  assert.equal(result.events.filter((e) => e.type === 'verify.completed').length, 1);
});

test('verification command timeout counts as a failed attempt (toolTimeoutMs), not as a budget stop', async (t) => {
  const { workDir, dataDir } = setup(t);
  const provider = createScriptedProvider([
    { type: 'text', text: 'slow verify 1' },
    { type: 'text', text: 'slow verify 2' },
    { type: 'text', text: 'slow verify 3' },
    { type: 'text', text: 'unused' },
  ]);
  const started = Date.now();
  const result = await runTask({
    goal: 'Verification hangs',
    verify: { command: nodeCommand('setTimeout(() => {}, 10000)') },
    budget: { maxSteps: 10, maxMs: 20_000 },
    toolTimeoutMs: 120,
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });
  const elapsed = Date.now() - started;
  assert.equal(result.summary.status, 'failed');
  assert.equal(result.summary.error.code, 'VERIFICATION_FAILED');
  assert.equal(result.summary.verifyAttempts, 3);
  const firstVerify = result.events.find((e) => e.type === 'verify.completed');
  assert.equal(firstVerify.payload.ok, false);
  assert.equal(firstVerify.payload.timedOut, true);
  assert.ok(elapsed < 8_000, `expected verify timeouts to settle, took ${elapsed}ms`);
});

test('cancellation during verification yields run.cancelled (verify.completed aborted + workspace.changed before terminal)', async (t) => {
  const { workDir, dataDir } = setup(t);
  const provider = createScriptedProvider([
    winningToolCall('write_file', { path: 'ready.txt', content: 'go' }),
    { type: 'text', text: 'candidate' },
  ]);
  // Fast baseline (exits 1 without ready.txt); hangs only after the agent creates the marker.
  const verifyCommand = nodeCommand(
    "const fs=require('fs');if(!fs.existsSync('ready.txt'))process.exit(1);setTimeout(() => {}, 10000)",
  );
  const controller = new AbortController();
  let timer = null;
  const started = Date.now();
  const result = await runTask({
    goal: 'Cancel during verify',
    verify: { command: verifyCommand },
    budget: { maxSteps: 5, maxMs: 20_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
    signal: controller.signal,
    onEvent: (ev) => {
      if (ev.type === 'step.started' && ev.payload.actor === 'verifier' && !timer) {
        timer = setTimeout(() => controller.abort('stop-verify'), 80);
      }
    },
  });
  if (timer) clearTimeout(timer);
  const elapsed = Date.now() - started;
  assert.equal(result.summary.status, 'cancelled');
  const verifyEv = result.events.find((e) => e.type === 'verify.completed');
  assert.ok(verifyEv);
  assert.equal(verifyEv.payload.aborted, true);
  assert.equal(verifyEv.payload.ok, false);
  assert.equal(result.events.at(-2).type, 'workspace.changed');
  assert.equal(result.events.at(-1).type, 'run.cancelled');
  assert.equal(result.events.at(-1).payload.reason, 'stop-verify');
  assert.ok(elapsed < 4_000, `expected cancel quickly, took ${elapsed}ms`);
});

/* =========================================================================
 * 2. Contract versioning & compatibility
 * ========================================================================= */

test('contract versioning: v=1 written; v!=1 rejected; legacy logs without v are treated as v=1', () => {
  const ts = new Date().toISOString();
  const legacy = [
    { seq: 1, ts, runId: 'r1', type: 'run.queued', payload: { task: { goal: 'g', inputs: [], context: {} }, budget: {}, provider: 'legacy' } },
    { seq: 2, ts, runId: 'r1', type: 'run.started', payload: {} },
    { seq: 3, ts, runId: 'r1', type: 'run.finished', payload: { finalText: 'ok' } },
  ];
  const summary = replayEvents(legacy);
  assert.equal(summary.status, 'succeeded');
  assert.deepEqual(summary.provider, { name: 'legacy', model: 'unknown' });

  const future = legacy.map((e, i) => (i === 0 ? { ...e, v: 2 } : e));
  assert.throws(() => replayEvents(future), /unsupported event schema version v=2/);

  const v1 = legacy.map((e) => ({ ...e, v: 1 }));
  assert.equal(replayEvents(v1).status, 'succeeded');
});

test('unknown passive event types while running are ignored and listed in summary.unknownTypes; elsewhere they reject', () => {
  const ts = new Date().toISOString();
  const queued = {
    v: 1,
    seq: 1,
    ts,
    runId: 'r1',
    type: 'run.queued',
    payload: { task: { goal: 'g', inputs: [], context: {} }, budget: {}, provider: { name: 'p', model: 'm' } },
  };
  const started = { v: 1, seq: 2, ts, runId: 'r1', type: 'run.started', payload: {} };
  const log = [
    queued,
    started,
    { v: 1, seq: 3, ts, runId: 'r1', type: 'future.telemetry', payload: { anything: 1 } },
    { v: 1, seq: 4, ts, runId: 'r1', type: 'step.started', payload: { step: 1, actor: 'main' } },
    { v: 1, seq: 5, ts, runId: 'r1', type: 'future.hint', payload: {} },
    { v: 1, seq: 6, ts, runId: 'r1', type: 'future.telemetry', payload: {} },
    { v: 1, seq: 7, ts, runId: 'r1', type: 'run.finished', payload: { finalText: 'ok' } },
  ];
  const summary = replayEvents(log);
  assert.equal(summary.status, 'succeeded');
  assert.deepEqual(summary.unknownTypes, ['future.hint', 'future.telemetry']);
  assert.equal(summary.stepsStarted, 1);

  // Unknown type in queued state is rejected.
  const badWhileQueued = [queued, { v: 1, seq: 2, ts, runId: 'r1', type: 'future.mystery', payload: {} }];
  assert.throws(() => replayEvents(badWhileQueued), StateTransitionError);

  // Unknown type after a terminal event is rejected (terminal log is read-only).
  const afterTerminal = [
    queued,
    started,
    { v: 1, seq: 3, ts, runId: 'r1', type: 'run.finished', payload: { finalText: 'ok' } },
    { v: 1, seq: 4, ts, runId: 'r1', type: 'future.late', payload: {} },
  ];
  assert.throws(() => replayEvents(afterTerminal), StateTransitionError);
});

test('frozen shapes: provider{name,model}, usage{inputTokens,outputTokens,totalTokens}, error{message,name,code,retryable}, and unknown error shape', async (t) => {
  const { workDir, dataDir } = setup(t);
  const provider = createScriptedProvider([]);
  const result = await runTask({
    goal: 'Provider error shape',
    verify: PASS_VERIFY,
    budget: { maxSteps: 3, maxMs: 10_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });
  const failed = result.events.at(-1);
  assert.equal(failed.type, 'run.failed');
  assert.deepEqual(Object.keys(failed.payload.error).sort(), ['code', 'message', 'name', 'retryable']);
  assert.equal(typeof failed.payload.error.message, 'string');
  assert.equal(typeof failed.payload.error.name, 'string');
  assert.ok(failed.payload.error.code === null || typeof failed.payload.error.code === 'string');
  assert.equal(typeof failed.payload.error.retryable, 'boolean');
});

/* =========================================================================
 * 3. Workspace / diff fact source + command guard
 * ========================================================================= */

test('workspace.changed for non-git workspace: added file hash, patch artifact sha256, summary fields', async (t) => {
  const { workDir, dataDir } = setup(t);
  const provider = createScriptedProvider([
    winningToolCall('write_file', { path: 'notes/a.txt', content: 'hello workspace' }),
    { type: 'text', text: 'wrote file' },
  ]);
  const result = await runTask({
    goal: 'Write notes/a.txt',
    verify: PASS_VERIFY,
    budget: { maxSteps: 6, maxMs: 15_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });

  assert.equal(result.summary.status, 'succeeded');
  assert.deepEqual(result.summary.workspace, { dir: path.resolve(workDir), baselineHead: null });
  const changed = result.events.find((e) => e.type === 'workspace.changed');
  assert.deepEqual(changed.payload, {
    files: [
      {
        path: 'notes/a.txt',
        change: 'added',
        sha256Before: null,
        sha256After: sha256('hello workspace'),
      },
    ],
    patchSha256: changed.payload.patchSha256,
    headBefore: null,
    headAfter: null,
  });
  assert.deepEqual(result.summary.workspaceChanged, changed.payload);
  const patchPath = path.join(path.dirname(result.logPath), 'workspace.patch');
  assert.equal(fs.existsSync(patchPath), true);
  const patchText = fs.readFileSync(patchPath, 'utf8');
  assert.equal(sha256(patchText), changed.payload.patchSha256);
  assert.match(patchText, /notes\/a\.txt/);
  assert.equal(changed.payload.patchSha256.length, 64);
});

test('dataDir inside the workspace is excluded from workspace snapshots and patch', async (t) => {
  const workDir = makeTempDir(t, 'baton-work-');
  const dataDir = path.join(workDir, '.baton');
  const provider = createScriptedProvider([
    winningToolCall('write_file', { path: 'out.txt', content: 'x' }),
    { type: 'text', text: 'done' },
  ]);
  const result = await runTask({
    goal: 'Write inside workspace with dataDir inside it',
    verify: PASS_VERIFY,
    budget: { maxSteps: 6, maxMs: 15_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });
  assert.equal(result.summary.status, 'succeeded');
  assert.deepEqual(
    result.summary.workspaceChanged.files.map((f) => f.path),
    ['out.txt'],
  );
});

test('workspace.changed for git workspace: modified/added/deleted files with hashes, headBefore==headAfter, unified patch', async (t) => {
  const workDir = makeTempDir(t, 'baton-git-');
  const dataDir = makeTempDir(t, 'baton-data-');
  fs.writeFileSync(path.join(workDir, 'a.txt'), 'one\n', 'utf8');
  fs.writeFileSync(path.join(workDir, 'old.txt'), 'bye\n', 'utf8');
  fs.mkdirSync(path.join(workDir, 'tests'));
  fs.writeFileSync(path.join(workDir, 'tests', 'test_keep.py'), 'keep\n', 'utf8');
  const head = initGitRepo(workDir);

  const provider = createScriptedProvider([
    winningToolCall('write_file', { path: 'a.txt', content: 'two\n' }),
    winningToolCall('write_file', { path: 'new.txt', content: 'brand new\n' }),
    winningToolCall('run_command', { command: nodeCommand("require('fs').unlinkSync('old.txt')") }),
    { type: 'text', text: 'changed three files' },
  ]);

  const result = await runTask({
    goal: 'Modify, add, delete files',
    verify: PASS_VERIFY,
    budget: { maxSteps: 8, maxMs: 20_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });

  assert.equal(result.summary.status, 'succeeded');
  assert.deepEqual(result.summary.workspace, { dir: workDir, baselineHead: head });
  const changed = result.events.find((e) => e.type === 'workspace.changed').payload;
  assert.equal(changed.headBefore, head);
  assert.equal(changed.headAfter, head);
  assert.deepEqual(changed.files, [
    { path: 'a.txt', change: 'modified', sha256Before: sha256('one\n'), sha256After: sha256('two\n') },
    { path: 'new.txt', change: 'added', sha256Before: null, sha256After: sha256('brand new\n') },
    { path: 'old.txt', change: 'deleted', sha256Before: sha256('bye\n'), sha256After: null },
  ]);
  // tests/test_keep.py is NOT in changed files -> unchanged relative to baseline.
  assert.equal(changed.files.some((f) => f.path.startsWith('tests/')), false);

  const patchText = fs.readFileSync(path.join(path.dirname(result.logPath), 'workspace.patch'), 'utf8');
  assert.equal(sha256(patchText), changed.patchSha256);
  assert.match(patchText, /diff --git a\/a\.txt b\/a\.txt/);
  assert.match(patchText, /diff --git a\/new\.txt b\/new\.txt/);
  assert.match(patchText, /new file mode 100644/);
  assert.match(patchText, /\+brand new/);
  assert.match(patchText, /diff --git a\/old\.txt b\/old\.txt/);
  assert.match(patchText, /deleted file mode/);
});

test('run_command deny policy rejects git commit/push/merge/tag/reset --hard/branch/remote mutations before spawning', async (t) => {
  const workDir = makeTempDir(t, 'baton-deny-');
  fs.writeFileSync(path.join(workDir, 'a.txt'), 'one\n', 'utf8');
  initGitRepo(workDir);
  const tool = createRunCommandTool();
  const denied = [
    'git commit -m "x"',
    'git push origin main',
    'git merge feature',
    'git tag v1',
    'git reset --hard HEAD~1',
    'git rebase main',
    'git cherry-pick abc123',
    'git checkout -b newbranch',
    'git switch -c newbranch',
    'git branch -D feature',
    'git remote add origin http://example.invalid/repo.git',
    'git -C . commit -am x',
    'git clean -fd',
  ];
  for (const command of denied) {
    assert.equal(checkCommandDenied(command).denied, true, command);
    const res = await tool.execute({ command }, { dir: workDir });
    assert.equal(res.ok, false, command);
    assert.equal(res.exitCode, null, command);
    assert.equal(res.stdout, '', command);
    assert.equal(res.error.code, 'GIT_MUTATION_DETECTED', command);
    assert.match(res.error.message, /rejected by policy/, command);
  }
  assert.equal(gitRun(workDir, ['tag', '--list']), '');
  assert.equal(gitRun(workDir, ['status', '--porcelain']), '');

  for (const command of ['git status --porcelain', 'git diff --stat', 'git log --oneline -n 1', 'git rev-parse HEAD']) {
    const res = await tool.execute({ command }, { dir: workDir });
    assert.equal(res.ok, true, command);
  }
});

test('run_command post-command workspace guard rejects a command that changes git HEAD even if it bypasses the deny scan', async (t) => {
  const workDir = makeTempDir(t, 'baton-guard-');
  fs.writeFileSync(path.join(workDir, 'a.txt'), 'one\n', 'utf8');
  const headBefore = initGitRepo(workDir);
  const workspace = initWorkspace(workDir);
  const sneaky = nodeCommand(
    "require('child_process').execFileSync('git',['com'+'mit','--allow-empty','-m','sneaky']); console.log('did it')",
  );
  assert.equal(checkCommandDenied(sneaky).denied, false);
  const tool = createRunCommandTool();
  const res = await tool.execute({ command: sneaky }, { dir: workDir, workspace });
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'GIT_MUTATION_DETECTED');
  assert.match(res.error.message, /git state changed/);
  assert.notEqual(gitRun(workDir, ['rev-parse', 'HEAD']), headBefore);
});

test('run_command workspace guard detects a newly created git repository and allows harmless commands', async (t) => {
  const workDir = makeTempDir(t, 'baton-guard-');
  const workspace = initWorkspace(workDir);
  const tool = createRunCommandTool();
  const okRes = await tool.execute({ command: nodeCommand("console.log('fine')") }, { dir: workDir, workspace });
  assert.equal(okRes.ok, true);
  assert.ok(checkWorkspaceGuard(workspace).ok);

  const initRes = await tool.execute({ command: 'git init' }, { dir: workDir, workspace });
  assert.equal(initRes.ok, false);
  assert.equal(initRes.error.code, 'GIT_MUTATION_DETECTED');
  assert.match(initRes.error.message, /git repository appeared/);
});

/* =========================================================================
 * 4. Post-terminal actions / outcomes log
 * ========================================================================= */

test('actions log: verify_rerun actually executes the verify command and records outcome; export_patch/accept_diff/mark_done; events log untouched', async (t) => {
  const { workDir, dataDir } = setup(t);
  const verifyCommand = nodeCommand("if(!require('fs').existsSync('ok.txt'))process.exit(1)");
  const provider = createScriptedProvider([
    winningToolCall('write_file', { path: 'ok.txt', content: 'ok' }),
    { type: 'text', text: 'wrote ok.txt' },
  ]);
  const result = await runTask({
    goal: 'Write ok.txt',
    verify: { command: verifyCommand },
    budget: { maxSteps: 6, maxMs: 15_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });
  assert.equal(result.summary.status, 'succeeded');
  const eventsBefore = fs.readFileSync(result.logPath, 'utf8');

  // Break the workspace, then rerun verification: action records a real failed rerun.
  fs.unlinkSync(path.join(workDir, 'ok.txt'));
  const failedRerun = await performAction({ dataDir, runId: result.runId, type: 'verify_rerun' });
  assert.equal(failedRerun.v, 1);
  assert.equal(failedRerun.seq, 1);
  assert.equal(failedRerun.type, 'verify_rerun');
  assert.equal(failedRerun.actor, 'user');
  assert.equal(failedRerun.payload.command, verifyCommand);
  assert.equal(failedRerun.payload.ok, false);
  assert.equal(failedRerun.payload.exitCode, 1);

  // Fix it back: rerun passes.
  fs.writeFileSync(path.join(workDir, 'ok.txt'), 'ok', 'utf8');
  const okRerun = await performAction({ dataDir, runId: result.runId, type: 'verify_rerun' });
  assert.equal(okRerun.seq, 2);
  assert.equal(okRerun.payload.ok, true);
  assert.equal(okRerun.payload.exitCode, 0);

  const exported = await performAction({ dataDir, runId: result.runId, type: 'export_patch' });
  assert.equal(exported.seq, 3);
  assert.equal(exported.payload.patchFile, 'workspace.patch');
  assert.equal(exported.payload.patchSha256, result.summary.workspaceChanged.patchSha256);
  assert.deepEqual(exported.payload.files, [{ path: 'ok.txt', change: 'added' }]);

  const accepted = await performAction({ dataDir, runId: result.runId, type: 'accept_diff', payload: { note: 'good' } });
  assert.equal(accepted.seq, 4);
  assert.equal(accepted.payload.note, 'good');

  const marked = await performAction({ dataDir, runId: result.runId, type: 'mark_done', actor: 'reviewer', payload: { reason: 'done' } });
  assert.equal(marked.seq, 5);
  assert.equal(marked.actor, 'reviewer');

  const all = readActions({ dataDir, runId: result.runId });
  assert.deepEqual(all.map((a) => a.seq), [1, 2, 3, 4, 5]);
  const file = actionsFilePath({ dataDir, runId: result.runId });
  const rawLines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
  assert.equal(rawLines.length, 5);
  for (const [i, line] of rawLines.entries()) {
    const rec = JSON.parse(line);
    assert.equal(rec.v, 1);
    assert.equal(rec.seq, i + 1);
    assert.equal(rec.runId, result.runId);
    assert.deepEqual(Object.keys(rec).sort(), ['actor', 'payload', 'runId', 'seq', 'ts', 'type', 'v']);
  }

  // The run event log was not modified and still rejects appends.
  assert.equal(fs.readFileSync(result.logPath, 'utf8'), eventsBefore);
  const originalEvents = readEvents(result.logPath);
  assert.throws(
    () =>
      replayEvents([
        ...originalEvents,
        {
          v: 1,
          seq: originalEvents.length + 1,
          ts: new Date().toISOString(),
          runId: result.runId,
          type: 'step.started',
          payload: { step: 9 },
        },
      ]),
    StateTransitionError,
  );
});

test('actions are rejected before a run is terminal, for unknown runs, and for invalid action types', async (t) => {
  const { workDir, dataDir } = setup(t);
  const runId = 'run_pending_action';
  const runDir = path.join(dataDir, 'runs', runId);
  fs.mkdirSync(runDir, { recursive: true });
  const log = new EventLog({ runId, filePath: path.join(runDir, 'events.jsonl') });
  log.append('run.queued', { task: { goal: 'pending', inputs: [], context: {} }, budget: {}, provider: { name: 'p', model: 'm' } });
  log.append('run.started', {});

  assert.throws(
    () => appendAction({ dataDir, runId, type: 'mark_done' }),
    (err) => err.code === 'RUN_NOT_TERMINAL',
  );
  await assert.rejects(
    () => performAction({ dataDir, runId, type: 'verify_rerun' }),
    (err) => err.code === 'RUN_NOT_TERMINAL',
  );
  assert.throws(
    () => appendAction({ dataDir, runId: 'run_does_not_exist', type: 'mark_done' }),
    (err) => err.code === 'RUN_NOT_FOUND',
  );
  assert.throws(
    () => appendAction({ dataDir, runId, type: 'bogus_type' }),
    (err) => err.code === 'INVALID_ACTION_TYPE',
  );
  assert.deepEqual(readActions({ dataDir, runId }), []);
});

test('rerun / edited step is a new run: run.queued carries parentRunId + origin and the old run log stays immutable', async (t) => {
  const { workDir, dataDir } = setup(t);
  const first = await runTask({
    goal: 'first run',
    verify: PASS_VERIFY,
    budget: { maxSteps: 3, maxMs: 10_000 },
    provider: createScriptedProvider([{ type: 'text', text: 'one' }]),
    toolContext: { dir: workDir },
    dataDir,
    origin: 'cli',
  });
  const firstLogBefore = fs.readFileSync(first.logPath, 'utf8');

  const second = await runTask({
    goal: 'second run (rerun)',
    verify: PASS_VERIFY,
    budget: { maxSteps: 3, maxMs: 10_000 },
    provider: createScriptedProvider([{ type: 'text', text: 'two' }]),
    toolContext: { dir: workDir },
    dataDir,
    parentRunId: first.runId,
    origin: 'rerun',
  });
  assert.equal(second.summary.parentRunId, first.runId);
  assert.equal(second.summary.origin, 'rerun');
  const queued = second.events[0].payload;
  assert.equal(queued.parentRunId, first.runId);
  assert.equal(queued.origin, 'rerun');
  assert.notEqual(second.runId, first.runId);
  assert.equal(fs.readFileSync(first.logPath, 'utf8'), firstLogBefore);
});

/* =========================================================================
 * 5. Single writer, crash tail, replay ordering, clock rollback
 * ========================================================================= */

test('single writer: exclusive run directory rejects a concurrent runTask with the same runId', async (t) => {
  const { workDir, dataDir } = setup(t);
  const runId = 'run_single_writer';
  const mk = (text, delayMs) => ({
    provider: createScriptedProvider([{ type: 'text', text, delayMs }]),
    goal: text,
  });
  const a = mk('writer-A', 80);
  const b = mk('writer-B', 80);
  const p1 = runTask({
    goal: a.goal,
    verify: PASS_VERIFY,
    budget: { maxSteps: 3, maxMs: 10_000 },
    provider: a.provider,
    toolContext: { dir: workDir },
    dataDir,
    runId,
  });
  const p2 = runTask({
    goal: b.goal,
    verify: PASS_VERIFY,
    budget: { maxSteps: 3, maxMs: 10_000 },
    provider: b.provider,
    toolContext: { dir: workDir },
    dataDir,
    runId,
  });
  const [r1, r2] = await Promise.allSettled([p1, p2]);
  const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
  const rejected = [r1, r2].filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.code, 'RUN_ID_CONFLICT');
  assert.match(rejected[0].reason.message, /already exists/);

  const winner = fulfilled[0].value;
  assert.equal(winner.summary.status, 'succeeded');
  const logPath = path.join(dataDir, 'runs', runId, 'events.jsonl');
  const events = readEvents(logPath);
  assert.deepEqual(events.map((e) => e.seq), events.map((_, i) => i + 1));
  const terminals = events.filter((e) => ['run.finished', 'run.failed', 'run.cancelled', 'budget.exceeded'].includes(e.type));
  assert.equal(terminals.length, 1);
  assert.equal(replayEvents(events).runId, runId);

  // A fresh EventLog also refuses to open an existing non-empty log file.
  assert.throws(() => new EventLog({ runId, filePath: logPath }), /already exists/);
});

test('readEvents tolerates a torn last line (truncatedTail) but rejects bad middle lines / bad terminated lines', async (t) => {
  const { workDir, dataDir } = setup(t);
  const result = await runTask({
    goal: 'Torn tail base run',
    verify: PASS_VERIFY,
    budget: { maxSteps: 3, maxMs: 10_000 },
    provider: createScriptedProvider([{ type: 'text', text: 'done' }]),
    toolContext: { dir: workDir },
    dataDir,
  });
  const cleanText = fs.readFileSync(result.logPath, 'utf8');
  const cleanEvents = readEvents(result.logPath);
  assert.equal(cleanEvents.truncatedTail, false);

  const tornFile = path.join(workDir, 'torn.jsonl');
  const tornFragment = `{"v":1,"seq":${cleanEvents.length + 1},"ts":"2026-12-29T10:00:00.000Z","runId":"${result.runId}","type":"step.started","payload":{"ste`;
  fs.writeFileSync(tornFile, `${cleanText}${tornFragment}`, 'utf8');
  const tornEvents = readEvents(tornFile);
  assert.equal(tornEvents.length, cleanEvents.length);
  assert.equal(tornEvents.truncatedTail, true);
  assert.deepEqual(replayEvents(tornEvents), result.summary);

  // Mid-run prefix + torn tail -> incomplete summary, lastState running.
  const prefixLog = new EventLog({ runId: 'run_prefix', filePath: path.join(workDir, 'prefix.jsonl') });
  prefixLog.append('run.queued', { task: { goal: 'g', inputs: [], context: {} }, budget: {}, provider: { name: 'p', model: 'm' } });
  prefixLog.append('run.started', {});
  prefixLog.append('step.started', { step: 1, actor: 'main' });
  const prefixText = fs.readFileSync(path.join(workDir, 'prefix.jsonl'), 'utf8');
  fs.writeFileSync(tornFile, `${prefixText}{"v":1,"seq":4,"ts":"2026-12-29T10:00:00.000Z","runId":"run_prefix","type":"tool.result"`, 'utf8');
  const tornPrefix = readEvents(tornFile);
  assert.equal(tornPrefix.length, 3);
  assert.equal(tornPrefix.truncatedTail, true);
  const prefixSummary = replayEvents(tornPrefix);
  assert.equal(prefixSummary.status, 'incomplete');
  assert.equal(prefixSummary.lastState, 'running');

  // Bad middle line still throws.
  const lines = cleanText.split('\n');
  lines[2] = '{"broken json';
  const badMiddle = path.join(workDir, 'bad-middle.jsonl');
  fs.writeFileSync(badMiddle, lines.join('\n'), 'utf8');
  assert.throws(() => readEvents(badMiddle), /invalid JSON event line/);

  // Malformed complete last line WITH a trailing newline still throws (not a torn tail).
  const badTerminated = path.join(workDir, 'bad-terminated.jsonl');
  fs.writeFileSync(badTerminated, `${cleanText}{"broken": \n`, 'utf8');
  assert.throws(() => readEvents(badTerminated), /invalid JSON event line/);
});

test('incomplete runs (no terminal) replay with status "incomplete" and no duration', () => {
  const ts = new Date().toISOString();
  const queued = { v: 1, seq: 1, ts, runId: 'r1', type: 'run.queued', payload: { task: { goal: 'g', inputs: [], context: {} }, budget: {}, provider: { name: 'p', model: 'm' } } };
  const started = { v: 1, seq: 2, ts, runId: 'r1', type: 'run.started', payload: {} };
  const queuedOnly = replayEvents([queued]);
  assert.equal(queuedOnly.status, 'incomplete');
  assert.equal(queuedOnly.lastState, 'queued');
  assert.equal(queuedOnly.stopReason, null);

  const running = replayEvents([queued, started, { v: 1, seq: 3, ts, runId: 'r1', type: 'step.started', payload: { step: 1, actor: 'main' } }]);
  assert.equal(running.status, 'incomplete');
  assert.equal(running.lastState, 'running');
  assert.equal(running.endedAt, null);
  assert.equal(running.durationMs, null);
  assert.equal(running.clockAnomaly, false);
});

test('clock rollback: negative duration is clamped to 0 and flagged with clockAnomaly; seq order is unaffected', async (t) => {
  const { workDir, dataDir } = setup(t);
  const base = Date.UTC(2026, 11, 29, 10, 0, 0);
  let calls = 0;
  const now = () => {
    const n = calls;
    calls += 1;
    if (n < 8) return base + n * 10;
    return base - 30_000 + (n - 8) * 10;
  };
  const result = await runTask({
    goal: 'clock rollback',
    verify: PASS_VERIFY,
    budget: { maxSteps: 5, maxMs: 600_000 },
    provider: createScriptedProvider([{ type: 'text', text: 'done' }]),
    toolContext: { dir: workDir },
    dataDir,
    now,
  });
  assert.equal(result.summary.status, 'succeeded');
  assert.equal(result.summary.durationMs, 0);
  assert.equal(result.summary.clockAnomaly, true);
  assert.ok(Date.parse(result.summary.endedAt) < Date.parse(result.summary.startedAt));
  const seqs = result.events.map((e) => e.seq);
  assert.deepEqual(seqs, seqs.map((_, i) => i + 1));
  assert.equal(result.events.at(-1).type, 'run.finished');

  // Normal clock: clockAnomaly false and duration non-negative.
  const normal = await runTask({
    goal: 'normal clock',
    verify: PASS_VERIFY,
    budget: { maxSteps: 5, maxMs: 10_000 },
    provider: createScriptedProvider([{ type: 'text', text: 'done' }]),
    toolContext: { dir: workDir },
    dataDir,
  });
  assert.equal(normal.summary.clockAnomaly, false);
  assert.ok(normal.summary.durationMs >= 0);
});

test('runTask requires toolContext.dir (workspace) and validates task/goal', async (t) => {
  const provider = createScriptedProvider([{ type: 'text', text: 'x' }]);
  await assert.rejects(
    () => runTask({ goal: 'no dir', verify: PASS_VERIFY, provider, dataDir: makeTempDir(t) }),
    /toolContext\.dir/,
  );
  await assert.rejects(
    () => runTask({ goal: '', verify: PASS_VERIFY, provider, toolContext: { dir: makeTempDir(t) }, dataDir: makeTempDir(t) }),
    /task\.goal/,
  );
});

test('file tools remain confined to the task directory and integrate with the loop (write then verify reads it)', async (t) => {
  const workDir = makeTempDir(t, 'baton-files-');
  const dataDir = makeTempDir(t, 'baton-data-');
  const provider = createScriptedProvider([
    winningToolCall('write_file', { path: 'sub/result.txt', content: '42' }),
    winningToolCall('read_file', { path: 'sub/result.txt' }),
    { type: 'text', text: 'verified file' },
  ]);
  const result = await runTask({
    goal: 'Write and read back',
    verify: { command: nodeCommand("if(require('fs').readFileSync('sub/result.txt','utf8')!=='42')process.exit(1)") },
    budget: { maxSteps: 6, maxMs: 15_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });
  assert.equal(result.summary.status, 'succeeded');
  assert.equal(result.summary.toolCalls, 2);
  const readResult = result.events.filter((e) => e.type === 'tool.result').at(-1);
  assert.equal(readResult.payload.stdout, '42');

  // Direct escape attempt through the tool set is rejected.
  const [readTool] = createFileTools();
  const escape = await readTool.execute({ path: '../outside.txt' }, { dir: workDir });
  assert.equal(escape.ok, false);
  assert.match(escape.error.message, /escapes the task directory/);
});
