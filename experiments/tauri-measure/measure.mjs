/**
 * D13-D14 Tauri 2 measurement harness (measurement-only; no product code changes).
 *
 * Phases:
 *   cold     launch the built exe 20 times (fresh process tree + fresh Node sidecar each time),
 *            measure spawn -> page loaded (ready marker written by the shell when WebView2
 *            PageLoadEvent::Finished fires; the UI form is interactive at that point)
 *   rss      idle for N seconds (default 60s), sample process-tree RSS + CPU (PowerShell CIM)
 *   size     portable artifact composition (exe, embedded assets, Node runtime, server JS)
 *   latency  1k+ event run driven through the real WebView2 UI (CDP injected observer):
 *            event ts (server) -> DOM render ts (MutationObserver)
 *
 * Usage:
 *   node experiments/tauri-measure/measure.mjs [--phase all|cold|rss|size|latency]
 *        [--runs 20] [--idle-seconds 60]
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readEvents } from '../../src/events.js';
import { replayEvents } from '../../src/replay.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const EXE = path.join(HERE, 'src-tauri', 'target', 'release', 'baton-tauri-measure.exe');
const RESULTS_PATH = path.join(HERE, 'results.json');
const TEMP_ROOT = path.join(HERE, 'measure-temp');
const LATENCY_SAMPLES_PATH = path.join(HERE, 'event-latency-samples.json');
const DATA_DIR = path.join(os.tmpdir(), 'baton-tauri-measure-data');

function arg(name, fallback = null) {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq ? eq.slice(name.length + 3) : fallback;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function runCmd(command, args, { timeout = 20_000, env = process.env } = {}) {
  const r = spawnSync(command, args, { encoding: 'utf8', timeout, windowsHide: true, env });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error ?? null };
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
  return {
    n: nums.length,
    min: nums[0],
    max: nums[nums.length - 1],
    mean: Math.round((sum / nums.length) * 100) / 100,
    median: Math.round(percentile(nums, 50) * 100) / 100,
    p90: Math.round(percentile(nums, 90) * 100) / 100,
    p95: Math.round(percentile(nums, 95) * 100) / 100,
    p99: Math.round(percentile(nums, 99) * 100) / 100,
  };
}

function pidAlive(pid) {
  if (!pid) return false;
  const r = runCmd('tasklist', ['/FI', `PID eq ${pid}`, '/NH'], { timeout: 5000 });
  return r.stdout.includes(String(pid));
}

function killTree(pid) {
  if (!pid) return;
  runCmd('taskkill', ['/PID', String(pid), '/T', '/F'], { timeout: 8000 });
}

function killExeByName() {
  runCmd('taskkill', ['/IM', 'baton-tauri-measure.exe', '/T', '/F'], { timeout: 8000 });
}

async function cleanupLeftovers() {
  killExeByName();
  // Kill any node sidecar serving the measurement data dir (in case a shell was killed hard).
  const ps = runPowershell(
    "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*baton.js*serve*--data-dir*baton-tauri-measure-data*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
  );
  await sleep(150);
  return ps;
}

function runPowershell(script) {
  return runCmd(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { timeout: 25_000 },
  );
}

function processList() {
  const r = runPowershell(
    "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,WorkingSetSize,KernelModeTime,UserModeTime,CommandLine | ConvertTo-Json -Compress -Depth 3",
  );
  if (r.status !== 0) throw new Error(`PowerShell process list failed: ${r.stderr}`);
  const raw = r.stdout.trim();
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : [parsed];
}

function treeOf(rootPids, all) {
  const byParent = new Map();
  for (const p of all) {
    const key = p.ParentProcessId;
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(p);
  }
  const byPid = new Map(all.map((p) => [p.ProcessId, p]));
  const seen = new Set();
  const out = [];
  const queue = [...rootPids].filter(Boolean);
  while (queue.length) {
    const pid = queue.shift();
    if (seen.has(pid)) continue;
    seen.add(pid);
    const p = byPid.get(pid);
    if (p) out.push(p);
    for (const c of byParent.get(pid) ?? []) queue.push(c.ProcessId);
  }
  return out;
}

function summarizeTree(procs) {
  const breakdown = new Map();
  let rssBytes = 0;
  let cpuMs = 0;
  for (const p of procs) {
    const name = p.Name ?? 'unknown';
    const rss = Number(p.WorkingSetSize ?? 0);
    const cpu = (Number(p.KernelModeTime ?? 0) + Number(p.UserModeTime ?? 0)) / 10000; // 100ns -> ms
    rssBytes += rss;
    cpuMs += cpu;
    const b = breakdown.get(name) ?? { count: 0, rssBytes: 0, cpuMs: 0, pids: [] };
    b.count += 1;
    b.rssBytes += rss;
    b.cpuMs += cpu;
    if (p.ProcessId) b.pids.push(p.ProcessId);
    breakdown.set(name, b);
  }
  return {
    rssBytes,
    rssMB: Math.round((rssBytes / (1024 * 1024)) * 10) / 10,
    cpuMs: Math.round(cpuMs),
    breakdown: [...breakdown.entries()]
      .map(([name, b]) => ({
        name,
        count: b.count,
        rssBytes: b.rssBytes,
        rssMB: Math.round((b.rssBytes / (1024 * 1024)) * 10) / 10,
        cpuMs: Math.round(b.cpuMs),
        pids: b.pids,
      }))
      .sort((a, b) => b.rssBytes - a.rssBytes),
  };
}

async function launchApp({ env = {}, timeoutMs = 25_000, readyFile }) {
  if (!fs.existsSync(EXE)) throw new Error(`missing exe: ${EXE} (run cargo build --release first)`);
  if (readyFile && fs.existsSync(readyFile)) fs.rmSync(readyFile, { force: true });
  const spawnEpochMs = Date.now();
  const child = spawn(EXE, ['--ready-file', readyFile, '--repo', REPO_ROOT], {
    env: { ...process.env, ...env },
    stdio: 'ignore',
    windowsHide: false,
  });
  let exited = null;
  child.on('exit', (code) => {
    exited = code;
  });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(readyFile)) {
      const raw = fs.readFileSync(readyFile, 'utf8').trim();
      if (raw.startsWith('{')) {
        try {
          const parsed = JSON.parse(raw);
          if (parsed.ready === false) throw new Error(`app reported not ready: ${parsed.error}`);
          return { child, spawnEpochMs, ready: parsed };
        } catch (err) {
          if (/app reported not ready/.test(String(err.message))) throw err;
        }
      }
    }
    if (exited !== null) throw new Error(`app exited early with code ${exited}`);
    await sleep(10);
  }
  killTree(child.pid);
  throw new Error(`ready marker timeout after ${timeoutMs}ms`);
}

async function killAppTree(launched) {
  const exePid = launched.ready?.exePid ?? launched.child.pid;
  const sidecarPid = launched.ready?.sidecarPid;
  killTree(exePid);
  if (sidecarPid) killTree(sidecarPid);
  try {
    launched.child.kill();
  } catch {
    /* ignore */
  }
  for (let i = 0; i < 60; i += 1) {
    if (!pidAlive(exePid) && !pidAlive(sidecarPid)) break;
    await sleep(100);
  }
  return { exeAlive: pidAlive(exePid), sidecarAlive: pidAlive(sidecarPid) };
}

function environmentInfo() {
  const cargoBin = path.join(os.homedir(), '.cargo', 'bin', 'cargo.exe');
  const rustcBin = path.join(os.homedir(), '.cargo', 'bin', 'rustc.exe');
  const cargo = runCmd(fs.existsSync(cargoBin) ? cargoBin : 'cargo', ['--version']);
  const rustc = runCmd(fs.existsSync(rustcBin) ? rustcBin : 'rustc', ['--version']);
  const webview = runCmd('reg', [
    'query',
    'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
    '/v',
    'pv',
  ]);
  const pv = /pv\s+REG_SZ\s+([^\r\n]+)/.exec(webview.stdout);
  return {
    collectedAt: new Date().toISOString(),
    os: `${os.type()} ${os.release()} (${process.platform})`,
    windowsBuild: os.release(),
    node: process.version,
    cpuModel: os.cpus()[0]?.model ?? 'unknown',
    logicalCpus: os.cpus().length,
    cargo: cargo.stdout.trim() || cargo.stderr.trim(),
    rustc: rustc.stdout.trim() || rustc.stderr.trim(),
    webview2Runtime: pv ? pv[1].trim() : 'unknown',
  };
}

/* ---------------- phase: cold start ---------------- */

async function measureColdStart({ runs }) {
  fs.mkdirSync(TEMP_ROOT, { recursive: true });
  await cleanupLeftovers();
  // Clean persistent sidecar data dir once before the measurement series.
  fs.rmSync(DATA_DIR, { recursive: true, force: true });

  const samples = [];
  for (let i = 1; i <= runs; i += 1) {
    const readyFile = path.join(TEMP_ROOT, `ready-cold-${i}.json`);
    const launched = await launchApp({ readyFile });
    const ready = launched.ready;
    const cleanup = await killAppTree(launched);
    const spawnToReadyMs = ready.readyEpochMs - launched.spawnEpochMs;
    samples.push({
      run: i,
      spawnToReadyMs,
      appSinceMainStartMs: ready.sinceMainStartMs,
      sidecarReadyMs: ready.sidecarReadyMs,
      port: ready.port,
      exePid: ready.exePid,
      sidecarPid: ready.sidecarPid,
      cleanupOk: !cleanup.exeAlive && !cleanup.sidecarAlive,
    });
    await sleep(120);
  }
  // Final sweep: make sure no stray shell/node processes remain.
  await cleanupLeftovers();

  const all = samples.map((s) => s.spawnToReadyMs);
  const warm = samples.slice(1).map((s) => s.spawnToReadyMs);
  return {
    method:
      'Harness spawns the release exe with --ready-file; the Rust shell starts a fresh Node sidecar (free port), waits for the port, opens a WebView2 window on http://127.0.0.1:<port>/; the shell writes readyEpochMs when WebView2 PageLoadEvent::Finished fires. spawnToReadyMs = readyEpochMs - harness spawn timestamp (includes process creation + sidecar startup + page load). After each run the harness kills the exe tree and sidecar pid tree (taskkill /T /F) and verifies they exited. The form inputs exist and are interactive when the load event fires (module script has run).',
    runs,
    samples,
    stats: {
      all,
      firstRun: samples[0]?.spawnToReadyMs ?? null,
      warmRelaunchRuns2toN: warm.length ? { n: warm.length, ...stats(warm) } : null,
      allStats: stats(all),
    },
    notes: [
      'Each launch is a fresh exe + fresh Node sidecar process tree (no shared sidecar).',
      'Run 1 is the only launch with a cold OS file cache after build; runs 2..N are warm-cache relaunches (still fresh process trees).',
      'No true hot-start (in-app second window reusing a resident sidecar) exists in this single-window measurement shell; reported as not applicable.',
    ],
  };
}

/* ---------------- phase: idle RSS / CPU ---------------- */

async function measureIdle({ idleSeconds }) {
  fs.mkdirSync(TEMP_ROOT, { recursive: true });
  await cleanupLeftovers();
  const readyFile = path.join(TEMP_ROOT, 'ready-rss.json');
  const launched = await launchApp({ readyFile });
  const ready = launched.ready;
  try {
    const samples = [];
    const takeSample = async (label, tSec, prevCpu) => {
      const all = processList();
      // Shell exe + descendants + sidecar pid descendants (dedup via treeOf).
      const tree = treeOf([ready.exePid, ready.sidecarPid], all);
      const summary = summarizeTree(tree);
      const sample = {
        label,
        tSec,
        sampledAt: new Date().toISOString(),
        totalRssBytes: summary.rssBytes,
        totalRssMB: summary.rssMB,
        cpuMsTotal: summary.cpuMs,
        breakdown: summary.breakdown,
        processCount: tree.length,
      };
      if (prevCpu) {
        const dCpuMs = summary.cpuMs - prevCpu.cpuMs;
        const dWallMs = Date.now() - prevCpu.wallMs;
        sample.cpuPercentOneCore = Math.round((dCpuMs / dWallMs) * 100 * 1000) / 1000;
        sample.cpuPercentMachine =
          Math.round((dCpuMs / (dWallMs * os.cpus().length)) * 100 * 1000) / 1000;
        sample.windowMs = dWallMs;
      }
      samples.push(sample);
      return { cpuMs: summary.cpuMs, wallMs: Date.now() };
    };

    // Wait for the page to settle, then sample at ~5s, mid, and end of idle window.
    await sleep(3000);
    let prev = await takeSample('after-3s-settle', 3, null);
    await sleep(2000);
    prev = await takeSample('t5s', 5, prev);
    const t5 = Date.now();
    const midAt = Math.max(5, Math.floor(idleSeconds / 2));
    if (midAt > 6) {
      await sleep((midAt - 5) * 1000);
      const nowSec = (Date.now() - t5) / 1000 + 5;
      prev = await takeSample(`t${midAt}s`, Math.round(nowSec), prev);
    }
    const elapsedSec = (Date.now() - t5) / 1000 + 5;
    if (elapsedSec < idleSeconds) await sleep(Math.max(0, (idleSeconds - elapsedSec) * 1000));
    prev = await takeSample(`t${idleSeconds}s`, idleSeconds, prev);

    const startSample = samples.find((s) => s.label === 't5s');
    const endSample = samples[samples.length - 1];
    const dCpuMs = endSample.cpuMsTotal - startSample.cpuMsTotal;
    const dWallMs = Date.parse(endSample.sampledAt) - Date.parse(startSample.sampledAt);
    return {
      method:
        'After page ready, wait 3s to settle; sample Windows process tree rooted at exePid + sidecarPid via PowerShell Get-CimInstance Win32_Process (WorkingSetSize, KernelModeTime+UserModeTime). Idle window from t5s to t' +
        idleSeconds +
        's; CPU % = delta CPU time / delta wall time (per one logical core) and / (cores) for machine share.',
      idleSeconds,
      samples,
      summary: {
        finalRssMB: endSample.totalRssMB,
        finalRssBytes: endSample.totalRssBytes,
        t5RssMB: startSample.totalRssMB,
        breakdown: endSample.breakdown,
        idleCpuDeltaMs: Math.round(dCpuMs),
        idleWindowMs: dWallMs,
        cpuPercentOneCore: Math.round((dCpuMs / dWallMs) * 100 * 1000) / 1000,
        cpuPercentMachine: Math.round((dCpuMs / (dWallMs * os.cpus().length)) * 100 * 1000) / 1000,
        logicalCpus: os.cpus().length,
      },
      cleanup: await killAppTree(launched),
    };
  } catch (err) {
    await killAppTree(launched);
    throw err;
  }
}

/* ---------------- phase: package size ---------------- */

function dirSizeBytes(dir, { exclude = [] } = {}) {
  if (!fs.existsSync(dir)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (exclude.includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += dirSizeBytes(full, { exclude });
    else if (entry.isFile()) total += fs.statSync(full).size;
  }
  return total;
}

function measurePackageSize() {
  const exeBytes = fs.existsSync(EXE) ? fs.statSync(EXE).size : 0;
  const distBytes = dirSizeBytes(path.join(HERE, 'dist'));
  const nodeExe = process.execPath;
  const nodeBytes = fs.existsSync(nodeExe) ? fs.statSync(nodeExe).size : 0;
  const serverBytes =
    dirSizeBytes(path.join(REPO_ROOT, 'bin')) + dirSizeBytes(path.join(REPO_ROOT, 'src'));
  const packageJsonBytes = fs.statSync(path.join(REPO_ROOT, 'package.json')).size;
  const sourceBytes = dirSizeBytes(path.join(HERE, 'src-tauri', 'src')) + fs.statSync(path.join(HERE, 'src-tauri', 'Cargo.toml')).size + fs.statSync(path.join(HERE, 'src-tauri', 'tauri.conf.json')).size;

  // Portable-directory composition (measured, not committed): exe + node.exe + server JS.
  const portableDir = path.join(TEMP_ROOT, 'portable-composition');
  fs.rmSync(portableDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(portableDir, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(portableDir, 'src'), { recursive: true });
  if (fs.existsSync(EXE)) fs.copyFileSync(EXE, path.join(portableDir, 'baton-tauri-measure.exe'));
  if (fs.existsSync(nodeExe)) fs.copyFileSync(nodeExe, path.join(portableDir, 'node.exe'));
  fs.copyFileSync(path.join(REPO_ROOT, 'package.json'), path.join(portableDir, 'package.json'));
  fs.cpSync(path.join(REPO_ROOT, 'bin'), path.join(portableDir, 'bin'), { recursive: true });
  fs.cpSync(path.join(REPO_ROOT, 'src'), path.join(portableDir, 'src'), { recursive: true });
  const portableBytes = dirSizeBytes(portableDir);
  fs.rmSync(portableDir, { recursive: true, force: true });

  const MB = (b) => Math.round((b / (1024 * 1024)) * 100) / 100;
  return {
    method:
      'Measurements of the built release exe and a temporary portable directory (exe + node.exe + package.json + bin/ + src/). No NSIS installer was built: the measurement shell uses bundle.active=false and a portable exe; WebView2 runtime is an OS component and is not bundled.',
    artifactType: 'portable exe (cargo build --release, bundle.active=false); no NSIS installer built',
    exePath: path.relative(REPO_ROOT, EXE).split(path.sep).join('/'),
    exeBytes,
    exeMB: MB(exeBytes),
    components: {
      tauriShellExeMB: MB(exeBytes),
      embeddedFrontendPlaceholderDistBytes: distBytes,
      sidecarNodeRuntimeMB: MB(nodeBytes),
      sidecarNodeRuntimePath: nodeExe,
      appServerJsBytes: serverBytes,
      appServerJsKB: Math.round((serverBytes / 1024) * 10) / 10,
      packageJsonBytes,
      tauriSourceBytes: sourceBytes,
    },
    portableDirectoryBytes: portableBytes,
    portableDirectoryMB: MB(portableBytes),
    webview2RuntimeBundled: false,
    notes: [
      'The portable directory above bundles node.exe; if the system Node 24 is used instead, the shipped artifact is just the exe (~' + MB(exeBytes) + ' MB).',
      'WebView2 runtime is OS-provided (not included in these numbers).',
      'Rust shell is a measurement-only thin wrapper; no NSIS/MSI installer was produced in this spike (would need tauri-cli bundler + installer tooling).',
    ],
  };
}

/* ---------------- phase: 1k-event UI latency ---------------- */

class Cdp {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', (e) => reject(new Error(`cdp ws error: ${e?.message ?? 'error'}`)));
    });
    this.ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(JSON.stringify(msg.error)));
          else resolve(msg.result);
        }
      } catch {
        /* ignore */
      }
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    return await new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`eval failed: ${JSON.stringify(r.exceptionDetails).slice(0, 500)}`);
    return r.result?.value;
  }
  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

async function connectCdp(cdpPort, pagePort, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
      const list = await res.json();
      const page = list.find((t) => t.type === 'page' && String(t.url).includes(`127.0.0.1:${pagePort}`)) ?? list.find((t) => t.type === 'page');
      if (page?.webSocketDebuggerUrl) {
        const cdp = new Cdp(page.webSocketDebuggerUrl);
        await cdp.ready;
        await cdp.send('Runtime.enable');
        return cdp;
      }
      lastErr = new Error('no page target yet');
    } catch (err) {
      lastErr = err;
    }
    await sleep(200);
  }
  throw new Error(`CDP connect timeout: ${lastErr?.message ?? 'unknown'}`);
}

async function measureEventLatency() {
  fs.mkdirSync(TEMP_ROOT, { recursive: true });
  await cleanupLeftovers();

  // Task workspace lives outside the repo git worktree under its own isolated parent,
  // so the A4 parent-tree / nested-git guards see no unrelated repository churn.
  const taskParent = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-tauri-latency-'));
  const eventsDir = path.join(taskParent, 'task');
  fs.mkdirSync(eventsDir, { recursive: true });
  fs.writeFileSync(path.join(eventsDir, 'verify.cjs'), 'process.exit(0);\n', 'utf8');

  const TOOL_STEPS = 220; // 220 * 5 events + final step/handoff/verifier/workspace ≈ 1108 events
  const script = [];
  for (let i = 0; i < TOOL_STEPS; i += 1) {
    script.push({
      type: 'tool_call',
      name: 'write_file',
      arguments: { path: 'scratch.txt', content: `tick-${i}` },
    });
  }
  script.push({ type: 'text', text: 'Latency run complete.' });
  const scriptPath = path.join(TEMP_ROOT, 'latency-script.json');
  fs.writeFileSync(scriptPath, JSON.stringify(script), 'utf8');

  const cdpPort = 9333 + Math.floor(Math.random() * 500);
  const readyFile = path.join(TEMP_ROOT, 'ready-latency.json');
  const launched = await launchApp({
    readyFile,
    env: {
      BATON_TAURI_SCRIPT: scriptPath,
      BATON_TAURI_CDP_PORT: String(cdpPort),
    },
  });
  const ready = launched.ready;
  const runId = `run_latency_${Date.now()}`;
  let cdp = null;
  try {
    cdp = await connectCdp(cdpPort, ready.port);
    await cdp.eval(`(() => {
      if (window.__lat) return 'already';
      const log = (window.__lat = { rendered: [], pending: [], totalMessages: 0, typeFilter: new Set(['run.queued','run.started','step.started','handoff','llm.responded','tool.result','verify.completed']), errors: [] });
      const Orig = window.EventSource;
      function WrappedEventSource(url, opts) {
        const es = new Orig(url, opts);
        es.addEventListener('message', (e) => {
          try {
            const data = JSON.parse(e.data);
            log.totalMessages += 1;
            if (log.typeFilter.has(data.type)) {
              log.pending.push({ seq: data.seq, type: data.type, eventTs: Date.parse(data.ts), recvEpochMs: Date.now() });
            }
          } catch (err) { log.errors.push(String(err)); }
        });
        return es;
      }
      WrappedEventSource.prototype = Orig.prototype;
      WrappedEventSource.CONNECTING = Orig.CONNECTING;
      WrappedEventSource.OPEN = Orig.OPEN;
      WrappedEventSource.CLOSED = Orig.CLOSED;
      window.EventSource = WrappedEventSource;
      const tl = document.getElementById('timeline');
      new MutationObserver((muts) => {
        let added = 0;
        for (const m of muts) added += m.addedNodes.length;
        const now = Date.now();
        for (let i = 0; i < added; i += 1) {
          const s = log.pending.shift();
          if (s) log.rendered.push({ seq: s.seq, type: s.type, eventTs: s.eventTs, recvEpochMs: s.recvEpochMs, renderEpochMs: now, latencyMs: now - s.eventTs, recvToRenderMs: now - s.recvEpochMs });
        }
      }).observe(tl, { childList: true });
      return 'installed';
    })()`);

    await cdp.eval(`(() => {
      document.getElementById('goal').value = 'Latency 1k events run';
      document.getElementById('dir').value = ${JSON.stringify(eventsDir)};
      document.getElementById('verify').value = 'node verify.cjs';
      document.getElementById('max-steps').value = '500';
      document.getElementById('max-ms').value = '120';
      document.getElementById('primary-btn').click();
      return true;
    })()`);

    const terminalTexts = ['完成', '失败', '已取消', '达到预算上限'];
    const deadline = Date.now() + 90_000;
    let statusText = '';
    while (Date.now() < deadline) {
      await sleep(200);
      const snap = await cdp.eval(
        "JSON.stringify({ status: document.getElementById('run-status').innerText, rendered: (window.__lat && window.__lat.rendered.length) || 0, pending: (window.__lat && window.__lat.pending.length) || 0, msgs: (window.__lat && window.__lat.totalMessages) || 0 })",
      );
      const parsed = JSON.parse(snap);
      statusText = parsed.status;
      if (terminalTexts.some((t) => statusText.includes(t)) && parsed.pending === 0) {
        await sleep(400);
        break;
      }
    }
    const collected = JSON.parse(
      await cdp.eval(
        "JSON.stringify({ rendered: (window.__lat && window.__lat.rendered) || [], totalMessages: (window.__lat && window.__lat.totalMessages) || 0, pending: (window.__lat && window.__lat.pending.length) || 0, errors: (window.__lat && window.__lat.errors) || [], status: document.getElementById('run-status').innerText, hash: location.hash })",
      ),
    );

    // Read the run log from the sidecar data dir for ground truth (total events, status).
    const runsDir = path.join(DATA_DIR, 'runs');
    let found = null;
    for (const id of fs.existsSync(runsDir) ? fs.readdirSync(runsDir) : []) {
      const f = path.join(runsDir, id, 'events.jsonl');
      if (!fs.existsSync(f)) continue;
      try {
        const evs = readEvents(f);
        const sm = replayEvents(evs);
        if (sm.goal === 'Latency 1k events run') {
          if (!found || String(sm.queuedAt) > String(found.sm.queuedAt)) found = { id, evs, sm };
        }
      } catch {
        /* ignore */
      }
    }

    const rendered = collected.rendered;
    const latencies = rendered.map((r) => r.latencyMs);
    const recvToRender = rendered.map((r) => r.recvToRenderMs);
    const summary = {
      method:
        'Real Tauri WebView2 window (CDP attached via WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS) on the BATON Web UI with sidecar configured with a scripted provider script of 220 tool-call steps (221 LLM responses). The run is started through the real UI form (click 开始). An injected observer wraps EventSource message frames and a MutationObserver on #timeline; for each rendered timeline item (UI renders run.queued/run.started/step.started/handoff/llm.responded/tool.result/verify.completed), latencyMs = DOM render epoch (MutationObserver callback, baked into the same event loop turn as the append) - event.ts (server EventLog wall-clock ms); recvToRenderMs = render - client EventSource message receive. Burst 1k+ events over local SSE while the UI renders.',
      runId: found?.id ?? null,
      workspaceRun: { events: 'server events.jsonl', totalEvents: found?.evs.length ?? null, status: found?.sm.status ?? null, verifyAttempts: found?.sm.verifyAttempts ?? null, steps: found?.sm.stepsStarted ?? null },
      ui: { finalStatusText: collected.status, totalEventSourceMessages: collected.totalMessages, renderedSamples: rendered.length, pendingUnattributed: collected.pending, hash: collected.hash, injectedObserverErrors: collected.errors },
      stats: {
        latencyMs: stats(latencies),
        recvToRenderMs: stats(recvToRender),
      },
      byType: Object.fromEntries(
        [...new Set(rendered.map((r) => r.type))].map((t) => [t, stats(rendered.filter((r) => r.type === t).map((r) => r.latencyMs))]),
      ),
      notes: [
        'Timestamps are same-machine wall clock (Date.now()/event ts) with 1ms resolution; values can be 0..few ms.',
        'Latency includes SSE receive + JSON parse + DOM timeline append; it does not include server-side event production time before ts.',
        'Rendered timeline items are a subset of all events (the UI intentionally skips step.finished/tool.called/workspace.changed/run.finished/run.failed/run.cancelled/budget.exceeded in the timeline); totalEventSourceMessages and totalEvents cover the full 1k+ stream.',
      ],
    };
    fs.writeFileSync(LATENCY_SAMPLES_PATH, JSON.stringify({ runId: found?.id ?? null, rendered, status: collected.status }, null, 2), 'utf8');
    return summary;
  } finally {
    if (cdp) cdp.close();
    const cleanup = await killAppTree(launched);
    if (!cleanup.exeAlive && !cleanup.sidecarAlive) {
      // good
    }
    fs.rmSync(taskParent, { recursive: true, force: true });
  }
}

/* ---------------- main ---------------- */

async function main() {
  const phase = arg('phase', 'all');
  const runs = Number(arg('runs', '20'));
  const idleSeconds = Number(arg('idle-seconds', '60'));
  fs.mkdirSync(TEMP_ROOT, { recursive: true });

  const results = fs.existsSync(RESULTS_PATH) ? JSON.parse(fs.readFileSync(RESULTS_PATH, 'utf8')) : {};
  results.generatedAt = new Date().toISOString();
  results.environment = environmentInfo();
  results.harness = {
    node: process.version,
    script: 'experiments/tauri-measure/measure.mjs',
    exe: path.relative(REPO_ROOT, EXE).split(path.sep).join('/'),
    exeExists: fs.existsSync(EXE),
  };
  if (!fs.existsSync(EXE)) {
    results.build = { ok: false, error: `missing exe: ${EXE}` };
    fs.writeFileSync(RESULTS_PATH, JSON.stringify(results, null, 2) + '\n', 'utf8');
    console.error('missing exe; build with cargo build --release first');
    process.exitCode = 1;
    return;
  }

  const doPhase = (p) => phase === 'all' || phase === p;
  if (doPhase('size')) {
    results.packageSize = measurePackageSize();
    console.log(`size: exe=${results.packageSize.exeMB}MB portableWithNode=${results.packageSize.portableDirectoryMB}MB`);
  }
  if (doPhase('cold')) {
    results.coldStart = await measureColdStart({ runs });
    console.log(`cold start (n=${runs}): ${JSON.stringify(results.coldStart.stats.allStats)} first=${results.coldStart.stats.firstRun} warm=${JSON.stringify(results.coldStart.stats.warmRelaunchRuns2toN)}`);
  }
  if (doPhase('rss')) {
    results.idle = await measureIdle({ idleSeconds });
    console.log(`idle: rss=${results.idle.summary.finalRssMB}MB cpu1core=${results.idle.summary.cpuPercentOneCore}% cpuMachine=${results.idle.summary.cpuPercentMachine}%`);
  }
  if (doPhase('latency')) {
    results.eventLatency = await measureEventLatency();
    console.log(`latency: events=${results.eventLatency.workspaceRun.totalEvents} rendered=${results.eventLatency.ui.renderedSamples} stats=${JSON.stringify(results.eventLatency.stats.latencyMs)}`);
  }

  fs.writeFileSync(RESULTS_PATH, JSON.stringify(results, null, 2) + '\n', 'utf8');
  console.log(`results: ${RESULTS_PATH}`);
}

main().catch((err) => {
  console.error(err?.stack ?? err);
  process.exitCode = 1;
});
