#!/usr/bin/env node
/**
 * LOOM desktop build script.
 *
 * Steps:
 *   1. stage `desktop/dist/app/` — bin/loom.js, src/, package.json, package-lock.json,
 *      README.md, and a production-only node_modules installed with
 *      `npm ci --omit=dev --omit=optional` (excludes the 314 MB optional
 *      `@anthropic-ai/claude-agent-sdk-win32-x64` bundled claude.exe; LOOM drives
 *      the user's locally installed Claude Code instead).
 *   2. stage `desktop/dist/node/` — node.exe + Node.js LICENSE.
 *   3. build the release exe (`tauri build --no-bundle`) and assemble the
 *      portable app directory `desktop/dist-portable/LOOM/`:
 *        LOOM.exe   (double-click to start; resolves app/ + node/ next to itself)
 *        app/       (LC section above)
 *        node/      (node.exe + LICENSE)
 *        LOOM.ico   (icon for shortcuts)
 *        README.txt (portable usage notes)
 *      The portable directory is the delivery form and is gitignored.
 *   4. (optional, NOT built/delivered by default) `--installer` runs the NSIS
 *      bundler using the retained `bundle` config in tauri.conf.json.
 *
 * Usage:
 *   node scripts/build-desktop.mjs [--skip-stage] [--skip-tauri] [--clean] [--installer]
 *
 * Env:
 *   LOOM_NODE_EXE   override node.exe to bundle (default: the node running this script)
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const DESKTOP_DIR = path.join(REPO_ROOT, 'desktop');
const DIST_DIR = path.join(DESKTOP_DIR, 'dist');
const APP_DIR = path.join(DIST_DIR, 'app');
const NODE_DIR = path.join(DIST_DIR, 'node');
const PORTABLE_ROOT = path.join(DESKTOP_DIR, 'dist-portable');
const PORTABLE_DIR = path.join(PORTABLE_ROOT, 'LOOM');
const TAURI_DIR = path.join(DESKTOP_DIR, 'src-tauri');
const VERSION_FILE = path.join(REPO_ROOT, 'VERSION');
const VERSION_RE = /^0\.0\.\d+$/;

const argv = new Set(process.argv.slice(2));
const SKIP_STAGE = argv.has('--skip-stage');
const SKIP_TAURI = argv.has('--skip-tauri');
const CLEAN = argv.has('--clean');
const BUILD_INSTALLER = argv.has('--installer');

const log = (msg) => process.stdout.write(`[build-desktop] ${msg}\n`);

// Build provenance (R5-01): record the exact source commit + time so the
// portable package can be traced back to a clean tree.
const BUILD_STARTED_AT = new Date();
const BUILD_COMMAND = ['node', 'scripts/build-desktop.mjs', ...process.argv.slice(2)].join(' ');

function gitOutput(args) {
  const r = spawnSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

function getGitInfo() {
  const commit = gitOutput(['rev-parse', 'HEAD']);
  const branch = gitOutput(['rev-parse', '--abbrev-ref', 'HEAD']);
  const status = gitOutput(['status', '--porcelain']);
  const subject = gitOutput(['log', '-1', '--pretty=%s']);
  return {
    commit,
    branch,
    dirty: status !== null ? status.length > 0 : null,
    dirtyFiles: status ? status.split(/\r?\n/).length : null,
    subject,
  };
}

function sha256File(file) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
}

function listFilesRel(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) listFilesRel(p, base, out);
    else if (entry.isFile()) out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out;
}

function fail(msg) {
  process.stderr.write(`[build-desktop] ERROR: ${msg}\n`);
  process.exit(1);
}

/**
 * Single version source: root `VERSION` (0.0.N). The author of a feature PR
 * merged into main bumps the revision by +1 (0.0.1 -> 0.0.2 -> ...); major and
 * minor are locked at 0.0 and only the repository owner may change them.
 */
function readVersion() {
  if (!fs.existsSync(VERSION_FILE)) fail(`VERSION file not found: ${VERSION_FILE}`);
  const version = fs.readFileSync(VERSION_FILE, 'utf8').trim();
  if (!VERSION_RE.test(version)) {
    fail(`VERSION ${JSON.stringify(version)} must match 0.0.N (major/minor locked at 0.0)`);
  }
  return version;
}

const APP_VERSION = readVersion();

function writeIfChanged(file, next, label) {
  const prev = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  if (prev === next) return false;
  fs.writeFileSync(file, next, 'utf8');
  log(`synced ${label} version -> ${APP_VERSION}`);
  return true;
}

function replaceVersionField(text, re, label) {
  if (!re.test(text)) fail(`version field not found in ${label}`);
  return text.replace(re, `$1${APP_VERSION}$2`);
}

/**
 * Write APP_VERSION into every version copy (package.json, package-lock.json,
 * tauri.conf.json, Cargo.toml [package], Cargo.lock loom-desktop entry).
 * Idempotent: files already at APP_VERSION are left byte-for-byte untouched.
 */
function syncVersionCopies() {
  const sync = (rel, re) => {
    const file = path.join(REPO_ROOT, rel);
    const prev = fs.readFileSync(file, 'utf8');
    writeIfChanged(file, replaceVersionField(prev, re, rel), rel);
  };
  sync('package.json', /("version":\s*")[^"]*(")/);
  sync('package-lock.json', /^( {2}"version": ")[^"]*(")/m);
  sync('package-lock.json', /^( {6}"version": ")[^"]*(")/m);
  sync('desktop/src-tauri/tauri.conf.json', /("version":\s*")[^"]*(")/);
  sync('desktop/src-tauri/Cargo.toml', /(\[package\][\s\S]*?\r?\nversion\s*=\s*")[^"]*(")/);
  sync('desktop/src-tauri/Cargo.lock', /(\[\[package\]\]\r?\nname = "loom-desktop"\r?\nversion = ")[^"]*(")/);
}

function dirSizeBytes(dir) {
  let total = 0;
  if (!fs.existsSync(dir)) return 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) total += dirSizeBytes(p);
    else if (entry.isFile()) {
      try {
        total += fs.statSync(p).size;
      } catch {
        /* ignore */
      }
    }
  }
  return total;
}

const mb = (bytes) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

function copyFile(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

function copyTree(src, dest, filter = null) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (filter && !filter(from, entry)) continue;
    if (entry.isDirectory()) copyTree(from, to, filter);
    else if (entry.isFile()) fs.copyFileSync(from, to);
  }
}

function findNpmCli() {
  const nodeDir = path.dirname(process.execPath);
  const candidates = [
    path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(nodeDir, 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    '/usr/lib/node_modules/npm/bin/npm-cli.js',
    '/usr/local/lib/node_modules/npm/bin/npm-cli.js',
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

function stageApp() {
  const t0 = Date.now();
  log(`staging app -> ${APP_DIR}`);
  fs.rmSync(APP_DIR, { recursive: true, force: true });
  fs.mkdirSync(APP_DIR, { recursive: true });

  copyFile(path.join(REPO_ROOT, 'bin', 'loom.js'), path.join(APP_DIR, 'bin', 'loom.js'));
  copyTree(path.join(REPO_ROOT, 'src'), path.join(APP_DIR, 'src'));
  for (const file of ['package.json', 'package-lock.json', 'README.md']) {
    copyFile(path.join(REPO_ROOT, file), path.join(APP_DIR, file));
  }
  // OFL.txt for Geist fonts is served from src/web/public; keep an explicit copy at app root too.
  const ofl = path.join(REPO_ROOT, 'src', 'web', 'public', 'OFL.txt');
  if (fs.existsSync(ofl)) copyFile(ofl, path.join(APP_DIR, 'OFL.txt'));

  // Production dependencies only; omit optional platform packages (bundled claude.exe).
  let installed = false;
  const npmCli = findNpmCli();
  if (npmCli) {
    log('installing production node_modules (npm ci --omit=dev --omit=optional)');
    const r = spawnSync(
      process.execPath,
      [npmCli, 'ci', '--omit=dev', '--omit=optional', '--ignore-scripts', '--no-audit', '--no-fund'],
      { cwd: APP_DIR, stdio: 'inherit', env: process.env },
    );
    installed = r.status === 0;
    if (!installed) log('npm ci failed; falling back to copying repo node_modules without optional platform packages');
  }
  if (!installed) {
    const srcNm = path.join(REPO_ROOT, 'node_modules');
    const dstNm = path.join(APP_DIR, 'node_modules');
    copyTree(srcNm, dstNm, (from) => {
      const base = path.basename(from);
      if (/^claude-agent-sdk-(win32|linux|darwin)/.test(base)) return false;
      if (base.startsWith('@tauri-apps')) return false;
      return true;
    });
  }

  // Verify the bundled tree is lean and contains the SDK runtime.
  const sdkDir = path.join(APP_DIR, 'node_modules', '@anthropic-ai', 'claude-agent-sdk');
  if (!fs.existsSync(path.join(sdkDir, 'sdk.mjs'))) fail('staged app is missing @anthropic-ai/claude-agent-sdk/sdk.mjs');
  const nmDir = path.join(APP_DIR, 'node_modules');
  const platformPkg = path.join(nmDir, '@anthropic-ai', 'claude-agent-sdk-win32-x64');
  if (fs.existsSync(platformPkg)) fail('optional win32-x64 SDK package unexpectedly present in staged app');

  const nmBytes = dirSizeBytes(nmDir);
  const totalBytes = dirSizeBytes(APP_DIR);
  log(`staged app: total ${mb(totalBytes)} (node_modules ${mb(nmBytes)}) in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  return { totalBytes, nmBytes };
}

async function ensureNodeLicense(dest, nodeExe) {
  const local = path.join(path.dirname(nodeExe), 'LICENSE');
  if (fs.existsSync(local)) {
    fs.copyFileSync(local, dest);
    return { source: local, bytes: fs.statSync(dest).size };
  }
  // The Windows MSI install of Node.js 24 does not ship LICENSE next to node.exe.
  // Prefer the vendored copy of the exact Node.js LICENSE (MIT) checked into
  // the repo; fall back to downloading it from the nodejs/node release tag.
  const vendored = path.join(REPO_ROOT, 'desktop', 'licenses', 'NODE_LICENSE.txt');
  if (fs.existsSync(vendored)) {
    const text = fs.readFileSync(vendored, 'utf8');
    if (!/Node\.js is licensed for use as follows/i.test(text)) fail('vendored Node LICENSE text looks wrong');
    fs.writeFileSync(dest, text, 'utf8');
    return { source: `${vendored} (Node.js v${process.versions.node} MIT license)`, bytes: fs.statSync(dest).size };
  }
  const version = process.versions.node;
  const url = `https://raw.githubusercontent.com/nodejs/node/v${version}/LICENSE`;
  log(`node LICENSE not found at ${local}; fetching ${url}`);
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (!/Node\.js is licensed for use as follows/i.test(text)) throw new Error('unexpected license text');
      fs.writeFileSync(dest, text, 'utf8');
      return { source: url, bytes: fs.statSync(dest).size };
    } catch (err) {
      lastErr = err;
      log(`fetch attempt ${attempt} failed: ${err?.message || err}`);
    }
  }
  fail(`failed to obtain Node LICENSE (${lastErr?.message || lastErr}) from ${url}`);
}

async function stageNode() {
  const t0 = Date.now();
  log(`staging node -> ${NODE_DIR}`);
  fs.rmSync(NODE_DIR, { recursive: true, force: true });
  fs.mkdirSync(NODE_DIR, { recursive: true });
  const nodeExe = path.resolve(process.env.LOOM_NODE_EXE || process.execPath);
  if (!fs.existsSync(nodeExe)) fail(`node.exe not found: ${nodeExe}`);
  const destExe = path.join(NODE_DIR, 'node.exe');
  fs.copyFileSync(nodeExe, destExe);
  const license = await ensureNodeLicense(path.join(NODE_DIR, 'LICENSE'), nodeExe);
  // Smoke check the staged runtime.
  const r = spawnSync(destExe, ['--version'], { encoding: 'utf8' });
  if (r.status !== 0) fail(`staged node.exe failed to run: ${r.stderr}`);
  const bytes = dirSizeBytes(NODE_DIR);
  log(
    `staged node: ${mb(bytes)} (node.exe ${mb(fs.statSync(destExe).size)}, LICENSE ${license.bytes} B from ${license.source}, version ${r.stdout.trim()}) in ${((Date.now() - t0) / 1000).toFixed(1)}s`,
  );
  return { bytes, nodeExeBytes: fs.statSync(destExe).size, license };
}

function findCargoDir() {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const candidates = [
    process.env.CARGO_HOME ? path.join(process.env.CARGO_HOME, 'bin') : null,
    home ? path.join(home, '.cargo', 'bin') : null,
  ].filter(Boolean);
  return candidates.find((d) => fs.existsSync(path.join(d, process.platform === 'win32' ? 'cargo.exe' : 'cargo'))) ?? null;
}

function runTauriBuild() {
  const t0 = Date.now();
  const tauriJs = path.join(REPO_ROOT, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
  if (!fs.existsSync(tauriJs)) {
    fail('@tauri-apps/cli is not installed. Run `npm install` at the repo root first.');
  }
  if (!fs.existsSync(path.join(APP_DIR, 'bin', 'loom.js')) || !fs.existsSync(path.join(NODE_DIR, 'node.exe'))) {
    fail('desktop/dist resources missing — run staging first (omit --skip-stage).');
  }
  const cargoDir = findCargoDir();
  if (!cargoDir) fail('cargo not found (looked in ~/.cargo/bin and CARGO_HOME/bin)');
  const env = { ...process.env };
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
  env[pathKey] = `${cargoDir}${path.delimiter}${env[pathKey] ?? ''}`;
  if (!env.RUSTUP_HOME && fs.existsSync(path.join(process.env.USERPROFILE || process.env.HOME || '', '.rustup'))) {
    env.RUSTUP_HOME = path.join(process.env.USERPROFILE || process.env.HOME || '', '.rustup');
  }
  const tauriArgs = BUILD_INSTALLER ? [tauriJs, 'build'] : [tauriJs, 'build', '--no-bundle'];
  log(`running tauri ${BUILD_INSTALLER ? 'build (optional NSIS installer)' : 'build --no-bundle (portable exe)'}`);
  const r = spawnSync(process.execPath, tauriArgs, { cwd: TAURI_DIR, stdio: 'inherit', env });
  if (r.status !== 0) fail(`tauri build failed with exit code ${r.status}`);
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  const conf = JSON.parse(fs.readFileSync(path.join(TAURI_DIR, 'tauri.conf.json'), 'utf8'));
  const exe = path.join(TAURI_DIR, 'target', 'release', 'loom-desktop.exe');
  if (!fs.existsSync(exe)) fail(`built exe not found: ${exe}`);
  log(`tauri build finished in ${secs}s (target/release/loom-desktop.exe ${mb(fs.statSync(exe).size)})`);
  if (BUILD_INSTALLER) {
    const bundleDir = path.join(TAURI_DIR, 'target', 'release', 'bundle', 'nsis');
    const installer = fs.existsSync(bundleDir) ? fs.readdirSync(bundleDir).find((f) => f.toLowerCase().endsWith('-setup.exe')) : null;
    if (!installer) fail(`no NSIS installer found under ${bundleDir}`);
    const p = path.join(bundleDir, installer);
    log(`optional installer (not delivered): ${p} (${mb(fs.statSync(p).size)}, version ${conf.version})`);
    return { secs, exe, installer: p, portable: null };
  }
  // Assemble the portable delivery directory (relative resource layout next to LOOM.exe).
  const p0 = Date.now();
  fs.rmSync(PORTABLE_DIR, { recursive: true, force: true });
  fs.mkdirSync(PORTABLE_DIR, { recursive: true });
  copyFile(exe, path.join(PORTABLE_DIR, 'LOOM.exe'));
  copyTree(APP_DIR, path.join(PORTABLE_DIR, 'app'));
  copyTree(NODE_DIR, path.join(PORTABLE_DIR, 'node'));
  copyFile(path.join(TAURI_DIR, 'icons', 'icon.ico'), path.join(PORTABLE_DIR, 'LOOM.ico'));
  fs.writeFileSync(
    path.join(PORTABLE_DIR, 'README.txt'),
    [
      'LOOM portable (Windows x64)',
      'Version: ' + APP_VERSION,
      '',
      'Start: double-click LOOM.exe. No installation required.',
      'Requirements: Windows 10/11 x64 with the WebView2 Runtime installed (included in Win11; on Win10, install Microsoft Edge WebView2 Runtime if missing).',
      '     Claude Code must be installed and signed in on this machine (LOOM bundles no model and does not ship claude.exe).',
      'Data directory: %USERPROFILE%\\.loom (desktop.log, optional .env config, project and session archives).',
      '         See README.md for a .env example; only key names are reported, never values.',
      'Bundled: app/ (LOOM server and production node_modules, optional platform packages trimmed)',
      '      node/ (node.exe v' + process.versions.node + ' + LICENSE, MIT)',
      '      LOOM.ico (shortcut icon).',
      'Uninstall: delete the whole LOOM folder; data lives in %USERPROFILE%\\.loom and can be removed separately.',
      'Single instance: double-clicking again focuses the open window and does not start a second server.',
      'Exit: closing the window terminates node and its child processes (taskkill /T /F); leftover processes are cleaned up on the next start.',
      '',
    ].join('\r\n'),
    'utf8',
  );
  const parts = {
    exe: fs.statSync(path.join(PORTABLE_DIR, 'LOOM.exe')).size,
    app: dirSizeBytes(path.join(PORTABLE_DIR, 'app')),
    node: dirSizeBytes(path.join(PORTABLE_DIR, 'node')),
    total: dirSizeBytes(PORTABLE_DIR),
  };
  log(
    `portable dir: ${PORTABLE_DIR} (${mb(parts.total)}: LOOM.exe ${mb(parts.exe)}, app ${mb(parts.app)}, node ${mb(parts.node)}) assembled in ${((Date.now() - p0) / 1000).toFixed(1)}s`,
  );
  return { secs, exe, installer: null, portable: PORTABLE_DIR, parts, tauriTarget: path.join(TAURI_DIR, 'target') };
}

/**
 * Write portable README.txt, SHA256SUMS.txt and build-manifest.json with full
 * provenance: source commit, build command/time/duration, sizes and SHA-256 of
 * every delivered file (plus a single tree digest).
 */
function finalizePortable({ secs, parts, tauriTarget, totalSecs, stage }) {
  const conf = JSON.parse(fs.readFileSync(path.join(TAURI_DIR, 'tauri.conf.json'), 'utf8'));
  const git = getGitInfo();
  const finishedAt = new Date();
  const sha256 = {};
  for (const rel of [
    'LOOM.exe',
    'LOOM.ico',
    'app/bin/loom.js',
    'app/package.json',
    'app/package-lock.json',
    'app/src/agents/codex.js',
    'app/src/agents/claude-code.js',
    'app/src/web/public/index.html',
    'app/src/web/public/app.js',
    'node/node.exe',
    'node/LICENSE',
  ]) {
    const p = path.join(PORTABLE_DIR, rel);
    if (fs.existsSync(p)) sha256[rel] = sha256File(p);
  }

  const readme = [
    'LOOM portable (Windows x64)',
    'Version: ' + APP_VERSION,
    '',
    'Start: double-click LOOM.exe. No installation required.',
    'Requirements: Windows 10/11 x64 with the WebView2 Runtime installed (included in Win11; on Win10, install Microsoft Edge WebView2 Runtime if missing).',
    '     Claude Code and/or Codex CLI must be installed and signed in on this machine (LOOM bundles no model and does not ship claude.exe or codex; no agent is bundled).',
    'Data directory: %USERPROFILE%\\.loom (desktop.log, optional .env config, project and session archives).',
    '         See README.md for a .env example; only key names are reported, never values.',
    'Bundled: app/ (LOOM server and production node_modules, optional platform packages trimmed)',
    '      node/ (node.exe v' + process.versions.node + ' + LICENSE, MIT)',
    '      LOOM.ico (shortcut icon).',
    'Uninstall: delete the whole LOOM folder; data lives in %USERPROFILE%\\.loom and can be removed separately.',
    'Single instance: double-clicking again focuses the open window and does not start a second server.',
    'Exit: closing the window terminates node and its child processes (taskkill /T /F); leftover processes are cleaned up on the next start.',
    '',
    'Build provenance',
    '  Build command: ' + BUILD_COMMAND,
    '  Source commit: ' + (git.commit ?? '(unknown)') + ' (' + (git.branch ?? '?') + ')' + (git.dirty ? ' +dirty(' + git.dirtyFiles + ')' : ' clean'),
    '  Commit subject: ' + (git.subject ?? ''),
    '  Build started: ' + BUILD_STARTED_AT.toISOString() + ' (UTC) / ' + BUILD_STARTED_AT.toString(),
    '  Build finished: ' + finishedAt.toISOString() + ' (UTC)',
    '  Build duration: total ' + totalSecs.toFixed(1) + ' s (tauri ' + Number(secs).toFixed(1) + ' s, stage ' + (stage ?? '-') + ')',
    '  Size: total ' + parts.total + ' B (' + mb(parts.total) + ') = LOOM.exe ' + parts.exe + ' B + app ' + parts.app + ' B + node ' + parts.node + ' B',
    '  Key file SHA-256:',
    ...Object.entries(sha256).map(([k, v]) => `    ${v}  ${k}`),
    '  Full file list: SHA256SUMS.txt in this directory (lists every file except SHA256SUMS.txt itself and build-manifest.json).',
    '  File count and tree digest: build-manifest.json in this directory (a copy is also written one level up).',
    '',
  ].join('\r\n');
  fs.writeFileSync(path.join(PORTABLE_DIR, 'README.txt'), readme, 'utf8');

  // Full SHA-256 manifest of the delivered directory (sorted, POSIX separators).
  // Excludes the checksum file itself and build-manifest.json so the package is self-contained:
  // build-manifest.json is written both inside the portable directory and one level up.
  const SUMS_EXCLUDED = ['SHA256SUMS.txt', 'build-manifest.json'];
  const relFiles = listFilesRel(PORTABLE_DIR)
    .filter((rel) => !SUMS_EXCLUDED.includes(rel))
    .sort();
  const sums = [];
  const fileHashes = {};
  for (const rel of relFiles) {
    const hash = sha256File(path.join(PORTABLE_DIR, rel));
    fileHashes[rel] = hash;
    sums.push(`${hash}  ${rel}`);
  }
  const sumsText = `${sums.join('\n')}\n`;
  fs.writeFileSync(path.join(PORTABLE_DIR, 'SHA256SUMS.txt'), sumsText, 'utf8');
  const treeSha256 = crypto.createHash('sha256').update(sumsText, 'utf8').digest('hex');

  const manifest = {
    productName: conf.productName,
    version: APP_VERSION,
    identifier: conf.identifier,
    builtAt: finishedAt.toISOString(),
    buildStartedAt: BUILD_STARTED_AT.toISOString(),
    buildCommand: BUILD_COMMAND,
    buildDurationSecs: Number(totalSecs.toFixed(1)),
    tauriBuildSecs: Number(Number(secs).toFixed(1)),
    git,
    nodeVersion: process.versions.node,
    portableDir: PORTABLE_DIR,
    parts,
    fileCount: relFiles.length,
    sumsExcluded: SUMS_EXCLUDED,
    treeSha256,
    sha256,
    manifestFile: 'SHA256SUMS.txt',
    manifestPath: 'build-manifest.json',
  };
  const manifestText = JSON.stringify(manifest, null, 2);
  fs.writeFileSync(path.join(PORTABLE_DIR, 'build-manifest.json'), manifestText);
  fs.writeFileSync(path.join(PORTABLE_ROOT, 'build-manifest.json'), manifestText);
  return { manifest, fileHashes };
}

async function main() {
  const totalStart = Date.now();
  log(`version ${APP_VERSION} (from VERSION)`);
  syncVersionCopies();
  if (CLEAN) {
    log(`cleaning ${DIST_DIR}, ${PORTABLE_ROOT} and ${path.join(TAURI_DIR, 'target')}`);
    fs.rmSync(DIST_DIR, { recursive: true, force: true });
    fs.rmSync(PORTABLE_ROOT, { recursive: true, force: true });
    fs.rmSync(path.join(TAURI_DIR, 'target'), { recursive: true, force: true });
  }
  let stageInfo = null;
  if (!SKIP_STAGE) {
    stageInfo = stageApp();
    await stageNode();
  }
  let built = null;
  if (!SKIP_TAURI) {
    built = runTauriBuild();
  }
  const totalSecs = (Date.now() - totalStart) / 1000;
  if (built?.portable) {
    const { manifest } = finalizePortable({
      secs: built.secs,
      parts: built.parts,
      tauriTarget: built.tauriTarget,
      totalSecs,
      stage: stageInfo ? `${((stageInfo.totalBytes + 0) / (1024 * 1024)).toFixed(1)} MB app staged` : null,
    });
    log(`provenance: commit=${manifest.git.commit} branch=${manifest.git.branch} dirty=${manifest.git.dirty} treeSha256=${manifest.treeSha256}`);
    log(`SHA256SUMS.txt (${manifest.fileCount} files) + README.txt provenance + build-manifest.json written to ${PORTABLE_DIR} and ${PORTABLE_ROOT}`);
  }
  log(`total: ${totalSecs.toFixed(1)}s`);
}

main().catch((err) => fail(err?.stack || String(err)));
