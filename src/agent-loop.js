/**
 * Single-agent step loop (contract v0).
 *
 * One step = one LLM call + (optional) one tool call. When the LLM replies
 * without a tool call, the ORCHESTRATOR (this loop, not the LLM's own claim)
 * runs `task.verify.command` in the task directory:
 *   - pass  -> step.finished{outcome:"final"} and return { status:"succeeded" }
 *   - fail  -> verification output is fed back to the LLM for up to
 *              `maxVerifyRetries` retries (default 2: 1 initial + <=2 retries,
 *              at most 3 verify attempts). Exhausted -> { status:"failed",
 *              error.code:"VERIFICATION_FAILED" }.
 *
 * This loop only appends passive events (step.*, llm.*, tool.*,
 * verify.completed). The runner owns run.queued / run.started /
 * workspace.changed / the single terminal event, based on the returned outcome:
 *   { status: "succeeded", finalText }
 *   { status: "failed", step, error:{message,name,code,retryable} }
 *   { status: "cancelled", reason, step? }
 *   { status: "budget_exceeded", step, limit, limitValue, observed }
 *
 * Hard budgets (checked at every boundary, interrupting in-flight LLM/tool/
 * verify calls via AbortSignal):
 *   maxSteps  — max number of steps started; checked before starting a new step.
 *   maxMs     — wall-clock deadline from run start; checked before/after every await.
 *   maxTokens — cumulative tokens; checked right after llm.responded.
 *
 * Scenario-agnostic: this file never interprets task.inputs or tool results.
 */

import { createAbortError, estimateTokens } from './llm.js';
import { DEFAULT_MAX_VERIFY_RETRIES } from './task.js';
import { createRunCommandTool } from './tools/run-command.js';

const DEFAULT_TOOL_TIMEOUT_MS = 30_000;
const MAX_TIMER_MS = 2_147_483_647;
const ACTOR = 'main';
const MAX_FEEDBACK_CHARS = 8000;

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
    // Legacy/simple shape: count as output tokens.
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
  const maxRetries =
    Number.isInteger(maxVerifyRetries) && maxVerifyRetries >= 0 ? maxVerifyRetries : DEFAULT_MAX_VERIFY_RETRIES;
  const verifyTool = createRunCommandTool();

  const messages = [
    {
      role: 'system',
      content:
        'You are a single agent working on one task inside a task directory. Use the provided tools when needed to make progress toward the goal, then reply with a final text answer. An automated verification command will run after your final answer; if it fails you will receive the output and may fix the problem and try again.',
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

  while (true) {
    // ---- boundary checks between steps ----
    if (signal?.aborted) {
      return { status: 'cancelled', reason: abortReason(signal), step: step || null };
    }
    if (maxMs !== null && now() >= deadline) {
      return {
        status: 'budget_exceeded',
        step: step || null,
        limit: 'maxMs',
        limitValue: maxMs,
        observed: Math.max(0, now() - startedAtMs),
      };
    }
    if (stepsStarted >= maxSteps) {
      return {
        status: 'budget_exceeded',
        step: step || null,
        limit: 'maxSteps',
        limitValue: maxSteps,
        observed: stepsStarted,
      };
    }

    step += 1;
    stepsStarted += 1;
    log.append('step.started', { step, actor: ACTOR });

    // ---- guards active for the duration of this step ----
    const callController = new AbortController();
    let limitKind = null; // 'cancelled' | 'maxMs' | null
    const onExternalAbort = () => {
      if (limitKind === null) {
        limitKind = 'cancelled';
        callController.abort(signal.reason);
      }
    };
    if (signal?.aborted) {
      limitKind = 'cancelled';
      callController.abort(signal.reason);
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
            callController.abort();
          }
        }, Math.min(remaining, MAX_TIMER_MS));
        timer.unref?.();
      }
    }

    const clearGuards = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      signal?.removeEventListener('abort', onExternalAbort);
    };

    /**
     * If cancellation or the time budget tripped (or the deadline passed),
     * return a terminal outcome descriptor. Otherwise return null.
     */
    const guardStop = (stepNumber) => {
      if (signal?.aborted || limitKind === 'cancelled') {
        clearGuards();
        return { status: 'cancelled', reason: abortReason(signal), step: stepNumber };
      }
      if (limitKind === 'maxMs' || (maxMs !== null && now() >= deadline)) {
        clearGuards();
        return {
          status: 'budget_exceeded',
          step: stepNumber,
          limit: 'maxMs',
          limitValue: maxMs,
          observed: Math.max(0, now() - startedAtMs),
        };
      }
      return null;
    };

    // ---- LLM call ----
    let response;
    try {
      const invocation = Promise.resolve().then(() =>
        provider.complete({
          messages: messages.map((m) => ({ ...m })),
          tools: toolSpecs,
          signal: callController.signal,
        }),
      );
      response = await raceAbort(invocation, callController.signal);
      validateResponse(response);
    } catch (err) {
      const stop = guardStop(step);
      if (stop) return stop;
      clearGuards();
      return { status: 'failed', step, error: normalizeError(err) };
    }
    const stoppedAfterLlm = guardStop(step);
    if (stoppedAfterLlm) return stoppedAfterLlm;

    const toolCall = normalizeToolCall(response.toolCall);
    const text = typeof response.text === 'string' ? response.text : null;
    const usage = normalizeUsage(
      response.usage,
      text ?? JSON.stringify(toolCall?.arguments ?? ''),
    );

    tokensUsed += usage.totalTokens;
    log.append('llm.responded', {
      step,
      actor: ACTOR,
      text,
      toolCall,
      usage,
    });

    if (maxTokens !== null && tokensUsed > maxTokens) {
      clearGuards();
      return {
        status: 'budget_exceeded',
        step,
        limit: 'maxTokens',
        limitValue: maxTokens,
        observed: tokensUsed,
      };
    }

    // ---- tool call ----
    if (toolCall) {
      const callId = `call_${step}`;
      log.append('tool.called', {
        step,
        actor: ACTOR,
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
          aborted: callController.signal.aborted,
        });
      } else {
        let remaining = Infinity;
        if (maxMs !== null) remaining = deadline - now();
        const effectiveTimeout =
          remaining === Infinity ? toolTimeoutMs : Math.min(toolTimeoutMs, remaining > 0 ? remaining : 1);
        try {
          result = await tool.execute(toolCall.arguments, {
            ...toolContext,
            signal: callController.signal,
            timeoutMs: effectiveTimeout,
            task,
            step,
          });
        } catch (err) {
          result = {
            ok: false,
            aborted: callController.signal.aborted,
            error: normalizeError(err),
          };
        }
        result = normalizeToolResult(result);
      }

      log.append('tool.result', {
        step,
        actor: ACTOR,
        callId,
        name: toolCall.name,
        ...result,
      });

      const stopAfterTool = guardStop(step);
      if (stopAfterTool) return stopAfterTool;
      clearGuards();

      log.append('step.finished', { step, actor: ACTOR, outcome: 'continue' });
      messages.push({ role: 'assistant', content: text ?? '', toolCall, callId });
      messages.push({ role: 'tool', name: toolCall.name, callId, content: toolResultToContent(result) });
      continue;
    }

    // ---- LLM finished: orchestrator runs verification ----
    const candidateText = text ?? '';

    let verifyResult;
    try {
      verifyAttempts += 1;
      const attempt = verifyAttempts;
      let remaining = Infinity;
      if (maxMs !== null) remaining = deadline - now();
      const effectiveTimeout =
        remaining === Infinity ? toolTimeoutMs : Math.min(toolTimeoutMs, remaining > 0 ? remaining : 1);

      verifyResult = normalizeToolResult(
        await verifyTool.execute(
          { command: verify.command },
          {
            ...toolContext,
            signal: callController.signal,
            timeoutMs: effectiveTimeout,
            task,
            step,
          },
        ),
      );

      const vOk = verifyResult.ok === true && verifyResult.exitCode === 0;
      log.append('verify.completed', {
        step,
        actor: ACTOR,
        attempt,
        ok: vOk,
        exitCode: verifyResult.exitCode,
        command: verify.command,
        stdout: verifyResult.stdout,
        stderr: verifyResult.stderr,
        truncated: verifyResult.truncated,
        timedOut: verifyResult.timedOut,
        aborted: verifyResult.aborted,
        durationMs: verifyResult.durationMs,
      });

      const stopAfterVerify = guardStop(step);
      if (stopAfterVerify) return stopAfterVerify;
      clearGuards();

      if (vOk) {
        log.append('step.finished', { step, actor: ACTOR, outcome: 'final' });
        messages.push({ role: 'assistant', content: candidateText });
        return { status: 'succeeded', finalText: candidateText };
      }

      log.append('step.finished', { step, actor: ACTOR, outcome: 'continue' });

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

      // Feed verification output back to the implementation loop.
      messages.push({ role: 'assistant', content: candidateText });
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
      const stopAfterVerifyError = guardStop(step);
      if (stopAfterVerifyError) return stopAfterVerifyError;
      clearGuards();
      return { status: 'failed', step, error: normalizeError(err) };
    }
  }
}
