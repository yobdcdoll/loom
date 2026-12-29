import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRunCommandTool } from '../src/tools/run-command.js';
import { makeTempDir, nodeCommand } from './_helpers.js';

function setup(t) {
  const dir = makeTempDir(t, 'baton-tool-');
  return { dir, tool: createRunCommandTool() };
}

test('captures exit code, stdout and stderr', async (t) => {
  const { dir, tool } = setup(t);
  const result = await tool.execute(
    {
      command: nodeCommand("process.stdout.write('hello-out'); process.stderr.write('hello-err'); process.exit(4)"),
    },
    { dir, timeoutMs: 10_000 },
  );
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, 4);
  assert.equal(result.stdout, 'hello-out');
  assert.equal(result.stderr, 'hello-err');
  assert.equal(result.timedOut, false);
  assert.equal(result.aborted, false);
  assert.equal(result.truncated.stdout, false);
  assert.equal(result.truncated.stderr, false);
  assert.ok(result.durationMs >= 0);
});

test('runs in the task directory and honors a cwd inside it', async (t) => {
  const { dir, tool } = setup(t);
  const sub = path.join(dir, 'sub');
  fs.mkdirSync(sub);
  fs.writeFileSync(path.join(sub, 'm.txt'), 'from-sub', 'utf8');

  const ok = await tool.execute(
    { command: nodeCommand("console.log(require('fs').existsSync('sub/m.txt'))") },
    { dir, timeoutMs: 10_000 },
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.stdout.trim(), 'true');

  const withCwd = await tool.execute(
    { command: nodeCommand("console.log(require('fs').readFileSync('m.txt','utf8'))"), cwd: 'sub' },
    { dir, timeoutMs: 10_000 },
  );
  assert.equal(withCwd.ok, true);
  assert.equal(withCwd.stdout.trim(), 'from-sub');
});

test('rejects cwd escaping the task directory', async (t) => {
  const { dir, tool } = setup(t);
  const result = await tool.execute(
    { command: nodeCommand("console.log('should not run')"), cwd: '..' },
    { dir, timeoutMs: 10_000 },
  );
  assert.equal(result.ok, false);
  assert.match(result.error.message, /inside the task directory/);
  assert.equal(result.stdout, '');
});

test('rejects missing command, missing dir and empty cwd', async (t) => {
  const { dir, tool } = setup(t);
  const noCommand = await tool.execute({}, { dir });
  assert.equal(noCommand.ok, false);
  assert.match(noCommand.error.message, /non-empty string "command"/);

  const noDir = await tool.execute({ command: 'echo hi' }, {});
  assert.equal(noDir.ok, false);
  assert.match(noDir.error.message, /task directory/);

  const emptyCwd = await tool.execute({ command: 'echo hi', cwd: '' }, { dir });
  assert.equal(emptyCwd.ok, false);
});

test('kills the command on timeout and reports timedOut', async (t) => {
  const { dir, tool } = setup(t);
  const started = Date.now();
  const result = await tool.execute(
    { command: nodeCommand('setTimeout(() => {}, 10000)') },
    { dir, timeoutMs: 100 },
  );
  const elapsed = Date.now() - started;
  assert.equal(result.ok, false);
  assert.equal(result.timedOut, true);
  assert.equal(result.aborted, false);
  // exitCode may be null or a shell kill code (e.g. 1) depending on platform.
  assert.notEqual(result.exitCode, 0);
  assert.match(result.error.message, /timed out/);
  assert.ok(elapsed < 4_000, `expected timeout kill quickly, took ${elapsed}ms`);
});

test('kills the command on abort signal and reports aborted', async (t) => {
  const { dir, tool } = setup(t);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort('stop'), 50);
  const started = Date.now();
  const result = await tool.execute(
    { command: nodeCommand('setTimeout(() => {}, 10000)') },
    { dir, timeoutMs: 10_000, signal: controller.signal },
  );
  clearTimeout(timer);
  const elapsed = Date.now() - started;
  assert.equal(result.ok, false);
  assert.equal(result.aborted, true);
  assert.equal(result.timedOut, false);
  assert.ok(elapsed < 4_000, `expected abort kill quickly, took ${elapsed}ms`);
});

test('already-aborted signal resolves immediately without spawning', async (t) => {
  const { dir, tool } = setup(t);
  const controller = new AbortController();
  controller.abort('already');
  const result = await tool.execute(
    { command: nodeCommand("require('fs').writeFileSync('nope.txt','x')") },
    { dir, timeoutMs: 10_000, signal: controller.signal },
  );
  assert.equal(result.ok, false);
  assert.equal(result.aborted, true);
  assert.equal(fs.existsSync(path.join(dir, 'nope.txt')), false);
});

test('truncates large output and flags truncation', async (t) => {
  const { dir, tool } = setup(t);
  const result = await tool.execute(
    { command: nodeCommand("process.stdout.write('a'.repeat(5000)); process.stderr.write('b'.repeat(5000))") },
    { dir, timeoutMs: 10_000, maxOutputBytes: 100 },
  );
  assert.equal(result.stdout.length, 100);
  assert.equal(result.stderr.length, 100);
  assert.equal(result.truncated.stdout, true);
  assert.equal(result.truncated.stderr, true);
  assert.equal(result.ok, true);
});
