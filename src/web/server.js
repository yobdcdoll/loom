/**
 * Local Web server for the LOOM thin shell (ADR v3, zero dependencies).
 *
 * - Binds 127.0.0.1 by default; no auth (local desktop-style shell).
 * - Each session = one external agent CLI subprocess (Claude Code) wrapped by
 *   src/runner.js; the UI only projects events and reads run artifacts.
 * - Per-project mutex: in-memory Map<normalizedDir, runId>; a second run in the
 *   same directory while one is active -> 409 {code:"PROJECT_BUSY", activeRunId}.
 *   Different directories run in parallel; terminal/cancel releases the lock;
 *   runs left without a terminal event after a restart do not hold a lock.
 *
 * API:
 *   GET  /api/health                     -> { ok: true }
 *   POST /api/fs/pick-directory          { initialDir? } -> { path } | { path:null } (cancel) | 409 PICKER_BUSY | 504 PICKER_TIMEOUT | 500/501
 *   GET  /api/agents                     -> [{ id, displayName, available, version, permissionProfiles[], models[], defaultModel, modelsSource }]
 *   GET  /api/projects                   -> { projects: [...] }
 *   POST /api/projects                   { dir, name?, defaultAgent? } -> 201 project | 400/409
 *   POST /api/runs                       { projectId?|dir, goal, agent?, permission?, model?, parentRunId?, resumeOf? } -> 201 { runId }
 *   GET  /api/runs?projectId=            -> { runs: [summary...] }  (projectId=unassigned for legacy/unassigned)
 *   GET  /api/runs/:id                   -> summary (legacy:true for old v0 logs)
 *   GET  /api/runs/:id/events            -> text/event-stream (replay + live; final `event: summary`)
 *   POST /api/runs/:id/cancel            -> 202 { runId, status:'cancelling', cancelled:true } | 200 | 409
 *   POST /api/runs/:id/messages          { text } -> 200 { messageId } (append while run active; 409 RUN_NOT_ACTIVE otherwise; 409 FOLLOWUP_UNSUPPORTED for agents with supportsFollowup:false e.g. Codex; 400 empty text)
 *   GET  /api/runs/:id/actions           -> { runId, actions: [...] }
 *   POST /api/runs/:id/actions           { type, payload?, actor? } -> 201 { action }
 *   GET  /api/runs/:id/patch             -> workspace.patch text/plain
 *   GET  /api/projects/:id/sessions      -> { sessions: [...] }
 *   POST /api/projects/:id/sessions      { goal, agent?, permission?, model? } -> 201 { sessionId, runId, turnIndex:1, model }
 *   GET  /api/sessions/:id               -> session detail + turns:[...]
 *   PATCH /api/sessions/:id              { title?, model? } -> updated session detail
 *   POST /api/sessions/:id/close         { stop?: boolean } -> 200 { session, closing, activeRunId } (409 SESSION_RUNNING unless stop:true)
 *   POST /api/sessions/:id/reopen        -> 200 { session } (idempotent)
 *   GET  /api/board?projectId=<id>       -> { generatedAt, columns, cards, counts } (read-only board aggregation)
 *   GET  /api/active-runs                -> { runs: [snapshot...] } (in-memory running runs, sorted by startedAt)
 *   GET  /api/active-runs/events         -> text/event-stream (`event: snapshot` initially + on every change)
 *   POST /api/sessions/:id/turns         { goal, model? } -> 201 { runId, turnIndex, sessionId, model } (resume, 409 SESSION_NOT_RESUMABLE)
 *   GET  /api/sessions/:id/transcript?format=jsonl|html|json&redact=1|0&maxBytes=N
 *                                        -> normalized transcript (jsonl attachment / html inline / json inline)
 *   GET  /api/sessions/:id/file?path=<rel>             -> read-only UTF-8 text file preview (1 MiB cap, realpath confined)
 *   GET  /api/sessions/:id/files                       -> bounded project file list (changed annotated)
 *   GET  /api/sessions/:id/changes?scope=session|turn&runId=<id> -> parsed archived workspace changes / diff hunks
 *   GET  /                                             -> static UI (index.html / app.js / styles.css / markdown.js / path-utils.js / right-panel-model.js / board-model.js / subagent-model.js)
 *
 * Sessions (S6): a project can hold many sessions; a session holds turns
 * (each turn is one run in `runs`, ordered). Turn 1 records the agent session
 * id in session.claudeSessionId on success (Claude Code: LOOM-generated UUID;
 * Codex: thread_id from thread.started); turn N resumes it with resumeOf
 * { sessionId: claudeSessionId, parentRunId } (Claude SDK resume / Codex
 * `exec resume <thread_id>`).
 * The per-project directory mutex still allows only one active run per
 * project, so it also serializes turns inside one session. Legacy
 * `POST /api/runs` stays unchanged: without a session it creates a standalone
 * single run (not attached to any session).
 *
 * Legacy runs (old v0 event logs without task.agent) are read-only: they are
 * listed with legacy:true and assigned to a project by matching
 * run.queued.workspace.dir against registered project dirs; unmatched ones go
 * to the `unassigned` group. Their logs are never rewritten.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { readEvents } from '../events.js';
import { replayEvents } from '../replay.js';
import { runTask, newRunId, normalizeDirKey, getActiveRun, DEFAULT_DATA_DIR, resolveDefaultDataDir } from '../runner.js';
import { createActiveRunRegistry } from '../active-runs.js';
import { isTerminalState } from '../run-state.js';
import { formatSseEvent, formatSseSummary, SSE_HEADERS } from '../transport.js';
import { performAction, readActions, runDirFor } from '../actions.js';
import {
  listProjects,
  getProject,
  addProject,
  ProjectStoreError,
} from '../projects.js';
import {
  createSession,
  getSession,
  listSessions,
  updateSession,
  appendSessionRun,
  updateSessionRun,
  closeSession,
  reopenSession,
  newSessionId,
  SessionStoreError,
} from '../sessions.js';
import { deriveSessionCard, countBoardCards, BOARD_COLUMNS, BOARD_MAX_SESSIONS } from '../board.js';
import * as agentRegistry from '../agents/index.js';
import {
  getSettings,
  updateSettings,
  DEFAULT_SETTINGS,
  SettingsStoreError,
} from '../settings.js';
import {
  createDirectoryPicker,
  PickDirectoryError,
} from './pick-directory.js';
import {
  buildSessionTranscript,
  serializeTranscriptJsonl,
  serializeTranscriptHtml,
  serializeTranscriptJson,
  resolveReportedModel,
  transcriptFileName,
  transcriptContentType,
  DEFAULT_MAX_EXPORT_BYTES,
  MIN_MAX_BYTES,
} from '../transcript.js';
import { readProjectFile, listProjectFiles, FileAccessError, MAX_LIST_FILES } from '../files.js';
import { buildSessionChanges, ChangesError } from '../changes.js';
import { PathSecurityError } from '../paths.js';

const PUBLIC_DIR = path.join(import.meta.dirname, 'public');
const MAX_BODY_BYTES = 1024 * 1024;
const HEARTBEAT_MS = 15_000;
const RUN_ID_RE = /^[A-Za-z0-9_-]+$/;
const SESSION_ID_RE = /^ses_[A-Za-z0-9_-]+$/;
const DEFAULT_AGENT_ID = 'claude-code';
const UNASSIGNED_ALIASES = new Set(['unassigned', '__unassigned__', 'legacy']);
const PACKAGE_VERSION = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
    return typeof pkg.version === 'string' && pkg.version ? pkg.version : null;
  } catch {
    return null;
  }
})();

/** Open the server's own data directory in the OS file manager (no user input paths). */
function defaultOpenDataDir(dir) {
  const cmd = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const child = spawn(cmd, [dir], { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
  return cmd;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

class HttpError extends Error {
  constructor(status, message, extra = undefined) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

function sendJson(res, status, body) {
  if (res.writableEnded) return;
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  res.end(text);
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) throw new HttpError(413, 'request body is too large');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (raw === '') return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'request body is not valid JSON');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'request body must be a JSON object');
  }
  return parsed;
}

function assertRunId(runId) {
  if (typeof runId !== 'string' || !RUN_ID_RE.test(runId)) {
    throw new HttpError(400, 'invalid run id');
  }
}

function assertSessionId(sessionId) {
  if (typeof sessionId !== 'string' || !SESSION_ID_RE.test(sessionId)) {
    throw new HttpError(400, 'invalid session id');
  }
}

function deriveSessionTitle(goal) {
  const first = String(goal ?? '')
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .find((l) => l !== '');
  if (!first) return 'New session';
  return first.length <= 80 ? first : `${first.slice(0, 79)}…`;
}

function eventsFileFor(dataDir, runId) {
  return path.join(runDirFor({ dataDir, runId }), 'events.jsonl');
}

function readDiskSummary(dataDir, runId) {
  try {
    const file = eventsFileFor(dataDir, runId);
    if (!fs.existsSync(file)) return null;
    const events = readEvents(file);
    if (events.length === 0) return null;
    return replayEvents(events);
  } catch {
    return null;
  }
}

const MAX_MODEL_LENGTH = 100;
const NO_MODEL_FALLBACK = Object.freeze([{ value: null, displayName: 'Default model', isDefault: true }]);

function sanitizeModels(raw) {
  if (!Array.isArray(raw)) return null;
  const out = [];
  const seen = new Set();
  for (const m of raw) {
    if (!m || typeof m !== 'object') continue;
    const value = m.value === null ? null : typeof m.value === 'string' ? m.value : null;
    const displayName =
      typeof m.displayName === 'string' && m.displayName.trim() ? m.displayName.trim() : value ?? 'Default model';
    const key = value === null ? '__default__' : value;
    if (seen.has(key)) continue;
    seen.add(key);
    const item = { value, displayName };
    if (m.isDefault === true) item.isDefault = true;
    out.push(item);
  }
  return out.length ? out : null;
}

async function resolveAgentModels(adapter) {
  try {
    if (adapter && typeof adapter.listModels === 'function') {
      const res = await adapter.listModels();
      const list = Array.isArray(res) ? { models: res, source: 'sdk' } : res;
      const models = sanitizeModels(list?.models);
      if (models) {
        return { models, source: list?.source === 'sdk' ? 'sdk' : 'fallback' };
      }
    } else if (adapter && Array.isArray(adapter.models)) {
      const models = sanitizeModels(adapter.models);
      if (models) return { models, source: adapter.modelsSource === 'sdk' ? 'sdk' : 'fallback' };
    }
  } catch {
    /* fall through to static fallback */
  }
  return { models: NO_MODEL_FALLBACK.map((m) => ({ ...m })), source: 'fallback' };
}

async function serializeAgent(adapter) {
  let detection = { available: false };
  try {
    if (typeof adapter.detect === 'function') detection = adapter.detect() ?? detection;
  } catch (err) {
    detection = { available: false, reason: err?.message ?? String(err) };
  }
  const profiles = Object.values(adapter.permissionProfiles ?? {}).map((p) => ({
    id: p.id,
    label: p.label,
    description: p.description,
    isSandbox: p.isSandbox === true,
  }));
  const { models, source: modelsSource } = await resolveAgentModels(adapter);
  const defaultItem = models.find((m) => m.isDefault === true) ?? null;
  const out = {
    id: adapter.id,
    displayName: adapter.displayName,
    available: detection.available === true,
    version: typeof detection.version === 'string' ? detection.version : null,
    permissionProfiles: profiles,
    defaultPermission: 'default',
    models,
    defaultModel: defaultItem ? defaultItem.value : null,
    modelsSource,
    capabilities:
      adapter.capabilities && typeof adapter.capabilities === 'object' ? { ...adapter.capabilities } : {},
  };
  if (typeof detection.command === 'string') out.command = detection.command;
  if (typeof detection.reason === 'string') out.reason = detection.reason;
  if (typeof detection.sdkVersion === 'string') out.sdkVersion = detection.sdkVersion;
  if (typeof detection.kind === 'string') out.entryKind = detection.kind;
  return out;
}

function parseModelInput(value, { allowNull = true } = {}) {
  if (value === undefined) return undefined;
  if (value === null) {
    if (allowNull) return null;
    throw new HttpError(400, 'model must be a non-empty string', { code: 'INVALID_MODEL' });
  }
  if (typeof value !== 'string') {
    throw new HttpError(400, 'model must be a string', { code: 'INVALID_MODEL' });
  }
  const trimmed = value.trim();
  if (trimmed === '') {
    throw new HttpError(400, 'model must be a non-empty string', { code: 'INVALID_MODEL' });
  }
  if (trimmed.length > MAX_MODEL_LENGTH) {
    throw new HttpError(400, `model must be at most ${MAX_MODEL_LENGTH} characters`, { code: 'INVALID_MODEL' });
  }
  return trimmed;
}

function normalizeResumeInput(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string' && value.trim() !== '') return { sessionId: value.trim() };
  if (value && typeof value === 'object' && !Array.isArray(value) && typeof value.sessionId === 'string' && value.sessionId.trim() !== '') {
    const out = { sessionId: value.sessionId.trim() };
    if (typeof value.parentRunId === 'string' && value.parentRunId.trim() !== '') {
      out.parentRunId = value.parentRunId.trim();
    }
    return out;
  }
  throw new HttpError(400, 'resumeOf must be a session id string or { sessionId, parentRunId? }');
}

function createHub(runId) {
  const subscribers = new Set();
  const hub = {
    runId,
    events: [],
    subscribers,
    controller: new AbortController(),
    finished: false,
    summary: null,
    done: null,
    publish(event) {
      if (hub.finished) return;
      hub.events.push(event);
      for (const sub of [...subscribers]) {
        try {
          sub(event);
        } catch {
          /* subscriber errors never affect the run */
        }
      }
    },
    finishRun(summary) {
      if (hub.finished) return;
      hub.finished = true;
      hub.summary = summary;
      for (const sub of [...subscribers]) {
        try {
          sub({ summary });
        } catch {
          /* ignore */
        }
      }
      subscribers.clear();
    },
    subscribe(fn) {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
  };
  return hub;
}

function syntheticFailedSummary(runId, goal, err, agentId = DEFAULT_AGENT_ID, permission = null) {
  const ts = new Date().toISOString();
  const code = typeof err?.code === 'string' && err.code ? err.code : 'INTERNAL_ERROR';
  return {
    runId,
    legacy: false,
    status: 'failed',
    lastState: 'failed',
    goal: typeof goal === 'string' ? goal : null,
    agent: { id: agentId, permission, version: null, sessionId: null, model: null },
    workspace: null,
    projectId: null,
    sessionId: null,
    turnIndex: null,
    claudeSessionId: null,
    parentRunId: null,
    origin: 'web',
    resumeOf: null,
    finalText: null,
    exitCode: null,
    error: { message: `internal error: ${err?.message ?? String(err)}`, code, exitCode: null, reason: null },
    stopReason: 'error',
    cancelledReason: null,
    filesChanged: [],
    workspaceChanged: null,
    commands: [],
    userMessages: [],
    outsideChanges: [],
    activityCount: 0,
    kindCounts: {},
    usage: null,
    queuedAt: ts,
    startedAt: null,
    endedAt: ts,
    durationMs: 0,
    clockAnomaly: false,
    unknownTypes: [],
  };
}

export function createWebServer({
  dataDir = resolveDefaultDataDir(),
  agents = agentRegistry,
  publicDir = PUBLIC_DIR,
  openDataDir = defaultOpenDataDir,
  directoryPicker = null,
  pickTimeoutMs = undefined,
} = {}) {
  const resolvedDataDir = path.resolve(dataDir);
  const registry = agents && typeof agents.getAgent === 'function' && typeof agents.listAgents === 'function' ? agents : agentRegistry;
  const picker =
    directoryPicker && typeof directoryPicker.pick === 'function'
      ? directoryPicker
      : createDirectoryPicker({ timeoutMs: pickTimeoutMs });

  /** @type {Map<string, ReturnType<typeof createHub>>} */
  const runs = new Map();
  /** @type {Map<string, { key: string, summary: object }>} disk replay cache keyed by events.jsonl mtime+size */
  const diskSummaryCache = new Map();
  /** @type {Map<string, string>} normalized project dir -> active runId */
  const activeProjects = new Map();
  /** @type {Map<string, string>} normalized project dir -> active sessionId (for PROJECT_BUSY) */
  const activeSessionByLock = new Map();
  const sseResponses = new Set();
  const activeRunRegistry = createActiveRunRegistry();
  const activeRunStreams = new Set();
  let shutdownPromise = null;

  function listDiskRunIds() {
    const runsDir = path.join(resolvedDataDir, 'runs');
    let entries;
    try {
      entries = fs.readdirSync(runsDir, { withFileTypes: true });
    } catch {
      return [];
    }
    return entries.filter((e) => e.isDirectory() && RUN_ID_RE.test(e.name)).map((e) => e.name);
  }

  function summarizeRun(runId) {
    const hub = runs.get(runId);
    if (hub && hub.finished && hub.summary) return hub.summary;
    let cacheKey = null;
    if (!hub) {
      // Polling the board must not re-read every events.jsonl on every tick:
      // cache by events.jsonl mtime + size (append-only log) and return a copy
      // so callers (e.g. annotateWithProjects) never mutate the cached object.
      try {
        const stat = fs.statSync(eventsFileFor(resolvedDataDir, runId));
        cacheKey = `${stat.mtimeMs}:${stat.size}`;
        const hit = diskSummaryCache.get(runId);
        if (hit && hit.key === cacheKey) return structuredClone(hit.summary);
      } catch {
        cacheKey = null;
      }
    }
    let summary = readDiskSummary(resolvedDataDir, runId);
    if (!summary && hub && hub.events.length > 0) {
      try {
        summary = replayEvents(hub.events);
      } catch {
        summary = null;
      }
    }
    if (summary && hub && !hub.finished && !isTerminalState(summary.status)) {
      summary.status = 'running';
      summary.lastState = 'running';
    }
    if (summary && cacheKey && !hub) {
      if (diskSummaryCache.size > 2000) diskSummaryCache.clear();
      diskSummaryCache.set(runId, { key: cacheKey, summary: structuredClone(summary) });
    }
    return summary;
  }

  function listAllSummaries() {
    const out = [];
    for (const runId of listDiskRunIds()) {
      const summary = summarizeRun(runId);
      if (summary) out.push(summary);
    }
    // Active runs whose events file does not exist yet (very early startup).
    for (const [runId, hub] of runs) {
      if (out.some((s) => s.runId === runId)) continue;
      if (hub.finished && hub.summary) out.push(hub.summary);
    }
    out.sort((a, b) =>
      String(b.queuedAt ?? b.startedAt ?? '').localeCompare(String(a.queuedAt ?? a.startedAt ?? '')),
    );
    return out;
  }

  /** ADR §4 legacy/unassigned rule: missing projectId is matched by workspace.dir. */
  function annotateWithProjects(summaries) {
    let projects = [];
    try {
      projects = listProjects(resolvedDataDir);
    } catch {
      projects = [];
    }
    const byDir = new Map();
    for (const project of projects) {
      try {
        byDir.set(normalizeDirKey(project.dir), project.id);
      } catch {
        /* ignore malformed stored dir */
      }
    }
    for (const summary of summaries) {
      if (summary.projectId) continue;
      const dir = summary.workspace && typeof summary.workspace.dir === 'string' ? summary.workspace.dir : null;
      if (!dir) continue;
      let key;
      try {
        key = normalizeDirKey(dir);
      } catch {
        key = null;
      }
      const matched = key ? byDir.get(key) : null;
      if (matched) {
        summary.projectId = matched;
        summary.assignedByDir = true;
      }
    }
    return summaries;
  }

  async function handleCreateProject(req, res) {
    const body = await readJsonBody(req);
    if (typeof body.dir !== 'string' || body.dir.trim() === '') {
      throw new HttpError(400, 'dir is required');
    }
    if (body.name !== undefined && body.name !== null && typeof body.name !== 'string') {
      throw new HttpError(400, 'name must be a string');
    }
    if (body.defaultAgent !== undefined && body.defaultAgent !== null && typeof body.defaultAgent !== 'string') {
      throw new HttpError(400, 'defaultAgent must be a string');
    }
    try {
      const project = addProject(resolvedDataDir, {
        dir: body.dir,
        name: body.name,
        defaultAgent: body.defaultAgent,
      });
      sendJson(res, 201, project);
    } catch (err) {
      if (err instanceof ProjectStoreError) {
        if (err.code === 'PROJECT_DIR_INVALID') throw new HttpError(400, err.message);
        if (err.code === 'PROJECT_EXISTS') {
          throw new HttpError(409, err.message, { code: 'PROJECT_EXISTS', existingId: err.existingId });
        }
        throw new HttpError(500, err.message);
      }
      if (err instanceof TypeError) throw new HttpError(400, err.message);
      throw err;
    }
  }

  function requireProject(projectId) {
    if (typeof projectId !== 'string' || projectId.trim() === '') {
      throw new HttpError(400, 'projectId is required');
    }
    let project;
    try {
      project = getProject(resolvedDataDir, projectId);
    } catch (err) {
      throw new HttpError(500, err?.message ?? 'failed to read projects store');
    }
    if (!project) throw new HttpError(404, `project not found: ${projectId}`, { code: 'PROJECT_NOT_FOUND' });
    return project;
  }

  function busyError(lockKey) {
    const activeRunId = activeProjects.get(lockKey) ?? null;
    const activeSessionId = activeSessionByLock.get(lockKey) ?? null;
    const extra = { code: 'PROJECT_BUSY', activeRunId };
    if (activeSessionId) extra.activeSessionId = activeSessionId;
    return new HttpError(409, `project directory is busy (active run ${activeRunId})`, extra);
  }

  function mapSettingsStoreError(err) {
    if (!(err instanceof SettingsStoreError)) return err;
    if (String(err.code).startsWith('INVALID_')) return new HttpError(400, err.message, { code: err.code });
    return new HttpError(500, err.message, { code: err.code });
  }

  function settingsView() {
    let settings;
    try {
      settings = getSettings(resolvedDataDir);
    } catch (err) {
      throw mapSettingsStoreError(err);
    }
    return {
      ...settings,
      dataDir: resolvedDataDir,
      version: PACKAGE_VERSION,
      defaults: { ...DEFAULT_SETTINGS },
    };
  }

  function mapSessionStoreError(err) {
    if (!(err instanceof SessionStoreError)) return err;
    if (err.code === 'SESSION_NOT_FOUND') {
      return new HttpError(404, err.message, { code: err.code, sessionId: err.sessionId });
    }
    if (err.code === 'SESSION_RUN_NOT_FOUND') return new HttpError(404, err.message, { code: err.code });
    if (err.code === 'SESSION_EXISTS') return new HttpError(409, err.message, { code: err.code });
    return new HttpError(500, err.message, { code: err.code });
  }

  function allocateRunId() {
    let runId = newRunId();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      if (!fs.existsSync(path.join(resolvedDataDir, 'runs', runId)) && !runs.has(runId)) break;
      runId = newRunId();
    }
    return runId;
  }

  function sessionSummaryView(session) {
    const lastRunId = session.runs.length ? session.runs[session.runs.length - 1] : null;
    const summary = lastRunId ? summarizeRun(lastRunId) : null;
    const activeRunId =
      session.runs.find((rid) => {
        const hub = runs.get(rid);
        return hub && !hub.finished;
      }) ?? null;
    const running = Boolean(activeRunId);
    let lastStatus = summary?.status ?? session.lastStatus ?? null;
    if (running) lastStatus = 'running';
    else if (lastRunId && !summary) lastStatus = session.lastStatus ?? 'missing';
    return {
      id: session.id,
      projectId: session.projectId,
      title: session.title,
      agent: session.agent,
      permission: session.permission,
      model: session.model ?? null,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      turnCount: session.turnCount,
      lastStatus,
      closedAt: session.closedAt ?? null,
      runs: [...session.runs],
      running,
      activeRunId,
      resumable: typeof session.claudeSessionId === 'string' && session.claudeSessionId !== '',
      claudeSessionId: session.claudeSessionId,
    };
  }

  function sessionDetailView(session) {
    const base = sessionSummaryView(session);
    const summaries = session.runs.map((runId) => summarizeRun(runId));
    const turns = session.runs.map((runId, i) => {
      const summary = summaries[i];
      const hub = runs.get(runId);
      const active = Boolean(hub && !hub.finished);
      const status = active ? 'running' : (summary?.status ?? 'missing');
      return {
        turnIndex: Number.isInteger(summary?.turnIndex) ? summary.turnIndex : i + 1,
        runId,
        goal: summary?.goal ?? null,
        status,
        createdAt: summary?.queuedAt ?? summary?.startedAt ?? null,
        startedAt: summary?.startedAt ?? null,
        endedAt: summary?.endedAt ?? null,
        durationMs: summary?.durationMs ?? null,
        exitCode: summary?.exitCode ?? null,
        filesChanged: Array.isArray(summary?.filesChanged) ? summary.filesChanged.length : 0,
        commandsCount: Array.isArray(summary?.commands) ? summary.commands.length : 0,
        finalText: typeof summary?.finalText === 'string' ? summary.finalText : null,
        error: summary?.error ?? null,
        parentRunId: summary?.parentRunId ?? null,
        resumeOf: summary?.resumeOf ?? null,
        claudeSessionId: summary?.claudeSessionId ?? summary?.agent?.sessionId ?? null,
        model: summary?.agent?.requestedModel ?? summary?.agent?.model ?? null,
        active,
      };
    });
    // Agent-reported model (run meta / agent.session), same precedence as the
    // transcript header (`session.model ?? reportedModel`), so the export dialog
    // can show the real model instead of a generic 'default'.
    const reportedModel = resolveReportedModel({ dataDir: resolvedDataDir, session, summaries });
    return { ...base, reportedModel, turns };
  }

  function launchRun({
    runId: fixedRunId = null,
    projectId = null,
    projectName = null,
    dir,
    goal,
    agentId,
    adapter,
    permission,
    model = null,
    parentRunId = null,
    resumeOf = null,
    sessionId = null,
    sessionTitle = null,
    turnIndex = null,
    claudeSessionId = null,
    origin = 'web',
  }) {
    const lockKey = normalizeDirKey(dir);
    if (activeProjects.has(lockKey)) throw busyError(lockKey);
    const runId = fixedRunId || allocateRunId();
    const hub = createHub(runId);
    hub.sessionId = sessionId;
    hub.agentId = adapter?.id ?? agentId ?? null;
    hub.agentDisplayName = adapter?.displayName ?? hub.agentId;
    hub.supportsFollowup = !(
      adapter &&
      adapter.capabilities &&
      typeof adapter.capabilities === 'object' &&
      adapter.capabilities.supportsFollowup === false
    );
    runs.set(runId, hub);
    activeProjects.set(lockKey, runId);
    if (sessionId) activeSessionByLock.set(lockKey, sessionId);
    const release = () => {
      if (activeProjects.get(lockKey) === runId) activeProjects.delete(lockKey);
      if (sessionId && activeSessionByLock.get(lockKey) === sessionId) activeSessionByLock.delete(lockKey);
    };
    const persistSessionFinish = (summary) => {
      if (!sessionId) return;
      try {
        const nextClaudeId =
          summary && summary.status === 'succeeded'
            ? summary.claudeSessionId || summary.agent?.sessionId || null
            : null;
        updateSessionRun(resolvedDataDir, sessionId, {
          runId,
          status: summary?.status ?? 'failed',
          ...(nextClaudeId ? { claudeSessionId: nextClaudeId } : {}),
        });
      } catch {
        /* session bookkeeping must never break a run */
      }
    };

    hub.done = (async () => {
      try {
        return await runTask({
          runId,
          goal,
          dir,
          projectId,
          projectName,
          agentId,
          agentDisplayName: adapter?.displayName ?? hub.agentDisplayName ?? agentId,
          adapter,
          permission,
          model: model ?? undefined,
          dataDir: resolvedDataDir,
          parentRunId,
          resumeOf,
          sessionId,
          sessionTitle,
          turnIndex,
          claudeSessionId,
          origin,
          activeRunRegistry,
          signal: hub.controller.signal,
          transport: {
            publish: (event) => hub.publish(event),
            finish: (summary) => {
              persistSessionFinish(summary);
              hub.finishRun(summary);
            },
          },
        });
      } catch (err) {
        if (!hub.finished) {
          const fallback = syntheticFailedSummary(runId, goal, err, agentId, permission);
          persistSessionFinish(fallback);
          hub.finishRun(fallback);
        }
        return null;
      } finally {
        release();
      }
    })();
    return { runId, hub };
  }

  async function handleCreateRun(req, res) {
    const body = await readJsonBody(req);

    if (typeof body.goal !== 'string' || body.goal.trim() === '') {
      throw new HttpError(400, 'goal is required');
    }

    let project = null;
    if (body.projectId !== undefined && body.projectId !== null && body.projectId !== '') {
      if (typeof body.projectId !== 'string') throw new HttpError(400, 'projectId must be a string');
      try {
        project = getProject(resolvedDataDir, body.projectId);
      } catch (err) {
        throw new HttpError(500, err?.message ?? 'failed to read projects store');
      }
      if (!project) throw new HttpError(404, `project not found: ${body.projectId}`, { code: 'PROJECT_NOT_FOUND' });
    }

    let dir;
    if (project) {
      dir = project.dir;
    } else if (typeof body.dir === 'string' && body.dir.trim() !== '') {
      dir = path.resolve(body.dir);
      let stat;
      try {
        stat = fs.statSync(dir);
      } catch {
        throw new HttpError(400, `directory does not exist: ${dir}`);
      }
      if (!stat.isDirectory()) throw new HttpError(400, `not a directory: ${dir}`);
    } else {
      throw new HttpError(400, 'projectId or dir is required');
    }

    let agentId;
    if (body.agent !== undefined && body.agent !== null) {
      if (typeof body.agent !== 'string' || body.agent.trim() === '') throw new HttpError(400, 'agent must be a non-empty string');
      agentId = body.agent.trim();
    } else {
      agentId = (project && project.defaultAgent) || DEFAULT_AGENT_ID;
    }
    const adapter = registry.getAgent(agentId);
    if (!adapter) throw new HttpError(400, `unknown agent: ${agentId}`, { code: 'INVALID_AGENT' });

    let permission = 'default';
    if (body.permission !== undefined && body.permission !== null) {
      if (typeof body.permission !== 'string') throw new HttpError(400, 'permission must be a string');
      permission = body.permission;
    }
    const profiles = adapter.permissionProfiles && typeof adapter.permissionProfiles === 'object' ? adapter.permissionProfiles : {};
    if (!profiles[permission]) {
      throw new HttpError(
        400,
        `unknown permission profile "${permission}" (allowed: ${Object.keys(profiles).join(', ') || 'none'})`,
        { code: 'INVALID_PERMISSION' },
      );
    }

    let parentRunId = null;
    if (body.parentRunId !== undefined && body.parentRunId !== null && body.parentRunId !== '') {
      if (typeof body.parentRunId !== 'string') throw new HttpError(400, 'parentRunId must be a string');
      parentRunId = body.parentRunId;
    }
    const resumeOf = normalizeResumeInput(body.resumeOf);
    if (resumeOf && typeof adapter.resumeArgs !== 'function' && typeof adapter.runSession !== 'function') {
      throw new HttpError(400, `agent "${agentId}" does not support resume`, { code: 'INVALID_RESUME' });
    }

    const lockKey = normalizeDirKey(dir);
    if (activeProjects.has(lockKey)) throw busyError(lockKey);

    const origin =
      typeof body.origin === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(body.origin) ? body.origin : 'web';
    const model = parseModelInput(body.model) ?? null;

    const { runId } = launchRun({
      projectId: project ? project.id : null,
      projectName: project ? project.name ?? null : null,
      dir,
      goal: body.goal,
      agentId,
      adapter,
      permission,
      model,
      parentRunId,
      resumeOf,
      sessionId: null,
      sessionTitle: null,
      turnIndex: null,
      claudeSessionId: null,
      origin,
    });

    sendJson(res, 201, { runId, status: 'running' });
  }

  function handleListProjectSessions(res, projectId) {
    const project = requireProject(projectId);
    let sessions;
    try {
      sessions = listSessions(resolvedDataDir, { projectId: project.id });
    } catch (err) {
      throw mapSessionStoreError(err);
    }
    sendJson(res, 200, { sessions: sessions.map(sessionSummaryView) });
  }

  async function handleCreateProjectSession(req, res, projectId) {
    const body = await readJsonBody(req);
    if (typeof body.goal !== 'string' || body.goal.trim() === '') {
      throw new HttpError(400, 'goal is required');
    }
    const goal = body.goal;
    const project = requireProject(projectId);

    let agentId;
    if (body.agent !== undefined && body.agent !== null) {
      if (typeof body.agent !== 'string' || body.agent.trim() === '') {
        throw new HttpError(400, 'agent must be a non-empty string');
      }
      agentId = body.agent.trim();
    } else {
      agentId = project.defaultAgent || DEFAULT_AGENT_ID;
    }
    const adapter = registry.getAgent(agentId);
    if (!adapter) throw new HttpError(400, `unknown agent: ${agentId}`, { code: 'INVALID_AGENT' });

    let permission = 'default';
    if (body.permission !== undefined && body.permission !== null) {
      if (typeof body.permission !== 'string') throw new HttpError(400, 'permission must be a string');
      permission = body.permission;
    }
    const profiles = adapter.permissionProfiles && typeof adapter.permissionProfiles === 'object' ? adapter.permissionProfiles : {};
    if (!profiles[permission]) {
      throw new HttpError(
        400,
        `unknown permission profile "${permission}" (allowed: ${Object.keys(profiles).join(', ') || 'none'})`,
        { code: 'INVALID_PERMISSION' },
      );
    }

    const model = parseModelInput(body.model) ?? null;

    const dir = project.dir;
    const lockKey = normalizeDirKey(dir);
    if (activeProjects.has(lockKey)) throw busyError(lockKey);

    const runId = allocateRunId();
    // Claude Code is seeded a LOOM-owned UUID; Codex assigns its own thread_id
    // (thread.started) so the session starts with claudeSessionId=null.
    const agentAssignsSession = adapter?.capabilities?.agentAssignedSessionId === true;
    const claudeSessionId = agentAssignsSession ? null : crypto.randomUUID();
    let sessionId = newSessionId();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      let clash = false;
      try {
        clash = Boolean(getSession(resolvedDataDir, sessionId));
      } catch {
        break; // corrupt store: createSession below reports it
      }
      if (!clash) break;
      sessionId = newSessionId();
    }
    const title = deriveSessionTitle(goal);
    try {
      createSession(resolvedDataDir, {
        id: sessionId,
        projectId: project.id,
        title,
        agent: agentId,
        permission,
        model,
      });
      appendSessionRun(resolvedDataDir, sessionId, { runId, status: 'queued' });
    } catch (err) {
      throw mapSessionStoreError(err);
    }

    launchRun({
      runId,
      projectId: project.id,
      projectName: project.name ?? null,
      dir,
      goal,
      agentId,
      adapter,
      permission,
      model,
      parentRunId: null,
      resumeOf: null,
      sessionId,
      sessionTitle: title,
      turnIndex: 1,
      claudeSessionId,
      origin: 'web',
    });
    sendJson(res, 201, { sessionId, runId, turnIndex: 1, model });
  }

  function handleGetSession(res, sessionId) {
    let session;
    try {
      session = getSession(resolvedDataDir, sessionId);
    } catch (err) {
      throw mapSessionStoreError(err);
    }
    if (!session) throw new HttpError(404, `session not found: ${sessionId}`, { code: 'SESSION_NOT_FOUND' });
    sendJson(res, 200, sessionDetailView(session));
  }

  /**
   * GET /api/sessions/:id/transcript?format=jsonl|html|json&redact=1|0&maxBytes=N
   * Read-only export/preview of one session's recorded events. Only the
   * session's own runs (from sessions.json) are read; nothing is written.
   */
  function handleSessionTranscript(res, url, sessionId) {
    const format = url.searchParams.get('format') ?? 'jsonl';
    if (!['jsonl', 'html', 'json'].includes(format)) {
      throw new HttpError(400, `invalid format "${format}" (allowed: jsonl, html, json)`, { code: 'INVALID_FORMAT' });
    }
    const redactRaw = url.searchParams.get('redact');
    let redact = true; // visibility.md §6: best-effort redaction is ON by default
    if (redactRaw !== null) {
      if (redactRaw === '1') redact = true;
      else if (redactRaw === '0') redact = false;
      else throw new HttpError(400, `invalid redact "${redactRaw}" (allowed: 1, 0)`, { code: 'INVALID_REDACT' });
    }
    const nativeRaw = url.searchParams.get('native');
    if (nativeRaw !== null && nativeRaw !== '0') {
      if (nativeRaw === '1') {
        throw new HttpError(400, "Native logs aren't available for this agent yet.", { code: 'NATIVE_LOGS_UNAVAILABLE' });
      }
      throw new HttpError(400, `invalid native "${nativeRaw}" (only 0 is supported in v0)`, { code: 'INVALID_NATIVE' });
    }
    let maxBytes = DEFAULT_MAX_EXPORT_BYTES;
    const maxBytesRaw = url.searchParams.get('maxBytes');
    if (maxBytesRaw !== null) {
      if (!/^\d+$/.test(maxBytesRaw)) {
        throw new HttpError(400, `invalid maxBytes "${maxBytesRaw}" (integer between ${MIN_MAX_BYTES} and ${DEFAULT_MAX_EXPORT_BYTES})`, {
          code: 'INVALID_MAX_BYTES',
        });
      }
      const parsed = Number(maxBytesRaw);
      if (!Number.isSafeInteger(parsed) || parsed < MIN_MAX_BYTES || parsed > DEFAULT_MAX_EXPORT_BYTES) {
        throw new HttpError(400, `invalid maxBytes "${maxBytesRaw}" (integer between ${MIN_MAX_BYTES} and ${DEFAULT_MAX_EXPORT_BYTES})`, {
          code: 'INVALID_MAX_BYTES',
        });
      }
      maxBytes = parsed;
    }

    let session;
    try {
      session = getSession(resolvedDataDir, sessionId);
    } catch (err) {
      throw mapSessionStoreError(err);
    }
    if (!session) throw new HttpError(404, `session not found: ${sessionId}`, { code: 'SESSION_NOT_FOUND' });

    let projectName = null;
    try {
      const project = getProject(resolvedDataDir, session.projectId);
      if (project && typeof project.name === 'string') projectName = project.name;
    } catch {
      projectName = null;
    }
    let agentDisplayName = session.agent;
    try {
      const adapter = registry.getAgent(session.agent);
      if (adapter && typeof adapter.displayName === 'string' && adapter.displayName) agentDisplayName = adapter.displayName;
    } catch {
      /* keep the agent id as the display name */
    }

    let transcript;
    try {
      transcript = buildSessionTranscript({
        dataDir: resolvedDataDir,
        sessionId,
        projectName,
        agentDisplayName,
        isRunActive: (runId) => {
          const hub = runs.get(runId);
          return Boolean(hub && !hub.finished);
        },
        redact,
        maxBytes,
      });
    } catch (err) {
      if (err && err.code === 'SESSION_NOT_FOUND') {
        throw new HttpError(404, `session not found: ${sessionId}`, { code: 'SESSION_NOT_FOUND' });
      }
      if (err instanceof SessionStoreError) throw mapSessionStoreError(err);
      throw err;
    }

    const body =
      format === 'html'
        ? serializeTranscriptHtml(transcript)
        : format === 'json'
          ? serializeTranscriptJson(transcript)
          : serializeTranscriptJsonl(transcript);
    const filename = transcriptFileName(sessionId, format);
    const disposition = format === 'jsonl' ? 'attachment' : 'inline';
    const headers = {
      'content-type': transcriptContentType(format),
      'content-length': Buffer.byteLength(body, 'utf8'),
      'cache-control': 'no-store',
      'content-disposition': `${disposition}; filename="${filename}"`,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-loom-transcript-spec': transcript.meta.spec,
      'x-loom-transcript-redaction': transcript.meta.redaction,
      'x-loom-transcript-truncated': transcript.meta.truncated ? '1' : '0',
    };
    if (format === 'html') {
      headers['content-security-policy'] =
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
    }
    res.writeHead(200, headers);
    res.end(body);
  }

  function mapRightPanelError(err) {
    if (err instanceof FileAccessError || err instanceof PathSecurityError || err instanceof ChangesError) {
      return new HttpError(err.status, err.message, { code: err.code, ...(err.extra ?? {}) });
    }
    return err;
  }

  function requireSessionRecord(sessionId) {
    let session;
    try {
      session = getSession(resolvedDataDir, sessionId);
    } catch (err) {
      throw mapSessionStoreError(err);
    }
    if (!session) throw new HttpError(404, `session not found: ${sessionId}`, { code: 'SESSION_NOT_FOUND' });
    return session;
  }

  function requireSessionProject(session) {
    let project;
    try {
      project = getProject(resolvedDataDir, session.projectId);
    } catch (err) {
      throw new HttpError(500, err?.message ?? 'failed to read projects store');
    }
    if (!project) throw new HttpError(404, `project not found: ${session.projectId}`, { code: 'PROJECT_NOT_FOUND' });
    return project;
  }

  /** `ignored` query flag: absent/`0` = default (hide/deny), `1` = explicit opt-in; anything else is 400. */
  function parseIgnoredParam(url) {
    const raw = url.searchParams.get('ignored');
    if (raw === null || raw === '0') return false;
    if (raw === '1') return true;
    throw new HttpError(400, 'The "ignored" parameter must be 0 or 1.', { code: 'INVALID_IGNORED' });
  }

  /**
   * GET /api/sessions/:id/file?path=<rel>[&ignored=1]
   * Read-only text preview. The path is validated and realpath-confined to the
   * session's project directory, capped at 1 MiB, UTF-8 text only. Paths
   * ignored by `.gitignore` are refused with 403 IGNORED_FILE unless `ignored=1`.
   */
  function handleSessionFile(res, url, sessionId) {
    const session = requireSessionRecord(sessionId);
    const project = requireSessionProject(session);
    const allowIgnored = parseIgnoredParam(url);
    const rawPath = url.searchParams.get('path');
    let result;
    try {
      result = readProjectFile({ projectDir: project.dir, relPath: rawPath, allowIgnored });
    } catch (err) {
      throw mapRightPanelError(err);
    }
    sendJson(res, 200, result);
  }

  /**
   * GET /api/sessions/:id/files[?ignored=1]
   * Bounded flat listing of the project directory (<= 2000 files, depth 12,
   * ignored dirs, `.gitignore` entries and symlinks skipped by default),
   * annotated with changed files from the session's archived workspace.changed
   * data. `?ignored=1` includes `.gitignore`-ignored entries marked
   * `ignored: true`.
   */
  function handleSessionFiles(res, url, sessionId) {
    const session = requireSessionRecord(sessionId);
    const project = requireSessionProject(session);
    const includeIgnored = parseIgnoredParam(url);
    let changed = new Map();
    try {
      const changes = buildSessionChanges({
        dataDir: resolvedDataDir,
        session,
        runSummaryFor: (rid) => summarizeRun(rid),
      });
      changed = new Map(changes.files.map((f) => [f.path, f.change]));
    } catch {
      changed = new Map();
    }
    let listing;
    try {
      listing = listProjectFiles({ projectDir: project.dir, limit: MAX_LIST_FILES, changed, includeIgnored });
    } catch (err) {
      throw mapRightPanelError(err);
    }
    sendJson(res, 200, {
      sessionId,
      projectId: project.id,
      ...listing,
      changed: [...changed.entries()].map(([p, change]) => ({ path: p, change })),
    });
  }

  /**
   * GET /api/sessions/:id/changes?scope=session|turn&runId=<id>
   * Parsed archived changes: per-file status, +/-, hunks (unified diff) and
   * raw patch text. Non-git workspaces fall back to the hash manifest.
   */
  function handleSessionChanges(res, url, sessionId) {
    const session = requireSessionRecord(sessionId);
    const scope = url.searchParams.get('scope') ?? 'session';
    const runId = url.searchParams.get('runId');
    let result;
    try {
      result = buildSessionChanges({
        dataDir: resolvedDataDir,
        session,
        runSummaryFor: (rid) => summarizeRun(rid),
        scope,
        runId,
      });
    } catch (err) {
      throw mapRightPanelError(err);
    }
    sendJson(res, 200, result);
  }

  async function handlePatchSession(req, res, sessionId) {
    const body = await readJsonBody(req);
    const hasTitle = body.title !== undefined;
    const hasModel = body.model !== undefined;
    if (!hasTitle && !hasModel) throw new HttpError(400, 'title or model is required');
    if (hasTitle && typeof body.title !== 'string') throw new HttpError(400, 'title must be a non-empty string');
    const model = hasModel ? parseModelInput(body.model) : undefined;
    let updated;
    try {
      updated = updateSession(resolvedDataDir, sessionId, {
        ...(hasTitle ? { title: body.title } : {}),
        ...(hasModel ? { model } : {}),
      });
    } catch (err) {
      if (err instanceof TypeError) throw new HttpError(400, err.message);
      throw mapSessionStoreError(err);
    }
    if (hasTitle) {
      try {
        activeRunRegistry.updateSessionTitle(sessionId, updated.title);
      } catch {
        /* visibility metadata must never fail the rename */
      }
    }
    sendJson(res, 200, sessionDetailView(updated));
  }

  function activeSessionRunId(session) {
    for (const runId of session.runs) {
      const hub = runs.get(runId);
      if (hub && !hub.finished) return runId;
    }
    return null;
  }

  /** Latest raw usage object from an active run's in-memory event stream (bounded scan). */
  function activeRunUsage(runId) {
    const hub = runs.get(runId);
    if (!hub || !Array.isArray(hub.events)) return null;
    for (let i = hub.events.length - 1; i >= 0; i -= 1) {
      const event = hub.events[i];
      if (!event || event.type !== 'agent.activity') continue;
      const payload = event.payload && typeof event.payload === 'object' ? event.payload : {};
      if (payload.kind !== 'status') continue;
      const usage = payload.detail && typeof payload.detail === 'object' ? payload.detail.usage : null;
      if (usage && typeof usage === 'object') return usage;
    }
    return null;
  }

  function agentDisplayNameFor(agentId, activeEntry = null) {
    if (activeEntry && typeof activeEntry.agentDisplayName === 'string' && activeEntry.agentDisplayName) {
      return activeEntry.agentDisplayName;
    }
    try {
      const adapter = registry.getAgent(agentId);
      if (adapter && typeof adapter.displayName === 'string' && adapter.displayName) return adapter.displayName;
    } catch {
      /* keep the agent id */
    }
    return agentId;
  }

  /**
   * GET /api/board?projectId=<id>
   * Read-only aggregation of every session across projects for the Jira-style
   * board. No goal text, command output or final text is included. Run
   * summaries are served from the mtime/size cache above so polling 100
   * sessions stays cheap.
   */
  function handleGetBoard(res, url) {
    let projects = [];
    try {
      projects = listProjects(resolvedDataDir);
    } catch {
      projects = [];
    }
    const projectsById = new Map(projects.map((p) => [p.id, p]));
    let sessions;
    try {
      sessions = listSessions(resolvedDataDir);
    } catch (err) {
      throw mapSessionStoreError(err);
    }
    const projectFilterRaw = url.searchParams.get('projectId');
    const projectFilter =
      projectFilterRaw && projectFilterRaw !== 'all' && projectFilterRaw !== 'unassigned' ? projectFilterRaw : null;
    if (projectFilter) sessions = sessions.filter((s) => s.projectId === projectFilter);
    const truncated = sessions.length > BOARD_MAX_SESSIONS;
    if (truncated) sessions = sessions.slice(0, BOARD_MAX_SESSIONS);
    const cards = sessions.map((session) => {
      const summaries = session.runs.map((runId) => summarizeRun(runId));
      const activeRunId = activeSessionRunId(session);
      const activeEntry = activeRunId ? activeRunRegistry.get(activeRunId) : null;
      const project = projectsById.get(session.projectId) || null;
      return deriveSessionCard({
        session,
        summaries,
        activeRunId,
        activeRun: activeEntry,
        activeUsage: activeRunId ? activeRunUsage(activeRunId) : null,
        projectName: project?.name || project?.dir || 'Unassigned',
        agentDisplayName: agentDisplayNameFor(session.agent, activeEntry),
      });
    });
    sendJson(res, 200, {
      generatedAt: new Date().toISOString(),
      columns: [...BOARD_COLUMNS],
      cards,
      counts: countBoardCards(cards),
      total: cards.length,
      limit: BOARD_MAX_SESSIONS,
      truncated,
    });
  }

  /**
   * POST /api/sessions/:id/close { stop?: boolean }
   * Explicit Close (D6). Refuses an active session unless stop:true; with
   * stop:true it cancels the active run through the same hub abort path as
   * POST /api/runs/:id/cancel and sets closedAt. Idempotent.
   */
  async function handleCloseSession(req, res, sessionId) {
    const body = await readJsonBody(req);
    if (body.stop !== undefined && typeof body.stop !== 'boolean') {
      throw new HttpError(400, 'stop must be a boolean', { code: 'INVALID_STOP' });
    }
    let session;
    try {
      session = getSession(resolvedDataDir, sessionId);
    } catch (err) {
      throw mapSessionStoreError(err);
    }
    if (!session) throw new HttpError(404, `session not found: ${sessionId}`, { code: 'SESSION_NOT_FOUND' });
    const activeRunId = activeSessionRunId(session);
    if (activeRunId && body.stop !== true) {
      throw new HttpError(409, 'session has an active run; pass stop: true to stop it and close', {
        code: 'SESSION_RUNNING',
        activeRunId,
      });
    }
    let cancelled = false;
    if (activeRunId) {
      const hub = runs.get(activeRunId);
      if (hub && !hub.finished) {
        hub.controller.abort('user-cancelled');
        cancelled = true;
      }
    }
    let updated;
    try {
      updated = closeSession(resolvedDataDir, sessionId);
    } catch (err) {
      throw mapSessionStoreError(err);
    }
    sendJson(res, 200, {
      session: sessionDetailView(updated),
      closing: cancelled,
      activeRunId: activeRunId ?? null,
    });
  }

  /** POST /api/sessions/:id/reopen -> clears closedAt (idempotent). */
  async function handleReopenSession(req, res, sessionId) {
    let updated;
    try {
      updated = reopenSession(resolvedDataDir, sessionId);
    } catch (err) {
      throw mapSessionStoreError(err);
    }
    sendJson(res, 200, { session: sessionDetailView(updated) });
  }

  async function handleCreateSessionTurn(req, res, sessionId) {
    const body = await readJsonBody(req);
    if (typeof body.goal !== 'string' || body.goal.trim() === '') {
      throw new HttpError(400, 'goal is required');
    }
    const goal = body.goal;
    let session;
    try {
      session = getSession(resolvedDataDir, sessionId);
    } catch (err) {
      throw mapSessionStoreError(err);
    }
    if (!session) throw new HttpError(404, `session not found: ${sessionId}`, { code: 'SESSION_NOT_FOUND' });
    const project = requireProject(session.projectId);
    const adapter = registry.getAgent(session.agent);
    if (!adapter) throw new HttpError(400, `unknown agent: ${session.agent}`, { code: 'INVALID_AGENT' });
    const profiles = adapter.permissionProfiles && typeof adapter.permissionProfiles === 'object' ? adapter.permissionProfiles : {};
    if (!profiles[session.permission]) {
      throw new HttpError(
        409,
        `session permission profile "${session.permission}" is not available for agent "${session.agent}"`,
        { code: 'INVALID_PERMISSION' },
      );
    }
    // model: explicit value overrides + updates session.model for this and later turns;
    // omitted inherits session.model (null = agent default).
    const modelInput = parseModelInput(body.model);
    let effectiveModel = session.model ?? null;
    if (modelInput !== undefined) {
      effectiveModel = modelInput;
      try {
        updateSession(resolvedDataDir, sessionId, { model: effectiveModel });
      } catch (err) {
        if (err instanceof TypeError) throw new HttpError(400, err.message);
        throw mapSessionStoreError(err);
      }
    }
    const dir = project.dir;
    const lockKey = normalizeDirKey(dir);
    if (activeProjects.has(lockKey)) throw busyError(lockKey);
    if (typeof session.claudeSessionId !== 'string' || session.claudeSessionId === '' || session.runs.length === 0) {
      throw new HttpError(409, 'session is not resumable yet: the first turn has no Claude session id', {
        code: 'SESSION_NOT_RESUMABLE',
      });
    }
    if (typeof adapter.runSession !== 'function' && typeof adapter.resumeArgs !== 'function') {
      throw new HttpError(400, `agent "${session.agent}" does not support resume`, { code: 'INVALID_RESUME' });
    }
    const parentRunId = session.runs[session.runs.length - 1];
    const turnIndex = session.runs.length + 1;
    const runId = allocateRunId();
    try {
      appendSessionRun(resolvedDataDir, sessionId, { runId, status: 'queued' });
    } catch (err) {
      throw mapSessionStoreError(err);
    }
    launchRun({
      runId,
      projectId: project.id,
      projectName: project.name ?? null,
      dir,
      goal,
      agentId: session.agent,
      adapter,
      permission: session.permission,
      model: effectiveModel,
      parentRunId,
      resumeOf: { sessionId: session.claudeSessionId, parentRunId },
      sessionId,
      sessionTitle: session.title ?? null,
      turnIndex,
      claudeSessionId: null,
      origin: 'web',
    });
    sendJson(res, 201, { runId, turnIndex, sessionId, model: effectiveModel });
  }

  function handleRunEvents(req, res, url, runId) {
    assertRunId(runId);
    const hub = runs.get(runId);
    const file = eventsFileFor(resolvedDataDir, runId);
    const hasFile = fs.existsSync(file);
    if (!hub && !hasFile) throw new HttpError(404, 'run not found');

    let afterSeq = 0;
    const headerLast = req.headers['last-event-id'];
    const rawAfter = (Array.isArray(headerLast) ? headerLast[0] : headerLast) ?? url.searchParams.get('after');
    if (rawAfter !== undefined && rawAfter !== null && /^\d+$/.test(String(rawAfter).trim())) {
      afterSeq = Number(rawAfter);
    }

    res.writeHead(200, SSE_HEADERS);
    res.flushHeaders?.();

    let closed = false;
    let unsubscribe = null;
    let heartbeat = null;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (heartbeat) clearInterval(heartbeat);
      if (unsubscribe) unsubscribe();
      sseResponses.delete(res);
    };
    const sendEvent = (event) => {
      if (closed || res.writableEnded) return;
      res.write(formatSseEvent(event));
    };
    const sendSummaryAndEnd = (summary) => {
      if (closed || res.writableEnded) return;
      res.write(formatSseSummary(summary));
      cleanup();
      res.end();
    };

    sseResponses.add(res);
    req.on('close', cleanup);
    res.on('error', cleanup);

    let events;
    if (hub) {
      events = hub.events;
    } else {
      try {
        events = readEvents(file);
      } catch {
        cleanup();
        res.end();
        return;
      }
    }

    for (const event of events) {
      if (event.seq > afterSeq) sendEvent(event);
    }

    if (hub) {
      if (hub.finished) {
        let summary = hub.summary;
        if (!summary) {
          try {
            summary = replayEvents(events);
          } catch {
            summary = null;
          }
        }
        if (summary) sendSummaryAndEnd(summary);
        else {
          cleanup();
          res.end();
        }
        return;
      }
      unsubscribe = hub.subscribe((item) => {
        if (closed) return;
        if (item.summary) sendSummaryAndEnd(item.summary);
        else sendEvent(item);
      });
      heartbeat = setInterval(() => {
        if (!closed && !res.writableEnded) res.write(': ping\n\n');
      }, HEARTBEAT_MS);
      heartbeat.unref?.();
      return;
    }

    if (events.length === 0) {
      cleanup();
      res.end();
      return;
    }
    let summary;
    try {
      summary = replayEvents(events);
    } catch {
      cleanup();
      res.end();
      return;
    }
    sendSummaryAndEnd(summary);
  }

  function handleActiveRunEvents(req, res) {
    res.writeHead(200, SSE_HEADERS);
    res.flushHeaders?.();

    let closed = false;
    let heartbeat = null;
    let unsubscribe = null;
    let lastPayload = '';
    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (heartbeat) clearInterval(heartbeat);
      if (unsubscribe) unsubscribe();
      activeRunStreams.delete(cleanup);
      sseResponses.delete(res);
    };
    const push = (runs) => {
      if (closed || res.writableEnded) return;
      const payload = JSON.stringify({ runs });
      if (payload === lastPayload) return;
      lastPayload = payload;
      res.write(`event: snapshot\ndata: ${payload}\n\n`);
    };

    activeRunStreams.add(cleanup);
    sseResponses.add(res);
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);

    push(activeRunRegistry.snapshot());
    unsubscribe = activeRunRegistry.subscribe((runs) => push(runs));
    heartbeat = setInterval(() => {
      if (!closed && !res.writableEnded) res.write(': ping\n\n');
    }, HEARTBEAT_MS);
    heartbeat.unref?.();
  }

  async function handleRunMessage(req, res, runId) {
    const body = await readJsonBody(req);
    if (typeof body.text !== 'string' || body.text.trim() === '') {
      throw new HttpError(400, 'text is required', { code: 'INVALID_MESSAGE' });
    }
    const entry = getActiveRun(runId);
    const hub = runs.get(runId);
    if (hub && !hub.finished && hub.supportsFollowup === false) {
      const who = typeof hub.agentDisplayName === 'string' && hub.agentDisplayName ? hub.agentDisplayName : hub.agentId || 'This agent';
      throw new HttpError(409, `${who} does not support appending messages while running; you can continue chatting after this turn ends`, {
        code: 'FOLLOWUP_UNSUPPORTED',
        agent: hub.agentId ?? null,
      });
    }
    if (!entry) {
      throw new HttpError(409, 'run is not active; cannot append a message', { code: 'RUN_NOT_ACTIVE' });
    }
    const messageId = entry.pushMessage(body.text);
    if (!messageId) {
      throw new HttpError(409, 'run is not accepting more messages', { code: 'RUN_NOT_ACTIVE' });
    }
    sendJson(res, 200, { messageId });
  }

  async function handleAction(req, res, runId) {
    assertRunId(runId);
    if (!fs.existsSync(eventsFileFor(resolvedDataDir, runId))) {
      throw new HttpError(404, 'run not found');
    }
    const body = await readJsonBody(req);
    if (typeof body.type !== 'string' || body.type === '') {
      throw new HttpError(400, 'action type is required');
    }
    try {
      const record = await performAction({
        dataDir: resolvedDataDir,
        runId,
        type: body.type,
        payload: body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload) ? body.payload : {},
        actor: typeof body.actor === 'string' && body.actor ? body.actor : 'user',
      });
      sendJson(res, 201, { action: record });
    } catch (err) {
      if (err && err.code === 'RUN_NOT_FOUND') throw new HttpError(404, err.message);
      if (err && err.code === 'INVALID_ACTION_TYPE') throw new HttpError(400, err.message);
      if (err && ['RUN_NOT_TERMINAL', 'NO_PATCH', 'WORKSPACE_REQUIRED'].includes(err.code)) {
        throw new HttpError(409, err.message, { code: err.code });
      }
      throw err;
    }
  }

  async function handlePickDirectory(req, res) {
    const body = await readJsonBody(req);
    if (body.initialDir !== undefined && body.initialDir !== null && typeof body.initialDir !== 'string') {
      throw new HttpError(400, 'initialDir must be a string', { code: 'INVALID_INITIAL_DIR' });
    }
    try {
      const result = await picker.pick({ initialDir: body.initialDir ?? undefined });
      sendJson(res, 200, { path: result?.path ?? null });
    } catch (err) {
      if (err instanceof PickDirectoryError) {
        throw new HttpError(err.status, err.message, { code: err.code, message: err.message });
      }
      throw err;
    }
  }

  function serveStatic(res, pathname) {
    const fileName = pathname === '/' ? 'index.html' : pathname.slice(1);
    if (!/^[A-Za-z0-9_.-]+$/.test(fileName) || fileName.includes('..')) {
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    const full = path.join(publicDir, fileName);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    const ext = path.extname(fileName).toLowerCase();
    const body = fs.readFileSync(full);
    res.writeHead(200, {
      'content-type': MIME[ext] ?? 'application/octet-stream',
      'content-length': body.length,
      'cache-control': 'no-store',
    });
    res.end(body);
  }

  async function handleRequest(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const pathname = url.pathname;
    const method = req.method ?? 'GET';

    if (pathname === '/api/health' && method === 'GET') {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === '/api/settings' && method === 'GET') {
      sendJson(res, 200, settingsView());
      return;
    }
    if (pathname === '/api/settings' && method === 'PATCH') {
      const body = await readJsonBody(req);
      const knownAgents = registry
        .listAgents()
        .map((adapter) => adapter.id)
        .filter((id) => typeof id === 'string' && id);
      if (knownAgents.length === 0 && DEFAULT_AGENT_ID) knownAgents.push(DEFAULT_AGENT_ID);
      try {
        updateSettings(resolvedDataDir, body, { knownAgents });
      } catch (err) {
        throw mapSettingsStoreError(err);
      }
      sendJson(res, 200, settingsView());
      return;
    }
    if (pathname === '/api/settings/open-data-dir' && method === 'POST') {
      // Only ever opens the server's own resolved dataDir; any request body is ignored.
      let opener = 'unknown';
      try {
        const result = typeof openDataDir === 'function' ? openDataDir(resolvedDataDir) : null;
        if (typeof result === 'string' && result) opener = result;
      } catch (err) {
        throw new HttpError(500, `failed to open data directory: ${err?.message ?? String(err)}`, { code: 'OPEN_FAILED' });
      }
      sendJson(res, 200, { ok: true, opened: true, dataDir: resolvedDataDir, opener });
      return;
    }

    if (pathname === '/api/fs/pick-directory') {
      if (method !== 'POST') throw new HttpError(405, 'method not allowed', { code: 'METHOD_NOT_ALLOWED' });
      await handlePickDirectory(req, res);
      return;
    }

    if (pathname === '/api/agents' && method === 'GET') {
      const list = (
        await Promise.all(
          registry
            .listAgents()
            .map((adapter) => serializeAgent(adapter)),
        )
      ).sort((a, b) => (a.id === DEFAULT_AGENT_ID ? -1 : b.id === DEFAULT_AGENT_ID ? 1 : String(a.id).localeCompare(String(b.id))));
      sendJson(res, 200, list);
      return;
    }

    if (pathname === '/api/active-runs' && method === 'GET') {
      sendJson(res, 200, { runs: activeRunRegistry.snapshot() });
      return;
    }
    if (pathname === '/api/active-runs/events' && method === 'GET') {
      handleActiveRunEvents(req, res);
      return;
    }

    if (pathname === '/api/board') {
      if (method !== 'GET') throw new HttpError(405, 'method not allowed', { code: 'METHOD_NOT_ALLOWED' });
      handleGetBoard(res, url);
      return;
    }

    if (pathname === '/api/projects' && method === 'GET') {
      let projects;
      try {
        projects = listProjects(resolvedDataDir);
      } catch (err) {
        throw new HttpError(500, err?.message ?? 'failed to read projects store');
      }
      sendJson(res, 200, { projects });
      return;
    }
    if (pathname === '/api/projects' && method === 'POST') {
      await handleCreateProject(req, res);
      return;
    }

    const projectSessionsMatch = /^\/api\/projects\/([^/]+)\/sessions$/.exec(pathname);
    if (projectSessionsMatch) {
      const projectId = decodeURIComponent(projectSessionsMatch[1]);
      if (method === 'GET') {
        handleListProjectSessions(res, projectId);
        return;
      }
      if (method === 'POST') {
        await handleCreateProjectSession(req, res, projectId);
        return;
      }
      throw new HttpError(405, 'method not allowed');
    }

    const sessionMatch = /^\/api\/sessions\/([^/]+)(?:\/(turns|transcript|file|files|changes|close|reopen))?$/.exec(pathname);
    if (sessionMatch) {
      const sessionId = decodeURIComponent(sessionMatch[1]);
      const sub = sessionMatch[2] ?? null;
      assertSessionId(sessionId);
      if (sub === null && method === 'GET') {
        handleGetSession(res, sessionId);
        return;
      }
      if (sub === null && method === 'PATCH') {
        await handlePatchSession(req, res, sessionId);
        return;
      }
      if (sub === 'turns' && method === 'POST') {
        await handleCreateSessionTurn(req, res, sessionId);
        return;
      }
      if (sub === 'transcript' && method === 'GET') {
        handleSessionTranscript(res, url, sessionId);
        return;
      }
      if (sub === 'file' && method === 'GET') {
        handleSessionFile(res, url, sessionId);
        return;
      }
      if (sub === 'files' && method === 'GET') {
        handleSessionFiles(res, url, sessionId);
        return;
      }
      if (sub === 'changes' && method === 'GET') {
        handleSessionChanges(res, url, sessionId);
        return;
      }
      if (sub === 'close' && method === 'POST') {
        await handleCloseSession(req, res, sessionId);
        return;
      }
      if (sub === 'reopen' && method === 'POST') {
        await handleReopenSession(req, res, sessionId);
        return;
      }
      if (sub === 'file' || sub === 'files' || sub === 'changes' || sub === 'close' || sub === 'reopen') {
        throw new HttpError(405, 'method not allowed', { code: 'METHOD_NOT_ALLOWED' });
      }
      throw new HttpError(405, 'method not allowed');
    }

    if (pathname === '/api/runs' && method === 'POST') {
      await handleCreateRun(req, res);
      return;
    }
    if (pathname === '/api/runs' && method === 'GET') {
      let summaries = annotateWithProjects(listAllSummaries());
      const projectFilter = url.searchParams.get('projectId');
      if (projectFilter !== null && projectFilter !== '') {
        if (UNASSIGNED_ALIASES.has(projectFilter)) {
          summaries = summaries.filter((s) => !s.projectId);
        } else {
          summaries = summaries.filter((s) => s.projectId === projectFilter);
        }
      }
      sendJson(res, 200, { runs: summaries });
      return;
    }

    const runMatch = /^\/api\/runs\/([^/]+)(?:\/(events|cancel|actions|patch|messages))?$/.exec(pathname);
    if (runMatch) {
      const runId = decodeURIComponent(runMatch[1]);
      const sub = runMatch[2] ?? null;
      assertRunId(runId);

      if (sub === null && method === 'GET') {
        const summary = summarizeRun(runId);
        if (!summary) throw new HttpError(404, 'run not found');
        if (!summary.projectId) annotateWithProjects([summary]);
        sendJson(res, 200, summary);
        return;
      }

      if (sub === 'events' && method === 'GET') {
        handleRunEvents(req, res, url, runId);
        return;
      }

      if (sub === 'cancel' && method === 'POST') {
        const hub = runs.get(runId);
        if (hub) {
          if (hub.finished) {
            sendJson(res, 200, { runId, status: hub.summary?.status ?? 'finished', cancelled: false });
          } else {
            hub.controller.abort('user-cancelled');
            sendJson(res, 202, { runId, status: 'cancelling', cancelled: true });
          }
          return;
        }
        const summary = readDiskSummary(resolvedDataDir, runId);
        if (!summary) throw new HttpError(404, 'run not found');
        if (isTerminalState(summary.status)) {
          sendJson(res, 200, { runId, status: summary.status, cancelled: false });
        } else {
          throw new HttpError(409, 'run is not active (incomplete on disk)', { code: 'RUN_NOT_ACTIVE' });
        }
        return;
      }

      if (sub === 'messages' && method === 'POST') {
        await handleRunMessage(req, res, runId);
        return;
      }

      if (sub === 'actions' && method === 'GET') {
        if (!fs.existsSync(eventsFileFor(resolvedDataDir, runId))) {
          throw new HttpError(404, 'run not found');
        }
        sendJson(res, 200, { runId, actions: readActions({ dataDir: resolvedDataDir, runId }) });
        return;
      }

      if (sub === 'actions' && method === 'POST') {
        await handleAction(req, res, runId);
        return;
      }

      if (sub === 'patch' && method === 'GET') {
        if (!fs.existsSync(eventsFileFor(resolvedDataDir, runId))) {
          throw new HttpError(404, 'run not found');
        }
        const patchPath = path.join(runDirFor({ dataDir: resolvedDataDir, runId }), 'workspace.patch');
        if (!fs.existsSync(patchPath)) throw new HttpError(404, 'this run has no workspace patch');
        const text = fs.readFileSync(patchPath, 'utf8');
        res.writeHead(200, {
          'content-type': 'text/plain; charset=utf-8',
          'content-length': Buffer.byteLength(text),
          'cache-control': 'no-store',
        });
        res.end(text);
        return;
      }

      throw new HttpError(405, 'method not allowed');
    }

    if (
      method === 'GET' &&
      (pathname === '/' ||
        pathname === '/index.html' ||
        pathname === '/app.js' ||
        pathname === '/styles.css' ||
        pathname === '/markdown.js' ||
        pathname === '/path-utils.js' ||
        pathname === '/right-panel-model.js' ||
        pathname === '/board-model.js' ||
        pathname === '/subagent-model.js' ||
        pathname === '/geist-latin-wght-normal.woff2' ||
        pathname === '/geist-mono-latin-wght-normal.woff2' ||
        pathname === '/OFL.txt')
    ) {
      serveStatic(res, pathname);
      return;
    }
    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }

    throw new HttpError(404, 'not found');
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      if (res.headersSent) {
        try {
          res.end();
        } catch {
          /* ignore */
        }
        return;
      }
      if (err instanceof HttpError) {
        sendJson(res, err.status, {
          error: err.message,
          ...(err.extra && typeof err.extra === 'object' ? err.extra : {}),
        });
      } else {
        sendJson(res, 500, { error: `internal error: ${err?.message ?? String(err)}` });
      }
    });
  });

  async function shutdown() {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      const closePromise = server.listening
        ? new Promise((resolve) => {
            server.close(() => resolve());
          })
        : Promise.resolve();

      for (const hub of runs.values()) {
        if (!hub.finished) hub.controller.abort('server-shutdown');
      }
      try {
        picker.cancelActive?.();
      } catch {
        /* ignore */
      }
      for (const sse of [...sseResponses]) {
        try {
          sse.end();
        } catch {
          /* ignore */
        }
      }
      for (const cleanup of [...activeRunStreams]) {
        try {
          cleanup();
        } catch {
          /* ignore */
        }
      }
      activeRunStreams.clear();
      sseResponses.clear();
      server.closeAllConnections?.();

      const dones = [...runs.values()].map((h) => h.done).filter(Boolean);
      await Promise.allSettled(dones);
      await closePromise;
    })();
    return shutdownPromise;
  }

  return {
    server,
    shutdown,
    dataDir: resolvedDataDir,
    runs,
    activeProjects,
    activeRunRegistry,
    activeRunSubscriberCount: () => activeRunRegistry.listenerCount(),
  };
}

export async function startWebServer({ host = '127.0.0.1', port = 3717, ...options } = {}) {
  const app = createWebServer(options);
  await new Promise((resolve, reject) => {
    const onError = (err) => {
      app.server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      app.server.removeListener('error', onError);
      resolve();
    };
    app.server.once('error', onError);
    app.server.once('listening', onListening);
    app.server.listen(port, host);
  });
  const address = app.server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  const urlHost = host.includes(':') ? `[${host}]` : host;
  return {
    server: app.server,
    url: `http://${urlHost}:${actualPort}`,
    host,
    port: actualPort,
    dataDir: app.dataDir,
    close: () => app.shutdown(),
  };
}
