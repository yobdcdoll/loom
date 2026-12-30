/**
 * BATON thin-shell Web UI (S6: multi-session projects + multi-turn resume +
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

/* ---------- element lookup ---------- */

const $ = (id) => document.getElementById(id);

const els = {
  addToggle: $('add-project-toggle'),
  addForm: $('add-project-form'),
  newProjectDir: $('new-project-dir'),
  newProjectName: $('new-project-name'),
  addProjectError: $('add-project-error'),
  addProjectSubmit: $('add-project-submit'),
  addProjectCancel: $('add-project-cancel'),
  projectList: $('project-list'),
  unassignedBtn: $('unassigned-btn'),
  unassignedCount: $('unassigned-count'),

  viewNoProject: $('view-no-project'),
  emptyAddProject: $('empty-add-project'),
  viewProject: $('view-project'),
  projectName: $('project-name'),
  projectDir: $('project-dir'),
  overviewNewSessionBtn: $('overview-new-session-btn'),
  overviewDir: $('overview-dir'),
  overviewPermission: $('overview-permission'),
  overviewAgent: $('overview-agent'),
  overviewSamples: $('overview-samples'),
  legacyRunsBox: $('legacy-runs-box'),
  legacyRunsList: $('legacy-runs-list'),

  viewNewSession: $('view-new-session'),
  backFromNew: $('back-from-new'),
  newSessionTitle: $('new-session-title'),
  newSessionDir: $('new-session-dir'),
  runForm: $('run-form'),
  goal: $('goal'),
  goalSamples: $('goal-samples'),
  agentList: $('agent-list'),
  permissionList: $('permission-list'),
  advancedPermissions: $('advanced-permissions'),
  permissionRiskNote: $('permission-risk-note'),
  formError: $('form-error'),
  formStatus: $('form-status'),
  formHint: $('form-hint'),
  primaryBtn: $('primary-btn'),

  viewSession: $('view-session'),
  backFromSession: $('back-from-session'),
  sessionTitleInput: $('session-title-input'),
  sessionTitleEdit: $('session-title-edit'),
  sessionTitleSave: $('session-title-save'),
  sessionTitleCancel: $('session-title-cancel'),
  sessionTitleError: $('session-title-error'),
  sessionMeta: $('session-meta'),
  sessionStatus: $('session-status'),
  sessionTurnCount: $('session-turn-count'),
  sessionStopBtn: $('session-stop-btn'),
  sessionTurns: $('session-turns'),
  sessionTurnsEmpty: $('session-turns-empty'),
  sessionComposer: $('session-composer'),
  turnForm: $('turn-form'),
  turnGoal: $('turn-goal'),
  turnError: $('turn-error'),
  turnHint: $('turn-hint'),
  turnSendBtn: $('turn-send-btn'),

  viewRun: $('view-run'),
  backFromRun: $('back-from-run'),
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
};

/* ---------- constants & state ---------- */

const STATUS_LABELS = {
  queued: '排队中',
  running: '运行中',
  incomplete: '未完成',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已停止',
  budget_exceeded: '已停止',
  missing: '记录缺失',
};

const RESULT_TITLES = {
  succeeded: '完成',
  failed: '未完成',
  cancelled: '已取消',
  budget_exceeded: '未完成',
  incomplete: '未完成',
};

const ACTIONABLE_STATUSES = new Set(['succeeded', 'failed', 'cancelled', 'budget_exceeded']);

const CHANGE_LABELS = { added: '新增', modified: '修改', deleted: '删除' };

const ACTION_LABELS = {
  export_patch: '导出 patch',
  mark_done: '标记完成',
  accept_diff: '接受改动',
};

const SAMPLE_GOALS = [
  { label: '修好这个失败的测试', goal: '修好这个失败的测试，让测试全部通过；不要修改测试，不要提交。' },
  { label: '把这几个 CSV 按日期合并', goal: '写个脚本，把这几个 CSV 按日期合并成一个文件。' },
  { label: '给这个工具加上导出功能', goal: '给这个工具加上导出功能，现有测试要全绿。' },
];

const EXPANDED_KEY = 'baton.expandedProjects';

const state = {
  agents: [],
  projects: [],
  sessionsByProject: {},
  expanded: loadExpandedProjects(),
  selectedProjectId: null,
  selectedSessionId: null,
  selectedAgentId: null,
  selectedPermission: null,
  view: 'no-project',
  unassignedActive: false,
  unassignedRuns: [],
  sidebarSignature: '',
  sidebarPollTimer: null,
  sidebarRefreshQueued: false,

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
  return `${Math.round(n)} 字节`;
}

function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} 毫秒`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} 秒`;
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 3600) return `${Math.floor(totalSec / 60)} 分 ${totalSec % 60} 秒`;
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  return `${h} 小时 ${m} 分`;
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
  return d.toLocaleString('zh-CN', {
    hour12: false,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function statusLabel(status) {
  return STATUS_LABELS[status] ?? '进行中';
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

function readSavedProject() {
  try {
    return localStorage.getItem('baton.selectedProject');
  } catch {
    return null;
  }
}

function saveProject(id) {
  try {
    localStorage.setItem('baton.selectedProject', id);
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
};

function setView(name) {
  state.view = name;
  for (const [key, node] of Object.entries(VIEW_ELEMENTS)) {
    node.hidden = key !== name;
  }
  try {
    window.scrollTo(0, 0);
  } catch {
    /* ignore */
  }
}

function setBackTarget(target) {
  state.backTarget = target === 'unassigned' ? 'unassigned' : 'project';
  els.backFromRun.textContent = state.backTarget === 'unassigned' ? '← 返回未归属 / 旧原型' : '← 返回项目';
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
  for (const project of state.projects) {
    const li = document.createElement('li');
    li.className = 'tree-project';

    const expanded = state.expanded instanceof Set && state.expanded.has(project.id);
    const sessions = state.sessionsByProject[project.id] ?? [];
    const runningCount = sessions.filter((s) => s.running || s.lastStatus === 'running').length;

    const row = make('div', 'tree-project-row');
    const toggle = make('button', 'tree-toggle', expanded ? '▾' : '▸');
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.setAttribute('aria-label', `${expanded ? '折叠' : '展开'} ${project.name || project.dir} 的会话列表`);
    toggle.title = expanded ? '折叠会话列表' : '展开会话列表';
    toggle.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleProjectExpanded(project.id);
    });

    const main = make('button', 'tree-project-main');
    main.type = 'button';
    const isActiveProject = state.selectedProjectId === project.id && !state.unassignedActive && !state.selectedSessionId;
    if (isActiveProject) main.classList.add('active');
    main.title = `${project.name || project.dir} · ${project.dir}`;
    main.appendChild(make('span', 'p-name', project.name || project.dir));
    if (runningCount > 0) {
      main.appendChild(make('span', 'tree-running-dot', '●'));
    }
    main.addEventListener('click', () => selectProject(project.id, { toggle: true }));

    const addBtn = make('button', 'tree-new-session', '＋');
    addBtn.type = 'button';
    addBtn.title = '新建会话';
    addBtn.setAttribute('aria-label', `在 ${project.name || project.dir} 新建会话`);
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
        const empty = make('li', 'tree-empty muted small', '还没有会话');
        sub.appendChild(empty);
      }
      for (const session of sessions) {
        const sli = document.createElement('li');
        const btn = make('button', 'tree-session');
        btn.type = 'button';
        if (state.selectedSessionId === session.id && state.view === 'session') btn.classList.add('active');
        const tone = statusTone(session.running ? 'running' : session.lastStatus);
        const dot = make('span', `status-dot ${tone}`);
        const label = statusLabel(session.running ? 'running' : session.lastStatus);
        dot.title = label;
        dot.setAttribute('aria-label', label);
        const textWrap = make('span', 'tree-session-body');
        const title = make('span', 'tree-session-title', session.title || '未命名会话');
        title.title = session.title || '';
        const metaText = `${session.turnCount ?? 0} 轮${session.updatedAt ? ` · ${formatTime(session.updatedAt)}` : ''}`;
        const meta = make('span', 'tree-session-meta', metaText);
        textWrap.appendChild(title);
        textWrap.appendChild(meta);
        btn.appendChild(dot);
        btn.appendChild(textWrap);
        btn.title = `${session.title || ''}\n${label} · ${metaText}`;
        btn.addEventListener('click', () => openSession(session.id));
        sli.appendChild(btn);
        sub.appendChild(sli);
      }
    }
    li.appendChild(sub);
    els.projectList.appendChild(li);
  }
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

function openAddProjectForm(open) {
  els.addForm.hidden = !open;
  els.addToggle.setAttribute('aria-expanded', String(open));
  if (open) {
    setAddProjectError('');
    els.newProjectDir.focus();
  }
}

function setAddProjectError(message) {
  els.addProjectError.replaceChildren();
  if (!message) {
    els.addProjectError.hidden = true;
    return;
  }
  els.addProjectError.textContent = message;
  els.addProjectError.hidden = false;
}

function mapAddProjectError(res, data) {
  if (res.status === 409 || data?.code === 'PROJECT_EXISTS') {
    return '这个目录已经添加过了，左侧项目列表里应该能找到它。';
  }
  if (res.status === 400) {
    return '这个目录不存在、不是文件夹或无法访问。下一步：检查路径（可以直接粘贴资源管理器地址栏里的完整路径）后重试。';
  }
  if (res.status >= 500) return '本地服务出错了，没能添加项目。下一步：查看启动窗口里的信息后重试。';
  return '没能添加这个项目。下一步：检查路径后重试。';
}

async function submitAddProject(event) {
  event.preventDefault();
  setAddProjectError('');
  const rawDir = els.newProjectDir.value.trim().replace(/^"(.*)"$/, '$1');
  const name = els.newProjectName.value.trim();
  if (!rawDir) {
    setAddProjectError('先填一个本地目录路径。下一步：输入文件夹完整路径后再点「添加」。');
    els.newProjectDir.focus();
    return;
  }
  els.addProjectSubmit.disabled = true;
  const previousLabel = els.addProjectSubmit.textContent;
  els.addProjectSubmit.textContent = '正在添加…';
  const result = await apiJson('/api/projects', {
    method: 'POST',
    body: name ? { dir: rawDir, name } : { dir: rawDir },
  });
  els.addProjectSubmit.disabled = false;
  els.addProjectSubmit.textContent = previousLabel;
  if (result.status === 0) {
    setAddProjectError('没能连上本地服务。下一步：确认 BATON 还开着，然后重试。');
    return;
  }
  if (!result.ok) {
    setAddProjectError(mapAddProjectError({ status: result.status }, result.data));
    return;
  }
  els.newProjectDir.value = '';
  els.newProjectName.value = '';
  els.newProjectDir.title = '';
  openAddProjectForm(false);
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
  els.projectDir.textContent = project.dir;
  els.projectDir.title = project.dir;
  els.overviewDir.textContent = project.dir;
  els.overviewDir.title = project.dir;

  const agentId = project.defaultAgent || 'claude-code';
  const agent = agentById(agentId);
  const profile = permissionProfile(agentId, agent?.defaultPermission || 'default');
  els.overviewPermission.textContent = profile
    ? `${profile.label}（${profile.id}）— ${profile.description}`
    : '默认档（启动后由 agent 提供）';
  els.overviewAgent.textContent = agent
    ? `${agent.displayName || agent.id}${agent.version ? ` ${agent.version}` : ''} · ${agent.available ? '可用' : '不可用'}`
    : agentId;

  els.overviewSamples.replaceChildren();
  for (const sample of SAMPLE_GOALS) {
    const btn = make('button', 'sample-chip', sample.label);
    btn.type = 'button';
    btn.title = sample.goal;
    btn.addEventListener('click', () => startNewSession(sample.goal));
    els.overviewSamples.appendChild(btn);
  }
}

function renderRunsList(runs, container, { fromUnassigned = false } = {}) {
  container.replaceChildren();
  for (const run of runs) {
    const li = document.createElement('li');
    const btn = make('button', 'session-item');
    btn.type = 'button';
    const top = make('div', 'session-top');
    const goal = run.goal || '（没有目标）';
    top.appendChild(make('span', 'session-goal', goal));
    const badges = make('span', 'session-badges');
    if (run.legacy) badges.appendChild(make('span', 'badge legacy', '旧原型'));
    badges.appendChild(make('span', `status ${statusTone(run.status)}`, statusLabel(run.status)));
    top.appendChild(badges);
    btn.appendChild(top);
    const meta = make('div', 'session-meta');
    const time = formatTime(run.queuedAt ?? run.startedAt);
    const agentTxt = run.legacy ? '旧原型' : agentName(run.agent?.id);
    const dur = typeof run.durationMs === 'number' ? ` · 耗时 ${formatDuration(run.durationMs)}` : '';
    const fileCount = Array.isArray(run.workspaceChanged?.files) ? run.workspaceChanged.files.length : 0;
    const filesTxt = fileCount > 0 ? ` · 改动 ${fileCount} 个文件` : '';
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

  els.newSessionDir.textContent = project.dir;
  els.newSessionDir.title = project.dir;
  els.goal.value = goalText;
  clearFormError();
  setSubmitting(false);

  const preferred =
    (wantedAgent && state.agents.find((a) => a.id === wantedAgent && a.available)) ||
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

  renderAgents();
  renderPermissions();
  updatePermissionRiskNote();
  updateComposerState();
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

function renderAgents() {
  els.agentList.replaceChildren();
  if (!state.agents.length) {
    els.agentList.appendChild(make('p', 'muted small', '没有读取到 agent 列表。下一步：确认 BATON 服务正常后刷新页面。'));
    return;
  }
  for (const agent of state.agents) {
    const label = make('label', `option${agent.available ? '' : ' disabled'}`);
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'agent';
    input.value = agent.id;
    input.checked = state.selectedAgentId === agent.id;
    input.disabled = !agent.available;
    input.addEventListener('change', () => {
      if (!input.checked || state.submitting) return;
      state.selectedAgentId = agent.id;
      state.selectedPermission = defaultPermissionFor(agent);
      renderAgents();
      renderPermissions();
      updatePermissionRiskNote();
      updateComposerState();
    });
    const body = make('span', 'option-body');
    const titleRow = make('span', 'option-title-row');
    titleRow.appendChild(make('span', 'option-title', agent.displayName || agent.id));
    if (agent.version) titleRow.appendChild(make('span', 'pill', `版本 ${agent.version}`));
    titleRow.appendChild(make('span', `pill ${agent.available ? 'ok' : 'err'}`, agent.available ? '可用' : '不可用'));
    body.appendChild(titleRow);
    if (agent.available) {
      body.appendChild(make('span', 'option-desc', '在项目目录里以无界面方式运行，你把一句话目标交给它。'));
    } else {
      const reason = typeof agent.reason === 'string' && agent.reason ? `：${clip(agent.reason, 140)}` : '';
      body.appendChild(
        make('span', 'option-desc', `无法使用${reason}。下一步：确认 Claude Code 已安装并登录后刷新页面。`),
      );
      label.title = agent.reason ?? '不可用';
    }
    label.appendChild(input);
    label.appendChild(body);
    els.agentList.appendChild(label);
  }
}

function buildPermissionOption(profile) {
  const label = make('label', 'option');
  const input = document.createElement('input');
  input.type = 'radio';
  input.name = 'permission';
  input.value = profile.id;
  input.checked = state.selectedPermission === profile.id;
  input.addEventListener('change', () => {
    if (!input.checked || state.submitting) return;
    state.selectedPermission = profile.id;
    updatePermissionRiskNote();
    updateComposerState();
  });
  const body = make('span', 'option-body');
  const titleRow = make('span', 'option-title-row');
  titleRow.appendChild(make('span', 'option-title', profile.label || profile.id));
  if (profile.id === 'default') titleRow.appendChild(make('span', 'pill', '默认'));
  body.appendChild(titleRow);
  body.appendChild(make('span', 'option-desc', profile.description || ''));
  label.appendChild(input);
  label.appendChild(body);
  return label;
}

function renderPermissions() {
  els.permissionList.replaceChildren();
  els.advancedPermissions.replaceChildren();
  const agent = currentAgent();
  if (!agent) {
    els.permissionList.appendChild(make('p', 'muted small', '先选择一个可用的 agent。'));
    return;
  }
  const profiles = Array.isArray(agent.permissionProfiles) ? agent.permissionProfiles : [];
  if (!profiles.length) {
    els.permissionList.appendChild(make('p', 'muted small', '这个 agent 没有提供权限档。'));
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
    const details = make('details', 'advanced');
    details.id = 'advanced-perms';
    if (state.selectedPermission === 'full-access') details.open = true;
    details.appendChild(make('summary', 'advanced-summary', '高级（有风险）：完全访问权限'));
    const body = make('div', 'advanced-body');
    body.appendChild(
      make(
        'p',
        'risk-note strong-risk',
        '⚠ 风险提示：开启「完全访问」会跳过全部权限检查，agent 可以在不确认的情况下修改文件、执行命令，且不受项目目录限制。只在明确了解后果的任务上使用。',
      ),
    );
    for (const profile of advanced) body.appendChild(buildPermissionOption(profile));
    details.appendChild(body);
    els.advancedPermissions.appendChild(details);
  }
}

function updatePermissionRiskNote() {
  const profile = permissionProfile(state.selectedAgentId, state.selectedPermission);
  const isRisk = state.selectedPermission === 'full-access';
  els.permissionRiskNote.hidden = !isRisk;
  if (isRisk) {
    els.permissionRiskNote.textContent = `已选择高级档「${profile?.label || '完全访问'}」：会跳过全部权限检查，仅对明确授权的会话开启。`;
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
  if (!state.agents.length) {
    els.formHint.textContent = '没有读取到可用的 agent。下一步：确认 BATON 服务正常后刷新页面。';
  } else if (!agent) {
    els.formHint.textContent = '先选择一个可用的 agent。';
  } else if (!agent.available) {
    els.formHint.textContent = '当前没有可用的 agent：请确认 Claude Code 已安装并登录后刷新页面。';
  } else if (!canStartRun()) {
    els.formHint.textContent = '先选择一个可用的 agent 和权限档。';
  } else {
    els.formHint.textContent = '第一轮交给 agent 后，它会自己安排并自己跑测试；同一会话可以继续发下一轮。';
  }
}

function setSubmitting(on) {
  state.submitting = on;
  els.goal.disabled = on;
  els.formStatus.hidden = !on;
  if (on) els.formStatus.textContent = '正在启动 agent，马上进入会话页面…';
  els.primaryBtn.textContent = on ? '正在启动…' : '开始';
  els.primaryBtn.disabled = on || !canStartRun();
}

function setFormError(message, action = null) {
  els.formError.replaceChildren();
  if (!message) {
    els.formError.hidden = true;
    return;
  }
  els.formError.appendChild(document.createTextNode(message));
  if (action && typeof action.onClick === 'function') {
    els.formError.appendChild(document.createTextNode(' '));
    const btn = make('button', 'inline-action', action.label);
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
      message: '这个项目已经有一个会话在跑了（同一个项目目录同一时刻只能跑一轮）。下一步：打开正在运行的会话，或等它结束后再开始。',
      activeRunId: typeof data.activeRunId === 'string' ? data.activeRunId : null,
      activeSessionId: typeof data.activeSessionId === 'string' ? data.activeSessionId : null,
    };
  }
  if (res.status === 404 && code === 'PROJECT_NOT_FOUND') {
    return { message: '这个项目找不到了。下一步：返回项目列表重新选择项目。' };
  }
  if (res.status === 400) {
    return { message: '所选 agent 或权限档不可用。下一步：重新选择后重试。' };
  }
  if (res.status >= 500) {
    return { message: '本地服务出错了。下一步：查看启动窗口里的信息后重试。' };
  }
  return { message: '没能开始这个会话。下一步：检查目标和所选目录后重试。' };
}

async function submitRun(event) {
  event.preventDefault();
  if (state.submitting) return;
  clearFormError();
  const project = currentProject();
  if (!project) {
    setFormError('先选一个项目。下一步：回到项目列表选择一个项目。');
    return;
  }
  const goal = els.goal.value.trim();
  if (!goal) {
    setFormError('先说说要完成什么。下一步：用一句话写下目标再点「开始」。');
    els.goal.focus();
    return;
  }
  const agent = currentAgent();
  if (!agent || !agent.available) {
    setFormError('当前没有可用的 agent。下一步：确认 Claude Code 已安装并登录后刷新页面。');
    return;
  }
  if (!canStartRun()) {
    setFormError('先选择一个权限档再点「开始」。');
    return;
  }
  setSubmitting(true);
  const result = await apiJson(`/api/projects/${encodeURIComponent(project.id)}/sessions`, {
    method: 'POST',
    body: { goal, agent: agent.id, permission: state.selectedPermission },
  });
  setSubmitting(false);
  if (result.status === 0) {
    setFormError('没能连上本地服务。下一步：确认 BATON 还开着，然后重试。');
    return;
  }
  if (!result.ok) {
    const info = mapStartSessionError({ status: result.status }, result.data);
    setFormError(
      info.message,
      info.activeSessionId
        ? { label: '打开正在运行的会话', onClick: () => openSession(info.activeSessionId) }
        : info.activeRunId
          ? { label: '打开正在运行的任务', onClick: () => openRun(info.activeRunId, null, { fromUnassigned: false }) }
          : null,
    );
    return;
  }
  const sessionId = result.data?.sessionId;
  const runId = result.data?.runId;
  if (typeof sessionId !== 'string' || !sessionId) {
    setFormError('本地服务没有返回会话编号。下一步：刷新页面后重试。');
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
  if (state.runMeta.dir) parts.push(`目录：${state.runMeta.dir}`);
  if (state.runMeta.agentId) {
    const version = state.runMeta.agentVersion ? ` ${state.runMeta.agentVersion}` : '';
    parts.push(`agent：${agentName(state.runMeta.agentId)}${version}`);
  }
  if (state.runMeta.permission) {
    parts.push(`权限档：${permissionLabel(state.runMeta.agentId, state.runMeta.permission)}`);
  }
  if (state.elapsedBase && !state.lastSummary) {
    parts.push(`已运行 ${formatClock(Date.now() - state.elapsedBase)}`);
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
  els.runGoal.textContent = state.runMeta.goal || '（没有目标）';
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
  els.timelineEmpty.textContent = '正在连接 agent 输出…';
  els.timelineTitle.textContent = '过程时间线';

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
  els.diffTitle.textContent = '改动的文件';
  els.diffNote.hidden = true;
  els.diffNote.textContent = '';
  els.diffFiles.replaceChildren();
  els.commandsBox.hidden = true;
  els.commandsList.replaceChildren();
  els.liveBox.hidden = false;

  els.legacyBadge.hidden = true;
  els.stopBtn.hidden = true;
  els.stopBtn.disabled = false;
  els.stopBtn.textContent = '停止';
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
  return `输出较长，已截断显示（省略约 ${formatBytes(omitted)}）。完整内容以 agent 原始输出为准。`;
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
        markdown: full !== null && full.trim() !== '' ? full : summary || '（agent 没有文字输出）',
        truncNote,
      };
    }
    case 'thinking':
    case 'reasoning': {
      const full = typeof d?.text === 'string' ? d.text : null;
      return {
        tone: 'thinking',
        line: `思考：${summary || clip(full ?? '', 120) || '…'}`,
        detail: detailIfDifferent(full, summary),
        detailLabel: '展开思考内容',
        truncNote,
      };
    }
    case 'tool_use': {
      const name = typeof d?.name === 'string' ? d.name : '';
      return {
        tone: 'info',
        line: `使用工具${name ? ` ${name}` : ''}${summary ? ` · ${summary}` : ''}`,
        detail: typeof d?.inputSummary === 'string' && d.inputSummary ? d.inputSummary : null,
        detailLabel: '查看工具输入',
      };
    }
    case 'tool_result': {
      const name = typeof d?.name === 'string' ? d.name : '工具';
      const ok = d?.ok !== false;
      const out = typeof d?.outputSummary === 'string' ? d.outputSummary : '';
      const preview = firstLine(out || summary);
      return {
        tone: ok ? 'info' : 'warn',
        line: `工具结果 · ${name}（${ok ? '返回' : '出错'}）${preview ? `：${clip(preview, 90)}` : ''}`,
        detail: detailIfDifferent(out, preview) ?? (out ? out : null),
        detailLabel: '查看工具输出',
        truncNote,
      };
    }
    case 'command': {
      const command = typeof d?.command === 'string' && d.command ? d.command : summary || '(命令)';
      const chips = [];
      if (typeof d?.exitCode === 'number') {
        chips.push({ text: `退出码 ${d.exitCode}`, tone: d.exitCode === 0 ? 'ok' : 'err' });
      } else if (d?.ok === false) {
        chips.push({ text: '未成功', tone: 'warn' });
      }
      const out = typeof d?.output === 'string' ? d.output : '';
      const preview = firstLine(out);
      return {
        tone: 'command',
        line: `运行命令：${command}`,
        monoLine: command,
        chips,
        preview: preview ? clip(preview, 120) : '',
        detail: out,
        detailLabel: '查看命令输出',
        truncNote,
      };
    }
    case 'file_edit': {
      const filePath = typeof d?.path === 'string' && d.path ? d.path : '';
      return {
        tone: 'info',
        line: `修改文件：${filePath || summary || '(未知路径)'}`,
        detail: typeof d?.inputSummary === 'string' && d.inputSummary ? d.inputSummary : null,
        detailLabel: '查看改动摘要',
      };
    }
    case 'approval':
      return {
        tone: 'warn',
        line: `请求审批：${summary || '（无说明）'}`,
        detail: d ? JSON.stringify(d, null, 2) : null,
        detailLabel: '查看详情',
      };
    case 'question':
      return {
        tone: 'warn',
        line: `agent 提问：${summary || '（无内容）'}`,
        detail: typeof d?.text === 'string' ? d.text : d ? JSON.stringify(d, null, 2) : null,
        detailLabel: '查看详情',
      };
    case 'status': {
      const isResult = /^result:/.test(summary);
      const line = isResult
        ? d?.isError
          ? 'agent 报告本次运行出错并结束'
          : 'agent 报告本次运行结束'
        : summary || 'agent 状态更新';
      return { tone: d?.isError ? 'warn' : 'muted', line };
    }
    case 'raw': {
      const stream = d?.stream === 'stderr' ? 'stderr' : '原始输出';
      const full = typeof d?.text === 'string' ? d.text : null;
      return {
        tone: 'muted',
        line: `${stream}：${summary || clip(full ?? '', 200)}`,
        detail: detailIfDifferent(full, summary),
        detailLabel: '展开原始行',
        truncNote,
      };
    }
    default:
      return {
        tone: 'muted',
        line: `${kind}：${summary || (d ? clip(JSON.stringify(d), 160) : '')}`.trim(),
        detail: d && !summary ? JSON.stringify(d, null, 2) : null,
        detailLabel: '查看详情',
      };
  }
}

function describeEvent(ev) {
  const p = ev.payload ?? {};
  switch (ev.type) {
    case 'run.queued':
      return { tone: 'muted', line: '任务已提交' };
    case 'run.started':
      return { tone: 'info', line: 'agent 进程已启动' };
    case 'agent.launched': {
      const name = agentName(p.agent?.id);
      const version = p.agent?.version ? ` ${p.agent.version}` : '';
      const perm = typeof p.permission === 'string' ? ` · 权限档：${permissionLabel(p.agent?.id, p.permission)}` : '';
      return { tone: 'info', line: `已启动 ${name}${version}${perm}` };
    }
    case 'agent.session':
      return { tone: 'info', line: `已连接 ${agentName(state.runMeta.agentId)}，开始接收输出` };
    case 'agent.activity':
      return describeActivity(p);
    case 'run.finished':
      return { tone: 'success', line: `agent 正常结束（退出码 ${p.exitCode ?? 0}）` };
    case 'run.failed':
      return { tone: 'error', line: `运行没有完成：${humanFailureSummary(p.error)}` };
    case 'run.cancelled':
      return { tone: 'muted', line: '已停止' };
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
    details.appendChild(make('summary', 'tl-summary', entry.detailLabel || '查看详情'));
    const body = String(entry.detail);
    details.appendChild(make('pre', 'tl-pre', body === '' ? '（没有输出）' : body));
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
  if (code === 'SPAWN_FAILED') return '没能启动 agent 进程';
  if (code === 'ADAPTER_ERROR') return 'agent 输出没能解析';
  if (reason === 'nonzero_exit') return `agent 以退出码 ${error?.exitCode ?? '未知'} 结束`;
  if (reason === 'agent_error') return 'agent 报告出错而结束';
  if (reason === 'killed_by_signal') return 'agent 进程被强制终止';
  if (code === 'AGENT_ERROR') return 'agent 没有正常结束';
  return 'agent 没有正常结束';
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
  for (const line of shown) {
    let cls = 'dl ctx';
    if (line.startsWith('diff --git ') || line.startsWith('index ') || line.startsWith('+++') || line.startsWith('---') || line.startsWith('\\')) cls = 'dl meta';
    else if (line.startsWith('@@')) cls = 'dl hunk';
    else if (line.startsWith('+')) cls = 'dl add';
    else if (line.startsWith('-')) cls = 'dl del';
    pre.appendChild(make('span', cls, line === '' ? ' ' : line));
  }
  if (lines.length > limit) {
    pre.appendChild(make('span', 'dl meta', `…（diff 较长，只显示前 ${limit} 行；完整内容请导出 patch）`));
  }
  return pre;
}

/**
 * Render a per-file diff / hash-manifest list into `listEl`.
 * Shared by the standalone run view and per-turn session boxes.
 */
function renderDiffFilesInto({ listEl, titleEl, noteEl, summary, patchText }) {
  const wc = summary?.workspaceChanged;
  const files = Array.isArray(wc?.files) ? wc.files : [];
  const text = typeof patchText === 'string' ? patchText : null;
  const isManifest = typeof text === 'string' && /^# BATON workspace patch manifest/m.test(text);
  const sections = text !== null && !isManifest ? parseDiffSections(text) : new Map();
  const manifest = text !== null && isManifest ? parseManifestSections(text) : new Map();

  if (titleEl) titleEl.textContent = files.length ? `改动的文件（${files.length}）` : '改动的文件';
  if (noteEl) {
    noteEl.hidden = false;
    if (files.length === 0 && text !== null) {
      noteEl.textContent = isManifest ? '非 git 目录：只记录文件清单与哈希（没有 unified diff）；这次没有改动文件。' : '没有改动文件。';
    } else if (isManifest) {
      noteEl.textContent = '这个目录不是 git 仓库：没有 unified diff，下面如实展示文件清单与哈希记录。';
    } else if (text !== null) {
      noteEl.textContent = 'diff 来自 git（unified diff）；按文件折叠，可展开查看，也可以导出 patch。';
    } else if (patchText === null) {
      noteEl.textContent = '正在读取 patch…';
      noteEl.hidden = true;
    } else {
      noteEl.textContent = '';
      noteEl.hidden = true;
    }
  }
  listEl.replaceChildren();

  if (files.length === 0) {
    if (text === null) listEl.appendChild(make('li', 'muted small', '没有改动文件。'));
    return;
  }

  for (const file of files) {
    const li = make('li', 'diff-file');
    const head = make('div', 'diff-file-head');
    head.appendChild(make('span', `badge ${file.change ?? 'modified'}`, CHANGE_LABELS[file.change] ?? '改动'));
    const pathEl = make('span', 'diff-path', file.path || '');
    pathEl.title = file.path || '';
    head.appendChild(pathEl);

    if (isManifest) {
      const entry = manifest.get(normalizeDiffPath(file.path)) ?? null;
      const change = entry?.change ?? file.change;
      if (change && change !== file.change) {
        head.firstChild.textContent = CHANGE_LABELS[change] ?? '改动';
        head.firstChild.className = `badge ${change}`;
      }
      head.appendChild(make('span', 'diff-stats', '非 git · 哈希清单'));
      li.appendChild(head);
      const before = entry?.before ?? file.sha256Before ?? null;
      const after = entry?.after ?? file.sha256After ?? null;
      const details = make('details', 'diff-details');
      details.appendChild(make('summary', 'diff-summary', '查看哈希记录'));
      const lines = [
        `路径：${file.path}`,
        `变更：${CHANGE_LABELS[change] ?? change ?? '未知'}`,
        `改动前 sha256：${before ?? '（不存在）'}`,
        `改动后 sha256：${after ?? '（不存在）'}`,
      ];
      details.appendChild(make('pre', 'diff-pre', lines.join('\n')));
      li.appendChild(details);
    } else {
      const section = sections.get(normalizeDiffPath(file.path)) ?? null;
      const stats = section ? diffStats(section.text) : null;
      if (stats) {
        head.appendChild(make('span', 'diff-stats', stats.binary ? '二进制' : `+${stats.added} −${stats.removed}`));
      } else if (text === null) {
        head.appendChild(make('span', 'diff-stats', '读取中…'));
      }
      li.appendChild(head);
      if (section) {
        const details = make('details', 'diff-details');
        const summaryLabel = stats?.binary
          ? '展开 diff（二进制文件）'
          : stats
            ? `展开 diff（+${stats.added} −${stats.removed}）`
            : '展开 diff';
        details.appendChild(make('summary', 'diff-summary', summaryLabel));
        details.appendChild(renderDiffPre(section.text));
        li.appendChild(details);
      }
    }
    listEl.appendChild(li);
  }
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
  renderProjectTree();
  if (fallback) {
    state.runMeta.goal = fallback.goal ?? '';
    state.runMeta.dir = fallback.dir ?? '';
  }
  if (!initial) {
    setBackTarget(fromUnassigned || state.view === 'unassigned' ? 'unassigned' : 'project');
  }
  els.runGoal.textContent = state.runMeta.goal || '载入中…';
  els.runMeta.textContent = state.runMeta.dir ? `目录：${state.runMeta.dir}` : '';
  els.runMeta.title = state.runMeta.dir || '';
  setStatus('进行中', 'running');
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
    els.runGoal.textContent = fallback?.goal || '找不到这个任务';
    els.runMeta.textContent = fallback?.dir ? `目录：${fallback.dir}` : '';
    setStatus('未完成', 'err');
    els.result.hidden = false;
    els.result.className = 'card result err';
    els.resultTitle.textContent = '找不到这个任务';
    els.resultReason.hidden = false;
    els.resultReason.textContent = '这个任务记录可能已被删除，或者本地服务里的数据目录换了。下一步：返回列表重新选择。';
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
    setStatus('进行中', 'running');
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
    if (!state.lastSummary) setStatus('重新连接中…', 'running');
  };
}

function handleLiveEvent(ev) {
  if (!ev || typeof ev !== 'object') return;
  if (ev.type === 'run.started' || ev.type === 'run.queued' || ev.type === 'agent.launched') {
    if (!state.lastSummary) setStatus('进行中', 'running');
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
      text = '没能启动 agent 进程（本机可能没有找到或无法运行 Claude Code）。下一步：确认 Claude Code 已安装并登录后，再新建会话。';
    } else if (code === 'ADAPTER_ERROR') {
      text = 'agent 的输出没能解析，任务已停下。它的输出和已产生的改动都留在下面。';
    } else if (code === 'AGENT_ERROR' && reason === 'nonzero_exit') {
      text = `agent 运行失败（退出码 ${summary.exitCode ?? err.exitCode ?? '无'}）。它的输出和已产生的改动都留在下面。`;
    } else if (code === 'AGENT_ERROR' && reason === 'agent_error') {
      text = 'agent 报告本次运行出错而结束。它的输出和已产生的改动都留在下面。';
    } else if (code === 'AGENT_ERROR' && reason === 'killed_by_signal') {
      text = 'agent 进程被强制终止了。它的输出和已产生的改动都留在下面。';
    } else if (code === 'INTERNAL_ERROR') {
      text = '壳在收尾时出了点问题。它的输出和已产生的改动都留在下面。';
    } else {
      text = '任务没有完成。它的输出和已产生的改动都留在下面。';
    }
    return { text, tech: typeof err.message === 'string' && err.message ? err.message : '' };
  }
  if (summary.status === 'cancelled') {
    return { text: '你停止了任务，已产生的改动和输出都保留着。', tech: '' };
  }
  if (summary.status === 'incomplete') {
    return { text: '这条记录没有走到终态（可能本地服务被关闭或被中断了）。已产生的输出和改动保留着。', tech: '' };
  }
  if (summary.status === 'budget_exceeded') {
    return { text: '旧原型任务因旧版上限停止。', tech: '' };
  }
  return { text: '', tech: '' };
}

function buildResultMeta(summary, { legacy = false } = {}) {
  const parts = [];
  if (summary.goal) parts.push(`目标：${clip(summary.goal, 42)}`);
  if (legacy) {
    if (summary.provider?.name) parts.push(`模型服务：${summary.provider.name}`);
    parts.push('来源：旧原型');
  } else {
    const agent = agentById(summary.agent?.id);
    const name = agent?.displayName || summary.agent?.id || '—';
    const version = summary.agent?.version ? ` ${summary.agent.version}` : '';
    parts.push(`agent：${name}${version}`);
    parts.push(`权限档：${permissionLabel(summary.agent?.id, summary.agent?.permission)}`);
  }
  parts.push(`耗时：${formatDuration(summary.durationMs)}`);
  parts.push(`exit code：${summary.exitCode !== null && summary.exitCode !== undefined ? summary.exitCode : '—'}`);
  if (summary.clockAnomaly) parts.push('（本机时间有回拨，耗时按 0 计）');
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
      ? `agent 在项目目录外有改动/改了 git（仅记录，不拦截）：${paths.join('、')}`
      : 'agent 在项目目录外有改动/改了 git（仅记录，不拦截）',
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
    listEl.appendChild(make('li', 'muted small', 'agent 这次没有运行命令（或没有命令输出）。'));
    return;
  }
  for (const cmd of list) {
    const li = make('li', 'command-item');
    const head = make('div', 'command-head');
    const cmdText = cmd.command || cmd.summary || '(命令)';
    const code = make('code', 'command-text', cmdText);
    code.title = cmdText;
    head.appendChild(code);
    if (cmd.description) head.appendChild(make('span', 'command-desc', clip(cmd.description, 80)));
    const chips = make('span', 'command-chips');
    if (typeof cmd.exitCode === 'number') {
      chips.appendChild(make('span', `chip ${cmd.exitCode === 0 ? 'ok' : 'err'}`, `退出码 ${cmd.exitCode}`));
    } else if (cmd.ok === false) {
      chips.appendChild(make('span', 'chip warn', '未成功'));
    } else {
      chips.appendChild(make('span', 'chip', '退出码未知'));
    }
    head.appendChild(chips);
    li.appendChild(head);

    const output = typeof cmd.output === 'string' ? cmd.output : '';
    const omitted = cmd.truncated && typeof cmd.truncated.omittedBytes === 'number' ? cmd.truncated.omittedBytes : 0;
    const details = make('details', 'command-details');
    if (typeof cmd.exitCode === 'number' && cmd.exitCode !== 0) details.open = true;
    details.appendChild(make('summary', 'command-summary', output ? '查看输出' : '查看输出（没有输出）'));
    details.appendChild(make('pre', 'command-output', output || '（没有输出）'));
    if (omitted > 0) {
      details.appendChild(make('p', 'trunc-note', `输出较长，已截断显示（省略约 ${formatBytes(omitted)}）。`));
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
  els.resultTitle.textContent = RESULT_TITLES[summary.status] ?? '未完成';

  const info = resultReason(summary);
  els.resultReason.hidden = !info.text;
  els.resultReason.textContent = info.text;
  els.errorDetail.hidden = !info.tech;
  if (!info.tech) els.errorDetail.open = false;
  els.errorDetailText.textContent = info.tech;

  els.resultMeta.textContent = buildResultMeta(summary);
  els.resultMeta.title = summary.goal ? `目标：${summary.goal}` : '';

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
  els.resultTitle.textContent = `旧原型任务 · ${statusLabel(summary.status)}`;

  els.resultReason.hidden = false;
  els.resultReason.textContent = '这是旧原型留下的任务记录，只读展示基本信息；旧版事件格式不再解析时间线和命令输出。';
  const errMsg = summary.error && typeof summary.error.message === 'string' ? summary.error.message : '';
  els.errorDetail.hidden = !errMsg;
  if (!errMsg) els.errorDetail.open = false;
  els.errorDetailText.textContent = errMsg;

  els.resultMeta.textContent = buildResultMeta(summary, { legacy: true });
  els.resultMeta.title = summary.goal ? `目标：${summary.goal}` : '';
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
    els.diffTitle.textContent = `改动的文件（${files.length}）`;
    els.diffNote.hidden = false;
    els.diffNote.textContent = '旧原型记录：只显示改动的文件清单，不展示 diff 内容。';
    els.diffFiles.replaceChildren();
    for (const f of files) {
      const li = make('li', 'diff-file');
      const head = make('div', 'diff-file-head');
      head.appendChild(make('span', `badge ${f.change ?? 'modified'}`, CHANGE_LABELS[f.change] ?? '改动'));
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
    els.diffNote.textContent = patch.status === 'missing' ? '没有找到可展示的 patch 文件；下面只列出改动的文件。' : '读取 patch 失败；下面只列出改动的文件。';
  }
  renderDiffFilesInto({ listEl: els.diffFiles, titleEl: els.diffTitle, noteEl: null, summary, patchText });
  if (patchText === null && patchState === 'loading' && els.diffNote.textContent === '') {
    els.diffNote.hidden = false;
    els.diffNote.textContent = '正在读取 patch…';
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

function triggerDownload(text, filename) {
  try {
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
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
  if (result.status === 409) return '任务还没结束，暂时不能记录这个操作。';
  if (result.status === 404) return '找不到这个任务的操作日志。';
  if (result.status === 0) return '没能连上本地服务。';
  return '本地服务没有接受这个操作。';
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
    const label = ACTION_LABELS[record.type] ?? '操作';
    let detail = '';
    if (record.type === 'export_patch') {
      const count = Array.isArray(record.payload?.files) ? record.payload.files.length : 0;
      detail = `（${count} 个文件）`;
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
    setActionNote('没有可导出的 patch 文件。');
    return;
  }
  const record = await recordAction(runId, 'export_patch');
  if (record.ok) {
    setActionNote('patch 已导出，并记录到操作记录。');
  } else {
    setActionNote('patch 已导出，但操作记录没有写入：' + actionErrorText(record));
  }
  if (state.currentRunId === runId) {
    if (state.lastSummary && state.lastSummary.runId === runId) renderDiff(state.lastSummary);
    await loadActions(runId);
  }
  triggerDownload(patch.text, `baton-${runId}.patch`);
}

async function copyPatch(runId) {
  const patch = await getPatchText(runId);
  if (!patch.ok) {
    setActionNote('没有可复制的 patch 内容。');
    return;
  }
  const copied = await copyToClipboard(patch.text);
  setActionNote(copied ? 'patch 内容已复制到剪贴板。' : '复制失败，请改用「导出 patch」下载。');
}

async function markDone(runId) {
  const record = await recordAction(runId, 'mark_done');
  if (record.ok) setActionNote('已标记完成，并记录到操作记录。');
  else setActionNote('没能标记完成：' + actionErrorText(record));
  await loadActions(runId);
}

function retrySameGoal(summary) {
  const project = summary.projectId ? state.projects.find((p) => p.id === summary.projectId) : null;
  if (!project) {
    setActionNote('这个任务没有对应到已添加的项目，请先在左侧添加项目目录，再新建会话。');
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

function makeResultButton(label, handler, { primary = false } = {}) {
  const btn = make('button', primary ? 'primary' : 'secondary', label);
  btn.type = 'button';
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
    els.resultActions.appendChild(makeResultButton('导出 patch', () => exportPatch(runId), { primary: true }));
    els.resultActions.appendChild(makeResultButton('复制 patch', () => copyPatch(runId)));
  }
  if (terminal) {
    els.resultActions.appendChild(makeResultButton('标记完成', () => markDone(runId), { primary: !hasPatch }));
  }
  if (canRetry) {
    els.resultActions.appendChild(makeResultButton('用同样目标新建会话', async () => retrySameGoal(summary)));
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
  els.stopBtn.textContent = '停止';
  setStatus(statusLabel(summary.status), statusTone(summary.status));

  if (summary.legacy) {
    renderLegacyRun(summary);
    refreshAfterTerminal();
    return;
  }

  if (!els.timeline.children.length) {
    els.timelineEmpty.hidden = false;
    els.timelineEmpty.textContent = '这次没有过程记录。';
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
  els.stopBtn.textContent = '正在停止…';
  const result = await apiJson(`/api/runs/${runId}/cancel`, { method: 'POST', body: {} });
  if (result.status === 0) {
    els.stopBtn.disabled = false;
    els.stopBtn.textContent = '停止';
    setStatus('停止失败，请重试', 'err');
    return;
  }
  if (result.status === 202) {
    els.stopBtn.textContent = '正在停止…';
    setStatus('正在停止…', 'running');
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
    setStatus('已结束', 'muted');
    return;
  }
  els.stopBtn.disabled = false;
  els.stopBtn.textContent = '停止';
  setStatus('停止失败，请重试', 'err');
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

function renderSessionHeader() {
  const session = state.currentSession;
  if (!session) return;
  if (!state.editingTitle) {
    els.sessionTitleInput.value = session.title || '';
    els.sessionTitleInput.readOnly = true;
  }
  els.sessionTitleEdit.hidden = Boolean(state.editingTitle);
  els.sessionTitleSave.hidden = !state.editingTitle;
  els.sessionTitleCancel.hidden = !state.editingTitle;
  els.sessionTitleError.hidden = true;

  const parts = [];
  const dir = sessionProjectDir(session);
  if (dir) parts.push(`目录：${dir}`);
  parts.push(`agent：${agentName(session.agent)}`);
  parts.push(`权限档：${permissionLabel(session.agent, session.permission)}`);
  els.sessionMeta.textContent = parts.join(' · ');
  els.sessionMeta.title = dir;

  const status = session.running ? 'running' : session.lastStatus ?? 'queued';
  els.sessionStatus.textContent = statusLabel(status);
  els.sessionStatus.className = `status ${statusTone(status)}`;
  els.sessionTurnCount.textContent = `共 ${session.turnCount ?? session.turns?.length ?? 0} 轮`;
  els.sessionStopBtn.hidden = !session.activeRunId;
  updateSessionComposerState();
  updateActiveTurnDuration();
}

function updateSessionComposerState() {
  const session = state.currentSession;
  if (!session) return;
  const running = Boolean(session.running);
  const resumable = Boolean(session.resumable);
  els.turnSendBtn.disabled = running || !resumable || state.sendingTurn;
  els.turnGoal.disabled = running || state.sendingTurn;
  els.sessionStopBtn.hidden = !session.activeRunId;
  if (running) {
    els.turnHint.textContent = 'agent 正在运行中…可以先点「停止」，或等这一轮结束后继续聊。';
  } else if (!resumable) {
    els.turnHint.textContent = '首轮还没有成功（没有可续聊的 Claude 会话 id），暂时不能续聊；可以新建一个会话。';
  } else {
    els.turnHint.textContent = '发送后会以同一会话继续（沿用第一次的权限档）；历史从磁盘重放。';
  }
  if (els.turnError.hidden === false && !running) {
    // keep any visible error until the user edits / sends again
  }
}

function updateActiveTurnDuration() {
  const session = state.currentSession;
  if (!session || !session.running) return;
  const view = [...state.turnViews.values()].find((v) => v.active);
  if (!view) return;
  let base = view.startedAtMs;
  if (!base) {
    const now = Date.now();
    view.startedAtMs = now;
    base = now;
  }
  view.durEl.textContent = `已运行 ${formatClock(Date.now() - base)}`;
}

function ensureSessionElapsedTimer() {
  if (state.sessionElapsedTimer) return;
  state.sessionElapsedTimer = setInterval(() => {
    if (state.sessionToken && state.currentSession?.running) updateActiveTurnDuration();
  }, 1000);
}

function setTurnStatus(view, status, durationMs) {
  const label = status === 'running' || status === 'queued' ? '运行中' : statusLabel(status);
  view.statusEl.textContent = label;
  view.statusEl.className = `status ${statusTone(status)}`;
  view.article.dataset.status = status;
  if (typeof durationMs === 'number') {
    view.durEl.textContent = `耗时 ${formatDuration(durationMs)}`;
  }
}

function createTurnView(turn, index) {
  const turnIndex = Number.isInteger(turn.turnIndex) ? turn.turnIndex : index + 1;
  const article = make('article', 'card turn-card');
  article.dataset.runId = turn.runId;
  article.dataset.turnIndex = String(turnIndex);

  const head = make('header', 'turn-head');
  const title = make('h3', 'turn-title');
  const titleText = make('span', 'turn-title-text', `第 ${turnIndex} 轮`);
  const statusEl = make('span', 'status', statusLabel(turn.status));
  const durEl = make('span', 'turn-duration muted small');
  title.appendChild(titleText);
  title.appendChild(statusEl);
  title.appendChild(durEl);
  const rid = make('span', 'turn-run-id muted small', turn.runId);
  head.appendChild(title);
  head.appendChild(rid);
  article.appendChild(head);

  const userBox = make('div', 'turn-user-msg');
  userBox.appendChild(make('div', 'turn-user-label', '你'));
  const userText = make('div', 'user-text');
  userText.textContent = typeof turn.goal === 'string' ? turn.goal : '';
  userBox.appendChild(userText);
  article.appendChild(userBox);

  const tlWrap = make('div', 'turn-timeline-wrap');
  const timeline = make('ol', 'turn-timeline timeline');
  const empty = make('p', 'turn-timeline-empty muted small', '等待 agent 输出…');
  tlWrap.appendChild(timeline);
  tlWrap.appendChild(empty);
  article.appendChild(tlWrap);

  const result = make('div', 'turn-result');
  result.hidden = true;
  article.appendChild(result);

  const extras = make('div', 'turn-extras');
  const outside = make('p', 'outside-note', '');
  outside.hidden = true;
  extras.appendChild(outside);

  const diffDetails = make('details', 'turn-diff-box');
  diffDetails.hidden = true;
  const diffSummary = make('summary', 'turn-extra-summary', '文件改动');
  diffDetails.appendChild(diffSummary);
  const diffNote = make('p', 'sub-note', '');
  diffNote.hidden = true;
  diffDetails.appendChild(diffNote);
  const diffList = make('ul', 'file-list');
  diffDetails.appendChild(diffList);
  extras.appendChild(diffDetails);

  const cmdDetails = make('details', 'turn-commands-box');
  cmdDetails.hidden = true;
  const cmdSummary = make('summary', 'turn-extra-summary', 'agent 命令输出');
  cmdDetails.appendChild(cmdSummary);
  cmdDetails.appendChild(make('p', 'sub-note', '以下是 agent 自报的命令与输出，不是 BATON 的独立判定。'));
  const cmdList = make('ul', 'commands-list');
  cmdDetails.appendChild(cmdList);
  extras.appendChild(cmdDetails);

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
    statusEl,
    durEl,
    userText,
    timeline,
    timelineWrap: tlWrap,
    timelineEmpty: empty,
    result,
    outside,
    diffDetails,
    diffSummary,
    diffNote,
    diffList,
    cmdDetails,
    cmdSummary,
    cmdList,
    actions,
    actionNote,
    summary: null,
    finalized: false,
    active: turn.status === 'queued' || turn.status === 'running' || turn.active === true,
    source: null,
    startedAtMs: turn.startedAt ? Date.parse(turn.startedAt) : turn.createdAt ? Date.parse(turn.createdAt) : null,
    patchStatus: 'loading',
  };
  setTurnStatus(view, view.active ? 'running' : turn.status, view.active ? undefined : turn.durationMs ?? undefined);
  if (view.active) view.durEl.textContent = '正在运行…';
  return view;
}

function applyTurnEvent(view, ev) {
  if (!ev || typeof ev.type !== 'string') return;
  if (ev.type === 'run.queued' && ev.payload?.task?.goal && !view.userText.textContent) {
    view.userText.textContent = ev.payload.task.goal;
  }
  if ((ev.type === 'run.started' || ev.type === 'run.queued') && !view.startedAtMs) {
    const ts = Date.parse(ev.ts);
    if (!Number.isNaN(ts)) view.startedAtMs = ts;
  }
  if (ev.type === 'workspace.changed') {
    view.workspaceChanged = ev.payload ?? null;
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
  const entry = describeEvent(ev);
  if (entry) {
    view.timelineEmpty.hidden = true;
    appendTimelineItemTo(view.timeline, entry, { scrollWrap: state.sessionTurns });
  }
}

function renderTurnResult(view, summary) {
  const result = view.result;
  result.replaceChildren();
  result.hidden = false;
  const tone = summary.status === 'succeeded' ? 'ok' : summary.status === 'failed' ? 'err' : summary.status === 'cancelled' ? 'muted' : 'warn';
  result.className = `turn-result ${tone}`;
  const statusText = RESULT_TITLES[summary.status] ?? statusLabel(summary.status);
  result.appendChild(make('h4', 'turn-result-title', `本轮结果：${statusText}`));

  const info = resultReason(summary);
  if (info.text) result.appendChild(make('p', 'turn-result-reason', info.text));

  const metaParts = [];
  metaParts.push(`agent：${agentName(summary.agent?.id)}${summary.agent?.version ? ` ${summary.agent.version}` : ''}`);
  metaParts.push(`权限档：${permissionLabel(summary.agent?.id, summary.agent?.permission)}`);
  metaParts.push(`耗时：${formatDuration(summary.durationMs)}`);
  metaParts.push(`exit code：${summary.exitCode !== null && summary.exitCode !== undefined ? summary.exitCode : '—'}`);
  if (summary.clockAnomaly) metaParts.push('（本机时间有回拨，耗时按 0 计）');
  result.appendChild(make('p', 'turn-result-meta muted small', metaParts.join(' · ')));

  if (info.tech) {
    const details = make('details', 'tech-detail');
    details.appendChild(make('summary', 'tl-summary', '技术详情'));
    details.appendChild(make('pre', 'tl-pre', info.tech));
    result.appendChild(details);
  }

  if (typeof summary.finalText === 'string' && summary.finalText.trim() !== '') {
    result.appendChild(make('h5', 'turn-result-subtitle', 'agent 的回复'));
    const body = make('div', 'turn-result-text md-body');
    setMarkdown(body, summary.finalText);
    result.appendChild(body);
  }
}

function renderTurnExtras(view, summary) {
  // outside_changed fact line
  const outsideInfo = outsidePathsText(summary);
  if (outsideInfo) {
    view.outside.textContent = outsideInfo.text;
    view.outside.title = outsideInfo.title;
    view.outside.dataset.git = outsideInfo.gitChanged ? '1' : '0';
    view.outside.hidden = false;
  }

  // commands
  const commands = Array.isArray(summary.commands) ? summary.commands : [];
  if (commands.length > 0) {
    view.cmdDetails.hidden = false;
    view.cmdSummary.textContent = `agent 命令 / 测试输出（${commands.length}）`;
    renderCommandsInto(view.cmdList, commands);
  } else {
    view.cmdDetails.hidden = true;
  }

  // diff
  const wc = summary.workspaceChanged;
  if (wc) {
    view.diffDetails.hidden = false;
    view.diffSummary.textContent = `文件改动（${Array.isArray(wc.files) ? wc.files.length : 0} 个）`;
    view.diffDetails.open = false;
    const patch = state.sessionPatches.get(view.runId);
    const patchText = patch && patch.status === 'ok' ? patch.text : null;
    renderDiffFilesInto({
      listEl: view.diffList,
      titleEl: null,
      noteEl: view.diffNote,
      summary,
      patchText,
    });
    if (patchText === null) {
      if (patch && (patch.status === 'missing' || patch.status === 'error')) {
        view.diffNote.hidden = false;
        view.diffNote.textContent =
          patch.status === 'missing' ? '没有找到可展示的 patch 文件；下面只列出改动的文件。' : '读取 patch 失败；下面只列出改动的文件。';
      } else {
        view.diffNote.hidden = true;
        view.diffNote.textContent = '';
      }
    }
  } else {
    view.diffDetails.hidden = true;
  }

  // actions
  const terminal = ACTIONABLE_STATUSES.has(summary.status);
  view.actions.replaceChildren();
  view.actions.hidden = true;
  view.actionNote.hidden = true;
  if (terminal) {
    if (wc) {
      const exportBtn = make('button', 'secondary small-btn', '导出 patch');
      exportBtn.type = 'button';
      exportBtn.addEventListener('click', () => exportTurnPatch(view, summary));
      const copyBtn = make('button', 'secondary small-btn', '复制 patch');
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', () => copyTurnPatch(view));
      view.actions.appendChild(exportBtn);
      view.actions.appendChild(copyBtn);
      view.actions.hidden = false;
    }
  }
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
    view.actionNote.textContent = '没有可导出的 patch 文件。';
    view.actionNote.hidden = false;
    return;
  }
  const record = await recordAction(view.runId, 'export_patch');
  view.actionNote.textContent = record.ok
    ? 'patch 已导出，并记录到操作记录。'
    : 'patch 已导出，但操作记录没有写入：' + actionErrorText(record);
  view.actionNote.hidden = false;
  triggerDownload(patch.text, `baton-${view.runId}.patch`);
}

async function copyTurnPatch(view) {
  let patch = state.sessionPatches.get(view.runId);
  if (!patch || patch.status !== 'ok') {
    const result = await requestPatch(view.runId);
    patch = result.ok ? { status: 'ok', text: result.text } : { status: result.status, text: null };
    state.sessionPatches.set(view.runId, patch);
  }
  if (!patch || patch.status !== 'ok') {
    view.actionNote.textContent = '没有可复制的 patch 内容。';
    view.actionNote.hidden = false;
    return;
  }
  const copied = await copyToClipboard(patch.text);
  view.actionNote.textContent = copied ? 'patch 内容已复制到剪贴板。' : '复制失败，请改用「导出 patch」下载。';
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

function finalizeTurnView(view, summary, { live = false } = {}) {
  view.summary = summary;
  view.finalized = true;
  view.active = false;
  setTurnStatus(view, summary.status, summary.durationMs);
  if (typeof summary.goal === 'string' && summary.goal !== '') view.userText.textContent = summary.goal;
  if (!view.timeline.children.length) {
    view.timelineEmpty.hidden = false;
    view.timelineEmpty.textContent = '这一轮没有过程记录。';
  } else {
    view.timelineEmpty.hidden = true;
  }
  renderTurnResult(view, summary);
  renderTurnExtras(view, summary);
  if (summary.workspaceChanged) loadTurnPatch(view, summary);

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
    renderSessionHeader();
    scheduleSidebarRefresh(true);
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        try {
          view.result.scrollIntoView({ block: 'nearest' });
        } catch {
          /* ignore */
        }
      });
    }
  }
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
    view.timelineEmpty.textContent = '没能读取这一轮的运行记录（本地服务不可用）。';
    return;
  }
  if (!res.ok) {
    view.timelineEmpty.hidden = false;
    view.timelineEmpty.textContent = '找不到这一轮的运行记录（可能已被删除）。';
    setTurnStatus(view, 'missing');
    return;
  }
  const text = await res.text();
  if (token !== state.sessionToken) return;
  const { events, summary } = parseSseText(text);
  for (const ev of events) applyTurnEvent(view, ev);
  if (summary) {
    finalizeTurnView(view, summary);
  } else if (events.length === 0) {
    view.timelineEmpty.hidden = false;
    view.timelineEmpty.textContent = '这一轮没有过程记录。';
  } else if (!view.finalized) {
    view.timelineEmpty.hidden = true;
  }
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
    applyTurnEvent(view, ev);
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
    if (!view.finalized) {
      view.statusEl.textContent = '重新连接中…';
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
  state.selectedSessionId = sessionId;
  state.unassignedActive = false;
  renderProjectTree();
  setBackTarget('project');
  els.sessionTitleInput.value = '载入中…';
  els.sessionTitleInput.readOnly = true;
  els.sessionTitleEdit.hidden = true;
  els.sessionTitleSave.hidden = true;
  els.sessionTitleCancel.hidden = true;
  els.sessionTitleError.hidden = true;
  els.sessionMeta.textContent = '';
  els.sessionStatus.textContent = '载入中';
  els.sessionStatus.className = 'status';
  els.sessionTurnCount.textContent = '';
  els.sessionStopBtn.hidden = true;
  els.turnError.hidden = true;
  els.turnError.textContent = '';
  els.turnGoal.value = '';
  els.sessionTurns.replaceChildren();
  els.sessionTurns.appendChild(make('p', 'muted small', '正在读取会话…'));
  setView('session');
  try {
    history.replaceState(null, '', `#session/${sessionId}`);
  } catch {
    /* ignore */
  }

  const data = await getJson(`/api/sessions/${encodeURIComponent(sessionId)}`);
  if (token !== state.sessionToken || state.selectedSessionId !== sessionId) return;
  if (!data || !Array.isArray(data.turns)) {
    els.sessionTitleInput.value = '找不到这个会话';
    els.sessionMeta.textContent = '会话记录可能被删除，或本地服务的数据目录换过了。';
    els.sessionTurns.replaceChildren(make('p', 'muted small', '找不到这个会话。下一步：返回项目重新选择。'));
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

  els.sessionTurns.replaceChildren();
  if (data.turns.length === 0) {
    els.sessionTurns.appendChild(make('p', 'muted small', '这个会话还没有轮次。'));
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
      if (view.durEl.textContent === '耗时 —' || view.durEl.textContent === '') view.durEl.textContent = '正在运行…';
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
  els.sessionTurns.scrollTop = els.sessionTurns.scrollHeight;
  updateSessionComposerState();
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
  els.sessionTitleInput.readOnly = false;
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
    els.sessionTitleError.textContent = '标题不能为空。';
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
    if (result.status === 404) els.sessionTitleError.textContent = '找不到这个会话，标题没有保存。';
    else if (result.status === 400) els.sessionTitleError.textContent = '标题太长或格式不对（不能为空，最多 200 字）。';
    else els.sessionTitleError.textContent = '没能保存标题。下一步：确认本地服务正常后重试。';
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
  els.sessionStopBtn.disabled = true;
  els.sessionStopBtn.textContent = '正在停止…';
  const result = await apiJson(`/api/runs/${encodeURIComponent(runId)}/cancel`, { method: 'POST', body: {} });
  els.sessionStopBtn.disabled = false;
  els.sessionStopBtn.textContent = '停止';
  if (result.status === 0) {
    setTurnError('没能连上本地服务，停止失败。下一步：确认 BATON 还开着后重试。');
    return;
  }
  if (result.status === 202) {
    els.sessionStopBtn.textContent = '正在停止…';
    els.sessionStatus.textContent = '正在停止…';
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
    setTurnError('找不到正在运行的这一轮（可能已经结束）。');
    els.sessionStopBtn.hidden = true;
    return;
  }
  if (result.status === 409) {
    els.sessionStopBtn.hidden = true;
    return;
  }
  setTurnError('停止失败，请重试。');
}

function setTurnError(message, action = null) {
  els.turnError.replaceChildren();
  if (!message) {
    els.turnError.hidden = true;
    return;
  }
  els.turnError.appendChild(document.createTextNode(message));
  if (action && typeof action.onClick === 'function') {
    els.turnError.appendChild(document.createTextNode(' '));
    const btn = make('button', 'inline-action', action.label);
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
      message: '这个项目已经有会话在运行（同一个项目目录同一时刻只能跑一轮）。下一步：打开正在运行的会话，或等它结束后再继续。',
      activeSessionId: typeof data.activeSessionId === 'string' ? data.activeSessionId : null,
      activeRunId: typeof data.activeRunId === 'string' ? data.activeRunId : null,
    };
  }
  if (result.status === 409 && code === 'SESSION_NOT_RESUMABLE') {
    return { message: '这个会话还不能续聊：第一轮还没有成功，或没有 Claude 会话 id。下一步：等首轮成功后再试，或新建会话。' };
  }
  if (result.status === 404) {
    return { message: '找不到这个会话或项目（记录可能被删除）。下一步：返回项目列表重新选择。' };
  }
  if (result.status === 400) {
    return { message: '续聊请求不合法（例如目标为空）。下一步：写一句话再发送。' };
  }
  if (result.status >= 500) {
    return { message: '本地服务出错了。下一步：查看启动窗口里的信息后重试。' };
  }
  return { message: '没能发送这一轮。下一步：检查本地服务后重试。' };
}

async function submitTurn(event) {
  event.preventDefault();
  if (state.sendingTurn) return;
  const session = state.currentSession;
  if (!session) return;
  if (session.running) {
    setTurnError('agent 正在运行中，等这一轮结束或先停止再发送。');
    return;
  }
  if (!session.resumable) {
    setTurnError('这个会话还不能续聊：第一轮还没有成功（没有 Claude 会话 id）。');
    return;
  }
  const goal = els.turnGoal.value.trim();
  if (!goal) {
    setTurnError('先写下要接着说什么。下一步：输入一句话再点「发送」。');
    els.turnGoal.focus();
    return;
  }
  setTurnError('');
  state.sendingTurn = true;
  els.turnSendBtn.disabled = true;
  els.turnGoal.disabled = true;
  const token = state.sessionToken;
  const result = await apiJson(`/api/sessions/${encodeURIComponent(session.id)}/turns`, {
    method: 'POST',
    body: { goal },
  });
  state.sendingTurn = false;
  if (token !== state.sessionToken || state.currentSession !== session) return;
  if (result.status === 0) {
    setTurnError('没能连上本地服务。下一步：确认 BATON 还开着，然后重试。');
    updateSessionComposerState();
    return;
  }
  if (!result.ok) {
    const info = mapTurnError(result);
    setTurnError(
      info.message,
      info.activeSessionId && info.activeSessionId !== session.id
        ? { label: '打开正在运行的会话', onClick: () => openSession(info.activeSessionId) }
        : info.activeRunId && info.activeRunId !== session.activeRunId
          ? { label: '打开正在运行的任务', onClick: () => openRun(info.activeRunId, null, { fromUnassigned: false }) }
          : null,
    );
    updateSessionComposerState();
    return;
  }

  const runId = result.data?.runId;
  const turnIndex = Number.isInteger(result.data?.turnIndex) ? result.data.turnIndex : session.turns.length + 1;
  if (typeof runId !== 'string' || !runId) {
    setTurnError('本地服务没有返回这一轮的编号。下一步：刷新页面后重试。');
    updateSessionComposerState();
    return;
  }
  els.turnGoal.value = '';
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

  const view = createTurnView(turn, session.turns.length - 1);
  view.active = true;
  view.startedAtMs = Date.now();
  view.durEl.textContent = '正在运行…';
  state.turnViews.set(runId, view);
  els.sessionTurns.appendChild(view.article);
  els.sessionTurns.scrollTop = els.sessionTurns.scrollHeight;
  ensureSessionElapsedTimer();
  connectTurnSse(view, token);
  renderSessionHeader();
  scheduleSidebarRefresh(true);
}

/* ---------- wiring ---------- */

function wire() {
  els.addToggle.addEventListener('click', () => {
    openAddProjectForm(els.addForm.hidden);
  });
  els.emptyAddProject.addEventListener('click', () => openAddProjectForm(true));
  els.addProjectCancel.addEventListener('click', () => openAddProjectForm(false));
  els.addForm.addEventListener('submit', submitAddProject);
  els.unassignedBtn.addEventListener('click', showUnassigned);

  els.overviewNewSessionBtn.addEventListener('click', () => startNewSession(''));
  els.backFromNew.addEventListener('click', () => {
    if (currentProject()) selectProject(state.selectedProjectId, { toggle: false });
    else showUnassigned();
  });
  els.backFromRun.addEventListener('click', backFromRun);
  els.backFromSession.addEventListener('click', backFromSession);

  els.runForm.addEventListener('submit', submitRun);
  els.stopBtn.addEventListener('click', stopRun);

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
  });

  els.newProjectDir.addEventListener('input', () => {
    els.newProjectDir.title = els.newProjectDir.value.trim();
  });
  els.newProjectName.addEventListener('input', () => {
    els.newProjectName.title = els.newProjectName.value.trim();
  });
  els.goal.addEventListener('input', () => {
    clearFormError();
  });

  renderSampleChips(els.goalSamples, (goal) => {
    els.goal.value = goal;
    els.goal.focus();
    clearFormError();
  });

  // Markdown copy buttons (delegated, works for live + replayed content).
  document.addEventListener('click', async (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const btn = target.closest('[data-md-copy]');
    if (!btn) return;
    const block = btn.closest('.md-code-block');
    const codeEl = block?.querySelector('pre code');
    if (!codeEl) return;
    const text = codeEl.textContent ?? '';
    const ok = await copyToClipboard(text);
    const previous = btn.textContent;
    btn.textContent = ok ? '已复制' : '复制失败';
    setTimeout(() => {
      btn.textContent = previous || '复制';
    }, 1400);
  });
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
  await Promise.all([loadAgents(), loadProjects()]);
  await loadUnassigned({ showView: false });
  startSidebarPolling();

  const hash = location.hash.replace(/^#/, '');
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
  await pickInitialProject();
}

init();
