/**
 * Pure model for the read-only Subagent view + Main <-> subagent breadcrumb
 * (issue #11, slice 5). No DOM, no network: shared by app.js and node:test.
 *
 * Two equivalent inputs are supported:
 *   - collectSubagents(turns): derives descriptors from the client step model
 *     (live SSE and history replay share this model, so both are identical).
 *   - extractSubagentsFromEvents(turns): derives descriptors directly from the
 *     LOOM event vocabulary (agent.activity kind:'subagent' + parentToolUseId /
 *     toolUseId + tool_result) for tests and fixtures.
 *
 * Both paths share label, status, duration, ordering and breadcrumb helpers.
 */

export const SUBAGENT_STATUS_LABELS = Object.freeze({
  running: 'Running',
  completed: 'Completed',
  failed: 'Failed',
  stopped: 'Stopped',
  incomplete: 'Incomplete',
});

export const SUBAGENT_STATUS_TONES = Object.freeze({
  running: 'running',
  completed: 'ok',
  failed: 'err',
  stopped: 'muted',
  incomplete: 'warn',
});

export const SUBAGENT_COPY = Object.freeze({
  notice:
    "Read-only subagent view. This subagent ran once and returned its result to the main agent — it can't be messaged, resumed, or dispatched again from here. To try again, go back to Main and ask the main agent.",
  backToMain: 'Back to Main',
  resultTitle: 'Subagent result',
  promptTitle: 'Task prompt',
  mainCrumb: 'Main',
  mainSessionOption: 'Main session',
  switchView: 'Switch view',
  background: 'Background',
  waiting: 'Waiting for subagent output…',
  noProcess: 'No internal process was recorded for this subagent.',
  missing: 'That subagent is no longer available in this session.',
  incompleteNote: 'The turn ended before this subagent returned a result.',
  stoppedNote: 'The turn was stopped before this subagent returned a result.',
  errorNote: 'The subagent returned an error.',
  openEntry: 'Open subagent view',
  subagentFallback: 'Subagent',
});

export function subagentsButtonLabel(count) {
  const n = Number.isFinite(count) ? Math.max(0, count) : 0;
  return `Subagents (${n})`;
}

function cleanText(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function firstPromptLine(prompt) {
  const lines = String(prompt ?? '').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed) return trimmed;
  }
  return '';
}

export function clipSubagentText(text, max = 120) {
  const s = cleanText(text);
  if (max <= 0) return '';
  if (s.length <= max) return s;
  return `${s.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

export function truncateSubagentLabel(label, max = 44) {
  const s = cleanText(label);
  if (max <= 0) return '';
  if (s.length <= max) return s;
  return `${s.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

/** `Explore · Search files related to slugify`, falling back to type / description / prompt / Subagent. */
export function buildSubagentLabel(step = {}) {
  const type = cleanText(step?.subagentType);
  const desc = cleanText(step?.description);
  const prompt = clipSubagentText(firstPromptLine(step?.prompt), 80);
  if (type && desc) return `${type} · ${desc}`;
  if (type) return prompt ? `${type} · ${prompt}` : type;
  if (desc) return desc;
  return prompt || SUBAGENT_COPY.subagentFallback;
}

export function subagentKey(runId, toolUseId) {
  return `${String(runId ?? '')}:${String(toolUseId ?? '')}`;
}

/**
 * Status mapping (design §6.5): Running while the turn is active and no result;
 * Completed when a result exists and is ok; Failed when result.ok === false or
 * the step errored; Stopped when the turn ended cancelled; Incomplete when the
 * turn ended without a result (or was not finalized). Never `pending`.
 */
export function deriveSubagentStatus({
  result = null,
  status = 'pending',
  turnActive = false,
  turnFinalized = false,
  turnStatus = null,
} = {}) {
  const errored = status === 'error';
  if (result) {
    if (result.ok === false || errored) return 'failed';
    return 'completed';
  }
  if (errored) return 'failed';
  if (turnFinalized) {
    if (turnStatus === 'cancelled' || turnStatus === 'budget_exceeded') return 'stopped';
    return 'incomplete';
  }
  if (turnActive) return 'running';
  return 'incomplete';
}

export function parseTimestampMs(ts) {
  if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
  if (typeof ts !== 'string' || ts === '') return null;
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Duration from startedAt -> endedAt timestamps. While running, elapsed is
 * measured to `now`. Missing timestamps return null (never fabricated).
 */
export function subagentDurationMs(descriptor, { now = Date.now() } = {}) {
  const start = parseTimestampMs(descriptor?.startedAt);
  if (start === null) return null;
  const end = parseTimestampMs(descriptor?.endedAt);
  if (end !== null) return Math.max(0, end - start);
  if (descriptor?.status === 'running') {
    const n = parseTimestampMs(now);
    if (n === null) return null;
    return Math.max(0, n - start);
  }
  return null;
}

/** Running: clock form `0:42`; ended: compact `8s` / `1m 2s`. Empty when unknown. */
export function formatSubagentDuration(ms, { running = false } = {}) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '';
  if (running) {
    const total = Math.floor(ms / 1000);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    return `${m}:${String(s).padStart(2, '0')}`;
  }
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  const total = Math.round(ms / 1000);
  if (total < 3600) return `${Math.floor(total / 60)}m ${total % 60}s`;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  return `${h}h ${m}m`;
}

function directChildStats(step) {
  const childSteps = Array.isArray(step?.steps) ? step.steps : [];
  let commands = 0;
  for (const child of childSteps) {
    if (child && (child.type === 'command' || child.toolClass === 'command')) commands += 1;
  }
  return { stepCount: childSteps.length, commandCount: commands };
}

export function buildSubagentDescriptor({
  step,
  runId,
  turnIndex,
  parentKey = null,
  depth = 0,
  pathKeys = [],
  pathLabels = [],
  turnContext = {},
  key = null,
  stepCount,
  commandCount,
} = {}) {
  const toolUseId =
    typeof step?.toolUseId === 'string' && step.toolUseId
      ? step.toolUseId
      : typeof step?.id === 'string' && step.id
        ? step.id
        : null;
  const resolvedRunId = String(runId ?? '');
  const resolvedKey = key || subagentKey(resolvedRunId, toolUseId || step?.id || '');
  const status = deriveSubagentStatus({
    result: step?.result ?? null,
    status: step?.status ?? 'pending',
    turnActive: Boolean(turnContext.turnActive),
    turnFinalized: Boolean(turnContext.turnFinalized),
    turnStatus: turnContext.turnStatus ?? null,
  });
  const label = buildSubagentLabel(step);
  const stats = directChildStats(step);
  const result = step?.result && typeof step.result === 'object' ? step.result : null;
  return {
    key: resolvedKey,
    runId: resolvedRunId,
    turnIndex: Number.isInteger(turnIndex) ? turnIndex : 0,
    toolUseId,
    depth,
    parentKey,
    pathKeys: [...pathKeys, resolvedKey],
    pathLabels: [...pathLabels, truncateSubagentLabel(label, 32)],
    label,
    shortLabel: truncateSubagentLabel(label),
    subagentType: cleanText(step?.subagentType),
    description: cleanText(step?.description),
    prompt: typeof step?.prompt === 'string' ? step.prompt : '',
    runInBackground: step?.runInBackground === true,
    status,
    statusLabel: SUBAGENT_STATUS_LABELS[status],
    statusTone: SUBAGENT_STATUS_TONES[status],
    startedAt: typeof step?.startedAt === 'string' && step.startedAt ? step.startedAt : null,
    endedAt: typeof step?.endedAt === 'string' && step.endedAt ? step.endedAt : null,
    result,
    resultOutput: result && typeof result.output === 'string' ? result.output : '',
    resultOk: result ? result.ok !== false : null,
    stepCount: typeof stepCount === 'number' ? stepCount : stats.stepCount,
    commandCount: typeof commandCount === 'number' ? commandCount : stats.commandCount,
    step: step ?? null,
  };
}

function turnContextOf(turn) {
  return {
    turnActive: Boolean(turn?.active),
    turnFinalized: Boolean(turn?.finalized),
    turnStatus: turn?.summary?.status ?? turn?.status ?? null,
  };
}

/**
 * Collect subagents from the client's turn step model:
 * turns = [{ runId, turnIndex, active, finalized, status, summary?, steps }]
 * Ordered by turn index, then parent before nested children (creation order).
 */
export function collectSubagents(turns = []) {
  const list = Array.isArray(turns) ? [...turns] : [];
  list.sort((a, b) => (Number(a?.turnIndex) || 0) - (Number(b?.turnIndex) || 0));
  const out = [];
  for (const turn of list) {
    if (!turn) continue;
    const runId = String(turn.runId ?? '');
    const turnIndex = Number.isInteger(turn.turnIndex) ? turn.turnIndex : 0;
    const turnContext = turnContextOf(turn);
    const walk = (steps, parent, depth) => {
      for (const step of Array.isArray(steps) ? steps : []) {
        if (!step || step.type !== 'subagent') continue;
        const descriptor = buildSubagentDescriptor({
          step,
          runId,
          turnIndex,
          parentKey: parent ? parent.key : null,
          depth,
          pathKeys: parent ? parent.pathKeys : [],
          pathLabels: parent ? parent.pathLabels : [],
          turnContext,
        });
        out.push(descriptor);
        walk(step.steps, descriptor, depth + 1);
      }
    };
    walk(turn.steps, null, 0);
  }
  return out;
}

/**
 * Extract subagents directly from LOOM events:
 * turns = [{ runId, turnIndex, active, finalized, status, summary?, events }]
 * - `agent.activity { kind:'subagent', detail:{description,prompt,subagentType?,runInBackground?,toolUseId?},
 *    parentToolUseId, toolUseId }` creates a subagent call (nested when parentToolUseId is a subagent).
 * - internal activity carries parentToolUseId === subagent.toolUseId.
 * - `agent.activity { kind:'tool_result', detail:{ toolUseId, ok, outputSummary, ... } }` closes the
 *   matching subagent by toolUseId (also when nested under a parent subagent).
 * - Codex / agents without subagent events yield [].
 */
export function extractSubagentsFromEvents(turns = []) {
  const list = Array.isArray(turns) ? [...turns] : [];
  list.sort((a, b) => (Number(a?.turnIndex) || 0) - (Number(b?.turnIndex) || 0));
  const out = [];
  for (const turn of list) {
    if (!turn) continue;
    const runId = String(turn.runId ?? '');
    const turnIndex = Number.isInteger(turn.turnIndex) ? turn.turnIndex : 0;
    const events = Array.isArray(turn.events) ? turn.events : [];
    const nodes = new Map();
    const order = [];
    const addNode = (toolUseId, parentId, ts) => {
      const node = {
        toolUseId,
        parentToolUseId: parentId || null,
        description: '',
        prompt: '',
        subagentType: '',
        runInBackground: false,
        startedAt: ts || null,
        endedAt: null,
        result: null,
        status: 'pending',
        stepCount: 0,
        commandCount: 0,
        stepToolIds: new Set(),
      };
      nodes.set(toolUseId, node);
      order.push(node);
      return node;
    };
    for (const ev of events) {
      if (!ev || ev.type !== 'agent.activity') continue;
      const p = ev.payload && typeof ev.payload === 'object' ? ev.payload : {};
      const kind = typeof p.kind === 'string' ? p.kind : '';
      const d = p.detail && typeof p.detail === 'object' && !Array.isArray(p.detail) ? p.detail : {};
      const ts = typeof ev.ts === 'string' && ev.ts ? ev.ts : null;
      if (kind === 'subagent') {
        const toolUseId =
          (typeof d.toolUseId === 'string' && d.toolUseId) ||
          (typeof p.toolUseId === 'string' && p.toolUseId) ||
          null;
        if (!toolUseId) continue;
        const parentId = typeof p.parentToolUseId === 'string' && p.parentToolUseId ? p.parentToolUseId : null;
        let node = nodes.get(toolUseId);
        if (!node) node = addNode(toolUseId, parentId, ts);
        else if (!node.parentToolUseId && parentId) node.parentToolUseId = parentId;
        if (!node.startedAt && ts) node.startedAt = ts;
        if (typeof d.description === 'string' && d.description) node.description = d.description;
        if (typeof d.prompt === 'string' && d.prompt) node.prompt = d.prompt;
        if (typeof d.subagentType === 'string' && d.subagentType) node.subagentType = d.subagentType;
        if (d.runInBackground === true) node.runInBackground = true;
        continue;
      }
      if (kind === 'tool_result') {
        const toolUseId = typeof d.toolUseId === 'string' && d.toolUseId ? d.toolUseId : null;
        if (toolUseId && nodes.has(toolUseId)) {
          const node = nodes.get(toolUseId);
          const ok = d.ok !== false;
          const output =
            typeof d.outputSummary === 'string'
              ? d.outputSummary
              : typeof d.output === 'string'
                ? d.output
                : '';
          node.result = {
            ok,
            output,
            truncated: d.truncated && typeof d.truncated === 'object' ? d.truncated : null,
            name: typeof d.name === 'string' ? d.name : null,
          };
          node.status = ok ? 'ok' : 'error';
          if (ts) node.endedAt = ts;
          continue;
        }
      }
      const parentId = typeof p.parentToolUseId === 'string' && p.parentToolUseId ? p.parentToolUseId : null;
      if (!parentId || !nodes.has(parentId)) continue;
      const node = nodes.get(parentId);
      const toolUseId =
        (typeof d.toolUseId === 'string' && d.toolUseId) ||
        (typeof p.toolUseId === 'string' && p.toolUseId) ||
        null;
      if (kind === 'command') {
        node.commandCount += 1;
        if (!toolUseId || !node.stepToolIds.has(toolUseId)) {
          if (toolUseId) node.stepToolIds.add(toolUseId);
          node.stepCount += 1;
        }
      } else if (kind === 'tool_use' || kind === 'tool_result' || kind === 'file_edit') {
        if (toolUseId) {
          if (!node.stepToolIds.has(toolUseId)) {
            node.stepToolIds.add(toolUseId);
            node.stepCount += 1;
          }
        } else {
          node.stepCount += 1;
        }
      } else {
        node.stepCount += 1;
      }
    }
    // Resolve parent links after parsing (a child may arrive before its parent).
    const resolvedParent = new Map();
    for (const node of order) {
      const parent = node.parentToolUseId ? nodes.get(node.parentToolUseId) : null;
      if (parent && parent !== node && node.parentToolUseId !== node.toolUseId) {
        resolvedParent.set(node.toolUseId, parent);
        parent.stepCount += 1;
      }
    }
    const childrenOf = (toolUseId) =>
      order.filter((n) => {
        const parent = resolvedParent.get(n.toolUseId);
        return parent && parent.toolUseId === toolUseId;
      });
    const turnContext = turnContextOf(turn);
    const emit = (node, parentDescriptor, depth) => {
      const pseudoStep = {
        type: 'subagent',
        toolUseId: node.toolUseId,
        description: node.description,
        prompt: node.prompt,
        subagentType: node.subagentType,
        runInBackground: node.runInBackground,
        status: node.status,
        result: node.result,
        startedAt: node.startedAt,
        endedAt: node.endedAt,
        steps: [],
      };
      const descriptor = buildSubagentDescriptor({
        step: pseudoStep,
        runId,
        turnIndex,
        parentKey: parentDescriptor ? parentDescriptor.key : null,
        depth,
        pathKeys: parentDescriptor ? parentDescriptor.pathKeys : [],
        pathLabels: parentDescriptor ? parentDescriptor.pathLabels : [],
        turnContext,
        key: subagentKey(runId, node.toolUseId),
        stepCount: node.stepCount,
        commandCount: node.commandCount,
      });
      out.push(descriptor);
      for (const child of childrenOf(node.toolUseId)) emit(child, descriptor, depth + 1);
    };
    for (const node of order) {
      if (!resolvedParent.has(node.toolUseId)) emit(node, null, 0);
    }
  }
  return out;
}

export function findSubagent(subagents, key) {
  if (!key || !Array.isArray(subagents)) return null;
  return subagents.find((d) => d && d.key === key) ?? null;
}

/** Breadcrumb chain [root, ..., target] for a nested subagent ([] when not found). */
export function subagentChain(subagents, key) {
  const byKey = new Map((Array.isArray(subagents) ? subagents : []).map((d) => [d.key, d]));
  let current = byKey.get(key) ?? null;
  const chain = [];
  const seen = new Set();
  while (current && !seen.has(current.key)) {
    seen.add(current.key);
    chain.unshift(current);
    current = current.parentKey ? byKey.get(current.parentKey) ?? null : null;
  }
  return chain;
}

/** Menu groups across all turns: [{ kind:'turn', turnIndex, items:[...] }] in turn order. */
export function groupSubagentsForMenu(subagents = [], activeKey = null, { now = Date.now() } = {}) {
  const groups = [];
  for (const d of Array.isArray(subagents) ? subagents : []) {
    if (!d) continue;
    let group = groups.find((g) => g.turnIndex === d.turnIndex);
    if (!group) {
      group = { kind: 'turn', turnIndex: d.turnIndex, items: [] };
      groups.push(group);
    }
    const ms = subagentDurationMs(d, { now });
    group.items.push({
      key: d.key,
      label: d.label,
      shortLabel: d.shortLabel,
      typeLabel: d.subagentType || SUBAGENT_COPY.subagentFallback,
      status: d.status,
      statusLabel: d.statusLabel,
      statusTone: d.statusTone,
      durationText: formatSubagentDuration(ms, { running: d.status === 'running' }),
      selected: d.key === activeKey,
      depth: d.depth,
      background: d.runInBackground,
    });
  }
  return groups;
}

export function createSubagentNavState() {
  return { activeKey: null, notice: '' };
}

/**
 * Pure navigation state machine for Main <-> Subagent views (design §6.2).
 * Actions: open | switch { key }, main, session-changed, view-changed,
 * target-missing { notice? }, dismiss-notice.
 */
export function reduceSubagentNav(state, action = {}) {
  const current =
    state && typeof state === 'object' && typeof state.activeKey !== 'undefined'
      ? { activeKey: state.activeKey || null, notice: typeof state.notice === 'string' ? state.notice : '' }
      : createSubagentNavState();
  const type = action && typeof action === 'object' ? action.type : '';
  switch (type) {
    case 'open':
    case 'switch': {
      const key = typeof action.key === 'string' && action.key ? action.key : null;
      if (!key) return current;
      return { activeKey: key, notice: '' };
    }
    case 'main':
      return { activeKey: null, notice: '' };
    case 'session-changed':
    case 'view-changed':
      return { activeKey: null, notice: '' };
    case 'target-missing':
      return {
        activeKey: null,
        notice: typeof action.notice === 'string' && action.notice ? action.notice : SUBAGENT_COPY.missing,
      };
    case 'dismiss-notice':
      return { activeKey: current.activeKey, notice: '' };
    default:
      return current;
  }
}

/** Resolve the stored activeKey against the current subagent list. */
export function resolveSubagentNav(nav, subagents = []) {
  const activeKey = nav && typeof nav.activeKey === 'string' && nav.activeKey ? nav.activeKey : null;
  if (!activeKey) return { activeKey: null, active: null, chain: [], missing: false };
  const active = findSubagent(subagents, activeKey);
  if (!active) return { activeKey, active: null, chain: [], missing: true };
  return { activeKey, active, chain: subagentChain(subagents, activeKey), missing: false };
}
