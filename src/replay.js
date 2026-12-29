/**
 * Replay a run's event log into a deterministic summary.
 *
 * The summary is a pure function of the events: the runner computes the live
 * result by replaying the written log, so live summary === replayed summary by
 * construction. No wall-clock or hidden state is read here; duration comes from
 * event timestamps.
 */

import { nextState, isTerminalState } from './run-state.js';

/**
 * @param {Array<{seq:number, ts:string, runId:string, type:string, payload:object}>} events
 * @returns {object} run summary
 */
export function replayEvents(events) {
  if (!Array.isArray(events) || events.length === 0) {
    throw new Error('cannot replay an empty event log');
  }

  let state = null;
  let runId = null;

  const summary = {
    runId: null,
    status: null,
    goal: null,
    inputs: [],
    context: {},
    budget: null,
    provider: null,
    stepsStarted: 0,
    stepsCompleted: 0,
    llmCalls: 0,
    toolCalls: 0,
    toolFailures: 0,
    tokensUsed: 0,
    finalText: null,
    error: null,
    stopReason: null,
    queuedAt: null,
    startedAt: null,
    endedAt: null,
    durationMs: null,
  };

  for (let i = 0; i < events.length; i += 1) {
    const event = events[i];
    if (!event || typeof event !== 'object' || Array.isArray(event)) {
      throw new Error(`invalid event at index ${i}: expected an object`);
    }
    if (event.seq !== i + 1) {
      throw new Error(`non-monotonic seq at index ${i}: expected ${i + 1}, got ${event.seq}`);
    }
    if (typeof event.ts !== 'string' || Number.isNaN(Date.parse(event.ts))) {
      throw new Error(`invalid ts at seq ${event.seq}`);
    }
    if (typeof event.runId !== 'string' || event.runId === '') {
      throw new Error(`invalid runId at seq ${event.seq}`);
    }
    if (typeof event.type !== 'string') {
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

    // Validates legality, including "no events after a terminal state".
    state = nextState(state, event.type);
    summary.status = state;

    const p = event.payload;
    switch (event.type) {
      case 'run.queued':
        summary.queuedAt = event.ts;
        summary.goal = p.task && typeof p.task.goal === 'string' ? p.task.goal : null;
        summary.inputs = p.task && Array.isArray(p.task.inputs) ? p.task.inputs : [];
        summary.context = p.task && p.task.context && typeof p.task.context === 'object' ? p.task.context : {};
        summary.budget = p.budget && typeof p.budget === 'object' ? p.budget : null;
        summary.provider = typeof p.provider === 'string' ? p.provider : null;
        break;
      case 'run.started':
        summary.startedAt = event.ts;
        break;
      case 'step.started':
        summary.stepsStarted += 1;
        break;
      case 'llm.responded': {
        summary.llmCalls += 1;
        const tokens = Number(p.usage && p.usage.totalTokens);
        if (Number.isFinite(tokens) && tokens > 0) summary.tokensUsed += tokens;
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
      case 'run.finished':
        summary.finalText = typeof p.finalText === 'string' ? p.finalText : null;
        summary.stopReason = 'final';
        break;
      case 'run.failed':
        summary.error = p.error && typeof p.error === 'object' ? p.error : { message: 'unknown error' };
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

  if (summary.startedAt && summary.endedAt) {
    summary.durationMs = Date.parse(summary.endedAt) - Date.parse(summary.startedAt);
  }

  return summary;
}
