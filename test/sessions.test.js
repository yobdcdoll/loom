import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  createSession,
  getSession,
  listSessions,
  renameSession,
  appendSessionRun,
  updateSessionRun,
  withStoreLock,
  newSessionId,
  SessionStoreError,
  SESSIONS_FILE_NAME,
} from '../src/sessions.js';
import { makeTempDir } from './_helpers.js';

/*
 * Windows lock behaviour (issue #29): the sessions store serializes writers
 * with an exclusive `sessions.json.lock` file. On Windows an `openSync('wx')`
 * can fail with EPERM/EACCES/EBUSY instead of EEXIST while the lock file is in
 * the delete-pending state (unlinked while another handle still has it open)
 * or briefly held by antivirus. Deleting a file with an open handle also fails
 * with EPERM/EBUSY. `withStoreLock` therefore retries those contention codes
 * with bounded backoff until its timeout, closes its own fd before unlinking,
 * and only removes a lock whose owner token matches its own. Holders in tests
 * must create the lock exclusively ('wx'), close the handle before unlinking,
 * and use unique temp dirs per test.
 */

function fsError(code) {
  const err = new Error(`${code}: simulated`);
  err.code = code;
  return err;
}

function fakeFs(overrides) {
  return { ...fs, ...overrides };
}

const SESSIONS_MODULE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'sessions.js');

function runNode(source) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', source], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => {
      out += d;
    });
    child.stderr.on('data', (d) => {
      err += d;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

test('sessions: create / get / list / rename / append / update', (t) => {
  const dataDir = makeTempDir(t, 'loom-ses-data-');
  // Missing store is empty.
  assert.deepEqual(listSessions(dataDir), []);
  assert.equal(getSession(dataDir, 'ses_missing'), null);

  const s1 = createSession(dataDir, {
    projectId: 'prj_a',
    title: '修好测试',
    now: '2026-12-30T00:00:00.000Z',
  });
  assert.match(s1.id, /^ses_\d{14}_[0-9a-f]{8}$/);
  assert.equal(s1.projectId, 'prj_a');
  assert.equal(s1.title, '修好测试');
  assert.equal(s1.agent, 'claude-code');
  assert.equal(s1.permission, 'default');
  assert.equal(s1.claudeSessionId, null);
  assert.equal(s1.turnCount, 0);
  assert.equal(s1.lastStatus, null);
  assert.deepEqual(s1.runs, []);
  assert.equal(s1.createdAt, '2026-12-30T00:00:00.000Z');
  assert.equal(s1.updatedAt, s1.createdAt);

  // Deep copies: mutating returned objects must not touch the store.
  s1.runs.push('run_x');
  s1.title = 'mutated';
  assert.deepEqual(getSession(dataDir, s1.id).runs, []);
  assert.equal(getSession(dataDir, s1.id).title, '修好测试');

  const s2 = createSession(dataDir, { projectId: 'prj_a', title: '第二个会话', now: '2026-12-30T00:01:00.000Z' });
  const s3 = createSession(dataDir, { projectId: 'prj_b', title: '另一个项目', now: '2026-12-30T00:02:00.000Z' });
  assert.notEqual(s2.id, s3.id);

  // list: newest updatedAt first; filter by projectId.
  assert.deepEqual(listSessions(dataDir).map((s) => s.id), [s3.id, s2.id, s1.id]);
  assert.deepEqual(listSessions(dataDir, { projectId: 'prj_a' }).map((s) => s.id), [s2.id, s1.id]);

  // rename
  const renamed = renameSession(dataDir, s1.id, '  新标题  ');
  assert.equal(renamed.title, '新标题');
  assert.equal(getSession(dataDir, s1.id).title, '新标题');
  // rename bumps updatedAt so s1 is now newest.
  assert.equal(listSessions(dataDir)[0].id, s1.id);

  // append run
  const afterTurn = appendSessionRun(dataDir, s1.id, { runId: 'run_1', status: 'queued', now: '2026-12-30T00:03:00.000Z' });
  assert.deepEqual(afterTurn.runs, ['run_1']);
  assert.equal(afterTurn.turnCount, 1);
  assert.equal(afterTurn.lastStatus, 'queued');
  assert.equal(afterTurn.updatedAt, '2026-12-30T00:03:00.000Z');

  // append same run twice is idempotent (no duplicate)
  const again = appendSessionRun(dataDir, s1.id, { runId: 'run_1', status: 'running' });
  assert.deepEqual(again.runs, ['run_1']);
  assert.equal(again.turnCount, 1);
  assert.equal(again.lastStatus, 'running');

  // update terminal status + claudeSessionId
  const done = updateSessionRun(dataDir, s1.id, {
    runId: 'run_1',
    status: 'succeeded',
    claudeSessionId: '11111111-2222-3333-4444-555555555555',
    now: '2026-12-30T00:04:00.000Z',
  });
  assert.equal(done.lastStatus, 'succeeded');
  assert.equal(done.claudeSessionId, '11111111-2222-3333-4444-555555555555');

  appendSessionRun(dataDir, s1.id, { runId: 'run_2', status: 'queued', now: '2026-12-30T00:05:00.000Z' });
  const final = getSession(dataDir, s1.id);
  assert.deepEqual(final.runs, ['run_1', 'run_2']);
  assert.equal(final.turnCount, 2);
  assert.equal(final.claudeSessionId, '11111111-2222-3333-4444-555555555555');

  // No temp files left behind.
  const leftovers = fs.readdirSync(dataDir).filter((f) => f.endsWith('.tmp') || f.endsWith('.lock'));
  assert.deepEqual(leftovers, []);
  // On disk shape.
  const disk = JSON.parse(fs.readFileSync(path.join(dataDir, SESSIONS_FILE_NAME), 'utf8'));
  assert.equal(disk.version, 1);
  assert.equal(disk.sessions.length, 3);
});

test('sessions: unknown id and invalid input errors', (t) => {
  const dataDir = makeTempDir(t, 'loom-ses-data-');
  const s = createSession(dataDir, { projectId: 'prj_a', title: '会话' });

  assert.equal(getSession(dataDir, 'ses_nope'), null);
  assert.throws(() => renameSession(dataDir, 'ses_nope', 'x'), (err) => err instanceof SessionStoreError && err.code === 'SESSION_NOT_FOUND' && err.sessionId === 'ses_nope');
  assert.throws(() => appendSessionRun(dataDir, 'ses_nope', { runId: 'run_1' }), (err) => err instanceof SessionStoreError && err.code === 'SESSION_NOT_FOUND');
  assert.throws(() => updateSessionRun(dataDir, 'ses_nope', { runId: 'run_1', status: 'failed' }), (err) => err instanceof SessionStoreError && err.code === 'SESSION_NOT_FOUND');

  // run not part of session
  assert.throws(
    () => updateSessionRun(dataDir, s.id, { runId: 'run_missing', status: 'failed' }),
    (err) => err instanceof SessionStoreError && err.code === 'SESSION_RUN_NOT_FOUND',
  );

  // bad arguments
  assert.throws(() => createSession(dataDir, { projectId: '', title: 'x' }), TypeError);
  assert.throws(() => createSession(dataDir, { projectId: 'p', title: '   ' }), TypeError);
  assert.throws(() => createSession(dataDir, { projectId: 'p', title: 'x', id: 'bad-id' }), TypeError);
  assert.throws(() => renameSession(dataDir, s.id, ''), TypeError);
  assert.throws(() => renameSession(dataDir, s.id, 'x'.repeat(201)), TypeError);
  assert.throws(() => appendSessionRun(dataDir, s.id, { runId: '' }), TypeError);
  assert.throws(() => updateSessionRun(dataDir, s.id, { runId: 'run_1', status: '' }), TypeError);

  // duplicate explicit id rejected without corrupting the file
  const explicit = createSession(dataDir, { projectId: 'p', title: 'x', id: 'ses_20261230000000_deadbeef' });
  assert.equal(explicit.id, 'ses_20261230000000_deadbeef');
  assert.throws(
    () => createSession(dataDir, { projectId: 'p', title: 'y', id: 'ses_20261230000000_deadbeef' }),
    (err) => err instanceof SessionStoreError && err.code === 'SESSION_EXISTS',
  );
});

test('sessions: corrupt store throws SESSION_STORE_CORRUPT and is never overwritten', (t) => {
  const cases = [
    ['not json', '{oops'],
    ['array root', '[]'],
    ['wrong version', JSON.stringify({ version: 2, sessions: [] })],
    ['missing sessions', JSON.stringify({ version: 1 })],
    ['bad session shape', JSON.stringify({ version: 1, sessions: [{ id: 'ses_1' }] })],
    ['bad runs', JSON.stringify({ version: 1, sessions: [{ id: 'ses_1', projectId: 'p', title: 't', agent: 'a', permission: 'default', claudeSessionId: null, createdAt: 'x', updatedAt: 'x', turnCount: 0, lastStatus: null, runs: [1] }] })],
    ['duplicate ids', JSON.stringify({ version: 1, sessions: [
      { id: 'ses_1', projectId: 'p', title: 't', agent: 'a', permission: 'default', claudeSessionId: null, createdAt: 'x', updatedAt: 'x', turnCount: 0, lastStatus: null, runs: [] },
      { id: 'ses_1', projectId: 'p', title: 't2', agent: 'a', permission: 'default', claudeSessionId: null, createdAt: 'x', updatedAt: 'x', turnCount: 0, lastStatus: null, runs: [] },
    ] })],
  ];
  for (const [label, raw] of cases) {
    const dataDir = makeTempDir(t, 'loom-ses-corrupt-');
    fs.writeFileSync(path.join(dataDir, SESSIONS_FILE_NAME), raw, 'utf8');
    assert.throws(() => listSessions(dataDir), (err) => err instanceof SessionStoreError && err.code === 'SESSION_STORE_CORRUPT', label);
    assert.throws(() => getSession(dataDir, 'ses_1'), (err) => err instanceof SessionStoreError && err.code === 'SESSION_STORE_CORRUPT', label);
    assert.throws(() => createSession(dataDir, { projectId: 'p', title: 'new' }), (err) => err instanceof SessionStoreError && err.code === 'SESSION_STORE_CORRUPT', label);
    // corrupt file untouched
    assert.equal(fs.readFileSync(path.join(dataDir, SESSIONS_FILE_NAME), 'utf8'), raw, label);
  }
});

test('sessions: concurrent child-process appends are serialized by the lock file (no lost updates)', async (t) => {
  const dataDir = makeTempDir(t, 'loom-ses-concurrent-');
  const s = createSession(dataDir, { projectId: 'prj_a', title: '并发' });
  const workers = 6;
  const perWorker = 4;
  const script = (worker) => `
    import { appendSessionRun } from ${JSON.stringify(`file://${SESSIONS_MODULE.replace(/\\/g, '/')}`)};
    for (let i = 0; i < ${perWorker}; i += 1) {
      appendSessionRun(${JSON.stringify(dataDir)}, ${JSON.stringify(s.id)}, { runId: 'run_w${worker}_' + i, status: 'queued' });
    }
    console.log('ok');
  `;
  const results = await Promise.all(Array.from({ length: workers }, (_, w) => runNode(script(w))));
  for (const r of results) {
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /ok/);
  }
  const final = getSession(dataDir, s.id);
  assert.equal(final.runs.length, workers * perWorker);
  assert.equal(final.turnCount, workers * perWorker);
  assert.equal(new Set(final.runs).size, workers * perWorker);
  // Lock file released.
  assert.ok(!fs.existsSync(path.join(dataDir, 'sessions.json.lock')));
});

test('sessions: stale lock file is recovered; fresh lock makes writer wait', async (t) => {
  const dataDir = makeTempDir(t, 'loom-ses-lock-');
  const s = createSession(dataDir, { projectId: 'prj_a', title: '锁' });
  const lockFile = path.join(dataDir, 'sessions.json.lock');

  // Stale lock (>30s old) is removed and the write succeeds.
  fs.writeFileSync(lockFile, 'stale\n', 'utf8');
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(lockFile, old, old);
  appendSessionRun(dataDir, s.id, { runId: 'run_after_stale' });
  assert.deepEqual(getSession(dataDir, s.id).runs, ['run_after_stale']);

  // Fresh lock held briefly by a child; writer waits for release instead of losing the update.
  // The holder creates the lock exclusively ('wx'), closes its fd before unlinking
  // (Windows cannot unlink a file with an open handle: EPERM/EBUSY), then releases
  // with rmSync retries before taking its own turn in the store.
  const holderSource = `
    import fs from 'node:fs';
    import { appendSessionRun } from ${JSON.stringify(`file://${SESSIONS_MODULE.replace(/\\/g, '/')}`)};
    const lock = ${JSON.stringify(lockFile)};
    const fd = fs.openSync(lock, 'wx');
    try { fs.writeSync(fd, 'held\\n'); } finally { fs.closeSync(fd); }
    process.stdout.write('locked\\n');
    await new Promise((r) => setTimeout(r, 250));
    const rmDeadline = Date.now() + 2000;
    for (;;) {
      try {
        fs.rmSync(lock, { force: true, maxRetries: 5, retryDelay: 10 });
        break;
      } catch (err) {
        if (err && err.code === 'ENOENT') break;
        if (Date.now() > rmDeadline) throw err;
        await new Promise((r) => setTimeout(r, 10));
      }
    }
    appendSessionRun(${JSON.stringify(dataDir)}, ${JSON.stringify(s.id)}, { runId: 'run_holder' });
    console.log('holder-done');
  `;
  const holder = spawn(process.execPath, ['--input-type=module', '-e', holderSource], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let holderOut = '';
  let holderErr = '';
  holder.stdout.on('data', (d) => {
    holderOut += d;
  });
  holder.stderr.on('data', (d) => {
    holderErr += d;
  });
  const holderExitPromise = new Promise((resolve) => holder.once('exit', (code) => resolve(code)));
  await new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      if (holderOut.includes('locked')) {
        clearInterval(timer);
        resolve();
      }
    }, 10);
    holder.once('error', reject);
    holder.once('exit', () => {
      clearInterval(timer);
      if (!holderOut.includes('locked')) reject(new Error(`holder exited before locking: ${holderErr}`));
      else resolve();
    });
  });
  const start = Date.now();
  appendSessionRun(dataDir, s.id, { runId: 'run_waiter' });
  const waited = Date.now() - start;
  const holderExit = await holderExitPromise;
  assert.equal(holderExit, 0, holderErr);
  assert.ok(holderOut.includes('holder-done'), holderOut);
  assert.ok(waited >= 150, `writer should have waited for the lock (waited ${waited}ms)`);
  const final = getSession(dataDir, s.id);
  assert.deepEqual(new Set(final.runs), new Set(['run_after_stale', 'run_waiter', 'run_holder']));
});

test('sessions: withStoreLock retries transient Windows open errors (EPERM/EACCES/EBUSY) then succeeds', (t) => {
  for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
    const dataDir = makeTempDir(t, 'loom-ses-transient-');
    const lockFile = path.join(dataDir, 'sessions.json.lock');
    let failures = 3;
    let lockOpens = 0;
    const fsImpl = fakeFs({
      openSync(target, flags, ...rest) {
        if (target === lockFile && flags === 'wx') {
          lockOpens += 1;
          if (failures > 0) {
            failures -= 1;
            throw fsError(code);
          }
        }
        return fs.openSync(target, flags, ...rest);
      },
    });
    const result = withStoreLock(
      dataDir,
      () => {
        assert.ok(fs.existsSync(lockFile), 'lock file exists while held');
        return 'done';
      },
      { fsImpl, timeoutMs: 1000, sleep: () => {}, token: 'transtoken' },
    );
    assert.equal(result, 'done', code);
    assert.equal(lockOpens, 4, `${code} should be retried until success`);
    assert.ok(!fs.existsSync(lockFile), `${code}: lock released after success`);
  }
});

test('sessions: non-contention lock error fails immediately; persistent contention fails at timeout', (t) => {
  // ENOENT from openSync is not contention: fail at once with WRITE_FAILED.
  {
    const dataDir = makeTempDir(t, 'loom-ses-enoent-');
    let calls = 0;
    const fsImpl = fakeFs({
      openSync() {
        calls += 1;
        throw fsError('ENOENT');
      },
    });
    assert.throws(
      () => withStoreLock(dataDir, () => 'unreachable', { fsImpl, timeoutMs: 500, sleep: () => {} }),
      (err) => err instanceof SessionStoreError && err.code === 'SESSION_STORE_WRITE_FAILED' && /ENOENT/.test(err.message),
    );
    assert.equal(calls, 1);
  }
  // Persistent EACCES (real permission denial) is retried only until timeout,
  // then surfaced as WRITE_FAILED with the underlying error.
  {
    const dataDir = makeTempDir(t, 'loom-ses-eacces-');
    let clock = 0;
    let calls = 0;
    const fsImpl = fakeFs({
      openSync() {
        calls += 1;
        throw fsError('EACCES');
      },
    });
    const start = Date.now();
    assert.throws(
      () =>
        withStoreLock(dataDir, () => 'unreachable', {
          fsImpl,
          timeoutMs: 200,
          now: () => clock,
          sleep: (ms) => {
            clock += ms;
          },
        }),
      (err) => err instanceof SessionStoreError && err.code === 'SESSION_STORE_WRITE_FAILED' && /EACCES/.test(err.message),
    );
    assert.ok(calls >= 2 && calls <= 100, `bounded retries, got ${calls}`);
    assert.ok(Date.now() - start < 1000, 'timeout is driven by the injected clock');
  }
  // Persistent EEXIST with a fresh lock times out as SESSION_STORE_LOCKED and
  // leaves the other owner's lock untouched.
  {
    const dataDir = makeTempDir(t, 'loom-ses-eexist-');
    const lockFile = path.join(dataDir, 'sessions.json.lock');
    fs.writeFileSync(lockFile, '123 456 othertoken\n');
    let clock = Date.now();
    const fsImpl = fakeFs({
      openSync(target, flags, ...rest) {
        if (target === lockFile && flags === 'wx') throw fsError('EEXIST');
        return fs.openSync(target, flags, ...rest);
      },
    });
    assert.throws(
      () =>
        withStoreLock(dataDir, () => 'unreachable', {
          fsImpl,
          timeoutMs: 200,
          now: () => clock,
          sleep: (ms) => {
            clock += ms;
          },
        }),
      (err) => err instanceof SessionStoreError && err.code === 'SESSION_STORE_LOCKED',
    );
    assert.equal(fs.readFileSync(lockFile, 'utf8'), '123 456 othertoken\n');
  }
});

test('sessions: stale lock is reaped only after re-confirming it is still stale', (t) => {
  // A confirmed stale lock (legacy/diagnostic content without an owner token)
  // is removed and the acquisition succeeds.
  const dataDir = makeTempDir(t, 'loom-ses-stale-');
  const lockFile = path.join(dataDir, 'sessions.json.lock');
  fs.writeFileSync(lockFile, '111 1 oldtoken\n');
  const old = new Date(Date.now() - 120_000);
  fs.utimesSync(lockFile, old, old);
  const result = withStoreLock(
    dataDir,
    () => {
      const raw = fs.readFileSync(lockFile, 'utf8');
      assert.match(raw, /^\d+ \d+ testtoken\n$/);
      return 'acquired';
    },
    { token: 'testtoken', staleLockMs: 1000 },
  );
  assert.equal(result, 'acquired');
  assert.ok(!fs.existsSync(lockFile));

  // Simulated TOCTOU race: the lock was stale at the first stat, but a fresh
  // lock replaced it before deletion. The fresh lock must NOT be deleted.
  const dataDir2 = makeTempDir(t, 'loom-ses-stale-race-');
  const lockFile2 = path.join(dataDir2, 'sessions.json.lock');
  fs.writeFileSync(lockFile2, '111 1 oldtoken\n');
  fs.utimesSync(lockFile2, old, old);
  let statCalls = 0;
  let rmCalls = 0;
  let clock = Date.now();
  const fsImpl = fakeFs({
    openSync(target, flags, ...rest) {
      if (target === lockFile2 && flags === 'wx') throw fsError('EEXIST');
      return fs.openSync(target, flags, ...rest);
    },
    statSync(target, ...rest) {
      if (target === lockFile2) {
        statCalls += 1;
        if (statCalls > 1) {
          const fresh = fs.statSync(target);
          return { ...fresh, mtimeMs: Date.now(), size: fresh.size + 1 };
        }
      }
      return fs.statSync(target, ...rest);
    },
    rmSync(target, opts) {
      if (target === lockFile2) {
        rmCalls += 1;
        return undefined;
      }
      return fs.rmSync(target, opts);
    },
  });
  assert.throws(
    () =>
      withStoreLock(dataDir2, () => 'unreachable', {
        fsImpl,
        timeoutMs: 100,
        staleLockMs: 1000,
        now: () => clock,
        sleep: (ms) => {
          clock += ms;
        },
      }),
    (err) => err instanceof SessionStoreError && err.code === 'SESSION_STORE_LOCKED',
  );
  assert.equal(rmCalls, 0, 'fresh replacement lock must not be removed');
  assert.equal(fs.readFileSync(lockFile2, 'utf8'), '111 1 oldtoken\n');
});

test('sessions: lock release removes only its own lock (owner token) and tolerates unlink errors', (t) => {
  // If our lock was reaped as stale and re-acquired by another waiter while we
  // were stalled, the content carries a different owner token: leave it alone.
  const dataDir = makeTempDir(t, 'loom-ses-owner-');
  const lockFile = path.join(dataDir, 'sessions.json.lock');
  const result = withStoreLock(
    dataDir,
    () => {
      fs.writeFileSync(lockFile, '222 2 othertoken\n');
      return 'ok';
    },
    { token: 'ourtoken' },
  );
  assert.equal(result, 'ok');
  assert.equal(fs.readFileSync(lockFile, 'utf8'), '222 2 othertoken\n');

  // Release tolerates transient unlink errors (Windows EPERM) without masking the result.
  const dataDir2 = makeTempDir(t, 'loom-ses-release-');
  const lockFile2 = path.join(dataDir2, 'sessions.json.lock');
  let rmCalls = 0;
  const fsImpl = fakeFs({
    rmSync(target, opts) {
      if (target === lockFile2) {
        rmCalls += 1;
        throw fsError(rmCalls === 1 ? 'EPERM' : 'ENOENT');
      }
      return fs.rmSync(target, opts);
    },
  });
  const result2 = withStoreLock(dataDir2, () => 'still-ok', { fsImpl, token: 'tok2' });
  assert.equal(result2, 'still-ok');
  assert.equal(rmCalls, 1);
});

test('sessions: newSessionId format and uniqueness', () => {
  const ids = new Set(Array.from({ length: 50 }, () => newSessionId()));
  assert.equal(ids.size, 50);
  for (const id of ids) assert.match(id, /^ses_\d{14}_[0-9a-f]{8}$/);
});
