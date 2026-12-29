import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readEvents } from '../src/events.js';
import { replayEvents } from '../src/replay.js';
import { makeTempDir, nodeCommand } from './_helpers.js';

const CLI = path.join(import.meta.dirname, '..', 'bin', 'baton.js');
const VERIFY_PASS_CMD = nodeCommand('process.exit(0)');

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
  assert.match(res.stdout, /--verify-cmd/);
  assert.match(res.stdout, /baton replay --file/);
  assert.match(res.stdout, /baton action --run/);
  assert.match(res.stdout, /baton serve/);
});

test('baton run (human transport, default scripted script) streams events, verifies, and prints a summary', (t) => {
  const workDir = makeTempDir(t, 'baton-cli-work-');
  const dataDir = makeTempDir(t, 'baton-cli-data-');

  const res = runCli([
    'run',
    '--goal',
    'Say hello from the default script',
    '--dir',
    workDir,
    '--verify-cmd',
    VERIFY_PASS_CMD,
    '--data-dir',
    dataDir,
  ]);

  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  assert.match(res.stdout, /baton run\s+provider=scripted/);
  assert.match(res.stdout, /#01 run\.queued/);
  assert.match(res.stdout, /#02 run\.started/);
  assert.match(res.stdout, /tool\.called/);
  assert.match(res.stdout, /#\d+ tool\.result/);
  assert.match(res.stdout, /baton-ok/);
  assert.match(res.stdout, /verify\.completed/);
  assert.match(res.stdout, /workspace\.changed/);
  assert.match(res.stdout, /run\.finished/);
  assert.match(res.stdout, /status:\s+succeeded \(stopReason: final\)/);
  assert.match(res.stdout, /verify:\s+.*attempts=1, verified=true/);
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
  assert.equal(summary.verified, true);
  assert.equal(summary.verifyAttempts, 1);
  assert.deepEqual(summary.provider, { name: 'scripted', model: 'scripted' });
  assert.equal(summary.queuedAt !== null, true);
  assert.match(events.find((e) => e.type === 'tool.result').payload.stdout, /baton-ok/);
  assert.equal(fs.existsSync(path.join(runsDir, runIds[0], 'workspace.patch')), true);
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
    '--verify-cmd',
    VERIFY_PASS_CMD,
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
  assert.equal(out.summary.verifyCommand, VERIFY_PASS_CMD);
  assert.equal(out.summary.verified, true);
  assert.equal(out.summary.verifyAttempts, 1);
  assert.equal(out.summary.workspace.baselineHead, null);
  assert.deepEqual(out.summary.workspaceChanged.files, []);
  assert.equal(out.summary.origin, 'cli');
  assert.equal(out.summary.parentRunId, null);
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
    '--verify-cmd',
    VERIFY_PASS_CMD,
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
  assert.equal(events[0].v, 1);
  assert.equal(events[0].type, 'run.queued');
  assert.equal(events.at(-1).type, 'run.finished');
  assert.deepEqual(
    events.map((e) => e.seq),
    events.map((_, i) => i + 1),
  );
  assert.match(res.stderr, /log: /);
});

test('baton run without --verify-cmd fails with VERIFICATION_REQUIRED (no silent success)', (t) => {
  const workDir = makeTempDir(t, 'baton-cli-work-');
  const dataDir = makeTempDir(t, 'baton-cli-data-');
  const res = runCli(['run', '--goal', 'No verifier', '--dir', workDir, '--data-dir', dataDir, '--json']);
  assert.equal(res.status, 1, `stderr: ${res.stderr}`);
  const out = JSON.parse(res.stdout);
  assert.equal(out.summary.status, 'failed');
  assert.equal(out.summary.error.code, 'VERIFICATION_REQUIRED');
  assert.equal(out.summary.llmCalls, 0);
  const events = readEvents(out.logPath);
  assert.deepEqual(events.map((e) => e.type), ['run.queued', 'run.failed']);
});

test('baton run exits 1 with budget_exceeded status when --max-steps 0', (t) => {
  const workDir = makeTempDir(t, 'baton-cli-work-');
  const dataDir = makeTempDir(t, 'baton-cli-data-');
  const res = runCli([
    'run',
    '--goal',
    'No steps',
    '--dir',
    workDir,
    '--verify-cmd',
    VERIFY_PASS_CMD,
    '--max-steps',
    '0',
    '--data-dir',
    dataDir,
    '--json',
  ]);
  assert.equal(res.status, 1, `stderr: ${res.stderr}`);
  const out = JSON.parse(res.stdout);
  assert.equal(out.summary.status, 'budget_exceeded');
  assert.equal(out.summary.stopReason, 'maxSteps');
  assert.equal(out.summary.verifyAttempts, 0);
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
    '--verify-cmd',
    VERIFY_PASS_CMD,
    '--data-dir',
    dataDir,
    '--json',
  ]);
  assert.equal(res.status, 1, `stderr: ${res.stderr}`);
  const out = JSON.parse(res.stdout);
  assert.equal(out.summary.status, 'failed');
  assert.match(out.summary.error.message, /scripted provider exhausted/);
  assert.deepEqual(Object.keys(out.summary.error).sort(), ['code', 'message', 'name', 'retryable']);
});

test('baton run writes a file and then baton action appends post-terminal actions (verify_rerun/export_patch/accept_diff/mark_done)', (t) => {
  const workDir = makeTempDir(t, 'baton-cli-work-');
  const dataDir = makeTempDir(t, 'baton-cli-data-');
  const scriptPath = path.join(workDir, 'script.json');
  fs.writeFileSync(
    scriptPath,
    JSON.stringify([
      { type: 'tool_call', name: 'write_file', arguments: { path: 'hello.txt', content: 'hi there' } },
      { type: 'text', text: 'Wrote hello.txt.' },
    ]),
    'utf8',
  );
  const runRes = runCli([
    'run',
    '--goal',
    'Write a file',
    '--dir',
    workDir,
    '--script',
    scriptPath,
    '--verify-cmd',
    nodeCommand("if(!require('fs').existsSync('hello.txt'))process.exit(1)"),
    '--data-dir',
    dataDir,
    '--json',
  ]);
  assert.equal(runRes.status, 0, `stderr: ${runRes.stderr}`);
  const out = JSON.parse(runRes.stdout);
  assert.equal(out.summary.status, 'succeeded');
  assert.deepEqual(
    out.summary.workspaceChanged.files.map((f) => ({ path: f.path, change: f.change })),
    [{ path: 'hello.txt', change: 'added' }],
  );
  const logBytesBefore = fs.readFileSync(out.logPath, 'utf8');

  const rerun = runCli(['action', '--run', out.runId, '--type', 'verify_rerun', '--data-dir', dataDir, '--json']);
  assert.equal(rerun.status, 0, `stderr: ${rerun.stderr}`);
  const rerunRecord = JSON.parse(rerun.stdout);
  assert.equal(rerunRecord.v, 1);
  assert.equal(rerunRecord.seq, 1);
  assert.equal(rerunRecord.type, 'verify_rerun');
  assert.equal(rerunRecord.payload.ok, true);
  assert.equal(rerunRecord.payload.exitCode, 0);

  const exported = runCli(['action', '--run', out.runId, '--type', 'export_patch', '--data-dir', dataDir, '--json']);
  assert.equal(exported.status, 0, `stderr: ${exported.stderr}`);
  const exportRecord = JSON.parse(exported.stdout);
  assert.equal(exportRecord.payload.patchFile, 'workspace.patch');
  assert.equal(exportRecord.payload.patchSha256, out.summary.workspaceChanged.patchSha256);
  assert.deepEqual(exportRecord.payload.files, [{ path: 'hello.txt', change: 'added' }]);

  const accepted = runCli([
    'action', '--run', out.runId, '--type', 'accept_diff', '--payload', '{"note":"looks good"}', '--data-dir', dataDir, '--json',
  ]);
  assert.equal(accepted.status, 0, `stderr: ${accepted.stderr}`);
  assert.equal(JSON.parse(accepted.stdout).payload.note, 'looks good');

  const done = runCli(['action', '--run', out.runId, '--type', 'mark_done', '--actor', 'tester', '--data-dir', dataDir, '--json']);
  assert.equal(done.status, 0, `stderr: ${done.stderr}`);
  assert.equal(JSON.parse(done.stdout).actor, 'tester');

  const list = runCli(['actions', '--run', out.runId, '--data-dir', dataDir, '--json']);
  assert.equal(list.status, 0, `stderr: ${list.stderr}`);
  const actions = JSON.parse(list.stdout).actions;
  assert.deepEqual(
    actions.map((a) => [a.seq, a.type]),
    [
      [1, 'verify_rerun'],
      [2, 'export_patch'],
      [3, 'accept_diff'],
      [4, 'mark_done'],
    ],
  );

  // The run event log is untouched by post-terminal actions (read-only).
  assert.equal(fs.readFileSync(out.logPath, 'utf8'), logBytesBefore);

  // Unknown run / unknown action type -> usage error exit 2.
  const badType = runCli(['action', '--run', out.runId, '--type', 'bogus', '--data-dir', dataDir]);
  assert.equal(badType.status, 2);
  const unknownRun = runCli(['action', '--run', 'run_missing', '--type', 'mark_done', '--data-dir', dataDir]);
  assert.equal(unknownRun.status, 2);
  assert.match(unknownRun.stderr, /run not found/);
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

  const emptyVerify = runCli(['run', '--goal', 'x', '--dir', workDir, '--verify-cmd=']);
  assert.equal(emptyVerify.status, 2);
  assert.match(emptyVerify.stderr, /--verify-cmd/);
});
