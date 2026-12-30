import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import claudeAdapter from '../src/agents/claude-code.js';

/**
 * Create a temp dir under its own isolated parent directory.
 */
export function makeTempDir(t, prefix = 'baton-test-') {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-root-'));
  const dir = path.join(parent, 'task');
  fs.mkdirSync(dir);
  t.after(() => {
    try {
      fs.rmSync(parent, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  });
  return dir;
}

/**
 * Write a Node script to an isolated temp directory (outside any project dir so
 * it never shows up in workspace.changed) and return its absolute path.
 */
export function writeScript(t, source, name = 'agent.js') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-script-'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, source, 'utf8');
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  });
  return file;
}

/**
 * Build a fake Claude Code adapter whose CLI is `node <scriptPath>`.
 * The script is expected to speak real Claude stream-json on stdout, so the
 * real claude-code parser/classifyExit/resumeArgs are exercised end to end.
 */
export function makeFakeAdapter({ scriptPath, detect, overrides = {} } = {}) {
  const base = {
    id: 'claude-code',
    displayName: 'Claude Code (fake)',
    capabilities: claudeAdapter.capabilities,
    permissionProfiles: claudeAdapter.permissionProfiles,
    detect: () => detect ?? { id: 'claude-code', available: true, command: process.execPath, version: '9.9.9', versionRaw: '9.9.9 (fake)' },
    buildLaunch: ({ goal, cwd, permission }) => ({
      command: process.execPath,
      args: [scriptPath, '--cwd', cwd, '--goal', goal, '--permission', permission],
    }),
    createParser: () => claudeAdapter.createParser(),
    classifyExit: (input) => claudeAdapter.classifyExit(input),
    resumeArgs: (input) => claudeAdapter.resumeArgs(input),
  };
  return { ...base, ...overrides };
}

/** Wait until `predicate()` is truthy or throw after timeoutMs. */
export async function waitFor(predicate, { timeoutMs = 10_000, intervalMs = 30, label = 'condition' } = {}) {
  const start = Date.now();
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

export function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function nodeCommand(code) {
  return `node -e "${code}"`;
}
