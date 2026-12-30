/**
 * Workspace fact source + boundary guards (contract v0 + A4/A5 hardening).
 *
 * - `initWorkspace` captures the baseline:
 *     · task-dir file hashes (Map path -> sha256, excludes .git/node_modules/__pycache__/dataDir)
 *     · git fingerprint (HEAD, refs/**, packed-refs, logs/**, index, config, presence)
 *     · parent-directory tree snapshot (bounded depth/entries/file-size; excludes the
 *       task dir itself, the local data dir, `.git`/`node_modules`/`__pycache__` dirs,
 *       and symlinks)
 * - `checkWorkspaceGuard` (after each run_command and before the terminal event):
 *     1. git fingerprint must be unchanged -> violation code GIT_MUTATION_DETECTED
 *        (catches commit+soft-reset reflog residue, tags, branches, index staging,
 *        repo creation/removal, not just HEAD)
 *     2. if the task dir is inside a larger git worktree, `git status` paths must stay
 *        inside the task dir -> WORKSPACE_ESCAPE
 *     3. parent-tree snapshot diff must be empty -> WORKSPACE_ESCAPE
 * - `computeWorkspaceChanges` compares the final task-dir snapshot with the baseline and
 *   returns `workspace.changed`; patch text is saved to <runDir>/workspace.patch.
 *
 * Residual limitation (documented): writes outside the parent tree (e.g. system paths
 * such as /tmp when the task's parent is elsewhere) and transient writes created and
 * removed inside one command are not detectable without OS-level sandboxing; symlinks
 * are not followed; changes in a shared parent directory by other processes are
 * conservatively reported as escapes.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const DEFAULT_EXCLUDE_DIRS = Object.freeze(['.git', 'node_modules', '__pycache__']);

export const PARENT_SNAPSHOT_LIMITS = Object.freeze({
  maxDepth: 3,
  maxEntries: 2000,
  maxFileBytes: 1024 * 1024,
});

function git(dir, args, { timeoutMs = 10_000 } = {}) {
  const res = spawnSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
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

/**
 * Locate the git directory for `dir` (including a parent worktree). Returns null
 * when `dir` is not inside any git worktree. Pure filesystem walk when possible.
 */
export function gitDirOf(dir) {
  let cur = path.resolve(dir);
  for (;;) {
    const dotgit = path.join(cur, '.git');
    let stat = null;
    try {
      stat = fs.lstatSync(dotgit);
    } catch {
      stat = null;
    }
    if (stat) {
      if (stat.isDirectory()) return dotgit;
      if (stat.isFile()) {
        try {
          const text = fs.readFileSync(dotgit, 'utf8');
          const m = /^gitdir:\s*(.+)$/m.exec(text);
          if (m) return path.resolve(cur, m[1].trim());
        } catch {
          /* fall through */
        }
        return dotgit;
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function sha256Text(text) {
  return sha256Buffer(Buffer.from(text, 'utf8'));
}

function hashFileOrNull(file) {
  try {
    return sha256Buffer(fs.readFileSync(file));
  } catch {
    return null;
  }
}

/** Deterministic hash of a directory tree (files only, sorted): null if missing. */
function hashTreeOrNull(dir) {
  try {
    if (!fs.statSync(dir).isDirectory()) return null;
  } catch {
    return null;
  }
  const lines = [];
  const walk = (abs, rel) => {
    let items;
    try {
      items = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    items.sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      const full = path.join(abs, item.name);
      const r = rel ? `${rel}/${item.name}` : item.name;
      if (item.isDirectory()) walk(full, r);
      else if (item.isFile()) {
        let h = 'unreadable';
        try {
          h = sha256Buffer(fs.readFileSync(full));
        } catch {
          /* keep marker */
        }
        lines.push(`${r}:${h}`);
      }
    }
  };
  walk(dir, '');
  return sha256Text(lines.join('\n'));
}

/**
 * Git integrity fingerprint: presence + HEAD content + refs/** + packed-refs +
 * logs/** (reflog) + index + config. Any change is a git mutation (commit,
 * commit+soft-reset leaving reflog entries, tag/branch, staging, repo init...).
 */
export function computeGitFingerprint(dir) {
  const gitDir = gitDirOf(dir);
  if (!gitDir) return { present: false, gitDir: null, digest: null, parts: null };
  const parts = {
    head: hashFileOrNull(path.join(gitDir, 'HEAD')),
    refs: hashTreeOrNull(path.join(gitDir, 'refs')),
    packedRefs: hashFileOrNull(path.join(gitDir, 'packed-refs')),
    logs: hashTreeOrNull(path.join(gitDir, 'logs')),
    index: hashFileOrNull(path.join(gitDir, 'index')),
    config: hashFileOrNull(path.join(gitDir, 'config')),
  };
  return { present: true, gitDir, digest: sha256Text(JSON.stringify(parts)), parts };
}

function isInsideOrSame(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function hasExcludedSegment(relPath, excludeDirs) {
  return relPath.split('/').some((segment) => excludeDirs.includes(segment));
}

/**
 * Recursively hash regular files under root (task directory snapshot).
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
 * Bounded snapshot of the parent directory tree (excludes the task dir, data dir,
 * excluded dir names, and symlinks). Files larger than maxFileBytes are hashed by
 * size + first maxFileBytes bytes.
 * @returns {{ files: Map<string, string>, truncated: boolean }}
 */
export function snapshotParentTree(
  parentRoot,
  { excludePaths = [], excludeDirs = DEFAULT_EXCLUDE_DIRS, limits = PARENT_SNAPSHOT_LIMITS } = {},
) {
  const root = path.resolve(parentRoot);
  const excluded = excludePaths.map((p) => path.resolve(p));
  const cfg = { ...PARENT_SNAPSHOT_LIMITS, ...limits };
  const files = new Map();
  let entries = 0;
  let truncated = false;

  const hashFile = (full) => {
    let stat;
    try {
      stat = fs.statSync(full);
    } catch {
      return null;
    }
    try {
      if (stat.size > cfg.maxFileBytes) {
        const fd = fs.openSync(full, 'r');
        try {
          const buf = Buffer.alloc(cfg.maxFileBytes);
          const n = fs.readSync(fd, buf, 0, cfg.maxFileBytes, 0);
          return `big:${stat.size}:${sha256Buffer(buf.subarray(0, n))}`;
        } finally {
          fs.closeSync(fd);
        }
      }
      return sha256Buffer(fs.readFileSync(full));
    } catch {
      return null;
    }
  };

  const walk = (dirAbs, relDir, depth) => {
    if (truncated) return;
    let items;
    try {
      items = fs.readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    items.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of items) {
      if (truncated) return;
      const full = path.join(dirAbs, entry.name);
      if (excluded.some((ex) => isInsideOrSame(ex, full))) continue;
      if (entry.isSymbolicLink()) continue;
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (excludeDirs.includes(entry.name)) continue;
        if (depth < cfg.maxDepth) walk(full, rel, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      if (entries >= cfg.maxEntries) {
        truncated = true;
        return;
      }
      const h = hashFile(full);
      if (h === null) continue;
      files.set(rel, h);
      entries += 1;
    }
  };
  walk(root, '', 0);
  return { files, truncated };
}

/**
 * Capture the workspace baseline for a run.
 */
export function initWorkspace(dir, { dataDir = null, excludeDirs = DEFAULT_EXCLUDE_DIRS, parentLimits } = {}) {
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

  const gitDir = gitDirOf(absDir);
  const baselineGitTree = Boolean(gitDir);
  const baselineHead = baselineGitTree ? gitHead(absDir) : null;
  const top = baselineGitTree ? gitTopLevel(absDir) : null;
  const gitFingerprint = computeGitFingerprint(absDir);

  let absData = null;
  const excludePaths = [];
  if (dataDir) {
    absData = path.resolve(dataDir);
    if (isInsideOrSame(absDir, absData)) excludePaths.push(absData);
  }
  const baselineFiles = snapshotFiles(absDir, { excludeDirs, excludePaths });

  // Parent-directory tree baseline (bounded).
  const parentRoot = path.dirname(absDir);
  const parentExcludePaths = [absDir];
  if (absData && absData !== parentRoot && isInsideOrSame(parentRoot, absData)) {
    parentExcludePaths.push(absData);
  }
  const parentLimitsResolved = { ...PARENT_SNAPSHOT_LIMITS, ...(parentLimits ?? {}) };
  const parentSnapshot = snapshotParentTree(parentRoot, {
    excludePaths: parentExcludePaths,
    excludeDirs,
    limits: parentLimitsResolved,
  });

  return {
    dir: absDir,
    baselineHead,
    baselineGitTree,
    gitTopLevel: top,
    gitFingerprint,
    baselineFiles,
    excludeDirs: [...excludeDirs],
    excludePaths,
    parentRoot,
    parentExcludePaths,
    parentLimits: parentLimitsResolved,
    parentBaseline: parentSnapshot.files,
    parentBaselineTruncated: parentSnapshot.truncated,
  };
}

function diffParentTree(workspace, { current = null } = {}) {
  const snap =
    current ??
    snapshotParentTree(workspace.parentRoot, {
      excludePaths: workspace.parentExcludePaths,
      excludeDirs: workspace.excludeDirs,
      limits: workspace.parentLimits,
    });
  const baseline = workspace.parentBaseline;
  const volatile = workspace.parentVolatile instanceof Set ? workspace.parentVolatile : new Set();
  const added = [];
  const modified = [];
  const deleted = [];
  for (const [p, h] of snap.files) {
    if (volatile.has(p)) continue;
    if (!baseline.has(p)) added.push(p);
    else if (baseline.get(p) !== h) modified.push(p);
  }
  for (const p of baseline.keys()) {
    if (volatile.has(p)) continue;
    if (!snap.files.has(p)) deleted.push(p);
  }
  added.sort();
  modified.sort();
  deleted.sort();
  return { added, modified, deleted, truncated: snap.truncated, files: snap.files };
}

/**
 * Two-sample volatile detection on the parent tree (before the run is queued):
 * files that change between sample 1 (the baseline) and sample 2 (~sampleMs
 * later) are marked volatile and excluded from escape judgement for this run
 * (e.g. an external logger writing in the parent directory). Recorded in
 * run.queued.workspaceVolatile + summary.volatilePaths (not silent).
 * Skipped (0ms) when the parent tree has no files at all.
 */
export async function detectVolatileParentFiles(workspace, { sampleMs = 300 } = {}) {
  const baseline = workspace.parentBaseline;
  if (!baseline || baseline.size === 0 || sampleMs <= 0) {
    workspace.parentVolatile = new Set();
    return { sampleMs: 0, paths: [], skipped: true };
  }
  await new Promise((resolve) => setTimeout(resolve, sampleMs));
  const second = snapshotParentTree(workspace.parentRoot, {
    excludePaths: workspace.parentExcludePaths,
    excludeDirs: workspace.excludeDirs,
    limits: workspace.parentLimits,
  });
  const paths = new Set();
  for (const [p, h] of second.files) {
    if (!baseline.has(p) || baseline.get(p) !== h) paths.add(p);
  }
  for (const p of baseline.keys()) {
    if (!second.files.has(p)) paths.add(p);
  }
  workspace.parentVolatile = paths;
  // Rebase to sample 2 so the observed transition itself is not reported later;
  // volatile paths stay excluded from escape judgement.
  workspace.parentBaseline = second.files;
  workspace.parentBaselineTruncated = second.truncated;
  return { sampleMs, paths: [...paths].sort(), skipped: false };
}

/** Re-snapshot the parent tree after acknowledging outside-window changes. */
function rebaselineParentTree(workspace, currentFiles) {
  if (currentFiles) {
    workspace.parentBaseline = currentFiles;
    return;
  }
  const snap = snapshotParentTree(workspace.parentRoot, {
    excludePaths: workspace.parentExcludePaths,
    excludeDirs: workspace.excludeDirs,
    limits: workspace.parentLimits,
  });
  workspace.parentBaseline = snap.files;
  workspace.parentBaselineTruncated = snap.truncated;
}

function summarizePaths(label, list, max = 5) {
  if (list.length === 0) return null;
  const shown = list.slice(0, max).join(', ');
  return `${label}: ${shown}${list.length > max ? ` (+${list.length - max} more)` : ''}`;
}

function describeOutsideChange(violations) {
  const parts = [
    summarizePaths('modified', violations.modified),
    summarizePaths('added', violations.added),
    summarizePaths('deleted', violations.deleted),
  ].filter(Boolean);
  return (
    `Files outside the task directory were modified (${parts.join('; ') || 'unknown paths'}). ` +
    'Only files inside the task directory may be changed. ' +
    'If another program (logger/editor) wrote these files, move the task directory to an isolated location and retry; ' +
    'otherwise check whether a command wrote outside the task directory.'
  );
}

/**
 * Post-command / pre-terminal workspace guard.
 *
 * options.mode:
 *   - 'command' (default): inside a run_command / verify execution window —
 *     any non-volatile parent-tree change is a fatal WORKSPACE_ESCAPE.
 *   - 'outside': between steps / pre-terminal audit — non-volatile parent-tree
 *     changes are returned as warnings (WORKSPACE_OUTSIDE_CHANGED) and the
 *     parent baseline is refreshed (rebaselined) so an external process writing
 *     between steps is not blamed on the next command. Git mutations remain
 *     fatal in both modes.
 *
 * Returns { ok, code: 'GIT_MUTATION_DETECTED'|'WORKSPACE_ESCAPE'|null, error,
 *           headAfter, violations?, warnings? }.
 */
export function checkWorkspaceGuard(workspace, { mode = 'command' } = {}) {
  if (!workspace) return { ok: true, headAfter: null, error: null, code: null, warnings: [] };
  const outsideMode = mode === 'outside';
  const warnings = [];

  // 1. Git integrity fingerprint (audit, not just HEAD).
  const fp = computeGitFingerprint(workspace.dir);
  const baseFp = workspace.gitFingerprint ?? null;
  if (baseFp) {
    const headAfterNow = () => (fp.present ? gitHead(workspace.dir) : null);
    if (!baseFp.present && fp.present) {
      return {
        ok: false,
        code: 'GIT_MUTATION_DETECTED',
        headAfter: headAfterNow(),
        error: 'a git repository appeared during the command; creating a repository is not allowed',
      };
    }
    if (baseFp.present && !fp.present) {
      return {
        ok: false,
        code: 'GIT_MUTATION_DETECTED',
        headAfter: null,
        error: 'the git repository disappeared during the command; removing .git is not allowed',
      };
    }
    if (baseFp.present && fp.present && baseFp.digest !== fp.digest) {
      const labels = {
        head: 'HEAD',
        refs: 'refs',
        packedRefs: 'packed-refs',
        logs: 'logs (reflog)',
        index: 'index',
        config: 'config',
      };
      const changed = Object.keys(labels)
        .filter((k) => (baseFp.parts?.[k] ?? null) !== (fp.parts?.[k] ?? null))
        .map((k) => labels[k]);
      return {
        ok: false,
        code: 'GIT_MUTATION_DETECTED',
        headAfter: headAfterNow(),
        error: `git state changed during the command (changed: ${changed.join(', ') || 'fingerprint'}); commit/push/reset/tag/branch/reflog/index changes are not allowed`,
      };
    }
  } else if (workspace.baselineHead !== null || workspace.baselineGitTree) {
    // Defensive fallback for hand-built workspace objects without a fingerprint.
    const headAfterNow = gitHead(workspace.dir);
    if (workspace.baselineHead !== null && headAfterNow !== workspace.baselineHead) {
      return {
        ok: false,
        code: 'GIT_MUTATION_DETECTED',
        headAfter: headAfterNow,
        error: `git HEAD changed during the command (before ${workspace.baselineHead.slice(0, 12)}, after ${headAfterNow ? headAfterNow.slice(0, 12) : 'none'})`,
      };
    }
  }

  // 2. Nested git worktree: changed paths reported by git status must stay inside the task dir.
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
          const message = `changes detected outside the task directory: ${outside.join(', ')}`;
          if (outsideMode) {
            warnings.push({
              type: 'WORKSPACE_OUTSIDE_CHANGED',
              message: `${message}. Files outside the task directory changed between steps (outside any command window); recorded as a warning, not a failure.`,
              violations: { added: [], modified: [], deleted: [], outside },
            });
          } else {
            return {
              ok: false,
              code: 'WORKSPACE_ESCAPE',
              headAfter: workspace.baselineHead ? gitHead(workspace.dir) : null,
              error: message,
              violations: { outside },
            };
          }
        }
      }
    }
  }

  // 3. Parent-directory tree snapshot diff (A4 audit).
  if (workspace.parentBaseline) {
    const current = snapshotParentTree(workspace.parentRoot, {
      excludePaths: workspace.parentExcludePaths,
      excludeDirs: workspace.excludeDirs,
      limits: workspace.parentLimits,
    });
    const diff = diffParentTree(workspace, { current });
    if (outsideMode) {
      // Acknowledge/absorb external changes between steps so a later command is
      // not blamed for them.
      rebaselineParentTree(workspace, current.files);
    }
    if (diff.added.length > 0 || diff.modified.length > 0 || diff.deleted.length > 0) {
      const violations = { added: diff.added, modified: diff.modified, deleted: diff.deleted };
      const message = describeOutsideChange(violations);
      if (outsideMode) {
        warnings.push({
          type: 'WORKSPACE_OUTSIDE_CHANGED',
          message: `${message} (detected between steps / outside a command execution window; recorded as a warning, not a failure)`,
          violations,
        });
      } else {
        return {
          ok: false,
          code: 'WORKSPACE_ESCAPE',
          headAfter: fp.present ? gitHead(workspace.dir) : null,
          error: message,
          violations,
        };
      }
    }
  }

  return {
    ok: true,
    code: null,
    headAfter: fp.present ? gitHead(workspace.dir) : null,
    error: null,
    warnings,
  };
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
  const headAfter = workspace.baselineGitTree ? gitHead(workspace.dir) : null;

  return {
    files,
    patchSha256,
    headBefore: workspace.baselineHead,
    headAfter,
  };
}
