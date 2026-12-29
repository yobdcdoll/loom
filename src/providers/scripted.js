/**
 * Deterministic scripted LLM provider for the spike / tests.
 *
 * Script entries (executed in order, one per complete() call):
 *   { type: 'tool_call', name: string, arguments: object, [delayMs], [text], [usage] }
 *   { type: 'text', text: string, [delayMs], [usage] }
 *
 * Shorthand is accepted too: `{ toolCall: { name, arguments } }` or `{ text }`.
 * When the script runs out, complete() throws — the run ends in `failed`.
 */

import { estimateTokens, createAbortError } from '../llm.js';

export const DEFAULT_SCRIPT = Object.freeze([
  { type: 'tool_call', name: 'run_command', arguments: { command: 'echo baton-ok' } },
  { type: 'text', text: 'Done. Command output was captured from the task directory.' },
]);

function normalizeEntry(entry, index) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new TypeError(`script[${index}] must be an object`);
  }

  let kind;
  let name;
  let args;
  let text = null;

  const type = entry.type ?? (entry.toolCall ? 'tool_call' : 'text');

  if (type === 'tool_call') {
    kind = 'tool_call';
    const call = entry.toolCall ?? entry;
    name = call.name;
    args = call.arguments ?? {};
    if (typeof name !== 'string' || name === '') {
      throw new TypeError(`script[${index}]: tool_call requires a non-empty "name"`);
    }
    if (args === null || typeof args !== 'object' || Array.isArray(args)) {
      throw new TypeError(`script[${index}]: tool_call "arguments" must be an object`);
    }
    if (entry.text !== undefined && entry.text !== null) {
      if (typeof entry.text !== 'string') throw new TypeError(`script[${index}]: "text" must be a string`);
      text = entry.text;
    }
  } else if (type === 'text') {
    kind = 'text';
    if (typeof entry.text !== 'string') {
      throw new TypeError(`script[${index}]: text entry requires a string "text"`);
    }
    text = entry.text;
  } else {
    throw new TypeError(`script[${index}]: unknown entry type "${type}"`);
  }

  const delayMs = entry.delayMs ?? 0;
  if (typeof delayMs !== 'number' || !Number.isFinite(delayMs) || delayMs < 0) {
    throw new TypeError(`script[${index}]: delayMs must be a non-negative number`);
  }

  let usage = null;
  if (entry.usage !== undefined && entry.usage !== null) {
    if (typeof entry.usage !== 'object' || typeof entry.usage.totalTokens !== 'number') {
      throw new TypeError(`script[${index}]: usage must be an object with numeric totalTokens`);
    }
    usage = { totalTokens: entry.usage.totalTokens };
  }

  return { kind, name, arguments: args, text, delayMs, usage };
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError(signal.reason));
      return;
    }
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(createAbortError(signal.reason));
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function createScriptedProvider(script = DEFAULT_SCRIPT) {
  if (!Array.isArray(script)) {
    throw new TypeError('scripted provider requires an array script');
  }
  const entries = script.map(normalizeEntry);
  let cursor = 0;

  return {
    name: 'scripted',
    get calls() {
      return cursor;
    },
    get remaining() {
      return entries.length - cursor;
    },
    async complete({ messages = [], tools = [], signal } = {}) {
      if (signal?.aborted) throw createAbortError(signal.reason);
      if (cursor >= entries.length) {
        throw new Error(`scripted provider exhausted after ${entries.length} response(s)`);
      }
      const entry = entries[cursor];
      if (entry.delayMs > 0) await sleep(entry.delayMs, signal);
      if (signal?.aborted) throw createAbortError(signal.reason);
      cursor += 1;

      if (entry.kind === 'text') {
        return {
          text: entry.text,
          toolCall: null,
          usage: entry.usage ?? { totalTokens: estimateTokens(entry.text) },
        };
      }

      const toolCall = { name: entry.name, arguments: entry.arguments };
      return {
        text: entry.text,
        toolCall,
        usage: entry.usage ?? { totalTokens: estimateTokens(entry.name + JSON.stringify(entry.arguments)) },
      };
    },
  };
}
