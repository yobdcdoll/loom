/**
 * Run orchestration entry point (contract v0).
 *
 * Lifecycle owned here (not by the LLM, not by the agent loop):
 *   1. exclusive creation of the run directory (single-writer lock)
 *   2. workspace baseline snapshot -> run.queued { task, budget, provider, workspace, parentRunId, origin }
 *   3. run.started (verification missing -> run.failed{code:"VERIFICATION_REQUIRED"} from queued)
 *   4. agent loop (passive events only) -> outcome descriptor
 *   5. workspace.changed (files diff + patchSha256; patch saved to <runDir>/workspace.patch)
 *   6. exactly one terminal event: run.finished / run.failed / run.cancelled / budget.exceeded
 *   7. summary = replayEvents(readEvents(events.jsonl))  (live summary === replay summary)
 *
 * Local-process + embeddable by design: no network/browser assumptions; events
 * are exposed through a replaceable transport (see src/transport.js).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { EventLog, readEvents } from './events.js';
import { replayEvents } from './replay.js';
import { createTask, normalizeBudget, DEFAULT_MAX_VERIFY_RETRIES } from './task.js';
import { runAgent } from './agent-loop.js';
import { createDefaultTools } from './tools/index.js';
import { initWorkspace, computeWorkspaceChanges, checkWorkspaceGuard, sha256Text } from './workspace.js';

export const DEFAULT_DATA_DIR = '.baton';

export function newRunId(now = () => Date.now()) {
  const stamp = new Date(now()).toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  return `run_${stamp}_${crypto.randomBytes(4).toString('hex')}`;
}

export function runLogPath({ dataDir = DEFAULT_DATA_DIR, runId }) {
  return path.resolve(dataDir, 'runs', runId, 'events.jsonl');
}

function frozenError(error, fallbackMessage = 'unknown error') {
  if (error && typeof error === 'object') {
    return {
      message: typeof error.message === 'string' && error.message ? error.message : fallbackMessage,
      name: typeof error.name === 'string' && error.name ? error.name : 'Error',
      code: error.code === undefined || error.code === null ? null : String(error.code),
      retryable: error.retryable === true,
    };
  }
  return { message: String(error ?? fallbackMessage), name: 'Error', code: null, retryable: false };
}

function appendTerminal(log, outcome) {
  if (!outcome || typeof outcome !== 'object') {
    log.append('run.failed', {
      step: null,
      error: { message: 'agent loop returned no outcome', name: 'InternalError', code: 'INTERNAL_ERROR', retryable: false },
    });
    return;
  }
  switch (outcome.status) {
    case 'succeeded':
      log.append('run.finished', { finalText: typeof outcome.finalText === 'string' ? outcome.finalText : '' });
      return;
    case 'failed':
      log.append('run.failed', { step: outcome.step ?? null, error: frozenError(outcome.error) });
      return;
    case 'cancelled':
      log.append('run.cancelled', {
        reason: typeof outcome.reason === 'string' && outcome.reason ? outcome.reason : 'aborted',
        ...(outcome.step ? { step: outcome.step } : {}),
      });
      return;
    case 'budget_exceeded':
      log.append('budget.exceeded', {
        step: outcome.step ?? null,
        limit: outcome.limit,
        limitValue: outcome.limitValue,
        observed: outcome.observed,
        attempt: Number.isInteger(outcome.attempt) && outcome.attempt >= 0 ? outcome.attempt : 0,
      });
      return;
    default:
      log.append('run.failed', {
        step: null,
        error: {
          message: `unknown agent outcome status: ${String(outcome.status)}`,
          name: 'InternalError',
          code: 'INTERNAL_ERROR',
          retryable: false,
        },
      });
  }
}

/**
 * @param {object} options
 * @param {string} [options.goal]
 * @param {object} [options.task]        explicit { goal, inputs, context, verify }; overrides goal/inputs/context/verify
 * @param {object} [options.verify]      { command } — required for C1 runs (missing -> run.failed VERIFICATION_REQUIRED)
 * @param {object} options.budget        { maxSteps?, maxMs?, maxTokens? }
 * @param {import('./llm.js').LlmProvider} options.provider
 * @param {object} options.toolContext   must include { dir } (task workspace directory)
 * @param {string} [options.dataDir]     default '.baton' (resolved against cwd)
 * @param {string} [options.runId]
 * @param {Array}  [options.tools]       default [run_command, read_file, write_file, list_files]
 * @param {number} [options.toolTimeoutMs]
 * @param {number} [options.maxVerifyRetries] default 2 (1 initial verify + <=2 retries)
 * @param {object} [options.roles]       { implementer, verifier } role names (default implementer/verifier)
 * @param {{execute: Function}} [options.verifier] replaceable verifier strategy (default: command verifier)
 * @param {string|null} [options.parentRunId]
 * @param {string} [options.origin]      e.g. 'cli' | 'web' | 'run' | 'rerun'
 * @param {AbortSignal} [options.signal]
 * @param {() => number} [options.now]
 * @param {{publish: (event: object) => void, close?: () => void, finish?: (summary: object) => void}} [options.transport]
 * @param {(event: object) => void} [options.onEvent]  convenience callback (ignored if transport given)
 */
export async function runTask({
  goal,
  task: taskInput,
  inputs,
  context,
  verify,
  budget: budgetInput,
  provider,
  dataDir = DEFAULT_DATA_DIR,
  runId = newRunId(),
  tools,
  toolContext = {},
  toolTimeoutMs,
  maxVerifyRetries,
  roles,
  verifier = null,
  signal,
  now = () => Date.now(),
  transport = null,
  onEvent = null,
  parentRunId = null,
  origin = 'run',
} = {}) {
  if (!provider || typeof provider.complete !== 'function') {
    throw new TypeError('runTask requires an LlmProvider (an object with complete())');
  }
  if (transport !== null && (typeof transport !== 'object' || typeof transport.publish !== 'function')) {
    throw new TypeError('transport must be an object with publish(event)');
  }
  if (typeof toolContext?.dir !== 'string' || toolContext.dir === '') {
    throw new TypeError('runTask requires toolContext.dir (the task workspace directory)');
  }
  if (verifier !== null && verifier !== undefined && (typeof verifier !== 'object' || typeof verifier.execute !== 'function')) {
    throw new TypeError('verifier must be an object with execute(ctx)');
  }

  const task = createTask(taskInput ?? { goal, inputs, context, verify, roles });
  const budget = normalizeBudget(budgetInput ?? {});
  const effectiveMaxVerifyRetries =
    Number.isInteger(maxVerifyRetries) && maxVerifyRetries >= 0 ? maxVerifyRetries : DEFAULT_MAX_VERIFY_RETRIES;
  const resolvedDataDir = path.resolve(dataDir);

  // ---- single-writer lock: exclusive run directory creation ----
  const runsDir = path.join(resolvedDataDir, 'runs');
  fs.mkdirSync(runsDir, { recursive: true });
  const runDir = path.join(runsDir, runId);
  try {
    fs.mkdirSync(runDir);
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      const conflict = new Error(
        `run directory already exists (single writer only; refusing runId "${runId}"): ${runDir}`,
      );
      conflict.code = 'RUN_ID_CONFLICT';
      throw conflict;
    }
    throw err;
  }
  const logPath = path.join(runDir, 'events.jsonl');
  fs.writeFileSync(logPath, '', { flag: 'wx' });

  // ---- workspace baseline before the run is queued ----
  const workspace = initWorkspace(toolContext.dir, { dataDir: resolvedDataDir });
  const providerMeta = {
    name: typeof provider.name === 'string' && provider.name ? provider.name : 'unknown',
    model: typeof provider.model === 'string' && provider.model ? provider.model : 'unknown',
  };

  const publish = transport
    ? (event) => transport.publish(event)
    : typeof onEvent === 'function'
      ? onEvent
      : null;

  const log = new EventLog({ runId, filePath: logPath, clock: now, onEvent: publish });
  log.append('run.queued', {
    task,
    budget,
    provider: providerMeta,
    workspace: { dir: workspace.dir, baselineHead: workspace.baselineHead },
    parentRunId: typeof parentRunId === 'string' && parentRunId ? parentRunId : null,
    origin: typeof origin === 'string' && origin ? origin : 'run',
    maxVerifyRetries: effectiveMaxVerifyRetries,
  });

  if (!task.verify) {
    // No silent success: C1 runs require a verification command.
    log.append('run.failed', {
      step: null,
      error: {
        message: 'task.verify.command is required (verification must be configured; pass --verify-cmd)',
        name: 'VerificationRequiredError',
        code: 'VERIFICATION_REQUIRED',
        retryable: false,
      },
    });
  } else {
    log.append('run.started', {});

    let outcome;
    try {
      outcome = await runAgent({
        log,
        task,
        budget,
        provider,
        tools: tools ?? createDefaultTools(),
        toolContext: { ...toolContext, dir: workspace.dir, workspace },
        signal,
        toolTimeoutMs,
        maxVerifyRetries: effectiveMaxVerifyRetries,
        verifier,
        now,
      });
    } catch (err) {
      outcome = {
        status: 'failed',
        step: null,
        error: {
          message: `internal error: ${err?.message ?? String(err)}`,
          name: err?.name && err.name !== 'Error' ? String(err.name) : 'InternalError',
          code: 'INTERNAL_ERROR',
          retryable: false,
        },
      };
    }

    if (log.state === 'running') {
      // Pre-terminal audit (A4/A5): git fingerprint + nested git status + parent-tree snapshot.
      // Any violation overrides the outcome so the run can never finish as succeeded.
      let audit = null;
      try {
        audit = checkWorkspaceGuard(workspace);
      } catch (err) {
        audit = { ok: false, code: 'WORKSPACE_ESCAPE', error: `workspace guard failed: ${err?.message ?? String(err)}` };
      }
      if (audit && audit.ok === false) {
        const code = audit.code === 'GIT_MUTATION_DETECTED' ? 'GIT_MUTATION_DETECTED' : 'WORKSPACE_ESCAPE';
        outcome = {
          status: 'failed',
          step: outcome?.step ?? null,
          error: {
            message: String(audit.error ?? 'workspace guard violation'),
            name: code === 'WORKSPACE_ESCAPE' ? 'WorkspaceEscapeError' : 'GitMutationError',
            code,
            retryable: false,
          },
        };
      }

      let changed;
      try {
        changed = computeWorkspaceChanges(workspace, { runDir });
      } catch (err) {
        outcome = {
          status: 'failed',
          step: outcome?.step ?? null,
          error: {
            message: `workspace snapshot failed: ${err?.message ?? String(err)}`,
            name: 'WorkspaceSnapshotError',
            code: 'WORKSPACE_SNAPSHOT_FAILED',
            retryable: false,
          },
        };
        changed = {
          files: [],
          patchSha256: sha256Text(''),
          headBefore: workspace.baselineHead,
          headAfter: null,
        };
      }
      log.append('workspace.changed', changed);
      appendTerminal(log, outcome);
    }
  }

  const events = readEvents(logPath);
  const summary = replayEvents(events);
  try {
    transport?.finish?.(summary);
  } catch {
    /* transport errors never fail the run */
  }
  return { runId, logPath, runDir, events, summary };
}
