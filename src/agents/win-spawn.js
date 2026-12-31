/**
 * LOOM Windows spawn layer (ADR v4 §0).
 *
 * The SDK cannot find Windows `.cmd` shims and Node 24 refuses to spawn them
 * with shell:false (EINVAL), so LOOM resolves the real Claude Code entry
 * itself and plugs it into the SDK via `spawnClaudeCodeProcess`:
 *
 *   - `resolveClaudeEntry()` scans PATH / PATHEXT / common npm install roots
 *     (%APPDATA%\npm, ~/.local/bin, ...), follows `claude.cmd` to
 *     `<root>/node_modules/@anthropic-ai/claude-code` via package.json `bin`,
 *     and returns a directly spawnable entry:
 *         { command, prefixArgs, kind: 'native' | 'node-bin', sourcePath, version?, via? }
 *     `.cmd` / `.bat` are never returned — they are only used as breadcrumbs.
 *   - `spawnClaude(options)` implements the SDK's `spawnClaudeCodeProcess`
 *     hook contract: `child_process.spawn(command, [...prefixArgs, ...args],
 *     {cwd, env, shell:false, windowsHide:true, stdio:['pipe','pipe','pipe']})`.
 *     The returned ChildProcess satisfies the SDK `SpawnedProcess` interface
 *     (stdin/stdout/killed/exitCode/signalCode/kill/on/once/off).
 *     PID, parent/child relationship and exit proof are recorded in a small
 *     in-memory registry (`listTrackedProcesses()`).
 *   - `killProcessTree(pid)` kills the whole tree: Windows
 *     `taskkill /T /F /PID <pid>`; POSIX process group (`-pid`).
 *
 * Everything is mockable through `deps` for unit tests.
 */

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const CLAUDE_PACKAGE_PARTS = ['node_modules', '@anthropic-ai', 'claude-code'];
const CODEX_PACKAGE_PARTS = ['node_modules', '@openai', 'codex'];

function isFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isDir(dirPath) {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function readPackageJson(pkgRoot, P) {
  const file = P.join(pkgRoot, 'package.json');
  if (!isFile(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function binTarget(pkg, P, preferredKeys = ['claude', 'claude-code']) {
  if (!pkg || !pkg.bin) return null;
  if (typeof pkg.bin === 'string' && pkg.bin.trim() !== '') return pkg.bin.trim();
  if (typeof pkg.bin === 'object') {
    for (const key of preferredKeys) {
      if (typeof pkg.bin[key] === 'string' && pkg.bin[key].trim() !== '') return pkg.bin[key].trim();
    }
    for (const value of Object.values(pkg.bin)) {
      if (typeof value === 'string' && value.trim() !== '') return value.trim();
    }
  }
  return null;
}

function entryFromFile(target, P) {
  const resolved = P.resolve(target);
  if (!isFile(resolved)) return null;
  const lower = resolved.toLowerCase();
  if (lower.endsWith('.cmd') || lower.endsWith('.bat')) return null; // never spawn shims
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return { command: process.execPath, prefixArgs: [resolved], kind: 'node-bin', sourcePath: resolved };
  }
  return { command: resolved, prefixArgs: [], kind: 'native', sourcePath: resolved };
}

/**
 * Resolve `<installRoot>/node_modules/@anthropic-ai/claude-code` to a real,
 * spawnable entry via package.json `bin` (or the native bin fallback).
 */
function resolvePackageEntry(installRoot, P, via) {
  const pkgRoot = P.join(installRoot, ...CLAUDE_PACKAGE_PARTS);
  if (!isDir(pkgRoot)) return null;
  const pkg = readPackageJson(pkgRoot, P);
  const version = pkg && typeof pkg.version === 'string' ? pkg.version : undefined;
  const rel = binTarget(pkg, P);
  if (rel) {
    const target = rel.includes('/') || rel.includes('\\') ? P.join(pkgRoot, ...rel.split(/[\\/]+/)) : P.join(pkgRoot, rel);
    const entry = entryFromFile(target, P);
    if (entry) return { ...entry, ...(version ? { version } : {}), via };
  }
  // Fallback for packages without package.json bin: the known native layout.
  const exe = entryFromFile(P.join(pkgRoot, 'bin', 'claude.exe'), P);
  if (exe) return { ...exe, ...(version ? { version } : {}), via };
  // Legacy JS CLI layout.
  const js = entryFromFile(P.join(pkgRoot, 'cli.js'), P);
  if (js) return { ...js, ...(version ? { version } : {}), via };
  return null;
}

/**
 * Resolve a real Claude Code entry (never `.cmd` / `.bat`).
 *
 * Order:
 *   1. LOOM_CLAUDE_BIN override (.cmd is resolved through its sibling package;
 *      .js runs under process.execPath; anything else must be an existing file)
 *   2. PATH: `claude.exe` (win) / `claude` (posix)
 *   3. PATH dirs that hold `claude.cmd` / `claude`: follow
 *      `node_modules/@anthropic-ai/claude-code` package.json `bin`
 *   4. %APPDATA%\npm (npm global root) and %USERPROFILE%\.local\bin\claude.exe
 *      (win) ; ~/.local/bin/claude (posix)
 *
 * @returns {{command: string, prefixArgs: string[], kind: 'native'|'node-bin', sourcePath: string, version?: string, via: string}|null}
 */
export function resolveClaudeEntry({ env = process.env, platform = process.platform } = {}) {
  const isWin = platform === 'win32';
  const P = isWin ? path.win32 : path.posix;

  // LOOM_CLAUDE_BIN first; deprecated legacy BATON_CLAUDE_BIN accepted as fallback.
  const override =
    typeof env.LOOM_CLAUDE_BIN === 'string' && env.LOOM_CLAUDE_BIN.trim() !== ''
      ? env.LOOM_CLAUDE_BIN
      : env.BATON_CLAUDE_BIN;
  if (typeof override === 'string' && override.trim() !== '') {
    const raw = override.trim();
    const lower = raw.toLowerCase();
    if (isWin && (lower.endsWith('.cmd') || lower.endsWith('.bat'))) {
      // Shim is only a breadcrumb: resolve the package installed beside it.
      const installRoot = P.dirname(P.resolve(raw));
      return resolvePackageEntry(installRoot, P, 'env-shim-package');
    }
    if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
      const entry = entryFromFile(P.resolve(raw), P);
      return entry ? { ...entry, via: 'env' } : null;
    }
    const entry = entryFromFile(raw, P);
    return entry ? { ...entry, via: 'env' } : null;
  }

  const pathValue = env.PATH ?? env.Path ?? '';
  const dirs = String(pathValue)
    .split(isWin ? ';' : ':')
    .map((d) => d.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);

  if (isWin) {
    for (const dir of dirs) {
      const exe = entryFromFile(P.join(dir, 'claude.exe'), P);
      if (exe) return { ...exe, via: 'path-exe' };
    }
    for (const dir of dirs) {
      const shim = P.join(dir, 'claude.cmd');
      if (isFile(shim) || isFile(P.join(dir, 'claude'))) {
        const entry = resolvePackageEntry(P.resolve(dir), P, 'path-shim-package');
        if (entry) return entry;
      }
    }
    if (typeof env.APPDATA === 'string' && env.APPDATA !== '') {
      const npmRoot = P.resolve(env.APPDATA, 'npm');
      if (isDir(npmRoot)) {
        const entry = resolvePackageEntry(npmRoot, P, 'appdata-npm-package');
        if (entry) return entry;
      }
    }
    const home = env.USERPROFILE ?? env.HOME ?? '';
    if (home) {
      const native = entryFromFile(P.join(home, '.local', 'bin', 'claude.exe'), P);
      if (native) return { ...native, via: 'home-native' };
      const localPkg = resolvePackageEntry(P.join(home, '.npm-global'), P, 'home-npm-package');
      if (localPkg) return localPkg;
    }
    return null;
  }

  for (const dir of dirs) {
    const bin = entryFromFile(P.join(dir, 'claude'), P);
    if (bin) return { ...bin, via: 'path' };
  }
  if (typeof env.HOME === 'string' && env.HOME !== '') {
    const native = entryFromFile(P.join(env.HOME, '.local', 'bin', 'claude'), P);
    if (native) return { ...native, via: 'home-native' };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Codex CLI entry resolution (second runtime agent)
// ---------------------------------------------------------------------------

/**
 * Resolve `<installRoot>/node_modules/@openai/codex` to a real, spawnable entry
 * via package.json `bin` (the npm package ships `bin/codex.js`, which launches
 * the platform native binary; we run it through process.execPath). `.cmd`/`.bat`
 * shims are never returned.
 */
function resolveCodexPackageEntry(installRoot, P, via) {
  const pkgRoot = P.join(installRoot, ...CODEX_PACKAGE_PARTS);
  if (!isDir(pkgRoot)) return null;
  const pkg = readPackageJson(pkgRoot, P);
  const version = pkg && typeof pkg.version === 'string' ? pkg.version : undefined;
  const rel = binTarget(pkg, P, ['codex']);
  if (rel) {
    const target = rel.includes('/') || rel.includes('\\') ? P.join(pkgRoot, ...rel.split(/[\\/]+/)) : P.join(pkgRoot, rel);
    const entry = entryFromFile(target, P);
    if (entry) return { ...entry, ...(version ? { version } : {}), via };
  }
  // Fallback: known npm layout without package.json bin.
  const js = entryFromFile(P.join(pkgRoot, 'bin', 'codex.js'), P);
  if (js) return { ...js, ...(version ? { version } : {}), via };
  return null;
}

/**
 * Resolve a real Codex CLI entry (never `.cmd` / `.bat`).
 *
 * Order (mirrors resolveClaudeEntry):
 *   1. LOOM_CODEX_BIN override (legacy BATON_CODEX_BIN fallback). A `.cmd`/.bat
 *      shim is only a breadcrumb -> resolve the @openai/codex package beside it;
 *      `.js` runs under process.execPath; other existing files are spawned directly.
 *   2. PATH: `codex.exe` (win) / `codex` (posix)
 *   3. PATH dirs that hold `codex.cmd` / `codex`: follow
 *      `node_modules/@openai/codex` package.json bin
 *   4. %APPDATA%\npm (npm global root) and %USERPROFILE%\.local\bin\codex.exe
 *
 * @returns {{command:string, prefixArgs:string[], kind:'native'|'node-bin', sourcePath:string, version?:string, via:string}|null}
 */
export function resolveCodexEntry({ env = process.env, platform = process.platform } = {}) {
  const isWin = platform === 'win32';
  const P = isWin ? path.win32 : path.posix;

  const override =
    typeof env.LOOM_CODEX_BIN === 'string' && env.LOOM_CODEX_BIN.trim() !== ''
      ? env.LOOM_CODEX_BIN
      : env.BATON_CODEX_BIN;
  if (typeof override === 'string' && override.trim() !== '') {
    const raw = override.trim();
    const lower = raw.toLowerCase();
    if (isWin && (lower.endsWith('.cmd') || lower.endsWith('.bat'))) {
      const installRoot = P.dirname(P.resolve(raw));
      return resolveCodexPackageEntry(installRoot, P, 'env-shim-package');
    }
    if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
      const entry = entryFromFile(P.resolve(raw), P);
      return entry ? { ...entry, via: 'env' } : null;
    }
    const entry = entryFromFile(raw, P);
    return entry ? { ...entry, via: 'env' } : null;
  }

  const pathValue = env.PATH ?? env.Path ?? '';
  const dirs = String(pathValue)
    .split(isWin ? ';' : ':')
    .map((d) => d.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);

  if (isWin) {
    for (const dir of dirs) {
      const exe = entryFromFile(P.join(dir, 'codex.exe'), P);
      if (exe) return { ...exe, via: 'path-exe' };
    }
    for (const dir of dirs) {
      if (isFile(P.join(dir, 'codex.cmd')) || isFile(P.join(dir, 'codex'))) {
        const entry = resolveCodexPackageEntry(P.resolve(dir), P, 'path-shim-package');
        if (entry) return entry;
      }
    }
    if (typeof env.APPDATA === 'string' && env.APPDATA !== '') {
      const npmRoot = P.resolve(env.APPDATA, 'npm');
      if (isDir(npmRoot)) {
        const entry = resolveCodexPackageEntry(npmRoot, P, 'appdata-npm-package');
        if (entry) return entry;
      }
    }
    const home = env.USERPROFILE ?? env.HOME ?? '';
    if (home) {
      const native = entryFromFile(P.join(home, '.local', 'bin', 'codex.exe'), P);
      if (native) return { ...native, via: 'home-native' };
      const localPkg = resolveCodexPackageEntry(P.join(home, '.npm-global'), P, 'home-npm-package');
      if (localPkg) return localPkg;
    }
    return null;
  }

  for (const dir of dirs) {
    const bin = entryFromFile(P.join(dir, 'codex'), P);
    if (bin) return { ...bin, via: 'path' };
  }
  if (typeof env.HOME === 'string' && env.HOME !== '') {
    const native = entryFromFile(P.join(env.HOME, '.local', 'bin', 'codex'), P);
    if (native) return { ...native, via: 'home-native' };
  }
  return null;
}

/**
 * Spawn the Codex CLI with a resolved (never `.cmd`) entry and EMPTY stdin:
 * Codex reads the prompt from stdin when the positional prompt is missing (or
 * `-`), so stdin must be `ignore` or the process waits forever.
 *
 * @param {object} options { args: string[], cwd: string, env?: object }
 * @param {object} [deps] test seams: { spawn, entry, onSpawn, platform }
 */
export function spawnCodex(options = {}, deps = {}) {
  const spawnFn = typeof deps.spawn === 'function' ? deps.spawn : spawn;
  const platform = deps.platform ?? process.platform;
  const env = options.env && typeof options.env === 'object' ? { ...process.env, ...options.env } : process.env;
  const entry = deps.entry ?? resolveCodexEntry({ env, platform });
  if (!entry) {
    const err = new Error(
      'codex executable not found on PATH or known install locations (codex.cmd alone is not spawnable; set LOOM_CODEX_BIN to the real codex.exe/codex.js)',
    );
    err.code = 'CODEX_ENTRY_NOT_FOUND';
    throw err;
  }
  const args = [...(entry.prefixArgs ?? []), ...(Array.isArray(options.args) ? options.args.map((a) => String(a)) : [])];
  const spawnOptions = {
    cwd: typeof options.cwd === 'string' && options.cwd !== '' ? options.cwd : undefined,
    env,
    shell: false,
    windowsHide: true,
    detached: platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  };
  const child = spawnFn(entry.command, args, spawnOptions);
  const record = trackProcess(child, {
    parentPid: process.pid,
    command: entry.command,
    args,
    cwd: spawnOptions.cwd,
  });
  if (typeof deps.onSpawn === 'function') {
    deps.onSpawn({ child, pid: child?.pid, entry, args, record });
  }
  return { child, entry, args, spawnOptions };
}

// ---------------------------------------------------------------------------
// Process registry: PID + parent/child relationship + exit proof
// ---------------------------------------------------------------------------

const trackedProcesses = new Map();

function trackProcess(child, info = {}) {
  if (!child || typeof child.pid !== 'number') return null;
  const record = {
    pid: child.pid,
    parentPid: typeof info.parentPid === 'number' ? info.parentPid : process.pid,
    command: typeof info.command === 'string' ? info.command : null,
    args: Array.isArray(info.args) ? [...info.args] : [],
    cwd: typeof info.cwd === 'string' ? info.cwd : null,
    spawnedAt: new Date().toISOString(),
    exitedAt: null,
    exitCode: null,
    signal: null,
  };
  trackedProcesses.set(child.pid, record);
  if (typeof child.once === 'function') {
    try {
      child.once('exit', (code, sig) => {
        record.exitedAt = new Date().toISOString();
        record.exitCode = typeof code === 'number' ? code : null;
        record.signal = typeof sig === 'string' ? sig : null;
      });
    } catch {
      /* mock processes may not support events */
    }
  }
  return record;
}

export function listTrackedProcesses() {
  return [...trackedProcesses.values()].map((r) => ({ ...r, args: [...r.args] }));
}

export function getTrackedProcess(pid) {
  const found = trackedProcesses.get(pid);
  return found ? { ...found, args: [...found.args] } : null;
}

export function clearTrackedProcesses() {
  trackedProcesses.clear();
}

/**
 * SDK `spawnClaudeCodeProcess` hook implementation.
 *
 * @param {object} options SDK SpawnOptions: { command, args, cwd?, env, signal? }
 * @param {object} [deps] test/mocking hooks: { spawn, entry, onSpawn }
 * @returns {import('node:child_process').ChildProcess} SpawnedProcess-compatible child
 */
export function spawnClaude(options = {}, deps = {}) {
  const spawnFn = typeof deps.spawn === 'function' ? deps.spawn : spawn;
  const env = options.env && typeof options.env === 'object' ? options.env : process.env;
  const mergedEnv = { ...process.env, ...env };
  let entry = deps.entry ?? resolveClaudeEntry({ env: mergedEnv, platform: process.platform });

  if (!entry) {
    // Last resort: the SDK may pass a real executable path (never a .cmd shim).
    const cmd = typeof options.command === 'string' ? options.command.trim() : '';
    const lower = cmd.toLowerCase();
    if (cmd && isFile(cmd) && !lower.endsWith('.cmd') && !lower.endsWith('.bat')) {
      const fallback = entryFromFile(cmd, path);
      if (fallback) entry = { ...fallback, via: 'sdk-command' };
    }
  }
  if (!entry) {
    const err = new Error(
      'claude executable not found on PATH or known install locations (claude.cmd alone is not spawnable; set LOOM_CLAUDE_BIN to the real claude.exe/cli.js)',
    );
    err.code = 'CLAUDE_ENTRY_NOT_FOUND';
    throw err;
  }

  const sdkArgs = Array.isArray(options.args) ? options.args.map((a) => String(a)) : [];
  const args = [...entry.prefixArgs, ...sdkArgs];
  const spawnOptions = {
    cwd: typeof options.cwd === 'string' && options.cwd !== '' ? options.cwd : undefined,
    env,
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  };
  const child = spawnFn(entry.command, args, spawnOptions);
  const record = trackProcess(child, {
    parentPid: process.pid,
    command: entry.command,
    args,
    cwd: spawnOptions.cwd,
  });
  if (typeof deps.onSpawn === 'function') {
    deps.onSpawn({ child, pid: child?.pid, entry, args, record });
  }
  return child;
}

/**
 * Kill a process and its whole tree (cancellation).
 * Windows: `taskkill /T /F /PID <pid>`. POSIX: signal the detached process
 * group (`-pid`), falling back to the pid itself.
 *
 * @param {number} pid
 * @param {object} [deps] { platform, spawnSync, kill, forceKillDelayMs }
 * @returns {{ok: boolean, method: string, pid: number, status?: number|null, error?: string}}
 */
export function killProcessTree(pid, deps = {}) {
  const targetPid = Number(pid);
  if (!Number.isInteger(targetPid) || targetPid <= 0) {
    return { ok: false, method: 'none', pid: targetPid, error: 'invalid pid' };
  }
  const platform = deps.platform ?? process.platform;
  const spawnSyncFn = typeof deps.spawnSync === 'function' ? deps.spawnSync : spawnSync;
  const killFn = typeof deps.kill === 'function' ? deps.kill : process.kill;

  if (platform === 'win32') {
    try {
      const res = spawnSyncFn('taskkill', ['/T', '/F', '/PID', String(targetPid)], {
        windowsHide: true,
        stdio: 'ignore',
        timeout: 10_000,
      });
      const status = typeof res?.status === 'number' ? res.status : null;
      const ok = !res?.error && (status === 0 || status === 128);
      return { ok, method: 'taskkill', pid: targetPid, status };
    } catch (err) {
      return { ok: false, method: 'taskkill', pid: targetPid, status: null, error: err?.message ?? String(err) };
    }
  }

  let signaledGroup = false;
  try {
    killFn(-targetPid, 'SIGTERM');
    signaledGroup = true;
  } catch {
    try {
      killFn(targetPid, 'SIGTERM');
    } catch (err) {
      return { ok: false, method: 'process-group', pid: targetPid, error: err?.message ?? String(err) };
    }
  }
  const delay = deps.forceKillDelayMs === undefined ? 1500 : deps.forceKillDelayMs;
  if (delay > 0) {
    const timer = setTimeout(() => {
      try {
        if (signaledGroup) killFn(-targetPid, 'SIGKILL');
        else killFn(targetPid, 'SIGKILL');
      } catch {
        try {
          killFn(targetPid, 'SIGKILL');
        } catch {
          /* already gone */
        }
      }
    }, delay);
    timer.unref?.();
  }
  return { ok: true, method: 'process-group', pid: targetPid };
}

export default {
  resolveClaudeEntry,
  spawnClaude,
  resolveCodexEntry,
  spawnCodex,
  killProcessTree,
  listTrackedProcesses,
  getTrackedProcess,
  clearTrackedProcesses,
};
