import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { selectAdapter } from '../src/agents/index.js';
import { resolveDefaultDataDir, DEFAULT_DATA_DIR, LEGACY_DATA_DIR } from '../src/runner.js';
import { initWorkspace, computeWorkspaceChanges } from '../src/workspace.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('rename compat: LOOM_* env vars take precedence, legacy BATON_* still accepted', () => {
  const isDirect = (a) => typeof a?.buildLaunch === 'function';
  const isSdk = (a) => typeof a?.runSession === 'function';
  assert.equal(isSdk(selectAdapter('claude-code', { env: {} })), true);
  assert.equal(isDirect(selectAdapter('claude-code', { env: { BATON_CLAUDE_IMPL: 'direct' } })), true);
  assert.equal(isDirect(selectAdapter('claude-code', { env: { BATON_CLAUDE_BIN: 'C:/x/claude.js' } })), true);
  assert.equal(isDirect(selectAdapter('claude-code', { env: { LOOM_CLAUDE_BIN: '', BATON_CLAUDE_BIN: 'C:/x/claude.js' } })), true);
  // LOOM_* wins over the legacy name.
  assert.equal(
    isSdk(selectAdapter('claude-code', { env: { LOOM_CLAUDE_IMPL: 'sdk', BATON_CLAUDE_IMPL: 'direct', BATON_CLAUDE_BIN: 'C:/x/claude.js' } })),
    true,
  );
  assert.equal(isDirect(selectAdapter('claude-code', { env: { LOOM_CLAUDE_IMPL: 'direct', BATON_CLAUDE_BIN: '' } })), true);
});

test('rename compat: default data dir is .loom; legacy .baton is reused only when .loom does not exist', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-datadir-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  assert.equal(resolveDefaultDataDir(base), DEFAULT_DATA_DIR);
  assert.equal(DEFAULT_DATA_DIR, '.loom');
  fs.mkdirSync(path.join(base, LEGACY_DATA_DIR));
  assert.equal(resolveDefaultDataDir(base), LEGACY_DATA_DIR);
  fs.mkdirSync(path.join(base, DEFAULT_DATA_DIR));
  assert.equal(resolveDefaultDataDir(base), DEFAULT_DATA_DIR);
});

test('rename compat: workspace manifest uses LOOM header; UI parser still accepts legacy BATON header', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-manifest-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const work = path.join(base, 'work');
  const dataDir = path.join(base, 'data');
  const runDir = path.join(base, 'run');
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(work, 'a.txt'), 'one\n', 'utf8');

  const ws = initWorkspace(work, { dataDir });
  fs.writeFileSync(path.join(work, 'a.txt'), 'two\n', 'utf8');
  computeWorkspaceChanges(ws, { runDir });
  const patch = fs.readFileSync(path.join(runDir, 'workspace.patch'), 'utf8');
  assert.match(patch, /^# LOOM workspace patch manifest/);

  const appSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/web/public/app.js'), 'utf8');
  const m = appSrc.match(/const isManifest = .*?\/\^# \(\?:LOOM\|BATON\) workspace patch manifest\/m/);
  assert.ok(m, 'app.js manifest parser must accept both LOOM and legacy BATON headers');
  const re = /^# (?:LOOM|BATON) workspace patch manifest/m;
  assert.ok(re.test('# BATON workspace patch manifest (non-git workspace; hash summary only)'));
  assert.ok(re.test(patch));
});

test('rename compat: app.js migrates legacy BATON storage keys to LOOM keys', () => {
  const appSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/web/public/app.js'), 'utf8');
  assert.match(appSrc, /baton\.expandedProjects/);
  assert.match(appSrc, /baton\.selectedProject/);
  assert.match(appSrc, /baton\.selectedSession/);
  assert.match(appSrc, /baton\.expandedTurns:/);
  assert.match(appSrc, /loom\.expandedProjects/);
});
