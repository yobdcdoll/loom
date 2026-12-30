/**
 * Replay a run's event log into a deterministic summary (contract v0).
 *
 * The summary is a pure function of the events: the runner computes the live
 * result by replaying the written log, so live summary === replayed summary by
 * construction. No wall-clock or hidden state is read here.
 *
 * Contract v0 replay rules:
 *   - Events are ordered by `seq` (never by ts / file order); seq must be 1..N.
 *   - `v` missing is treated as 1 (pre-v0 logs); v !== 1 is rejected.
 *   - Unknown event types occurring while the run is `running` are ignored as
 *     passive and listed in `summary.unknownTypes`; unknown types outside
 *     `running` (or after a terminal event) are rejected.
 *   - A log without a terminal event yields `status: "incomplete"`.
 *   - Negative wall-clock durations are clamped to 0 and flagged with
 *     `clockAnomaly: true`.
 */

import { nextState, isTerminalState, EVENT_TYPES, StateTransitionError } from './run-state.js';
import { DEFAULT_ROLES, DEFAULT_MAX_VERIFY_RETRIES } from './task.js';

const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

function normalizeErrorPayload(err) {
  if (!err || typeof err !== 'object') return { message: String(err ?? 'unknown error'), name: 'Error', code: null, retryable: false };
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

function normalizeTestCounts(tc) {
  if (!tc || typeof tc !== 'object' || Array.isArray(tc)) return null;
  const out = {};
  for (const key of ['total', 'passed', 'failed', 'errors', 'skipped']) {
    const v = tc[key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return null;
    out[key] = Math.round(v);
  }
  return out;
}

function normalizeBaseline(p) {
  return {
    command: typeof p.command === 'string' ? p.command : null,
    exitCode: typeof p.exitCode === 'number' ? p.exitCode : null,
    ok: p.ok === true,
    durationMs: num(p.durationMs),
    timedOut: p.timedOut === true,
    aborted: p.aborted === true,
    testCounts: normalizeTestCounts(p.testCounts),
  };
}

/**
 * @param {Array<{v?:number, seq:number, ts:string, runId:string, type:string, payload:object}>} inputEvents
 * @returns {object} run summary
 */
export function replayEvents(inputEvents) {
  if (!Array.isArray(inputEvents) || inputEvents.length === 0) {
    throw new Error('cannot replay an empty event log');
  }

  // Consumers order by seq, never by file order or ts.
  const sorted = [...inputEvents].sort((a, b) => Number(a?.seq) - Number(b?.seq));

  let state = null;
  let runId = null;
  const unknownTypes = new Set();

  const summary = {
    runId: null,
    status: null,
    lastState: null,
    goal: null,
    inputs: [],
    context: {},
    budget: null,
    provider: null,
    verifyCommand: null,
    maxVerifyRetries: DEFAULT_MAX_VERIFY_RETRIES,
    roles: { ...DEFAULT_ROLES },
    handoffs: 0,
    parentRunId: null,
    origin: null,
    workspace: null,
    workspaceChanged: null,
    stepsStarted: 0,
    stepsCompleted: 0,
    llmCalls: 0,
    toolCalls: 0,
    toolFailures: 0,
    verifyAttempts: 0,
    verified: null,
    baseline: null,
    verifyTestCounts: null,
    volatilePaths: [],
    volatileSampleMs: null,
    outsideChanges: [],
    inputTokens: 0,
    outputTokens: 0,
    tokensUsed: 0,
    finalText: null,
    error: null,
    stopReason: null,
    queuedAt: null,
    startedAt: null,
    endedAt: null,
    durationMs: null,
    clockAnomaly: false,
    unknownTypes: [],
  };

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

    if (runId === null) {
      runId = event.runId;
      summary.runId = runId;
    } else if (event.runId !== runId) {
      throw new Error(`runId mismatch at seq ${event.seq}: expected ${runId}, got ${event.runId}`);
    }

    // Unknown event types are ignored as passive ONLY while running.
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

    // Validates legality, including "no events after a terminal state".
    state = nextState(state, event.type);
    summary.status = state;
    summary.lastState = state;

    const p = event.payload;
    switch (event.type) {
      case 'run.queued': {
        summary.queuedAt = event.ts;
        summary.goal = p.task && typeof p.task.goal === 'string' ? p.task.goal : null;
        summary.inputs = p.task && Array.isArray(p.task.inputs) ? p.task.inputs : [];
        summary.context = p.task && p.task.context && typeof p.task.context === 'object' ? p.task.context : {};
        summary.verifyCommand =
          p.task && p.task.verify && typeof p.task.verify.command === 'string' ? p.task.verify.command : null;
        if (p.task && p.task.roles && typeof p.task.roles === 'object') {
          summary.roles = {
            implementer:
              typeof p.task.roles.implementer === 'string' && p.task.roles.implementer
                ? p.task.roles.implementer
                : DEFAULT_ROLES.implementer,
            verifier:
              typeof p.task.roles.verifier === 'string' && p.task.roles.verifier
                ? p.task.roles.verifier
                : DEFAULT_ROLES.verifier,
          };
        }
        summary.maxVerifyRetries =
          Number.isInteger(p.maxVerifyRetries) && p.maxVerifyRetries >= 0
            ? p.maxVerifyRetries
            : DEFAULT_MAX_VERIFY_RETRIES;
        summary.budget = p.budget && typeof p.budget === 'object' ? p.budget : null;
        summary.provider = normalizeProvider(p.provider);
        summary.workspace = normalizeWorkspace(p.workspace);
        summary.parentRunId = typeof p.parentRunId === 'string' && p.parentRunId ? p.parentRunId : null;
        summary.origin = typeof p.origin === 'string' && p.origin ? p.origin : null;
        break;
      }
      case 'run.started':
        summary.startedAt = event.ts;
        break;
      case 'step.started':
        summary.stepsStarted += 1;
        break;
      case 'baseline.completed':
        summary.baseline = normalizeBaseline(p);
        break;
      case 'workspace.volatile':
        summary.volatilePaths = Array.isArray(p.paths) ? p.paths.filter((x) => typeof x === 'string') : [];
        summary.volatileSampleMs = typeof p.sampleMs === 'number' && Number.isFinite(p.sampleMs) ? p.sampleMs : null;
        break;
      case 'workspace.outside_changed':
        summary.outsideChanges.push({
          phase: typeof p.phase === 'string' ? p.phase : null,
          added: Array.isArray(p.added) ? p.added.filter((x) => typeof x === 'string') : [],
          modified: Array.isArray(p.modified) ? p.modified.filter((x) => typeof x === 'string') : [],
          deleted: Array.isArray(p.deleted) ? p.deleted.filter((x) => typeof x === 'string') : [],
          outside: Array.isArray(p.outside) ? p.outside.filter((x) => typeof x === 'string') : [],
          message: typeof p.message === 'string' ? p.message : null,
        });
        break;
      case 'llm.responded': {
        summary.llmCalls += 1;
        const u = p.usage && typeof p.usage === 'object' ? p.usage : {};
        let inputTokens;
        let outputTokens;
        if (typeof u.inputTokens === 'number' || typeof u.outputTokens === 'number') {
          inputTokens = num(u.inputTokens);
          outputTokens = num(u.outputTokens);
        } else {
          // Legacy D1-D3 event shape: only totalTokens was recorded.
          outputTokens = num(u.totalTokens);
          inputTokens = 0;
        }
        summary.inputTokens += inputTokens;
        summary.outputTokens += outputTokens;
        summary.tokensUsed += inputTokens + outputTokens;
        break;
      }
      case 'tool.called':
        summary.toolCalls += 1;
        break;
      case 'tool.result':
        if (p.ok !== true) summary.toolFailures += 1;
        break;
      case 'step.finished':
        summary.stepsCompleted += 1;
        break;
      case 'verify.completed':
        summary.verifyAttempts += 1;
        summary.verified = p.ok === true;
        summary.verifyTestCounts = normalizeTestCounts(p.testCounts);
        break;
      case 'handoff':
        summary.handoffs += 1;
        break;
      case 'workspace.changed':
        summary.workspaceChanged = normalizeWorkspaceChanged(p);
        break;
      case 'run.finished':
        summary.finalText = typeof p.finalText === 'string' ? p.finalText : null;
        summary.stopReason = 'final';
        break;
      case 'run.failed':
        summary.error = normalizeErrorPayload(p.error);
        summary.stopReason = 'error';
        break;
      case 'run.cancelled':
        summary.stopReason = 'cancelled';
        break;
      case 'budget.exceeded':
        summary.stopReason = typeof p.limit === 'string' ? p.limit : 'budget';
        break;
      default:
        break;
    }

    if (isTerminalState(state)) {
      summary.endedAt = event.ts;
    }
  }

  summary.unknownTypes = [...unknownTypes].sort();

  // Non-terminal logs (in progress or crashed) are marked incomplete.
  if (!isTerminalState(state)) {
    summary.status = 'incomplete';
  }

  if (summary.startedAt && summary.endedAt) {
    const raw = Date.parse(summary.endedAt) - Date.parse(summary.startedAt);
    if (raw < 0) {
      summary.clockAnomaly = true;
      summary.durationMs = 0;
    } else {
      summary.durationMs = raw;
    }
  }

  return summary;
}
