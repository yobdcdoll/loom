import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createScriptedProvider } from '../src/providers/scripted.js';
import { runTask } from '../src/runner.js';
import { makeTempDir, nodeCommand } from './_helpers.js';

const PASS_VERIFY = { command: nodeCommand('process.exit(0)') };

function setup(t) {
  const workDir = makeTempDir(t, 'baton-work-');
  const dataDir = makeTempDir(t, 'baton-data-');
  return { workDir, dataDir };
}

test('normal completion: tool call then final text; events in order; runs inside task dir', async (t) => {
  const { workDir, dataDir } = setup(t);
  fs.writeFileSync(path.join(workDir, 'marker.txt'), 'inside-dir', 'utf8');

  const provider = createScriptedProvider([
    {
      type: 'tool_call',
      name: 'run_command',
      arguments: { command: nodeCommand("console.log(require('fs').readFileSync('marker.txt','utf8'))") },
    },
    { type: 'text', text: 'Read the marker file.' },
  ]);

  const result = await runTask({
    goal: 'Read marker.txt and report it',
    verify: PASS_VERIFY,
    inputs: [workDir],
    budget: { maxSteps: 5, maxMs: 15_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });

  assert.equal(result.summary.status, 'succeeded');
  assert.equal(result.summary.stopReason, 'final');
  assert.equal(result.summary.finalText, 'Read the marker file.');
  assert.equal(result.summary.goal, 'Read marker.txt and report it');
  assert.deepEqual(result.summary.inputs, [workDir]);
  assert.deepEqual(result.summary.provider, { name: 'scripted', model: 'scripted' });
  assert.deepEqual(result.summary.budget, { maxSteps: 5, maxMs: 15_000, maxTokens: null });

  assert.deepEqual(
    result.events.map((e) => e.type),
    [
      'run.queued',
      'run.started',
      'baseline.completed',
      'step.started',
      'llm.responded',
      'tool.called',
      'tool.result',
      'step.finished',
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

  const toolResult = result.events.find((e) => e.type === 'tool.result');
  assert.equal(toolResult.payload.ok, true);
  assert.equal(toolResult.payload.exitCode, 0);
  assert.equal(toolResult.payload.stdout.trim(), 'inside-dir');
  assert.equal(toolResult.payload.timedOut, false);
  assert.equal(toolResult.payload.aborted, false);
  assert.equal(toolResult.payload.name, 'run_command');
  assert.equal(toolResult.payload.callId, 'call_1');

  const llmEvents = result.events.filter((e) => e.type === 'llm.responded');
  assert.equal(llmEvents.length, 2);
  assert.deepEqual(llmEvents[0].payload.toolCall, {
    name: 'run_command',
    arguments: { command: nodeCommand("console.log(require('fs').readFileSync('marker.txt','utf8'))") },
  });
  assert.equal(llmEvents[1].payload.text, 'Read the marker file.');
  assert.equal(llmEvents[1].payload.toolCall, null);

  assert.equal(result.summary.stepsStarted, 3);
  assert.equal(result.summary.stepsCompleted, 3);
  assert.equal(result.summary.llmCalls, 2);
  assert.equal(result.summary.toolCalls, 1);
  assert.equal(result.summary.toolFailures, 0);
  assert.equal(result.summary.handoffs, 1);
  assert.equal(result.summary.roles.implementer, 'implementer');
  assert.equal(result.summary.roles.verifier, 'verifier');
  assert.ok(result.summary.tokensUsed > 0);
  assert.ok(result.summary.durationMs >= 0);
  assert.ok(fs.existsSync(result.logPath));
});

test('tool failure: non-zero exit is captured, fed back to the LLM, and the run can still succeed', async (t) => {
  const { workDir, dataDir } = setup(t);
  const seenMessages = [];
  const base = createScriptedProvider([
    {
      type: 'tool_call',
      name: 'run_command',
      arguments: {
        command: nodeCommand("process.stdout.write('partial'); process.stderr.write('boom'); process.exit(3)"),
      },
    },
    { type: 'text', text: 'The command failed with exit code 3.' },
  ]);
  const provider = {
    name: 'scripted-spy',
    async complete(request) {
      seenMessages.push(request.messages.map((m) => ({ ...m })));
      return base.complete(request);
    },
  };

  const result = await runTask({
    goal: 'Run a failing command and report',
    verify: PASS_VERIFY,
    budget: { maxSteps: 5, maxMs: 15_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });

  const toolResult = result.events.find((e) => e.type === 'tool.result');
  assert.equal(toolResult.payload.ok, false);
  assert.equal(toolResult.payload.exitCode, 3);
  assert.equal(toolResult.payload.stdout, 'partial');
  assert.equal(toolResult.payload.stderr, 'boom');

  assert.equal(result.summary.status, 'succeeded');
  assert.equal(result.summary.stopReason, 'final');
  assert.equal(result.summary.toolFailures, 1);
  assert.equal(result.summary.toolCalls, 1);
  assert.equal(result.summary.finalText, 'The command failed with exit code 3.');

  // The second LLM call must have received the tool result.
  assert.equal(seenMessages.length, 2);
  const toolMessage = seenMessages[1].find((m) => m.role === 'tool');
  assert.ok(toolMessage, 'expected a tool message in the second LLM request');
  assert.equal(toolMessage.name, 'run_command');
  assert.equal(toolMessage.callId, 'call_1');
  const parsed = JSON.parse(toolMessage.content);
  assert.equal(parsed.exitCode, 3);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.stderr, 'boom');
  // The first LLM request carried the goal and generic tool spec.
  assert.equal(seenMessages[0][0].role, 'system');
  assert.match(seenMessages[0][1].content, /Run a failing command and report/);
});

test('unknown tool name produces a failed tool.result and does not crash the loop', async (t) => {
  const { workDir, dataDir } = setup(t);
  const provider = createScriptedProvider([
    { type: 'tool_call', name: 'no_such_tool', arguments: {} },
    { type: 'text', text: 'Tool was unknown.' },
  ]);
  const result = await runTask({
    goal: 'Call an unknown tool',
    verify: PASS_VERIFY,
    budget: { maxSteps: 5, maxMs: 15_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });
  const toolResult = result.events.find((e) => e.type === 'tool.result');
  assert.equal(toolResult.payload.ok, false);
  assert.match(toolResult.payload.error.message, /unknown tool/);
  assert.equal(result.summary.status, 'succeeded');
  assert.equal(result.summary.toolFailures, 1);
});

test('step budget exceeded: stops before starting step N+1 with budget.exceeded (maxSteps)', async (t) => {
  const { workDir, dataDir } = setup(t);
  const script = Array.from({ length: 5 }, () => ({
    type: 'tool_call',
    name: 'run_command',
    arguments: { command: nodeCommand("console.log('tick')") },
  }));
  const provider = createScriptedProvider(script);

  const result = await runTask({
    goal: 'Loop forever',
    verify: PASS_VERIFY,
    budget: { maxSteps: 2, maxMs: 30_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });

  assert.equal(result.summary.status, 'budget_exceeded');
  assert.equal(result.summary.stopReason, 'maxSteps');
  assert.equal(result.summary.stepsStarted, 2);
  assert.equal(result.summary.stepsCompleted, 2);
  assert.equal(result.summary.llmCalls, 2);
  assert.equal(result.summary.toolCalls, 2);

  const last = result.events.at(-1);
  assert.equal(last.type, 'budget.exceeded');
  assert.deepEqual(last.payload, { step: 2, limit: 'maxSteps', limitValue: 2, observed: 2, attempt: 0 });
  assert.equal(result.events.filter((e) => e.type === 'run.finished').length, 0);
  assert.equal(provider.calls, 2);
});

test('step budget of 0 exceeds immediately after run.started', async (t) => {
  const { workDir, dataDir } = setup(t);
  const provider = createScriptedProvider([{ type: 'text', text: 'never' }]);
  const result = await runTask({
    goal: 'No steps allowed',
    verify: PASS_VERIFY,
    budget: { maxSteps: 0, maxMs: 10_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });
  assert.deepEqual(
    result.events.map((e) => e.type),
    ['run.queued', 'run.started', 'baseline.completed', 'workspace.changed', 'budget.exceeded'],
  );
  assert.equal(result.summary.status, 'budget_exceeded');
  assert.equal(result.summary.stopReason, 'maxSteps');
  assert.equal(result.summary.stepsStarted, 0);
  assert.deepEqual(result.events.at(-1).payload, { step: null, limit: 'maxSteps', limitValue: 0, observed: 0, attempt: 0 });
  assert.equal(provider.calls, 0);
});

test('time budget exceeded while waiting on the LLM (maxMs)', async (t) => {
  const { workDir, dataDir } = setup(t);
  const provider = createScriptedProvider([{ type: 'text', text: 'too late', delayMs: 500 }]);

  const started = Date.now();
  const result = await runTask({
    goal: 'Slow model',
    verify: PASS_VERIFY,
    budget: { maxSteps: 5, maxMs: 60 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });
  const elapsed = Date.now() - started;

  assert.equal(result.summary.status, 'budget_exceeded');
  assert.equal(result.summary.stopReason, 'maxMs');
  assert.equal(result.summary.stepsStarted, 1);
  assert.equal(result.summary.llmCalls, 0);
  const last = result.events.at(-1);
  assert.equal(last.type, 'budget.exceeded');
  assert.equal(last.payload.limit, 'maxMs');
  assert.equal(last.payload.limitValue, 60);
  assert.equal(last.payload.step, 1);
  assert.ok(elapsed < 2_000, `expected abort shortly after 60ms, took ${elapsed}ms`);
});

test('time budget exceeded while a tool command is running: process is killed and budget.exceeded is terminal', async (t) => {
  const { workDir, dataDir } = setup(t);
  const provider = createScriptedProvider([
    { type: 'tool_call', name: 'run_command', arguments: { command: nodeCommand('setTimeout(() => {}, 10000)') } },
    { type: 'text', text: 'too late' },
  ]);

  const started = Date.now();
  const result = await runTask({
    goal: 'Run a slow command under a short deadline',
    verify: PASS_VERIFY,
    budget: { maxSteps: 5, maxMs: 150 },
    provider,
    toolContext: { dir: workDir },
    toolTimeoutMs: 5_000,
    dataDir,
  });
  const elapsed = Date.now() - started;

  assert.equal(result.summary.status, 'budget_exceeded');
  assert.equal(result.summary.stopReason, 'maxMs');
  assert.equal(result.summary.toolCalls, 1);
  const toolResult = result.events.find((e) => e.type === 'tool.result');
  assert.equal(toolResult.payload.ok, false);
  assert.ok(toolResult.payload.timedOut || toolResult.payload.aborted);
  const last = result.events.at(-1);
  assert.equal(last.type, 'budget.exceeded');
  assert.equal(last.payload.limit, 'maxMs');
  assert.equal(last.payload.limitValue, 150);
  assert.ok(elapsed < 4_000, `expected killed command quickly, took ${elapsed}ms`);
});

test('a tool-level timeout (shorter than maxMs) is a recoverable tool failure, not a budget stop', async (t) => {
  const { workDir, dataDir } = setup(t);
  const provider = createScriptedProvider([
    { type: 'tool_call', name: 'run_command', arguments: { command: nodeCommand('setTimeout(() => {}, 10000)') } },
    { type: 'text', text: 'The command timed out, moving on.' },
  ]);

  const result = await runTask({
    goal: 'Run a command that exceeds the tool timeout',
    verify: PASS_VERIFY,
    budget: { maxSteps: 5, maxMs: 20_000 },
    provider,
    toolContext: { dir: workDir },
    toolTimeoutMs: 120,
    dataDir,
  });

  const toolResult = result.events.find((e) => e.type === 'tool.result');
  assert.equal(toolResult.payload.ok, false);
  assert.equal(toolResult.payload.timedOut, true);
  assert.equal(result.summary.status, 'succeeded');
  assert.equal(result.summary.stopReason, 'final');
  assert.equal(result.summary.toolFailures, 1);
  assert.equal(result.summary.stepsStarted, 3);
  assert.equal(result.summary.finalText, 'The command timed out, moving on.');
});

test('cancellation while the LLM call is pending yields run.cancelled as the unique terminal event', async (t) => {
  const { workDir, dataDir } = setup(t);
  const provider = createScriptedProvider([{ type: 'text', text: 'never', delayMs: 500 }]);
  const controller = new AbortController();
  let abortTimer = null;

  const started = Date.now();
  const result = await runTask({
    goal: 'Cancel during LLM call',
    verify: PASS_VERIFY,
    budget: { maxSteps: 5, maxMs: 10_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
    signal: controller.signal,
    // Abort only after the implementer step has started (past the baseline command).
    onEvent: (ev) => {
      if (ev.type === 'step.started' && !abortTimer) {
        abortTimer = setTimeout(() => controller.abort('user-cancel'), 30);
      }
    },
  });
  if (abortTimer) clearTimeout(abortTimer);
  const elapsed = Date.now() - started;

  assert.equal(result.summary.status, 'cancelled');
  assert.equal(result.summary.stopReason, 'cancelled');
  assert.equal(result.summary.stepsStarted, 1);
  assert.equal(result.summary.llmCalls, 0);
  const last = result.events.at(-1);
  assert.equal(last.type, 'run.cancelled');
  assert.equal(last.payload.reason, 'user-cancel');
  assert.equal(last.payload.step, 1);
  assert.ok(elapsed < 1_000, `expected prompt cancellation, took ${elapsed}ms`);
});

test('cancellation while a tool command is running kills it and yields run.cancelled', async (t) => {
  const { workDir, dataDir } = setup(t);
  const provider = createScriptedProvider([
    { type: 'tool_call', name: 'run_command', arguments: { command: nodeCommand('setTimeout(() => {}, 10000)') } },
    { type: 'text', text: 'never' },
  ]);
  const controller = new AbortController();
  const abortTimer = setTimeout(() => controller.abort('stop-tool'), 60);

  const started = Date.now();
  const result = await runTask({
    goal: 'Cancel during tool call',
    verify: PASS_VERIFY,
    budget: { maxSteps: 5, maxMs: 20_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
    signal: controller.signal,
  });
  clearTimeout(abortTimer);
  const elapsed = Date.now() - started;

  assert.equal(result.summary.status, 'cancelled');
  assert.equal(result.summary.stopReason, 'cancelled');
  const toolResult = result.events.find((e) => e.type === 'tool.result');
  assert.ok(toolResult, 'tool.result should be logged before cancellation');
  assert.equal(toolResult.payload.ok, false);
  assert.equal(toolResult.payload.aborted, true);
  const last = result.events.at(-1);
  assert.equal(last.type, 'run.cancelled');
  assert.equal(last.payload.reason, 'stop-tool');
  assert.equal(last.payload.step, 1);
  assert.ok(elapsed < 4_000, `expected killed command quickly, took ${elapsed}ms`);
});

test('token budget exceeded after llm.responded stops before executing the tool (maxTokens)', async (t) => {
  const { workDir, dataDir } = setup(t);
  const marker = path.join(workDir, 'should-not-exist.txt');
  const provider = createScriptedProvider([
    {
      type: 'tool_call',
      name: 'run_command',
      arguments: { command: nodeCommand("require('fs').writeFileSync('should-not-exist.txt','x')") },
      usage: { totalTokens: 100 },
    },
    { type: 'text', text: 'never' },
  ]);

  const result = await runTask({
    goal: 'Exceed token budget on the first response',
    verify: PASS_VERIFY,
    budget: { maxSteps: 5, maxMs: 10_000, maxTokens: 50 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });

  assert.equal(result.summary.status, 'budget_exceeded');
  assert.equal(result.summary.stopReason, 'maxTokens');
  assert.equal(result.summary.tokensUsed, 100);
  assert.equal(result.summary.llmCalls, 1);
  assert.equal(result.summary.toolCalls, 0);
  assert.equal(result.events.some((e) => e.type === 'tool.called'), false);
  assert.equal(fs.existsSync(marker), false, 'tool must not run after budget exceeded');
  const last = result.events.at(-1);
  assert.equal(last.type, 'budget.exceeded');
  assert.deepEqual(last.payload, { step: 1, limit: 'maxTokens', limitValue: 50, observed: 100, attempt: 0 });
});

test('provider error yields run.failed as the unique terminal event', async (t) => {
  const { workDir, dataDir } = setup(t);
  const provider = createScriptedProvider([
    { type: 'tool_call', name: 'run_command', arguments: { command: nodeCommand("console.log('ok')") } },
  ]);

  const result = await runTask({
    goal: 'Script runs out',
    verify: PASS_VERIFY,
    budget: { maxSteps: 5, maxMs: 15_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });

  assert.equal(result.summary.status, 'failed');
  assert.equal(result.summary.stopReason, 'error');
  assert.equal(result.summary.stepsStarted, 2);
  assert.equal(result.summary.stepsCompleted, 1);
  assert.equal(result.summary.toolCalls, 1);
  assert.equal(result.summary.finalText, null);
  assert.match(result.summary.error.message, /scripted provider exhausted/);
  const last = result.events.at(-1);
  assert.equal(last.type, 'run.failed');
  assert.equal(last.payload.step, 2);
});

test('token budget is ignored when maxTokens is null', async (t) => {
  const { workDir, dataDir } = setup(t);
  const provider = createScriptedProvider([
    { type: 'text', text: 'huge response', usage: { totalTokens: 999_999 } },
  ]);
  const result = await runTask({
    goal: 'No token limit',
    verify: PASS_VERIFY,
    budget: { maxSteps: 5, maxMs: 10_000, maxTokens: null },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });
  assert.equal(result.summary.status, 'succeeded');
  assert.equal(result.summary.tokensUsed, 999_999);
});
