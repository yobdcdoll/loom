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
import { createRunCommandTool } from './tools/run-command.js';
import { initWorkspace, computeWorkspaceChanges, checkWorkspaceGuard, sha256Text, detectVolatileParentFiles } from './workspace.js';
import { parseTestCounts } from './test-counts.js';
import { estimateCost } from './pricing.js';
import { buildRunMeta, collectEnvironment, writeRunMeta } from './run-meta.js';

export const DEFAULT_DATA_DIR = '.baton';

/** Guard violations are fatal: the run must end in run.failed{code} (never succeeded). */
const FATAL_ERROR_CODES = new Set(['WORKSPACE_ESCAPE', 'GIT_MUTATION_DETECTED']);

function abortReason(signal) {
  const reason = signal?.reason;
  if (typeof reason === 'string' && reason) return reason;
  if (reason && typeof reason.message === 'string' && reason.message) return reason.message;
  return 'aborted';
}

function normalizeBaselineResult(raw, command) {
  const stdout = typeof raw?.stdout === 'string' ? raw.stdout : '';
  const stderr = typeof raw?.stderr === 'string' ? raw.stderr : '';
  const exitCode = typeof raw?.exitCode === 'number' ? raw.exitCode : null;
  const timedOut = raw?.timedOut === true;
  const aborted = raw?.aborted === true;
  const ok = raw?.ok === true && exitCode === 0 && !timedOut && !aborted;
  const payload = {
    command,
    exitCode,
    ok,
    durationMs: typeof raw?.durationMs === 'number' ? raw.durationMs : 0,
    stdout,
    stderr,
    truncated:
      raw?.truncated && typeof raw.truncated === 'object'
        ? { stdout: raw.truncated.stdout === true, stderr: raw.truncated.stderr === true }
        : { stdout: false, stderr: false },
    timedOut,
    aborted,
    testCounts: parseTestCounts(`${stdout}\n${stderr}`),
  };
  if (raw?.error && typeof raw.error === 'object') {
    payload.error = {
      message: typeof raw.error.message === 'string' ? raw.error.message : String(raw.error.message ?? 'baseline failed'),
      ...(typeof raw.error.code === 'string' ? { code: raw.error.code } : {}),
    };
  }
  return payload;
}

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
  priceTable = undefined,
  parentVolatileSampleMs = 300,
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
  // Two-sample volatile detection on the parent tree (skipped when empty).
  let volatility = { sampleMs: 0, paths: [], skipped: true };
  try {
    volatility = await detectVolatileParentFiles(workspace, { sampleMs: parentVolatileSampleMs });
  } catch {
    volatility = { sampleMs: 0, paths: [], skipped: true };
  }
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

    if (volatility.paths.length > 0) {
      log.append('workspace.volatile', { sampleMs: volatility.sampleMs, paths: volatility.paths });
    }

    let outcome;
    try {
      // Absorb parent-tree changes that happened before any command window
      // (e.g. another process writing between sampling and baseline start).
      const preAudit = checkWorkspaceGuard(workspace, { mode: 'outside' });
      if (preAudit && preAudit.ok === false) {
        const code = preAudit.code === 'GIT_MUTATION_DETECTED' ? 'GIT_MUTATION_DETECTED' : 'WORKSPACE_ESCAPE';
        outcome = {
          status: 'failed',
          step: null,
          error: {
            message: String(preAudit.error ?? code),
            name: code === 'WORKSPACE_ESCAPE' ? 'WorkspaceEscapeError' : 'GitMutationError',
            code,
            retryable: false,
          },
        };
      }
      for (const warning of preAudit?.warnings ?? []) {
        const v = warning.violations ?? {};
        log.append('workspace.outside_changed', {
          phase: 'before-baseline',
          added: Array.isArray(v.added) ? v.added : [],
          modified: Array.isArray(v.modified) ? v.modified : [],
          deleted: Array.isArray(v.deleted) ? v.deleted : [],
          outside: Array.isArray(v.outside) ? v.outside : [],
          message: typeof warning.message === 'string' ? warning.message : 'files outside the task directory changed',
        });
      }
      // ---- baseline verification: before the implementer starts, run the same
      // verify command once and record it structurally (baseline.completed +
      // baseline.json). Skipped when a custom verifier strategy is supplied,
      // because that strategy owns verification semantics.
      if (!outcome && (verifier === null || verifier === undefined)) {
        const baselineTool = createRunCommandTool();
        let rawBaseline;
        try {
          rawBaseline = await baselineTool.execute(
            { command: task.verify.command },
            { dir: workspace.dir, signal, timeoutMs: toolTimeoutMs, workspace },
          );
        } catch (err) {
          rawBaseline = {
            ok: false,
            exitCode: null,
            stdout: '',
            stderr: '',
            timedOut: false,
            aborted: signal?.aborted === true,
            durationMs: 0,
            error: { message: `baseline verification failed to run: ${err?.message ?? String(err)}` },
          };
        }
        const baselinePayload = normalizeBaselineResult(rawBaseline, task.verify.command);
        log.append('baseline.completed', baselinePayload);
        try {
          fs.writeFileSync(
            path.join(runDir, 'baseline.json'),
            `${JSON.stringify({ schema: 1, capturedAt: new Date().toISOString(), ...baselinePayload }, null, 2)}\n`,
            'utf8',
          );
        } catch {
          /* baseline attachment is best effort; the event is the fact source */
        }
        const fatalBaselineCode =
          rawBaseline?.error && typeof rawBaseline.error.code === 'string' ? rawBaseline.error.code : null;
        if (signal?.aborted || baselinePayload.aborted) {
          outcome = { status: 'cancelled', reason: abortReason(signal), step: null };
        } else if (fatalBaselineCode && FATAL_ERROR_CODES.has(fatalBaselineCode)) {
          outcome = {
            status: 'failed',
            step: null,
            error: {
              message: String(rawBaseline.error.message ?? fatalBaselineCode),
              name: fatalBaselineCode === 'WORKSPACE_ESCAPE' ? 'WorkspaceEscapeError' : 'GitMutationError',
              code: fatalBaselineCode,
              retryable: false,
            },
          };
        }
      }

      if (!outcome) {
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
      }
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
      // Parent-tree changes seen here are outside any command window -> warnings only
      // (workspace.outside_changed); git mutations remain fatal. If a tool already
      // produced a fatal outcome, keep that outcome as-is.
      const alreadyFatal =
        outcome?.status === 'failed' &&
        outcome?.error &&
        (outcome.error.code === 'WORKSPACE_ESCAPE' || outcome.error.code === 'GIT_MUTATION_DETECTED');
      if (alreadyFatal) {
        // Keep the fatal tool outcome; no second audit needed.
      } else {
        let audit = null;
        try {
          audit = checkWorkspaceGuard(workspace, { mode: 'outside' });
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
        for (const warning of audit?.warnings ?? []) {
          const v = warning.violations ?? {};
          log.append('workspace.outside_changed', {
            phase: 'pre-terminal',
            added: Array.isArray(v.added) ? v.added : [],
            modified: Array.isArray(v.modified) ? v.modified : [],
            deleted: Array.isArray(v.deleted) ? v.deleted : [],
            outside: Array.isArray(v.outside) ? v.outside : [],
            message: typeof warning.message === 'string' ? warning.message : 'files outside the task directory changed',
          });
        }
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

  // ---- per-run meta.json (provider / environment / budget / tokens / steps /
  // verify counts / cost estimate). Never contains credentials.
  let metaPath = null;
  try {
    const estimatedCost = estimateCost({
      provider: providerMeta.name,
      model: providerMeta.model,
      inputTokens: summary.inputTokens,
      outputTokens: summary.outputTokens,
      priceTable,
    });
    const meta = buildRunMeta({
      summary,
      provider: providerMeta,
      task,
      budget,
      environment: collectEnvironment(),
      estimatedCost,
      artifacts: {
        events: 'events.jsonl',
        baseline: fs.existsSync(path.join(runDir, 'baseline.json')) ? 'baseline.json' : null,
        patch: fs.existsSync(path.join(runDir, 'workspace.patch')) ? 'workspace.patch' : null,
        actions: 'actions.jsonl',
        meta: 'meta.json',
      },
    });
    metaPath = writeRunMeta({ runDir, meta });
  } catch {
    /* meta is best-effort evidence; never fail the run because of it */
  }
  return { runId, logPath, runDir, metaPath, events, summary };
}
