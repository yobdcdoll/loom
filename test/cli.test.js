import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readEvents } from '../src/events.js';
import { replayEvents } from '../src/replay.js';
import { makeTempDir, nodeCommand } from './_helpers.js';

const CLI = path.join(import.meta.dirname, '..', 'bin', 'baton.js');

function runCli(args, options = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    timeout: 30_000,
    ...options,
  });
}

test('baton --help prints usage and exits 0', () => {
  const res = runCli(['--help']);
  assert.equal(res.status, 0);
  assert.match(res.stdout, /baton run --goal/);
  assert.match(res.stdout, /baton replay --file/);
});

test('baton run (human transport, default scripted script) streams events and prints a summary', (t) => {
  const workDir = makeTempDir(t, 'baton-cli-work-');
  const dataDir = makeTempDir(t, 'baton-cli-data-');

  const res = runCli(['run', '--goal', 'Say hello from the default script', '--dir', workDir, '--data-dir', dataDir]);

  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  assert.match(res.stdout, /baton run\s+provider=scripted/);
  assert.match(res.stdout, /#01 run\.queued/);
  assert.match(res.stdout, /#02 run\.started/);
  assert.match(res.stdout, /tool\.called/);
  assert.match(res.stdout, /"type":"tool\.result"|#\d+ tool\.result/);
  assert.match(res.stdout, /baton-ok/);
  assert.match(res.stdout, /run\.finished/);
  assert.match(res.stdout, /status:\s+succeeded \(stopReason: final\)/);
  assert.match(res.stdout, /log:\s+.*events\.jsonl/);

  const runsDir = path.join(dataDir, 'runs');
  const runIds = fs.readdirSync(runsDir);
  assert.equal(runIds.length, 1);
  const logPath = path.join(runsDir, runIds[0], 'events.jsonl');
  const events = readEvents(logPath);
  assert.deepEqual(
    events.map((e) => e.seq),
    events.map((_, i) => i + 1),
  );
  const summary = replayEvents(events);
  assert.equal(summary.status, 'succeeded');
  assert.equal(summary.goal, 'Say hello from the default script');
  assert.equal(summary.toolCalls, 1);
  assert.match(events.find((e) => e.type === 'tool.result').payload.stdout, /baton-ok/);
});

test('baton run --script --json produces a JSON result; baton replay --json matches it', (t) => {
  const workDir = makeTempDir(t, 'baton-cli-work-');
  const dataDir = makeTempDir(t, 'baton-cli-data-');
  const scriptPath = path.join(workDir, 'script.json');
  fs.writeFileSync(
    scriptPath,
    JSON.stringify([
      { type: 'tool_call', name: 'run_command', arguments: { command: nodeCommand('console.log(6*7)') } },
      { type: 'text', text: 'The answer is 42.' },
    ]),
    'utf8',
  );

  const res = runCli([
    'run',
    '--goal',
    'Compute 6*7 with a command',
    '--dir',
    workDir,
    '--script',
    scriptPath,
    '--data-dir',
    dataDir,
    '--max-steps',
    '5',
    '--max-ms',
    '20000',
    '--json',
  ]);

  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  const out = JSON.parse(res.stdout);
  assert.equal(out.summary.status, 'succeeded');
  assert.equal(out.summary.finalText, 'The answer is 42.');
  assert.equal(out.summary.goal, 'Compute 6*7 with a command');
  assert.deepEqual(out.summary.inputs, [workDir]);
  assert.deepEqual(out.summary.budget, { maxSteps: 5, maxMs: 20_000, maxTokens: null });
  assert.equal(out.summary.toolCalls, 1);
  assert.ok(fs.existsSync(out.logPath));
  const toolResult = readEvents(out.logPath).find((e) => e.type === 'tool.result');
  assert.match(toolResult.payload.stdout, /42/);

  const replayRes = runCli(['replay', '--file', out.logPath, '--json']);
  assert.equal(replayRes.status, 0, `stderr: ${replayRes.stderr}`);
  assert.deepEqual(JSON.parse(replayRes.stdout), out.summary);

  const replayHuman = runCli(['replay', '--file', out.logPath]);
  assert.equal(replayHuman.status, 0);
  assert.match(replayHuman.stdout, /status:\s+succeeded/);
  assert.match(replayHuman.stdout, /events:\s+\d+ \(replayed from/);
});

test('baton run --transport ndjson emits one JSON event per line plus a final stream summary line', (t) => {
  const workDir = makeTempDir(t, 'baton-cli-work-');
  const dataDir = makeTempDir(t, 'baton-cli-data-');

  const res = runCli([
    'run',
    '--goal',
    'NDJSON stream',
    '--dir',
    workDir,
    '--data-dir',
    dataDir,
    '--transport',
    'ndjson',
  ]);

  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  const lines = res.stdout.split(/\r?\n/).filter((l) => l.trim() !== '');
  const parsed = lines.map((l) => JSON.parse(l));
  const summaryLine = parsed.at(-1);
  assert.equal(summaryLine.stream, 'summary');
  assert.equal(summaryLine.summary.status, 'succeeded');
  const events = parsed.slice(0, -1);
  assert.equal(events[0].type, 'run.queued');
  assert.equal(events.at(-1).type, 'run.finished');
  assert.deepEqual(
    events.map((e) => e.seq),
    events.map((_, i) => i + 1),
  );
  assert.match(res.stderr, /log: /);
});

test('baton run exits 1 with budget_exceeded status when --max-steps 0', (t) => {
  const workDir = makeTempDir(t, 'baton-cli-work-');
  const dataDir = makeTempDir(t, 'baton-cli-data-');
  const res = runCli(['run', '--goal', 'No steps', '--dir', workDir, '--max-steps', '0', '--data-dir', dataDir, '--json']);
  assert.equal(res.status, 1, `stderr: ${res.stderr}`);
  const out = JSON.parse(res.stdout);
  assert.equal(out.summary.status, 'budget_exceeded');
  assert.equal(out.summary.stopReason, 'maxSteps');
});

test('baton run exits 1 with failed status when the scripted provider is exhausted', (t) => {
  const workDir = makeTempDir(t, 'baton-cli-work-');
  const dataDir = makeTempDir(t, 'baton-cli-data-');
  const scriptPath = path.join(workDir, 'empty-script.json');
  fs.writeFileSync(scriptPath, '[]', 'utf8');
  const res = runCli([
    'run',
    '--goal',
    'Exhaust the provider',
    '--dir',
    workDir,
    '--script',
    scriptPath,
    '--data-dir',
    dataDir,
    '--json',
  ]);
  assert.equal(res.status, 1, `stderr: ${res.stderr}`);
  const out = JSON.parse(res.stdout);
  assert.equal(out.summary.status, 'failed');
  assert.match(out.summary.error.message, /scripted provider exhausted/);
});

test('usage errors exit 2 with a readable message', (t) => {
  const workDir = makeTempDir(t, 'baton-cli-work-');
  const missingGoal = runCli(['run', '--dir', workDir]);
  assert.equal(missingGoal.status, 2);
  assert.match(missingGoal.stderr, /--goal/);

  const missingDir = runCli(['run', '--goal', 'x', '--dir', path.join(workDir, 'does-not-exist')]);
  assert.equal(missingDir.status, 2);
  assert.match(missingDir.stderr, /does not exist/);

  const badProvider = runCli(['run', '--goal', 'x', '--dir', workDir, '--provider', 'bogus']);
  assert.equal(badProvider.status, 2);
  assert.match(badProvider.stderr, /unknown provider/);

  const both = runCli(['run', '--goal', 'x', '--dir', workDir, '--json', '--transport', 'ndjson']);
  assert.equal(both.status, 2);
  assert.match(both.stderr, /cannot be combined/);
});
