/**
 * Path confinement for the right-panel file API (D9 security boundary).
 *
 * The project directory stored in projects.json is the only root. Every
 * requested relative path is validated syntactically (src/web/public/path-utils.js),
 * resolved lexically inside the root, then resolved with fs.realpathSync() so
 * symlinks / junctions cannot escape the project directory. The project root
 * itself is realpath-resolved once per call as the comparison base.
 */

import fs from 'node:fs';
import path from 'node:path';
import { normalizeRelativePath } from './web/public/path-utils.js';

export class PathSecurityError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.name = 'PathSecurityError';
    this.status = status;
    this.code = code;
    this.extra = extra;
    Object.assign(this, extra);
  }
}

function comparable(p) {
  const s = String(p);
  return process.platform === 'win32' ? s.toLowerCase() : s;
}

/** True when `target` equals `root` or is lexically inside it. */
export function isWithinRoot(root, target) {
  const rootCmp = comparable(root);
  const targetCmp = comparable(target);
  if (rootCmp === targetCmp) return true;
  const rel = path.relative(rootCmp, targetCmp);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** Realpath of the project root; 404 PROJECT_DIR_MISSING when it is gone. */
export function resolveProjectRoot(projectDir) {
  if (typeof projectDir !== 'string' || projectDir.trim() === '') {
    throw new PathSecurityError(404, 'PROJECT_DIR_MISSING', 'The project directory is not available.');
  }
  let rootReal;
  try {
    rootReal = fs.realpathSync(path.resolve(projectDir));
  } catch {
    throw new PathSecurityError(404, 'PROJECT_DIR_MISSING', 'The project directory is not available.');
  }
  let stat;
  try {
    stat = fs.statSync(rootReal);
  } catch {
    throw new PathSecurityError(404, 'PROJECT_DIR_MISSING', 'The project directory is not available.');
  }
  if (!stat.isDirectory()) {
    throw new PathSecurityError(404, 'PROJECT_DIR_MISSING', 'The project directory is not available.');
  }
  return rootReal;
}

/**
 * Resolve a project-relative path to a real path confined inside the project
 * directory.
 *
 * @returns {{ rootReal: string, targetReal: string, relPath: string, stat: fs.Stats }}
 * @throws {PathSecurityError} 400 INVALID_PATH, 403 OUTSIDE_PROJECT, 404 PATH_NOT_FOUND / PROJECT_DIR_MISSING
 */
export function resolveProjectPath(projectDir, relInput) {
  const rootReal = resolveProjectRoot(projectDir);
  const normalized = normalizeRelativePath(relInput);
  if (!normalized.ok) {
    throw new PathSecurityError(400, normalized.code, normalized.message);
  }
  const relPath = normalized.path;
  const lexical = path.resolve(rootReal, ...relPath.split('/'));
  if (!isWithinRoot(rootReal, lexical)) {
    throw new PathSecurityError(403, 'OUTSIDE_PROJECT', 'This path points outside the project directory.');
  }
  let targetReal;
  try {
    targetReal = fs.realpathSync(lexical);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
      throw new PathSecurityError(404, 'PATH_NOT_FOUND', 'This file isn’t available. It may have been moved or deleted.');
    }
    throw new PathSecurityError(403, 'OUTSIDE_PROJECT', 'This path points outside the project directory.');
  }
  if (!isWithinRoot(rootReal, targetReal)) {
    // Symlink / junction resolving outside the project root.
    throw new PathSecurityError(403, 'OUTSIDE_PROJECT', 'This path points outside the project directory.');
  }
  let stat;
  try {
    stat = fs.statSync(targetReal);
  } catch {
    throw new PathSecurityError(404, 'PATH_NOT_FOUND', 'This file isn’t available. It may have been moved or deleted.');
  }
  return { rootReal, targetReal, relPath, stat };
}
