/**
 * Scenario-agnostic task and budget models.
 * Core fields only: goal, inputs (opaque string hints such as paths), budget,
 * context (free-form JSON). No code-specific fields belong here.
 */

export const DEFAULT_BUDGET = Object.freeze({
  maxSteps: 20,
  maxMs: 10 * 60 * 1000,
  maxTokens: null, // reserved; checked against provider-reported or estimated tokens
});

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

export function createTask({ goal, inputs = [], context = {} } = {}) {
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
  return { goal, inputs: [...inputs], context };
}
