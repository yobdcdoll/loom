/**
 * Agent adapter registry (ADR §1).
 *
 * Adapters implement the interface in src/agents/claude-code.js:
 *   id, displayName, detect(), permissionProfiles, buildLaunch(),
 *   createParser(), classifyExit(), resumeArgs(), capabilities
 *
 * Usage:
 *   import { getAgent, listAgents } from './agents/index.js';
 *   const adapter = getAgent('claude-code'); // null when unknown
 */

import claudeCode from './claude-code.js';

const REQUIRED_METHODS = ['detect', 'buildLaunch', 'createParser', 'classifyExit', 'resumeArgs'];
const registry = new Map();

export function registerAgent(adapter) {
  if (!adapter || typeof adapter !== 'object') {
    throw new TypeError('registerAgent expects an adapter object');
  }
  if (typeof adapter.id !== 'string' || adapter.id.trim() === '') {
    throw new TypeError('agent adapter requires a non-empty string id');
  }
  if (typeof adapter.displayName !== 'string' || adapter.displayName.trim() === '') {
    throw new TypeError(`agent adapter "${adapter.id}" requires a non-empty string displayName`);
  }
  for (const method of REQUIRED_METHODS) {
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
  registry.set(adapter.id, adapter);
  return adapter;
}

export function getAgent(agentId) {
  if (typeof agentId !== 'string') return null;
  return registry.get(agentId) ?? null;
}

export function listAgents() {
  return [...registry.values()];
}

registerAgent(claudeCode);

export const DEFAULT_AGENT_ID = claudeCode.id;
