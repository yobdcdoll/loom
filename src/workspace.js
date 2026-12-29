/**
 * Workspace fact source (contract v0, point 3).
 *
 * - `initWorkspace` captures the baseline: { dir, baselineHead } plus an
 *   in-memory SHA-256 snapshot of all regular files in the task directory.
 * - `checkWorkspaceGuard` is called by run_command after execution: it checks
 *   that git HEAD did not change (no commit / reset / new repo) and, when the
 *   task directory is a subdirectory of a larger git worktree, that no changed
 *   path lies outside the task directory.
 * - `computeWorkspaceChanges` compares the final snapshot with the baseline and
 *   returns the frozen `workspace.changed` payload:
 *   { files: [{ path, change, sha256Before, sha256After }], patchSha256, headBefore, headAfter }
 *   The patch text is written to <runDir>/workspace.patch and hashed (sha256).
 *
 * Snapshot scope: regular files under the task directory, excluding `.git`,
 * `node_modules`, `__pycache__`, and the local data directory when it lives
 * inside the workspace. Symlinks are not followed or hashed.
 *
 * Known limitation (documented): without OS-level sandboxing we cannot detect
 * writes outside the task directory unless a parent git worktree reports them;
 * command deny-list + HEAD check + file-tool path confinement are the
 * reversible defaults for this spike.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const DEFAULT_EXCLUDE_DIRS = Object.freeze(['.git', 'node_modules', '__pycache__']);

function git(dir, args, { timeoutMs = 10_000 } = {}) {
  const res = spawnSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
  });
  return {
    ok: !res.error && res.status === 0,
    exitCode: typeof res.status === 'number' ? res.status : null,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  };
}

export function gitHead(dir) {
  const res = git(dir, ['rev-parse', 'HEAD']);
  if (!res.ok) return null;
  const head = res.stdout.trim();
  return head === '' ? null : head;
}

function gitTopLevel(dir) {
  const res = git(dir, ['rev-parse', '--show-toplevel']);
  if (!res.ok) return null;
  const top = res.stdout.trim();
  return top === '' ? null : top;
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function sha256Text(text) {
  return sha256Buffer(Buffer.from(text, 'utf8'));
}

function isInsideOrSame(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function hasExcludedSegment(relPath, excludeDirs) {
  return relPath.split('/').some((segment) => excludeDirs.includes(segment));
}

/**
 * Recursively hash regular files under root.
 * @returns {Map<string, string>} relPath (POSIX separators) -> sha256 hex
 */
export function snapshotFiles(root, { excludeDirs = DEFAULT_EXCLUDE_DIRS, excludePaths = [] } = {}) {
  const out = new Map();
  const excluded = excludePaths.map((p) => path.resolve(p));
  const walk = (dirAbs) => {
    const entries = fs.readdirSync(dirAbs, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dirAbs, entry.name);
      if (excluded.some((ex) => isInsideOrSame(ex, full))) continue;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (excludeDirs.includes(entry.name)) continue;
        walk(full);
      } else if (entry.isFile()) {
        let buf;
        try {
          buf = fs.readFileSync(full);
        } catch {
          continue;
        }
        const rel = path.relative(root, full).split(path.sep).join('/');
        out.set(rel, sha256Buffer(buf));
      }
    }
  };
  walk(root);
  return out;
}

/**
 * Capture the workspace baseline for a run.
 */
export function initWorkspace(dir, { dataDir = null, excludeDirs = DEFAULT_EXCLUDE_DIRS } = {}) {
  if (typeof dir !== 'string' || dir === '') {
    throw new TypeError('workspace dir must be a non-empty string');
  }
  const absDir = path.resolve(dir);
  let stat;
  try {
    stat = fs.statSync(absDir);
  } catch {
    throw new Error(`workspace directory does not exist: ${absDir}`);
  }
  if (!stat.isDirectory()) throw new Error(`workspace path is not a directory: ${absDir}`);

  const baselineHead = gitHead(absDir);
  const top = baselineHead ? gitTopLevel(absDir) : null;
  const inside = git(absDir, ['rev-parse', '--is-inside-work-tree']);
  const baselineGitTree = inside.ok && inside.stdout.trim() === 'true';
  const excludePaths = [];
  if (dataDir) {
    const absData = path.resolve(dataDir);
    if (isInsideOrSame(absDir, absData)) excludePaths.push(absData);
  }
  const baselineFiles = snapshotFiles(absDir, { excludeDirs, excludePaths });
  return {
    dir: absDir,
    baselineHead,
    baselineGitTree,
    gitTopLevel: top,
    baselineFiles,
    excludeDirs: [...excludeDirs],
    excludePaths,
  };
}

/**
 * Post-command workspace guard:
 *  - baselineHead non-null -> HEAD must stay identical; null -> no repo may appear.
 *  - if the task dir is inside a larger git worktree, every changed path from
 *    `git status --porcelain` must be inside the task directory.
 */
export function checkWorkspaceGuard(workspace) {
  if (!workspace) return { ok: true, headAfter: null, error: null };

  const headAfter = gitHead(workspace.dir);
  if (workspace.baselineHead !== null) {
    if (headAfter !== workspace.baselineHead) {
      const before = workspace.baselineHead.slice(0, 12);
      const after = headAfter ? headAfter.slice(0, 12) : 'none';
      return {
        ok: false,
        headAfter,
        error: `git HEAD changed during the command (before ${before}, after ${after}); commit/reset/history changes are not allowed`,
      };
    }
  } else {
    const insideNow = git(workspace.dir, ['rev-parse', '--is-inside-work-tree']);
    const insideNowTrue = insideNow.ok && insideNow.stdout.trim() === 'true';
    if (!workspace.baselineGitTree && insideNowTrue) {
      return {
        ok: false,
        headAfter,
        error: 'a git repository appeared during the command; creating a repository is not allowed',
      };
    }
    if (headAfter !== null) {
      return {
        ok: false,
        headAfter,
        error: `a git HEAD appeared during the command (${headAfter.slice(0, 12)}); creating a commit is not allowed`,
      };
    }
  }

  if (workspace.gitTopLevel) {
    let realDir = workspace.dir;
    let realTop = workspace.gitTopLevel;
    try {
      realDir = fs.realpathSync(workspace.dir);
      realTop = fs.realpathSync(workspace.gitTopLevel);
    } catch {
      /* fall back to resolved paths */
    }
    if (path.resolve(realDir).toLowerCase() !== path.resolve(realTop).toLowerCase()) {
      const status = git(realTop, ['status', '--porcelain']);
      if (status.ok) {
        const outside = [];
        for (const line of status.stdout.split(/\r?\n/)) {
          if (!line.trim()) continue;
          let p = line.slice(3).trim();
          if (p.includes(' -> ')) p = p.split(' -> ').pop();
          if (p.startsWith('"') && p.endsWith('"')) {
            try {
              p = JSON.parse(p);
            } catch {
              /* keep raw */
            }
          }
          const abs = path.resolve(realTop, p);
          if (!isInsideOrSame(realDir, abs)) outside.push(p);
        }
        if (outside.length > 0) {
          return {
            ok: false,
            headAfter,
            error: `changes detected outside the task directory: ${outside.join(', ')}`,
          };
        }
      }
    }
  }

  return { ok: true, headAfter, error: null };
}

function newFileDiffBlock(relPath, absPath) {
  let buf;
  try {
    buf = fs.readFileSync(absPath);
  } catch {
    return '';
  }
  const isBinary = buf.subarray(0, Math.min(buf.length, 8192)).includes(0);
  if (isBinary) {
    return `diff --git a/${relPath} b/${relPath}\nnew file mode 100644\nBinary files /dev/null and b/${relPath} differ\n`;
  }
  let text = buf.toString('utf8');
  const endsWithNewline = text.endsWith('\n');
  if (endsWithNewline) text = text.slice(0, -1);
  const lines = text === '' ? [] : text.split('\n');
  const out = [`diff --git a/${relPath} b/${relPath}`, 'new file mode 100644', '--- /dev/null', `+++ b/${relPath}`];
  if (lines.length > 0) {
    out.push(`@@ -0,0 +1,${lines.length} @@`);
    for (const line of lines) out.push(`+${line}`);
    if (!endsWithNewline) out.push('\\ No newline at end of file');
  }
  return `${out.join('\n')}\n`;
}

function buildPatchText(workspace, files) {
  if (workspace.baselineHead !== null) {
    const tracked = git(workspace.dir, ['diff', 'HEAD', '--no-color', '--no-ext-diff']);
    let patch = tracked.ok ? tracked.stdout : '';
    if (patch !== '' && !patch.endsWith('\n')) patch += '\n';

    const ls = git(workspace.dir, ['ls-files', '--others', '--exclude-standard']);
    const untracked = new Set(
      (ls.ok ? ls.stdout : '')
        .split(/\r?\n/)
        .map((s) => s.trim().replace(/\\/g, '/'))
        .filter(Boolean)
        .filter((p) => !hasExcludedSegment(p, workspace.excludeDirs))
        .filter((p) => !workspace.excludePaths.some((ex) => isInsideOrSame(ex, path.resolve(workspace.dir, p)))),
    );
    for (const file of files) {
      if (file.change === 'added' && untracked.has(file.path)) {
        patch += newFileDiffBlock(file.path, path.join(workspace.dir, file.path));
      }
    }
    return patch;
  }

  // Non-git workspace: deterministic hash manifest (not a unified diff).
  const lines = ['# BATON workspace patch manifest (non-git workspace; hash summary only)'];
  for (const file of files) {
    lines.push(`diff --git a/${file.path} b/${file.path}`);
    lines.push(`change: ${file.change}`);
    lines.push(`sha256Before: ${file.sha256Before ?? 'null'}`);
    lines.push(`sha256After: ${file.sha256After ?? 'null'}`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Compute the workspace.changed payload and (optionally) write the patch
 * artifact into the run directory.
 */
export function computeWorkspaceChanges(workspace, { runDir = null } = {}) {
  const finalFiles = snapshotFiles(workspace.dir, {
    excludeDirs: workspace.excludeDirs,
    excludePaths: workspace.excludePaths,
  });
  const paths = [...new Set([...workspace.baselineFiles.keys(), ...finalFiles.keys()])].sort((a, b) =>
    a.localeCompare(b),
  );
  const files = [];
  for (const p of paths) {
    const before = workspace.baselineFiles.get(p) ?? null;
    const after = finalFiles.get(p) ?? null;
    if (before === after) continue;
    let change;
    if (before === null) change = 'added';
    else if (after === null) change = 'deleted';
    else change = 'modified';
    files.push({
      path: p,
      change,
      sha256Before: before,
      sha256After: after,
    });
  }

  const patchText = buildPatchText(workspace, files);
  const patchSha256 = sha256Text(patchText);
  if (runDir) {
    fs.writeFileSync(path.join(runDir, 'workspace.patch'), patchText, 'utf8');
  }
  const headAfter = gitHead(workspace.dir);

  return {
    files,
    patchSha256,
    headBefore: workspace.baselineHead,
    headAfter,
  };
}
