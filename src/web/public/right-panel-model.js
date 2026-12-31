/**
 * Pure state/helpers for the right tool panel (issue #8 slice 4). Imported by
 * the browser UI (app.js) and by node:test. No DOM, no network.
 */

import {
  normalizeRelativePath,
  isMarkdownPath,
  isImageOrBinaryPath,
  markdownForPreview,
  stripFrontmatter,
  fileBaseName,
  resolveRelativeHref,
  fileExtension,
} from './path-utils.js';

export const PANEL_MIN_WIDTH = 360;
export const PANEL_MAX_WIDTH = 480;
export const PANEL_DEFAULT_WIDTH = 400;
export const PANEL_BREAKPOINT = 960; // below 960px (<= 959px) the panel is an overlay drawer
export const PANEL_STORAGE_KEY = 'loom.rightPanel.sessions';
export const PANEL_MAX_TABS = 12;
export const MAX_PREVIEW_LINES = 5000;
export const TAB_KINDS = Object.freeze(['files', 'diff', 'preview', 'transcript']);
export const TAB_LABELS = Object.freeze({
  files: 'Files',
  diff: 'Diff',
  preview: 'Preview',
  transcript: 'Transcript',
});

export const PREVIEW_COPY = Object.freeze({
  binary: 'Binary/image preview is not available in this version.',
  tooLarge: 'This file is too large to preview (max 1 MB).',
  notFound: 'This file isn’t available. It may have been moved or deleted.',
  outside: 'This path points outside the project directory.',
  ignored: 'This file is ignored by .gitignore. Turn on "Show ignored (.gitignore)" in Files to preview it.',
  invalidPath: 'This path is not valid.',
  empty: 'Select a file in Files to preview it.',
  noChanges: 'No changes yet in this session.',
  manifestNote:
    'This directory is not a git repository: there is no unified diff; the file list and hashes are shown below.',
  transcriptNote:
    'Recorded session events only. This is not the model’s full context: system prompt, injected skills/MCP and compaction summaries are not exposed by the agent.',
});

/** Allowed statuses of a cached Preview file view (`rp.fileViews`). */
export const FILE_VIEW_STATUSES = Object.freeze(['loading', 'ready', 'placeholder', 'error']);

/**
 * Decide whether the Preview loader may issue a `/file` request.
 * Every settled status (ready, placeholder, error) is cached and never
 * auto-refetched (F4-01); an in-flight `loading` entry is never duplicated;
 * only an explicit Reload/Retry (`force: true`) may fetch again for a settled
 * entry.
 */
export function shouldFetchFileView(existing, { force = false } = {}) {
  if (!existing || typeof existing !== 'object') return true;
  if (!FILE_VIEW_STATUSES.includes(existing.status)) return true;
  if (existing.status === 'loading') return false; // in-flight guard
  return Boolean(force);
}

export function clampPanelWidth(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return PANEL_DEFAULT_WIDTH;
  return Math.min(PANEL_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, Math.round(n)));
}

/**
 * Inline width actually applied: the remembered preference clamped to
 * 360–480 and capped to the space left after reserving the center minimum.
 */
export function effectiveInlineWidth(preferredWidth, maxInlineWidth) {
  const preferred = clampPanelWidth(preferredWidth);
  const cap = clampPanelWidth(maxInlineWidth);
  return clampPanelWidth(Math.min(preferred, cap));
}

export function defaultTabs() {
  return TAB_KINDS.map((kind) => ({ id: kind, kind }));
}

export function defaultPanelState() {
  return {
    v: 1,
    open: false,
    width: PANEL_DEFAULT_WIDTH,
    tabs: defaultTabs(),
    activeId: 'files',
    selectedFile: null,
    mdSource: false,
    wrapLines: false,
    filesFilter: '',
    showIgnored: false,
    diffScope: { scope: 'session', runId: null },
  };
}

/** Validate persisted/partial panel state; unknown values fall back to defaults. */
export function normalizePanelState(raw) {
  const base = defaultPanelState();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const out = { ...base };
  out.open = raw.open === true;
  out.width = clampPanelWidth(raw.width);
  if (Array.isArray(raw.tabs)) {
    const seen = new Set();
    const tabs = [];
    for (const item of raw.tabs) {
      const kind = typeof item === 'string' ? item : item && typeof item.kind === 'string' ? item.kind : null;
      if (!kind || !TAB_KINDS.includes(kind) || seen.has(kind)) continue;
      seen.add(kind);
      tabs.push({ id: kind, kind });
      if (tabs.length >= PANEL_MAX_TABS) break;
    }
    out.tabs = tabs;
  }
  out.activeId = out.tabs.some((t) => t.id === raw.activeId) ? raw.activeId : out.tabs.length ? out.tabs[0].id : null;
  const fileCheck = raw.selectedFile === null || raw.selectedFile === undefined ? null : normalizeRelativePath(raw.selectedFile);
  out.selectedFile = fileCheck && fileCheck.ok ? fileCheck.path : null;
  out.mdSource = raw.mdSource === true;
  out.wrapLines = raw.wrapLines === true;
  out.filesFilter = typeof raw.filesFilter === 'string' ? raw.filesFilter.slice(0, 200) : '';
  out.showIgnored = raw.showIgnored === true;
  const scope = raw.diffScope && typeof raw.diffScope === 'object' ? raw.diffScope : null;
  if (scope && scope.scope === 'turn' && typeof scope.runId === 'string' && /^[A-Za-z0-9_-]+$/.test(scope.runId)) {
    out.diffScope = { scope: 'turn', runId: scope.runId };
  } else {
    out.diffScope = { scope: 'session', runId: null };
  }
  return out;
}

export function readPanelStore(storage) {
  try {
    const raw = storage && typeof storage.getItem === 'function' ? storage.getItem(PANEL_STORAGE_KEY) : null;
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function loadPanelState(storage, sessionId) {
  if (typeof sessionId !== 'string' || sessionId === '') return defaultPanelState();
  const store = readPanelStore(storage);
  return normalizePanelState(store[sessionId]);
}

export function savePanelState(storage, sessionId, state) {
  if (!storage || typeof sessionId !== 'string' || sessionId === '') return false;
  try {
    const store = readPanelStore(storage);
    store[sessionId] = normalizePanelState(state);
    const keys = Object.keys(store);
    // Keep the store bounded (the last 100 sessions are plenty for local UI memory).
    if (keys.length > 100) {
      for (const key of keys.slice(0, keys.length - 100)) delete store[key];
    }
    storage.setItem(PANEL_STORAGE_KEY, JSON.stringify(store));
    return true;
  } catch {
    return false;
  }
}

export function ensureTab(state, kind) {
  if (!TAB_KINDS.includes(kind)) return null;
  const existing = state.tabs.find((t) => t.kind === kind);
  if (existing) return existing.id;
  if (state.tabs.length >= PANEL_MAX_TABS) return null;
  state.tabs.push({ id: kind, kind });
  return kind;
}

export function activateTab(state, tabId) {
  if (state.tabs.some((t) => t.id === tabId)) state.activeId = tabId;
  return state.activeId;
}

export function closeTab(state, tabId) {
  const idx = state.tabs.findIndex((t) => t.id === tabId);
  if (idx === -1) return state.activeId;
  state.tabs.splice(idx, 1);
  if (state.activeId === tabId) {
    state.activeId = state.tabs.length ? state.tabs[Math.min(idx, state.tabs.length - 1)].id : null;
  }
  return state.activeId;
}

export function missingTabKinds(state) {
  return TAB_KINDS.filter((kind) => !state.tabs.some((t) => t.kind === kind));
}

/** Select a file for the Preview tab (adds + activates the Preview tab). */
export function selectPreviewFile(state, path) {
  const check = normalizeRelativePath(path);
  if (!check.ok) return null;
  state.selectedFile = check.path;
  state.mdSource = false;
  ensureTab(state, 'preview');
  state.activeId = 'preview';
  return check.path;
}

export function modeForViewport(viewportWidth) {
  const w = Number(viewportWidth);
  return Number.isFinite(w) && w < PANEL_BREAKPOINT ? 'drawer' : 'inline';
}

export function previewKindForPath(path) {
  if (isMarkdownPath(path)) return 'markdown';
  if (isImageOrBinaryPath(path)) return 'image';
  return 'text';
}

export function diffStatusLabel(change) {
  if (change === 'added') return 'Added';
  if (change === 'deleted') return 'Deleted';
  if (change === 'renamed') return 'Renamed';
  return 'Modified';
}

export function diffStatusTone(change) {
  if (change === 'added') return 'added';
  if (change === 'deleted') return 'deleted';
  if (change === 'renamed') return 'modified';
  return 'modified';
}

/** Flatten parsed hunks into display rows (hunk headers + add/del/context lines). */
export function buildDiffRows(hunks) {
  const rows = [];
  for (const hunk of Array.isArray(hunks) ? hunks : []) {
    if (!hunk || typeof hunk !== 'object') continue;
    if (typeof hunk.header === 'string') rows.push({ kind: 'hunk', text: hunk.header, className: 'dl hunk' });
    for (const line of Array.isArray(hunk.lines) ? hunk.lines : []) {
      if (!line || typeof line !== 'object') continue;
      const type = line.type === 'add' ? 'add' : line.type === 'del' ? 'del' : 'ctx';
      const oldNo = Number.isInteger(line.oldNo) ? line.oldNo : null;
      const newNo = Number.isInteger(line.newNo) ? line.newNo : null;
      rows.push({
        kind: type,
        oldNo: type === 'add' ? null : oldNo,
        newNo: type === 'del' ? null : newNo,
        num: type === 'del' ? oldNo : newNo ?? oldNo,
        sign: type === 'add' ? '+' : type === 'del' ? '−' : ' ',
        text: typeof line.text === 'string' ? line.text : '',
        className: type === 'add' ? 'dl add' : type === 'del' ? 'dl del' : 'dl ctx',
      });
    }
  }
  return rows;
}

/** Split content into display lines with a render cap (long files stay scrollable). */
export function buildLineRows(content, maxLines = MAX_PREVIEW_LINES) {
  const text = typeof content === 'string' ? content : '';
  if (text === '') return { lines: [], total: 0, omitted: 0 };
  const all = text.split('\n');
  if (all.length > 1 && all[all.length - 1] === '') all.pop();
  const total = all.length;
  const cap = Number.isFinite(maxLines) && maxLines > 0 ? Math.floor(maxLines) : MAX_PREVIEW_LINES;
  const lines = all.slice(0, cap);
  return { lines, total, omitted: Math.max(0, total - lines.length) };
}

export {
  normalizeRelativePath,
  isMarkdownPath,
  isImageOrBinaryPath,
  markdownForPreview,
  stripFrontmatter,
  fileBaseName,
  resolveRelativeHref,
  fileExtension,
};
