#!/usr/bin/env node
/**
 * LOOM thin-shell trial launcher (Windows double-click via start-loom.cmd,
 * or PowerShell start-loom.ps1).
 *
 * What it does:
 *   1. loads optional local config from .env if present:
 *        - <repo>/.env   (highest priority)
 *        - %USERPROFILE%/.loom/.env
 *      (keys such as ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN / ANTHROPIC_API_KEY /
 *       ANTHROPIC_MODEL / ANTHROPIC_DEFAULT_SONNET_MODEL for the Claude Code CLI
 *       subprocess; without a .env file the current process environment is used,
 *       and Claude Code's own login configuration also works on its own).
 *      Values are NEVER printed (only key names + file path). .env is gitignored.
 *   2. prepares isolated trial copies of the bundled fixtures under the trial
 *      directory (default: %USERPROFILE%/loom-trial) without overwriting
 *      existing copies (so edits are never clobbered), with a git baseline when
 *      git is available;
 *   3. picks a free port (default 3717; if occupied by another LOOM, opens the
 *      existing page; otherwise picks the next free port);
 *   4. spawns `node bin/loom.js serve --port <port> --data-dir <trial>/data`,
 *      waits for /api/health, checks /api/agents (Claude Code availability),
 *      then opens the browser;
 *   5. prints how to stop (Ctrl+C / close the window).
 *
 * The shell itself has no LLM provider and no verification step: each task is
 * one external agent (Claude Code) subprocess wrapped by the shell.
 *
 * Usage:
 *   node scripts/start-loom.mjs [--port 3717] [--trial-dir <dir>] [--data-dir <dir>]
 *                                [--no-open] [--prepare-only] [--help]
 */

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOOM_BIN = path.join(REPO_ROOT, 'bin', 'loom.js');

const TRIAL_TASKS = [
  {
    name: 'py-slugify',
    runtime: 'Python 3 (standard library)',
    goal: 'Implement slugify(text) in slugify.py so all tests in tests/ pass. Only edit slugify.py; do not modify the tests and do not commit.',
    manualTest: 'python -m unittest discover -s tests -v',
  },
  {
    name: 'node-cart',
    runtime: 'Node.js (no dependencies)',
    goal: 'Implement orderTotal(items, options) in cart.js so node --test passes. Only edit cart.js; do not modify test/ or package.json and do not commit.',
    manualTest: 'node --test',
  },
  {
    name: 'py-duration',
    runtime: 'Python 3 (standard library)',
    goal: 'Implement parse_duration(text) in duration.py so all tests in tests/ pass. Only edit duration.py; do not modify the tests and do not commit.',
    manualTest: 'python -m unittest discover -s tests -v',
  },
];

function printHelp() {
  process.stdout.write(
    [
      'LOOM one-click trial launcher',
      '',
      'Usage:',
      '  start-loom.cmd                    Start from the command line or by double-click (default port 3717)',
      '  start-loom.cmd --port 3800        Set the starting port',
      '  start-loom.cmd --no-open          Start without opening the browser automatically',
      '  start-loom.cmd --prepare-only     Only prepare the trial directory and print samples; do not start the server',
      '  start-loom.cmd --trial-dir <dir>  Set the trial directory (default %USERPROFILE%\\loom-trial)',
      '',
      'Configuration: optional. Reads .env at the repo root and %USERPROFILE%\\.loom\\.env first, falling back to the current environment;',
      '.env is in .gitignore; the launcher only reports which keys were read and never prints values.',
      'Claude Code uses the local claude.exe login configuration; to use a custom gateway, set in .env:',
      'ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN or ANTHROPIC_API_KEY / ANTHROPIC_MODEL; see .env.example at the repo root.',
      '',
      'About: LOOM is a local shell around Claude Code: add a project directory on the left, start a task with a one-line goal,',
      'watch Claude Code work in real time, then review per-file diffs and the commands/tests it ran, and export a patch.',
      'LOOM sets no step/time budget and does not run independent verification; Claude Code runs the tests and the shell shows its output.',
      '',
      'Stop: press Ctrl+C in the launcher window, or close the window.',
      '',
    ].join('\n'),
  );
}

function parseArgs(argv) {
  const out = { port: 3717, noOpen: false, prepareOnly: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--no-open') out.noOpen = true;
    else if (a === '--prepare-only') out.prepareOnly = true;
    else if (a === '--port' && argv[i + 1]) {
      out.port = Number(argv[i + 1]);
      i += 1;
    } else if (a.startsWith('--port=')) out.port = Number(a.slice('--port='.length));
    else if (a === '--trial-dir' && argv[i + 1]) {
      out.trialDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (a.startsWith('--trial-dir=')) out.trialDir = path.resolve(a.slice('--trial-dir='.length));
    else if (a === '--data-dir' && argv[i + 1]) {
      out.dataDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (a.startsWith('--data-dir=')) out.dataDir = path.resolve(a.slice('--data-dir='.length));
    else if (a.trim() !== '') {
      process.stderr.write(`[LOOM] Unknown argument: ${a} (use --help for usage)\n`);
      out.help = true;
    }
  }
  if (!Number.isInteger(out.port) || out.port < 1 || out.port > 65535) out.port = 3717;
  return out;
}

function parseEnvFile(file) {
  if (!fs.existsSync(file)) return null;
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const out = {};
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice(7).trim();
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

/**
 * Load .env files; values override the current process environment ("local .env
 * first, process env as fallback"). Never prints values.
 */
function loadLocalEnv() {
  const candidates = [];
  // Precedence (lowest -> highest): legacy ~/.baton/.env (compat, pre-rename) <
  // ~/.loom/.env < <repo>/.env; process env is the final fallback.
  const legacyUserEnv = path.join(os.homedir(), '.baton', '.env');
  const userEnv = path.join(os.homedir(), '.loom', '.env');
  const repoEnv = path.join(REPO_ROOT, '.env');
  if (fs.existsSync(legacyUserEnv)) candidates.push(legacyUserEnv);
  if (fs.existsSync(userEnv)) candidates.push(userEnv);
  if (fs.existsSync(repoEnv)) candidates.push(repoEnv);

  const applied = new Map();
  const loadedFiles = [];
  for (const file of candidates) {
    const values = parseEnvFile(file);
    if (!values) continue;
    loadedFiles.push(file);
    for (const [key, value] of Object.entries(values)) {
      if (value === '') continue;
      process.env[key] = value;
      applied.set(key, path.basename(file));
    }
  }
  return { loadedFiles, applied };
}

function maskKeyList(keys) {
  // Only names are reported, never values.
  return keys.filter((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)).join(', ');
}

function tryGitBaseline(dir) {
  try {
    const run = (args) =>
      spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    const probe = run(['--version']);
    if (probe.error || probe.status !== 0) return { ok: false, reason: 'git is unavailable' };
    const init = run(['init']);
    if (init.status !== 0) return { ok: false, reason: 'git init failed' };
    run(['config', 'core.autocrlf', 'false']);
    const add = run(['add', '-A']);
    if (add.status !== 0) return { ok: false, reason: 'git add failed' };
    const commit = run(['-c', 'user.name=LOOM', '-c', 'user.email=loom@local', 'commit', '-m', 'baseline']);
    if (commit.status !== 0) return { ok: false, reason: 'git commit failed' };
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err?.message ?? String(err) };
  }
}

/**
 * Trial directory: default ~/loom-trial. Rename compatibility: if the new
 * directory does not exist yet but the legacy ~/baton-trial (pre-rename) does,
 * migrate it (rename) so trial copies/data from before the rename are kept; if
 * the rename fails, keep using the legacy directory in place.
 */
function resolveTrialDir(explicit) {
  if (explicit) return explicit;
  const next = path.join(os.homedir(), 'loom-trial');
  const legacy = path.join(os.homedir(), 'baton-trial');
  if (!fs.existsSync(next) && fs.existsSync(legacy)) {
    try {
      fs.renameSync(legacy, next);
      return next;
    } catch {
      return legacy;
    }
  }
  return next;
}

function prepareTrial(trialDir) {
  fs.mkdirSync(trialDir, { recursive: true });
  const results = [];
  for (const task of TRIAL_TASKS) {
    const srcDir = path.join(REPO_ROOT, 'fixtures', task.name);
    const dstDir = path.join(trialDir, task.name);
    const existed = fs.existsSync(dstDir) && fs.readdirSync(dstDir).length > 0;
    let copied = false;
    let git = null;
    if (!existed) {
      fs.cpSync(srcDir, dstDir, { recursive: true });
      copied = true;
      git = tryGitBaseline(dstDir);
    }
    results.push({ ...task, dir: dstDir, copied, existed, git });
  }
  const lines = [
    'LOOM trial task list (generated by start-loom)',
    '',
    'Each sample works in its own copy directory; the original fixtures/ is never modified.',
    'These samples start with failing tests (on purpose): Claude Code needs to change the code to make them pass.',
    '',
    'How to use:',
    '  1. After starting, click "+ Add project" on the left and enter any directory path below (or any of your own local repos).',
    '  2. Click "New session", write a one-line goal (copy one from below), keep agent Claude Code and the default permission.',
    '  3. Click "Start": watch Claude Code work in real time, then review per-file diffs and the commands/tests it ran.',
    '  4. Use "Stop", "Export patch", "Mark done" as needed; past tasks can be reopened at any time.',
    '',
    'Note: LOOM sets no step/time budget and does not run independent verification; Claude Code runs the tests and the shell only shows its output.',
    'The page has no verify-command input, no budget, and no plan card.',
    '',
  ];
  for (const r of results) {
    lines.push(`== ${r.name} (${r.runtime}) ==`);
    lines.push(`Project directory: ${r.dir}`);
    lines.push(`Goal: ${r.goal}`);
    lines.push(`Status: ${r.copied ? 'copied this time (failing initial tests are expected)' : 'already exists; your changes were kept and not overwritten'}`);
    lines.push(`Run the tests manually if you want (optional): cd "${r.dir}" && ${r.manualTest}`);
    lines.push('');
  }
  lines.push('Reset: close LOOM, delete the whole trial directory (default %USERPROFILE%\\loom-trial), then double-click start-loom.cmd to regenerate clean copies.');
  lines.push('Clear history only: close LOOM and delete the data folder under the trial directory.');
  lines.push('');
  try {
    fs.writeFileSync(path.join(trialDir, 'TRIAL-TASKS.txt'), lines.join('\n'), 'utf8');
  } catch {
    /* best effort */
  }
  return results;
}

function probeHealth(port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const req = net.connect({ host: '127.0.0.1', port });
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      req.destroy();
      resolve(value);
    };
    req.setTimeout(timeoutMs, () => finish(null));
    req.on('error', () => finish(null));
    req.on('connect', () => {
      req.write(`GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`);
      let data = '';
      req.on('data', (chunk) => {
        data += String(chunk);
        if (data.includes('"ok":true')) finish(true);
      });
      req.on('end', () => finish(/"ok"\s*:\s*true/.test(data)));
    });
  });
}

async function probeAgents(url) {
  try {
    const res = await fetch(`${url}/api/agents`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return null;
    const list = await res.json();
    return Array.isArray(list) ? list : null;
  } catch {
    return null;
  }
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '127.0.0.1');
  });
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      const child = spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore', windowsHide: true, detached: true });
      child.on('error', () => {});
      child.unref();
    } else if (process.platform === 'darwin') {
      const child = spawn('open', [url], { stdio: 'ignore', detached: true });
      child.on('error', () => {});
      child.unref();
    } else {
      const child = spawn('xdg-open', [url], { stdio: 'ignore', detached: true });
      child.on('error', () => {});
      child.unref();
    }
    return true;
  } catch {
    return false;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function printTrialTasks(prepared) {
  process.stdout.write('\nTry these 3 samples (click "+ Add project" on the left, enter the directory, and copy the goal into a new session):\n');
  for (const r of prepared) {
    process.stdout.write(`\n[${r.name} · ${r.runtime}]\n  Project directory: ${r.dir}\n  Goal: ${r.goal}\n`);
  }
}

async function printAgentStatus(url) {
  const agents = await probeAgents(url);
  if (!agents || agents.length === 0) return;
  for (const a of agents) {
    const name = a.displayName || a.id;
    if (a.available) {
      const version = a.version ? ` ${a.version}` : '';
      process.stdout.write(`agent: ${name}${version} (available)\n`);
    } else {
      process.stdout.write(`agent: ${name} (unavailable${a.reason ? `: ${a.reason}` : ''})\n`);
      process.stdout.write('  Next: make sure Claude Code is installed and signed in (the `claude` command works), then refresh the page.\n');
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return 0;
  }

  process.stdout.write('==============================================\n');
  process.stdout.write(' LOOM local trial launcher\n');
  process.stdout.write('==============================================\n');
  process.stdout.write(`Node: ${process.version} (${process.execPath})\n`);

  const trialDir = resolveTrialDir(args.trialDir);
  const dataDir = args.dataDir ?? path.join(trialDir, 'data');

  // ---- 1) optional local config: .env preferred over process env ----
  const envInfo = loadLocalEnv();
  if (envInfo.loadedFiles.length > 0) {
    process.stdout.write(`Config files: ${envInfo.loadedFiles.join(' , ')}\n`);
    process.stdout.write(`Keys read (values hidden): ${maskKeyList([...envInfo.applied.keys()]) || '(none)'}\n`);
  } else {
    process.stdout.write('Config files: no .env found (repo root or %USERPROFILE%\\.loom\\.env); using the current environment and Claude Code\'s own login configuration.\n');
  }
  process.stdout.write('agent: Claude Code (local claude.exe; the shell only wraps, displays and archives, and never calls a model service directly)\n');

  // ---- 2) trial copies of the bundled fixtures ----
  const prepared = prepareTrial(trialDir);
  process.stdout.write(`Trial directory: ${trialDir}\n`);
  for (const r of prepared) {
    process.stdout.write(
      `  - ${r.name}: ${r.copied ? 'copied clean copy' : 'already exists (your changes kept)'}${r.copied && r.git ? (r.git.ok ? ', git baseline created' : `, git baseline skipped (${r.git.reason})`) : ''}\n`,
    );
  }
  process.stdout.write(`Task list: ${path.join(trialDir, 'TRIAL-TASKS.txt')}\n`);

  if (args.prepareOnly) {
    process.stdout.write('\n--prepare-only: trial directory prepared only; the server was not started.\n');
    printTrialTasks(prepared);
    return 0;
  }

  // ---- 3) pick port: reuse existing LOOM if the preferred port is already ours ----
  const preferredPort = args.port;
  if (!(await isPortFree(preferredPort))) {
    const existing = await probeHealth(preferredPort);
    if (existing) {
      const url = `http://127.0.0.1:${preferredPort}`;
      process.stdout.write(`\nFound LOOM already running on port ${preferredPort}: ${url}\n`);
      if (!args.noOpen) openBrowser(url);
      process.stdout.write('Opened the page for you (did not start a second server).\n');
      return 0;
    }
    let freePort = null;
    for (let p = preferredPort + 1; p <= Math.min(65535, preferredPort + 20); p += 1) {
      if (await isPortFree(p)) {
        freePort = p;
        break;
      }
    }
    if (freePort === null) {
      process.stderr.write(`\n[LOOM] Port ${preferredPort} is in use and no free port was found nearby. Close the program using it or choose another port with --port.\n`);
      return 1;
    }
    process.stdout.write(`\nNote: port ${preferredPort} is in use by another program; switching to port ${freePort}.\n`);
  }

  let port = preferredPort;
  if (!(await isPortFree(port))) {
    for (let p = preferredPort + 1; p <= Math.min(65535, preferredPort + 20); p += 1) {
      if (await isPortFree(p)) {
        port = p;
        break;
      }
    }
  }
  const url = `http://127.0.0.1:${port}`;

  // ---- 4) start the shell server and wait until it is ready ----
  process.stdout.write(`\nStarting the LOOM shell server (port ${port})…\n`);
  const child = spawn(
    process.execPath,
    [LOOM_BIN, 'serve', '--port', String(port), '--data-dir', dataDir],
    { cwd: REPO_ROOT, env: process.env, stdio: 'inherit' },
  );

  let ready = false;
  let exitInfo = null;
  child.on('exit', (code, signal) => {
    exitInfo = { code, signal };
  });

  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (exitInfo) break;
    const health = await probeHealth(port, 600);
    if (health) {
      ready = true;
      break;
    }
    await sleep(200);
  }

  if (!ready) {
    if (!exitInfo) {
      process.stderr.write('\n[LOOM] The server did not become ready within 20 seconds; startup stopped.\n');
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      return 1;
    }
    process.stderr.write(`\n[LOOM] Server failed to start (exit code ${exitInfo.code ?? exitInfo.signal ?? 'unknown'}).\n`);
    process.stderr.write('Fix: make sure Node.js 24+ is available and check the error above; you can also run start-loom.cmd --prepare-only to check the trial directory.\n');
    return 1;
  }

  process.stdout.write('\n==============================================\n');
  process.stdout.write(` LOOM is running: ${url}\n`);
  process.stdout.write('==============================================\n');
  process.stdout.write(`Data directory: ${dataDir} (projects and history live here; restarting does not lose data)\n`);
  await printAgentStatus(url);

  process.stdout.write('\nHow to use:\n');
  process.stdout.write('  1. Click "+ Add project" on the left and enter a local directory path (for example a sample directory above).\n');
  process.stdout.write('  2. Click "New session", write a one-line goal, keep agent Claude Code and the default permission, then click "Start".\n');
  process.stdout.write('  3. Watch the timeline live; afterwards review per-file diffs and the commands/tests Claude Code ran, and export a patch.\n');
  process.stdout.write('  Note: LOOM sets no step/time budget and does not run independent verification; Claude Code runs the tests and the shell only shows its output.\n');

  printTrialTasks(prepared);

  process.stdout.write('\nStop: press Ctrl+C in this window (or just close it).\n');
  process.stdout.write('(After closing, history stays in the data directory; on the next start you can reopen it from the project and history lists on the left.)\n\n');

  if (!args.noOpen) {
    const opened = openBrowser(url);
    process.stdout.write(opened ? `Opened ${url} in your browser\n` : `Open ${url} in your browser manually\n`);
  } else {
    process.stdout.write(`Open ${url} in your browser manually\n`);
  }

  // ---- 5) stay attached; forward Ctrl+C / SIGTERM to the server ----
  return await new Promise((resolve) => {
    let stopping = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      try {
        child.kill('SIGTERM');
      } catch {
        /* ignore */
      }
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    child.once('exit', (code, signal) => {
      process.stdout.write(`\n[LOOM] Server stopped (${code === null ? signal ?? 'closed' : `exit code ${code}`}).\n`);
      resolve(code === null || typeof code !== 'number' ? 0 : code);
    });
  });
}

main()
  .then((code) => {
    process.exitCode = typeof code === 'number' ? code : 0;
  })
  .catch((err) => {
    process.stderr.write(`[LOOM] Launcher error: ${err?.message ?? String(err)}\n`);
    process.exitCode = 1;
  });
