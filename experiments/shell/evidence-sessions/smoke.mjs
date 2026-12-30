/**
 * S6 real 2-turn smoke: project -> session (turn 1) -> resume (turn 2) via the
 * local Web API and the real Claude Code SDK adapter. One run, not looped.
 *
 * Usage: node experiments/shell/evidence-sessions/smoke.mjs
 * Writes: experiments/shell/evidence-sessions/data/ (runs + sessions.json)
 *         experiments/shell/evidence-sessions/smoke-result.json
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWebServer } from '../../../src/web/server.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..', '..');
const FIXTURE = path.join(REPO, 'fixtures', 'py-slugify');

function loadEnv(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const keys = [];
  for (const line of raw.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    let value = m[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (value === '') continue;
    if (process.env[m[1]] === undefined || process.env[m[1]] === '') {
      process.env[m[1]] = value;
      keys.push(m[1]);
    }
  }
  return keys;
}

const envKeys = loadEnv(path.join(REPO, '.env'));
console.log(`[smoke] loaded .env keys: ${envKeys.join(', ') || '(none)'} (values not printed)`);

const dataDir = path.join(HERE, 'data');
fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });

const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-s6-smoke-'));
const projectDir = path.join(workRoot, 'py-slugify');
fs.cpSync(FIXTURE, projectDir, { recursive: true });

const app = createWebServer({ dataDir });
await new Promise((resolve, reject) => {
  app.server.once('error', reject);
  app.server.listen(0, '127.0.0.1', resolve);
});
const base = `http://127.0.0.1:${app.server.address().port}`;

async function api(pathname, { method = 'GET', body } = {}) {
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
  return { status: res.status, body: json, text };
}

async function waitTerminal(runId, timeoutMs = 240_000) {
  const start = Date.now();
  for (;;) {
    const r = await api(`/api/runs/${runId}`);
    if (r.status === 200 && ['succeeded', 'failed', 'cancelled', 'incomplete'].includes(r.body.status)) {
      return r.body;
    }
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${runId}`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

const started = Date.now();
const project = (await api('/api/projects', { method: 'POST', body: { dir: projectDir, name: 'py-slugify-sessions-smoke' } })).body;
console.log(`[smoke] project ${project.id}`);

const turn1Goal =
  '实现 slugify.py 里的 slugify(text)，让 tests/ 里的测试全部通过。只改 slugify.py，不要修改测试，不要提交。完成后用一句话说明。';
const t1Created = await api(`/api/projects/${project.id}/sessions`, {
  method: 'POST',
  body: { goal: turn1Goal, permission: 'default' },
});
if (t1Created.status !== 201) throw new Error(`turn1 create failed: ${t1Created.status} ${t1Created.text}`);
const { sessionId, runId: run1 } = t1Created.body;
console.log(`[smoke] session ${sessionId} turn 1 ${run1} running...`);
const turn1 = await waitTerminal(run1);
console.log(`[smoke] turn 1 ${turn1.status} in ${turn1.durationMs}ms (activities ${turn1.activityCount})`);

const sessionAfter1 = (await api(`/api/sessions/${sessionId}`)).body;
console.log(`[smoke] session claudeSessionId after turn 1: ${sessionAfter1.claudeSessionId}`);

const turn2Goal = '刚才你改了什么文件？用一句话回答（只回答文件名）。';
const t2Created = await api(`/api/sessions/${sessionId}/turns`, {
  method: 'POST',
  body: { goal: turn2Goal },
});
if (t2Created.status !== 201) throw new Error(`turn2 create failed: ${t2Created.status} ${t2Created.text}`);
const { runId: run2, turnIndex: turn2Index } = t2Created.body;
console.log(`[smoke] turn ${turn2Index} ${run2} running...`);
const turn2 = await waitTerminal(run2);
console.log(`[smoke] turn 2 ${turn2.status} in ${turn2.durationMs}ms (activities ${turn2.activityCount})`);

const sessionFinal = (await api(`/api/sessions/${sessionId}`)).body;

const out = {
  startedAt: new Date(started).toISOString(),
  finishedAt: new Date().toISOString(),
  envKeys,
  projectId: project.id,
  projectDir,
  sessionId,
  turn1: {
    runId: run1,
    status: turn1.status,
    durationMs: turn1.durationMs,
    activityCount: turn1.activityCount,
    kindCounts: turn1.kindCounts,
    finalText: turn1.finalText,
    claudeSessionId: turn1.claudeSessionId,
    filesChanged: turn1.filesChanged,
    commands: turn1.commands.map((c) => ({ command: c.command, exitCode: c.exitCode })),
    turnIndex: turn1.turnIndex,
    parentRunId: turn1.parentRunId,
    resumeOf: turn1.resumeOf,
  },
  turn2: {
    runId: run2,
    status: turn2.status,
    durationMs: turn2.durationMs,
    activityCount: turn2.activityCount,
    kindCounts: turn2.kindCounts,
    finalText: turn2.finalText,
    claudeSessionId: turn2.claudeSessionId,
    filesChanged: turn2.filesChanged,
    commands: turn2.commands.map((c) => ({ command: c.command, exitCode: c.exitCode })),
    turnIndex: turn2.turnIndex,
    parentRunId: turn2.parentRunId,
    resumeOf: turn2.resumeOf,
  },
  sessionAfterTurn1: {
    claudeSessionId: sessionAfter1.claudeSessionId,
    turnCount: sessionAfter1.turnCount,
    lastStatus: sessionAfter1.lastStatus,
  },
  sessionFinal: {
    claudeSessionId: sessionFinal.claudeSessionId,
    turnCount: sessionFinal.turnCount,
    lastStatus: sessionFinal.lastStatus,
    permission: sessionFinal.permission,
    title: sessionFinal.title,
    turns: sessionFinal.turns.map((t) => ({
      turnIndex: t.turnIndex,
      runId: t.runId,
      status: t.status,
      goal: t.goal,
      durationMs: t.durationMs,
      filesChanged: t.filesChanged,
      commandsCount: t.commandsCount,
      resumeOf: t.resumeOf,
      parentRunId: t.parentRunId,
      claudeSessionId: t.claudeSessionId,
    })),
  },
  resumeVerifiedByText: /slugify/i.test(String(turn2.finalText ?? '')),
};
fs.writeFileSync(path.join(HERE, 'smoke-result.json'), `${JSON.stringify(out, null, 2)}\n`, 'utf8');

await app.shutdown();
console.log(`[smoke] done in ${((Date.now() - started) / 1000).toFixed(1)}s; result written to smoke-result.json`);
console.log(JSON.stringify({
  sessionId,
  turn1: { runId: run1, status: turn1.status, durationMs: turn1.durationMs, finalText: turn1.finalText },
  turn2: { runId: run2, status: turn2.status, durationMs: turn2.durationMs, finalText: turn2.finalText, resumeOf: turn2.resumeOf, parentRunId: turn2.parentRunId },
  resumeVerifiedByText: out.resumeVerifiedByText,
}, null, 2));
