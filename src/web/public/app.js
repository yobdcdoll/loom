/**
 * LOOM thin-shell Web UI (S6: multi-session projects + multi-turn resume +
 * Markdown rendering; zero dependencies, plain ES module).
 *
 * API projection:
 *   GET/POST /api/projects, GET/POST /api/projects/:id/sessions,
 *   GET/PATCH /api/sessions/:id, POST /api/sessions/:id/turns,
 *   GET/POST /api/runs, GET /api/runs/:id, GET /api/runs/:id/events (SSE
 *   replay + live), POST /api/runs/:id/cancel, GET /api/runs/:id/patch,
 *   GET/POST /api/runs/:id/actions, GET /api/agents.
 *
 * Copy rules: show what the user gave the agent, what it is / was doing, and
 * what it left behind. The shell never claims an independent verification; the
 * agent's own command exit codes and output are shown verbatim as
 * agent-reported output. Agent messages and final replies are rendered from
 * Markdown with raw HTML always escaped; user messages stay plain text.
 */

import { renderMarkdown } from './markdown.js';
import {
  PANEL_MIN_WIDTH,
  PANEL_MAX_WIDTH,
  PANEL_DEFAULT_WIDTH,
  TAB_KINDS,
  TAB_LABELS,
  PREVIEW_COPY,
  clampPanelWidth,
  effectiveInlineWidth,
  shouldFetchFileView,
  defaultPanelState,
  loadPanelState,
  savePanelState,
  ensureTab,
  activateTab,
  closeTab,
  missingTabKinds,
  selectPreviewFile,
  modeForViewport,
  previewKindForPath,
  diffStatusLabel,
  diffStatusTone,
  buildDiffRows,
  buildLineRows,
  markdownForPreview,
  resolveRelativeHref,
  normalizeRelativePath,
  isMarkdownPath,
} from './right-panel-model.js';
import {
  BOARD_COPY,
  COLUMN_LABELS,
  buildBoardColumns,
  badgeForCard,
  cardTitle,
  cardProjectName,
  cardAgentModel,
  formatCumulativeTokens,
  formatContextEstimate,
  formatElapsed,
  formatLiveElapsed,
  formatRelativeTime,
  lastActivityTs,
  matchesQuery,
  loadBoardPrefs,
  saveBoardPrefs,
  loadSidebarCollapsed,
  saveSidebarCollapsed,
  loadUiView,
  saveUiView,
} from './board-model.js';
import {
  SUBAGENT_COPY,
  SUBAGENT_STATUS_LABELS,
  SUBAGENT_STATUS_TONES,
  buildSubagentLabel,
  collectSubagents,
  createSubagentNavState,
  deriveSubagentStatus,
  findSubagent,
  formatSubagentDuration,
  groupSubagentsForMenu,
  reduceSubagentNav,
  resolveSubagentNav,
  subagentDurationMs,
  subagentsButtonLabel,
  truncateSubagentLabel,
} from './subagent-model.js';

/* ---------- element lookup ---------- */

const $ = (id) => document.getElementById(id);

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Build a 16px inline SVG icon that references the symbol sprite in index.html. */
function icon(name, extraClass = '') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', extraClass ? `icon ${extraClass}` : 'icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.appendChild(use);
  return svg;
}

/** Update a button label while preserving its leading icon. */
function setBtnLabel(btn, text) {
  if (!btn) return;
  const label = btn.querySelector('.btn-label');
  if (label) label.textContent = text;
  else btn.textContent = text;
}

/** Inline copy feedback (✓ for 1.5s, no toast). */
function flashCopied(btn, ok, defaultLabel) {
  if (!btn) return;
  const label = btn.querySelector('.copy-label') || btn.querySelector('.btn-label');
  const setLabel = (text) => {
    if (label) label.textContent = text;
    else btn.textContent = text;
  };
  if (btn._copyTimer) clearTimeout(btn._copyTimer);
  btn.classList.toggle('is-copied', ok);
  setLabel(ok ? 'Copied' : 'Copy failed');
  btn._copyTimer = setTimeout(() => {
    btn.classList.remove('is-copied');
    setLabel(defaultLabel || 'Copy');
  }, 1500);
}

/** A small ghost copy button with inline icon that copies text from a callback. */
function makeCopyButton(getText, { label = 'Copy', className = 'ghost sm copy-btn', title = '' } = {}) {
  const btn = make('button', className);
  btn.type = 'button';
  btn.title = title || label;
  btn.setAttribute('aria-label', title || label);
  btn.appendChild(icon('copy', 'icon-sm'));
  const text = make('span', 'copy-label', label);
  btn.appendChild(text);
  btn.addEventListener('click', async (event) => {
    event.preventDefault();
    event.stopPropagation();
    const ok = await copyToClipboard(getText());
    flashCopied(btn, ok, label);
  });
  return btn;
}

/** Visual empty / loading / error blocks (icon + title + one-line guidance). */
function makeStateBlock({ kind = 'empty', iconName = 'info', title = '', text = '', action = null } = {}) {
  const wrap = make('div', `state-block state-${kind}`);
  if (kind === 'loading') {
    const spin = make('span', 'spinner state-spinner');
    spin.setAttribute('aria-hidden', 'true');
    wrap.appendChild(spin);
  } else {
    const badge = make('div', 'empty-icon');
    badge.appendChild(icon(iconName, 'icon'));
    wrap.appendChild(badge);
  }
  if (title) wrap.appendChild(make('h3', 'state-title', title));
  if (text) wrap.appendChild(make('p', 'state-text', text));
  if (action && typeof action.onClick === 'function') {
    const btn = make('button', action.primary === false ? 'secondary' : 'primary');
    btn.type = 'button';
    if (action.icon) btn.appendChild(icon(action.icon, 'icon-sm'));
    btn.appendChild(make('span', 'btn-label', action.label || ''));
    btn.addEventListener('click', action.onClick);
    wrap.appendChild(btn);
  }
  return wrap;
}

function makeSkeletonBlock(lines = 3) {
  const wrap = make('div', 'skeleton-blocks');
  for (let i = 0; i < lines; i += 1) {
    const block = make('div', i === 0 ? 'skeleton skeleton-title' : 'skeleton skeleton-line');
    wrap.appendChild(block);
  }
  return wrap;
}

/* Human-readable permission labels (server profile labels win; internal fallbacks otherwise). */
function humanPermissionLabel(agentId, permissionId) {
  if (!permissionId) return 'Not selected';
  const profile = permissionProfile(agentId, permissionId);
  if (profile && typeof profile.label === 'string' && profile.label.trim()) return profile.label;
  if (permissionId === 'full-access') return 'Full access (use with care)';
  if (/read|plan|ask|ro\b/i.test(permissionId)) return 'Read-only';
  if (permissionId === 'default') return 'Edit files and run commands';
  return profile?.label || permissionId;
}

function humanPermissionDescription(agentId, permissionId) {
  const profile = permissionProfile(agentId, permissionId);
  if (profile && typeof profile.description === 'string' && profile.description.trim()) {
    return profile.description;
  }
  if (permissionId === 'full-access') {
    return 'Skips all permission checks; can modify files and run commands without project-directory limits; enable only on explicitly authorized tasks.';
  }
  if (/read|plan|ask|ro\b/i.test(permissionId || '')) {
    return 'Read-only view of project content; does not modify files or run commands.';
  }
  return 'Can edit files in the project and run commands; not an OS-level sandbox, so commands may reach outside the project directory.';
}

function agentSupportsFollowup(agentId) {
  const agent = agentById(agentId);
  if (!agent) return true;
  const caps = agent.capabilities;
  if (caps && typeof caps === 'object' && caps.supportsFollowup === false) return false;
  return true;
}

function followupUnsupportedHint(agentId) {
  const name = agentById(agentId)?.displayName || (agentId === 'codex' ? 'Codex' : agentId || 'this agent');
  return `${name} does not support appending messages while running; you can continue chatting after this turn ends`;
}

function agentIconId(agentId) {
  return agentId === 'codex' ? 'codex' : 'loom';
}

function setElementIcon(container, iconId) {
  const use = container?.querySelector?.('use');
  if (use) use.setAttribute('href', `#i-${iconId}`);
}

function formatWorkDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 3600) return `${Math.floor(totalSec / 60)}m ${totalSec % 60}s`;
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  return `${h}h ${m}m`;
}

function middleTruncate(text, max = 64) {
  const str = String(text ?? '');
  if (str.length <= max) return str;
  const keep = Math.max(8, max - 1);
  const head = Math.ceil(keep * 0.45);
  const tail = keep - head;
  return `${str.slice(0, head)}…${str.slice(-tail)}`;
}

function formatShortTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit' });
}

const els = {
  main: $('main'),
  shell: $('shell'),
  rail: $('rail'),
  railBrand: $('rail-brand'),
  railSessions: $('rail-sessions'),
  railBoard: $('rail-board'),
  railRunning: $('rail-running'),
  railRunningCount: $('rail-running-count'),
  sidebarToggle: $('sidebar-toggle'),
  sidebar: $('sidebar'),
  sidebarSearch: $('sidebar-search'),
  sidebarSearchClear: $('sidebar-search-clear'),
  viewBoard: $('view-board'),
  boardColumns: $('board-columns'),
  boardProjectFilter: $('board-project-filter'),
  boardSearch: $('board-search'),
  boardSearchClear: $('board-search-clear'),
  boardSort: $('board-sort'),
  boardActiveCount: $('board-active-count'),
  boardStatus: $('board-status'),
  boardConfirmDialog: $('board-confirm-dialog'),
  boardConfirmTitle: $('board-confirm-title'),
  subagentView: $('subagent-view'),
  subagentViewTitle: $('subagent-view-title'),
  subagentBgChip: $('subagent-bg-chip'),
  subagentStatusBadge: $('subagent-status-badge'),
  subagentDuration: $('subagent-duration'),
  subagentOrigin: $('subagent-origin'),
  subagentCounts: $('subagent-counts'),
  subagentPromptBox: $('subagent-prompt-box'),
  subagentProcess: $('subagent-process'),
  subagentEmpty: $('subagent-empty'),
  subagentResultSection: $('subagent-result-section'),
  subagentResultBody: $('subagent-result-body'),
  subagentNote: $('subagent-note'),
  subagentBackMain: $('subagent-back-main'),
  subagentNotice: $('session-subagent-notice'),
  subagentCrumbChain: $('subagent-crumb-chain'),
  subagentSwitchBtn: $('subagent-switch-btn'),
  subagentSwitchLabel: $('subagent-switch-label'),
  subagentMenu: $('subagent-menu'),
  boardConfirmMessage: $('board-confirm-message'),
  boardConfirmCancel: $('board-confirm-cancel'),
  boardConfirmOk: $('board-confirm-ok'),
  boardConfirmClose: $('board-confirm-close'),
  sessionViewSlot: $('session-view-slot'),
  addToggle: $('add-project-toggle'),
  addProjectDialog: $('add-project-dialog'),
  addProjectClose: $('add-project-close'),
  addForm: $('add-project-form'),
  newProjectDir: $('new-project-dir'),
  newProjectDirCopy: $('new-project-dir-copy'),
  pickFolderBtn: $('pick-folder-btn'),
  manualPathDetails: $('manual-path-details'),
  manualProjectDir: $('manual-project-dir'),
  newProjectName: $('new-project-name'),
  addProjectError: $('add-project-error'),
  addProjectSubmit: $('add-project-submit'),
  addProjectCancel: $('add-project-cancel'),
  projectList: $('project-list'),
  runningSection: $('running-section'),
  runningHeading: $('running-heading'),
  runningCount: $('running-count'),
  runningList: $('running-list'),
  unassignedBtn: $('unassigned-btn'),
  unassignedCount: $('unassigned-count'),

  viewNoProject: $('view-no-project'),
  emptyAddProject: $('empty-add-project'),
  viewProject: $('view-project'),
  projectName: $('project-name'),
  projectDir: $('project-dir'),
  projectPathCopy: $('project-path-copy'),
  projectAgentChip: $('project-agent-chip'),
  projectPermissionChip: $('project-permission-chip'),
  projectEmptyState: $('project-empty-state'),
  projectEmptyOverline: $('project-empty-overline'),
  projectStartedState: $('project-started-state'),
  overviewNewSessionBtn: $('overview-new-session-btn'),
  overviewDir: $('overview-dir'),
  overviewPermission: $('overview-permission'),
  overviewAgent: $('overview-agent'),
  overviewSamples: $('overview-samples'),
  legacyRunsBox: $('legacy-runs-box'),
  legacyRunsList: $('legacy-runs-list'),

  viewNewSession: $('view-new-session'),
  backFromNew: $('back-from-new'),
  newSessionCrumb: $('new-session-crumb'),
  newSessionTitle: $('new-session-title'),
  newSessionDir: $('new-session-dir'),
  newSessionScroll: $('new-session-scroll'),
  runForm: $('run-form'),
  goal: $('goal'),
  goalSamples: $('goal-samples'),
  newAgentChip: $('new-agent-chip'),
  newAgentChipName: $('new-agent-chip-name'),
  newPermissionChip: $('new-permission-chip'),
  newPermissionChipName: $('new-permission-chip-name'),
  modelTriggerNew: $('model-trigger-new'),
  modelTriggerNewName: $('model-trigger-new-name'),
  configSummary: $('config-summary'),
  configSummaryText: $('config-summary-text'),
  configPanel: $('config-panel'),
  agentList: $('agent-list'),
  permissionList: $('permission-list'),
  advancedPermissions: $('advanced-permissions'),
  advancedCurrent: $('config-summary-text'),
  permissionRiskNote: $('permission-risk-note'),
  modelMenu: $('model-menu'),
  formError: $('form-error'),
  formStatus: $('form-status'),
  formHint: $('form-hint'),
  primaryBtn: $('primary-btn'),

  viewSession: $('view-session'),
  sessionTopbar: $('session-topbar'),
  sessionScroll: $('session-scroll'),
  backFromSession: $('back-from-session'),
  sessionProjectName: $('session-project-name'),
  sessionCrumbTitle: $('session-crumb-title'),
  sessionCopyDirBtn: $('session-copy-dir-btn'),
  sessionSettingsBtn: $('session-settings-btn'),
  sessionTitleText: $('session-title-text'),
  sessionTitleInput: $('session-title-input'),
  sessionTitleEdit: $('session-title-edit'),
  sessionTitleSave: $('session-title-save'),
  sessionTitleCancel: $('session-title-cancel'),
  sessionTitleError: $('session-title-error'),
  sessionMeta: $('session-meta'),
  sessionDetailDir: $('session-detail-dir'),
  sessionDetailAgent: $('session-detail-agent'),
  sessionDetailPermission: $('session-detail-permission'),
  sessionDetailId: $('session-detail-id'),
  sessionAgentLabel: $('session-agent-label'),
  sessionUpdated: $('session-updated'),
  sessionExportBtn: $('session-export-btn'),
  sessionMore: $('session-more'),
  sessionPreviewTranscriptBtn: $('session-preview-transcript-btn'),
  sessionExportTranscriptBtn: $('session-export-transcript-btn'),
  transcriptDialog: $('transcript-dialog'),
  transcriptClose: $('transcript-close'),
  transcriptCancel: $('transcript-cancel'),
  transcriptDownload: $('transcript-download'),
  transcriptPreviewLink: $('transcript-preview-link'),
  transcriptRedact: $('transcript-redact'),
  transcriptNativeLogs: $('transcript-native-logs'),
  transcriptError: $('transcript-error'),
  transcriptStatus: $('transcript-status'),
  transcriptSessionSummary: $('transcript-session-summary'),
  sessionRunningBar: $('session-running-bar'),
  sessionRunningText: $('session-running-text'),
  sessionQueueCount: $('session-queue-count'),
  sessionStatus: $('session-status'),
  sessionTurnCount: $('session-turn-count'),
  sessionStopBtn: $('session-stop-btn'),
  sessionTurns: $('session-turns'),
  sessionTurnsEmpty: $('session-turns-empty'),
  sessionPanelToggle: $('session-panel-toggle'),
  rightPanel: $('right-panel'),
  rightPanelScrim: $('right-panel-scrim'),
  rpResize: $('right-panel-resize'),
  rpTitle: $('rp-title'),
  rpAddMenu: $('rp-add-menu'),
  rpAddMenuPanel: $('rp-add-menu-panel'),
  rpCloseBtn: $('rp-close-btn'),
  rightPanelTabs: $('right-panel-tabs'),
  rightPanelBody: $('right-panel-body'),
  sessionComposer: $('session-composer'),
  turnForm: $('turn-form'),
  turnGoal: $('turn-goal'),
  turnError: $('turn-error'),
  turnHint: $('turn-hint'),
  turnSendBtn: $('turn-send-btn'),
  composerAgentName: $('composer-agent-name'),
  composerPermissionChip: $('composer-permission-chip'),
  modelTriggerSession: $('model-trigger-session'),
  modelTriggerSessionName: $('model-trigger-session-name'),
  composerMode: $('composer-mode'),
  queueTray: $('queue-tray'),
  queueMenu: $('queue-menu'),
  queueStatus: $('queue-status'),
  queueList: $('queue-list'),
  queueResumeBtn: $('queue-resume-btn'),
  queueClearBtn: $('queue-clear-btn'),
  queueToggleBtn: $('queue-toggle-btn'),
  jumpLatestBtn: $('jump-latest-btn'),

  viewRun: $('view-run'),
  backFromRun: $('back-from-run'),
  runBackLabel: $('run-back-label'),
  runGoal: $('run-goal'),
  runMeta: $('run-meta'),
  runStatus: $('run-status'),
  legacyBadge: $('legacy-badge'),
  stopBtn: $('stop-btn'),
  result: $('result'),
  resultTitle: $('result-title'),
  resultMeta: $('result-meta'),
  resultReason: $('result-reason'),
  errorDetail: $('error-detail'),
  errorDetailText: $('error-detail-text'),
  outsideNote: $('outside-note'),
  resultActions: $('result-actions'),
  actionNote: $('action-note'),
  actionsBox: $('actions-box'),
  actionsList: $('actions-list'),
  resultTextBox: $('result-text-box'),
  resultText: $('result-text'),
  diffBox: $('diff-box'),
  diffTitle: $('diff-title'),
  diffNote: $('diff-note'),
  diffFiles: $('diff-files'),
  commandsBox: $('commands-box'),
  commandsList: $('commands-list'),
  liveBox: $('live-box'),
  timelineTitle: $('timeline-title'),
  timeline: $('timeline'),
  timelineEmpty: $('timeline-empty'),

  viewUnassigned: $('view-unassigned'),
  unassignedList: $('unassigned-list'),
  unassignedEmpty: $('unassigned-empty'),

  settingsBtn: $('settings-btn'),
  settingsDialog: $('settings-dialog'),
  settingsClose: $('settings-close'),
  themeOptions: $('theme-options'),
  settingsDefaultAgent: $('settings-default-agent'),
  settingsDefaultModel: $('settings-default-model'),
  settingsDataDir: $('settings-data-dir'),
  settingsCopyDir: $('settings-copy-dir'),
  settingsOpenDir: $('settings-open-dir'),
  settingsDataNote: $('settings-data-note'),
  settingsVersion: $('settings-version'),
  settingsError: $('settings-error'),
};

/* ---------- constants & state ---------- */

const STATUS_LABELS = {
  queued: 'Queued',
  running: 'Running',
  incomplete: 'Incomplete',
  succeeded: 'Completed',
  failed: 'Failed',
  cancelled: 'Stopped',
  budget_exceeded: 'Stopped',
  missing: 'Record missing',
};

const RESULT_TITLES = {
  succeeded: 'Done',
  failed: 'Incomplete',
  cancelled: 'Cancelled',
  budget_exceeded: 'Incomplete',
  incomplete: 'Incomplete',
};

const ACTIONABLE_STATUSES = new Set(['succeeded', 'failed', 'cancelled', 'budget_exceeded']);

const CHANGE_LABELS = { added: 'Added', modified: 'Modified', deleted: 'Deleted' };

const ACTION_LABELS = {
  export_patch: 'Export patch',
  mark_done: 'Mark done',
  accept_diff: 'Accept changes',
};

const SAMPLE_GOALS = [
  { label: 'Fix this failing test', goal: 'Fix this failing test so all tests pass; do not modify the tests and do not commit.' },
  { label: 'Merge these CSVs by date', goal: 'Write a script that merges these CSVs by date into one file.' },
  { label: 'Add export to this tool', goal: 'Add an export feature to this tool while keeping the existing tests green.' },
];

// One-time migration of UI state persisted under the legacy BATON storage keys
// (rename BATON -> LOOM) so the selected project/session and fold state survive.
// The legacy theme preference also has to reach the server-side settings
// (round 4 stores theme in <dataDir>/settings.json); otherwise the server default
// ("dark") would overwrite a migrated "light" preference on load. That handoff
// runs once, guarded by `loom.legacyThemeMigrated`, so later manual theme
// choices are never overwritten again.
function migrateLegacyBatonStorage() {
  let legacyThemeMode = null;
  try {
    const localLegacy = [
      ['loom.expandedProjects', 'baton.expandedProjects'],
      ['loom.selectedProject', 'baton.selectedProject'],
      ['loom.selectedSession', 'baton.selectedSession'],
      ['loom.themeMode', 'baton.themeMode'],
      ['loom.theme', 'baton.theme'],
    ];
    for (const [nextKey, oldKey] of localLegacy) {
      if (localStorage.getItem(nextKey) === null) {
        const v = localStorage.getItem(oldKey);
        if (v !== null) localStorage.setItem(nextKey, v);
      }
    }
    try {
      if (localStorage.getItem('loom.legacyThemeMigrated') !== '1') {
        const oldMode = localStorage.getItem('baton.themeMode');
        const loomMode = localStorage.getItem('loom.themeMode');
        const validOld = oldMode === 'dark' || oldMode === 'light' || oldMode === 'system';
        // Only adopt the old preference when LOOM has no diverging preference of
        // its own (a user who already picked a theme in LOOM keeps it).
        if (validOld && (loomMode === null || loomMode === oldMode)) {
          legacyThemeMode = oldMode;
        } else {
          localStorage.setItem('loom.legacyThemeMigrated', '1');
        }
      }
    } catch {
      /* ignore */
    }
    const prefix = 'baton.expandedTurns:';
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith(prefix)) {
        const nextKey = `loom.expandedTurns:${k.slice(prefix.length)}`;
        if (sessionStorage.getItem(nextKey) === null) {
          sessionStorage.setItem(nextKey, sessionStorage.getItem(k));
        }
      }
    }
  } catch {
    /* storage unavailable: ignore */
  }
  return legacyThemeMode;
}

let pendingLegacyThemeMode = migrateLegacyBatonStorage();

const EXPANDED_KEY = 'loom.expandedProjects';
const THEME_MODES = ['system', 'dark', 'light'];

const state = {
  agents: [],
  projects: [],
  sessionsByProject: {},
  expanded: loadExpandedProjects(),
  selectedProjectId: null,
  selectedSessionId: null,
  selectedAgentId: null,
  selectedPermission: null,
  selectedModel: null,
  view: 'no-project',
  workspaceView: 'no-project',
  sidebarCollapsed: false,
  sidebarQuery: '',
  unassignedActive: false,
  unassignedRuns: [],
  sidebarSignature: '',
  sidebarPollTimer: null,
  sidebarRefreshQueued: false,

  // active runs ("Running" sidebar section, issue #8 slice 1)
  activeRuns: [],
  activeRunsSignature: '',
  activeRunsSource: null,
  activeRunsSseOpen: false,
  activeRunsPollTimer: null,
  runningElapsedTimer: null,

  // session page
  currentSession: null,
  sessionToken: 0,
  sessionSource: null,
  turnViews: new Map(),
  sessionRunning: false,
  sessionStartedAtMs: null,
  sessionElapsedTimer: null,
  sendingTurn: false,
  editingTitle: false,
  sessionPatches: new Map(),
  queues: new Map(),
  expandedTurns: new Set(),
  expandedTurnsSessionId: null,
  followBottom: true,
  composing: false,
  localCardSeq: 0,

  // read-only subagent view + Main <-> subagent breadcrumb (issue #11, slice 5)
  subagentView: createSubagentNavState(),
  subagentOpen: new Map(),
  subagentMenuOpen: false,
  subagentMainScrollTop: 0,
  subagentMainFollow: true,
  subagentActive: null,

  // standalone run view
  currentRunId: null,
  openToken: 0,
  source: null,
  lastSummary: null,
  legacyMode: false,
  patch: null,
  actions: [],
  runMeta: { goal: '', dir: '', agentId: null, agentVersion: null, permission: null },
  backTarget: 'project',
  elapsedBase: null,
  elapsedTimer: null,

  submitting: false,

  // settings + theme
  settings: null,
  themeMode: 'dark',
  themeMedia: null,
  settingsTrigger: null,
  addProjectTrigger: null,
  addProjectDir: '',
  pickInFlight: false,

  // transcript export dialog (issue #8 slice 2)
  transcriptTrigger: null,
  transcriptDownloading: false,

  // right tool panel (issue #8 slice 4)
  rightPanel: {
    sessionId: null,
    open: false,
    width: PANEL_DEFAULT_WIDTH,
    tabs: defaultPanelState().tabs,
    activeId: 'files',
    selectedFile: null,
    mdSource: false,
    wrapLines: false,
    filesFilter: '',
    showIgnored: false,
    diffScope: { scope: 'session', runId: null },
    mode: 'inline',
    resize: null,
    files: new Map(), // sessionId -> { status, files, truncated, limit, error, statusCode }
    changes: new Map(), // `${sessionId}:${scope}:${runId}` -> { status, data, error, statusCode, promise }
    fileViews: new Map(), // `${sessionId}:${path}` -> { status, kind, path, data, error, statusCode }
    transcript: new Map(), // sessionId -> { status, html, error, statusCode }
    diffOpen: new Set(), // open diff file paths in the panel
    diffRawOpen: new Set(), // file paths showing raw patch
  },

  // session board (issue #8 slice 3)
  board: {
    cards: [],
    loaded: false,
    error: null,
    signature: '',
    pollTimer: null,
    clockTimer: null,
    inFlight: null,
    query: '',
    projectFilter: 'all',
    sort: 'activity',
    status: '',
    statusTone: 'info',
    statusTimer: null,
    pendingAction: null,
    actionBusy: false,
  },
};

/* ---------- small helpers ---------- */

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function clip(text, max = 90) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function firstLine(text) {
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.length ? lines[0] : '';
}

function formatBytes(n) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return '';
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${Math.round(n)} B`;
}

function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 3600) return `${Math.floor(totalSec / 60)}m ${totalSec % 60}s`;
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  return `${h}h ${m}m`;
}

function formatClock(ms) {
  const total = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function formatTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-US', {
    hour12: false,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function statusLabel(status) {
  return STATUS_LABELS[status] ?? 'In progress';
}

function statusTone(status) {
  if (status === 'succeeded') return 'ok';
  if (status === 'failed') return 'err';
  if (status === 'budget_exceeded' || status === 'incomplete' || status === 'missing') return 'warn';
  if (status === 'cancelled') return 'muted';
  return 'running';
}

function isActiveStatus(status) {
  return status === 'queued' || status === 'running';
}

function currentProject() {
  return state.projects.find((p) => p.id === state.selectedProjectId) ?? null;
}

function currentAgent() {
  return state.agents.find((a) => a.id === state.selectedAgentId) ?? null;
}

function agentById(id) {
  return state.agents.find((a) => a.id === id) ?? null;
}

function agentName(id) {
  if (!id) return 'agent';
  const agent = agentById(id);
  return agent?.displayName || id;
}

function permissionProfile(agentId, permissionId) {
  const agent = agentById(agentId);
  const profiles = Array.isArray(agent?.permissionProfiles) ? agent.permissionProfiles : [];
  return profiles.find((p) => p.id === permissionId) ?? null;
}

function permissionLabel(agentId, permissionId) {
  if (!permissionId) return '—';
  const profile = permissionProfile(agentId, permissionId);
  return profile?.label || permissionId;
}

function defaultPermissionFor(agent) {
  if (!agent) return null;
  const profiles = Array.isArray(agent.permissionProfiles) ? agent.permissionProfiles : [];
  if (!profiles.length) return null;
  if (agent.defaultPermission && profiles.some((p) => p.id === agent.defaultPermission)) {
    return agent.defaultPermission;
  }
  if (profiles.some((p) => p.id === 'default')) return 'default';
  return profiles[0].id;
}

/* ---------- model selection (per agent) ---------- */

function normalizeModelValue(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function agentModels(agent) {
  const list = Array.isArray(agent?.models) ? agent.models : [];
  if (list.length) return list;
  return [{ value: null, displayName: 'Default model', isDefault: true }];
}

function agentDefaultModel(agent) {
  const models = agentModels(agent);
  const def = models.find((m) => m && m.isDefault === true);
  if (def) return normalizeModelValue(def.value);
  if (agent && typeof agent.defaultModel === 'string' && agent.defaultModel.trim() !== '') {
    return agent.defaultModel.trim();
  }
  if (agent && agent.defaultModel === null) return null;
  return normalizeModelValue(models[0]?.value);
}

function modelDisplayName(agent, value) {
  const want = normalizeModelValue(value);
  const models = agentModels(agent);
  const found = models.find((m) => normalizeModelValue(m?.value) === want);
  if (found) return found.displayName || want || 'Default model';
  if (want === null) return models.find((m) => m?.isDefault)?.displayName || models[0]?.displayName || 'Default model';
  return want;
}

function shortPermissionDescription(permissionId, agentId = null) {
  const profile = agentId ? permissionProfile(agentId, permissionId) : null;
  if (profile && agentId !== 'claude-code' && typeof profile.description === 'string' && profile.description.trim()) {
    return profile.description;
  }
  if (permissionId === 'full-access') return 'Skips all permission checks';
  if (permissionId === 'read-only') return 'Read-only; no writes or commands';
  if (permissionId === 'default') return 'Edit files and run commands';
  return profile?.description || '';
}

function readSavedProject() {
  try {
    return localStorage.getItem('loom.selectedProject');
  } catch {
    return null;
  }
}

function saveProject(id) {
  try {
    localStorage.setItem('loom.selectedProject', id);
  } catch {
    /* ignore */
  }
}

function readSavedSession() {
  try {
    return localStorage.getItem('loom.selectedSession');
  } catch {
    return null;
  }
}

function saveSession(id) {
  try {
    if (id) localStorage.setItem('loom.selectedSession', id);
    else localStorage.removeItem('loom.selectedSession');
  } catch {
    /* ignore */
  }
}

function loadExpandedProjects() {
  try {
    const raw = localStorage.getItem(EXPANDED_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return new Set(parsed.filter((x) => typeof x === 'string'));
  } catch {
    /* ignore */
  }
  return null;
}

function saveExpandedProjects() {
  try {
    if (state.expanded === null) return;
    localStorage.setItem(EXPANDED_KEY, JSON.stringify([...state.expanded]));
  } catch {
    /* ignore */
  }
}

function markdownTextOf(el) {
  return el?.dataset?.mdText ?? '';
}

/** Only re-render Markdown when the content actually changed (no flicker). */
function setMarkdown(el, text) {
  if (!el) return;
  const value = typeof text === 'string' ? text : '';
  if (el.dataset.mdText === value) return;
  el.dataset.mdText = value;
  el.innerHTML = renderMarkdown(value);
}

function normalizeReplyText(text) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function sameReplyText(a, b) {
  const na = normalizeReplyText(a);
  const nb = normalizeReplyText(b);
  return na !== '' && na === nb;
}

function formatTimeOfDay(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function truncNoteFromOmitted(omitted) {
  if (typeof omitted !== 'number' || omitted <= 0) return '';
  return `Output is long and was truncated (about ${formatBytes(omitted)} omitted). Refer to the agent's raw output for the full content.`;
}

/* ---------- markdown copy buttons (delegated) ---------- */

async function copyToClipboard(text) {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

/* ---------- view switching ---------- */

const VIEW_ELEMENTS = {
  'no-project': els.viewNoProject,
  project: els.viewProject,
  'new-session': els.viewNewSession,
  session: els.viewSession,
  run: els.viewRun,
  unassigned: els.viewUnassigned,
  board: els.viewBoard,
};

function setView(name) {
  if (!VIEW_ELEMENTS[name]) name = 'no-project';
  state.view = name;
  if (name !== 'board') state.workspaceView = name;
  for (const [key, node] of Object.entries(VIEW_ELEMENTS)) {
    if (!node) continue;
    node.hidden = key !== name;
  }
  if (name !== 'session') resetSubagentMode();
  if (name === 'board') {
    startBoardPolling();
    refreshBoard({ force: true }).catch(() => {});
    saveUiView(window.localStorage, 'board');
  } else {
    stopBoardPolling();
    saveUiView(window.localStorage, 'sessions');
    try {
      if (location.hash === '#board') history.replaceState(null, '', location.pathname);
    } catch {
      /* ignore */
    }
  }
  if (name === 'session') refreshSubagentUi();
  updateRailState();
  rpApplyLayout();
  try {
    if (els.main) els.main.scrollTop = 0;
    window.scrollTo(0, 0);
  } catch {
    /* ignore */
  }
}

function setBackTarget(target) {
  state.backTarget = target === 'unassigned' ? 'unassigned' : 'project';
  const label = state.backTarget === 'unassigned' ? 'Back to unassigned' : 'Back to project';
  els.backFromRun.setAttribute('aria-label', label);
  els.backFromRun.title = label;
  if (els.runBackLabel) els.runBackLabel.textContent = state.backTarget === 'unassigned' ? 'Unassigned runs' : 'Project';
}

/* ---------- API helpers ---------- */

async function getJson(url) {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function apiJson(url, { method = 'GET', body } = {}) {
  try {
    const res = await fetch(url, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

/* ---------- theme + settings (round 4) ---------- */

function themeMediaQuery() {
  try {
    return typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: light)') : null;
  } catch {
    return null;
  }
}

function resolveTheme(mode) {
  if (mode === 'light' || mode === 'dark') return mode;
  const mq = themeMediaQuery();
  return mq && mq.matches ? 'light' : 'dark';
}

function renderThemeOptions() {
  if (!els.themeOptions) return;
  const current = THEME_MODES.includes(state.themeMode) ? state.themeMode : 'dark';
  for (const btn of els.themeOptions.querySelectorAll('[data-theme-value]')) {
    const on = btn.dataset.themeValue === current;
    btn.classList.toggle('is-selected', on);
    btn.setAttribute('aria-checked', String(on));
    btn.tabIndex = on ? 0 : -1;
  }
}

function applyTheme(mode, { cache = true } = {}) {
  const clean = THEME_MODES.includes(mode) ? mode : 'dark';
  state.themeMode = clean;
  const resolved = resolveTheme(clean);
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.themeMode = clean;
  if (cache) {
    try {
      localStorage.setItem('loom.themeMode', clean);
      localStorage.setItem('loom.theme', resolved);
    } catch {
      /* ignore */
    }
  }
  renderThemeOptions();
}

function wireThemeMedia() {
  const mq = themeMediaQuery();
  if (!mq || state.themeMedia === mq) return;
  state.themeMedia = mq;
  const onChange = () => {
    if (state.themeMode === 'system') applyTheme('system');
  };
  if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange);
  else if (typeof mq.addListener === 'function') mq.addListener(onChange);
}

function setSettingsError(message) {
  if (!els.settingsError) return;
  els.settingsError.textContent = message || '';
  els.settingsError.hidden = !message;
}

function setSettingsDataNote(message) {
  if (!els.settingsDataNote) return;
  els.settingsDataNote.textContent = message || '';
  els.settingsDataNote.hidden = !message;
}

function renderSettingsUi() {
  renderThemeOptions();
  const st = state.settings;
  const agents = state.agents.length ? state.agents : [];
  if (els.settingsDefaultAgent) {
    els.settingsDefaultAgent.replaceChildren();
    for (const agent of agents) {
      const opt = document.createElement('option');
      opt.value = agent.id;
      opt.textContent = `${agent.displayName || agent.id}${agent.available ? '' : ' (unavailable)'}`;
      els.settingsDefaultAgent.appendChild(opt);
    }
    const wantAgent = st?.defaultAgent || agents[0]?.id || '';
    if (wantAgent && agents.some((a) => a.id === wantAgent)) els.settingsDefaultAgent.value = wantAgent;
  }
  if (els.settingsDefaultModel) {
    els.settingsDefaultModel.replaceChildren();
    const agentId = els.settingsDefaultAgent?.value || st?.defaultAgent || agents[0]?.id || null;
    const agent = agentById(agentId);
    const models = agentModels(agent);
    for (const m of models) {
      const value = normalizeModelValue(m.value) ?? '';
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = `${m.displayName || value || 'Default model'}${m.isDefault ? ' (default)' : ''}`;
      els.settingsDefaultModel.appendChild(opt);
    }
    const wantModel = normalizeModelValue(st?.defaultModel) ?? '';
    if ([...els.settingsDefaultModel.options].some((o) => o.value === wantModel)) {
      els.settingsDefaultModel.value = wantModel;
    }
  }
  if (els.settingsDataDir) {
    const dir = st?.dataDir || '';
    els.settingsDataDir.textContent = dir;
    els.settingsDataDir.title = dir;
  }
  if (els.settingsVersion) els.settingsVersion.textContent = st?.version ? `v${st.version}` : '—';
}

async function migrateLegacyThemeToServer(serverTheme) {
  const legacyMode = pendingLegacyThemeMode;
  if (!legacyMode) return serverTheme;
  if (!THEME_MODES.includes(legacyMode)) {
    pendingLegacyThemeMode = null;
    return serverTheme;
  }
  const res = await apiJson('/api/settings', { method: 'PATCH', body: { theme: legacyMode } });
  if (res.status === 0) {
    // Server unreachable: keep the migrated preference locally and retry the
    // one-time handoff on the next load (marker stays unset).
    return legacyMode;
  }
  pendingLegacyThemeMode = null;
  try {
    localStorage.setItem('loom.legacyThemeMigrated', '1');
  } catch {
    /* ignore */
  }
  if (res.ok && res.data && typeof res.data.theme === 'string') {
    state.settings = res.data;
    return res.data.theme;
  }
  return legacyMode;
}

async function loadSettings() {
  const data = await getJson('/api/settings');
  if (data && typeof data === 'object' && typeof data.theme === 'string') {
    state.settings = data;
    const theme = await migrateLegacyThemeToServer(data.theme);
    applyTheme(theme);
  } else {
    applyTheme(state.themeMode || 'dark');
  }
  renderSettingsUi();
  return state.settings;
}

async function refreshSettings() {
  const data = await getJson('/api/settings');
  if (data && typeof data === 'object' && typeof data.theme === 'string') {
    state.settings = data;
    applyTheme(data.theme);
  }
  renderSettingsUi();
  return state.settings;
}

async function setThemeMode(value) {
  if (!THEME_MODES.includes(value)) return;
  const prev = state.settings?.theme || state.themeMode || 'dark';
  setSettingsError('');
  applyTheme(value);
  if (state.settings) state.settings.theme = value;
  if (prev === value) return;
  const res = await apiJson('/api/settings', { method: 'PATCH', body: { theme: value } });
  if (res.status === 0) {
    applyTheme(prev);
    if (state.settings) state.settings.theme = prev;
    setSettingsError('Could not reach the local service; theme was not saved. Next: make sure LOOM is still running and retry.');
    return;
  }
  if (!res.ok) {
    applyTheme(prev);
    if (state.settings) state.settings.theme = prev;
    setSettingsError('Failed to save theme: ' + (res.data?.error || 'the local service returned an error.'));
    return;
  }
  if (res.data && typeof res.data === 'object') {
    state.settings = { ...(state.settings || {}), ...res.data };
  }
  renderSettingsUi();
}

async function updateSettingsFields(patch) {
  setSettingsError('');
  const prev = state.settings ? { ...state.settings } : null;
  const res = await apiJson('/api/settings', { method: 'PATCH', body: patch });
  if (res.status === 0) {
    if (prev) state.settings = prev;
    renderSettingsUi();
    setSettingsError('Could not reach the local service; settings were not saved. Next: make sure LOOM is still running and retry.');
    return false;
  }
  if (!res.ok) {
    if (prev) state.settings = prev;
    renderSettingsUi();
    setSettingsError('Settings were not saved: ' + (res.data?.error || 'invalid parameters.'));
    return false;
  }
  state.settings = { ...(state.settings || {}), ...(res.data && typeof res.data === 'object' ? res.data : {}) };
  if (res.data?.theme) applyTheme(res.data.theme);
  renderSettingsUi();
  return true;
}

async function onDefaultAgentChange() {
  if (!els.settingsDefaultAgent) return;
  const agentId = els.settingsDefaultAgent.value;
  const agent = agentById(agentId);
  const defaultModel = agent ? normalizeModelValue(agentDefaultModel(agent)) : null;
  const prev = state.settings ? { ...state.settings } : null;
  if (state.settings) {
    state.settings.defaultAgent = agentId;
    state.settings.defaultModel = defaultModel;
  }
  renderSettingsUi();
  const ok = await updateSettingsFields({ defaultAgent: agentId, defaultModel });
  if (!ok && prev) {
    state.settings = prev;
    renderSettingsUi();
  }
}

async function onDefaultModelChange() {
  if (!els.settingsDefaultModel) return;
  const raw = els.settingsDefaultModel.value;
  const value = raw === '' ? null : raw;
  const ok = await updateSettingsFields({ defaultModel: value });
  if (!ok) renderSettingsUi();
}

function openSettingsDialog(trigger = null) {
  if (!els.settingsDialog) return;
  state.settingsTrigger = trigger || document.activeElement;
  setSettingsError('');
  setSettingsDataNote('');
  if (els.settingsDialog.open) return;
  if (typeof els.settingsDialog.showModal === 'function') els.settingsDialog.showModal();
  else els.settingsDialog.setAttribute('open', '');
  renderSettingsUi();
  refreshSettings().then(() => {
    try {
      els.themeOptions?.querySelector('.is-selected')?.focus();
    } catch {
      /* ignore */
    }
  });
}

function closeSettingsDialog() {
  if (!els.settingsDialog) return;
  if (els.settingsDialog.open) els.settingsDialog.close();
}

function onSettingsClosed() {
  setSettingsError('');
  setSettingsDataNote('');
  const t = state.settingsTrigger;
  state.settingsTrigger = null;
  if (t && t !== document.body && typeof t.focus === 'function' && document.contains(t)) {
    try {
      t.focus();
    } catch {
      /* ignore */
    }
  }
}

async function openDataDir() {
  setSettingsDataNote('');
  const res = await apiJson('/api/settings/open-data-dir', { method: 'POST', body: {} });
  if (res.status === 0) {
    setSettingsDataNote('Could not reach the local service. Next: make sure LOOM is still running and retry.');
    return;
  }
  if (!res.ok) {
    setSettingsDataNote(
      `Could not open the data directory: ${res.data?.error || 'not allowed by the system'}. Next: click "Copy" to get the path and open it manually.`,
    );
    return;
  }
  setSettingsDataNote('Opened the data directory in the file manager.');
}

/* ---------- Running section: active runs across projects (issue #8 slice 1) ---------- */

function runningActivityText(run) {
  const summary =
    run && run.lastActivity && typeof run.lastActivity.summary === 'string' ? run.lastActivity.summary.trim() : '';
  return clip(summary || 'Working…', 80);
}

function runningModelLabel(agentId, model) {
  const raw = normalizeModelValue(model);
  if (!raw) return 'Default';
  const agent = agentById(agentId);
  const match = agentModels(agent).find((m) => m && m.value === raw);
  // Keep the second meta line within the 272px sidebar: shorten the model
  // name (full text stays in the row/agent tooltips).
  return clip((match && match.displayName) || raw, 18);
}

function runningModelFullLabel(agentId, model) {
  const raw = normalizeModelValue(model);
  if (!raw) return 'Default';
  const agent = agentById(agentId);
  const match = agentModels(agent).find((m) => m && m.value === raw);
  return clip((match && match.displayName) || raw, 80);
}

function runningAgentModelLabel(run) {
  const agentLabel = (run && run.agentDisplayName) || agentName(run && run.agentId) || (run && run.agentId) || 'Agent';
  return `${agentLabel} · ${runningModelLabel(run && run.agentId, run && run.model)}`;
}

function runningAgentModelTooltip(run) {
  const agentLabel = (run && run.agentDisplayName) || agentName(run && run.agentId) || (run && run.agentId) || 'Agent';
  return `${agentLabel} · ${runningModelFullLabel(run && run.agentId, run && run.model)}`;
}

function runningProjectLabel(run) {
  if (run && typeof run.projectName === 'string' && run.projectName.trim()) return run.projectName.trim();
  if (run && run.projectId) return 'Project';
  return 'Unassigned';
}

function runningElapsedText(startedAt) {
  const ms = Date.parse(startedAt || '');
  if (!Number.isFinite(ms)) return '0:00';
  return formatClock(Math.max(0, Date.now() - ms));
}

function sortActiveRuns(runs) {
  return [...runs].sort((a, b) => {
    const ta = typeof a?.startedAt === 'string' ? a.startedAt : '';
    const tb = typeof b?.startedAt === 'string' ? b.startedAt : '';
    if (ta !== tb) return ta < tb ? -1 : 1;
    return String(a?.runId ?? '').localeCompare(String(b?.runId ?? ''));
  });
}

function applyActiveRuns(runs) {
  const list = sortActiveRuns(
    Array.isArray(runs) ? runs.filter((r) => r && typeof r === 'object' && typeof r.runId === 'string') : [],
  );
  const sig = JSON.stringify(list);
  if (sig === state.activeRunsSignature) return;
  state.activeRunsSignature = sig;
  state.activeRuns = list;
  renderRunningSection();
  updateRailState();
}

function renderRunningSection() {
  if (!els.runningSection || !els.runningList) return;
  const runs = state.activeRuns;
  if (!runs.length) {
    els.runningSection.hidden = true;
    els.runningList.replaceChildren();
    // Reset ARIA/title state so a hidden section never keeps the previous
    // "Running, N sessions" label for screen readers or tooltips.
    els.runningSection.setAttribute('aria-label', 'Running sessions');
    els.runningList.removeAttribute('aria-label');
    if (els.runningHeading) {
      els.runningHeading.removeAttribute('title');
      els.runningHeading.removeAttribute('aria-label');
    }
    if (els.runningCount) {
      els.runningCount.textContent = '';
      els.runningCount.setAttribute('aria-label', 'Running sessions');
      els.runningCount.removeAttribute('title');
    }
    stopRunningElapsedTimer();
    return;
  }
  els.runningSection.hidden = false;
  const count = runs.length;
  const label = `Running, ${count} ${count === 1 ? 'session' : 'sessions'}`;
  if (els.runningCount) {
    els.runningCount.textContent = String(count);
    els.runningCount.setAttribute('aria-label', label);
  }
  els.runningSection.setAttribute('aria-label', label);
  if (els.runningHeading) els.runningHeading.title = label;

  const fragment = document.createDocumentFragment();
  for (const run of runs) {
    const li = make('li', 'running-item');
    const row = make('button', 'running-row');
    row.type = 'button';
    row.dataset.runId = run.runId;
    if (run.sessionId) row.dataset.sessionId = run.sessionId;
    if (run.projectId) row.dataset.projectId = run.projectId;

    const spinner = make('span', 'running-spinner');
    spinner.setAttribute('aria-hidden', 'true');
    row.appendChild(spinner);

    const body = make('span', 'running-body');
    const titleText =
      typeof run.sessionTitle === 'string' && run.sessionTitle.trim() ? run.sessionTitle.trim() : 'Untitled session';
    const top = make('span', 'running-top');
    const title = make('span', 'running-title', titleText);
    title.title = titleText;
    const elapsed = make('span', 'running-elapsed', runningElapsedText(run.startedAt));
    top.appendChild(title);
    top.appendChild(elapsed);
    body.appendChild(top);

    const meta = make('span', 'running-meta');
    const projectText = runningProjectLabel(run);
    const agentText = runningAgentModelLabel(run);
    const agentTooltip = runningAgentModelTooltip(run);
    const activityText = runningActivityText(run);
    const project = make('span', 'running-project', projectText);
    project.title = projectText;
    const agent = make('span', 'running-agent', agentText);
    agent.title = agentTooltip;
    const activity = make('span', 'running-activity', activityText);
    activity.title = activityText;
    const sep = () => make('span', 'running-sep', '·');
    for (const part of [project, sep(), agent, sep(), activity]) meta.appendChild(part);
    body.appendChild(meta);
    row.appendChild(body);

    row.title = `${titleText} — ${runningProjectLabel(run)} · ${agentTooltip} · ${runningActivityText(run)}`;
    row.addEventListener('click', () => openActiveRun(run));
    li.appendChild(row);
    fragment.appendChild(li);
  }
  els.runningList.replaceChildren(fragment);
  ensureRunningElapsedTimer();
}

function openActiveRun(run) {
  if (!run || typeof run !== 'object') return;
  if (typeof run.sessionId === 'string' && /^ses_[A-Za-z0-9_-]+$/.test(run.sessionId)) {
    // Same path as the project tree: fetches the session even if it is not in the current DOM.
    openSession(run.sessionId);
    return;
  }
  if (typeof run.runId === 'string' && /^[A-Za-z0-9_-]+$/.test(run.runId)) {
    openRun(run.runId, null, {});
    return;
  }
  if (typeof run.projectId === 'string' && state.projects.some((p) => p.id === run.projectId)) {
    selectProject(run.projectId, { show: true, toggle: false });
  }
}

function updateRunningElapsed() {
  if (!els.runningList) return;
  const byId = new Map(state.activeRuns.map((r) => [r.runId, r]));
  for (const row of els.runningList.querySelectorAll('.running-row')) {
    const run = byId.get(row.dataset.runId);
    if (!run) continue;
    const el = row.querySelector('.running-elapsed');
    if (el) el.textContent = runningElapsedText(run.startedAt);
  }
}

function ensureRunningElapsedTimer() {
  if (state.runningElapsedTimer) return;
  state.runningElapsedTimer = setInterval(updateRunningElapsed, 1000);
}

function stopRunningElapsedTimer() {
  if (state.runningElapsedTimer) {
    clearInterval(state.runningElapsedTimer);
    state.runningElapsedTimer = null;
  }
}

async function fetchActiveRuns() {
  const data = await getJson('/api/active-runs');
  if (data && Array.isArray(data.runs)) applyActiveRuns(data.runs);
}

function startActiveRunsPolling() {
  if (state.activeRunsPollTimer) return;
  state.activeRunsPollTimer = setInterval(() => {
    if (document.hidden) return;
    fetchActiveRuns().catch(() => {});
  }, 2000);
}

function stopActiveRunsPolling() {
  if (state.activeRunsPollTimer) {
    clearInterval(state.activeRunsPollTimer);
    state.activeRunsPollTimer = null;
  }
}

function startActiveRunsStream() {
  fetchActiveRuns().catch(() => {});
  if (typeof EventSource !== 'function') {
    startActiveRunsPolling();
    return;
  }
  let es;
  try {
    es = new EventSource('/api/active-runs/events');
  } catch {
    startActiveRunsPolling();
    return;
  }
  state.activeRunsSource = es;
  es.addEventListener('snapshot', (event) => {
    let data;
    try {
      data = JSON.parse(event.data);
    } catch {
      return;
    }
    if (data && Array.isArray(data.runs)) applyActiveRuns(data.runs);
  });
  es.onopen = () => {
    state.activeRunsSseOpen = true;
    stopActiveRunsPolling();
  };
  es.onerror = () => {
    state.activeRunsSseOpen = false;
    startActiveRunsPolling();
  };
}

function wireRunningListKeyboard() {
  if (!els.runningList) return;
  els.runningList.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const rows = [...els.runningList.querySelectorAll('.running-row')];
    const idx = rows.indexOf(document.activeElement);
    if (idx === -1) return;
    event.preventDefault();
    const next = event.key === 'ArrowDown' ? Math.min(rows.length - 1, idx + 1) : Math.max(0, idx - 1);
    const target = rows[next];
    if (target && typeof target.focus === 'function') target.focus();
  });
}

/* ---------- rail, sidebar collapse/search and board view (issue #8 slice 3) ---------- */

function updateRailState() {
  const inBoard = state.view === 'board';
  if (els.railSessions) {
    els.railSessions.classList.toggle('is-active', !inBoard);
    if (inBoard) els.railSessions.removeAttribute('aria-current');
    else els.railSessions.setAttribute('aria-current', 'page');
  }
  if (els.railBoard) {
    els.railBoard.classList.toggle('is-active', inBoard);
    if (inBoard) els.railBoard.setAttribute('aria-current', 'page');
    else els.railBoard.removeAttribute('aria-current');
  }
  if (els.railRunning) {
    const count = Array.isArray(state.activeRuns) ? state.activeRuns.length : 0;
    els.railRunning.hidden = count === 0;
    const label = `Running, ${count} ${count === 1 ? 'session' : 'sessions'}`;
    els.railRunning.setAttribute('aria-label', label);
    els.railRunning.title = label;
    if (els.railRunningCount) els.railRunningCount.textContent = count > 0 ? String(count) : '';
  }
}

function applySidebarCollapsed(collapsed, { persist = true } = {}) {
  state.sidebarCollapsed = Boolean(collapsed);
  if (els.shell) els.shell.classList.toggle('is-sidebar-collapsed', state.sidebarCollapsed);
  if (els.sidebar) els.sidebar.hidden = state.sidebarCollapsed;
  if (els.sidebarToggle) {
    const label = state.sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar';
    els.sidebarToggle.setAttribute('aria-expanded', String(!state.sidebarCollapsed));
    els.sidebarToggle.setAttribute('aria-label', label);
    els.sidebarToggle.title = label;
    els.sidebarToggle.classList.toggle('is-active', state.sidebarCollapsed);
  }
  if (persist) saveSidebarCollapsed(window.localStorage, state.sidebarCollapsed);
  rpApplyLayout();
}

function expandSidebar() {
  if (state.sidebarCollapsed) applySidebarCollapsed(false);
}

function jumpToRunningSection() {
  if (state.view === 'board') showSessionsView();
  expandSidebar();
  if (els.runningSection && !els.runningSection.hidden) {
    try {
      els.runningSection.scrollIntoView({ block: 'nearest' });
    } catch {
      /* ignore */
    }
    const first = els.runningList?.querySelector('.running-row');
    if (first && typeof first.focus === 'function') {
      try {
        first.focus();
      } catch {
        /* ignore */
      }
    }
  }
}

function showSessionsView() {
  if (state.view !== 'board') return;
  const target =
    state.workspaceView && state.workspaceView !== 'board'
      ? state.workspaceView
      : state.selectedSessionId
        ? 'session'
        : state.projects.length
          ? 'project'
          : 'no-project';
  if (target === 'session') {
    if (state.currentSession && state.selectedSessionId && state.currentSession.id === state.selectedSessionId) {
      setView('session');
      try {
        history.replaceState(null, '', `#session/${state.selectedSessionId}`);
      } catch {
        /* ignore */
      }
    } else if (state.selectedSessionId) {
      openSession(state.selectedSessionId);
    } else {
      pickInitialProject();
    }
    return;
  }
  if (target === 'project' || target === 'new-session' || target === 'unassigned' || target === 'no-project' || target === 'run') {
    setView(target);
    return;
  }
  pickInitialProject();
}

function enterBoardView() {
  if (state.view === 'board') return;
  setView('board');
  try {
    history.replaceState(null, '', '#board');
  } catch {
    /* ignore */
  }
}

/* ---------- sidebar minimal search (client-side) ---------- */

function sidebarSessionMatches(session, project, query) {
  return matchesQuery(
    {
      title: session?.title,
      projectName: project?.name || project?.dir,
      agentDisplayName: agentName(session?.agent),
      agentId: session?.agent,
    },
    query,
  );
}

function sidebarProjectMatches(project, query) {
  const name = project?.name || project?.dir || '';
  return matchesQuery({ title: name, projectName: name }, query);
}

function renderSidebarSearchControls() {
  const q = state.sidebarQuery || '';
  if (els.sidebarSearch && els.sidebarSearch.value !== q) els.sidebarSearch.value = q;
  if (els.sidebarSearchClear) els.sidebarSearchClear.hidden = q.length === 0;
}

function setSidebarQuery(value) {
  state.sidebarQuery = String(value ?? '');
  renderSidebarSearchControls();
  renderProjectTree();
}

function clearSidebarSearch({ focus = true } = {}) {
  state.sidebarQuery = '';
  renderSidebarSearchControls();
  renderProjectTree();
  if (focus && els.sidebarSearch) {
    try {
      els.sidebarSearch.focus();
    } catch {
      /* ignore */
    }
  }
}

/* ---------- board view (Jira-style session board) ---------- */

function boardModelLabel(card) {
  if (!card) return 'Default';
  const raw = normalizeModelValue(card.model);
  if (!raw) return 'Default';
  const agent = agentById(card.agentId);
  return modelDisplayName(agent, raw);
}

function syncBoardProjectFilterOptions() {
  if (!els.boardProjectFilter) return;
  const projects = Array.isArray(state.projects) ? state.projects : [];
  if (state.board.projectFilter !== 'all' && !projects.some((p) => p.id === state.board.projectFilter)) {
    state.board.projectFilter = 'all';
    saveBoardPrefs(window.localStorage, { projectFilter: state.board.projectFilter, sort: state.board.sort });
  }
  const sig = `${projects.map((p) => `${p.id}:${p.name || p.dir}`).join('|')}|${state.board.projectFilter}`;
  if (els.boardProjectFilter.dataset.sig === sig) return;
  els.boardProjectFilter.dataset.sig = sig;
  els.boardProjectFilter.replaceChildren();
  const all = make('option', '', BOARD_COPY.allProjects);
  all.value = 'all';
  els.boardProjectFilter.appendChild(all);
  for (const project of projects) {
    const opt = make('option', '', project.name || project.dir);
    opt.value = project.id;
    els.boardProjectFilter.appendChild(opt);
  }
  els.boardProjectFilter.value = state.board.projectFilter;
}

function syncBoardControls() {
  syncBoardProjectFilterOptions();
  if (els.boardProjectFilter && els.boardProjectFilter.value !== state.board.projectFilter) {
    els.boardProjectFilter.value = state.board.projectFilter;
  }
  if (els.boardSort && els.boardSort.value !== state.board.sort) els.boardSort.value = state.board.sort;
  if (els.boardSearch && els.boardSearch.value !== state.board.query) els.boardSearch.value = state.board.query;
  if (els.boardSearchClear) els.boardSearchClear.hidden = state.board.query.length === 0;
  if (els.sidebarSearch && els.sidebarSearch.value !== state.sidebarQuery) els.sidebarSearch.value = state.sidebarQuery;
  if (els.sidebarSearchClear) els.sidebarSearchClear.hidden = state.sidebarQuery.length === 0;
}

function setBoardStatus(text, tone = 'info') {
  if (!els.boardStatus) return;
  if (state.board.statusTimer) {
    clearTimeout(state.board.statusTimer);
    state.board.statusTimer = null;
  }
  const message = text || '';
  els.boardStatus.textContent = message;
  els.boardStatus.hidden = message.length === 0;
  els.boardStatus.classList.toggle('is-error', tone === 'error');
  els.boardStatus.classList.toggle('is-success', tone === 'success');
  if (message && tone !== 'error') {
    state.board.statusTimer = setTimeout(() => {
      if (els.boardStatus) {
        els.boardStatus.hidden = true;
        els.boardStatus.textContent = '';
      }
      state.board.statusTimer = null;
    }, 6000);
  }
}

function openBoardCard(sessionId, { diff = false } = {}) {
  if (typeof sessionId !== 'string' || !/^ses_[A-Za-z0-9_-]+$/.test(sessionId)) return;
  closeBoardConfirm();
  const opening = openSession(sessionId);
  if (diff) {
    Promise.resolve(opening).then(() => {
      if (state.currentSession && state.currentSession.id === sessionId) {
        rpOpenDiff({ scope: 'session', runId: null });
      }
    });
  }
}

function closeBoardConfirm() {
  state.board.pendingAction = null;
  if (els.boardConfirmDialog && els.boardConfirmDialog.open) els.boardConfirmDialog.close();
}

function openBoardConfirm(pending) {
  if (!els.boardConfirmDialog || !pending) return;
  state.board.pendingAction = pending;
  let title = BOARD_COPY.closeConfirmTitle;
  let message = BOARD_COPY.closeConfirm;
  let okLabel = BOARD_COPY.close;
  if (pending.type === 'stop') {
    title = BOARD_COPY.stopConfirmTitle;
    message = BOARD_COPY.stopConfirm;
    okLabel = BOARD_COPY.stop;
  } else if (pending.type === 'close' && pending.stop) {
    title = BOARD_COPY.stopAndCloseConfirmTitle;
    message = BOARD_COPY.stopAndCloseConfirm;
    okLabel = BOARD_COPY.stopAndClose;
  }
  if (els.boardConfirmTitle) els.boardConfirmTitle.textContent = title;
  if (els.boardConfirmMessage) els.boardConfirmMessage.textContent = message;
  if (els.boardConfirmOk) {
    const label = els.boardConfirmOk.querySelector('.btn-label');
    if (label) label.textContent = okLabel;
    else els.boardConfirmOk.textContent = okLabel;
  }
  if (els.boardConfirmDialog.open) return;
  if (typeof els.boardConfirmDialog.showModal === 'function') els.boardConfirmDialog.showModal();
  else els.boardConfirmDialog.setAttribute('open', '');
  try {
    els.boardConfirmCancel?.focus();
  } catch {
    /* ignore */
  }
}

async function runBoardAction(pending) {
  if (!pending || state.board.actionBusy) return;
  state.board.actionBusy = true;
  try {
    let res;
    if (pending.type === 'close') {
      res = await apiJson(`/api/sessions/${encodeURIComponent(pending.sessionId)}/close`, {
        method: 'POST',
        body: pending.stop ? { stop: true } : {},
      });
      if (res.ok) setBoardStatus(pending.stop ? BOARD_COPY.stoppedAndClosedStatus : BOARD_COPY.closedStatus, 'success');
    } else if (pending.type === 'reopen') {
      res = await apiJson(`/api/sessions/${encodeURIComponent(pending.sessionId)}/reopen`, { method: 'POST', body: {} });
      if (res.ok) setBoardStatus(BOARD_COPY.reopenedStatus, 'success');
    } else if (pending.type === 'stop') {
      const runId =
        pending.activeRunId ||
        state.board.cards.find((c) => c && c.sessionId === pending.sessionId)?.active?.runId ||
        null;
      if (!runId) {
        setBoardStatus(BOARD_COPY.failed, 'error');
        return;
      }
      res = await apiJson(`/api/runs/${encodeURIComponent(runId)}/cancel`, { method: 'POST', body: {} });
      if (res.ok) setBoardStatus(BOARD_COPY.stoppedStatus, 'success');
    } else {
      return;
    }
    if (!res) return;
    if (!res.ok) {
      if (res.status === 409 && res.data?.code === 'SESSION_RUNNING') {
        setBoardStatus(BOARD_COPY.stillRunning, 'error');
        refreshBoard({ force: true }).catch(() => {});
        return;
      }
      if (res.status === 404) {
        setBoardStatus(BOARD_COPY.notFound, 'error');
        refreshBoard({ force: true }).catch(() => {});
        return;
      }
      setBoardStatus(res.status === 0 ? BOARD_COPY.unreachable : BOARD_COPY.failed, 'error');
      return;
    }
    await refreshBoard({ force: true });
    state.sidebarSignature = '';
    refreshSidebarSessions({ force: true }).catch(() => {});
    if (state.currentSession && state.currentSession.id === pending.sessionId) {
      const data = await getJson(`/api/sessions/${encodeURIComponent(pending.sessionId)}`);
      if (data && state.currentSession && state.currentSession.id === pending.sessionId) {
        state.currentSession.closedAt = data.closedAt ?? null;
        state.currentSession.running = Boolean(data.running);
        state.currentSession.activeRunId = data.activeRunId ?? null;
        renderSessionHeader();
      }
    }
  } finally {
    state.board.actionBusy = false;
  }
}

function onBoardCardAction(action, sessionId) {
  const card = state.board.cards.find((c) => c && c.sessionId === sessionId);
  if (!card) return;
  if (action === 'open') return openBoardCard(sessionId);
  if (action === 'diff') return openBoardCard(sessionId, { diff: true });
  if (action === 'stop') {
    return openBoardConfirm({
      type: 'stop',
      sessionId,
      title: cardTitle(card),
      activeRunId: card.active?.runId || null,
    });
  }
  if (action === 'close') {
    return openBoardConfirm({ type: 'close', sessionId, title: cardTitle(card), stop: card.state === 'active' });
  }
  if (action === 'reopen') {
    return void runBoardAction({ type: 'reopen', sessionId, title: cardTitle(card) });
  }
}

function positionBoardMenu(menu) {
  const panel = menu?.querySelector('.menu-panel');
  const summary = menu?.querySelector('summary');
  if (!panel || !summary || !menu.open) return;
  panel.style.position = 'fixed';
  panel.style.right = 'auto';
  panel.style.left = '0px';
  panel.style.top = '0px';
  const r = summary.getBoundingClientRect();
  const pr = panel.getBoundingClientRect();
  const left = Math.max(8, Math.min(r.right - pr.width, window.innerWidth - pr.width - 8));
  let top = r.bottom + 6;
  if (top + pr.height > window.innerHeight - 8) top = Math.max(8, r.top - pr.height - 6);
  panel.style.left = `${Math.round(left)}px`;
  panel.style.top = `${Math.round(top)}px`;
}

function boardCardElement(card) {
  const title = cardTitle(card);
  const badge = badgeForCard(card);
  const project = cardProjectName(card);
  const modelLabel = boardModelLabel(card);
  const article = make('article', `board-card board-card-${card.state}`);
  article.dataset.sessionId = card.sessionId;
  article.dataset.state = card.state;
  article.dataset.badge = badge.key;
  if (card.projectId) article.dataset.projectId = card.projectId;

  const openBtn = make('button', 'board-card-open');
  openBtn.type = 'button';
  openBtn.setAttribute('aria-label', `Open session: ${title} — ${badge.label}`);

  const top = make('span', 'board-card-top');
  const titleEl = make('span', 'board-card-title', title);
  titleEl.title = title;
  const badgeEl = make('span', `board-badge tone-${badge.tone}`, badge.label);
  badgeEl.dataset.badge = badge.key;
  if (badge.key === 'running') badgeEl.prepend(make('span', 'board-badge-dot'));
  top.append(titleEl, badgeEl);
  openBtn.appendChild(top);

  const meta = make('span', 'board-card-meta');
  meta.textContent = `${project} · ${cardAgentModel(card, modelLabel)}`;
  meta.title = `${project} · ${cardAgentModel(card, card.model || 'Default')}`;
  openBtn.appendChild(meta);

  const stats = make('span', 'board-card-stats');
  const ts = lastActivityTs(card);
  const rel = make('span', 'board-card-rel', formatRelativeTime(ts));
  if (ts) rel.dataset.relTs = ts;
  rel.title = ts || '';
  const elapsedText = card.state === 'idle' && !card.turnCount ? '—' : formatElapsed(card.elapsedMs);
  const elapsed = make('span', 'board-card-elapsed', elapsedText);
  elapsed.title = 'Cumulative elapsed across finished turns';
  const tokens = make('span', 'board-card-tokens', formatCumulativeTokens(card.cumulativeTokens));
  tokens.title = card.cumulativeTokens ? BOARD_COPY.cumulativeTokensNote : BOARD_COPY.cumulativeEmptyNote;
  stats.append(rel, make('span', 'board-card-sep', '·'), elapsed, make('span', 'board-card-sep', '·'), tokens);
  openBtn.appendChild(stats);

  if (card.state === 'active' && card.active) {
    const activity =
      card.active.currentActivity && typeof card.active.currentActivity.summary === 'string'
        ? card.active.currentActivity.summary
        : 'Working…';
    const activeRow = make('span', 'board-card-active-row');
    const dot = make('span', 'board-active-dot');
    dot.setAttribute('aria-hidden', 'true');
    const act = make('span', 'board-card-current', activity);
    act.title = activity;
    const live = make('span', 'board-live-elapsed', formatLiveElapsed(card.active.startedAt));
    if (card.active.startedAt) live.dataset.liveStartedAt = card.active.startedAt;
    live.setAttribute('aria-label', `Running for ${formatLiveElapsed(card.active.startedAt)}`);
    activeRow.append(dot, act, live);
    openBtn.appendChild(activeRow);
    const ctx = formatContextEstimate(card.active.lastRequestContextTokens);
    if (ctx) {
      const ctxEl = make('span', 'board-card-context', ctx);
      ctxEl.title = BOARD_COPY.contextEstimateNote;
      ctxEl.setAttribute('aria-label', `${ctx}. ${BOARD_COPY.contextEstimateNote}`);
      openBtn.appendChild(ctxEl);
    }
  }
  article.appendChild(openBtn);

  const menu = make('details', 'menu board-card-menu');
  const summary = make('summary', 'icon-btn sm board-card-menu-btn');
  summary.setAttribute('aria-label', `${BOARD_COPY.actions}: ${title}`);
  summary.title = BOARD_COPY.actions;
  summary.appendChild(icon('more-horizontal'));
  menu.appendChild(summary);
  const panel = make('div', 'menu-panel board-menu-panel');
  const addItem = (action, label, { danger = false } = {}) => {
    const btn = make('button', `menu-item ghost sm${danger ? ' danger' : ''}`, label);
    btn.type = 'button';
    btn.dataset.boardAction = action;
    panel.appendChild(btn);
  };
  addItem('open', BOARD_COPY.open);
  addItem('diff', BOARD_COPY.viewDiff);
  if (card.state === 'active') {
    addItem('stop', BOARD_COPY.stop, { danger: true });
    addItem('close', BOARD_COPY.stopAndClose, { danger: true });
  } else if (card.state === 'closed') {
    addItem('reopen', BOARD_COPY.reopen);
  } else {
    addItem('close', BOARD_COPY.close);
  }
  menu.appendChild(panel);
  menu.addEventListener('toggle', () => {
    if (menu.open) positionBoardMenu(menu);
  });
  article.appendChild(menu);
  return article;
}

function renderBoardColumnsDom(built) {
  const root = els.boardColumns;
  if (!root) return;
  root.replaceChildren();
  if (!state.board.loaded) {
    root.classList.add('is-empty');
    root.appendChild(
      makeStateBlock({ kind: 'loading', iconName: 'board', title: 'Loading board…', text: 'Reading sessions…' }),
    );
    return;
  }
  if (state.board.error && !state.board.cards.length) {
    root.classList.add('is-empty');
    root.appendChild(
      makeStateBlock({
        kind: 'error',
        iconName: 'alert-triangle',
        title: 'Could not load the board',
        text: state.board.error,
        action: { label: 'Retry', primary: false, icon: 'refresh', onClick: () => refreshBoard({ force: true }) },
      }),
    );
    return;
  }
  if (built.total === 0) {
    root.classList.add('is-empty');
    root.appendChild(
      makeStateBlock({ kind: 'empty', iconName: 'board', title: 'No sessions yet', text: BOARD_COPY.empty }),
    );
    return;
  }
  if (built.visibleCount === 0) {
    root.classList.add('is-empty');
    root.appendChild(
      makeStateBlock({
        kind: 'empty',
        iconName: 'search',
        title: 'No sessions match',
        text: BOARD_COPY.emptyFiltered,
        action: { label: 'Clear search and filters', primary: false, icon: 'x', onClick: clearBoardFilters },
      }),
    );
    return;
  }
  root.classList.remove('is-empty');
  for (const col of built.columns) {
    const section = make('section', `board-column board-column-${col.key}`);
    section.dataset.column = col.key;
    section.setAttribute('aria-labelledby', `board-col-${col.key}`);
    const head = make('header', 'board-column-head');
    const heading = make('h3', 'board-column-title', col.label);
    heading.id = `board-col-${col.key}`;
    const count = make('span', 'board-column-count', String(col.count));
    count.setAttribute('aria-label', `${col.count} ${col.count === 1 ? 'session' : 'sessions'}`);
    head.append(heading, count);
    section.appendChild(head);
    const body = make('div', 'board-column-body');
    if (!col.cards.length) {
      body.appendChild(make('p', 'board-column-empty', col.emptyText));
    } else {
      for (const card of col.cards) body.appendChild(boardCardElement(card));
    }
    section.appendChild(body);
    root.appendChild(section);
  }
}

function renderBoard({ rebuild = true } = {}) {
  syncBoardControls();
  const built = buildBoardColumns(state.board.cards, {
    query: state.board.query,
    projectFilter: state.board.projectFilter,
    sort: state.board.sort,
  });
  if (els.boardActiveCount) {
    const activeCount = built.columns[0] ? built.columns[0].count : 0;
    els.boardActiveCount.textContent = `${activeCount} active`;
  }
  if (rebuild) renderBoardColumnsDom(built);
  return built;
}

function clearBoardFilters() {
  state.board.query = '';
  state.board.projectFilter = 'all';
  saveBoardPrefs(window.localStorage, { projectFilter: state.board.projectFilter, sort: state.board.sort });
  renderBoard({ rebuild: true });
}

async function fetchBoardSnapshot() {
  if (state.board.inFlight) return state.board.inFlight;
  const task = (async () => {
    try {
      const res = await fetch('/api/board');
      const data = res.ok ? await res.json().catch(() => null) : null;
      if (!data || !Array.isArray(data.cards)) {
        state.board.error = BOARD_COPY.failed;
        if (!state.board.cards.length) renderBoard({ rebuild: true });
        else setBoardStatus(BOARD_COPY.failed, 'error');
        return;
      }
      state.board.error = null;
      state.board.loaded = true;
      const sig = JSON.stringify(data.cards);
      if (sig !== state.board.signature) {
        state.board.signature = sig;
        state.board.cards = data.cards;
        renderBoard({ rebuild: true });
      } else {
        renderBoard({ rebuild: false });
      }
    } catch {
      state.board.error = BOARD_COPY.unreachable;
      if (!state.board.cards.length) renderBoard({ rebuild: true });
      else setBoardStatus(BOARD_COPY.unreachable, 'error');
    } finally {
      state.board.inFlight = null;
    }
  })();
  state.board.inFlight = task;
  return task;
}

async function refreshBoard({ force = false } = {}) {
  if (force) state.board.signature = '';
  if (!state.board.loaded) renderBoard({ rebuild: true });
  await fetchBoardSnapshot();
}

function tickBoardClocks() {
  if (state.view !== 'board') return;
  const now = Date.now();
  for (const el of document.querySelectorAll('#board-columns [data-live-started-at]')) {
    const text = formatLiveElapsed(el.dataset.liveStartedAt, now);
    if (el.textContent !== text) el.textContent = text;
    el.setAttribute('aria-label', `Running for ${text}`);
  }
  for (const el of document.querySelectorAll('#board-columns [data-rel-ts]')) {
    const text = formatRelativeTime(el.dataset.relTs, now);
    if (el.textContent !== text) el.textContent = text;
  }
}

function startBoardPolling() {
  if (state.board.pollTimer) return;
  state.board.pollTimer = setInterval(() => {
    if (document.hidden || state.view !== 'board') return;
    fetchBoardSnapshot().catch(() => {});
  }, 2000);
  if (!state.board.clockTimer) state.board.clockTimer = setInterval(tickBoardClocks, 1000);
}

function stopBoardPolling() {
  if (state.board.pollTimer) {
    clearInterval(state.board.pollTimer);
    state.board.pollTimer = null;
  }
  if (state.board.clockTimer) {
    clearInterval(state.board.clockTimer);
    state.board.clockTimer = null;
  }
}

/* ---------- projects & sidebar tree ---------- */

async function loadProjects() {
  const data = await getJson('/api/projects');
  state.projects = Array.isArray(data?.projects) ? data.projects : [];
  if (state.selectedProjectId && !state.projects.some((p) => p.id === state.selectedProjectId)) {
    state.selectedProjectId = null;
  }
  await refreshSidebarSessions({ force: true });
}

function renderProjectTree() {
  els.projectList.replaceChildren();
  renderSidebarSearchControls();
  const query = state.sidebarQuery.trim();
  if (!state.projects.length) {
    const empty = document.createElement('li');
    empty.className = 'tree-empty-projects';
    const addBtn = make('button', 'tree-add-empty');
    addBtn.type = 'button';
    addBtn.title = 'Add project';
    addBtn.appendChild(icon('plus'));
    addBtn.appendChild(make('span', '', 'Add project'));
    addBtn.addEventListener('click', () => openAddProjectDialog(addBtn));
    empty.appendChild(addBtn);
    els.projectList.appendChild(empty);
    updateProjectEmptyState();
    return;
  }
  let visibleProjects = 0;
  for (const project of state.projects) {
    const allSessions = state.sessionsByProject[project.id] ?? [];
    // Closed sessions are hidden from the sidebar tree by default (D6); they
    // live in the board's Closed column and remain reopenable.
    const openSessions = allSessions.filter((s) => !s.closedAt);
    const projectHit = query ? sidebarProjectMatches(project, query) : false;
    let sessions = openSessions;
    if (query && !projectHit) {
      sessions = openSessions.filter((s) => sidebarSessionMatches(s, project, query));
      if (!sessions.length) continue;
    }
    visibleProjects += 1;
    const li = document.createElement('li');
    li.className = 'tree-project';

    const expanded = query ? true : state.expanded instanceof Set && state.expanded.has(project.id);
    const runningCount = sessions.filter((s) => s.running || s.lastStatus === 'running').length;

    const row = make('div', 'tree-project-row');
    const toggle = make('button', 'tree-toggle');
    toggle.type = 'button';
    toggle.appendChild(icon('chevron-right', 'tree-toggle-icon'));
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.setAttribute('aria-label', `${expanded ? 'Collapse' : 'Expand'} session list for ${project.name || project.dir}`);
    toggle.title = expanded ? 'Collapse session list' : 'Expand session list';
    toggle.addEventListener('click', (e) => {
      e.stopPropagation();
      if (query) return; // auto-expanded while filtering; clearing restores persisted state
      toggleProjectExpanded(project.id);
    });

    const main = make('button', 'tree-project-main');
    main.type = 'button';
    const isActiveProject = state.selectedProjectId === project.id && !state.unassignedActive && !state.selectedSessionId;
    if (isActiveProject) main.classList.add('active');
    main.title = `${project.name || project.dir}\n${project.dir}`;
    main.appendChild(icon(expanded ? 'folder-open' : 'folder', 'p-icon'));
    main.appendChild(make('span', 'p-name', project.name || project.dir));
    if (runningCount > 0) {
      const dot = make('span', 'tree-running-dot');
      dot.setAttribute('aria-label', `${runningCount} running session${runningCount === 1 ? '' : 's'}`);
      dot.title = `${runningCount} running session${runningCount === 1 ? '' : 's'}`;
      main.appendChild(dot);
    }
    main.addEventListener('click', () => selectProject(project.id, { toggle: true }));

    const addBtn = make('button', 'tree-new-session ghost sm');
    addBtn.type = 'button';
    addBtn.title = 'New session';
    addBtn.setAttribute('aria-label', `New session in ${project.name || project.dir}`);
    addBtn.appendChild(icon('message-square-plus'));
    addBtn.appendChild(make('span', 'btn-label', 'New session'));
    addBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      selectProject(project.id, { toggle: false, show: false });
      startNewSession('');
    });

    row.appendChild(toggle);
    row.appendChild(main);
    row.appendChild(addBtn);
    li.appendChild(row);

    const sub = make('ul', 'tree-sessions');
    sub.hidden = !expanded;
    if (expanded) {
      if (sessions.length === 0) {
        const empty = make('li', 'tree-empty');
        empty.appendChild(icon('message-square'));
        empty.appendChild(make('span', 'muted small', 'No sessions yet'));
        sub.appendChild(empty);
      }
      for (const session of sessions) {
        const sli = document.createElement('li');
        const btn = make('button', 'tree-session');
        btn.type = 'button';
        btn.dataset.sessionId = session.id;
        if (state.selectedSessionId === session.id && (state.view === 'session' || state.view === 'board')) {
          btn.classList.add('active');
        }
        const running = Boolean(session.running);
        const tone = statusTone(running ? 'running' : session.lastStatus);
        const dot = make('span', `status-dot ${tone}`);
        const label = statusLabel(running ? 'running' : session.lastStatus);
        dot.title = label;
        dot.setAttribute('aria-label', label);
        const textWrap = make('span', 'tree-session-body');
        const title = make('span', 'tree-session-title', session.title || 'Untitled session');
        title.title = session.title || '';
        const timeTxt = formatShortTime(session.updatedAt);
        const turns = session.turnCount ?? 0;
        const metaText = [`${turns} turn${turns === 1 ? '' : 's'}`, timeTxt].filter(Boolean).join(' · ');
        const meta = make('span', 'tree-session-meta', metaText);
        textWrap.appendChild(title);
        textWrap.appendChild(meta);
        btn.appendChild(dot);
        btn.appendChild(textWrap);
        btn.title = `${session.title || ''}\n${project.name || project.dir} · ${agentName(session.agent)} · ${label} · ${metaText}`;
        btn.addEventListener('click', () => openSession(session.id));
        sli.appendChild(btn);
        sub.appendChild(sli);
      }
    }
    li.appendChild(sub);
    els.projectList.appendChild(li);
  }
  if (query && visibleProjects === 0) {
    const empty = make('li', 'tree-search-empty');
    empty.appendChild(make('p', 'tree-search-empty-text', 'No projects or sessions match.'));
    const clear = make('button', 'ghost sm tree-search-clear', 'Clear filter');
    clear.type = 'button';
    clear.addEventListener('click', () => clearSidebarSearch({ focus: true }));
    empty.appendChild(clear);
    els.projectList.appendChild(empty);
  }
  updateProjectEmptyState();
}

function updateProjectEmptyState() {
  if (!els.projectEmptyState || !els.projectStartedState) return;
  const project = currentProject();
  if (!project || state.view !== 'project') return;
  const sessions = state.sessionsByProject[project.id];
  if (!Array.isArray(sessions)) return;
  const hasSessions = sessions.length > 0;
  els.projectEmptyState.hidden = hasSessions;
  els.projectStartedState.hidden = !hasSessions;
}

function toggleProjectExpanded(projectId, force) {
  if (!(state.expanded instanceof Set)) state.expanded = new Set();
  const next = force === undefined ? !state.expanded.has(projectId) : Boolean(force);
  if (next) state.expanded.add(projectId);
  else state.expanded.delete(projectId);
  saveExpandedProjects();
  renderProjectTree();
}

function expandProject(projectId) {
  if (!(state.expanded instanceof Set)) state.expanded = new Set();
  if (!state.expanded.has(projectId)) {
    state.expanded.add(projectId);
    saveExpandedProjects();
  }
}

async function refreshSidebarSessions({ force = false } = {}) {
  if (!state.projects.length) {
    state.sessionsByProject = {};
    state.sidebarSignature = '';
    if (force) renderProjectTree();
    return;
  }
  const results = await Promise.all(
    state.projects.map(async (project) => {
      const data = await getJson(`/api/projects/${encodeURIComponent(project.id)}/sessions`);
      return [project.id, Array.isArray(data?.sessions) ? data.sessions : state.sessionsByProject[project.id] ?? []];
    }),
  );
  const next = {};
  for (const [id, sessions] of results) next[id] = sessions;
  const sig = JSON.stringify(next);
  if (!force && sig === state.sidebarSignature) return;
  state.sidebarSignature = sig;
  state.sessionsByProject = next;
  renderProjectTree();
}

function scheduleSidebarRefresh(immediate = false) {
  if (state.sidebarRefreshQueued) return;
  state.sidebarRefreshQueued = true;
  const run = () => {
    state.sidebarRefreshQueued = false;
    refreshSidebarSessions({ force: true }).catch(() => {});
  };
  if (immediate) run();
  else setTimeout(run, 250);
}

function trapDialogFocus(dialog, event) {
  if (!dialog || event.key !== 'Tab') return;
  const focusables = [...dialog.querySelectorAll('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])')].filter(
    (el) => !el.disabled && el.getAttribute('aria-hidden') !== 'true' && el.getClientRects().length > 0,
  );
  if (focusables.length === 0) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  if (event.shiftKey) {
    if (active === first || !dialog.contains(active)) {
      event.preventDefault();
      last.focus();
    }
  } else if (active === last || !dialog.contains(active)) {
    event.preventDefault();
    first.focus();
  }
}

function openAddProjectDialog(trigger = null) {
  if (!els.addProjectDialog) return;
  state.addProjectTrigger = trigger || document.activeElement;
  setAddProjectError('');
  if (!els.addProjectDialog.open) {
    if (typeof els.addProjectDialog.showModal === 'function') els.addProjectDialog.showModal();
    else els.addProjectDialog.setAttribute('open', '');
  }
  els.addToggle?.setAttribute('aria-expanded', 'true');
  try {
    (els.pickFolderBtn || els.newProjectDir).focus();
  } catch {
    /* ignore */
  }
}

function setAddProjectDir(value) {
  const dir = typeof value === 'string' ? value.trim() : '';
  state.addProjectDir = dir;
  if (els.newProjectDir) {
    els.newProjectDir.value = dir;
    els.newProjectDir.title = dir;
    els.newProjectDir.scrollLeft = 0;
  }
  if (els.newProjectDirCopy) els.newProjectDirCopy.disabled = dir === '';
  if (els.newProjectDir) els.newProjectDir.classList.toggle('is-empty', dir === '');
}

function resetAddProjectForm() {
  setAddProjectDir('');
  if (els.manualProjectDir) els.manualProjectDir.value = '';
  if (els.manualPathDetails) els.manualPathDetails.open = false;
  if (els.newProjectName) {
    els.newProjectName.value = '';
    els.newProjectName.title = '';
  }
}

function pickProjectInitialDir() {
  const manual = els.manualProjectDir?.value.trim() ?? '';
  return manual || state.addProjectDir || '';
}

/**
 * Ask the desktop shell (Tauri command `pick_directory(initialDir)`) or the
 * local Web server (`POST /api/fs/pick-directory`) for a folder. Cancel keeps
 * the dialog as-is; failures become inline human-readable hints.
 */
async function pickProjectFolder() {
  if (state.pickInFlight) return;
  state.pickInFlight = true;
  setAddProjectError('');
  const btn = els.pickFolderBtn;
  if (btn) {
    btn.disabled = true;
    setBtnLabel(btn, 'Waiting for selection…');
  }
  const initialDir = pickProjectInitialDir();
  try {
    const tauri = typeof window !== 'undefined' ? window.__TAURI_INTERNALS__ : null;
    if (tauri && typeof tauri.invoke === 'function') {
      try {
        const picked = await tauri.invoke('pick_directory', { initialDir: initialDir || null });
        if (typeof picked === 'string' && picked.trim() !== '') {
          setAddProjectDir(picked);
          if (els.manualProjectDir) els.manualProjectDir.value = '';
        }
        return;
      } catch {
        // Older/preview desktop shells without the command: fall through to the Web picker.
      }
    }
    const res = await apiJson('/api/fs/pick-directory', {
      method: 'POST',
      body: initialDir ? { initialDir } : {},
    });
    if (res.status === 0) {
      setAddProjectError('Could not reach the local service, so the system folder picker did not open. Next: make sure LOOM is still running, or expand "Enter path manually".');
      return;
    }
    if (!res.ok) {
      const code = res.data?.code;
      if (res.status === 409 || code === 'PICKER_BUSY') {
        setAddProjectError('A folder picker window is already open; finish or cancel it first.');
      } else if (res.status === 504 || code === 'PICKER_TIMEOUT') {
        setAddProjectError('The system folder picker timed out. Next: try again or expand "Enter path manually".');
      } else if (code === 'PICKER_UNSUPPORTED') {
        setAddProjectError('The system folder picker is not supported on this platform; enter the path manually');
      } else {
        setAddProjectError('Could not open the system folder picker; enter the path manually');
      }
      return;
    }
    const picked = res.data?.path;
    if (typeof picked === 'string' && picked.trim() !== '') {
      setAddProjectDir(picked);
      if (els.manualProjectDir) els.manualProjectDir.value = '';
    }
    // path === null means the user closed/cancelled the window: keep dialog untouched.
  } finally {
    state.pickInFlight = false;
    if (btn) {
      btn.disabled = false;
      setBtnLabel(btn, 'Select folder…');
    }
  }
}

function closeAddProjectDialog() {
  if (!els.addProjectDialog) return;
  if (els.addProjectDialog.open) els.addProjectDialog.close();
  else els.addToggle?.setAttribute('aria-expanded', 'false');
}

function onAddProjectClosed() {
  els.addToggle?.setAttribute('aria-expanded', 'false');
  const t = state.addProjectTrigger;
  state.addProjectTrigger = null;
  if (t && t !== document.body && typeof t.focus === 'function' && document.contains(t)) {
    try {
      t.focus();
    } catch {
      /* ignore */
    }
  }
}

// Backwards-compatible helper (true opens the modal, false closes it).
function openAddProjectForm(open) {
  if (open) openAddProjectDialog(null);
  else closeAddProjectDialog();
}

function setAddProjectError(message) {
  els.addProjectError.replaceChildren();
  if (!message) {
    els.addProjectError.hidden = true;
    return;
  }
  els.addProjectError.replaceChildren(icon('alert-triangle', 'icon-sm'), make('span', 'error-text', message));
  els.addProjectError.hidden = false;
}

function mapAddProjectError(res, data) {
  if (res.status === 409 || data?.code === 'PROJECT_EXISTS') {
    return 'This project has already been added; it should be in the list on the left.';
  }
  if (res.status === 400) {
    const raw = String(data?.error ?? '');
    if (/EACCES|EPERM|permission/i.test(raw)) return 'This directory cannot be read; check permissions.';
    if (/not a directory/i.test(raw)) return 'This path is not a folder; check the path.';
    if (/ENOENT|does not exist|not found/i.test(raw)) return 'This directory was not found; check the path.';
    return 'This directory was not found; check the path.';
  }
  if (res.status >= 500) return 'The local service returned an error, so the project was not added. Next: check the message in the launcher window and retry.';
  return 'Could not add this project. Next: check the path and retry.';
}

async function submitAddProject(event) {
  event.preventDefault();
  setAddProjectError('');
  const manual = els.manualProjectDir ? els.manualProjectDir.value.trim() : '';
  const rawDir = (manual || state.addProjectDir || '').trim().replace(/^"(.*)"$/, '$1');
  const name = els.newProjectName.value.trim();
  if (!rawDir) {
    setAddProjectError('No folder selected yet. Next: click "Select folder…" or expand "Enter path manually".');
    (els.pickFolderBtn || els.newProjectDir)?.focus();
    return;
  }
  els.addProjectSubmit.disabled = true;
  const previousLabel = els.addProjectSubmit.textContent;
  setBtnLabel(els.addProjectSubmit, 'Adding…');
  const result = await apiJson('/api/projects', {
    method: 'POST',
    body: name ? { dir: rawDir, name } : { dir: rawDir },
  });
  els.addProjectSubmit.disabled = false;
  setBtnLabel(els.addProjectSubmit, previousLabel);
  if (result.status === 0) {
    setAddProjectError('Could not reach the local service. Next: make sure LOOM is still running, then retry.');
    return;
  }
  if (!result.ok) {
    setAddProjectError(mapAddProjectError({ status: result.status }, result.data));
    return;
  }
  resetAddProjectForm();
  closeAddProjectDialog();
  await loadProjects();
  const newId = result.data?.id;
  if (newId && state.projects.some((p) => p.id === newId)) selectProject(newId, { toggle: false });
}

function closeSessionSources() {
  if (state.sessionSource) {
    try {
      state.sessionSource.close();
    } catch {
      /* ignore */
    }
    state.sessionSource = null;
  }
  for (const view of state.turnViews.values()) {
    if (view.source) {
      try {
        view.source.close();
      } catch {
        /* ignore */
      }
      view.source = null;
    }
  }
  if (state.sessionElapsedTimer) {
    clearInterval(state.sessionElapsedTimer);
    state.sessionElapsedTimer = null;
  }
}

function selectProject(id, { show = true, toggle = false } = {}) {
  const project = state.projects.find((p) => p.id === id);
  if (!project) return;
  closeSource();
  closeSessionSources();
  stopElapsedTimer();
  state.sessionToken += 1;
  state.openToken += 1;
  state.currentRunId = null;
  state.currentSession = null;
  state.selectedSessionId = null;
  saveSession(null);
  state.lastSummary = null;
  state.selectedProjectId = id;
  state.unassignedActive = false;
  saveProject(id);
  if (toggle) toggleProjectExpanded(id);
  else expandProject(id);
  renderProjectTree();
  els.unassignedBtn.classList.remove('active');
  if (!show) return;
  setBackTarget('project');
  setView('project');
  renderProjectOverview();
  loadProjectLegacyRuns(id);
  try {
    history.replaceState(null, '', location.pathname);
  } catch {
    /* ignore */
  }
}

function renderProjectOverview() {
  const project = currentProject();
  if (!project) return;
  els.projectName.textContent = project.name || project.dir;
  if (els.projectEmptyOverline) els.projectEmptyOverline.textContent = project.name || project.dir;
  els.projectDir.textContent = middleTruncate(project.dir, 72);
  els.projectDir.title = project.dir;
  if (els.overviewDir) {
    els.overviewDir.textContent = project.dir;
    els.overviewDir.title = project.dir;
  }

  const agentId = project.defaultAgent || 'claude-code';
  const agent = agentById(agentId);
  const defaultPermission = agent?.defaultPermission || 'default';
  const permissionLabelText = humanPermissionLabel(agentId, defaultPermission);
  els.overviewPermission.textContent = permissionLabelText;
  els.overviewPermission.title = humanPermissionDescription(agentId, defaultPermission);
  if (els.projectPermissionChip) els.projectPermissionChip.title = humanPermissionDescription(agentId, defaultPermission);
  els.overviewAgent.textContent = agent
    ? `${agent.displayName || agent.id}${agent.version ? ` ${agent.version}` : ''} · ${agent.available ? 'Available' : 'Unavailable'}`
    : agentId;
  if (els.projectAgentChip) {
    els.projectAgentChip.title = agent
      ? `${agent.displayName || agent.id}${agent.version ? ` ${agent.version}` : ''}${agent.available ? '' : ' (unavailable)'}`
      : agentId;
    els.projectAgentChip.classList.toggle('is-unavailable', Boolean(agent && !agent.available));
  }

  els.overviewSamples.replaceChildren();
  for (const sample of SAMPLE_GOALS) {
    const btn = make('button', 'sample-chip', sample.label);
    btn.type = 'button';
    btn.title = sample.goal;
    btn.addEventListener('click', () => startNewSession(sample.goal));
    els.overviewSamples.appendChild(btn);
  }
  updateProjectEmptyState();
}

function renderRunsList(runs, container, { fromUnassigned = false } = {}) {
  container.replaceChildren();
  for (const run of runs) {
    const li = document.createElement('li');
    const btn = make('button', 'session-item');
    btn.type = 'button';
    const top = make('div', 'session-top');
    const goal = run.goal || '(no goal)';
    top.appendChild(make('span', 'session-goal', goal));
    const badges = make('span', 'session-badges');
    if (run.legacy) badges.appendChild(make('span', 'badge legacy', 'Legacy record'));
    badges.appendChild(make('span', `status ${statusTone(run.status)}`, statusLabel(run.status)));
    top.appendChild(badges);
    btn.appendChild(top);
    const meta = make('div', 'session-meta');
    const time = formatTime(run.queuedAt ?? run.startedAt);
    const agentTxt = run.legacy ? 'Legacy record' : agentName(run.agent?.id);
    const dur = typeof run.durationMs === 'number' ? ` · took ${formatDuration(run.durationMs)}` : '';
    const fileCount = Array.isArray(run.workspaceChanged?.files) ? run.workspaceChanged.files.length : 0;
    const filesTxt = fileCount > 0 ? ` · ${fileCount} file${fileCount === 1 ? '' : 's'} changed` : '';
    meta.textContent = `${agentTxt}${time ? ` · ${time}` : ''}${dur}${filesTxt}`;
    btn.appendChild(meta);
    btn.title = goal;
    btn.addEventListener('click', () => openRun(run.runId, null, { fromUnassigned }));
    li.appendChild(btn);
    container.appendChild(li);
  }
}

async function loadProjectLegacyRuns(projectId) {
  const data = await getJson(`/api/runs?projectId=${encodeURIComponent(projectId)}`);
  if (state.selectedProjectId !== projectId || state.view !== 'project') return;
  const runs = (Array.isArray(data?.runs) ? data.runs : []).filter((r) => !r.sessionId);
  els.legacyRunsList.replaceChildren();
  els.legacyRunsBox.hidden = runs.length === 0;
  if (runs.length) renderRunsList(runs, els.legacyRunsList);
}

async function loadUnassigned({ showView = false } = {}) {
  let runs = [];
  const data = await getJson('/api/runs?projectId=unassigned');
  if (Array.isArray(data?.runs)) runs = data.runs;
  state.unassignedRuns = runs;
  els.unassignedCount.textContent = runs.length > 0 ? String(runs.length) : '';
  // Secondary group: only appears when there really are unattributed records.
  els.unassignedBtn.hidden = runs.length === 0;
  if (showView) {
    renderRunsList(runs, els.unassignedList, { fromUnassigned: true });
    els.unassignedEmpty.hidden = runs.length > 0;
  }
  return runs;
}

function showUnassigned() {
  closeSource();
  closeSessionSources();
  stopElapsedTimer();
  state.sessionToken += 1;
  state.openToken += 1;
  state.currentRunId = null;
  state.currentSession = null;
  state.selectedSessionId = null;
  saveSession(null);
  state.lastSummary = null;
  state.unassignedActive = true;
  renderProjectTree();
  els.unassignedBtn.classList.add('active');
  setBackTarget('unassigned');
  setView('unassigned');
  try {
    history.replaceState(null, '', location.pathname);
  } catch {
    /* ignore */
  }
  loadUnassigned({ showView: true });
}

/* ---------- new session form ---------- */

function startNewSession(prefill = '') {
  const project = currentProject();
  if (!project) {
    setView('no-project');
    return;
  }
  closeSource();
  closeSessionSources();
  stopElapsedTimer();
  state.sessionToken += 1;
  state.openToken += 1;
  state.currentRunId = null;
  state.currentSession = null;
  state.selectedSessionId = null;
  saveSession(null);
  state.lastSummary = null;
  state.legacyMode = false;
  renderProjectTree();

  let goalText = '';
  let wantedAgent = null;
  let wantedPermission = null;
  if (typeof prefill === 'string') goalText = prefill;
  else if (prefill && typeof prefill === 'object') {
    goalText = typeof prefill.goal === 'string' ? prefill.goal : '';
    wantedAgent = typeof prefill.agentId === 'string' ? prefill.agentId : null;
    wantedPermission = typeof prefill.permission === 'string' ? prefill.permission : null;
  }

  els.newSessionTitle.textContent = 'New session';
  els.newSessionDir.textContent = project.dir;
  els.newSessionDir.title = project.dir;
  if (els.newSessionCrumb) els.newSessionCrumb.textContent = project.name || project.dir;
  closeModelMenu();
  setConfigPanelOpen(false);
  els.goal.value = goalText;
  if (els.newSessionScroll) els.newSessionScroll.scrollTop = 0;
  clearFormError();
  clearFormStatus();
  setSubmitting(false);

  const settings = state.settings && typeof state.settings === 'object' ? state.settings : {};
  const preferred =
    (wantedAgent && state.agents.find((a) => a.id === wantedAgent && a.available)) ||
    state.agents.find((a) => a.id === settings.defaultAgent && a.available) ||
    state.agents.find((a) => a.id === project.defaultAgent && a.available) ||
    state.agents.find((a) => a.id === 'claude-code' && a.available) ||
    state.agents.find((a) => a.available) ||
    state.agents[0] ||
    null;
  state.selectedAgentId = preferred?.id ?? null;
  const profiles = Array.isArray(preferred?.permissionProfiles) ? preferred.permissionProfiles : [];
  state.selectedPermission =
    wantedPermission && profiles.some((p) => p.id === wantedPermission)
      ? wantedPermission
      : defaultPermissionFor(preferred);
  // Default model from settings.json when it still exists in the agent's list.
  const settingModel = normalizeModelValue(settings.defaultModel);
  const settingsModelValid =
    !wantedAgent &&
    settingModel !== null &&
    preferred &&
    preferred.id === settings.defaultAgent &&
    agentModels(preferred).some((m) => normalizeModelValue(m?.value) === settingModel);
  state.selectedModel = settingsModelValid ? settingModel : agentDefaultModel(preferred);

  renderAgents();
  renderPermissions();
  updatePermissionRiskNote();
  updateAdvancedSummary();
  updateComposerState();
  autoGrowTextarea(els.goal, newGoalMinHeight(), 200);
  setBackTarget('project');
  setView('new-session');
  setTimeout(() => {
    try {
      els.goal.focus();
    } catch {
      /* ignore */
    }
  }, 0);
}

// Backwards-compatible name used by older callers / tests.
function startNewTask(prefill = '') {
  startNewSession(prefill);
}

function selectAgent(agentId) {
  const agent = agentById(agentId);
  if (!agent || !agent.available || state.submitting) return;
  state.selectedAgentId = agent.id;
  state.selectedPermission = defaultPermissionFor(agent);
  // Switching agent resets the model list + selection to the new agent's default.
  state.selectedModel = agentDefaultModel(agent);
  renderAgents();
  renderPermissions();
  updatePermissionRiskNote();
  updateAdvancedSummary();
  updateComposerState();
}

function renderAgents() {
  els.agentList.replaceChildren();
  if (!state.agents.length) {
    els.agentList.appendChild(make('p', 'muted small', 'Could not load the agent list. Next: make sure the LOOM service is healthy and refresh the page.'));
    return;
  }
  for (const agent of state.agents) {
    const selected = state.selectedAgentId === agent.id;
    const btn = make('button', `config-option${selected ? ' is-selected' : ''}${agent.available ? '' : ' is-disabled'}`);
    btn.type = 'button';
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', String(selected));
    btn.dataset.agentId = agent.id;
    btn.disabled = !agent.available || state.submitting;
    btn.addEventListener('click', () => selectAgent(agent.id));
    const rowIcon = icon(agent.id === 'codex' ? 'codex' : 'loom', 'icon-sm config-option-icon');
    btn.appendChild(rowIcon);
    const body = make('span', 'config-option-main');
    const titleRow = make('span', 'config-option-title-row');
    titleRow.appendChild(make('span', 'config-option-title', agent.displayName || agent.id));
    titleRow.appendChild(
      make('span', `config-option-status${agent.available ? '' : ' is-bad'}`, agent.available ? 'Available' : 'Unavailable'),
    );
    body.appendChild(titleRow);
    body.appendChild(
      make(
        'span',
        'config-option-desc',
        agent.available
          ? 'Runs in the project directory'
          : 'Not detected; install and sign in first',
      ),
    );
    if (!agent.available && typeof agent.reason === 'string' && agent.reason) btn.title = agent.reason;
    btn.appendChild(body);
    if (selected) btn.appendChild(icon('check', 'icon-sm config-check'));
    els.agentList.appendChild(btn);
  }
}

function buildPermissionOption(profile) {
  const selected = state.selectedPermission === profile.id;
  const btn = make('button', `config-option${selected ? ' is-selected' : ''}`);
  btn.type = 'button';
  btn.setAttribute('role', 'radio');
  btn.setAttribute('aria-checked', String(selected));
  btn.dataset.permissionId = profile.id;
  btn.disabled = state.submitting;
  btn.addEventListener('click', () => {
    if (state.submitting) return;
    state.selectedPermission = profile.id;
    renderPermissions();
    updatePermissionRiskNote();
    updateAdvancedSummary();
    updateComposerState();
  });
  const body = make('span', 'config-option-main');
  const titleRow = make('span', 'config-option-title-row');
  titleRow.appendChild(make('span', 'config-option-title', humanPermissionLabel(state.selectedAgentId, profile.id)));
  if (profile.id === 'default') titleRow.appendChild(make('span', 'config-option-tag', 'Default'));
  body.appendChild(titleRow);
  body.appendChild(make('span', 'config-option-desc', shortPermissionDescription(profile.id, state.selectedAgentId)));
  btn.appendChild(body);
  if (selected) btn.appendChild(icon('check', 'icon-sm config-check'));
  return btn;
}

function renderPermissions() {
  els.permissionList.replaceChildren();
  els.advancedPermissions.replaceChildren();
  const agent = currentAgent();
  if (!agent) {
    els.permissionList.appendChild(make('p', 'muted small', 'Select an available agent first.'));
    return;
  }
  const profiles = Array.isArray(agent.permissionProfiles) ? agent.permissionProfiles : [];
  if (!profiles.length) {
    els.permissionList.appendChild(make('p', 'muted small', 'This agent does not provide permission settings.'));
    return;
  }
  if (!profiles.some((p) => p.id === state.selectedPermission)) {
    state.selectedPermission = defaultPermissionFor(agent);
  }
  const normal = profiles.filter((p) => p.id !== 'full-access');
  const advanced = profiles.filter((p) => p.id === 'full-access');
  for (const profile of normal) {
    els.permissionList.appendChild(buildPermissionOption(profile));
  }
  if (advanced.length) {
    const details = make('details', 'config-advanced');
    details.id = 'advanced-perms';
    if (state.selectedPermission === 'full-access') details.open = true;
    const fullLabel = humanPermissionLabel(state.selectedAgentId, 'full-access');
    details.appendChild(
      make(
        'summary',
        'config-advanced-summary',
        fullLabel === 'Full access (use with care)' ? 'Advanced · Full access (use with care)' : `Advanced · ${fullLabel}`,
      ),
    );
    const body = make('div', 'config-advanced-body');
    body.appendChild(
      make(
        'p',
        'risk-note strong-risk',
        state.selectedAgentId === 'claude-code' || !state.selectedAgentId
          ? 'Warning: enabling this skips all permission checks; files can be modified and commands run without per-action confirmation, and commands can reach outside the project. Use only for tasks whose consequences you clearly understand.'
          : `Warning: ${humanPermissionDescription(state.selectedAgentId, 'full-access')}Use only for tasks whose consequences you clearly understand.`,
      ),
    );
    for (const profile of advanced) body.appendChild(buildPermissionOption(profile));
    details.appendChild(body);
    els.advancedPermissions.appendChild(details);
  }
}

function updateAdvancedSummary() {
  const agent = currentAgent();
  const agentTxt = agent ? agent.displayName || agent.id : 'No agent selected';
  const permTxt = humanPermissionLabel(state.selectedAgentId, state.selectedPermission);
  const modelTxt = modelDisplayName(agent, state.selectedModel);
  if (els.configSummaryText) {
    els.configSummaryText.textContent = `${agentTxt} · ${permTxt} · ${modelTxt}`;
  }
  if (els.newAgentChipName) els.newAgentChipName.textContent = agentTxt;
  setElementIcon(els.newAgentChip, agentIconId(state.selectedAgentId));
  if (els.modelTriggerNewName) els.modelTriggerNewName.textContent = modelTxt;
  if (els.newPermissionChipName) els.newPermissionChipName.textContent = permTxt;
  if (els.newPermissionChip) {
    els.newPermissionChip.disabled = !agent || !agent.available || state.submitting;
    els.newPermissionChip.title = agent
      ? `${humanPermissionDescription(state.selectedAgentId, state.selectedPermission)}`
      : 'Choose permission';
  }
  if (els.modelTriggerNew) {
    els.modelTriggerNew.disabled = !agent || !agent.available || state.submitting;
    els.modelTriggerNew.title = agent ? `${agentTxt} model: ${modelTxt}` : 'Select an agent first';
  }
  if (els.newAgentChip) {
    els.newAgentChip.disabled = !agent || !agent.available || state.submitting;
    els.newAgentChip.title = agent ? `${agentTxt} · ${permTxt}` : 'Choose agent and permission';
  }
}

function updatePermissionRiskNote() {
  const isRisk = state.selectedPermission === 'full-access';
  els.permissionRiskNote.hidden = !isRisk;
  if (isRisk) {
    const label = humanPermissionLabel(state.selectedAgentId, 'full-access');
    els.permissionRiskNote.textContent = label === 'Full access (use with care)'
      ? 'Selected "Full access (use with care)": this skips all permission checks; enable only for explicitly authorized sessions.'
      : `Selected "${label}": ${humanPermissionDescription(state.selectedAgentId, 'full-access')}`;
  }
}

/* ---------- compact config popover (new session: agent + permission) ---------- */

function setConfigPanelOpen(open) {
  if (!els.configPanel) return;
  const next = Boolean(open);
  els.configPanel.hidden = !next;
  if (els.configSummary) {
    els.configSummary.setAttribute('aria-expanded', String(next));
    els.configSummary.classList.toggle('is-open', next);
  }
  if (els.newAgentChip) els.newAgentChip.setAttribute('aria-expanded', String(next));
  if (els.newPermissionChip) els.newPermissionChip.setAttribute('aria-expanded', String(next));
  if (next) closeModelMenu();
}

/* ---------- model menu (shared by new-session + session composer) ---------- */

let modelMenuState = null;

function closeModelMenu() {
  if (!els.modelMenu) return;
  els.modelMenu.hidden = true;
  els.modelMenu.replaceChildren();
  if (modelMenuState?.trigger) {
    modelMenuState.trigger.setAttribute('aria-expanded', 'false');
    modelMenuState.trigger.classList.remove('is-open');
  }
  modelMenuState = null;
}

function positionModelMenu(trigger) {
  if (!els.modelMenu || !trigger) return;
  const menu = els.modelMenu;
  const rect = trigger.getBoundingClientRect();
  const vw = window.innerWidth || document.documentElement.clientWidth;
  const vh = window.innerHeight || document.documentElement.clientHeight;
  const menuW = menu.offsetWidth || 260;
  const menuH = menu.offsetHeight || 200;
  let left = rect.left;
  if (left + menuW > vw - 8) left = vw - menuW - 8;
  if (left < 8) left = 8;
  let top = rect.bottom + 6;
  if (top + menuH > vh - 8) {
    const above = rect.top - menuH - 6;
    top = above >= 8 ? above : Math.max(8, vh - menuH - 8);
  }
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
}

function openModelMenu(trigger, { agent, current, onSelect }) {
  if (!els.modelMenu || !trigger || !agent) return;
  if (modelMenuState && modelMenuState.trigger === trigger && !els.modelMenu.hidden) {
    closeModelMenu();
    return;
  }
  closeModelMenu();
  if (els.configPanel && !els.configPanel.hidden) setConfigPanelOpen(false);
  const want = normalizeModelValue(current);
  const models = agentModels(agent);
  for (const m of models) {
    const value = normalizeModelValue(m.value);
    const selected = value === want;
    const btn = make('button', `model-menu-item${selected ? ' is-selected' : ''}`);
    btn.type = 'button';
    btn.setAttribute('role', 'menuitemradio');
    btn.setAttribute('aria-checked', String(selected));
    const name = make('span', 'model-menu-name', m.displayName || value || 'Default model');
    btn.appendChild(name);
    if (m.isDefault) {
      btn.appendChild(make('span', 'model-menu-tag', 'Default'));
    } else if (typeof value === 'string' && /^(sonnet|opus|haiku|fable)$/.test(value) && !name.textContent.toLowerCase().includes(value)) {
      btn.appendChild(make('span', 'model-menu-tag', value[0].toUpperCase() + value.slice(1)));
    }
    if (selected) btn.appendChild(icon('check', 'icon-sm model-menu-check'));
    btn.addEventListener('click', () => {
      closeModelMenu();
      onSelect(value);
    });
    els.modelMenu.appendChild(btn);
  }
  els.modelMenu.hidden = false;
  trigger.setAttribute('aria-expanded', 'true');
  trigger.classList.add('is-open');
  modelMenuState = { trigger, onSelect, agent, current: want };
  positionModelMenu(trigger);
  const selectedBtn = els.modelMenu.querySelector('.is-selected') || els.modelMenu.firstElementChild;
  try {
    selectedBtn?.focus();
  } catch {
    /* ignore */
  }
}

function canStartRun() {
  const agent = currentAgent();
  if (!agent || !agent.available) return false;
  const profiles = Array.isArray(agent.permissionProfiles) ? agent.permissionProfiles : [];
  return profiles.some((p) => p.id === state.selectedPermission);
}

function updateComposerState() {
  const agent = currentAgent();
  if (!state.submitting) els.primaryBtn.disabled = !canStartRun();
  let hint = '';
  if (!state.agents.length) {
    hint = 'No available agents were loaded. Next: make sure the LOOM service is healthy and refresh the page.';
  } else if (!agent) {
    hint = 'Select an available agent first.';
  } else if (!agent.available) {
    hint = 'No agent is currently available: make sure Claude Code is installed and signed in, then refresh the page.';
  } else if (!canStartRun()) {
    hint = 'Select an available agent and permission first.';
  }
  els.formHint.textContent = hint;
  els.formHint.hidden = !hint;
  updateAdvancedSummary();
}

function setSubmitting(on) {
  state.submitting = on;
  els.goal.disabled = on;
  els.formStatus.hidden = !on;
  if (on) els.formStatus.textContent = 'Starting the agent; opening the session page…';
  setBtnLabel(els.primaryBtn, on ? 'Starting…' : 'Start');
  els.primaryBtn.disabled = on || !canStartRun();
  updateAdvancedSummary();
  updateComposerState();
}

function setFormError(message, action = null) {
  els.formError.replaceChildren();
  if (!message) {
    els.formError.hidden = true;
    return;
  }
  els.formError.appendChild(icon('alert-triangle', 'icon-sm'));
  els.formError.appendChild(make('span', 'error-text', message));
  if (action && typeof action.onClick === 'function') {
    const btn = make('button', 'secondary sm inline-action', action.label);
    btn.type = 'button';
    btn.addEventListener('click', action.onClick);
    els.formError.appendChild(btn);
  }
  els.formError.hidden = false;
}

function clearFormError() {
  setFormError('');
}

function clearFormStatus() {
  els.formStatus.hidden = true;
  els.formStatus.textContent = '';
}

function mapStartSessionError(res, data) {
  const code = typeof data?.code === 'string' ? data.code : '';
  if (res.status === 409 && code === 'PROJECT_BUSY') {
    return {
      message: 'A session is already running for this project (only one turn can run per project directory at a time). Next: open the running session, or wait for it to finish before starting.',
      activeRunId: typeof data.activeRunId === 'string' ? data.activeRunId : null,
      activeSessionId: typeof data.activeSessionId === 'string' ? data.activeSessionId : null,
    };
  }
  if (res.status === 404 && code === 'PROJECT_NOT_FOUND') {
    return { message: 'This project was not found. Next: go back to the project list and pick another project.' };
  }
  if (res.status === 400) {
    return { message: 'The selected agent or permission is unavailable. Next: choose again and retry.' };
  }
  if (res.status >= 500) {
    return { message: 'The local service returned an error. Next: check the message in the launcher window and retry.' };
  }
  return { message: 'Could not start this session. Next: check the goal and selected directory, then retry.' };
}

async function submitRun(event) {
  event.preventDefault();
  if (state.submitting) return;
  clearFormError();
  const project = currentProject();
  if (!project) {
    setFormError('Select a project first. Next: go back to the project list and pick one.');
    return;
  }
  const goal = els.goal.value.trim();
  if (!goal) {
    setFormError('Say what you want to accomplish first. Next: write a one-line goal and click "Start".');
    els.goal.focus();
    return;
  }
  const agent = currentAgent();
  if (!agent || !agent.available) {
    setFormError('No agent is currently available. Next: make sure Claude Code is installed and signed in, then refresh the page.');
    return;
  }
  if (!canStartRun()) {
    setFormError('Select a permission before clicking "Start".');
    return;
  }
  setSubmitting(true);
  setConfigPanelOpen(false);
  const result = await apiJson(`/api/projects/${encodeURIComponent(project.id)}/sessions`, {
    method: 'POST',
    body: {
      goal,
      agent: agent.id,
      permission: state.selectedPermission,
      model: normalizeModelValue(state.selectedModel),
    },
  });
  setSubmitting(false);
  if (result.status === 0) {
    setFormError('Could not reach the local service. Next: make sure LOOM is still running, then retry.');
    return;
  }
  if (!result.ok) {
    const info = mapStartSessionError({ status: result.status }, result.data);
    setFormError(
      info.message,
      info.activeSessionId
        ? { label: 'Open the running session', onClick: () => openSession(info.activeSessionId) }
        : info.activeRunId
          ? { label: 'Open the running task', onClick: () => openRun(info.activeRunId, null, { fromUnassigned: false }) }
          : null,
    );
    return;
  }
  const sessionId = result.data?.sessionId;
  const runId = result.data?.runId;
  if (typeof sessionId !== 'string' || !sessionId) {
    setFormError('The local service did not return a session ID. Next: refresh the page and retry.');
    return;
  }
  els.goal.value = '';
  clearFormStatus();
  scheduleSidebarRefresh(true);
  openSession(sessionId, { liveRunId: runId });
}

/* ---------- standalone run view (ported shell run page) ---------- */

function stopElapsedTimer() {
  if (state.elapsedTimer) {
    clearInterval(state.elapsedTimer);
    state.elapsedTimer = null;
  }
  state.elapsedBase = null;
}

function startElapsedTimer(summary) {
  stopElapsedTimer();
  const base = Date.parse(summary.startedAt ?? summary.queuedAt ?? '');
  if (Number.isNaN(base)) return;
  state.elapsedBase = base;
  updateRunMeta();
  state.elapsedTimer = setInterval(() => {
    if (state.currentRunId && !state.lastSummary) updateRunMeta();
  }, 1000);
}

function updateRunMeta() {
  const parts = [];
  if (state.runMeta.dir) parts.push(`Directory: ${state.runMeta.dir}`);
  if (state.runMeta.agentId) {
    const version = state.runMeta.agentVersion ? ` ${state.runMeta.agentVersion}` : '';
    parts.push(`agent: ${agentName(state.runMeta.agentId)}${version}`);
  }
  if (state.runMeta.permission) {
    parts.push(`Permission: ${humanPermissionLabel(state.runMeta.agentId, state.runMeta.permission)}`);
  }
  if (state.elapsedBase && !state.lastSummary) {
    parts.push(`Running for ${formatClock(Date.now() - state.elapsedBase)}`);
  }
  els.runMeta.textContent = parts.join(' · ');
  els.runMeta.title = state.runMeta.dir || '';
}

function applySummaryMeta(summary) {
  state.runMeta = {
    goal: summary.goal ?? state.runMeta.goal ?? '',
    dir: summary.workspace?.dir ?? state.runMeta.dir ?? '',
    agentId: summary.agent?.id ?? state.runMeta.agentId ?? null,
    agentVersion: summary.agent?.version ?? state.runMeta.agentVersion ?? null,
    permission: summary.agent?.permission ?? state.runMeta.permission ?? null,
  };
  els.runGoal.textContent = state.runMeta.goal || '(no goal)';
  els.runGoal.title = state.runMeta.goal || '';
  els.legacyBadge.hidden = summary.legacy !== true;
  updateRunMeta();
}

function resetRunView() {
  closeSource();
  stopElapsedTimer();
  state.lastSummary = null;
  state.patch = null;
  state.actions = [];
  state.legacyMode = false;
  state.runMeta = { goal: '', dir: '', agentId: null, agentVersion: null, permission: null };

  els.timeline.replaceChildren();
  els.timelineEmpty.hidden = false;
  els.timelineEmpty.textContent = 'Connecting to agent output…';
  els.timelineTitle.textContent = 'Process timeline';

  els.result.hidden = true;
  els.result.className = 'card result';
  els.resultTitle.textContent = '';
  els.resultMeta.textContent = '';
  els.resultMeta.title = '';
  els.resultReason.hidden = true;
  els.resultReason.textContent = '';
  els.errorDetail.hidden = true;
  els.errorDetail.open = false;
  els.errorDetailText.textContent = '';
  els.outsideNote.hidden = true;
  els.outsideNote.textContent = '';
  els.outsideNote.title = '';
  els.resultActions.replaceChildren();
  els.resultActions.hidden = false;
  els.actionNote.hidden = true;
  els.actionNote.textContent = '';
  els.actionsBox.hidden = true;
  els.actionsList.replaceChildren();
  els.resultTextBox.hidden = true;
  els.resultText.textContent = '';
  els.resultText.dataset.mdText = '';
  els.resultText.innerHTML = '';
  els.diffBox.hidden = true;
  els.diffTitle.textContent = 'Changed files';
  els.diffNote.hidden = true;
  els.diffNote.textContent = '';
  els.diffFiles.replaceChildren();
  els.commandsBox.hidden = true;
  els.commandsList.replaceChildren();
  els.liveBox.hidden = false;

  els.legacyBadge.hidden = true;
  els.stopBtn.hidden = true;
  els.stopBtn.disabled = false;
  setBtnLabel(els.stopBtn, 'Stop');
}

function setStatus(text, tone) {
  els.runStatus.textContent = text;
  els.runStatus.className = `status ${tone ?? ''}`.trim();
}

/* ---------- timeline entries (shared by session turns & standalone run) ---------- */

function detailIfDifferent(full, summary) {
  if (typeof full !== 'string') return null;
  if (full.trim() === '') return null;
  if (full.trim() === String(summary ?? '').trim()) return null;
  return full;
}

function truncNoteFrom(detail) {
  const omitted = detail?.truncated?.omittedBytes;
  if (typeof omitted !== 'number' || omitted <= 0) return '';
  return `Output is long and was truncated (about ${formatBytes(omitted)} omitted). Refer to the agent's raw output for the full content.`;
}

function describeActivity(p) {
  const kind = typeof p.kind === 'string' && p.kind ? p.kind : 'unknown';
  const summary = typeof p.summary === 'string' ? p.summary : '';
  const d = p.detail && typeof p.detail === 'object' ? p.detail : null;
  const truncNote = truncNoteFrom(d);

  switch (kind) {
    case 'message': {
      const full = typeof d?.text === 'string' ? d.text : null;
      return {
        tone: 'message',
        markdown: full !== null && full.trim() !== '' ? full : summary || '(no text output from the agent)',
        truncNote,
      };
    }
    case 'thinking':
    case 'reasoning': {
      const full = typeof d?.text === 'string' ? d.text : null;
      return {
        tone: 'thinking',
        line: `Thinking: ${summary || clip(full ?? '', 120) || '…'}`,
        detail: detailIfDifferent(full, summary),
        detailLabel: 'Show thinking',
        truncNote,
      };
    }
    case 'tool_use': {
      const name = typeof d?.name === 'string' ? d.name : '';
      return {
        tone: 'info',
        line: `Using tool${name ? ` ${name}` : ''}${summary ? ` · ${summary}` : ''}`,
        detail: typeof d?.inputSummary === 'string' && d.inputSummary ? d.inputSummary : null,
        detailLabel: 'View tool input',
      };
    }
    case 'tool_result': {
      const name = typeof d?.name === 'string' ? d.name : 'tool';
      const ok = d?.ok !== false;
      const out = typeof d?.outputSummary === 'string' ? d.outputSummary : '';
      const preview = firstLine(out || summary);
      return {
        tone: ok ? 'info' : 'warn',
        line: `Tool result · ${name} (${ok ? 'returned' : 'error'})${preview ? `: ${clip(preview, 90)}` : ''}`,
        detail: detailIfDifferent(out, preview) ?? (out ? out : null),
        detailLabel: 'View tool output',
        truncNote,
      };
    }
    case 'command': {
      const command = typeof d?.command === 'string' && d.command ? d.command : summary || '(command)';
      const chips = [];
      if (typeof d?.exitCode === 'number') {
        chips.push({ text: `exit ${d.exitCode}`, tone: d.exitCode === 0 ? 'ok' : 'err' });
      } else if (d?.ok === false) {
        chips.push({ text: 'Failed', tone: 'warn' });
      }
      const out = typeof d?.output === 'string' ? d.output : '';
      const preview = firstLine(out);
      return {
        tone: 'command',
        line: `Running command: ${command}`,
        monoLine: command,
        chips,
        preview: preview ? clip(preview, 120) : '',
        detail: out,
        detailLabel: 'View command output',
        truncNote,
      };
    }
    case 'file_edit': {
      const filePath = typeof d?.path === 'string' && d.path ? d.path : '';
      return {
        tone: 'info',
        line: `Edited file: ${filePath || summary || '(unknown path)'}`,
        detail: typeof d?.inputSummary === 'string' && d.inputSummary ? d.inputSummary : null,
        detailLabel: 'View change summary',
      };
    }
    case 'approval':
      return {
        tone: 'warn',
        line: `Approval requested: ${summary || '(no description)'}`,
        detail: d ? JSON.stringify(d, null, 2) : null,
        detailLabel: 'View raw record',
      };
    case 'question':
      return {
        tone: 'warn',
        line: `Agent question: ${summary || '(no content)'}`,
        detail: typeof d?.text === 'string' ? d.text : d ? JSON.stringify(d, null, 2) : null,
        detailLabel: 'View raw record',
      };
    case 'status': {
      const isResult = /^result:/.test(summary);
      const line = isResult
        ? d?.isError
          ? 'agent reported an error and ended the run'
          : 'agent reported the run ended'
        : summary || 'agent status update';
      return { tone: d?.isError ? 'warn' : 'muted', line };
    }
    case 'raw': {
      const stream = d?.stream === 'stderr' ? 'stderr' : 'raw output';
      const full = typeof d?.text === 'string' ? d.text : null;
      return {
        tone: 'muted',
        line: `${stream}: ${summary || clip(full ?? '', 200)}`,
        detail: detailIfDifferent(full, summary),
        detailLabel: 'Show raw lines',
        truncNote,
      };
    }
    default:
      return {
        tone: 'muted',
        line: `${kind}: ${summary || (d ? clip(JSON.stringify(d), 160) : '')}`.trim(),
        detail: d && !summary ? JSON.stringify(d, null, 2) : null,
        detailLabel: 'View raw record',
      };
  }
}

function describeEvent(ev) {
  const p = ev.payload ?? {};
  switch (ev.type) {
    case 'run.queued':
      return { tone: 'muted', line: 'Task submitted' };
    case 'run.started':
      return { tone: 'info', line: 'agent process started' };
    case 'agent.launched': {
      const name = agentName(p.agent?.id);
      const version = p.agent?.version ? ` ${p.agent.version}` : '';
      const perm = typeof p.permission === 'string' ? ` · Permission: ${humanPermissionLabel(p.agent?.id, p.permission)}` : '';
      return { tone: 'info', line: `Started ${name}${version}${perm}` };
    }
    case 'agent.session':
      return { tone: 'info', line: `Connected to ${agentName(state.runMeta.agentId)}, receiving output` };
    case 'agent.activity':
      return describeActivity(p);
    case 'user.message': {
      const st = typeof p.status === 'string' ? p.status : 'queued';
      const label = MESSAGE_STATUS_LABELS[st] ?? st;
      return { tone: 'muted', line: `Follow-up message (${label}): ${clip(p.text ?? '', 120)}` };
    }
    case 'run.finished':
      return { tone: 'success', line: `agent finished normally (exit ${p.exitCode ?? 0})` };
    case 'run.failed':
      return { tone: 'error', line: `Run did not finish: ${humanFailureSummary(p.error)}` };
    case 'run.cancelled':
      return { tone: 'muted', line: 'Stopped' };
    case 'workspace.changed':
    case 'workspace.outside_changed':
      return null;
    default:
      return null;
  }
}

function buildTimelineItem(entry) {
  const li = make('li', `tl-item ${entry.tone ?? 'muted'}`);
  const content = make('div', 'tl-content');

  if (typeof entry.markdown === 'string') {
    const body = make('div', 'tl-md md-body');
    setMarkdown(body, entry.markdown);
    content.appendChild(body);
    if (entry.truncNote) content.appendChild(make('p', 'trunc-note', entry.truncNote));
    li.appendChild(content);
    return li;
  }

  const line = make('div', 'tl-line');
  if (entry.monoLine) {
    line.appendChild(make('span', 'tl-text', entry.line));
    if (entry.preview) content.appendChild(make('div', 'tl-preview mono', entry.preview));
  } else {
    line.appendChild(make('span', 'tl-text', entry.line));
  }
  if (Array.isArray(entry.chips)) {
    for (const chip of entry.chips) {
      line.appendChild(make('span', `chip ${chip.tone ?? ''}`.trim(), chip.text));
    }
  }
  content.appendChild(line);

  if (entry.detail !== null && entry.detail !== undefined) {
    const details = make('details', 'tl-details');
    details.appendChild(make('summary', 'tl-summary', entry.detailLabel || 'View raw record'));
    const body = String(entry.detail);
    details.appendChild(make('pre', 'tl-pre', body === '' ? '(no output)' : body));
    if (entry.truncNote) details.appendChild(make('p', 'trunc-note', entry.truncNote));
    content.appendChild(details);
  } else if (entry.truncNote) {
    content.appendChild(make('p', 'trunc-note', entry.truncNote));
  }
  li.appendChild(content);
  return li;
}

function appendTimelineItemTo(listEl, entry, { scrollWrap = null } = {}) {
  const wrap = scrollWrap ?? listEl.parentElement;
  const stick = wrap && wrap.scrollHeight - wrap.scrollTop - wrap.clientHeight < 80;
  listEl.appendChild(buildTimelineItem(entry));
  if (wrap && (stick || wrap.scrollTop === 0)) {
    wrap.scrollTop = wrap.scrollHeight;
  }
}

function appendTimelineItem(entry) {
  const stick = els.timeline.scrollHeight - els.timeline.scrollTop - els.timeline.clientHeight < 48;
  els.timeline.appendChild(buildTimelineItem(entry));
  els.timelineEmpty.hidden = true;
  if (!state.lastSummary && (stick || els.timeline.scrollTop === 0)) {
    els.timeline.scrollTop = els.timeline.scrollHeight;
  }
}

function humanFailureSummary(error) {
  const code = error?.code;
  const reason = error?.reason;
  if (code === 'SPAWN_FAILED') return 'could not start the agent process';
  if (code === 'ADAPTER_ERROR') return 'could not parse agent output';
  if (reason === 'nonzero_exit') return 'agent exited with a non-zero code';
  if (reason === 'agent_error') return 'agent reported an error';
  if (reason === 'killed_by_signal') return 'agent process was killed';
  if (code === 'AGENT_ERROR') return 'agent did not finish normally';
  return 'agent did not finish normally';
}

/* ---------- diff / patch parsing (shared) ---------- */

function normalizeDiffPath(raw) {
  let p = String(raw ?? '').trim();
  if (p.startsWith('"') && p.endsWith('"')) p = p.slice(1, -1);
  p = p.replace(/\\/g, '/');
  if (p.startsWith('a/') || p.startsWith('b/')) p = p.slice(2);
  return p;
}

function parseDiffGitPath(line) {
  const rest = line.slice('diff --git '.length).trim();
  if (rest.startsWith('"')) {
    const quoted = /^"a\/(.*?)" "?b\/(.*?)"?$/.exec(rest);
    if (quoted) return normalizeDiffPath(quoted[2] || quoted[1]);
  }
  const idx = rest.lastIndexOf(' b/');
  if (idx !== -1) {
    const b = rest.slice(idx + 3);
    if (b) return normalizeDiffPath(b);
  }
  return normalizeDiffPath(rest);
}

function parseDiffSections(text) {
  const map = new Map();
  if (typeof text !== 'string' || text === '') return map;
  const lines = text.split(/\r?\n/);
  let current = null;
  let buf = [];
  const flush = () => {
    if (current) {
      const body = buf.join('\n');
      if (map.has(current)) map.get(current).text += `\n${body}`;
      else map.set(current, { path: current, text: body });
    }
    current = null;
    buf = [];
  };
  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      flush();
      current = parseDiffGitPath(line);
      buf = [line];
    } else if (current) {
      buf.push(line);
    }
  }
  flush();
  return map;
}

function parseManifestSections(text) {
  const map = new Map();
  if (typeof text !== 'string' || text === '') return map;
  let current = null;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) {
      current = parseDiffGitPath(line);
      map.set(current, { path: current, change: null, before: null, after: null, text: line });
    } else if (current) {
      const entry = map.get(current);
      entry.text += `\n${line}`;
      const changeMatch = /^change:\s*(added|modified|deleted)\s*$/.exec(line);
      if (changeMatch) entry.change = changeMatch[1];
      const beforeMatch = /^sha256Before:\s*(.+)$/.exec(line);
      if (beforeMatch) entry.before = beforeMatch[1].trim() === 'null' ? null : beforeMatch[1].trim();
      const afterMatch = /^sha256After:\s*(.+)$/.exec(line);
      if (afterMatch) entry.after = afterMatch[1].trim() === 'null' ? null : afterMatch[1].trim();
    }
  }
  return map;
}

function diffStats(sectionText) {
  let added = 0;
  let removed = 0;
  let binary = false;
  const lines = String(sectionText ?? '').split(/\r?\n/);
  for (const line of lines) {
    if (/^Binary files .* differ$/.test(line)) binary = true;
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) added += 1;
    else if (line.startsWith('-')) removed += 1;
  }
  return { added, removed, binary, lines };
}

function renderDiffPre(sectionText) {
  const lines = String(sectionText ?? '').split(/\r?\n/);
  const limit = 1500;
  const shown = lines.length > limit ? lines.slice(0, limit) : lines;
  const pre = make('pre', 'diff-pre');
  let oldNo = 0;
  let newNo = 0;
  let seenHunk = false;
  const appendRow = (cls, num, sign, text) => {
    const row = make('span', `dl ${cls}`);
    row.appendChild(make('span', 'dl-num', num === null || num === undefined ? '' : String(num)));
    row.appendChild(make('span', 'dl-sign', sign ?? ''));
    row.appendChild(make('span', 'dl-text', text === '' ? ' ' : text));
    pre.appendChild(row);
  };
  const appendMeta = (cls, text) => {
    const row = make('span', `dl ${cls}`);
    row.appendChild(make('span', 'dl-meta-text', text));
    pre.appendChild(row);
  };
  for (const line of shown) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      seenHunk = true;
      appendMeta('hunk', line);
      continue;
    }
    if (!seenHunk) {
      // Hide raw `diff --git` / `index` / `---` / `+++` headers: show only from the first `@@`.
      if (/^(diff --git |index |--- |\+\+\+ )/.test(line)) continue;
      if (line.trim() === '') continue;
      appendMeta('meta', line);
      continue;
    }
    if (line.startsWith('\\')) {
      appendMeta('meta', line);
    } else if (line.startsWith('+')) {
      appendRow('add', newNo, '+', line.slice(1));
      newNo += 1;
    } else if (line.startsWith('-')) {
      appendRow('del', oldNo, '−', line.slice(1));
      oldNo += 1;
    } else {
      appendRow('ctx', newNo || null, ' ', line.slice(1));
      oldNo += 1;
      newNo += 1;
    }
  }
  if (lines.length > limit) {
    appendMeta('meta', `… (diff is long; showing the first ${limit} lines; export the patch for the full content)`);
  }
  return pre;
}

function makeDiffStatsEl(added, removed, binary = false) {
  const wrap = make('span', 'diff-stats');
  if (binary) {
    wrap.textContent = 'Binary';
  } else {
    wrap.appendChild(make('span', 'diff-add', `+${added}`));
    wrap.appendChild(make('span', 'diff-del', `−${removed}`));
  }
  return wrap;
}

function makeIconCopyButton(getText, title = 'Copy path') {
  const btn = make('button', 'icon-btn sm diff-copy-btn');
  btn.type = 'button';
  btn.title = title;
  btn.setAttribute('aria-label', title);
  const svg = icon('copy');
  btn.appendChild(svg);
  btn.addEventListener('click', async (event) => {
    event.preventDefault();
    event.stopPropagation();
    const ok = await copyToClipboard(getText());
    const use = svg.querySelector('use');
    if (use) use.setAttribute('href', ok ? '#i-check' : '#i-x');
    btn.classList.toggle('is-copied', ok);
    if (btn._copyTimer) clearTimeout(btn._copyTimer);
    btn._copyTimer = setTimeout(() => {
      if (use) use.setAttribute('href', '#i-copy');
      btn.classList.remove('is-copied');
    }, 1500);
  });
  return btn;
}

/**
 * Render a per-file diff / hash-manifest list into `listEl`.
 * Shared by the standalone run view and per-turn session boxes.
 * Returns aggregate { files, added, removed } for summary headers.
 */
function renderDiffFilesInto({ listEl, titleEl, noteEl, summary, patchText, onOpenFile = null }) {
  const wc = summary?.workspaceChanged;
  const files = Array.isArray(wc?.files) ? wc.files : [];
  const text = typeof patchText === 'string' ? patchText : null;
  // Accept both the LOOM header and the legacy BATON header (pre-rename patch files).
  const isManifest = typeof text === 'string' && /^# (?:LOOM|BATON) workspace patch manifest/m.test(text);
  const sections = text !== null && !isManifest ? parseDiffSections(text) : new Map();
  const manifest = text !== null && isManifest ? parseManifestSections(text) : new Map();
  let totalAdded = 0;
  let totalRemoved = 0;
  let totalBinary = false;

  if (titleEl) titleEl.textContent = files.length ? `Changed files (${files.length})` : 'Changed files';
  if (noteEl) {
    if (files.length === 0 && text !== null) {
      noteEl.hidden = false;
      noteEl.textContent = isManifest ? 'Not a git directory: only a file list and hashes are recorded (no unified diff); no files changed this time.' : 'No files changed.';
    } else if (isManifest) {
      noteEl.hidden = false;
      noteEl.textContent = 'This directory is not a git repository: there is no unified diff; the file list and hashes are shown below.';
    } else {
      noteEl.hidden = true;
      noteEl.textContent = '';
    }
  }
  listEl.replaceChildren();

  if (files.length === 0) {
    if (text === null) listEl.appendChild(make('li', 'muted small', 'No files changed.'));
    return { files: 0, added: 0, removed: 0, binary: false };
  }

  for (const file of files) {
    const li = make('li', 'diff-file');

    const buildHead = (tag) => {
      const head = make(tag, 'diff-file-head');
      const badge = make('span', `badge ${file.change ?? 'modified'}`, CHANGE_LABELS[file.change] ?? 'changed');
      head.appendChild(badge);
      const iconWrap = make('span', 'diff-file-icon', '');
      iconWrap.appendChild(icon('file'));
      head.appendChild(iconWrap);
      const canOpen = typeof onOpenFile === 'function' && typeof file.path === 'string' && file.path !== '';
      const pathEl = canOpen
        ? make('button', 'diff-path mono file-link', file.path || '')
        : make('span', 'diff-path mono', file.path || '');
      pathEl.title = canOpen ? `${file.path || ''} — open in right panel` : file.path || '';
      if (canOpen) {
        pathEl.type = 'button';
        pathEl.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          onOpenFile(file.path);
        });
      }
      head.appendChild(pathEl);
      const copyBtn = makeIconCopyButton(() => file.path || '');
      if (isManifest) {
        head.appendChild(make('span', 'diff-stats', 'Hash manifest'));
      }
      head.appendChild(copyBtn);
      return { head, badge, copyBtn };
    };

    if (isManifest) {
      const entry = manifest.get(normalizeDiffPath(file.path)) ?? null;
      const change = entry?.change ?? file.change;
      const { head, badge } = buildHead('summary');
      if (change && change !== file.change) {
        badge.textContent = CHANGE_LABELS[change] ?? 'changed';
        badge.className = `badge ${change}`;
      }
      const details = make('details', 'diff-details');
      details.appendChild(head);
      const before = entry?.before ?? file.sha256Before ?? null;
      const after = entry?.after ?? file.sha256After ?? null;
      const lines = [
        `Path: ${file.path}`,
        `Change: ${CHANGE_LABELS[change] ?? change ?? 'unknown'}`,
        `Before sha256: ${before ?? '(not present)'}`,
        `After sha256: ${after ?? '(not present)'}`,
      ];
      const body = make('div', 'diff-body');
      body.appendChild(make('pre', 'diff-manifest-pre', lines.join('\n')));
      details.appendChild(body);
      li.appendChild(details);
    } else {
      const section = sections.get(normalizeDiffPath(file.path)) ?? null;
      const stats = section ? diffStats(section.text) : null;
      if (stats) {
        totalAdded += stats.added;
        totalRemoved += stats.removed;
        if (stats.binary) totalBinary = true;
      }
      if (section) {
        const { head } = buildHead('summary');
        if (stats) {
          head.insertBefore(makeDiffStatsEl(stats.added, stats.removed, stats.binary), head.lastChild);
        }
        const details = make('details', 'diff-details');
        details.appendChild(head);
        const body = make('div', 'diff-body');
        if (stats?.binary) {
          body.appendChild(make('p', 'diff-binary-note', 'Binary file; no text diff.'));
        } else {
          body.appendChild(renderDiffPre(section.text));
        }
        details.appendChild(body);
        li.appendChild(details);
      } else {
        const { head } = buildHead('div');
        if (text === null) {
          head.insertBefore(make('span', 'diff-stats', 'Loading…'), head.lastChild);
        } else {
          head.insertBefore(make('span', 'diff-stats', 'No text changes'), head.lastChild);
        }
        const row = make('div', 'diff-file-row');
        row.appendChild(head);
        li.appendChild(row);
      }
    }
    listEl.appendChild(li);
  }
  return { files: files.length, added: totalAdded, removed: totalRemoved, binary: totalBinary };
}

async function requestPatch(runId) {
  try {
    const res = await fetch(`/api/runs/${runId}/patch`);
    if (!res.ok) return { ok: false, status: 'missing' };
    const text = await res.text();
    return { ok: true, text };
  } catch {
    return { ok: false, status: 'error' };
  }
}

/* ---------- standalone run: open / SSE / result ---------- */

function closeSource() {
  if (state.source) {
    try {
      state.source.close();
    } catch {
      /* ignore */
    }
    state.source = null;
  }
}

async function openRun(runId, fallback = null, { fromUnassigned = false, initial = false } = {}) {
  if (typeof runId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(runId)) return;
  closeSessionSources();
  state.sessionToken += 1;
  const token = ++state.openToken;
  resetRunView();
  state.currentRunId = runId;
  state.currentSession = null;
  state.selectedSessionId = null;
  saveSession(null);
  renderProjectTree();
  if (fallback) {
    state.runMeta.goal = fallback.goal ?? '';
    state.runMeta.dir = fallback.dir ?? '';
  }
  if (!initial) {
    setBackTarget(fromUnassigned || state.view === 'unassigned' ? 'unassigned' : 'project');
  }
  els.runGoal.textContent = state.runMeta.goal || 'Loading…';
  els.runMeta.textContent = state.runMeta.dir ? `Directory: ${state.runMeta.dir}` : '';
  els.runMeta.title = state.runMeta.dir || '';
  setStatus('In progress', 'running');
  setView('run');
  try {
    history.replaceState(null, '', `#${runId}`);
  } catch {
    /* ignore */
  }

  let summary = null;
  const data = await getJson(`/api/runs/${runId}`);
  if (data && typeof data === 'object' && data.runId) summary = data;
  if (token !== state.openToken || state.currentRunId !== runId) return;

  if (initial) {
    if (summary?.projectId && state.projects.some((p) => p.id === summary.projectId)) {
      state.selectedProjectId = summary.projectId;
      state.unassignedActive = false;
      expandProject(state.selectedProjectId);
      renderProjectTree();
      els.unassignedBtn.classList.remove('active');
      setBackTarget('project');
    } else {
      setBackTarget('unassigned');
    }
  }

  if (!summary) {
    els.runGoal.textContent = fallback?.goal || 'Task not found';
    els.runMeta.textContent = fallback?.dir ? `Directory: ${fallback.dir}` : '';
    setStatus('Incomplete', 'err');
    els.result.hidden = false;
    els.result.className = 'card result err';
    els.resultTitle.textContent = 'Task not found';
    els.resultReason.hidden = false;
    els.resultReason.textContent = 'This task record may have been deleted, or the data directory in the local service changed. Next: go back to the list and pick again.';
    els.liveBox.hidden = true;
    return;
  }

  applySummaryMeta(summary);

  if (summary.legacy) {
    state.legacyMode = true;
    state.lastSummary = summary;
    els.stopBtn.hidden = true;
    setStatus(statusLabel(summary.status), statusTone(summary.status));
    renderLegacyRun(summary);
    return;
  }

  if (isActiveStatus(summary.status)) {
    setStatus('In progress', 'running');
    const stopVisible = summary.status === 'queued' || summary.status === 'running';
    els.stopBtn.hidden = !stopVisible;
    startElapsedTimer(summary);
  } else {
    setStatus(statusLabel(summary.status), statusTone(summary.status));
  }
  connectSse(runId, token);
}

function connectSse(runId, token) {
  const es = new EventSource(`/api/runs/${runId}/events`);
  state.source = es;
  es.onmessage = (e) => {
    if (token !== state.openToken || state.currentRunId !== runId) return;
    let ev;
    try {
      ev = JSON.parse(e.data);
    } catch {
      return;
    }
    handleLiveEvent(ev);
  };
  es.addEventListener('summary', (e) => {
    let summary;
    try {
      summary = JSON.parse(e.data);
    } catch {
      return;
    }
    try {
      es.close();
    } catch {
      /* ignore */
    }
    if (state.source === es) state.source = null;
    if (token === state.openToken && state.currentRunId === runId) finishRun(runId, summary);
  });
  es.onerror = () => {
    if (state.source !== es) return;
    if (token !== state.openToken || state.currentRunId !== runId) return;
    if (!state.lastSummary) setStatus('Reconnecting…', 'running');
  };
}

function handleLiveEvent(ev) {
  if (!ev || typeof ev !== 'object') return;
  if (ev.type === 'run.started' || ev.type === 'run.queued' || ev.type === 'agent.launched') {
    if (!state.lastSummary) setStatus('In progress', 'running');
  }
  if (ev.type === 'agent.launched' && ev.payload?.agent) {
    const agent = ev.payload.agent;
    if (typeof agent.id === 'string' && !state.runMeta.agentId) state.runMeta.agentId = agent.id;
    if (typeof agent.version === 'string' && !state.runMeta.agentVersion) state.runMeta.agentVersion = agent.version;
    if (typeof ev.payload.permission === 'string' && !state.runMeta.permission) {
      state.runMeta.permission = ev.payload.permission;
    }
    updateRunMeta();
  }
  const entry = describeEvent(ev);
  if (entry) appendTimelineItem(entry);
}

/* ---------- standalone run: terminal result ---------- */

function resultReason(summary) {
  if (summary.status === 'failed') {
    const err = summary.error ?? {};
    const code = err.code;
    const reason = err.reason;
    let text;
    if (code === 'SPAWN_FAILED') {
      text = 'Could not start the agent process (Claude Code may be missing or not runnable on this machine). Next: make sure Claude Code is installed and signed in, then start a new session.';
    } else if (code === 'ADAPTER_ERROR') {
      text = 'Could not parse the agent output; the task stopped. Its output and any changes made are kept below.';
    } else if (code === 'AGENT_ERROR' && reason === 'nonzero_exit') {
      text = 'The agent run failed. Its output and any changes made are kept below.';
    } else if (code === 'AGENT_ERROR' && reason === 'agent_error') {
      text = 'The agent reported an error and ended the run. Its output and any changes made are kept below.';
    } else if (code === 'AGENT_ERROR' && reason === 'killed_by_signal') {
      text = 'The agent process was killed. Its output and any changes made are kept below.';
    } else if (code === 'INTERNAL_ERROR') {
      text = 'The shell hit a problem while wrapping up. Its output and any changes made are kept below.';
    } else {
      text = 'The task did not finish. Its output and any changes made are kept below.';
    }
    return { text, tech: typeof err.message === 'string' && err.message ? err.message : '' };
  }
  if (summary.status === 'cancelled') {
    return { text: 'You stopped the task; any changes and output remain.', tech: '' };
  }
  if (summary.status === 'incomplete') {
    return { text: 'This record never reached a terminal state (the local service may have been closed or interrupted). Output and changes remain.', tech: '' };
  }
  if (summary.status === 'budget_exceeded') {
    return { text: 'The legacy record was stopped.', tech: '' };
  }
  return { text: '', tech: '' };
}

function buildResultMeta(summary, { legacy = false } = {}) {
  const parts = [];
  if (summary.goal) parts.push(`Goal: ${clip(summary.goal, 42)}`);
  if (legacy) {
    if (summary.provider?.name) parts.push(`Model service: ${summary.provider.name}`);
    parts.push('Source: Legacy record');
  } else {
    const agent = agentById(summary.agent?.id);
    const name = agent?.displayName || summary.agent?.id || '—';
    const version = summary.agent?.version ? ` ${summary.agent.version}` : '';
    parts.push(`agent: ${name}${version}`);
    parts.push(`Permission: ${humanPermissionLabel(summary.agent?.id, summary.agent?.permission)}`);
  }
  parts.push(`Duration: ${formatDuration(summary.durationMs)}`);
  parts.push(`exit code: ${summary.exitCode !== null && summary.exitCode !== undefined ? summary.exitCode : '—'}`);
  if (summary.clockAnomaly) parts.push('(system clock moved back; duration counted as 0)');
  return parts.join(' · ');
}

function outsidePathsText(summary) {
  const outside = Array.isArray(summary?.outsideChanges) ? summary.outsideChanges : [];
  if (!outside.length) return null;
  const paths = [...new Set(outside.flatMap((o) => (Array.isArray(o.paths) ? o.paths : [])))];
  const gitChanged = outside.some((o) => o.gitChanged === true);
  const detail = outside
    .map((o) => (typeof o.detail === 'string' ? o.detail : o.detail && typeof o.detail === 'object' ? JSON.stringify(o.detail) : ''))
    .find((d) => typeof d === 'string' && d);
  return {
    text: paths.length
      ? `agent changed files or git outside the project directory (recorded only, not blocked): ${paths.join(', ')}`
      : 'agent changed files or git outside the project directory (recorded only, not blocked)',
    title: [paths.join('\n'), detail ?? ''].filter(Boolean).join('\n'),
    gitChanged,
  };
}

function renderOutsideNote(summary) {
  const info = outsidePathsText(summary);
  if (!info) {
    els.outsideNote.hidden = true;
    els.outsideNote.textContent = '';
    els.outsideNote.title = '';
    return;
  }
  els.outsideNote.textContent = info.text;
  els.outsideNote.title = info.title;
  els.outsideNote.dataset.git = info.gitChanged ? '1' : '0';
  els.outsideNote.hidden = false;
}

function renderCommandsInto(listEl, commands) {
  listEl.replaceChildren();
  const list = Array.isArray(commands) ? commands : [];
  if (!list.length) {
    listEl.appendChild(make('li', 'muted small', 'The agent did not run any commands this time (or produced no command output).'));
    return;
  }
  for (const cmd of list) {
    const li = make('li', 'command-item');
    const head = make('div', 'command-head');
    const cmdText = cmd.command || cmd.summary || '(command)';
    const code = make('code', 'command-text', cmdText);
    code.title = cmdText;
    head.appendChild(code);
    if (cmd.description) head.appendChild(make('span', 'command-desc', clip(cmd.description, 80)));
    const chips = make('span', 'command-chips');
    if (typeof cmd.exitCode === 'number') {
      chips.appendChild(make('span', `chip ${cmd.exitCode === 0 ? 'ok' : 'err'}`, `exit ${cmd.exitCode}`));
    } else if (cmd.ok === false) {
      chips.appendChild(make('span', 'chip warn', 'Failed'));
    } else {
      chips.appendChild(make('span', 'chip', 'exit unknown'));
    }
    head.appendChild(chips);
    li.appendChild(head);

    const output = typeof cmd.output === 'string' ? cmd.output : '';
    const omitted = cmd.truncated && typeof cmd.truncated.omittedBytes === 'number' ? cmd.truncated.omittedBytes : 0;
    const details = make('details', 'command-details');
    if (typeof cmd.exitCode === 'number' && cmd.exitCode !== 0) details.open = true;
    details.appendChild(make('summary', 'command-summary', output ? 'View output' : 'View output (no output)'));
    details.appendChild(make('pre', 'command-output', output || '(no output)'));
    if (omitted > 0) {
      details.appendChild(make('p', 'trunc-note', `Output is long and was truncated (about ${formatBytes(omitted)} omitted).`));
    }
    li.appendChild(details);
    listEl.appendChild(li);
  }
}

function renderCommands(summary) {
  els.commandsBox.hidden = false;
  renderCommandsInto(els.commandsList, summary.commands);
}

function renderResult(summary) {
  const tone = summary.status === 'succeeded' ? 'ok' : summary.status === 'failed' ? 'err' : summary.status === 'cancelled' ? 'muted' : 'warn';
  els.result.hidden = false;
  els.result.className = `card result ${tone}`;
  els.resultTitle.textContent = RESULT_TITLES[summary.status] ?? 'Incomplete';

  const info = resultReason(summary);
  els.resultReason.hidden = !info.text;
  els.resultReason.textContent = info.text;
  els.errorDetail.hidden = !info.tech;
  if (!info.tech) els.errorDetail.open = false;
  els.errorDetailText.textContent = info.tech;

  els.resultMeta.textContent = buildResultMeta(summary);
  els.resultMeta.title = summary.goal ? `Goal: ${summary.goal}` : '';

  renderOutsideNote(summary);

  if (typeof summary.finalText === 'string' && summary.finalText.trim() !== '') {
    els.resultTextBox.hidden = false;
    setMarkdown(els.resultText, summary.finalText);
  } else {
    els.resultTextBox.hidden = true;
    els.resultText.dataset.mdText = '';
    els.resultText.innerHTML = '';
  }

  renderResultActions(summary);
  renderCommands(summary);
  renderDiff(summary);
  loadActions(summary.runId);
}

function renderLegacyRun(summary) {
  els.liveBox.hidden = true;
  els.result.hidden = false;
  const tone = summary.status === 'succeeded' ? 'ok' : summary.status === 'failed' ? 'err' : 'muted';
  els.result.className = `card result ${tone}`;
  els.resultTitle.textContent = `Legacy record · ${statusLabel(summary.status)}`;

  els.resultReason.hidden = false;
  els.resultReason.textContent = 'This is a task record left by the legacy version; only basic info is shown read-only, and the legacy event format no longer parses timeline or command output.';
  const errMsg = summary.error && typeof summary.error.message === 'string' ? summary.error.message : '';
  els.errorDetail.hidden = !errMsg;
  if (!errMsg) els.errorDetail.open = false;
  els.errorDetailText.textContent = errMsg;

  els.resultMeta.textContent = buildResultMeta(summary, { legacy: true });
  els.resultMeta.title = summary.goal ? `Goal: ${summary.goal}` : '';
  renderOutsideNote(summary);

  if (typeof summary.finalText === 'string' && summary.finalText.trim() !== '') {
    els.resultTextBox.hidden = false;
    setMarkdown(els.resultText, summary.finalText);
  } else {
    els.resultTextBox.hidden = true;
    els.resultText.dataset.mdText = '';
    els.resultText.innerHTML = '';
  }

  els.resultActions.replaceChildren();
  els.resultActions.hidden = true;
  els.actionNote.hidden = true;
  els.actionsBox.hidden = true;
  els.actionsList.replaceChildren();
  els.commandsBox.hidden = true;
  els.commandsList.replaceChildren();

  const files = Array.isArray(summary.filesChanged) ? summary.filesChanged : [];
  if (files.length > 0) {
    els.diffBox.hidden = false;
    els.diffTitle.textContent = `Changed files (${files.length})`;
    els.diffNote.hidden = false;
    els.diffNote.textContent = 'Legacy record: only the list of changed files is shown, without diff content.';
    els.diffFiles.replaceChildren();
    for (const f of files) {
      const li = make('li', 'diff-file');
      const head = make('div', 'diff-file-head');
      head.appendChild(make('span', `badge ${f.change ?? 'modified'}`, CHANGE_LABELS[f.change] ?? 'changed'));
      const pathEl = make('span', 'diff-path', f.path || '');
      pathEl.title = f.path || '';
      head.appendChild(pathEl);
      li.appendChild(head);
      els.diffFiles.appendChild(li);
    }
  } else {
    els.diffBox.hidden = true;
    els.diffNote.hidden = true;
    els.diffFiles.replaceChildren();
  }
}

function renderDiff(summary) {
  const wc = summary.workspaceChanged;
  if (!wc) {
    els.diffBox.hidden = true;
    return;
  }
  els.diffBox.hidden = false;
  const patch = state.patch && state.patch.runId === summary.runId ? state.patch : null;
  const patchText = patch && patch.status === 'ok' ? patch.text : null;
  const patchState = patch ? patch.status : 'loading';
  if (patch && (patch.status === 'missing' || patch.status === 'error')) {
    els.diffNote.hidden = false;
    els.diffNote.textContent = patch.status === 'missing' ? 'No patch file available to show; only the changed files are listed below.' : 'Failed to read the patch; only the changed files are listed below.';
  }
  renderDiffFilesInto({ listEl: els.diffFiles, titleEl: els.diffTitle, noteEl: null, summary, patchText });
  if (patchText === null && patchState === 'loading' && els.diffNote.textContent === '') {
    els.diffNote.hidden = false;
    els.diffNote.textContent = 'Loading patch…';
  }
}

async function loadPatch(runId) {
  state.patch = { runId, status: 'loading', text: null };
  if (state.lastSummary && state.lastSummary.runId === runId) renderDiff(state.lastSummary);
  const result = await requestPatch(runId);
  if (state.currentRunId !== runId) return;
  if (result.ok) state.patch = { runId, status: 'ok', text: result.text };
  else state.patch = { runId, status: result.status, text: null };
  if (state.lastSummary && state.lastSummary.runId === runId) renderDiff(state.lastSummary);
}

async function getPatchText(runId, { force = false } = {}) {
  if (!force && state.patch && state.patch.runId === runId && state.patch.status === 'ok') {
    return { ok: true, text: state.patch.text };
  }
  const result = await requestPatch(runId);
  if (result.ok) state.patch = { runId, status: 'ok', text: result.text };
  else state.patch = { runId, status: result.status, text: null };
  return result;
}

function triggerDownload(text, filename, mimeType = 'text/plain;charset=utf-8') {
  try {
    const blob = new Blob([text], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

/* ---------- standalone actions ---------- */

function setActionNote(text) {
  if (!text) {
    els.actionNote.hidden = true;
    els.actionNote.textContent = '';
    return;
  }
  els.actionNote.textContent = text;
  els.actionNote.hidden = false;
}

async function recordAction(runId, type) {
  const result = await apiJson(`/api/runs/${runId}/actions`, { method: 'POST', body: { type } });
  if (!result.ok) {
    return {
      ok: false,
      status: result.status,
      code: result.data?.code ?? '',
      error: result.data?.error ?? '',
    };
  }
  return { ok: true, action: result.data?.action };
}

function actionErrorText(result) {
  if (result.status === 409) return 'The task has not finished yet; this action cannot be recorded right now.';
  if (result.status === 404) return 'Could not find the action log for this task.';
  if (result.status === 0) return 'Could not reach the local service.';
  return 'The local service did not accept this action.';
}

function renderActionsList(runId) {
  els.actionsList.replaceChildren();
  if (!state.actions.length) {
    els.actionsBox.hidden = true;
    return;
  }
  els.actionsBox.hidden = false;
  for (const record of state.actions) {
    const li = document.createElement('li');
    const label = ACTION_LABELS[record.type] ?? 'action';
    let detail = '';
    if (record.type === 'export_patch') {
      const count = Array.isArray(record.payload?.files) ? record.payload.files.length : 0;
      detail = ` (${count} file${count === 1 ? '' : 's'})`;
    }
    const time = formatTime(record.ts);
    li.textContent = `${label}${detail}${time ? ` · ${time}` : ''}`;
    els.actionsList.appendChild(li);
  }
}

async function loadActions(runId) {
  if (state.currentRunId !== runId) return;
  let actions = [];
  const data = await getJson(`/api/runs/${runId}/actions`);
  if (Array.isArray(data?.actions)) actions = data.actions;
  if (state.currentRunId !== runId) return;
  state.actions = actions;
  renderActionsList(runId);
}

async function exportPatch(runId) {
  const patch = await getPatchText(runId);
  if (!patch.ok) {
    setActionNote('No patch file available to export.');
    return;
  }
  const record = await recordAction(runId, 'export_patch');
  if (record.ok) {
    setActionNote('Patch exported and recorded in the action log.');
  } else {
    setActionNote('Patch exported, but the action log was not written: ' + actionErrorText(record));
  }
  if (state.currentRunId === runId) {
    if (state.lastSummary && state.lastSummary.runId === runId) renderDiff(state.lastSummary);
    await loadActions(runId);
  }
  triggerDownload(patch.text, `loom-${runId}.patch`);
}

async function copyPatch(runId) {
  const patch = await getPatchText(runId);
  if (!patch.ok) {
    setActionNote('No patch content to copy.');
    return;
  }
  const copied = await copyToClipboard(patch.text);
  setActionNote(copied ? 'Patch content copied to the clipboard.' : 'Copy failed; use "Export patch" to download instead.');
}

async function markDone(runId) {
  const record = await recordAction(runId, 'mark_done');
  if (record.ok) setActionNote('Marked done and recorded in the action log.');
  else setActionNote('Could not mark done: ' + actionErrorText(record));
  await loadActions(runId);
}

function retrySameGoal(summary) {
  const project = summary.projectId ? state.projects.find((p) => p.id === summary.projectId) : null;
  if (!project) {
    setActionNote('This task does not match any added project; add the project directory on the left first, then start a new session.');
    return;
  }
  if (state.selectedProjectId !== project.id) {
    state.selectedProjectId = project.id;
    saveProject(project.id);
    expandProject(project.id);
    renderProjectTree();
  }
  state.unassignedActive = false;
  els.unassignedBtn.classList.remove('active');
  startNewSession({
    goal: summary.goal ?? '',
    agentId: summary.agent?.id ?? null,
    permission: summary.agent?.permission ?? null,
  });
}

function makeResultButton(label, handler, { primary = false, iconName = '' } = {}) {
  const btn = make('button', primary ? 'primary' : 'secondary');
  btn.type = 'button';
  if (iconName) btn.appendChild(icon(iconName, 'icon-sm'));
  const labelEl = make('span', 'btn-label', label);
  btn.appendChild(labelEl);
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      await handler();
    } finally {
      btn.disabled = false;
    }
  });
  return btn;
}

function renderResultActions(summary) {
  els.resultActions.replaceChildren();
  els.actionNote.hidden = true;
  els.actionNote.textContent = '';
  if (summary.legacy) {
    els.resultActions.hidden = true;
    return;
  }
  els.resultActions.hidden = false;
  const runId = summary.runId;
  const terminal = ACTIONABLE_STATUSES.has(summary.status);
  const hasPatch = Boolean(summary.workspaceChanged);
  const canRetry = Boolean(summary.goal && summary.projectId && state.projects.some((p) => p.id === summary.projectId));

  if (terminal && hasPatch) {
    els.resultActions.appendChild(makeResultButton('Export patch', () => exportPatch(runId), { primary: true, iconName: 'download' }));
    els.resultActions.appendChild(makeResultButton('Copy patch', () => copyPatch(runId), { iconName: 'copy' }));
  }
  if (terminal) {
    els.resultActions.appendChild(makeResultButton('Mark done', () => markDone(runId), { primary: !hasPatch, iconName: 'check' }));
  }
  if (canRetry) {
    els.resultActions.appendChild(makeResultButton('New session with same goal', async () => retrySameGoal(summary), { iconName: 'rotate-ccw' }));
  }
  els.resultActions.hidden = els.resultActions.children.length === 0;
}

function finishRun(runId, summary) {
  if (state.currentRunId !== runId) return;
  stopElapsedTimer();
  state.lastSummary = summary;
  state.legacyMode = summary.legacy === true;
  applySummaryMeta(summary);
  els.stopBtn.hidden = true;
  els.stopBtn.disabled = false;
  setBtnLabel(els.stopBtn, 'Stop');
  setStatus(statusLabel(summary.status), statusTone(summary.status));

  if (summary.legacy) {
    renderLegacyRun(summary);
    refreshAfterTerminal();
    return;
  }

  if (!els.timeline.children.length) {
    els.timelineEmpty.hidden = false;
    els.timelineEmpty.textContent = 'No process recorded for this run.';
  }

  if (summary.workspaceChanged) state.patch = { runId, status: 'loading', text: null };
  else state.patch = null;

  renderResult(summary);
  if (summary.workspaceChanged) loadPatch(runId);
  refreshAfterTerminal();
  scrollToResult(runId);
}

function refreshAfterTerminal() {
  loadUnassigned({ showView: false });
  scheduleSidebarRefresh(true);
}

function scrollToResult(runId) {
  if (state.currentRunId !== runId) return;
  const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const doScroll = () => {
    if (state.currentRunId !== runId) return;
    try {
      els.result.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
    } catch {
      try {
        els.result.scrollIntoView();
      } catch {
        /* ignore */
      }
    }
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(doScroll);
  else doScroll();
}

/* ---------- standalone stop / back ---------- */

async function stopRun() {
  const runId = state.currentRunId;
  if (!runId || state.legacyMode) return;
  if (state.lastSummary) return;
  els.stopBtn.disabled = true;
  setBtnLabel(els.stopBtn, 'Stopping…');
  const result = await apiJson(`/api/runs/${runId}/cancel`, { method: 'POST', body: {} });
  if (result.status === 0) {
    els.stopBtn.disabled = false;
    setBtnLabel(els.stopBtn, 'Stop');
    setStatus('Stop failed; try again', 'err');
    return;
  }
  if (result.status === 202) {
    setBtnLabel(els.stopBtn, 'Stopping…');
    setStatus('Stopping…', 'running');
    return;
  }
  if (result.ok) {
    els.stopBtn.hidden = true;
    if (result.data?.cancelled === false && result.data?.status) {
      setStatus(statusLabel(result.data.status), statusTone(result.data.status));
    }
    return;
  }
  if (result.status === 409) {
    els.stopBtn.hidden = true;
    setStatus('Finished', 'muted');
    return;
  }
  els.stopBtn.disabled = false;
  setBtnLabel(els.stopBtn, 'Stop');
  setStatus('Stop failed; try again', 'err');
}

function backFromRun() {
  closeSource();
  stopElapsedTimer();
  state.currentRunId = null;
  state.lastSummary = null;
  try {
    history.replaceState(null, '', location.pathname);
  } catch {
    /* ignore */
  }
  if (state.backTarget === 'unassigned' || !currentProject()) {
    showUnassigned();
    return;
  }
  selectProject(state.selectedProjectId, { show: true, toggle: false });
}

/* ======================================================================== */
/* Session page: multi-turn continuous timeline                              */
/* ======================================================================== */

function sessionProjectDir(session) {
  const project = state.projects.find((p) => p.id === session?.projectId);
  return project?.dir || session?.workspaceDir || '';
}

function latestExportableView() {
  const views = [...state.turnViews.values()].filter((v) => v.finalized && v.summary?.workspaceChanged);
  return views.length ? views[views.length - 1] : null;
}

function renderSessionHeader() {
  const session = state.currentSession;
  if (!session) return;
  if (!state.editingTitle) {
    els.sessionTitleInput.value = session.title || '';
    els.sessionTitleInput.readOnly = true;
    els.sessionTitleInput.hidden = true;
    els.sessionTitleText.hidden = false;
    els.sessionTitleText.textContent = session.title || 'Untitled session';
    els.sessionTitleText.title = session.title || '';
  }
  els.sessionTitleEdit.hidden = Boolean(state.editingTitle);
  els.sessionTitleSave.hidden = !state.editingTitle;
  els.sessionTitleCancel.hidden = !state.editingTitle;
  els.sessionTitleError.hidden = true;

  const project = state.projects.find((p) => p.id === session.projectId) ?? null;
  if (els.sessionProjectName) els.sessionProjectName.textContent = project?.name || project?.dir || '';
  if (els.sessionCrumbTitle) els.sessionCrumbTitle.textContent = session.title || 'Untitled session';
  if (els.newSessionCrumb) els.newSessionCrumb.textContent = project?.name || project?.dir || 'Project';

  const dir = sessionProjectDir(session);
  const agentTxt = agentName(session.agent);
  const permTxt = humanPermissionLabel(session.agent, session.permission);
  els.sessionMeta.textContent = `agent: ${agentTxt} · Permission: ${permTxt}`;
  els.sessionMeta.title = dir;
  if (els.sessionDetailDir) {
    els.sessionDetailDir.textContent = dir || '—';
    els.sessionDetailDir.title = dir || '';
  }
  if (els.sessionDetailAgent) els.sessionDetailAgent.textContent = agentTxt;
  if (els.sessionDetailPermission) els.sessionDetailPermission.textContent = permTxt;
  if (els.sessionDetailId) els.sessionDetailId.textContent = session.id || '—';

  const status = session.running ? 'running' : session.lastStatus ?? 'queued';
  els.sessionStatus.textContent = statusLabel(status);
  els.sessionStatus.className = `status sr-only ${statusTone(status)}`;
  const turns = session.turnCount ?? session.turns?.length ?? 0;
  els.sessionTurnCount.textContent = `${turns} turn${turns === 1 ? '' : 's'}`;
  if (els.sessionAgentLabel) els.sessionAgentLabel.textContent = agentTxt;
  if (els.sessionUpdated) els.sessionUpdated.textContent = session.updatedAt ? formatTime(session.updatedAt) : '';
  if (els.composerAgentName) els.composerAgentName.textContent = agentTxt;
  setElementIcon(els.composerAgentName?.closest?.('.agent-chip'), agentIconId(session.agent));

  const active = Boolean(session.running || session.activeRunId);
  if (els.composerPermissionChip) {
    const permText = humanPermissionLabel(session.agent, session.permission);
    els.composerPermissionChip.textContent = permText;
    els.composerPermissionChip.title = humanPermissionDescription(session.agent, session.permission);
  }
  updateSessionModelControls();
  if (els.sessionRunningBar) els.sessionRunningBar.hidden = !active;
  els.sessionStopBtn.hidden = !session.activeRunId;
  if (els.sessionExportBtn) els.sessionExportBtn.hidden = !latestExportableView();
  updateSessionComposerState();
  updateActiveTurnDuration();
}

function updateSessionModelControls() {
  const session = state.currentSession;
  if (!session) return;
  const agent = agentById(session.agent);
  const value = normalizeModelValue(session.model);
  if (els.modelTriggerSessionName) els.modelTriggerSessionName.textContent = modelDisplayName(agent, value);
  if (els.modelTriggerSession) {
    const disabled = Boolean(session.running || state.sendingTurn);
    els.modelTriggerSession.disabled = disabled;
    els.modelTriggerSession.title = session.running
      ? 'This turn is running; you can change the model after it ends or stops (takes effect next turn)'
      : 'Choose model (takes effect next turn)';
  }
}

async function updateSessionModel(value) {
  const session = state.currentSession;
  if (!session || session.running) return;
  const next = normalizeModelValue(value);
  if (next === normalizeModelValue(session.model)) return;
  if (els.modelTriggerSession) els.modelTriggerSession.disabled = true;
  const result = await apiJson(`/api/sessions/${encodeURIComponent(session.id)}`, {
    method: 'PATCH',
    body: { model: next },
  });
  if (state.currentSession !== session) return;
  if (result.status === 0) {
    setTurnError('Could not reach the local service; model was not saved. Next: make sure LOOM is still running and retry.');
    updateSessionModelControls();
    return;
  }
  if (!result.ok) {
    setTurnError('Could not save the model choice. Next: make sure the local service is healthy and retry.');
    updateSessionModelControls();
    return;
  }
  setTurnError('');
  session.model = result.data?.model ?? next;
  updateSessionModelControls();
}

function updateSessionComposerState() {
  const session = state.currentSession;
  if (!session) return;
  const running = Boolean(session.running);
  const resumable = Boolean(session.resumable);
  const followupSupported = agentSupportsFollowup(session.agent);
  const canAppend = running && Boolean(session.activeRunId) && followupSupported;
  const canSend = canAppend || (!running && resumable);
  els.turnSendBtn.disabled = state.sendingTurn || !canSend;
  els.turnGoal.disabled = state.sendingTurn || !canSend;
  updateSessionModelControls();
  els.sessionStopBtn.hidden = !session.activeRunId;
  if (els.composerMode) {
    if (canAppend) {
      els.composerMode.hidden = false;
      els.composerMode.textContent = 'Follow-ups are queued';
    } else if (running && !followupSupported) {
      els.composerMode.hidden = false;
      els.composerMode.textContent = 'No mid-run follow-ups';
    } else {
      els.composerMode.hidden = true;
      els.composerMode.textContent = '';
    }
  }
  if (canAppend) {
    els.turnGoal.placeholder = 'This turn is still running; you can keep talking (messages are queued)';
    els.turnHint.textContent =
      'The agent is running: messages sent now go to the queue above and are handled within this turn; you can also click "Stop" at any time (undelivered queued messages stay paused in the queue).';
  } else if (running && !followupSupported) {
    const hint = followupUnsupportedHint(session.agent);
    els.turnGoal.placeholder = hint;
    els.turnHint.textContent = hint;
  } else if (running) {
    els.turnGoal.placeholder = 'Stopping…';
    els.turnHint.textContent = 'The agent is stopping… wait for this turn to end before continuing.';
  } else if (!resumable) {
    els.turnGoal.placeholder = 'The first turn has not succeeded yet; follow-ups are unavailable';
    els.turnHint.textContent = 'The first turn has not succeeded yet (no agent session ID to resume); follow-ups are unavailable—start a new session instead.';
  } else {
    els.turnGoal.placeholder = 'Say something more…';
    if (!followupSupported) {
      const name = agentById(session.agent)?.displayName || session.agent || 'this agent';
      els.turnHint.textContent = `Sent messages continue in the same session (keeping the first turn's permission); ${name} does not support appending while running, but you can continue chatting after this turn ends.`;
    } else {
      els.turnHint.textContent = 'Sent messages continue in the same session (keeping the first turn\'s permission); while running you can append more messages, which are queued for the agent to handle within this turn.';
    }
  }
  els.turnGoal.title = els.turnHint.textContent;
}

function updateActiveTurnDuration() {
  const session = state.currentSession;
  if (!session || !session.running) {
    if (els.sessionRunningText && session && !session.running) els.sessionRunningText.textContent = 'Running';
    if (inSubagentMode()) updateSubagentLiveDuration();
    return;
  }
  const view = [...state.turnViews.values()].find((v) => v.active);
  if (!view) {
    if (els.sessionRunningText) els.sessionRunningText.textContent = 'Running';
    if (inSubagentMode()) updateSubagentLiveDuration();
    return;
  }
  let base = view.startedAtMs;
  if (!base) {
    const now = Date.now();
    view.startedAtMs = now;
    base = now;
  }
  const elapsed = formatClock(Date.now() - base);
  if (els.sessionRunningText) {
    els.sessionRunningText.textContent = `Running · Turn ${view.turnIndex} · working for ${elapsed}`;
  }
  if (!view.finalized) renderTurnSummaryRow(view);
  if (inSubagentMode()) updateSubagentLiveDuration();
}

function ensureSessionElapsedTimer() {
  if (state.sessionElapsedTimer) return;
  state.sessionElapsedTimer = setInterval(() => {
    if (state.sessionToken && state.currentSession?.running) updateActiveTurnDuration();
  }, 1000);
}

function setTurnStatus(view, status, durationMs) {
  view.article.dataset.status = status;
  if (typeof durationMs === 'number' && view.summary) {
    renderTurnSummaryRow(view);
  }
}

/* ---------- auto-scroll ---------- */

function sessionScroller() {
  return state.view === 'session' && els.sessionScroll ? els.sessionScroll : null;
}

function inSubagentMode() {
  return state.view === 'session' && Boolean(state.subagentView?.activeKey);
}

function nearBottom() {
  const sc = sessionScroller();
  if (sc) return sc.scrollHeight - sc.scrollTop - sc.clientHeight <= 8;
  const doc = document.documentElement;
  return doc.scrollHeight - window.scrollY - window.innerHeight <= 4;
}

function scrollTurnsToBottom(force = false) {
  if (inSubagentMode()) return;
  if (!force && !state.followBottom) return;
  const sc = sessionScroller();
  if (sc) {
    try {
      sc.scrollTop = sc.scrollHeight;
    } catch {
      /* ignore */
    }
    return;
  }
  try {
    window.scrollTo(0, document.documentElement.scrollHeight);
  } catch {
    /* ignore */
  }
}

function updateJumpLatestButton() {
  if (inSubagentMode()) {
    if (els.jumpLatestBtn) els.jumpLatestBtn.hidden = true;
    return;
  }
  const sc = sessionScroller();
  if (sc) {
    const detached = state.view === 'session' && !nearBottom() && sc.scrollHeight > sc.clientHeight + 80;
    els.jumpLatestBtn.hidden = !detached;
    return;
  }
  const doc = document.documentElement;
  const detached = state.view === 'session' && !nearBottom() && doc.scrollHeight > window.innerHeight + 80;
  els.jumpLatestBtn.hidden = !detached;
}

/* ---------- read-only subagent view + Main <-> subagent breadcrumb (issue #11) ---------- */

function collectSessionSubagents() {
  const turns = [];
  for (const view of state.turnViews.values()) {
    turns.push({
      runId: view.runId,
      turnIndex: view.turnIndex,
      active: Boolean(view.active && !view.finalized),
      finalized: Boolean(view.finalized),
      summary: view.summary ?? null,
      status: view.summary?.status ?? null,
      steps: view.steps,
    });
  }
  return collectSubagents(turns);
}

function subagentOpenState(key) {
  if (!(state.subagentOpen instanceof Map)) state.subagentOpen = new Map();
  let entry = state.subagentOpen.get(key);
  if (!entry) {
    entry = { openKeys: new Set(['result']), expandedOutputs: new Set(), promptSeeded: false };
    state.subagentOpen.set(key, entry);
  }
  return entry;
}

function resetSubagentMode() {
  state.subagentView = reduceSubagentNav(state.subagentView, { type: 'view-changed' });
  state.subagentMenuOpen = false;
  state.subagentActive = null;
  if (typeof document !== 'undefined' && document.body) document.body.removeAttribute('data-session-mode');
  if (els.subagentView) els.subagentView.hidden = true;
  if (els.sessionViewSlot) els.sessionViewSlot.hidden = true;
  if (els.subagentMenu) els.subagentMenu.hidden = true;
  if (els.subagentSwitchBtn) els.subagentSwitchBtn.setAttribute('aria-expanded', 'false');
  if (els.subagentNotice) {
    els.subagentNotice.hidden = true;
    els.subagentNotice.textContent = '';
  }
}

function renderSubagentNotice() {
  if (!els.subagentNotice) return;
  const notice = state.subagentView?.notice || '';
  els.subagentNotice.textContent = notice;
  els.subagentNotice.hidden = !notice || inSubagentMode();
}

function renderSubagentNavigation(subagents, resolved) {
  const slot = els.sessionViewSlot;
  if (!slot) return;
  const has = subagents.length > 0 && state.view === 'session' && Boolean(state.currentSession);
  slot.hidden = !has;
  if (!has) {
    if (state.subagentMenuOpen) closeSubagentMenu(false);
    return;
  }
  const active = resolved?.active ?? null;
  const chainEl = els.subagentCrumbChain;
  if (chainEl) {
    chainEl.replaceChildren();
    if (!active) {
      const cur = make('span', 'crumb-btn subagent-crumb-current', SUBAGENT_COPY.mainCrumb);
      cur.setAttribute('aria-current', 'page');
      chainEl.appendChild(cur);
    } else {
      const mainBtn = make('button', 'crumb-btn subagent-crumb-main', SUBAGENT_COPY.mainCrumb);
      mainBtn.type = 'button';
      mainBtn.title = 'Back to Main';
      mainBtn.setAttribute('aria-label', 'Back to Main');
      mainBtn.addEventListener('click', () => leaveSubagentView());
      chainEl.appendChild(mainBtn);
      const ancestors = (resolved?.chain || []).slice(0, -1);
      for (const anc of ancestors) {
        chainEl.appendChild(make('span', 'crumb-sep crumb-chevron', '›'));
        const btn = make('button', 'crumb-btn subagent-crumb-ancestor', truncateSubagentLabel(anc.label, 28));
        btn.type = 'button';
        btn.title = anc.label;
        btn.setAttribute('aria-label', `Go to parent subagent: ${anc.label}`);
        btn.dataset.subagentKey = anc.key;
        btn.addEventListener('click', () => enterSubagentView(anc.key));
        chainEl.appendChild(btn);
      }
    }
  }
  if (els.subagentSwitchLabel) {
    if (!active) {
      els.subagentSwitchLabel.textContent = subagentsButtonLabel(subagents.length);
    } else {
      els.subagentSwitchLabel.textContent = active.shortLabel;
    }
  }
  if (els.subagentSwitchBtn) {
    if (!active) {
      els.subagentSwitchBtn.setAttribute('aria-label', `${subagentsButtonLabel(subagents.length)}. ${SUBAGENT_COPY.switchView}`);
      els.subagentSwitchBtn.title = `Switch view: Main or ${subagents.length} subagent${subagents.length === 1 ? '' : 's'}`;
      els.subagentSwitchBtn.removeAttribute('aria-current');
    } else {
      els.subagentSwitchBtn.setAttribute('aria-label', `Subagent: ${active.label}. ${SUBAGENT_COPY.switchView}`);
      els.subagentSwitchBtn.title = active.label;
      els.subagentSwitchBtn.setAttribute('aria-current', 'page');
    }
  }
  if (state.subagentMenuOpen) {
    renderSubagentMenu(subagents, active ? active.key : null);
  } else if (els.subagentMenu) {
    els.subagentMenu.hidden = true;
    if (els.subagentSwitchBtn) els.subagentSwitchBtn.setAttribute('aria-expanded', 'false');
  }
}

function renderSubagentMenu(subagents, activeKey) {
  const menu = els.subagentMenu;
  if (!menu) return;
  menu.replaceChildren();
  const makeOption = (label, className) => {
    const btn = make('button', className);
    btn.type = 'button';
    btn.setAttribute('role', 'option');
    return btn;
  };
  const mainOpt = makeOption(SUBAGENT_COPY.mainSessionOption, `subagent-menu-item${activeKey == null ? ' is-selected' : ''}`);
  mainOpt.setAttribute('aria-selected', String(activeKey == null));
  mainOpt.appendChild(make('span', 'subagent-menu-item-label', SUBAGENT_COPY.mainSessionOption));
  mainOpt.addEventListener('click', () => {
    closeSubagentMenu(false);
    leaveSubagentView();
  });
  menu.appendChild(mainOpt);
  const groups = groupSubagentsForMenu(subagents, activeKey, { now: Date.now() });
  for (const group of groups) {
    const head = make('div', 'subagent-menu-group', `Turn ${group.turnIndex}`);
    head.setAttribute('role', 'presentation');
    menu.appendChild(head);
    for (const item of group.items) {
      const btn = makeOption(
        item.label,
        `subagent-menu-item${item.selected ? ' is-selected' : ''}${item.depth > 0 ? ' is-nested' : ''}`,
      );
      btn.setAttribute('aria-selected', String(item.selected));
      btn.dataset.subagentKey = item.key;
      btn.title = item.label;
      if (item.depth > 0) btn.style.paddingLeft = `${8 + item.depth * 14}px`;
      btn.appendChild(make('span', 'subagent-menu-item-label', item.shortLabel));
      if (item.background) btn.appendChild(make('span', 'subagent-type', SUBAGENT_COPY.background));
      const badge = make('span', `chip ${item.statusTone} subagent-menu-status`);
      if (item.status === 'running') badge.appendChild(make('span', 'spinner subagent-spinner'));
      badge.appendChild(make('span', '', item.statusLabel));
      btn.appendChild(badge);
      if (item.durationText) btn.appendChild(make('span', 'subagent-menu-duration', item.durationText));
      btn.addEventListener('click', () => {
        closeSubagentMenu(false);
        enterSubagentView(item.key);
      });
      menu.appendChild(btn);
    }
  }
  menu.hidden = false;
}

function openSubagentMenu() {
  if (!state.currentSession) return;
  const subagents = collectSessionSubagents();
  if (!subagents.length) return;
  state.subagentMenuOpen = true;
  const activeKey = state.subagentView?.activeKey ?? null;
  renderSubagentMenu(subagents, activeKey);
  if (els.subagentSwitchBtn) els.subagentSwitchBtn.setAttribute('aria-expanded', 'true');
  const target = els.subagentMenu?.querySelector('[aria-selected="true"]') || els.subagentMenu?.querySelector('[role="option"]');
  if (target) {
    try {
      target.focus();
    } catch {
      /* ignore */
    }
  }
}

function closeSubagentMenu(returnFocus = false) {
  state.subagentMenuOpen = false;
  if (els.subagentMenu) els.subagentMenu.hidden = true;
  if (els.subagentSwitchBtn) {
    els.subagentSwitchBtn.setAttribute('aria-expanded', 'false');
    if (returnFocus) {
      try {
        els.subagentSwitchBtn.focus();
      } catch {
        /* ignore */
      }
    }
  }
}

function renderSubagentResult(active, subView) {
  const section = els.subagentResultSection;
  const body = els.subagentResultBody;
  if (!section || !body) return;
  body.replaceChildren();
  if (active.result) {
    section.hidden = false;
    const details = make('details', 'tl-details subagent-result');
    bindDetailsOpen(subView, details, 'result');
    details.appendChild(make('summary', 'tl-summary', SUBAGENT_COPY.resultTitle));
    const failed = active.status === 'failed' || active.result.ok === false;
    if (failed) details.appendChild(make('p', 'subagent-error-note', SUBAGENT_COPY.errorNote));
    const output = typeof active.resultOutput === 'string' ? active.resultOutput : '';
    if (output.trim() !== '') {
      const md = make('div', 'md-body subagent-result-md');
      setMarkdown(md, output);
      details.appendChild(md);
    } else if (!failed) {
      details.appendChild(make('p', 'muted small subagent-result-empty', 'The subagent returned a result with no text.'));
    }
    const truncated = active.result.truncated;
    if (truncated && typeof truncated.omittedBytes === 'number' && truncated.omittedBytes > 0) {
      details.appendChild(make('p', 'trunc-note', truncNoteFromOmitted(truncated.omittedBytes)));
    }
    body.appendChild(details);
    return;
  }
  if (active.status === 'failed') {
    section.hidden = false;
    body.appendChild(make('p', 'subagent-error-note', SUBAGENT_COPY.errorNote));
    return;
  }
  if (active.status === 'incomplete' || active.status === 'stopped') {
    section.hidden = false;
    body.appendChild(
      make(
        'p',
        'subagent-result-note',
        active.status === 'stopped' ? SUBAGENT_COPY.stoppedNote : SUBAGENT_COPY.incompleteNote,
      ),
    );
    return;
  }
  section.hidden = true;
}

function renderSubagentView(active, chain) {
  if (!els.subagentView) return;
  const sc = els.sessionScroll;
  const stick = sc ? sc.scrollHeight - sc.scrollTop - sc.clientHeight <= 8 : false;
  const prevTop = sc ? sc.scrollTop : 0;
  const turnView = state.turnViews.get(active.runId) || null;
  const subState = subagentOpenState(active.key);
  const session = state.currentSession;

  if (els.subagentViewTitle) {
    els.subagentViewTitle.textContent = active.label;
    els.subagentViewTitle.title = active.label;
  }
  if (els.subagentBgChip) els.subagentBgChip.hidden = !active.runInBackground;

  const badge = els.subagentStatusBadge;
  if (badge) {
    badge.className = `chip ${active.statusTone} subagent-status-badge`;
    badge.replaceChildren();
    if (active.status === 'running') badge.appendChild(make('span', 'spinner subagent-spinner'));
    badge.appendChild(make('span', '', active.statusLabel));
  }
  const durationMs = subagentDurationMs(active, { now: Date.now() });
  const durationText = formatSubagentDuration(durationMs, { running: active.status === 'running' });
  if (els.subagentDuration) {
    els.subagentDuration.textContent = durationText;
    els.subagentDuration.hidden = !durationText;
  }
  if (els.subagentOrigin) {
    els.subagentOrigin.textContent = `Turn ${active.turnIndex} · ${agentName(session?.agent)}`;
  }
  if (els.subagentCounts) {
    const parts = [`${active.stepCount} step${active.stepCount === 1 ? '' : 's'}`];
    if (active.commandCount > 0) parts.push(`${active.commandCount} command${active.commandCount === 1 ? '' : 's'}`);
    els.subagentCounts.textContent = parts.join(' · ');
  }

  const promptBox = els.subagentPromptBox;
  if (promptBox) {
    promptBox.replaceChildren();
    if (active.prompt && active.prompt.trim() !== '') {
      if (!subState.promptSeeded) {
        subState.promptSeeded = true;
        if (active.prompt.split(/\r?\n/).length <= 4) subState.openKeys.add('prompt');
      }
      const promptView = { openKeys: subState.openKeys };
      const details = make('details', 'tl-details subagent-prompt');
      bindDetailsOpen(promptView, details, 'prompt');
      details.appendChild(make('summary', 'tl-summary', SUBAGENT_COPY.promptTitle));
      details.appendChild(make('pre', 'tl-pre subagent-prompt-text', active.prompt));
      promptBox.appendChild(details);
    }
  }

  const subView = {
    runId: `${active.runId}:${active.toolUseId || active.key}`,
    finalized: Boolean(turnView?.finalized),
    active: Boolean(turnView?.active && !turnView?.finalized),
    summary: turnView?.summary ?? null,
    openKeys: subState.openKeys,
    expandedOutputs: subState.expandedOutputs,
    timeline: els.subagentProcess,
    timelineEmpty: els.subagentEmpty,
    processPanel: els.subagentView || els.sessionScroll,
    steps: Array.isArray(active.step?.steps) ? active.step.steps : [],
    emptyCopy: active.status === 'running' ? SUBAGENT_COPY.waiting : SUBAGENT_COPY.noProcess,
  };
  renderProcess(subView);
  renderSubagentResult(active, subView);

  if (sc) {
    try {
      if (stick) sc.scrollTop = sc.scrollHeight;
      else sc.scrollTop = prevTop;
    } catch {
      /* ignore */
    }
  }
}

function applySubagentMode(resolved) {
  const active = resolved?.active ?? null;
  state.subagentActive = active;
  if (active) {
    document.body.setAttribute('data-session-mode', 'subagent');
    if (els.subagentView) els.subagentView.hidden = false;
    renderSubagentView(active, resolved.chain || []);
  } else {
    document.body.removeAttribute('data-session-mode');
    if (els.subagentView) els.subagentView.hidden = true;
  }
}

function refreshSubagentUi() {
  if (state.view !== 'session' || !state.currentSession) {
    if (typeof document !== 'undefined' && document.body) document.body.removeAttribute('data-session-mode');
    if (els.subagentView) els.subagentView.hidden = true;
    if (els.sessionViewSlot) els.sessionViewSlot.hidden = true;
    return;
  }
  const subagents = collectSessionSubagents();
  let resolved = resolveSubagentNav(state.subagentView, subagents);
  if (resolved.missing) {
    state.subagentView = reduceSubagentNav(state.subagentView, { type: 'target-missing' });
    state.subagentMenuOpen = false;
    resolved = resolveSubagentNav(state.subagentView, subagents);
  }
  renderSubagentNavigation(subagents, resolved);
  renderSubagentNotice();
  applySubagentMode(resolved);
}

function enterSubagentView(key) {
  if (!state.currentSession) return;
  const subagents = collectSessionSubagents();
  const target = findSubagent(subagents, key);
  if (!target) {
    state.subagentView = reduceSubagentNav(state.subagentView, { type: 'target-missing' });
    closeSubagentMenu(false);
    refreshSubagentUi();
    return;
  }
  if (!state.subagentView?.activeKey) {
    state.subagentMainScrollTop = els.sessionScroll?.scrollTop ?? 0;
    state.subagentMainFollow = Boolean(state.followBottom);
  }
  state.subagentView = reduceSubagentNav(state.subagentView, { type: 'open', key });
  closeSubagentMenu(false);
  refreshSubagentUi();
  try {
    if (els.sessionScroll) els.sessionScroll.scrollTop = 0;
  } catch {
    /* ignore */
  }
  try {
    els.subagentViewTitle?.focus?.();
  } catch {
    /* ignore */
  }
}

function leaveSubagentView() {
  if (!state.currentSession) return;
  state.subagentView = reduceSubagentNav(state.subagentView, { type: 'main' });
  closeSubagentMenu(false);
  refreshSubagentUi();
  const sc = els.sessionScroll;
  if (sc) {
    try {
      if (state.subagentMainFollow) {
        state.followBottom = true;
        scrollTurnsToBottom(true);
      } else {
        sc.scrollTop = state.subagentMainScrollTop;
      }
      state.subagentMainScrollTop = sc.scrollTop;
    } catch {
      /* ignore */
    }
  }
  try {
    if (els.subagentSwitchBtn && !els.sessionViewSlot?.hidden) els.subagentSwitchBtn.focus();
    else els.sessionTitleText?.focus?.();
  } catch {
    /* ignore */
  }
}

function openSubagentForStep(step) {
  if (!step) return;
  const subagents = collectSessionSubagents();
  const found =
    subagents.find((d) => d.step === step) ||
    (step.toolUseId ? subagents.find((d) => d.toolUseId === step.toolUseId) : null);
  if (found) enterSubagentView(found.key);
}

function updateSubagentLiveDuration() {
  const active = state.subagentActive;
  if (!active || active.status !== 'running' || !state.subagentView?.activeKey) return;
  const ms = subagentDurationMs(active, { now: Date.now() });
  const text = formatSubagentDuration(ms, { running: true });
  if (els.subagentDuration) {
    els.subagentDuration.textContent = text;
    els.subagentDuration.hidden = !text;
  }
}

function loadExpandedTurns(sessionId) {
  if (!sessionId) return new Set();
  if (state.expandedTurnsSessionId === sessionId) return state.expandedTurns;
  const set = new Set();
  try {
    const raw = sessionStorage.getItem(`loom.expandedTurns:${sessionId}`);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) for (const x of arr) if (typeof x === 'string') set.add(x);
    }
  } catch {
    /* ignore */
  }
  state.expandedTurns = set;
  state.expandedTurnsSessionId = sessionId;
  return set;
}

function saveExpandedTurns(sessionId) {
  if (!sessionId) return;
  try {
    sessionStorage.setItem(`loom.expandedTurns:${sessionId}`, JSON.stringify([...state.expandedTurns]));
  } catch {
    /* ignore */
  }
}

/* ---------- follow-up message tray (queued cards live in the composer, not the transcript) ---------- */

function queueFor(sessionId) {
  if (!sessionId) return null;
  let q = state.queues.get(sessionId);
  if (!q) {
    q = { cards: [], paused: false, draining: false, drainAgain: false, expanded: false };
    state.queues.set(sessionId, q);
  }
  return q;
}

function currentQueue() {
  const session = state.currentSession;
  return session ? queueFor(session.id) : null;
}

function activeRunIdForQueue() {
  const session = state.currentSession;
  if (!session || !session.running || !session.activeRunId) return null;
  return session.activeRunId;
}

const MESSAGE_STATUS_LABELS = {
  queued: 'Queued',
  sending: 'Sending',
  delivered: 'Delivered',
  failed: 'Send failed',
  cancelled: 'Cancelled (with stop)',
};

function queueCardDisplayState(card, q) {
  if (card.state === 'sending') return { key: 'sending', label: 'Sending' };
  if (q.paused || card.state === 'cancelled') return { key: 'paused', label: 'Paused' };
  if (card.state === 'delivered') return { key: 'delivered', label: 'Delivered' };
  if (card.state === 'failed') return { key: 'failed', label: 'Send failed' };
  return { key: 'queued', label: 'Queued' };
}

function queueStateIcon(key) {
  if (key === 'paused') return 'pause';
  if (key === 'failed') return 'alert-triangle';
  if (key === 'delivered') return 'check';
  if (key === 'sending') return null;
  return 'clock';
}

function queueActionButton(iconName, label, onClick, { danger = false } = {}) {
  // Primary card action: a single icon button (h 28x26); labels stay as tooltip/aria-label.
  const btn = make('button', `icon-btn sm queue-icon-btn${danger ? ' danger' : ''}`);
  btn.type = 'button';
  btn.title = label;
  btn.setAttribute('aria-label', label);
  btn.appendChild(icon(iconName));
  btn.addEventListener('click', onClick);
  return btn;
}

function queueMenuItem(iconName, label, onClick, { danger = false } = {}) {
  const btn = make('button', `menu-item${danger ? ' danger' : ''}`);
  btn.type = 'button';
  btn.appendChild(icon(iconName));
  btn.appendChild(make('span', 'btn-label', label));
  btn.addEventListener('click', onClick);
  return btn;
}

function closeMenus(except = null) {
  document.querySelectorAll('details.menu[open]').forEach((menu) => {
    if (menu !== except) menu.open = false;
  });
}

function renderQueueTray() {
  const session = state.currentSession;
  const q = session ? queueFor(session.id) : null;
  if (els.sessionQueueCount) {
    const pending = session && session.running && q ? q.cards.filter((c) => c.state !== 'delivered').length : 0;
    els.sessionQueueCount.textContent = pending > 0 ? `· ${pending} queued` : '';
  }
  if (!q || q.cards.length === 0) {
    els.queueTray.hidden = true;
    els.queueList.replaceChildren();
    els.queueStatus.textContent = '';
    els.queueResumeBtn.hidden = true;
    if (els.queueToggleBtn) els.queueToggleBtn.hidden = true;
    if (q) q.expanded = false;
    updateJumpLatestButton();
    return;
  }
  if (q.cards.length <= 2) q.expanded = false;
  const paused = q.paused;
  els.queueTray.hidden = false;
  els.queueStatus.textContent = paused ? `Paused · ${q.cards.length} unsent` : `${q.cards.length} waiting to send`;
  els.queueStatus.className = `queue-status${paused ? ' paused' : ''}`;
  els.queueResumeBtn.hidden = !paused;
  const visible = q.expanded ? q.cards : q.cards.slice(0, 2);
  if (els.queueToggleBtn) {
    els.queueToggleBtn.hidden = q.cards.length <= 2;
    const labelText = q.expanded ? 'Collapse' : `Show all ${q.cards.length}`;
    els.queueToggleBtn.replaceChildren(icon(q.expanded ? 'chevron-up' : 'chevron-down'), make('span', 'btn-label', labelText));
  }
  els.queueList.replaceChildren();
  visible.forEach((card) => {
    const index = q.cards.indexOf(card);
    const display = queueCardDisplayState(card, q);
    const li = make('li', `queue-card state-${display.key}`);
    const body = make('div', 'queue-card-main');
    const textEl = make('div', 'queue-card-text', card.text);
    textEl.title = card.text;
    body.appendChild(textEl);
    const meta = make('div', 'queue-card-meta');
    meta.appendChild(make('span', 'queue-card-time', formatTimeOfDay(card.createdAt)));
    meta.appendChild(make('span', 'queue-card-seq', `#${index + 1}`));
    const statusEl = make('span', `queue-card-status ${display.key}`);
    if (display.key === 'sending') statusEl.appendChild(make('span', 'spinner'));
    else {
      const iconName = queueStateIcon(display.key);
      if (iconName) statusEl.appendChild(icon(iconName));
    }
    statusEl.appendChild(make('span', '', display.label));
    meta.appendChild(statusEl);
    body.appendChild(meta);
    if (card.state === 'failed' && card.error) body.appendChild(make('span', 'queue-card-error', card.error));
    if (card.state === 'cancelled') body.appendChild(make('span', 'queue-card-note', 'Not delivered before stop; withdrawn'));
    li.appendChild(body);

    const actions = make('div', 'queue-card-actions');
    if (card.state !== 'sending' && card.state !== 'delivered') {
      if (card.state === 'failed') {
        actions.appendChild(queueActionButton('rotate-ccw', 'Retry', () => retryQueueCard(card)));
      } else {
        actions.appendChild(queueActionButton('send', 'Send now', () => sendCardNow(card)));
      }
      const menu = make('details', 'menu card-menu');
      const sum = make('summary', 'icon-btn sm');
      sum.title = 'More actions';
      sum.setAttribute('aria-label', 'More actions');
      sum.appendChild(icon('more-horizontal'));
      menu.appendChild(sum);
      const panel = make('div', 'menu-panel menu-panel-compact');
      panel.appendChild(
        queueMenuItem('pencil', 'Edit', () => {
          menu.open = false;
          editQueueCard(card);
        }),
      );
      panel.appendChild(
        queueMenuItem(
          'trash',
          'Delete',
          () => {
            menu.open = false;
            deleteQueueCard(card);
          },
          { danger: true },
        ),
      );
      menu.appendChild(panel);
      actions.appendChild(menu);
    }
    if (actions.childElementCount > 0) li.appendChild(actions);
    els.queueList.appendChild(li);
  });
  updateJumpLatestButton();
  if (state.followBottom && state.view === 'session') scrollTurnsToBottom();
}

function enqueueFollowUp(session, text) {
  const q = queueFor(session.id);
  state.localCardSeq += 1;
  const card = {
    localId: `local_${state.localCardSeq}`,
    text,
    state: 'queued',
    paused: q.paused,
    force: false,
    messageId: null,
    createdAt: new Date().toISOString(),
    error: '',
  };
  q.cards.push(card);
  els.turnGoal.value = '';
  els.turnGoal.style.height = '';
  setTurnError('');
  renderQueueTray();
  drainQueue();
  try {
    els.turnGoal.focus();
  } catch {
    /* ignore */
  }
}

function findQueueCardForMessage(p, allowSendingMatch = true) {
  const q = currentQueue();
  if (!q) return null;
  const messageId = typeof p?.messageId === 'string' ? p.messageId : '';
  if (messageId) {
    const byId = q.cards.find((c) => c.messageId === messageId);
    if (byId) return byId;
  }
  if (allowSendingMatch) {
    const text = typeof p?.text === 'string' ? p.text : '';
    const bySending = q.cards.find((c) => !c.messageId && c.state === 'sending' && c.text === text);
    if (bySending) {
      if (messageId) bySending.messageId = messageId;
      return bySending;
    }
  }
  return null;
}

async function sendQueueCard(card, runId) {
  const session = state.currentSession;
  if (!session) return;
  const q = queueFor(session.id);
  card.state = 'sending';
  card.force = false;
  card.paused = false;
  card.error = '';
  renderQueueTray();
  let result;
  try {
    result = await apiJson(`/api/runs/${encodeURIComponent(runId)}/messages`, {
      method: 'POST',
      body: { text: card.text },
    });
  } catch {
    result = { ok: false, status: 0, data: null };
  }
  if (state.currentSession !== session) return;
  if (!q.cards.includes(card)) return; // delivered/removed while POST was in flight
  if (result.ok && result.data && typeof result.data.messageId === 'string' && result.data.messageId) {
    card.messageId = result.data.messageId;
    if (card.state === 'sending') card.state = 'queued';
    renderQueueTray();
    return;
  }
  card.state = 'failed';
  card.error =
    result.status === 409
      ? 'This turn has ended; not sent'
      : result.status === 0
        ? 'Cannot reach the local service; not sent'
        : result.data?.error || 'Send failed';
  renderQueueTray();
}

async function drainQueue() {
  const session = state.currentSession;
  if (!session) return;
  const q = queueFor(session.id);
  if (q.draining) {
    q.drainAgain = true;
    return;
  }
  q.draining = true;
  try {
    for (;;) {
      q.drainAgain = false;
      const runId = activeRunIdForQueue();
      if (!runId) break;
      const forced = q.cards.find((c) => c.force && c.state === 'queued');
      const next = forced || (q.paused ? null : q.cards.find((c) => c.state === 'queued' && !c.paused));
      if (!next) break;
      await sendQueueCard(next, runId);
      // Serial one card at a time: after acceptance wait for its "delivered"
      // event before sending the next; stop on failure.
      if (q.cards.includes(next) && (next.state === 'queued' || next.state === 'failed')) break;
    }
  } finally {
    q.draining = false;
  }
  if (q.drainAgain && state.currentSession === session) {
    q.drainAgain = false;
    drainQueue();
  }
}

function pauseQueue() {
  const session = state.currentSession;
  if (!session) return;
  const q = queueFor(session.id);
  q.paused = true;
  for (const c of q.cards) {
    if (c.state === 'delivered') continue;
    c.paused = true;
    c.force = false;
  }
  renderQueueTray();
}

async function resumeQueue() {
  const session = state.currentSession;
  if (!session) return;
  const q = queueFor(session.id);
  if (!q.cards.length) {
    q.paused = false;
    renderQueueTray();
    return;
  }
  q.paused = false;
  for (const c of q.cards) {
    if (c.state === 'delivered') continue;
    if (c.state === 'failed' || c.state === 'cancelled') {
      c.state = 'queued';
      c.messageId = null;
      c.error = '';
    }
    c.paused = false;
    c.force = false;
  }
  renderQueueTray();
  if (activeRunIdForQueue()) {
    drainQueue();
    return;
  }
  if (session.running) {
    setTurnError('Stopping the current turn; wait for it to end, then click "Resume sending" or send a new message.');
    return;
  }
  if (!session.resumable) {
    q.paused = true;
    for (const c of q.cards) c.paused = true;
    renderQueueTray();
    setTurnError('The first turn has not succeeded yet (no Claude session ID); cannot resume to send queued messages—start a new session instead.');
    return;
  }
  const first = q.cards[0];
  const res = await startNewTurnForSession(session, first.text, { resumePaused: false });
  if (res.ok) {
    q.cards = q.cards.filter((c) => c !== first);
    if (q.cards.length === 0) q.paused = false;
    renderQueueTray();
    drainQueue();
  } else {
    q.paused = true;
    for (const c of q.cards) c.paused = true;
    renderQueueTray();
  }
}

function clearQueue() {
  const session = state.currentSession;
  if (!session) return;
  const q = queueFor(session.id);
  q.cards = [];
  q.paused = false;
  renderQueueTray();
}

function editQueueCard(card) {
  const session = state.currentSession;
  if (!session) return;
  const q = queueFor(session.id);
  if (!q.cards.includes(card)) return;
  q.cards = q.cards.filter((c) => c !== card);
  if (q.cards.length === 0) q.paused = false;
  renderQueueTray();
  els.turnGoal.value = card.text;
  els.turnGoal.focus();
  if (!q.paused) drainQueue();
}

function deleteQueueCard(card) {
  const session = state.currentSession;
  if (!session) return;
  const q = queueFor(session.id);
  if (!q.cards.includes(card)) return;
  q.cards = q.cards.filter((c) => c !== card);
  if (q.cards.length === 0) q.paused = false;
  renderQueueTray();
  if (!q.paused) drainQueue();
}

function retryQueueCard(card) {
  if (!card) return;
  card.state = 'queued';
  card.messageId = null;
  card.error = '';
  card.paused = false;
  card.force = true;
  renderQueueTray();
  if (activeRunIdForQueue()) drainQueue();
  else sendCardNow(card);
}

async function sendCardNow(card) {
  const session = state.currentSession;
  if (!session) return;
  const q = queueFor(session.id);
  if (!q.cards.includes(card) || card.state === 'sending') return;
  const runId = activeRunIdForQueue();
  if (runId) {
    card.state = 'queued';
    card.messageId = null;
    card.error = '';
    card.paused = false;
    card.force = true;
    renderQueueTray();
    drainQueue();
    return;
  }
  if (session.running) {
    setTurnError('The agent is stopping; try again shortly.');
    return;
  }
  if (!session.resumable) {
    setTurnError('The first turn has not succeeded yet (no Claude session ID); cannot resume to send this message.');
    return;
  }
  const res = await startNewTurnForSession(session, card.text, { resumePaused: false });
  if (res.ok) {
    q.cards = q.cards.filter((c) => c !== card);
    if (q.cards.length === 0) q.paused = false;
    renderQueueTray();
    if (!q.paused) drainQueue();
  } else {
    card.state = 'failed';
    card.error = res.error || 'Send failed';
    renderQueueTray();
  }
}

/* ---------- user messages ---------- */

function createUserMessageEl(text, { label = 'You', appendedSeq = null, time = null, messageId = null, status = null } = {}) {
  const box = make('div', appendedSeq !== null ? 'turn-user-msg appended' : 'turn-user-msg goal');
  const bubble = make('div', 'user-bubble');
  const textEl = make('div', 'user-text');
  textEl.textContent = typeof text === 'string' ? text : '';
  bubble.appendChild(textEl);
  box.appendChild(bubble);
  const meta = make('div', 'turn-user-meta');
  if (appendedSeq !== null) {
    meta.appendChild(make('span', 'turn-user-seq', `Follow-up #${appendedSeq}`));
    meta.appendChild(make('span', 'turn-user-label', label));
  }
  if (time) meta.appendChild(make('span', 'turn-user-time', formatShortTime(time)));
  if (status) {
    meta.appendChild(make('span', `msg-status ${status}`, MESSAGE_STATUS_LABELS[status] ?? status));
  }
  box.appendChild(meta);
  if (messageId) box.dataset.messageId = messageId;
  return box;
}

function ensureDeliveredBubble(view, p, ts) {
  if (!view || !view.messagesBox) return;
  const messageId = typeof p?.messageId === 'string' && p.messageId ? p.messageId : '';
  const text = typeof p?.text === 'string' ? p.text : '';
  const key = messageId ? `id:${messageId}` : `anon:${view.appendedCount}:${normalizeReplyText(text)}`;
  if (view.deliveredByMessageId.has(key)) return;
  // Never render a same-id message twice (e.g. delivered event + summary reconciliation).
  if (messageId) {
    for (const k of view.deliveredByMessageId.keys()) {
      if (k === `id:${messageId}`) return;
    }
  }
  view.appendedCount += 1;
  const bubble = createUserMessageEl(text, {
    label: 'You',
    appendedSeq: view.appendedCount,
    time: ts || new Date().toISOString(),
    messageId: messageId || null,
    status: 'delivered',
  });
  view.deliveredByMessageId.set(key, bubble);
  view.messagesBox.appendChild(bubble);
}

function handleUserMessageEvent(view, ev, { live = false } = {}) {
  const p = ev.payload && typeof ev.payload === 'object' ? ev.payload : {};
  const status = typeof p.status === 'string' ? p.status : 'queued';
  const text = typeof p.text === 'string' ? p.text : '';
  const messageId = typeof p.messageId === 'string' ? p.messageId : '';
  if (status === 'delivered') {
    ensureDeliveredBubble(view, { messageId, text }, ev.ts);
    if (live) {
      const q = currentQueue();
      if (q) {
        const card = findQueueCardForMessage(p, true);
        if (card) {
          q.cards = q.cards.filter((c) => c !== card);
          if (q.cards.length === 0) q.paused = false;
          renderQueueTray();
        }
        drainQueue();
      }
      if (state.followBottom) scrollTurnsToBottom();
    }
    return;
  }
  if (!live) return;
  const q = currentQueue();
  if (!q) return;
  if (status === 'queued') {
    let card = findQueueCardForMessage(p, true);
    if (!card) {
      state.localCardSeq += 1;
      card = {
        localId: `evt_${messageId || state.localCardSeq}`,
        text,
        state: 'queued',
        paused: q.paused,
        force: false,
        messageId: messageId || null,
        createdAt: ev.ts || new Date().toISOString(),
        error: '',
      };
      q.cards.push(card);
    } else {
      if (messageId) card.messageId = messageId;
      if (card.state === 'sending') card.state = 'queued';
    }
    renderQueueTray();
    return;
  }
  if (status === 'cancelled') {
    let card = findQueueCardForMessage(p, true);
    if (!card) {
      state.localCardSeq += 1;
      card = {
        localId: `evt_${messageId || state.localCardSeq}`,
        text,
        state: 'cancelled',
        paused: true,
        force: false,
        messageId: messageId || null,
        createdAt: ev.ts || new Date().toISOString(),
        error: '',
      };
      q.cards.push(card);
    } else {
      if (messageId) card.messageId = messageId;
      card.state = 'cancelled';
      card.paused = true;
      card.force = false;
    }
    q.paused = true;
    for (const c of q.cards) {
      if (c.state !== 'delivered') c.paused = true;
    }
    renderQueueTray();
    return;
  }
  if (status === 'failed' || status === 'sending') {
    const card = findQueueCardForMessage(p, true);
    if (card) {
      card.state = status;
      renderQueueTray();
    }
  }
}

/* ---------- turn view: messages -> final reply -> status row -> folded process ---------- */

function createTurnView(turn, index) {
  const turnIndex = Number.isInteger(turn.turnIndex) ? turn.turnIndex : index + 1;
  const article = make('article', 'turn-card');
  article.dataset.runId = turn.runId;
  article.dataset.turnIndex = String(turnIndex);
  article.dataset.status = turn.status;

  // 1) user messages: goal first, delivered follow-ups appended after it.
  const messagesBox = make('div', 'turn-messages');
  const goalMsg = createUserMessageEl(typeof turn.goal === 'string' ? turn.goal : '', {
    label: 'You',
    time: turn.createdAt || turn.startedAt || null,
  });
  const goalTextEl = goalMsg.querySelector('.user-text');
  messagesBox.appendChild(goalMsg);
  article.appendChild(messagesBox);

  // 2) T3-style folded status/result row above the answer (the single place status words live for a finished turn)
  const summaryRow = make('button', 'turn-summary-row');
  summaryRow.type = 'button';
  summaryRow.setAttribute('aria-expanded', 'false');
  const summaryStatus = make('span', 'turn-summary-status', '');
  summaryStatus.setAttribute('aria-hidden', 'true');
  const summaryMeta = make('span', 'turn-summary-meta', '');
  const summaryToggleWrap = make('span', 'turn-summary-toggle');
  const summaryToggleText = make('span', 'turn-summary-toggle-label', '');
  summaryToggleWrap.appendChild(summaryToggleText);
  summaryToggleWrap.appendChild(icon('chevron-right', 'summary-chevron'));
  summaryRow.appendChild(summaryStatus);
  summaryRow.appendChild(summaryMeta);
  summaryRow.appendChild(summaryToggleWrap);
  article.appendChild(summaryRow);

  // 3) folded process: thinking / tool calls (paired) / commands / intermediate text
  const processPanel = make('div', 'turn-process');
  processPanel.hidden = true;
  const processMeta = make('div', 'turn-process-meta');
  processMeta.textContent = `Run record ${turn.runId}`;
  const timeline = make('ol', 'turn-timeline timeline');
  const empty = make('p', 'turn-timeline-empty muted small', 'Waiting for agent output…');
  processPanel.appendChild(processMeta);
  processPanel.appendChild(timeline);
  processPanel.appendChild(empty);
  article.appendChild(processPanel);

  // 4) final reply (finalText, Markdown, exactly one copy) as flat document flow
  const finalBox = make('div', 'turn-final');
  finalBox.hidden = true;
  const finalHead = make('div', 'final-head');
  const finalAvatar = make('span', 'agent-avatar', 'C');
  finalAvatar.setAttribute('aria-hidden', 'true');
  const finalWho = make('span', 'final-who', agentName(state.currentSession?.agent));
  const finalTime = make('span', 'final-time', '');
  finalHead.appendChild(finalAvatar);
  finalHead.appendChild(finalWho);
  finalHead.appendChild(finalTime);
  finalBox.appendChild(finalHead);
  const finalTextEl = make('div', 'turn-result-text md-body');
  finalBox.appendChild(finalTextEl);
  article.appendChild(finalBox);

  // error explanation is never folded (failed turns also inline a short reason in the result row)
  const reasonEl = make('p', 'turn-result-reason', '');
  reasonEl.hidden = true;
  article.appendChild(reasonEl);

  const techDetails = make('details', 'tech-detail');
  techDetails.hidden = true;
  techDetails.appendChild(make('summary', 'tl-summary', 'Technical details'));
  const techDetailText = make('pre', 'tl-pre', '');
  techDetails.appendChild(techDetailText);
  article.appendChild(techDetails);

  // extras: outside fact, diff rollup (collapsed), card foot (copy patch)
  const extras = make('div', 'turn-extras');
  const outside = make('p', 'outside-note', '');
  outside.hidden = true;
  extras.appendChild(outside);

  const diffDetails = make('details', 'turn-diff-box');
  diffDetails.hidden = true;
  const diffSummary = make('summary', 'turn-extra-summary', 'Changes this turn');
  diffDetails.appendChild(diffSummary);
  const diffNote = make('p', 'sub-note', '');
  diffNote.hidden = true;
  diffDetails.appendChild(diffNote);
  const diffList = make('ul', 'file-list');
  diffDetails.appendChild(diffList);
  extras.appendChild(diffDetails);

  const actions = make('div', 'turn-actions');
  extras.appendChild(actions);
  const actionNote = make('p', 'action-note', '');
  actionNote.hidden = true;
  extras.appendChild(actionNote);
  article.appendChild(extras);

  const view = {
    runId: turn.runId,
    turnIndex,
    article,
    messagesBox,
    goalTextEl,
    finalBox,
    finalAvatar,
    finalWho,
    finalTime,
    finalTextEl,
    summaryRow,
    summaryStatus,
    summaryMeta,
    summaryToggleText,
    reasonEl,
    reasonText: '',
    techDetails,
    techDetailText,
    processPanel,
    processMeta,
    timeline,
    timelineEmpty: empty,
    outside,
    diffDetails,
    diffSummary,
    diffNote,
    diffList,
    actions,
    actionNote,
    summary: null,
    finalized: false,
    active: turn.status === 'queued' || turn.status === 'running' || turn.active === true,
    source: null,
    startedAtMs: turn.startedAt ? Date.parse(turn.startedAt) : turn.createdAt ? Date.parse(turn.createdAt) : null,
    patchStatus: 'loading',
    steps: [],
    nextStepId: 1,
    toolStepByUseId: new Map(),
    subagentByToolUseId: new Map(),
    inSubagent: false,
    stats: { steps: 0, commands: 0, files: 0 },
    filePaths: new Set(),
    openKeys: new Set(),
    expandedOutputs: new Set(),
    expanded: false,
    deliveredByMessageId: new Map(),
    appendedCount: 0,
    workspaceChanged: null,
    diffInit: false,
  };
  summaryRow.addEventListener('click', () => {
    setTurnExpanded(view, !view.expanded, { persist: true });
  });
  setTurnStatus(view, view.active ? 'running' : turn.status, view.active ? undefined : turn.durationMs ?? undefined);
  const savedExpanded = view.active ? true : state.expandedTurns.has(view.runId);
  setTurnExpanded(view, savedExpanded, { persist: false });
  renderProcess(view);
  renderTurnSummaryRow(view);
  return view;
}

function setTurnExpanded(view, expanded, { persist = false } = {}) {
  view.expanded = Boolean(expanded);
  view.processPanel.hidden = !view.expanded;
  if (view.expanded) renderProcess(view);
  renderTurnSummaryRow(view);
  if (persist && state.currentSession) {
    if (view.expanded) state.expandedTurns.add(view.runId);
    else state.expandedTurns.delete(view.runId);
    saveExpandedTurns(state.currentSession.id);
  }
  if (state.followBottom && state.view === 'session') scrollTurnsToBottom();
}

function renderTurnSummaryRow(view) {
  const s = view.stats;
  const running = view.active && !view.finalized;
  view.summaryRow.hidden = running;
  if (running) {
    const elapsed = formatClock(Date.now() - (view.startedAtMs ?? Date.now()));
    view.summaryStatus.className = 'turn-summary-status running';
    view.summaryMeta.textContent = `Turn ${view.turnIndex} · Running · working for ${elapsed}`;
    const toggleParts = [];
    if (s.steps > 0) toggleParts.push(`${s.steps} step${s.steps === 1 ? '' : 's'}`);
    if (s.commands > 0) toggleParts.push(`${s.commands} command${s.commands === 1 ? '' : 's'}`);
    view.summaryToggleText.textContent = toggleParts.length ? `View process (${toggleParts.join(' · ')})` : 'View process';
    view.summaryRow.setAttribute('aria-expanded', String(view.expanded));
    return;
  }
  const summary = view.summary;
  const st = summary?.status ?? 'incomplete';
  const tone = statusTone(st);
  const statusText = STATUS_LABELS[st] ?? 'Incomplete';
  const parts = [make('span', 'turn-summary-round', `Turn ${view.turnIndex}`), make('span', `turn-summary-state ${tone}`, statusText)];
  if (summary) parts.push(make('span', '', `worked for ${formatWorkDuration(summary.durationMs)}`));
  if (st !== 'failed') {
    parts.push(make('span', '', s.files > 0 ? `${s.files} file${s.files === 1 ? '' : 's'} changed` : 'No changes'));
    if (s.commands > 0) parts.push(make('span', '', `${s.commands} command${s.commands === 1 ? '' : 's'}`));
  } else if (view.reasonText) {
    parts.push(make('span', 'turn-summary-reason', view.reasonText));
  }
  const kids = [];
  parts.forEach((part, i) => {
    if (i) kids.push(make('span', 'turn-summary-sep', ' · '));
    kids.push(part);
  });
  view.summaryMeta.replaceChildren(...kids);
  view.summaryMeta.classList.toggle('is-failed', st === 'failed');
  view.summaryStatus.className = `turn-summary-status ${tone}`;
  const toggleParts = [];
  if (s.steps > 0) toggleParts.push(`${s.steps} step${s.steps === 1 ? '' : 's'}`);
  if (s.commands > 0) toggleParts.push(`${s.commands} command${s.commands === 1 ? '' : 's'}`);
  view.summaryToggleText.textContent = toggleParts.length ? `View process (${toggleParts.join(' · ')})` : 'View process';
  view.summaryRow.setAttribute('aria-expanded', String(view.expanded));
  if (summary) {
    const a = summary.agent ?? {};
    view.summaryRow.title = `agent: ${agentName(a.id)}${a.version ? ` ${a.version}` : ''} · Permission: ${humanPermissionLabel(a.id, a.permission)}`;
    let exitHuman = '';
    if (summary.exitCode !== null && summary.exitCode !== undefined) exitHuman = summary.exitCode === 0 ? 'succeeded' : 'failed';
    if (view.processMeta) {
      view.processMeta.textContent = `Run record ${view.runId}${exitHuman ? ` · ${exitHuman}` : ''}`;
      view.processMeta.title = summary.exitCode !== null && summary.exitCode !== undefined ? `exit ${summary.exitCode}` : '';
    }
  } else {
    view.summaryRow.title = '';
  }
}

function bindDetailsOpen(view, details, key) {
  if (!key) return;
  if (view.openKeys.has(key)) details.open = true;
  details.addEventListener('toggle', () => {
    if (details.open) view.openKeys.add(key);
    else view.openKeys.delete(key);
  });
}

function findSubagentStep(container, toolUseId) {
  if (!container || !toolUseId) return null;
  if (container.subagentByToolUseId instanceof Map) {
    const found = container.subagentByToolUseId.get(toolUseId);
    if (found) return found;
  }
  for (const step of Array.isArray(container.steps) ? container.steps : []) {
    if (step && step.type === 'subagent') {
      const nested = findSubagentStep(step, toolUseId);
      if (nested) return nested;
    }
  }
  return null;
}

function findSubagentOwner(container, toolUseId) {
  if (!container || !toolUseId) return null;
  if (container.subagentByToolUseId instanceof Map && container.subagentByToolUseId.has(toolUseId)) return container;
  for (const step of Array.isArray(container.steps) ? container.steps : []) {
    if (step && step.type === 'subagent') {
      const nested = findSubagentOwner(step, toolUseId);
      if (nested) return nested;
    }
  }
  return null;
}

function ensureSubagentStep(view, toolUseId, ts = null) {
  if (!(view.subagentByToolUseId instanceof Map)) view.subagentByToolUseId = new Map();
  const found = findSubagentStep(view, toolUseId);
  if (found) return found;
  return addActivityStep(
    view,
    {
      kind: 'subagent',
      summary: 'Subagent',
      detail: { toolUseId, description: '', prompt: '' },
    },
    ts,
  );
}

function addActivityStep(target, p, ts = null) {
  const owner = target.idOwner || target;
  const kind = typeof p.kind === 'string' && p.kind ? p.kind : 'unknown';
  const d = p.detail && typeof p.detail === 'object' && !Array.isArray(p.detail) ? p.detail : {};
  const detailText = typeof d.text === 'string' ? d.text : '';
  const truncNote = truncNoteFromOmitted(d.truncated?.omittedBytes);
  const eventTs = typeof ts === 'string' && ts ? ts : null;
  const base = {
    id: `s${owner.nextStepId++}`,
    kind,
    inSubagent: Boolean(target.inSubagent || target.isSubagentTarget),
  };

  if (kind === 'subagent') {
    const toolUseId =
      typeof d.toolUseId === 'string' && d.toolUseId
        ? d.toolUseId
        : typeof p.toolUseId === 'string' && p.toolUseId
          ? p.toolUseId
          : null;
    // A nested activity may have arrived before the Agent/Task tool_use frame,
    // creating a placeholder step via ensureSubagentStep(). Fill it in place
    // instead of rendering a duplicate call row.
    const existing =
      toolUseId && target.subagentByToolUseId instanceof Map ? target.subagentByToolUseId.get(toolUseId) : null;
    if (existing) {
      if (typeof d.description === 'string' && d.description) existing.description = d.description;
      if (typeof d.prompt === 'string' && d.prompt) existing.prompt = d.prompt;
      if (typeof d.subagentType === 'string' && d.subagentType) existing.subagentType = d.subagentType;
      if (d.runInBackground === true) existing.runInBackground = true;
      if (typeof p.summary === 'string' && p.summary) existing.summary = p.summary;
      if (eventTs) {
        const prev = existing.startedAt ? Date.parse(existing.startedAt) : NaN;
        const next = Date.parse(eventTs);
        if (!existing.startedAt || (Number.isFinite(next) && (!Number.isFinite(prev) || next < prev))) {
          existing.startedAt = eventTs;
        }
      }
      return existing;
    }
    const step = {
      ...base,
      type: 'subagent',
      toolUseId,
      description: typeof d.description === 'string' ? d.description : '',
      prompt: typeof d.prompt === 'string' ? d.prompt : '',
      subagentType: typeof d.subagentType === 'string' ? d.subagentType : '',
      runInBackground: d.runInBackground === true,
      summary: typeof p.summary === 'string' ? p.summary : '',
      status: 'pending',
      result: null,
      startedAt: eventTs,
      endedAt: null,
      steps: [],
      toolStepByUseId: new Map(),
      subagentByToolUseId: new Map(),
      nextStepId: 1,
      filePaths: new Set(),
      isSubagentTarget: true,
      idOwner: owner,
    };
    if (toolUseId) {
      target.toolStepByUseId.set(toolUseId, step);
      if (target.subagentByToolUseId instanceof Map) target.subagentByToolUseId.set(toolUseId, step);
    }
    target.steps.push(step);
    return step;
  }

  if (kind === 'tool_use') {
    const step = {
      ...base,
      type: 'tool',
      toolClass: d.toolClass === 'command' ? 'command' : 'tool',
      toolUseId: typeof d.toolUseId === 'string' ? d.toolUseId : null,
      name: typeof d.name === 'string' && d.name ? d.name : 'tool',
      summary: typeof p.summary === 'string' ? p.summary : '',
      inputSummary: typeof d.inputSummary === 'string' ? d.inputSummary : '',
      description: typeof d.description === 'string' ? d.description : '',
      status: 'pending',
      result: null,
    };
    if (step.toolUseId) target.toolStepByUseId.set(step.toolUseId, step);
    target.steps.push(step);
    return step;
  }
  if (kind === 'file_edit') {
    const step = {
      ...base,
      type: 'tool',
      toolClass: 'file_edit',
      toolUseId: typeof d.toolUseId === 'string' ? d.toolUseId : null,
      name: typeof d.tool === 'string' && d.tool ? d.tool : 'Edit',
      path: typeof d.path === 'string' ? d.path : '',
      summary: typeof p.summary === 'string' ? p.summary : '',
      inputSummary: typeof d.inputSummary === 'string' ? d.inputSummary : '',
      status: 'pending',
      result: null,
    };
    if (step.path) target.filePaths.add(step.path);
    if (step.toolUseId) target.toolStepByUseId.set(step.toolUseId, step);
    target.steps.push(step);
    return step;
  }
  if (kind === 'tool_result') {
    const toolUseId = typeof d.toolUseId === 'string' ? d.toolUseId : null;
    const targetStep = toolUseId ? target.toolStepByUseId.get(toolUseId) : null;
    const result = {
      ok: d.ok !== false,
      output: typeof d.outputSummary === 'string' ? d.outputSummary : '',
      truncated: d.truncated && typeof d.truncated === 'object' ? d.truncated : null,
      name: typeof d.name === 'string' && d.name ? d.name : null,
    };
    if (targetStep) {
      targetStep.result = result;
      targetStep.status = result.ok ? 'ok' : 'error';
      if (eventTs) targetStep.endedAt = eventTs;
      return targetStep;
    }
    const step = {
      ...base,
      type: 'tool_result',
      toolUseId,
      name: result.name || 'tool',
      ok: result.ok,
      output: result.output,
      truncated: result.truncated,
      summary: typeof p.summary === 'string' ? p.summary : '',
      status: result.ok ? 'ok' : 'error',
    };
    target.steps.push(step);
    return step;
  }
  if (kind === 'command') {
    const toolUseId = typeof d.toolUseId === 'string' ? d.toolUseId : null;
    const targetStep = toolUseId ? target.toolStepByUseId.get(toolUseId) : null;
    const exitCode = typeof d.exitCode === 'number' ? d.exitCode : null;
    const fields = {
      toolClass: 'command',
      command: typeof d.command === 'string' ? d.command : typeof p.summary === 'string' ? p.summary : '',
      exitCode,
      ok: d.ok !== false && (exitCode === null || exitCode === 0),
      status: d.ok === false || (exitCode !== null && exitCode !== 0) ? 'error' : 'ok',
      output: typeof d.output === 'string' ? d.output : '',
      truncated: d.truncated && typeof d.truncated === 'object' ? d.truncated : null,
      description: typeof d.description === 'string' ? d.description : '',
      result: null,
    };
    if (targetStep) {
      Object.assign(targetStep, fields);
      if (eventTs) targetStep.endedAt = eventTs;
      return targetStep;
    }
    const step = { ...base, type: 'command', toolUseId, name: 'Bash', summary: typeof p.summary === 'string' ? p.summary : '', inputSummary: '', ...fields };
    target.steps.push(step);
    return step;
  }
  if (kind === 'message' || kind === 'thinking' || kind === 'reasoning') {
    const step = {
      ...base,
      type: kind === 'message' ? 'message' : 'thinking',
      text: detailText || (typeof p.summary === 'string' ? p.summary : ''),
      summary: typeof p.summary === 'string' ? p.summary : '',
      truncNote,
    };
    target.steps.push(step);
    return step;
  }
  if (kind === 'approval' || kind === 'question') {
    const step = { ...base, type: kind, summary: typeof p.summary === 'string' ? p.summary : '', detail: d };
    target.steps.push(step);
    return step;
  }
  if (kind === 'raw') {
    const step = { ...base, type: 'raw', text: detailText, summary: typeof p.summary === 'string' ? p.summary : '', truncNote };
    target.steps.push(step);
    return step;
  }
  const step = { ...base, type: 'unknown', summary: typeof p.summary === 'string' ? p.summary : '', detail: d };
  target.steps.push(step);
  return step;
}

function groupSteps(steps) {
  const out = [];
  let run = [];
  const flush = () => {
    if (!run.length) return;
    const hasCall = run.some(
      (s) => s.type === 'tool' || s.type === 'command' || s.toolClass === 'command' || s.toolClass === 'file_edit',
    );
    if (run.length >= 2 && hasCall) {
      out.push({ type: 'work', key: `work:${run[0].id}`, steps: [...run] });
    } else {
      for (const s of run) out.push({ type: 'step', step: s });
    }
    run = [];
  };
  for (const step of steps) {
    const isWork = step.type === 'thinking' || step.type === 'tool' || step.type === 'command' || step.type === 'tool_result';
    if (isWork) run.push(step);
    else {
      flush();
      out.push({ type: 'step', step });
    }
  }
  flush();
  return out;
}

function workRunSentence(view, steps) {
  const counts = { read: 0, edit: 0, search: 0, command: 0, tool: 0, think: 0, failed: 0, interrupted: 0 };
  for (const s of steps) {
    if (s.type === 'thinking') counts.think += 1;
    else if (s.type === 'command' || s.toolClass === 'command') counts.command += 1;
    else if (s.toolClass === 'file_edit' || /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(s.name || '')) counts.edit += 1;
    else if (/^Read$/.test(s.name || '')) counts.read += 1;
    else if (/^(Grep|Glob)$/.test(s.name || '')) counts.search += 1;
    else if (s.type === 'tool' || s.type === 'tool_result') counts.tool += 1;

    let failed = false;
    if (s.type === 'command' || s.toolClass === 'command') {
      failed = s.status === 'error' || s.ok === false || (typeof s.exitCode === 'number' && s.exitCode !== 0);
    } else if (s.result) {
      failed = s.result.ok === false || s.status === 'error';
    } else {
      failed = s.ok === false || s.status === 'error';
    }
    if (failed) counts.failed += 1;
    if (view.finalized && view.summary?.status === 'cancelled' && s.type === 'tool' && s.status === 'pending') {
      counts.interrupted += 1;
    }
  }
  const parts = [];
  if (counts.read) parts.push(`read ${counts.read} file${counts.read === 1 ? '' : 's'}`);
  if (counts.edit) parts.push(`edited ${counts.edit} file${counts.edit === 1 ? '' : 's'}`);
  if (counts.search) parts.push(`searched ${counts.search} time${counts.search === 1 ? '' : 's'}`);
  if (counts.command) parts.push(`ran ${counts.command} command${counts.command === 1 ? '' : 's'}`);
  if (counts.tool) parts.push(`called ${counts.tool} tool${counts.tool === 1 ? '' : 's'}`);
  if (counts.think) parts.push(`thought ${counts.think} time${counts.think === 1 ? '' : 's'}`);
  if (counts.failed) parts.push(`failed ${counts.failed} time${counts.failed === 1 ? '' : 's'}`);
  if (counts.interrupted) parts.push(`interrupted ${counts.interrupted} step${counts.interrupted === 1 ? '' : 's'}`);
  if (!parts.length) parts.push(`${steps.length} step${steps.length === 1 ? '' : 's'}`);
  return parts.join(' · ');
}

function buildStepContent(view, step, tag = 'div') {
  if (step.type === 'message') {
    const finalText = view.finalized && view.summary ? String(view.summary.finalText ?? '') : '';
    if (view.finalized && !step.inSubagent && sameReplyText(step.text, finalText)) {
      const node = make(tag, 'tl-item message dup');
      const content = make('div', 'tl-content');
      content.appendChild(make('div', 'tl-dup-final', 'Same as the final reply above; merged'));
      node.appendChild(content);
      return node;
    }
    const node = make(tag, 'tl-item message');
    const content = make('div', 'tl-content');
    const body = make('div', 'tl-md md-body');
    setMarkdown(body, step.text && step.text.trim() !== '' ? step.text : '(no text output from the agent)');
    content.appendChild(body);
    if (step.truncNote) content.appendChild(make('p', 'trunc-note', step.truncNote));
    node.appendChild(content);
    return node;
  }
  if (step.type === 'subagent') {
    // Read-only subagent entry: clicking opens the subagent's own view in the
    // center main area (issue #11); the old inline expansion is replaced.
    const node = make(tag, 'tl-item subagent subagent-step');
    const content = make('div', 'tl-content');
    const label = buildSubagentLabel(step);
    const status = deriveSubagentStatus({
      result: step.result ?? null,
      status: step.status ?? 'pending',
      turnActive: Boolean(view.active && !view.finalized),
      turnFinalized: Boolean(view.finalized),
      turnStatus: view.summary?.status ?? null,
    });
    const statusLabel = SUBAGENT_STATUS_LABELS[status] ?? status;
    const statusTone = SUBAGENT_STATUS_TONES[status] ?? '';
    const childSteps = Array.isArray(step.steps) ? step.steps : [];
    const cmdCount = childSteps.filter((s) => s.type === 'command' || s.toolClass === 'command').length;
    const btn = make('button', 'subagent-summary subagent-entry');
    btn.type = 'button';
    btn.title = label;
    btn.setAttribute('aria-label', `${SUBAGENT_COPY.openEntry}: ${label} · ${statusLabel}`);
    btn.appendChild(icon('chevron-right', 'subagent-chevron'));
    btn.appendChild(make('span', 'subagent-label', label));
    if (step.runInBackground) btn.appendChild(make('span', 'subagent-type', SUBAGENT_COPY.background));
    const countParts = [`${childSteps.length} step${childSteps.length === 1 ? '' : 's'}`];
    if (cmdCount > 0) countParts.push(`${cmdCount} command${cmdCount === 1 ? '' : 's'}`);
    btn.appendChild(make('span', 'subagent-counts', `· ${countParts.join(' · ')}`));
    const badge = make('span', `chip ${statusTone} subagent-entry-status`);
    if (status === 'running') badge.appendChild(make('span', 'spinner subagent-spinner'));
    badge.appendChild(make('span', '', statusLabel));
    btn.appendChild(badge);
    const durationText = formatSubagentDuration(
      subagentDurationMs({ startedAt: step.startedAt, endedAt: step.endedAt, status }, { now: Date.now() }),
      { running: status === 'running' },
    );
    if (durationText) btn.appendChild(make('span', 'subagent-counts subagent-entry-duration', `· ${durationText}`));
    btn.addEventListener('click', () => openSubagentForStep(step));
    content.appendChild(btn);
    node.appendChild(content);
    return node;
  }
  if (step.type === 'thinking') {
    const node = make(tag, 'tl-item thinking');
    const content = make('div', 'tl-content');
    const details = make('details', 'tl-details thinking-details');
    bindDetailsOpen(view, details, `think:${step.id}`);
    const summaryText = firstLine(step.summary || step.text) || '…';
    details.appendChild(make('summary', 'tl-summary', `Thinking: ${clip(summaryText, 100)}`));
    details.appendChild(make('pre', 'tl-pre', step.text || '(no content)'));
    if (step.truncNote) details.appendChild(make('p', 'trunc-note', step.truncNote));
    content.appendChild(details);
    node.appendChild(content);
    return node;
  }
  if (step.type === 'command' || step.toolClass === 'command') {
    const failed = step.status === 'error' || step.ok === false || (typeof step.exitCode === 'number' && step.exitCode !== 0);
    const node = make(tag, `tl-item command${failed ? ' error' : ''}`);
    const content = make('div', 'tl-content');
    const output = typeof step.output === 'string' ? step.output : '';
    const hasDetail = Boolean(output) || Boolean(step.truncated && step.truncated.omittedBytes > 0);
    const renderHead = (headEl) => {
      if (step.description) headEl.appendChild(make('span', 'tl-command-desc', step.description));
      const cmdEl = make('code', 'command-text', step.command || step.inputSummary || step.summary || '(command)');
      cmdEl.title = step.command || step.inputSummary || '';
      headEl.appendChild(cmdEl);
      if (typeof step.exitCode === 'number') {
        const exitChip = make('span', `chip ${step.exitCode === 0 ? 'ok' : 'err'}`, step.exitCode === 0 ? 'success' : 'failed');
        exitChip.title = `exit ${step.exitCode}`;
        headEl.appendChild(exitChip);
      } else if (step.status === 'pending') {
        headEl.appendChild(make('span', 'chip', 'In progress'));
      } else if (failed) {
        headEl.appendChild(make('span', 'chip err', 'Failed'));
      }
      return headEl;
    };
    const details = hasDetail ? make('details', 'tl-details command-details') : null;
    const head = renderHead(make(details ? 'summary' : 'div', details ? 'tl-summary tl-command-head' : 'tl-command-head'));
    if (details) {
      bindDetailsOpen(view, details, `cmd:${step.id}`);
      details.appendChild(head);
      if (output) {
        const outKey = `out:${step.id}`;
        const expanded = view.expandedOutputs.has(outKey);
        const limit = 1200;
        const isLong = output.length > limit;
        const shown = expanded || !isLong ? output : output.slice(0, limit);
        const outWrap = make('div', 'command-output-wrap');
        const outBar = make('div', 'command-output-bar');
        outBar.appendChild(make('span', 'command-output-label', 'Output'));
        outBar.appendChild(makeCopyButton(() => output, { label: 'Copy output' }));
        outWrap.appendChild(outBar);
        outWrap.appendChild(make('pre', 'command-output', shown + (isLong && !expanded ? '\n…' : '')));
        if (isLong) {
          const btn = make('button', 'ghost sm output-toggle', expanded ? 'Collapse output' : 'Show all output');
          btn.type = 'button';
          btn.addEventListener('click', () => {
            if (view.expandedOutputs.has(outKey)) view.expandedOutputs.delete(outKey);
            else view.expandedOutputs.add(outKey);
            renderProcess(view);
          });
          outWrap.appendChild(btn);
        }
        details.appendChild(outWrap);
      }
      if (step.truncated && step.truncated.omittedBytes > 0) {
        details.appendChild(make('p', 'trunc-note', truncNoteFromOmitted(step.truncated.omittedBytes)));
      }
      content.appendChild(details);
    } else {
      content.appendChild(head);
    }
    node.appendChild(content);
    return node;
  }
  if (step.type === 'tool' || step.type === 'tool_result') {
    const isEdit = step.toolClass === 'file_edit' || /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(step.name || '');
    const failed = step.status === 'error' || (step.result && step.result.ok === false) || step.ok === false;
    const node = make(tag, `tl-item ${failed ? 'warn' : 'info'}`);
    const content = make('div', 'tl-content');
    const line = make('div', 'tl-line');
    const labelParts = [];
    if (step.type === 'tool_result') {
      labelParts.push(make('span', 'tl-text', `Tool result · ${step.name || 'tool'} (${step.ok === false ? 'error' : 'returned'})`));
    } else if (isEdit) {
      const pathText = step.path || step.summary || '(unknown path)';
      labelParts.push(make('span', 'tl-text', 'Edited file: '));
      if (step.path) labelParts.push(makeFileLinkButton(step.path));
      else labelParts.push(make('span', 'tl-text', pathText));
    } else {
      const toolName = String(step.name || 'tool');
      const candidate = step.type === 'tool' && step.toolClass !== 'command' ? timelineFileCandidate(step) : null;
      if (candidate && /^(Read|Write|Edit|MultiEdit|NotebookEdit|View)$/i.test(toolName)) {
        labelParts.push(make('span', 'tl-text', `Using tool ${toolName} · `));
        labelParts.push(makeFileLinkButton(candidate));
      } else {
        labelParts.push(
          make('span', 'tl-text', `Using tool ${toolName}${step.inputSummary ? ` · ${clip(step.inputSummary, 120)}` : ''}`),
        );
      }
    }
    for (const part of labelParts) line.appendChild(part);
    if (step.type === 'tool' && step.status === 'pending' && step.toolClass !== 'command') {
      line.appendChild(make('span', 'chip', 'In progress'));
    }
    if (step.type === 'tool' && step.result) {
      line.appendChild(make('span', `chip ${step.result.ok ? 'ok' : 'err'}`, step.result.ok ? 'Done' : 'Error'));
    }
    content.appendChild(line);
    const output = step.type === 'tool_result' ? step.output : step.result?.output;
    const detailParts = [];
    if (step.inputSummary) detailParts.push(`Input: ${step.inputSummary}`);
    if (output) detailParts.push(output);
    if (detailParts.length) {
      const details = make('details', 'tl-details');
      bindDetailsOpen(view, details, `tool:${step.id}`);
      details.appendChild(make('summary', 'tl-summary', step.type === 'tool_result' ? 'View tool output' : 'View tool details'));
      details.appendChild(make('pre', 'tl-pre', detailParts.join('\n\n')));
      const tr = step.truncated || step.result?.truncated;
      if (tr && tr.omittedBytes > 0) details.appendChild(make('p', 'trunc-note', truncNoteFromOmitted(tr.omittedBytes)));
      content.appendChild(details);
    }
    node.appendChild(content);
    return node;
  }
  if (step.type === 'approval' || step.type === 'question') {
    const node = make(tag, 'tl-item warn');
    const content = make('div', 'tl-content');
    const line = make('div', 'tl-line');
    const cleaned = String(step.summary || '').replace(/^approval:\s*/i, '').trim();
    line.appendChild(
      make(
        'span',
        'tl-text',
        step.type === 'question' ? `Agent question: ${cleaned || '(no content)'}` : `Agent approval request: ${cleaned || '(no description)'}`,
      ),
    );
    content.appendChild(line);
    const details = make('details', 'tl-details');
    bindDetailsOpen(view, details, `approval:${step.id}`);
    details.appendChild(make('summary', 'tl-summary', 'View raw record'));
    let text = '';
    try {
      text = JSON.stringify(step.detail ?? {}, null, 2);
    } catch {
      text = String(step.detail ?? '');
    }
    details.appendChild(make('pre', 'tl-pre', text));
    content.appendChild(details);
    node.appendChild(content);
    return node;
  }
  if (step.type === 'raw') {
    const node = make(tag, 'tl-item muted');
    const content = make('div', 'tl-content');
    const line = make('div', 'tl-line');
    line.appendChild(make('span', 'tl-text', `stderr: ${clip(step.text || step.summary || '', 200)}`));
    content.appendChild(line);
    if (step.text && step.text.trim() !== '' && normalizeReplyText(step.text) !== normalizeReplyText(step.summary)) {
      const details = make('details', 'tl-details');
      bindDetailsOpen(view, details, `raw:${step.id}`);
      details.appendChild(make('summary', 'tl-summary', 'Show raw lines'));
      details.appendChild(make('pre', 'tl-pre', step.text));
      if (step.truncNote) details.appendChild(make('p', 'trunc-note', step.truncNote));
      content.appendChild(details);
    } else if (step.truncNote) {
      content.appendChild(make('p', 'trunc-note', step.truncNote));
    }
    node.appendChild(content);
    return node;
  }
  const node = make(tag, 'tl-item muted');
  const content = make('div', 'tl-content');
  const line = make('div', 'tl-line');
  line.appendChild(make('span', 'tl-text', `${step.kind || 'unknown'}${step.summary ? `: ${step.summary}` : ''}`));
  content.appendChild(line);
  node.appendChild(content);
  return node;
}

function renderProcessSteps(view, steps, container) {
  const groups = groupSteps(steps);
  for (const group of groups) {
    if (group.type === 'work') {
      const li = make('li', 'work-run-item');
      const details = make('details', 'work-run');
      bindDetailsOpen(view, details, group.key);
      details.appendChild(make('summary', 'work-run-summary', workRunSentence(view, group.steps)));
      const body = make('div', 'work-run-body');
      for (const step of group.steps) body.appendChild(buildStepContent(view, step, 'div'));
      details.appendChild(body);
      li.appendChild(details);
      container.appendChild(li);
    } else {
      container.appendChild(buildStepContent(view, group.step, 'li'));
    }
  }
}

function renderProcess(view) {
  const prevScroll = view.processPanel.scrollTop;
  view.timeline.replaceChildren();
  renderProcessSteps(view, view.steps, view.timeline);
  const hasSteps = view.steps.length > 0;
  view.timeline.hidden = !hasSteps;
  view.timelineEmpty.hidden = hasSteps;
  if (!hasSteps) {
    view.timelineEmpty.textContent =
      view.emptyCopy || (view.finalized ? 'No process recorded for this turn.' : 'Waiting for agent output…');
  }
  view.processPanel.scrollTop = prevScroll;
}

function applyTurnEvent(view, ev, { live = false } = {}) {
  if (!ev || typeof ev.type !== 'string') return;
  if (ev.type === 'run.queued' && ev.payload?.task?.goal && view.goalTextEl && !view.goalTextEl.textContent) {
    view.goalTextEl.textContent = ev.payload.task.goal;
  }
  if ((ev.type === 'run.started' || ev.type === 'run.queued') && !view.startedAtMs) {
    const ts = Date.parse(ev.ts);
    if (!Number.isNaN(ts)) view.startedAtMs = ts;
  }
  if (ev.type === 'workspace.changed') {
    view.workspaceChanged = ev.payload ?? null;
    const files = Array.isArray(ev.payload?.files) ? ev.payload.files : [];
    view.stats.files = files.length;
    renderTurnSummaryRow(view);
    if (live && state.followBottom) scrollTurnsToBottom();
    return;
  }
  if (ev.type === 'workspace.outside_changed') {
    const info = outsidePathsText({ outsideChanges: [ev.payload ?? {}] });
    if (info) {
      view.outside.textContent = info.text;
      view.outside.title = info.title;
      view.outside.dataset.git = info.gitChanged ? '1' : '0';
      view.outside.hidden = false;
    }
    return;
  }
  if (ev.type === 'user.message') {
    handleUserMessageEvent(view, ev, { live });
    return;
  }
  if (ev.type === 'agent.activity') {
    const p = ev.payload && typeof ev.payload === 'object' ? ev.payload : {};
    const kind = typeof p.kind === 'string' ? p.kind : 'unknown';
    if (kind === 'status') return;
    const eventTs = typeof ev.ts === 'string' && ev.ts ? ev.ts : null;
    const parentToolUseId =
      typeof p.parentToolUseId === 'string' && p.parentToolUseId ? p.parentToolUseId : null;
    let added;
    if (parentToolUseId) {
      // Subagent internal activity: nested under its Agent call, never counted
      // as a main-thread step / command.
      const owner = findSubagentOwner(view, parentToolUseId) || view;
      const target = ensureSubagentStep(owner, parentToolUseId, eventTs);
      added = addActivityStep(target, p, eventTs);
    } else {
      view.stats.steps += 1;
      if (kind === 'command') view.stats.commands += 1;
      added = addActivityStep(view, p, eventTs);
    }
    view.stats.files = view.workspaceChanged
      ? Array.isArray(view.workspaceChanged.files)
        ? view.workspaceChanged.files.length
        : 0
      : view.filePaths.size;
    renderProcess(view);
    renderTurnSummaryRow(view);
    if (kind === 'subagent' || parentToolUseId || (added && added.type === 'subagent') || state.subagentView?.activeKey) {
      refreshSubagentUi();
    }
    if (live && state.followBottom) scrollTurnsToBottom();
  }
}

function renderTurnResult(view, summary) {
  // Only a successful run's finalText is the "final reply". Failed/cancelled
  // runs carry SDK error diagnostics in finalText — show those via the reason
  // line / process area instead of labelling them as a reply.
  const finalText = typeof summary.finalText === 'string' ? summary.finalText : '';
  const who = agentName(summary.agent?.id);
  if (view.finalWho) view.finalWho.textContent = who;
  if (view.finalAvatar) view.finalAvatar.textContent = (who.match(/[A-Za-z\u4e00-\u9fff]/)?.[0] || 'A').toUpperCase();
  if (view.finalTime) view.finalTime.textContent = formatShortTime(summary.endedAt || summary.startedAt || summary.queuedAt);
  if (summary.status === 'succeeded' && finalText.trim() !== '') {
    view.finalBox.hidden = false;
    setMarkdown(view.finalTextEl, finalText);
  } else {
    view.finalBox.hidden = true;
    view.finalTextEl.dataset.mdText = '';
    view.finalTextEl.innerHTML = '';
  }
  const info = resultReason(summary);
  view.reasonText = info.text || '';
  // Failed turns put the short human reason directly in the result row; other
  // terminal states keep it as a quiet line below the answer.
  const inlineReason = summary.status === 'failed';
  view.reasonEl.hidden = !info.text || inlineReason;
  view.reasonEl.textContent = inlineReason ? '' : info.text || '';
  view.techDetails.hidden = !info.tech;
  view.techDetails.open = false;
  view.techDetailText.textContent = info.tech || '';
  renderTurnSummaryRow(view);
}

function renderTurnExtras(view, summary) {
  // outside_changed fact line (never folded)
  const outsideInfo = outsidePathsText(summary);
  if (outsideInfo) {
    view.outside.textContent = outsideInfo.text;
    view.outside.title = outsideInfo.title;
    view.outside.dataset.git = outsideInfo.gitChanged ? '1' : '0';
    view.outside.hidden = false;
  } else {
    view.outside.hidden = true;
    view.outside.textContent = '';
    view.outside.title = '';
  }

  // diff rollup: collapsed by default; per-file unified diff / non-git manifest on expand
  const wc = summary.workspaceChanged;
  const changedFiles = Array.isArray(wc?.files) ? wc.files : [];
  if (wc && changedFiles.length > 0) {
    view.diffDetails.hidden = false;
    if (!view.diffInit) {
      view.diffDetails.open = false;
      view.diffInit = true;
    }
    const patch = state.sessionPatches.get(view.runId);
    const patchText = patch && patch.status === 'ok' ? patch.text : null;
    const stats = renderDiffFilesInto({
      listEl: view.diffList,
      titleEl: null,
      noteEl: view.diffNote,
      summary,
      patchText,
      onOpenFile: (p) => rpOpenFile(p),
    });
    updateTurnDiffSummary(view, wc, stats);
    if (patchText === null) {
      if (patch && (patch.status === 'missing' || patch.status === 'error')) {
        view.diffNote.hidden = false;
        view.diffNote.textContent =
          patch.status === 'missing' ? 'No patch file available to show; only the changed files are listed below.' : 'Failed to read the patch; only the changed files are listed below.';
      } else {
        view.diffNote.hidden = true;
        view.diffNote.textContent = '';
      }
    }
  } else {
    view.diffDetails.hidden = true;
  }

  if (els.sessionExportBtn) els.sessionExportBtn.hidden = !latestExportableView();
  if (state.view === 'session' && state.followBottom) scrollTurnsToBottom();

  // actions
  const terminal = ACTIONABLE_STATUSES.has(summary.status);
  view.actions.replaceChildren();
  view.actions.hidden = true;
  view.actionNote.hidden = true;
  if (terminal) {
    if (wc && changedFiles.length > 0) {
      // View diff opens/reuses the right panel Diff tab scoped to this turn;
      // Copy patch stays as a quick per-turn copy beside the summary row.
      const viewDiffBtn = make('button', 'ghost sm');
      viewDiffBtn.type = 'button';
      viewDiffBtn.appendChild(icon('git-compare'));
      viewDiffBtn.appendChild(make('span', 'btn-label', 'View diff'));
      viewDiffBtn.title = 'Open this turn’s changes in the right panel';
      viewDiffBtn.addEventListener('click', () => rpOpenDiff({ scope: 'turn', runId: view.runId }));
      view.actions.appendChild(viewDiffBtn);
      const copyBtn = make('button', 'ghost sm');
      copyBtn.type = 'button';
      copyBtn.appendChild(icon('copy'));
      copyBtn.appendChild(make('span', 'copy-label', 'Copy patch'));
      copyBtn.addEventListener('click', () => copyTurnPatch(view, copyBtn));
      view.actions.appendChild(copyBtn);
      view.actions.hidden = false;
    }
  }
}

function updateTurnDiffSummary(view, wc, stats) {
  if (!view.diffSummary) return;
  const count = Array.isArray(wc?.files) ? wc.files.length : 0;
  const parts = [make('span', 'diff-summary-label', 'Changes this turn'), make('span', 'diff-summary-count', `${count} file${count === 1 ? '' : 's'}`)];
  if (stats && (stats.added > 0 || stats.removed > 0)) {
    parts.push(make('span', 'diff-summary-add', `+${stats.added}`));
    parts.push(make('span', 'diff-summary-del', `−${stats.removed}`));
  }
  view.diffSummary.replaceChildren(...parts);
}

function reconcileQueueFromSummary(summary, view) {
  const session = state.currentSession;
  if (!session) return;
  const q = queueFor(session.id);
  if (!q.cards.length) {
    renderQueueTray();
    return;
  }
  const list = Array.isArray(summary?.userMessages) ? summary.userMessages : [];
  for (const m of list) {
    if (!m || typeof m.messageId !== 'string' || !m.messageId) continue;
    const card = q.cards.find((c) => c.messageId === m.messageId);
    if (!card) continue;
    if (m.status === 'delivered') {
      if (view) ensureDeliveredBubble(view, m, null);
      q.cards = q.cards.filter((c) => c !== card);
    } else if (m.status === 'cancelled') {
      card.state = 'cancelled';
      card.paused = true;
    } else if (m.status === 'queued' || m.status === 'failed' || m.status === 'sending') {
      card.paused = true;
    }
  }
  if (q.cards.length > 0) {
    q.paused = true;
    for (const c of q.cards) c.paused = true;
  } else {
    q.paused = false;
  }
  renderQueueTray();
}

function finalizeTurnView(view, summary, { live = false } = {}) {
  view.summary = summary;
  view.finalized = true;
  view.active = false;
  setTurnStatus(view, summary.status, summary.durationMs);
  if (typeof summary.goal === 'string' && summary.goal !== '' && view.goalTextEl) view.goalTextEl.textContent = summary.goal;

  const files = Array.isArray(summary.filesChanged)
    ? summary.filesChanged.length
    : summary.workspaceChanged && Array.isArray(summary.workspaceChanged.files)
      ? summary.workspaceChanged.files.length
      : view.stats.files;
  const commands = Array.isArray(summary.commands) ? summary.commands.length : view.stats.commands;
  let steps = view.stats.steps;
  if (typeof summary.activityCount === 'number') {
    steps = Math.max(0, summary.activityCount - (summary.kindCounts?.status ?? 0));
  }
  view.stats = { steps, commands, files };

  if (Array.isArray(summary.userMessages)) {
    for (const m of summary.userMessages) {
      if (m && m.status === 'delivered') ensureDeliveredBubble(view, m, null);
    }
  }

  renderTurnResult(view, summary);
  renderTurnExtras(view, summary);

  // Finished turns collapse by default; expanded state is remembered per session.
  const pinned = state.expandedTurnsSessionId === state.currentSession?.id && state.expandedTurns.has(view.runId);
  setTurnExpanded(view, pinned, { persist: false });
  renderProcess(view);

  if (summary.workspaceChanged) loadTurnPatch(view, summary);
  if (state.view === 'session' && state.followBottom) scrollTurnsToBottom();

  if (live && state.currentSession) {
    const session = state.currentSession;
    session.running = false;
    session.activeRunId = null;
    session.lastStatus = summary.status;
    if (summary.status === 'succeeded' && !session.claudeSessionId) {
      session.claudeSessionId = summary.claudeSessionId || summary.agent?.sessionId || null;
      session.resumable = Boolean(session.claudeSessionId);
    }
    if (typeof summary.turnIndex === 'number') {
      session.turnCount = Math.max(session.turnCount ?? 0, summary.turnIndex);
    }
    reconcileQueueFromSummary(summary, view);
    els.sessionStopBtn.disabled = false;
    setBtnLabel(els.sessionStopBtn, 'Stop');
    renderSessionHeader();
    scheduleSidebarRefresh(true);
    rpInvalidateSessionData(session.id);
  } else {
    renderTurnSummaryRow(view);
    updateJumpLatestButton();
  }
  refreshSubagentUi();
}


async function exportTurnPatch(view, summary) {
  let patch = state.sessionPatches.get(view.runId);
  if (!patch || patch.status !== 'ok') {
    const result = await requestPatch(view.runId);
    patch = result.ok ? { status: 'ok', text: result.text } : { status: result.status, text: null };
    state.sessionPatches.set(view.runId, patch);
    if (state.currentSession && state.turnViews.get(view.runId) === view) {
      renderTurnExtras(view, summary);
    }
  }
  if (!patch || patch.status !== 'ok') {
    view.actionNote.textContent = 'No patch file available to export.';
    view.actionNote.hidden = false;
    return;
  }
  const record = await recordAction(view.runId, 'export_patch');
  view.actionNote.textContent = record.ok
    ? 'Patch exported and recorded in the action log.'
    : 'Patch exported, but the action log was not written: ' + actionErrorText(record);
  view.actionNote.hidden = false;
  triggerDownload(patch.text, `loom-${view.runId}.patch`);
}

async function copyTurnPatch(view, btn = null) {
  let patch = state.sessionPatches.get(view.runId);
  if (!patch || patch.status !== 'ok') {
    const result = await requestPatch(view.runId);
    patch = result.ok ? { status: 'ok', text: result.text } : { status: result.status, text: null };
    state.sessionPatches.set(view.runId, patch);
  }
  if (!patch || patch.status !== 'ok') {
    view.actionNote.textContent = 'No patch content to copy.';
    view.actionNote.hidden = false;
    if (btn) flashCopied(btn, false, 'Copy patch');
    return;
  }
  const copied = await copyToClipboard(patch.text);
  if (btn) flashCopied(btn, copied, 'Copy patch');
  view.actionNote.textContent = copied ? 'Patch content copied to the clipboard.' : 'Copy failed; use "Export patch" to download instead.';
  view.actionNote.hidden = false;
}

async function loadTurnPatch(view, summary) {
  state.sessionPatches.set(view.runId, { status: 'loading', text: null });
  if (state.currentSession && state.turnViews.get(view.runId) === view) renderTurnExtras(view, summary);
  const result = await requestPatch(view.runId);
  const patch = result.ok ? { status: 'ok', text: result.text } : { status: result.status, text: null };
  state.sessionPatches.set(view.runId, patch);
  if (!state.currentSession || state.turnViews.get(view.runId) !== view) return;
  renderTurnExtras(view, view.summary ?? summary);
}

function mergeTurnDetail(turn, summary) {
  return {
    ...turn,
    status: summary?.status ?? turn.status,
    goal: summary?.goal ?? turn.goal,
    durationMs: summary?.durationMs ?? turn.durationMs,
    exitCode: summary?.exitCode ?? turn.exitCode,
    finalText: summary?.finalText ?? turn.finalText,
    error: summary?.error ?? turn.error,
    filesChanged: Array.isArray(summary?.filesChanged) ? summary.filesChanged.length : turn.filesChanged,
    commandsCount: Array.isArray(summary?.commands) ? summary.commands.length : turn.commandsCount,
  };
}

function parseSseText(text) {
  const events = [];
  let summary = null;
  for (const block of String(text ?? '').split('\n\n')) {
    if (block.trim() === '') continue;
    const lines = block.split('\n');
    const eventName = lines.find((l) => l.startsWith('event: '))?.slice(7) ?? null;
    const dataLines = lines.filter((l) => l.startsWith('data: ')).map((l) => l.slice(6));
    if (!dataLines.length) continue;
    let data;
    try {
      data = JSON.parse(dataLines.join('\n'));
    } catch {
      continue;
    }
    if (eventName === 'summary') summary = data;
    else events.push(data);
  }
  return { events, summary };
}

async function loadTurnReplay(view, token) {
  let res;
  try {
    res = await fetch(`/api/runs/${view.runId}/events`);
  } catch {
    view.timelineEmpty.hidden = false;
    view.timelineEmpty.textContent = 'Could not load the run record for this turn (local service unavailable).';
    return;
  }
  if (!res.ok) {
    view.timelineEmpty.hidden = false;
    view.timelineEmpty.textContent = 'Could not find the run record for this turn (it may have been deleted).';
    setTurnStatus(view, 'missing');
    return;
  }
  const text = await res.text();
  if (token !== state.sessionToken) return;
  const { events, summary } = parseSseText(text);
  for (const ev of events) applyTurnEvent(view, ev, { live: false });
  if (summary) {
    finalizeTurnView(view, summary, { live: false });
  } else if (events.length === 0) {
    view.timelineEmpty.hidden = false;
    view.timelineEmpty.textContent = 'No process recorded for this turn.';
  } else if (!view.finalized) {
    view.timelineEmpty.hidden = true;
  }
  refreshSubagentUi();
}

function connectTurnSse(view, token) {
  const es = new EventSource(`/api/runs/${view.runId}/events`);
  view.source = es;
  if (state.sessionSource === null) state.sessionSource = es;
  es.onmessage = (e) => {
    if (token !== state.sessionToken || state.turnViews.get(view.runId) !== view) return;
    let ev;
    try {
      ev = JSON.parse(e.data);
    } catch {
      return;
    }
    applyTurnEvent(view, ev, { live: true });
  };
  es.addEventListener('summary', (e) => {
    let summary;
    try {
      summary = JSON.parse(e.data);
    } catch {
      return;
    }
    try {
      es.close();
    } catch {
      /* ignore */
    }
    if (view.source === es) view.source = null;
    if (state.sessionSource === es) state.sessionSource = null;
    if (token !== state.sessionToken || state.turnViews.get(view.runId) !== view) return;
    finalizeTurnView(view, summary, { live: true });
  });
  es.onerror = () => {
    if (view.source !== es) return;
    if (token !== state.sessionToken) return;
    if (!view.finalized && els.sessionRunningText && state.currentSession?.running) {
      els.sessionRunningText.textContent = 'Reconnecting…';
    }
  };
}

async function openSession(sessionId, { liveRunId = null } = {}) {
  if (typeof sessionId !== 'string' || !/^ses_[A-Za-z0-9_-]+$/.test(sessionId)) return;
  closeSource();
  closeSessionSources();
  stopElapsedTimer();
  const token = ++state.sessionToken;
  state.openToken += 1;
  state.currentRunId = null;
  state.currentSession = null;
  state.editingTitle = false;
  state.sendingTurn = false;
  state.turnViews = new Map();
  state.sessionPatches = new Map();
  state.subagentView = reduceSubagentNav(state.subagentView, { type: 'session-changed' });
  state.subagentOpen = new Map();
  state.subagentMenuOpen = false;
  state.subagentMainScrollTop = 0;
  state.subagentMainFollow = true;
  state.subagentActive = null;
  resetSubagentMode();
  state.selectedSessionId = sessionId;
  state.unassignedActive = false;
  saveSession(sessionId);
  rpClearSessionCaches(sessionId);
  rpLoadForSession(sessionId);
  rpApplyLayout();
  renderProjectTree();
  setBackTarget('project');
  els.sessionTitleText.textContent = 'Loading…';
  els.sessionTitleText.title = '';
  els.sessionTitleText.hidden = false;
  els.sessionTitleInput.value = '';
  els.sessionTitleInput.readOnly = true;
  els.sessionTitleInput.hidden = true;
  els.sessionTitleEdit.hidden = true;
  els.sessionTitleSave.hidden = true;
  els.sessionTitleCancel.hidden = true;
  els.sessionTitleError.hidden = true;
  els.sessionMeta.textContent = '';
  els.sessionStatus.textContent = 'Loading';
  els.sessionStatus.className = 'status sr-only';
  if (els.sessionCrumbTitle) els.sessionCrumbTitle.textContent = 'Loading…';
  els.sessionTurnCount.textContent = '';
  if (els.sessionAgentLabel) els.sessionAgentLabel.textContent = '';
  if (els.sessionUpdated) els.sessionUpdated.textContent = '';
  els.sessionStopBtn.hidden = true;
  if (els.sessionRunningBar) els.sessionRunningBar.hidden = true;
  if (els.sessionExportBtn) els.sessionExportBtn.hidden = true;
  els.turnError.hidden = true;
  els.turnError.textContent = '';
  els.turnGoal.value = '';
  els.turnGoal.style.height = '';
  closeModelMenu();
  setConfigPanelOpen(false);
  els.sessionTurns.replaceChildren(makeSkeletonBlock(3));
  els.jumpLatestBtn.hidden = true;
  if (els.sessionScroll) els.sessionScroll.scrollTop = 0;
  if (els.sessionTopbar) els.sessionTopbar.classList.remove('is-scrolled');
  state.followBottom = true;
  loadExpandedTurns(sessionId);
  setView('session');
  renderProjectTree();
  try {
    history.replaceState(null, '', `#session/${sessionId}`);
  } catch {
    /* ignore */
  }

  const data = await getJson(`/api/sessions/${encodeURIComponent(sessionId)}`);
  if (token !== state.sessionToken || state.selectedSessionId !== sessionId) return;
  if (!data || !Array.isArray(data.turns)) {
    els.sessionTitleText.textContent = 'Session not found';
    els.sessionMeta.textContent = 'The session record may have been deleted, or the local service data directory changed.';
    els.sessionTurns.replaceChildren(
      makeStateBlock({
        kind: 'error',
        iconName: 'alert-triangle',
        title: 'Session not found',
        text: 'The session record may have been deleted, or the local service data directory changed. Next: go back to the project and pick again.',
        action: { label: 'Back to project', onClick: backFromSession, primary: false, icon: 'arrow-left' },
      }),
    );
    return;
  }

  state.currentSession = data;
  state.sessionRunning = Boolean(data.running);
  if (data.projectId && state.projects.some((p) => p.id === data.projectId)) {
    state.selectedProjectId = data.projectId;
    expandProject(data.projectId);
    saveProject(data.projectId);
    renderProjectTree();
  }
  renderSessionHeader();
  rpOnSessionLoaded(sessionId);

  els.sessionTurns.replaceChildren();
  if (data.turns.length === 0) {
    els.sessionTurns.appendChild(
      makeStateBlock({
        kind: 'empty',
        iconName: 'message-square',
        title: 'This session has no turns yet',
        text: 'Write a message below to start this turn with the agent.',
      }),
    );
  }
  let activeStarted = false;
  for (let i = 0; i < data.turns.length; i += 1) {
    const turn = data.turns[i];
    const view = createTurnView(turn, i);
    state.turnViews.set(turn.runId, view);
    els.sessionTurns.appendChild(view.article);
    const isActiveTurn = view.active;
    if (isActiveTurn || (liveRunId && turn.runId === liveRunId && !turn.status.match(/succeeded|failed|cancelled|incomplete/))) {
      view.active = true;
      activeStarted = true;
      connectTurnSse(view, token);
    } else {
      loadTurnReplay(view, token);
    }
  }
  if (data.running && data.activeRunId && !activeStarted) {
    // Session says a run is active but detail didn't mark the turn active (defensive).
    const view = state.turnViews.get(data.activeRunId);
    if (view) {
      view.active = true;
      connectTurnSse(view, token);
    }
  }
  if (data.running) ensureSessionElapsedTimer();
  renderQueueTray();
  state.followBottom = true;
  scrollTurnsToBottom(true);
  els.jumpLatestBtn.hidden = true;
  updateSessionComposerState();
  updateActiveTurnDuration();
  refreshSubagentUi();
  refreshAfterSessionOpen(sessionId);
}

async function refreshAfterSessionOpen(sessionId) {
  // Keep the sidebar in sync (e.g. open via hash/deep link), without blocking rendering.
  if (!state.projects.length) return;
  const data = await getJson(`/api/sessions/${encodeURIComponent(sessionId)}`);
  if (!data || !state.currentSession || state.currentSession.id !== sessionId) return;
  if (!state.currentSession.running && !data.running && state.currentSession.turnCount !== data.turnCount) {
    // External change; leave the current view alone.
  }
}

function backFromSession() {
  const projectId = state.currentSession?.projectId ?? state.selectedProjectId;
  closeSessionSources();
  state.sessionToken += 1;
  state.currentSession = null;
  state.selectedSessionId = null;
  state.sessionRunning = false;
  state.editingTitle = false;
  state.followBottom = true;
  state.subagentView = reduceSubagentNav(state.subagentView, { type: 'session-changed' });
  state.subagentOpen = new Map();
  state.subagentMenuOpen = false;
  state.subagentActive = null;
  resetSubagentMode();
  saveSession(null);
  els.jumpLatestBtn.hidden = true;
  els.queueTray.hidden = true;
  try {
    history.replaceState(null, '', location.pathname);
  } catch {
    /* ignore */
  }
  if (projectId && state.projects.some((p) => p.id === projectId)) {
    selectProject(projectId, { show: true, toggle: false });
  } else if (state.projects.length) {
    selectProject(state.projects[0].id, { show: true, toggle: false });
  } else {
    setView('no-project');
  }
}

/* ---------- session title editing ---------- */

function startTitleEdit() {
  if (!state.currentSession) return;
  state.editingTitle = true;
  els.sessionTitleInput.value = state.currentSession.title || '';
  els.sessionTitleInput.readOnly = false;
  els.sessionTitleInput.hidden = false;
  els.sessionTitleText.hidden = true;
  els.sessionTitleEdit.hidden = true;
  els.sessionTitleSave.hidden = false;
  els.sessionTitleCancel.hidden = false;
  els.sessionTitleError.hidden = true;
  els.sessionTitleInput.focus();
  try {
    els.sessionTitleInput.select();
  } catch {
    /* ignore */
  }
}

function cancelTitleEdit() {
  if (!state.currentSession) return;
  state.editingTitle = false;
  els.sessionTitleInput.value = state.currentSession.title || '';
  els.sessionTitleInput.readOnly = true;
  els.sessionTitleInput.hidden = true;
  els.sessionTitleText.hidden = false;
  els.sessionTitleText.textContent = state.currentSession.title || 'Untitled session';
  els.sessionTitleEdit.hidden = false;
  els.sessionTitleSave.hidden = true;
  els.sessionTitleCancel.hidden = true;
  els.sessionTitleError.hidden = true;
}

async function saveTitleEdit() {
  const session = state.currentSession;
  if (!session) return;
  const title = els.sessionTitleInput.value.trim();
  if (!title) {
    els.sessionTitleError.textContent = 'Title cannot be empty.';
    els.sessionTitleError.hidden = false;
    els.sessionTitleInput.focus();
    return;
  }
  els.sessionTitleSave.disabled = true;
  const result = await apiJson(`/api/sessions/${encodeURIComponent(session.id)}`, {
    method: 'PATCH',
    body: { title },
  });
  els.sessionTitleSave.disabled = false;
  if (state.currentSession !== session) return;
  if (!result.ok) {
    const data = result.data ?? {};
    if (result.status === 404) els.sessionTitleError.textContent = 'Session not found; title was not saved.';
    else if (result.status === 400) els.sessionTitleError.textContent = 'Title is too long or invalid (must be non-empty, at most 200 characters).';
    else els.sessionTitleError.textContent = 'Could not save the title. Next: make sure the local service is healthy and retry.';
    els.sessionTitleError.hidden = false;
    return;
  }
  session.title = result.data?.title ?? title;
  state.editingTitle = false;
  if (result.data && Array.isArray(result.data.turns)) {
    // Keep live turn state; only refresh title-related fields.
    session.updatedAt = result.data.updatedAt ?? session.updatedAt;
  }
  renderSessionHeader();
  const cached = state.sessionsByProject[session.projectId];
  if (Array.isArray(cached)) {
    const item = cached.find((s) => s.id === session.id);
    if (item) item.title = session.title;
  }
  state.sidebarSignature = '';
  scheduleSidebarRefresh(true);
}

/* ---------- session stop / continue turn ---------- */

async function stopSessionRun() {
  const session = state.currentSession;
  if (!session || !session.activeRunId) return;
  const runId = session.activeRunId;
  // Stop pauses auto-sending: undelivered tray cards stay in the tray as Paused.
  pauseQueue();
  els.sessionStopBtn.disabled = true;
  setBtnLabel(els.sessionStopBtn, 'Stopping…');
  const result = await apiJson(`/api/runs/${encodeURIComponent(runId)}/cancel`, { method: 'POST', body: {} });
  els.sessionStopBtn.disabled = false;
  setBtnLabel(els.sessionStopBtn, 'Stop');
  if (result.status === 0) {
    setTurnError('Could not reach the local service; stop failed. Next: make sure LOOM is still running and retry.');
    return;
  }
  if (result.status === 202) {
    setBtnLabel(els.sessionStopBtn, 'Stopping…');
    els.sessionStatus.textContent = 'Stopping…';
    return;
  }
  if (result.ok) {
    if (result.data?.cancelled === false) {
      // Already terminal on server; SSE refresh will settle state.
      els.sessionStopBtn.hidden = true;
      if (result.data?.status) {
        session.lastStatus = result.data.status;
        renderSessionHeader();
      }
    }
    return;
  }
  if (result.status === 404) {
    setTurnError('Could not find the running turn (it may have already ended).');
    els.sessionStopBtn.hidden = true;
    return;
  }
  if (result.status === 409) {
    els.sessionStopBtn.hidden = true;
    return;
  }
  setTurnError('Stop failed; try again.');
}

function setTurnError(message, action = null) {
  els.turnError.replaceChildren();
  if (!message) {
    els.turnError.hidden = true;
    return;
  }
  els.turnError.appendChild(icon('alert-triangle', 'icon-sm'));
  els.turnError.appendChild(make('span', 'error-text', message));
  if (action && typeof action.onClick === 'function') {
    const btn = make('button', 'secondary sm inline-action', action.label);
    btn.type = 'button';
    btn.addEventListener('click', action.onClick);
    els.turnError.appendChild(btn);
  }
  els.turnError.hidden = false;
}

function mapTurnError(result) {
  const data = result.data ?? {};
  const code = typeof data.code === 'string' ? data.code : '';
  if (result.status === 409 && code === 'PROJECT_BUSY') {
    return {
      message: 'A session is already running for this project (only one turn can run per project directory at a time). Next: open the running session, or wait for it to finish before continuing.',
      activeSessionId: typeof data.activeSessionId === 'string' ? data.activeSessionId : null,
      activeRunId: typeof data.activeRunId === 'string' ? data.activeRunId : null,
    };
  }
  if (result.status === 409 && code === 'SESSION_NOT_RESUMABLE') {
    return { message: 'This session cannot continue yet: the first turn has not succeeded or there is no Claude session ID. Next: wait for the first turn to succeed, or start a new session.' };
  }
  if (result.status === 404) {
    return { message: 'Could not find this session or project (the record may have been deleted). Next: go back to the project list and pick again.' };
  }
  if (result.status === 400) {
    return { message: 'Invalid follow-up request (for example, the goal is empty). Next: write a message and send it.' };
  }
  if (result.status >= 500) {
    return { message: 'The local service returned an error. Next: check the message in the launcher window and retry.' };
  }
  return { message: 'Could not send this turn. Next: check the local service and retry.' };
}

async function startNewTurnForSession(session, goal, { resumePaused = true } = {}) {
  setTurnError('');
  state.sendingTurn = true;
  updateSessionComposerState();
  const token = state.sessionToken;
  let result;
  try {
    result = await apiJson(`/api/sessions/${encodeURIComponent(session.id)}/turns`, {
      method: 'POST',
      body: { goal, model: normalizeModelValue(session.model) },
    });
  } finally {
    state.sendingTurn = false;
  }
  if (token !== state.sessionToken || state.currentSession !== session) return { ok: false, stale: true };
  if (result.status === 0) {
    const message = 'Could not reach the local service. Next: make sure LOOM is still running, then retry.';
    setTurnError(message);
    updateSessionComposerState();
    return { ok: false, error: message };
  }
  if (!result.ok) {
    const info = mapTurnError(result);
    setTurnError(
      info.message,
      info.activeSessionId && info.activeSessionId !== session.id
        ? { label: 'Open the running session', onClick: () => openSession(info.activeSessionId) }
        : info.activeRunId && info.activeRunId !== session.activeRunId
          ? { label: 'Open the running task', onClick: () => openRun(info.activeRunId, null, { fromUnassigned: false }) }
          : null,
    );
    updateSessionComposerState();
    return { ok: false, error: info.message };
  }

  const runId = result.data?.runId;
  const turnIndex = Number.isInteger(result.data?.turnIndex) ? result.data.turnIndex : session.turns.length + 1;
  if (typeof runId !== 'string' || !runId) {
    const message = 'The local service did not return a turn ID. Next: refresh the page and retry.';
    setTurnError(message);
    updateSessionComposerState();
    return { ok: false, error: message };
  }
  els.turnError.hidden = true;

  const turn = {
    turnIndex,
    runId,
    goal,
    status: 'running',
    active: true,
    createdAt: new Date().toISOString(),
  };
  session.turns.push(turn);
  session.turnCount = Math.max(session.turnCount ?? 0, turnIndex);
  session.running = true;
  session.activeRunId = runId;
  session.lastStatus = 'running';
  session.resumable = true;
  if (result.data && result.data.model !== undefined) session.model = result.data.model;

  const view = createTurnView(turn, session.turns.length - 1);
  view.active = true;
  view.startedAtMs = Date.now();
  state.turnViews.set(runId, view);
  els.sessionStopBtn.disabled = false;
  setBtnLabel(els.sessionStopBtn, 'Stop');
  els.sessionTurns.appendChild(view.article);
  state.followBottom = true;
  scrollTurnsToBottom(true);
  ensureSessionElapsedTimer();
  connectTurnSse(view, token);
  renderSessionHeader();
  scheduleSidebarRefresh(true);

  // A new turn also resumes a paused follow-up queue (spec: paused until Resume or new turn).
  if (resumePaused) {
    const q = queueFor(session.id);
    if (q.paused || q.cards.length) {
      q.paused = false;
      for (const c of q.cards) {
        if (c.state === 'delivered') continue;
        if (c.state === 'failed' || c.state === 'cancelled') {
          c.state = 'queued';
          c.messageId = null;
          c.error = '';
        }
        c.paused = false;
        c.force = false;
      }
      renderQueueTray();
      drainQueue();
    }
  }
  return { ok: true, runId };
}

async function submitTurn(event) {
  event.preventDefault();
  if (inSubagentMode()) return;
  if (state.sendingTurn) return;
  const session = state.currentSession;
  if (!session) return;
  const goal = els.turnGoal.value.trim();
  if (!goal) {
    setTurnError('Write what you want to add first. Next: type a message and click "Send".');
    els.turnGoal.focus();
    return;
  }
  setTurnError('');
  if (session.running) {
    if (!agentSupportsFollowup(session.agent)) {
      setTurnError(followupUnsupportedHint(session.agent));
      return;
    }
    if (!session.activeRunId) {
      setTurnError('The agent is stopping… wait for this turn to end before sending.');
      return;
    }
    // Running turn: the message enters the composer tray, not the transcript.
    enqueueFollowUp(session, goal);
    return;
  }
  if (!session.resumable) {
    setTurnError('This session cannot continue yet: the first turn has not succeeded (no agent session ID).');
    return;
  }
  const res = await startNewTurnForSession(session, goal);
  if (res.ok) {
    els.turnGoal.value = '';
    els.turnGoal.style.height = '';
    autoGrowTextarea(els.turnGoal, turnGoalMinHeight(), 200);
    els.turnGoal.style.height = '';
    els.turnError.hidden = true;
  }
}

async function exportSessionPatch() {
  const session = state.currentSession;
  if (!session) return;
  // Single export location (visibility §8): the session header button opens
  // the right panel Diff tab and exports the session patch from there.
  rpOpenDiff({ scope: 'session', runId: null });
  await rpExportPatch(els.sessionExportBtn);
}

function newGoalMinHeight() {
  return typeof window !== 'undefined' && window.innerHeight && window.innerHeight <= 560 ? 48 : 72;
}

function turnGoalMinHeight() {
  return typeof window !== 'undefined' && window.innerHeight && window.innerHeight <= 560 ? 48 : 64;
}

function autoGrowTextarea(el, min = 48, max = 200) {
  if (!el) return;
  el.style.height = 'auto';
  const next = Math.min(max, Math.max(min, el.scrollHeight));
  el.style.height = `${next}px`;
}

function flashIconButton(btn, ok) {
  if (!btn) return;
  const use = btn.querySelector('use');
  if (use) use.setAttribute('href', ok ? '#i-check' : '#i-x');
  btn.classList.toggle('is-copied', ok);
  if (btn._copyTimer) clearTimeout(btn._copyTimer);
  btn._copyTimer = setTimeout(() => {
    if (use) use.setAttribute('href', '#i-copy');
    btn.classList.remove('is-copied');
  }, 1500);
}

/* ---------- transcript export / preview (issue #8 slice 2) ---------- */

function transcriptFormat() {
  const checked = els.transcriptDialog?.querySelector('input[name="transcript-format"]:checked');
  return checked && checked.value === 'html' ? 'html' : 'jsonl';
}

function transcriptRedactEnabled() {
  return Boolean(els.transcriptRedact && els.transcriptRedact.checked);
}

function transcriptUrl(sessionId, { format = 'jsonl', redact = true } = {}) {
  return `/api/sessions/${encodeURIComponent(sessionId)}/transcript?format=${encodeURIComponent(format)}&redact=${
    redact ? '1' : '0'
  }`;
}

function transcriptPreviewUrl() {
  const session = state.currentSession;
  if (!session) return null;
  return transcriptUrl(session.id, { format: 'html', redact: transcriptRedactEnabled() });
}

function updateTranscriptPreviewLink() {
  if (!els.transcriptPreviewLink) return;
  const url = transcriptPreviewUrl();
  if (url) {
    els.transcriptPreviewLink.href = url;
    els.transcriptPreviewLink.removeAttribute('aria-disabled');
  } else {
    els.transcriptPreviewLink.href = '#';
    els.transcriptPreviewLink.setAttribute('aria-disabled', 'true');
  }
}

function setTranscriptError(text) {
  if (!els.transcriptError) return;
  els.transcriptError.textContent = text || '';
  els.transcriptError.hidden = !text;
}

function setTranscriptStatus(text) {
  if (!els.transcriptStatus) return;
  els.transcriptStatus.textContent = text || '';
  els.transcriptStatus.hidden = !text;
}

/**
 * Model shown in the export dialog summary line. Mirrors the transcript header
 * precedence: explicit session model, else the agent-reported model
 * (`reportedModel` from run meta / agent.session), else the latest turn's model,
 * else the generic 'default'.
 */
function transcriptSessionModel(session) {
  if (!session || typeof session !== 'object') return 'default';
  if (typeof session.model === 'string' && session.model.trim() !== '') return session.model;
  if (typeof session.reportedModel === 'string' && session.reportedModel.trim() !== '') return session.reportedModel;
  const turns = Array.isArray(session.turns) ? session.turns : [];
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const model = turns[i] && turns[i].model;
    if (typeof model === 'string' && model.trim() !== '') return model;
  }
  return 'default';
}

function openTranscriptDialog(trigger = null) {
  const session = state.currentSession;
  if (!els.transcriptDialog || !session) return;
  state.transcriptTrigger = trigger || document.activeElement;
  setTranscriptError('');
  setTranscriptStatus('');
  if (els.sessionMore) els.sessionMore.open = false;
  // Defaults per visibility.md §6: JSONL default, best-effort redaction ON, native logs OFF (disabled in v0).
  const jsonlRadio = els.transcriptDialog.querySelector('input[name="transcript-format"][value="jsonl"]');
  if (jsonlRadio) jsonlRadio.checked = true;
  if (els.transcriptRedact) els.transcriptRedact.checked = true;
  if (els.transcriptNativeLogs) els.transcriptNativeLogs.checked = false;
  const turns = session.turnCount ?? session.turns?.length ?? 0;
  if (els.transcriptSessionSummary) {
    const title = session.title || 'Untitled session';
    const agentTxt = agentName(session.agent);
    const modelTxt = transcriptSessionModel(session);
    els.transcriptSessionSummary.textContent =
      turns > 0
        ? `${title} · ${turns} turn${turns === 1 ? '' : 's'} · ${agentTxt} · ${modelTxt}`
        : `${title} · No turns recorded yet — the export contains session metadata only.`;
  }
  updateTranscriptPreviewLink();
  if (!els.transcriptDialog.open) {
    if (typeof els.transcriptDialog.showModal === 'function') els.transcriptDialog.showModal();
    else els.transcriptDialog.setAttribute('open', '');
  }
  try {
    (els.transcriptRedact || els.transcriptClose)?.focus();
  } catch {
    /* ignore */
  }
}

function closeTranscriptDialog() {
  if (!els.transcriptDialog) return;
  if (els.transcriptDialog.open) els.transcriptDialog.close();
}

function onTranscriptClosed() {
  setTranscriptError('');
  setTranscriptStatus('');
  let t = state.transcriptTrigger;
  state.transcriptTrigger = null;
  // The trigger lives inside the (now closed) ⋯ menu; fall back to the menu
  // summary so keyboard focus still returns to a visible control.
  if (t && els.sessionMore && els.sessionMore.contains(t) && !els.sessionMore.open) {
    t = els.sessionMore.querySelector('summary');
  } else if (t && typeof t.getClientRects === 'function' && t.getClientRects().length === 0) {
    t = els.sessionMore ? els.sessionMore.querySelector('summary') : null;
  }
  if (t && t !== document.body && typeof t.focus === 'function' && document.contains(t)) {
    // Defer one tick so focus lands after the native <dialog> closes/restores.
    setTimeout(() => {
      if (!document.contains(t)) return;
      try {
        t.focus();
      } catch {
        /* ignore */
      }
    }, 30);
  }
}

function openTranscriptPreview() {
  const session = state.currentSession;
  if (!session) return;
  if (els.sessionMore) els.sessionMore.open = false;
  const url = transcriptPreviewUrl();
  if (!url) return;
  try {
    const a = document.createElement('a');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } catch {
    window.open(url, '_blank', 'noopener');
  }
}

function transcriptFetchErrorMessage(status, data) {
  if (status === 404) return 'This session no longer exists (it may have been removed from the local data directory).';
  if (status === 400) return `Invalid export request: ${data?.error || 'bad parameters'}`;
  return data?.error || `Export failed (HTTP ${status}).`;
}

async function downloadTranscript() {
  const session = state.currentSession;
  if (!session || state.transcriptDownloading) return;
  const format = transcriptFormat();
  const redact = transcriptRedactEnabled();
  const url = transcriptUrl(session.id, { format, redact });
  state.transcriptDownloading = true;
  setTranscriptError('');
  setTranscriptStatus('Preparing export…');
  if (els.transcriptDownload) els.transcriptDownload.disabled = true;
  const label = els.transcriptDownload?.querySelector('.btn-label');
  if (label) label.textContent = 'Preparing…';
  try {
    let res;
    try {
      res = await fetch(url, { cache: 'no-store' });
    } catch {
      throw new Error('Could not reach the local LOOM service. Is it still running?');
    }
    const text = await res.text();
    if (!res.ok) {
      let data = null;
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
      throw new Error(transcriptFetchErrorMessage(res.status, data));
    }
    const truncated = res.headers.get('x-loom-transcript-truncated') === '1';
    const redaction = res.headers.get('x-loom-transcript-redaction') || (redact ? 'best-effort' : 'none');
    const mime =
      format === 'html' ? 'text/html;charset=utf-8' : format === 'json' ? 'application/json;charset=utf-8' : 'application/x-ndjson;charset=utf-8';
    const filename = `loom-${session.id}-transcript.${format === 'html' ? 'html' : format === 'json' ? 'json' : 'jsonl'}`;
    const ok = triggerDownload(text, filename, mime);
    if (!ok) throw new Error('The browser could not start the download.');
    const redactionText = redaction === 'best-effort' ? 'best-effort redaction applied' : 'no redaction';
    if (truncated) {
      setTranscriptStatus(
        `Downloaded ${filename} (${redactionText}). The export reached the 20 MiB limit and is marked as truncated — later turns/events were omitted from the file.`,
      );
    } else {
      setTranscriptStatus(`Downloaded ${filename} (${redactionText}). Nothing was uploaded.`);
    }
  } catch (err) {
    setTranscriptStatus('');
    setTranscriptError(err?.message || 'Export failed.');
  } finally {
    state.transcriptDownloading = false;
    if (els.transcriptDownload) els.transcriptDownload.disabled = false;
    if (label) label.textContent = 'Download';
  }
}

/* ======================================================================== */
/* Right tool panel (issue #8 slice 4 — Files / Diff / Preview / Transcript) */
/* ======================================================================== */

function rpIsEditableTarget(target) {
  const el = target instanceof Element ? target : null;
  if (!el) return false;
  return Boolean(el.closest('input, textarea, select, [contenteditable="true"]'));
}

function rpModeNow() {
  const width = (typeof window !== 'undefined' && window.innerWidth) || document.documentElement?.clientWidth || 1280;
  return modeForViewport(width);
}

/** Max inline panel width that still leaves ~360px for the session center. */
function rpMaxInlineWidth() {
  const viewport = (typeof window !== 'undefined' && window.innerWidth) || document.documentElement?.clientWidth || 1280;
  const sidebar = document.querySelector('.sidebar');
  const sidebarW = sidebar && typeof sidebar.getBoundingClientRect === 'function' ? sidebar.getBoundingClientRect().width : 0;
  const rail = document.querySelector('.rail');
  const railW = rail && typeof rail.getBoundingClientRect === 'function' ? rail.getBoundingClientRect().width : 0;
  const container = Math.max(0, viewport - sidebarW - railW);
  return Math.max(PANEL_MIN_WIDTH, Math.min(PANEL_MAX_WIDTH, container - 360));
}

/** Width actually applied inline: user preference clamped to 360–480 and to the center-min rule. */
function rpEffectiveWidth() {
  if (rpModeNow() === 'drawer') return clampPanelWidth(state.rightPanel.width);
  return effectiveInlineWidth(state.rightPanel.width, rpMaxInlineWidth());
}

function rpApplyLayout() {
  const rp = state.rightPanel;
  const session = state.currentSession;
  const active = Boolean(session && state.view === 'session' && rp.sessionId === session.id);
  const isOpen = Boolean(active && rp.open);
  const mode = rpModeNow();
  rp.mode = mode;
  const effectiveWidth = rpEffectiveWidth();
  if (els.rightPanel) {
    els.rightPanel.hidden = !isOpen;
    els.rightPanel.classList.toggle('is-drawer', isOpen && mode === 'drawer');
    if (isOpen && mode === 'inline') els.rightPanel.style.width = `${effectiveWidth}px`;
    else els.rightPanel.style.width = '';
  }
  if (els.rightPanelScrim) els.rightPanelScrim.hidden = !(isOpen && mode === 'drawer');
  if (els.sessionPanelToggle) els.sessionPanelToggle.setAttribute('aria-expanded', String(isOpen));
  if (els.rpResize) els.rpResize.setAttribute('aria-valuenow', String(effectiveWidth));
}

function rpLoadForSession(sessionId) {
  const rp = state.rightPanel;
  const saved = loadPanelState(window.localStorage, sessionId);
  rp.sessionId = sessionId;
  rp.open = saved.open;
  rp.width = saved.width;
  rp.tabs = saved.tabs;
  rp.activeId = saved.activeId;
  rp.selectedFile = saved.selectedFile;
  rp.mdSource = saved.mdSource;
  rp.wrapLines = saved.wrapLines;
  rp.filesFilter = saved.filesFilter;
  rp.showIgnored = saved.showIgnored;
  rp.diffScope = saved.diffScope;
  rp.mode = rpModeNow();
  rp.resize = null;
  if (els.rightPanelBody) els.rightPanelBody.replaceChildren();
}

function rpPersist() {
  const rp = state.rightPanel;
  if (!rp.sessionId) return;
  savePanelState(window.localStorage, rp.sessionId, {
    v: 1,
    open: rp.open,
    width: rp.width,
    tabs: rp.tabs,
    activeId: rp.activeId,
    selectedFile: rp.selectedFile,
    mdSource: rp.mdSource,
    wrapLines: rp.wrapLines,
    filesFilter: rp.filesFilter,
    showIgnored: rp.showIgnored,
    diffScope: rp.diffScope,
  });
}

function rpClearSessionCaches(sessionId) {
  const rp = state.rightPanel;
  rp.files.delete(sessionId);
  rp.transcript.delete(sessionId);
  for (const key of [...rp.changes.keys()]) if (key.startsWith(`${sessionId}:`)) rp.changes.delete(key);
  for (const key of [...rp.fileViews.keys()]) if (key.startsWith(`${sessionId}:`)) rp.fileViews.delete(key);
  rp.diffOpen.clear();
  rp.diffRawOpen.clear();
}

function rpInvalidateSessionData(sessionId) {
  const rp = state.rightPanel;
  if (!sessionId) return;
  rp.files.delete(sessionId);
  rp.transcript.delete(sessionId);
  for (const key of [...rp.changes.keys()]) if (key.startsWith(`${sessionId}:`)) rp.changes.delete(key);
  for (const key of [...rp.fileViews.keys()]) if (key.startsWith(`${sessionId}:`)) rp.fileViews.delete(key);
  if (state.currentSession?.id === sessionId && rp.open) rpRenderBody();
}

function rpOnSessionLoaded(sessionId) {
  const rp = state.rightPanel;
  if (rp.sessionId !== sessionId) rpLoadForSession(sessionId);
  rpApplyLayout();
  if (state.currentSession && state.currentSession.id === rp.sessionId && rp.open) {
    rpRenderAddMenu();
    rpRenderTabs();
    rpRenderBody();
  }
}

function rpSetOpen(open, { focus = false } = {}) {
  const rp = state.rightPanel;
  const session = state.currentSession;
  if (!session || rp.sessionId !== session.id) return false;
  const wasOpen = rp.open;
  rp.open = Boolean(open);
  if (rp.open && !wasOpen) {
    rp.mode = rpModeNow();
    if (!Array.isArray(rp.tabs)) rp.tabs = defaultPanelState().tabs;
    if (!rp.activeId || !rp.tabs.some((t) => t.id === rp.activeId)) rp.activeId = rp.tabs[0]?.id ?? null;
  }
  rpPersist();
  rpApplyLayout();
  if (rp.open) {
    rpRenderAddMenu();
    rpRenderTabs();
    rpRenderBody();
    if (focus) {
      try {
        els.rightPanelTabs?.querySelector('[role="tab"][aria-selected="true"]')?.focus();
      } catch {
        /* ignore */
      }
    }
  } else if (els.rightPanelBody) {
    els.rightPanelBody.replaceChildren();
  }
  return rp.open;
}

function rpClosePanel({ returnFocus = true } = {}) {
  const rp = state.rightPanel;
  if (!rp.open) return;
  const focusInside = Boolean(els.rightPanel && els.rightPanel.contains(document.activeElement));
  rp.open = false;
  rpPersist();
  rpApplyLayout();
  if (els.rightPanelBody) els.rightPanelBody.replaceChildren();
  if (returnFocus && focusInside) {
    try {
      els.sessionPanelToggle?.focus();
    } catch {
      /* ignore */
    }
  }
}

function rpActivateTab(tabId, { focusTab = false } = {}) {
  const rp = state.rightPanel;
  activateTab(rp, tabId);
  rpPersist();
  rpRenderAddMenu();
  rpRenderTabs();
  rpRenderBody();
  if (focusTab) {
    try {
      els.rightPanelTabs?.querySelector(`[role="tab"][data-tab-id="${tabId}"]`)?.focus();
    } catch {
      /* ignore */
    }
  }
}

function rpCloseTab(tabId) {
  const rp = state.rightPanel;
  const wasActive = rp.activeId === tabId;
  const nextActive = closeTab(rp, tabId);
  rpPersist();
  rpRenderAddMenu();
  rpRenderTabs();
  if (wasActive && nextActive) {
    try {
      els.rightPanelTabs?.querySelector('[role="tab"][aria-selected="true"]')?.focus();
    } catch {
      /* ignore */
    }
  }
  rpRenderBody();
}

function rpAddTab(kind) {
  const rp = state.rightPanel;
  if (!TAB_KINDS.includes(kind)) return;
  const id = ensureTab(rp, kind);
  if (!id) return;
  rp.activeId = id;
  if (els.rpAddMenu) els.rpAddMenu.open = false;
  rpPersist();
  rpRenderAddMenu();
  rpRenderTabs();
  rpRenderBody();
  try {
    els.rightPanelTabs?.querySelector(`[role="tab"][data-tab-id="${id}"]`)?.focus();
  } catch {
    /* ignore */
  }
}

function rpRenderAddMenu() {
  const panel = els.rpAddMenuPanel;
  if (!panel) return;
  const rp = state.rightPanel;
  panel.replaceChildren();
  const missing = missingTabKinds(rp);
  if (!missing.length) {
    panel.appendChild(make('p', 'rp-note', 'All tabs are open.'));
    return;
  }
  for (const kind of missing) {
    const btn = make('button', 'menu-item ghost sm', TAB_LABELS[kind]);
    btn.type = 'button';
    btn.dataset.addTab = kind;
    btn.addEventListener('click', () => rpAddTab(kind));
    panel.appendChild(btn);
  }
}

function rpRenderTabs() {
  const list = els.rightPanelTabs;
  if (!list) return;
  const rp = state.rightPanel;
  list.replaceChildren();
  for (const tab of rp.tabs) {
    const active = tab.id === rp.activeId;
    const label = TAB_LABELS[tab.kind] ?? tab.kind;
    const wrap = make('div', `rp-tab-wrap${active ? ' is-active' : ''}`);
    const tabBtn = make('button', `rp-tab${active ? ' is-active' : ''}`, label);
    tabBtn.type = 'button';
    tabBtn.setAttribute('role', 'tab');
    tabBtn.id = `rp-tab-${tab.id}`;
    tabBtn.dataset.tabId = tab.id;
    tabBtn.setAttribute('aria-selected', String(active));
    tabBtn.setAttribute('aria-controls', 'right-panel-body');
    tabBtn.setAttribute('tabindex', active ? '0' : '-1');
    wrap.appendChild(tabBtn);
    const closeBtn = make('button', 'rp-tab-close');
    closeBtn.type = 'button';
    closeBtn.dataset.closeTab = tab.id;
    closeBtn.setAttribute('aria-label', `Close ${label} tab`);
    closeBtn.title = `Close ${label} tab`;
    closeBtn.appendChild(icon('x'));
    wrap.appendChild(closeBtn);
    list.appendChild(wrap);
  }
}

function rpRenderBody() {
  const rp = state.rightPanel;
  const body = els.rightPanelBody;
  if (!body) return;
  const session = state.currentSession;
  if (!rp.open || !session || rp.sessionId !== session.id) {
    body.replaceChildren();
    return;
  }
  if (!rp.tabs || !rp.tabs.length || !rp.activeId) {
    body.replaceChildren(
      makeStateBlock({
        kind: 'empty',
        iconName: 'panel-right',
        title: 'No tabs open',
        text: 'Use + to open a panel tab.',
        action: { label: 'Open Files', primary: false, icon: 'folder', onClick: () => rpAddTab('files') },
      }),
    );
    return;
  }
  const tab = rp.tabs.find((t) => t.id === rp.activeId);
  if (!tab) {
    body.replaceChildren();
    return;
  }
  if (tab.kind === 'files') rpRenderFilesTab(body, session);
  else if (tab.kind === 'diff') rpRenderDiffTab(body, session);
  else if (tab.kind === 'preview') rpRenderPreviewTab(body, session);
  else if (tab.kind === 'transcript') rpRenderTranscriptTab(body, session);
  else body.replaceChildren();
}

function rpApiErrorMessage(status, data, kind) {
  const code = data && typeof data.code === 'string' ? data.code : '';
  const detail = data && typeof data.error === 'string' && data.error ? data.error : '';
  if (status === 0) return 'Could not reach the local service. Next: make sure LOOM is still running and retry.';
  if (code === 'BINARY_FILE') return PREVIEW_COPY.binary;
  if (code === 'FILE_TOO_LARGE') return PREVIEW_COPY.tooLarge;
  if (code === 'OUTSIDE_PROJECT') return PREVIEW_COPY.outside;
  if (code === 'IGNORED_FILE') return PREVIEW_COPY.ignored;
  if (code === 'INVALID_PATH' || code === 'IS_DIRECTORY') return detail || PREVIEW_COPY.invalidPath;
  if (code === 'PATH_NOT_FOUND') return PREVIEW_COPY.notFound;
  if (code === 'SESSION_NOT_FOUND') return 'This session no longer exists (it may have been removed from the local data directory).';
  if (code === 'PROJECT_NOT_FOUND' || code === 'PROJECT_DIR_MISSING') return 'The project directory is not available.';
  if (code === 'RUN_NOT_FOUND') return 'This turn is no longer part of the session.';
  if (status === 404) return kind === 'file' ? PREVIEW_COPY.notFound : 'This item isn’t available.';
  if (status >= 500) return 'The local service returned an error. Next: check the message in the launcher window and retry.';
  return detail || `Request failed (HTTP ${status}).`;
}

/* ---------- right panel data loaders ---------- */

function rpLoadFiles(sessionId, { force = false } = {}) {
  const rp = state.rightPanel;
  const existing = rp.files.get(sessionId);
  if (!force && existing && (existing.status === 'loading' || existing.status === 'ready')) return;
  const wantIgnored = Boolean(rp.showIgnored);
  rp.files.set(sessionId, { status: 'loading', files: [], truncated: false, limit: 2000, error: '', statusCode: 0 });
  const ignoredQuery = wantIgnored ? '?ignored=1' : '';
  fetch(`/api/sessions/${encodeURIComponent(sessionId)}/files${ignoredQuery}`, { cache: 'no-store' })
    .then(async (res) => {
      const data = await res.json().catch(() => null);
      // Drop a response that belongs to a previous Show ignored mode.
      if (state.rightPanel.sessionId === sessionId && Boolean(state.rightPanel.showIgnored) !== wantIgnored) return;
      if (res.ok && data && Array.isArray(data.files)) {
        rp.files.set(sessionId, {
          status: 'ready',
          files: data.files,
          truncated: Boolean(data.truncated),
          limit: Number.isFinite(data.limit) ? data.limit : 2000,
          error: '',
          statusCode: 200,
        });
      } else {
        rp.files.set(sessionId, {
          status: 'error',
          files: [],
          truncated: false,
          limit: 2000,
          error: rpApiErrorMessage(res.status, data, 'files'),
          statusCode: res.status,
        });
      }
    })
    .catch(() => {
      if (state.rightPanel.sessionId === sessionId && Boolean(state.rightPanel.showIgnored) !== wantIgnored) return;
      rp.files.set(sessionId, {
        status: 'error',
        files: [],
        truncated: false,
        limit: 2000,
        error: 'Could not reach the local service. Next: make sure LOOM is still running and retry.',
        statusCode: 0,
      });
    })
    .finally(() => {
      if (state.currentSession?.id === sessionId && state.rightPanel.open && state.rightPanel.activeId === 'files') {
        rpRenderBody();
      }
    });
}

function rpChangesKey(sessionId, scope) {
  const sc = scope && scope.scope === 'turn' ? 'turn' : 'session';
  return `${sessionId}:${sc}:${sc === 'turn' ? scope.runId || '' : ''}`;
}

function rpEnsureChanges(sessionId, scope, { force = false } = {}) {
  const rp = state.rightPanel;
  const normalizedScope =
    scope && scope.scope === 'turn' && typeof scope.runId === 'string' && scope.runId
      ? { scope: 'turn', runId: scope.runId }
      : { scope: 'session', runId: null };
  const key = rpChangesKey(sessionId, normalizedScope);
  const existing = rp.changes.get(key);
  if (!force && existing && existing.status === 'ready' && existing.data) return Promise.resolve(existing);
  if (!force && existing && existing.status === 'loading' && existing.promise) return existing.promise;
  const qs =
    normalizedScope.scope === 'turn'
      ? `?scope=turn&runId=${encodeURIComponent(normalizedScope.runId)}`
      : '?scope=session';
  const entry = {
    status: 'loading',
    data: existing?.data ?? null,
    error: '',
    statusCode: 0,
    promise: null,
  };
  rp.changes.set(key, entry);
  entry.promise = fetch(`/api/sessions/${encodeURIComponent(sessionId)}/changes${qs}`, { cache: 'no-store' })
    .then(async (res) => {
      const data = await res.json().catch(() => null);
      if (res.ok && data && Array.isArray(data.files)) {
        entry.status = 'ready';
        entry.data = data;
        entry.error = '';
        entry.statusCode = 200;
      } else {
        entry.status = 'error';
        entry.data = null;
        entry.error = rpApiErrorMessage(res.status, data, 'changes');
        entry.statusCode = res.status;
      }
      return entry;
    })
    .catch(() => {
      entry.status = 'error';
      entry.data = null;
      entry.error = 'Could not reach the local service. Next: make sure LOOM is still running and retry.';
      entry.statusCode = 0;
      return entry;
    })
    .finally(() => {
      if (
        state.currentSession?.id === sessionId &&
        state.rightPanel.open &&
        state.rightPanel.activeId === 'diff' &&
        rpChangesKey(sessionId, state.rightPanel.diffScope) === key
      ) {
        rpRenderBody();
      }
    });
  return entry.promise;
}

function rpLoadChanges(sessionId, scope, options = {}) {
  rpEnsureChanges(sessionId, scope, options).catch(() => {});
}

function rpFileKey(sessionId, path) {
  // The ignore mode is part of the cache key so a 403 IGNORED_FILE view never
  // leaks into the explicit `ignored=1` view (and vice versa).
  return `${sessionId}:${state.rightPanel.showIgnored ? '1' : '0'}:${path}`;
}

function rpLoadFile(sessionId, relPath, { force = false } = {}) {
  const rp = state.rightPanel;
  const check = normalizeRelativePath(relPath);
  if (!check.ok) return;
  const path = check.path;
  const kind = previewKindForPath(path);
  if (kind === 'image') return; // callers render the placeholder without a request
  const key = rpFileKey(sessionId, path);
  const existing = rp.fileViews.get(key);
  // F4-01: every settled status (ready / placeholder / error) stays cached —
  // only an explicit Reload/Retry (`force`) or a Show-ignored toggle refetches,
  // and an in-flight `loading` entry is never duplicated.
  if (!shouldFetchFileView(existing, { force })) return;
  rp.fileViews.set(key, { status: 'loading', kind, path, data: null, error: '', statusCode: 0, code: '' });
  const ignoredQuery = rp.showIgnored ? '&ignored=1' : '';
  fetch(`/api/sessions/${encodeURIComponent(sessionId)}/file?path=${encodeURIComponent(path)}${ignoredQuery}`, { cache: 'no-store' })
    .then(async (res) => {
      const data = await res.json().catch(() => null);
      const code = data && typeof data.code === 'string' ? data.code : '';
      if (res.ok && data && typeof data.content === 'string') {
        rp.fileViews.set(key, { status: 'ready', kind, path, data, error: '', statusCode: 200, code: '' });
      } else if (res.status === 415) {
        rp.fileViews.set(key, {
          status: 'placeholder',
          kind: 'binary',
          path,
          data: data && typeof data.size === 'number' ? { size: data.size } : null,
          error: PREVIEW_COPY.binary,
          statusCode: 415,
          code,
        });
      } else {
        rp.fileViews.set(key, {
          status: 'error',
          kind,
          path,
          data: null,
          error: rpApiErrorMessage(res.status, data, 'file'),
          statusCode: res.status,
          code,
        });
      }
    })
    .catch(() => {
      rp.fileViews.set(key, {
        status: 'error',
        kind,
        path,
        data: null,
        error: 'Could not reach the local service. Next: make sure LOOM is still running and retry.',
        statusCode: 0,
        code: '',
      });
    })
    .finally(() => {
      if (
        state.currentSession?.id === sessionId &&
        state.rightPanel.open &&
        state.rightPanel.activeId === 'preview' &&
        state.rightPanel.selectedFile === path
      ) {
        rpRenderBody();
      }
    });
}

function rpLoadTranscript(sessionId, { force = false } = {}) {
  const rp = state.rightPanel;
  const existing = rp.transcript.get(sessionId);
  if (!force && existing && (existing.status === 'loading' || existing.status === 'ready' || existing.status === 'error')) return;
  rp.transcript.set(sessionId, { status: 'loading', html: '', error: '', statusCode: 0 });
  fetch(`/api/sessions/${encodeURIComponent(sessionId)}/transcript?format=html&redact=1`, { cache: 'no-store' })
    .then(async (res) => {
      const text = await res.text();
      if (res.ok) {
        rp.transcript.set(sessionId, { status: 'ready', html: text, error: '', statusCode: 200 });
      } else {
        let data = null;
        try {
          data = JSON.parse(text);
        } catch {
          data = null;
        }
        rp.transcript.set(sessionId, {
          status: 'error',
          html: '',
          error: rpApiErrorMessage(res.status, data, 'transcript'),
          statusCode: res.status,
        });
      }
    })
    .catch(() => {
      rp.transcript.set(sessionId, {
        status: 'error',
        html: '',
        error: 'Could not reach the local service. Next: make sure LOOM is still running and retry.',
        statusCode: 0,
      });
    })
    .finally(() => {
      if (state.currentSession?.id === sessionId && state.rightPanel.open && state.rightPanel.activeId === 'transcript') {
        rpRenderBody();
      }
    });
}

/* ---------- right panel openers ---------- */

function rpOpenFile(path, { focus = true } = {}) {
  const rp = state.rightPanel;
  const session = state.currentSession;
  if (!session || rp.sessionId !== session.id) return;
  const selected = selectPreviewFile(rp, path);
  if (!selected) return;
  if (!rp.open) {
    rp.open = true;
    rpApplyLayout();
    rpRenderAddMenu();
    rpRenderTabs();
  }
  rpPersist();
  rpRenderTabs();
  rpRenderBody();
  if (focus) {
    try {
      els.rightPanelBody?.focus({ preventScroll: true });
    } catch {
      /* ignore */
    }
  }
}

function rpOpenDiff({ scope = 'session', runId = null } = {}) {
  const rp = state.rightPanel;
  const session = state.currentSession;
  if (!session || rp.sessionId !== session.id) return;
  rp.diffScope =
    scope === 'turn' && typeof runId === 'string' && runId ? { scope: 'turn', runId } : { scope: 'session', runId: null };
  ensureTab(rp, 'diff');
  rp.activeId = 'diff';
  rp.open = true;
  rpPersist();
  rpApplyLayout();
  rpRenderAddMenu();
  rpRenderTabs();
  rpRenderBody();
  try {
    els.rightPanelBody?.focus({ preventScroll: true });
  } catch {
    /* ignore */
  }
}

function rpTurnNumber(runId) {
  const turns = Array.isArray(state.currentSession?.turns) ? state.currentSession.turns : [];
  const found = turns.find((t) => t && t.runId === runId);
  if (found && Number.isInteger(found.turnIndex)) return found.turnIndex;
  const idx = turns.findIndex((t) => t && t.runId === runId);
  return idx >= 0 ? idx + 1 : 1;
}

async function rpExportPatch(btn = null) {
  const session = state.currentSession;
  const rp = state.rightPanel;
  if (!session) return;
  const scope = rp.diffScope && rp.diffScope.scope === 'turn' ? rp.diffScope : { scope: 'session', runId: null };
  let entry;
  try {
    entry = await rpEnsureChanges(session.id, scope);
  } catch {
    entry = null;
  }
  const setStatus = (text) => {
    const el = document.getElementById('rp-diff-status');
    if (el) {
      el.textContent = text || '';
      el.hidden = !text;
    }
  };
  if (!entry || entry.status !== 'ready' || !entry.data) {
    setStatus('Could not load the patch to export.');
    flashCopied(btn, false, 'Export patch');
    return;
  }
  const text = typeof entry.data.patch === 'string' ? entry.data.patch : '';
  if (!text) {
    setStatus('No patch available to export for this selection.');
    flashCopied(btn, false, 'Export patch');
    return;
  }
  const filename =
    scope.scope === 'turn' && scope.runId ? `loom-${scope.runId}.patch` : `loom-${session.id}.patch`;
  const ok = triggerDownload(text, filename, 'text/plain;charset=utf-8');
  if (!ok) {
    setStatus('The browser could not start the download.');
    flashCopied(btn, false, 'Export patch');
    return;
  }
  const turns = Array.isArray(session.turns) ? session.turns : [];
  const latestRunId =
    scope.scope === 'turn' && scope.runId
      ? scope.runId
      : turns[turns.length - 1]?.runId || (Array.isArray(session.runs) ? session.runs[session.runs.length - 1] : null);
  let statusText = `Exported ${filename}.`;
  if (latestRunId) {
    try {
      const record = await recordAction(latestRunId, 'export_patch');
      statusText += record.ok
        ? ' Recorded in the action log.'
        : ' The action log was not written: ' + actionErrorText(record);
    } catch {
      /* action log is best-effort */
    }
  }
  setStatus(statusText);
  flashCopied(btn, true, 'Export patch');
}

/* ---------- right panel: Files tab ---------- */

/** Toggle the explicit `.gitignore` opt-in and drop ignored-mode caches. */
function rpSetShowIgnored(sessionId, value) {
  const rp = state.rightPanel;
  const next = Boolean(value);
  if (rp.showIgnored === next) return;
  rp.showIgnored = next;
  rp.files.delete(sessionId);
  for (const key of [...rp.fileViews.keys()]) if (key.startsWith(`${sessionId}:`)) rp.fileViews.delete(key);
  rpPersist();
}

function rpChangeLetter(change) {
  if (change === 'added') return 'A';
  if (change === 'deleted') return 'D';
  if (change === 'renamed') return 'R';
  return 'M';
}

function rpRenderFilesTab(body, session) {
  const rp = state.rightPanel;
  const sessionId = session.id;
  rpLoadFiles(sessionId);
  const entry = rp.files.get(sessionId);
  body.replaceChildren();

  const head = make('div', 'rp-tab-head');
  head.appendChild(make('h3', 'rp-tab-title', 'Files'));
  const refreshBtn = make('button', 'icon-btn sm');
  refreshBtn.type = 'button';
  refreshBtn.title = 'Refresh file list';
  refreshBtn.setAttribute('aria-label', 'Refresh file list');
  refreshBtn.appendChild(icon('refresh'));
  refreshBtn.addEventListener('click', () => {
    const filter = rp.filesFilter;
    rpLoadFiles(sessionId, { force: true });
    rp.filesFilter = filter;
    rpRenderBody();
  });
  head.appendChild(refreshBtn);
  body.appendChild(head);

  const filterInput = make('input', 'rp-input');
  filterInput.type = 'search';
  filterInput.id = 'rp-file-filter';
  filterInput.placeholder = 'Filter files';
  filterInput.setAttribute('aria-label', 'Filter files');
  filterInput.value = rp.filesFilter || '';
  body.appendChild(filterInput);

  const showRow = make('label', 'rp-check');
  const showInput = document.createElement('input');
  showInput.type = 'checkbox';
  showInput.id = 'rp-show-ignored';
  showInput.checked = Boolean(rp.showIgnored);
  showInput.setAttribute('aria-label', 'Show ignored (.gitignore)');
  showInput.addEventListener('change', () => {
    rpSetShowIgnored(sessionId, showInput.checked);
    rpRenderBody();
  });
  showRow.appendChild(showInput);
  showRow.appendChild(make('span', '', 'Show ignored (.gitignore)'));
  body.appendChild(showRow);

  const openRow = make('div', 'rp-actions');
  const openInput = make('input', 'rp-input');
  openInput.type = 'text';
  openInput.id = 'rp-open-path';
  openInput.placeholder = 'Open file by path…';
  openInput.setAttribute('aria-label', 'Open file by path');
  openInput.autocomplete = 'off';
  openInput.spellcheck = false;
  openInput.style.flex = '1 1 140px';
  const openBtn = make('button', 'secondary sm', 'Open');
  openBtn.type = 'button';
  openBtn.title = 'Open a project-relative path in Preview';
  openRow.appendChild(openInput);
  openRow.appendChild(openBtn);
  body.appendChild(openRow);
  const openError = make('p', 'rp-note');
  openError.id = 'rp-open-error';
  openError.setAttribute('role', 'alert');
  openError.hidden = true;
  body.appendChild(openError);

  const submitOpenPath = () => {
    const check = normalizeRelativePath(openInput.value.trim());
    if (!check.ok) {
      openError.textContent = check.message || PREVIEW_COPY.invalidPath;
      openError.hidden = false;
      return;
    }
    openError.hidden = true;
    rpOpenFile(check.path);
  };
  openBtn.addEventListener('click', submitOpenPath);
  openInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submitOpenPath();
    }
  });

  if (!entry || (entry.status === 'loading' && !entry.files?.length)) {
    body.appendChild(makeSkeletonBlock(6));
    return;
  }
  if (entry.status === 'error') {
    body.appendChild(
      makeStateBlock({
        kind: 'error',
        iconName: 'alert-triangle',
        title: 'Files unavailable',
        text: entry.error,
        action: { label: 'Retry', primary: false, icon: 'refresh', onClick: () => rpLoadFiles(sessionId, { force: true }) },
      }),
    );
    return;
  }

  const listEl = make('ul', 'rp-file-list');
  const noteEl = make('p', 'rp-note');
  noteEl.hidden = true;
  const paintList = () => {
    const query = String(rp.filesFilter || '').trim().toLowerCase();
    const files = entry.files.filter((f) => !query || f.path.toLowerCase().includes(query));
    listEl.replaceChildren();
    if (entry.files.length === 0) {
      listEl.appendChild(make('li', 'rp-note', 'No files to show.'));
    } else if (files.length === 0) {
      listEl.appendChild(make('li', 'rp-note', `No files match “${rp.filesFilter}”.`));
    }
    for (const f of files) {
      const li = make('li');
      const btn = make(
        'button',
        `rp-file-item${rp.selectedFile === f.path ? ' is-selected' : ''}${f.ignored ? ' is-ignored' : ''}`,
      );
      btn.type = 'button';
      btn.dataset.path = f.path;
      btn.dataset.ignored = f.ignored ? 'true' : 'false';
      btn.title = f.ignored ? `${f.path} (ignored by .gitignore)` : f.path;
      if (f.changed) {
        const badge = make('span', `rp-file-change ${diffStatusTone(f.change)}`, rpChangeLetter(f.change));
        badge.setAttribute('aria-hidden', 'true');
        btn.appendChild(badge);
      }
      if (f.ignored) {
        const ignoredBadge = make('span', 'rp-file-ignored', 'ignored');
        ignoredBadge.title = 'Ignored by .gitignore';
        btn.appendChild(ignoredBadge);
      }
      btn.appendChild(make('span', 'rp-file-path', f.path));
      if (f.changed) {
        const changeLabel = diffStatusLabel(f.change);
        const sr = make('span', 'sr-only', ` (${changeLabel})`);
        btn.appendChild(sr);
      }
      if (f.ignored) btn.appendChild(make('span', 'sr-only', ' (ignored by .gitignore)'));
      const sizeText = formatBytes(f.size);
      if (sizeText) btn.appendChild(make('span', 'rp-file-size', sizeText));
      btn.addEventListener('click', () => rpOpenFile(f.path));
      li.appendChild(btn);
      listEl.appendChild(li);
    }
  };
  filterInput.addEventListener('input', () => {
    rp.filesFilter = filterInput.value;
    rpPersist();
    paintList();
  });
  paintList();
  body.appendChild(listEl);
  if (entry.truncated) {
    noteEl.hidden = false;
    noteEl.textContent = `Showing the first ${Number(entry.limit || 2000).toLocaleString('en-US')} files.`;
  }
  body.appendChild(noteEl);
}

/* ---------- right panel: Diff tab ---------- */

function rpAppendDiffRow(pre, row) {
  if (row.kind === 'hunk') {
    pre.appendChild(make('span', 'dl hunk', row.text));
    return;
  }
  const el = make('span', row.className);
  el.appendChild(make('span', 'dl-num', row.num === null || row.num === undefined ? '' : String(row.num)));
  el.appendChild(make('span', 'dl-sign', row.sign));
  el.appendChild(make('span', 'dl-text', row.text === '' ? ' ' : row.text));
  pre.appendChild(el);
}

function rpRenderDiffTab(body, session) {
  const rp = state.rightPanel;
  const sessionId = session.id;
  const scope = rp.diffScope || { scope: 'session', runId: null };
  rpLoadChanges(sessionId, scope);
  const entry = rp.changes.get(rpChangesKey(sessionId, scope));
  const data = entry?.data ?? null;
  const isTurn = scope.scope === 'turn' && Boolean(scope.runId);
  body.replaceChildren();

  const head = make('div', 'rp-tab-head');
  head.appendChild(make('h3', 'rp-tab-title', isTurn ? `Changes in Turn ${rpTurnNumber(scope.runId)}` : 'Changes in this session'));
  if (data) {
    const count = data.totals?.files ?? data.files?.length ?? 0;
    head.appendChild(make('span', 'rp-tab-meta', `${count} file${count === 1 ? '' : 's'}`));
    head.appendChild(makeDiffStatsEl(data.totals?.additions ?? 0, data.totals?.deletions ?? 0, false));
  }
  body.appendChild(head);

  const actions = make('div', 'rp-actions');
  const copyBtn = make('button', 'ghost sm');
  copyBtn.type = 'button';
  copyBtn.appendChild(icon('copy'));
  copyBtn.appendChild(make('span', 'copy-label', 'Copy patch'));
  copyBtn.title = 'Copy the patch text';
  copyBtn.disabled = !data || !data.patch;
  copyBtn.addEventListener('click', async () => {
    const ok = await copyToClipboard(data?.patch || '');
    flashCopied(copyBtn, ok, 'Copy patch');
  });
  actions.appendChild(copyBtn);
  const exportBtn = make('button', 'secondary sm');
  exportBtn.type = 'button';
  exportBtn.appendChild(icon('download'));
  exportBtn.appendChild(make('span', 'btn-label', 'Export patch'));
  exportBtn.title = 'Download the patch file';
  exportBtn.disabled = !data || !data.patch;
  exportBtn.addEventListener('click', () => rpExportPatch(exportBtn));
  actions.appendChild(exportBtn);
  if (isTurn) {
    const backBtn = make('button', 'ghost sm', 'Show session changes');
    backBtn.type = 'button';
    backBtn.addEventListener('click', () => {
      rp.diffScope = { scope: 'session', runId: null };
      rpPersist();
      rpRenderBody();
    });
    actions.appendChild(backBtn);
  }
  const refreshBtn = make('button', 'icon-btn sm');
  refreshBtn.type = 'button';
  refreshBtn.title = 'Refresh changes';
  refreshBtn.setAttribute('aria-label', 'Refresh changes');
  refreshBtn.appendChild(icon('refresh'));
  refreshBtn.addEventListener('click', () => rpLoadChanges(sessionId, scope, { force: true }));
  actions.appendChild(refreshBtn);
  body.appendChild(actions);

  body.appendChild(make('p', 'rp-note', isTurn ? 'Changes recorded in this turn · vs turn start' : 'Changes in this session · vs session start'));
  if (session.running) body.appendChild(make('p', 'rp-notice', 'Changes appear when the turn ends.'));
  const statusEl = make('p', 'rp-note');
  statusEl.id = 'rp-diff-status';
  statusEl.setAttribute('role', 'status');
  statusEl.hidden = true;
  body.appendChild(statusEl);

  if (entry && entry.status === 'error') {
    body.appendChild(
      makeStateBlock({
        kind: 'error',
        iconName: 'alert-triangle',
        title: 'Changes unavailable',
        text: entry.error,
        action: { label: 'Retry', primary: false, icon: 'refresh', onClick: () => rpLoadChanges(sessionId, scope, { force: true }) },
      }),
    );
    return;
  }
  if (!data) {
    body.appendChild(makeSkeletonBlock(5));
    return;
  }

  const outside = Array.isArray(data.outsideChanges) ? data.outsideChanges : [];
  const outsidePaths = [...new Set(outside.flatMap((o) => (Array.isArray(o?.paths) ? o.paths : [])).map(String))];
  if (outsidePaths.length > 0) {
    const box = make('div', 'rp-notice');
    box.appendChild(make('strong', '', 'Changes outside the project directory are listed as-is.'));
    const ul = make('ul', 'rp-outside-list');
    for (const p of outsidePaths) ul.appendChild(make('li', 'mono', p));
    box.appendChild(ul);
    body.appendChild(box);
  }
  if (data.manifestOnly) body.appendChild(make('p', 'rp-notice', PREVIEW_COPY.manifestNote));
  if (entry.status === 'loading') body.appendChild(make('p', 'rp-note', 'Refreshing changes…'));

  const files = Array.isArray(data.files) ? data.files : [];
  if (files.length === 0) {
    body.appendChild(
      makeStateBlock({
        kind: 'empty',
        iconName: 'git-compare',
        title: isTurn ? 'No changes in this turn.' : PREVIEW_COPY.noChanges,
        text: isTurn
          ? 'This turn did not record any workspace changes.'
          : 'Files edited during a turn show up here after the turn ends.',
      }),
    );
    return;
  }

  const list = make('ul', 'rp-diff-list');
  for (const file of files) {
    const li = make('li');
    const details = make('details', 'rp-diff-file');
    if (rp.diffOpen.has(file.path)) details.open = true;
    details.addEventListener('toggle', () => {
      if (details.open) rp.diffOpen.add(file.path);
      else rp.diffOpen.delete(file.path);
    });
    const summary = make('summary');
    summary.appendChild(icon('chevron-right', 'rp-diff-chevron'));
    summary.appendChild(make('span', `badge ${diffStatusTone(file.change)}`, diffStatusLabel(file.change)));
    const pathEl = make('span', 'rp-diff-path mono', file.path);
    pathEl.title = file.path;
    summary.appendChild(pathEl);
    if (file.manifest) summary.appendChild(make('span', 'diff-stats', 'Hash manifest'));
    else summary.appendChild(makeDiffStatsEl(file.additions ?? 0, file.deletions ?? 0, file.binary === true));
    summary.appendChild(makeIconCopyButton(() => file.path));
    details.appendChild(summary);

    const bodyEl = make('div', 'rp-diff-body');
    const bar = make('div', 'rp-diff-body-bar');
    const openBtn = make('button', 'ghost sm', 'Open in Preview');
    openBtn.type = 'button';
    openBtn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      rpOpenFile(file.path);
    });
    bar.appendChild(openBtn);
    if (file.turns && file.turns.length > 1) {
      bar.appendChild(make('span', 'rp-note', `Changed in ${file.turns.length} turns`));
    }
    let rawPre = null;
    if (typeof file.raw === 'string' && file.raw) {
      const rawBtn = make('button', 'ghost sm', 'Show raw patch');
      rawBtn.type = 'button';
      rawPre = make('pre', 'rp-raw-patch', file.raw);
      rawPre.hidden = !rp.diffRawOpen.has(file.path);
      if (!rawPre.hidden) rawBtn.textContent = 'Hide raw patch';
      rawBtn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const show = rawPre.hidden;
        rawPre.hidden = !show;
        if (show) rp.diffRawOpen.add(file.path);
        else rp.diffRawOpen.delete(file.path);
        rawBtn.textContent = show ? 'Hide raw patch' : 'Show raw patch';
      });
      bar.appendChild(rawBtn);
    }
    bodyEl.appendChild(bar);

    if (file.manifest) {
      const lines = [
        `Path: ${file.path}`,
        `Change: ${diffStatusLabel(file.change)}`,
        `Before sha256: ${file.sha256Before ?? '(not present)'}`,
        `After sha256: ${file.sha256After ?? '(not present)'}`,
      ];
      bodyEl.appendChild(make('pre', 'rp-raw-patch', lines.join('\n')));
    } else if (file.binary) {
      bodyEl.appendChild(make('p', 'diff-binary-note', 'Binary file; no text diff.'));
    } else if (Array.isArray(file.hunks) && file.hunks.length > 0) {
      const scroll = make('div', 'rp-diff-scroll');
      const pre = make('pre', 'diff-pre');
      for (const row of buildDiffRows(file.hunks)) rpAppendDiffRow(pre, row);
      scroll.appendChild(pre);
      bodyEl.appendChild(scroll);
    } else {
      bodyEl.appendChild(make('p', 'diff-binary-note', 'No text changes recorded for this file.'));
    }
    if (rawPre) bodyEl.appendChild(rawPre);
    details.appendChild(bodyEl);
    li.appendChild(details);
    list.appendChild(li);
  }
  body.appendChild(list);
}

/* ---------- right panel: Preview tab ---------- */

function rpPlaceholderBox(title, text, path) {
  const box = make('div', 'rp-placeholder');
  if (title) box.appendChild(make('strong', '', title));
  if (text) box.appendChild(make('span', '', text));
  if (path) box.appendChild(make('span', 'rp-placeholder-path', path));
  return box;
}

function rpBuildTextLines(content, wrap) {
  const info = buildLineRows(content);
  if (info.total === 0) {
    return { node: rpPlaceholderBox('', '(empty file)', ''), omitted: 0, total: 0 };
  }
  const view = make('div', `rp-text-view${wrap ? ' is-wrapped' : ''}`);
  view.setAttribute('role', 'region');
  view.setAttribute('aria-label', 'File content');
  view.tabIndex = 0;
  const frag = document.createDocumentFragment();
  for (let i = 0; i < info.lines.length; i += 1) {
    const row = make('div', 'rp-line');
    row.appendChild(make('span', 'rp-ln', String(i + 1)));
    row.appendChild(make('span', 'rp-lc', info.lines[i]));
    frag.appendChild(row);
  }
  view.appendChild(frag);
  return { node: view, omitted: info.omitted, total: info.total };
}

function rpRenderPreviewTab(body, session) {
  const rp = state.rightPanel;
  const sessionId = session.id;
  body.replaceChildren();
  const selected = rp.selectedFile;
  if (!selected) {
    body.appendChild(
      makeStateBlock({
        kind: 'empty',
        iconName: 'file-text',
        title: 'No file selected',
        text: PREVIEW_COPY.empty,
        action: { label: 'Open Files', primary: false, icon: 'folder', onClick: () => rpActivateTab('files') },
      }),
    );
    return;
  }
  const kind = previewKindForPath(selected);
  const key = rpFileKey(sessionId, selected);
  if (kind === 'image') {
    const existing = rp.fileViews.get(key);
    if (!existing || existing.status !== 'placeholder') {
      rp.fileViews.set(key, {
        status: 'placeholder',
        kind: 'binary',
        path: selected,
        data: null,
        error: PREVIEW_COPY.binary,
        statusCode: 0,
        code: '',
      });
    }
  } else {
    rpLoadFile(sessionId, selected);
  }
  const entry = rp.fileViews.get(key);

  const head = make('div', 'rp-viewer-head');
  const titleSpan = make('span', 'rp-file-title', selected);
  titleSpan.title = selected;
  head.appendChild(titleSpan);
  head.appendChild(makeIconCopyButton(() => selected, 'Copy path'));
  body.appendChild(head);

  if (!entry || entry.status === 'loading') {
    body.appendChild(makeSkeletonBlock(5));
    return;
  }
  if (entry.status === 'placeholder') {
    const sizeText = entry.data && typeof entry.data.size === 'number' ? formatBytes(entry.data.size) : '';
    body.appendChild(
      rpPlaceholderBox(
        'Preview not available',
        `${entry.error || PREVIEW_COPY.binary}${sizeText ? ` (${sizeText})` : ''}`,
        selected,
      ),
    );
    return;
  }
  if (entry.status === 'error') {
    const isIgnored = entry.code === 'IGNORED_FILE';
    const retryable = !isIgnored && entry.statusCode !== 403 && entry.statusCode !== 404 && entry.statusCode !== 413;
    body.appendChild(
      makeStateBlock({
        kind: 'error',
        iconName: 'alert-triangle',
        title: entry.statusCode === 413 ? 'File too large' : isIgnored ? 'Ignored file' : 'Preview not available',
        text: entry.error,
        action: isIgnored
          ? {
              label: 'Show ignored and reload',
              primary: false,
              icon: 'refresh',
              onClick: () => {
                rpSetShowIgnored(sessionId, true);
                rpRenderBody();
              },
            }
          : retryable
            ? { label: 'Retry', primary: false, icon: 'refresh', onClick: () => rpLoadFile(sessionId, selected, { force: true }) }
            : null,
      }),
    );
    return;
  }

  const data = entry.data;
  const content = typeof data.content === 'string' ? data.content : '';
  const isMd = kind === 'markdown' || isMarkdownPath(selected);
  const sourceMode = isMd && rp.mdSource;

  const meta = make('div', 'rp-viewer-meta');
  const sizeText = formatBytes(data.size);
  if (sizeText) meta.appendChild(make('span', '', sizeText));
  meta.appendChild(make('span', '', `${data.lineCount} line${data.lineCount === 1 ? '' : 's'}`));
  if (data.crlf) meta.appendChild(make('span', '', 'CRLF'));
  meta.appendChild(make('span', '', 'Read-only'));
  body.appendChild(meta);

  const controls = make('div', 'rp-actions');
  if (isMd) {
    const seg = make('div', 'rp-segmented');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', 'Markdown view mode');
    const renderedBtn = make('button', '', 'Rendered');
    renderedBtn.type = 'button';
    renderedBtn.setAttribute('aria-pressed', String(!rp.mdSource));
    renderedBtn.addEventListener('click', () => {
      if (rp.mdSource) {
        rp.mdSource = false;
        rpPersist();
        rpRenderBody();
      }
    });
    const sourceBtn = make('button', '', 'Source');
    sourceBtn.type = 'button';
    sourceBtn.setAttribute('aria-pressed', String(rp.mdSource));
    sourceBtn.addEventListener('click', () => {
      if (!rp.mdSource) {
        rp.mdSource = true;
        rpPersist();
        rpRenderBody();
      }
    });
    seg.appendChild(renderedBtn);
    seg.appendChild(sourceBtn);
    controls.appendChild(seg);
  }
  if (!isMd || sourceMode) {
    const wrapBtn = make('button', 'ghost sm');
    wrapBtn.type = 'button';
    wrapBtn.setAttribute('aria-pressed', String(rp.wrapLines));
    wrapBtn.appendChild(icon('wrap-text'));
    wrapBtn.appendChild(make('span', 'btn-label', 'Wrap lines'));
    wrapBtn.title = 'Toggle line wrapping';
    wrapBtn.addEventListener('click', () => {
      rp.wrapLines = !rp.wrapLines;
      rpPersist();
      rpRenderBody();
    });
    controls.appendChild(wrapBtn);
  }
  const reloadBtn = make('button', 'icon-btn sm');
  reloadBtn.type = 'button';
  reloadBtn.title = 'Reload file';
  reloadBtn.setAttribute('aria-label', 'Reload file');
  reloadBtn.appendChild(icon('refresh'));
  reloadBtn.addEventListener('click', () => rpLoadFile(sessionId, selected, { force: true }));
  controls.appendChild(reloadBtn);
  body.appendChild(controls);

  if (isMd && !sourceMode) {
    const mdEl = make('div', 'rp-md md-body');
    mdEl.innerHTML = renderMarkdown(markdownForPreview(content));
    const linkNote = make('p', 'rp-notice');
    linkNote.hidden = true;
    mdEl.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const anchor = target ? target.closest('a') : null;
      if (!anchor) return;
      const href = anchor.getAttribute('href') || '';
      if (!href || href.startsWith('#')) return;
      if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) return; // external links open normally
      event.preventDefault();
      const resolved = resolveRelativeHref(selected, href);
      if (resolved.ok) {
        linkNote.hidden = true;
        rpOpenFile(resolved.path);
      } else {
        linkNote.textContent =
          resolved.kind === 'outside'
            ? 'This file is outside the project directory.'
            : 'This link does not point to a file in the project.';
        linkNote.hidden = false;
        mdEl.insertAdjacentElement('afterend', linkNote);
      }
    });
    body.appendChild(mdEl);
    body.appendChild(linkNote);
    return;
  }

  const built = rpBuildTextLines(content, rp.wrapLines);
  body.appendChild(built.node);
  if (built.omitted > 0) {
    body.appendChild(
      make('p', 'rp-note', `Showing the first ${(built.total - built.omitted).toLocaleString('en-US')} of ${built.total.toLocaleString('en-US')} lines.`),
    );
  }
}

/* ---------- right panel: Transcript tab ---------- */

function rpRenderTranscriptTab(body, session) {
  const rp = state.rightPanel;
  const sessionId = session.id;
  rpLoadTranscript(sessionId);
  const entry = rp.transcript.get(sessionId);
  body.replaceChildren();

  const head = make('div', 'rp-tab-head');
  head.appendChild(make('h3', 'rp-tab-title', 'Transcript preview'));
  head.appendChild(make('span', 'rp-tab-meta', 'Redaction: best-effort'));
  body.appendChild(head);

  const actions = make('div', 'rp-actions');
  const previewBtn = make('button', 'ghost sm');
  previewBtn.type = 'button';
  previewBtn.appendChild(icon('file-text'));
  previewBtn.appendChild(make('span', 'btn-label', 'Preview transcript'));
  previewBtn.title = 'Open the self-contained HTML preview in a new tab';
  previewBtn.addEventListener('click', () => openTranscriptPreview());
  actions.appendChild(previewBtn);
  const exportBtn = make('button', 'secondary sm');
  exportBtn.type = 'button';
  exportBtn.appendChild(icon('download'));
  exportBtn.appendChild(make('span', 'btn-label', 'Export transcript…'));
  exportBtn.title = 'Export this session’s recorded events';
  exportBtn.addEventListener('click', () => openTranscriptDialog(exportBtn));
  actions.appendChild(exportBtn);
  const refreshBtn = make('button', 'icon-btn sm');
  refreshBtn.type = 'button';
  refreshBtn.title = 'Reload transcript preview';
  refreshBtn.setAttribute('aria-label', 'Reload transcript preview');
  refreshBtn.appendChild(icon('refresh'));
  refreshBtn.addEventListener('click', () => rpLoadTranscript(sessionId, { force: true }));
  actions.appendChild(refreshBtn);
  body.appendChild(actions);
  body.appendChild(make('p', 'rp-transcript-note', PREVIEW_COPY.transcriptNote));

  if (!entry || entry.status === 'loading') {
    body.appendChild(makeSkeletonBlock(4));
    return;
  }
  if (entry.status === 'error') {
    body.appendChild(
      makeStateBlock({
        kind: 'error',
        iconName: 'alert-triangle',
        title: 'Transcript preview unavailable',
        text: entry.error,
        action: {
          label: 'Retry',
          primary: false,
          icon: 'refresh',
          onClick: () => rpLoadTranscript(sessionId, { force: true }),
        },
      }),
    );
    return;
  }
  const frame = make('iframe', 'rp-transcript-frame');
  frame.title = 'Transcript preview';
  frame.setAttribute('sandbox', '');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.srcdoc = entry.html;
  body.appendChild(frame);
  body.appendChild(make('p', 'rp-note', 'Generated locally by LOOM. Nothing was uploaded.'));
}

/* ---------- timeline file affordances ---------- */

function makeFileLinkButton(path) {
  const check = normalizeRelativePath(path);
  if (!check.ok) return make('span', 'tl-text', String(path ?? ''));
  const btn = make('button', 'file-link', check.path);
  btn.type = 'button';
  btn.title = 'Open in right panel';
  btn.setAttribute('aria-label', `Open ${check.path} in right panel`);
  btn.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    rpOpenFile(check.path);
  });
  return btn;
}

function timelineFileCandidate(step) {
  if (!step || typeof step !== 'object') return null;
  if (typeof step.path === 'string' && step.path.trim() !== '') {
    const check = normalizeRelativePath(step.path.trim());
    if (check.ok) return check.path;
  }
  const name = String(step.name || '');
  if (!/^(Read|Write|Edit|MultiEdit|NotebookEdit|View)$/i.test(name)) return null;
  const summary = typeof step.inputSummary === 'string' ? step.inputSummary.trim() : '';
  if (!summary) return null;
  const first = summary.split(/\s+/)[0].replace(/^["']|["']$/g, '');
  if (!first || first.length > 512) return null;
  const check = normalizeRelativePath(first);
  return check.ok ? check.path : null;
}

/* ---------- wiring ---------- */

function wire() {
  els.addToggle.addEventListener('click', () => openAddProjectDialog(els.addToggle));
  els.emptyAddProject.addEventListener('click', () => openAddProjectDialog(els.emptyAddProject));
  els.addProjectCancel.addEventListener('click', closeAddProjectDialog);
  if (els.addProjectClose) els.addProjectClose.addEventListener('click', closeAddProjectDialog);
  if (els.addProjectDialog) {
    els.addProjectDialog.addEventListener('click', (event) => {
      if (event.target === els.addProjectDialog) closeAddProjectDialog();
    });
    els.addProjectDialog.addEventListener('close', onAddProjectClosed);
  }
  els.addForm.addEventListener('submit', submitAddProject);
  document.addEventListener('keydown', (event) => {
    if (els.addProjectDialog?.open) trapDialogFocus(els.addProjectDialog, event);
    else if (els.settingsDialog?.open) trapDialogFocus(els.settingsDialog, event);
    else if (els.transcriptDialog?.open) trapDialogFocus(els.transcriptDialog, event);
    else if (els.boardConfirmDialog?.open) trapDialogFocus(els.boardConfirmDialog, event);
  });
  els.unassignedBtn.addEventListener('click', showUnassigned);

  /* ---------- rail, sidebar collapse/search and board (issue #8 slice 3) ---------- */
  if (els.railBrand) els.railBrand.addEventListener('click', () => showSessionsView());
  if (els.railSessions) els.railSessions.addEventListener('click', () => showSessionsView());
  if (els.railBoard) els.railBoard.addEventListener('click', () => enterBoardView());
  if (els.railRunning) els.railRunning.addEventListener('click', () => jumpToRunningSection());
  if (els.sidebarToggle) els.sidebarToggle.addEventListener('click', () => applySidebarCollapsed(!state.sidebarCollapsed));
  if (els.sidebarSearch) {
    els.sidebarSearch.addEventListener('input', () => setSidebarQuery(els.sidebarSearch.value));
    els.sidebarSearch.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (els.sidebarSearch.value !== '') {
        event.preventDefault();
        event.stopPropagation();
        clearSidebarSearch({ focus: true });
      }
    });
  }
  if (els.sidebarSearchClear) els.sidebarSearchClear.addEventListener('click', () => clearSidebarSearch({ focus: true }));
  if (els.boardSearch) {
    els.boardSearch.addEventListener('input', () => {
      state.board.query = els.boardSearch.value;
      if (els.boardSearchClear) els.boardSearchClear.hidden = state.board.query.length === 0;
      renderBoard({ rebuild: true });
    });
    els.boardSearch.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (els.boardSearch.value !== '') {
        event.preventDefault();
        event.stopPropagation();
        state.board.query = '';
        renderBoard({ rebuild: true });
        try {
          els.boardSearch.focus();
        } catch {
          /* ignore */
        }
      }
    });
  }
  if (els.boardSearchClear) {
    els.boardSearchClear.addEventListener('click', () => {
      state.board.query = '';
      renderBoard({ rebuild: true });
      try {
        els.boardSearch?.focus();
      } catch {
        /* ignore */
      }
    });
  }
  if (els.boardProjectFilter) {
    els.boardProjectFilter.addEventListener('change', () => {
      state.board.projectFilter = els.boardProjectFilter.value || 'all';
      saveBoardPrefs(window.localStorage, { projectFilter: state.board.projectFilter, sort: state.board.sort });
      renderBoard({ rebuild: true });
    });
  }
  if (els.boardSort) {
    els.boardSort.addEventListener('change', () => {
      state.board.sort = els.boardSort.value === 'title' ? 'title' : 'activity';
      saveBoardPrefs(window.localStorage, { projectFilter: state.board.projectFilter, sort: state.board.sort });
      renderBoard({ rebuild: true });
    });
  }
  if (els.boardColumns) {
    els.boardColumns.addEventListener('scroll', () => {
      for (const menu of document.querySelectorAll('details.board-card-menu[open]')) menu.open = false;
    }, true);
    els.boardColumns.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      const actionBtn = target.closest('[data-board-action]');
      if (actionBtn) {
        event.preventDefault();
        event.stopPropagation();
        const menu = actionBtn.closest('details.menu');
        if (menu) menu.open = false;
        const cardEl = actionBtn.closest('.board-card');
        if (cardEl) onBoardCardAction(actionBtn.dataset.boardAction, cardEl.dataset.sessionId);
        return;
      }
      const openBtn = target.closest('.board-card-open');
      if (openBtn) {
        const cardEl = openBtn.closest('.board-card');
        if (cardEl) openBoardCard(cardEl.dataset.sessionId);
      }
    });
  }
  if (els.boardConfirmDialog) {
    els.boardConfirmDialog.addEventListener('click', (event) => {
      if (event.target === els.boardConfirmDialog) closeBoardConfirm();
    });
    els.boardConfirmDialog.addEventListener('close', () => {
      state.board.pendingAction = null;
    });
    els.boardConfirmDialog.addEventListener('cancel', () => {
      state.board.pendingAction = null;
    });
  }
  if (els.boardConfirmCancel) els.boardConfirmCancel.addEventListener('click', () => closeBoardConfirm());
  if (els.boardConfirmClose) els.boardConfirmClose.addEventListener('click', () => closeBoardConfirm());
  if (els.boardConfirmOk) {
    els.boardConfirmOk.addEventListener('click', () => {
      const pending = state.board.pendingAction;
      closeBoardConfirm();
      if (pending) runBoardAction(pending);
    });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (state.view === 'board') fetchBoardSnapshot().catch(() => {});
    fetchActiveRuns().catch(() => {});
  });

  if (els.settingsBtn) els.settingsBtn.addEventListener('click', () => openSettingsDialog(els.settingsBtn));
  if (els.settingsClose) els.settingsClose.addEventListener('click', closeSettingsDialog);
  if (els.settingsDialog) {
    els.settingsDialog.addEventListener('click', (event) => {
      if (event.target === els.settingsDialog) closeSettingsDialog();
    });
    els.settingsDialog.addEventListener('close', onSettingsClosed);
  }
  if (els.themeOptions) {
    els.themeOptions.addEventListener('click', (event) => {
      const btn = event.target instanceof Element ? event.target.closest('[data-theme-value]') : null;
      if (btn) setThemeMode(btn.dataset.themeValue);
    });
  }
  if (els.settingsDefaultAgent) els.settingsDefaultAgent.addEventListener('change', onDefaultAgentChange);
  if (els.settingsDefaultModel) els.settingsDefaultModel.addEventListener('change', onDefaultModelChange);
  if (els.settingsCopyDir) {
    els.settingsCopyDir.addEventListener('click', async (event) => {
      event.preventDefault();
      const dir = state.settings?.dataDir || '';
      const ok = await copyToClipboard(dir);
      flashCopied(els.settingsCopyDir, ok, 'Copy');
    });
  }
  if (els.settingsOpenDir) els.settingsOpenDir.addEventListener('click', openDataDir);

  els.overviewNewSessionBtn.addEventListener('click', () => startNewSession(''));
  els.backFromNew.addEventListener('click', () => {
    if (currentProject()) selectProject(state.selectedProjectId, { toggle: false });
    else showUnassigned();
  });
  els.backFromRun.addEventListener('click', backFromRun);
  els.backFromSession.addEventListener('click', backFromSession);

  /* read-only subagent view + breadcrumb (issue #11) */
  if (els.subagentNote) els.subagentNote.textContent = SUBAGENT_COPY.notice;
  if (els.subagentBackMain) els.subagentBackMain.addEventListener('click', () => leaveSubagentView());
  if (els.subagentSwitchBtn) {
    els.subagentSwitchBtn.addEventListener('click', () => {
      if (state.subagentMenuOpen) closeSubagentMenu(false);
      else openSubagentMenu();
    });
    els.subagentSwitchBtn.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' && !state.subagentMenuOpen) {
        event.preventDefault();
        openSubagentMenu();
      } else if (event.key === 'Escape' && state.subagentMenuOpen) {
        event.preventDefault();
        event.stopPropagation();
        closeSubagentMenu(true);
      }
    });
  }
  if (els.subagentMenu) {
    els.subagentMenu.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeSubagentMenu(true);
        return;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
      const options = [...els.subagentMenu.querySelectorAll('[role="option"]')];
      if (!options.length) return;
      event.preventDefault();
      const idx = options.indexOf(document.activeElement);
      let next = idx;
      if (event.key === 'ArrowDown') next = idx < 0 ? 0 : (idx + 1) % options.length;
      else if (event.key === 'ArrowUp') next = idx < 0 ? options.length - 1 : (idx - 1 + options.length) % options.length;
      else if (event.key === 'Home') next = 0;
      else next = options.length - 1;
      try {
        options[next].focus();
      } catch {
        /* ignore */
      }
    });
  }

  els.runForm.addEventListener('submit', submitRun);
  els.stopBtn.addEventListener('click', stopRun);

  if (els.configSummary) {
    els.configSummary.addEventListener('click', () => {
      setConfigPanelOpen(Boolean(els.configPanel?.hidden));
    });
  }
  if (els.newAgentChip) {
    els.newAgentChip.addEventListener('click', () => {
      setConfigPanelOpen(Boolean(els.configPanel?.hidden));
    });
  }
  if (els.newPermissionChip) {
    els.newPermissionChip.addEventListener('click', () => {
      setConfigPanelOpen(Boolean(els.configPanel?.hidden));
    });
  }
  if (els.modelTriggerNew) {
    els.modelTriggerNew.addEventListener('click', () => {
      const agent = currentAgent();
      if (!agent || !agent.available) return;
      openModelMenu(els.modelTriggerNew, {
        agent,
        current: state.selectedModel,
        onSelect: (value) => {
          state.selectedModel = value;
          updateAdvancedSummary();
          updateComposerState();
        },
      });
    });
  }
  if (els.modelTriggerSession) {
    els.modelTriggerSession.addEventListener('click', () => {
      const session = state.currentSession;
      if (!session || session.running || state.sendingTurn) return;
      const agent = agentById(session.agent);
      if (!agent) return;
      openModelMenu(els.modelTriggerSession, {
        agent,
        current: session.model ?? null,
        onSelect: (value) => {
          updateSessionModel(value);
        },
      });
    });
  }

  els.sessionTitleEdit.addEventListener('click', startTitleEdit);
  els.sessionTitleCancel.addEventListener('click', cancelTitleEdit);
  els.sessionTitleSave.addEventListener('click', saveTitleEdit);
  els.sessionTitleInput.addEventListener('keydown', (e) => {
    if (!state.editingTitle) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      saveTitleEdit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancelTitleEdit();
    }
  });

  els.sessionStopBtn.addEventListener('click', stopSessionRun);
  els.turnForm.addEventListener('submit', submitTurn);
  els.turnGoal.addEventListener('input', () => {
    if (!els.turnError.hidden) setTurnError('');
    autoGrowTextarea(els.turnGoal, turnGoalMinHeight(), 200);
  });
  els.turnGoal.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey) return;
    if (e.isComposing || state.composing || e.keyCode === 229) return;
    e.preventDefault();
    if (state.sendingTurn) return;
    if (typeof els.turnForm.requestSubmit === 'function') els.turnForm.requestSubmit();
    else submitTurn(new Event('submit', { cancelable: true }));
  });
  els.turnGoal.addEventListener('compositionstart', () => {
    state.composing = true;
  });
  els.turnGoal.addEventListener('compositionend', () => {
    state.composing = false;
  });

  els.queueResumeBtn.addEventListener('click', () => resumeQueue());
  els.queueClearBtn.addEventListener('click', () => {
    if (els.queueMenu) els.queueMenu.open = false;
    clearQueue();
  });
  if (els.queueToggleBtn) {
    els.queueToggleBtn.addEventListener('click', () => {
      const q = currentQueue();
      if (!q) return;
      q.expanded = !q.expanded;
      if (els.queueMenu) els.queueMenu.open = false;
      renderQueueTray();
    });
  }
  if (els.sessionCopyDirBtn) {
    els.sessionCopyDirBtn.addEventListener('click', async () => {
      const dir = state.currentSession ? sessionProjectDir(state.currentSession) : '';
      const ok = await copyToClipboard(dir || '');
      flashCopied(els.sessionCopyDirBtn, ok, 'Copy path');
    });
  }
  if (els.sessionSettingsBtn) {
    els.sessionSettingsBtn.addEventListener('click', () => {
      if (els.sessionMore) els.sessionMore.open = false;
      openSettingsDialog(els.sessionSettingsBtn);
    });
  }
  if (els.sessionExportBtn) els.sessionExportBtn.addEventListener('click', exportSessionPatch);
  if (els.sessionPreviewTranscriptBtn) {
    els.sessionPreviewTranscriptBtn.addEventListener('click', openTranscriptPreview);
  }
  if (els.sessionExportTranscriptBtn) {
    els.sessionExportTranscriptBtn.addEventListener('click', () => openTranscriptDialog(els.sessionExportTranscriptBtn));
  }
  if (els.transcriptClose) els.transcriptClose.addEventListener('click', closeTranscriptDialog);
  if (els.transcriptCancel) els.transcriptCancel.addEventListener('click', closeTranscriptDialog);
  if (els.transcriptDownload) els.transcriptDownload.addEventListener('click', downloadTranscript);
  if (els.transcriptPreviewLink) {
    els.transcriptPreviewLink.addEventListener('click', (event) => {
      if (!state.currentSession || els.transcriptPreviewLink.getAttribute('aria-disabled') === 'true') {
        event.preventDefault();
      }
    });
  }
  if (els.transcriptRedact) els.transcriptRedact.addEventListener('change', updateTranscriptPreviewLink);
  if (els.transcriptDialog) {
    els.transcriptDialog.addEventListener('click', (event) => {
      if (event.target === els.transcriptDialog) closeTranscriptDialog();
    });
    els.transcriptDialog.addEventListener('close', onTranscriptClosed);
  }
  if (els.projectPathCopy) {
    els.projectPathCopy.addEventListener('click', async () => {
      const project = currentProject();
      if (!project) return;
      const ok = await copyToClipboard(project.dir || '');
      flashIconButton(els.projectPathCopy, ok);
    });
  }
  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    // close the subagent switch dropdown on outside click
    if (state.subagentMenuOpen && els.subagentMenu && !els.subagentMenu.hidden) {
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      const inMenu = path.includes(els.subagentMenu) || (els.subagentSwitchBtn && path.includes(els.subagentSwitchBtn));
      if (!inMenu) closeSubagentMenu(false);
    }
    // close the shared model menu on outside click
    if (modelMenuState && els.modelMenu && !els.modelMenu.hidden) {
      const insideMenu = els.modelMenu.contains(target);
      const trigger = modelMenuState.trigger;
      if (!insideMenu && !(trigger && trigger.contains(target))) closeModelMenu();
    }
    // close the compact config popover on outside click (composedPath survives re-rendered rows)
    if (els.configPanel && !els.configPanel.hidden) {
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      const inPanel = path.includes(els.configPanel);
      const inSummary = els.configSummary && path.includes(els.configSummary);
      const inChip =
        (els.newAgentChip && path.includes(els.newAgentChip)) ||
        (els.newPermissionChip && path.includes(els.newPermissionChip));
      if (!inPanel && !inSummary && !inChip) setConfigPanelOpen(false);
    }
    if (target.closest('[data-close-menu]')) {
      const menu = target.closest('details.menu');
      if (menu) menu.open = false;
      return;
    }
    if (target.closest('summary') && target.closest('details.menu')) {
      const own = target.closest('details.menu');
      closeMenus(own);
      return;
    }
    const open = document.querySelector('details.menu[open]');
    if (open && !open.contains(target)) open.open = false;
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (modelMenuState) {
      const trigger = modelMenuState.trigger;
      closeModelMenu();
      try {
        trigger?.focus();
      } catch {
        /* ignore */
      }
      return;
    }
    if (els.configPanel && !els.configPanel.hidden) {
      setConfigPanelOpen(false);
      try {
        els.configSummary?.focus();
      } catch {
        /* ignore */
      }
    }
  });
  window.addEventListener('resize', () => {
    closeModelMenu();
    // P3: re-clamp the inline panel width (and switch to drawer mode) as the
    // viewport changes, without waiting for a reload or a matchMedia bounce.
    rpApplyLayout();
  });
  window.addEventListener(
    'scroll',
    () => {
      if (modelMenuState && modelMenuState.trigger) positionModelMenu(modelMenuState.trigger);
    },
    true,
  );

  const onSessionScroll = () => {
    if (state.view !== 'session') return;
    if (inSubagentMode()) {
      if (els.sessionTopbar) els.sessionTopbar.classList.toggle('is-scrolled', Boolean(els.sessionScroll && els.sessionScroll.scrollTop > 2));
      return;
    }
    state.followBottom = nearBottom();
    updateJumpLatestButton();
    if (els.sessionTopbar) els.sessionTopbar.classList.toggle('is-scrolled', Boolean(els.sessionScroll && els.sessionScroll.scrollTop > 2));
  };
  if (els.sessionScroll) els.sessionScroll.addEventListener('scroll', onSessionScroll, { passive: true });
  window.addEventListener(
    'scroll',
    () => {
      if (state.view !== 'session') return;
      if (inSubagentMode()) return;
      state.followBottom = nearBottom();
      updateJumpLatestButton();
    },
    { passive: true },
  );
  els.jumpLatestBtn.addEventListener('click', () => {
    state.followBottom = true;
    scrollTurnsToBottom(true);
    updateJumpLatestButton();
  });

  if (els.pickFolderBtn) els.pickFolderBtn.addEventListener('click', pickProjectFolder);
  if (els.newProjectDirCopy) {
    els.newProjectDirCopy.addEventListener('click', async () => {
      if (!state.addProjectDir) return;
      const ok = await copyToClipboard(state.addProjectDir);
      flashIconButton(els.newProjectDirCopy, ok);
      els.newProjectDirCopy.title = ok ? 'Copied' : 'Copy failed';
      setTimeout(() => {
        if (els.newProjectDirCopy) els.newProjectDirCopy.title = 'Copy path';
      }, 1500);
    });
  }
  if (els.manualProjectDir) {
    els.manualProjectDir.addEventListener('input', () => {
      const value = els.manualProjectDir.value.trim();
      setAddProjectDir(value);
      if (els.manualProjectDir) els.manualProjectDir.title = value;
    });
  }
  els.newProjectName.addEventListener('input', () => {
    els.newProjectName.title = els.newProjectName.value.trim();
  });
  els.goal.addEventListener('input', () => {
    clearFormError();
    autoGrowTextarea(els.goal, newGoalMinHeight(), 200);
  });

  renderSampleChips(els.goalSamples, (goal) => {
    els.goal.value = goal;
    els.goal.focus();
    clearFormError();
  });

  // Markdown copy + wrap buttons (delegated, works for live + replayed content).
  document.addEventListener('click', async (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const wrapBtn = target.closest('[data-md-wrap]');
    if (wrapBtn) {
      const block = wrapBtn.closest('.md-code-block');
      if (!block) return;
      const on = block.classList.toggle('is-wrapped');
      wrapBtn.setAttribute('aria-pressed', String(on));
      wrapBtn.classList.toggle('is-active', on);
      return;
    }
    const btn = target.closest('[data-md-copy]');
    if (!btn) return;
    const block = btn.closest('.md-code-block');
    const codeEl = block?.querySelector('pre code');
    if (!codeEl) return;
    const text = codeEl.textContent ?? '';
    const ok = await copyToClipboard(text);
    flashCopied(btn, ok, 'Copy');
  });

  /* ---------- right tool panel (issue #8 slice 4) ---------- */
  if (els.sessionPanelToggle) {
    els.sessionPanelToggle.addEventListener('click', () => rpSetOpen(!state.rightPanel.open));
  }
  if (els.rpCloseBtn) els.rpCloseBtn.addEventListener('click', () => rpClosePanel({ returnFocus: true }));
  if (els.rpAddMenu) els.rpAddMenu.addEventListener('toggle', () => rpRenderAddMenu());
  if (els.rightPanelScrim) els.rightPanelScrim.addEventListener('click', () => rpClosePanel({ returnFocus: false }));
  if (els.rightPanelTabs) {
    els.rightPanelTabs.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      const closeBtn = target.closest('[data-close-tab]');
      if (closeBtn) {
        event.preventDefault();
        event.stopPropagation();
        rpCloseTab(closeBtn.dataset.closeTab);
        return;
      }
      const tabBtn = target.closest('[role="tab"][data-tab-id]');
      if (tabBtn) rpActivateTab(tabBtn.dataset.tabId);
    });
    els.rightPanelTabs.addEventListener('keydown', (event) => {
      const rp = state.rightPanel;
      if (!rp.tabs.length) return;
      const current = rp.tabs.findIndex((t) => t.id === rp.activeId);
      let next = current;
      if (event.key === 'ArrowRight') next = (current + 1) % rp.tabs.length;
      else if (event.key === 'ArrowLeft') next = (current - 1 + rp.tabs.length) % rp.tabs.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = rp.tabs.length - 1;
      else return;
      event.preventDefault();
      const tab = rp.tabs[next];
      if (tab) rpActivateTab(tab.id, { focusTab: true });
    });
  }
  if (els.rpResize) {
    els.rpResize.addEventListener('pointerdown', (event) => {
      const rp = state.rightPanel;
      if (rp.mode === 'drawer') return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      event.preventDefault();
      rp.resize = { pointerId: event.pointerId, startX: event.clientX, startWidth: rpEffectiveWidth() };
      els.rightPanel?.classList.add('is-resizing');
      try {
        els.rpResize.setPointerCapture(event.pointerId);
      } catch {
        /* ignore */
      }
    });
    els.rpResize.addEventListener('keydown', (event) => {
      const rp = state.rightPanel;
      const current = rpEffectiveWidth();
      let next;
      if (event.key === 'ArrowLeft') next = current + 16;
      else if (event.key === 'ArrowRight') next = current - 16;
      else if (event.key === 'Home') next = PANEL_MIN_WIDTH;
      else if (event.key === 'End') next = PANEL_MAX_WIDTH;
      else return;
      event.preventDefault();
      rp.width = clampPanelWidth(next);
      rpApplyLayout();
      rpPersist();
    });
  }
  window.addEventListener('pointermove', (event) => {
    const rp = state.rightPanel;
    if (!rp.resize) return;
    const next = clampPanelWidth(rp.resize.startWidth + (rp.resize.startX - event.clientX));
    if (next !== rp.width) {
      rp.width = next;
      const effective = rpEffectiveWidth();
      if (els.rightPanel) els.rightPanel.style.width = `${effective}px`;
      if (els.rpResize) els.rpResize.setAttribute('aria-valuenow', String(effective));
    }
  });
  window.addEventListener('pointerup', (event) => {
    const rp = state.rightPanel;
    if (!rp.resize) return;
    const rz = rp.resize;
    rp.resize = null;
    els.rightPanel?.classList.remove('is-resizing');
    try {
      els.rpResize?.releasePointerCapture?.(rz.pointerId);
    } catch {
      /* ignore */
    }
    rpPersist();
  });
  window.addEventListener('pointercancel', () => {
    const rp = state.rightPanel;
    if (!rp.resize) return;
    rp.resize = null;
    els.rightPanel?.classList.remove('is-resizing');
    rpPersist();
  });
  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented) return;
    const key = String(event.key || '').toLowerCase();
    if (key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      if (els.addProjectDialog?.open || els.settingsDialog?.open || els.transcriptDialog?.open || els.boardConfirmDialog?.open) return;
      if (rpIsEditableTarget(event.target)) return;
      event.preventDefault();
      if (state.view === 'board') {
        try {
          els.boardSearch?.focus();
        } catch {
          /* ignore */
        }
      } else {
        expandSidebar();
        try {
          els.sidebarSearch?.focus();
        } catch {
          /* ignore */
        }
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && key === 'b') {
      if (state.view !== 'session' || !state.currentSession) return;
      if (rpIsEditableTarget(event.target)) return;
      event.preventDefault();
      rpSetOpen(!state.rightPanel.open);
      return;
    }
    if (event.key === 'Escape') {
      if (state.view !== 'session') return;
      if (els.addProjectDialog?.open || els.settingsDialog?.open || els.transcriptDialog?.open || els.boardConfirmDialog?.open) return;
      if (modelMenuState) return;
      if (els.configPanel && !els.configPanel.hidden) return;
      if (rpIsEditableTarget(event.target)) return;
      if (inSubagentMode()) {
        if (state.rightPanel.open && els.rightPanel?.contains(document.activeElement)) {
          event.preventDefault();
          rpClosePanel({ returnFocus: true });
          return;
        }
        event.preventDefault();
        leaveSubagentView();
        return;
      }
      if (!state.rightPanel.open) return;
      event.preventDefault();
      rpClosePanel({ returnFocus: true });
    }
  });
  if (typeof window.matchMedia === 'function') {
    const mq = window.matchMedia('(max-width: 959px)');
    const onPanelModeChange = () => {
      rpApplyLayout();
      if (state.rightPanel.open && state.currentSession) rpRenderBody();
    };
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onPanelModeChange);
    else if (typeof mq.addListener === 'function') mq.addListener(onPanelModeChange);
  }
}

function renderSampleChips(container, onPick) {
  container.replaceChildren();
  for (const sample of SAMPLE_GOALS) {
    const btn = make('button', 'sample-chip', sample.label);
    btn.type = 'button';
    btn.title = sample.goal;
    btn.addEventListener('click', () => onPick(sample.goal));
    container.appendChild(btn);
  }
}

/* ---------- boot ---------- */

async function loadAgents() {
  const data = await getJson('/api/agents');
  state.agents = Array.isArray(data) ? data : [];
}

function startSidebarPolling() {
  if (state.sidebarPollTimer) clearInterval(state.sidebarPollTimer);
  state.sidebarPollTimer = setInterval(() => {
    if (document.hidden) return;
    if (!state.projects.length) return;
    refreshSidebarSessions({ force: true }).catch(() => {});
  }, 2000);
}

async function pickInitialProject() {
  if (!state.projects.length) {
    setView('no-project');
    return;
  }
  const saved = readSavedProject();
  const pick =
    state.projects.find((p) => p.id === state.selectedProjectId) ||
    state.projects.find((p) => p.id === saved) ||
    state.projects[0];
  // Default expand the current / most recent project if the user has no saved expansion state.
  if (!(state.expanded instanceof Set)) {
    state.expanded = new Set();
    let recentId = pick.id;
    let latest = '';
    for (const project of state.projects) {
      for (const session of state.sessionsByProject[project.id] ?? []) {
        if (String(session.updatedAt || '') > latest) {
          latest = String(session.updatedAt || '');
          recentId = project.id;
        }
      }
    }
    state.expanded.add(recentId);
    if (pick.id !== recentId) state.expanded.add(pick.id);
    saveExpandedProjects();
    renderProjectTree();
  }
  selectProject(pick.id, { show: true, toggle: false });
}

async function init() {
  wire();
  wireThemeMedia();
  wireRunningListKeyboard();
  const boardPrefs = loadBoardPrefs(window.localStorage);
  state.board.projectFilter = boardPrefs.projectFilter;
  state.board.sort = boardPrefs.sort;
  applySidebarCollapsed(loadSidebarCollapsed(window.localStorage), { persist: false });
  updateRailState();
  // Light boot skeleton in the sidebar while projects/sessions load.
  if (els.projectList) {
    for (let i = 0; i < 5; i += 1) {
      const sk = make('li', 'skeleton-item');
      sk.appendChild(make('div', 'skeleton skeleton-line'));
      els.projectList.appendChild(sk);
    }
  }
  await Promise.all([loadAgents(), loadSettings(), loadProjects()]);
  renderSettingsUi();
  startActiveRunsStream();
  await loadUnassigned({ showView: false });
  startSidebarPolling();

  const hash = location.hash.replace(/^#/, '');
  if (hash === 'board') {
    state.workspaceView = readSavedSession() ? 'session' : 'project';
    if (readSavedSession() && !state.selectedSessionId) state.selectedSessionId = readSavedSession();
    enterBoardView();
    return;
  }
  if (hash.startsWith('session/')) {
    const sessionId = decodeURIComponent(hash.slice('session/'.length));
    if (/^ses_[A-Za-z0-9_-]+$/.test(sessionId)) {
      await openSession(sessionId);
      return;
    }
  }
  if (hash.startsWith('ses_') && /^ses_[A-Za-z0-9_-]+$/.test(hash)) {
    await openSession(hash);
    return;
  }
  if (hash && /^[A-Za-z0-9_-]+$/.test(hash)) {
    await openRun(hash, null, { initial: true });
    return;
  }
  const savedSession = readSavedSession();
  if (loadUiView(window.localStorage) === 'board') {
    if (savedSession && /^ses_[A-Za-z0-9_-]+$/.test(savedSession)) {
      state.selectedSessionId = savedSession;
      state.workspaceView = 'session';
    } else {
      state.workspaceView = 'project';
    }
    enterBoardView();
    return;
  }
  if (savedSession && /^ses_[A-Za-z0-9_-]+$/.test(savedSession)) {
    const data = await getJson(`/api/sessions/${encodeURIComponent(savedSession)}`);
    if (data && data.id === savedSession) {
      await openSession(savedSession);
      return;
    }
    saveSession(null);
  }
  await pickInitialProject();
}

init();
