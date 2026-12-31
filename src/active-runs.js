/**
 * Active run visibility registry (issue #8 slice 1 — sidebar "Running" section).
 *
 * This is in-memory runtime metadata only: no persistence, no new event types,
 * no change to sessions.json / events.jsonl. The runner feeds it the
 * already-existing v1 event stream; the web server exposes read-only snapshots
 * over `GET /api/active-runs` and `GET /api/active-runs/events` (SSE).
 *
 * Snapshot row shape (whitelisted fields only — never goal text, directory
 * paths, raw commands, tool output, env values or provider handles):
 *   {
 *     runId, projectId, projectName, sessionId, sessionTitle,
 *     agentId, agentDisplayName, model, startedAt,
 *     lastActivity: { kind, summary, ts } | null
 *   }
 *
 * Rows are sorted by startedAt ascending (oldest run first); ties break by
 * runId so the order is stable across snapshots.
 */

export const ACTIVITY_SUMMARY_MAX = 80;
const NAME_MAX = 120;
const MODEL_MAX = 100;

function collapse(text) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Collapse whitespace and bound the text; never throws on odd input. */
export function clipText(text, max = ACTIVITY_SUMMARY_MAX) {
  const s = collapse(text);
  if (s.length <= max) return s;
  return `${s.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function cleanString(value, max) {
  if (typeof value !== 'string') return null;
  const s = collapse(value);
  if (s === '') return null;
  return s.length <= max ? s : s.slice(0, max);
}

function cleanActivity(activity) {
  if (!activity || typeof activity !== 'object') return null;
  const kind = cleanString(activity.kind, 32) ?? 'working';
  const summary = clipText(activity.summary || 'Working…', ACTIVITY_SUMMARY_MAX) || 'Working…';
  const ts = typeof activity.ts === 'string' && activity.ts ? activity.ts : null;
  return ts ? { kind, summary, ts } : { kind, summary };
}

const TOOL_READ_NAMES = new Set(['Read', 'read', 'read_file', 'View', 'view', 'NotebookRead']);
const TOOL_SEARCH_NAMES = new Set(['Glob', 'Grep', 'LS', 'Search', 'WebSearch', 'WebFetch', 'search', 'glob', 'grep']);
const TOOL_COMMAND_NAMES = new Set(['Bash', 'PowerShell', 'bash', 'shell', 'exec', 'command', 'exec_command']);

/**
 * Turn the latest event into a short, human-readable one-liner for the
 * Running row. Deliberately generic for commands / file tools / raw output so
 * raw tool commands, file paths and streams never leak into the sidebar.
 *
 * @param {{type?: string, payload?: object}} event
 * @returns {{kind: string, summary: string} | null} null for terminal events
 */
export function summarizeActivity(event) {
  if (!event || typeof event !== 'object' || typeof event.type !== 'string') {
    return { kind: 'working', summary: 'Working…' };
  }
  const type = event.type;
  const payload = event.payload && typeof event.payload === 'object' ? event.payload : {};

  if (type === 'run.finished' || type === 'run.failed' || type === 'run.cancelled') return null;

  switch (type) {
    case 'run.started':
      return { kind: 'starting', summary: 'Starting…' };
    case 'agent.launched':
      return { kind: 'starting', summary: 'Starting agent…' };
    case 'agent.session':
      return { kind: 'connecting', summary: 'Connecting to agent…' };
    case 'user.message':
      return { kind: 'message', summary: 'Reading your message…' };
    case 'workspace.changed':
    case 'workspace.outside_changed':
      return { kind: 'finishing', summary: 'Wrapping up…' };
    case 'run.queued':
      return null;
    case 'agent.activity':
      break;
    default:
      return { kind: 'working', summary: 'Working…' };
  }

  const kind = typeof payload.kind === 'string' && payload.kind ? payload.kind : 'raw';
  const detail = payload.detail && typeof payload.detail === 'object' ? payload.detail : {};
  switch (kind) {
    case 'thinking':
      return { kind: 'thinking', summary: 'Thinking…' };
    case 'message': {
      const text = clipText(payload.summary || detail.text || '', ACTIVITY_SUMMARY_MAX);
      return { kind: 'message', summary: text || 'Responding…' };
    }
    case 'command':
      return { kind: 'command', summary: 'Running command…' };
    case 'file_edit':
      return { kind: 'file_edit', summary: 'Writing file…' };
    case 'tool_use': {
      const name =
        (typeof detail.tool === 'string' && detail.tool) ||
        (typeof detail.name === 'string' && detail.name) ||
        '';
      const toolClass = typeof detail.toolClass === 'string' ? detail.toolClass : '';
      if (toolClass === 'command' || TOOL_COMMAND_NAMES.has(name)) return { kind: 'command', summary: 'Running command…' };
      if (toolClass === 'file_edit') return { kind: 'file_edit', summary: 'Writing file…' };
      if (toolClass === 'subagent') return { kind: 'subagent', summary: 'Running subagent…' };
      if (TOOL_READ_NAMES.has(name)) return { kind: 'reading', summary: 'Reading file…' };
      if (TOOL_SEARCH_NAMES.has(name)) return { kind: 'searching', summary: 'Searching files…' };
      return { kind: 'tool', summary: 'Using tool…' };
    }
    case 'tool_result':
      return { kind: 'tool_result', summary: 'Reviewing tool output…' };
    case 'subagent':
      return { kind: 'subagent', summary: 'Running subagent…' };
    case 'status':
      return { kind: 'finishing', summary: 'Wrapping up…' };
    case 'question':
    case 'approval':
      return { kind: 'waiting', summary: 'Waiting for your input…' };
    case 'raw':
      return { kind: 'working', summary: 'Working…' };
    default:
      return { kind: 'working', summary: 'Working…' };
  }
}

function compareEntries(a, b) {
  const ta = typeof a.startedAt === 'string' ? a.startedAt : '';
  const tb = typeof b.startedAt === 'string' ? b.startedAt : '';
  if (ta !== tb) return ta < tb ? -1 : 1;
  return String(a.runId).localeCompare(String(b.runId));
}

/**
 * In-memory registry of currently running runs plus snapshot subscribers.
 * One registry instance is owned by a web server; runner tests can create
 * their own isolated instances.
 */
export function createActiveRunRegistry({ now = () => Date.now() } = {}) {
  /** @type {Map<string, object>} */
  const entries = new Map();
  /** @type {Set<(runs: object[]) => void>} */
  const listeners = new Set();

  const isoNow = () => new Date(now()).toISOString();

  function cloneEntry(entry) {
    const out = {
      runId: entry.runId,
      projectId: entry.projectId,
      projectName: entry.projectName,
      sessionId: entry.sessionId,
      sessionTitle: entry.sessionTitle,
      agentId: entry.agentId,
      agentDisplayName: entry.agentDisplayName,
      model: entry.model,
      startedAt: entry.startedAt,
      lastActivity: entry.lastActivity ? { ...entry.lastActivity } : null,
    };
    return out;
  }

  function snapshot() {
    return [...entries.values()].map(cloneEntry).sort(compareEntries);
  }

  function notify() {
    const snap = snapshot();
    for (const listener of [...listeners]) {
      try {
        listener(snap);
      } catch {
        /* a broken subscriber never affects the run or other subscribers */
      }
    }
  }

  function sameEntry(a, b) {
    if (!a || !b) return false;
    const fa = [
      a.runId,
      a.projectId,
      a.projectName,
      a.sessionId,
      a.sessionTitle,
      a.agentId,
      a.agentDisplayName,
      a.model,
      a.startedAt,
    ];
    const fb = [
      b.runId,
      b.projectId,
      b.projectName,
      b.sessionId,
      b.sessionTitle,
      b.agentId,
      b.agentDisplayName,
      b.model,
      b.startedAt,
    ];
    for (let i = 0; i < fa.length; i += 1) {
      if (fa[i] !== fb[i]) return false;
    }
    const aa = a.lastActivity;
    const ab = b.lastActivity;
    if (!aa && !ab) return true;
    if (!aa || !ab) return false;
    return aa.kind === ab.kind && aa.summary === ab.summary && aa.ts === ab.ts;
  }

  function start(info = {}) {
    const runId = cleanString(info.runId, 128);
    if (!runId) return null;
    const startedAt =
      typeof info.startedAt === 'string' && info.startedAt ? info.startedAt : isoNow();
    const entry = {
      runId,
      projectId: cleanString(info.projectId, 128),
      projectName: cleanString(info.projectName, NAME_MAX),
      sessionId: cleanString(info.sessionId, 128),
      sessionTitle: cleanString(info.sessionTitle, NAME_MAX),
      agentId: cleanString(info.agentId, 64),
      agentDisplayName: cleanString(info.agentDisplayName, 80),
      model: cleanString(info.model, MODEL_MAX),
      startedAt,
      lastActivity: cleanActivity(info.lastActivity),
    };
    entries.set(runId, entry);
    notify();
    return cloneEntry(entry);
  }

  const FIELD_LIMITS = {
    projectId: 128,
    projectName: NAME_MAX,
    sessionId: 128,
    sessionTitle: NAME_MAX,
    agentId: 64,
    agentDisplayName: 80,
  };

  function update(runId, patch = {}) {
    const current = entries.get(runId);
    if (!current) return null;
    const next = { ...current };
    for (const key of Object.keys(FIELD_LIMITS)) {
      if (patch[key] !== undefined) next[key] = cleanString(patch[key], FIELD_LIMITS[key]);
    }
    if (patch.model !== undefined) next.model = cleanString(patch.model, MODEL_MAX);
    if (patch.lastActivity !== undefined) next.lastActivity = cleanActivity(patch.lastActivity);
    if (!sameEntry(current, next)) {
      entries.set(runId, next);
      notify();
    }
    return cloneEntry(next);
  }

  function finish(runId) {
    const existed = entries.delete(runId);
    if (existed) notify();
    return existed;
  }

  function has(runId) {
    return entries.has(runId);
  }

  function get(runId) {
    const entry = entries.get(runId);
    return entry ? cloneEntry(entry) : null;
  }

  function updateSessionTitle(sessionId, title) {
    if (typeof sessionId !== 'string' || sessionId === '') return 0;
    const nextTitle = cleanString(title, NAME_MAX);
    let changed = 0;
    for (const [runId, entry] of entries) {
      if (entry.sessionId !== sessionId) continue;
      if (entry.sessionTitle === nextTitle) continue;
      entries.set(runId, { ...entry, sessionTitle: nextTitle });
      changed += 1;
    }
    if (changed > 0) notify();
    return changed;
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function listenerCount() {
    return listeners.size;
  }

  function clear() {
    if (entries.size === 0) return;
    entries.clear();
    notify();
  }

  return {
    start,
    update,
    finish,
    has,
    get,
    snapshot,
    updateSessionTitle,
    subscribe,
    listenerCount,
    clear,
    size: () => entries.size,
  };
}

/** Shared fallback registry for runner calls that do not pass one explicitly. */
export const defaultActiveRunRegistry = createActiveRunRegistry();
