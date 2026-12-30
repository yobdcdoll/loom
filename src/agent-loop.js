/**
 * Single-agent two-role step loop (contract v0 + D7-D9 role model).
 *
 * Roles (names configurable via task.roles, defaults "implementer"/"verifier"):
 *   - implementer: LLM step (one provider.complete call + optional one tool
 *     call). Step-level events carry `actor: <implementer>`.
 *   - verifier: deterministic verifier strategy (default: run
 *     task.verify.command via the confined command executor; no extra LLM
 *     call; replaceable via runTask({ verifier })). It gets its own step and
 *     emits `verify.completed` with `actor: <verifier>`.
 *
 * Explicit handoffs (`handoff { from, to, reason, attempt }`):
 *   - implementer -> verifier: reason "verify" (after the implementer replies
 *     without a tool call)
 *   - verifier -> implementer: reason "verification_failed" (failed attempt
 *     with retries remaining, before the next implementer step)
 *
 * Terminal semantics (unchanged): succeeded only after the last verifier step
 * passes (`verify.completed{ok:true}` -> step.finished{outcome:"final"});
 * exhausted retries -> run.failed{code:"VERIFICATION_FAILED"}; missing verify
 * -> run.failed{code:"VERIFICATION_REQUIRED"} (handled by runner from queued).
 *
 * Hard budgets (checked before/after every await; verifier steps and retries
 * count against maxSteps/maxMs/maxTokens). Every budget.exceeded carries
 * `limit`, `limitValue`, `observed`, `step` and `attempt` (current/blocked
 * verification round; 0 while only implementer work has happened).
 *
 * This loop only appends passive events; the runner owns run.queued /
 * run.started / workspace.changed / the single terminal event.
 */

import { createAbortError, estimateTokens } from './llm.js';
import { DEFAULT_MAX_VERIFY_RETRIES, DEFAULT_ROLES } from './task.js';
import { createCommandVerifier } from './verifier.js';
import { parseTestCounts } from './test-counts.js';
import { checkWorkspaceGuard } from './workspace.js';
import { shellPromptNote } from './tools/run-command.js';

const DEFAULT_TOOL_TIMEOUT_MS = 30_000;
const MAX_TIMER_MS = 2_147_483_647;
const MAX_FEEDBACK_CHARS = 8000;

/** Guard violations are fatal: the run must end in run.failed{code} (never succeeded). */
const FATAL_TOOL_ERROR_CODES = new Set(['WORKSPACE_ESCAPE', 'GIT_MUTATION_DETECTED']);

function fatalOutcomeFromResult(result, step) {
  const code = result && result.error && typeof result.error.code === 'string' ? result.error.code : null;
  if (!code || !FATAL_TOOL_ERROR_CODES.has(code)) return null;
  const message = result.error && typeof result.error.message === 'string' ? result.error.message : code;
  return {
    status: 'failed',
    step,
    error: {
      message: String(message),
      name: code === 'WORKSPACE_ESCAPE' ? 'WorkspaceEscapeError' : 'GitMutationError',
      code,
      retryable: false,
    },
  };
}

const RETRYABLE_CODES = new Set([
  'LLM_TIMEOUT',
  'NETWORK_ERROR',
  'RATE_LIMIT',
  'OVERLOADED',
  'HTTP_408',
  'HTTP_409',
  'HTTP_425',
  'HTTP_429',
]);

function buildUserPrompt(task) {
  const lines = [`Goal: ${task.goal}`];
  if (task.inputs.length > 0) lines.push(`Inputs: ${task.inputs.join(', ')}`);
  if (task.context && Object.keys(task.context).length > 0) {
    lines.push(`Context: ${JSON.stringify(task.context)}`);
  }
  return lines.join('\n');
}

function makeError(message, { name = 'Error', code = null, retryable = false } = {}) {
  return { message: String(message), name, code: code === null || code === undefined ? null : String(code), retryable: retryable === true };
}

function isRetryableCode(code) {
  if (!code) return false;
  const c = String(code);
  return RETRYABLE_CODES.has(c) || /^HTTP_5\d\d$/.test(c);
}

function normalizeError(err, overrides = {}) {
  if (err && typeof err === 'object') {
    const message = typeof err.message === 'string' && err.message ? err.message : String(err);
    const name = typeof err.name === 'string' && err.name ? err.name : 'Error';
    const code = err.code === undefined || err.code === null ? null : String(err.code);
    const retryable = typeof err.retryable === 'boolean' ? err.retryable : isRetryableCode(code);
    return makeError(message, {
      name: overrides.name ?? name,
      code: overrides.code ?? code,
      retryable: overrides.retryable ?? retryable,
    });
  }
  return makeError(String(err), overrides);
}

function abortReason(signal) {
  const reason = signal?.reason;
  if (typeof reason === 'string' && reason) return reason;
  if (reason && typeof reason.message === 'string' && reason.message) return reason.message;
  return 'aborted';
}

function raceAbort(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(createAbortError(signal.reason));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(createAbortError(signal.reason));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

function validateResponse(response) {
  if (!response || typeof response !== 'object' || Array.isArray(response)) {
    throw new Error('provider returned an invalid response (expected an object)');
  }
  const hasText = response.text === undefined || response.text === null || typeof response.text === 'string';
  if (!hasText) throw new Error('provider response "text" must be a string or null');
  const toolCall = response.toolCall;
  if (toolCall !== undefined && toolCall !== null) {
    if (typeof toolCall !== 'object' || Array.isArray(toolCall)) {
      throw new Error('provider response "toolCall" must be an object or null');
    }
    if (typeof toolCall.name !== 'string' || toolCall.name === '') {
      throw new Error('provider response toolCall requires a non-empty "name"');
    }
    if (toolCall.arguments === null || typeof toolCall.arguments !== 'object' || Array.isArray(toolCall.arguments)) {
      throw new Error('provider response toolCall "arguments" must be an object');
    }
  }
  if (!toolCall && typeof response.text !== 'string') {
    throw new Error('provider response must include either "text" or a "toolCall"');
  }
}

function normalizeToolCall(toolCall) {
  if (!toolCall) return null;
  return { name: toolCall.name, arguments: toolCall.arguments ?? {} };
}

/**
 * Frozen usage shape: { inputTokens, outputTokens, totalTokens } with
 * totalTokens === inputTokens + outputTokens.
 */
function normalizeUsage(rawUsage, fallbackValue) {
  const r = rawUsage && typeof rawUsage === 'object' ? rawUsage : {};
  const toNonNegInt = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
  const hasSplit = typeof r.inputTokens === 'number' || typeof r.outputTokens === 'number';
  let inputTokens = 0;
  let outputTokens = 0;
  if (hasSplit) {
    inputTokens = toNonNegInt(r.inputTokens);
    outputTokens = toNonNegInt(r.outputTokens);
  } else if (typeof r.totalTokens === 'number' && Number.isFinite(r.totalTokens)) {
    inputTokens = 0;
    outputTokens = toNonNegInt(r.totalTokens);
  } else {
    inputTokens = 0;
    outputTokens = estimateTokens(fallbackValue);
  }
  return { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens };
}

function normalizeToolResult(result) {
  const base = {
    ok: false,
    exitCode: null,
    stdout: '',
    stderr: '',
    truncated: { stdout: false, stderr: false },
    timedOut: false,
    aborted: false,
    durationMs: 0,
  };
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return { ...base, error: { message: 'tool returned an invalid result' } };
  }
  const out = { ...base, ...result };
  out.ok = out.ok === true;
  out.exitCode = typeof out.exitCode === 'number' ? out.exitCode : null;
  out.stdout = typeof out.stdout === 'string' ? out.stdout : String(out.stdout ?? '');
  out.stderr = typeof out.stderr === 'string' ? out.stderr : String(out.stderr ?? '');
  out.timedOut = out.timedOut === true;
  out.aborted = out.aborted === true;
  out.durationMs = typeof out.durationMs === 'number' ? out.durationMs : 0;
  out.truncated =
    out.truncated && typeof out.truncated === 'object'
      ? { stdout: out.truncated.stdout === true, stderr: out.truncated.stderr === true }
      : { stdout: false, stderr: false };
  return out;
}

function normalizeVerifyResult(raw, fallbackCommand) {
  const normalized = normalizeToolResult(raw);
  const command = raw && typeof raw.command === 'string' && raw.command ? raw.command : fallbackCommand;
  return { ...normalized, command };
}

function toolResultToContent(result) {
  return JSON.stringify(result);
}

function toolSpecsFor(tools) {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description ?? '',
    parameters: tool.parameters ?? { type: 'object', properties: {} },
  }));
}

export async function runAgent({
  log,
  task,
  budget,
  provider,
  tools = [],
  toolContext = {},
  signal,
  toolTimeoutMs = DEFAULT_TOOL_TIMEOUT_MS,
  maxVerifyRetries = DEFAULT_MAX_VERIFY_RETRIES,
  verifier = null,
  now = () => Date.now(),
}) {
  const toolMap = new Map();
  for (const tool of tools) {
    if (!tool || typeof tool.name !== 'string' || typeof tool.execute !== 'function') {
      throw new TypeError('every tool must have a string name and an execute() function');
    }
    toolMap.set(tool.name, tool);
  }
  const toolSpecs = toolSpecsFor(tools);

  const roles = task.roles ?? DEFAULT_ROLES;
  const implementerRole = roles.implementer;
  const verifierRole = roles.verifier;

  const verify = task.verify;
  if (!verify || typeof verify.command !== 'string' || verify.command.trim() === '') {
    return {
      status: 'failed',
      step: null,
      error: makeError('task.verify.command is required (verification must be configured)', {
        name: 'VerificationRequiredError',
        code: 'VERIFICATION_REQUIRED',
        retryable: false,
      }),
    };
  }
  if (verifier !== null && verifier !== undefined && (typeof verifier !== 'object' || typeof verifier.execute !== 'function')) {
    throw new TypeError('verifier must be an object with execute(ctx)');
  }
  const verifierStrategy = verifier ?? createCommandVerifier();

  const maxRetries =
    Number.isInteger(maxVerifyRetries) && maxVerifyRetries >= 0 ? maxVerifyRetries : DEFAULT_MAX_VERIFY_RETRIES;

  const workspace = toolContext?.workspace ?? null;

  /**
   * Parent-tree audit outside any command execution window (between steps,
   * after the LLM response, before a verifier step). Non-volatile changes are
   * recorded as `workspace.outside_changed` warnings and the parent baseline is
   * refreshed; only git mutations remain fatal here. Inside a command window
   * (run_command / verifier post-check) changes stay fatal WORKSPACE_ESCAPE.
   */
  const auditOutside = (phase, stepNumber) => {
    if (!workspace) return null;
    let audit;
    try {
      audit = checkWorkspaceGuard(workspace, { mode: 'outside' });
    } catch (err) {
      audit = {
        ok: false,
        code: 'WORKSPACE_ESCAPE',
        error: `workspace guard failed: ${err?.message ?? String(err)}`,
      };
    }
    if (audit && audit.ok === false) {
      const code = audit.code === 'GIT_MUTATION_DETECTED' ? 'GIT_MUTATION_DETECTED' : 'WORKSPACE_ESCAPE';
      return {
        status: 'failed',
        step: stepNumber ?? null,
        error: makeError(audit.error ?? code, {
          name: code === 'WORKSPACE_ESCAPE' ? 'WorkspaceEscapeError' : 'GitMutationError',
          code,
          retryable: false,
        }),
      };
    }
    for (const warning of audit?.warnings ?? []) {
      const v = warning.violations ?? {};
      log.append('workspace.outside_changed', {
        phase,
        added: Array.isArray(v.added) ? v.added : [],
        modified: Array.isArray(v.modified) ? v.modified : [],
        deleted: Array.isArray(v.deleted) ? v.deleted : [],
        outside: Array.isArray(v.outside) ? v.outside : [],
        message: typeof warning.message === 'string' ? warning.message : 'files outside the task directory changed',
      });
    }
    return null;
  };

  const messages = [
    {
      role: 'system',
      content:
        'You are the implementer working on one task inside a task directory. Use the provided tools when needed to make progress toward the goal, then reply with a final text answer. An automated verifier will run a verification command after your final answer; if it fails you will receive the command, exit code, and output, and may fix the problem and try again.' +
        shellPromptNote(),
    },
    { role: 'user', content: buildUserPrompt(task) },
  ];

  const startedAtMs = now();
  const maxMs = typeof budget.maxMs === 'number' && Number.isFinite(budget.maxMs) ? budget.maxMs : null;
  const deadline = maxMs === null ? Infinity : startedAtMs + maxMs;
  const maxSteps = budget.maxSteps;
  const maxTokens = budget.maxTokens ?? null;

  let step = 0;
  let stepsStarted = 0;
  let tokensUsed = 0;
  let verifyAttempts = 0;

  const cancelledOutcome = (stepNumber) => ({
    status: 'cancelled',
    reason: abortReason(signal),
    step: stepNumber ?? null,
  });

  const budgetOutcome = (stepNumber, limit, limitValue, observed, attempt) => ({
    status: 'budget_exceeded',
    step: stepNumber ?? null,
    limit,
    limitValue,
    observed,
    attempt,
  });

  /**
   * Boundary check used before starting a step (and before a handoff).
   * `attempt` = the verification round this stop relates to.
   */
  const checkBoundaries = (stepNumber, attempt) => {
    if (signal?.aborted) return cancelledOutcome(stepNumber);
    if (maxMs !== null && now() >= deadline) {
      return budgetOutcome(stepNumber, 'maxMs', maxMs, Math.max(0, now() - startedAtMs), attempt);
    }
    if (stepsStarted >= maxSteps) {
      return budgetOutcome(stepNumber, 'maxSteps', maxSteps, stepsStarted, attempt);
    }
    return null;
  };

  /**
   * Abort/timer guards active during one step (LLM + tool, or verifier).
   */
  const beginGuards = () => {
    const controller = new AbortController();
    let limitKind = null; // 'cancelled' | 'maxMs' | null
    const onExternalAbort = () => {
      if (limitKind === null) {
        limitKind = 'cancelled';
        controller.abort(signal.reason);
      }
    };
    if (signal?.aborted) {
      limitKind = 'cancelled';
      controller.abort(signal.reason);
    } else {
      signal?.addEventListener('abort', onExternalAbort, { once: true });
    }
    let timer = null;
    if (maxMs !== null) {
      const remaining = deadline - now();
      if (remaining > 0) {
        timer = setTimeout(() => {
          if (limitKind === null) {
            limitKind = 'maxMs';
            controller.abort();
          }
        }, Math.min(remaining, MAX_TIMER_MS));
        timer.unref?.();
      }
    }
    const clear = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      signal?.removeEventListener('abort', onExternalAbort);
    };
    const stop = (stepNumber, attempt) => {
      if (signal?.aborted || limitKind === 'cancelled') {
        clear();
        return cancelledOutcome(stepNumber);
      }
      if (limitKind === 'maxMs' || (maxMs !== null && now() >= deadline)) {
        clear();
        return budgetOutcome(stepNumber, 'maxMs', maxMs, Math.max(0, now() - startedAtMs), attempt);
      }
      return null;
    };
    return { controller, clear, stop };
  };

  const emitHandoff = (from, to, reason, attempt) => {
    log.append('handoff', { from, to, reason, attempt });
  };

  while (true) {
    // ---- boundary before an implementer step (attempt = rounds already run) ----
    const boundary = checkBoundaries(step || null, verifyAttempts);
    if (boundary) return boundary;

    const outsideBeforeStep = auditOutside('before-step', step || null);
    if (outsideBeforeStep) return outsideBeforeStep;

    step += 1;
    stepsStarted += 1;
    log.append('step.started', { step, actor: implementerRole });
    const guards = beginGuards();

    // ---- implementer LLM call ----
    let response;
    try {
      const invocation = Promise.resolve().then(() =>
        provider.complete({
          messages: messages.map((m) => ({ ...m })),
          tools: toolSpecs,
          signal: guards.controller.signal,
        }),
      );
      response = await raceAbort(invocation, guards.controller.signal);
      validateResponse(response);
    } catch (err) {
      const stop = guards.stop(step, verifyAttempts);
      if (stop) return stop;
      guards.clear();
      return { status: 'failed', step, error: normalizeError(err) };
    }
    const stoppedAfterLlm = guards.stop(step, verifyAttempts);
    if (stoppedAfterLlm) return stoppedAfterLlm;

    const toolCall = normalizeToolCall(response.toolCall);
    const text = typeof response.text === 'string' ? response.text : null;
    const usage = normalizeUsage(response.usage, text ?? JSON.stringify(toolCall?.arguments ?? ''));

    tokensUsed += usage.totalTokens;
    log.append('llm.responded', {
      step,
      actor: implementerRole,
      text,
      toolCall,
      usage,
    });

    if (maxTokens !== null && tokensUsed > maxTokens) {
      guards.clear();
      return budgetOutcome(step, 'maxTokens', maxTokens, tokensUsed, verifyAttempts);
    }

    const outsideAfterLlm = auditOutside('after-llm', step);
    if (outsideAfterLlm) {
      guards.clear();
      return outsideAfterLlm;
    }

    // ---- implementer tool call ----
    if (toolCall) {
      const callId = `call_${step}`;
      log.append('tool.called', {
        step,
        actor: implementerRole,
        callId,
        name: toolCall.name,
        arguments: toolCall.arguments,
      });

      const tool = toolMap.get(toolCall.name);
      let result;
      if (!tool) {
        result = normalizeToolResult({
          ok: false,
          error: { message: `unknown tool "${toolCall.name}"` },
          aborted: guards.controller.signal.aborted,
        });
      } else {
        let remaining = Infinity;
        if (maxMs !== null) remaining = deadline - now();
        const effectiveTimeout =
          remaining === Infinity ? toolTimeoutMs : Math.min(toolTimeoutMs, remaining > 0 ? remaining : 1);
        try {
          result = await tool.execute(toolCall.arguments, {
            ...toolContext,
            signal: guards.controller.signal,
            timeoutMs: effectiveTimeout,
            task,
            step,
          });
        } catch (err) {
          result = {
            ok: false,
            aborted: guards.controller.signal.aborted,
            error: normalizeError(err),
          };
        }
        result = normalizeToolResult(result);
      }

      log.append('tool.result', {
        step,
        actor: implementerRole,
        callId,
        name: toolCall.name,
        ...result,
      });

      const stopAfterTool = guards.stop(step, verifyAttempts);
      if (stopAfterTool) return stopAfterTool;
      guards.clear();

      const fatalTool = fatalOutcomeFromResult(result, step);
      if (fatalTool) return fatalTool;

      log.append('step.finished', { step, actor: implementerRole, outcome: 'continue' });
      messages.push({ role: 'assistant', content: text ?? '', toolCall, callId });
      messages.push({ role: 'tool', name: toolCall.name, callId, content: toolResultToContent(result) });
      continue;
    }

    // ---- implementer gave a final candidate: hand off to the verifier ----
    guards.clear();
    log.append('step.finished', { step, actor: implementerRole, outcome: 'continue' });
    messages.push({ role: 'assistant', content: text ?? '' });
    const candidateText = text ?? '';

    const nextAttempt = verifyAttempts + 1;
    const beforeVerify = checkBoundaries(step || null, nextAttempt);
    if (beforeVerify) return beforeVerify;

    const outsideBeforeVerify = auditOutside('before-verify', step || null);
    if (outsideBeforeVerify) return outsideBeforeVerify;

    emitHandoff(implementerRole, verifierRole, 'verify', nextAttempt);

    // ---- verifier step (deterministic strategy; no LLM call) ----
    step += 1;
    stepsStarted += 1;
    log.append('step.started', { step, actor: verifierRole });
    const vGuards = beginGuards();
    verifyAttempts += 1;
    const attempt = verifyAttempts;

    try {
      let remaining = Infinity;
      if (maxMs !== null) remaining = deadline - now();
      const effectiveTimeout =
        remaining === Infinity ? toolTimeoutMs : Math.min(toolTimeoutMs, remaining > 0 ? remaining : 1);

      const rawResult = await verifierStrategy.execute({
        command: verify.command,
        task,
        toolContext: { ...toolContext },
        signal: vGuards.controller.signal,
        timeoutMs: effectiveTimeout,
        step,
        attempt,
      });
      const verifyResult = normalizeVerifyResult(rawResult, verify.command);
      const vOk = verifyResult.ok === true && verifyResult.exitCode === 0;

      log.append('verify.completed', {
        step,
        actor: verifierRole,
        attempt,
        ok: vOk,
        exitCode: verifyResult.exitCode,
        command: verifyResult.command,
        stdout: verifyResult.stdout,
        stderr: verifyResult.stderr,
        truncated: verifyResult.truncated,
        timedOut: verifyResult.timedOut,
        aborted: verifyResult.aborted,
        durationMs: verifyResult.durationMs,
        testCounts: parseTestCounts(`${verifyResult.stdout ?? ''}\n${verifyResult.stderr ?? ''}`),
      });

      const stopAfterVerify = vGuards.stop(step, attempt);
      if (stopAfterVerify) return stopAfterVerify;
      vGuards.clear();

      const fatalVerify = fatalOutcomeFromResult(verifyResult, step);
      if (fatalVerify) return fatalVerify;

      if (vOk) {
        log.append('step.finished', { step, actor: verifierRole, outcome: 'final' });
        return { status: 'succeeded', finalText: candidateText };
      }

      log.append('step.finished', { step, actor: verifierRole, outcome: 'continue' });

      // attempt 1..maxRetries may retry; attempt maxRetries+1 is the last one.
      if (attempt > maxRetries) {
        const exitDesc = verifyResult.exitCode === null ? 'no exit code' : `exit code ${verifyResult.exitCode}`;
        return {
          status: 'failed',
          step,
          error: makeError(
            `verification failed after ${attempt} attempt(s): "${verify.command}" (${exitDesc}${verifyResult.timedOut ? ', timed out' : ''})`,
            { name: 'VerificationFailedError', code: 'VERIFICATION_FAILED', retryable: false },
          ),
        };
      }

      // Before handing back to the implementer, make sure a next step is allowed.
      const beforeRetry = checkBoundaries(step || null, attempt);
      if (beforeRetry) return beforeRetry;

      emitHandoff(verifierRole, implementerRole, 'verification_failed', attempt);

      // Bounded feedback: verification command, exit code, output excerpt.
      const output = [verifyResult.stdout, verifyResult.stderr].filter((s) => s && s.trim() !== '').join('\n').trim();
      const clipped = output.length > MAX_FEEDBACK_CHARS ? `${output.slice(0, MAX_FEEDBACK_CHARS)}\n...[truncated]` : output;
      messages.push({
        role: 'user',
        content: [
          `Verification failed (attempt ${attempt} of ${maxRetries + 1}; command: ${verify.command}; exit code: ${verifyResult.exitCode}${verifyResult.timedOut ? '; timed out' : ''}).`,
          '--- verification output ---',
          clipped || '(no output)',
          '--- end output ---',
          'Fix the problem in the task directory and reply again with your final answer.',
        ].join('\n'),
      });
      continue;
    } catch (err) {
      const stopAfterVerifyError = vGuards.stop(step, attempt);
      if (stopAfterVerifyError) return stopAfterVerifyError;
      vGuards.clear();
      return { status: 'failed', step, error: normalizeError(err) };
    }
  }
}
