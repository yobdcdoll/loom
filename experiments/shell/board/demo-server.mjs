#!/usr/bin/env node
/**
 * Demo server for board evidence (issue #8 slice 3, Jira-style session board).
 *
 * Real LOOM web server + real public assets + a deterministic synthetic
 * fixture (projects, sessions, run event logs) covering all four columns and
 * every outcome badge, plus one live active run produced by a local slow fake
 * adapter. No real Claude/Codex calls are made.
 *
 * Prints one line `LOOM_DEMO_READY {json}` when ready and stays alive until
 * SIGINT/SIGTERM. Temporary data is removed on exit.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWebServer } from '../../../src/web/server.js';
import { addProject } from '../../../src/projects.js';

const NOW = Date.now();
const at = (deltaMs) => new Date(NOW - deltaMs).toISOString();
const MIN = 60_000;
const HOUR = 3_600_000;

const PERMISSIONS = {
  default: { id: 'default', label: 'Edit files and run commands', description: 'desc', isSandbox: false },
  'read-only': { id: 'read-only', label: 'Read-only', description: 'ro', isSandbox: false },
  'full-access': { id: 'full-access', label: 'Full access (use with care)', description: 'risk', isSandbox: false },
};

const CLAUDE_MODELS = [
  { value: null, displayName: 'Default model', isDefault: true },
  { value: 'claude-opus-5-5', displayName: 'Opus 5.5' },
  { value: 'claude-sonnet-5-6', displayName: 'Sonnet 5.6' },
];
const CODEX_MODELS = [
  { value: null, displayName: 'Default (Codex config)', isDefault: true },
  { value: 'gpt-5-codex', displayName: 'GPT-5 Codex' },
];

function createSlowAdapter() {
  const active = [];
  const adapter = {
    id: 'claude-code',
    displayName: 'Claude Code',
    permissionProfiles: PERMISSIONS,
    models: CLAUDE_MODELS,
    capabilities: { supportsFollowup: true, resume: true, agentAssignedSessionId: false },
    detect: () => ({ available: true, version: '2.1.357' }),
    async runSession(opts) {
      active.push(opts);
      opts.onSpawn?.({ pid: 5001, command: 'loom-slow-demo' });
      opts.onEvent({
        type: 'agent.session',
        payload: { sessionId: opts.resume || opts.sessionId, model: 'claude-opus-5-5' },
      });
      opts.onEvent({
        type: 'agent.activity',
        payload: {
          kind: 'status',
          summary: 'result: success',
          detail: {
            usage: { input_tokens: 31800, cache_read_input_tokens: 10400, output_tokens: 420 },
          },
        },
      });
      opts.onEvent({
        type: 'agent.activity',
        payload: { kind: 'command', summary: 'npm test', detail: { command: 'npm test', exitCode: 0, output: 'ok\n' } },
      });
      await new Promise((resolve) => {
        if (opts.signal?.aborted) return resolve();
        opts.signal?.addEventListener('abort', resolve, { once: true });
      });
      const sessionId = opts.resume || opts.sessionId;
      return { status: 'cancelled', isError: false, finalText: null, exitCode: null, sessionId, spawned: true, pid: 5001 };
    },
  };
  // Log of aborted opts to verify the run finished as cancelled in the capture.
  return { adapter, active };
}

function writeRun(dataDir, runId, opts) {
  const {
    projectId,
    projectDir,
    sessionId,
    goal,
    status,
    usage = null,
    model = null,
    startedAtMs,
    durationMs,
    turnIndex = 1,
    emitTerminal = true,
  } = opts;
  const dir = path.join(dataDir, 'runs', runId);
  fs.mkdirSync(dir, { recursive: true });
  const events = [];
  let seq = 0;
  const add = (type, payload, tsMs) => {
    seq += 1;
    events.push({ v: 1, seq, ts: new Date(tsMs).toISOString(), runId, type, payload });
  };
  add(
    'run.queued',
    {
      task: { goal, agent: { id: model === 'gpt-5-codex' ? 'codex' : 'claude-code' }, permission: 'default' },
      workspace: { dir: projectDir },
      projectId,
      sessionId,
      turnIndex,
      origin: 'web',
    },
    startedAtMs - 200,
  );
  add('run.started', {}, startedAtMs);
  add('agent.launched', { agent: { id: 'claude-code', version: '2.1.357' }, permission: 'default' }, startedAtMs);
  if (model) add('agent.session', { sessionId: `agent-${runId}`, model }, startedAtMs);
  if (usage) {
    add(
      'agent.activity',
      { kind: 'status', summary: 'result: success', detail: { usage, finalText: 'Synthetic final reply.' } },
      startedAtMs + Math.max(1, durationMs - 1),
    );
  }
  if (emitTerminal) {
    if (status === 'succeeded') add('run.finished', { finalText: 'Synthetic final reply.', exitCode: 0 }, startedAtMs + durationMs);
    else if (status === 'failed') {
      add('run.failed', { error: { message: 'Synthetic agent error', code: 'AGENT_ERROR', exitCode: 1 } }, startedAtMs + durationMs);
    } else if (status === 'cancelled') add('run.cancelled', { reason: 'user-cancelled' }, startedAtMs + durationMs);
  }
  fs.writeFileSync(path.join(dir, 'events.jsonl'), `${events.map((e) => JSON.stringify(e)).join('\n')}\n`, 'utf8');
  fs.writeFileSync(path.join(dir, 'meta.json'), `${JSON.stringify({ runId, goal, turnIndex }, null, 2)}\n`, 'utf8');
}

function sessionRecord({ id, projectId, title, agent = 'claude-code', model = null, runs = [], closedAt = null, createdAt, updatedAt }) {
  return {
    id,
    projectId,
    title,
    agent,
    permission: 'default',
    model,
    claudeSessionId: null,
    closedAt,
    createdAt,
    updatedAt,
    turnCount: runs.length,
    lastStatus: null,
    runs,
  };
}

function writeFixture(dataDir) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-board-demo-'));
  const dirA = path.join(root, 'loom-demo');
  const dirB = path.join(root, 'garden-app');
  fs.mkdirSync(path.join(dirA, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dirB, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dirA, 'README.md'), '# Loom Demo\n\nSynthetic project for board evidence.\n', 'utf8');
  fs.writeFileSync(path.join(dirA, 'src', 'slugify.js'), 'export const slugify = (s) => String(s).trim().toLowerCase().replace(/\\s+/g, "-");\n', 'utf8');
  fs.writeFileSync(path.join(dirB, 'README.md'), '# Garden App\n\nSecond synthetic project.\n', 'utf8');

  const projectA = addProject(dataDir, { dir: dirA, name: 'Loom Demo' });
  const projectB = addProject(dataDir, { dir: dirB, name: 'Garden App' });

  const runIds = {
    fix: 'run_20261231120001_fix0001',
    prune: 'run_20261231120001_prune01',
    refactor: 'run_20261231120001_refac01',
    migrate: 'run_20261231120001_migr01',
    codex: 'run_20261231120001_codex01',
    archive: 'run_20261231120001_arch01',
  };
  const sessionIds = {
    idle: 'ses_20261231120000_idle01',
    fix: 'ses_20261231120000_fix001',
    prune: 'ses_20261231120000_prune1',
    refactor: 'ses_20261231120000_refac1',
    migrate: 'ses_20261231120000_migr01',
    codex: 'ses_20261231120000_codex1',
    archive: 'ses_20261231120000_arch01',
    checklist: 'ses_20261231120000_chkl01',
  };

  writeRun(dataDir, runIds.fix, {
    projectId: projectA.id,
    projectDir: dirA,
    sessionId: sessionIds.fix,
    goal: 'Fix slugify edge cases so all tests pass',
    status: 'succeeded',
    model: 'claude-opus-5-5',
    usage: { input_tokens: 90000, output_tokens: 8400, cache_read_input_tokens: 30000 },
    startedAtMs: NOW - 120_000 - 72_000,
    durationMs: 72_000,
  });
  writeRun(dataDir, runIds.prune, {
    projectId: projectB.id,
    projectDir: dirB,
    sessionId: sessionIds.prune,
    goal: 'Add nightly pruning job for stale branches',
    status: 'failed',
    startedAtMs: NOW - HOUR - 12_000,
    durationMs: 12_000,
  });
  writeRun(dataDir, runIds.refactor, {
    projectId: projectA.id,
    projectDir: dirA,
    sessionId: sessionIds.refactor,
    goal: 'Refactor build pipeline',
    status: 'cancelled',
    startedAtMs: NOW - 2 * HOUR - 42_000,
    durationMs: 42_000,
  });
  writeRun(dataDir, runIds.migrate, {
    projectId: projectA.id,
    projectDir: dirA,
    sessionId: sessionIds.migrate,
    goal: 'Try migrating the fixtures',
    status: 'incomplete',
    startedAtMs: NOW - 3 * HOUR,
    durationMs: 500,
    emitTerminal: false,
  });
  writeRun(dataDir, runIds.codex, {
    projectId: projectB.id,
    projectDir: dirB,
    sessionId: sessionIds.codex,
    goal: 'Codex: tighten CLI flags',
    status: 'succeeded',
    model: 'gpt-5-codex',
    usage: { input_tokens: 40000, output_tokens: 10000 },
    startedAtMs: NOW - 30 * MIN - 18_000,
    durationMs: 18_000,
  });
  writeRun(dataDir, runIds.archive, {
    projectId: projectA.id,
    projectDir: dirA,
    sessionId: sessionIds.archive,
    goal: 'Archive old release notes',
    status: 'succeeded',
    model: 'claude-sonnet-5-6',
    usage: { input_tokens: 12000, output_tokens: 2000, cache_read_input_tokens: 5000 },
    startedAtMs: NOW - 40 * MIN - 9_000,
    durationMs: 9_000,
  });

  const sessions = [
    sessionRecord({
      id: sessionIds.idle,
      projectId: projectA.id,
      title: 'Write onboarding guide',
      createdAt: at(5 * MIN + 60_000),
      updatedAt: at(5 * MIN),
    }),
    sessionRecord({
      id: sessionIds.fix,
      projectId: projectA.id,
      title: 'Fix slugify edge cases',
      model: 'claude-opus-5-5',
      runs: [runIds.fix],
      createdAt: at(10 * MIN),
      updatedAt: at(120_000),
    }),
    sessionRecord({
      id: sessionIds.prune,
      projectId: projectB.id,
      title: 'Add nightly pruning job',
      agent: 'codex',
      model: 'gpt-5-codex',
      runs: [runIds.prune],
      createdAt: at(HOUR + 60_000),
      updatedAt: at(HOUR),
    }),
    sessionRecord({
      id: sessionIds.refactor,
      projectId: projectA.id,
      title: 'Refactor build pipeline',
      runs: [runIds.refactor],
      createdAt: at(2 * HOUR + 60_000),
      updatedAt: at(2 * HOUR),
    }),
    sessionRecord({
      id: sessionIds.migrate,
      projectId: projectA.id,
      title: 'Try migrating the fixtures',
      runs: [runIds.migrate],
      createdAt: at(3 * HOUR + 60_000),
      updatedAt: at(3 * HOUR),
    }),
    sessionRecord({
      id: sessionIds.codex,
      projectId: projectB.id,
      title: 'Codex: tighten CLI flags',
      agent: 'codex',
      model: 'gpt-5-codex',
      runs: [runIds.codex],
      createdAt: at(30 * MIN + 60_000),
      updatedAt: at(30 * MIN),
    }),
    sessionRecord({
      id: sessionIds.archive,
      projectId: projectA.id,
      title: 'Archive old release notes',
      model: 'claude-sonnet-5-6',
      runs: [runIds.archive],
      closedAt: at(10 * MIN),
      createdAt: at(40 * MIN + 60_000),
      updatedAt: at(40 * MIN),
    }),
    sessionRecord({
      id: sessionIds.checklist,
      projectId: projectB.id,
      title: 'Draft launch checklist',
      closedAt: at(20 * MIN),
      createdAt: at(25 * MIN + 60_000),
      updatedAt: at(25 * MIN),
    }),
  ];
  fs.writeFileSync(path.join(dataDir, 'sessions.json'), `${JSON.stringify({ version: 1, sessions }, null, 2)}\n`, 'utf8');
  return { root, dirA, dirB, projectA, projectB, sessionIds, runIds };
}

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-board-data-'));
  const fixture = writeFixture(dataDir);
  const { adapter, active } = createSlowAdapter();
  const codexAdapter = {
    id: 'codex',
    displayName: 'Codex',
    permissionProfiles: PERMISSIONS,
    models: CODEX_MODELS,
    capabilities: { supportsFollowup: false, resume: true, agentAssignedSessionId: true },
    detect: () => ({ available: true, version: '0.179.0' }),
    async runSession() {
      throw new Error('codex demo adapter is not used');
    },
  };
  const adapters = [adapter, codexAdapter];
  const registry = {
    listAgents: () => adapters,
    getAgent: (id) => adapters.find((a) => a.id === id) ?? null,
  };
  const app = createWebServer({ dataDir, agents: registry });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const port = app.server.address().port;
  const url = `http://127.0.0.1:${port}`;

  // Create one live Active session through the real API (slow fake adapter).
  const createdRes = await fetch(`${url}/api/projects/${fixture.projectA.id}/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      goal: 'Run the full test suite and report findings',
      permission: 'default',
      model: 'claude-opus-5-5',
    }),
  });
  if (!createdRes.ok) throw new Error(`failed to create active demo session: ${createdRes.status}`);
  const activeSession = await createdRes.json();

  const info = {
    url,
    dataDir,
    activeSessionId: activeSession.sessionId,
    activeRunId: activeSession.runId,
    projectA: fixture.projectA.id,
    projectB: fixture.projectB.id,
    ...fixture.sessionIds,
  };

  let stopping = false;
  const cleanup = async () => {
    if (stopping) return;
    stopping = true;
    try {
      await app.shutdown();
    } catch {
      /* ignore */
    }
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(fixture.root, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    process.exit(0);
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
  process.stdout.write(`LOOM_DEMO_READY ${JSON.stringify(info)}\n`);
  // Keep alive; the slow active run's promise never resolves until stop-and-close.
  void active;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
