/**
 * Thin-shell run engine (ADR v3 §2 + v4 §0): wraps ONE external agent per run.
 *
 * Two adapter shapes are supported:
 *   - session adapters (primary: claude-sdk.js + codex.js): adapter.runSession({...})
 *     drives Claude Agent SDK query() or the Codex CLI (`codex exec --json`);
 *     events arrive via onEvent and the session returns the outcome.
 *   - direct adapters (fallback: claude-code.js): buildLaunch() -> spawn() ->
 *     createParser() -> classifyExit() (S1/S2 hand-written path, kept intact).
 *
 *   1. exclusive creation of <dataDir>/runs/<runId>/ (single writer)
 *   2. workspace baseline snapshot (files + git fingerprint + parent tree)
 *   3. run.queued { task:{goal,agent:{id},permission}, workspace, projectId?, parentRunId?, origin, resumeOf? }
 *   4. detect() -> buildLaunch() -> spawn(command, args, {cwd, shell:false}) (real exe / node bin, never .cmd)
 *   5. spawn ok -> run.started {} -> agent.launched { agent:{id,version}, cwd, permission }
 *   6. stdout chunks -> adapter.createParser().feed() -> normalized events appended immediately
 *      stderr lines -> agent.activity{kind:"raw", stream:"stderr"} (2 KiB per line cap)
 *   7. child close -> parser.end() -> classifyExit()
 *      workspace.changed (snapshot diff + workspace.patch) -> workspace.outside_changed (fact only)
 *      -> exactly one terminal event: run.finished / run.failed / run.cancelled
 *   8. meta.json maintained from start (sessionId recorded as soon as agent.session arrives)
 *   9. summary = replayEvents(readEvents(events.jsonl))  (live summary === replay summary)
 *
 * Deliberately absent (ADR v3): step/time/token budgets, LOOM verification
 * gate, retries, roles/handoff, per-command or per-workspace interception.
 * The only way a run is cut short is the caller aborting `signal` (user Stop) —
 * the process tree is killed (Windows taskkill /T /F; POSIX process group).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { EventLog, readEvents } from './events.js';
import { replayEvents } from './replay.js';
import { initWorkspace, computeWorkspaceChanges, auditOutsideChanges, sha256Text } from './workspace.js';
import { capEventPayload, capStderrLine } from './event-caps.js';
import { selectAdapter, DEFAULT_AGENT_ID } from './agents/index.js';
import { defaultActiveRunRegistry, summarizeActivity } from './active-runs.js';

export const DEFAULT_DATA_DIR = '.loom';
export const LEGACY_DATA_DIR = '.baton';

/**
 * Default data directory with rename compatibility: use `.loom` when present or
 * fresh; if only the legacy `.baton` directory exists (created before the
 * BATON -> LOOM rename), keep using it so existing projects/sessions are kept.
 */
export function resolveDefaultDataDir(baseDir = process.cwd()) {
  try {
    const next = path.resolve(baseDir, DEFAULT_DATA_DIR);
    const legacy = path.resolve(baseDir, LEGACY_DATA_DIR);
    if (fs.existsSync(next)) return DEFAULT_DATA_DIR;
    if (fs.existsSync(legacy)) return LEGACY_DATA_DIR;
  } catch {
    /* fall through to the new default */
  }
  return DEFAULT_DATA_DIR;
}
export const DEFAULT_PERMISSION = 'default';

/**
 * Active runs that accept mid-run appended user messages (S7).
 * runId -> { runId, sessionId, pushMessage(text) -> messageId | null, cancel() }
 * Registered while the session adapter is live; removed when the run finalizes.
 */
const activeRuns = new Map();

export function getActiveRun(runId) {
  return activeRuns.get(runId) ?? null;
}

export function listActiveRuns() {
  return [...activeRuns.values()];
}

export function newRunId(now = () => Date.now()) {
  const stamp = new Date(now()).toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  return `run_${stamp}_${crypto.randomBytes(4).toString('hex')}`;
}

export function runLogPath({ dataDir = DEFAULT_DATA_DIR, runId }) {
  return path.resolve(dataDir, 'runs', runId, 'events.jsonl');
}

/** Canonical project-directory key for the in-memory per-project mutex. */
export function normalizeDirKey(dir) {
  const resolved = path.resolve(dir);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function makeError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function normalizeResumeRef(resumeOf) {
  if (resumeOf === undefined || resumeOf === null) return null;
  if (typeof resumeOf === 'string' && resumeOf.trim() !== '') return { sessionId: resumeOf.trim() };
  if (resumeOf && typeof resumeOf === 'object' && typeof resumeOf.sessionId === 'string' && resumeOf.sessionId.trim() !== '') {
    const out = { sessionId: resumeOf.sessionId.trim() };
    if (typeof resumeOf.parentRunId === 'string' && resumeOf.parentRunId.trim() !== '') {
      out.parentRunId = resumeOf.parentRunId.trim();
    }
    return out;
  }
  throw makeError('INVALID_RESUME', 'resumeOf must be a session id string or { sessionId, parentRunId? }');
}

function collapseLine(text) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function shorten(text, max = 240) {
  const s = collapseLine(text);
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

function killProcessTree(child) {
  if (!child || typeof child.pid !== 'number') return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], {
        windowsHide: true,
        stdio: 'ignore',
        timeout: 10_000,
      });
    } catch {
      /* best effort */
    }
    try {
      child.kill();
    } catch {
      /* already gone */
    }
    return;
  }
  // POSIX: the child was spawned detached so it leads its own process group.
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    try {
      child.kill('SIGTERM');
    } catch {
      /* already gone */
    }
  }
  const timer = setTimeout(() => {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      try {
        child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
    }
  }, 1500);
  timer.unref?.();
}

/**
 * @param {object} options
 * @param {string} options.goal
 * @param {string} options.dir              project directory (cwd of the agent process)
 * @param {string} [options.projectId]
 * @param {string} [options.agentId]        default 'claude-code'
 * @param {object} [options.adapter]        explicit adapter (tests); otherwise registry lookup
 * @param {'default'|'full-access'|string} [options.permission]
 * @param {string} [options.model]
 * @param {string} [options.dataDir]        default '.loom'
 * @param {string} [options.runId]
 * @param {string|null} [options.parentRunId]
 * @param {string|{sessionId:string}|null} [options.resumeOf]
 * @param {string|null} [options.sessionId]       LOOM session id (ses_...) for multi-turn sessions
 * @param {number|null} [options.turnIndex]       1-based turn number inside the session
 * @param {string|null} [options.claudeSessionId] preselected Claude session UUID for a fresh session turn 1
 * @param {string} [options.origin]         e.g. 'cli' | 'web' | 'run'
 * @param {AbortSignal} [options.signal]
 * @param {object} [options.transport]      { publish(event), finish(summary), close?() }
 * @param {(event:object)=>void} [options.onEvent]
 * @param {() => number} [options.now]
 * @param {object} [options.parentLimits]   override parent snapshot limits
 * @param {string|null} [options.projectName]       display name for active-run visibility (never a path)
 * @param {string|null} [options.sessionTitle]      session title for active-run visibility
 * @param {string|null} [options.agentDisplayName]  agent label for active-run visibility
 * @param {object} [options.activeRunRegistry]      in-memory active-run registry (server-owned; defaults to a shared registry)
 */
export async function runTask(options = {}) {
  const {
    goal,
    dir,
    projectId = null,
    agentId = DEFAULT_AGENT_ID,
    permission = DEFAULT_PERMISSION,
    model,
    dataDir = resolveDefaultDataDir(),
    runId = newRunId(),
    parentRunId = null,
    resumeOf = null,
    sessionId = null,
    turnIndex = null,
    claudeSessionId = null,
    origin = 'run',
    signal = null,
    transport = null,
    onEvent = null,
    now = () => Date.now(),
    adapter = null,
    parentLimits,
    projectName = null,
    sessionTitle = null,
    agentDisplayName = null,
    activeRunRegistry = null,
  } = options;

  if (typeof goal !== 'string' || goal.trim() === '') {
    throw makeError('INVALID_GOAL', 'goal must be a non-empty string');
  }
  if (typeof dir !== 'string' || dir.trim() === '') {
    throw makeError('INVALID_DIR', 'dir must be a non-empty string');
  }
  const resolvedDir = path.resolve(dir);
  let stat;
  try {
    stat = fs.statSync(resolvedDir);
  } catch {
    throw makeError('INVALID_DIR', `project directory does not exist: ${resolvedDir}`);
  }
  if (!stat.isDirectory()) throw makeError('INVALID_DIR', `project path is not a directory: ${resolvedDir}`);

  const agentImpl = adapter ?? selectAdapter(agentId);
  const sessionAdapter = Boolean(agentImpl && typeof agentImpl.runSession === 'function');
  if (
    !agentImpl ||
    (!sessionAdapter && (typeof agentImpl.buildLaunch !== 'function' || typeof agentImpl.createParser !== 'function'))
  ) {
    throw makeError('INVALID_AGENT', `unknown agent: ${String(agentId)}`);
  }
  const effectiveAgentId = typeof agentImpl.id === 'string' && agentImpl.id ? agentImpl.id : agentId;
  const profiles = agentImpl.permissionProfiles && typeof agentImpl.permissionProfiles === 'object' ? agentImpl.permissionProfiles : {};
  if (!profiles[permission]) {
    throw makeError(
      'INVALID_PERMISSION',
      `unknown permission profile "${permission}" for agent "${effectiveAgentId}" (allowed: ${Object.keys(profiles).join(', ') || 'none'})`,
    );
  }
  const resumeRef = normalizeResumeRef(resumeOf);
  if (resumeRef && !sessionAdapter && typeof agentImpl.resumeArgs !== 'function') {
    throw makeError('INVALID_RESUME', `agent "${effectiveAgentId}" does not support resume`);
  }
  const effectiveParentRunId = parentRunId || (resumeRef && resumeRef.parentRunId) || null;
  if (sessionId !== null && (typeof sessionId !== 'string' || sessionId.trim() === '')) {
    throw makeError('INVALID_SESSION', 'sessionId must be a non-empty string or null');
  }
  if (turnIndex !== null && (!Number.isInteger(turnIndex) || turnIndex < 1)) {
    throw makeError('INVALID_TURN_INDEX', 'turnIndex must be a positive integer or null');
  }
  if (claudeSessionId !== null && (typeof claudeSessionId !== 'string' || claudeSessionId.trim() === '')) {
    throw makeError('INVALID_SESSION', 'claudeSessionId must be a non-empty string or null');
  }
  const effectiveModel = typeof model === 'string' && model.trim() !== '' ? model.trim() : null;
  const effectiveSessionId = sessionId === null ? null : sessionId.trim();
  const effectiveClaudeSessionId = claudeSessionId === null ? null : claudeSessionId.trim();
  if (transport !== null && (typeof transport !== 'object' || typeof transport.publish !== 'function')) {
    throw new TypeError('transport must be an object with publish(event)');
  }

  const resolvedDataDir = path.resolve(dataDir);
  const runsDir = path.join(resolvedDataDir, 'runs');
  fs.mkdirSync(runsDir, { recursive: true });
  const runDir = path.join(runsDir, runId);
  try {
    fs.mkdirSync(runDir);
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      throw makeError('RUN_ID_CONFLICT', `run directory already exists (single writer only): ${runDir}`);
    }
    throw err;
  }
  const logPath = path.join(runDir, 'events.jsonl');
  const metaPath = path.join(runDir, 'meta.json');
  const publish = transport
    ? (event) => transport.publish(event)
    : typeof onEvent === 'function'
      ? onEvent
      : null;
  const log = new EventLog({ runId, filePath: logPath, clock: now, onEvent: publish });
  const runRegistry =
    activeRunRegistry &&
    typeof activeRunRegistry.start === 'function' &&
    typeof activeRunRegistry.update === 'function' &&
    typeof activeRunRegistry.finish === 'function'
      ? activeRunRegistry
      : defaultActiveRunRegistry;
  const append = (type, payload = {}) => {
    const event = log.append(type, capEventPayload(type, payload));
    try {
      trackActiveRunEvent(event);
    } catch {
      /* active-run visibility must never fail a run */
    }
    return event;
  };

  const meta = {
    runId,
    goal,
    projectId: projectId ?? null,
    sessionId: effectiveSessionId,
    turnIndex: Number.isInteger(turnIndex) ? turnIndex : null,
    parentRunId: effectiveParentRunId,
    claudeSessionId: null,
    sessionModel: effectiveModel,
    agent: {
      id: effectiveAgentId,
      version: null,
      permission,
      sessionId: null,
      model: effectiveModel,
      requestedModel: effectiveModel,
    },
    workspace: { dir: resolvedDir, baselineHead: null },
    startedAt: null,
    endedAt: null,
    durationMs: null,
    exitCode: null,
    status: 'queued',
  };
  const writeMeta = () => {
    try {
      fs.writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
    } catch {
      /* meta is evidence; never fail the run because of it */
    }
  };

  const activeRunInfo = () => ({
    runId,
    projectId: projectId ?? null,
    projectName: projectName ?? null,
    sessionId: meta.sessionId ?? effectiveSessionId ?? null,
    sessionTitle: sessionTitle ?? null,
    agentId: effectiveAgentId,
    agentDisplayName: agentDisplayName ?? effectiveAgentId,
    model: meta.agent?.model ?? effectiveModel ?? null,
  });

  function trackActiveRunEvent(event) {
    if (!event || typeof event !== 'object' || typeof event.type !== 'string') return;
    if (event.type === 'run.started') {
      const initial = summarizeActivity(event) ?? { kind: 'starting', summary: 'Starting…' };
      runRegistry.start({
        ...activeRunInfo(),
        startedAt: event.ts ?? new Date(now()).toISOString(),
        lastActivity: { ...initial, ts: event.ts ?? null },
      });
      return;
    }
    if (event.type === 'run.finished' || event.type === 'run.failed' || event.type === 'run.cancelled') {
      runRegistry.finish(runId);
      return;
    }
    if (typeof runRegistry.has === 'function' && !runRegistry.has(runId)) return;
    const patch = activeRunInfo();
    const activity = summarizeActivity(event);
    if (activity) patch.lastActivity = { ...activity, ts: event.ts ?? null };
    runRegistry.update(runId, patch);
  }

  let workspace = null;
  try {
    workspace = initWorkspace(resolvedDir, {
      dataDir: resolvedDataDir,
      ...(parentLimits ? { parentLimits } : {}),
    });
  } catch {
    workspace = null;
  }
  meta.workspace.baselineHead = workspace?.baselineHead ?? null;

  const queuedAgent = { id: effectiveAgentId };
  if (effectiveModel) queuedAgent.model = effectiveModel;
  const queuedPayload = {
    task: { goal, agent: queuedAgent, permission },
    workspace: { dir: resolvedDir, baselineHead: meta.workspace.baselineHead },
    origin: typeof origin === 'string' && origin ? origin : 'run',
  };
  if (effectiveModel) queuedPayload.model = effectiveModel;
  if (projectId) queuedPayload.projectId = projectId;
  if (effectiveParentRunId) queuedPayload.parentRunId = effectiveParentRunId;
  if (effectiveSessionId) queuedPayload.sessionId = effectiveSessionId;
  if (Number.isInteger(turnIndex)) queuedPayload.turnIndex = turnIndex;
  if (resumeRef) queuedPayload.resumeOf = resumeRef;
  append('run.queued', queuedPayload);
  writeMeta();

  let cleanupSessionAbort = null;

  async function finalize() {
    try {
      cleanupSessionAbort?.();
      cleanupSessionAbort = null;
    } catch {
      /* ignore */
    }
    activeRuns.delete(runId);
    try {
      runRegistry.finish(runId);
    } catch {
      /* active-run visibility must never fail a run */
    }
    const events = readEvents(logPath);
    const summary = replayEvents(events);
    meta.status = summary.status;
    meta.startedAt = summary.startedAt ?? meta.startedAt;
    meta.endedAt = summary.endedAt ?? meta.endedAt;
    meta.durationMs = summary.durationMs ?? null;
    meta.exitCode = summary.exitCode ?? null;
    if (summary.agent) {
      if (summary.agent.sessionId) meta.agent.sessionId = summary.agent.sessionId;
      if (summary.agent.model) meta.agent.model = summary.agent.model;
      if (summary.agent.version) meta.agent.version = summary.agent.version;
    }
    meta.claudeSessionId = summary.agent?.sessionId ?? meta.claudeSessionId ?? null;
    if (summary.error) meta.error = summary.error;
    if (summary.usage) meta.usage = summary.usage;
    if (summary.subagentCount > 0) meta.subagentCount = summary.subagentCount;
    if (summary.subagentActivityCount > 0) meta.subagentActivityCount = summary.subagentActivityCount;
    writeMeta();
    try {
      transport?.finish?.(summary);
    } catch {
      /* transport errors never fail the run */
    }
    return { runId, runDir, logPath, metaPath, events, summary };
  }

  const failBeforeSpawn = async (code, message) => {
    append('run.failed', { error: { code, message } });
    return finalize();
  };

  // ---- session adapter path (Claude Agent SDK query() + win-spawn) ----
  if (sessionAdapter) {
    // One abort signal for the run: external signal (hub/caller) and the
    // active-run registry `cancel()` both abort it; the adapter interrupts,
    // cancels undelivered queued messages and kills the process tree.
    const runAbort = new AbortController();
    const requestCancel = () => {
      if (runAbort.signal.aborted) return;
      try {
        runAbort.abort('user-cancelled');
      } catch {
        /* ignore */
      }
    };
    const onExternalAbort = () => requestCancel();
    if (signal) {
      if (signal.aborted) requestCancel();
      else signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    cleanupSessionAbort = () => {
      if (signal) signal.removeEventListener('abort', onExternalAbort);
    };
    const activeSignal = runAbort.signal;
    let activeControl = null;
    const activeEntry = {
      runId,
      get sessionId() {
        return meta.agent.sessionId ?? meta.sessionId ?? null;
      },
      get sessionRecordId() {
        return meta.sessionId ?? null;
      },
      pushMessage: (text) => {
        if (!activeControl || typeof activeControl.pushMessage !== 'function') return null;
        if (typeof text !== 'string' || text.trim() === '') return null;
        return activeControl.pushMessage(text);
      },
      cancel: () => requestCancel(),
    };

    let detection = null;
    try {
      if (typeof agentImpl.detect === 'function') detection = agentImpl.detect();
    } catch (err) {
      return failBeforeSpawn('ADAPTER_ERROR', `adapter detect() failed: ${err?.message ?? String(err)}`);
    }
    if (detection && typeof detection === 'object') {
      if (detection.available === false) {
        return failBeforeSpawn(
          'SPAWN_FAILED',
          typeof detection.reason === 'string' && detection.reason ? detection.reason : 'agent is not available',
        );
      }
      if (typeof detection.version === 'string' && detection.version) meta.agent.version = detection.version;
    }
    if (activeSignal.aborted) {
      append('run.cancelled', { reason: 'cancelled_by_user' });
      return finalize();
    }

    // LOOM owns a stable session UUID for Claude: first launch passes sessionId,
    // resume passes resume=<sessionId> (never --continue). Agent-assigned session
    // adapters (Codex thread_id from thread.started) start with null instead.
    const agentAssignsSession = agentImpl.capabilities?.agentAssignedSessionId === true;
    const newSessionId =
      resumeRef?.sessionId ?? effectiveClaudeSessionId ?? (agentAssignsSession ? null : crypto.randomUUID());
    meta.agent.sessionId = newSessionId;
    meta.claudeSessionId = newSessionId;
    writeMeta();

    const artifactsDir = path.join(runDir, 'artifacts');
    let started = false;
    let sessionAppendError = null;
    const earlyEvents = [];

    const safeAppendAgentEvent = (ev) => {
      if (!ev || typeof ev !== 'object' || typeof ev.type !== 'string') return;
      if (!started) {
        earlyEvents.push(ev);
        return;
      }
      try {
        append(ev.type, ev.payload && typeof ev.payload === 'object' ? ev.payload : {});
      } catch (err) {
        sessionAppendError = sessionAppendError ?? err;
      }
    };
    const handleAgentEvent = (ev) => {
      if (ev && ev.type === 'agent.session' && ev.payload && typeof ev.payload === 'object') {
        if (typeof ev.payload.sessionId === 'string' && ev.payload.sessionId) {
          meta.agent.sessionId = ev.payload.sessionId;
          meta.claudeSessionId = ev.payload.sessionId;
          if (meta.agent.providerHandle && typeof meta.agent.providerHandle === 'object') {
            meta.agent.providerHandle.nativeSessionId = ev.payload.sessionId;
          }
        }
        if (typeof ev.payload.model === 'string' && ev.payload.model) meta.agent.model = ev.payload.model;
        if (started) writeMeta();
      }
      if (ev && ev.type === 'user.message' && ev.payload && typeof ev.payload === 'object') {
        const payload = { ...ev.payload };
        if (Number.isInteger(turnIndex)) payload.turnIndex = turnIndex;
        safeAppendAgentEvent({ type: 'user.message', payload });
        return;
      }
      safeAppendAgentEvent(ev);
    };

    const onSpawn = (info = {}) => {
      if (started) return;
      started = true;
      append('run.started', {});
      meta.status = 'running';
      meta.startedAt = log.events[log.events.length - 1].ts;
      meta.agent.providerHandle = {
        type:
          typeof agentImpl.providerHandleType === 'string' && agentImpl.providerHandleType
            ? agentImpl.providerHandleType
            : 'claude-agent-sdk',
        sdkVersion: detection?.sdkVersion ?? agentImpl.sdkVersion ?? null,
        pid: typeof info.pid === 'number' ? info.pid : null,
        nativeSessionId: null,
      };
      if (typeof info.command === 'string' && info.command) meta.agent.providerHandle.command = info.command;
      writeMeta();
      append('agent.launched', {
        agent: { id: effectiveAgentId, version: meta.agent.version },
        cwd: resolvedDir,
        permission,
      });
      for (const ev of earlyEvents.splice(0)) safeAppendAgentEvent(ev);
    };

    let result;
    try {
      result = await agentImpl.runSession({
        goal,
        cwd: resolvedDir,
        permission,
        model: effectiveModel ?? undefined,
        sessionId: newSessionId,
        resume: resumeRef?.sessionId ?? null,
        signal: activeSignal,
        onEvent: handleAgentEvent,
        onSpawn,
        onControl: (ctl) => {
          activeControl = ctl;
          if (!activeRuns.has(runId)) activeRuns.set(runId, activeEntry);
        },
        artifactsDir,
      });
    } catch (err) {
      result = {
        status: activeSignal.aborted ? 'cancelled' : 'failed',
        errorKind: started ? 'ADAPTER_ERROR' : 'SPAWN_FAILED',
        error: err?.message ?? String(err),
        isError: true,
        finalText: null,
        exitCode: null,
      };
    }
    if (!result || typeof result !== 'object') {
      result = {
        status: 'failed',
        errorKind: 'ADAPTER_ERROR',
        error: 'adapter runSession returned no result',
        isError: true,
        finalText: null,
        exitCode: null,
      };
    }

    if (!started && (result.spawned === true || result.status === 'completed' || typeof result.pid === 'number')) {
      onSpawn({ pid: typeof result.pid === 'number' ? result.pid : null });
    }
    if (started) {
      for (const ev of earlyEvents.splice(0)) safeAppendAgentEvent(ev);
    }
    if (result.providerHandle && typeof result.providerHandle === 'object' && meta.agent.providerHandle) {
      meta.agent.providerHandle = { ...meta.agent.providerHandle, ...result.providerHandle };
    }
    if (typeof result.sessionId === 'string' && result.sessionId) {
      meta.agent.sessionId = result.sessionId;
      meta.claudeSessionId = result.sessionId;
    }
    if (typeof result.model === 'string' && result.model) meta.agent.model = result.model;
    writeMeta();

    const appendWorkspaceAndAudit = () => {
      let changed;
      try {
        changed = workspace
          ? computeWorkspaceChanges(workspace, { runDir })
          : { files: [], patchSha256: sha256Text(''), headBefore: null, headAfter: null };
      } catch {
        changed = {
          files: [],
          patchSha256: sha256Text(''),
          headBefore: workspace?.baselineHead ?? null,
          headAfter: null,
        };
      }
      append('workspace.changed', changed);
      try {
        const audit = workspace ? auditOutsideChanges(workspace) : { changed: false };
        if (audit.changed) {
          const payload = { paths: audit.paths, gitChanged: audit.gitChanged === true };
          if (audit.detail) payload.detail = audit.detail;
          append('workspace.outside_changed', payload);
        }
      } catch {
        /* best-effort fact; never blocks the terminal event */
      }
    };

    const cancelled = activeSignal.aborted === true || result.status === 'cancelled';
    if (log.state === 'running') {
      appendWorkspaceAndAudit();
      if (cancelled) {
        append('run.cancelled', { reason: 'cancelled_by_user' });
      } else if (result.status === 'completed' && !sessionAppendError) {
        append('run.finished', {
          finalText: typeof result.finalText === 'string' ? result.finalText : '',
          exitCode: typeof result.exitCode === 'number' ? result.exitCode : 0,
        });
      } else {
        let code;
        if (result.errorKind === 'SPAWN_FAILED') code = 'SPAWN_FAILED';
        else if (result.errorKind === 'ADAPTER_ERROR' || sessionAppendError) code = 'ADAPTER_ERROR';
        else code = 'AGENT_ERROR';
        const exitCode = typeof result.exitCode === 'number' ? result.exitCode : null;
        let reason;
        let message;
        if (code !== 'AGENT_ERROR') {
          reason = code === 'SPAWN_FAILED' ? 'spawn_failed' : 'adapter_error';
          message =
            result.error ||
            (sessionAppendError && sessionAppendError.message
              ? `adapter error: ${sessionAppendError.message}`
              : code === 'SPAWN_FAILED'
                ? 'failed to spawn agent'
                : 'adapter error');
        } else if (result.isError === true) {
          reason = 'agent_error';
          message = `agent reported an error${result.subtype ? ` (${result.subtype})` : ''}${result.error ? `: ${result.error}` : ''}`;
        } else if (exitCode !== null && exitCode !== 0) {
          reason = 'nonzero_exit';
          message = result.error || `agent exited with code ${exitCode}`;
        } else {
          reason = 'agent_error';
          message = result.error || 'agent failed';
        }
        const error = { code, message, reason };
        if (exitCode !== null) error.exitCode = exitCode;
        append('run.failed', { error });
      }
    } else if (!started) {
      if (cancelled) {
        append('run.cancelled', { reason: 'cancelled_by_user' });
      } else {
        const code = result.errorKind === 'ADAPTER_ERROR' ? 'ADAPTER_ERROR' : 'SPAWN_FAILED';
        append('run.failed', {
          error: {
            code,
            message:
              result.error ||
              (code === 'SPAWN_FAILED' ? 'failed to spawn agent' : 'adapter error'),
            reason: code === 'SPAWN_FAILED' ? 'spawn_failed' : 'adapter_error',
          },
        });
      }
    }
    return finalize();
  }

  if (signal?.aborted) {
    append('run.cancelled', { reason: 'cancelled_by_user' });
    return finalize();
  }

  // ---- detect + build launch (no spawn yet) ----
  let detection = null;
  try {
    if (typeof agentImpl.detect === 'function') detection = agentImpl.detect();
  } catch (err) {
    return failBeforeSpawn('ADAPTER_ERROR', `adapter detect() failed: ${err?.message ?? String(err)}`);
  }
  if (detection && typeof detection === 'object') {
    if (detection.available === false) {
      return failBeforeSpawn(
        'SPAWN_FAILED',
        typeof detection.reason === 'string' && detection.reason ? detection.reason : 'agent is not available',
      );
    }
    if (typeof detection.version === 'string' && detection.version) meta.agent.version = detection.version;
  }

  let launch;
  try {
    launch = agentImpl.buildLaunch({
      goal,
      cwd: resolvedDir,
      permission,
      ...(effectiveModel ? { model: effectiveModel } : {}),
    });
    if (
      !launch ||
      typeof launch.command !== 'string' ||
      launch.command === '' ||
      !Array.isArray(launch.args) ||
      launch.args.some((a) => typeof a !== 'string')
    ) {
      throw new Error('buildLaunch() did not return { command, args: string[] }');
    }
  } catch (err) {
    return failBeforeSpawn('SPAWN_FAILED', `failed to build launch spec: ${err?.message ?? String(err)}`);
  }
  if (resumeRef) {
    try {
      const extra = agentImpl.resumeArgs({ sessionId: resumeRef.sessionId, prompt: goal });
      if (Array.isArray(extra) && extra.every((a) => typeof a === 'string')) {
        launch = { ...launch, args: [...launch.args, ...extra] };
      } else {
        throw new Error('resumeArgs() did not return string[]');
      }
    } catch (err) {
      return failBeforeSpawn('ADAPTER_ERROR', `resumeArgs() failed: ${err?.message ?? String(err)}`);
    }
  }

  let parser;
  try {
    parser = agentImpl.createParser();
    if (!parser || typeof parser.feed !== 'function' || typeof parser.end !== 'function') {
      throw new Error('createParser() did not return a parser with feed()/end()');
    }
  } catch (err) {
    return failBeforeSpawn('ADAPTER_ERROR', `createParser() failed: ${err?.message ?? String(err)}`);
  }

  // ---- spawn (direct, shell:false) ----
  let child;
  try {
    child = spawn(launch.command, launch.args, {
      cwd: resolvedDir,
      env: { ...process.env, ...(launch.env && typeof launch.env === 'object' ? launch.env : {}) },
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (err) {
    return failBeforeSpawn('SPAWN_FAILED', `failed to spawn agent: ${err?.message ?? String(err)}`);
  }

  let finished = false;
  let started = false;
  let cancelledByUser = false;
  let adapterError = null;
  const earlyEvents = [];

  const emitEvent = (event) => {
    if (finished) return;
    if (!started) {
      earlyEvents.push(event);
      return;
    }
    try {
      append(event.type, event.payload && typeof event.payload === 'object' ? event.payload : {});
    } catch (err) {
      adapterError = adapterError ?? err;
      killProcessTree(child);
    }
  };

  const handleAgentEvent = (event) => {
    if (!event || typeof event !== 'object' || typeof event.type !== 'string') return;
    if (event.type === 'agent.session' && event.payload && typeof event.payload === 'object') {
      if (typeof event.payload.sessionId === 'string' && event.payload.sessionId) {
        meta.agent.sessionId = event.payload.sessionId;
        meta.claudeSessionId = event.payload.sessionId;
      }
      if (typeof event.payload.model === 'string' && event.payload.model) meta.agent.model = event.payload.model;
      if (started) writeMeta();
    }
    emitEvent(event);
  };

  const requestKill = () => {
    if (!finished) killProcessTree(child);
  };

  const onAbort = () => {
    if (finished) return;
    cancelledByUser = true;
    requestKill();
  };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  // close promise must be armed before we await the spawn event.
  const closePromise = new Promise((resolve) => {
    child.on('close', (code, closeSignal) => resolve({ code, signal: closeSignal }));
  });
  const spawnOutcome = await new Promise((resolve) => {
    let done = false;
    child.once('spawn', () => {
      if (!done) {
        done = true;
        resolve({ ok: true });
      }
    });
    child.once('error', (err) => {
      if (!done) {
        done = true;
        resolve({ ok: false, err });
      }
    });
  });

  if (child.stdin) {
    child.stdin.on('error', () => {});
    try {
      if (typeof launch.stdin === 'string' || Buffer.isBuffer(launch.stdin)) child.stdin.end(launch.stdin);
      else child.stdin.end();
    } catch {
      /* child may already be gone */
    }
  }

  if (!spawnOutcome.ok) {
    finished = true;
    if (signal) signal.removeEventListener('abort', onAbort);
    if (cancelledByUser) {
      append('run.cancelled', { reason: 'cancelled_by_user' });
    } else {
      append('run.failed', {
        error: {
          code: 'SPAWN_FAILED',
          message: `failed to spawn ${launch.command}: ${spawnOutcome.err?.message ?? String(spawnOutcome.err)}`,
        },
      });
    }
    return finalize();
  }

  // stdout -> parser
  child.stdout.on('data', (chunk) => {
    if (finished || adapterError) return;
    try {
      const events = parser.feed(chunk);
      if (Array.isArray(events)) {
        for (const event of events) {
          if (adapterError) break;
          handleAgentEvent(event);
        }
      }
    } catch (err) {
      adapterError = adapterError ?? err;
      requestKill();
    }
  });
  child.stdout.on('error', () => {});

  // stderr -> raw activity lines (2 KiB per line cap)
  const stderrDecoder = new StringDecoder('utf8');
  let stderrRemainder = '';
  const handleStderrLine = (rawLine) => {
    const line = rawLine.replace(/\r$/, '');
    if (line.trim() === '') return;
    const capped = capStderrLine(line);
    const detail = { stream: 'stderr', text: capped.text };
    if (capped.omittedBytes > 0) detail.truncated = { omittedBytes: capped.omittedBytes };
    handleAgentEvent({
      type: 'agent.activity',
      payload: { kind: 'raw', summary: shorten(line, 240), detail },
    });
  };
  child.stderr.on('data', (chunk) => {
    if (finished) return;
    stderrRemainder += stderrDecoder.write(chunk);
    let idx;
    while ((idx = stderrRemainder.indexOf('\n')) !== -1) {
      const line = stderrRemainder.slice(0, idx);
      stderrRemainder = stderrRemainder.slice(idx + 1);
      handleStderrLine(line);
    }
  });
  child.stderr.on('error', () => {});

  // ---- spawned: emit started/launched, flush early events ----
  started = true;
  append('run.started', {});
  meta.status = 'running';
  meta.startedAt = log.events[log.events.length - 1].ts;
  writeMeta();
  append('agent.launched', {
    agent: { id: effectiveAgentId, version: meta.agent.version },
    cwd: resolvedDir,
    permission,
  });
  for (const event of earlyEvents.splice(0)) {
    if (adapterError) break;
    handleAgentEvent(event);
  }
  if (cancelledByUser || adapterError) requestKill();

  // ---- wait for process close ----
  const { code, signal: closeSignal } = await closePromise;
  if (signal) signal.removeEventListener('abort', onAbort);
  if (finished) return finalize();

  // flush stderr tail + parser tail
  stderrRemainder += stderrDecoder.end();
  if (stderrRemainder !== '') {
    const trailing = stderrRemainder.split(/\r?\n/);
    stderrRemainder = '';
    for (const line of trailing) handleStderrLine(line);
  }
  if (!adapterError) {
    try {
      const tail = parser.end();
      if (Array.isArray(tail)) {
        for (const event of tail) {
          if (adapterError) break;
          handleAgentEvent(event);
        }
      }
    } catch (err) {
      adapterError = adapterError ?? err;
    }
  }

  let parsed = {};
  try {
    parsed = typeof parser.summary === 'function' ? parser.summary() ?? {} : {};
  } catch (err) {
    adapterError = adapterError ?? err;
  }
  let cls = null;
  if (!adapterError && !cancelledByUser) {
    try {
      cls = agentImpl.classifyExit({ code, signal: closeSignal, cancelled: false, parsed });
    } catch (err) {
      adapterError = adapterError ?? err;
    }
  }

  if (log.state === 'running') {
    // workspace.changed (runner fact, not agent event)
    let changed;
    try {
      changed = workspace
        ? computeWorkspaceChanges(workspace, { runDir })
        : { files: [], patchSha256: sha256Text(''), headBefore: null, headAfter: null };
    } catch {
      changed = {
        files: [],
        patchSha256: sha256Text(''),
        headBefore: workspace?.baselineHead ?? null,
        headAfter: null,
      };
    }
    append('workspace.changed', changed);

    // workspace.outside_changed (post-run audit fact; never alters terminal state)
    try {
      const audit = workspace ? auditOutsideChanges(workspace) : { changed: false };
      if (audit.changed) {
        const payload = { paths: audit.paths, gitChanged: audit.gitChanged === true };
        if (audit.detail) payload.detail = audit.detail;
        append('workspace.outside_changed', payload);
      }
    } catch {
      /* best-effort fact; never blocks the terminal event */
    }

    if (adapterError) {
      append('run.failed', {
        error: {
          code: 'ADAPTER_ERROR',
          message: `adapter error: ${adapterError?.message ?? String(adapterError)}`,
          exitCode: typeof code === 'number' ? code : null,
        },
      });
    } else if (cancelledByUser || cls?.status === 'cancelled') {
      append('run.cancelled', { reason: 'cancelled_by_user' });
    } else if (cls && cls.status === 'completed') {
      append('run.finished', {
        finalText: typeof parsed?.finalText === 'string' ? parsed.finalText : '',
        exitCode: typeof code === 'number' ? code : 0,
      });
    } else {
      const reason = cls?.reason ?? 'unknown';
      const exitCode = typeof code === 'number' ? code : null;
      let message;
      if (reason === 'agent_error') {
        message = `agent reported an error${parsed?.subtype ? ` (${parsed.subtype})` : ''}`;
      } else if (reason === 'nonzero_exit') {
        message = `agent exited with code ${code}`;
      } else if (reason === 'killed_by_signal') {
        message = `agent was killed by signal ${closeSignal ?? cls?.signal ?? 'unknown'}`;
      } else {
        message = `agent failed (${reason})`;
      }
      const error = { code: 'AGENT_ERROR', message, reason };
      if (exitCode !== null) error.exitCode = exitCode;
      append('run.failed', { error });
    }
  }

  finished = true;
  return finalize();
}
