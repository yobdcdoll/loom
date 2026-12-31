import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';

import { createWebServer } from '../src/web/server.js';
import {
  createDirectoryPicker,
  killProcessTree,
  getWindowsPickerScript,
  buildPickerArgs,
  encodePowerShellCommand,
  sanitizeInitialDir,
  parsePickerOutput,
  PickDirectoryError,
  PICKER_BUSY_MESSAGE,
  PICKER_FAILED_MESSAGE,
  PICKER_TIMEOUT_MESSAGE,
  PICKER_UNSUPPORTED_MESSAGE,
} from '../src/web/pick-directory.js';
import { makeTempDir, writeScript, isProcessAlive, waitFor } from './_helpers.js';

const ENV_KEYS = ['LOOM_PICK_DIR_SCRIPT', 'LOOM_PICK_DIR_CMD', 'LOOM_PICK_DIR_TIMEOUT_MS'];

function withPickerEnv(t, values) {
  const saved = {};
  for (const key of ENV_KEYS) saved[key] = process.env[key];
  for (const key of ENV_KEYS) delete process.env[key];
  for (const [key, value] of Object.entries(values ?? {})) {
    if (value !== undefined && value !== null) process.env[key] = String(value);
  }
  t.after(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });
}

async function startServer(t) {
  const dataDir = makeTempDir(t, 'loom-pick-data-');
  const app = createWebServer({ dataDir });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await app.shutdown();
  };
  t.after(close);
  return { base, close, app, dataDir };
}

async function pick(base, { method = 'POST', body, rawBody, headers } = {}) {
  const res = await fetch(`${base}/api/fs/pick-directory`, {
    method,
    headers: headers ?? (rawBody !== undefined || body !== undefined ? { 'content-type': 'application/json' } : undefined),
    body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, body: json, text };
}

/** Fake picker (Node script) that records the env hint and emits a fixed line. */
function fakePicker(t, { output, exitCode = 0, sleepMs = 0, recordFile = null, name = 'fake-picker.js', extra = '' } = {}) {
  const source = `
const fs = require('fs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  ${recordFile ? `fs.writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify({ initialDir: process.env.LOOM_PICK_INITIAL_DIR ?? null, cwd: process.cwd() }));` : ''}
  ${extra}
  ${sleepMs ? `await sleep(${sleepMs});` : ''}
  ${output !== undefined ? `process.stdout.write(${JSON.stringify(JSON.stringify(output) + '\n')});` : ''}
  process.exitCode = ${exitCode};
})();
`;
  return writeScript(t, source, name);
}

test('pick-directory unit: fixed PowerShell script, encoded command, initialDir validation', () => {
  const script = getWindowsPickerScript();
  // Modern Vista folder dialog via COM IFileOpenDialog with a FolderBrowserDialog fallback.
  assert.ok(script.includes('IFileOpenDialog'), 'uses IFileOpenDialog');
  assert.ok(script.includes('FOS_PICKFOLDERS'), 'sets FOS_PICKFOLDERS');
  assert.ok(script.includes('FOS_FORCEFILESYSTEM'), 'sets FOS_FORCEFILESYSTEM');
  assert.ok(script.includes('FOS_PATHMUSTEXIST'), 'sets FOS_PATHMUSTEXIST');
  assert.ok(script.includes('SetFolder('), 'uses SetFolder for initialDir');
  assert.ok(script.includes('GetDisplayName(') && script.includes('SIGDN_FILESYSPATH'), 'reads SIGDN_FILESYSPATH');
  assert.ok(script.includes('System.Windows.Forms.FolderBrowserDialog'), 'falls back to FolderBrowserDialog');
  assert.ok(script.includes('LOOM_PICK_INITIAL_DIR'), 'reads initialDir from env, not from code interpolation');
  assert.ok(script.includes('ConvertTo-Json'), 'prints JSON');

  const args = buildPickerArgs();
  assert.deepEqual(args.slice(0, 5), ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass']);
  assert.equal(args[5], '-EncodedCommand');
  assert.equal(Buffer.from(args[6], 'base64').toString('utf16le'), script);
  assert.deepEqual(args, buildPickerArgs(script));
  assert.equal(encodePowerShellCommand('abc'), Buffer.from('abc', 'utf16le').toString('base64'));

  // A payload-like initialDir never appears in the script or args.
  const payload = `C:\\x\'; calc.exe; "`;
  assert.ok(!script.includes(payload));
  assert.equal(sanitizeInitialDir(payload), null);
  assert.equal(sanitizeInitialDir(null), null);
  assert.equal(sanitizeInitialDir(123), null);
  assert.equal(sanitizeInitialDir('C:\\bad\0dir'), null);
});

test('pick-directory unit: sanitizeInitialDir accepts only existing directories', (t) => {
  const dir = makeTempDir(t, 'loom-pick-init-');
  const file = path.join(dir, 'file.txt');
  fs.writeFileSync(file, 'x');
  assert.equal(sanitizeInitialDir(dir), path.resolve(dir));
  assert.equal(sanitizeInitialDir(file), null);
  assert.equal(sanitizeInitialDir(path.join(dir, 'missing')), null);
});

test('pick-directory unit: parsePickerOutput reads the JSON line and ignores noise', () => {
  assert.deepEqual(parsePickerOutput('{"cancelled":false,"path":"C:\\\\a\\\\b"}\n'), {
    cancelled: false,
    path: 'C:\\a\\b',
  });
  assert.deepEqual(parsePickerOutput('diagnostic\n{"cancelled":true,"path":null}\n'), {
    cancelled: true,
    path: null,
  });
  assert.equal(parsePickerOutput('not json'), null);
  assert.equal(parsePickerOutput(''), null);
  assert.equal(parsePickerOutput('[1,2]'), null);
});

test('pick-directory unit: non-Windows without injection -> 501 PICKER_UNSUPPORTED', async () => {
  const picker = createDirectoryPicker({ platform: 'linux', env: {} });
  await assert.rejects(
    () => picker.pick({ initialDir: 'C:\\x' }),
    (err) => {
      assert.ok(err instanceof PickDirectoryError);
      assert.equal(err.status, 501);
      assert.equal(err.code, 'PICKER_UNSUPPORTED');
      assert.equal(err.message, PICKER_UNSUPPORTED_MESSAGE);
      return true;
    },
  );
});

test('pick-directory API: success returns {path}, passes valid initialDir through env, no shell', async (t) => {
  const target = makeTempDir(t, 'loom-pick-target-');
  const record = path.join(makeTempDir(t, 'loom-pick-record-'), 'record.json');
  const script = fakePicker(t, {
    output: { cancelled: false, path: target },
    recordFile: record,
  });
  withPickerEnv(t, { LOOM_PICK_DIR_SCRIPT: script });
  const { base } = await startServer(t);

  const res = await pick(base, { body: { initialDir: target } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { path: target });

  const seen = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.equal(seen.initialDir, path.resolve(target));

  // No body / invalid initialDir: request still succeeds and the hint is dropped.
  fs.rmSync(record, { force: true });
  const noBody = await pick(base, {});
  assert.equal(noBody.status, 200);
  assert.deepEqual(noBody.body, { path: target });
  const noHint = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.equal(noHint.initialDir, null);

  fs.rmSync(record, { force: true });
  const badHint = await pick(base, { body: { initialDir: path.join(target, 'missing-dir') } });
  assert.equal(badHint.status, 200);
  assert.equal(JSON.parse(fs.readFileSync(record, 'utf8')).initialDir, null);

  const fileHint = path.join(target, 'plain.txt');
  fs.writeFileSync(fileHint, 'x');
  fs.rmSync(record, { force: true });
  const fileRes = await pick(base, { body: { initialDir: fileHint } });
  assert.equal(fileRes.status, 200);
  assert.equal(JSON.parse(fs.readFileSync(record, 'utf8')).initialDir, null);
});

test('pick-directory API: cancel returns 200 {path:null} without error', async (t) => {
  withPickerEnv(t, { LOOM_PICK_DIR_SCRIPT: fakePicker(t, { output: { cancelled: true, path: null } }) });
  const { base } = await startServer(t);
  const res = await pick(base);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { path: null });
});

test('pick-directory unit: POSIX spawns detached and timeout kills the whole process group', async (t) => {
  const child = new EventEmitter();
  child.pid = 42424;
  child.exitCode = null;
  child.signalCode = null;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kills = [];
  child.kill = (signal) => {
    child.kills.push(signal);
    return true;
  };

  const savedKill = process.kill;
  const groupKills = [];
  process.kill = (pid, signal) => {
    groupKills.push([pid, signal]);
    setImmediate(() => child.emit('close', null, signal));
    return true;
  };
  t.after(() => {
    process.kill = savedKill;
  });

  let spawnCall = null;
  const picker = createDirectoryPicker({
    platform: 'linux',
    env: { LOOM_PICK_DIR_SCRIPT: '/tmp/fake-picker.js' },
    timeoutMs: 40,
    spawnImpl: (command, args, options) => {
      spawnCall = { command, args, options };
      return child;
    },
  });

  const pending = picker.pick({});
  await assert.rejects(pending, (err) => {
    assert.equal(err.status, 504);
    assert.equal(err.code, 'PICKER_TIMEOUT');
    return true;
  });

  assert.equal(spawnCall.options.shell, false);
  assert.equal(spawnCall.options.detached, true, 'POSIX picker leads its own process group');
  assert.deepEqual(groupKills, [[-42424, 'SIGKILL']], 'negative pid signals the whole process group');
  assert.deepEqual(child.kills, ['SIGKILL'], 'direct child also receives SIGKILL');
});

test('pick-directory unit: killProcessTree POSIX group kill + fallback, Windows taskkill unchanged', async () => {
  const alive = (pid) => {
    const child = new EventEmitter();
    child.pid = pid;
    child.exitCode = null;
    child.signalCode = null;
    child.kills = [];
    child.kill = (signal) => {
      child.kills.push(signal);
      return true;
    };
    return child;
  };

  const savedKill = process.kill;
  try {
    // POSIX: kill(-pid) first, then direct child as fallback.
    const groupCalls = [];
    process.kill = (pid, signal) => {
      groupCalls.push([pid, signal]);
      return true;
    };
    const c1 = alive(5555);
    await killProcessTree(c1, { platform: 'linux', useProcessGroup: true });
    assert.deepEqual(groupCalls, [[-5555, 'SIGKILL']]);
    assert.deepEqual(c1.kills, ['SIGKILL']);

    // Group already gone (ESRCH): still falls back to child.kill.
    process.kill = (pid, signal) => {
      if (pid < 0) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
      groupCalls.push([pid, signal]);
    };
    const c2 = alive(6666);
    await killProcessTree(c2, { platform: 'darwin', useProcessGroup: true });
    assert.deepEqual(c2.kills, ['SIGKILL']);

    // Without a process group (e.g. non-detached child) only the child is killed.
    process.kill = () => {
      throw new Error('group kill must not run when useProcessGroup is false');
    };
    const c3 = alive(7777);
    await killProcessTree(c3, { platform: 'linux', useProcessGroup: false });
    assert.deepEqual(c3.kills, ['SIGKILL']);

    // Already exited: no signals at all.
    process.kill = () => {
      throw new Error('should not signal an exited child');
    };
    const exited = alive(8888);
    exited.exitCode = 0;
    await killProcessTree(exited, { platform: 'linux' });
    assert.deepEqual(exited.kills, []);
  } finally {
    process.kill = savedKill;
  }

  // Windows path stays taskkill /PID <pid> /T /F.
  const winCalls = [];
  const winChild = alive(9999);
  const killer = new EventEmitter();
  await new Promise((resolve) => {
    killProcessTree(winChild, {
      platform: 'win32',
      spawnImpl: (command, args, options) => {
        winCalls.push({ command, args, options });
        setImmediate(() => killer.emit('close', 0));
        return killer;
      },
    }).then(resolve);
  });
  assert.equal(winCalls.length, 1);
  assert.equal(winCalls[0].command, 'taskkill.exe');
  assert.deepEqual(winCalls[0].args, ['/PID', '9999', '/T', '/F']);
  assert.equal(winCalls[0].options.shell, false);
  assert.deepEqual(winChild.kills, []);
});

test('pick-directory API: non-zero exit / malformed output / missing command -> 500 PICKER_FAILED', async (t) => {
  withPickerEnv(t, {
    LOOM_PICK_DIR_SCRIPT: fakePicker(t, { exitCode: 3, name: 'fail-exit.js', extra: `process.stderr.write('boom\\n');` }),
  });
  const { base } = await startServer(t);
  const failed = await pick(base, {});
  assert.equal(failed.status, 500);
  assert.equal(failed.body.code, 'PICKER_FAILED');
  assert.equal(failed.body.message, PICKER_FAILED_MESSAGE);
  assert.ok(failed.body.error);

  withPickerEnv(t, {
    LOOM_PICK_DIR_SCRIPT: fakePicker(t, { output: undefined, name: 'garbage.js', extra: `process.stdout.write('not-json\\n');` }),
  });
  const garbage = await pick(base, {});
  assert.equal(garbage.status, 500);
  assert.equal(garbage.body.code, 'PICKER_FAILED');

  withPickerEnv(t, {
    LOOM_PICK_DIR_SCRIPT: fakePicker(t, { output: { cancelled: false, path: null }, name: 'weird.js' }),
  });
  const weird = await pick(base, {});
  assert.equal(weird.status, 500);
  assert.equal(weird.body.code, 'PICKER_FAILED');

  withPickerEnv(t, { LOOM_PICK_DIR_CMD: path.join(makeTempDir(t, 'loom-pick-cmd-'), 'no-such-picker.exe') });
  const missing = await pick(base, {});
  assert.equal(missing.status, 500);
  assert.equal(missing.body.code, 'PICKER_FAILED');

  // Lock was released after every failure: a good picker works afterwards.
  withPickerEnv(t, { LOOM_PICK_DIR_SCRIPT: fakePicker(t, { output: { cancelled: false, path: 'C:\\ok' }, name: 'ok.js' }) });
  const ok = await pick(base, {});
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body, { path: 'C:\\ok' });
});

test('pick-directory API: concurrent request -> 409 PICKER_BUSY and only one picker spawns', async (t) => {
  const record = path.join(makeTempDir(t, 'loom-pick-busy-'), 'runs.log');
  const script = fakePicker(t, {
    output: { cancelled: false, path: 'C:\\chosen' },
    sleepMs: 400,
    name: 'slow-picker.js',
    extra: `fs.appendFileSync(${JSON.stringify(record)}, 'run\\n');`,
  });
  withPickerEnv(t, { LOOM_PICK_DIR_SCRIPT: script });
  const { base } = await startServer(t);

  const [first, second] = await Promise.all([pick(base, {}), pick(base, {})]);
  const statuses = [first.status, second.status].sort();
  assert.deepEqual(statuses, [200, 409]);
  const busy = first.status === 409 ? first : second;
  assert.equal(busy.body.code, 'PICKER_BUSY');
  assert.equal(busy.body.message, PICKER_BUSY_MESSAGE);
  assert.equal(fs.readFileSync(record, 'utf8').trim().split('\n').length, 1);

  // After the first finishes the lock is free again.
  const third = await pick(base, {});
  assert.equal(third.status, 200);
  assert.equal(fs.readFileSync(record, 'utf8').trim().split('\n').length, 2);
});

test('pick-directory API: timeout -> 504 PICKER_TIMEOUT and the whole process tree is killed', async (t) => {
  const markerDir = makeTempDir(t, 'loom-pick-timeout-');
  const pidsFile = path.join(markerDir, 'pids.json');
  const script = fakePicker(t, {
    sleepMs: 30_000,
    name: 'hang-picker.js',
    extra: `
  const { spawn } = require('child_process');
  const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  fs.writeFileSync(${JSON.stringify(pidsFile)}, JSON.stringify({ parent: process.pid, grandchild: grandchild.pid }));
  setTimeout(() => {}, 60_000);
`,
  });
  withPickerEnv(t, { LOOM_PICK_DIR_SCRIPT: script, LOOM_PICK_DIR_TIMEOUT_MS: 350 });
  const { base } = await startServer(t);

  const started = Date.now();
  const res = await pick(base, {});
  const elapsed = Date.now() - started;
  assert.equal(res.status, 504);
  assert.equal(res.body.code, 'PICKER_TIMEOUT');
  assert.equal(res.body.message, PICKER_TIMEOUT_MESSAGE);
  assert.ok(elapsed >= 300 && elapsed < 6000, `timeout responded in ${elapsed}ms`);

  const pids = await waitFor(() => (fs.existsSync(pidsFile) ? JSON.parse(fs.readFileSync(pidsFile, 'utf8')) : null), {
    timeoutMs: 3000,
    label: 'fake picker pids file',
  });
  await waitFor(() => !isProcessAlive(pids.parent) && !isProcessAlive(pids.grandchild), {
    timeoutMs: 5000,
    label: 'picker process tree exit',
  });

  // Lock released after timeout.
  withPickerEnv(t, { LOOM_PICK_DIR_SCRIPT: fakePicker(t, { output: { cancelled: false, path: 'C:\\after' }, name: 'after.js' }) });
  const after = await pick(base, {});
  assert.equal(after.status, 200);
  assert.deepEqual(after.body, { path: 'C:\\after' });
});

test('pick-directory API: route validation (405 / 400) and bad bodies never spawn a picker', async (t) => {
  const record = path.join(makeTempDir(t, 'loom-pick-validate-'), 'runs.log');
  const script = fakePicker(t, {
    output: { cancelled: false, path: 'C:\\x' },
    recordFile: record,
  });
  withPickerEnv(t, { LOOM_PICK_DIR_SCRIPT: script });
  const { base } = await startServer(t);

  const get = await pick(base, { method: 'GET' });
  assert.equal(get.status, 405);

  const badJson = await pick(base, { rawBody: '{not json' });
  assert.equal(badJson.status, 400);

  const arrayBody = await pick(base, { rawBody: '[]' });
  assert.equal(arrayBody.status, 400);

  const stringBody = await pick(base, { rawBody: '"hello"' });
  assert.equal(stringBody.status, 400);

  const badType = await pick(base, { body: { initialDir: 42 } });
  assert.equal(badType.status, 400);
  assert.equal(badType.body.code, 'INVALID_INITIAL_DIR');

  const nullInitial = await pick(base, { body: { initialDir: null } });
  assert.equal(nullInitial.status, 200);

  // Only the valid null-initial request reached the picker.
  const lines = fs.readFileSync(record, 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]).initialDir, null);
});

test('pick-directory: shutdown cancels an open picker and leaves no process behind', async (t) => {
  const pidsFile = path.join(makeTempDir(t, 'loom-pick-shutdown-'), 'pid.txt');
  const script = fakePicker(t, {
    sleepMs: 30_000,
    name: 'open-picker.js',
    extra: `fs.writeFileSync(${JSON.stringify(pidsFile)}, String(process.pid)); setTimeout(() => {}, 60000);`,
  });
  withPickerEnv(t, { LOOM_PICK_DIR_SCRIPT: script });
  const { base, close } = await startServer(t);

  const pending = pick(base, {}).catch((err) => ({ error: err }));
  const pid = await waitFor(() => (fs.existsSync(pidsFile) ? Number(fs.readFileSync(pidsFile, 'utf8')) : null), {
    timeoutMs: 3000,
    label: 'open picker pid',
  });
  assert.ok(isProcessAlive(pid));
  const closing = close();
  await closing;
  await pending;
  await waitFor(() => !isProcessAlive(pid), { timeoutMs: 5000, label: 'picker exit after shutdown' });
});
