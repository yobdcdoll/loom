/**
 * Replay a run's event log into a deterministic summary.
 *
 * Two vocabularies are understood:
 *   - Current shell vocabulary (ADR v3 §3, schema v=1): run.queued,
 *     run.started, agent.launched, agent.session, agent.activity,
 *     workspace.changed, workspace.outside_changed, run.finished, run.failed,
 *     run.cancelled. Summary shape carries agent{id,permission,sessionId,...},
 *     commands (agent.activity kind=command), filesChanged, errors with
 *     {message, code, exitCode, reason}, and legacy:false.
 *   - Legacy v0 logs (old prototype runs on disk: run.queued without
 *     task.agent, step.* / llm.responded / verify.completed / handoff /
 *     budget.exceeded ...). They are read-only: replay extracts basic info and
 *     marks `legacy: true`; they are never migrated or rewritten.
 *
 * Common rules:
 *   - Events are ordered by `seq` (never by ts / file order); seq must be 1..N.
 *   - `v` missing is treated as 1; v !== 1 is rejected.
 *   - Unknown event types occurring while the run is `running` are ignored as
 *     passive and listed in `summary.unknownTypes`; unknown types elsewhere
 *     (or after a terminal event) are rejected.
 *   - A log without a terminal event yields `status: "incomplete"`.
 *   - Negative wall-clock durations are clamped to 0 and flagged with
 *     `clockAnomaly: true`.
 */

import { nextState, isTerminalState, EVENT_TYPES, StateTransitionError } from './run-state.js';

const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

function normalizeWorkspace(w) {
  if (!w || typeof w !== 'object') return null;
  return {
    dir: typeof w.dir === 'string' ? w.dir : null,
    baselineHead: typeof w.baselineHead === 'string' && w.baselineHead ? w.baselineHead : null,
  };
}

function normalizeWorkspaceChanged(p) {
  const files = Array.isArray(p.files)
    ? p.files.map((f) => ({
        path: typeof f?.path === 'string' ? f.path : '',
        change: f?.change === 'added' || f?.change === 'deleted' || f?.change === 'modified' ? f.change : 'modified',
        sha256Before: typeof f?.sha256Before === 'string' ? f.sha256Before : null,
        sha256After: typeof f?.sha256After === 'string' ? f.sha256After : null,
      }))
    : [];
  return {
    files,
    patchSha256: typeof p.patchSha256 === 'string' ? p.patchSha256 : null,
    headBefore: typeof p.headBefore === 'string' ? p.headBefore : null,
    headAfter: typeof p.headAfter === 'string' ? p.headAfter : null,
  };
}

function normalizeSessionRef(value) {
  if (typeof value === 'string' && value.trim() !== '') return { sessionId: value.trim() };
  if (value && typeof value === 'object' && typeof value.sessionId === 'string' && value.sessionId.trim() !== '') {
    const out = { sessionId: value.sessionId.trim() };
    if (typeof value.parentRunId === 'string' && value.parentRunId.trim() !== '') {
      out.parentRunId = value.parentRunId.trim();
    }
    return out;
  }
  return null;
}

function normalizeRunError(err) {
  if (!err || typeof err !== 'object') {
    return { message: String(err ?? 'unknown error'), code: null, exitCode: null, reason: null };
  }
  return {
    message: typeof err.message === 'string' && err.message ? err.message : 'unknown error',
    code: typeof err.code === 'string' && err.code ? err.code : null,
    exitCode: typeof err.exitCode === 'number' ? err.exitCode : null,
    reason: typeof err.reason === 'string' && err.reason ? err.reason : null,
  };
}

function normalizeLegacyError(err) {
  if (!err || typeof err !== 'object') {
    return { message: String(err ?? 'unknown error'), name: 'Error', code: null, retryable: false };
  }
  return {
    message: typeof err.message === 'string' && err.message ? err.message : 'unknown error',
    name: typeof err.name === 'string' && err.name ? err.name : 'Error',
    code: typeof err.code === 'string' && err.code ? err.code : null,
    retryable: err.retryable === true,
  };
}

function normalizeProvider(p) {
  if (typeof p === 'string' && p) return { name: p, model: 'unknown' };
  if (p && typeof p === 'object') {
    return {
      name: typeof p.name === 'string' && p.name ? p.name : 'unknown',
      model: typeof p.model === 'string' && p.model ? p.model : 'unknown',
    };
  }
  return null;
}

function normalizeCommandActivity(event) {
  const p = event.payload ?? {};
  const d = p.detail && typeof p.detail === 'object' ? p.detail : {};
  const command =
    typeof d.command === 'string' ? d.command : typeof p.summary === 'string' ? p.summary : '';
  const entry = {
    seq: event.seq,
    ts: event.ts,
    summary: typeof p.summary === 'string' ? p.summary : command,
    command,
    exitCode: typeof d.exitCode === 'number' ? d.exitCode : null,
    ok: typeof d.ok === 'boolean' ? d.ok : null,
    output: typeof d.output === 'string' ? d.output : '',
  };
  if (d.truncated && typeof d.truncated === 'object') entry.truncated = d.truncated;
  if (typeof d.sha256 === 'string' && d.sha256) entry.sha256 = d.sha256;
  if (typeof d.artifact === 'string' && d.artifact) entry.artifact = d.artifact;
  if (typeof d.description === 'string' && d.description) entry.description = d.description;
  if (typeof d.toolUseId === 'string' && d.toolUseId) entry.toolUseId = d.toolUseId;
  return entry;
}

function validateEvents(inputEvents) {
  if (!Array.isArray(inputEvents) || inputEvents.length === 0) {
    throw new Error('cannot replay an empty event log');
  }
  const sorted = [...inputEvents].sort((a, b) => Number(a?.seq) - Number(b?.seq));
  let runId = null;
  for (let i = 0; i < sorted.length; i += 1) {
    const event = sorted[i];
    if (!event || typeof event !== 'object' || Array.isArray(event)) {
      throw new Error(`invalid event at sorted index ${i}: expected an object`);
    }
    if (!Number.isInteger(event.seq) || event.seq !== i + 1) {
      throw new Error(
        `non-monotonic seq in event log: seq values must be contiguous 1..${sorted.length} (expected ${i + 1}, got ${event.seq})`,
      );
    }
    if (event.v !== undefined && event.v !== 1) {
      throw new Error(`unsupported event schema version v=${event.v} at seq ${event.seq}`);
    }
    if (typeof event.ts !== 'string' || Number.isNaN(Date.parse(event.ts))) {
      throw new Error(`invalid ts at seq ${event.seq}`);
    }
    if (typeof event.runId !== 'string' || event.runId === '') {
      throw new Error(`invalid runId at seq ${event.seq}`);
    }
    if (typeof event.type !== 'string' || event.type === '') {
      throw new Error(`invalid type at seq ${event.seq}`);
    }
    if (event.payload === null || typeof event.payload !== 'object' || Array.isArray(event.payload)) {
      throw new Error(`invalid payload at seq ${event.seq}: expected an object`);
    }
    if (runId === null) runId = event.runId;
    else if (event.runId !== runId) {
      throw new Error(`runId mismatch at seq ${event.seq}: expected ${runId}, got ${event.runId}`);
    }
  }
  return sorted;
}

function isLegacyLog(sorted) {
  const first = sorted[0];
  if (!first || first.type !== 'run.queued') return false;
  const task = first.payload?.task;
  return !(task && typeof task === 'object' && task.agent && typeof task.agent.id === 'string' && task.agent.id !== '');
}

function finalizeDuration(summary) {
  const start = summary.startedAt ?? summary.queuedAt;
  if (start && summary.endedAt) {
    const raw = Date.parse(summary.endedAt) - Date.parse(start);
    if (raw < 0) {
      summary.clockAnomaly = true;
      summary.durationMs = 0;
    } else {
      summary.durationMs = raw;
    }
  }
}

function replayV1(sorted) {
  let state = null;
  let runId = null;
  const unknownTypes = new Set();

  const summary = {
    runId: null,
    legacy: false,
    status: null,
    lastState: null,
    goal: null,
    agent: { id: null, permission: null, version: null, sessionId: null, model: null },
    workspace: null,
    projectId: null,
    sessionId: null,
    turnIndex: null,
    claudeSessionId: null,
    parentRunId: null,
    origin: null,
    resumeOf: null,
    finalText: null,
    exitCode: null,
    error: null,
    stopReason: null,
    cancelledReason: null,
    filesChanged: [],
    workspaceChanged: null,
    commands: [],
    userMessages: [],
    outsideChanges: [],
    activityCount: 0,
    kindCounts: {},
    subagentCount: 0,
    subagentActivityCount: 0,
    subagentCommands: [],
    usage: null,
    queuedAt: null,
    startedAt: null,
    endedAt: null,
    durationMs: null,
    clockAnomaly: false,
    unknownTypes: [],
  };

  for (const event of sorted) {
    runId = runId ?? event.runId;
    summary.runId = runId;
    if (!EVENT_TYPES.includes(event.type)) {
      if (state !== 'running') {
        throw new StateTransitionError(
          `unknown event type "${event.type}" is not allowed in state ${state}`,
          { currentState: state, type: event.type },
        );
      }
      unknownTypes.add(event.type);
      continue;
    }

    state = nextState(state, event.type);
    summary.status = state;
    summary.lastState = state;
    const p = event.payload;

    switch (event.type) {
      case 'run.queued': {
        summary.queuedAt = event.ts;
        const task = p.task && typeof p.task === 'object' ? p.task : {};
        summary.goal = typeof task.goal === 'string' ? task.goal : null;
        summary.agent = {
          id: task.agent && typeof task.agent.id === 'string' ? task.agent.id : null,
          permission: typeof task.permission === 'string' ? task.permission : null,
          version: null,
          sessionId: null,
          model: null,
        };
        summary.workspace = normalizeWorkspace(p.workspace);
        summary.projectId = typeof p.projectId === 'string' && p.projectId ? p.projectId : null;
        summary.sessionId = typeof p.sessionId === 'string' && p.sessionId ? p.sessionId : null;
        summary.turnIndex = Number.isInteger(p.turnIndex) ? p.turnIndex : null;
        summary.parentRunId = typeof p.parentRunId === 'string' && p.parentRunId ? p.parentRunId : null;
        summary.origin = typeof p.origin === 'string' && p.origin ? p.origin : null;
        summary.resumeOf = normalizeSessionRef(p.resumeOf);
        break;
      }
      case 'run.started':
        summary.startedAt = event.ts;
        break;
      case 'agent.launched': {
        const agent = p.agent && typeof p.agent === 'object' ? p.agent : {};
        if (typeof agent.id === 'string' && agent.id) summary.agent.id = agent.id;
        if (typeof agent.version === 'string' && agent.version) summary.agent.version = agent.version;
        if (typeof p.permission === 'string' && p.permission) summary.agent.permission = p.permission;
        break;
      }
      case 'agent.session': {
        if (typeof p.sessionId === 'string' && p.sessionId) summary.agent.sessionId = p.sessionId;
        if (typeof p.model === 'string' && p.model) summary.agent.model = p.model;
        break;
      }
      case 'agent.activity': {
        const kind = typeof p.kind === 'string' ? p.kind : 'raw';
        const parentToolUseId =
          typeof p.parentToolUseId === 'string' && p.parentToolUseId ? p.parentToolUseId : null;
        if (kind === 'subagent') summary.subagentCount += 1;
        if (parentToolUseId) {
          // Subagent internal activity (nested under the Agent tool_use call).
          // It never contributes to the main-thread step / command counters.
          summary.subagentActivityCount += 1;
          if (kind === 'command') {
            const nested = normalizeCommandActivity(event);
            nested.parentToolUseId = parentToolUseId;
            summary.subagentCommands.push(nested);
          }
          break;
        }
        summary.activityCount += 1;
        summary.kindCounts[kind] = (summary.kindCounts[kind] ?? 0) + 1;
        if (kind === 'command') summary.commands.push(normalizeCommandActivity(event));
        if (kind === 'status') {
          const d = p.detail && typeof p.detail === 'object' ? p.detail : {};
          if (d.usage && typeof d.usage === 'object') summary.usage = d.usage;
          if (typeof d.finalText === 'string') summary.finalText = d.finalText;
        }
        break;
      }
      case 'user.message': {
        // Appended user messages (streamed mid-run). One entry per messageId,
        // ordered by first appearance; later events update the status.
        const messageId = typeof p.messageId === 'string' && p.messageId ? p.messageId : null;
        if (!messageId) break;
        const text = typeof p.text === 'string' ? p.text : '';
        const status = ['queued', 'sending', 'delivered', 'failed', 'cancelled'].includes(p.status) ? p.status : 'queued';
        let entry = summary.userMessages.find((u) => u.messageId === messageId);
        if (!entry) {
          entry = { messageId, text, status, seq: event.seq };
          if (Number.isInteger(p.turnIndex)) entry.turnIndex = p.turnIndex;
          summary.userMessages.push(entry);
        } else {
          entry.status = status;
          if (text !== '') entry.text = text;
        }
        break;
      }
      case 'workspace.changed':
        summary.workspaceChanged = normalizeWorkspaceChanged(p);
        summary.filesChanged = summary.workspaceChanged.files;
        break;
      case 'workspace.outside_changed':
        summary.outsideChanges.push({
          seq: event.seq,
          paths: Array.isArray(p.paths) ? p.paths.filter((x) => typeof x === 'string') : [],
          gitChanged: p.gitChanged === true,
          detail: p.detail ?? null,
        });
        break;
      case 'run.finished':
        summary.finalText = typeof p.finalText === 'string' ? p.finalText : null;
        summary.exitCode = typeof p.exitCode === 'number' ? p.exitCode : null;
        summary.stopReason = 'final';
        break;
      case 'run.failed': {
        summary.error = normalizeRunError(p.error);
        summary.exitCode = summary.error.exitCode;
        summary.stopReason = 'error';
        break;
      }
      case 'run.cancelled':
        summary.cancelledReason = typeof p.reason === 'string' ? p.reason : null;
        summary.stopReason = 'cancelled';
        break;
      default:
        break;
    }

    if (isTerminalState(state)) summary.endedAt = event.ts;
  }

  summary.unknownTypes = [...unknownTypes].sort();
  if (!isTerminalState(state)) summary.status = 'incomplete';
  summary.claudeSessionId = typeof summary.agent.sessionId === 'string' && summary.agent.sessionId ? summary.agent.sessionId : null;
  finalizeDuration(summary);
  return summary;
}

// ---------------------------------------------------------------------------
// Legacy v0 replay (read-only history for runs from the retired prototype).
// ---------------------------------------------------------------------------

const LEGACY_CHANGING = {
  'run.queued': { from: [null], to: 'queued' },
  'run.started': { from: ['queued'], to: 'running' },
  'run.finished': { from: ['running'], to: 'succeeded' },
  'run.failed': { from: ['queued', 'running'], to: 'failed' },
  'run.cancelled': { from: ['queued', 'running'], to: 'cancelled' },
  'budget.exceeded': { from: ['running'], to: 'budget_exceeded' },
};

const LEGACY_PASSIVE = new Set([
  'baseline.completed',
  'step.started',
  'llm.responded',
  'tool.called',
  'tool.result',
  'step.finished',
  'verify.completed',
  'workspace.changed',
  'workspace.outside_changed',
  'workspace.volatile',
  'handoff',
]);

function legacyNextState(current, type) {
  if (LEGACY_PASSIVE.has(type)) {
    if (current !== 'running') {
      throw new StateTransitionError(`event "${type}" is only allowed while running (current state: ${current})`, {
        currentState: current,
        type,
      });
    }
    return current;
  }
  const rule = LEGACY_CHANGING[type];
  if (!rule || !rule.from.includes(current)) {
    if (isTerminalState(current)) {
      throw new StateTransitionError(`run is already terminal (${current}); event "${type}" is not allowed`, {
        currentState: current,
        type,
      });
    }
    throw new StateTransitionError(`illegal transition: "${type}" is not allowed from state ${current}`, {
      currentState: current,
      type,
    });
  }
  return rule.to;
}

function replayLegacy(sorted) {
  let state = null;
  const unknownTypes = new Set();
  const summary = {
    runId: null,
    legacy: true,
    status: null,
    lastState: null,
    goal: null,
    agent: null,
    provider: null,
    workspace: null,
    projectId: null,
    parentRunId: null,
    origin: null,
    resumeOf: null,
    verifyCommand: null,
    baseline: null,
    finalText: null,
    exitCode: null,
    error: null,
    stopReason: null,
    cancelledReason: null,
    filesChanged: [],
    workspaceChanged: null,
    commands: [],
    userMessages: [],
    outsideChanges: [],
    activityCount: 0,
    kindCounts: {},
    stepsStarted: 0,
    stepsCompleted: 0,
    llmCalls: 0,
    toolCalls: 0,
    toolFailures: 0,
    verifyAttempts: 0,
    verified: null,
    handoffs: 0,
    usage: null,
    queuedAt: null,
    startedAt: null,
    endedAt: null,
    durationMs: null,
    clockAnomaly: false,
    unknownTypes: [],
  };

  for (const event of sorted) {
    summary.runId = summary.runId ?? event.runId;
    if (!LEGACY_CHANGING[event.type] && !LEGACY_PASSIVE.has(event.type)) {
      if (state !== 'running') {
        throw new StateTransitionError(
          `unknown event type "${event.type}" is not allowed in state ${state}`,
          { currentState: state, type: event.type },
        );
      }
      unknownTypes.add(event.type);
      continue;
    }
    state = legacyNextState(state, event.type);
    summary.status = state;
    summary.lastState = state;
    const p = event.payload;

    switch (event.type) {
      case 'run.queued': {
        const task = p.task && typeof p.task === 'object' ? p.task : {};
        summary.queuedAt = event.ts;
        summary.goal = typeof task.goal === 'string' ? task.goal : null;
        summary.verifyCommand = task.verify && typeof task.verify.command === 'string' ? task.verify.command : null;
        summary.provider = normalizeProvider(p.provider);
        summary.workspace = normalizeWorkspace(p.workspace);
        summary.parentRunId = typeof p.parentRunId === 'string' && p.parentRunId ? p.parentRunId : null;
        summary.origin = typeof p.origin === 'string' && p.origin ? p.origin : null;
        if (p.parentRunId) summary.parentRunId = p.parentRunId;
        break;
      }
      case 'run.started':
        summary.startedAt = event.ts;
        break;
      case 'step.started':
        summary.stepsStarted += 1;
        break;
      case 'step.finished':
        summary.stepsCompleted += 1;
        break;
      case 'llm.responded':
        summary.llmCalls += 1;
        break;
      case 'tool.called':
        summary.toolCalls += 1;
        break;
      case 'tool.result':
        if (p.ok !== true) summary.toolFailures += 1;
        break;
      case 'baseline.completed':
        summary.baseline = {
          command: typeof p.command === 'string' ? p.command : null,
          exitCode: typeof p.exitCode === 'number' ? p.exitCode : null,
          ok: p.ok === true,
          durationMs: num(p.durationMs),
          testCounts: p.testCounts && typeof p.testCounts === 'object' ? p.testCounts : null,
        };
        break;
      case 'verify.completed':
        summary.verifyAttempts += 1;
        summary.verified = p.ok === true;
        break;
      case 'handoff':
        summary.handoffs += 1;
        break;
      case 'workspace.changed':
        summary.workspaceChanged = normalizeWorkspaceChanged(p);
        summary.filesChanged = summary.workspaceChanged.files;
        break;
      case 'workspace.outside_changed':
        summary.outsideChanges.push({
          seq: event.seq,
          paths: Array.isArray(p.outside) && p.outside.length > 0 ? p.outside.filter((x) => typeof x === 'string') : [],
          gitChanged: false,
          detail: typeof p.message === 'string' ? p.message : null,
          phase: typeof p.phase === 'string' ? p.phase : null,
        });
        break;
      case 'run.finished':
        summary.finalText = typeof p.finalText === 'string' ? p.finalText : null;
        summary.stopReason = 'final';
        break;
      case 'run.failed':
        summary.error = normalizeLegacyError(p.error);
        if (p?.error && typeof p.error.exitCode === 'number') summary.exitCode = p.error.exitCode;
        summary.stopReason = 'error';
        break;
      case 'run.cancelled':
        summary.cancelledReason = typeof p.reason === 'string' ? p.reason : null;
        summary.stopReason = 'cancelled';
        break;
      case 'budget.exceeded':
        summary.stopReason = typeof p.limit === 'string' ? p.limit : 'budget';
        break;
      default:
        break;
    }
    if (isTerminalState(state)) summary.endedAt = event.ts;
  }

  summary.unknownTypes = [...unknownTypes].sort();
  if (!isTerminalState(state)) summary.status = 'incomplete';
  summary.activityCount = summary.stepsCompleted;
  finalizeDuration(summary);
  return summary;
}

/**
 * @param {Array<{v?:number, seq:number, ts:string, runId:string, type:string, payload:object}>} inputEvents
 * @returns {object} run summary
 */
export function replayEvents(inputEvents) {
  const sorted = validateEvents(inputEvents);
  return isLegacyLog(sorted) ? replayLegacy(sorted) : replayV1(sorted);
}
