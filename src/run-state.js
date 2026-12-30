/**
 * Run state machine.
 *
 * States:
 *   queued ──► running ──► succeeded | failed | cancelled | budget_exceeded
 *     │           │
 *     └───────────┴──────► failed | cancelled
 *
 * Terminal states (succeeded / failed / cancelled / budget_exceeded) are unique
 * and irreversible: once a run enters one, no further state-changing or passive
 * event is accepted.
 */

export const RUN_STATES = Object.freeze([
  'queued',
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'budget_exceeded',
]);

export const TERMINAL_STATES = Object.freeze(
  new Set(['succeeded', 'failed', 'cancelled', 'budget_exceeded']),
);

export function isTerminalState(state) {
  return TERMINAL_STATES.has(state);
}

/**
 * State-changing events: event type -> { from: allowed current states, to: next state }.
 * `null` means "no state yet" (the first event of a log).
 */
const STATE_CHANGING = {
  'run.queued': { from: [null], to: 'queued' },
  'run.started': { from: ['queued'], to: 'running' },
  'run.finished': { from: ['running'], to: 'succeeded' },
  'run.failed': { from: ['queued', 'running'], to: 'failed' },
  'run.cancelled': { from: ['queued', 'running'], to: 'cancelled' },
  'budget.exceeded': { from: ['running'], to: 'budget_exceeded' },
};

/** Events that may only occur while the run is `running`; they do not change state. */
export const PASSIVE_EVENT_TYPES = Object.freeze([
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

export const EVENT_TYPES = Object.freeze([
  ...Object.keys(STATE_CHANGING),
  ...PASSIVE_EVENT_TYPES,
]);

export class StateTransitionError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'StateTransitionError';
    Object.assign(this, details);
  }
}

/**
 * Compute the next state for a given event type.
 * Throws StateTransitionError on unknown events, illegal transitions, and
 * any event written after a terminal state.
 */
export function nextState(currentState, type) {
  if (!EVENT_TYPES.includes(type)) {
    throw new StateTransitionError(`unknown event type: ${type}`, { currentState, type });
  }
  if (PASSIVE_EVENT_TYPES.includes(type)) {
    if (currentState !== 'running') {
      throw new StateTransitionError(
        `event "${type}" is only allowed while running (current state: ${currentState})`,
        { currentState, type },
      );
    }
    return currentState;
  }
  const rule = STATE_CHANGING[type];
  if (!rule.from.includes(currentState)) {
    if (isTerminalState(currentState)) {
      throw new StateTransitionError(
        `run is already terminal (${currentState}); event "${type}" is not allowed`,
        { currentState, type },
      );
    }
    throw new StateTransitionError(
      `illegal transition: "${type}" is not allowed from state ${currentState}`,
      { currentState, type },
    );
  }
  return rule.to;
}

/**
 * Static transition table for docs/tests: state -> list of states reachable via events.
 */
export function describeTransitions() {
  const map = {};
  for (const state of RUN_STATES) {
    map[state] = [];
  }
  map[null] = [];
  for (const [type, rule] of Object.entries(STATE_CHANGING)) {
    for (const from of rule.from) {
      map[from].push({ event: type, to: rule.to });
    }
  }
  return map;
}
