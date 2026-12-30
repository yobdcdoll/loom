/**
 * Shared helpers for the boss-trial (owner trial) evidence scripts.
 * Lives under experiments/boss-trial/; evidence under experiments/boss-trial/evidence/.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { replayEvents } from '../../src/replay.js';
import {
  BATON_BIN,
  REPO_ROOT,
  cleanPythonEnv,
  copyDir,
  ensureDir,
  listFiles,
  resetDir,
  runCommand,
  sha256File,
  writeJson,
  writeText,
} from '../d4-pre/lib.mjs';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const EVIDENCE_ROOT = path.join(HERE, 'evidence');

export {
  BATON_BIN,
  REPO_ROOT,
  cleanPythonEnv,
  copyDir,
  ensureDir,
  listFiles,
  resetDir,
  runCommand,
  sha256File,
  writeJson,
  writeText,
};

/** Run `node bin/baton.js ...args` without a shell (argv-safe). */
export function runBatonArgv(args, { cwd = REPO_ROOT, env = process.env, timeout = 300_000 } = {}) {
  const started = Date.now();
  const res = spawnSync(process.execPath, [BATON_BIN, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
  });
  return {
    command: `"${process.execPath}" ${args.map((a) => JSON.stringify(a)).join(' ')}`,
    exitCode: typeof res.status === 'number' ? res.status : null,
    signal: res.signal ?? null,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    durationMs: Date.now() - started,
  };
}

/** Run a literal cmd.exe command line (Windows) or sh -c elsewhere. */
export function runShellLine(line, { cwd = REPO_ROOT, env = process.env, timeout = 60_000 } = {}) {
  const started = Date.now();
  const res =
    process.platform === 'win32'
      ? spawnSync('cmd.exe', ['/d', '/s', '/c', line], { cwd, env, encoding: 'utf8', timeout, windowsHide: true })
      : spawnSync('sh', ['-c', line], { cwd, env, encoding: 'utf8', timeout });
  return {
    command: line,
    exitCode: typeof res.status === 'number' ? res.status : null,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    durationMs: Date.now() - started,
  };
}

export function parseJsonFromStdout(stdout) {
  const trimmed = String(stdout ?? '').trim();
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return { ok: true, value: JSON.parse(trimmed.slice(start, end + 1)) };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    }
    return { ok: false, error: 'no JSON found in stdout' };
  }
}

export function makeTempRoot(prefix = 'baton-boss-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** Start `baton serve` and resolve once it prints the URL. */
export function startServer({ provider = 'scripted', scriptFile = null, dataDir, label = 'server', env = null, port = 0, extraArgs = [] }) {
  return new Promise((resolve, reject) => {
    const args = [BATON_BIN, 'serve', '--provider', provider, '--port', String(port), '--host', '127.0.0.1', '--data-dir', dataDir];
    if (scriptFile) args.push('--script', scriptFile);
    args.push(...extraArgs);
    const child = spawn(process.execPath, args, {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', ...(env ?? {}) },
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => reject(new Error(`server ${label} start timeout\n${out}\n${err}`)), 15_000);
    const onData = (chunk) => {
      out += String(chunk);
      const m = /BATON web UI: (http:\/\/[^\s]+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve({
          child,
          url: m[1],
          output: () => out,
          stop: () =>
            new Promise((res) => {
              if (child.exitCode !== null) return res();
              child.once('exit', () => res());
              try {
                child.kill('SIGTERM');
              } catch {
                /* ignore */
              }
              setTimeout(() => {
                try {
                  child.kill();
                } catch {
                  /* ignore */
                }
                res();
              }, 1500);
            }),
        });
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', (d) => {
      err += String(d);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (!/BATON web UI:/.test(out)) reject(new Error(`server ${label} exited ${code}\n${out}\n${err}`));
    });
  });
}

/** Minimal agent-browser wrapper (same CLI as experiments/hero-flow/ui-walkthrough.mjs). */
export function shellQuote(arg) {
  const s = String(arg);
  if (s === '' || /[\s&|<>^()"']/.test(s)) return `"${s.replace(/"/g, '\\"')}"`;
  return s;
}

export function createBrowser(session) {
  const operations = [];
  const ab = (args, { timeout = 40_000, allowFail = false, label = null, actor = 'automation-browser', counted = false } = {}) => {
    const started = Date.now();
    const line = ['agent-browser', '--session', session, ...args].map(shellQuote).join(' ');
    const res = spawnSync(line, { encoding: 'utf8', timeout, shell: true });
    const finished = Date.now();
    const ok = res.status === 0;
    if (label) {
      operations.push({
        t: new Date(started).toISOString(),
        tEnd: new Date(finished).toISOString(),
        actor,
        action: label,
        detail: args.slice(0, 3).join(' '),
        countedForA6: counted,
        ok,
        durationMs: finished - started,
      });
    }
    if (!ok && !allowFail) {
      throw new Error(`agent-browser ${args.join(' ')} failed (exit ${res.status}):\n${res.stdout}\n${res.stderr}`);
    }
    return { ok, status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
  };
  const quiet = (args, opts = {}) => ab(args, { ...opts, label: null });
  return {
    ab,
    quiet,
    operations,
    open: async (url) => ab(['open', url], { timeout: 60_000 }),
    setViewport: (w, h) => {
      ab(['set', 'viewport', String(w), String(h)], { timeout: 20_000 });
      quiet(['wait', '120'], { allowFail: true });
    },
    waitText: (text, timeout = 30_000, allowFail = false) =>
      quiet(['wait', '--text', text, '--timeout', String(timeout)], { timeout: timeout + 5000, allowFail }),
    fill: (selector, value) => ab(['fill', selector, String(value)], { timeout: 20_000 }),
    click: (selector, opts = {}) => ab(['click', selector], opts),
    clickText: (text, opts = {}) => ab(['find', 'text', text, 'click'], opts),
    clickButton: (name, opts = {}) => ab(['find', 'role', 'button', 'click', '--name', name], opts),
    eval: (js, opts = {}) => {
      // Long scripts exceed the Windows cmd.exe command-line limit, so feed JS via stdin.
      const res = spawnSync('agent-browser', ['--session', session, 'eval', '--stdin'], {
        encoding: 'utf8',
        input: String(js),
        timeout: opts.timeout ?? 20_000,
        shell: process.platform === 'win32',
      });
      const ok = res.status === 0;
      if (!ok && !opts.allowFail) {
        throw new Error(`agent-browser eval failed (exit ${res.status}):\n${res.stdout ?? ''}\n${res.stderr ?? ''}`);
      }
      return { ok, status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
    },
    screenshot: (target, { full = false, allowFail = false } = {}) => {
      const args = ['screenshot'];
      if (full) args.push('--full');
      args.push(target);
      return ab(args, { allowFail, timeout: 30_000 });
    },
    close: () => quiet(['close'], { allowFail: true, timeout: 15_000 }),
  };
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Find the newest run directory under dataDir whose goal matches. */
export function findRunByGoal(dataDir, goal) {
  const runsDir = path.join(dataDir, 'runs');
  if (!fs.existsSync(runsDir)) return null;
  const matches = [];
  for (const id of fs.readdirSync(runsDir)) {
    const file = path.join(runsDir, id, 'events.jsonl');
    if (!fs.existsSync(file)) continue;
    try {
      const text = fs.readFileSync(file, 'utf8');
      const first = text.split(/\r?\n/).find((l) => l.trim() !== '');
      if (!first) continue;
      const ev = JSON.parse(first);
      if (ev.type === 'run.queued' && ev.payload?.task?.goal === goal) {
        matches.push({ runId: id, queuedAt: ev.ts });
      }
    } catch {
      /* ignore */
    }
  }
  matches.sort((a, b) => String(b.queuedAt).localeCompare(String(a.queuedAt)));
  return matches[0] ?? null;
}

/** Generic clean replay: fresh copy of sourceDir + git baseline + apply patch + hash check + verify x2. */
export function runCleanReplay({
  evDir,
  sourceDir,
  verifyCommand,
  workspaceChanged,
  patchPath,
  env = cleanPythonEnv(),
  snapshotPath = null,
  label = 'task',
}) {
  const outDir = path.join(evDir, 'clean-replay');
  resetDir(outDir);
  const base = {
    generatedAt: new Date().toISOString(),
    label,
    verifyCommand,
    autocrlf: 'core.autocrlf=false',
    patchArtifact: patchPath ? path.relative(evDir, patchPath).split(path.sep).join('/') : null,
  };
  if (!workspaceChanged || !Array.isArray(workspaceChanged.files) || workspaceChanged.files.length === 0) {
    const skipped = { ...base, applicable: false, reason: 'run produced no workspace changes (nothing to replay)' };
    writeJson(path.join(outDir, 'results.json'), skipped);
    return skipped;
  }
  if (!patchPath || !fs.existsSync(patchPath)) {
    const skipped = { ...base, applicable: false, reason: 'workspace.patch artifact is missing' };
    writeJson(path.join(outDir, 'results.json'), skipped);
    return skipped;
  }
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-boss-clean-replay-'));
  const cleanWorkspace = path.join(tmpRoot, path.basename(sourceDir) || 'task');
  copyDir(sourceDir, cleanWorkspace);
  const git = (args) => runCommand(`git ${args}`, cleanWorkspace, { env });
  try {
    fs.rmSync(path.join(cleanWorkspace, '.git'), { recursive: true, force: true });
    git('init');
    git('config core.autocrlf false');
    git('add -A');
    git('-c user.name=BATON -c user.email=baton@local commit -m baseline');
    const headBefore = git('rev-parse HEAD').stdout.trim();
    const apply = runCommand(`git apply --whitespace=nowarn "${patchPath}"`, cleanWorkspace, { env });
    const headAfter = git('rev-parse HEAD').stdout.trim();
    const patchShaActual = sha256File(patchPath);
    const patchShaExpected = workspaceChanged.patchSha256;
    const filesNow = new Map(listFiles(cleanWorkspace).map((f) => [f.path, f.sha256]));
    const fileHashChecks = workspaceChanged.files.map((f) => {
      const actual = filesNow.get(f.path) ?? null;
      return {
        path: f.path,
        change: f.change,
        expected: f.sha256After,
        actual,
        match: f.change === 'deleted' ? actual === null : actual === f.sha256After,
      };
    });
    const hashesMatch = fileHashChecks.every((c) => c.match);
    let testsUnchangedVsSnapshot = null;
    if (snapshotPath && fs.existsSync(snapshotPath)) {
      const snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
      const testFiles = (snapshot.files ?? []).filter((f) => /(^|\/)(tests?|test)\//.test(f.path) || /(^|\/)package\.json$/.test(f.path));
      const checks = testFiles.map((f) => ({
        path: f.path,
        expected: f.sha256,
        actual: filesNow.get(f.path) ?? null,
        match: (filesNow.get(f.path) ?? null) === f.sha256,
      }));
      testsUnchangedVsSnapshot = { match: checks.every((c) => c.match), files: checks };
    }
    const runs = [];
    for (let i = 1; i <= 2; i += 1) {
      const r = runCommand(verifyCommand, cleanWorkspace, { env });
      runs.push({ attempt: i, command: verifyCommand, exitCode: r.exitCode, durationMs: r.durationMs, stdout: r.stdout, stderr: r.stderr });
    }
    const allPass = runs.every((r) => r.exitCode === 0);
    const results = {
      ...base,
      applicable: true,
      sourceDir,
      patch: { sha256Expected: patchShaExpected, sha256Actual: patchShaActual, match: patchShaActual === patchShaExpected },
      gitSetup: { headBefore, headAfter, headUnchanged: headBefore === headAfter },
      apply: { exitCode: apply.exitCode, stdout: apply.stdout, stderr: apply.stderr },
      fileHashes: { match: hashesMatch, files: fileHashChecks },
      testsFilesUnchangedVsSnapshot: testsUnchangedVsSnapshot,
      runs: runs.map((r) => ({ attempt: r.attempt, command: r.command, exitCode: r.exitCode, durationMs: r.durationMs })),
      allPass,
      ok: apply.exitCode === 0 && hashesMatch && allPass && patchShaActual === patchShaExpected,
    };
    writeJson(path.join(outDir, 'results.json'), results);
    writeText(
      path.join(outDir, 'verify-runs.txt'),
      [
        `label: ${label}`,
        `patch sha256 expected: ${patchShaExpected}`,
        `patch sha256 actual:   ${patchShaActual} (match=${results.patch.match})`,
        `git apply exit:       ${apply.exitCode}`,
        `hashes match:          ${hashesMatch} (core.autocrlf=false)`,
        '',
        ...runs.map((r) =>
          [`=== run ${r.attempt}: ${verifyCommand} (exit ${r.exitCode}, ${r.durationMs}ms) ===`, '--- stdout ---', r.stdout, '--- stderr ---', r.stderr, ''].join('\n'),
        ),
      ].join('\n'),
    );
    return results;
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

/** Copy run artifacts (events/actions/patch/baseline/meta/snapshot) into an evidence dir. */
export function archiveRun({ dataDir, runId, evDir, env = cleanPythonEnv(), cleanReplaySourceDir = null, verifyCommand = null }) {
  resetDir(evDir);
  const runDir = path.join(dataDir, 'runs', runId);
  const out = { runId, copied: [] };
  for (const name of ['events.jsonl', 'actions.jsonl', 'workspace.patch', 'baseline.json', 'meta.json']) {
    const src = path.join(runDir, name);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(evDir, name));
      out.copied.push(name);
    }
  }
  const eventsText = fs.existsSync(path.join(runDir, 'events.jsonl')) ? fs.readFileSync(path.join(runDir, 'events.jsonl'), 'utf8') : '';
  const queued = eventsText
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l))[0];
  const goal = queued?.payload?.task?.goal ?? null;
  const dir = queued?.payload?.workspace?.dir ?? null;
  if (dir && fs.existsSync(dir)) {
    const snapshot = { capturedAt: new Date().toISOString(), files: listFiles(dir, { excludeDirs: ['.git', '__pycache__', 'node_modules'] }) };
    writeJson(path.join(evDir, 'snapshot.json'), snapshot);
  }
  if (cleanReplaySourceDir && verifyCommand) {
    const events = eventsText
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    let summary = null;
    try {
      summary = replayEvents(events);
    } catch {
      summary = null;
    }
    const wc = summary?.workspaceChanged ?? null;
    const patchPath = path.join(evDir, 'workspace.patch');
    out.cleanReplay = runCleanReplay({
      evDir,
      sourceDir: cleanReplaySourceDir,
      verifyCommand,
      workspaceChanged: wc,
      patchPath: fs.existsSync(patchPath) ? patchPath : null,
      env,
      snapshotPath: fs.existsSync(path.join(evDir, 'snapshot.json')) ? path.join(evDir, 'snapshot.json') : null,
      label: queued?.payload?.workspace?.dir ? path.basename(queued.payload.workspace.dir) : runId,
    });
  }
  out.goal = goal;
  out.workspaceDir = dir;
  return out;
}
