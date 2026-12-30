/**
 * Shared helpers for the D4-pre verification experiments.
 *
 * Nothing here imports or mutates src/ business logic; the only kernel entry
 * points used are the public CLI / runTask / EventLog.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '..', '..');
export const EVIDENCE_ROOT = path.join(HERE, 'evidence');
export const BATON_BIN = path.join(REPO_ROOT, 'bin', 'baton.js');

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function resetDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function writeJson(file, value) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  return file;
}

export function writeText(file, text) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, text, 'utf8');
  return file;
}

export function sha256File(file) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
}

/** Recursively list files (relative POSIX paths), skipping .git and __pycache__. */
export function listFiles(root, { excludeDirs = ['.git', '__pycache__'] } = {}) {
  const out = [];
  const walk = (dir) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (excludeDirs.includes(entry.name)) continue;
        walk(path.join(dir, entry.name));
      } else if (entry.isFile()) {
        const full = path.join(dir, entry.name);
        const rel = path.relative(root, full).split(path.sep).join('/');
        out.push({
          path: rel,
          bytes: fs.statSync(full).size,
          sha256: sha256File(full),
        });
      }
    }
  };
  walk(root);
  return out;
}

export function copyDir(src, dest) {
  fs.cpSync(src, dest, { recursive: true });
}

export function runCommand(command, cwd, { env = process.env, timeout = 120_000 } = {}) {
  const startedAt = Date.now();
  const result = spawnSync(command, {
    cwd,
    shell: true,
    encoding: 'utf8',
    env,
    timeout,
    windowsHide: true,
  });
  return {
    command,
    cwd,
    exitCode: result.status,
    signal: result.signal ?? null,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    durationMs: Date.now() - startedAt,
    error: result.error ? { message: result.error.message, code: result.error.code } : null,
  };
}

export function runNode(scriptPath, args = [], options = {}) {
  return runCommand(
    `"${process.execPath}" "${scriptPath}" ${args.map((a) => `"${a}"`).join(' ')}`.trim(),
    options.cwd ?? REPO_ROOT,
    options,
  );
}

export function runBaton(args, options = {}) {
  return runNode(BATON_BIN, args, options);
}

/** Parse a JSON document from possibly noisy stdout. */
export function parseJsonFromStdout(stdout) {
  const trimmed = stdout.trim();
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
    return { ok: false, error: 'no JSON object found in stdout' };
  }
}

/** Self-check: the repository itself must carry the fixtures (no external checkout needed). */
export function assertRepoFixtures() {
  const root = path.join(REPO_ROOT, 'fixtures');
  const required = [
    'README.md',
    'py-slugify/README.md',
    'py-slugify/slugify.py',
    'py-slugify/tests/test_slugify.py',
    'py-duration/duration.py',
    'py-duration/tests/test_duration.py',
    'node-cart/cart.js',
    'node-cart/test/cart.test.js',
  ];
  const missing = required.filter((rel) => !fs.existsSync(path.join(root, rel)));
  if (missing.length > 0) {
    throw new Error(`repo fixtures/ is incomplete; missing: ${missing.join(', ')}`);
  }
  return root;
}

export function resolveFixtureDir(cliArg = null) {
  const candidates = [];
  if (cliArg) candidates.push(path.resolve(cliArg));
  if (process.env.BATON_FIXTURE_DIR) candidates.push(path.resolve(process.env.BATON_FIXTURE_DIR));
  candidates.push(path.join(REPO_ROOT, 'fixtures', 'py-slugify'));
  candidates.push(path.resolve(REPO_ROOT, '..', '..', '..', 'baton', 'fixtures', 'py-slugify'));
  candidates.push('D:/workspace/baton/fixtures/py-slugify');
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'slugify.py')) && fs.existsSync(path.join(candidate, 'tests', 'test_slugify.py'))) {
      return candidate;
    }
  }
  throw new Error(
    `py-slugify fixture not found. Pass --fixture <path> or set BATON_FIXTURE_DIR. Tried:\n${candidates.join('\n')}`,
  );
}

export function envInfo(fixtureSrc) {
  const python = runCommand('python --version', REPO_ROOT);
  const git = runCommand('git --version', REPO_ROOT);
  return {
    collectedAt: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    osRelease: os.release(),
    python: (python.stdout || python.stderr).trim(),
    git: (git.stdout || git.stderr).trim(),
    fixtureSource: fixtureSrc,
    fixtureCopy: 'temporary copy under os.tmpdir(); original fixture left untouched',
  };
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Environment for child processes: avoid creating __pycache__ in fixture copies. */
export function cleanPythonEnv() {
  return { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
}
