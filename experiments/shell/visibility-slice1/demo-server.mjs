#!/usr/bin/env node
/**
 * Evidence harness for issue #8 slice 1 (sidebar Running section).
 *
 * Starts the real LOOM web server (real public assets + real active-runs API /
 * SSE) with a local fake/slow in-process adapter, so screenshots and layout
 * checks exercise the real UI and registry without calling Claude or Codex.
 *
 * Usage:
 *   node experiments/shell/visibility-slice1/demo-server.mjs --scenario running
 *   node experiments/shell/visibility-slice1/demo-server.mjs --scenario empty
 *   node experiments/shell/visibility-slice1/demo-server.mjs --scenario many
 *
 * Scenarios: `empty` (projects only, no active runs), `running` (2 active runs
 * across 2 projects), `many` (4 active runs across 4 projects, to exercise the
 * 184px height cap / internal scroll).
 *
 * Prints one line `LOOM_DEMO_READY {json}` when ready, then stays alive until
 * SIGINT/SIGTERM. All data/project dirs are temporary and removed on exit.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWebServer } from '../../../src/web/server.js';

function parseArgs(argv) {
  const out = { scenario: 'running', info: null, publicDir: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--scenario' && argv[i + 1]) {
      out.scenario = argv[i + 1];
      i += 1;
    } else if (a === '--info' && argv[i + 1]) {
      out.info = argv[i + 1];
      i += 1;
    } else if (a === '--public-dir' && argv[i + 1]) {
      out.publicDir = argv[i + 1];
      i += 1;
    }
  }
  if (!['empty', 'running', 'many'].includes(out.scenario)) {
    throw new Error(`unknown scenario: ${out.scenario}`);
  }
  return out;
}

function parseMarker(goal) {
  const m = /\[\[activity:([a-z_]+)(?::([^\]]+))?\]\]/.exec(String(goal ?? ''));
  if (!m) return { kind: 'thinking', text: '' };
  return { kind: m[1], text: (m[2] || '').trim() };
}

function makeFakeAdapter({ id, displayName, version, models }) {
  const isCodex = id === 'codex';
  const permissionProfiles = {
    default: {
      id: 'default',
      label: isCodex ? 'Codex sandbox: writable current project' : 'Edit files and run commands',
      description: isCodex
        ? 'Read/write current project via Codex sandbox.'
        : 'Can edit files in the project and run commands.',
      isSandbox: isCodex,
    },
  };
  return {
    id,
    displayName,
    permissionProfiles,
    defaultPermission: 'default',
    models,
    modelsSource: 'fallback',
    capabilities: {
      supportsFollowup: !isCodex,
      resume: true,
      agentAssignedSessionId: isCodex,
    },
    detect: () => ({ available: true, version }),
    async runSession(opts) {
      let resolveDone;
      const finished = new Promise((resolve) => {
        resolveDone = resolve;
      });
      opts.signal?.addEventListener('abort', () => resolveDone(), { once: true });
      opts.onSpawn?.({ pid: 12345, command: `fake-${id}` });
      const sessionId = opts.resume || opts.sessionId || (isCodex ? 'thread_fake_demo' : undefined);
      const sessionPayload = { sessionId };
      if (typeof opts.model === 'string' && opts.model) sessionPayload.model = opts.model;
      opts.onEvent({ type: 'agent.session', payload: sessionPayload });

      const marker = parseMarker(opts.goal);
      const emitActivity = (kind, summary, detail) => {
        if (opts.signal?.aborted) return;
        const payload = { kind, summary };
        if (detail !== undefined) payload.detail = detail;
        opts.onEvent({ type: 'agent.activity', payload });
      };
      if (marker.kind === 'command') {
        emitActivity('command', 'npm test -- --runInBand', {
          command: 'npm test -- --runInBand',
          exitCode: 0,
          ok: true,
          output: 'tests ok',
        });
      } else if (marker.kind === 'message') {
        const text = marker.text || 'Writing the fix';
        emitActivity('message', text, { text });
      } else if (marker.kind === 'file_edit') {
        emitActivity('file_edit', 'Write src/index.js', { tool: 'Write', path: 'src/index.js' });
      } else if (marker.kind === 'thinking') {
        emitActivity('thinking', 'Working through the plan', { text: 'Working through the plan' });
      } else {
        emitActivity('thinking', 'Working through the plan', { text: 'Working through the plan' });
      }

      await finished;
      if (opts.signal?.aborted) {
        return {
          status: 'cancelled',
          isError: false,
          finalText: null,
          exitCode: null,
          sessionId,
          spawned: true,
          pid: 12345,
        };
      }
      return {
        status: 'completed',
        isError: false,
        finalText: 'done',
        exitCode: 0,
        sessionId,
        spawned: true,
        pid: 12345,
      };
    },
  };
}

async function api(base, pathname, { method = 'GET', body } = {}) {
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) throw new Error(`${method} ${pathname} -> ${res.status} ${text}`);
  return json;
}

async function main() {
  const { scenario, info, publicDir } = parseArgs(process.argv.slice(2));
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-visibility-slice1-'));
  const dataDir = path.join(tempRoot, 'data');
  const projectRoot = path.join(tempRoot, 'projects');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(projectRoot, { recursive: true });

  const adapters = [
    makeFakeAdapter({
      id: 'claude-code',
      displayName: 'Claude Code',
      version: '2.0.0',
      models: [
        { value: null, displayName: 'Default model', isDefault: true },
        { value: 'claude-sonnet-4-5', displayName: 'Sonnet 4.5' },
      ],
    }),
    makeFakeAdapter({
      id: 'codex',
      displayName: 'Codex',
      version: '0.179.0',
      models: [{ value: null, displayName: 'Default (determined by Codex config)', isDefault: true }],
    }),
  ];
  const registry = {
    listAgents: () => adapters,
    getAgent: (id) => adapters.find((a) => a.id === id) ?? null,
  };

  const app = createWebServer({
    dataDir,
    agents: registry,
    ...(publicDir ? { publicDir: path.resolve(publicDir) } : {}),
  });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const port = app.server.address().port;
  const base = `http://127.0.0.1:${port}`;

  async function createProject(name) {
    const dir = path.join(projectRoot, name);
    fs.mkdirSync(dir, { recursive: true });
    return api(base, '/api/projects', { method: 'POST', body: { dir, name } });
  }

  const specs =
    scenario === 'many'
      ? [
          { project: 'loom-demo', title: 'Fix the failing test', agent: 'claude-code', model: 'claude-sonnet-4-5', activity: 'command' },
          { project: 'api-server', title: 'Refactor the auth middleware', agent: 'codex', model: null, activity: 'message:Updating the auth middleware' },
          { project: 'docs-site', title: 'Add the Getting started guide', agent: 'claude-code', model: null, activity: 'file_edit' },
          { project: 'data-pipeline', title: 'Debug the nightly import job', agent: 'claude-code', model: 'claude-sonnet-4-5', activity: 'thinking' },
        ]
      : scenario === 'running'
        ? [
            { project: 'loom-demo', title: 'Fix the failing test', agent: 'claude-code', model: 'claude-sonnet-4-5', activity: 'command' },
            { project: 'api-server', title: 'Refactor the auth middleware', agent: 'codex', model: null, activity: 'message:Updating the auth middleware' },
          ]
        : [
            { project: 'loom-demo', title: null },
            { project: 'api-server', title: null },
          ];

  const sessions = [];
  for (const spec of specs) {
    const project = await createProject(spec.project);
    if (!spec.title) continue;
    const goal = `${spec.title}\n[[activity:${spec.activity}]]`;
    const body = { goal, agent: spec.agent };
    if (spec.model) body.model = spec.model;
    const created = await api(base, `/api/projects/${project.id}/sessions`, { method: 'POST', body });
    sessions.push({ projectId: project.id, projectName: spec.project, ...created });
  }

  let runs = [];
  if (scenario !== 'empty') {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const snap = await api(base, '/api/active-runs');
      runs = snap.runs ?? [];
      if (runs.length === sessions.length) break;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
  }

  const ready = { url: base, scenario, dataDir, sessions, runs };
  if (info) fs.writeFileSync(info, `${JSON.stringify(ready, null, 2)}\n`, 'utf8');
  process.stdout.write(`LOOM_DEMO_READY ${JSON.stringify(ready)}\n`);

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try {
      await app.shutdown();
    } catch {
      /* ignore */
    }
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((err) => {
  process.stderr.write(`${err?.stack ?? err}\n`);
  process.exit(1);
});
