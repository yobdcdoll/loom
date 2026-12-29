import { createScriptedProvider, DEFAULT_SCRIPT } from './scripted.js';
import { createAnthropicProvider } from './anthropic.js';

/**
 * Provider factory used by the CLI. `script` is only meaningful for `scripted`.
 */
export function createProvider(name = 'scripted', options = {}) {
  switch (name) {
    case 'scripted':
      return createScriptedProvider(options.script ?? DEFAULT_SCRIPT);
    case 'anthropic':
      return createAnthropicProvider(options);
    default:
      throw new Error(`unknown provider "${name}" (available: scripted, anthropic [placeholder])`);
  }
}

export { createScriptedProvider, DEFAULT_SCRIPT };
