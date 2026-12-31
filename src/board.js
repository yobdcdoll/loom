/**
 * Session board derivation (issue #8 slice 3, Jira-style session board).
 *
 * Pure functions used by the read-only board endpoint (`GET /api/board`) and
 * by node:test. The server computes the derived column + badge here so the
 * client never re-derives lifecycle state differently from the Running section
 * or the session page.
 *
 * States (D1/D6/D7):
 *   active  — an active run exists (in-memory run hub not finished)
 *   idle    — no active run and the session has never run (runs.length === 0)
 *   done    — at least one run finished (succeeded / failed / cancelled /
 *             incomplete), no active run, not closed; failed/stopped/incomplete
 *             stay in Done with their outcome badge
 *   closed  — closedAt is a non-empty ISO string (explicit user action only)
 *
 * Precedence: closedAt wins over active (close while running cancels the run
 * and the card moves to Closed immediately), then active, then idle/done.
 * `statusBadge` is always the derived outcome badge:
 *   running | never_run | succeeded | failed | cancelled | incomplete
 * (`cancelled` is rendered as "Stopped" in the UI; it is the API enum value.)
 */

import { normalizeUsage } from './transcript.js';

export const BOARD_COLUMNS = Object.freeze(['active', 'idle', 'done', 'closed']);
export const BOARD_MAX_SESSIONS = 500;
export const BOARD_BADGES = Object.freeze(['running', 'never_run', 'succeeded', 'failed', 'cancelled', 'incomplete']);
export const ACTIVITY_SUMMARY_MAX = 80;

const TERMINAL_STATUSES = new Set(['succeeded', 'failed', 'cancelled', 'incomplete', 'budget_exceeded']);

function clipText(text, max = ACTIVITY_SUMMARY_MAX) {
  const s = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';
  return s.length <= max ? s : `${s.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function validIso(value) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  return Number.isNaN(Date.parse(value)) ? null : value;
}

function laterIso(a, b) {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

/** Map a finished run's replay status to the board outcome badge. */
export function badgeFromRunStatus(status) {
  switch (status) {
    case 'succeeded':
      return 'succeeded';
    case 'failed':
      return 'failed';
    case 'cancelled':
    case 'budget_exceeded':
      return 'cancelled';
    default:
      // incomplete / missing / queued / running without an active hub / unknown
      return 'incomplete';
  }
}

/**
 * Derive one board card from a session record plus its run summaries.
 *
 * @param {object} input
 * @param {object} input.session          session record from sessions.json
 * @param {Array<object|null>} [input.summaries]  aligned with session.runs
 * @param {string|null} [input.activeRunId]       the session's active run id (if any)
 * @param {object|null} [input.activeRun]         active-runs registry entry for the active run
 * @param {object|null} [input.activeUsage]       raw usage object of the active run's latest request
 * @param {string|null} [input.projectName]
 * @param {string|null} [input.agentDisplayName]
 */
export function deriveSessionCard({
  session,
  summaries = [],
  activeRunId = null,
  activeRun = null,
  activeUsage = null,
  projectName = null,
  agentDisplayName = null,
} = {}) {
  if (!session || typeof session !== 'object') {
    throw new TypeError('deriveSessionCard requires a session record');
  }
  const runs = Array.isArray(session.runs) ? session.runs : [];
  const list = runs.map((_, i) => (Array.isArray(summaries) && summaries[i] ? summaries[i] : null));
  const lastRunId = runs.length ? runs[runs.length - 1] : null;
  const lastSummary = runs.length ? list[runs.length - 1] : null;
  const closedAt = validIso(session.closedAt);
  const activeEntry = activeRun && typeof activeRun === 'object' ? activeRun : null;
  const activeIdx = activeRunId ? runs.indexOf(activeRunId) : -1;
  const activeSummary = activeIdx >= 0 ? list[activeIdx] : null;

  let state;
  if (closedAt) state = 'closed';
  else if (activeRunId) state = 'active';
  else if (runs.length === 0) state = 'idle';
  else state = 'done';

  let statusBadge;
  if (state === 'active') statusBadge = 'running';
  else if (runs.length === 0) statusBadge = 'never_run';
  else if (closedAt && activeRunId) statusBadge = 'cancelled'; // Stop and close in progress
  else if (!lastSummary) statusBadge = 'incomplete'; // record exists, run log missing
  else statusBadge = badgeFromRunStatus(lastSummary.status);

  // Aggregate only finished turns (the active run is excluded from cumulative
  // tokens / elapsed; its live value is exposed through `active`).
  let elapsedMs = 0;
  let hasUsage = false;
  let inputTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let lastContextEstimate = null;
  for (let i = 0; i < list.length; i += 1) {
    const summary = list[i];
    if (!summary) continue;
    const runId = runs[i];
    if (activeRunId && runId === activeRunId && !TERMINAL_STATUSES.has(summary.status)) continue;
    if (!TERMINAL_STATUSES.has(summary.status)) continue;
    if (typeof summary.durationMs === 'number' && Number.isFinite(summary.durationMs) && summary.durationMs >= 0) {
      elapsedMs += summary.durationMs;
    }
    const usage = normalizeUsage(summary.usage);
    if (usage) {
      hasUsage = true;
      inputTokens += usage.inputTokens;
      outputTokens += usage.outputTokens;
      totalTokens += usage.totalTokens;
      lastContextEstimate = usage.contextEstimateTokens;
    }
  }
  const cumulativeTokens = hasUsage ? { input: inputTokens, output: outputTokens, total: totalTokens } : null;
  const activeUsageNorm = activeUsage ? normalizeUsage(activeUsage) : null;
  const contextEstimate =
    activeUsageNorm && Number.isFinite(activeUsageNorm.contextEstimateTokens)
      ? activeUsageNorm.contextEstimateTokens
      : lastContextEstimate;

  const activeActivityRaw =
    activeEntry && activeEntry.lastActivity && typeof activeEntry.lastActivity === 'object'
      ? activeEntry.lastActivity
      : null;
  let lastActivity = null;
  if (state === 'active' || (closedAt && activeRunId)) {
    const ts =
      validIso(activeActivityRaw?.ts) ??
      validIso(activeEntry?.startedAt) ??
      validIso(activeSummary?.startedAt) ??
      validIso(activeSummary?.queuedAt) ??
      validIso(session.updatedAt) ??
      validIso(session.createdAt);
    const summaryText = clipText(activeActivityRaw?.summary || '');
    if (ts) lastActivity = summaryText ? { ts, summary: summaryText } : { ts };
  } else {
    const ts = laterIso(
      validIso(lastSummary?.endedAt),
      laterIso(validIso(closedAt), validIso(session.updatedAt) ?? validIso(session.createdAt)),
    );
    lastActivity = ts ? { ts } : null;
  }

  const firstSummary = list[0];
  const startedAt =
    validIso(firstSummary?.startedAt) ??
    validIso(firstSummary?.queuedAt) ??
    validIso(session.createdAt) ??
    null;

  let reportedModel = null;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const m = list[i]?.agent?.model;
    if (typeof m === 'string' && m.trim() !== '') {
      reportedModel = m.trim();
      break;
    }
  }
  const activeModel =
    typeof activeEntry?.model === 'string' && activeEntry.model.trim() !== '' ? activeEntry.model.trim() : null;
  const resolvedModel = (state === 'active' ? activeModel ?? reportedModel : reportedModel) ?? session.model ?? null;

  const lastRunStatus = activeRunId && (state === 'active' || closedAt)
    ? 'running'
    : lastSummary
      ? lastSummary.status ?? 'incomplete'
      : lastRunId
        ? 'missing'
        : null;

  let active;
  if (state === 'active') {
    const activeStartedAt =
      validIso(activeEntry?.startedAt) ??
      validIso(activeSummary?.startedAt) ??
      validIso(activeSummary?.queuedAt) ??
      validIso(session.updatedAt);
    const currentActivity = activeActivityRaw
      ? { summary: clipText(activeActivityRaw.summary || 'Working…') || 'Working…', ts: validIso(activeActivityRaw.ts) }
      : null;
    active = { runId: activeRunId, startedAt: activeStartedAt, currentActivity };
    if (typeof contextEstimate === 'number' && Number.isFinite(contextEstimate)) {
      active.lastRequestContextTokens = contextEstimate;
    }
  }

  return {
    sessionId: session.id,
    projectId: session.projectId,
    projectName: projectName ?? null,
    title: session.title,
    agentId: session.agent,
    agentDisplayName: agentDisplayName ?? session.agent,
    model: resolvedModel,
    permission: session.permission ?? null,
    state,
    statusBadge,
    lastRunId,
    lastRunStatus,
    errorCode: lastSummary?.error?.code ?? null,
    lastActivity,
    startedAt,
    updatedAt: session.updatedAt ?? null,
    createdAt: session.createdAt ?? null,
    turnCount: Number.isInteger(session.turnCount) ? session.turnCount : runs.length,
    closedAt,
    cumulativeTokens,
    elapsedMs,
    ...(active ? { active } : {}),
  };
}

/** Count cards per column for the board response. */
export function countBoardCards(cards = []) {
  const counts = { active: 0, idle: 0, done: 0, closed: 0 };
  for (const card of Array.isArray(cards) ? cards : []) {
    if (card && Object.prototype.hasOwnProperty.call(counts, card.state)) counts[card.state] += 1;
  }
  return counts;
}

export { normalizeUsage as normalizeBoardUsage };
