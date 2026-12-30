import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createScriptedProvider } from '../src/providers/scripted.js';
import { runTask } from '../src/runner.js';
import { readEvents } from '../src/events.js';
import { replayEvents } from '../src/replay.js';
import { makeTempDir, nodeCommand } from './_helpers.js';

const PASS_VERIFY = { command: nodeCommand('process.exit(0)') };

function setup(t) {
  const workDir = makeTempDir(t, 'baton-roles-work-');
  const dataDir = makeTempDir(t, 'baton-roles-data-');
  return { workDir, dataDir };
}

const STEP_LEVEL_EVENTS = new Set([
  'step.started',
  'llm.responded',
  'tool.called',
  'tool.result',
  'step.finished',
  'verify.completed',
]);

/* =========================================================================
 * Two failures then success (red -> verify fail -> retry -> verify fail -> retry -> green)
 * ========================================================================= */

test('two verification failures then success: explicit implementer/verifier steps, handoffs, actor fields and bounded feedback', async (t) => {
  const { workDir, dataDir } = setup(t);
  const verifyCommand = nodeCommand(
    "const fs=require('fs');const c=fs.existsSync('fix.txt')?fs.readFileSync('fix.txt','utf8'):'';if(c!=='final'){console.error('content is '+JSON.stringify(c));process.exit(1)}console.log('final ok')",
  );
  const seenRequests = [];
  const base = createScriptedProvider([
    { type: 'text', text: 'Attempt 1: done (no file yet).' },
    { type: 'tool_call', name: 'write_file', arguments: { path: 'fix.txt', content: 'partial' } },
    { type: 'text', text: 'Attempt 2: done (partial).' },
    { type: 'tool_call', name: 'write_file', arguments: { path: 'fix.txt', content: 'final' } },
    { type: 'text', text: 'Attempt 3: done (final).' },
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
    goal: 'Make verify pass (needs fix.txt=final)',
    verify: { command: verifyCommand },
    budget: { maxSteps: 12, maxMs: 30_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });

  assert.equal(result.summary.status, 'succeeded');
  assert.equal(result.summary.finalText, 'Attempt 3: done (final).');
  assert.equal(result.summary.verifyAttempts, 3);
  assert.equal(result.summary.verified, true);
  assert.equal(result.summary.handoffs, 5);
  assert.equal(result.summary.llmCalls, 5);
  assert.equal(result.summary.toolCalls, 2);
  // 5 implementer steps + 3 verifier steps = 8 steps.
  assert.equal(result.summary.stepsStarted, 8);
  assert.equal(result.summary.stepsCompleted, 8);

  const events = result.events;
  const stepActors = events.filter((e) => e.type === 'step.started').map((e) => e.payload.actor);
  assert.deepEqual(stepActors, [
    'implementer',
    'verifier',
    'implementer',
    'implementer',
    'verifier',
    'implementer',
    'implementer',
    'verifier',
  ]);

  // Every step-level event carries an actor; implementer events vs verifier events never mix.
  for (const ev of events) {
    if (!STEP_LEVEL_EVENTS.has(ev.type)) continue;
    assert.ok(ev.payload.actor === 'implementer' || ev.payload.actor === 'verifier', `${ev.type} actor`);
    if (ev.type === 'llm.responded' || ev.type === 'tool.called' || ev.type === 'tool.result') {
      assert.equal(ev.payload.actor, 'implementer');
    }
    if (ev.type === 'verify.completed') assert.equal(ev.payload.actor, 'verifier');
  }

  const verifyEvents = events.filter((e) => e.type === 'verify.completed').map((e) => e.payload);
  assert.deepEqual(
    verifyEvents.map((v) => [v.attempt, v.ok, v.exitCode, v.actor, v.step]),
    [
      [1, false, 1, 'verifier', 2],
      [2, false, 1, 'verifier', 5],
      [3, true, 0, 'verifier', 8],
    ],
  );
  assert.match(verifyEvents[1].stderr, /content is "partial"/);

  // Handoffs: impl->verifier x3, verifier->impl x2 (in order), exact frozen shape.
  const handoffs = events.filter((e) => e.type === 'handoff').map((e) => e.payload);
  assert.deepEqual(handoffs, [
    { from: 'implementer', to: 'verifier', reason: 'verify', attempt: 1 },
    { from: 'verifier', to: 'implementer', reason: 'verification_failed', attempt: 1 },
    { from: 'implementer', to: 'verifier', reason: 'verify', attempt: 2 },
    { from: 'verifier', to: 'implementer', reason: 'verification_failed', attempt: 2 },
    { from: 'implementer', to: 'verifier', reason: 'verify', attempt: 3 },
  ]);
  for (const ev of events.filter((e) => e.type === 'handoff')) {
    assert.deepEqual(Object.keys(ev.payload).sort(), ['attempt', 'from', 'reason', 'to']);
  }

  // Feedback to the implementer includes command, exit code, output excerpt, and attempt info.
  assert.equal(seenRequests.length, 5);
  const lastUserFeedback = (idx) => {
    const msgs = seenRequests[idx];
    const last = msgs[msgs.length - 1];
    return last && last.role === 'user' && /Verification failed/.test(last.content) ? last.content : null;
  };
  const f1 = lastUserFeedback(1);
  const f2 = lastUserFeedback(3);
  assert.ok(f1, 'second LLM call should end with verification feedback');
  assert.ok(f2, 'fourth LLM call should end with verification feedback');
  assert.equal(lastUserFeedback(0), null);
  assert.equal(lastUserFeedback(2), null);
  assert.equal(lastUserFeedback(4), null);
  assert.match(f1, /attempt 1 of 3/);
  assert.ok(f1.includes(verifyCommand));
  assert.match(f1, /exit code: 1/);
  assert.match(f1, /content is ""/);
  assert.match(f2, /attempt 2 of 3/);
  assert.match(f2, /content is "partial"/);

  // Ordering: handoff -> verifier step.started -> verify.completed -> step.finished -> (handoff -> impl step) ...
  const types = events.map((e) => e.type);
  assert.equal(types.at(-1), 'run.finished');
  assert.ok(types.indexOf('handoff') < types.indexOf('verify.completed'));

  // Replay from disk equals live summary; handoff/roles survive replay.
  const fromDisk = readEvents(result.logPath);
  assert.deepEqual(replayEvents(fromDisk), result.summary);
  assert.equal(result.summary.handoffs, 5);
  assert.deepEqual(result.summary.roles, { implementer: 'implementer', verifier: 'verifier' });
  assert.equal(result.summary.maxVerifyRetries, 2);
});

/* =========================================================================
 * Exhausted retries: handoff shape & no handoff back after final failed verify
 * ========================================================================= */

test('initial verify + 2 retries all fail: 3 verify attempts, 4 handoffs, run.failed VERIFICATION_FAILED at the verifier step', async (t) => {
  const { workDir, dataDir } = setup(t);
  const provider = createScriptedProvider([
    { type: 'text', text: 'try 1' },
    { type: 'text', text: 'try 2' },
    { type: 'text', text: 'try 3' },
    { type: 'text', text: 'never used' },
  ]);
  const result = await runTask({
    goal: 'Always fails verification',
    verify: { command: nodeCommand("console.log('nope'); process.exit(1)") },
    budget: { maxSteps: 12, maxMs: 20_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });

  assert.equal(result.summary.status, 'failed');
  assert.equal(result.summary.error.code, 'VERIFICATION_FAILED');
  assert.equal(result.summary.verifyAttempts, 3);
  assert.equal(result.summary.verified, false);
  assert.equal(result.summary.handoffs, 5);
  assert.equal(result.summary.stepsStarted, 6);
  assert.equal(result.summary.stepsCompleted, 6);
  assert.equal(provider.calls, 3);

  const handoffs = result.events.filter((e) => e.type === 'handoff').map((e) => e.payload);
  assert.deepEqual(handoffs, [
    { from: 'implementer', to: 'verifier', reason: 'verify', attempt: 1 },
    { from: 'verifier', to: 'implementer', reason: 'verification_failed', attempt: 1 },
    { from: 'implementer', to: 'verifier', reason: 'verify', attempt: 2 },
    { from: 'verifier', to: 'implementer', reason: 'verification_failed', attempt: 2 },
    { from: 'implementer', to: 'verifier', reason: 'verify', attempt: 3 },
  ]);
  assert.equal(result.events.filter((e) => e.type === 'verify.completed').length, 3);
  const verifySteps = result.events.filter((e) => e.type === 'step.started' && e.payload.actor === 'verifier').map((e) => e.payload.step);
  assert.deepEqual(verifySteps, [2, 4, 6]);
  assert.equal(result.events.some((e) => e.type === 'run.finished'), false);
  assert.equal(result.events.at(-1).type, 'run.failed');
  assert.equal(result.events.at(-1).payload.step, 6);
  assert.deepEqual(replayEvents(readEvents(result.logPath)), result.summary);
});

/* =========================================================================
 * Budgets during verification / retries -> budget_exceeded with limit + attempt
 * ========================================================================= */

test('maxSteps exceeded before starting the second verification step -> budget_exceeded{limit:maxSteps, attempt:2}', async (t) => {
  const { workDir, dataDir } = setup(t);
  const provider = createScriptedProvider([
    { type: 'text', text: 'try 1' },
    { type: 'text', text: 'try 2' },
  ]);
  const result = await runTask({
    goal: 'Run out of steps between retry implementer and verifier',
    verify: { command: nodeCommand('process.exit(1)') },
    budget: { maxSteps: 3, maxMs: 20_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });
  // step1 impl final -> handoff -> step2 verifier fail -> handoff -> step3 impl final -> blocked before verifier 2.
  assert.equal(result.summary.status, 'budget_exceeded');
  assert.equal(result.summary.stopReason, 'maxSteps');
  assert.equal(result.summary.stepsStarted, 3);
  assert.equal(result.summary.verifyAttempts, 1);
  assert.equal(result.summary.handoffs, 2);
  assert.equal(provider.calls, 2);
  const last = result.events.at(-1);
  assert.equal(last.type, 'budget.exceeded');
  assert.deepEqual(last.payload, { step: 3, limit: 'maxSteps', limitValue: 3, observed: 3, attempt: 2 });
  // No handoff to verifier for attempt 2 (blocked before the handoff).
  assert.equal(result.events.filter((e) => e.type === 'handoff').length, 2);
  assert.equal(result.events.some((e) => e.type === 'run.finished'), false);
});

test('maxSteps exceeded right after a failed first verification (cannot start the retry implementer step) -> attempt:1', async (t) => {
  const { workDir, dataDir } = setup(t);
  const provider = createScriptedProvider([{ type: 'text', text: 'try 1' }, { type: 'text', text: 'unused' }]);
  const result = await runTask({
    goal: 'No steps left for retry',
    verify: { command: nodeCommand('process.exit(1)') },
    budget: { maxSteps: 2, maxMs: 20_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });
  assert.equal(result.summary.status, 'budget_exceeded');
  assert.equal(result.summary.stopReason, 'maxSteps');
  assert.equal(result.summary.stepsStarted, 2);
  assert.equal(result.summary.verifyAttempts, 1);
  assert.equal(result.summary.handoffs, 1);
  assert.equal(provider.calls, 1);
  const last = result.events.at(-1);
  assert.equal(last.type, 'budget.exceeded');
  assert.deepEqual(last.payload, { step: 2, limit: 'maxSteps', limitValue: 2, observed: 2, attempt: 1 });
  const handoffs = result.events.filter((e) => e.type === 'handoff').map((e) => e.payload);
  assert.deepEqual(handoffs, [{ from: 'implementer', to: 'verifier', reason: 'verify', attempt: 1 }]);
});

test('maxMs exceeded while the verifier command is running -> budget_exceeded{limit:maxMs, attempt:1}, verify.completed aborted', async (t) => {
  const { workDir, dataDir } = setup(t);
  const provider = createScriptedProvider([
    { type: 'tool_call', name: 'write_file', arguments: { path: 'ready.txt', content: 'go' } },
    { type: 'text', text: 'try 1' },
    { type: 'text', text: 'unused' },
  ]);
  // Baseline fails fast (no ready.txt); the verifier hangs only after the agent writes it.
  const verifyCommand = nodeCommand(
    "const fs=require('fs');if(!fs.existsSync('ready.txt'))process.exit(1);setTimeout(() => {}, 10000)",
  );
  const started = Date.now();
  const result = await runTask({
    goal: 'Verifier hangs past maxMs',
    verify: { command: verifyCommand },
    budget: { maxSteps: 10, maxMs: 400 },
    toolTimeoutMs: 5000,
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });
  const elapsed = Date.now() - started;
  assert.equal(result.summary.status, 'budget_exceeded');
  assert.equal(result.summary.stopReason, 'maxMs');
  assert.equal(result.summary.verifyAttempts, 1);
  assert.equal(result.summary.stepsStarted, 3);
  const verifyEv = result.events.find((e) => e.type === 'verify.completed');
  assert.equal(verifyEv.payload.aborted, true);
  assert.equal(verifyEv.payload.ok, false);
  assert.equal(verifyEv.payload.actor, 'verifier');
  const last = result.events.at(-1);
  assert.equal(last.type, 'budget.exceeded');
  assert.equal(last.payload.limit, 'maxMs');
  assert.equal(last.payload.limitValue, 400);
  assert.equal(last.payload.step, 3);
  assert.equal(last.payload.attempt, 1);
  assert.equal(result.events.at(-2).type, 'workspace.changed');
  assert.ok(elapsed < 4000, `expected verifier killed near 400ms, took ${elapsed}ms`);
});

test('maxMs exceeded during the retry implementer LLM call -> budget_exceeded{limit:maxMs, attempt:1}', async (t) => {
  const { workDir, dataDir } = setup(t);
  const provider = createScriptedProvider([
    { type: 'text', text: 'try 1' },
    { type: 'text', text: 'slow retry', delayMs: 5000 },
  ]);
  const started = Date.now();
  const result = await runTask({
    goal: 'Retry hangs past maxMs',
    verify: { command: nodeCommand('process.exit(1)') },
    budget: { maxSteps: 10, maxMs: 180 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });
  const elapsed = Date.now() - started;
  assert.equal(result.summary.status, 'budget_exceeded');
  assert.equal(result.summary.stopReason, 'maxMs');
  assert.equal(result.summary.verifyAttempts, 1);
  assert.equal(result.summary.stepsStarted, 3);
  assert.equal(result.summary.handoffs, 2);
  const last = result.events.at(-1);
  assert.equal(last.type, 'budget.exceeded');
  assert.equal(last.payload.limit, 'maxMs');
  assert.equal(last.payload.step, 3);
  assert.equal(last.payload.attempt, 1);
  assert.ok(elapsed < 4000, `expected abort near 180ms, took ${elapsed}ms`);
});

test('maxTokens exceeded during the retry implementer response -> budget_exceeded{limit:maxTokens, attempt:1}', async (t) => {
  const { workDir, dataDir } = setup(t);
  const provider = createScriptedProvider([
    { type: 'text', text: 'try 1', usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 } },
    { type: 'text', text: 'try 2 (too many tokens)', usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 } },
    { type: 'text', text: 'unused' },
  ]);
  const result = await runTask({
    goal: 'Retry exceeds token budget',
    verify: { command: nodeCommand('process.exit(1)') },
    budget: { maxSteps: 10, maxMs: 20_000, maxTokens: 30 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });
  assert.equal(result.summary.status, 'budget_exceeded');
  assert.equal(result.summary.stopReason, 'maxTokens');
  assert.equal(result.summary.verifyAttempts, 1);
  assert.equal(result.summary.stepsStarted, 3);
  assert.equal(result.summary.tokensUsed, 40);
  assert.equal(result.summary.handoffs, 2);
  const last = result.events.at(-1);
  assert.equal(last.type, 'budget.exceeded');
  assert.deepEqual(last.payload, { step: 3, limit: 'maxTokens', limitValue: 30, observed: 40, attempt: 1 });
  assert.equal(result.events.some((e) => e.type === 'run.finished'), false);
});

/* =========================================================================
 * Roles configurable / verifier strategy replaceable / backward compatibility
 * ========================================================================= */

test('roles are configurable (task.roles / runTask roles) and flow into actor fields, handoffs and summary', async (t) => {
  const { workDir, dataDir } = setup(t);
  const provider = createScriptedProvider([{ type: 'text', text: 'done' }]);
  const result = await runTask({
    goal: 'Custom role names',
    verify: PASS_VERIFY,
    roles: { implementer: 'coder', verifier: 'tester' },
    budget: { maxSteps: 5, maxMs: 10_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });
  assert.equal(result.summary.status, 'succeeded');
  assert.deepEqual(result.summary.roles, { implementer: 'coder', verifier: 'tester' });
  assert.deepEqual(result.events[0].payload.task.roles, { implementer: 'coder', verifier: 'tester' });
  const stepActors = result.events.filter((e) => e.type === 'step.started').map((e) => e.payload.actor);
  assert.deepEqual(stepActors, ['coder', 'tester']);
  const llm = result.events.find((e) => e.type === 'llm.responded');
  assert.equal(llm.payload.actor, 'coder');
  const verifyEv = result.events.find((e) => e.type === 'verify.completed');
  assert.equal(verifyEv.payload.actor, 'tester');
  const handoff = result.events.find((e) => e.type === 'handoff');
  assert.deepEqual(handoff.payload, { from: 'coder', to: 'tester', reason: 'verify', attempt: 1 });

  // Invalid role configs are rejected at task creation.
  await assert.rejects(
    () =>
      runTask({
        goal: 'bad roles',
        verify: PASS_VERIFY,
        roles: { implementer: 'same', verifier: 'same' },
        provider: createScriptedProvider([{ type: 'text', text: 'x' }]),
        toolContext: { dir: workDir },
        dataDir,
      }),
    /must be different/,
  );
  await assert.rejects(
    () =>
      runTask({
        goal: 'bad roles',
        verify: PASS_VERIFY,
        roles: { implementer: '' },
        provider: createScriptedProvider([{ type: 'text', text: 'x' }]),
        toolContext: { dir: workDir },
        dataDir,
      }),
    /non-empty string/,
  );
});

test('verifier strategy is replaceable via runTask({ verifier }) and no extra LLM call is made', async (t) => {
  const { workDir, dataDir } = setup(t);
  const verifierCalls = [];
  const customVerifier = {
    name: 'custom-checker',
    async execute(ctx) {
      verifierCalls.push({
        command: ctx.command,
        attempt: ctx.attempt,
        step: ctx.step,
        hasSignal: Boolean(ctx.signal),
        timeoutMs: ctx.timeoutMs,
        dir: ctx.toolContext?.dir,
      });
      return { ok: true, exitCode: 0, stdout: 'custom verified', stderr: '', durationMs: 1, command: 'custom-check' };
    },
  };
  const provider = createScriptedProvider([{ type: 'text', text: 'candidate' }]);
  const result = await runTask({
    goal: 'Custom verifier passes',
    verify: { command: 'this-command-must-not-run > should-not-exist.txt' },
    verifier: customVerifier,
    budget: { maxSteps: 5, maxMs: 10_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });

  assert.equal(result.summary.status, 'succeeded');
  assert.equal(result.summary.llmCalls, 1);
  assert.equal(provider.calls, 1);
  assert.equal(verifierCalls.length, 1);
  assert.equal(verifierCalls[0].attempt, 1);
  assert.equal(verifierCalls[0].step, 2);
  assert.equal(verifierCalls[0].hasSignal, true);
  assert.equal(verifierCalls[0].dir, path.resolve(workDir));
  assert.equal(fs.existsSync(path.join(workDir, 'should-not-exist.txt')), false);
  const verifyEv = result.events.find((e) => e.type === 'verify.completed');
  assert.equal(verifyEv.payload.command, 'custom-check');
  assert.equal(verifyEv.payload.stdout, 'custom verified');
  assert.equal(verifyEv.payload.actor, 'verifier');

  // A failing custom verifier drives the same retry/exhausted semantics.
  let failCalls = 0;
  const failingVerifier = {
    name: 'always-fail',
    async execute() {
      failCalls += 1;
      return { ok: false, exitCode: 9, stdout: '', stderr: `custom failure #${failCalls}`, durationMs: 1, command: 'custom-fail' };
    },
  };
  const failed = await runTask({
    goal: 'Custom verifier fails',
    verify: { command: 'unused' },
    verifier: failingVerifier,
    maxVerifyRetries: 1,
    budget: { maxSteps: 10, maxMs: 10_000 },
    provider: createScriptedProvider([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]),
    toolContext: { dir: workDir },
    dataDir,
  });
  assert.equal(failed.summary.status, 'failed');
  assert.equal(failed.summary.error.code, 'VERIFICATION_FAILED');
  assert.equal(failed.summary.verifyAttempts, 2);
  assert.equal(failCalls, 2);
  assert.equal(failed.summary.handoffs, 3);

  // Invalid verifier is rejected up front.
  await assert.rejects(
    () => runTask({ goal: 'x', verify: PASS_VERIFY, verifier: {}, provider: createScriptedProvider([]), toolContext: { dir: workDir }, dataDir }),
    /verifier must be an object/,
  );
});

test('legacy logs (actor:"main", no handoff/roles/maxVerifyRetries) still replay; new logs keep v=1 and optional fields', () => {
  const ts = new Date().toISOString();
  const legacy = [
    { v: 1, seq: 1, ts, runId: 'r_legacy', type: 'run.queued', payload: { task: { goal: 'g', inputs: [], context: {}, verify: { command: 'x' } }, budget: {}, provider: { name: 'p', model: 'm' } } },
    { v: 1, seq: 2, ts, runId: 'r_legacy', type: 'run.started', payload: {} },
    { v: 1, seq: 3, ts, runId: 'r_legacy', type: 'step.started', payload: { step: 1, actor: 'main' } },
    { v: 1, seq: 4, ts, runId: 'r_legacy', type: 'llm.responded', payload: { step: 1, actor: 'main', text: 'ok', toolCall: null, usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } } },
    { v: 1, seq: 5, ts, runId: 'r_legacy', type: 'verify.completed', payload: { step: 1, actor: 'main', attempt: 1, ok: true, exitCode: 0, command: 'x', stdout: '', stderr: '', truncated: { stdout: false, stderr: false }, timedOut: false, aborted: false, durationMs: 1 } },
    { v: 1, seq: 6, ts, runId: 'r_legacy', type: 'step.finished', payload: { step: 1, actor: 'main', outcome: 'final' } },
    { v: 1, seq: 7, ts, runId: 'r_legacy', type: 'run.finished', payload: { finalText: 'ok' } },
  ];
  const summary = replayEvents(legacy);
  assert.equal(summary.status, 'succeeded');
  assert.equal(summary.handoffs, 0);
  assert.deepEqual(summary.roles, { implementer: 'implementer', verifier: 'verifier' });
  assert.equal(summary.maxVerifyRetries, 2);
  assert.equal(summary.verified, true);
});

test('verification feedback output is bounded (truncated) while keeping command and exit code', async (t) => {
  const { workDir, dataDir } = setup(t);
  const verifyCommand = nodeCommand("process.stderr.write('E'.repeat(20000)); process.exit(3)");
  const seenRequests = [];
  const base = createScriptedProvider([
    { type: 'text', text: 'try 1' },
    { type: 'text', text: 'try 2' },
    { type: 'text', text: 'try 3' },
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
    goal: 'Huge verification output',
    verify: { command: verifyCommand },
    maxVerifyRetries: 1,
    budget: { maxSteps: 10, maxMs: 20_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });
  assert.equal(result.summary.status, 'failed');
  assert.equal(result.summary.error.code, 'VERIFICATION_FAILED');
  const feedbacks = seenRequests
    .map((msgs) => msgs.find((m) => m.role === 'user' && /Verification failed/.test(m.content)))
    .filter(Boolean);
  assert.equal(feedbacks.length, 1); // attempt 2 is final -> no feedback after it
  const content = feedbacks[0].content;
  assert.ok(content.length < 9000, `feedback must be bounded, got ${content.length}`);
  assert.match(content, /\.\.\.\[truncated\]/);
  assert.match(content, /exit code: 3/);
  assert.ok(content.includes(verifyCommand));
});
