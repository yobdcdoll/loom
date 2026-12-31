/**
 * Pure helpers for the session board UI (issue #8 slice 3). Imported by the
 * browser UI (app.js) and by node:test. No DOM, no network, no timers.
 *
 * The server computes `state` / `statusBadge` (src/board.js); this module only
 * formats, filters, sorts and groups cards for rendering.
 */

export const BOARD_COLUMNS = Object.freeze(['active', 'idle', 'done', 'closed']);
export const COLUMN_LABELS = Object.freeze({
  active: 'Active',
  idle: 'Idle',
  done: 'Done',
  closed: 'Closed',
});
export const COLUMN_EMPTY = Object.freeze({
  active: 'Nothing running.',
  idle: 'No sessions waiting.',
  done: 'No finished sessions yet.',
  closed: 'No closed sessions.',
});
export const COLUMN_EMPTY_FILTERED = 'No matching sessions.';

export const BADGE_LABELS = Object.freeze({
  running: 'Running',
  succeeded: 'Completed',
  failed: 'Failed',
  cancelled: 'Stopped',
  incomplete: 'Incomplete',
  never_run: 'Not started',
  closed: 'Closed',
});
export const BADGE_TONES = Object.freeze({
  running: 'accent',
  succeeded: 'success',
  failed: 'danger',
  cancelled: 'neutral',
  incomplete: 'danger-outline',
  never_run: 'neutral',
  closed: 'neutral',
});

export const BOARD_COPY = Object.freeze({
  empty: 'No sessions yet. Start one from a project.',
  emptyFiltered: 'No sessions match.',
  columnEmptyFiltered: COLUMN_EMPTY_FILTERED,
  allProjects: 'All projects',
  searchPlaceholder: 'Search sessions',
  searchLabel: 'Search sessions',
  projectFilterLabel: 'Project filter',
  sortLabel: 'Sort sessions',
  sortActivity: 'Last activity',
  sortTitle: 'Title (A–Z)',
  open: 'Open',
  viewDiff: 'View diff',
  stop: 'Stop',
  close: 'Close',
  stopAndClose: 'Stop and close',
  reopen: 'Reopen',
  actions: 'Session actions',
  closeConfirmTitle: 'Close session?',
  closeConfirm: 'Close this session? It moves to Closed and leaves the sidebar; you can reopen it anytime.',
  stopAndCloseConfirmTitle: 'Stop and close?',
  stopAndCloseConfirm: 'Stop the running turn and close this session? Partial output and changes are kept.',
  stopConfirmTitle: 'Stop the running turn?',
  stopConfirm: 'Stop the running turn? Partial output and changes are kept; the session stays in Done.',
  cancel: 'Cancel',
  closedStatus: 'Session closed.',
  stoppedAndClosedStatus: 'Stopped the running turn and closed the session.',
  reopenedStatus: 'Session reopened.',
  stoppedStatus: 'Stopped the running turn.',
  stillRunning: 'This session is still running. Choose Stop and close to stop it and close it.',
  notFound: 'Session not found. It may have been deleted.',
  failed: 'Could not save the change. Make sure the local service is still running and try again.',
  unreachable: 'Could not reach the local service. Make sure LOOM is still running and try again.',
  contextEstimateNote:
    'Estimate from the last reported request input tokens. The agent decides what actually fits in its window; no exact percentage is available.',
  cumulativeTokensNote:
    'Cumulative tokens reported by the agent across finished turns (input + output + cache, as reported). Informational only — not a bill.',
  cumulativeEmptyNote: 'The agent did not report token usage.',
  activeNow: 'Active now',
});

export const BOARD_PREFS_KEY = 'loom.ui.board';

/** Format a token count: <1,000 exact; 1,000–999,999 as x.xk; >=1,000,000 as x.xxM. */
export function formatTokenCount(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return '0';
  const whole = Math.round(n);
  if (whole < 1000) return String(whole);
  if (whole < 1_000_000) {
    const k = whole / 1000;
    const text = k >= 100 ? k.toFixed(1) : k.toFixed(1);
    return `${text.replace(/\.0$/, '')}k`;
  }
  const m = whole / 1_000_000;
  return `${m.toFixed(2).replace(/\.?0+$/, '')}M`;
}

/** Cumulative tokens label: `128.4k tokens` or `—` when unreported (never `0`). */
export function formatCumulativeTokens(cumulative) {
  if (!cumulative || typeof cumulative !== 'object') return '—';
  const total = Number(cumulative.total);
  if (!Number.isFinite(total)) return '—';
  return `${formatTokenCount(total)} tokens`;
}

/** Context estimate label: always `≈` + `~ est.`; text only, never a percentage/bar. */
export function formatContextEstimate(tokens) {
  if (tokens === null || tokens === undefined || tokens === '') return null;
  const n = Number(tokens);
  if (!Number.isFinite(n) || n < 0) return null;
  return `≈ ${formatTokenCount(n)} (~ est.)`;
}

/** Cumulative elapsed (sum of finished turn durations): `1m 12s`. */
export function formatElapsed(ms) {
  if (ms === null || ms === undefined || ms === '') return '—';
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return '—';
  const s = Math.floor(n / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

/** Live running clock `0:42` / `1:02:03`. */
export function formatLiveElapsedMs(ms) {
  const n = Number(ms);
  const s = Number.isFinite(n) && n > 0 ? Math.floor(n / 1000) : 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  return `${m}:${String(sec).padStart(2, '0')}`;
}

export function formatLiveElapsed(startedAt, nowMs = Date.now()) {
  const t = Date.parse(startedAt || '');
  if (!Number.isFinite(t)) return '0:00';
  return formatLiveElapsedMs(Math.max(0, nowMs - t));
}

/** Relative last-activity time: `just now`, `2m ago`, `3h ago`, `4d ago`. */
export function formatRelativeTime(ts, nowMs = Date.now()) {
  const t = Date.parse(ts || '');
  if (!Number.isFinite(t)) return '';
  const diff = Math.max(0, nowMs - t);
  if (diff < 45_000) return 'just now';
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(diff / 3_600_000);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(diff / 86_400_000);
  return `${days}d ago`;
}

export function lastActivityTs(card) {
  if (!card || typeof card !== 'object') return '';
  const candidates = [
    card.lastActivity && card.lastActivity.ts,
    card.updatedAt,
    card.closedAt,
    card.active && card.active.startedAt,
    card.createdAt,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate && Number.isFinite(Date.parse(candidate))) return candidate;
  }
  return '';
}

/** Case-insensitive substring over session title, project name and agent name. */
export function matchesQuery(item, query) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return true;
  if (!item || typeof item !== 'object') return false;
  const fields = [item.title, item.projectName, item.agentDisplayName, item.agentId];
  return fields.some((value) => typeof value === 'string' && value.toLowerCase().includes(q));
}

export function filterCards(cards, { query = '', projectFilter = 'all' } = {}) {
  const list = Array.isArray(cards) ? cards : [];
  const filter =
    typeof projectFilter === 'string' && projectFilter && projectFilter !== 'all' ? projectFilter : null;
  return list.filter((card) => {
    if (!card || typeof card !== 'object') return false;
    if (filter && card.projectId !== filter) return false;
    return matchesQuery(card, query);
  });
}

export function sortCards(cards, sort = 'activity') {
  const list = Array.isArray(cards) ? [...cards] : [];
  if (sort === 'title') {
    return list.sort((a, b) => {
      const t = String(a?.title ?? '').localeCompare(String(b?.title ?? ''), undefined, { sensitivity: 'base' });
      if (t !== 0) return t;
      return String(a?.sessionId ?? '').localeCompare(String(b?.sessionId ?? ''));
    });
  }
  return list.sort((a, b) => {
    const ta = Date.parse(lastActivityTs(a) || '') || 0;
    const tb = Date.parse(lastActivityTs(b) || '') || 0;
    if (ta !== tb) return tb - ta;
    return String(a?.sessionId ?? '').localeCompare(String(b?.sessionId ?? ''));
  });
}

/**
 * Filter + sort + group cards into the fixed four columns
 * Active → Idle → Done → Closed. Column counts reflect the filtered cards.
 */
export function buildBoardColumns(cards, { query = '', projectFilter = 'all', sort = 'activity' } = {}) {
  const total = Array.isArray(cards) ? cards.length : 0;
  const filtering = Boolean(String(query ?? '').trim()) || Boolean(projectFilter && projectFilter !== 'all');
  const visible = sortCards(filterCards(cards, { query, projectFilter }), sort);
  const columns = BOARD_COLUMNS.map((key) => {
    const columnCards = visible.filter((card) => card.state === key);
    return {
      key,
      label: COLUMN_LABELS[key],
      count: columnCards.length,
      cards: columnCards,
      emptyText: filtering ? COLUMN_EMPTY_FILTERED : COLUMN_EMPTY[key],
    };
  });
  return {
    total,
    visibleCount: visible.length,
    filtering,
    columns,
    emptyBoardText: filtering ? BOARD_COPY.emptyFiltered : BOARD_COPY.empty,
  };
}

/** Visible badge for a card: closed cards show `Closed`; others their outcome badge. */
export function badgeForCard(card) {
  if (card && card.state === 'closed') {
    return { key: 'closed', label: BADGE_LABELS.closed, tone: BADGE_TONES.closed };
  }
  const key =
    card && typeof card.statusBadge === 'string' && Object.prototype.hasOwnProperty.call(BADGE_LABELS, card.statusBadge)
      ? card.statusBadge
      : 'never_run';
  return { key, label: BADGE_LABELS[key], tone: BADGE_TONES[key] };
}

/** Normalize persisted board UI prefs (`loom.ui.board`). */
export function normalizeBoardPrefs(raw) {
  const out = { projectFilter: 'all', sort: 'activity' };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  if (typeof raw.projectFilter === 'string' && raw.projectFilter.trim() !== '') out.projectFilter = raw.projectFilter;
  if (raw.sort === 'title') out.sort = 'title';
  return out;
}

export function loadBoardPrefs(storage) {
  try {
    const raw = storage && typeof storage.getItem === 'function' ? storage.getItem(BOARD_PREFS_KEY) : null;
    if (!raw) return normalizeBoardPrefs(null);
    return normalizeBoardPrefs(JSON.parse(raw));
  } catch {
    return normalizeBoardPrefs(null);
  }
}

export function saveBoardPrefs(storage, prefs) {
  try {
    if (!storage || typeof storage.setItem !== 'function') return false;
    storage.setItem(BOARD_PREFS_KEY, JSON.stringify(normalizeBoardPrefs(prefs)));
    return true;
  } catch {
    return false;
  }
}

/** Normalize persisted sidebar collapsed state (`loom.ui.sidebarCollapsed`). */
export function loadSidebarCollapsed(storage) {
  try {
    const raw = storage && typeof storage.getItem === 'function' ? storage.getItem('loom.ui.sidebarCollapsed') : null;
    return raw === '1' || raw === 'true';
  } catch {
    return false;
  }
}

export function saveSidebarCollapsed(storage, collapsed) {
  try {
    if (!storage || typeof storage.setItem !== 'function') return false;
    storage.setItem('loom.ui.sidebarCollapsed', collapsed ? '1' : '0');
    return true;
  } catch {
    return false;
  }
}

/** Normalize persisted main view (`loom.ui.view`): sessions | board. */
export function loadUiView(storage) {
  try {
    const raw = storage && typeof storage.getItem === 'function' ? storage.getItem('loom.ui.view') : null;
    return raw === 'board' ? 'board' : 'sessions';
  } catch {
    return 'sessions';
  }
}

export function saveUiView(storage, view) {
  try {
    if (!storage || typeof storage.setItem !== 'function') return false;
    storage.setItem('loom.ui.view', view === 'board' ? 'board' : 'sessions');
    return true;
  } catch {
    return false;
  }
}

/** Card subtitle line: project · agent · model. */
export function cardAgentModel(card, modelLabel = null) {
  const agent = card && typeof card.agentDisplayName === 'string' && card.agentDisplayName ? card.agentDisplayName : (card && card.agentId) || 'Agent';
  const model = modelLabel || (card && typeof card.model === 'string' && card.model ? card.model : 'Default');
  return `${agent} · ${model}`;
}

export function cardProjectName(card) {
  return card && typeof card.projectName === 'string' && card.projectName ? card.projectName : 'Unassigned';
}

export function cardTitle(card) {
  return card && typeof card.title === 'string' && card.title.trim() ? card.title : 'Untitled session';
}
