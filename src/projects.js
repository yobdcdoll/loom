/**
 * Workspace/project persistence store (BATON B light workbench).
 *
 * Storage: `<dataDir>/projects.json`
 *   { "version": 1, "projects": [
 *       { id, name, dir, defaultAgent, createdAt, updatedAt }
 *   ] }
 *
 * Contract:
 * - All API functions are SYNCHRONOUS (fs sync) and operate on a fresh read of
 *   the file, so concurrent processes never observe a stale in-memory cache.
 * - A missing projects.json is treated as an empty store. A file that is not
 *   valid JSON, or does not have the expected `{ version: 1, projects: [] }`
 *   shape, throws ProjectStoreError with code `PROJECT_STORE_CORRUPT` and is
 *   never silently cleared/overwritten.
 * - Writes are atomic: payload is written to a unique temp file in the same
 *   directory, flushed by close, then renamed over projects.json.
 *
 * Path rules (dir):
 * - Stored `dir` is an absolute path (`path.resolve`). It must exist and be a
 *   directory at add/update time, otherwise ProjectStoreError code
 *   `PROJECT_DIR_INVALID`. Symlinks to directories are accepted (statSync).
 * - Duplicate detection compares a lexical key, not realpath:
 *     * all platforms: resolve `.`/`..`, normalize separators, strip trailing
 *       separators (except filesystem root);
 *     * win32: drive letter uppercased for storage; comparison is
 *       case-insensitive (entire path lowercased), so `C:/Foo`, `c:\foo\` and
 *       `C:\FOO` are the same project directory;
 *     * POSIX: comparison is case-sensitive (`/tmp/Foo` != `/tmp/foo`).
 *   Symlink/junction aliases and Windows 8.3 short names are NOT unified.
 *
 * Errors:
 * - `ProjectStoreError` (subclass of Error) carries `.code`:
 *     PROJECT_DIR_INVALID, PROJECT_EXISTS (with `.existingId`),
 *     PROJECT_NOT_FOUND (with `.projectId`), PROJECT_STORE_CORRUPT,
 *     PROJECT_STORE_READ_FAILED, PROJECT_STORE_WRITE_FAILED.
 * - Wrong argument types (non-string dataDir, non-object patch, non-string
 *   name/defaultAgent) throw TypeError. `defaultAgent` defaults to
 *   "claude-code" when omitted (ADR v3 §4: the shell remembers the last chosen
 *   agent; phase 1 only ships claude-code).
 *
 * Ordering: `listProjects` returns newest-activity first, stably:
 *   updatedAt DESC, then createdAt DESC, then id ASC.
 * Returned project objects are shallow copies; mutating them does not mutate
 * the store.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const PROJECTS_FILE_NAME = 'projects.json';
export const PROJECTS_STORE_VERSION = 1;

export class ProjectStoreError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'ProjectStoreError';
    this.code = code;
    Object.assign(this, extra);
  }
}

function assertDataDir(dataDir) {
  if (typeof dataDir !== 'string' || dataDir.trim() === '') {
    throw new TypeError('dataDir must be a non-empty string');
  }
}

function storePath(dataDir) {
  return path.join(path.resolve(dataDir), PROJECTS_FILE_NAME);
}

function isWindows() {
  return process.platform === 'win32';
}

/** Resolve to the canonical absolute form that is stored in projects.json. */
function toStoredDir(dir) {
  let resolved = path.resolve(dir);
  if (isWindows()) {
    resolved = resolved.replace(/\//g, '\\');
    // Uppercase the drive letter only (e.g. "d:\work" -> "D:\work").
    resolved = resolved.replace(/^[a-z]:/, (m) => m.toUpperCase());
  }
  return resolved;
}

/** Lexical comparison key for duplicate detection / lookup. */
function dirCompareKey(dir) {
  const resolved = toStoredDir(dir);
  return isWindows() ? resolved.toLowerCase() : resolved;
}

function resolveAndValidateDir(dir) {
  if (typeof dir !== 'string' || dir.trim() === '') {
    throw new ProjectStoreError('PROJECT_DIR_INVALID', 'Project directory must be a non-empty string');
  }
  let resolved;
  try {
    resolved = toStoredDir(dir);
  } catch (err) {
    throw new ProjectStoreError('PROJECT_DIR_INVALID', `Invalid project directory "${dir}": ${err.message}`);
  }
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch (err) {
    throw new ProjectStoreError(
      'PROJECT_DIR_INVALID',
      `Project directory does not exist or is inaccessible: ${resolved} (${err.code ?? err.message})`,
    );
  }
  if (!stat.isDirectory()) {
    throw new ProjectStoreError('PROJECT_DIR_INVALID', `Project path is not a directory: ${resolved}`);
  }
  return resolved;
}

function defaultNameForDir(resolvedDir) {
  const base = path.basename(resolvedDir);
  return base === '' ? resolvedDir : base;
}

function normalizeName(name, resolvedDir) {
  if (name === undefined || name === null) return defaultNameForDir(resolvedDir);
  if (typeof name !== 'string') {
    throw new TypeError('Project name must be a string');
  }
  const trimmed = name.trim();
  return trimmed === '' ? defaultNameForDir(resolvedDir) : trimmed;
}

function normalizeDefaultAgent(value, fallback = 'claude-code') {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'string') {
    throw new TypeError('defaultAgent must be a non-empty string');
  }
  const trimmed = value.trim();
  if (trimmed === '') throw new TypeError('defaultAgent must be a non-empty string');
  return trimmed;
}

function corrupt(message) {
  return new ProjectStoreError('PROJECT_STORE_CORRUPT', message);
}

function normalizeStoredProject(entry, file) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw corrupt(`Invalid project entry in ${file}: expected an object`);
  }
  const { id, name, dir, createdAt, updatedAt } = entry;
  if (typeof id !== 'string' || id === '') {
    throw corrupt(`Invalid project entry in ${file}: missing string id`);
  }
  if (typeof name !== 'string') {
    throw corrupt(`Invalid project entry in ${file}: missing string name for ${id}`);
  }
  if (typeof dir !== 'string' || dir === '') {
    throw corrupt(`Invalid project entry in ${file}: missing string dir for ${id}`);
  }
  if (typeof createdAt !== 'string' || typeof updatedAt !== 'string') {
    throw corrupt(`Invalid project entry in ${file}: missing timestamps for ${id}`);
  }
  let defaultAgent = 'claude-code';
  if (entry.defaultAgent !== undefined && entry.defaultAgent !== null) {
    if (typeof entry.defaultAgent !== 'string' || entry.defaultAgent.trim() === '') {
      throw corrupt(`Invalid project entry in ${file}: defaultAgent for ${id} must be a non-empty string`);
    }
    defaultAgent = entry.defaultAgent.trim();
  }
  return {
    id,
    name,
    dir,
    defaultAgent,
    createdAt,
    updatedAt,
  };
}

function readStore(dataDir) {
  const file = storePath(dataDir);
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { version: PROJECTS_STORE_VERSION, projects: [] };
    }
    throw new ProjectStoreError(
      'PROJECT_STORE_READ_FAILED',
      `Failed to read projects store ${file}: ${err.message}`,
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw corrupt(`Projects store ${file} is not valid JSON: ${err.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw corrupt(`Projects store ${file} must be a JSON object`);
  }
  if (parsed.version !== PROJECTS_STORE_VERSION) {
    throw corrupt(
      `Projects store ${file} has unsupported version ${JSON.stringify(parsed.version)} (expected ${PROJECTS_STORE_VERSION})`,
    );
  }
  if (!Array.isArray(parsed.projects)) {
    throw corrupt(`Projects store ${file} must contain a "projects" array`);
  }
  return {
    version: PROJECTS_STORE_VERSION,
    projects: parsed.projects.map((entry) => normalizeStoredProject(entry, file)),
  };
}

function writeStore(dataDir, store) {
  const resolvedDataDir = path.resolve(dataDir);
  const file = path.join(resolvedDataDir, PROJECTS_FILE_NAME);
  const tmpFile = path.join(
    resolvedDataDir,
    `.${PROJECTS_FILE_NAME}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  );
  const payload = `${JSON.stringify({ version: PROJECTS_STORE_VERSION, projects: store.projects }, null, 2)}\n`;
  try {
    fs.mkdirSync(resolvedDataDir, { recursive: true });
    fs.writeFileSync(tmpFile, payload, { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(tmpFile, file);
  } catch (err) {
    try {
      fs.rmSync(tmpFile, { force: true });
    } catch {
      /* best effort cleanup */
    }
    throw new ProjectStoreError(
      'PROJECT_STORE_WRITE_FAILED',
      `Failed to write projects store ${file}: ${err.message}`,
    );
  }
}

function makeProjectId(projects) {
  const taken = new Set(projects.map((p) => p.id));
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const id = `prj_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    if (!taken.has(id)) return id;
  }
  throw new ProjectStoreError('PROJECT_STORE_WRITE_FAILED', 'Unable to generate a unique project id');
}

function compareProjects(a, b) {
  // Newest activity first; tie-break on createdAt, then id for stability.
  const byUpdated = String(b.updatedAt).localeCompare(String(a.updatedAt));
  if (byUpdated !== 0) return byUpdated;
  const byCreated = String(b.createdAt).localeCompare(String(a.createdAt));
  if (byCreated !== 0) return byCreated;
  return String(a.id).localeCompare(String(b.id));
}

/**
 * List projects, newest activity first (updatedAt DESC, createdAt DESC, id ASC).
 * @param {string} dataDir
 */
export function listProjects(dataDir) {
  assertDataDir(dataDir);
  const store = readStore(dataDir);
  return store.projects
    .slice()
    .sort(compareProjects)
    .map((p) => ({ ...p }));
}

/**
 * Look up a project by id. Returns null when the store is missing/empty or the
 * id is not found. Invalid store contents still throw PROJECT_STORE_CORRUPT.
 * @param {string} dataDir
 * @param {string} id
 */
export function getProject(dataDir, id) {
  assertDataDir(dataDir);
  if (typeof id !== 'string' || id === '') return null;
  const store = readStore(dataDir);
  const found = store.projects.find((p) => p.id === id);
  return found ? { ...found } : null;
}

/**
 * Add a project for an existing directory.
 * @param {string} dataDir
 * @param {{ name?: string|null, dir: string, defaultAgent?: string }} input
 *   `name` defaults to the directory basename; `defaultAgent` defaults to
 *   "claude-code".
 */
export function addProject(dataDir, input = {}) {
  assertDataDir(dataDir);
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('addProject expects an object like { dir, name?, defaultAgent? }');
  }
  const { name, dir, defaultAgent } = input;
  const resolvedDir = resolveAndValidateDir(dir);
  const store = readStore(dataDir);

  const key = dirCompareKey(resolvedDir);
  const existing = store.projects.find((p) => dirCompareKey(p.dir) === key);
  if (existing) {
    throw new ProjectStoreError(
      'PROJECT_EXISTS',
      `A project for directory ${resolvedDir} already exists (id: ${existing.id})`,
      { existingId: existing.id },
    );
  }

  const now = new Date().toISOString();
  const project = {
    id: makeProjectId(store.projects),
    name: normalizeName(name, resolvedDir),
    dir: resolvedDir,
    defaultAgent: normalizeDefaultAgent(defaultAgent),
    createdAt: now,
    updatedAt: now,
  };
  store.projects.push(project);
  writeStore(dataDir, store);
  return { ...project };
}

/**
 * Update mutable fields (name, dir, defaultAgent) of an existing project.
 * Any provided `dir` is re-validated and duplicate-checked against other
 * projects. `updatedAt` is always refreshed on success.
 * Throws PROJECT_NOT_FOUND when `id` does not exist.
 */
export function updateProject(dataDir, id, patch = {}) {
  assertDataDir(dataDir);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new TypeError('updateProject expects a patch object');
  }
  const store = readStore(dataDir);
  const index = store.projects.findIndex((p) => p.id === id);
  if (index === -1) {
    throw new ProjectStoreError('PROJECT_NOT_FOUND', `Project not found: ${id}`, { projectId: id });
  }
  const current = store.projects[index];
  const next = { ...current };

  if (Object.prototype.hasOwnProperty.call(patch, 'name') && patch.name !== undefined) {
    next.name = normalizeName(patch.name, next.dir);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'dir') && patch.dir !== undefined) {
    const resolvedDir = resolveAndValidateDir(patch.dir);
    const key = dirCompareKey(resolvedDir);
    const duplicate = store.projects.find((p, i) => i !== index && dirCompareKey(p.dir) === key);
    if (duplicate) {
      throw new ProjectStoreError(
        'PROJECT_EXISTS',
        `A project for directory ${resolvedDir} already exists (id: ${duplicate.id})`,
        { existingId: duplicate.id },
      );
    }
    next.dir = resolvedDir;
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'defaultAgent') && patch.defaultAgent !== undefined) {
    next.defaultAgent = normalizeDefaultAgent(patch.defaultAgent, current.defaultAgent);
  }

  next.updatedAt = new Date().toISOString();
  store.projects[index] = next;
  writeStore(dataDir, store);
  return { ...next };
}

/**
 * Find a project whose stored dir matches `dir` under the lexical path rules
 * documented above. Returns null when not found (including invalid/missing dir
 * input or a nonexistent directory path). Does not require the path to exist.
 */
export function findProjectByDir(dataDir, dir) {
  assertDataDir(dataDir);
  if (typeof dir !== 'string' || dir.trim() === '') return null;
  let key;
  try {
    key = dirCompareKey(dir);
  } catch {
    return null;
  }
  const store = readStore(dataDir);
  const found = store.projects.find((p) => dirCompareKey(p.dir) === key);
  return found ? { ...found } : null;
}
