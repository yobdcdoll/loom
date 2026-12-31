import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BOARD_COLUMNS,
  BOARD_COPY,
  COLUMN_LABELS,
  COLUMN_EMPTY,
  BADGE_LABELS,
  BADGE_TONES,
  BOARD_PREFS_KEY,
  formatTokenCount,
  formatCumulativeTokens,
  formatContextEstimate,
  formatElapsed,
  formatLiveElapsedMs,
  formatLiveElapsed,
  formatRelativeTime,
  lastActivityTs,
  matchesQuery,
  filterCards,
  sortCards,
  buildBoardColumns,
  badgeForCard,
  normalizeBoardPrefs,
  loadBoardPrefs,
  saveBoardPrefs,
  loadSidebarCollapsed,
  saveSidebarCollapsed,
  loadUiView,
  saveUiView,
  cardAgentModel,
  cardProjectName,
  cardTitle,
} from '../src/web/public/board-model.js';

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    dump: () => Object.fromEntries(map),
  };
}

function baseCard(overrides = {}) {
  return {
    sessionId: 'ses_b',
    projectId: 'prj_a',
    projectName: 'Loom Demo',
    title: 'Fix slugify edge cases',
    agentId: 'claude-code',
    agentDisplayName: 'Claude Code',
    model: 'claude-opus-5-5',
    state: 'done',
    statusBadge: 'succeeded',
    lastActivity: { ts: '2026-12-31T12:00:00.000Z' },
    updatedAt: '2026-12-31T12:00:00.000Z',
    createdAt: '2026-12-31T11:00:00.000Z',
    closedAt: null,
    cumulativeTokens: { input: 1, output: 2, total: 3 },
    elapsedMs: 1000,
    turnCount: 1,
    ...overrides,
  };
}

test('board model: token, context-estimate, elapsed and relative-time formatting', () => {
  assert.equal(formatTokenCount(0), '0');
  assert.equal(formatTokenCount(999), '999');
  assert.equal(formatTokenCount(1000), '1k');
  assert.equal(formatTokenCount(42000), '42k');
  assert.equal(formatTokenCount(128400), '128.4k');
  assert.equal(formatTokenCount(1_000_000), '1M');
  assert.equal(formatTokenCount(1_234_567), '1.23M');

  assert.equal(formatCumulativeTokens(null), '—');
  assert.equal(formatCumulativeTokens(undefined), '—');
  assert.equal(formatCumulativeTokens({ input: 1, output: 2, total: 128400 }), '128.4k tokens');

  assert.equal(formatContextEstimate(null), null);
  assert.equal(formatContextEstimate(42000), '≈ 42k (~ est.)');
  assert.ok(formatContextEstimate(42000).includes('≈'));
  assert.ok(formatContextEstimate(42000).includes('~ est.'));
  for (const value of [42000, 128400, 999]) {
    const text = formatContextEstimate(value);
    assert.equal(text.includes('%'), false, 'estimate never renders a percentage');
    assert.equal(/\d\s*\/\s*\d/.test(text), false, 'estimate never renders a denominator');
  }

  assert.equal(formatElapsed(0), '0s');
  assert.equal(formatElapsed(900), '0s');
  assert.equal(formatElapsed(72000), '1m 12s');
  assert.equal(formatElapsed(3_720_000), '1h 2m');
  assert.equal(formatElapsed(-1), '—');
  assert.equal(formatElapsed(null), '—');

  assert.equal(formatLiveElapsedMs(0), '0:00');
  assert.equal(formatLiveElapsedMs(42_000), '0:42');
  assert.equal(formatLiveElapsedMs(62000), '1:02');
  assert.equal(formatLiveElapsedMs(3_723_000), '1:02:03');
  const now = Date.parse('2026-12-31T12:10:00.000Z');
  assert.equal(formatLiveElapsed('2026-12-31T12:09:18.000Z', now), '0:42');
  assert.equal(formatLiveElapsed('not-a-date', now), '0:00');

  assert.equal(formatRelativeTime('2026-12-31T12:09:40.000Z', now), 'just now');
  assert.equal(formatRelativeTime('2026-12-31T12:08:00.000Z', now), '2m ago');
  assert.equal(formatRelativeTime('2026-12-31T10:10:00.000Z', now), '2h ago');
  assert.equal(formatRelativeTime('2026-12-29T12:10:00.000Z', now), '2d ago');
  assert.equal(formatRelativeTime('nope', now), '');
});

test('board model: search, filter, sort and fixed four-column grouping', () => {
  const cards = [
    baseCard({ sessionId: 'ses_1', title: 'Fix slugify edge cases', projectId: 'prj_a', projectName: 'Loom Demo', agentId: 'claude-code', agentDisplayName: 'Claude Code', state: 'done', statusBadge: 'succeeded', lastActivity: { ts: '2026-12-31T12:00:00.000Z' } }),
    baseCard({ sessionId: 'ses_2', title: 'Codex: tighten CLI flags', projectId: 'prj_b', projectName: 'Garden App', agentId: 'codex', agentDisplayName: 'Codex', state: 'done', statusBadge: 'failed', lastActivity: { ts: '2026-12-31T12:05:00.000Z' } }),
    baseCard({ sessionId: 'ses_3', title: 'Add nightly pruning job', projectId: 'prj_b', projectName: 'Garden App', agentId: 'codex', agentDisplayName: 'Codex', state: 'idle', statusBadge: 'never_run', lastActivity: { ts: '2026-12-31T11:00:00.000Z' } }),
    baseCard({ sessionId: 'ses_4', title: 'Run tests', projectId: 'prj_a', projectName: 'Loom Demo', agentId: 'claude-code', agentDisplayName: 'Claude Code', state: 'active', statusBadge: 'running', lastActivity: { ts: '2026-12-31T12:09:00.000Z' }, active: { runId: 'run_4', startedAt: '2026-12-31T12:09:00.000Z', currentActivity: null } }),
    baseCard({ sessionId: 'ses_5', title: 'Archive old notes', projectId: 'prj_a', projectName: 'Loom Demo', agentId: 'claude-code', agentDisplayName: 'Claude Code', state: 'closed', statusBadge: 'succeeded', closedAt: '2026-12-31T12:02:00.000Z', lastActivity: { ts: '2026-12-31T12:02:00.000Z' } }),
  ];

  // Case-insensitive substring over title, project and agent.
  assert.equal(matchesQuery(cards[1], 'CODEX'), true);
  assert.equal(matchesQuery(cards[1], 'garden'), true);
  assert.equal(matchesQuery(cards[1], 'flags'), true);
  assert.equal(matchesQuery(cards[1], 'slugify'), false);
  assert.equal(matchesQuery(cards[1], '   '), true);

  assert.deepEqual(filterCards(cards, { query: 'codex' }).map((c) => c.sessionId), ['ses_2', 'ses_3']);
  assert.deepEqual(filterCards(cards, { projectFilter: 'prj_b' }).map((c) => c.sessionId), ['ses_2', 'ses_3']);
  assert.deepEqual(filterCards(cards, { projectFilter: 'prj_b', query: 'pruning' }).map((c) => c.sessionId), ['ses_3']);

  // Sort within column: last activity newest first (default) or title A-Z.
  const byActivity = sortCards(cards, 'activity').map((c) => c.sessionId);
  assert.deepEqual(byActivity, ['ses_4', 'ses_2', 'ses_5', 'ses_1', 'ses_3']);
  const byTitle = sortCards(cards, 'title').map((c) => c.title);
  assert.deepEqual(byTitle, [...byTitle].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })));

  // Fixed column order Active -> Idle -> Done -> Closed with counts.
  const built = buildBoardColumns(cards, { sort: 'activity' });
  assert.deepEqual([...BOARD_COLUMNS], ['active', 'idle', 'done', 'closed']);
  assert.deepEqual(built.columns.map((c) => c.key), ['active', 'idle', 'done', 'closed']);
  assert.deepEqual(built.columns.map((c) => c.label), ['Active', 'Idle', 'Done', 'Closed']);
  assert.deepEqual(built.columns.map((c) => c.count), [1, 1, 2, 1]);
  assert.equal(built.total, 5);
  assert.equal(built.visibleCount, 5);
  assert.equal(built.filtering, false);
  assert.equal(built.columns[0].cards[0].sessionId, 'ses_4');
  assert.deepEqual(built.columns[2].cards.map((c) => c.sessionId), ['ses_2', 'ses_1'], 'Done sorted by last activity desc');
  assert.equal(built.columns[0].emptyText, COLUMN_EMPTY.active);
  assert.equal(built.columns[1].emptyText, COLUMN_EMPTY.idle);
  assert.equal(built.columns[2].emptyText, COLUMN_EMPTY.done);
  assert.equal(built.columns[3].emptyText, COLUMN_EMPTY.closed);
  assert.equal(built.emptyBoardText, BOARD_COPY.empty);

  // Filtered grouping: counts are filtered counts; empty columns say so.
  const filtered = buildBoardColumns(cards, { query: 'codex' });
  assert.equal(filtered.filtering, true);
  assert.deepEqual(filtered.columns.map((c) => c.count), [0, 1, 1, 0]);
  assert.equal(filtered.visibleCount, 2);
  assert.equal(filtered.columns[0].emptyText, 'No matching sessions.');
  assert.equal(filtered.columns[2].cards.length, 1);
  assert.equal(filtered.columns[3].emptyText, 'No matching sessions.');

  const none = buildBoardColumns(cards, { query: 'zzzz' });
  assert.equal(none.visibleCount, 0);
  assert.equal(none.emptyBoardText, 'No sessions match.');

  // Empty board copy.
  const empty = buildBoardColumns([], {});
  assert.equal(empty.total, 0);
  assert.equal(empty.emptyBoardText, BOARD_COPY.empty);

  // Badge mapping: closed wins with Closed; outcomes map to visibility copy.
  assert.deepEqual(badgeForCard(cards[0]), { key: 'succeeded', label: 'Completed', tone: 'success' });
  assert.deepEqual(badgeForCard(cards[1]), { key: 'failed', label: 'Failed', tone: 'danger' });
  assert.deepEqual(badgeForCard(cards[2]), { key: 'never_run', label: 'Not started', tone: 'neutral' });
  assert.deepEqual(badgeForCard(cards[3]), { key: 'running', label: 'Running', tone: 'accent' });
  assert.deepEqual(badgeForCard(cards[4]), { key: 'closed', label: 'Closed', tone: 'neutral' });
  assert.deepEqual(badgeForCard({ state: 'done', statusBadge: 'cancelled' }), { key: 'cancelled', label: 'Stopped', tone: 'neutral' });
  assert.deepEqual(badgeForCard({ state: 'done', statusBadge: 'incomplete' }), { key: 'incomplete', label: 'Incomplete', tone: 'danger-outline' });
  assert.deepEqual(badgeForCard({ state: 'idle', statusBadge: 'unknown_value' }), { key: 'never_run', label: 'Not started', tone: 'neutral' });

  // Card labels fallbacks.
  assert.equal(cardTitle({ title: '' }), 'Untitled session');
  assert.equal(cardProjectName({}), 'Unassigned');
  assert.equal(cardAgentModel({ agentDisplayName: 'Claude Code', model: null }), 'Claude Code · Default');
  assert.equal(cardAgentModel({ agentDisplayName: 'Claude Code', model: 'claude-opus-5-5' }, 'Opus 5.5'), 'Claude Code · Opus 5.5');

  // lastActivityTs falls back through updatedAt / closedAt / active.startedAt / createdAt.
  assert.equal(lastActivityTs({ lastActivity: { ts: '2026-12-31T11:30:00.000Z' } }), '2026-12-31T11:30:00.000Z');
  assert.equal(lastActivityTs({ updatedAt: '2026-12-31T12:00:00.000Z' }), '2026-12-31T12:00:00.000Z');
  assert.equal(lastActivityTs({}), '');

  // Copy deck (English).
  assert.equal(COLUMN_LABELS.active, 'Active');
  assert.ok(BADGE_LABELS.running === 'Running' && BADGE_TONES.running === 'accent');
  assert.equal(BOARD_COPY.closeConfirm, 'Close this session? It moves to Closed and leaves the sidebar; you can reopen it anytime.');
  assert.equal(
    BOARD_COPY.stopAndCloseConfirm,
    'Stop the running turn and close this session? Partial output and changes are kept.',
  );
  assert.equal(BOARD_COPY.empty, 'No sessions yet. Start one from a project.');
  assert.equal(BOARD_COPY.emptyFiltered, 'No sessions match.');
  assert.equal(BOARD_COPY.viewDiff, 'View diff');
  assert.equal(BOARD_COPY.stopAndClose, 'Stop and close');
  assert.equal(BOARD_COPY.reopen, 'Reopen');
});

test('board model: localStorage preferences (board, sidebar collapse, view) with safe fallbacks', () => {
  const storage = memoryStorage();
  assert.deepEqual(loadBoardPrefs(storage), { projectFilter: 'all', sort: 'activity' });
  assert.equal(saveBoardPrefs(storage, { projectFilter: 'prj_1', sort: 'title' }), true);
  assert.deepEqual(loadBoardPrefs(storage), { projectFilter: 'prj_1', sort: 'title' });
  assert.equal(storage.getItem(BOARD_PREFS_KEY), JSON.stringify({ projectFilter: 'prj_1', sort: 'title' }));
  // Invalid stored payloads fall back to defaults.
  storage.setItem(BOARD_PREFS_KEY, '{not json');
  assert.deepEqual(loadBoardPrefs(storage), { projectFilter: 'all', sort: 'activity' });
  assert.deepEqual(normalizeBoardPrefs({ projectFilter: 42, sort: 'nope' }), { projectFilter: 'all', sort: 'activity' });

  assert.equal(loadSidebarCollapsed(storage), false);
  assert.equal(saveSidebarCollapsed(storage, true), true);
  assert.equal(loadSidebarCollapsed(storage), true);
  assert.equal(saveSidebarCollapsed(storage, false), true);
  assert.equal(loadSidebarCollapsed(storage), false);

  assert.equal(loadUiView(storage), 'sessions');
  assert.equal(saveUiView(storage, 'board'), true);
  assert.equal(loadUiView(storage), 'board');
  assert.equal(loadUiView(storage), 'board');
  assert.equal(saveUiView(storage, 'sessions'), true);
  assert.equal(loadUiView(storage), 'sessions');

  // Storage that throws never breaks the caller.
  const broken = {
    getItem() {
      throw new Error('denied');
    },
    setItem() {
      throw new Error('denied');
    },
  };
  assert.deepEqual(loadBoardPrefs(broken), { projectFilter: 'all', sort: 'activity' });
  assert.equal(loadSidebarCollapsed(broken), false);
  assert.equal(loadUiView(broken), 'sessions');
  assert.equal(saveBoardPrefs(broken, {}), false);
  assert.equal(saveSidebarCollapsed(broken, true), false);
  assert.equal(saveUiView(broken, 'board'), false);
});
