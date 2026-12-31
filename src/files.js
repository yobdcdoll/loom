/**
 * Read-only project file access for the right tool panel (issue #8 slice 4).
 *
 * - Preview cap: 1 MiB (MAX_PREVIEW_BYTES = 1_048_576). A file of exactly
 *   1 MiB is allowed; larger files fail with 413 FILE_TOO_LARGE.
 * - UTF-8 text only. NUL bytes in the head, common binary magic numbers and
 *   invalid UTF-8 fail with 415 BINARY_FILE (the UI shows a placeholder).
 * - A UTF-8 BOM is stripped; CRLF / CR line endings are normalized to LF for
 *   display; `crlf` reports whether normalization happened.
 * - File listing is bounded (MAX_LIST_FILES = 2000, max depth 12), skips
 *   ignored directories (.git, node_modules, ...), honours `.gitignore`
 *   (root + nested, see src/gitignore.js) and never follows symlinks.
 * - `/file` refuses `.gitignore`-ignored paths with 403 IGNORED_FILE unless
 *   `allowIgnored` is explicitly set (the API's `ignored=1` switch).
 * - Every path goes through src/paths.js (realpath confinement).
 */

import fs from 'node:fs';
import path from 'node:path';
import { resolveProjectPath, resolveProjectRoot, PathSecurityError } from './paths.js';
import { createGitignoreMatcher, evaluateRules } from './gitignore.js';

export const MAX_PREVIEW_BYTES = 1024 * 1024; // 1 MiB
export const MAX_LIST_FILES = 2000;
export const MAX_LIST_DEPTH = 12;
export const DEFAULT_IGNORED_DIRS = Object.freeze([
  '.git',
  'node_modules',
  '__pycache__',
  '.next',
  'dist',
  'build',
  'target',
  'coverage',
  '.venv',
  'venv',
  '.hg',
  '.svn',
]);

export class FileAccessError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.name = 'FileAccessError';
    this.status = status;
    this.code = code;
    this.extra = extra;
    Object.assign(this, extra);
  }
}

function hasBinaryMagic(buf) {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true; // PNG
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true; // JPEG
  if (buf.length >= 6 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return true; // GIF8
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07)) {
    return true; // ZIP / Office / JAR
  }
  if (buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) return true; // ELF
  if (buf.length >= 4 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46) return true; // %PDF
  if (buf.length >= 4 && buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46) return true; // RIFF (webp/wav)
  if (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) return true; // PE/EXE (MZ)
  return false;
}

/** True when the buffer is not previewable UTF-8 text. */
export function isBinaryBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return false;
  const head = buf.subarray(0, Math.min(buf.length, 8192));
  if (head.includes(0)) return true;
  if (hasBinaryMagic(head)) return true;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return false;
  } catch {
    return true;
  }
}

function mapPathError(err) {
  if (err instanceof PathSecurityError) {
    return new FileAccessError(err.status, err.code, err.message, err.extra ?? {});
  }
  return err;
}

export const IGNORED_FILE_MESSAGE =
  'This file is ignored by .gitignore. Turn on "Show ignored (.gitignore)" in Files to preview it.';

/**
 * Read one UTF-8 text file inside the project directory (read-only).
 *
 * @returns {{ path: string, size: number, content: string, truncated: false, lineCount: number, encoding: 'utf-8', crlf: boolean }}
 * @throws {FileAccessError}
 */
export function readProjectFile({ projectDir, relPath, maxBytes = MAX_PREVIEW_BYTES, allowIgnored = false } = {}) {
  let resolved;
  try {
    resolved = resolveProjectPath(projectDir, relPath);
  } catch (err) {
    throw mapPathError(err);
  }
  const { rootReal, targetReal, relPath: cleanPath, stat } = resolved;
  if (!allowIgnored) {
    const matcher = createGitignoreMatcher(rootReal);
    const realRel = path.relative(rootReal, targetReal).split(path.sep).join('/');
    // Check both the requested path and the realpath target so an in-project
    // symlink cannot be used to reach an ignored file.
    const ignored = matcher.isIgnored(cleanPath) || (realRel && realRel !== cleanPath && matcher.isIgnored(realRel));
    if (ignored) {
      throw new FileAccessError(403, 'IGNORED_FILE', IGNORED_FILE_MESSAGE, { path: cleanPath });
    }
  }
  if (stat.isDirectory()) {
    throw new FileAccessError(400, 'IS_DIRECTORY', 'This path is a directory, not a file.', { path: cleanPath });
  }
  if (!stat.isFile()) {
    throw new FileAccessError(404, 'PATH_NOT_FOUND', 'This file isn’t available. It may have been moved or deleted.', {
      path: cleanPath,
    });
  }
  if (stat.size > maxBytes) {
    throw new FileAccessError(413, 'FILE_TOO_LARGE', 'This file is too large to preview (max 1 MB).', {
      path: cleanPath,
      size: stat.size,
      limit: maxBytes,
    });
  }
  let buf;
  try {
    buf = fs.readFileSync(targetReal);
  } catch {
    throw new FileAccessError(404, 'PATH_NOT_FOUND', 'This file isn’t available. It may have been moved or deleted.', {
      path: cleanPath,
    });
  }
  if (isBinaryBuffer(buf)) {
    throw new FileAccessError(415, 'BINARY_FILE', 'Binary file — preview not available.', {
      path: cleanPath,
      size: buf.length,
    });
  }
  let text = buf.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const crlf = /\r\n|\r/.test(text);
  if (crlf) text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lineCount = text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
  return {
    path: cleanPath,
    size: buf.length,
    content: text,
    truncated: false,
    lineCount,
    encoding: 'utf-8',
    binary: false,
    crlf,
  };
}

/**
 * Bounded flat listing of the project directory.
 *
 * @param {object} options
 * @param {string} options.projectDir
 * @param {number} [options.limit]
 * @param {number} [options.maxDepth]
 * @param {string[]} [options.ignoredDirs]
 * @param {Map<string,string>|Record<string,string>|Array<{path:string,change?:string}>} [options.changed]
 * @param {boolean} [options.includeIgnored] include `.gitignore`-ignored entries (marked `ignored: true`)
 * @returns {{ files: Array<{path:string,type:'file',size:number,changed:boolean,change:string|null,ignored?:boolean}>, truncated: boolean, count: number, limit: number, maxDepth: number }}
 */
export function listProjectFiles({
  projectDir,
  limit = MAX_LIST_FILES,
  maxDepth = MAX_LIST_DEPTH,
  ignoredDirs = DEFAULT_IGNORED_DIRS,
  changed = null,
  includeIgnored = false,
} = {}) {
  let rootReal;
  try {
    rootReal = resolveProjectRoot(projectDir);
  } catch (err) {
    throw mapPathError(err);
  }
  const cap = Math.max(1, Math.min(Number.isFinite(limit) ? Math.floor(limit) : MAX_LIST_FILES, MAX_LIST_FILES));
  const depthCap = Math.max(1, Math.min(Number.isFinite(maxDepth) ? Math.floor(maxDepth) : MAX_LIST_DEPTH, 64));
  const ignored = new Set(ignoredDirs);
  const changedMap = new Map();
  if (changed instanceof Map) {
    for (const [p, change] of changed) changedMap.set(String(p), change ?? null);
  } else if (Array.isArray(changed)) {
    for (const item of changed) {
      if (item && typeof item.path === 'string') changedMap.set(item.path, item.change ?? null);
    }
  } else if (changed && typeof changed === 'object') {
    for (const [p, change] of Object.entries(changed)) changedMap.set(p, change ?? null);
  }

  const files = [];
  let truncated = false;
  const gitignore = createGitignoreMatcher(rootReal);

  const walk = (dirAbs, relDir, depth, rules, inheritedIgnored) => {
    if (truncated) return;
    let entries;
    try {
      entries = fs.readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (truncated) return;
      if (entry.isSymbolicLink()) continue; // never follow links out of the project
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      const full = path.join(dirAbs, entry.name);
      if (entry.isDirectory()) {
        if (ignored.has(entry.name)) continue;
        const dirIgnored = inheritedIgnored || evaluateRules(rules, rel, true);
        if (dirIgnored && !includeIgnored) continue; // do not descend into ignored directories by default
        if (depth < depthCap) {
          walk(full, rel, depth + 1, [...rules, ...gitignore.ownRulesAt(rel)], dirIgnored);
        }
        continue;
      }
      if (!entry.isFile()) continue;
      const fileIgnored = inheritedIgnored || evaluateRules(rules, rel, false);
      if (fileIgnored && !includeIgnored) continue;
      if (files.length >= cap) {
        truncated = true;
        return;
      }
      let size = null;
      try {
        size = fs.statSync(full).size;
      } catch {
        size = null;
      }
      const change = changedMap.has(rel) ? changedMap.get(rel) : null;
      const item = {
        path: rel,
        type: 'file',
        size,
        changed: changedMap.has(rel),
        change,
      };
      if (fileIgnored) item.ignored = true;
      files.push(item);
    }
  };
  walk(rootReal, '', 0, [...gitignore.ownRulesAt('')], false);
  return { files, truncated, count: files.length, limit: cap, maxDepth: depthCap };
}
