/**
 * Agent adapter registry (ADR v4).
 *
 * Primary `claude-code` adapter: @anthropic-ai/claude-agent-sdk query() +
 * LOOM Windows spawn layer (src/agents/claude-sdk.js).
 * Second visible `codex` adapter: `codex exec --json` via LOOM spawn layer
 * (src/agents/codex.js).
 * Fallback `claude-code-direct`: the hand-written spawn + stream-json parser
 * (src/agents/claude-code.js), kept and tested since S1/S2.
 *
 * Two adapter shapes are supported by the runner:
 *   - session adapters: { id, displayName, detect(), runSession(), permissionProfiles, capabilities }
 *   - direct adapters:  { id, displayName, detect(), buildLaunch(), createParser(),
 *                         classifyExit(), resumeArgs(), permissionProfiles, capabilities }
 *
 * Selection:
 *   - listAgents() returns the user-visible primary adapters ([claude-code, codex]).
 *   - getAgent(id) looks up any registered adapter (including claude-code-direct).
 *   - selectAdapter(id, {env}) is what the runner/CLI use for defaults:
 *       LOOM_CLAUDE_IMPL=direct  -> direct fallback
 *       LOOM_CLAUDE_IMPL=sdk     -> SDK primary (even if LOOM_CLAUDE_BIN is set)
 *       LOOM_CLAUDE_BIN set      -> direct fallback (legacy CLI override semantics
 *                                    used by S2 scripts/tests)
 *       otherwise                 -> SDK primary
 *   Compatibility: deprecated legacy names BATON_CLAUDE_IMPL / BATON_CLAUDE_BIN are
 *   still read as a fallback when the LOOM_* variable is absent (rename BATON -> LOOM).
 */

import claudeSdk from './claude-sdk.js';
import claudeDirect from './claude-code.js';
import codex from './codex.js';

const DIRECT_METHODS = ['detect', 'buildLaunch', 'createParser', 'classifyExit', 'resumeArgs'];
const SESSION_METHODS = ['detect', 'runSession'];
const registry = new Map();
const visibleIds = new Set();

export function registerAgent(adapter, { visible = true, registryId = null } = {}) {
  if (!adapter || typeof adapter !== 'object') {
    throw new TypeError('registerAgent expects an adapter object');
  }
  if (typeof adapter.id !== 'string' || adapter.id.trim() === '') {
    throw new TypeError('agent adapter requires a non-empty string id');
  }
  if (typeof adapter.displayName !== 'string' || adapter.displayName.trim() === '') {
    throw new TypeError(`agent adapter "${adapter.id}" requires a non-empty string displayName`);
  }
  const isSession = typeof adapter.runSession === 'function';
  const required = isSession ? SESSION_METHODS : DIRECT_METHODS;
  for (const method of required) {
    if (typeof adapter[method] !== 'function') {
      throw new TypeError(`agent adapter "${adapter.id}" is missing method ${method}()`);
    }
  }
  if (!adapter.permissionProfiles || typeof adapter.permissionProfiles !== 'object') {
    throw new TypeError(`agent adapter "${adapter.id}" requires permissionProfiles`);
  }
  if (!adapter.capabilities || typeof adapter.capabilities !== 'object') {
    throw new TypeError(`agent adapter "${adapter.id}" requires capabilities`);
  }
  const key = typeof registryId === 'string' && registryId.trim() !== '' ? registryId.trim() : adapter.id;
  registry.set(key, adapter);
  if (visible) visibleIds.add(key);
  else visibleIds.delete(key);
  return adapter;
}

export function getAgent(agentId) {
  if (typeof agentId !== 'string') return null;
  return registry.get(agentId) ?? null;
}

/** User-visible adapters (primary implementations) for UI/API listing. */
export function listAgents() {
  return [...visibleIds].map((key) => registry.get(key)).filter(Boolean);
}

export function selectAdapter(agentId = DEFAULT_AGENT_ID, { env = process.env } = {}) {
  if (agentId === 'claude-code') {
    // LOOM_* takes precedence; legacy BATON_* names are accepted as a deprecated fallback.
    const firstEnv = (names) => {
      for (const n of names) {
        const v = env[n];
        if (typeof v === 'string' && v.trim() !== '') return v;
      }
      return '';
    };
    const impl = firstEnv(['LOOM_CLAUDE_IMPL', 'BATON_CLAUDE_IMPL']).trim().toLowerCase();
    if (impl === 'direct') return getAgent('claude-code-direct') ?? getAgent('claude-code');
    if (impl === 'sdk') return getAgent('claude-code');
    const override = firstEnv(['LOOM_CLAUDE_BIN', 'BATON_CLAUDE_BIN']);
    if (override !== '') {
      return getAgent('claude-code-direct') ?? getAgent('claude-code');
    }
    return getAgent('claude-code');
  }
  return getAgent(agentId);
}

export const DEFAULT_AGENT_ID = 'claude-code';
export const DIRECT_AGENT_ID = 'claude-code-direct';

registerAgent(claudeSdk, { visible: true });
registerAgent(claudeDirect, { visible: false, registryId: 'claude-code-direct' });
registerAgent(codex, { visible: true });
