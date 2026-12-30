import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { makeTempDir, writeScript } from './_helpers.js';

const BIN = fileURLToPath(new URL('../bin/baton.js', import.meta.url));

const FAKE_CLAUDE = `
const fs = require('fs');
const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write('9.9.9 (Fake Claude CLI)\\n');
  process.exit(0);
}
const emit = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
if (process.env.FAKE_CLAUDE_MODE === 'fail') {
  process.stderr.write('fake failure\\n');
  process.exit(2);
}
fs.writeFileSync('made.txt', JSON.stringify(args));
emit({ type: 'system', subtype: 'init', session_id: 'cli-sess-1', model: 'fake-model', claude_code_version: '9.9.9' });
emit({ type: 'assistant', session_id: 'cli-sess-1', message: { role: 'assistant', model: 'fake-model', content: [{ type: 'text', text: 'cli working' }] } });
emit({ type: 'assistant', session_id: 'cli-sess-1', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'echo hello' } }] } });
emit({ type: 'user', session_id: 'cli-sess-1', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: false, content: 'hello\\n' }] } });
emit({ type: 'result', subtype: 'success', is_error: false, session_id: 'cli-sess-1', result: 'cli done', usage: { input_tokens: 1, output_tokens: 2 } });
`;

function runCli(args, { env = {}, cwd } = {}) {
  const res = spawnSync(process.execPath, [BIN, ...args], {
    encoding: 'utf8',
    timeout: 30_000,
    cwd,
    env: { ...process.env, ...env },
  });
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '', error: res.error };
}

test('cli: --help prints thin-shell usage; unknown command exits 2', (t) => {
  const help = runCli(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /baton run --goal/);
  assert.match(help.stdout, /baton projects add/);
  assert.match(help.stdout, /baton serve/);
  assert.match(help.stdout, /export_patch/);
  assert.doesNotMatch(help.stdout, /--verify-cmd/);

  const unknown = runCli(['bogus']);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /unknown command/);
});

test('cli: projects add / list (human + json) and duplicate/invalid errors', (t) => {
  const dataDir = makeTempDir(t, 'baton-cli-data-');
  const projDir = makeTempDir(t, 'baton-cli-proj-');

  const add = runCli(['projects', 'add', '--dir', projDir, '--name', 'Proj One', '--data-dir', dataDir, '--json']);
  assert.equal(add.status, 0, add.stderr);
  const project = JSON.parse(add.stdout);
  assert.equal(project.name, 'Proj One');
  assert.equal(project.dir, path.resolve(projDir));
  assert.equal(project.defaultAgent, 'claude-code');

  const listJson = runCli(['projects', 'list', '--data-dir', dataDir, '--json']);
  assert.equal(listJson.status, 0);
  const parsed = JSON.parse(listJson.stdout);
  assert.equal(parsed.projects.length, 1);
  assert.equal(parsed.projects[0].id, project.id);

  const listHuman = runCli(['projects', 'list', '--data-dir', dataDir]);
  assert.equal(listHuman.status, 0);
  assert.ok(listHuman.stdout.includes(project.id));
  assert.ok(listHuman.stdout.includes('agent=claude-code'));

  const dup = runCli(['projects', 'add', '--dir', projDir, '--data-dir', dataDir]);
  assert.equal(dup.status, 2);
  assert.match(dup.stderr, /already exists/);

  const bad = runCli(['projects', 'add', '--dir', path.join(projDir, 'missing'), '--data-dir', dataDir]);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /does not exist/);
});

test('cli: run --json with a fake claude executable resolves through the real adapter, then replay matches', (t) => {
  const dataDir = makeTempDir(t, 'baton-cli-data-');
  const projDir = makeTempDir(t, 'baton-cli-proj-');
  const fakeClaude = writeScript(t, FAKE_CLAUDE, 'fake-claude.js');

  const res = runCli(['run', '--goal', 'make file via cli', '--dir', projDir, '--data-dir', dataDir, '--json'], {
    env: { BATON_CLAUDE_BIN: fakeClaude },
  });
  assert.equal(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout);
  assert.match(out.runId, /^run_/);
  assert.equal(out.summary.status, 'succeeded');
  assert.equal(out.summary.goal, 'make file via cli');
  assert.equal(out.summary.finalText, 'cli done');
  assert.equal(out.summary.exitCode, 0);
  assert.equal(out.summary.legacy, false);
  assert.equal(out.summary.agent.id, 'claude-code');
  assert.equal(out.summary.agent.permission, 'default');
  assert.equal(out.summary.agent.version, '9.9.9');
  assert.equal(out.summary.agent.sessionId, 'cli-sess-1');
  assert.equal(out.summary.agent.model, 'fake-model');
  assert.deepEqual(out.summary.filesChanged.map((f) => f.path), ['made.txt']);
  assert.equal(out.summary.commands[0].command, 'echo hello');
  assert.equal(out.summary.commands[0].exitCode, 0);

  // The real adapter's default profile flags were passed to the fake CLI.
  const passedArgs = JSON.parse(fs.readFileSync(path.join(projDir, 'made.txt'), 'utf8'));
  assert.equal(passedArgs[0], '-p');
  assert.equal(passedArgs[1], 'make file via cli');
  assert.ok(passedArgs.includes('--output-format'));
  assert.ok(passedArgs.includes('stream-json'));
  assert.ok(passedArgs.includes('--permission-prompts'));
  assert.ok(passedArgs.includes('none'));
  assert.ok(passedArgs.includes('acceptEdits'));
  assert.ok(passedArgs.includes('Read,Edit,Write,Bash'));

  // meta.json and artifacts exist.
  const meta = JSON.parse(fs.readFileSync(out.metaPath, 'utf8'));
  assert.equal(meta.runId, out.runId);
  assert.equal(meta.status, 'succeeded');
  assert.equal(meta.agent.sessionId, 'cli-sess-1');
  assert.equal(meta.agent.permission, 'default');
  assert.ok(fs.existsSync(path.join(dataDir, 'runs', out.runId, 'workspace.patch')));

  // replay --json reproduces the live summary exactly.
  const replay = runCli(['replay', '--file', out.logPath, '--json']);
  assert.equal(replay.status, 0, replay.stderr);
  assert.deepEqual(JSON.parse(replay.stdout), out.summary);
});

test('cli: run human/ndjson transports and failure exit codes', (t) => {
  const dataDir = makeTempDir(t, 'baton-cli-data-');
  const projDir = makeTempDir(t, 'baton-cli-proj-');
  const fakeClaude = writeScript(t, FAKE_CLAUDE, 'fake-claude.js');
  const env = { BATON_CLAUDE_BIN: fakeClaude };

  const human = runCli(['run', '--goal', 'human mode', '--dir', projDir, '--data-dir', dataDir], { env });
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /── summary ──/);
  assert.match(human.stdout, /status:\s+succeeded/);
  assert.match(human.stdout, /agent:\s+id=claude-code permission=default/);
  assert.match(human.stdout, /log:\s+/);

  const ndjson = runCli(['run', '--goal', 'ndjson mode', '--dir', projDir, '--data-dir', dataDir, '--transport', 'ndjson'], { env });
  assert.equal(ndjson.status, 0, ndjson.stderr);
  const lines = ndjson.stdout.trim().split(/\r?\n/).map((l) => JSON.parse(l));
  const summaryLine = lines.at(-1);
  assert.equal(summaryLine.stream, 'summary');
  assert.equal(summaryLine.summary.status, 'succeeded');
  const eventLines = lines.slice(0, -1);
  assert.equal(eventLines[0].type, 'run.queued');
  assert.equal(eventLines[0].seq, 1);
  assert.equal(eventLines.at(-1).type, 'run.finished');

  // Failure: fake agent exits 2 -> exit 1, AGENT_ERROR nonzero_exit.
  const failed = runCli(['run', '--goal', 'fail please', '--dir', projDir, '--data-dir', dataDir, '--json'], {
    env: { ...env, FAKE_CLAUDE_MODE: 'fail' },
  });
  assert.equal(failed.status, 1);
  const failedOut = JSON.parse(failed.stdout);
  assert.equal(failedOut.summary.status, 'failed');
  assert.equal(failedOut.summary.error.code, 'AGENT_ERROR');
  assert.equal(failedOut.summary.error.reason, 'nonzero_exit');
  assert.equal(failedOut.summary.error.exitCode, 2);

  // Unavailable agent binary -> SPAWN_FAILED, exit 1.
  const unavailable = runCli(['run', '--goal', 'nope', '--dir', projDir, '--data-dir', dataDir, '--json'], {
    env: { BATON_CLAUDE_BIN: path.join(projDir, 'no-such-claude-binary') },
  });
  assert.equal(unavailable.status, 1);
  const unOut = JSON.parse(unavailable.stdout);
  assert.equal(unOut.summary.status, 'failed');
  assert.equal(unOut.summary.error.code, 'SPAWN_FAILED');

  // Usage errors exit 2.
  const usage = runCli(['run', '--dir', projDir, '--data-dir', dataDir]);
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /--goal/);
  const badPermission = runCli(['run', '--goal', 'x', '--dir', projDir, '--permission', 'workspace-write'], { env });
  assert.equal(badPermission.status, 2);
  assert.match(badPermission.stderr, /unknown permission profile/);
});

test('cli: replay reads legacy v0 logs; action export_patch works on a new run', (t) => {
  const dataDir = makeTempDir(t, 'baton-cli-data-');
  const projDir = makeTempDir(t, 'baton-cli-proj-');
  const fakeClaude = writeScript(t, FAKE_CLAUDE, 'fake-claude.js');

  const legacyFile = path.join(projDir, 'legacy-events.jsonl');
  const legacyEvents = [
    {
      v: 1,
      seq: 1,
      ts: '2026-12-29T00:00:00.000Z',
      runId: 'run_legacy_cli',
      type: 'run.queued',
      payload: {
        task: { goal: 'old goal', inputs: [projDir], context: {}, verify: { command: 'npm test' } },
        budget: { maxSteps: 20 },
        provider: { name: 'anthropic', model: 'claude-old' },
        workspace: { dir: projDir, baselineHead: null },
        origin: 'cli',
      },
    },
    { v: 1, seq: 2, ts: '2026-12-29T00:00:01.000Z', runId: 'run_legacy_cli', type: 'run.started', payload: {} },
    { v: 1, seq: 3, ts: '2026-12-29T00:00:02.000Z', runId: 'run_legacy_cli', type: 'step.started', payload: { step: 1 } },
    { v: 1, seq: 4, ts: '2026-12-29T00:00:03.000Z', runId: 'run_legacy_cli', type: 'step.finished', payload: { step: 1 } },
    { v: 1, seq: 5, ts: '2026-12-29T00:00:04.000Z', runId: 'run_legacy_cli', type: 'run.finished', payload: { finalText: 'old done' } },
  ];
  fs.writeFileSync(legacyFile, legacyEvents.map((e) => JSON.stringify(e)).join('\n') + '\n');

  const replayLegacyJson = runCli(['replay', '--file', legacyFile, '--json']);
  assert.equal(replayLegacyJson.status, 0, replayLegacyJson.stderr);
  const legacySummary = JSON.parse(replayLegacyJson.stdout);
  assert.equal(legacySummary.legacy, true);
  assert.equal(legacySummary.status, 'succeeded');
  assert.equal(legacySummary.goal, 'old goal');
  assert.equal(legacySummary.finalText, 'old done');

  const replayLegacyHuman = runCli(['replay', '--file', legacyFile]);
  assert.equal(replayLegacyHuman.status, 0);
  assert.match(replayLegacyHuman.stdout, /legacy prototype v0/);

  const run = runCli(['run', '--goal', 'action target', '--dir', projDir, '--data-dir', dataDir, '--json'], {
    env: { BATON_CLAUDE_BIN: fakeClaude },
  });
  assert.equal(run.status, 0, run.stderr);
  const out = JSON.parse(run.stdout);

  const action = runCli(['action', '--run', out.runId, '--type', 'export_patch', '--data-dir', dataDir, '--json']);
  assert.equal(action.status, 0, action.stderr);
  const record = JSON.parse(action.stdout);
  assert.equal(record.type, 'export_patch');
  assert.equal(record.payload.patchSha256, out.summary.workspaceChanged.patchSha256);
  assert.ok(record.payload.files.some((f) => f.path === 'made.txt'));

  const actions = runCli(['actions', '--run', out.runId, '--data-dir', dataDir, '--json']);
  assert.equal(actions.status, 0);
  assert.equal(JSON.parse(actions.stdout).actions.length, 1);

  const retired = runCli(['action', '--run', out.runId, '--type', 'verify_rerun', '--data-dir', dataDir]);
  assert.equal(retired.status, 2);
  assert.match(retired.stderr, /unknown action type/);
});
