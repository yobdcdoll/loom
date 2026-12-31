/**
 * Session store (LOOM shell S6): one project can hold many sessions, and one
 * session can hold many turns (each turn = one run linked by runId).
 *
 * Storage: `<dataDir>/sessions.json`
 *   { "version": 1, "sessions": [
 *       { id: "ses_<ts>_<rand>", projectId, title, agent: "claude-code",
 *         permission, model, claudeSessionId, closedAt: null, createdAt,
 *         updatedAt, turnCount, lastStatus, runs: [runId...] }
 *   ] }
 *
 * `closedAt` (issue #8 slice 3, D6) is an OPTIONAL additive field: an ISO
 * timestamp string when the user explicitly closed the session, null/absent
 * otherwise. Old stores without the field load as closedAt: null. There is no
 * `archived` duplicate. Group-level and session-level unknown keys are
 * preserved round-trip (read → write) so later slices (#9) can add fields
 * without this store dropping them.
 *
 * Contract (same spirit as projects.js):
 * - All functions are SYNCHRONOUS (fs sync) and read the file fresh on every
 *   call, so callers never observe a stale in-memory cache.
 * - A missing sessions.json is an empty store. Invalid JSON or a wrong shape
 *   throws SessionStoreError code SESSION_STORE_CORRUPT; it is never silently
 *   cleared or overwritten.
 * - Writes are atomic: serialized through a cross-process lock file
 *   (`sessions.json.lock`, created with O_EXCL) and written to a unique temp
 *   file in the same directory, fsynced, then renamed over sessions.json.
 * - Unknown session ids: reads return null; mutations throw
 *   SESSION_NOT_FOUND with `.sessionId`.
 * - Returned objects are deep copies; mutating them never mutates the store.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const SESSIONS_FILE_NAME = 'sessions.json';
export const SESSIONS_STORE_VERSION = 1;
const LOCK_FILE_NAME = 'sessions.json.lock';
const DEFAULT_LOCK_TIMEOUT_MS = 5000;
const STALE_LOCK_MS = 30_000;
const MAX_TITLE_LENGTH = 200;
const SESSION_ID_RE = /^ses_[A-Za-z0-9_-]+$/;
const DEFAULT_AGENT = 'claude-code';
const DEFAULT_PERMISSION = 'default';
const MAX_MODEL_LENGTH = 100;
const KNOWN_STATUSES = new Set(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'incomplete', 'missing']);
const SESSION_KNOWN_KEYS = new Set([
  'id',
  'projectId',
  'title',
  'agent',
  'permission',
  'model',
  'claudeSessionId',
  'closedAt',
  'createdAt',
  'updatedAt',
  'turnCount',
  'lastStatus',
  'runs',
]);

export class SessionStoreError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'SessionStoreError';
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
  return path.join(path.resolve(dataDir), SESSIONS_FILE_NAME);
}

function lockPath(dataDir) {
  return path.join(path.resolve(dataDir), LOCK_FILE_NAME);
}

function makeError(code, message, extra = {}) {
  return new SessionStoreError(code, message, extra);
}

function corrupt(message) {
  return makeError('SESSION_STORE_CORRUPT', message);
}

export function newSessionId(now = () => Date.now()) {
  const stamp = new Date(now()).toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  return `ses_${stamp}_${crypto.randomBytes(4).toString('hex')}`;
}

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      /* spin fallback */
    }
  }
}

/**
 * Cross-process exclusive lock around a read-modify-write of sessions.json.
 * Synchronous because the store API is synchronous. A lock file older than
 * STALE_LOCK_MS is considered abandoned and removed.
 */
function withStoreLock(dataDir, fn, { timeoutMs = DEFAULT_LOCK_TIMEOUT_MS } = {}) {
  fs.mkdirSync(path.resolve(dataDir), { recursive: true });
  const file = lockPath(dataDir);
  const started = Date.now();
  let fd = null;
  for (;;) {
    try {
      fd = fs.openSync(file, 'wx');
      break;
    } catch (err) {
      if (!err || err.code !== 'EEXIST') {
        throw makeError('SESSION_STORE_WRITE_FAILED', `cannot acquire sessions lock: ${err?.message ?? String(err)}`);
      }
      try {
        const stat = fs.statSync(file);
        if (Date.now() - stat.mtimeMs > STALE_LOCK_MS) {
          fs.rmSync(file, { force: true });
          continue;
        }
      } catch {
        // Lock disappeared between checks; retry immediately.
        continue;
      }
      if (Date.now() - started > timeoutMs) {
        throw makeError(
          'SESSION_STORE_LOCKED',
          `timed out waiting for sessions store lock after ${timeoutMs}ms`,
        );
      }
      sleepSync(15);
    }
  }
  try {
    fs.writeSync(fd, `${process.pid} ${Date.now()}\n`);
  } catch {
    /* lock content is diagnostic only */
  }
  try {
    return fn();
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      /* ignore */
    }
    try {
      fs.rmSync(file, { force: true });
    } catch {
      /* ignore */
    }
  }
}

function normalizeModel(model) {
  if (model === undefined || model === null) return null;
  if (typeof model !== 'string') throw new TypeError('session model must be a string or null');
  const trimmed = model.trim();
  if (trimmed === '') throw new TypeError('session model must be a non-empty string or null');
  if (trimmed.length > MAX_MODEL_LENGTH) {
    throw new TypeError(`session model must be at most ${MAX_MODEL_LENGTH} characters`);
  }
  return trimmed;
}

function validateSession(entry, file) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw corrupt(`Invalid session entry in ${file}: expected an object`);
  }
  const { id, projectId, title, agent, permission, claudeSessionId, createdAt, updatedAt, turnCount, lastStatus, runs } = entry;
  if (typeof id !== 'string' || !SESSION_ID_RE.test(id)) {
    throw corrupt(`Invalid session entry in ${file}: invalid id`);
  }
  if (typeof projectId !== 'string' || projectId === '') {
    throw corrupt(`Invalid session entry in ${file}: missing projectId for ${id}`);
  }
  if (typeof title !== 'string') {
    throw corrupt(`Invalid session entry in ${file}: missing title for ${id}`);
  }
  if (typeof agent !== 'string' || agent === '') {
    throw corrupt(`Invalid session entry in ${file}: missing agent for ${id}`);
  }
  if (typeof permission !== 'string' || permission === '') {
    throw corrupt(`Invalid session entry in ${file}: missing permission for ${id}`);
  }
  if (claudeSessionId !== null && typeof claudeSessionId !== 'string') {
    throw corrupt(`Invalid session entry in ${file}: invalid claudeSessionId for ${id}`);
  }
  if (typeof createdAt !== 'string' || typeof updatedAt !== 'string') {
    throw corrupt(`Invalid session entry in ${file}: invalid timestamps for ${id}`);
  }
  if (!Array.isArray(runs) || runs.some((r) => typeof r !== 'string' || r === '')) {
    throw corrupt(`Invalid session entry in ${file}: runs must be an array of run ids for ${id}`);
  }
  if (!Number.isInteger(turnCount) || turnCount < 0) {
    throw corrupt(`Invalid session entry in ${file}: invalid turnCount for ${id}`);
  }
  if (lastStatus !== null && typeof lastStatus !== 'string') {
    throw corrupt(`Invalid session entry in ${file}: invalid lastStatus for ${id}`);
  }
  let model = null;
  if (entry.model !== undefined && entry.model !== null) {
    if (typeof entry.model !== 'string' || entry.model.trim() === '' || entry.model.trim().length > MAX_MODEL_LENGTH) {
      throw corrupt(`Invalid session entry in ${file}: invalid model for ${id}`);
    }
    model = entry.model.trim();
  }
  let closedAt = null;
  if (entry.closedAt !== undefined && entry.closedAt !== null) {
    if (typeof entry.closedAt !== 'string' || entry.closedAt.trim() === '' || Number.isNaN(Date.parse(entry.closedAt))) {
      throw corrupt(`Invalid session entry in ${file}: invalid closedAt for ${id}`);
    }
    closedAt = entry.closedAt;
  }
  // Preserve unknown keys on the session object so forward-compatible fields
  // (#9 bots, etc.) survive read-modify-write cycles.
  const extra = {};
  for (const [key, value] of Object.entries(entry)) {
    if (!SESSION_KNOWN_KEYS.has(key)) extra[key] = value;
  }
  return {
    ...extra,
    id,
    projectId,
    title,
    agent,
    permission,
    model,
    claudeSessionId: claudeSessionId === '' ? null : claudeSessionId,
    closedAt,
    createdAt,
    updatedAt,
    turnCount: runs.length,
    lastStatus: lastStatus ?? null,
    runs: [...runs],
  };
}

function readStore(dataDir, { forWrite = false } = {}) {
  const file = storePath(dataDir);
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return { version: SESSIONS_STORE_VERSION, sessions: [] };
    if (forWrite) {
      throw makeError('SESSION_STORE_WRITE_FAILED', `cannot read ${file}: ${err?.message ?? String(err)}`);
    }
    throw makeError('SESSION_STORE_READ_FAILED', `cannot read ${file}: ${err?.message ?? String(err)}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw corrupt(`Invalid JSON in ${file}: ${err?.message ?? String(err)}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw corrupt(`Invalid sessions store in ${file}: expected an object`);
  }
  if (parsed.version !== SESSIONS_STORE_VERSION) {
    throw corrupt(`Unsupported sessions store version in ${file}: ${String(parsed.version)}`);
  }
  if (!Array.isArray(parsed.sessions)) {
    throw corrupt(`Invalid sessions store in ${file}: missing sessions array`);
  }
  const seen = new Set();
  const sessions = parsed.sessions.map((entry) => {
    const session = validateSession(entry, file);
    if (seen.has(session.id)) throw corrupt(`Duplicate session id in ${file}: ${session.id}`);
    seen.add(session.id);
    return session;
  });
  // Keep unknown top-level keys (future store metadata) intact on rewrite.
  return { ...parsed, version: SESSIONS_STORE_VERSION, sessions };
}

function writeStore(dataDir, store) {
  const file = storePath(dataDir);
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const payload = `${JSON.stringify(store, null, 2)}\n`;
  const tmp = path.join(dir, `${SESSIONS_FILE_NAME}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx');
    fs.writeSync(fd, payload, 0, 'utf8');
    try {
      fs.fsyncSync(fd);
    } catch {
      /* fsync may be unsupported on some filesystems */
    }
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, file);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
    throw makeError('SESSION_STORE_WRITE_FAILED', `cannot write ${file}: ${err?.message ?? String(err)}`);
  }
}

function cloneSession(session) {
  return { ...session, runs: [...session.runs] };
}

function sortSessions(sessions) {
  return [...sessions].sort((a, b) => {
    const u = String(b.updatedAt).localeCompare(String(a.updatedAt));
    if (u !== 0) return u;
    const c = String(b.createdAt).localeCompare(String(a.createdAt));
    if (c !== 0) return c;
    return String(a.id).localeCompare(String(b.id));
  });
}

function normalizeTitle(title) {
  if (typeof title !== 'string') throw new TypeError('session title must be a string');
  const trimmed = title.trim();
  if (trimmed === '') throw new TypeError('session title must be a non-empty string');
  if (trimmed.length > MAX_TITLE_LENGTH) {
    throw new TypeError(`session title must be at most ${MAX_TITLE_LENGTH} characters`);
  }
  return trimmed;
}

function nowIso(now) {
  if (typeof now === 'function') return new Date(now()).toISOString();
  if (now instanceof Date) return now.toISOString();
  if (typeof now === 'string' && !Number.isNaN(Date.parse(now))) return new Date(now).toISOString();
  return new Date().toISOString();
}

/**
 * Create a session record. `title` defaults to a short form of the first
 * goal/title passed by the caller (required here: a non-empty string).
 */
export function createSession(dataDir, input = {}) {
  assertDataDir(dataDir);
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('createSession requires an options object');
  }
  const {
    projectId,
    title,
    agent = DEFAULT_AGENT,
    permission = DEFAULT_PERMISSION,
    model = null,
    claudeSessionId = null,
    id,
    now,
  } = input;
  if (typeof projectId !== 'string' || projectId.trim() === '') {
    throw new TypeError('projectId must be a non-empty string');
  }
  const cleanTitle = normalizeTitle(title);
  if (typeof agent !== 'string' || agent.trim() === '') throw new TypeError('agent must be a non-empty string');
  if (typeof permission !== 'string' || permission.trim() === '') throw new TypeError('permission must be a non-empty string');
  const cleanModel = normalizeModel(model);
  if (claudeSessionId !== null && (typeof claudeSessionId !== 'string' || claudeSessionId.trim() === '')) {
    throw new TypeError('claudeSessionId must be null or a non-empty string');
  }
  const sessionId = id === undefined ? newSessionId() : id;
  if (typeof sessionId !== 'string' || !SESSION_ID_RE.test(sessionId)) {
    throw new TypeError('id must match ses_<ts>_<rand>');
  }
  const stamp = nowIso(now);
  return withStoreLock(dataDir, () => {
    const store = readStore(dataDir, { forWrite: true });
    if (store.sessions.some((s) => s.id === sessionId)) {
      throw makeError('SESSION_EXISTS', `session already exists: ${sessionId}`, { sessionId });
    }
    const session = {
      id: sessionId,
      projectId: projectId.trim(),
      title: cleanTitle,
      agent: agent.trim(),
      permission: permission.trim(),
      model: cleanModel,
      claudeSessionId: claudeSessionId === null ? null : claudeSessionId.trim(),
      closedAt: null,
      createdAt: stamp,
      updatedAt: stamp,
      turnCount: 0,
      lastStatus: null,
      runs: [],
    };
    store.sessions.push(session);
    writeStore(dataDir, store);
    return cloneSession(session);
  });
}

export function getSession(dataDir, id) {
  assertDataDir(dataDir);
  if (typeof id !== 'string' || id === '') return null;
  const store = readStore(dataDir);
  const found = store.sessions.find((s) => s.id === id);
  return found ? cloneSession(found) : null;
}

export function listSessions(dataDir, { projectId } = {}) {
  assertDataDir(dataDir);
  if (projectId !== undefined && projectId !== null && typeof projectId !== 'string') {
    throw new TypeError('projectId filter must be a string');
  }
  const store = readStore(dataDir);
  const filtered = projectId ? store.sessions.filter((s) => s.projectId === projectId) : store.sessions;
  return sortSessions(filtered).map(cloneSession);
}

/**
 * Update a session's editable fields (`title` and/or `model`). At least one
 * must be provided; `model: null` clears back to the agent default.
 */
export function updateSession(dataDir, id, input = {}) {
  assertDataDir(dataDir);
  if (typeof id !== 'string' || id === '') throw new TypeError('session id must be a non-empty string');
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('updateSession requires an options object');
  }
  const hasTitle = input.title !== undefined;
  const hasModel = input.model !== undefined;
  if (!hasTitle && !hasModel) throw new TypeError('updateSession requires title or model');
  const cleanTitle = hasTitle ? normalizeTitle(input.title) : null;
  const cleanModel = hasModel ? normalizeModel(input.model) : null;
  return withStoreLock(dataDir, () => {
    const store = readStore(dataDir, { forWrite: true });
    const session = store.sessions.find((s) => s.id === id);
    if (!session) throw makeError('SESSION_NOT_FOUND', `session not found: ${id}`, { sessionId: id });
    if (hasTitle) session.title = cleanTitle;
    if (hasModel) session.model = cleanModel;
    session.updatedAt = new Date().toISOString();
    writeStore(dataDir, store);
    return cloneSession(session);
  });
}

export function renameSession(dataDir, id, title) {
  return updateSession(dataDir, id, { title });
}

/**
 * Explicitly close a session (issue #8 slice 3, D6). Sets `closedAt` to an ISO
 * timestamp unless the session is already closed (idempotent: keeps the first
 * `closedAt`). `updatedAt` is left untouched so closing does not rewrite the
 * session's last activity; the close timestamp lives in `closedAt`.
 */
export function closeSession(dataDir, id, input = {}) {
  assertDataDir(dataDir);
  if (typeof id !== 'string' || id === '') throw new TypeError('session id must be a non-empty string');
  if (input !== null && input !== undefined && (typeof input !== 'object' || Array.isArray(input))) {
    throw new TypeError('closeSession requires an options object');
  }
  const now = input?.now;
  return withStoreLock(dataDir, () => {
    const store = readStore(dataDir, { forWrite: true });
    const session = store.sessions.find((s) => s.id === id);
    if (!session) throw makeError('SESSION_NOT_FOUND', `session not found: ${id}`, { sessionId: id });
    if (typeof session.closedAt !== 'string' || session.closedAt === '') {
      session.closedAt = nowIso(now);
      writeStore(dataDir, store);
    }
    return cloneSession(session);
  });
}

/**
 * Reopen a closed session: clears `closedAt` back to null (idempotent). The
 * derived column after reopening is `Done` when the session has finished
 * turns (keeping the last outcome badge) and `Idle` when it never ran.
 */
export function reopenSession(dataDir, id) {
  assertDataDir(dataDir);
  if (typeof id !== 'string' || id === '') throw new TypeError('session id must be a non-empty string');
  return withStoreLock(dataDir, () => {
    const store = readStore(dataDir, { forWrite: true });
    const session = store.sessions.find((s) => s.id === id);
    if (!session) throw makeError('SESSION_NOT_FOUND', `session not found: ${id}`, { sessionId: id });
    if (session.closedAt !== null) {
      session.closedAt = null;
      writeStore(dataDir, store);
    }
    return cloneSession(session);
  });
}

/**
 * Append a run (turn) to a session and mark it queued/running. If the run id is
 * already recorded, it is not duplicated (status is still updated).
 */
export function appendSessionRun(dataDir, id, input = {}) {
  assertDataDir(dataDir);
  if (typeof id !== 'string' || id === '') throw new TypeError('session id must be a non-empty string');
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('appendSessionRun requires an options object');
  }
  const { runId, status = 'queued', claudeSessionId, now } = input;
  if (typeof runId !== 'string' || runId.trim() === '') {
    throw new TypeError('runId must be a non-empty string');
  }
  if (status !== null && (typeof status !== 'string' || status === '')) {
    throw new TypeError('status must be a non-empty string or null');
  }
  if (claudeSessionId !== undefined && claudeSessionId !== null && typeof claudeSessionId !== 'string') {
    throw new TypeError('claudeSessionId must be a string or null');
  }
  const stamp = nowIso(now);
  return withStoreLock(dataDir, () => {
    const store = readStore(dataDir, { forWrite: true });
    const session = store.sessions.find((s) => s.id === id);
    if (!session) throw makeError('SESSION_NOT_FOUND', `session not found: ${id}`, { sessionId: id });
    if (!session.runs.includes(runId)) session.runs.push(runId);
    session.turnCount = session.runs.length;
    if (status !== null) session.lastStatus = status;
    if (typeof claudeSessionId === 'string' && claudeSessionId.trim() !== '') {
      session.claudeSessionId = claudeSessionId.trim();
    }
    session.updatedAt = stamp;
    writeStore(dataDir, store);
    return cloneSession(session);
  });
}

/**
 * Update the terminal/summary status of an existing run in a session. If
 * `runId` is given it must already be recorded in `session.runs`.
 * `claudeSessionId`, when a non-empty string, is written to the session.
 */
export function updateSessionRun(dataDir, id, input = {}) {
  assertDataDir(dataDir);
  if (typeof id !== 'string' || id === '') throw new TypeError('session id must be a non-empty string');
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('updateSessionRun requires an options object');
  }
  const { runId, status, claudeSessionId, now } = input;
  if (status !== undefined && (typeof status !== 'string' || status === '')) {
    throw new TypeError('status must be a non-empty string');
  }
  if (claudeSessionId !== undefined && claudeSessionId !== null && typeof claudeSessionId !== 'string') {
    throw new TypeError('claudeSessionId must be a string or null');
  }
  const stamp = nowIso(now);
  return withStoreLock(dataDir, () => {
    const store = readStore(dataDir, { forWrite: true });
    const session = store.sessions.find((s) => s.id === id);
    if (!session) throw makeError('SESSION_NOT_FOUND', `session not found: ${id}`, { sessionId: id });
    if (runId !== undefined) {
      if (typeof runId !== 'string' || !session.runs.includes(runId)) {
        throw makeError('SESSION_RUN_NOT_FOUND', `run ${String(runId)} is not part of session ${id}`, {
          sessionId: id,
          runId,
        });
      }
    }
    if (status !== undefined) session.lastStatus = status;
    if (typeof claudeSessionId === 'string' && claudeSessionId.trim() !== '') {
      session.claudeSessionId = claudeSessionId.trim();
    }
    session.updatedAt = stamp;
    writeStore(dataDir, store);
    return cloneSession(session);
  });
}

/** Test/diagnostic helper: statuses the store may record. */
export function isKnownSessionStatus(status) {
  return KNOWN_STATUSES.has(status);
}
