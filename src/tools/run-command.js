/**
 * run_command tool: run a shell command inside the task directory.
 *
 * Tool contract:
 *   execute(args, ctx) -> Promise<ToolResult>
 *     ctx: { dir, signal, timeoutMs, maxOutputBytes?, workspace?, ...opaque toolContext }
 *   ToolResult: { ok, exitCode, stdout, stderr, timedOut, aborted, durationMs,
 *                 truncated: { stdout, stderr }, error?: { message, code? } }
 *
 * Boundary enforcement (A4/A5):
 *   - static pre-check (defense in depth): git write subcommands -> GIT_MUTATION_DETECTED;
 *     `..` path segments / absolute paths / UNC / `~` -> WORKSPACE_ESCAPE (rejected before spawn)
 *   - post-command workspace guard (authoritative audit; ctx.workspace):
 *     git fingerprint (HEAD/refs/reflog/index/...) -> GIT_MUTATION_DETECTED;
 *     parent-tree snapshot diff -> WORKSPACE_ESCAPE.
 *   These two error codes are FATAL in the agent loop: the run ends in
 *   run.failed{code} and can never become succeeded.
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import { checkWorkspaceGuard } from '../workspace.js';

/**
 * Command-level deny policy: no commit / push / merge / tag / history rewrite /
 * branch/remote mutation / staging / fetch / stash. Conservative string scan;
 * the git fingerprint audit is the authoritative second line of defence.
 */
const DENIED_GIT_SUBCOMMANDS = new Set([
  'commit',
  'push',
  'pull',
  'fetch',
  'clone',
  'merge',
  'tag',
  'rebase',
  'cherry-pick',
  'revert',
  'update-ref',
  'gc',
  'prune',
  'am',
  'filter-branch',
  'add',
  'stash',
]);
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env']);

export function checkCommandDenied(command) {
  const text = typeof command === 'string' ? command : '';
  const tokens = text.split(/[\s;|&()<>`]+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i += 1) {
    const base = tokens[i].toLowerCase().replace(/^.*[\\/]/, '').replace(/^['"]|['"]$/g, '');
    if (base !== 'git' && base !== 'git.exe') continue;
    let j = i + 1;
    while (j < tokens.length) {
      const tok = tokens[j];
      if (tok.startsWith('-')) {
        j += GIT_VALUE_OPTIONS.has(tok) ? 2 : 1;
        continue;
      }
      const sub = tok.toLowerCase().replace(/^['"]|['"]$/g, '');
      if (DENIED_GIT_SUBCOMMANDS.has(sub)) {
        return { denied: true, reason: `git ${sub} is not allowed (no commit/push/merge/tag/history rewrite)` };
      }
      const flags = tokens.slice(j + 1).filter((t) => t.startsWith('-'));
      if (sub === 'reset') {
        return { denied: true, reason: 'git reset is not allowed (history/index rewrite)' };
      }
      if (sub === 'clean' && flags.some((f) => /^-[a-z]*f/i.test(f))) {
        return { denied: true, reason: 'git clean -f is not allowed' };
      }
      if (sub === 'checkout' && flags.some((f) => /^-[a-zA-Z]*[bB]/.test(f))) {
        return { denied: true, reason: 'git checkout -b is not allowed' };
      }
      if (sub === 'switch' && flags.some((f) => /^-[a-zA-Z]*[cC]/.test(f))) {
        return { denied: true, reason: 'git switch -c is not allowed' };
      }
      if (sub === 'branch' && flags.some((f) => /^-[a-zA-Z]*[dDmM]/.test(f))) {
        return { denied: true, reason: 'git branch delete/rename is not allowed' };
      }
      if (sub === 'remote') {
        const next = tokens.slice(j + 1).find((t) => !t.startsWith('-'));
        const action = next ? next.toLowerCase().replace(/^['"]|['"]$/g, '') : '';
        if (['add', 'remove', 'rm', 'rename', 'set-url'].includes(action)) {
          return { denied: true, reason: `git remote ${action} is not allowed` };
        }
      }
      break;
    }
  }
  return { denied: false, reason: null };
}

const ABS_DRIVE_RE = /(^|[^A-Za-z0-9_])[A-Za-z]:[\\/]/;
const UNC_RE = /\\\\[^\\\s]/;

/**
 * Static path pre-check (defense in depth; not the sole boundary):
 * rejects `..` path segments, Windows drive/UNC absolute paths, `~` home
 * paths, and POSIX absolute paths. Use paths relative to the task directory.
 */
export function checkCommandPathDenied(command) {
  const text = typeof command === 'string' ? command : '';
  const tokens = text.split(/[\s'"`;|&()<>]+/).filter(Boolean);
  for (const token of tokens) {
    const parts = token.split(/[\\/]+/);
    if (parts.includes('..')) {
      return { denied: true, reason: `path traversal segment ".." is not allowed (${token.slice(0, 80)})` };
    }
  }
  if (ABS_DRIVE_RE.test(text)) {
    return {
      denied: true,
      reason: 'absolute Windows drive paths are not allowed; use paths relative to the task directory',
    };
  }
  if (UNC_RE.test(text)) {
    return { denied: true, reason: 'UNC paths are not allowed; use paths relative to the task directory' };
  }
  for (const token of tokens) {
    if (token === '/dev/null') continue; // benign null device (discard output)
    if (token === '~' || token.startsWith('~/') || token.startsWith('~\\')) {
      return { denied: true, reason: 'home-directory paths (~) are not allowed; use paths relative to the task directory' };
    }
    if (token.startsWith('/')) {
      return {
        denied: true,
        reason: `absolute paths are not allowed (${token.slice(0, 80)}); use paths relative to the task directory`,
      };
    }
  }
  return { denied: false, reason: null };
}

export function describeShell(platform = process.platform) {
  return platform === 'win32'
    ? 'You are on Windows: commands run through cmd.exe. Chain commands with && (do not use ; as a separator, and avoid POSIX "2>&1;"). Common cmd equivalents: type <file> (not cat), dir (not ls), del (not rm). Invoke python/node via PATH (e.g. python -m unittest, node --test).'
    : 'Commands run through the system shell; chain commands with &&.';
}

/** Platform-specific shell note injected into the implementer system prompt. */
export function shellPromptNote(platform = process.platform) {
  return ` Shell: ${describeShell(platform)}`;
}

export function getRunCommandDescription(platform = process.platform) {
  if (platform === 'win32') {
    return 'Run a command in Windows cmd.exe inside the task directory. Returns exit code, stdout and stderr. Commands are limited to the task directory and a timeout. Chain commands with && (not ;). Use type/dir/del instead of POSIX cat/ls/rm.';
  }
  return 'Run a shell command inside the task directory. Returns exit code, stdout and stderr. Commands are limited to the task directory and a timeout.';
}

const CMD_SYNTAX_HINT =
  'Hint: the shell is Windows cmd.exe — chain commands with && (; is not a command separator). Use cmd equivalents (type/dir/del) instead of POSIX cat/ls/rm, and run python/node via PATH.';

const POSIX_COMMAND_RE = /(^|[\s"'])(cat|ls|rm|grep|sed|awk|pwd|touch|cp|mv|chmod|head|tail|wc|which|export)\s/;
const CMD_ERROR_RE =
  /is not recognized as an internal or external command|is not recognized as the name of a cmdlet|unrecognized arguments:|No such file or directory|The term '.*' is not recognized/i;

/**
 * Given a failed run_command invocation, return a cmd.exe hint when the
 * command looks POSIX-style or the output looks like a cmd syntax error.
 * Returns null when no hint applies (or on non-Windows platforms).
 */
export function cmdShellHint(command, result, platform = process.platform) {
  if (platform !== 'win32') return null;
  if (result && result.ok === true) return null;
  const text = typeof command === 'string' ? command : '';
  const output = `${result?.stdout ?? ''}\n${result?.stderr ?? ''}\n${result?.error?.message ?? ''}`;
  const posixish = /;/.test(text) || /\b2>&1\b/.test(text) || POSIX_COMMAND_RE.test(text);
  const looksLikeCmdError = CMD_ERROR_RE.test(output);
  if (!posixish && !looksLikeCmdError) return null;
  return CMD_SYNTAX_HINT;
}

export const RUN_COMMAND_TOOL_SPEC = Object.freeze({
  name: 'run_command',
  description: getRunCommandDescription(process.platform),
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'Shell command to execute.' },
      cwd: {
        type: 'string',
        description: 'Optional working directory relative to the task directory. Must stay inside the task directory.',
      },
    },
    required: ['command'],
  },
});

const DEFAULT_TOOL_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024;
const HARD_KILL_GRACE_MS = 2_000;

function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function failure(message, startedAt, extra = {}) {
  return {
    ok: false,
    exitCode: null,
    stdout: '',
    stderr: '',
    truncated: { stdout: false, stderr: false },
    timedOut: false,
    aborted: false,
    durationMs: Math.max(0, Date.now() - startedAt),
    error: { message },
    ...extra,
  };
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32' && child.pid) {
    try {
      // taskkill /T kills the whole tree (cmd.exe + grandchildren such as node).
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.on('error', () => {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
      });
      return;
    } catch {
      /* fall through to child.kill */
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {
    /* ignore */
  }
}

export function createRunCommandTool() {
  return {
    ...RUN_COMMAND_TOOL_SPEC,
    async execute(rawArgs, ctx = {}) {
      const startedAt = Date.now();
      const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};

      if (typeof ctx.dir !== 'string' || ctx.dir === '') {
        return failure('run_command requires a task directory (ctx.dir)', startedAt);
      }
      const dir = path.resolve(ctx.dir);

      const command = args.command;
      if (typeof command !== 'string' || command.trim() === '') {
        return failure('run_command requires a non-empty string "command"', startedAt);
      }

      const policy = checkCommandDenied(command);
      if (policy.denied) {
        const message = `command rejected by policy: ${policy.reason}`;
        return failure(message, startedAt, { error: { message, code: 'GIT_MUTATION_DETECTED' } });
      }
      const pathPolicy = checkCommandPathDenied(command);
      if (pathPolicy.denied) {
        const message = `command rejected: ${pathPolicy.reason}`;
        return failure(message, startedAt, { error: { message, code: 'WORKSPACE_ESCAPE' } });
      }

      let workdir = dir;
      if (args.cwd !== undefined) {
        if (typeof args.cwd !== 'string' || args.cwd === '') {
          return failure('run_command "cwd" must be a non-empty string', startedAt);
        }
        workdir = path.resolve(dir, args.cwd);
        if (!isInside(dir, workdir)) {
          return failure(`cwd must stay inside the task directory (${dir})`, startedAt);
        }
      }

      if (ctx.signal?.aborted) {
        return failure('aborted before start', startedAt, { aborted: true });
      }

      const timeoutMs =
        typeof ctx.timeoutMs === 'number' && Number.isFinite(ctx.timeoutMs) && ctx.timeoutMs > 0
          ? ctx.timeoutMs
          : DEFAULT_TOOL_TIMEOUT_MS;
      const maxOutputBytes =
        typeof ctx.maxOutputBytes === 'number' && Number.isFinite(ctx.maxOutputBytes) && ctx.maxOutputBytes >= 0
          ? ctx.maxOutputBytes
          : DEFAULT_MAX_OUTPUT_BYTES;

      return new Promise((resolve) => {
        let child;
        try {
          child = spawn(command, {
            cwd: workdir,
            shell: true,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
            env: process.env,
          });
        } catch (err) {
          resolve(failure(err.message, startedAt));
          return;
        }

        let stdout = '';
        let stderr = '';
        let stdoutTruncated = false;
        let stderrTruncated = false;
        let timedOut = false;
        let aborted = false;
        let settled = false;
        let timer = null;
        let hardTimer = null;

        const capture = (chunk, which) => {
          const text = String(chunk);
          const current = which === 'stdout' ? stdout : stderr;
          const used = Buffer.byteLength(current, 'utf8');
          const remainingBytes = maxOutputBytes - used;
          if (remainingBytes <= 0) {
            if (which === 'stdout') stdoutTruncated = true;
            else stderrTruncated = true;
            return;
          }
          const buf = Buffer.from(text, 'utf8');
          if (buf.length <= remainingBytes) {
            if (which === 'stdout') stdout += text;
            else stderr += text;
          } else {
            const piece = buf.subarray(0, remainingBytes).toString('utf8');
            if (which === 'stdout') {
              stdout += piece;
              stdoutTruncated = true;
            } else {
              stderr += piece;
              stderrTruncated = true;
            }
          }
        };

        child.stdout?.on('data', (chunk) => capture(chunk, 'stdout'));
        child.stderr?.on('data', (chunk) => capture(chunk, 'stderr'));

        const finish = (exitCode, error) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          if (hardTimer) clearTimeout(hardTimer);
          ctx.signal?.removeEventListener('abort', onAbort);
          const code = typeof exitCode === 'number' ? exitCode : null;
          const result = {
            ok: code === 0 && !timedOut && !aborted && !error,
            exitCode: code,
            stdout,
            stderr,
            truncated: { stdout: stdoutTruncated, stderr: stderrTruncated },
            timedOut,
            aborted,
            durationMs: Math.max(0, Date.now() - startedAt),
          };
          if (error) result.error = { message: error.message ? String(error.message) : String(error) };
          else if (aborted && !timedOut) result.error = { message: 'command aborted' };
          else if (timedOut) result.error = { message: `command timed out after ${Math.round(timeoutMs)}ms` };

          if (ctx.workspace) {
            try {
              const guard = checkWorkspaceGuard(ctx.workspace);
              if (!guard.ok) {
                result.ok = false;
                result.error = {
                  message: guard.error || 'command rejected by workspace guard',
                  code: guard.code ?? 'WORKSPACE_ESCAPE',
                };
              }
            } catch (err) {
              const message = `workspace guard failed: ${err?.message ?? String(err)}`;
              result.ok = false;
              result.error = { message, code: 'WORKSPACE_ESCAPE' };
            }
          }

          // Windows cmd.exe syntax hint for the model (POSIX `;` / cmd errors).
          const hint = cmdShellHint(command, result, process.platform);
          if (hint) {
            result.hint = hint;
            if (result.error) result.error.message = `${result.error.message} ${hint}`;
          }

          resolve(result);
        };

        const terminate = () => {
          killTree(child);
          if (!hardTimer) {
            hardTimer = setTimeout(() => {
              try {
                child.stdout?.destroy();
                child.stderr?.destroy();
                child.kill();
              } catch {
                /* ignore */
              }
              finish(null, new Error('process did not exit after kill'));
            }, HARD_KILL_GRACE_MS);
            hardTimer.unref?.();
          }
        };

        const onAbort = () => {
          if (settled) return;
          aborted = true;
          terminate();
        };
        if (ctx.signal) {
          if (ctx.signal.aborted) {
            onAbort();
          } else {
            ctx.signal.addEventListener('abort', onAbort, { once: true });
          }
        }

        timer = setTimeout(() => {
          if (settled) return;
          timedOut = true;
          terminate();
        }, Math.min(timeoutMs, 2_147_483_647));
        timer.unref?.();

        child.on('error', (err) => finish(null, err));
        child.on('close', (code) => finish(code, null));
      });
    },
  };
}
