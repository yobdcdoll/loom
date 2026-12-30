/**
 * Minimal local Web server for the BATON C1 spike (zero dependencies).
 *
 * - Binds 127.0.0.1 by default; no auth (local desktop-style spike).
 * - UI is only a projection of the event stream: POST /api/runs starts a run,
 *   GET /api/runs/:id/events streams stored events + live events via SSE
 *   (reusing the transport framing in src/transport.js; supports Last-Event-ID
 *   / ?after=<seq> resume), terminal frames are followed by an `event: summary`.
 * - Actions after terminal (verify_rerun / export_patch / accept_diff /
 *   mark_done) go through POST /api/runs/:id/actions (src/actions.js).
 *
 * API:
 *   POST /api/runs                       { goal, dir, budget?, verify?, verifyCommand?, parentRunId? }
 *   GET  /api/runs                       -> { runs: [summary...] }
 *   GET  /api/runs/:id                   -> summary
 *   GET  /api/runs/:id/events            -> text/event-stream (SSE)
 *   POST /api/runs/:id/cancel
 *   GET  /api/runs/:id/actions           -> { runId, actions: [...] }
 *   POST /api/runs/:id/actions           { type, payload?, actor? } -> { action }
 *   GET  /api/runs/:id/patch             -> workspace.patch text/plain
 *   GET  /                                -> static UI (index.html / app.js / styles.css)
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { readEvents } from '../events.js';
import { replayEvents } from '../replay.js';
import { runTask, newRunId, DEFAULT_DATA_DIR } from '../runner.js';
import { createTask, normalizeBudget } from '../task.js';
import { isTerminalState } from '../run-state.js';
import { formatSseEvent, formatSseSummary, SSE_HEADERS } from '../transport.js';
import { performAction, readActions, runDirFor } from '../actions.js';

const PUBLIC_DIR = path.join(import.meta.dirname, 'public');
const MAX_BODY_BYTES = 1024 * 1024;
const HEARTBEAT_MS = 15_000;
const RUN_ID_RE = /^[A-Za-z0-9_-]+$/;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(res, status, body) {
  if (res.writableEnded) return;
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  res.end(text);
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) throw new HttpError(413, 'request body is too large');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (raw === '') return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'request body is not valid JSON');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'request body must be a JSON object');
  }
  return parsed;
}

function assertRunId(runId) {
  if (typeof runId !== 'string' || !RUN_ID_RE.test(runId)) {
    throw new HttpError(400, 'invalid run id');
  }
}

function eventsFileFor(dataDir, runId) {
  return path.join(runDirFor({ dataDir, runId }), 'events.jsonl');
}

function readDiskSummary(dataDir, runId) {
  try {
    const file = eventsFileFor(dataDir, runId);
    if (!fs.existsSync(file)) return null;
    const events = readEvents(file);
    if (events.length === 0) return null;
    return replayEvents(events);
  } catch {
    return null;
  }
}

function listDiskSummaries(dataDir) {
  const runsDir = path.join(dataDir, 'runs');
  let entries;
  try {
    entries = fs.readdirSync(runsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !RUN_ID_RE.test(entry.name)) continue;
    const summary = readDiskSummary(dataDir, entry.name);
    if (summary) out.push(summary);
  }
  out.sort((a, b) => String(b.queuedAt ?? b.startedAt ?? '').localeCompare(String(a.queuedAt ?? a.startedAt ?? '')));
  return out;
}

function createHub(runId) {
  const subscribers = new Set();
  const hub = {
    runId,
    events: [],
    subscribers,
    controller: new AbortController(),
    finished: false,
    summary: null,
    done: null,
    publish(event) {
      if (hub.finished) return;
      hub.events.push(event);
      for (const sub of [...subscribers]) {
        try {
          sub(event);
        } catch {
          /* subscriber errors never affect the run */
        }
      }
    },
    finishRun(summary) {
      if (hub.finished) return;
      hub.finished = true;
      hub.summary = summary;
      for (const sub of [...subscribers]) {
        try {
          sub({ summary });
        } catch {
          /* ignore */
        }
      }
      subscribers.clear();
    },
    subscribe(fn) {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
  };
  return hub;
}

function syntheticFailedSummary(runId, goal, err) {
  const ts = new Date().toISOString();
  return {
    runId,
    status: 'failed',
    lastState: 'failed',
    goal,
    inputs: [],
    context: {},
    budget: null,
    provider: null,
    verifyCommand: null,
    maxVerifyRetries: 2,
    roles: { implementer: 'implementer', verifier: 'verifier' },
    handoffs: 0,
    parentRunId: null,
    origin: 'web',
    workspace: null,
    workspaceChanged: null,
    stepsStarted: 0,
    stepsCompleted: 0,
    llmCalls: 0,
    toolCalls: 0,
    toolFailures: 0,
    verifyAttempts: 0,
    verified: null,
    baseline: null,
    verifyTestCounts: null,
    volatilePaths: [],
    volatileSampleMs: null,
    outsideChanges: [],
    inputTokens: 0,
    outputTokens: 0,
    tokensUsed: 0,
    finalText: null,
    error: {
      message: `internal error: ${err?.message ?? String(err)}`,
      name: 'InternalError',
      code: 'INTERNAL_ERROR',
      retryable: false,
    },
    stopReason: 'error',
    queuedAt: ts,
    startedAt: null,
    endedAt: ts,
    durationMs: null,
    clockAnomaly: false,
    unknownTypes: [],
  };
}

export function createWebServer({
  dataDir = DEFAULT_DATA_DIR,
  providerFactory,
  defaultBudget = {},
  toolTimeoutMs,
  publicDir = PUBLIC_DIR,
} = {}) {
  if (typeof providerFactory !== 'function') {
    throw new TypeError('createWebServer requires providerFactory (ctx) => LlmProvider');
  }
  const resolvedDataDir = path.resolve(dataDir);

  /** @type {Map<string, ReturnType<typeof createHub>>} */
  const runs = new Map();
  const sseResponses = new Set();
  let shutdownPromise = null;

  async function handleCreateRun(req, res) {
    const body = await readJsonBody(req);

    if (typeof body.goal !== 'string' || body.goal.trim() === '') {
      throw new HttpError(400, '请输入要完成的目标');
    }
    if (typeof body.dir !== 'string' || body.dir.trim() === '') {
      throw new HttpError(400, '请输入本地目录路径');
    }
    const dir = path.resolve(body.dir);
    let stat;
    try {
      stat = fs.statSync(dir);
    } catch {
      throw new HttpError(400, `目录不存在：${dir}`);
    }
    if (!stat.isDirectory()) throw new HttpError(400, `不是目录：${dir}`);

    let budget;
    try {
      budget = normalizeBudget({ ...defaultBudget, ...(body.budget && typeof body.budget === 'object' ? body.budget : {}) });
    } catch (err) {
      throw new HttpError(400, `预算设置无效：${err.message}`);
    }

    let verify;
    try {
      if (body.verifyCommand !== undefined) {
        if (typeof body.verifyCommand !== 'string' || body.verifyCommand.trim() === '') {
          throw new Error('验证命令不能为空');
        }
        verify = { command: body.verifyCommand };
      } else if (body.verify !== undefined) {
        verify = body.verify;
      }
      // Validate task shape up front (missing verify is allowed here: the run
      // will end in run.failed VERIFICATION_REQUIRED per contract).
      createTask({ goal: body.goal, inputs: [dir], context: {}, verify, roles: body.roles });
    } catch (err) {
      throw new HttpError(400, `任务参数无效：${err.message}`);
    }

    let runId = newRunId();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (!fs.existsSync(path.join(resolvedDataDir, 'runs', runId))) break;
      runId = newRunId();
    }

    let provider;
    try {
      provider = providerFactory({ runId, goal: body.goal, dir });
      if (!provider || typeof provider.complete !== 'function') {
        throw new Error('provider factory did not return a provider');
      }
    } catch (err) {
      throw new HttpError(503, `无法准备模型服务：${err?.message ?? String(err)}`);
    }

    const hub = createHub(runId);
    runs.set(runId, hub);

    const origin =
      typeof body.origin === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(body.origin) ? body.origin : 'web';
    const taskPromise = runTask({
      runId,
      goal: body.goal,
      inputs: [dir],
      context: {},
      verify,
      roles: body.roles,
      budget,
      provider,
      dataDir: resolvedDataDir,
      toolContext: { dir },
      toolTimeoutMs,
      signal: hub.controller.signal,
      origin,
      parentRunId: typeof body.parentRunId === 'string' && body.parentRunId ? body.parentRunId : null,
      transport: {
        publish: (event) => hub.publish(event),
        finish: (summary) => hub.finishRun(summary),
      },
    })
      .then((result) => result)
      .catch((err) => {
        if (!hub.finished) {
          hub.finishRun(syntheticFailedSummary(runId, body.goal, err));
        }
      });
    hub.done = taskPromise;

    sendJson(res, 201, {
      runId,
      status: hub.finished && hub.summary ? hub.summary.status : 'running',
    });
  }

  function handleRunEvents(req, res, url, runId) {
    assertRunId(runId);
    const hub = runs.get(runId);
    const file = eventsFileFor(resolvedDataDir, runId);
    const hasFile = fs.existsSync(file);
    if (!hub && !hasFile) throw new HttpError(404, '未找到这个任务');

    let afterSeq = 0;
    const headerLast = req.headers['last-event-id'];
    const rawAfter = (Array.isArray(headerLast) ? headerLast[0] : headerLast) ?? url.searchParams.get('after');
    if (rawAfter !== undefined && rawAfter !== null && /^\d+$/.test(String(rawAfter).trim())) {
      afterSeq = Number(rawAfter);
    }

    res.writeHead(200, SSE_HEADERS);
    res.flushHeaders?.();

    let closed = false;
    let unsubscribe = null;
    let heartbeat = null;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (heartbeat) clearInterval(heartbeat);
      if (unsubscribe) unsubscribe();
      sseResponses.delete(res);
    };
    const sendEvent = (event) => {
      if (closed || res.writableEnded) return;
      res.write(formatSseEvent(event));
    };
    const sendSummaryAndEnd = (summary) => {
      if (closed || res.writableEnded) return;
      res.write(formatSseSummary(summary));
      cleanup();
      res.end();
    };

    sseResponses.add(res);
    req.on('close', cleanup);
    res.on('error', cleanup);

    let events;
    if (hub) {
      events = hub.events;
    } else {
      try {
        events = readEvents(file);
      } catch (err) {
        cleanup();
        res.end();
        return;
      }
    }

    for (const event of events) {
      if (event.seq > afterSeq) sendEvent(event);
    }

    if (hub) {
      if (hub.finished) {
        sendSummaryAndEnd(hub.summary ?? replayEvents(events));
        return;
      }
      unsubscribe = hub.subscribe((item) => {
        if (closed) return;
        if (item.summary) sendSummaryAndEnd(item.summary);
        else sendEvent(item);
      });
      heartbeat = setInterval(() => {
        if (!closed && !res.writableEnded) res.write(': ping\n\n');
      }, HEARTBEAT_MS);
      heartbeat.unref?.();
      return;
    }

    // Historical run from disk (server restart / another process): replay
    // stored events, then send the replayed summary and end the stream.
    if (events.length === 0) {
      cleanup();
      res.end();
      return;
    }
    let summary;
    try {
      summary = replayEvents(events);
    } catch {
      cleanup();
      res.end();
      return;
    }
    sendSummaryAndEnd(summary);
  }

  async function handleAction(req, res, runId) {
    assertRunId(runId);
    if (!fs.existsSync(eventsFileFor(resolvedDataDir, runId))) {
      throw new HttpError(404, '未找到这个任务');
    }
    const body = await readJsonBody(req);
    if (typeof body.type !== 'string' || body.type === '') {
      throw new HttpError(400, '缺少 action type');
    }
    try {
      const record = await performAction({
        dataDir: resolvedDataDir,
        runId,
        type: body.type,
        payload: body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload) ? body.payload : {},
        actor: typeof body.actor === 'string' && body.actor ? body.actor : 'user',
      });
      sendJson(res, 201, { action: record });
    } catch (err) {
      if (err && err.code === 'RUN_NOT_FOUND') throw new HttpError(404, err.message);
      if (err && err.code === 'INVALID_ACTION_TYPE') throw new HttpError(400, err.message);
      if (err && ['RUN_NOT_TERMINAL', 'NO_PATCH', 'VERIFICATION_REQUIRED', 'WORKSPACE_REQUIRED'].includes(err.code)) {
        throw new HttpError(409, err.message);
      }
      throw err;
    }
  }

  function serveStatic(res, pathname) {
    const fileName = pathname === '/' ? 'index.html' : pathname.slice(1);
    if (!/^[A-Za-z0-9_.-]+$/.test(fileName) || fileName.includes('..')) {
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    const full = path.join(publicDir, fileName);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    const ext = path.extname(fileName).toLowerCase();
    const body = fs.readFileSync(full);
    res.writeHead(200, {
      'content-type': MIME[ext] ?? 'application/octet-stream',
      'content-length': body.length,
      'cache-control': 'no-store',
    });
    res.end(body);
  }

  async function handleRequest(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const pathname = url.pathname;
    const method = req.method ?? 'GET';

    if (pathname === '/api/health' && method === 'GET') {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === '/api/runs' && method === 'POST') {
      await handleCreateRun(req, res);
      return;
    }
    if (pathname === '/api/runs' && method === 'GET') {
      sendJson(res, 200, { runs: listDiskSummaries(resolvedDataDir) });
      return;
    }

    const runMatch = /^\/api\/runs\/([^/]+)(?:\/(events|cancel|actions|patch))?$/.exec(pathname);
    if (runMatch) {
      const runId = decodeURIComponent(runMatch[1]);
      const sub = runMatch[2] ?? null;
      assertRunId(runId);

      if (sub === null && method === 'GET') {
        let summary = readDiskSummary(resolvedDataDir, runId);
        if (!summary) {
          const hub = runs.get(runId);
          if (hub && hub.summary) summary = hub.summary;
        }
        if (!summary) throw new HttpError(404, '未找到这个任务');
        sendJson(res, 200, summary);
        return;
      }

      if (sub === 'events' && method === 'GET') {
        handleRunEvents(req, res, url, runId);
        return;
      }

      if (sub === 'cancel' && method === 'POST') {
        const hub = runs.get(runId);
        if (hub) {
          if (hub.finished) {
            sendJson(res, 200, { runId, status: hub.summary?.status ?? 'finished', cancelled: false });
          } else {
            hub.controller.abort('user-cancelled');
            sendJson(res, 202, { runId, status: 'cancelling', cancelled: true });
          }
          return;
        }
        const summary = readDiskSummary(resolvedDataDir, runId);
        if (!summary) throw new HttpError(404, '未找到这个任务');
        if (isTerminalState(summary.status)) {
          sendJson(res, 200, { runId, status: summary.status, cancelled: false });
        } else {
          throw new HttpError(409, '这个任务已经不在运行中');
        }
        return;
      }

      if (sub === 'actions' && method === 'GET') {
        if (!fs.existsSync(eventsFileFor(resolvedDataDir, runId))) {
          throw new HttpError(404, '未找到这个任务');
        }
        sendJson(res, 200, { runId, actions: readActions({ dataDir: resolvedDataDir, runId }) });
        return;
      }

      if (sub === 'actions' && method === 'POST') {
        await handleAction(req, res, runId);
        return;
      }

      if (sub === 'patch' && method === 'GET') {
        if (!fs.existsSync(eventsFileFor(resolvedDataDir, runId))) {
          throw new HttpError(404, '未找到这个任务');
        }
        const patchPath = path.join(runDirFor({ dataDir: resolvedDataDir, runId }), 'workspace.patch');
        if (!fs.existsSync(patchPath)) throw new HttpError(404, '这个任务没有改动文件');
        const text = fs.readFileSync(patchPath, 'utf8');
        res.writeHead(200, {
          'content-type': 'text/plain; charset=utf-8',
          'content-length': Buffer.byteLength(text),
          'cache-control': 'no-store',
        });
        res.end(text);
        return;
      }

      throw new HttpError(405, 'method not allowed');
    }

    if (method === 'GET' && (pathname === '/' || pathname === '/index.html' || pathname === '/app.js' || pathname === '/styles.css')) {
      serveStatic(res, pathname);
      return;
    }
    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }

    throw new HttpError(404, 'not found');
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      if (res.headersSent) {
        try {
          res.end();
        } catch {
          /* ignore */
        }
        return;
      }
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.message });
      } else {
        sendJson(res, 500, { error: `internal error: ${err?.message ?? String(err)}` });
      }
    });
  });

  async function shutdown() {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      const closePromise = server.listening
        ? new Promise((resolve) => {
            server.close(() => resolve());
          })
        : Promise.resolve();

      for (const hub of runs.values()) {
        if (!hub.finished) hub.controller.abort('server-shutdown');
      }
      for (const sse of [...sseResponses]) {
        try {
          sse.end();
        } catch {
          /* ignore */
        }
      }
      sseResponses.clear();
      server.closeAllConnections?.();

      const dones = [...runs.values()].map((h) => h.done).filter(Boolean);
      await Promise.allSettled(dones);
      await closePromise;
    })();
    return shutdownPromise;
  }

  return { server, shutdown, dataDir: resolvedDataDir };
}

export async function startWebServer({ host = '127.0.0.1', port = 3717, ...options } = {}) {
  const app = createWebServer(options);
  await new Promise((resolve, reject) => {
    const onError = (err) => {
      app.server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      app.server.removeListener('error', onError);
      resolve();
    };
    app.server.once('error', onError);
    app.server.once('listening', onListening);
    app.server.listen(port, host);
  });
  const address = app.server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  const urlHost = host.includes(':') ? `[${host}]` : host;
  return {
    server: app.server,
    url: `http://${urlHost}:${actualPort}`,
    host,
    port: actualPort,
    dataDir: app.dataDir,
    close: () => app.shutdown(),
  };
}
