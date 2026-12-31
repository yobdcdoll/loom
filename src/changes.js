/**
 * Read-only diff / change aggregation for the right tool panel (issue #8
 * slice 4). Sources are the archived per-run artifacts only:
 *
 *   <dataDir>/runs/<runId>/workspace.patch   (unified diff or non-git hash manifest)
 *   workspace.changed / filesChanged from the run's recorded events (replay)
 *
 * The parser never reads project files and never calls git. Paths inside a
 * patch are treated as data for display only.
 *
 * Supported patch shapes:
 *   - git unified diff (`diff --git a/x b/x`, `new/deleted file mode`,
 *     `rename from/to`, binary markers, hunks with context/add/del lines)
 *   - plain unified diff sections (`--- a/x` / `+++ b/x` with hunks)
 *   - non-git manifest (`# LOOM workspace patch manifest ...` with
 *     `diff --git`, `change:`, `sha256Before:`, `sha256After:`)
 *   - manifest-only fallback from `filesChanged` when no patch file exists
 */

import fs from 'node:fs';
import path from 'node:path';

export const MAX_PATCH_BYTES = 4 * 1024 * 1024;

export class ChangesError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.name = 'ChangesError';
    this.status = status;
    this.code = code;
    this.extra = extra;
    Object.assign(this, extra);
  }
}

export function normalizePatchPath(raw) {
  let p = String(raw ?? '').trim();
  if (p.startsWith('"') && p.endsWith('"')) p = p.slice(1, -1);
  p = p.replace(/\\/g, '/');
  if (p.startsWith('a/') || p.startsWith('b/')) p = p.slice(2);
  return p;
}

export function parseDiffGitPath(line) {
  const rest = line.slice('diff --git '.length).trim();
  if (rest.startsWith('"')) {
    const quoted = /^"a\/(.*?)" "?b\/(.*?)"?$/.exec(rest);
    if (quoted) return normalizePatchPath(quoted[2] || quoted[1]);
  }
  const idx = rest.lastIndexOf(' b/');
  if (idx !== -1) {
    const b = rest.slice(idx + 3);
    if (b) return normalizePatchPath(b);
  }
  return normalizePatchPath(rest);
}

function emptyTotals(files = []) {
  let additions = 0;
  let deletions = 0;
  for (const f of files) {
    additions += f.additions ?? 0;
    deletions += f.deletions ?? 0;
  }
  return { files: files.length, additions, deletions };
}

function parseManifestSections(text) {
  const files = [];
  const sections = text.split(/^(?=diff --git )/m).filter((s) => s.startsWith('diff --git '));
  for (const section of sections) {
    const lines = section.split(/\r?\n/);
    const header = lines[0];
    let change = 'modified';
    let sha256Before = null;
    let sha256After = null;
    for (const line of lines.slice(1)) {
      const changeMatch = /^change:\s*(added|modified|deleted|renamed)\s*$/.exec(line);
      if (changeMatch) change = changeMatch[1];
      const beforeMatch = /^sha256Before:\s*(.+)$/.exec(line);
      if (beforeMatch) sha256Before = beforeMatch[1].trim() === 'null' ? null : beforeMatch[1].trim();
      const afterMatch = /^sha256After:\s*(.+)$/.exec(line);
      if (afterMatch) sha256After = afterMatch[1].trim() === 'null' ? null : afterMatch[1].trim();
    }
    files.push({
      path: parseDiffGitPath(header),
      change,
      status: change,
      additions: 0,
      deletions: 0,
      binary: false,
      hunks: [],
      manifest: true,
      raw: section.replace(/\s+$/, ''),
      sha256Before,
      sha256After,
    });
  }
  return { manifestOnly: true, files, totals: emptyTotals(files) };
}

function splitUnifiedSections(text) {
  const byGit = text.split(/^(?=diff --git )/m).filter((s) => s.trim() !== '');
  if (byGit.some((s) => s.startsWith('diff --git '))) return byGit;
  // Plain unified diff without `diff --git` headers: split before `--- ` lines
  // that are immediately followed by `+++ `.
  const lines = text.split(/\r?\n/);
  const sections = [];
  let buf = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (
      line.startsWith('--- ') &&
      i + 1 < lines.length &&
      lines[i + 1].startsWith('+++ ') &&
      buf.some((l) => l.startsWith('@@ '))
    ) {
      sections.push(buf.join('\n'));
      buf = [];
    }
    buf.push(line);
  }
  if (buf.length) sections.push(buf.join('\n'));
  return sections.filter((s) => s.trim() !== '');
}

function parseUnifiedSection(section) {
  const lines = section.split(/\r?\n/);
  let gitPath = null;
  let oldPath = null;
  let newPath = null;
  let renamedTo = null;
  let status = 'modified';
  let binary = false;
  const hunks = [];
  let hunk = null;
  let oldNo = 0;
  let newNo = 0;

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      gitPath = parseDiffGitPath(line);
      continue;
    }
    if (line.startsWith('new file mode')) {
      status = 'added';
      continue;
    }
    if (line.startsWith('deleted file mode')) {
      status = 'deleted';
      continue;
    }
    if (line.startsWith('rename from ') || line.startsWith('copy from ')) continue;
    if (line.startsWith('rename to ') || line.startsWith('copy to ')) {
      renamedTo = normalizePatchPath(line.slice(line.indexOf(' to ') + 4));
      status = 'renamed';
      continue;
    }
    if (line === 'GIT binary patch' || /^Binary files .* differ$/.test(line)) {
      binary = true;
      hunk = null;
      continue;
    }
    if (line.startsWith('--- ')) {
      const raw = line.slice(4).split('\t')[0].trim();
      if (raw === '/dev/null') {
        oldPath = null;
        status = 'added';
      } else oldPath = normalizePatchPath(raw);
      continue;
    }
    if (line.startsWith('+++ ')) {
      const raw = line.slice(4).split('\t')[0].trim();
      if (raw === '/dev/null') {
        newPath = null;
        status = 'deleted';
      } else newPath = normalizePatchPath(raw);
      continue;
    }
    const hm = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line);
    if (hm) {
      oldNo = Number(hm[1]);
      newNo = Number(hm[3]);
      hunk = {
        header: line,
        oldStart: Number(hm[1]),
        oldLines: hm[2] === undefined ? 1 : Number(hm[2]),
        newStart: Number(hm[3]),
        newLines: hm[4] === undefined ? 1 : Number(hm[4]),
        section: (hm[5] ?? '').trim() || null,
        lines: [],
      };
      hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;
    if (line.startsWith('\\')) continue; // "\ No newline at end of file"
    if (line.startsWith('+')) {
      hunk.lines.push({ type: 'add', oldNo: null, newNo: newNo, text: line.slice(1) });
      newNo += 1;
    } else if (line.startsWith('-')) {
      hunk.lines.push({ type: 'del', oldNo: oldNo, newNo: null, text: line.slice(1) });
      oldNo += 1;
    } else if (line.startsWith(' ')) {
      hunk.lines.push({ type: 'context', oldNo: oldNo, newNo: newNo, text: line.slice(1) });
      oldNo += 1;
      newNo += 1;
    }
    // Anything else (empty trailing lines, stray metadata) is ignored.
  }

  const derivedPath = renamedTo || newPath || oldPath || gitPath;
  if (!derivedPath) return null;
  if (renamedTo) status = 'renamed';
  let additions = 0;
  let deletions = 0;
  for (const h of hunks) {
    for (const l of h.lines) {
      if (l.type === 'add') additions += 1;
      else if (l.type === 'del') deletions += 1;
    }
  }
  return {
    path: derivedPath,
    change: status,
    status,
    additions,
    deletions,
    binary,
    hunks,
    manifest: false,
    raw: section.replace(/\s+$/, ''),
    sha256Before: null,
    sha256After: null,
  };
}

/**
 * Parse patch text into a normalized file list.
 *
 * @param {string|null|undefined} patchText
 * @returns {{ manifestOnly: boolean, files: object[], totals: {files:number, additions:number, deletions:number} }}
 */
export function parseUnifiedPatch(patchText) {
  const text = typeof patchText === 'string' ? patchText : '';
  if (text.trim() === '') return { manifestOnly: false, files: [], totals: emptyTotals([]) };
  if (/^# (?:LOOM|BATON) workspace patch manifest/m.test(text)) return parseManifestSections(text);
  const sections = splitUnifiedSections(text);
  const files = [];
  for (const section of sections) {
    const entry = parseUnifiedSection(section);
    if (entry) files.push(entry);
  }
  return { manifestOnly: false, files, totals: emptyTotals(files) };
}

function manifestEntryFromFile(file) {
  const change = typeof file?.change === 'string' ? file.change : 'modified';
  return {
    path: normalizePatchPath(file?.path ?? ''),
    change,
    status: change,
    additions: 0,
    deletions: 0,
    binary: false,
    hunks: [],
    manifest: true,
    raw: null,
    sha256Before: file?.sha256Before ?? null,
    sha256After: file?.sha256After ?? null,
  };
}

/**
 * Parse patch text and fill in files reported by workspace.changed that the
 * patch did not cover (e.g. binary files or a missing patch file).
 */
export function parsePatchFiles(patchText, { filesChanged = [] } = {}) {
  const hasText = typeof patchText === 'string' && patchText.trim() !== '';
  const parsed = hasText
    ? parseUnifiedPatch(patchText)
    : { manifestOnly: false, files: [], totals: emptyTotals([]) };
  const files = parsed.files.map((f) => ({ ...f }));
  const seen = new Set(files.map((f) => f.path));
  for (const item of Array.isArray(filesChanged) ? filesChanged : []) {
    if (!item || typeof item.path !== 'string' || item.path === '') continue;
    const p = normalizePatchPath(item.path);
    if (seen.has(p)) {
      const existing = files.find((f) => f.path === p);
      if (existing) {
        if (existing.sha256Before === null && item.sha256Before) existing.sha256Before = item.sha256Before;
        if (existing.sha256After === null && item.sha256After) existing.sha256After = item.sha256After;
        if (!existing.manifest) {
          existing.sha256Before = item.sha256Before ?? null;
          existing.sha256After = item.sha256After ?? null;
        }
      }
      continue;
    }
    const entry = manifestEntryFromFile(item);
    seen.add(p);
    files.push(entry);
  }
  const manifestOnly =
    files.length > 0 && (parsed.manifestOnly || files.every((f) => f.manifest === true));
  return { manifestOnly, files, totals: emptyTotals(files) };
}

function readPatchFile(dataDir, runId, maxPatchBytes) {
  const file = path.join(path.resolve(dataDir), 'runs', runId, 'workspace.patch');
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return { text: null, bytes: 0, truncated: false };
  }
  if (!stat.isFile()) return { text: null, bytes: 0, truncated: false };
  try {
    if (stat.size > maxPatchBytes) {
      const fd = fs.openSync(file, 'r');
      try {
        const buf = Buffer.alloc(maxPatchBytes);
        const n = fs.readSync(fd, buf, 0, maxPatchBytes, 0);
        return { text: buf.subarray(0, n).toString('utf8'), bytes: stat.size, truncated: true };
      } finally {
        fs.closeSync(fd);
      }
    }
    return { text: fs.readFileSync(file, 'utf8'), bytes: stat.size, truncated: false };
  } catch {
    return { text: null, bytes: 0, truncated: false };
  }
}

/**
 * Build the session changes model from a session record and its archived runs.
 *
 * @param {object} options
 * @param {string} options.dataDir
 * @param {object} options.session session record (sessions.json shape)
 * @param {(runId: string) => object|null} [options.runSummaryFor]
 * @param {'session'|'turn'} [options.scope]
 * @param {string|null} [options.runId]
 * @param {number} [options.maxPatchBytes]
 */
export function buildSessionChanges({
  dataDir,
  session,
  runSummaryFor = () => null,
  scope = 'session',
  runId = null,
  maxPatchBytes = MAX_PATCH_BYTES,
} = {}) {
  if (scope !== 'session' && scope !== 'turn') {
    throw new ChangesError(400, 'INVALID_SCOPE', `invalid scope "${String(scope)}" (allowed: session, turn)`);
  }
  const runs = Array.isArray(session?.runs) ? session.runs : [];
  let selected = runs.map((rid, i) => ({ runId: rid, turnIndex: i + 1 }));
  if (scope === 'turn') {
    if (typeof runId !== 'string' || runId === '') {
      throw new ChangesError(400, 'INVALID_RUN_ID', 'runId is required when scope=turn');
    }
    const idx = runs.indexOf(runId);
    if (idx === -1) {
      throw new ChangesError(404, 'RUN_NOT_FOUND', `run ${runId} is not part of this session`, { runId });
    }
    selected = [{ runId, turnIndex: idx + 1 }];
  }

  const turnsOut = [];
  const patchParts = [];
  const outsideChanges = [];
  let patchTruncated = false;
  const aggregated = new Map();

  for (const sel of selected) {
    const summary = typeof runSummaryFor === 'function' ? runSummaryFor(sel.runId) : null;
    const filesChanged = Array.isArray(summary?.filesChanged)
      ? summary.filesChanged
      : Array.isArray(summary?.workspaceChanged?.files)
        ? summary.workspaceChanged.files
        : [];
    const patchInfo = readPatchFile(dataDir, sel.runId, maxPatchBytes);
    if (patchInfo.truncated) patchTruncated = true;
    if (typeof patchInfo.text === 'string' && patchInfo.text !== '') patchParts.push(patchInfo.text);
    const parsed = parsePatchFiles(patchInfo.text, { filesChanged });
    const turnOutside = Array.isArray(summary?.outsideChanges)
      ? summary.outsideChanges.map((o) => ({ turnIndex: sel.turnIndex, ...o }))
      : [];
    outsideChanges.push(...turnOutside);
    turnsOut.push({
      turnIndex: sel.turnIndex,
      runId: sel.runId,
      status: summary?.status ?? null,
      filesChanged: filesChanged.map((f) => ({
        path: normalizePatchPath(f.path),
        change: f.change ?? null,
        sha256Before: f.sha256Before ?? null,
        sha256After: f.sha256After ?? null,
      })),
      hasPatch: typeof patchInfo.text === 'string',
      patchBytes: patchInfo.bytes,
      patchTruncated: patchInfo.truncated,
      additions: parsed.totals.additions,
      deletions: parsed.totals.deletions,
      files: parsed.files.map((f) => f.path),
    });

    for (const file of parsed.files) {
      let agg = aggregated.get(file.path);
      if (!agg) {
        agg = {
          path: file.path,
          change: file.change,
          status: file.change,
          additions: 0,
          deletions: 0,
          binary: false,
          hunks: [],
          manifest: true,
          raw: null,
          sha256Before: null,
          sha256After: null,
          turns: [],
        };
        aggregated.set(file.path, agg);
      }
      agg.additions += file.additions;
      agg.deletions += file.deletions;
      agg.change = file.change;
      agg.status = file.change;
      agg.binary = file.binary;
      if (file.sha256Before !== null && file.sha256Before !== undefined && agg.sha256Before === null) {
        agg.sha256Before = file.sha256Before;
      }
      if (file.sha256After !== null && file.sha256After !== undefined) agg.sha256After = file.sha256After;
      if (file.raw !== null && file.raw !== undefined) {
        agg.raw = file.raw;
        agg.manifest = file.manifest;
        agg.hunks = file.hunks;
      } else if (file.hunks.length > 0) {
        agg.manifest = false;
        agg.hunks = file.hunks;
      }
      agg.turns.push({
        turnIndex: sel.turnIndex,
        runId: sel.runId,
        change: file.change,
        additions: file.additions,
        deletions: file.deletions,
        binary: file.binary,
        manifest: file.manifest,
        sha256Before: file.sha256Before ?? null,
        sha256After: file.sha256After ?? null,
      });
    }
  }

  const files = [...aggregated.values()].sort((a, b) => a.path.localeCompare(b.path));
  const manifestOnly = files.length > 0 && files.every((f) => f.manifest === true);
  const patch = patchParts.join('');
  return {
    sessionId: session?.id ?? null,
    scope,
    runId: scope === 'turn' ? runId : null,
    base: 'session-start',
    manifestOnly,
    patch,
    patchTruncated,
    files,
    totals: emptyTotals(files),
    turns: turnsOut,
    outsideChanges,
  };
}
