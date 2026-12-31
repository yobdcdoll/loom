import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  getSettings,
  updateSettings,
  normalizeSettingsPatch,
  settingsFilePath,
  DEFAULT_SETTINGS,
  THEMES,
  SettingsStoreError,
} from '../src/settings.js';
import { createWebServer } from '../src/web/server.js';
import { makeTempDir } from './_helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

async function startServer(t, { dataDir, openDataDir } = {}) {
  const adapter = {
    id: 'claude-code',
    displayName: 'Claude Code (fake)',
    permissionProfiles: {
      default: { id: 'default', label: 'Edit files and run commands', description: 'd', isSandbox: false },
    },
    models: [{ value: null, displayName: 'Default model', isDefault: true }],
    detect: () => ({ available: true, version: '9.9.9' }),
  };
  const registry = {
    listAgents: () => [adapter],
    getAgent: (id) => (id === adapter.id ? adapter : null),
  };
  const app = createWebServer({ dataDir, agents: registry, ...(openDataDir ? { openDataDir } : {}) });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const port = app.server.address().port;
  const base = `http://127.0.0.1:${port}`;
  t.after(async () => {
    await app.shutdown();
  });
  return { base, app };
}

async function api(base, pathname, { method = 'GET', body } = {}) {
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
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

test('settings store: defaults when missing; atomic update; reads fresh; no temp files left', (t) => {
  const dataDir = makeTempDir(t, 'loom-settings-');
  assert.equal(DEFAULT_SETTINGS.theme, 'dark', 'theme defaults to dark per docs/ui-craft.md §2.2');
  assert.deepEqual(getSettings(dataDir), { ...DEFAULT_SETTINGS });
  assert.equal(fs.existsSync(settingsFilePath(dataDir)), false);

  const updated = updateSettings(dataDir, { theme: 'light' });
  assert.deepEqual(updated, { theme: 'light', defaultAgent: 'claude-code', defaultModel: null });
  const file = settingsFilePath(dataDir);
  assert.equal(fs.existsSync(file), true);
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(onDisk.theme, 'light');
  assert.equal(onDisk.version, 1);
  assert.deepEqual(
    fs.readdirSync(dataDir).filter((name) => name.includes('.tmp')),
    [],
    'atomic write leaves no temp files behind',
  );

  // Partial update keeps the other fields.
  const second = updateSettings(dataDir, { defaultModel: 'sonnet' });
  assert.deepEqual(second, { theme: 'light', defaultAgent: 'claude-code', defaultModel: 'sonnet' });
  // model:null clears back to the default.
  const third = updateSettings(dataDir, { defaultModel: null });
  assert.equal(third.defaultModel, null);
  // Reads always reflect the latest disk state.
  assert.deepEqual(getSettings(dataDir), third);
});

test('settings store: validation rejects bad theme / agent / model and unknown agents', (t) => {
  const dataDir = makeTempDir(t, 'loom-settings-');
  for (const badTheme of ['blue', '', null, 3]) {
    assert.throws(
      () => updateSettings(dataDir, { theme: badTheme }),
      (err) => err instanceof SettingsStoreError && err.code === 'INVALID_THEME',
    );
  }
  for (const badAgent of ['', '   ', null, 4]) {
    assert.throws(
      () => updateSettings(dataDir, { defaultAgent: badAgent }),
      (err) => err instanceof SettingsStoreError && err.code === 'INVALID_AGENT',
    );
  }
  assert.throws(
    () => updateSettings(dataDir, { defaultAgent: 'codex' }, { knownAgents: ['claude-code'] }),
    (err) => err instanceof SettingsStoreError && err.code === 'INVALID_AGENT',
  );
  for (const badModel of ['', '   ', 7]) {
    assert.throws(
      () => updateSettings(dataDir, { defaultModel: badModel }),
      (err) => err instanceof SettingsStoreError && err.code === 'INVALID_MODEL',
    );
  }
  assert.throws(
    () => updateSettings(dataDir, { defaultModel: 'x'.repeat(101) }),
    (err) => err instanceof SettingsStoreError && err.code === 'INVALID_MODEL',
  );
  assert.throws(
    () => updateSettings(dataDir, {}),
    (err) => err instanceof SettingsStoreError && err.code === 'INVALID_SETTINGS',
  );
  assert.throws(
    () => updateSettings(dataDir, { unknown: true }),
    (err) => err instanceof SettingsStoreError && err.code === 'INVALID_SETTINGS',
  );
  // Nothing was written by the rejected updates.
  assert.equal(fs.existsSync(settingsFilePath(dataDir)), false);
  assert.deepEqual(THEMES, ['system', 'dark', 'light']);
  assert.deepEqual(normalizeSettingsPatch({ theme: 'dark' }), { theme: 'dark' });
});

test('settings store: corrupt settings.json surfaces SETTINGS_STORE_CORRUPT and is never overwritten', (t) => {
  const dataDir = makeTempDir(t, 'loom-settings-');
  const file = settingsFilePath(dataDir);
  fs.writeFileSync(file, '{not json', 'utf8');
  assert.throws(
    () => getSettings(dataDir),
    (err) => err instanceof SettingsStoreError && err.code === 'SETTINGS_STORE_CORRUPT',
  );
  assert.equal(fs.readFileSync(file, 'utf8'), '{not json');

  fs.writeFileSync(file, JSON.stringify({ version: 1, theme: 'neon', defaultAgent: 'claude-code', defaultModel: null }));
  assert.throws(
    () => getSettings(dataDir),
    (err) => err instanceof SettingsStoreError && err.code === 'SETTINGS_STORE_CORRUPT',
  );
});

test('settings API: GET shape (theme/defaults/dataDir/version); PATCH validates and persists; new session reads defaults', async (t) => {
  const dataDir = makeTempDir(t, 'loom-settings-api-');
  const { base } = await startServer(t, { dataDir });

  const initial = await api(base, '/api/settings');
  assert.equal(initial.status, 200);
  assert.equal(initial.body.theme, 'dark');
  assert.equal(initial.body.defaultAgent, 'claude-code');
  assert.equal(initial.body.defaultModel, null);
  assert.equal(initial.body.dataDir, path.resolve(dataDir));
  assert.equal(initial.body.version, PKG_VERSION);
  assert.deepEqual(initial.body.defaults, { theme: 'dark', defaultAgent: 'claude-code', defaultModel: null });

  const patched = await api(base, '/api/settings', {
    method: 'PATCH',
    body: { theme: 'light', defaultModel: 'opus' },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.theme, 'light');
  assert.equal(patched.body.defaultModel, 'opus');
  assert.equal(patched.body.defaultAgent, 'claude-code');
  assert.deepEqual(getSettings(dataDir), { theme: 'light', defaultAgent: 'claude-code', defaultModel: 'opus' });

  // theme "system" and explicit null model are accepted.
  const second = await api(base, '/api/settings', {
    method: 'PATCH',
    body: { theme: 'system', defaultModel: null },
  });
  assert.equal(second.status, 200);
  assert.equal(second.body.theme, 'system');
  assert.equal(second.body.defaultModel, null);

  // Invalid values -> 400 with a code; stored settings unchanged.
  for (const [patch, code] of [
    [{ theme: 'neon' }, 'INVALID_THEME'],
    [{ defaultAgent: 'no-such-agent' }, 'INVALID_AGENT'],
    [{ defaultModel: '' }, 'INVALID_MODEL'],
    [{}, 'INVALID_SETTINGS'],
  ]) {
    const res = await api(base, '/api/settings', { method: 'PATCH', body: patch });
    assert.equal(res.status, 400, JSON.stringify(patch));
    assert.equal(res.body.code, code);
  }
  assert.deepEqual(getSettings(dataDir), { theme: 'system', defaultAgent: 'claude-code', defaultModel: null });
});

test('settings API: open-data-dir opens only the server dataDir (body path ignored) and reports failures', async (t) => {
  const dataDir = makeTempDir(t, 'loom-settings-open-');
  const calls = [];
  const { base } = await startServer(t, {
    dataDir,
    openDataDir: (dir) => {
      calls.push(dir);
      return 'fake-opener';
    },
  });

  const res = await api(base, '/api/settings/open-data-dir', {
    method: 'POST',
    body: { path: 'C:/Windows/System32', dataDir: 'C:/elsewhere' },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.opened, true);
  assert.equal(res.body.dataDir, path.resolve(dataDir));
  assert.deepEqual(calls, [path.resolve(dataDir)], 'only the server dataDir is opened');

  const failing = makeTempDir(t, 'loom-settings-open-fail-');
  const { base: base2 } = await startServer(t, {
    dataDir: failing,
    openDataDir: () => {
      throw new Error('no file manager');
    },
  });
  const res2 = await api(base2, '/api/settings/open-data-dir', { method: 'POST', body: {} });
  assert.equal(res2.status, 500);
  assert.equal(res2.body.code, 'OPEN_FAILED');
});

test('settings API: unknown settings routes / unsupported methods return 404 and do not write', async (t) => {
  const dataDir = makeTempDir(t, 'loom-settings-404-');
  const { base } = await startServer(t, { dataDir });
  const unknown = await api(base, '/api/settings/nope');
  assert.equal(unknown.status, 404);
  const wrongMethod = await api(base, '/api/settings', { method: 'POST', body: { theme: 'light' } });
  assert.equal(wrongMethod.status, 404);
  const openWrongMethod = await api(base, '/api/settings/open-data-dir', { method: 'GET' });
  assert.equal(openWrongMethod.status, 404);
  assert.equal(fs.existsSync(settingsFilePath(dataDir)), false, 'rejected requests must not create settings.json');
});

test('settings API: corrupt file on disk gives 500 and GET/PATCH do not silently reset it', async (t) => {
  const dataDir = makeTempDir(t, 'loom-settings-corrupt-');
  const file = settingsFilePath(dataDir);
  fs.writeFileSync(file, '{"version":1,"theme":', 'utf8');
  const { base } = await startServer(t, { dataDir });
  const get = await api(base, '/api/settings');
  assert.equal(get.status, 500);
  assert.equal(get.body.code, 'SETTINGS_STORE_CORRUPT');
  const patch = await api(base, '/api/settings', { method: 'PATCH', body: { theme: 'dark' } });
  assert.equal(patch.status, 500);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"version":1,"theme":');
});
