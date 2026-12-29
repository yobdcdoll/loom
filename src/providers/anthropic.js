/**
 * Real LLM provider placeholder — wired in D4.
 * Keeps the LlmProvider contract honest without committing to a vendor/SDK here.
 */
export function createAnthropicProvider() {
  return {
    name: 'anthropic',
    async complete() {
      const err = new Error(
        'anthropic provider is not implemented in this spike (D1-D3); use --provider scripted. D4 wires a real LLM behind the LlmProvider interface.',
      );
      err.code = 'NOT_IMPLEMENTED';
      throw err;
    },
  };
}
