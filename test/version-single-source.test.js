import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function readVersion() {
  const file = path.join(ROOT, 'VERSION');
  assert.ok(fs.existsSync(file), 'VERSION exists at repo root');
  return read('VERSION').trim();
}

function cargoPackageVersion(toml) {
  const section = /^\[package\]\r?\n([\s\S]*?)(?=^\[|\Z)/m.exec(toml.replace(/\r\n/g, '\n'));
  assert.ok(section, 'Cargo.toml has a [package] section');
  const m = /^version\s*=\s*"([^"]*)"/m.exec(section[1]);
  assert.ok(m, 'Cargo.toml [package] has a version');
  return m[1];
}

function cargoLockPackageVersion(lock, name) {
  const text = lock.replace(/\r\n/g, '\n');
  const re = /^\[\[package\]\]\nname = "([^"]+)"\nversion = "([^"]*)"/gm;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[1] === name) return m[2];
  }
  return null;
}

test('version single source: VERSION is 0.0.N and every version copy matches it', () => {
  const version = readVersion();
  assert.match(version, /^0\.0\.\d+$/, `VERSION must match 0.0.N, got ${JSON.stringify(version)}`);
  assert.equal(read('VERSION').trim().split(/\r?\n/).length, 1, 'VERSION is a single line');

  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.version, version, 'package.json version matches VERSION');

  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.version, version, 'package-lock.json top-level version matches VERSION');
  assert.equal(lock.packages[''].version, version, 'package-lock.json packages[""].version matches VERSION');

  const conf = JSON.parse(read('desktop/src-tauri/tauri.conf.json'));
  assert.equal(conf.version, version, 'tauri.conf.json version matches VERSION');

  assert.equal(cargoPackageVersion(read('desktop/src-tauri/Cargo.toml')), version, 'Cargo.toml [package] version matches VERSION');
  assert.equal(
    cargoLockPackageVersion(read('desktop/src-tauri/Cargo.lock'), 'loom-desktop'),
    version,
    'Cargo.lock loom-desktop version matches VERSION',
  );
});

test('version single source: build script reads VERSION, validates 0.0.N and syncs copies', () => {
  const script = read('scripts/build-desktop.mjs');
  assert.match(script, /VERSION_FILE = path\.join\(REPO_ROOT, 'VERSION'\)/, 'build script points at root VERSION');
  assert.match(script, /readFileSync\(VERSION_FILE, 'utf8'\)/, 'build script reads VERSION');
  assert.match(script, /\^0\\\.0\\\.\\d\+\$/, 'build script validates 0.0.N');
  assert.match(script, /const APP_VERSION = readVersion\(\)/);
  assert.match(script, /syncVersionCopies\(\)/);
  assert.ok(script.includes("sync('package.json'"), 'syncs package.json');
  assert.ok(script.includes("sync('package-lock.json'"), 'syncs package-lock.json');
  assert.ok(script.includes("sync('desktop/src-tauri/tauri.conf.json'"), 'syncs tauri.conf.json');
  assert.ok(script.includes("sync('desktop/src-tauri/Cargo.toml'"), 'syncs Cargo.toml');
  assert.ok(script.includes("sync('desktop/src-tauri/Cargo.lock'"), 'syncs Cargo.lock');
  assert.match(script, /version: APP_VERSION/, 'build-manifest.json version comes from VERSION');
  assert.ok(script.includes("'Version: ' + APP_VERSION"), 'portable README.txt carries the version line');
  // Idempotent: unchanged files are not rewritten.
  assert.match(script, /if \(prev === next\) return false/);
});

test('version single source: runtime version readers do not hardcode an app version', () => {
  const server = read('src/web/server.js');
  assert.ok(server.includes("new URL('../../package.json', import.meta.url)"), 'server settings version reads package.json');
  assert.ok(!/PACKAGE_VERSION\s*=\s*['"]\d+\.\d+\.\d+['"]/.test(server), 'server does not hardcode app version');
  const mainRs = read('desktop/src-tauri/src/main.rs');
  assert.ok(mainRs.includes('env!("CARGO_PKG_VERSION")'), 'desktop shell version comes from Cargo package version');
  for (const rel of ['package.json', 'package-lock.json', 'desktop/src-tauri/tauri.conf.json', 'desktop/src-tauri/Cargo.toml', 'desktop/src-tauri/Cargo.lock']) {
    assert.ok(!read(rel).includes('0.0.0'), `${rel} has no stale 0.0.0 version`);
  }
});
