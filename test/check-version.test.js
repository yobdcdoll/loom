import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  SKIP_LABEL,
  MAJOR_MINOR_LABEL,
  parseLabels,
  readVersionCopies,
  validateVersions,
  checkVersion,
} from '../scripts/check-version.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'check-version.mjs');

/** Create a temp repo tree with all version copies set to `version`. */
function makeTree(version, { drift = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-version-check-'));
  const write = (rel, text) => {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text, 'utf8');
  };
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  pkg.version = drift['package.json'] ?? version;
  write('package.json', JSON.stringify(pkg, null, 2) + '\n');

  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  lock.version = version;
  lock.packages[''].version = version;
  write('package-lock.json', JSON.stringify(lock, null, 2) + '\n');

  const conf = JSON.parse(fs.readFileSync(path.join(ROOT, 'desktop/src-tauri/tauri.conf.json'), 'utf8'));
  conf.version = drift['tauri.conf.json'] ?? version;
  write('desktop/src-tauri/tauri.conf.json', JSON.stringify(conf, null, 2) + '\n');

  const cargo = fs
    .readFileSync(path.join(ROOT, 'desktop/src-tauri/Cargo.toml'), 'utf8')
    .replace(/(\[package\][\s\S]*?\r?\nversion\s*=\s*")[^"]*(")/, `$1${drift['Cargo.toml'] ?? version}$2`);
  write('desktop/src-tauri/Cargo.toml', cargo);

  const cargoLock = fs
    .readFileSync(path.join(ROOT, 'desktop/src-tauri/Cargo.lock'), 'utf8')
    .replace(/(\[\[package\]\]\r?\nname = "loom-desktop"\r?\nversion = ")[^"]*(")/, `$1${drift['Cargo.lock'] ?? version}$2`);
  write('desktop/src-tauri/Cargo.lock', cargoLock);

  write('VERSION', `${drift.VERSION ?? version}\n`);
  return dir;
}

test('version-check logic: VERSION 0.0.N format and first-introduction baseline 0.0.1', () => {
  assert.equal(validateVersions({ headVersion: '0.0.1', baseVersion: null }).ok, true);
  assert.equal(validateVersions({ headVersion: '0.0.2', baseVersion: null }).ok, false);
  assert.equal(validateVersions({ headVersion: '0.1.0', baseVersion: null }).ok, false);
  assert.equal(validateVersions({ headVersion: '1.0.0', baseVersion: '0.0.1' }).ok, false);
  assert.equal(validateVersions({ headVersion: '0.0', baseVersion: null }).ok, false);
  assert.equal(validateVersions({ headVersion: '', baseVersion: null }).ok, false);
  assert.equal(validateVersions({ headVersion: '0.0.10', baseVersion: '0.0.9' }).ok, true);
});

test('version-check logic: revision must be exactly base revision + 1', () => {
  assert.equal(validateVersions({ headVersion: '0.0.2', baseVersion: '0.0.1' }).ok, true);
  assert.equal(validateVersions({ headVersion: '0.0.3', baseVersion: '0.0.1' }).ok, false);
  assert.equal(validateVersions({ headVersion: '0.0.1', baseVersion: '0.0.1' }).ok, false);
  assert.equal(validateVersions({ headVersion: '0.0.3', baseVersion: '0.0.2' }).ok, true);
  assert.equal(validateVersions({ headVersion: '0.0.2', baseVersion: '0.1.0' }).ok, false);
  const r = validateVersions({ headVersion: '0.0.3', baseVersion: '0.0.1' });
  assert.match(r.errors.join('\n'), /rebase onto latest main/);
});

test('version-check logic: skip-version-check and version-major-minor labels', () => {
  const skipped = validateVersions({ headVersion: '0.0.1', baseVersion: '0.0.1', labels: [SKIP_LABEL] });
  assert.equal(skipped.ok, true);
  assert.match(skipped.notes.join('\n'), /skip-version-check/);
  // Format check is skipped too.
  assert.equal(validateVersions({ headVersion: '1.2.3', baseVersion: '0.0.1', labels: [SKIP_LABEL] }).ok, true);

  const mm = validateVersions({ headVersion: '0.1.0', baseVersion: '0.0.1', labels: [MAJOR_MINOR_LABEL] });
  assert.equal(mm.ok, true);
  assert.match(mm.notes.join('\n'), /version-major-minor/);
  assert.equal(validateVersions({ headVersion: '1.2.3', baseVersion: '0.0.1', labels: [MAJOR_MINOR_LABEL] }).ok, true);
  assert.equal(validateVersions({ headVersion: '0.1', baseVersion: '0.0.1', labels: [MAJOR_MINOR_LABEL] }).ok, false);

  assert.deepEqual(parseLabels(' a, b ,,c '), ['a', 'b', 'c']);
  assert.deepEqual(parseLabels(''), []);
});

test('version-check copies: reads all copies and detects drift', () => {
  const clean = makeTree('0.0.1');
  const { copies, errors } = readVersionCopies(clean);
  assert.deepEqual(errors, []);
  assert.ok(copies.length >= 5);
  for (const c of copies) assert.equal(c.version, '0.0.1', c.label);
  assert.equal(checkVersion({ root: clean }).ok, true);

  const drifted = makeTree('0.0.1', { drift: { 'tauri.conf.json': '0.1.0' } });
  const r = checkVersion({ root: drifted });
  assert.equal(r.ok, false);
  assert.match(r.errors.join('\n'), /tauri\.conf\.json.*does not match VERSION/);

  const cargoDrift = makeTree('0.0.1', { drift: { 'Cargo.toml': '0.0.0' } });
  assert.equal(checkVersion({ root: cargoDrift }).ok, false);
  const lockDrift = makeTree('0.0.1', { drift: { 'Cargo.lock': '0.0.0' } });
  assert.equal(checkVersion({ root: lockDrift }).ok, false);
  const pkgDrift = makeTree('0.0.1', { drift: { 'package.json': '0.0.0' } });
  assert.equal(checkVersion({ root: pkgDrift }).ok, false);

  const next = makeTree('0.0.2');
  const baseFile = path.join(next, 'base-version.txt');
  fs.writeFileSync(baseFile, '0.0.1\n', 'utf8');
  assert.equal(checkVersion({ root: next, baseFile }).ok, true);
  assert.equal(checkVersion({ root: next, baseVersion: '0.0.2' }).ok, false);
});

test('version-check CLI: exits 0/1 with clear English output and env labels', () => {
  const dir = makeTree('0.0.1');
  const baseFile = path.join(dir, 'base.txt');
  const run = (args, env = {}) =>
    spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });

  // No base file -> first introduction, 0.0.1 passes.
  fs.writeFileSync(baseFile, '', 'utf8');
  let r = run(['--root', dir, '--base-file', baseFile]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /PASS/);

  // Base 0.0.1 with head 0.0.1 -> fails, wants 0.0.2.
  fs.writeFileSync(baseFile, '0.0.1\n', 'utf8');
  r = run(['--root', dir, '--base-file', baseFile]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /expected 0\.0\.2/);

  // Same situation passes with skip-version-check (via env or CLI).
  r = run(['--root', dir, '--base-file', baseFile], { VERSION_CHECK_LABELS: 'skip-version-check' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /skip-version-check/);
  r = run(['--root', dir, '--base-file', baseFile, '--labels', 'skip-version-check']);
  assert.equal(r.status, 0, r.stderr);

  // version-major-minor label allows a major/minor bump but still checks copies.
  const major = makeTree('0.1.0');
  r = run(['--root', major, '--base-version', '0.0.1', '--labels', 'version-major-minor']);
  assert.equal(r.status, 0, r.stderr);
  const drifted = makeTree('0.0.1', { drift: { 'Cargo.toml': '0.1.0' } });
  r = run(['--root', drifted, '--labels', 'skip-version-check']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Cargo\.toml.*does not match VERSION/);

  r = run(['--bad-flag']);
  assert.equal(r.status, 1);
});

test('CI workflow wires test matrix (ubuntu + windows, Node 24) and PR version-check', () => {
  const yml = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
  assert.match(yml, /^name: CI$/m);
  assert.match(yml, /^  pull_request:/m);
  assert.match(yml, /^  push:/m);
  assert.match(yml, /branches: \[main\]/);
  assert.match(yml, /^  test:$/m);
  assert.match(yml, /ubuntu-latest/);
  assert.match(yml, /windows-latest/);
  assert.match(yml, /actions\/checkout@v4/);
  assert.match(yml, /actions\/setup-node@v4/);
  assert.match(yml, /node-version: 24/);
  assert.match(yml, /cache: npm/);
  assert.match(yml, /run: npm ci/);
  assert.match(yml, /run: npm test/);
  assert.match(yml, /^  version-check:$/m);
  assert.match(yml, /fetch-depth: 0/);
  assert.match(yml, /github\.event_name == 'pull_request' && github\.event\.pull_request\.base\.ref == 'main'/);
  assert.match(yml, /node scripts\/check-version\.mjs/);
  assert.match(yml, /github\.event\.pull_request\.labels\.\*\.name/);
  const script = fs.readFileSync(SCRIPT, 'utf8');
  assert.ok(!/\b(require|import)\s.*from\s+['"](?!node:)[^'"]+['"]/.test(script), 'check-version.mjs has no third-party dependencies');
});
