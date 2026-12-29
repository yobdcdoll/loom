/**
 * Anthropic Messages API provider (POST {base}/v1/messages).
 *
 * Configuration (explicit options override environment):
 *   baseUrl    ANTHROPIC_BASE_URL                    (default https://api.anthropic.com)
 *   authToken  ANTHROPIC_AUTH_TOKEN  -> Authorization: Bearer <token>
 *   apiKey     ANTHROPIC_API_KEY     -> x-api-key: <key>   (used only when no authToken)
 *   model      ANTHROPIC_MODEL, else ANTHROPIC_DEFAULT_SONNET_MODEL
 *
 * Secrets and the model name are NEVER written into events, logs, or error
 * messages. Only the provider name ("anthropic") reaches the event log.
 *
 * Non-streaming: returns the full assistant message (text and/or first tool_use).
 * This spike's agent loop supports one tool call per step.
 */

import { createAbortError } from '../llm.js';

export const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_BASE_URL = 'https://api.anthropic.com';
const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_TOKENS = 4096;
const MAX_ERROR_BODY_CHARS = 1000;
const MAX_TIMER_MS = 2_147_483_647;

export class AnthropicProviderError extends Error {
  constructor(message, { code, status, cause } = {}) {
    super(message);
    this.name = 'AnthropicProviderError';
    if (code !== undefined) this.code = code;
    if (status !== undefined) this.status = status;
    if (cause !== undefined) this.cause = cause;
  }
}

function resolveConfig(options = {}) {
  const env = options.env ?? process.env;
  const pick = (...values) => {
    for (const v of values) {
      if (typeof v === 'string' && v.trim() !== '') return v.trim();
    }
    return '';
  };

  const baseUrlRaw = pick(options.baseUrl, env.ANTHROPIC_BASE_URL) || DEFAULT_BASE_URL;
  const baseUrl = baseUrlRaw.replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(baseUrl)) {
    throw new AnthropicProviderError('Anthropic provider requires an http(s) base URL', { code: 'CONFIG_ERROR' });
  }

  const authToken = pick(options.authToken, env.ANTHROPIC_AUTH_TOKEN);
  const apiKey = pick(options.apiKey, env.ANTHROPIC_API_KEY);
  if (!authToken && !apiKey) {
    throw new AnthropicProviderError(
      'Anthropic provider requires ANTHROPIC_AUTH_TOKEN or ANTHROPIC_API_KEY',
      { code: 'CONFIG_ERROR' },
    );
  }

  const model = pick(options.model, env.ANTHROPIC_MODEL, env.ANTHROPIC_DEFAULT_SONNET_MODEL);
  if (!model) {
    throw new AnthropicProviderError(
      'Anthropic provider requires ANTHROPIC_MODEL or ANTHROPIC_DEFAULT_SONNET_MODEL',
      { code: 'CONFIG_ERROR' },
    );
  }

  const maxTokens = options.maxTokens ?? DEFAULT_MAX_TOKENS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(maxTokens) || maxTokens <= 0) {
    throw new AnthropicProviderError('Anthropic provider maxTokens must be a positive integer', { code: 'CONFIG_ERROR' });
  }
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new AnthropicProviderError('Anthropic provider timeoutMs must be a positive number', { code: 'CONFIG_ERROR' });
  }

  const headers = {
    'content-type': 'application/json',
    accept: 'application/json',
    'anthropic-version': pick(options.anthropicVersion, env.ANTHROPIC_VERSION) || ANTHROPIC_VERSION,
  };
  if (authToken) headers.authorization = `Bearer ${authToken}`;
  else headers['x-api-key'] = apiKey;

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new AnthropicProviderError('Anthropic provider requires a fetch implementation', { code: 'CONFIG_ERROR' });
  }

  return {
    baseUrl,
    headers,
    model,
    maxTokens,
    timeoutMs,
    fetchImpl,
    // kept off public surfaces; never logged
    maxResponseBytes: options.maxResponseBytes ?? 10 * 1024 * 1024,
  };
}

function normalizeToolSpec(tool) {
  if (!tool || typeof tool.name !== 'string' || tool.name === '') {
    throw new AnthropicProviderError('tool spec requires a non-empty name', { code: 'INVALID_REQUEST' });
  }
  return {
    name: tool.name,
    description: typeof tool.description === 'string' ? tool.description : '',
    input_schema:
      tool.parameters && typeof tool.parameters === 'object' && !Array.isArray(tool.parameters)
        ? tool.parameters
        : { type: 'object', properties: {} },
  };
}

/**
 * Convert the kernel's ChatMessage[] into Anthropic { system, messages }.
 * Tool results are emitted as tool_result blocks inside user messages.
 */
export function convertMessages(messages) {
  const systemParts = [];
  const out = [];

  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || typeof m !== 'object') {
      throw new AnthropicProviderError('invalid message in conversation', { code: 'INVALID_REQUEST' });
    }

    if (m.role === 'system') {
      if (typeof m.content === 'string' && m.content) systemParts.push(m.content);
      continue;
    }

    if (m.role === 'user') {
      const content = typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '');
      const last = out[out.length - 1];
      if (last && last.role === 'user' && typeof last.content === 'string') {
        last.content = `${last.content}\n\n${content}`;
      } else {
        out.push({ role: 'user', content });
      }
      continue;
    }

    if (m.role === 'assistant') {
      const blocks = [];
      const text = typeof m.content === 'string' ? m.content : '';
      if (text) blocks.push({ type: 'text', text });
      if (m.toolCall && typeof m.toolCall === 'object') {
        const name = m.toolCall.name;
        if (typeof name !== 'string' || name === '') {
          throw new AnthropicProviderError('assistant toolCall is missing a name', { code: 'INVALID_REQUEST' });
        }
        const input =
          m.toolCall.arguments && typeof m.toolCall.arguments === 'object' && !Array.isArray(m.toolCall.arguments)
            ? m.toolCall.arguments
            : {};
        const id =
          (typeof m.callId === 'string' && m.callId) ||
          (typeof m.toolCall.id === 'string' && m.toolCall.id) ||
          `call_${out.length + 1}`;
        blocks.push({ type: 'tool_use', id, name, input });
      }
      if (blocks.length === 0) continue;
      out.push({ role: 'assistant', content: blocks });
      continue;
    }

    if (m.role === 'tool') {
      const toolUseId = m.callId ?? m.toolUseId ?? m.tool_call_id;
      if (typeof toolUseId !== 'string' || toolUseId === '') {
        throw new AnthropicProviderError('tool message is missing callId', { code: 'INVALID_REQUEST' });
      }
      const content = typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '');
      let isError = false;
      try {
        const parsed = JSON.parse(content);
        if (parsed && typeof parsed === 'object' && parsed.ok === false) isError = true;
      } catch {
        /* non-JSON tool content is still valid text */
      }
      const block = { type: 'tool_result', tool_use_id: toolUseId, content };
      if (isError) block.is_error = true;

      // Consecutive tool results must share one user message (role alternation).
      const last = out[out.length - 1];
      if (last && last.role === 'user' && Array.isArray(last.content) && last.__toolResults === true) {
        last.content.push(block);
      } else {
        const userMsg = { role: 'user', content: [block] };
        Object.defineProperty(userMsg, '__toolResults', { value: true, enumerable: false });
        out.push(userMsg);
      }
      continue;
    }

    throw new AnthropicProviderError(`unsupported message role "${m.role}"`, { code: 'INVALID_REQUEST' });
  }

  return { system: systemParts.join('\n\n'), messages: out };
}

function parseToolInput(input, toolName) {
  let value = input;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return {};
    try {
      value = JSON.parse(trimmed);
    } catch (err) {
      throw new AnthropicProviderError(
        `model returned invalid JSON for tool arguments of "${toolName}": ${err.message}`,
        { code: 'INVALID_TOOL_ARGUMENTS' },
      );
    }
  }
  if (value === null || value === undefined) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new AnthropicProviderError(`tool arguments for "${toolName}" must be a JSON object`, {
      code: 'INVALID_TOOL_ARGUMENTS',
    });
  }
  return value;
}

/**
 * Parse a Messages API response body into the kernel's LlmResponse shape.
 * Keeps the first tool_use block if a model returns several (single-tool spike).
 */
export function parseAnthropicResponse(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    throw new AnthropicProviderError('LLM returned an invalid response (expected an object)', {
      code: 'INVALID_RESPONSE',
    });
  }
  if (json.type === 'error' || (json.error && !Array.isArray(json.content))) {
    const detail =
      (json.error && typeof json.error.message === 'string' && json.error.message) || 'unknown API error';
    throw new AnthropicProviderError(`LLM returned an error response: ${detail}`, {
      code: typeof json.error?.type === 'string' ? json.error.type : 'API_ERROR',
    });
  }
  if (!Array.isArray(json.content)) {
    throw new AnthropicProviderError('LLM response has no content array', { code: 'INVALID_RESPONSE' });
  }

  const texts = [];
  let toolCall = null;
  for (const block of json.content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string') {
      texts.push(block.text);
    } else if (block.type === 'tool_use') {
      if (toolCall) continue; // single tool call per step in this spike; ignore extras
      if (typeof block.name !== 'string' || block.name === '') {
        throw new AnthropicProviderError('LLM returned a tool_use block without a name', {
          code: 'INVALID_RESPONSE',
        });
      }
      toolCall = { name: block.name, arguments: parseToolInput(block.input, block.name) };
    }
  }

  const text = texts.length > 0 ? texts.join('') : null;
  if (!toolCall && text === null) {
    throw new AnthropicProviderError('LLM response contained neither text nor a tool call', {
      code: 'INVALID_RESPONSE',
    });
  }

  const u = json.usage && typeof json.usage === 'object' ? json.usage : {};
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
  // Effective input tokens include cache creation/read tokens; frozen invariant:
  // totalTokens === inputTokens + outputTokens.
  const inputTokens = num(u.input_tokens) + num(u.cache_creation_input_tokens) + num(u.cache_read_input_tokens);
  const outputTokens = num(u.output_tokens);
  const usage = {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
  };

  return { text, toolCall, usage };
}

function describeHttpError(status, rawText) {
  let detail = '';
  const text = typeof rawText === 'string' ? rawText : '';
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object') {
      if (parsed.error && typeof parsed.error.message === 'string') detail = parsed.error.message;
      else if (typeof parsed.message === 'string') detail = parsed.message;
    }
  } catch {
    /* fall through to raw text */
  }
  if (!detail) detail = text;
  detail = detail.replace(/\s+/g, ' ').trim().slice(0, MAX_ERROR_BODY_CHARS);
  const suffix = detail ? `: ${detail}` : '';
  return new AnthropicProviderError(`LLM request failed (HTTP ${status})${suffix}`, {
    code: `HTTP_${status}`,
    status,
  });
}

function describeNetworkError(err) {
  if (!err) return 'unknown network error';
  const cause = err.cause;
  if (cause && typeof cause === 'object') {
    const code = typeof cause.code === 'string' ? cause.code : '';
    const message = typeof cause.message === 'string' ? cause.message : '';
    const combined = [code, message].filter(Boolean).join(' ');
    if (combined) return combined;
  }
  return typeof err.message === 'string' && err.message ? err.message : String(err);
}

export function createAnthropicProvider(options = {}) {
  const config = resolveConfig(options);

  return {
    name: 'anthropic',
    // Recorded in run.queued.provider{name,model} for the evidence pack; never
    // shown in the user-facing UI and never contains credentials.
    model: config.model,

    async complete({ messages = [], tools = [], signal } = {}) {
      if (signal?.aborted) throw createAbortError(signal.reason);

      const { system, messages: converted } = convertMessages(messages);
      if (converted.length === 0) {
        throw new AnthropicProviderError('conversation has no user/assistant messages', { code: 'INVALID_REQUEST' });
      }

      const body = {
        model: config.model,
        max_tokens: config.maxTokens,
        messages: converted,
      };
      if (system) body.system = system;
      if (Array.isArray(tools) && tools.length > 0) {
        body.tools = tools.map(normalizeToolSpec);
      }

      const controller = new AbortController();
      let timedOut = false;
      const onAbort = () => controller.abort(signal.reason);
      if (signal) {
        if (signal.aborted) {
          throw createAbortError(signal.reason);
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, Math.min(config.timeoutMs, MAX_TIMER_MS));
      timer.unref?.();

      let status = 0;
      let rawText = '';
      try {
        const res = await config.fetchImpl(`${config.baseUrl}/v1/messages`, {
          method: 'POST',
          headers: config.headers,
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        status = res.status;
        rawText = await res.text();
        if (!res.ok) {
          throw describeHttpError(status, rawText);
        }
      } catch (err) {
        if (err instanceof AnthropicProviderError) throw err;
        if (signal?.aborted) throw createAbortError(signal.reason);
        if (timedOut) {
          throw new AnthropicProviderError(`LLM request timed out after ${Math.round(config.timeoutMs)}ms`, {
            code: 'LLM_TIMEOUT',
          });
        }
        throw new AnthropicProviderError(`LLM request failed: ${describeNetworkError(err)}`, {
          code: 'NETWORK_ERROR',
        });
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      }

      if (rawText.length > config.maxResponseBytes) {
        throw new AnthropicProviderError('LLM response was too large', { code: 'INVALID_RESPONSE', status });
      }

      let json;
      try {
        json = JSON.parse(rawText);
      } catch {
        throw new AnthropicProviderError(`LLM returned non-JSON response (HTTP ${status})`, {
          code: 'INVALID_RESPONSE',
          status,
        });
      }

      return parseAnthropicResponse(json);
    },
  };
}
