import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  resolveClaudeEntry,
  spawnClaude,
  killProcessTree,
  listTrackedProcesses,
  getTrackedProcess,
  clearTrackedProcesses,
} from '../src/agents/win-spawn.js';

function tempRoot(t, prefix = 'baton-win-spawn-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  });
  return dir;
}

function makePackage(root, { bin = { claude: 'bin/claude.exe' }, version = '2.1.357', files = ['bin/claude.exe'] } = {}) {
  const pkgRoot = path.join(root, 'node_modules', '@anthropic-ai', 'claude-code');
  fs.mkdirSync(pkgRoot, { recursive: true });
  fs.writeFileSync(path.join(pkgRoot, 'package.json'), JSON.stringify({ name: '@anthropic-ai/claude-code', version, bin }));
  for (const rel of files) {
    const target = path.join(pkgRoot, ...rel.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, '');
  }
  return pkgRoot;
}

test('resolveClaudeEntry (win32): claude.cmd shim resolves through package.json bin to the real claude.exe', { skip: process.platform !== 'win32' }, (t) => {
  const root = tempRoot(t);
  const pkgRoot = makePackage(root, { bin: { claude: 'bin/claude.exe' }, files: ['bin/claude.exe'] });
  fs.writeFileSync(path.join(root, 'claude.cmd'), '@echo off\r\n');
  const entry = resolveClaudeEntry({ env: { PATH: root }, platform: 'win32' });
  assert.ok(entry);
  const exe = path.join(pkgRoot, 'bin', 'claude.exe');
  assert.equal(entry.command, exe);
  assert.deepEqual(entry.prefixArgs, []);
  assert.equal(entry.kind, 'native');
  assert.equal(entry.sourcePath, exe);
  assert.equal(entry.version, '2.1.357');
  assert.equal(entry.via, 'path-shim-package');
  assert.ok(!entry.command.toLowerCase().endsWith('.cmd'));
  assert.ok(path.win32.isAbsolute(entry.command));
});

test('resolveClaudeEntry (win32): package.json bin pointing at a .js uses process.execPath (node-bin), never .cmd', { skip: process.platform !== 'win32' }, (t) => {
  const root = tempRoot(t);
  const pkgRoot = makePackage(root, { bin: { claude: 'cli.js' }, files: ['cli.js'] });
  fs.writeFileSync(path.join(root, 'claude.cmd'), '@echo off\r\n');
  const entry = resolveClaudeEntry({ env: { PATH: root }, platform: 'win32' });
  assert.ok(entry);
  assert.equal(entry.command, process.execPath);
  assert.deepEqual(entry.prefixArgs, [path.join(pkgRoot, 'cli.js')]);
  assert.equal(entry.kind, 'node-bin');
  assert.equal(entry.sourcePath, path.join(pkgRoot, 'cli.js'));
  assert.equal(entry.version, '2.1.357');
  assert.ok(!entry.command.toLowerCase().endsWith('.cmd'));
});

test('resolveClaudeEntry (win32): direct claude.exe on PATH, APPDATA npm root, home native, shim-only -> null', { skip: process.platform !== 'win32' }, (t) => {
  const root = tempRoot(t);
  // 1) claude.exe directly on PATH
  const pathDir = path.join(root, 'bin');
  fs.mkdirSync(pathDir, { recursive: true });
  const directExe = path.join(pathDir, 'claude.exe');
  fs.writeFileSync(directExe, '');
  const direct = resolveClaudeEntry({ env: { PATH: pathDir }, platform: 'win32' });
  assert.equal(direct.command, directExe);
  assert.equal(direct.kind, 'native');
  assert.equal(direct.via, 'path-exe');

  // 2) %APPDATA%\npm\node_modules\@anthropic-ai\claude-code when PATH is empty
  const appdata = path.join(root, 'appdata');
  const npmRoot = path.join(appdata, 'npm');
  const pkgRoot = makePackage(npmRoot, { bin: { claude: 'bin/claude.exe' }, files: ['bin/claude.exe'] });
  const viaAppData = resolveClaudeEntry({ env: { PATH: '', APPDATA: appdata }, platform: 'win32' });
  assert.equal(viaAppData.command, path.join(pkgRoot, 'bin', 'claude.exe'));
  assert.equal(viaAppData.via, 'appdata-npm-package');

  // 3) ~/.local/bin/claude.exe native installer
  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
  const homeExe = path.join(home, '.local', 'bin', 'claude.exe');
  fs.writeFileSync(homeExe, '');
  const viaHome = resolveClaudeEntry({ env: { PATH: '', USERPROFILE: home }, platform: 'win32' });
  assert.equal(viaHome.command, homeExe);
  assert.equal(viaHome.via, 'home-native');

  // 4) shim-only directory (no package): never returns the .cmd
  const shimOnly = path.join(root, 'shim-only');
  fs.mkdirSync(shimOnly, { recursive: true });
  fs.writeFileSync(path.join(shimOnly, 'claude.cmd'), '@echo off\r\n');
  assert.equal(resolveClaudeEntry({ env: { PATH: shimOnly }, platform: 'win32' }), null);
});

test('resolveClaudeEntry: BATON_CLAUDE_BIN overrides (.cmd -> package beside it, .js -> node-bin, missing -> null)', { skip: process.platform !== 'win32' }, (t) => {
  const root = tempRoot(t);
  const pkgRoot = makePackage(root, { bin: { claude: 'bin/claude.exe' }, files: ['bin/claude.exe'] });
  const shim = path.join(root, 'claude.cmd');
  fs.writeFileSync(shim, '@echo off\r\n');

  const fromShim = resolveClaudeEntry({ env: { PATH: '', BATON_CLAUDE_BIN: shim }, platform: 'win32' });
  assert.equal(fromShim.command, path.join(pkgRoot, 'bin', 'claude.exe'));
  assert.equal(fromShim.via, 'env-shim-package');
  assert.ok(!fromShim.command.toLowerCase().endsWith('.cmd'));

  const jsFile = path.join(root, 'cli.js');
  fs.writeFileSync(jsFile, '// fake');
  const fromJs = resolveClaudeEntry({ env: { PATH: '', BATON_CLAUDE_BIN: jsFile }, platform: 'win32' });
  assert.equal(fromJs.command, process.execPath);
  assert.deepEqual(fromJs.prefixArgs, [jsFile]);
  assert.equal(fromJs.kind, 'node-bin');
  assert.equal(fromJs.via, 'env');

  assert.equal(resolveClaudeEntry({ env: { PATH: '', BATON_CLAUDE_BIN: path.join(root, 'nope.exe') }, platform: 'win32' }), null);
});

test('resolveClaudeEntry (posix): plain claude on PATH', { skip: process.platform === 'win32' }, (t) => {
  const root = tempRoot(t);
  const bin = path.join(root, 'claude');
  fs.writeFileSync(bin, '#!/bin/sh\n');
  const entry = resolveClaudeEntry({ env: { PATH: root }, platform: 'linux' });
  assert.equal(entry.command, bin);
  assert.equal(entry.kind, 'native');
  assert.equal(entry.via, 'path');
});

test('spawnClaude: invokes child_process.spawn with shell:false + resolved entry, records PID/parent/exit', (t) => {
  t.after(() => clearTrackedProcesses());
  clearTrackedProcesses();
  const calls = [];
  const listeners = {};
  const fakeChild = {
    pid: 4321,
    once(event, fn) {
      listeners[event] = fn;
    },
  };
  const entry = { command: '/fake/node', prefixArgs: ['/fake/cli.js'], kind: 'node-bin', sourcePath: '/fake/cli.js', via: 'test' };
  const seen = [];
  const child = spawnClaude(
    {
      command: 'C:/ignored/claude.cmd', // SDK-side hint is ignored; our entry is used
      args: ['--output-format', 'stream-json', '--verbose'],
      cwd: '/fake/project',
      env: { BATON_TEST_ENV: 'yes' },
    },
    {
      entry,
      spawn: (command, args, options) => {
        calls.push({ command, args, options });
        return fakeChild;
      },
      onSpawn: (info) => seen.push(info),
    },
  );
  assert.equal(child, fakeChild);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, '/fake/node');
  assert.deepEqual(calls[0].args, ['/fake/cli.js', '--output-format', 'stream-json', '--verbose']);
  assert.equal(calls[0].options.cwd, '/fake/project');
  assert.equal(calls[0].options.env.BATON_TEST_ENV, 'yes');
  assert.equal(calls[0].options.shell, false);
  assert.equal(calls[0].options.windowsHide, true);
  assert.deepEqual(calls[0].options.stdio, ['pipe', 'pipe', 'pipe']);

  assert.equal(seen.length, 1);
  assert.equal(seen[0].pid, 4321);
  assert.equal(seen[0].entry, entry);
  const record = getTrackedProcess(4321);
  assert.equal(record.pid, 4321);
  assert.equal(record.parentPid, process.pid);
  assert.equal(record.command, '/fake/node');
  assert.deepEqual(record.args, ['/fake/cli.js', '--output-format', 'stream-json', '--verbose']);
  assert.equal(record.cwd, '/fake/project');
  assert.equal(listTrackedProcesses().some((p) => p.pid === 4321), true);

  // Exit proof is recorded when the child exits.
  listeners.exit(0, null);
  const after = getTrackedProcess(4321);
  assert.equal(after.exitCode, 0);
  assert.equal(after.signal, null);
  assert.equal(typeof after.exitedAt, 'string');
});

test('spawnClaude: refuses .cmd shims and missing entries (throws CLAUDE_ENTRY_NOT_FOUND, never spawns)', (t) => {
  const root = tempRoot(t);
  const shim = path.join(root, 'claude.cmd');
  fs.writeFileSync(shim, '@echo off\r\n');
  let spawned = false;
  assert.throws(
    () =>
      spawnClaude(
        { command: shim, args: [], cwd: root, env: { PATH: '', BATON_CLAUDE_BIN: shim } },
        {
          spawn: () => {
            spawned = true;
            return { pid: 1 };
          },
        },
      ),
    (err) => err.code === 'CLAUDE_ENTRY_NOT_FOUND',
  );
  assert.equal(spawned, false);
});

test('killProcessTree: Windows uses taskkill /T /F /PID; POSIX signals the process group', () => {
  const winCalls = [];
  const win = killProcessTree(1234, {
    platform: 'win32',
    spawnSync: (cmd, args, opts) => {
      winCalls.push({ cmd, args, opts });
      return { status: 0 };
    },
    kill: () => {
      throw new Error('should not call kill on win32');
    },
  });
  assert.equal(win.ok, true);
  assert.equal(win.method, 'taskkill');
  assert.equal(winCalls.length, 1);
  assert.equal(winCalls[0].cmd, 'taskkill');
  assert.deepEqual(winCalls[0].args, ['/T', '/F', '/PID', '1234']);
  assert.equal(winCalls[0].opts.windowsHide, true);
  assert.equal(winCalls[0].opts.stdio, 'ignore');

  const posixCalls = [];
  const posix = killProcessTree(555, {
    platform: 'linux',
    kill: (pid, sig) => posixCalls.push([pid, sig]),
    forceKillDelayMs: 0,
  });
  assert.equal(posix.ok, true);
  assert.equal(posix.method, 'process-group');
  assert.deepEqual(posixCalls, [[-555, 'SIGTERM']]);

  // Group kill failure falls back to signalling the pid itself.
  const fallbackCalls = [];
  killProcessTree(777, {
    platform: 'linux',
    kill: (pid, sig) => {
      if (pid < 0) throw new Error('ESRCH');
      fallbackCalls.push([pid, sig]);
    },
    forceKillDelayMs: 0,
  });
  assert.deepEqual(fallbackCalls, [[777, 'SIGTERM']]);

  const bad = killProcessTree(0, { platform: 'win32', spawnSync: () => ({ status: 0 }) });
  assert.equal(bad.ok, false);
});
