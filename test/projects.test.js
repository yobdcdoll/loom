import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  addProject,
  listProjects,
  getProject,
  updateProject,
  findProjectByDir,
  ProjectStoreError,
  PROJECTS_FILE_NAME,
} from '../src/projects.js';

function tempDir(t, prefix = 'baton-projects-') {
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

test('projects: add / get / list / find with defaultAgent defaulting to claude-code', (t) => {
  const dataDir = tempDir(t, 'baton-proj-data-');
  const projDir = tempDir(t, 'baton-proj-dir-');
  const projDir2 = tempDir(t, 'baton-proj-dir2-');

  const a = addProject(dataDir, { dir: projDir });
  const b = addProject(dataDir, { dir: projDir2, name: '  My Project  ', defaultAgent: 'claude-code' });
  assert.equal(a.defaultAgent, 'claude-code');
  assert.equal(b.name, 'My Project');
  assert.equal(b.defaultAgent, 'claude-code');

  assert.deepEqual(getProject(dataDir, a.id), a);
  assert.equal(getProject(dataDir, 'prj_missing'), null);
  assert.equal(getProject(dataDir, ''), null);

  const byDir = findProjectByDir(dataDir, projDir);
  assert.equal(byDir.id, a.id);
  assert.equal(findProjectByDir(dataDir, tempDir(t, 'baton-other-')), null);

  const list = listProjects(dataDir);
  assert.equal(list.length, 2);
  assert.deepEqual(new Set(list.map((p) => p.id)), new Set([a.id, b.id]));

  // Returned objects are copies: mutating them does not affect the store.
  list[0].name = 'mutated';
  const again = listProjects(dataDir).find((p) => p.id === list[0].id);
  assert.notEqual(again.name, 'mutated');

  // Store file shape.
  const store = JSON.parse(fs.readFileSync(path.join(dataDir, PROJECTS_FILE_NAME), 'utf8'));
  assert.equal(store.version, 1);
  assert.equal(store.projects.length, 2);
  assert.deepEqual(Object.keys(store.projects[0]).sort(), ['createdAt', 'defaultAgent', 'dir', 'id', 'name', 'updatedAt']);
  // No leftover temp files.
  assert.deepEqual(fs.readdirSync(dataDir), [PROJECTS_FILE_NAME]);
});

test('projects: duplicate dirs are rejected (case-insensitive on win32) and dir layout is lexical', (t) => {
  const dataDir = tempDir(t, 'baton-proj-data-');
  const projDir = tempDir(t, 'baton-proj-dir-');
  const first = addProject(dataDir, { dir: projDir });

  assert.throws(
    () => addProject(dataDir, { dir: projDir }),
    (err) => err instanceof ProjectStoreError && err.code === 'PROJECT_EXISTS' && err.existingId === first.id,
  );
  assert.throws(
    () => addProject(dataDir, { dir: `${projDir}${path.sep}` }),
    (err) => err.code === 'PROJECT_EXISTS' && err.existingId === first.id,
  );
  if (process.platform === 'win32') {
    assert.throws(
      () => addProject(dataDir, { dir: projDir.toUpperCase() }),
      (err) => err.code === 'PROJECT_EXISTS' && err.existingId === first.id,
    );
  }
  // A nested directory is a different project.
  const nested = path.join(projDir, 'nested');
  fs.mkdirSync(nested);
  const second = addProject(dataDir, { dir: nested });
  assert.notEqual(second.id, first.id);
});

test('projects: invalid dirs and bad inputs are rejected with typed errors', (t) => {
  const dataDir = tempDir(t, 'baton-proj-data-');
  const projDir = tempDir(t, 'baton-proj-dir-');
  const filePath = path.join(projDir, 'a-file.txt');
  fs.writeFileSync(filePath, 'x');

  assert.throws(
    () => addProject(dataDir, { dir: path.join(projDir, 'does-not-exist') }),
    (err) => err instanceof ProjectStoreError && err.code === 'PROJECT_DIR_INVALID',
  );
  assert.throws(() => addProject(dataDir, { dir: filePath }), (err) => err.code === 'PROJECT_DIR_INVALID');
  assert.throws(() => addProject(dataDir, { dir: '' }), (err) => err.code === 'PROJECT_DIR_INVALID');
  assert.throws(() => addProject(dataDir, { dir: projDir, defaultAgent: '' }), TypeError);
  assert.throws(() => addProject(dataDir, { dir: projDir, defaultAgent: 7 }), TypeError);
  assert.throws(() => addProject('', { dir: projDir }), TypeError);
  assert.throws(() => addProject(dataDir, null), TypeError);
  // Nothing was written.
  assert.equal(fs.existsSync(path.join(dataDir, PROJECTS_FILE_NAME)), false);
});

test('projects: updateProject changes name/defaultAgent/dir and rejects duplicates/unknown ids', (t) => {
  const dataDir = tempDir(t, 'baton-proj-data-');
  const d1 = tempDir(t, 'baton-proj-dir-');
  const d2 = tempDir(t, 'baton-proj-dir-');
  const p1 = addProject(dataDir, { dir: d1 });
  const p2 = addProject(dataDir, { dir: d2 });

  const renamed = updateProject(dataDir, p1.id, { name: 'Renamed', defaultAgent: 'claude-code' });
  assert.equal(renamed.name, 'Renamed');
  assert.equal(renamed.defaultAgent, 'claude-code');
  assert.equal(renamed.dir, p1.dir);
  assert.ok(renamed.updatedAt >= p1.updatedAt);

  assert.throws(
    () => updateProject(dataDir, p1.id, { dir: d2 }),
    (err) => err.code === 'PROJECT_EXISTS' && err.existingId === p2.id,
  );
  assert.throws(
    () => updateProject(dataDir, 'prj_nope', { name: 'x' }),
    (err) => err.code === 'PROJECT_NOT_FOUND' && err.projectId === 'prj_nope',
  );
  assert.throws(() => updateProject(dataDir, p1.id, { defaultAgent: '  ' }), TypeError);

  const movedDir = tempDir(t, 'baton-proj-moved-');
  const moved = updateProject(dataDir, p1.id, { dir: movedDir });
  assert.equal(moved.dir, path.resolve(movedDir));
  assert.equal(findProjectByDir(dataDir, movedDir).id, p1.id);
});

test('projects: ordering is updatedAt DESC, createdAt DESC, id ASC (newest activity first)', (t) => {
  const dataDir = tempDir(t, 'baton-proj-data-');
  const d1 = tempDir(t, 'baton-proj-dir-');
  const d2 = tempDir(t, 'baton-proj-dir-');
  const d3 = tempDir(t, 'baton-proj-dir-');
  const store = {
    version: 1,
    projects: [
      { id: 'prj_b', name: 'b', dir: d1, defaultAgent: 'claude-code', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z' },
      { id: 'prj_a', name: 'a', dir: d2, defaultAgent: 'claude-code', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z' },
      { id: 'prj_c', name: 'c', dir: d3, defaultAgent: 'claude-code', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-03T00:00:00.000Z' },
    ],
  };
  fs.writeFileSync(path.join(dataDir, PROJECTS_FILE_NAME), JSON.stringify(store));
  assert.deepEqual(listProjects(dataDir).map((p) => p.id), ['prj_c', 'prj_a', 'prj_b']);
});

test('projects: legacy stored entries without defaultAgent normalize to claude-code', (t) => {
  const dataDir = tempDir(t, 'baton-proj-data-');
  const d1 = tempDir(t, 'baton-proj-dir-');
  const store = {
    version: 1,
    projects: [
      { id: 'prj_old', name: 'old', dir: d1, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    ],
  };
  fs.writeFileSync(path.join(dataDir, PROJECTS_FILE_NAME), JSON.stringify(store));
  const list = listProjects(dataDir);
  assert.equal(list.length, 1);
  assert.equal(list[0].defaultAgent, 'claude-code');
});

test('projects: corrupt stores throw PROJECT_STORE_CORRUPT and are never overwritten', (t) => {
  const dataDir = tempDir(t, 'baton-proj-data-');
  const goodDir = tempDir(t, 'baton-proj-dir-');
  const file = path.join(dataDir, PROJECTS_FILE_NAME);
  const badPayloads = [
    'not json at all',
    '[]',
    JSON.stringify({ version: 2, projects: [] }),
    JSON.stringify({ version: 1, projects: 'nope' }),
    JSON.stringify({ version: 1, projects: [{ id: 'prj_1' }] }),
    JSON.stringify({
      version: 1,
      projects: [{ id: 'prj_1', name: 'x', dir: goodDir, defaultAgent: 42, createdAt: 'a', updatedAt: 'b' }],
    }),
  ];
  for (const payload of badPayloads) {
    fs.writeFileSync(file, payload);
    assert.throws(
      () => listProjects(dataDir),
      (err) => err instanceof ProjectStoreError && err.code === 'PROJECT_STORE_CORRUPT',
      `payload should be corrupt: ${payload}`,
    );
    assert.throws(
      () => addProject(dataDir, { dir: goodDir }),
      (err) => err.code === 'PROJECT_STORE_CORRUPT',
    );
    assert.equal(fs.readFileSync(file, 'utf8'), payload, 'corrupt file must not be overwritten');
  }
});
