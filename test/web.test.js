import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startWebServer } from '../src/web/server.js';
import { createScriptedProvider } from '../src/providers/scripted.js';
import { readEvents } from '../src/events.js';
import { replayEvents } from '../src/replay.js';
import { EventLog } from '../src/events.js';
import { makeTempDir, nodeCommand } from './_helpers.js';

async function startServer(t, { dataDir, workDir, providerFactory, defaultBudget, toolTimeoutMs } = {}) {
  const resolvedDataDir = dataDir ?? makeTempDir(t, 'baton-web-data-');
  const resolvedWorkDir = workDir ?? makeTempDir(t, 'baton-web-work-');
  const factory = providerFactory ?? (() => createScriptedProvider([{ type: 'text', text: 'done' }]));
  const srv = await startWebServer({
    port: 0,
    host: '127.0.0.1',
    dataDir: resolvedDataDir,
    providerFactory: factory,
    defaultBudget,
    toolTimeoutMs,
  });
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await srv.close();
  };
  t.after(close);
  return { srv, base: srv.url, dataDir: resolvedDataDir, workDir: resolvedWorkDir, close };
}

async function postJson(base, pathname, body) {
  const res = await fetch(`${base}${pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

/**
 * Read an SSE stream until the `summary` frame or end of stream.
 * Returns parsed run events (default message frames) and the final summary.
 */
async function collectSse(url, { headers = {}, onEvent = null, timeoutMs = 15_000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('sse timeout')), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { accept: 'text/event-stream', ...headers },
      signal: controller.signal,
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const events = [];
    let summary = null;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const lines = frame.split('\n').map((l) => l.replace(/\r$/, ''));
        let eventName = 'message';
        let frameId = null;
        const dataLines = [];
        for (const line of lines) {
          if (line.startsWith(':')) continue;
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('id:')) frameId = line.slice(3).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
        }
        if (dataLines.length === 0) continue;
        const data = JSON.parse(dataLines.join('\n'));
        if (eventName === 'summary') {
          summary = data;
          await onEvent?.({ event: eventName, data, id: frameId });
        } else {
          events.push(data);
          await onEvent?.({ event: eventName, data, id: frameId });
        }
      }
      if (summary) break;
    }
    return { events, summary, status: res.status };
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

/* ------------------------------------------------------------------ */

test('web: serves the minimal UI and health endpoint', async (t) => {
  const { base } = await startServer(t);
  const html = await fetch(`${base}/`);
  assert.equal(html.status, 200);
  assert.match(html.headers.get('content-type') ?? '', /text\/html/);
  const htmlText = await html.text();
  assert.match(htmlText, /BATON/);
  assert.match(htmlText, /id="primary-btn"/);
  assert.match(htmlText, /id="verify"/);
  // Copy rules: no internal jargon visible in the page shell.
  assert.equal(/token|prompt|model name/i.test(htmlText.replace(/<[^>]+>/g, ' ')), false);

  const js = await fetch(`${base}/app.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type') ?? '', /javascript/);
  const jsText = await js.text();
  // UI never renders model names or token counts (events contain them, UI hides them).
  assert.equal(/\.provider\b/.test(jsText), false);
  assert.equal(/tokensUsed|inputTokens|outputTokens/.test(jsText), false);
  assert.equal(/API_KEY|AUTH_TOKEN/.test(jsText), false);

  const css = await fetch(`${base}/styles.css`);
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type') ?? '', /text\/css/);

  const health = await fetch(`${base}/api/health`);
  assert.deepEqual(await health.json(), { ok: true });

  const traversal = await fetch(`${base}/..%2Fserver.js`);
  assert.equal(traversal.status, 404);
});

test('web E2E (scripted): POST /api/runs -> SSE events -> verify + diff summary -> history -> actions -> patch', async (t) => {
  const workDir = makeTempDir(t, 'baton-web-work-');
  const script = [
    { type: 'tool_call', name: 'list_files', arguments: {} },
    { type: 'tool_call', name: 'write_file', arguments: { path: 'notes/hello.txt', content: 'hello baton' } },
    { type: 'tool_call', name: 'read_file', arguments: { path: 'notes/hello.txt' } },
    { type: 'text', text: '已写入并读回 notes/hello.txt。' },
  ];
  const verifyCommand = nodeCommand("if(require('fs').readFileSync('notes/hello.txt','utf8')!=='hello baton')process.exit(1)");
  const { base, dataDir } = await startServer(t, {
    workDir,
    providerFactory: () => createScriptedProvider(script),
  });

  const created = await postJson(base, '/api/runs', { goal: '创建并读回文件', dir: workDir, verifyCommand });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const runId = created.data.runId;
  assert.match(runId, /^run_/);

  const { events, summary } = await collectSse(`${base}/api/runs/${runId}/events`);
  assert.equal(summary.status, 'succeeded');
  assert.equal(summary.finalText, '已写入并读回 notes/hello.txt。');
  assert.equal(summary.verifyCommand, verifyCommand);
  assert.equal(summary.verified, true);
  assert.equal(summary.verifyAttempts, 1);
  assert.equal(summary.origin, 'web');
  assert.deepEqual(summary.provider, { name: 'scripted', model: 'scripted' });
  assert.deepEqual(
    summary.workspaceChanged.files.map((f) => ({ path: f.path, change: f.change })),
    [{ path: 'notes/hello.txt', change: 'added' }],
  );
  assert.equal(fs.readFileSync(path.join(workDir, 'notes', 'hello.txt'), 'utf8'), 'hello baton');

  assert.deepEqual(events.map((e) => e.seq), events.map((_, i) => i + 1));
  assert.ok(events.every((e) => e.v === 1));
  const types = events.map((e) => e.type);
  assert.ok(types.includes('verify.completed'));
  assert.ok(types.includes('workspace.changed'));
  assert.equal(types.at(-1), 'run.finished');
  assert.deepEqual(
    events.filter((e) => e.type === 'tool.called').map((e) => e.payload.name),
    ['list_files', 'write_file', 'read_file'],
  );
  const readResult = events.filter((e) => e.type === 'tool.result').at(-1);
  assert.equal(readResult.payload.stdout, 'hello baton');
  const verifyEv = events.find((e) => e.type === 'verify.completed');
  assert.equal(verifyEv.payload.ok, true);
  assert.equal(verifyEv.payload.exitCode, 0);

  // GET detail equals replay of the log on disk.
  const detail = await (await fetch(`${base}/api/runs/${runId}`)).json();
  assert.deepEqual(detail, summary);
  const diskEvents = readEvents(path.join(dataDir, 'runs', runId, 'events.jsonl'));
  assert.deepEqual(replayEvents(diskEvents), summary);

  // History list includes the run.
  const list = await (await fetch(`${base}/api/runs`)).json();
  assert.equal(list.runs.length, 1);
  assert.equal(list.runs[0].runId, runId);
  assert.equal(list.runs[0].goal, '创建并读回文件');
  assert.equal(list.runs[0].status, 'succeeded');

  // Patch endpoint returns the stored unified/manifest patch text.
  const patchRes = await fetch(`${base}/api/runs/${runId}/patch`);
  assert.equal(patchRes.status, 200);
  assert.match(patchRes.headers.get('content-type') ?? '', /text\/plain/);
  const patchText = await patchRes.text();
  assert.match(patchText, /notes\/hello\.txt/);
  // Non-git workspace: patch artifact is a deterministic hash manifest.
  assert.match(patchText, /sha256After:/);
  assert.equal(patchText.includes(summary.workspaceChanged.files[0].sha256After), true);

  // Post-terminal actions via HTTP: verify_rerun, export_patch, mark_done.
  const rerun = await postJson(base, `/api/runs/${runId}/actions`, { type: 'verify_rerun' });
  assert.equal(rerun.status, 201, JSON.stringify(rerun.data));
  assert.equal(rerun.data.action.seq, 1);
  assert.equal(rerun.data.action.payload.ok, true);
  assert.equal(rerun.data.action.payload.exitCode, 0);

  const exported = await postJson(base, `/api/runs/${runId}/actions`, { type: 'export_patch' });
  assert.equal(exported.status, 201);
  assert.equal(exported.data.action.payload.patchFile, 'workspace.patch');
  assert.equal(exported.data.action.payload.patchSha256, summary.workspaceChanged.patchSha256);

  const marked = await postJson(base, `/api/runs/${runId}/actions`, { type: 'mark_done' });
  assert.equal(marked.status, 201);
  assert.equal(marked.data.action.seq, 3);

  const actionsList = await (await fetch(`${base}/api/runs/${runId}/actions`)).json();
  assert.deepEqual(actionsList.actions.map((a) => a.type), ['verify_rerun', 'export_patch', 'mark_done']);
  const badAction = await postJson(base, `/api/runs/${runId}/actions`, { type: 'bogus' });
  assert.equal(badAction.status, 400);
  const missingAction = await postJson(base, '/api/runs/run_missing/actions', { type: 'mark_done' });
  assert.equal(missingAction.status, 404);
});

test('web: verification failure shown as failed run (VERIFICATION_FAILED) with verify output, never succeeded', async (t) => {
  const workDir = makeTempDir(t, 'baton-web-work-');
  const script = [
    { type: 'text', text: 'I fixed it!' },
    { type: 'text', text: 'I fixed it again!' },
    { type: 'text', text: 'Trust me!' },
  ];
  const verifyCommand = nodeCommand("console.log('FAIL: 2 assertions failed'); process.exit(1)");
  const { base } = await startServer(t, { workDir, providerFactory: () => createScriptedProvider(script) });

  const created = await postJson(base, '/api/runs', { goal: 'Fix failing test', dir: workDir, verifyCommand });
  assert.equal(created.status, 201);
  const { events, summary } = await collectSse(`${base}/api/runs/${created.data.runId}/events`);

  assert.equal(summary.status, 'failed');
  assert.equal(summary.error.code, 'VERIFICATION_FAILED');
  assert.equal(summary.verified, false);
  assert.equal(summary.verifyAttempts, 3);
  assert.equal(summary.finalText, null);
  assert.equal(events.some((e) => e.type === 'run.finished'), false);
  const verifyEvents = events.filter((e) => e.type === 'verify.completed');
  assert.deepEqual(verifyEvents.map((e) => [e.payload.attempt, e.payload.ok, e.payload.exitCode]), [
    [1, false, 1],
    [2, false, 1],
    [3, false, 1],
  ]);
  assert.match(verifyEvents[0].payload.stdout, /FAIL: 2 assertions failed/);
  assert.equal(events.at(-1).type, 'run.failed');
});

test('web: run without verifyCommand ends in failed VERIFICATION_REQUIRED (API is permissive; UI requires the field)', async (t) => {
  const workDir = makeTempDir(t, 'baton-web-work-');
  const { base } = await startServer(t, { workDir });
  const created = await postJson(base, '/api/runs', { goal: 'No verify', dir: workDir });
  assert.equal(created.status, 201);
  const { summary } = await collectSse(`${base}/api/runs/${created.data.runId}/events`);
  assert.equal(summary.status, 'failed');
  assert.equal(summary.error.code, 'VERIFICATION_REQUIRED');
});

test('web: live SSE stream + cancel stops a pending run; run.cancelled is terminal; actions rejected while active', async (t) => {
  const workDir = makeTempDir(t, 'baton-web-work-');
  const script = [{ type: 'text', text: 'never finishes', delayMs: 5000 }];
  const { base } = await startServer(t, { workDir, providerFactory: () => createScriptedProvider(script) });

  const created = await postJson(base, '/api/runs', {
    goal: 'Cancel me live',
    dir: workDir,
    verifyCommand: nodeCommand('process.exit(0)'),
  });
  assert.equal(created.status, 201);
  const runId = created.data.runId;

  let cancelResult = null;
  const started = Date.now();
  const { events, summary } = await collectSse(`${base}/api/runs/${runId}/events`, {
    onEvent: async ({ data }) => {
      if (data.type === 'step.started' && !cancelResult) {
        const res = await fetch(`${base}/api/runs/${runId}/cancel`, { method: 'POST' });
        cancelResult = { status: res.status, body: await res.json() };
      }
    },
  });
  const elapsed = Date.now() - started;

  assert.ok(cancelResult, 'cancel should have been triggered on step.started');
  assert.equal(cancelResult.status, 202);
  assert.equal(cancelResult.body.cancelled, true);
  assert.equal(summary.status, 'cancelled');
  assert.equal(summary.stopReason, 'cancelled');
  assert.equal(events.at(-1).type, 'run.cancelled');
  assert.ok(events.some((e) => e.type === 'step.started'));
  assert.ok(events.at(-2).type === 'workspace.changed');
  assert.ok(elapsed < 3000, `cancel should be prompt, took ${elapsed}ms`);

  // Cancelling a finished run is idempotent (200, cancelled:false).
  const secondCancel = await postJson(base, `/api/runs/${runId}/cancel`, {});
  assert.equal(secondCancel.status, 200);
  assert.equal(secondCancel.data.cancelled, false);
  assert.equal(secondCancel.data.status, 'cancelled');
});

test('web: SSE resume with Last-Event-ID / ?after only sends newer events; event frames carry id=seq', async (t) => {
  const workDir = makeTempDir(t, 'baton-web-work-');
  const script = [
    { type: 'tool_call', name: 'write_file', arguments: { path: 'a.txt', content: 'x' } },
    { type: 'text', text: 'done' },
  ];
  const { base } = await startServer(t, { workDir, providerFactory: () => createScriptedProvider(script) });
  const created = await postJson(base, '/api/runs', {
    goal: 'Resume test',
    dir: workDir,
    verifyCommand: nodeCommand('process.exit(0)'),
  });
  const runId = created.data.runId;
  const full = await collectSse(`${base}/api/runs/${runId}/events`);
  assert.equal(full.summary.status, 'succeeded');
  assert.ok(full.events.length >= 6);

  const resumed = await collectSse(`${base}/api/runs/${runId}/events`, { headers: { 'Last-Event-ID': '2' } });
  assert.equal(resumed.events[0].seq, 3);
  assert.equal(resumed.events.length, full.events.length - 2);
  assert.deepEqual(resumed.summary, full.summary);

  const afterQuery = await collectSse(`${base}/api/runs/${runId}/events?after=4`);
  assert.equal(afterQuery.events[0].seq, 5);
  assert.equal(afterQuery.events.length, full.events.length - 4);
  assert.deepEqual(afterQuery.summary, full.summary);

  // Event frame ids match seq (via raw SSE text).
  const res = await fetch(`${base}/api/runs/${runId}/events`);
  const text = await res.text();
  assert.match(text, /id: 1\ndata: \{/);
  assert.match(text, /event: summary\ndata: \{/);
});

test('web: history survives server restart (disk replay) and stale incomplete runs are marked incomplete', async (t) => {
  const dataDir = makeTempDir(t, 'baton-web-data-');
  const workDir = makeTempDir(t, 'baton-web-work-');
  const script = [
    { type: 'tool_call', name: 'write_file', arguments: { path: 'out.txt', content: 'persisted' } },
    { type: 'text', text: 'saved' },
  ];
  const first = await startServer(t, {
    dataDir,
    workDir,
    providerFactory: () => createScriptedProvider(script),
  });
  const created = await postJson(first.base, '/api/runs', {
    goal: 'Persist across restart',
    dir: workDir,
    verifyCommand: nodeCommand('process.exit(0)'),
  });
  const runId = created.data.runId;
  const firstSse = await collectSse(`${first.base}/api/runs/${runId}/events`);
  assert.equal(firstSse.summary.status, 'succeeded');
  await first.close();

  // New server process pointing at the same dataDir.
  const second = await startServer(t, {
    dataDir,
    workDir,
    providerFactory: () => createScriptedProvider([{ type: 'text', text: 'unused' }]),
  });
  const list = await (await fetch(`${second.base}/api/runs`)).json();
  assert.equal(list.runs.length, 1);
  assert.equal(list.runs[0].runId, runId);
  const detail = await (await fetch(`${second.base}/api/runs/${runId}`)).json();
  assert.deepEqual(detail, firstSse.summary);
  const replaySse = await collectSse(`${second.base}/api/runs/${runId}/events`);
  assert.equal(replaySse.events.length, firstSse.events.length);
  assert.deepEqual(replaySse.summary, firstSse.summary);
  const patch = await fetch(`${second.base}/api/runs/${runId}/patch`);
  assert.equal(patch.status, 200);
  assert.match(await patch.text(), /out\.txt/);

  // Stale non-terminal log written directly to disk (e.g. crashed process).
  const staleId = 'run_stale_incomplete';
  const staleDir = path.join(dataDir, 'runs', staleId);
  fs.mkdirSync(staleDir, { recursive: true });
  const log = new EventLog({ runId: staleId, filePath: path.join(staleDir, 'events.jsonl') });
  log.append('run.queued', { task: { goal: 'stale crashed run', inputs: [], context: {} }, budget: {}, provider: { name: 'p', model: 'm' } });
  log.append('run.started', {});
  log.append('step.started', { step: 1, actor: 'main' });
  fs.appendFileSync(path.join(staleDir, 'events.jsonl'), '{"v":1,"seq":4,"ts":"2026-12-29T10:00:00.000Z","type":"llm.resp', 'utf8');

  const staleDetail = await (await fetch(`${second.base}/api/runs/${staleId}`)).json();
  assert.equal(staleDetail.status, 'incomplete');
  assert.equal(staleDetail.lastState, 'running');
  const staleSse = await collectSse(`${second.base}/api/runs/${staleId}/events`);
  assert.equal(staleSse.events.length, 3);
  assert.equal(staleSse.summary.status, 'incomplete');
  const staleCancel = await postJson(second.base, `/api/runs/${staleId}/cancel`, {});
  assert.equal(staleCancel.status, 409);
});

test('web: API validation and error responses (400/404/405/503)', async (t) => {
  const workDir = makeTempDir(t, 'baton-web-work-');
  let factoryError = null;
  const { base } = await startServer(t, {
    workDir,
    providerFactory: () => {
      if (factoryError) throw factoryError;
      return createScriptedProvider([{ type: 'text', text: 'done' }]);
    },
  });

  assert.equal((await postJson(base, '/api/runs', { dir: workDir })).status, 400);
  assert.equal((await postJson(base, '/api/runs', { goal: 'x' })).status, 400);
  assert.equal((await postJson(base, '/api/runs', { goal: 'x', dir: path.join(workDir, 'missing') })).status, 400);
  assert.equal(
    (await postJson(base, '/api/runs', { goal: 'x', dir: workDir, budget: { maxSteps: -1 } })).status,
    400,
  );
  assert.equal(
    (await postJson(base, '/api/runs', { goal: 'x', dir: workDir, verifyCommand: '   ' })).status,
    400,
  );

  const badJsonRes = await fetch(`${base}/api/runs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"goal":',
  });
  assert.equal(badJsonRes.status, 400);

  factoryError = new Error('provider unavailable');
  const providerErr = await postJson(base, '/api/runs', { goal: 'x', dir: workDir, verifyCommand: 'echo ok' });
  assert.equal(providerErr.status, 503);
  assert.match(providerErr.data.error, /provider unavailable/);
  factoryError = null;

  assert.equal((await fetch(`${base}/api/runs/run_unknown`)).status, 404);
  assert.equal((await fetch(`${base}/api/runs/run_unknown/events`)).status, 404);
  assert.equal((await fetch(`${base}/api/runs/run_unknown/actions`)).status, 404);
  assert.equal((await fetch(`${base}/api/runs/run_unknown/patch`)).status, 404);
  assert.equal((await postJson(base, '/api/runs/run_unknown/cancel', {})).status, 404);
  assert.equal((await fetch(`${base}/api/runs/..%2Fbad`)).status, 400);
  assert.equal((await fetch(`${base}/api/unknown-route`)).status, 404);
});

test('web: closing the server aborts an active run and leaves a valid cancelled log', async (t) => {
  const workDir = makeTempDir(t, 'baton-web-work-');
  const dataDir = makeTempDir(t, 'baton-web-data-');
  const script = [{ type: 'text', text: 'hangs until server closes', delayMs: 5000 }];
  const srv = await startServer(t, {
    dataDir,
    workDir,
    providerFactory: () => createScriptedProvider(script),
  });
  const created = await postJson(srv.base, '/api/runs', {
    goal: 'Shutdown cancels',
    dir: workDir,
    verifyCommand: nodeCommand('process.exit(0)'),
  });
  assert.equal(created.status, 201);
  const runId = created.data.runId;
  // Wait until the run has started.
  let detail = null;
  for (let i = 0; i < 50; i += 1) {
    detail = await (await fetch(`${srv.base}/api/runs/${runId}`)).json().catch(() => null);
    if (detail && detail.stepsStarted >= 1) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.ok(detail && detail.status === 'incomplete');
  const started = Date.now();
  await srv.close();
  assert.ok(Date.now() - started < 4000);
  // An extra startServer registered on t.after is harmless; srv.close is idempotent.
  const logPath = path.join(dataDir, 'runs', runId, 'events.jsonl');
  const events = readEvents(logPath);
  const summary = replayEvents(events);
  assert.equal(summary.status, 'cancelled');
  assert.equal(events.at(-1).type, 'run.cancelled');
  assert.equal(events.at(-1).payload.reason, 'server-shutdown');
});

test('web roles/retry path: SSE exposes implementer/verifier steps, handoffs, retry rounds and UI copy; summary roles/handoffs match replay', async (t) => {
  const workDir = makeTempDir(t, 'baton-web-work-');
  const verifyCommand = nodeCommand(
    "const fs=require('fs');const c=fs.existsSync('fix.txt')?fs.readFileSync('fix.txt','utf8'):'';if(c!=='final')process.exit(1)",
  );
  const script = [
    { type: 'text', text: 'try 1' },
    { type: 'tool_call', name: 'write_file', arguments: { path: 'fix.txt', content: 'partial' } },
    { type: 'text', text: 'try 2' },
    { type: 'tool_call', name: 'write_file', arguments: { path: 'fix.txt', content: 'final' } },
    { type: 'text', text: 'try 3' },
  ];
  const { base, dataDir } = await startServer(t, {
    workDir,
    providerFactory: () => createScriptedProvider(script),
  });

  const created = await postJson(base, '/api/runs', { goal: '两轮验证失败后通过', dir: workDir, verifyCommand });
  assert.equal(created.status, 201);
  const { events, summary } = await collectSse(`${base}/api/runs/${created.data.runId}/events`);

  assert.equal(summary.status, 'succeeded');
  assert.equal(summary.finalText, 'try 3');
  assert.equal(summary.verifyAttempts, 3);
  assert.equal(summary.verified, true);
  assert.equal(summary.handoffs, 5);
  assert.equal(summary.maxVerifyRetries, 2);
  assert.deepEqual(summary.roles, { implementer: 'implementer', verifier: 'verifier' });
  assert.equal(summary.stepsStarted, 8);

  // Step actors alternate implementer/verifier; handoffs are explicit and ordered.
  const stepActors = events.filter((e) => e.type === 'step.started').map((e) => e.payload.actor);
  assert.deepEqual(stepActors, [
    'implementer',
    'verifier',
    'implementer',
    'implementer',
    'verifier',
    'implementer',
    'implementer',
    'verifier',
  ]);
  const handoffs = events.filter((e) => e.type === 'handoff').map((e) => e.payload);
  assert.equal(handoffs.length, 5);
  assert.deepEqual(handoffs.map((h) => [h.from, h.to, h.reason, h.attempt]), [
    ['implementer', 'verifier', 'verify', 1],
    ['verifier', 'implementer', 'verification_failed', 1],
    ['implementer', 'verifier', 'verify', 2],
    ['verifier', 'implementer', 'verification_failed', 2],
    ['implementer', 'verifier', 'verify', 3],
  ]);
  assert.deepEqual(
    events.filter((e) => e.type === 'verify.completed').map((e) => [e.payload.attempt, e.payload.ok, e.payload.actor]),
    [
      [1, false, 'verifier'],
      [2, false, 'verifier'],
      [3, true, 'verifier'],
    ],
  );

  // Detail endpoint + disk replay equal the SSE summary (roles/handoffs/maxVerifyRetries included).
  const detail = await (await fetch(`${base}/api/runs/${created.data.runId}`)).json();
  assert.deepEqual(detail, summary);
  const diskSummary = replayEvents(readEvents(path.join(dataDir, 'runs', created.data.runId, 'events.jsonl')));
  assert.deepEqual(diskSummary, summary);

  // UI copy knows the two roles, handoff and retry phrasing (and still avoids internal terms).
  const js = await (await fetch(`${base}/app.js`)).text();
  assert.match(js, /实现者/);
  assert.match(js, /验证者/);
  assert.match(js, /自动再试一次/);
  assert.match(js, /handoff/);
  assert.equal(/tokensUsed|inputTokens|outputTokens/.test(js), false);
  assert.equal(/API_KEY|AUTH_TOKEN/.test(js), false);

  // Custom roles passed through the API appear in the event actors/summary.
  const custom = await postJson(base, '/api/runs', {
    goal: '自定义角色',
    dir: workDir,
    verifyCommand: nodeCommand('process.exit(0)'),
    roles: { implementer: 'coder', verifier: 'tester' },
  });
  assert.equal(custom.status, 201);
  const customRun = await collectSse(`${base}/api/runs/${custom.data.runId}/events`);
  assert.equal(customRun.summary.status, 'succeeded');
  assert.deepEqual(customRun.summary.roles, { implementer: 'coder', verifier: 'tester' });
  const customHandoff = customRun.events.find((e) => e.type === 'handoff');
  assert.deepEqual(customHandoff.payload, { from: 'coder', to: 'tester', reason: 'verify', attempt: 1 });
});
