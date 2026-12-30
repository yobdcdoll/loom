import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { runTask } from '../src/runner.js';
import { readEvents } from '../src/events.js';
import { replayEvents } from '../src/replay.js';
import { createScriptedProvider } from '../src/providers/scripted.js';
import { parseTestCounts } from '../src/test-counts.js';
import { estimateCost, loadPriceTable, NO_PRICE_REASON } from '../src/pricing.js';
import {
  createRunCommandTool,
  getRunCommandDescription,
  shellPromptNote,
  cmdShellHint,
} from '../src/tools/run-command.js';
import { startWebServer } from '../src/web/server.js';
import { makeTempDir, nodeCommand } from './_helpers.js';

const PASS_VERIFY = { command: nodeCommand('process.exit(0)') };
const CLI = path.join(import.meta.dirname, '..', 'bin', 'baton.js');

function setup(t) {
  const workDir = makeTempDir(t, 'baton-boss-work-');
  const dataDir = makeTempDir(t, 'baton-boss-data-');
  return { workDir, dataDir };
}

function makeParent(t, prefix = 'baton-boss-parent-') {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try {
      fs.rmSync(parent, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  });
  const workDir = path.join(parent, 'task');
  const dataDir = path.join(parent, 'data');
  fs.mkdirSync(workDir);
  return { parent, workDir, dataDir };
}

/* =========================================================================
 * Baseline verification event + structured testCounts + meta.json + cost
 * ========================================================================= */

test('baseline.completed event + baseline.json + summary.baseline make A1 baseline red computable from the read-only event log', async (t) => {
  const { workDir, dataDir } = setup(t);
  const verifyCommand = nodeCommand(
    "const fs=require('fs');const ok=fs.existsSync('fix.txt');console.log('Ran 4 tests in 0.01s');console.log(ok?'OK':'FAILED (failures=1)');process.exit(ok?0:1)",
  );
  const provider = createScriptedProvider([
    { type: 'tool_call', name: 'write_file', arguments: { path: 'fix.txt', content: 'done' } },
    { type: 'text', text: 'fixed' },
  ]);
  const result = await runTask({
    goal: 'Fix and verify',
    verify: { command: verifyCommand },
    budget: { maxSteps: 6, maxMs: 20_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });

  assert.equal(result.summary.status, 'succeeded');
  const types = result.events.map((e) => e.type);
  assert.deepEqual(types.slice(0, 4), ['run.queued', 'run.started', 'baseline.completed', 'step.started']);

  const baselineEv = result.events.find((e) => e.type === 'baseline.completed');
  assert.equal(baselineEv.payload.command, verifyCommand);
  assert.equal(baselineEv.payload.exitCode, 1);
  assert.equal(baselineEv.payload.ok, false);
  assert.ok(baselineEv.payload.durationMs >= 0);
  assert.deepEqual(baselineEv.payload.testCounts, { total: 4, passed: 3, failed: 1, errors: 0, skipped: 0 });
  assert.match(baselineEv.payload.stdout, /FAILED/);

  // Summary from replay (read-only log) alone yields the baseline red verdict.
  const replayed = replayEvents(readEvents(result.logPath));
  assert.deepEqual(replayed.baseline, {
    command: verifyCommand,
    exitCode: 1,
    ok: false,
    durationMs: baselineEv.payload.durationMs,
    timedOut: false,
    aborted: false,
    testCounts: { total: 4, passed: 3, failed: 1, errors: 0, skipped: 0 },
  });
  assert.equal(replayed.verified, true);
  assert.deepEqual(replayed.verifyTestCounts, { total: 4, passed: 4, failed: 0, errors: 0, skipped: 0 });
  const verifyEv = result.events.find((e) => e.type === 'verify.completed');
  assert.deepEqual(verifyEv.payload.testCounts, { total: 4, passed: 4, failed: 0, errors: 0, skipped: 0 });

  // Structured attachment baseline.json preserved in the run directory.
  const baselinePath = path.join(result.runDir, 'baseline.json');
  assert.equal(fs.existsSync(baselinePath), true);
  const baselineJson = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
  assert.equal(baselineJson.exitCode, 1);
  assert.equal(baselineJson.ok, false);
  assert.match(baselineJson.stdout, /Ran 4 tests/);
  assert.deepEqual(baselineJson.testCounts, { total: 4, passed: 3, failed: 1, errors: 0, skipped: 0 });
});

test('parseTestCounts: python unittest / node --test / pytest heuristics and unparseable output -> null', () => {
  assert.deepEqual(
    parseTestCounts('test_a ... ok\ntest_b ... FAIL\n\nRan 2 tests in 0.003s\n\nFAILED (failures=1, errors=0)'),
    { total: 2, passed: 1, failed: 1, errors: 0, skipped: 0 },
  );
  assert.deepEqual(
    parseTestCounts('Ran 7 tests in 0.000s\n\nOK'),
    { total: 7, passed: 7, failed: 0, errors: 0, skipped: 0 },
  );
  assert.deepEqual(
    parseTestCounts('Ran 5 tests in 0.002s\n\nOK (skipped=2)'),
    { total: 5, passed: 3, failed: 0, errors: 0, skipped: 2 },
  );
  assert.deepEqual(
    parseTestCounts('Ran 6 tests in 0.002s\n\nFAILED (failures=2, errors=1)'),
    { total: 6, passed: 3, failed: 2, errors: 1, skipped: 0 },
  );
  // node --test TAP output
  assert.deepEqual(
    parseTestCounts('# tests 5\n# suites 0\n# pass 3\n# fail 1\n# cancelled 0\n# skipped 1\n# todo 0\n'),
    { total: 5, passed: 3, failed: 1, errors: 0, skipped: 1 },
  );
  // node --test spec reporter (Node 24)
  assert.deepEqual(
    parseTestCounts('ℹ tests 4\nℹ suites 0\nℹ pass 2\nℹ fail 1\nℹ cancelled 1\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 12.3'),
    { total: 4, passed: 2, failed: 1, errors: 1, skipped: 0 },
  );
  // pytest summary line with ANSI colors
  assert.deepEqual(
    parseTestCounts('\u001b[32m=== 2 passed, 1 failed, 1 skipped, 1 error in 0.12s ===\u001b[0m'),
    { total: 5, passed: 2, failed: 1, errors: 1, skipped: 1 },
  );
  assert.deepEqual(
    parseTestCounts('5 passed in 0.05s'),
    { total: 5, passed: 5, failed: 0, errors: 0, skipped: 0 },
  );
  assert.equal(parseTestCounts('hello world\nno tests here'), null);
  assert.equal(parseTestCounts(''), null);
  assert.equal(parseTestCounts(null), null);
});

test('meta.json is written for every run with provider, environment, budget, tokens, steps, verify count and cost (or explicit N/A)', async (t) => {
  const { workDir, dataDir } = setup(t);
  const result = await runTask({
    goal: 'Produce meta',
    verify: { command: nodeCommand("console.log('Ran 3 tests in 0.001s\\nOK')") },
    budget: { maxSteps: 5, maxMs: 15_000 },
    provider: createScriptedProvider([{ type: 'text', text: 'done' }]),
    toolContext: { dir: workDir },
    dataDir,
    origin: 'test-meta',
  });
  assert.equal(result.summary.status, 'succeeded');
  const metaPath = path.join(result.runDir, 'meta.json');
  assert.equal(fs.existsSync(metaPath), true);
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  assert.equal(meta.runId, result.runId);
  assert.equal(meta.status, 'succeeded');
  assert.deepEqual(meta.provider, { name: 'scripted', model: 'scripted' });
  assert.equal(meta.budget.maxSteps, 5);
  assert.equal(meta.metrics.stepsStarted, result.summary.stepsStarted);
  assert.equal(meta.metrics.verifyAttempts, 1);
  assert.equal(meta.metrics.tokensUsed, result.summary.tokensUsed);
  assert.equal(meta.metrics.inputTokens, result.summary.inputTokens);
  assert.equal(meta.metrics.outputTokens, result.summary.outputTokens);
  assert.equal(typeof meta.timestamps.queuedAt, 'string');
  assert.equal(meta.timestamps.durationMs, result.summary.durationMs);
  assert.equal(meta.environment.node, process.version);
  assert.equal(meta.environment.platform, process.platform);
  assert.ok('python' in meta.environment && 'git' in meta.environment);
  assert.deepEqual(meta.baseline.testCounts, { total: 3, passed: 3, failed: 0, errors: 0, skipped: 0 });
  assert.deepEqual(meta.verifyTestCounts, { total: 3, passed: 3, failed: 0, errors: 0, skipped: 0 });
  // No price table configured -> amount null + explicit reason, raw tokens preserved.
  assert.equal(meta.estimatedCost.amount, null);
  assert.equal(meta.estimatedCost.reason, NO_PRICE_REASON);
  assert.deepEqual(meta.estimatedCost.tokens, {
    inputTokens: result.summary.inputTokens,
    outputTokens: result.summary.outputTokens,
    totalTokens: result.summary.tokensUsed,
  });
  // No credential material in meta.
  const text = fs.readFileSync(metaPath, 'utf8');
  assert.equal(/ANTHROPIC_AUTH_TOKEN|ANTHROPIC_API_KEY|Bearer\s+[A-Za-z0-9]/.test(text), false);
});

test('estimatedCost: configured price table computes amount; no price table reports amount:null reason', async (t) => {
  const { workDir, dataDir } = setup(t);
  const result = await runTask({
    goal: 'Priced run',
    verify: PASS_VERIFY,
    budget: { maxSteps: 5, maxMs: 15_000 },
    provider: createScriptedProvider([{ type: 'text', text: 'done', usage: { inputTokens: 1000, outputTokens: 500 } }]),
    toolContext: { dir: workDir },
    dataDir,
    priceTable: { currency: 'USD', inputPerMillion: 2, outputPerMillion: 8 },
  });
  const meta = JSON.parse(fs.readFileSync(path.join(result.runDir, 'meta.json'), 'utf8'));
  assert.equal(meta.estimatedCost.currency, 'USD');
  assert.equal(meta.estimatedCost.inputPerMillion, 2);
  assert.equal(meta.estimatedCost.outputPerMillion, 8);
  assert.equal(meta.estimatedCost.amount, (1000 / 1e6) * 2 + (500 / 1e6) * 8);
  assert.equal(meta.estimatedCost.reason, undefined);

  // Unit: model-specific table, provider default, flat env fallback, and N/A.
  const table = {
    currency: 'USD',
    default: { currency: 'USD', inputPerMillion: 1, outputPerMillion: 1 },
    models: { 'my-model': { currency: 'CNY', inputPerMillion: 3, outputPerMillion: 4 } },
    providers: { anthropic: { currency: 'USD', inputPerMillion: 5, outputPerMillion: 6 } },
  };
  assert.equal(
    estimateCost({ provider: 'anthropic', model: 'my-model', inputTokens: 1_000_000, outputTokens: 1_000_000, priceTable: table }).amount,
    7,
  );
  assert.equal(
    estimateCost({ provider: 'anthropic', model: 'other', inputTokens: 1_000_000, outputTokens: 1_000_000, priceTable: table }).amount,
    11,
  );
  const anonymous = estimateCost({
    provider: 'x',
    model: 'y',
    inputTokens: 1_000_000,
    outputTokens: 0,
    priceTable: { currency: 'USD', inputPerMillion: 1, outputPerMillion: 1 },
  });
  assert.equal(anonymous.amount, 1);
  assert.equal(anonymous.currency, 'USD');

  const envTable = loadPriceTable({ env: { BATON_PRICE_TABLE: '{"currency":"USD","inputPerMillion":4,"outputPerMillion":0}' } });
  assert.equal(envTable.default.inputPerMillion, 4);
  const envFlat = loadPriceTable({
    env: { BATON_PRICE_INPUT_PER_MILLION: '2', BATON_PRICE_OUTPUT_PER_MILLION: '3', BATON_PRICE_CURRENCY: 'usd' },
  });
  assert.equal(envFlat.default.currency, 'USD');
  assert.equal(envFlat.default.outputPerMillion, 3);
  assert.equal(loadPriceTable({ env: {} }), null);
  const none = estimateCost({ provider: 'p', model: 'm', inputTokens: 10, outputTokens: 20, env: {} });
  assert.equal(none.amount, null);
  assert.equal(none.reason, NO_PRICE_REASON);
  assert.deepEqual(none.tokens, { inputTokens: 10, outputTokens: 20, totalTokens: 30 });
});


function runCli(args, options = {}) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout: 30_000, ...options });
}

test('CLI action quoting fix: --note, single-quoted payload, escaped quotes and --payload-file write accept_diff/mark_done to actions.jsonl', (t) => {
  const { workDir, dataDir } = setup(t);
  const run = runCli([
    'run',
    '--goal',
    'Create note',
    '--dir',
    workDir,
    '--verify-cmd',
    PASS_VERIFY.command,
    '--data-dir',
    dataDir,
    '--json',
  ]);
  assert.equal(run.status, 0, run.stderr);
  const out = JSON.parse(run.stdout);
  const runId = out.runId;

  // 1) --note shorthand (no JSON quoting at all)
  const a1 = runCli(['action', '--run', runId, '--type', 'accept_diff', '--note', 'looks good', '--data-dir', dataDir, '--json']);
  assert.equal(a1.status, 0, a1.stderr);
  assert.equal(JSON.parse(a1.stdout).payload.note, 'looks good');

  // 2) single-quoted JSON literal (what Windows cmd passes through literally)
  const a2 = runCli([
    'action',
    '--run',
    runId,
    '--type',
    'mark_done',
    '--payload',
    '\'{"note":"single-quoted on cmd"}\'',
    '--data-dir',
    dataDir,
    '--json',
  ]);
  assert.equal(a2.status, 0, a2.stderr);
  assert.equal(JSON.parse(a2.stdout).payload.note, 'single-quoted on cmd');

  // 3) backslash-escaped quotes
  const a3 = runCli([
    'action',
    '--run',
    runId,
    '--type',
    'accept_diff',
    '--payload',
    '{\\"note\\":\\"escaped\\"}',
    '--data-dir',
    dataDir,
    '--json',
  ]);
  assert.equal(a3.status, 0, a3.stderr);
  assert.equal(JSON.parse(a3.stdout).payload.note, 'escaped');

  // 4) --payload-file (no shell quoting issues at all)
  const payloadFile = path.join(workDir, 'payload.json');
  fs.writeFileSync(payloadFile, '{"note":"from file","score":5}', 'utf8');
  const a4 = runCli([
    'action',
    '--run',
    runId,
    '--type',
    'accept_diff',
    '--payload-file',
    payloadFile,
    '--data-dir',
    dataDir,
    '--json',
  ]);
  assert.equal(a4.status, 0, a4.stderr);
  assert.equal(JSON.parse(a4.stdout).payload.note, 'from file');

  // Actions log on disk has all 4 records, in order, events untouched.
  const actions = fs
    .readFileSync(path.join(dataDir, 'runs', runId, 'actions.jsonl'), 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  assert.deepEqual(
    actions.map((a) => [a.seq, a.type]),
    [
      [1, 'accept_diff'],
      [2, 'mark_done'],
      [3, 'accept_diff'],
      [4, 'accept_diff'],
    ],
  );
  assert.equal(actions[0].payload.note, 'looks good');

  // Invalid JSON still gives a usage error, not a stack trace.
  const bad = runCli(['action', '--run', runId, '--type', 'accept_diff', '--payload', '{bad', '--data-dir', dataDir]);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /--payload is not valid JSON/);
});

/* =========================================================================
 * WORKSPACE_ESCAPE narrowing: volatile parent files + outside-window warnings
 * ========================================================================= */

test('an external write in the parent tree between steps is a warning (workspace.outside_changed), not a failed run', async (t) => {
  const { parent, workDir, dataDir } = makeParent(t);
  let wrote = false;
  const provider = {
    name: 'scripted',
    model: 'scripted',
    async complete() {
      // Simulate an unrelated process writing a log in the parent during the LLM wait.
      if (!wrote) {
        wrote = true;
        fs.writeFileSync(path.join(parent, 'outside-log.txt'), 'log line 1\n', 'utf8');
      }
      return { text: 'done', toolCall: null, usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } };
    },
  };
  const result = await runTask({
    goal: 'External parent writer between steps',
    verify: PASS_VERIFY,
    budget: { maxSteps: 5, maxMs: 15_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });
  assert.equal(result.summary.status, 'succeeded');
  assert.equal(result.events.some((e) => e.type === 'run.failed'), false);
  const warnings = result.events.filter((e) => e.type === 'workspace.outside_changed');
  assert.ok(warnings.length >= 1);
  assert.ok(warnings.some((w) => w.payload.added.includes('outside-log.txt') || w.payload.modified.includes('outside-log.txt')));
  assert.equal(result.summary.outsideChanges.length, warnings.length);
  assert.equal(result.summary.outsideChanges[0].added.includes('outside-log.txt'), true);
  assert.match(warnings[0].payload.message, /outside-log\.txt/);
});

test('a continuously written volatile parent file is excluded from escape judgement and recorded (not silent)', async (t) => {
  const { parent, workDir, dataDir } = makeParent(t);
  const volatilePath = path.join(parent, 'writer.log');
  fs.writeFileSync(volatilePath, 'start\n', 'utf8');
  let tick = 0;
  const writer = setInterval(() => {
    try {
      tick += 1;
      fs.writeFileSync(volatilePath, `line ${tick}\n`, 'utf8');
    } catch {
      /* ignore */
    }
  }, 25);
  t.after(() => clearInterval(writer));
  const result = await runTask({
    goal: 'External continuous writer in parent',
    verify: { command: nodeCommand('setTimeout(() => {}, 200)') },
    budget: { maxSteps: 5, maxMs: 15_000 },
    provider: createScriptedProvider([{ type: 'text', text: 'done' }]),
    toolContext: { dir: workDir },
    dataDir,
    parentVolatileSampleMs: 200,
  });
  clearInterval(writer);
  assert.equal(result.summary.status, 'succeeded');
  assert.equal(result.events.some((e) => e.type === 'run.failed'), false);
  assert.equal(result.summary.volatilePaths.includes('writer.log'), true);
  const volatileEv = result.events.find((e) => e.type === 'workspace.volatile');
  assert.ok(volatileEv);
  assert.equal(volatileEv.payload.paths.includes('writer.log'), true);
  assert.ok(volatileEv.payload.sampleMs > 0);
  // Volatile file changes are not reported as escape/warning either.
  assert.equal(result.summary.outsideChanges.length, 0);
});

test('a non-volatile parent write inside a run_command window is still fatal WORKSPACE_ESCAPE with human-readable guidance', async (t) => {
  const { parent, workDir, dataDir } = makeParent(t);
  const command = nodeCommand("require('fs').writeFileSync(String.fromCharCode(46,46,47)+'escape-runtime.txt','x')");
  const result = await runTask({
    goal: 'Runtime escape inside command window',
    verify: PASS_VERIFY,
    budget: { maxSteps: 5, maxMs: 15_000 },
    provider: createScriptedProvider([
      { type: 'tool_call', name: 'run_command', arguments: { command } },
      { type: 'text', text: 'done' },
    ]),
    toolContext: { dir: workDir },
    dataDir,
  });
  assert.equal(result.summary.status, 'failed');
  assert.equal(result.summary.error.code, 'WORKSPACE_ESCAPE');
  assert.match(result.summary.error.message, /Files outside the task directory were modified/);
  assert.match(result.summary.error.message, /escape-runtime\.txt/);
  assert.match(result.summary.error.message, /move the task directory to an isolated location/);
  assert.equal(fs.existsSync(path.join(parent, 'escape-runtime.txt')), true);
});

test('static path check still fails immediately (../ absolute ~) before spawning', async (t) => {
  const { workDir, dataDir } = makeParent(t);
  const result = await runTask({
    goal: 'Static escape',
    verify: PASS_VERIFY,
    budget: { maxSteps: 5, maxMs: 15_000 },
    provider: createScriptedProvider([
      { type: 'tool_call', name: 'run_command', arguments: { command: 'echo x > ../static-escape.txt' } },
      { type: 'text', text: 'done' },
    ]),
    toolContext: { dir: workDir },
    dataDir,
  });
  assert.equal(result.summary.status, 'failed');
  assert.equal(result.summary.error.code, 'WORKSPACE_ESCAPE');
  const toolResult = result.events.find((e) => e.type === 'tool.result');
  assert.equal(toolResult.payload.ok, false);
  assert.equal(toolResult.payload.error.code, 'WORKSPACE_ESCAPE');
  assert.equal(fs.existsSync(path.join(path.dirname(workDir), 'static-escape.txt')), false);
});

/* =========================================================================
 * Windows cmd.exe hints
 * ========================================================================= */

test('run_command description and system prompt mention cmd.exe on win32', () => {
  const winDesc = getRunCommandDescription('win32');
  assert.match(winDesc, /cmd\.exe/);
  assert.match(winDesc, /&&/);
  assert.match(winDesc, /not ;/);
  assert.match(shellPromptNote('win32'), /cmd\.exe/);
  assert.match(shellPromptNote('linux'), /system shell/);
  if (process.platform === 'win32') {
    const tool = createRunCommandTool();
    assert.match(tool.description, /cmd\.exe/);
    assert.match(tool.description, /&&/);
  }
});

test('cmdShellHint triggers for POSIX-style commands / cmd syntax errors on win32 and stays null otherwise', () => {
  const errResult = { ok: false, stderr: "'cat' is not recognized as an internal or external command,\r\noperable program or batch file.", stdout: '' };
  const hint1 = cmdShellHint('cat README.md; ls tests', errResult, 'win32');
  assert.ok(hint1);
  assert.match(hint1, /cmd\.exe/);
  assert.match(hint1, /&&/);
  assert.equal(cmdShellHint('cat README.md', errResult, 'linux'), null);
  assert.equal(cmdShellHint('node -e "process.exit(1)"', { ok: false, stderr: 'boom', stdout: '' }, 'win32'), null);
  assert.equal(cmdShellHint('cat README.md; ls', { ok: true, stderr: '', stdout: '' }, 'win32'), null);
  const hint2 = cmdShellHint('ls', { ok: false, stderr: "'ls' is not recognized as an internal or external command", stdout: '' }, 'win32');
  assert.ok(hint2);
  const hint3 = cmdShellHint('python -m unittest discover -s tests -v', { ok: false, stderr: 'unrecognized arguments: --short', stdout: '' }, 'win32');
  assert.ok(hint3);
});

test('run_command attaches the cmd hint to a failing tool result on Windows', async (t) => {
  if (process.platform !== 'win32') return;
  const dir = makeTempDir(t, 'baton-hint-');
  const tool = createRunCommandTool();
  const res = await tool.execute(
    { command: nodeCommand("console.error('unrecognized arguments: --short'); process.exit(2)") },
    { dir, timeoutMs: 10_000 },
  );
  assert.equal(res.ok, false);
  assert.ok(res.hint);
  assert.match(res.hint, /cmd\.exe/);
});

/* =========================================================================
 * Web: origin/parentRunId plumbing for "retry this task" + UI markers
 * ========================================================================= */

test('web API accepts origin + parentRunId so retry creates a new run with parentRunId/origin (reuses goal/dir/verify)', async (t) => {
  const workDir = makeTempDir(t, 'baton-retry-work-');
  const dataDir = makeTempDir(t, 'baton-retry-data-');
  const server = await startWebServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    providerFactory: () =>
      createScriptedProvider([
        { type: 'tool_call', name: 'write_file', arguments: { path: 'a.txt', content: 'x' } },
        { type: 'text', text: 'done' },
        { type: 'text', text: 'retried' },
      ]),
  });
  try {
    const post = async (body) => {
      const res = await fetch(`${server.url}/api/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() };
    };
    const waitTerminal = async (runId) => {
      for (let i = 0; i < 100; i += 1) {
        const s = await (await fetch(`${server.url}/api/runs/${runId}`)).json();
        if (s.status !== 'incomplete') return s;
        await new Promise((r) => setTimeout(r, 30));
      }
      throw new Error('run did not reach terminal state');
    };
    const first = await post({
      goal: 'Retry me',
      dir: workDir,
      verifyCommand: nodeCommand("require('fs').writeFileSync('a.txt','x')"),
      origin: 'web',
    });
    assert.equal(first.status, 201);
    await waitTerminal(first.body.runId);
    const second = await post({
      goal: 'Retry me',
      dir: workDir,
      verifyCommand: nodeCommand("require('fs').writeFileSync('a.txt','x')"),
      parentRunId: first.body.runId,
      origin: 'retry',
    });
    assert.equal(second.status, 201);
    const summary = await waitTerminal(second.body.runId);
    assert.equal(summary.parentRunId, first.body.runId);
    assert.equal(summary.origin, 'retry');
    assert.notEqual(second.body.runId, first.body.runId);

    const badOrigin = await post({
      goal: 'Fallback origin',
      dir: workDir,
      verifyCommand: PASS_VERIFY.command,
      origin: 'bad origin!',
    });
    assert.equal(badOrigin.status, 201);
    const s3 = await waitTerminal(badOrigin.body.runId);
    assert.equal(s3.origin, 'web');
  } finally {
    await server.close();
  }
});

test('UI assets carry the trial fixes: diff rendering, retry action, baseline line, compact viewport CSS, contrast, affordance sizes', () => {
  const root = path.join(import.meta.dirname, '..', 'src', 'web', 'public');
  const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');

  assert.match(app, /parsePatchSections/);
  assert.match(app, /\/api\/runs\/\$\{runId\}\/patch/);
  assert.match(app, /diff-stats/);
  assert.match(app, /查看 diff/);
  assert.match(app, /重试此任务/);
  assert.match(app, /parentRunId/);
  assert.match(app, /origin: 'retry'/);
  assert.match(app, /baseline\.completed/);
  assert.match(app, /正在准备任务/);
  assert.match(app, /scrollIntoView/);
  assert.match(app, /prefers-reduced-motion/);
  assert.match(app, /任务目录外有文件被修改/);
  // Result content order: title -> verify box -> actions -> summary -> diff -> final text.
  const resultBlock = html.slice(html.indexOf('id="result"'), html.indexOf('id="actions-box"'));
  assert.ok(resultBlock.indexOf('id="result-title"') < resultBlock.indexOf('id="verify-box"'));
  assert.ok(resultBlock.indexOf('id="verify-box"') < resultBlock.indexOf('id="result-actions"'));
  assert.ok(resultBlock.indexOf('id="result-actions"') < resultBlock.indexOf('id="result-summary"'));
  assert.ok(resultBlock.indexOf('id="result-summary"') < resultBlock.indexOf('id="diff-box"'));
  // Compact layout media query + summary target size + focus-visible + contrast color.
  assert.match(css, /@media \(max-height: 560px\), \(max-width: 680px\)/);
  assert.match(css, /\.budget summary\s*\{[^}]*min-height: 36px/s);
  assert.match(css, /summary:focus-visible/);
  assert.match(css, /--muted: #5a6373/);
  assert.match(css, /\.timeline\s*\{[^}]*max-height: 200px/s);
});
