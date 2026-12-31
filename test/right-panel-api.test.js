import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createWebServer } from '../src/web/server.js';
import { makeTempDir } from './_helpers.js';
import {
  MAX_PREVIEW_BYTES,
  MAX_LIST_FILES,
  readProjectFile,
  listProjectFiles,
  FileAccessError,
} from '../src/files.js';
import { parseUnifiedPatch, parsePatchFiles, buildSessionChanges } from '../src/changes.js';

const SESSION_ID = 'ses_20261231120000_rp1';
const RUN_ID = 'run_20261231120001_aaaaaaaa';
const MANIFEST_SESSION_ID = 'ses_20261231120000_rp2';
const MANIFEST_RUN_ID = 'run_20261231120001_bbbbbbbb';
const FALLBACK_SESSION_ID = 'ses_20261231120000_rp3';
const FALLBACK_RUN_ID = 'run_20261231120001_cccccccc';
const PROJECT_ID = 'prj_20261231120000_rp1';
const MANIFEST_PROJECT_ID = 'prj_20261231120000_rp2';
const FALLBACK_PROJECT_ID = 'prj_20261231120000_rp3';
const OUTSIDE_SENTINEL = 'OUTSIDE_SECRET_SENTINEL_9f3a';
const IGNORED_SENTINEL = 'IGNORED_SECRET_SENTINEL_5c2e';

const PATCH_TEXT = [
  'diff --git a/src/app.js b/src/app.js',
  'index 1111111..2222222 100644',
  '--- a/src/app.js',
  '+++ b/src/app.js',
  '@@ -1,3 +1,4 @@ function demo',
  ' line1',
  '-old line',
  '+new line',
  '+added line',
  ' line3',
  'diff --git a/docs/new.md b/docs/new.md',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/docs/new.md',
  '@@ -0,0 +1,2 @@',
  '+# New doc',
  '+hello',
  '',
].join('\n');

function envelope(runId, seq, type, payload) {
  return { v: 1, seq, ts: new Date(Date.UTC(2026, 11, 31, 12, 0, seq)).toISOString(), runId, type, payload };
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function writeRun(dataDir, runId, { events, patch = null, meta = {} }) {
  const dir = path.join(dataDir, 'runs', runId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'events.jsonl'), `${events.map((e) => JSON.stringify(e)).join('\n')}\n`, 'utf8');
  writeJson(path.join(dir, 'meta.json'), { runId, ...meta });
  if (patch !== null) fs.writeFileSync(path.join(dir, 'workspace.patch'), patch, 'utf8');
}

function runEvents(runId, { projectId, projectDir, sessionId, filesChanged, goal = 'Fix app' }) {
  return [
    envelope(runId, 1, 'run.queued', {
      task: { goal, agent: { id: 'claude-code' }, permission: 'default' },
      workspace: { dir: projectDir },
      projectId,
      sessionId,
      turnIndex: 1,
    }),
    envelope(runId, 2, 'run.started', {}),
    envelope(runId, 3, 'agent.launched', { agent: { id: 'claude-code', version: '1.0.0' }, permission: 'default' }),
    envelope(runId, 4, 'workspace.changed', {
      files: filesChanged,
      patchSha256: 'e'.repeat(64),
      headBefore: null,
      headAfter: null,
    }),
    envelope(runId, 5, 'run.finished', { finalText: 'Done', exitCode: 0 }),
  ];
}

function tryLinkDir(target, linkPath) {
  try {
    fs.symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
    return true;
  } catch {
    return false;
  }
}

function tryLinkFile(target, linkPath) {
  try {
    fs.symlinkSync(target, linkPath, 'file');
    return true;
  } catch {
    return false;
  }
}

function buildFixture(t) {
  const projectDir = makeTempDir(t, 'loom-rp-project-');
  const parent = path.dirname(projectDir);
  const outsideDir = path.join(parent, 'outside');
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(outsideDir, 'secret.txt'), `${OUTSIDE_SENTINEL}\n`, 'utf8');

  fs.mkdirSync(path.join(projectDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, '.git'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'node_modules', 'pkg'), { recursive: true });

  fs.writeFileSync(
    path.join(projectDir, 'README.md'),
    '# Demo\n\nHello **world**.\n\n![diagram](assets/arch.png)\n\n[Guide](docs/guide.md)\n\n<script>alert(1)</script>\n',
    'utf8',
  );
  fs.writeFileSync(path.join(projectDir, 'src', 'app.js'), 'line1\nnew line\nadded line\nline3\n', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'docs', 'guide.md'), '# Guide\n\nSome docs.\n', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'docs', 'new.md'), '# New doc\nhello\n', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'empty.txt'), '', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'bom.txt'), Buffer.from('\uFEFFhello\r\nworld\r\n', 'utf8'));
  fs.writeFileSync(path.join(projectDir, 'no-newline.txt'), 'abc', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'exact-1mib.txt'), 'a'.repeat(MAX_PREVIEW_BYTES), 'utf8');
  fs.writeFileSync(path.join(projectDir, 'too-large.txt'), 'a'.repeat(MAX_PREVIEW_BYTES + 1), 'utf8');
  fs.writeFileSync(path.join(projectDir, 'binary.bin'), Buffer.from([0x61, 0x00, 0x62, 0x00]));
  fs.writeFileSync(
    path.join(projectDir, 'image.png'),
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]),
  );
  fs.writeFileSync(path.join(projectDir, 'invalid-utf8.txt'), Buffer.from([0xff, 0xfe, 0xfd]));
  fs.writeFileSync(path.join(projectDir, '.git', 'config'), '[core]\n', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'assets', 'arch.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]));

  // F4-02: .gitignore fixture (root + nested) with ignored sensitive files.
  fs.writeFileSync(
    path.join(projectDir, '.gitignore'),
    ['# ignore rules for the right panel fixture', 'ignored-secret.env', '*.log', '!keep.log', 'secret/', '/rootonly', '**/tmp/**', ''].join('\n'),
    'utf8',
  );
  fs.writeFileSync(path.join(projectDir, 'ignored-secret.env'), `${IGNORED_SENTINEL}=1\n`, 'utf8');
  fs.writeFileSync(path.join(projectDir, 'app.log'), 'log line\n', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'keep.log'), 'keep line\n', 'utf8');
  fs.mkdirSync(path.join(projectDir, 'secret'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'secret', 'token.txt'), 'secret token\n', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'secret', 'big.txt'), 'a'.repeat(MAX_PREVIEW_BYTES + 1), 'utf8');
  fs.writeFileSync(path.join(projectDir, 'secret', 'blob.bin'), Buffer.from([0x61, 0x00, 0x62]));
  fs.writeFileSync(path.join(projectDir, 'rootonly'), 'root only\n', 'utf8');
  fs.mkdirSync(path.join(projectDir, 'sub', 'tmp'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'sub', 'rootonly'), 'not root\n', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'sub', 'tmp', 'cache.txt'), 'cache\n', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'docs', '.gitignore'), 'draft.md\n', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'docs', 'draft.md'), '# Draft\n', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'docs', 'keep.md'), '# Keep\n', 'utf8');
  const insideIgnoredLink = path.join(projectDir, 'link-to-ignored.env');
  const linkedIgnored = tryLinkFile(path.join(projectDir, 'ignored-secret.env'), insideIgnoredLink);

  const escapeLink = path.join(projectDir, 'escape-link');
  const linkedDir = tryLinkDir(outsideDir, escapeLink);
  const outsideFileLink = path.join(projectDir, 'escape-file.txt');
  const linkedFile = tryLinkFile(path.join(outsideDir, 'secret.txt'), outsideFileLink);
  const insideLink = path.join(projectDir, 'inside-link.txt');
  const linkedInside = tryLinkFile(path.join(projectDir, 'README.md'), insideLink);

  const manifestProjectDir = path.join(parent, 'manifest-project');
  fs.mkdirSync(manifestProjectDir, { recursive: true });
  fs.writeFileSync(path.join(manifestProjectDir, 'notes.txt'), 'hello\n', 'utf8');
  const fallbackProjectDir = path.join(parent, 'fallback-project');
  fs.mkdirSync(fallbackProjectDir, { recursive: true });
  fs.writeFileSync(path.join(fallbackProjectDir, 'only.txt'), 'only\n', 'utf8');

  const manifestPatch = [
    '# LOOM workspace patch manifest (non-git workspace; hash summary only)',
    'diff --git a/notes.txt b/notes.txt',
    'change: added',
    'sha256Before: null',
    'sha256After: ' + 'a'.repeat(64),
    '',
  ].join('\n');

  const dataDir = path.join(parent, 'data');
  writeJson(path.join(dataDir, 'projects.json'), {
    version: 1,
    projects: [
      { id: PROJECT_ID, name: 'Demo Project', dir: projectDir, defaultAgent: 'claude-code', createdAt: '2026-12-31T12:00:00.000Z', updatedAt: '2026-12-31T12:00:00.000Z' },
      { id: MANIFEST_PROJECT_ID, name: 'Manifest Project', dir: manifestProjectDir, defaultAgent: 'claude-code', createdAt: '2026-12-31T12:00:00.000Z', updatedAt: '2026-12-31T12:00:00.000Z' },
      { id: FALLBACK_PROJECT_ID, name: 'Fallback Project', dir: fallbackProjectDir, defaultAgent: 'claude-code', createdAt: '2026-12-31T12:00:00.000Z', updatedAt: '2026-12-31T12:00:00.000Z' },
    ],
  });
  writeJson(path.join(dataDir, 'sessions.json'), {
    version: 1,
    sessions: [
      {
        id: SESSION_ID,
        projectId: PROJECT_ID,
        title: 'Right panel fixture',
        agent: 'claude-code',
        permission: 'default',
        model: 'sonnet',
        claudeSessionId: '11111111-1111-4111-8111-111111111111',
        createdAt: '2026-12-31T12:00:00.000Z',
        updatedAt: '2026-12-31T12:00:10.000Z',
        turnCount: 1,
        lastStatus: 'succeeded',
        runs: [RUN_ID],
      },
      {
        id: MANIFEST_SESSION_ID,
        projectId: MANIFEST_PROJECT_ID,
        title: 'Manifest session',
        agent: 'claude-code',
        permission: 'default',
        model: null,
        claudeSessionId: null,
        createdAt: '2026-12-31T12:00:00.000Z',
        updatedAt: '2026-12-31T12:00:10.000Z',
        turnCount: 1,
        lastStatus: 'succeeded',
        runs: [MANIFEST_RUN_ID],
      },
      {
        id: FALLBACK_SESSION_ID,
        projectId: FALLBACK_PROJECT_ID,
        title: 'Fallback session',
        agent: 'claude-code',
        permission: 'default',
        model: null,
        claudeSessionId: null,
        createdAt: '2026-12-31T12:00:00.000Z',
        updatedAt: '2026-12-31T12:00:10.000Z',
        turnCount: 1,
        lastStatus: 'succeeded',
        runs: [FALLBACK_RUN_ID],
      },
    ],
  });

  const mainFiles = [
    { path: 'src/app.js', change: 'modified', sha256Before: 'b'.repeat(64), sha256After: 'c'.repeat(64) },
    { path: 'docs/new.md', change: 'added', sha256Before: null, sha256After: 'd'.repeat(64) },
  ];
  writeRun(dataDir, RUN_ID, {
    events: runEvents(RUN_ID, {
      projectId: PROJECT_ID,
      projectDir,
      sessionId: SESSION_ID,
      filesChanged: mainFiles,
    }),
    patch: PATCH_TEXT,
    meta: { projectId: PROJECT_ID, sessionId: SESSION_ID, turnIndex: 1, workspace: { dir: projectDir } },
  });

  writeRun(dataDir, MANIFEST_RUN_ID, {
    events: runEvents(MANIFEST_RUN_ID, {
      projectId: MANIFEST_PROJECT_ID,
      projectDir: manifestProjectDir,
      sessionId: MANIFEST_SESSION_ID,
      filesChanged: [{ path: 'notes.txt', change: 'added', sha256Before: null, sha256After: 'a'.repeat(64) }],
    }),
    patch: manifestPatch,
    meta: { projectId: MANIFEST_PROJECT_ID, sessionId: MANIFEST_SESSION_ID, turnIndex: 1, workspace: { dir: manifestProjectDir } },
  });

  writeRun(dataDir, FALLBACK_RUN_ID, {
    events: runEvents(FALLBACK_RUN_ID, {
      projectId: FALLBACK_PROJECT_ID,
      projectDir: fallbackProjectDir,
      sessionId: FALLBACK_SESSION_ID,
      filesChanged: [{ path: 'only.txt', change: 'added', sha256Before: null, sha256After: 'f'.repeat(64) }],
    }),
    patch: null,
    meta: { projectId: FALLBACK_PROJECT_ID, sessionId: FALLBACK_SESSION_ID, turnIndex: 1, workspace: { dir: fallbackProjectDir } },
  });

  return {
    projectDir,
    outsideDir,
    escapeLink: linkedDir ? escapeLink : null,
    outsideFileLink: linkedFile ? outsideFileLink : null,
    insideLink: linkedInside ? insideLink : null,
    insideIgnoredLink: linkedIgnored ? insideIgnoredLink : null,
    dataDir,
  };
}

async function startServer(t, dataDir) {
  const registry = {
    listAgents: () => [],
    getAgent: () => null,
  };
  const app = createWebServer({ dataDir, agents: registry });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => {
    try {
      await app.shutdown();
    } catch {
      /* ignore */
    }
  });
  return { base, app };
}

async function api(base, pathname, { method = 'GET', raw = false } = {}) {
  const res = await fetch(`${base}${pathname}`, { method });
  const text = await res.text();
  let body = null;
  if (!raw) {
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
  }
  return { status: res.status, body, text, headers: res.headers };
}

test('right panel file API: read text, BOM/CRLF, empty, 1 MiB boundary, binary, errors, methods', async (t) => {
  const fx = buildFixture(t);
  const { base } = await startServer(t, fx.dataDir);
  const fileUrl = (p) => `/api/sessions/${SESSION_ID}/file?path=${encodeURIComponent(p)}`;

  // Happy path: UTF-8 text with metadata.
  const readme = await api(base, fileUrl('README.md'));
  assert.equal(readme.status, 200);
  assert.equal(readme.body.path, 'README.md');
  assert.equal(readme.body.encoding, 'utf-8');
  assert.equal(readme.body.truncated, false);
  assert.equal(readme.body.binary, false);
  assert.ok(readme.body.content.includes('# Demo'));
  assert.ok(readme.body.content.includes('![diagram](assets/arch.png)'));
  assert.equal(readme.body.size, fs.statSync(path.join(fx.projectDir, 'README.md')).size);
  assert.ok(readme.body.lineCount > 0);
  assert.equal(readme.headers.get('access-control-allow-origin'), null);

  // BOM stripped, CRLF normalized.
  const bom = await api(base, fileUrl('bom.txt'));
  assert.equal(bom.status, 200);
  assert.equal(bom.body.content, 'hello\nworld\n');
  assert.equal(bom.body.crlf, true);
  assert.equal(bom.body.lineCount, 2);

  // Empty file.
  const empty = await api(base, fileUrl('empty.txt'));
  assert.equal(empty.status, 200);
  assert.equal(empty.body.content, '');
  assert.equal(empty.body.lineCount, 0);
  assert.equal(empty.body.size, 0);

  // No trailing newline.
  const noNl = await api(base, fileUrl('no-newline.txt'));
  assert.equal(noNl.status, 200);
  assert.equal(noNl.body.content, 'abc');
  assert.equal(noNl.body.lineCount, 1);

  // Exactly 1 MiB is allowed; 1 MiB + 1 is rejected with 413 FILE_TOO_LARGE.
  const exact = await api(base, fileUrl('exact-1mib.txt'));
  assert.equal(exact.status, 200);
  assert.equal(exact.body.size, MAX_PREVIEW_BYTES);
  assert.equal(exact.body.content.length, MAX_PREVIEW_BYTES);
  assert.equal(exact.body.truncated, false);
  const tooLarge = await api(base, fileUrl('too-large.txt'));
  assert.equal(tooLarge.status, 413);
  assert.equal(tooLarge.body.code, 'FILE_TOO_LARGE');
  assert.equal(tooLarge.body.size, MAX_PREVIEW_BYTES + 1);
  assert.equal(tooLarge.body.limit, MAX_PREVIEW_BYTES);
  assert.equal(tooLarge.body.content, undefined);
  assert.ok(!tooLarge.text.includes('aaaa'));

  // Binary / NUL / PNG / invalid UTF-8 -> 415 BINARY_FILE without content.
  for (const name of ['binary.bin', 'image.png', 'invalid-utf8.txt']) {
    const res = await api(base, fileUrl(name));
    assert.equal(res.status, 415, `${name} should be rejected as binary`);
    assert.equal(res.body.code, 'BINARY_FILE');
    assert.equal(res.body.content, undefined);
    assert.equal(res.body.path, name);
    assert.ok(!res.text.includes('line1'));
  }

  // Missing file / directory / missing path / missing session.
  const missing = await api(base, fileUrl('src/nope.js'));
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, 'PATH_NOT_FOUND');
  const dir = await api(base, fileUrl('src'));
  assert.equal(dir.status, 400);
  assert.equal(dir.body.code, 'IS_DIRECTORY');
  const noPath = await api(base, `/api/sessions/${SESSION_ID}/file`);
  assert.equal(noPath.status, 400);
  assert.equal(noPath.body.code, 'INVALID_PATH');
  const blankPath = await api(base, `/api/sessions/${SESSION_ID}/file?path=%20`);
  assert.equal(blankPath.status, 400);
  assert.equal(blankPath.body.code, 'INVALID_PATH');
  const noSession = await api(base, `/api/sessions/ses_20261231120000_missing/file?path=README.md`);
  assert.equal(noSession.status, 404);
  assert.equal(noSession.body.code, 'SESSION_NOT_FOUND');

  // Only GET is allowed.
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    const res = await api(base, fileUrl('README.md'), { method });
    assert.equal(res.status, 405, `${method} should be 405`);
    assert.equal(res.body.code, 'METHOD_NOT_ALLOWED');
  }
});

test('right panel file API: traversal, absolute, UNC, encoded and symlink escape matrix', async (t) => {
  const fx = buildFixture(t);
  const { base } = await startServer(t, fx.dataDir);
  const raw = (query) => api(base, `/api/sessions/${SESSION_ID}/file?${query}`);

  const encoded = encodeURIComponent('../outside/secret.txt');
  const cases = [
    ['dotdot slash', `path=${encoded}`],
    ['dotdot encoded dots', 'path=%2e%2e%2foutside%2fsecret.txt'],
    ['dotdot uppercase encoded', 'path=%2E%2E%2Foutside%2Fsecret.txt'],
    ['double encoded', 'path=%252e%252e%252foutside%252fsecret.txt'],
    ['nested traversal', `path=${encodeURIComponent('src/../../outside/secret.txt')}`],
    ['backslash traversal', `path=${encodeURIComponent('..\\outside\\secret.txt')}`],
    ['absolute windows backslash', `path=${encodeURIComponent('C:\\Windows\\win.ini')}`],
    ['absolute windows slash', `path=${encodeURIComponent('C:/Windows/win.ini')}`],
    ['drive relative', `path=${encodeURIComponent('C:secret.txt')}`],
    ['posix absolute', `path=${encodeURIComponent('/etc/passwd')}`],
    ['unc backslash', `path=${encodeURIComponent('\\\\server\\share\\secret.txt')}`],
    ['unc slash', `path=${encodeURIComponent('//server/share/secret.txt')}`],
    ['nul byte', 'path=src%2Fapp.js%00.txt'],
    ['dot segment', `path=${encodeURIComponent('./README.md')}`],
    ['only dots', `path=${encodeURIComponent('../..')}`],
    ['colon in name', `path=${encodeURIComponent('src/app.js:stream')}`],
  ];

  for (const [label, query] of cases) {
    const res = await raw(query);
    assert.ok([400, 403].includes(res.status), `${label}: expected 400/403, got ${res.status}`);
    assert.ok(['INVALID_PATH', 'OUTSIDE_PROJECT'].includes(res.body?.code), `${label}: unexpected code ${res.body?.code}`);
    assert.ok(!res.text.includes(OUTSIDE_SENTINEL), `${label}: must not leak outside content`);
    assert.ok(!res.text.includes('root:'), `${label}: must not leak system files`);
  }

  // Directory junction/symlink pointing outside -> realpath rejected with 403 OUTSIDE_PROJECT.
  if (fx.escapeLink) {
    const res = await api(base, `/api/sessions/${SESSION_ID}/file?path=${encodeURIComponent('escape-link/secret.txt')}`);
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'OUTSIDE_PROJECT');
    assert.ok(!res.text.includes(OUTSIDE_SENTINEL));
    const listing = await api(base, `/api/sessions/${SESSION_ID}/files`);
    assert.equal(listing.status, 200);
    assert.ok(!listing.text.includes('escape-link'), 'symlinked directories are skipped in listings');
    assert.ok(!listing.text.includes(OUTSIDE_SENTINEL));
  }

  // File symlink pointing outside (when the platform allows creating it).
  if (fx.outsideFileLink) {
    const res = await api(base, `/api/sessions/${SESSION_ID}/file?path=${encodeURIComponent('escape-file.txt')}`);
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'OUTSIDE_PROJECT');
    assert.ok(!res.text.includes(OUTSIDE_SENTINEL));
  }

  // Symlink inside the project -> inside target is allowed.
  if (fx.insideLink) {
    const res = await api(base, `/api/sessions/${SESSION_ID}/file?path=inside-link.txt`);
    assert.equal(res.status, 200);
    assert.ok(res.body.content.includes('# Demo'));
  }

  // The outside file is still unreadable through any path variant.
  const sibling = await api(base, `/api/sessions/${SESSION_ID}/file?path=${encodeURIComponent('../outside/secret.txt')}`);
  assert.equal(sibling.status, 400);
  assert.ok(!sibling.text.includes(OUTSIDE_SENTINEL));
});

test('right panel files API: bounded listing, ignored dirs, changed annotations', async (t) => {
  const fx = buildFixture(t);
  const { base } = await startServer(t, fx.dataDir);

  const res = await api(base, `/api/sessions/${SESSION_ID}/files`);
  assert.equal(res.status, 200);
  assert.equal(res.body.sessionId, SESSION_ID);
  assert.equal(res.body.projectId, PROJECT_ID);
  assert.equal(res.body.limit, MAX_LIST_FILES);
  assert.equal(res.body.truncated, false);
  const byPath = new Map(res.body.files.map((f) => [f.path, f]));
  assert.ok(byPath.has('README.md'));
  assert.ok(byPath.has('src/app.js'));
  assert.ok(byPath.has('docs/new.md'));
  assert.ok(!byPath.has('.git/config'), '.git must be skipped');
  assert.ok(!byPath.has('node_modules/pkg/index.js'), 'node_modules must be skipped');
  assert.ok(![...byPath.keys()].some((p) => p.startsWith('escape-link')), 'symlinks must be skipped');
  assert.equal(byPath.get('src/app.js').changed, true);
  assert.equal(byPath.get('src/app.js').change, 'modified');
  assert.equal(byPath.get('docs/new.md').changed, true);
  assert.equal(byPath.get('docs/new.md').change, 'added');
  assert.equal(byPath.get('README.md').changed, false);
  assert.equal(byPath.get('README.md').change, null);
  assert.equal(typeof byPath.get('README.md').size, 'number');
  assert.equal(byPath.get('README.md').type, 'file');
  assert.ok(Array.isArray(res.body.changed));
  assert.ok(res.body.changed.some((c) => c.path === 'src/app.js' && c.change === 'modified'));

  // Bounded listing via the module directly.
  const limited = listProjectFiles({ projectDir: fx.projectDir, limit: 3 });
  assert.equal(limited.count, 3);
  assert.equal(limited.truncated, true);
  assert.equal(limited.limit, 3);
  const clamped = listProjectFiles({ projectDir: fx.projectDir, limit: 999999 });
  assert.equal(clamped.limit, MAX_LIST_FILES);
  assert.equal(clamped.truncated, false);

  // Non-GET / missing session.
  const post = await api(base, `/api/sessions/${SESSION_ID}/files`, { method: 'POST' });
  assert.equal(post.status, 405);
  assert.equal(post.body.code, 'METHOD_NOT_ALLOWED');
  const missing = await api(base, '/api/sessions/ses_20261231120000_missing/files');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, 'SESSION_NOT_FOUND');
});

test('right panel changes API: unified diff parse, totals, turn scope, non-git manifest, fallback', async (t) => {
  const fx = buildFixture(t);
  const { base } = await startServer(t, fx.dataDir);

  const session = await api(base, `/api/sessions/${SESSION_ID}/changes`);
  assert.equal(session.status, 200);
  assert.equal(session.body.scope, 'session');
  assert.equal(session.body.base, 'session-start');
  assert.equal(session.body.manifestOnly, false);
  assert.equal(session.body.sessionId, SESSION_ID);
  assert.ok(session.body.patch.includes('diff --git a/src/app.js b/src/app.js'));
  assert.equal(session.body.totals.files, 2);
  assert.equal(session.body.totals.additions, 4);
  assert.equal(session.body.totals.deletions, 1);
  const app = session.body.files.find((f) => f.path === 'src/app.js');
  assert.equal(app.change, 'modified');
  assert.equal(app.status, 'modified');
  assert.equal(app.additions, 2);
  assert.equal(app.deletions, 1);
  assert.equal(app.binary, false);
  assert.equal(app.manifest, false);
  assert.equal(app.hunks.length, 1);
  assert.equal(app.hunks[0].header, '@@ -1,3 +1,4 @@ function demo');
  assert.deepEqual(
    app.hunks[0].lines.map((l) => [l.type, l.oldNo, l.newNo, l.text]),
    [
      ['context', 1, 1, 'line1'],
      ['del', 2, null, 'old line'],
      ['add', null, 2, 'new line'],
      ['add', null, 3, 'added line'],
      ['context', 3, 4, 'line3'],
    ],
  );
  const added = session.body.files.find((f) => f.path === 'docs/new.md');
  assert.equal(added.change, 'added');
  assert.equal(added.additions, 2);
  assert.equal(added.deletions, 0);
  assert.equal(added.hunks[0].oldStart, 0);
  assert.equal(added.hunks[0].newStart, 1);
  assert.equal(session.body.turns.length, 1);
  assert.equal(session.body.turns[0].runId, RUN_ID);
  assert.equal(session.body.turns[0].hasPatch, true);
  assert.equal(app.turns.length, 1);
  assert.equal(app.turns[0].turnIndex, 1);

  // Turn scope.
  const turn = await api(base, `/api/sessions/${SESSION_ID}/changes?scope=turn&runId=${RUN_ID}`);
  assert.equal(turn.status, 200);
  assert.equal(turn.body.scope, 'turn');
  assert.equal(turn.body.runId, RUN_ID);
  assert.equal(turn.body.totals.files, 2);
  assert.equal(turn.body.turns.length, 1);

  // Validation errors.
  const badRun = await api(base, `/api/sessions/${SESSION_ID}/changes?scope=turn&runId=run_other`);
  assert.equal(badRun.status, 404);
  assert.equal(badRun.body.code, 'RUN_NOT_FOUND');
  const noRun = await api(base, `/api/sessions/${SESSION_ID}/changes?scope=turn`);
  assert.equal(noRun.status, 400);
  assert.equal(noRun.body.code, 'INVALID_RUN_ID');
  const badScope = await api(base, `/api/sessions/${SESSION_ID}/changes?scope=bogus`);
  assert.equal(badScope.status, 400);
  assert.equal(badScope.body.code, 'INVALID_SCOPE');
  const noSession = await api(base, '/api/sessions/ses_20261231120000_missing/changes');
  assert.equal(noSession.status, 404);
  assert.equal(noSession.body.code, 'SESSION_NOT_FOUND');
  const post = await api(base, `/api/sessions/${SESSION_ID}/changes`, { method: 'POST' });
  assert.equal(post.status, 405);
  assert.equal(post.body.code, 'METHOD_NOT_ALLOWED');

  // Non-git hash manifest.
  const manifest = await api(base, `/api/sessions/${MANIFEST_SESSION_ID}/changes`);
  assert.equal(manifest.status, 200);
  assert.equal(manifest.body.manifestOnly, true);
  assert.equal(manifest.body.files.length, 1);
  assert.equal(manifest.body.files[0].path, 'notes.txt');
  assert.equal(manifest.body.files[0].change, 'added');
  assert.equal(manifest.body.files[0].manifest, true);
  assert.equal(manifest.body.files[0].additions, 0);
  assert.equal(manifest.body.files[0].deletions, 0);
  assert.deepEqual(manifest.body.files[0].hunks, []);
  assert.equal(manifest.body.files[0].sha256After, 'a'.repeat(64));
  assert.equal(manifest.body.files[0].sha256Before, null);
  assert.ok(manifest.body.patch.startsWith('# LOOM workspace patch manifest'));

  // Manifest fallback when no patch file exists but workspace.changed was recorded.
  const fallback = await api(base, `/api/sessions/${FALLBACK_SESSION_ID}/changes`);
  assert.equal(fallback.status, 200);
  assert.equal(fallback.body.manifestOnly, true);
  assert.equal(fallback.body.patch, '');
  assert.equal(fallback.body.files.length, 1);
  assert.equal(fallback.body.files[0].path, 'only.txt');
  assert.equal(fallback.body.files[0].manifest, true);
  assert.equal(fallback.body.files[0].sha256After, 'f'.repeat(64));
});

test('right panel changes parser: deletions, renames, binary, multi-hunk, multi-turn aggregation', () => {
  const patch = [
    'diff --git a/old.txt b/new.txt',
    'similarity index 90%',
    'rename from old.txt',
    'rename to new.txt',
    '--- a/old.txt',
    '+++ b/new.txt',
    '@@ -1,2 +1,2 @@',
    '-one',
    '+uno',
    ' two',
    '@@ -10,2 +10,3 @@ section',
    ' ten',
    '+eleven',
    ' twelve',
    'diff --git a/gone.txt b/gone.txt',
    'deleted file mode 100644',
    '--- a/gone.txt',
    '+++ /dev/null',
    '@@ -1,2 +0,0 @@',
    '-a',
    '-b',
    'diff --git a/img.png b/img.png',
    'new file mode 100644',
    'Binary files /dev/null and b/img.png differ',
    '',
  ].join('\n');
  const parsed = parseUnifiedPatch(patch);
  assert.equal(parsed.manifestOnly, false);
  assert.equal(parsed.totals.files, 3);
  assert.equal(parsed.totals.additions, 2);
  assert.equal(parsed.totals.deletions, 3);
  const renamed = parsed.files.find((f) => f.path === 'new.txt');
  assert.equal(renamed.change, 'renamed');
  assert.equal(renamed.additions, 2);
  assert.equal(renamed.deletions, 1);
  assert.equal(renamed.hunks.length, 2);
  assert.equal(renamed.hunks[1].header, '@@ -10,2 +10,3 @@ section');
  const deleted = parsed.files.find((f) => f.path === 'gone.txt');
  assert.equal(deleted.change, 'deleted');
  assert.equal(deleted.deletions, 2);
  assert.equal(deleted.additions, 0);
  const binary = parsed.files.find((f) => f.path === 'img.png');
  assert.equal(binary.change, 'added');
  assert.equal(binary.binary, true);
  assert.deepEqual(binary.hunks, []);

  // Missing file known only from workspace.changed is appended as a manifest entry.
  const merged = parsePatchFiles(patch, {
    filesChanged: [{ path: 'img.png', change: 'added', sha256After: '1'.repeat(64) }, { path: 'extra.bin', change: 'added', sha256After: '2'.repeat(64) }],
  });
  const extra = merged.files.find((f) => f.path === 'extra.bin');
  assert.equal(extra.manifest, true);
  assert.equal(extra.sha256After, '2'.repeat(64));
  assert.equal(merged.files.find((f) => f.path === 'img.png').sha256After, '1'.repeat(64));

  // Multi-turn aggregation: sums per-turn additions/deletions, latest status, turn history.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-rp-agg-'));
  try {
    const runA = 'run_a';
    const runB = 'run_b';
    for (const [rid, text] of [
      [runA, 'diff --git a/x.txt b/x.txt\n--- a/x.txt\n+++ b/x.txt\n@@ -1,1 +1,1 @@\n-a\n+b\n'],
      [runB, 'diff --git a/x.txt b/x.txt\n--- a/x.txt\n+++ b/x.txt\n@@ -1,1 +1,2 @@\n+b\n+c\n'],
    ]) {
      fs.mkdirSync(path.join(dir, 'runs', rid), { recursive: true });
      fs.writeFileSync(path.join(dir, 'runs', rid, 'workspace.patch'), text, 'utf8');
    }
    const summaryA = { status: 'succeeded', filesChanged: [{ path: 'x.txt', change: 'modified', sha256Before: '0'.repeat(64), sha256After: '1'.repeat(64) }], outsideChanges: [] };
    const summaryB = { status: 'succeeded', filesChanged: [{ path: 'x.txt', change: 'modified', sha256Before: '1'.repeat(64), sha256After: '2'.repeat(64) }, { path: 'y.txt', change: 'added', sha256Before: null, sha256After: '3'.repeat(64) }], outsideChanges: [{ paths: ['../sib.txt'], gitChanged: false }] };
    const result = buildSessionChanges({
      dataDir: dir,
      session: { id: 'ses_x', runs: [runA, runB] },
      runSummaryFor: (rid) => (rid === runA ? summaryA : summaryB),
    });
    const x = result.files.find((f) => f.path === 'x.txt');
    assert.equal(x.additions, 3);
    assert.equal(x.deletions, 1);
    assert.equal(x.turns.length, 2);
    assert.deepEqual(x.turns.map((t2) => t2.turnIndex), [1, 2]);
    assert.equal(x.sha256Before, '0'.repeat(64));
    assert.equal(x.sha256After, '2'.repeat(64));
    const y = result.files.find((f) => f.path === 'y.txt');
    assert.equal(y.manifest, true);
    assert.equal(result.outsideChanges.length, 1);
    assert.equal(result.outsideChanges[0].turnIndex, 2);
    assert.equal(result.turns.length, 2);
    assert.ok(result.patch.includes('b\n+c'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('right panel .gitignore: default listing hides ignored files, ignored=1 marks them, /file denies unless ignored=1', async (t) => {
  const fx = buildFixture(t);
  const { base } = await startServer(t, fx.dataDir);

  // Default listing: ignored files and ignored directories are absent (root + nested .gitignore).
  const def = await api(base, `/api/sessions/${SESSION_ID}/files`);
  assert.equal(def.status, 200);
  const defPaths = new Set(def.body.files.map((f) => f.path));
  for (const hidden of [
    'ignored-secret.env',
    'app.log',
    'secret/token.txt',
    'secret/big.txt',
    'rootonly',
    'sub/tmp/cache.txt',
    'docs/draft.md',
    'link-to-ignored.env',
  ]) {
    assert.ok(!defPaths.has(hidden), `${hidden} must be hidden by default`);
  }
  for (const shown of ['.gitignore', 'keep.log', 'sub/rootonly', 'docs/keep.md', 'docs/.gitignore', 'README.md']) {
    assert.ok(defPaths.has(shown), `${shown} must still be listed`);
  }
  assert.ok(!def.body.files.some((f) => f.ignored === true), 'default listing never marks ignored');
  assert.ok(!defPaths.has('.git/config'), '.git stays skipped even with .gitignore support');
  assert.ok(!defPaths.has('node_modules/pkg/index.js'), 'node_modules stays skipped');

  // ignored=1 includes .gitignore-ignored entries, marked ignored:true; default ignored dirs still skipped.
  const all = await api(base, `/api/sessions/${SESSION_ID}/files?ignored=1`);
  assert.equal(all.status, 200);
  const byPath = new Map(all.body.files.map((f) => [f.path, f]));
  for (const marked of [
    'ignored-secret.env',
    'app.log',
    'secret/token.txt',
    'secret/big.txt',
    'rootonly',
    'sub/tmp/cache.txt',
    'docs/draft.md',
  ]) {
    assert.equal(byPath.get(marked)?.ignored, true, `${marked} should be marked ignored`);
  }
  assert.notEqual(byPath.get('keep.log')?.ignored, true, 'negated keep.log is not ignored');
  assert.notEqual(byPath.get('README.md')?.ignored, true);
  assert.notEqual(byPath.get('docs/keep.md')?.ignored, true);
  assert.equal(byPath.get('keep.log')?.changed, false);
  assert.ok(!byPath.has('.git/config'), '.git is still excluded with ignored=1');
  assert.ok(!byPath.has('node_modules/pkg/index.js'), 'node_modules is still excluded with ignored=1');

  // Module-level: changed annotation still works; ignored+changed stays hidden by default and is flagged when included.
  const changedMap = new Map([['ignored-secret.env', 'added']]);
  const changedHidden = listProjectFiles({ projectDir: fx.projectDir, changed: changedMap });
  assert.ok(!changedHidden.files.some((f) => f.path === 'ignored-secret.env'));
  const changedShown = listProjectFiles({ projectDir: fx.projectDir, changed: changedMap, includeIgnored: true });
  const ignoredChanged = changedShown.files.find((f) => f.path === 'ignored-secret.env');
  assert.equal(ignoredChanged.changed, true);
  assert.equal(ignoredChanged.change, 'added');
  assert.equal(ignoredChanged.ignored, true);

  // /file refuses ignored paths by default with 403 IGNORED_FILE and never returns content.
  for (const p of [
    'ignored-secret.env',
    'app.log',
    'secret/token.txt',
    'rootonly',
    'sub/tmp/cache.txt',
    'docs/draft.md',
    'secret/big.txt',
    'secret/blob.bin',
  ]) {
    const res = await api(base, `/api/sessions/${SESSION_ID}/file?path=${encodeURIComponent(p)}`);
    assert.equal(res.status, 403, `${p} should be 403 by default`);
    assert.equal(res.body.code, 'IGNORED_FILE', `${p} error code`);
    assert.equal(res.body.path, p);
    assert.equal(res.body.content, undefined);
    assert.ok(!res.text.includes(IGNORED_SENTINEL), `${p} must not leak content`);
  }

  // ignored=1 allows reading ignored text files; existing size/binary/realpath checks still apply.
  const secret = await api(base, `/api/sessions/${SESSION_ID}/file?path=ignored-secret.env&ignored=1`);
  assert.equal(secret.status, 200);
  assert.ok(secret.body.content.includes(IGNORED_SENTINEL));
  const token = await api(base, `/api/sessions/${SESSION_ID}/file?path=secret/token.txt&ignored=1`);
  assert.equal(token.status, 200);
  assert.equal(token.body.content, 'secret token\n');
  const big = await api(base, `/api/sessions/${SESSION_ID}/file?path=secret/big.txt&ignored=1`);
  assert.equal(big.status, 413);
  assert.equal(big.body.code, 'FILE_TOO_LARGE');
  assert.equal(big.body.size, MAX_PREVIEW_BYTES + 1);
  assert.equal(big.body.content, undefined);
  const blob = await api(base, `/api/sessions/${SESSION_ID}/file?path=secret/blob.bin&ignored=1`);
  assert.equal(blob.status, 415);
  assert.equal(blob.body.code, 'BINARY_FILE');
  assert.equal(blob.body.content, undefined);
  // ignored=0 is the default (deny ignored, allow normal files); ignored=1 does not change normal reads.
  const off = await api(base, `/api/sessions/${SESSION_ID}/file?path=ignored-secret.env&ignored=0`);
  assert.equal(off.status, 403);
  assert.equal(off.body.code, 'IGNORED_FILE');
  const normal = await api(base, `/api/sessions/${SESSION_ID}/file?path=README.md&ignored=1`);
  assert.equal(normal.status, 200);
  assert.ok(normal.body.content.includes('# Demo'));

  // Path traversal / outside escapes remain rejected with ignored=1.
  for (const query of [
    `path=${encodeURIComponent('../outside/secret.txt')}&ignored=1`,
    'path=%2e%2e%2foutside%2fsecret.txt&ignored=1',
    'path=%252e%252e%252foutside%252fsecret.txt&ignored=1',
    `path=${encodeURIComponent('secret/../../outside/secret.txt')}&ignored=1`,
  ]) {
    const res = await api(base, `/api/sessions/${SESSION_ID}/file?${query}`);
    assert.ok([400, 403].includes(res.status), `${query}: got ${res.status}`);
    assert.ok(!res.text.includes(OUTSIDE_SENTINEL), `${query}: must not leak outside content`);
  }

  // An in-project symlink pointing at an ignored file is refused too (real target is checked).
  if (fx.insideIgnoredLink) {
    const viaLink = await api(base, `/api/sessions/${SESSION_ID}/file?path=link-to-ignored.env`);
    assert.equal(viaLink.status, 403);
    assert.equal(viaLink.body.code, 'IGNORED_FILE');
    assert.ok(!viaLink.text.includes(IGNORED_SENTINEL));
    const viaLinkAllowed = await api(base, `/api/sessions/${SESSION_ID}/file?path=link-to-ignored.env&ignored=1`);
    assert.equal(viaLinkAllowed.status, 200);
    assert.ok(viaLinkAllowed.body.content.includes(IGNORED_SENTINEL));
  }

  // `ignored` query validation on both routes (only absent, 0 or 1).
  for (const bad of ['ignored=yes', 'ignored=2', 'ignored=true', 'ignored=']) {
    const filesRes = await api(base, `/api/sessions/${SESSION_ID}/files?${bad}`);
    assert.equal(filesRes.status, 400, `/files?${bad}`);
    assert.equal(filesRes.body.code, 'INVALID_IGNORED');
    const fileRes = await api(base, `/api/sessions/${SESSION_ID}/file?path=README.md&${bad}`);
    assert.equal(fileRes.status, 400, `/file?${bad}`);
    assert.equal(fileRes.body.code, 'INVALID_IGNORED');
  }
  const zero = await api(base, `/api/sessions/${SESSION_ID}/files?ignored=0`);
  assert.equal(zero.status, 200);
  assert.ok(!zero.body.files.some((f) => f.path === 'ignored-secret.env'));
});

test('right panel file module: readProjectFile errors and listProjectFiles project root check', (t) => {
  const fx = buildFixture(t);
  assert.throws(
    () => readProjectFile({ projectDir: fx.projectDir, relPath: '../outside/secret.txt' }),
    (err) => err instanceof FileAccessError && err.code === 'INVALID_PATH' && err.status === 400,
  );
  assert.throws(
    () => readProjectFile({ projectDir: path.join(fx.projectDir, 'missing-root'), relPath: 'x.txt' }),
    (err) => err instanceof FileAccessError && err.code === 'PROJECT_DIR_MISSING' && err.status === 404,
  );
  assert.throws(
    () => listProjectFiles({ projectDir: path.join(fx.projectDir, 'missing-root') }),
    (err) => err instanceof FileAccessError && err.code === 'PROJECT_DIR_MISSING' && err.status === 404,
  );
});
