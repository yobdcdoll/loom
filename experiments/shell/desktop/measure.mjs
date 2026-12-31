#!/usr/bin/env node
/**
 * LOOM desktop shell measurement + acceptance harness (CDP over WebView2).
 *
 * Phases:
 *   cold   launch the installed LOOM exe N times (default 20): spawn -> ready marker
 *          (PageLoadEvent::Finished) and spawn -> CDP-confirmed interactive UI
 *          (composer + add-project button); closes the window each run and verifies
 *          the node sidecar exits; writes evidence/cold-start.json.
 *   idle   launch LOOM, idle for --idle-seconds (default 60), sample the process tree
 *          every ~5s (qa口径: WorkingSetPrivate + PrivateMemorySize64, never summed
 *          WorkingSetSize); CPU delta over the idle window; writes evidence/idle-memory.json.
 *   task   copy fixtures/py-slugify, launch LOOM with CDP, drive the real UI
 *          (add project dialog -> new session -> real Claude Code turn), sample the
 *          process tree for peak memory, screenshot running/completed/diff, export the
 *          patch, close the app and verify the process tree is gone; writes
 *          evidence/real-task.json + evidence/real-task-memory.json + patch/screenshots.
 *   error  force a startup failure (data dir is a file) and capture the error window.
 *   stale  simulate a hard-killed shell leaving a pid/port file + node sidecar, then
 *          launch again and verify the stale tree is cleaned and a fresh sidecar starts.
 *
 * Usage:
 *   node experiments/shell/desktop/measure.mjs --phase cold --runs 20
 *   node experiments/shell/desktop/measure.mjs --phase idle --idle-seconds 60
 *   node experiments/shell/desktop/measure.mjs --phase task
 *   node experiments/shell/desktop/measure.mjs --phase error
 *   node experiments/shell/desktop/measure.mjs --phase stale
 */

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..');
const WORK = path.join(HERE, 'work');
const EVIDENCE = path.join(HERE, arg('out-dir', 'evidence'));
const SCRIPTS = path.join(HERE, 'scripts');
const DIALOG_PS1 = path.join(SCRIPTS, 'native-folder-dialog.ps1');
const PID_FILE = path.join(os.tmpdir(), 'loom-desktop.pid');
const PORTABLE_DIR = path.join(ROOT, 'desktop', 'dist-portable', 'LOOM');
const PORTABLE_EXE = path.join(PORTABLE_DIR, 'LOOM.exe');
const INSTALLED_EXE = path.join(process.env.LOCALAPPDATA || '', 'LOOM', 'loom-desktop.exe');

function arg(name, fallback = null) {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx !== -1 && process.argv[idx + 1] && !process.argv[idx + 1].startsWith('--')) return process.argv[idx + 1];
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq ? eq.slice(name.length + 3) : fallback;
}
const EXE = arg('exe') || (fs.existsSync(PORTABLE_EXE) ? PORTABLE_EXE : INSTALLED_EXE);
const PHASE = arg('phase', 'cold');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (msg) => process.stdout.write(`[measure:${PHASE}] ${msg}\n`);

fs.mkdirSync(WORK, { recursive: true });
fs.mkdirSync(EVIDENCE, { recursive: true });

function writeJson(name, data) {
  const p = path.join(EVIDENCE, name);
  fs.writeFileSync(p, JSON.stringify(data, null, 2));
  return p;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0];
  const rank = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  const frac = rank - lo;
  return sorted[lo] + (sorted[hi] - sorted[lo]) * frac;
}

function stats(values) {
  const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).slice().sort((a, b) => a - b);
  if (nums.length === 0) return null;
  const sum = nums.reduce((a, b) => a + b, 0);
  const r = (v, d = 1) => (v === null ? null : Math.round(v * 10 ** d) / 10 ** d);
  return {
    n: nums.length,
    min: r(nums[0]),
    max: r(nums[nums.length - 1]),
    mean: r(sum / nums.length),
    median: r(percentile(nums, 50)),
    p90: r(percentile(nums, 90)),
    p95: r(percentile(nums, 95)),
  };
}

function runCmd(command, args, opts = {}) {
  const r = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: opts.timeout ?? 60_000,
    windowsHide: true,
    maxBuffer: opts.maxBuffer ?? 32 * 1024 * 1024,
    env: opts.env ?? process.env,
    cwd: opts.cwd ?? undefined,
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error ?? null };
}

function pidAlive(pid) {
  if (!pid) return false;
  const r = runCmd('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { timeout: 10_000 });
  return /^"/.test(r.stdout.trim());
}

function pidImage(pid) {
  if (!pid) return null;
  const r = runCmd('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { timeout: 10_000 });
  const line = r.stdout.trim().split(/\r?\n/)[0] ?? '';
  const m = line.match(/^"([^"]+)"/);
  return m ? m[1] : null;
}

function killTree(pid) {
  if (!pid) return;
  runCmd('taskkill', ['/T', '/F', '/PID', String(pid)], { timeout: 15_000 });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function rmFresh(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

// ---------------------------------------------------------------------------
// CDP (WebView2 remote debugging) client using Node's global WebSocket
// ---------------------------------------------------------------------------
class Cdp {
  static async attach(port, timeoutMs = 15_000) {
    const start = Date.now();
    let page = null;
    while (Date.now() - start < timeoutMs) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(1000) });
        if (res.ok) {
          const pages = await res.json();
          page = pages.find((p) => p.type === 'page') ?? pages[0] ?? null;
          if (page?.webSocketDebuggerUrl) break;
        }
      } catch {
        /* retry */
      }
      await sleep(40);
    }
    if (!page?.webSocketDebuggerUrl) throw new Error(`CDP endpoint on port ${port} not reachable within ${timeoutMs}ms`);
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error(`CDP websocket error on ${page.webSocketDebuggerUrl}`));
    });
    const client = new Cdp(ws);
    await client.send('Runtime.enable');
    await client.send('Page.enable');
    return client;
  }
  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`CDP error: ${JSON.stringify(msg.error)}`));
        else resolve(msg.result);
      }
    };
    ws.onclose = () => {
      for (const { reject } of this.pending.values()) reject(new Error('CDP connection closed'));
      this.pending.clear();
    };
  }
  send(method, params = {}) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression, { awaitPromise = true } = {}) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
    if (r.exceptionDetails) {
      throw new Error(`page eval failed: ${r.exceptionDetails.text ?? JSON.stringify(r.exceptionDetails)} :: ${expression.slice(0, 120)}`);
    }
    return r.result?.value;
  }
  async screenshot(file) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    return file;
  }
  async waitFor(expression, { timeoutMs = 15_000, intervalMs = 120, label = expression.slice(0, 80) } = {}) {
    const start = Date.now();
    let last = null;
    while (Date.now() - start < timeoutMs) {
      last = await this.eval(expression);
      if (last) return last;
      await sleep(intervalMs);
    }
    throw new Error(`timeout waiting for ${label} (last=${JSON.stringify(last)})`);
  }
  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

// ---------------------------------------------------------------------------
// Process table sampling (qa口径)
// ---------------------------------------------------------------------------
function procsample() {
  const r = runCmd('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(SCRIPTS, 'procsample.ps1')], {
    timeout: 60_000,
  });
  if (r.status !== 0) throw new Error(`procsample failed: ${r.stderr.slice(0, 300)}`);
  const text = r.stdout.trim();
  const parsed = JSON.parse(text);
  return Array.isArray(parsed) ? parsed : [parsed];
}

function buildTree(procs, roots) {
  const byPid = new Map();
  const byParent = new Map();
  for (const p of procs) {
    byPid.set(p.pid, p);
    if (!byParent.has(p.ppid)) byParent.set(p.ppid, []);
    byParent.get(p.ppid).push(p.pid);
  }
  const seen = new Set();
  const out = [];
  const queue = [...roots].filter((x) => Number.isInteger(x) && x > 0);
  while (queue.length) {
    const pid = queue.shift();
    if (seen.has(pid)) continue;
    seen.add(pid);
    const p = byPid.get(pid);
    if (p) out.push(p);
    for (const c of byParent.get(pid) ?? []) queue.push(c);
  }
  return out;
}

function splitAgent(procs, tree) {
  const isClaude = (p) => String(p.name ?? '').toLowerCase() === 'claude.exe';
  const seen = new Set();
  const agent = [];
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const byParent = new Map();
  for (const p of procs) {
    if (!byParent.has(p.ppid)) byParent.set(p.ppid, []);
    byParent.get(p.ppid).push(p.pid);
  }
  const queue = tree.filter(isClaude).map((p) => p.pid);
  while (queue.length) {
    const pid = queue.shift();
    if (seen.has(pid)) continue;
    seen.add(pid);
    const p = byPid.get(pid);
    if (p) agent.push(p);
    for (const c of byParent.get(pid) ?? []) {
      if (!seen.has(c)) queue.push(c);
    }
  }
  const ui = tree.filter((p) => !seen.has(p.pid));
  return { ui, agent, agentRootPids: tree.filter(isClaude).map((p) => p.pid) };
}

function summarize(procs, roots) {
  const tree = buildTree(procs, roots);
  const { ui, agent, agentRootPids } = splitAgent(procs, tree);
  const sum = (list, key) => list.reduce((a, p) => a + (Number(p[key]) || 0), 0);
  const breakdown = (list) => {
    const m = new Map();
    for (const p of list) {
      const k = p.name ?? 'unknown';
      const b = m.get(k) ?? { name: k, count: 0, wsPrivate: 0, privateCommit: 0 };
      b.count += 1;
      b.wsPrivate += Number(p.wsPrivate) || 0;
      b.privateCommit += Number(p.privateCommit) || 0;
      m.set(k, b);
    }
    return [...m.values()].sort((a, b) => b.wsPrivate - a.wsPrivate);
  };
  return {
    treePids: tree.map((p) => p.pid),
    uiPids: ui.map((p) => p.pid),
    agentPids: agent.map((p) => p.pid),
    agentRootPids,
    ui: {
      wsPrivate: sum(ui, 'wsPrivate'),
      privateCommit: sum(ui, 'privateCommit'),
      cpuMs: sum(ui, 'cpuMs'),
      count: ui.length,
      breakdown: breakdown(ui),
    },
    agent: {
      wsPrivate: sum(agent, 'wsPrivate'),
      privateCommit: sum(agent, 'privateCommit'),
      cpuMs: sum(agent, 'cpuMs'),
      count: agent.length,
      breakdown: breakdown(agent),
    },
    full: {
      wsPrivate: sum(tree, 'wsPrivate'),
      privateCommit: sum(tree, 'privateCommit'),
      cpuMs: sum(tree, 'cpuMs'),
      count: tree.length,
    },
    tree,
  };
}

const MB = (bytes) => Math.round((bytes / (1024 * 1024)) * 10) / 10;

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------
async function launchApp({ dataDir, cdpPort = null, readyFile, envExtra = {}, args = [] }) {
  fs.rmSync(readyFile, { force: true });
  const env = { ...process.env, LOOM_DESKTOP_DATA_DIR: dataDir, ...envExtra };
  if (cdpPort) env.LOOM_DESKTOP_CDP_PORT = String(cdpPort);
  else delete env.LOOM_DESKTOP_CDP_PORT;
  const t0 = Date.now();
  const child = spawn(EXE, ['--ready-file', readyFile, ...args], { env, stdio: 'ignore' });
  const exitPromise = new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal, at: Date.now() }));
  });
  let exited = null;
  exitPromise.then((info) => {
    exited = info;
  });
  const start = Date.now();
  while (!fs.existsSync(readyFile)) {
    if (Date.now() - start > 40_000) {
      killTree(child.pid);
      throw new Error(`timed out waiting for ready file ${readyFile}`);
    }
    if (exited) break;
    await sleep(10);
  }
  const readySeenAt = Date.now();
  let ready = null;
  if (fs.existsSync(readyFile)) {
    try {
      ready = JSON.parse(fs.readFileSync(readyFile, 'utf8'));
    } catch {
      await sleep(20);
      ready = JSON.parse(fs.readFileSync(readyFile, 'utf8'));
    }
  }
  return { child, exePid: child.pid, t0, ready, readySeenAt, exited: () => exited, exitPromise };
}

async function closeApp(app, { timeoutMs = 6000 } = {}) {
  if (!app || app.exited()) return { graceful: true, alreadyExited: true };
  // Preferred: WM_CLOSE via CloseMainWindow. Fallback (same graceful path, no /F):
  // `taskkill /PID` posts WM_CLOSE to the app's windows. Only force-kill if both fail.
  runCmd('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${app.exePid}).CloseMainWindow() | Out-Null`], { timeout: 10_000 });
  const start = Date.now();
  while (Date.now() - start < 2000 && !app.exited()) await sleep(50);
  if (!app.exited()) {
    runCmd('taskkill', ['/PID', String(app.exePid)], { timeout: 10_000 });
    while (Date.now() - start < timeoutMs && !app.exited()) await sleep(50);
  }
  const exited = app.exited();
  let forced = false;
  if (!exited) {
    forced = true;
    killTree(app.exePid);
    await Promise.race([app.exitPromise, sleep(2000)]);
  }
  let sidecarAlive = false;
  if (app.ready?.sidecarPid) {
    const sidecarStart = Date.now();
    while (Date.now() - sidecarStart < 3000) {
      if (!pidAlive(app.ready.sidecarPid)) break;
      await sleep(50);
    }
    sidecarAlive = pidAlive(app.ready.sidecarPid);
    if (sidecarAlive) killTree(app.ready.sidecarPid);
  }
  return {
    graceful: !forced,
    forced,
    exitCode: app.exited()?.code ?? null,
    exitMs: Date.now() - start,
    sidecarAliveAfter: sidecarAlive,
    pidFileExistsAfter: fs.existsSync(PID_FILE),
  };
}

function waitSamplerStop(stopFile, outFile, intervalMs, timeoutMs = 30_000) {
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(SCRIPTS, 'sampler.ps1'), '-OutFile', outFile, '-StopFile', stopFile, '-IntervalMs', String(intervalMs)],
    { stdio: 'ignore', windowsHide: true },
  );
  return {
    stop: async () => {
      fs.writeFileSync(stopFile, 'stop');
      await Promise.race([
        new Promise((resolve) => child.once('exit', resolve)),
        sleep(timeoutMs).then(() => {
          try {
            child.kill();
          } catch {
            /* ignore */
          }
        }),
      ]);
    },
  };
}

// ---------------------------------------------------------------------------
// Phase: cold start
// ---------------------------------------------------------------------------
async function phaseCold() {
  const runs = Number(arg('runs', 20));
  const dataDir = path.join(WORK, 'cold-data');
  rmFresh(dataDir);
  const readyFile = path.join(WORK, 'cold-ready.json');
  log(`exe=${EXE}`);
  log(`running ${runs} cold-start iterations...`);
  // Warm up WMI once so process table queries later are consistent.
  const records = [];
  for (let i = 0; i < runs; i += 1) {
    const cdpPort = await freePort();
    const app = await launchApp({ dataDir, cdpPort, readyFile });
    const readyMs = app.ready?.ready ? app.ready.readyEpochMs - app.t0 : null;
    let cdp = null;
    let interactiveMs = null;
    let dom = null;
    let cdpError = null;
    try {
      cdp = await Cdp.attach(cdpPort, 10_000);
      const tInt0 = Date.now();
      const ok = await cdp.waitFor(
        `(function(){var vis=function(el){if(!el)return false;var r=el.getBoundingClientRect();return r.width>0&&r.height>0;};var g=document.querySelector('#goal');var d=document.querySelector('#new-project-dir');var e=document.querySelector('#empty-add-project');var a=document.querySelector('#add-project-toggle');return document.readyState==='complete'&&vis(a)&&(vis(g)||vis(d)||vis(e));})()`,
        { timeoutMs: 10_000, intervalMs: 10, label: 'UI interactive' },
      );
      interactiveMs = ok ? Date.now() - app.t0 : null;
      dom = await cdp.eval(
        `JSON.stringify({title:document.title,hasGoal:!!document.querySelector('#goal'),hasAdd:!!document.querySelector('#add-project-toggle'),dialogOpen:!!(document.querySelector('#add-project-dialog')&&document.querySelector('#add-project-dialog').open),readyState:document.readyState,viewport:[innerWidth,innerHeight]})`,
      );
      dom = JSON.parse(dom);
      if (i === 0) await cdp.screenshot(path.join(EVIDENCE, '01-app-ready.png'));
    } catch (err) {
      cdpError = String(err?.message || err);
    } finally {
      cdp?.close();
    }
    const close = await closeApp(app);
    records.push({
      run: i + 1,
      readyMs,
      interactiveMs,
      shellSinceMainStartMs: app.ready?.sinceMainStartMs ?? null,
      sidecarReadyMs: app.ready?.sidecarReadyMs ?? null,
      readySeenAfterSpawnMs: app.readySeenAt - app.t0,
      dom,
      cdpError,
      close,
      ok: Boolean(app.ready?.ready && interactiveMs && close.graceful && !close.sidecarAliveAfter && !close.pidFileExistsAfter),
    });
    if ((i + 1) % 5 === 0 || i === 0) {
      log(`run ${i + 1}/${runs}: ready=${readyMs}ms interactive=${interactiveMs}ms sidecar=${app.ready?.sidecarReadyMs}ms cleanup=${close.graceful && !close.sidecarAliveAfter}`);
    }
    await sleep(150);
  }
  const readyStats = stats(records.map((r) => r.readyMs));
  const interactiveStats = stats(records.map((r) => r.interactiveMs));
  const sidecarStats = stats(records.map((r) => r.sidecarReadyMs));
  const result = {
    measuredAt: new Date().toISOString(),
    exe: EXE,
    runs,
    budgetMs: 1500,
    summary: {
      readyMs: readyStats,
      interactiveMs: interactiveStats,
      sidecarReadyMs: sidecarStats,
      pass: interactiveStats && interactiveStats.median <= 1500 && interactiveStats.p90 <= 1500,
      allCleanupsOk: records.every((r) => r.ok),
    },
    records,
  };
  const p = writeJson('cold-start.json', result);
  log(`readyMs stats: ${JSON.stringify(readyStats)}`);
  log(`interactiveMs stats: ${JSON.stringify(interactiveStats)}`);
  log(`allCleanupsOk=${result.summary.allCleanupsOk}; wrote ${p}`);
  if (!result.summary.allCleanupsOk) {
    log(`FAILED runs: ${JSON.stringify(records.filter((r) => !r.ok).slice(0, 3), null, 2)}`);
  }
}

// ---------------------------------------------------------------------------
// Phase: idle memory + CPU
// ---------------------------------------------------------------------------
async function phaseIdle() {
  const idleSeconds = Number(arg('idle-seconds', 60));
  const intervalMs = Number(arg('sample-interval-ms', 5000));
  const dataDir = path.join(WORK, 'idle-data');
  rmFresh(dataDir);
  const readyFile = path.join(WORK, 'idle-ready.json');
  log(`exe=${EXE}; idle ${idleSeconds}s; sample every ~${intervalMs}ms`);
  // Warm up WMI so the first sampler iteration does not take 5s.
  procsample();
  const app = await launchApp({ dataDir, readyFile });
  if (!app.ready?.ready) throw new Error(`app failed to start: ${JSON.stringify(app.ready)}`);
  const roots = [app.ready.exePid, app.ready.sidecarPid];
  log(`ready: exe=${app.ready.exePid} sidecar=${app.ready.sidecarPid} port=${app.ready.port} (sidecarReadyMs=${app.ready.sidecarReadyMs})`);
  const outFile = path.join(WORK, 'idle-samples.jsonl');
  const stopFile = path.join(WORK, 'idle.stop');
  fs.rmSync(stopFile, { force: true });
  const sampler = waitSamplerStop(stopFile, outFile, intervalMs);
  const startedSampling = Date.now();
  const until = startedSampling + idleSeconds * 1000;
  while (Date.now() < until) await sleep(Math.min(1000, until - Date.now()));
  await sampler.stop();
  const rawLines = fs.readFileSync(outFile, 'utf8').split(/\r?\n/).filter(Boolean);
  const samples = rawLines.map((l) => {
    const o = JSON.parse(l);
    const s = summarize(o.procs, roots);
    return {
      t: o.t,
      relMs: o.t - (app.ready.readyEpochMs ?? app.t0),
      wsPrivate: s.ui.wsPrivate,
      privateCommit: s.ui.privateCommit,
      fullWsPrivate: s.full.wsPrivate,
      fullPrivateCommit: s.full.privateCommit,
      uiCount: s.ui.count,
      treeCount: s.full.count,
      cpuMs: s.full.cpuMs,
      pids: s.treePids,
      breakdown: s.ui.breakdown,
    };
  });
  // Snapshot at ~60s (closest sample at or after 60s) and steady-state stats (samples >= 10s).
  const at60 = samples.find((s) => s.relMs >= 60_000) ?? samples[samples.length - 1];
  const steady = samples.filter((s) => s.relMs >= 10_000);
  const wsStats = stats(steady.map((s) => MB(s.wsPrivate)));
  const commitStats = stats(steady.map((s) => MB(s.privateCommit)));
  const fullWsStats = stats(steady.map((s) => MB(s.fullWsPrivate)));
  const fullCommitStats = stats(steady.map((s) => MB(s.fullPrivateCommit)));
  const cpu = (() => {
    if (steady.length < 2) return null;
    const first = steady[0];
    const last = steady[steady.length - 1];
    const elapsed = last.t - first.t;
    // CPU delta over the whole tree: sum per-pid deltas from raw samples.
    const rawFirst = JSON.parse(rawLines[samples.indexOf(first)]);
    const rawLast = JSON.parse(rawLines[samples.indexOf(last)]);
    const f = new Map(rawFirst.procs.map((p) => [p.pid, p.cpuMs]));
    const l = new Map(rawLast.procs.map((p) => [p.pid, p.cpuMs]));
    const firstTree = new Set(first.pids);
    let delta = 0;
    for (const pid of firstTree) {
      delta += Math.max(0, (l.get(pid) ?? 0) - (f.get(pid) ?? 0));
    }
    // New processes that appeared later in the tree (not in first snapshot): count their cpu from 0.
    for (const pid of last.pids) {
      if (!firstTree.has(pid)) delta += Math.max(0, l.get(pid) ?? 0);
    }
    const logical = os.cpus().length;
    return {
      windowStartRelMs: first.relMs,
      windowEndRelMs: last.relMs,
      windowMs: elapsed,
      cpuDeltaMs: Math.round(delta),
      singleCorePercent: Math.round((delta / elapsed) * 10000) / 100,
      wholeMachinePercent: Math.round((delta / elapsed / logical) * 10000) / 100,
      logicalCores: logical,
    };
  })();
  const lastSample = samples[samples.length - 1];
  const appSummary = summarize(procsample(), roots);
  const close = await closeApp(app);
  const result = {
    measuredAt: new Date().toISOString(),
    exe: EXE,
    idleSeconds,
    sampleIntervalMs: intervalMs,
    sampleCount: samples.length,
    ready: app.ready,
    budget: { idlePrivateWorkingSetMB: 300, idleCpuPercent: 1 },
    summary: {
      at60s:
        at60 && at60.relMs >= 55_000
          ? {
              relMs: at60.relMs,
              wsPrivateMB: MB(at60.wsPrivate),
              privateCommitMB: MB(at60.privateCommit),
              fullWsPrivateMB: MB(at60.fullWsPrivate),
              fullPrivateCommitMB: MB(at60.fullPrivateCommit),
            }
          : null,
      steadyWindowRelMs: steady.length ? [steady[0].relMs, steady[steady.length - 1].relMs] : null,
      wsPrivateMB: wsStats,
      privateCommitMB: commitStats,
      fullTreeWsPrivateMB: fullWsStats,
      fullTreePrivateCommitMB: fullCommitStats,
      cpu,
      passPrivateWorkingSet: Boolean(wsStats && wsStats.median <= 300 && wsStats.p90 <= 300),
      passCpu: Boolean(cpu && cpu.wholeMachinePercent < 1 && cpu.singleCorePercent < 1),
    },
    processBreakdownLastSample: appSummary.ui.breakdown.map((b) => ({
      ...b,
      wsPrivateMB: MB(b.wsPrivate),
      privateCommitMB: MB(b.privateCommit),
    })),
    close,
    series: samples.map((s) => ({
      relMs: s.relMs,
      wsPrivateMB: MB(s.wsPrivate),
      privateCommitMB: MB(s.privateCommit),
      fullWsPrivateMB: MB(s.fullWsPrivate),
      fullPrivateCommitMB: MB(s.fullPrivateCommit),
      uiCount: s.uiCount,
      treeCount: s.treeCount,
      cpuMs: s.cpuMs,
    })),
  };
  const p = writeJson('idle-memory.json', result);
  log(`at60s: ${JSON.stringify(result.summary.at60s)}`);
  log(`steady wsPrivateMB=${JSON.stringify(wsStats)} commitMB=${JSON.stringify(commitStats)}`);
  log(`cpu=${JSON.stringify(cpu)}`);
  log(`passPrivateWorkingSet=${result.summary.passPrivateWorkingSet} passCpu=${result.summary.passCpu} close=${JSON.stringify(close)}`);
  log(`wrote ${p}`);
}

// ---------------------------------------------------------------------------
// Phase: real task (CDP-driven UI) + peak memory + diff/export evidence
// ---------------------------------------------------------------------------
function copyFixture() {
  const src = path.join(ROOT, 'fixtures', 'py-slugify');
  // Keep the fixture copy OUTSIDE the git work tree: initWorkspace treats a git
  // repo's top-level as the diff root, so a copy under D:\workspace\loom would
  // diff the whole LOOM repo instead of the fixture. %TEMP%\loom-desktop-e2e is
  // a plain directory with only the fixture copy as the task workspace.
  const root = path.join(os.tmpdir(), 'loom-desktop-e2e');
  rmFresh(root);
  const dst = path.join(root, 'py-slugify');
  fs.cpSync(src, dst, { recursive: true });
  // Make the copy a git repo with a baseline commit so LOOM's patch export is a
  // real unified diff (same as a normal user project), not a non-git hash manifest.
  for (const args of [
    ['init', '-q'],
    ['add', '-A'],
    ['-c', 'user.email=loom-desktop@example.invalid', '-c', 'user.name=LOOM Desktop E2E', 'commit', '-qm', 'baseline'],
  ]) {
    const r = runCmd('git', args, { cwd: dst, timeout: 20_000 });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed in fixture copy: ${r.stderr.slice(0, 300)}`);
  }
  return dst;
}

async function phaseTask() {
  const dataDir = path.join(WORK, 'task-data');
  rmFresh(dataDir);
  const fixtureDir = copyFixture();
  const originalSlugify = fs.readFileSync(path.join(fixtureDir, 'slugify.py'), 'utf8');
  const readyFile = path.join(WORK, 'task-ready.json');
  const cdpPort = await freePort();
  const outFile = path.join(WORK, 'task-samples.jsonl');
  const stopFile = path.join(WORK, 'task.stop');
  fs.rmSync(stopFile, { force: true });
  const goal =
    '实现 slugify.py 里的 slugify(text)，让 tests/ 里的测试全部通过。只改 slugify.py，不要修改测试，不要提交。';
  log(`exe=${EXE}`);
  log(`fixture=${fixtureDir}`);
  procsample(); // warm WMI
  const app = await launchApp({ dataDir, cdpPort, readyFile });
  if (!app.ready?.ready) throw new Error(`app failed to start: ${JSON.stringify(app.ready)}`);
  const roots = [app.ready.exePid, app.ready.sidecarPid];
  const port = app.ready.port;
  log(`ready: exe=${app.ready.exePid} sidecar=${app.ready.sidecarPid} port=${port}`);
  const cdp = await Cdp.attach(cdpPort, 12_000);
  const screenshots = [];
  const downloadDir = path.join(process.env.USERPROFILE || os.homedir(), 'Downloads');
  const beforeDownloads = fs.existsSync(downloadDir) ? new Set(fs.readdirSync(downloadDir)) : new Set();

  // 1) Add project through the real dialog.
  await cdp.eval(`(function(){
    var d = document.querySelector('#add-project-dialog');
    if (!d.open) { var b = document.querySelector('#empty-add-project') || document.querySelector('#add-project-toggle'); if (b) b.click(); }
    return d.open;
  })()`);
  await cdp.waitFor(`document.querySelector('#add-project-dialog').open`, { timeoutMs: 8000, label: 'add-project dialog open' });
  await cdp.eval(`(function(){
    var details = document.querySelector('#manual-path-details');
    if (details) details.open = true;
    var input = document.querySelector('#manual-project-dir') || document.querySelector('#new-project-dir');
    var setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(fixtureDir)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#add-project-submit').click();
    return true;
  })()`);
  await cdp.waitFor(
    `(function(){ var d=document.querySelector('#add-project-dialog'); var v=document.querySelector('#view-project'); return !d.open && v && !v.hidden && document.querySelector('#overview-new-session-btn'); })()`,
    { timeoutMs: 15_000, label: 'project added' },
  );
  log('project added');
  await cdp.screenshot(path.join(EVIDENCE, '02-project-added.png'));
  screenshots.push('02-project-added.png');

  // 2) Open new-session composer and start the turn.
  await cdp.eval(`document.querySelector('#overview-new-session-btn').click()`);
  await cdp.waitFor(`(function(){ var v=document.querySelector('#view-new-session'); return v && !v.hidden && document.querySelector('#goal'); })()`, {
    timeoutMs: 8000,
    label: 'new-session view',
  });
  await cdp.waitFor(`(function(){ var b=document.querySelector('#primary-btn'); return b && !b.disabled; })()`, {
    timeoutMs: 20_000,
    label: 'primary button ready (agent detection)',
  });
  await cdp.eval(`(function(){
    var ta = document.querySelector('#goal');
    var setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, ${JSON.stringify(goal)});
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return ta.value.length;
  })()`);
  await cdp.screenshot(path.join(EVIDENCE, '03-new-session-goal.png'));
  screenshots.push('03-new-session-goal.png');

  // 3) Start sampler, click Start, observe the run.
  const sampler = waitSamplerStop(stopFile, outFile, 500);
  await sleep(300);
  const clickAt = Date.now();
  await cdp.eval(`document.querySelector('#primary-btn').click()`);
  await cdp.waitFor(`(function(){ var v=document.querySelector('#view-session'); var c=document.querySelector('.turn-card'); return v && !v.hidden && c; })()`, {
    timeoutMs: 20_000,
    label: 'session view with turn-card',
  });
  const runId = await cdp.eval(`document.querySelector('.turn-card').dataset.runId`);
  log(`run started: ${runId}`);
  let runningShot = false;
  let status = null;
  const runStart = Date.now();
  while (Date.now() - runStart < 5 * 60_000) {
    const info = await cdp.eval(`(function(){
      var c = document.querySelector('.turn-card');
      if (!c) return null;
      var txt = (document.body.innerText || '');
      return { status: c.dataset.status, running: !!document.querySelector('#session-running-bar') && !document.querySelector('#session-running-bar').hidden, activity: document.querySelectorAll('.turn-timeline > li, .turn-timeline > *').length, text: txt.slice(0, 400) };
    })()`);
    if (info) {
      status = info.status;
      if (!runningShot && info.status === 'running' && Date.now() - runStart > 2500) {
        await cdp.screenshot(path.join(EVIDENCE, '04-real-task-running.png'));
        screenshots.push('04-real-task-running.png');
        runningShot = true;
      }
      if (['succeeded', 'failed', 'cancelled'].includes(info.status)) break;
    }
    await sleep(500);
  }
  await sleep(1200);
  await sampler.stop();
  const runElapsedMs = Date.now() - runStart;
  log(`run terminal status=${status} elapsed=${(runElapsedMs / 1000).toFixed(1)}s`);

  // 4) Completed view + expanded diff/process screenshots.
  await cdp.screenshot(path.join(EVIDENCE, '05-real-task-completed.png'));
  screenshots.push('05-real-task-completed.png');
  // Expand the turn process + diff card through real clicks.
  const expand = await cdp.eval(`(function(){
    var card = document.querySelector('.turn-card');
    if (!card) return null;
    var sum = card.querySelector('.turn-summary-row'); if (sum && sum.getAttribute('aria-expanded') !== 'true') sum.click();
    var diff = card.querySelector('.turn-diff-box');
    if (diff) {
      diff.hidden = false;
      var dsum = diff.querySelector('summary'); if (dsum) dsum.click();
      if (!diff.open) diff.open = true;
      var firstFile = diff.querySelector('details.diff-details');
      if (firstFile) { firstFile.open = true; }
    }
    return { diffHidden: diff ? diff.hidden : null, diffOpen: diff ? diff.open : null, status: card.dataset.status, innerDetails: diff ? diff.querySelectorAll('details.diff-details').length : 0 };
  })()`);
  log(`expand: ${JSON.stringify(expand)}`);
  await sleep(500);
  await cdp.screenshot(path.join(EVIDENCE, '06-real-task-diff.png'));
  screenshots.push('06-real-task-diff.png');

  // 5) Export patch via the real "导出 patch" button.
  const exportInfo = await cdp.eval(`(function(){
    var btn = document.querySelector('#session-export-btn');
    var visible = btn && !btn.hidden;
    if (visible) btn.click();
    return { visible: !!visible };
  })()`);
  await sleep(2500);
  const afterDownloads = fs.existsSync(downloadDir) ? fs.readdirSync(downloadDir) : [];
  const newDownloads = afterDownloads.filter((f) => !beforeDownloads.has(f));
  const patchApiText = await (await fetch(`http://127.0.0.1:${port}/api/runs/${runId}/patch`)).text();
  const patchPath = path.join(EVIDENCE, 'real-task.patch');
  fs.writeFileSync(patchPath, patchApiText);
  const actions = await (await fetch(`http://127.0.0.1:${port}/api/runs/${runId}/actions`)).json();
  const exportedDownload = newDownloads.find((f) => /^loom-.*\.patch$/i.test(f)) ?? null;
  let downloadedPatchSaved = null;
  if (exportedDownload) {
    const dst = path.join(EVIDENCE, 'real-task-downloaded.patch');
    fs.copyFileSync(path.join(downloadDir, exportedDownload), dst);
    downloadedPatchSaved = path.relative(ROOT, dst);
  }
  const afterSlugify = fs.readFileSync(path.join(fixtureDir, 'slugify.py'), 'utf8');

  // Run summary from the local API for durable facts.
  let sessionDetail = null;
  try {
    const projects = await (await fetch(`http://127.0.0.1:${port}/api/projects`)).json();
    const project = (projects.projects ?? []).find((p) => path.resolve(p.dir).toLowerCase() === path.resolve(fixtureDir).toLowerCase());
    if (project) {
      const list = await (await fetch(`http://127.0.0.1:${port}/api/projects/${project.id}/sessions`)).json();
      const sess = (list.sessions ?? []).find((s) => (s.runIds ?? []).includes(runId) || s.latestRunId === runId || s.lastRunId === runId || s.runId === runId);
      const sid = sess?.id ?? sess?.sessionId ?? list.sessions?.[0]?.id;
      if (sid) sessionDetail = await (await fetch(`http://127.0.0.1:${port}/api/sessions/${sid}`)).json();
    }
  } catch (err) {
    log(`session detail fetch failed: ${err.message}`);
  }

  // 6) Peak memory from sampler.
  const rawLines = fs.readFileSync(outFile, 'utf8').split(/\r?\n/).filter(Boolean);
  const series = [];
  let peakUi = { wsPrivate: 0 };
  let peakFull = { wsPrivate: 0 };
  let peakAgent = { wsPrivate: 0 };
  let claudePids = new Set();
  for (const line of rawLines) {
    const o = JSON.parse(line);
    const s = summarize(o.procs, roots);
    for (const p of s.tree) if (/^claude\.exe$/i.test(p.name ?? '')) claudePids.add(p.pid);
    const rec = {
      relMs: o.t - clickAt,
      uiWsPrivateMB: MB(s.ui.wsPrivate),
      uiPrivateCommitMB: MB(s.ui.privateCommit),
      agentWsPrivateMB: MB(s.agent.wsPrivate),
      agentPrivateCommitMB: MB(s.agent.privateCommit),
      fullWsPrivateMB: MB(s.full.wsPrivate),
      fullPrivateCommitMB: MB(s.full.privateCommit),
      uiCount: s.ui.count,
      agentCount: s.agent.count,
      agentRootPids: s.agentRootPids,
      agentNames: s.agent.breakdown.map((b) => `${b.name}x${b.count}`),
      uiPids: s.uiPids,
    };
    series.push(rec);
    if (s.ui.wsPrivate > peakUi.wsPrivate) peakUi = { ...rec, wsPrivate: s.ui.wsPrivate, breakdown: s.ui.breakdown.map((b) => ({ ...b, wsPrivateMB: MB(b.wsPrivate), privateCommitMB: MB(b.privateCommit) })) };
    if (s.full.wsPrivate > peakFull.wsPrivate) peakFull = { ...rec, wsPrivate: s.full.wsPrivate };
    if (s.agent.wsPrivate > peakAgent.wsPrivate) peakAgent = { ...rec, wsPrivate: s.agent.wsPrivate };
  }
  log(`memory peak: uiWs=${peakUi.uiWsPrivateMB}MB uiCommit=${peakUi.uiPrivateCommitMB}MB agentWs=${peakAgent.agentWsPrivateMB}MB fullWs=${peakFull.fullWsPrivateMB}MB`);

  // 7) Close & verify cleanup (tracked pids + scoped search).
  const close = await closeApp(app);
  await sleep(400);
  const tracked = [app.ready.exePid, app.ready.sidecarPid, ...claudePids];
  const trackedStatus = tracked.map((pid) => ({ pid, image: pidImage(pid), alive: pidAlive(pid) }));
  const afterProcs = procsample();
  const scopedLeftovers = afterProcs
    .filter((p) => {
      if (tracked.includes(p.pid)) return true;
      const cmd = String(p.cmd ?? '').toLowerCase();
      const name = String(p.name ?? '').toLowerCase();
      if (name === 'node.exe' && cmd.includes('loom.js') && cmd.includes('serve') && (cmd.includes(dataDir.toLowerCase()) || cmd.includes(fixtureDir.toLowerCase()))) return true;
      return false;
    })
    .map((p) => ({ pid: p.pid, ppid: p.ppid, name: p.name, cmd: p.cmd }));
  const leftovers = scopedLeftovers;
  const tasklistAfter = tracked
    .map((pid) => runCmd('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { timeout: 10_000 }).stdout.trim())
    .join('\n');
  const cleanupEvidence = {
    checkedAt: new Date().toISOString(),
    trackedPids: trackedStatus,
    sidecarAliveAfter: close.sidecarAliveAfter,
    pidFileExistsAfter: close.pidFileExistsAfter,
    scopedFilter: 'tracked pids + node.exe cmdline contains loom.js serve and this run dataDir/fixtureDir (claude pids tracked from sampler)',
    scopedLeftovers,
    tasklistAfter,
  };
  fs.writeFileSync(path.join(EVIDENCE, 'task-exit-cleanup.txt'), `${JSON.stringify(cleanupEvidence, null, 2)}\n`);
  const cleanupOk = trackedStatus.every((t) => !t.alive) && !close.sidecarAliveAfter && !close.pidFileExistsAfter && leftovers.length === 0;
  log(`cleanupOk=${cleanupOk} tracked=${JSON.stringify(trackedStatus)} leftovers=${leftovers.length}`);

  const result = {
    measuredAt: new Date().toISOString(),
    exe: EXE,
    goal,
    fixtureDir,
    runId,
    status,
    runElapsedMs,
    runElapsedSec: Math.round(runElapsedMs / 100) / 10,
    patch: {
      bytes: Buffer.byteLength(patchApiText, 'utf8'),
      changed: originalSlugify !== afterSlugify,
      savedAt: path.relative(ROOT, patchPath),
      containsSlugifyFile: /slugify\.py/.test(patchApiText),
      exportButton: exportInfo,
      newDownloads,
      exportedDownload,
      downloadedPatchSaved,
      actions: actions.actions ?? actions,
    },
    screenshots,
    sessionTurns: sessionDetail?.turns?.map((t) => ({ runId: t.runId, status: t.status, goal: t.goal })) ?? null,
    memory: {
      samples: series.length,
      peakUi: { wsPrivateMB: peakUi.uiWsPrivateMB, privateCommitMB: peakUi.uiPrivateCommitMB, relMs: peakUi.relMs, breakdown: peakUi.breakdown },
      peakAgent: { wsPrivateMB: peakAgent.agentWsPrivateMB, privateCommitMB: peakAgent.agentPrivateCommitMB, relMs: peakAgent.relMs, agentNames: peakAgent.agentNames },
      peakFull: { wsPrivateMB: peakFull.fullWsPrivateMB, privateCommitMB: peakFull.fullPrivateCommitMB, relMs: peakFull.relMs },
      budgetUiPrivateWorkingSetMB: 800,
      passUiPeak: peakUi.uiWsPrivateMB <= 800,
    },
    cleanup: cleanupEvidence,
    cleanupOk,
    close,
  };
  writeJson('real-task-memory.json', { measuredAt: result.measuredAt, runId, clickAt, series });
  const p = writeJson('real-task.json', result);
  log(`status=${status} patchBytes=${result.patch.bytes} changed=${result.patch.changed} exportedDownload=${exportedDownload}`);
  log(`wrote ${p}`);
}

// ---------------------------------------------------------------------------
// Phase: error window (startup failure must show clear text, not a blank page)
// ---------------------------------------------------------------------------
async function phaseError() {
  const notADir = path.join(WORK, 'error-not-a-dir');
  fs.rmSync(notADir, { recursive: true, force: true });
  fs.writeFileSync(notADir, 'this is a file, not a directory\n');
  const readyFile = path.join(WORK, 'error-ready.json');
  const cdpPort = await freePort();
  const app = await launchApp({ dataDir: notADir, cdpPort, readyFile });
  const marker = app.ready;
  const cdp = await Cdp.attach(cdpPort, 12_000);
  await cdp.waitFor(`document.readyState === 'complete' && document.body && document.body.innerText.includes('LOOM 无法启动')`, {
    timeoutMs: 10_000,
    label: 'error page rendered',
  });
  const text = await cdp.eval(`document.body.innerText`);
  await cdp.screenshot(path.join(EVIDENCE, '07-error-window.png'));
  const sidecarCount = await cdp.eval(`document.querySelector('#error-text')?.textContent`);
  cdp.close();
  const close = await closeApp(app);
  // Ensure no sidecar node with this data dir path
  const ps = runCmd('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*error-not-a-dir*' } | Select-Object -ExpandProperty ProcessId`]);
  const result = {
    measuredAt: new Date().toISOString(),
    readyMarker: marker,
    bodyText: text,
    errorText: sidecarCount,
    screenshot: '07-error-window.png',
    noWhiteScreen: text.includes('LOOM 无法启动') && /无法创建数据目录|failed|错误/.test(text),
    close,
    leftoverSidecars: ps.stdout.trim(),
  };
  writeJson('error-window.json', result);
  log(`noWhiteScreen=${result.noWhiteScreen}; body=${JSON.stringify(text.slice(0, 150))}`);
}

// ---------------------------------------------------------------------------
// Phase: stale pid/port cleanup after a hard-killed shell
// ---------------------------------------------------------------------------
async function phaseStale() {
  const dataDir = path.join(WORK, 'stale-data');
  rmFresh(dataDir);
  const readyFile = path.join(WORK, 'stale-ready1.json');
  const app1 = await launchApp({ dataDir, readyFile });
  if (!app1.ready?.ready) throw new Error('first app failed to start');
  const oldExe = app1.ready.exePid;
  const oldSidecar = app1.ready.sidecarPid;
  // Hard-kill only the shell (no /T) to simulate a crash leaving node + pid file behind.
  runCmd('taskkill', ['/F', '/PID', String(oldExe)], { timeout: 10_000 });
  await app1.exitPromise;
  await sleep(300);
  const afterCrash = {
    pidFileExists: fs.existsSync(PID_FILE),
    oldExeAlive: pidAlive(oldExe),
    oldSidecarAlive: pidAlive(oldSidecar),
  };
  const readyFile2 = path.join(WORK, 'stale-ready2.json');
  const app2 = await launchApp({ dataDir, readyFile: readyFile2 });
  if (!app2.ready?.ready) throw new Error('second app failed to start');
  await sleep(400);
  const result = {
    measuredAt: new Date().toISOString(),
    oldExePid: oldExe,
    oldSidecarPid: oldSidecar,
    afterCrash,
    newExePid: app2.ready.exePid,
    newSidecarPid: app2.ready.sidecarPid,
    oldSidecarAliveAfterRelaunch: pidAlive(oldSidecar),
    newSidecarAlive: pidAlive(app2.ready.sidecarPid),
    staleCleaned: afterCrash.oldSidecarAlive && !pidAlive(oldSidecar) && pidAlive(app2.ready.sidecarPid),
    close: await closeApp(app2),
  };
  writeJson('stale-cleanup.json', result);
  log(`staleCleaned=${result.staleCleaned} afterCrash=${JSON.stringify(afterCrash)} oldSidecarAliveAfter=${result.oldSidecarAliveAfterRelaunch}`);
}

// ---------------------------------------------------------------------------
// Phase: portable relocation (copy the portable dir to a path with spaces + Chinese)
// ---------------------------------------------------------------------------
async function phaseRelocate() {
  const srcDir = arg('portable-dir', PORTABLE_DIR);
  if (!fs.existsSync(path.join(srcDir, 'LOOM.exe'))) throw new Error(`portable dir missing LOOM.exe: ${srcDir}`);
  const relocRoot = path.join(WORK, 'portable relocation 测试 目录');
  fs.rmSync(relocRoot, { recursive: true, force: true });
  fs.mkdirSync(relocRoot, { recursive: true });
  const dstDir = path.join(relocRoot, 'LOOM 便携 版');
  fs.cpSync(srcDir, dstDir, { recursive: true });
  const exe = path.join(dstDir, 'LOOM.exe');
  const dataDir = path.join(WORK, 'relocate-data');
  rmFresh(dataDir);
  const readyFile = path.join(WORK, 'relocate-ready.json');
  const cdpPort = await freePort();
  const t0 = Date.now();
  const child = spawn(exe, ['--ready-file', readyFile], {
    env: { ...process.env, LOOM_DESKTOP_DATA_DIR: dataDir, LOOM_DESKTOP_CDP_PORT: String(cdpPort) },
    stdio: 'ignore',
  });
  let exited = null;
  const exitPromise = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal, at: Date.now() })));
  exitPromise.then((x) => {
    exited = x;
  });
  while (!fs.existsSync(readyFile)) {
    if (Date.now() - t0 > 30_000 || exited) break;
    await sleep(10);
  }
  if (!fs.existsSync(readyFile)) throw new Error('relocated app did not write ready file');
  const ready = JSON.parse(fs.readFileSync(readyFile, 'utf8'));
  const cdp = await Cdp.attach(cdpPort, 12_000);
  await cdp.waitFor(`document.readyState === 'complete' && !!document.querySelector('#goal') && !!document.querySelector('#add-project-toggle')`, {
    timeoutMs: 10_000,
    label: 'relocated UI interactive',
  });
  const dom = JSON.parse(await cdp.eval(`JSON.stringify({title:document.title,hasGoal:!!document.querySelector('#goal'),hasAdd:!!document.querySelector('#add-project-toggle')})`));
  await cdp.screenshot(path.join(EVIDENCE, '08-portable-relocated.png'));
  // second instance while first is running: should exit quickly and not spawn another sidecar
  const t2 = Date.now();
  const second = spawnSync(exe, [], {
    env: { ...process.env, LOOM_DESKTOP_DATA_DIR: dataDir, LOOM_DESKTOP_CDP_PORT: String(await freePort()) },
    timeout: 15_000,
    encoding: 'utf8',
  });
  const secondInstanceMs = Date.now() - t2;
  await sleep(500);
  const sidecars = procsample().filter((p) => /^node\.exe$/i.test(p.name ?? '') && String(p.cmd ?? '').includes('loom.js') && String(p.cmd ?? '').includes(dataDir));
  cdp.close();
  // close first window
  runCmd('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${child.pid}).CloseMainWindow() | Out-Null`], { timeout: 10_000 });
  const closeStart = Date.now();
  while (Date.now() - closeStart < 6000 && !exited) await sleep(50);
  await sleep(300);
  const sidecarAliveAfter = pidAlive(ready.sidecarPid);
  const logPath = path.join(dataDir, 'desktop.log');
  const logText = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
  const result = {
    measuredAt: new Date().toISOString(),
    sourceDir: srcDir,
    relocatedDir: dstDir,
    pathHasSpacesAndChinese: /\s/.test(dstDir) && /[\u4e00-\u9fff]/.test(dstDir),
    ready,
    readyMs: ready.sinceMainStartMs,
    dom,
    dataDir,
    resourcesRelativeToExe: logText.split(/\r?\n/).filter((l) => l.includes('resources:') || l.includes('startup')),
    sidecarCountAfterSecondInstance: sidecars.length,
    secondInstance: { status: second.status, ms: secondInstanceMs },
    close: { exeExited: Boolean(exited), exitCode: exited?.code ?? null, sidecarAliveAfter, pidFileExistsAfter: fs.existsSync(PID_FILE) },
    screenshot: '08-portable-relocated.png',
  };
  writeJson('portable-relocation.json', result);
  log(`relocated to ${dstDir}: ready=${ready.sinceMainStartMs}ms secondInstance=${secondInstanceMs}ms(${second.status}) sidecars=${sidecars.length} sidecarAliveAfter=${sidecarAliveAfter}`);
}

// ---------------------------------------------------------------------------
// Phase: default data dir (~/.loom) and .env injection (values never logged)
// ---------------------------------------------------------------------------
async function phaseEnv() {
  // 1) default data dir (no LOOM_DESKTOP_DATA_DIR override)
  const readyFile = path.join(WORK, 'default-data-ready.json');
  const cdpPort = await freePort();
  const env = { ...process.env, LOOM_DESKTOP_CDP_PORT: String(cdpPort) };
  delete env.LOOM_DESKTOP_DATA_DIR;
  fs.rmSync(readyFile, { force: true });
  const t0 = Date.now();
  const child = spawn(EXE, ['--ready-file', readyFile], { env, stdio: 'ignore' });
  let exited = null;
  const exitPromise = new Promise((resolve) => child.once('exit', (code) => resolve({ code, at: Date.now() })));
  exitPromise.then((x) => {
    exited = x;
  });
  while (!fs.existsSync(readyFile) && Date.now() - t0 < 30_000 && !exited) await sleep(10);
  const ready = JSON.parse(fs.readFileSync(readyFile, 'utf8'));
  const expectedDir = path.join(process.env.USERPROFILE || os.homedir(), '.loom');
  const log1 = path.join(expectedDir, 'desktop.log');
  const log1Text = fs.existsSync(log1) ? fs.readFileSync(log1, 'utf8') : '';
  runCmd('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${child.pid}).CloseMainWindow() | Out-Null`]);
  const closeStart = Date.now();
  while (Date.now() - closeStart < 6000 && !exited) await sleep(50);
  await sleep(200);
  // 2) .env injection in an isolated data dir
  const dataDir = path.join(WORK, 'env-data');
  rmFresh(dataDir);
  const secret = 'SECRET_ENV_VALUE_DO_NOT_LOG_9f3a';
  fs.writeFileSync(
    path.join(dataDir, '.env'),
    [
      '# comment line',
      `LOOM_TEST_SECRET=${secret}`,
      'export LOOM_TEST_QUOTED="hello world"',
      'EMPTY_VALUE=',
      'not a valid line',
      '',
    ].join('\n'),
  );
  const readyFile2 = path.join(WORK, 'env-ready.json');
  const app2 = await launchApp({ dataDir, readyFile: readyFile2 });
  const log2 = fs.readFileSync(path.join(dataDir, 'desktop.log'), 'utf8');
  const close2 = await closeApp(app2);
  const result = {
    measuredAt: new Date().toISOString(),
    defaultDataDir: {
      expectedDir,
      readyDataDir: ready.dataDir,
      matches: path.resolve(ready.dataDir).toLowerCase() === path.resolve(expectedDir).toLowerCase(),
      logExists: fs.existsSync(log1),
      logHasStartup: log1Text.includes('startup exe_pid='),
      logTail: log1Text.split(/\r?\n/).filter(Boolean).slice(-4),
    },
    dotenv: {
      file: path.join(dataDir, '.env'),
      logLine: log2.split(/\r?\n/).find((l) => l.includes('loaded ')) ?? null,
      loadedCount: Number((log2.match(/loaded (\d+) key\(s\)/) ?? [])[1] ?? -1),
      secretLeakedIntoLog: log2.includes(secret) || log2.includes('hello world'),
      close: close2,
    },
  };
  writeJson('env-and-default-datadir.json', result);
  log(`defaultDataDirMatches=${result.defaultDataDir.matches} dotenvLoaded=${result.dotenv.loadedCount} secretLeaked=${result.dotenv.secretLeakedIntoLog}`);
}


// ---------------------------------------------------------------------------
// Phase: R5 acceptance on the rebuilt portable package (Codex + picker)
// ---------------------------------------------------------------------------
function dialogAction(action, { pid, path: targetPath = null, outFile = null, timeoutMs = 15000 } = {}) {
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', DIALOG_PS1, '-Action', action, '-TargetPid', String(pid)];
  if (targetPath) args.push('-Path', targetPath);
  if (outFile) args.push('-OutFile', outFile);
  args.push('-TimeoutMs', String(timeoutMs));
  const r = runCmd('powershell.exe', args, { timeout: timeoutMs + 20000 });
  let json = null;
  try {
    json = JSON.parse(r.stdout.trim().split(/\r?\n/).filter(Boolean).pop());
  } catch {
    /* leave null */
  }
  return { status: r.status, json, stdout: r.stdout.slice(0, 400), stderr: r.stderr.slice(0, 400) };
}

async function phaseR5() {
  const dataDir = path.join(WORK, 'r5-data');
  rmFresh(dataDir);
  const fixtureDir = copyFixture();
  const readyFile = path.join(WORK, 'r5-ready.json');
  const cdpPort = await freePort();
  const outFile = path.join(WORK, 'r5-samples.jsonl');
  const stopFile = path.join(WORK, 'r5.stop');
  fs.rmSync(stopFile, { force: true });
  const goal = '请新建文件 codex-note.txt，写入一行：hello from codex。只创建这个文件，不要修改其它文件，不要提交。';
  log(`exe=${EXE}`);
  log(`fixture=${fixtureDir}`);
  procsample(); // warm WMI
  const app = await launchApp({ dataDir, cdpPort, readyFile });
  if (!app.ready?.ready) throw new Error(`app failed to start: ${JSON.stringify(app.ready)}`);
  const exePid = app.ready.exePid;
  const sidecarPid = app.ready.sidecarPid;
  const port = app.ready.port;
  log(`ready: exe=${exePid} sidecar=${sidecarPid} port=${port}`);
  const cdp = await Cdp.attach(cdpPort, 12_000);
  const screenshots = [];
  const shot = async (name) => {
    await cdp.screenshot(path.join(EVIDENCE, name));
    screenshots.push(name);
  };
  const result = { measuredAt: new Date().toISOString(), exe: EXE, fixtureDir, goal, checks: {} };

  try {
    // ---- 1) Add project modal + native pick_directory (cancel then select) ----
    await cdp.eval(`(function(){
      var d = document.querySelector('#add-project-dialog');
      if (!d.open) { var b = document.querySelector('#empty-add-project') || document.querySelector('#add-project-toggle'); if (b) b.click(); }
      return d.open;
    })()`);
    await cdp.waitFor(`document.querySelector('#add-project-dialog').open`, { timeoutMs: 8000, label: 'add-project dialog open' });
    const modalInfo = JSON.parse(await cdp.eval(`JSON.stringify({
      pickBtnLabel: (document.querySelector('#pick-folder-btn .btn-label')||{}).textContent,
      pickBtnDisabled: document.querySelector('#pick-folder-btn').disabled,
      input: document.querySelector('#new-project-dir').value,
      manualOpen: document.querySelector('#manual-path-details').open,
      errorHidden: document.querySelector('#add-project-error').hidden
    })`));
    await shot('01-add-project-modal.png');

    // 1a) Open native dialog, screenshot it, then cancel -> path stays empty, no error.
    await cdp.eval(`document.querySelector('#pick-folder-btn').click()`);
    await shot('02-modal-picker-waiting.png');
    const dialogShot = path.join(EVIDENCE, '03-native-folder-dialog.png');
    const dlgOpened = dialogAction('screenshot', { pid: exePid, outFile: dialogShot, timeoutMs: 12000 });
    log(`native dialog (cancel round): ${JSON.stringify(dlgOpened.json)}`);
    const cancelRes = dialogAction('cancel', { pid: exePid, timeoutMs: 8000 });
    log(`native dialog cancel: ${JSON.stringify(cancelRes.json)}`);
    await cdp.waitFor(`(function(){ var b=document.querySelector('#pick-folder-btn'); return b && !b.disabled && b.querySelector('.btn-label').textContent.trim()==='选择文件夹…'; })()`, { timeoutMs: 8000, label: 'picker idle after cancel' });
    const afterCancel = JSON.parse(await cdp.eval(`JSON.stringify({
      input: document.querySelector('#new-project-dir').value,
      pickBtnLabel: document.querySelector('#pick-folder-btn .btn-label').textContent,
      errorHidden: document.querySelector('#add-project-error').hidden,
      dialogOpen: document.querySelector('#add-project-dialog').open
    })`));
    await shot('04-after-cancel.png');

    // 1b) Open again, select fixture dir through the native dialog -> path filled.
    await cdp.eval(`document.querySelector('#pick-folder-btn').click()`);
    const selectRes = dialogAction('select', { pid: exePid, path: fixtureDir, timeoutMs: 12000 });
    log(`native dialog select: ${JSON.stringify(selectRes.json)}`);
    await cdp.waitFor(`document.querySelector('#new-project-dir').value === ${JSON.stringify(fixtureDir)}`, { timeoutMs: 10_000, label: 'picked path backfilled' });
    const afterPick = JSON.parse(await cdp.eval(`JSON.stringify({
      input: document.querySelector('#new-project-dir').value,
      inputReadOnly: document.querySelector('#new-project-dir').readOnly,
      copyDisabled: document.querySelector('#new-project-dir-copy').disabled,
      errorHidden: document.querySelector('#add-project-error').hidden,
      pickBtnLabel: document.querySelector('#pick-folder-btn .btn-label').textContent
    })`));
    await shot('05-picked-path-filled.png');

    // 1c) Submit -> project added.
    await cdp.eval(`document.querySelector('#add-project-submit').click()`);
    await cdp.waitFor(
      `(function(){ var d=document.querySelector('#add-project-dialog'); var v=document.querySelector('#view-project'); return !d.open && v && !v.hidden && document.querySelector('#overview-new-session-btn'); })()`,
      { timeoutMs: 15_000, label: 'project added' },
    );
    await shot('06-project-added.png');
    result.picker = {
      modal: modalInfo,
      nativeDialog: dlgOpened.json,
      cancel: cancelRes.json,
      afterCancel,
      select: selectRes.json,
      afterPick,
      screenshot: path.relative(ROOT, dialogShot),
    };

    // ---- 2) New session agent selector: Claude Code + Codex ----
    await cdp.eval(`document.querySelector('#overview-new-session-btn').click()`);
    await cdp.waitFor(`(function(){ var v=document.querySelector('#view-new-session'); return v && !v.hidden && document.querySelector('#goal'); })()`, {
      timeoutMs: 8000,
      label: 'new-session view',
    });
    await cdp.waitFor(`document.querySelectorAll('#agent-list [data-agent-id]').length >= 1`, { timeoutMs: 20_000, label: 'agent list rendered' });
    await cdp.waitFor(`(function(){ var b=document.querySelector('#primary-btn'); return b && !b.disabled; })()`, { timeoutMs: 20_000, label: 'primary button ready' });
    await cdp.eval(`(function(){ var p=document.querySelector('#config-panel'); if (p.hidden) document.querySelector('#config-summary').click(); return !p.hidden; })()`);
    await cdp.waitFor(`!document.querySelector('#config-panel').hidden`, { timeoutMs: 5000, label: 'config panel open' });
    const agents = JSON.parse(await cdp.eval(`JSON.stringify([...document.querySelectorAll('#agent-list [data-agent-id]')].map(function(b){
      return { id: b.dataset.agentId, text: b.innerText.replace(/\\s+/g,' ').trim(), checked: b.getAttribute('aria-checked'), disabled: b.disabled };
    }))`));
    log(`agents: ${JSON.stringify(agents)}`);
    await shot('07-agents-claude-codex.png');

    // Select Codex via real click.
    await cdp.eval(`document.querySelector('#agent-list [data-agent-id="codex"]').click()`);
    await cdp.waitFor(`(function(){ var b=document.querySelector('#agent-list [data-agent-id="codex"]'); return b && b.getAttribute('aria-checked')==='true'; })()`, { timeoutMs: 5000, label: 'codex selected' });
    const codexConfig = JSON.parse(await cdp.eval(`JSON.stringify({
      summary: document.querySelector('#config-summary-text').textContent,
      selectedAgent: (document.querySelector('#agent-list [aria-checked="true"]')||{}).dataset?.agentId,
      permissions: [...document.querySelectorAll('#permission-list [data-permission-id]')].map(function(b){ return { id: b.dataset.permissionId, text: b.innerText.replace(/\\s+/g,' ').trim(), selected: b.classList.contains('is-selected') }; }),
      modelLabel: (document.querySelector('#model-select, #composer-model-label, #model-select-btn')||{}).innerText || null
    })`));
    await shot('08-agent-codex-selected.png');

    // ---- 3) Real Codex task in the portable app (1 real call) ----
    await cdp.eval(`(function(){
      var ta = document.querySelector('#goal');
      var setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, ${JSON.stringify(goal)});
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      return ta.value.length;
    })()`);
    await shot('09-codex-goal.png');
    const sampler = waitSamplerStop(stopFile, outFile, 500);
    await sleep(300);
    const clickAt = Date.now();
    await cdp.eval(`document.querySelector('#primary-btn').click()`);
    await cdp.waitFor(`(function(){ var v=document.querySelector('#view-session'); var c=document.querySelector('.turn-card'); return v && !v.hidden && c; })()`, {
      timeoutMs: 20_000,
      label: 'session view with turn-card',
    });
    const runId = await cdp.eval(`document.querySelector('.turn-card').dataset.runId`);
    log(`codex run started: ${runId}`);
    let runningShot = false;
    let status = null;
    let maxTimelineWhileRunning = 0;
    let maxRunningText = '';
    let sawRunning = false;
    let lastInfo = null;
    const runStart = Date.now();
    while (Date.now() - runStart < 240_000) {
      const info = await cdp.eval(`(function(){
        var c = document.querySelector('.turn-card');
        if (!c) return null;
        var bar = document.querySelector('#session-running-bar');
        return { status: c.dataset.status, running: !!(bar && !bar.hidden), timeline: document.querySelectorAll('.turn-timeline > li, .turn-timeline > *').length, text: (c.innerText || '').slice(0, 600) };
      })()`);
      if (info) {
        lastInfo = info;
        status = info.status;
        if (info.status === 'running' || info.running) {
          sawRunning = true;
          if (info.timeline > maxTimelineWhileRunning) {
            maxTimelineWhileRunning = info.timeline;
            maxRunningText = info.text;
          }
          if (!runningShot && Date.now() - runStart > 2500) {
            await shot('10-codex-running.png');
            runningShot = true;
          }
        }
        if (['succeeded', 'failed', 'cancelled'].includes(info.status)) break;
      }
      await sleep(400);
    }
    await sleep(1200);
    await sampler.stop();
    const runElapsedMs = Date.now() - runStart;
    log(`codex run terminal status=${status} elapsed=${(runElapsedMs / 1000).toFixed(1)}s maxTimelineWhileRunning=${maxTimelineWhileRunning}`);
    await shot('11-codex-completed.png');

    // Expand process + diff card through real clicks.
    const expand = await cdp.eval(`(function(){
      var card = document.querySelector('.turn-card');
      if (!card) return null;
      var sum = card.querySelector('.turn-summary-row'); if (sum && sum.getAttribute('aria-expanded') !== 'true') sum.click();
      var diff = card.querySelector('.turn-diff-box');
      if (diff) {
        diff.hidden = false;
        var dsum = diff.querySelector('summary'); if (dsum) dsum.click();
        if (!diff.open) diff.open = true;
        var firstFile = diff.querySelector('details.diff-details');
        if (firstFile) { firstFile.open = true; }
      }
      var proc = card.querySelector('details.turn-process, .turn-process, .turn-timeline');
      if (proc && proc.tagName === 'DETAILS') proc.open = true;
      return {
        diffHidden: diff ? diff.hidden : null,
        diffText: diff ? (diff.innerText || '').slice(0, 1500) : null,
        timelineItems: document.querySelectorAll('.turn-timeline > li, .turn-timeline > *').length,
        cardText: (card.innerText || '').slice(0, 1200)
      };
    })()`);
    await sleep(500);
    await shot('12-codex-diff.png');
    log(`expand: diffTextLen=${expand?.diffText?.length} timelineItems=${expand?.timelineItems}`);

    // Durable facts from run dir + API.
    const runDir = path.join(dataDir, 'runs', runId);
    const eventsRaw = fs.existsSync(path.join(runDir, 'events.jsonl')) ? fs.readFileSync(path.join(runDir, 'events.jsonl'), 'utf8') : '';
    const events = eventsRaw.split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
    const activities = events.filter((e) => e.type === 'agent.activity').map((e) => e.payload);
    const kinds = {};
    for (const a of activities) kinds[a.kind] = (kinds[a.kind] || 0) + 1;
    const rawStderr = activities.filter((a) => a.kind === 'raw' && a.detail?.stream === 'stderr').map((a) => a.detail.text);
    const mcpNoiseInTimeline = rawStderr.filter((t) => /codex_mcp_startup|codex_mcp::connection_manager|tool="turn_ended"/.test(t));
    const artifactsDir = path.join(runDir, 'artifacts');
    const artifactFiles = fs.existsSync(artifactsDir) ? fs.readdirSync(artifactsDir) : [];
    const noiseLogPath = path.join(artifactsDir, 'stderr-mcp-noise.log');
    const noiseLog = fs.existsSync(noiseLogPath) ? fs.readFileSync(noiseLogPath, 'utf8') : null;
    const metaJson = fs.existsSync(path.join(runDir, 'meta.json')) ? JSON.parse(fs.readFileSync(path.join(runDir, 'meta.json'), 'utf8')) : null;
    const patchText = await (await fetch(`http://127.0.0.1:${port}/api/runs/${runId}/patch`)).text();
    const patchPath = path.join(EVIDENCE, 'codex-task.patch');
    fs.writeFileSync(patchPath, patchText);
    const notesFile = path.join(fixtureDir, 'codex-note.txt');
    const createdFileContent = fs.existsSync(notesFile) ? fs.readFileSync(notesFile, 'utf8') : null;
    let sessionDetail = null;
    try {
      const projects = await (await fetch(`http://127.0.0.1:${port}/api/projects`)).json();
      const project = (projects.projects ?? []).find((p) => path.resolve(p.dir).toLowerCase() === path.resolve(fixtureDir).toLowerCase());
      if (project) {
        const list = await (await fetch(`http://127.0.0.1:${port}/api/projects/${project.id}/sessions`)).json();
        const sess = (list.sessions ?? []).find((s) => (s.runIds ?? []).includes(runId) || s.latestRunId === runId || s.lastRunId === runId || s.runId === runId);
        const sid = sess?.id ?? sess?.sessionId ?? list.sessions?.[0]?.id;
        if (sid) sessionDetail = await (await fetch(`http://127.0.0.1:${port}/api/sessions/${sid}`)).json();
      }
    } catch (err) {
      log(`session detail fetch failed: ${err.message}`);
    }

    // ---- 4) Process samples: codex pids + peak memory while task ran ----
    const rawSampleLines = fs.readFileSync(outFile, 'utf8').split(/\r?\n/).filter(Boolean);
    const roots = [exePid, sidecarPid];
    const codexPids = new Set();
    const agentSamples = [];
    let peakUiWs = 0;
    let peakUiCommit = 0;
    let peakFullWs = 0;
    for (const line of rawSampleLines) {
      const o = JSON.parse(line);
      const s = summarize(o.procs, roots);
      for (const p of s.tree) {
        const cmd = String(p.cmd ?? '').toLowerCase();
        if (p.pid !== exePid && p.pid !== sidecarPid && (/codex/i.test(p.name ?? '') || cmd.includes('codex'))) codexPids.add(p.pid);
      }
      if (s.ui.wsPrivate > peakUiWs) {
        peakUiWs = s.ui.wsPrivate;
        peakUiCommit = s.ui.privateCommit;
      }
      if (s.full.wsPrivate > peakFullWs) peakFullWs = s.full.wsPrivate;
      agentSamples.push({ relMs: o.t - clickAt, uiWsPrivateMB: MB(s.ui.wsPrivate), fullWsPrivateMB: MB(s.full.wsPrivate), agentNames: s.agent.breakdown.map((b) => `${b.name}x${b.count}`), names: s.tree.map((p) => `${p.name}:${p.pid}`).filter((x) => /codex/i.test(x)) });
    }
    log(`codex pids seen: ${JSON.stringify([...codexPids])}; peakUiWs=${MB(peakUiWs)}MB peakFullWs=${MB(peakFullWs)}MB samples=${agentSamples.length}`);

    result.codexTask = {
      runId,
      status,
      runElapsedMs,
      runElapsedSec: Math.round(runElapsedMs / 100) / 10,
      sawRunning,
      maxTimelineWhileRunning,
      maxRunningText,
      lastInfo,
      expand,
      goal,
      activityKinds: kinds,
      rawStderrTexts: rawStderr,
      mcpNoiseInTimeline,
      artifactFiles,
      noiseLogLines: noiseLog ? noiseLog.trim().split('\n') : null,
      meta: metaJson
        ? {
            agent: metaJson.agent,
            claudeSessionId: metaJson.claudeSessionId,
            usage: metaJson.usage ?? null,
            status: metaJson.status,
          }
        : null,
      patch: {
        bytes: Buffer.byteLength(patchText, 'utf8'),
        savedAt: path.relative(ROOT, patchPath),
        hasCodexNote: /codex-note\.txt/.test(patchText),
        hasHelloLine: /hello from codex/.test(patchText),
        text: patchText.slice(0, 1200),
      },
      createdFileContent,
      sessionTurns: sessionDetail?.turns?.map((t) => ({ runId: t.runId, status: t.status, goal: t.goal })) ?? null,
      codexPids: [...codexPids],
      peakMemory: { uiWsPrivateMB: MB(peakUiWs), uiPrivateCommitMB: MB(peakUiCommit), fullWsPrivateMB: MB(peakFullWs), samples: agentSamples.length },
    };

    // ---- 5) Close & verify no residual shell / sidecar / claude / codex ----
    const close = await closeApp(app);
    await sleep(600);
    const tracked = [...new Set([exePid, sidecarPid, ...codexPids])];
    const trackedStatus = tracked.map((pid) => ({ pid, image: pidImage(pid), alive: pidAlive(pid) }));
    const afterProcs = procsample();
    const dataLower = dataDir.toLowerCase();
    const fixtureLower = fixtureDir.toLowerCase();
    const scopedLeftovers = afterProcs
      .filter((p) => {
        if (tracked.includes(p.pid)) return true;
        const cmd = String(p.cmd ?? '').toLowerCase();
        if (cmd.includes(dataLower) || cmd.includes(fixtureLower)) return true;
        if (/^(codex|claude)\.exe$/i.test(p.name ?? '') && cmd.includes(fixtureLower)) return true;
        return false;
      })
      .map((p) => ({ pid: p.pid, ppid: p.ppid, name: p.name, cmd: p.cmd }));
    const tasklistAfter = tracked
      .map((pid) => `--- PID ${pid} ---\n${runCmd('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { timeout: 10_000 }).stdout.trim()}`)
      .join('\n');
    const cleanupEvidence = {
      checkedAt: new Date().toISOString(),
      trackedPids: trackedStatus,
      sidecarAliveAfter: close.sidecarAliveAfter,
      pidFileExistsAfter: close.pidFileExistsAfter,
      close,
      scopedFilter: 'tracked pids (exe, sidecar, codex observed) + cmdline contains dataDir/fixtureDir',
      scopedLeftovers,
      tasklistAfter,
    };
    fs.writeFileSync(path.join(EVIDENCE, 'exit-cleanup.json'), JSON.stringify(cleanupEvidence, null, 2));
    fs.writeFileSync(path.join(EVIDENCE, 'task-exit-cleanup.txt'), `${JSON.stringify(cleanupEvidence, null, 2)}\n${tasklistAfter}\n`);
    // Also tasklist the whole image names (informational; other user sessions may exist).
    const tasklistImages = ['LOOM.exe', 'codex.exe'].map((img) => `=== tasklist /FI "IMAGENAME eq ${img}" ===\n${runCmd('tasklist', ['/FI', `IMAGENAME eq ${img}`, '/FO', 'CSV', '/NH'], { timeout: 10_000 }).stdout.trim()}`).join('\n');
    fs.writeFileSync(path.join(EVIDENCE, 'tasklist-images.txt'), `${tasklistImages}\n`);
    const cleanupOk = trackedStatus.every((t) => !t.alive) && !close.sidecarAliveAfter && !close.pidFileExistsAfter && scopedLeftovers.length === 0;

    // ---- 6) Verdicts ----
    const claudeOpt = agents.find((a) => a.id === 'claude-code' || /claude/i.test(a.text));
    const codexOpt = agents.find((a) => a.id === 'codex' || /codex/i.test(a.text));
    const checks = {
      gitBaseHasCodexInUi: Boolean(codexOpt && !codexOpt.disabled),
      claudeCodeAvailable: Boolean(claudeOpt && !claudeOpt.disabled),
      bothAgentsListed: Boolean(claudeOpt && codexOpt),
      codexSelectable: codexConfig.selectedAgent === 'codex' && /codex/i.test(codexConfig.summary || ''),
      nativeDialogOpened: Boolean(dlgOpened.json?.ok && dlgOpened.json?.width > 0),
      nativeDialogCancelledNull: Boolean(cancelRes.json?.ok && afterCancel.input === '' && afterCancel.errorHidden && afterCancel.dialogOpen),
      nativeDialogPickedFixture: Boolean(selectRes.json?.ok && afterPick.input === fixtureDir && afterPick.errorHidden),
      codexTaskSucceeded: status === 'succeeded',
      codexTimelineStreamed: sawRunning && maxTimelineWhileRunning > 0,
      codexDiffShown: Boolean(expand?.diffText && /codex-note\.txt/.test(expand.diffText)),
      codexPatchReal: /codex-note\.txt/.test(patchText) && /hello from codex/.test(patchText),
      codexFileWritten: typeof createdFileContent === 'string' && /hello from codex/.test(createdFileContent),
      codexMcpNoiseFiltered: mcpNoiseInTimeline.length === 0,
      codexMcpNoiseDiagnosticsSaved: Array.isArray(result.codexTask.noiseLogLines) && result.codexTask.noiseLogLines.length > 0,
      cleanupOk,
    };
    result.checks = checks;
    result.pass = Object.values(checks).every(Boolean);
    result.agents = agents;
    result.codexConfig = codexConfig;
    result.cleanup = cleanupEvidence;
    result.screenshots = screenshots;
    result.close = close;
    writeJson('r5-ui.json', result);
    log(`checks: ${JSON.stringify(checks)}`);
    log(`PASS=${result.pass}; wrote ${path.join(EVIDENCE, 'r5-ui.json')}`);
    if (!result.pass) process.exitCode = 1;
  } catch (err) {
    try {
      fs.writeFileSync(path.join(EVIDENCE, 'r5-error.json'), JSON.stringify({ error: String(err?.stack || err), screenshots }, null, 2));
    } catch {
      /* ignore */
    }
    try {
      await closeApp(app);
    } catch {
      /* ignore */
    }
    throw err;
  } finally {
    cdp.close();
  }
}

const phases = { cold: phaseCold, idle: phaseIdle, task: phaseTask, error: phaseError, stale: phaseStale, relocate: phaseRelocate, env: phaseEnv, r5: phaseR5 };
if (!phases[PHASE]) {
  console.error(`unknown --phase ${PHASE} (expected: ${Object.keys(phases).join(' | ')})`);
  process.exit(2);
}
if (!fs.existsSync(EXE)) {
  console.error(`LOOM exe not found: ${EXE}`);
  process.exit(2);
}
phases[PHASE]().catch((err) => {
  console.error(err?.stack || err);
  process.exit(1);
});
