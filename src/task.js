/**
 * Scenario-agnostic task and budget models (contract v0).
 * Core fields only: goal, inputs (opaque string hints such as paths), budget,
 * context (free-form JSON), and the optional verifier configuration
 * `verify: { command }`. No code-specific result fields belong here.
 */

export const DEFAULT_BUDGET = Object.freeze({
  maxSteps: 20,
  maxMs: 10 * 60 * 1000,
  maxTokens: null, // reserved; checked against provider-reported or estimated tokens
});

export const DEFAULT_MAX_VERIFY_RETRIES = 2;

/** Default role names for the two-phase implement -> verify collaboration. */
export const DEFAULT_ROLES = Object.freeze({
  implementer: 'implementer',
  verifier: 'verifier',
});

export function normalizeRoles(roles) {
  if (roles === undefined || roles === null) return { ...DEFAULT_ROLES };
  if (typeof roles !== 'object' || Array.isArray(roles)) {
    throw new TypeError('task.roles must be an object like { implementer: "implementer", verifier: "verifier" }');
  }
  const out = { ...DEFAULT_ROLES };
  for (const key of ['implementer', 'verifier']) {
    if (roles[key] !== undefined) {
      if (typeof roles[key] !== 'string' || roles[key].trim() === '') {
        throw new TypeError(`task.roles.${key} must be a non-empty string`);
      }
      out[key] = roles[key].trim();
    }
  }
  if (out.implementer === out.verifier) {
    throw new TypeError('task.roles.implementer and task.roles.verifier must be different names');
  }
  return out;
}

export function normalizeBudget(input = {}) {
  const budget = { ...DEFAULT_BUDGET, ...(input ?? {}) };

  if (!Number.isInteger(budget.maxSteps) || budget.maxSteps < 0) {
    throw new TypeError(`budget.maxSteps must be a non-negative integer (got ${budget.maxSteps})`);
  }
  if (typeof budget.maxMs !== 'number' || !Number.isFinite(budget.maxMs) || budget.maxMs <= 0) {
    throw new TypeError(`budget.maxMs must be a positive finite number (got ${budget.maxMs})`);
  }
  if (budget.maxTokens === undefined || budget.maxTokens === null) {
    budget.maxTokens = null;
  } else if (typeof budget.maxTokens !== 'number' || !Number.isFinite(budget.maxTokens) || budget.maxTokens < 0) {
    throw new TypeError(`budget.maxTokens must be null or a non-negative finite number (got ${budget.maxTokens})`);
  }

  return {
    maxSteps: budget.maxSteps,
    maxMs: budget.maxMs,
    maxTokens: budget.maxTokens,
  };
}

export function normalizeVerify(verify) {
  if (verify === undefined || verify === null) return undefined;
  if (typeof verify !== 'object' || Array.isArray(verify)) {
    throw new TypeError('task.verify must be an object like { command: "..." }');
  }
  if (typeof verify.command !== 'string' || verify.command.trim() === '') {
    throw new TypeError('task.verify.command must be a non-empty string');
  }
  return { command: verify.command };
}

export function createTask({ goal, inputs = [], context = {}, verify, roles } = {}) {
  if (typeof goal !== 'string' || goal.trim() === '') {
    throw new TypeError('task.goal must be a non-empty string');
  }
  if (!Array.isArray(inputs) || inputs.some((item) => typeof item !== 'string')) {
    throw new TypeError('task.inputs must be an array of strings');
  }
  if (context === null || typeof context !== 'object' || Array.isArray(context)) {
    throw new TypeError('task.context must be a JSON object');
  }
  // Ensure the context is JSON-serializable up front (throws on circular / BigInt).
  JSON.stringify(context);
  const task = { goal, inputs: [...inputs], context, roles: normalizeRoles(roles) };
  const normalizedVerify = normalizeVerify(verify);
  if (normalizedVerify) task.verify = normalizedVerify;
  return task;
}
