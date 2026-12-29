/**
 * Single-agent step loop.
 *
 * One step = one LLM call + (optional) one tool call. The loop keeps no state
 * that is not reconstructible from the event log, and it always ends by
 * appending exactly one terminal event:
 *   run.finished | run.failed | run.cancelled | budget.exceeded
 *
 * Hard budgets (checked at every boundary, and interrupting in-flight LLM/tool
 * calls via AbortSignal):
 *   maxSteps  — max number of steps started; checked before starting a new step.
 *   maxMs     — wall-clock deadline from run.started; checked before/after every await.
 *   maxTokens — cumulative provider-reported (or estimated) tokens; checked after each llm.responded.
 *
 * Scenario-agnostic: this file never interprets task.inputs or tool results.
 */

import { createAbortError, estimateTokens } from './llm.js';

const DEFAULT_TOOL_TIMEOUT_MS = 30_000;
const MAX_TIMER_MS = 2_147_483_647;

function buildUserPrompt(task) {
  const lines = [`Goal: ${task.goal}`];
  if (task.inputs.length > 0) lines.push(`Inputs: ${task.inputs.join(', ')}`);
  if (task.context && Object.keys(task.context).length > 0) {
    lines.push(`Context: ${JSON.stringify(task.context)}`);
  }
  return lines.join('\n');
}

function serializeError(err) {
  if (err && typeof err === 'object') {
    const message = typeof err.message === 'string' && err.message ? err.message : String(err);
    const out = { message };
    if (typeof err.name === 'string' && err.name && err.name !== 'Error') out.name = err.name;
    if (typeof err.code === 'string' || typeof err.code === 'number') out.code = err.code;
    return out;
  }
  return { message: String(err) };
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

  const messages = [
    {
      role: 'system',
      content:
        'You are a single agent working on one task. Use the provided tools when needed to make progress toward the goal, then reply with a final text answer.',
    },
    { role: 'user', content: buildUserPrompt(task) },
  ];

  // First event of the running state. State machine guarantees this is legal.
  log.append('run.started', {});
  const startedAtMs = now();
  const maxMs = typeof budget.maxMs === 'number' && Number.isFinite(budget.maxMs) ? budget.maxMs : null;
  const deadline = maxMs === null ? Infinity : startedAtMs + maxMs;
  const maxSteps = budget.maxSteps;
  const maxTokens = budget.maxTokens ?? null;

  let step = 0;
  let stepsStarted = 0;
  let tokensUsed = 0;

  const emitCancelled = (stepNumber) => {
    log.append('run.cancelled', {
      reason: abortReason(signal),
      ...(stepNumber ? { step: stepNumber } : {}),
    });
  };

  const emitBudget = (stepNumber, limit, limitValue, observed) => {
    log.append('budget.exceeded', {
      step: stepNumber ?? null,
      limit,
      limitValue,
      observed,
    });
  };

  const emitFailed = (stepNumber, err) => {
    log.append('run.failed', {
      step: stepNumber ?? null,
      error: serializeError(err),
    });
  };

  while (true) {
    // ---- boundary checks between steps ----
    if (signal?.aborted) {
      emitCancelled(step || null);
      return;
    }
    if (maxMs !== null && now() >= deadline) {
      emitBudget(step || null, 'maxMs', maxMs, Math.max(0, now() - startedAtMs));
      return;
    }
    if (stepsStarted >= maxSteps) {
      emitBudget(step || null, 'maxSteps', maxSteps, stepsStarted);
      return;
    }

    step += 1;
    stepsStarted += 1;
    log.append('step.started', { step });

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
     * If cancellation or the time budget fired (or the deadline has passed),
     * emit the terminal event and return true. Otherwise return false.
     */
    const stopIfGuardTripped = (stepNumber) => {
      if (signal?.aborted || limitKind === 'cancelled') {
        clearGuards();
        emitCancelled(stepNumber);
        return true;
      }
      if (limitKind === 'maxMs' || (maxMs !== null && now() >= deadline)) {
        clearGuards();
        emitBudget(stepNumber, 'maxMs', maxMs, Math.max(0, now() - startedAtMs));
        return true;
      }
      return false;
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
      if (stopIfGuardTripped(step)) return;
      clearGuards();
      emitFailed(step, err);
      return;
    }
    if (stopIfGuardTripped(step)) return;

    const toolCall = normalizeToolCall(response.toolCall);
    const text = typeof response.text === 'string' ? response.text : null;
    const reported = Number(response.usage?.totalTokens);
    const stepTokens = Number.isFinite(reported)
      ? Math.max(0, Math.round(reported))
      : estimateTokens(text ?? JSON.stringify(toolCall?.arguments ?? ''));

    tokensUsed += stepTokens;
    log.append('llm.responded', {
      step,
      text,
      toolCall,
      usage: { totalTokens: stepTokens },
    });

    if (maxTokens !== null && tokensUsed > maxTokens) {
      clearGuards();
      emitBudget(step, 'maxTokens', maxTokens, tokensUsed);
      return;
    }

    // ---- tool call (optional) ----
    if (toolCall) {
      const callId = `call_${step}`;
      log.append('tool.called', {
        step,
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
            error: serializeError(err),
          };
        }
        result = normalizeToolResult(result);
      }

      log.append('tool.result', {
        step,
        callId,
        name: toolCall.name,
        ...result,
      });

      if (stopIfGuardTripped(step)) return;
      clearGuards();

      log.append('step.finished', { step, outcome: 'continue' });
      messages.push({
        role: 'assistant',
        content: text ?? '',
        toolCall,
        callId,
      });
      messages.push({
        role: 'tool',
        name: toolCall.name,
        callId,
        content: toolResultToContent(result),
      });
      continue;
    }

    // ---- final answer ----
    clearGuards();
    const finalText = text ?? '';
    log.append('step.finished', { step, outcome: 'final' });
    messages.push({ role: 'assistant', content: finalText });
    log.append('run.finished', { finalText });
    return;
  }
}
