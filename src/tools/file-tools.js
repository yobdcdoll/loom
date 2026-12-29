/**
 * File tools confined to the task directory: read_file / write_file / list_files.
 *
 * All paths are relative to ctx.dir. Traversal (".."), absolute paths, and
 * symlinks resolving outside the task directory are rejected. Outputs are
 * truncated. Results reuse the generic tool.result shape produced by the loop
 * ({ ok, exitCode, stdout, stderr, truncated, timedOut, aborted, durationMs,
 *   error? }) — stdout carries text output (file content / listing / message).
 */

import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_MAX_READ_BYTES = 64 * 1024;
const MAX_READ_BYTES = 1024 * 1024;
const MAX_WRITE_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_LIST_ENTRIES = 500;
const MAX_LIST_ENTRIES = 5000;
const DEFAULT_MAX_DEPTH = 3;
const MAX_DEPTH = 10;
const SKIP_DIRS = new Set(['.git', 'node_modules']);

function baseResult(ok, startedAt, fields = {}) {
  const {
    stdout = '',
    stderr = '',
    truncatedStdout = false,
    error = null,
    aborted = false,
    ...extra
  } = fields;
  const result = {
    ok: ok === true,
    exitCode: null,
    stdout: typeof stdout === 'string' ? stdout : String(stdout ?? ''),
    stderr: typeof stderr === 'string' ? stderr : String(stderr ?? ''),
    truncated: { stdout: truncatedStdout === true, stderr: false },
    timedOut: false,
    aborted: aborted === true,
    durationMs: Math.max(0, Date.now() - startedAt),
    ...extra,
  };
  if (error !== null && error !== undefined) {
    result.error = { message: typeof error === 'string' ? error : String(error?.message ?? error) };
  }
  return result;
}

function failure(startedAt, message, extra = {}) {
  return baseResult(false, startedAt, { stderr: message, error: message, ...extra });
}

function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function statOrNull(p) {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
}

/**
 * Resolve a user/model supplied relative path inside root.
 * Throws Error with a readable message on escape attempts.
 */
export function resolveSafePath(root, relPath, { allowRoot = false } = {}) {
  if (typeof relPath !== 'string' || relPath.trim() === '') {
    throw new Error('path must be a non-empty string relative to the task directory');
  }
  if (relPath.includes('\0')) {
    throw new Error('path contains an invalid character');
  }
  if (path.isAbsolute(relPath) || /^[a-zA-Z]:/.test(relPath)) {
    throw new Error('absolute paths are not allowed; use a path relative to the task directory');
  }

  const rootAbs = path.resolve(root);
  const resolved = path.resolve(rootAbs, relPath);
  const rel = path.relative(rootAbs, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`path escapes the task directory: ${relPath}`);
  }
  if (rel === '' && !allowRoot) {
    throw new Error('path must point to a file inside the task directory');
  }

  const realRoot = fs.realpathSync(rootAbs);

  const stat = statOrNull(resolved);
  if (stat) {
    // Existing target (or symlink): resolve real path and verify containment.
    let realTarget;
    try {
      realTarget = fs.realpathSync(resolved);
    } catch {
      throw new Error(`path escapes the task directory (dangling symlink): ${relPath}`);
    }
    if (!isInside(realRoot, realTarget)) {
      throw new Error(`path escapes the task directory (symlink): ${relPath}`);
    }
  } else {
    // New path: verify the nearest existing ancestor resolves inside the root.
    let probe = path.dirname(resolved);
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    if (!fs.existsSync(probe)) {
      throw new Error('task directory is not accessible');
    }
    const realProbe = fs.realpathSync(probe);
    if (!isInside(realRoot, realProbe)) {
      throw new Error(`path escapes the task directory (symlink): ${relPath}`);
    }
  }

  return { absPath: resolved, relPath: rel.split(path.sep).join('/'), realRoot };
}

function checkSignal(ctx, startedAt) {
  if (ctx?.signal?.aborted) {
    return failure(startedAt, 'aborted', { aborted: true });
  }
  return null;
}

function checkDir(ctx, startedAt) {
  if (typeof ctx?.dir !== 'string' || ctx.dir === '') {
    return failure(startedAt, 'a task directory (ctx.dir) is required');
  }
  let stat;
  try {
    stat = fs.statSync(ctx.dir);
  } catch {
    return failure(startedAt, `task directory does not exist: ${ctx.dir}`);
  }
  if (!stat.isDirectory()) return failure(startedAt, `task directory is not a directory: ${ctx.dir}`);
  return null;
}

function normalizeLimit(value, fallback, max) {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback;
  if (n <= 0) return fallback;
  return Math.min(n, max);
}

function hasGitSegment(relPath) {
  return relPath
    .split('/')
    .some((segment) => segment.toLowerCase() === '.git');
}

export function createReadFileTool() {
  return {
    name: 'read_file',
    description:
      'Read a UTF-8 text file inside the task directory. "path" must be relative to the task directory; absolute paths and paths escaping the directory are rejected. Output is truncated at maxBytes (default 64 KiB) and the truncated flag is set.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path relative to the task directory.' },
        maxBytes: { type: 'integer', description: 'Optional maximum number of bytes to return.' },
      },
      required: ['path'],
    },
    async execute(rawArgs, ctx = {}) {
      const startedAt = Date.now();
      const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
      const aborted = checkSignal(ctx, startedAt);
      if (aborted) return aborted;
      const dirErr = checkDir(ctx, startedAt);
      if (dirErr) return dirErr;

      try {
        const { absPath, relPath } = resolveSafePath(ctx.dir, args.path);
        const stat = fs.statSync(absPath);
        if (!stat.isFile()) return failure(startedAt, `${relPath} is not a regular file`, { path: relPath });

        const ctxCap = normalizeLimit(ctx.maxOutputBytes, MAX_READ_BYTES, MAX_READ_BYTES);
        const argCap = normalizeLimit(args.maxBytes, DEFAULT_MAX_READ_BYTES, MAX_READ_BYTES);
        const cap = Math.min(ctxCap, argCap);
        const buf = fs.readFileSync(absPath);
        const truncated = buf.length > cap;
        const stdout = (truncated ? buf.subarray(0, cap) : buf).toString('utf8');
        return baseResult(true, startedAt, {
          stdout,
          truncatedStdout: truncated,
          path: relPath,
          bytes: buf.length,
        });
      } catch (err) {
        return failure(startedAt, err.message);
      }
    },
  };
}

export function createWriteFileTool() {
  return {
    name: 'write_file',
    description:
      'Write a UTF-8 text file inside the task directory (creates parent directories). "path" must be relative to the task directory; escaping paths and anything under .git are rejected. Overwrites existing files. Does not commit or push.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path relative to the task directory.' },
        content: { type: 'string', description: 'Full UTF-8 text content to write.' },
      },
      required: ['path', 'content'],
    },
    async execute(rawArgs, ctx = {}) {
      const startedAt = Date.now();
      const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
      const aborted = checkSignal(ctx, startedAt);
      if (aborted) return aborted;
      const dirErr = checkDir(ctx, startedAt);
      if (dirErr) return dirErr;

      if (typeof args.content !== 'string') {
        return failure(startedAt, 'write_file requires a string "content"');
      }
      const bytes = Buffer.byteLength(args.content, 'utf8');
      if (bytes > MAX_WRITE_BYTES) {
        return failure(startedAt, `content is too large (${bytes} bytes; max ${MAX_WRITE_BYTES})`);
      }

      try {
        const { absPath, relPath } = resolveSafePath(ctx.dir, args.path);
        if (hasGitSegment(relPath)) {
          return failure(startedAt, 'writing inside .git is not allowed', { path: relPath });
        }
        const existing = statOrNull(absPath);
        if (existing && existing.isDirectory()) {
          return failure(startedAt, `${relPath} is a directory`, { path: relPath });
        }
        fs.mkdirSync(path.dirname(absPath), { recursive: true });
        fs.writeFileSync(absPath, args.content, 'utf8');
        return baseResult(true, startedAt, {
          stdout: `wrote ${bytes} byte(s) to ${relPath}`,
          path: relPath,
          bytes,
        });
      } catch (err) {
        return failure(startedAt, err.message);
      }
    },
  };
}

export function createListFilesTool() {
  return {
    name: 'list_files',
    description:
      'List files and directories inside the task directory (recursive up to maxDepth, default 3; .git and node_modules are skipped; symlinks are not followed). "path" is relative to the task directory and defaults to the task directory itself.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Optional directory relative to the task directory (default ".").' },
        maxDepth: { type: 'integer', description: 'Optional recursion depth (0-10, default 3).' },
        maxEntries: { type: 'integer', description: 'Optional maximum entries returned (default 500).' },
      },
      required: [],
    },
    async execute(rawArgs, ctx = {}) {
      const startedAt = Date.now();
      const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
      const aborted = checkSignal(ctx, startedAt);
      if (aborted) return aborted;
      const dirErr = checkDir(ctx, startedAt);
      if (dirErr) return dirErr;

      try {
        const inputPath = typeof args.path === 'string' && args.path.trim() !== '' ? args.path : '.';
        const { absPath, relPath } = resolveSafePath(ctx.dir, inputPath, { allowRoot: true });
        const stat = fs.statSync(absPath);
        if (!stat.isDirectory()) return failure(startedAt, `${relPath} is not a directory`, { path: relPath });

        const maxDepth =
          typeof args.maxDepth === 'number' && Number.isFinite(args.maxDepth)
            ? Math.max(0, Math.min(MAX_DEPTH, Math.floor(args.maxDepth)))
            : DEFAULT_MAX_DEPTH;
        const maxEntries =
          typeof args.maxEntries === 'number' && Number.isFinite(args.maxEntries)
            ? Math.max(1, Math.min(MAX_LIST_ENTRIES, Math.floor(args.maxEntries)))
            : DEFAULT_MAX_LIST_ENTRIES;

        const lines = [];
        let truncated = false;

        const walk = (currentAbs, depth) => {
          if (truncated) return;
          const entries = fs
            .readdirSync(currentAbs, { withFileTypes: true })
            .sort((a, b) => a.name.localeCompare(b.name));
          for (const entry of entries) {
            if (lines.length >= maxEntries) {
              truncated = true;
              return;
            }
            const full = path.join(currentAbs, entry.name);
            const isDir = entry.isDirectory();
            if (isDir && SKIP_DIRS.has(entry.name)) continue;
            let suffix = '';
            if (isDir) suffix = '/';
            else if (entry.isSymbolicLink()) suffix = '@';
            const relFromStart = path.relative(absPath, full).split(path.sep).join('/');
            lines.push(`${relFromStart}${suffix}`);
            if (lines.length >= maxEntries) {
              truncated = true;
              return;
            }
            if (isDir && depth < maxDepth) walk(full, depth + 1);
            if (truncated) return;
          }
        };

        walk(absPath, 0);
        return baseResult(true, startedAt, {
          stdout: lines.join('\n'),
          truncatedStdout: truncated,
          path: relPath || '.',
          entries: lines.length,
        });
      } catch (err) {
        return failure(startedAt, err.message);
      }
    },
  };
}

export function createFileTools() {
  return [createReadFileTool(), createWriteFileTool(), createListFilesTool()];
}
