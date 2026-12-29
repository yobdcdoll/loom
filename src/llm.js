/**
 * LLM provider contract (thin, replaceable — D4 wires a real provider).
 *
 * @typedef {Object} ChatMessage
 * @property {'system'|'user'|'assistant'|'tool'} role
 * @property {string} [content]
 * @property {string} [name]      // tool name for role === 'tool'
 * @property {string} [callId]    // tool call correlation for role === 'tool'
 * @property {{name:string, arguments:object}} [toolCall]
 *
 * @typedef {Object} ToolSpec
 * @property {string} name
 * @property {string} description
 * @property {object} parameters   // JSON Schema (opaque to the core)
 *
 * @typedef {Object} LlmRequest
 * @property {ChatMessage[]} messages
 * @property {ToolSpec[]} tools
 * @property {AbortSignal} signal  // provider MUST reject with AbortError (or resolve fast) when aborted
 *
 * @typedef {Object} LlmResponse
 * @property {string|null} [text]                     // assistant text, or null when only calling a tool
 * @property {{name:string, arguments:object}|null} [toolCall]
 * @property {{totalTokens?:number}} [usage]          // provider-reported or estimated token usage
 *
 * @typedef {Object} LlmProvider
 * @property {string} name
 * @property {(request: LlmRequest) => Promise<LlmResponse>} complete
 */

export function estimateTokens(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

export function createAbortError(reason) {
  let message = 'aborted';
  if (typeof reason === 'string' && reason) message = `aborted: ${reason}`;
  else if (reason && typeof reason.message === 'string' && reason.message) message = `aborted: ${reason.message}`;
  const err = new Error(message);
  err.name = 'AbortError';
  err.code = 'ABORT_ERR';
  if (reason !== undefined) err.reason = reason;
  return err;
}
