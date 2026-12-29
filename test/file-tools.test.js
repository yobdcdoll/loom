import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  createReadFileTool,
  createWriteFileTool,
  createListFilesTool,
  createFileTools,
  resolveSafePath,
} from '../src/tools/file-tools.js';
import { makeTempDir } from './_helpers.js';

const GENERIC_FIELDS = ['aborted', 'durationMs', 'exitCode', 'ok', 'stderr', 'stdout', 'timedOut', 'truncated'];

function setup(t) {
  const dir = makeTempDir(t, 'baton-filetools-');
  return {
    dir,
    read: createReadFileTool(),
    write: createWriteFileTool(),
    list: createListFilesTool(),
  };
}

test('read_file reads UTF-8 content, reports bytes/path, and reuses the generic result shape', async (t) => {
  const { dir, read } = setup(t);
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub', 'a.txt'), 'hello 世界', 'utf8');
  const res = await read.execute({ path: 'sub/a.txt' }, { dir });
  assert.equal(res.ok, true);
  assert.equal(res.stdout, 'hello 世界');
  assert.equal(res.path, 'sub/a.txt');
  assert.equal(res.bytes, Buffer.byteLength('hello 世界'));
  for (const key of GENERIC_FIELDS) assert.ok(key in res, `missing ${key}`);
  assert.equal(res.truncated.stdout, false);
  assert.equal(res.truncated.stderr, false);
  assert.equal(res.exitCode, null);
  assert.equal(res.timedOut, false);
  assert.equal(res.aborted, false);
});

test('read_file truncates at maxBytes / maxOutputBytes and sets truncated flag', async (t) => {
  const { dir, read } = setup(t);
  fs.writeFileSync(path.join(dir, 'big.txt'), 'a'.repeat(500), 'utf8');
  const byArg = await read.execute({ path: 'big.txt', maxBytes: 100 }, { dir });
  assert.equal(byArg.ok, true);
  assert.equal(byArg.stdout.length, 100);
  assert.equal(byArg.truncated.stdout, true);
  assert.equal(byArg.bytes, 500);

  const byCtx = await read.execute({ path: 'big.txt' }, { dir, maxOutputBytes: 50 });
  assert.equal(byCtx.stdout.length, 50);
  assert.equal(byCtx.truncated.stdout, true);

  // No truncation when within limit.
  const full = await read.execute({ path: 'big.txt' }, { dir });
  assert.equal(full.stdout.length, 500);
  assert.equal(full.truncated.stdout, false);
});

test('read_file rejects missing files, directories, absolute paths and traversal', async (t) => {
  const { dir, read } = setup(t);
  fs.mkdirSync(path.join(dir, 'd'));
  const missing = await read.execute({ path: 'nope.txt' }, { dir });
  assert.equal(missing.ok, false);
  assert.match(missing.error.message, /ENOENT/);

  const isDir = await read.execute({ path: 'd' }, { dir });
  assert.equal(isDir.ok, false);
  assert.match(isDir.error.message, /not a regular file/);

  const abs = await read.execute({ path: path.join(dir, 'x.txt') }, { dir });
  assert.equal(abs.ok, false);
  assert.match(abs.error.message, /absolute paths are not allowed/);

  const traversal = await read.execute({ path: '../escape.txt' }, { dir });
  assert.equal(traversal.ok, false);
  assert.match(traversal.error.message, /escapes the task directory/);

  const nestedTraversal = await read.execute({ path: 'd/../../escape.txt' }, { dir });
  assert.equal(nestedTraversal.ok, false);
  assert.match(nestedTraversal.error.message, /escapes the task directory/);

  const empty = await read.execute({ path: '' }, { dir });
  assert.equal(empty.ok, false);

  const noDir = await read.execute({ path: 'x.txt' }, {});
  assert.equal(noDir.ok, false);
  assert.match(noDir.error.message, /task directory/);
});

test('write_file creates parent directories, overwrites, and reports bytes; refuses escapes and .git', async (t) => {
  const { dir, read, write } = setup(t);
  const res = await write.execute({ path: 'a/b/c.txt', content: 'v1' }, { dir });
  assert.equal(res.ok, true);
  assert.equal(res.path, 'a/b/c.txt');
  assert.equal(res.bytes, 2);
  assert.equal(fs.readFileSync(path.join(dir, 'a', 'b', 'c.txt'), 'utf8'), 'v1');
  for (const key of GENERIC_FIELDS) assert.ok(key in res, `missing ${key}`);

  const readBack = await read.execute({ path: 'a/b/c.txt' }, { dir });
  assert.equal(readBack.stdout, 'v1');

  const overwrite = await write.execute({ path: 'a/b/c.txt', content: 'v2 longer' }, { dir });
  assert.equal(overwrite.ok, true);
  assert.equal(fs.readFileSync(path.join(dir, 'a', 'b', 'c.txt'), 'utf8'), 'v2 longer');

  for (const bad of ['../outside.txt', 'a/../../outside.txt', path.join(dir, 'abs.txt'), '/etc/passwd']) {
    const r = await write.execute({ path: bad, content: 'x' }, { dir });
    assert.equal(r.ok, false, bad);
  }
  assert.equal(fs.existsSync(path.join(path.dirname(dir), 'outside.txt')), false);

  const gitWrite = await write.execute({ path: '.git/config', content: 'x' }, { dir });
  assert.equal(gitWrite.ok, false);
  assert.match(gitWrite.error.message, /\.git is not allowed/);
  const gitWrite2 = await write.execute({ path: 'sub/.git/hooks/pre-commit', content: 'x' }, { dir });
  assert.equal(gitWrite2.ok, false);

  const dirTarget = await write.execute({ path: 'a', content: 'x' }, { dir });
  assert.equal(dirTarget.ok, false);
  assert.match(dirTarget.error.message, /is a directory/);

  const badContent = await write.execute({ path: 'x.txt' }, { dir });
  assert.equal(badContent.ok, false);
  assert.match(badContent.error.message, /string "content"/);
});

test('list_files lists sorted entries with dir suffix, respects depth/entry limits, and skips .git/node_modules', async (t) => {
  const { dir, list } = setup(t);
  fs.mkdirSync(path.join(dir, 'src', 'deep', 'deeper'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'README.md'), 'readme', 'utf8');
  fs.writeFileSync(path.join(dir, 'src', 'a.js'), 'a', 'utf8');
  fs.writeFileSync(path.join(dir, 'src', 'deep', 'b.js'), 'b', 'utf8');
  fs.writeFileSync(path.join(dir, 'src', 'deep', 'deeper', 'c.js'), 'c', 'utf8');
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, '.git', 'HEAD'), 'ref', 'utf8');
  fs.mkdirSync(path.join(dir, 'node_modules', 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules', 'pkg', 'index.js'), 'x', 'utf8');

  const res = await list.execute({}, { dir });
  assert.equal(res.ok, true);
  for (const key of GENERIC_FIELDS) assert.ok(key in res, `missing ${key}`);
  const lines = res.stdout.split('\n');
  assert.deepEqual(lines, [
    'README.md',
    'src/',
    'src/a.js',
    'src/deep/',
    'src/deep/b.js',
    'src/deep/deeper/',
    'src/deep/deeper/c.js',
  ]);
  assert.equal(res.truncated.stdout, false);
  assert.equal(res.entries, 7);

  const shallow = await list.execute({ maxDepth: 1 }, { dir });
  assert.deepEqual(shallow.stdout.split('\n'), ['README.md', 'src/', 'src/a.js', 'src/deep/']);
  assert.equal(shallow.truncated.stdout, false);

  const limited = await list.execute({ maxEntries: 3 }, { dir });
  assert.equal(limited.stdout.split('\n').length, 3);
  assert.equal(limited.truncated.stdout, true);

  const sub = await list.execute({ path: 'src' }, { dir });
  assert.deepEqual(sub.stdout.split('\n'), ['a.js', 'deep/', 'deep/b.js', 'deep/deeper/', 'deep/deeper/c.js']);

  const escape = await list.execute({ path: '..' }, { dir });
  assert.equal(escape.ok, false);
  assert.match(escape.error.message, /escapes the task directory/);

  const fileAsDir = await list.execute({ path: 'README.md' }, { dir });
  assert.equal(fileAsDir.ok, false);
  assert.match(fileAsDir.error.message, /not a directory/);
});

test('symlinks resolving outside the task directory are rejected for read/write/list', async (t) => {
  const { dir, read, write, list } = setup(t);
  const outside = makeTempDir(t, 'baton-outside-');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret', 'utf8');

  const linkPath = path.join(dir, 'link');
  try {
    fs.symlinkSync(outside, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
  } catch {
    // Symlink creation may require privileges on some Windows setups; skip silently there.
    return;
  }

  const r = await read.execute({ path: 'link/secret.txt' }, { dir });
  assert.equal(r.ok, false);
  assert.match(r.error.message, /escapes the task directory/);

  const w = await write.execute({ path: 'link/evil.txt', content: 'x' }, { dir });
  assert.equal(w.ok, false);
  assert.match(w.error.message, /escapes the task directory/);
  assert.equal(fs.existsSync(path.join(outside, 'evil.txt')), false);

  const l = await list.execute({ path: 'link' }, { dir });
  assert.equal(l.ok, false);
  assert.match(l.error.message, /escapes the task directory/);

  // resolveSafePath also rejects absolute paths and NUL bytes.
  assert.throws(() => resolveSafePath(dir, '/etc/passwd'), /absolute paths/);
  assert.throws(() => resolveSafePath(dir, 'a\0b'), /invalid character/);
});

test('already-aborted signal resolves immediately with aborted flag; createFileTools returns the three tools', async (t) => {
  const { dir, read } = setup(t);
  const controller = new AbortController();
  controller.abort('stop');
  const res = await read.execute({ path: 'x' }, { dir, signal: controller.signal });
  assert.equal(res.ok, false);
  assert.equal(res.aborted, true);

  const tools = createFileTools();
  assert.deepEqual(tools.map((tool) => tool.name), ['read_file', 'write_file', 'list_files']);
  for (const tool of tools) {
    assert.equal(typeof tool.execute, 'function');
    assert.equal(typeof tool.description, 'string');
    assert.equal(tool.parameters.type, 'object');
  }
});
