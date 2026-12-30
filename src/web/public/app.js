/**
 * BATON minimal Web UI (zero dependencies, plain ES module).
 *
 * Projection of the event stream only. Copy rules (docs/experience.md):
 * show what the user is doing / where it is / what came back; never show
 * prompts, model names, token counts, raw event type names or error codes.
 */

const els = {
  form: document.getElementById('run-form'),
  goal: document.getElementById('goal'),
  dir: document.getElementById('dir'),
  verify: document.getElementById('verify'),
  maxSteps: document.getElementById('max-steps'),
  maxMs: document.getElementById('max-ms'),
  formError: document.getElementById('form-error'),
  primaryBtn: document.getElementById('primary-btn'),
  runPanel: document.getElementById('run-panel'),
  runGoal: document.getElementById('run-goal'),
  runMeta: document.getElementById('run-meta'),
  runStatus: document.getElementById('run-status'),
  timeline: document.getElementById('timeline'),
  result: document.getElementById('result'),
  resultTitle: document.getElementById('result-title'),
  resultText: document.getElementById('result-text'),
  resultReason: document.getElementById('result-reason'),
  resultNext: document.getElementById('result-next'),
  verifyBox: document.getElementById('verify-box'),
  verifyVerdict: document.getElementById('verify-verdict'),
  verifyCommand: document.getElementById('verify-command'),
  verifyOutput: document.getElementById('verify-output'),
  diffBox: document.getElementById('diff-box'),
  diffTitle: document.getElementById('diff-title'),
  diffFiles: document.getElementById('diff-files'),
  resultSummary: document.getElementById('result-summary'),
  resultActions: document.getElementById('result-actions'),
  actionsBox: document.getElementById('actions-box'),
  actionsList: document.getElementById('actions-list'),
  history: document.getElementById('history'),
  historyEmpty: document.getElementById('history-empty'),
};

const TOOL_LABELS = {
  run_command: '运行命令',
  read_file: '读取文件',
  write_file: '写入文件',
  list_files: '查看文件列表',
};

const STATUS_LABELS = {
  queued: '排队中',
  running: '进行中',
  incomplete: '进行中',
  succeeded: '完成',
  failed: '失败',
  cancelled: '已取消',
  budget_exceeded: '达到预算上限',
};

const TERMINAL_STATUSES = new Set(['succeeded', 'failed', 'cancelled', 'budget_exceeded']);

const state = {
  currentRunId: null,
  activeRunId: null,
  primaryMode: 'start',
  source: null,
  lastVerify: null,
  lastSummary: null,
  patchText: null,
  patchRunId: null,
  runMeta: { goal: '', dir: '', verifyCommand: '' },
  roles: { implementer: 'implementer', verifier: 'verifier' },
  maxVerifyRetries: 2,
  actions: [],
};

let pendingProgressTimer = null;

/* ---------- small helpers ---------- */

function clip(text, max = 90) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function lastLine(text) {
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.length ? lines[lines.length - 1] : '';
}

function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} 毫秒`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} 秒`;
  const totalSec = Math.round(ms / 1000);
  return `${Math.floor(totalSec / 60)} 分 ${totalSec % 60} 秒`;
}

function formatTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function statusLabel(status) {
  return STATUS_LABELS[status] ?? '处理中';
}

function statusTone(status) {
  if (status === 'succeeded') return 'ok';
  if (status === 'failed') return 'err';
  if (status === 'budget_exceeded') return 'warn';
  if (status === 'cancelled') return 'muted';
  if (status === 'incomplete' || status === 'running' || status === 'queued') return 'running';
  return '';
}

function toolLabel(name) {
  return TOOL_LABELS[name] ?? '使用工具';
}

/** Human role name for a step/handoff actor (no internal identifiers shown for default roles). */
function roleLabel(actor) {
  if (!actor) return '助手';
  if (actor === state.roles?.verifier) return '验证者';
  if (actor === state.roles?.implementer) return '实现者';
  if (actor === 'main') return '助手';
  return String(actor);
}

function toolDetail(name, args) {
  if (!args || typeof args !== 'object') return '';
  if (name === 'run_command' && typeof args.command === 'string') return clip(args.command, 70);
  if ((name === 'read_file' || name === 'write_file' || name === 'list_files') && typeof args.path === 'string') {
    return clip(args.path, 70);
  }
  if (name === 'list_files') return '任务目录';
  return '';
}

function toolErrorText(p) {
  if (p.timedOut) return '命令超时了';
  if (p.aborted) return '被中断了';
  if (p.error && p.error.code === 'GIT_MUTATION_DETECTED') return '这个命令会改动版本历史（提交、重置、打标签等），不允许执行';
  if (p.error && p.error.code === 'WORKSPACE_ESCAPE') return '这一步想改任务目录以外的东西，我拦下了';
  if (typeof p.exitCode === 'number' && p.exitCode !== 0) {
    const tail = lastLine(`${p.stderr ?? ''}\n${p.stdout ?? ''}`);
    return tail ? `退出码 ${p.exitCode}：${clip(tail, 70)}` : `退出码 ${p.exitCode}`;
  }
  return clip(p.error?.message ?? '没有成功', 80);
}

function toolSuccessText(p) {
  if (p.name === 'write_file') return p.path ? `已写入 ${p.path}` : '已写入文件';
  const out = String(p.stdout ?? '').trim();
  if (!out) return '';
  return clip(out, 70);
}

function verifyBrief(p) {
  if (!p) return '没有验证结果';
  if (p.timedOut) return '验证命令超时了';
  if (p.aborted) return '验证被中断了';
  const base = `验证命令退出码 ${p.exitCode ?? '无'}`;
  const tail = lastLine(`${p.stderr ?? ''}\n${p.stdout ?? ''}`);
  return tail ? `${base}：${clip(tail, 80)}` : base;
}

/* ---------- event -> human line ---------- */

function describeEvent(ev) {
  const p = ev.payload ?? {};
  switch (ev.type) {
    case 'run.queued':
      return { text: '任务已提交', tone: 'muted' };
    case 'run.started':
      return { text: '开始处理', tone: 'muted' };
    case 'baseline.completed':
      if (p.aborted) return { text: '基线检查被中断了', tone: 'muted' };
      if (p.ok) return { text: '基线检查：验证命令当前已通过', tone: 'muted' };
      return { text: `基线检查：验证命令当前未通过（退出码 ${p.exitCode ?? '无'}）`, tone: 'muted' };
    case 'step.started': {
      const who = roleLabel(p.actor);
      if (p.actor && p.actor === state.roles?.verifier) {
        return { text: `${who} · 第 ${p.step} 步：运行验证命令`, tone: 'info' };
      }
      return { text: `${who} · 第 ${p.step} 步：想一想接下来做什么`, tone: 'info' };
    }
    case 'handoff': {
      if (p.reason === 'verify') {
        return { text: `交给${roleLabel(p.to)}：运行验证命令（第 ${p.attempt} 轮）`, tone: 'info' };
      }
      if (p.reason === 'verification_failed') {
        const maxRetries = typeof state.maxVerifyRetries === 'number' ? state.maxVerifyRetries : 2;
        return { text: `验证没过，自动再试一次（${p.attempt}/${maxRetries}）`, tone: 'warn' };
      }
      return { text: `${roleLabel(p.from)} 交给 ${roleLabel(p.to)}`, tone: 'info' };
    }
    case 'llm.responded':
      if (p.toolCall) {
        const detail = toolDetail(p.toolCall.name, p.toolCall.arguments);
        return {
          text: `${roleLabel(p.actor)} · 第 ${p.step} 步：准备${toolLabel(p.toolCall.name)}${detail ? `（${detail}）` : ''}`,
          tone: 'info',
        };
      }
      return { text: `${roleLabel(p.actor)} · 第 ${p.step} 步：整理好了回答，准备交给验证`, tone: 'info' };
    case 'tool.result': {
      const label = toolLabel(p.name);
      if (p.ok) {
        const out = toolSuccessText(p);
        return { text: `${label}完成${out ? `：${out}` : ''}`, tone: 'success' };
      }
      return { text: `${label}没有成功：${toolErrorText(p)}`, tone: 'warn' };
    }
    case 'verify.completed':
      if (p.ok) return { text: `验证通过（第 ${p.attempt} 轮）`, tone: 'success' };
      return { text: `验证没过（第 ${p.attempt} 轮）：${verifyBrief(p)}`, tone: 'error' };
    case 'budget.exceeded':
    case 'workspace.changed':
    case 'step.finished':
    case 'tool.called':
    case 'run.finished':
    case 'run.failed':
    case 'run.cancelled':
      return null;
    default:
      return null; // unknown / future passive events are ignored by the UI
  }
}

function appendTimeline(ev) {
  const item = describeEvent(ev);
  if (!item) return;
  const li = document.createElement('li');
  li.className = item.tone;
  li.textContent = item.text;
  els.timeline.appendChild(li);
  els.timeline.scrollTop = els.timeline.scrollHeight;
}

function handleEvent(ev) {
  if (ev.type === 'verify.completed') state.lastVerify = ev.payload;
  if (ev.type === 'step.started' || ev.type === 'run.started') {
    setStatus('进行中', 'running');
    if (ev.type === 'step.started') els.runGoal.dataset.step = String(ev.payload.step);
  }
  appendTimeline(ev);
}

/* ---------- primary button / form ---------- */

function setFormDisabled(disabled) {
  for (const input of [els.goal, els.dir, els.verify, els.maxSteps, els.maxMs]) input.disabled = disabled;
}

function setPrimaryStart({ demoted = false } = {}) {
  state.primaryMode = 'start';
  els.primaryBtn.type = 'submit';
  els.primaryBtn.textContent = '开始';
  els.primaryBtn.classList.remove('cancel');
  els.primaryBtn.classList.toggle('demoted', demoted === true);
  els.primaryBtn.disabled = false;
  setFormDisabled(false);
  renderHistory();
}

function setPrimaryBusy(label) {
  els.primaryBtn.disabled = true;
  els.primaryBtn.textContent = label;
}

function setPrimaryCancel() {
  state.primaryMode = 'cancel';
  els.primaryBtn.type = 'button';
  els.primaryBtn.textContent = '取消';
  els.primaryBtn.classList.add('cancel');
  els.primaryBtn.disabled = false;
  setFormDisabled(true);
  renderHistory();
}

function showFormError(message) {
  els.formError.textContent = message;
  els.formError.hidden = false;
}

function clearFormError() {
  els.formError.textContent = '';
  els.formError.hidden = true;
}

function setStatus(text, tone) {
  els.runStatus.textContent = text;
  els.runStatus.className = `status ${tone ?? ''}`.trim();
}

function resetRunView() {
  els.timeline.replaceChildren();
  els.result.hidden = true;
  els.result.className = 'result';
  els.resultTitle.textContent = '';
  els.resultText.hidden = true;
  els.resultText.textContent = '';
  els.resultReason.hidden = true;
  els.resultReason.textContent = '';
  els.resultNext.hidden = true;
  els.resultNext.textContent = '';
  els.verifyBox.hidden = true;
  els.verifyVerdict.textContent = '';
  els.verifyCommand.textContent = '';
  els.verifyOutput.textContent = '';
  els.diffBox.hidden = true;
  els.diffFiles.replaceChildren();
  els.resultSummary.textContent = '';
  els.resultActions.replaceChildren();
  els.actionsBox.hidden = true;
  els.actionsList.replaceChildren();
}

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

/* ---------- starting / opening / SSE ---------- */

function readBudgetFromForm() {
  const stepsRaw = els.maxSteps.value.trim();
  const secondsRaw = els.maxMs.value.trim();
  const maxSteps = stepsRaw === '' ? 20 : Number(stepsRaw);
  const seconds = secondsRaw === '' ? 600 : Number(secondsRaw);
  if (!Number.isInteger(maxSteps) || maxSteps < 0) throw new Error('最多步数要填一个不小于 0 的整数。');
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('最多时间要填一个大于 0 的秒数。');
  return { maxSteps, maxMs: Math.round(seconds * 1000) };
}

async function startRun(options = {}) {
  clearFormError();
  const parentRunId = typeof options.parentRunId === 'string' && options.parentRunId ? options.parentRunId : null;
  const origin = typeof options.origin === 'string' && options.origin ? options.origin : 'web';
  const goal = els.goal.value.trim();
  const dir = els.dir.value.trim();
  const verifyCommand = els.verify.value.trim();
  if (!goal) {
    showFormError('先说说要完成什么。下一步：用一句话写下目标再开始。');
    return;
  }
  if (!dir) {
    showFormError('先选一个本地目录，我只在这个目录里改东西。下一步：填上目录路径再开始。');
    return;
  }
  if (!verifyCommand) {
    showFormError('还需要填一条验证命令，用它来确认真的做好了。下一步：填上验证命令再开始。');
    return;
  }
  let budget;
  try {
    budget = readBudgetFromForm();
  } catch (err) {
    showFormError(`${err.message} 下一步：改好预算或保持默认后重试。`);
    return;
  }

  clearPendingProgress();
  els.primaryBtn.classList.remove('demoted');
  setPrimaryBusy('准备中…');
  // Loading state: show the panel immediately with a clear "what is happening" line.
  resetRunView();
  els.runPanel.hidden = false;
  els.runGoal.textContent = goal;
  els.runMeta.textContent = `目录：${dir}`;
  els.runMeta.title = dir;
  setStatus('正在准备任务…', 'running');
  const preparingItem = document.createElement('li');
  preparingItem.className = 'muted';
  preparingItem.textContent = '正在准备任务…';
  els.timeline.appendChild(preparingItem);
  pendingProgressTimer = setTimeout(() => {
    pendingProgressTimer = null;
    if (!state.activeRunId && state.primaryMode === 'start') {
      const li = document.createElement('li');
      li.className = 'muted';
      li.textContent = '已经超过 10 秒，仍在准备任务，请稍候…';
      els.timeline.appendChild(li);
    }
  }, 10_000);

  let res;
  let data;
  try {
    res = await fetch('/api/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ goal, dir, verifyCommand, budget, parentRunId, origin }),
    });
    data = await res.json().catch(() => ({}));
  } catch {
    clearPendingProgress();
    setPrimaryStart();
    els.runPanel.hidden = true;
    showFormError('没能连上本地服务。下一步：确认 BATON 还开着，然后重试。');
    return;
  }
  clearPendingProgress();
  if (!res.ok) {
    setPrimaryStart();
    els.runPanel.hidden = true;
    const detail = typeof data.error === 'string' && data.error ? `${data.error}` : '没能开始这个任务。';
    showFormError(`${detail} 下一步：检查目录路径、验证命令和目标后重试。`);
    return;
  }

  state.activeRunId = data.runId;
  setPrimaryCancel();
  await openRun(data.runId, { goal, dir, verifyCommand });
}

function clearPendingProgress() {
  if (pendingProgressTimer) {
    clearTimeout(pendingProgressTimer);
    pendingProgressTimer = null;
  }
}

async function openRun(runId, fallbackMeta = null) {
  closeSource();
  resetRunView();
  state.currentRunId = runId;
  state.lastVerify = null;
  state.lastSummary = null;
  state.patchText = null;
  state.patchRunId = null;
  state.actions = [];
  state.roles = { implementer: 'implementer', verifier: 'verifier' };
  state.maxVerifyRetries = 2;
  state.runMeta = fallbackMeta ?? { goal: '', dir: '', verifyCommand: '' };
  els.primaryBtn.classList.remove('demoted');
  els.runPanel.hidden = false;
  els.runGoal.textContent = fallbackMeta?.goal ?? '载入中…';
  els.runMeta.textContent = fallbackMeta?.dir ? `目录：${fallbackMeta.dir}` : '';
  els.runMeta.title = fallbackMeta?.dir ?? '';
  setStatus('载入中…', 'running');
  try {
    history.replaceState(null, '', `#${runId}`);
  } catch {
    /* ignore */
  }

  let summary = null;
  try {
    const res = await fetch(`/api/runs/${runId}`);
    if (res.ok) summary = await res.json();
  } catch {
    /* SSE / errors below still work */
  }
  if (state.currentRunId !== runId) return;
  if (summary) {
    els.runGoal.textContent = summary.goal ?? fallbackMeta?.goal ?? '历史任务';
    if (summary.roles && typeof summary.roles === 'object') state.roles = summary.roles;
    if (typeof summary.maxVerifyRetries === 'number') state.maxVerifyRetries = summary.maxVerifyRetries;
    state.runMeta = {
      goal: summary.goal ?? '',
      dir: summary.workspace?.dir ?? fallbackMeta?.dir ?? '',
      verifyCommand: summary.verifyCommand ?? fallbackMeta?.verifyCommand ?? '',
    };
  }
  els.runMeta.textContent = state.runMeta.dir ? `目录：${state.runMeta.dir}` : '';
  els.runMeta.title = state.runMeta.dir ?? '';
  if (summary && TERMINAL_STATUSES.has(summary.status)) {
    setStatus(statusLabel(summary.status), statusTone(summary.status));
  } else {
    setStatus('进行中', 'running');
  }
  connectSse(runId);
}

function connectSse(runId) {
  const es = new EventSource(`/api/runs/${runId}/events`);
  state.source = es;
  es.onmessage = (e) => {
    if (state.currentRunId !== runId) return;
    let ev;
    try {
      ev = JSON.parse(e.data);
    } catch {
      return;
    }
    handleEvent(ev);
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
    if (state.currentRunId === runId) finishRun(runId, summary);
  });
  es.onerror = () => {
    if (state.source !== es) return;
    if (state.currentRunId === runId && state.activeRunId === runId) {
      setStatus('重新连接中…', 'running');
    }
  };
}

/* ---------- finish / result rendering ---------- */

function explainFailure(summary) {
  const err = summary.error ?? {};
  const code = typeof err.code === 'string' ? err.code : '';
  const message = typeof err.message === 'string' ? err.message : '';
  if (code === 'VERIFICATION_FAILED') {
    return {
      reason: `验证没有通过（一共试了 ${summary.verifyAttempts || 1} 轮），已停下交给你。`,
      next: '下一步：看上面的验证输出，点「重试此任务」再试，或调整目标/验证命令后重新开始。',
    };
  }
  if (code === 'VERIFICATION_REQUIRED') {
    return {
      reason: '没有配置验证命令，任务没有开始。',
      next: '下一步：填上验证命令（比如测试命令）再开始。',
    };
  }
  if (code === 'WORKSPACE_ESCAPE') {
    return {
      reason: `任务目录外有文件被修改${extractOutsideFiles(message)}。任务只允许改任务目录内的文件。`,
      next: '下一步：若这是其他程序（日志/编辑器）在写，请把任务目录移到独立位置后点「重试此任务」；否则检查命令是否写了目录外路径。',
    };
  }
  if (code === 'GIT_MUTATION_DETECTED') {
    return {
      reason: '这一步想改动版本历史（提交、推送、重置、打标签等），我拦下了，任务已停下。',
      next: '下一步：不要提交或改写历史，重新开始一个新任务即可（改动仍留在工作区）。',
    };
  }
  if (code === 'LLM_TIMEOUT') {
    return { reason: '模型响应超时了。', next: '下一步：稍后重试，或把任务范围缩小一些。' };
  }
  if (code === 'NETWORK_ERROR' || /fetch failed|network/i.test(message)) {
    return { reason: '连不上模型服务。', next: '下一步：确认网络和模型服务可用后重试。' };
  }
  if (code === 'HTTP_401' || code === 'HTTP_403') {
    return { reason: '模型服务没有接受当前的连接凭据。', next: '下一步：检查模型服务的访问配置后重试。' };
  }
  if (code === 'HTTP_429' || code === 'RATE_LIMIT') {
    return { reason: '模型服务现在比较忙。', next: '下一步：等一会儿再试。' };
  }
  if (code.startsWith('HTTP_') || code === 'OVERLOADED') {
    return { reason: '模型服务暂时出错了。', next: '下一步：稍后重试；如果一直失败，检查模型服务配置。' };
  }
  if (code === 'CONFIG_ERROR') {
    return { reason: '模型服务还没有配置好。', next: '下一步：按运行说明配置好模型服务后重试。' };
  }
  if (/exhausted/i.test(message)) {
    return { reason: '演示脚本已经用完。', next: '下一步：重新开始一个新任务。' };
  }
  if (code === 'WORKSPACE_SNAPSHOT_FAILED' || code === 'INTERNAL_ERROR') {
    return { reason: '任务在收尾时出了点问题。', next: '下一步：重新开始一次；如果一直出现，检查目录是否可读写。' };
  }
  return { reason: '任务没有完成。', next: '下一步：检查目录、目标和验证命令后重新开始。' };
}

/** Pull the outside paths out of a WORKSPACE_ESCAPE error message for plain-language display. */
function extractOutsideFiles(message) {
  const text = String(message ?? '');
  const paren = /\(([^()]*)\)/.exec(text);
  if (paren && /(modified|added|deleted|outside)/i.test(paren[1])) return `：${clip(paren[1], 160)}`;
  const afterColon = /outside the task directory:\s*([^.\n]+)/i.exec(text);
  if (afterColon && afterColon[1].trim()) return `：${clip(afterColon[1].trim(), 160)}`;
  return '';
}

function explainBudget(summary) {
  const limit = summary.stopReason;
  if (limit === 'maxSteps') {
    return {
      reason: '已经用完允许的步数，任务停下了。',
      next: '下一步：把最多步数调大一些再试，或把目标拆小。',
    };
  }
  if (limit === 'maxMs') {
    return {
      reason: '已经用完允许的时间，任务停下了。',
      next: '下一步：把最多时间调大一些再试，或把目标拆小。',
    };
  }
  if (limit === 'maxTokens') {
    return {
      reason: '已经用完允许的用量，任务停下了。',
      next: '下一步：把目标拆小一些，或调高预算后再试。',
    };
  }
  return { reason: '预算用完了，任务停下了。', next: '下一步：调高预算或把目标拆小后再试。' };
}

function renderVerifyBox(summary) {
  const last = state.lastVerify;
  const command = summary.verifyCommand ?? state.runMeta.verifyCommand ?? '';
  if (!last && summary.verifyAttempts === 0 && !command) {
    els.verifyBox.hidden = true;
    return;
  }
  els.verifyBox.hidden = false;
  const counts = summary.verifyTestCounts;
  const countsText =
    counts && typeof counts.total === 'number' ? `；${counts.passed}/${counts.total} 项测试通过` : '';
  if (summary.verified === true) {
    els.verifyVerdict.textContent = `验证通过：验证命令运行成功（退出码 0${countsText}）。`;
    els.verifyVerdict.className = 'verdict ok';
  } else if (summary.verified === false) {
    els.verifyVerdict.textContent = `验证未通过（共试了 ${summary.verifyAttempts} 轮）：${verifyBrief(last)}`;
    els.verifyVerdict.className = 'verdict err';
  } else if (last) {
    els.verifyVerdict.textContent = last.ok ? '验证通过。' : verifyBrief(last);
    els.verifyVerdict.className = last.ok ? 'verdict ok' : 'verdict err';
  } else {
    els.verifyVerdict.textContent = '还没有运行验证。';
    els.verifyVerdict.className = 'verdict';
  }
  els.verifyCommand.textContent = command ? `命令：${command}` : '';
  const output = last ? [last.stdout, last.stderr].filter((s) => s && s.trim() !== '').join('\n').trim() : '';
  els.verifyOutput.textContent = output ? clipBlock(output, 4000) : '（没有输出）';
}

function clipBlock(text, max) {
  return text.length > max ? `${text.slice(0, max)}\n…（输出较长，已截断）` : text;
}

const CHANGE_LABELS = { added: '新增', modified: '修改', deleted: '删除' };

/** Split a workspace.patch text into per-file sections (unified diff or hash manifest). */
function parsePatchSections(patchText) {
  const sections = new Map();
  if (typeof patchText !== 'string' || patchText === '') return sections;
  const lines = patchText.split(/\r?\n/);
  let currentPath = null;
  let currentLines = [];
  const flush = () => {
    if (currentPath) sections.set(currentPath, currentLines.join('\n'));
  };
  for (const line of lines) {
    const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (m) {
      flush();
      currentPath = m[2] || m[1];
      currentLines = [line];
    } else if (currentPath) {
      currentLines.push(line);
    }
  }
  flush();
  return sections;
}

function patchStats(section) {
  if (typeof section !== 'string') return null;
  let added = 0;
  let removed = 0;
  let binary = false;
  for (const line of section.split(/\r?\n/)) {
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) added += 1;
    else if (line.startsWith('-')) removed += 1;
    if (/^Binary files .* differ$/.test(line)) binary = true;
  }
  return { added, removed, binary };
}

function renderDiffBox(summary) {
  const wc = summary.workspaceChanged;
  if (!wc) {
    els.diffBox.hidden = true;
    return;
  }
  els.diffBox.hidden = false;
  const files = Array.isArray(wc.files) ? wc.files : [];
  els.diffTitle.textContent = files.length > 0 ? `改动的文件（${files.length}）` : '改动的文件';
  els.diffFiles.replaceChildren();
  if (files.length === 0) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = '没有改动文件';
    els.diffFiles.appendChild(li);
    return;
  }
  const patchText = state.patchRunId === summary.runId ? state.patchText : null;
  const sections = parsePatchSections(patchText);
  const isManifest = typeof patchText === 'string' && /^# BATON workspace patch manifest/m.test(patchText);
  for (const f of files) {
    const li = document.createElement('li');
    const header = document.createElement('div');
    const badge = document.createElement('span');
    badge.className = `badge ${f.change}`;
    badge.textContent = CHANGE_LABELS[f.change] ?? '改动';
    header.appendChild(badge);
    header.appendChild(document.createTextNode(f.path));
    const section = sections.get(f.path) ?? null;
    const stats = section ? patchStats(section) : null;
    if (stats) {
      const statsEl = document.createElement('span');
      statsEl.className = 'diff-stats';
      statsEl.textContent = stats.binary ? '二进制' : isManifest ? 'hash 清单' : `+${stats.added} −${stats.removed}`;
      header.appendChild(statsEl);
    }
    li.appendChild(header);
    if (section) {
      const details = document.createElement('details');
      details.className = 'diff-details';
      const sum = document.createElement('summary');
      sum.textContent = isManifest ? '查看改动记录' : '查看 diff';
      const pre = document.createElement('pre');
      pre.textContent = section;
      details.appendChild(sum);
      details.appendChild(pre);
      li.appendChild(details);
    }
    els.diffFiles.appendChild(li);
  }
}

function loadPatch(runId, summary) {
  if (!summary.workspaceChanged) return;
  fetch(`/api/runs/${runId}/patch`)
    .then((res) => (res.ok ? res.text() : null))
    .then((text) => {
      if (text === null) return;
      if (state.currentRunId !== runId) return;
      state.patchText = text;
      state.patchRunId = runId;
      if (state.lastSummary && state.lastSummary.runId === runId) renderDiffBox(state.lastSummary);
    })
    .catch(() => {});
}

function renderResultActions(summary) {
  els.resultActions.replaceChildren();
  if (!TERMINAL_STATUSES.has(summary.status)) return;
  const runId = summary.runId;
  const addButton = (label, handler, { primary = false } = {}) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = primary ? 'secondary primary-action' : 'secondary';
    btn.textContent = label;
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await handler();
      } finally {
        btn.disabled = false;
      }
    });
    els.resultActions.appendChild(btn);
  };
  const hasFiles = Boolean(summary.workspaceChanged && summary.workspaceChanged.files.length > 0);
  const canRetry = Boolean(summary.verifyCommand && (summary.workspace?.dir || state.runMeta.dir));
  const primaryKind = hasFiles && summary.verifyCommand ? 'export_patch' : summary.status === 'failed' || summary.status === 'budget_exceeded' ? 'retry' : hasFiles ? 'export_patch' : summary.verifyCommand ? 'verify_rerun' : 'mark_done';
  if (summary.verifyCommand) {
    addButton('复跑验证', () => runAction(runId, 'verify_rerun'), { primary: primaryKind === 'verify_rerun' });
  }
  if (hasFiles) {
    addButton(
      '导出 patch',
      async () => {
        const ok = await runAction(runId, 'export_patch');
        if (ok) await downloadPatch(runId);
      },
      { primary: primaryKind === 'export_patch' },
    );
  }
  addButton('标记完成', () => runAction(runId, 'mark_done'), { primary: primaryKind === 'mark_done' });
  if (canRetry) {
    addButton('重试此任务', () => retryRun(summary), { primary: primaryKind === 'retry' });
  }
}

async function retryRun(summary) {
  const goal = summary.goal ?? state.runMeta.goal ?? '';
  const dir = summary.workspace?.dir ?? state.runMeta.dir ?? '';
  const verifyCommand = summary.verifyCommand ?? state.runMeta.verifyCommand ?? '';
  els.goal.value = goal;
  els.dir.value = dir;
  els.dir.title = dir;
  els.verify.value = verifyCommand;
  els.verify.title = verifyCommand;
  if (state.primaryMode === 'cancel') return;
  await startRun({ parentRunId: summary.runId, origin: 'retry' });
}

async function downloadPatch(runId) {
  try {
    const res = await fetch(`/api/runs/${runId}/patch`);
    if (!res.ok) return;
    const text = await res.text();
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `baton-${runId}.patch`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    /* download is best-effort */
  }
}

async function runAction(runId, type) {
  let res;
  let data;
  try {
    res = await fetch(`/api/runs/${runId}/actions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type }),
    });
    data = await res.json().catch(() => ({}));
  } catch {
    return false;
  }
  if (!res.ok) {
    showActionNote(`没能完成这个操作：${data.error ?? '请稍后重试'}`);
    return false;
  }
  await loadActions(runId);
  return true;
}

function showActionNote(text) {
  els.actionsBox.hidden = false;
  const li = document.createElement('li');
  li.textContent = text;
  els.actionsList.appendChild(li);
}

const ACTION_LABELS = {
  verify_rerun: '复跑验证',
  export_patch: '导出 patch',
  accept_diff: '接受改动',
  mark_done: '标记完成',
};

function actionSummary(record) {
  const p = record.payload ?? {};
  switch (record.type) {
    case 'verify_rerun':
      return `复跑验证：${p.ok ? '通过' : '未通过'}（退出码 ${p.exitCode ?? '无'}）`;
    case 'export_patch':
      return `导出 patch：${Array.isArray(p.files) ? p.files.length : 0} 个文件`;
    case 'mark_done':
      return '已标记完成';
    case 'accept_diff':
      return '已接受改动';
    default:
      return '已完成';
  }
}

async function loadActions(runId) {
  let actions = [];
  try {
    const res = await fetch(`/api/runs/${runId}/actions`);
    if (res.ok) {
      const data = await res.json();
      actions = Array.isArray(data.actions) ? data.actions : [];
    }
  } catch {
    /* ignore */
  }
  if (state.currentRunId !== runId) return;
  state.actions = actions;
  els.actionsList.replaceChildren();
  if (actions.length === 0) {
    els.actionsBox.hidden = true;
    return;
  }
  els.actionsBox.hidden = false;
  for (const record of actions) {
    const li = document.createElement('li');
    const time = formatTime(record.ts);
    li.textContent = `${ACTION_LABELS[record.type] ?? '操作'} · ${actionSummary(record)}${time ? ` · ${time}` : ''}`;
    els.actionsList.appendChild(li);
  }
}

function finishRun(runId, summary) {
  if (state.currentRunId !== runId) return;
  if (summary.roles && typeof summary.roles === 'object') state.roles = summary.roles;
  if (typeof summary.maxVerifyRetries === 'number') state.maxVerifyRetries = summary.maxVerifyRetries;
  state.lastSummary = summary;
  if (state.activeRunId === runId) {
    state.activeRunId = null;
    setPrimaryStart({ demoted: true });
  } else if (!state.activeRunId) {
    setPrimaryStart({ demoted: true });
  }

  setStatus(statusLabel(summary.status), statusTone(summary.status));
  els.runGoal.textContent = summary.goal ?? state.runMeta.goal ?? '任务';
  const dir = summary.workspace?.dir ?? state.runMeta.dir ?? '';
  els.runMeta.textContent = dir ? `目录：${dir}` : '';
  els.runMeta.title = dir;

  els.result.hidden = false;
  els.result.className = 'result';
  els.resultText.hidden = true;
  els.resultReason.hidden = true;
  els.resultNext.hidden = true;

  if (summary.status === 'succeeded') {
    els.result.classList.add('ok');
    els.resultTitle.textContent = '完成，验证通过';
    if (summary.finalText) {
      els.resultText.hidden = false;
      els.resultText.textContent = summary.finalText;
    }
  } else if (summary.status === 'failed') {
    els.result.classList.add('err');
    els.resultTitle.textContent = '任务没有完成';
    const info = explainFailure(summary);
    els.resultReason.hidden = false;
    els.resultReason.textContent = info.reason;
    els.resultNext.hidden = false;
    els.resultNext.textContent = info.next;
  } else if (summary.status === 'budget_exceeded') {
    els.result.classList.add('warn');
    els.resultTitle.textContent = '达到预算上限，已停下';
    const info = explainBudget(summary);
    els.resultReason.hidden = false;
    els.resultReason.textContent = info.reason;
    els.resultNext.hidden = false;
    els.resultNext.textContent = info.next;
  } else if (summary.status === 'cancelled') {
    els.resultTitle.textContent = '已取消';
    els.resultReason.hidden = false;
    els.resultReason.textContent = '任务已取消，已完成的步骤和改动都保留着。';
    els.resultNext.hidden = false;
    els.resultNext.textContent = '下一步：可以重新开始，或换个目标再试。';
  } else {
    // incomplete (stale / crashed historical run)
    els.result.classList.add('warn');
    els.resultTitle.textContent = '任务没有跑到结束';
    els.resultReason.hidden = false;
    els.resultReason.textContent = '这条记录没有走到终态（可能被中断了）。';
    els.resultNext.hidden = false;
    els.resultNext.textContent = '下一步：可以重新开始一个新任务。';
  }

  renderVerifyBox(summary);
  renderDiffBox(summary);
  loadPatch(runId, summary);

  const parts = [`${summary.stepsStarted} 步`, `用时 ${formatDuration(summary.durationMs)}`];
  if (summary.toolCalls > 0) parts.push(`${summary.toolCalls} 次工具操作`);
  if (summary.verifyAttempts > 1) parts.push(`验证 ${summary.verifyAttempts} 轮`);
  if (summary.clockAnomaly) parts.push('（本机时间有回拨，耗时按 0 计）');
  els.resultSummary.textContent = parts.join(' · ');

  renderResultActions(summary);
  loadActions(runId);
  loadHistory();

  // UI-02: bring the result into the first screen when a run reaches a terminal
  // state (respect prefers-reduced-motion).
  const reduceMotion =
    typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const scrollToResult = () => {
    if (state.currentRunId !== runId) return;
    try {
      els.result.scrollIntoView({ block: 'start', behavior: reduceMotion ? 'auto' : 'smooth' });
    } catch {
      try {
        els.result.scrollIntoView();
      } catch {
        /* ignore */
      }
    }
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(scrollToResult);
  else scrollToResult();
}

/* ---------- history ---------- */

async function loadHistory() {
  let runs = [];
  try {
    const res = await fetch('/api/runs');
    if (res.ok) {
      const data = await res.json();
      runs = Array.isArray(data.runs) ? data.runs : [];
    }
  } catch {
    runs = [];
  }
  els.history.replaceChildren();
  els.historyEmpty.hidden = runs.length > 0;
  for (const run of runs) {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'history-item';
    btn.disabled = Boolean(state.activeRunId);

    const goalEl = document.createElement('span');
    goalEl.className = 'h-goal';
    goalEl.textContent = run.goal || '（没有目标）';
    const metaEl = document.createElement('span');
    metaEl.className = 'h-meta';
    const time = formatTime(run.queuedAt ?? run.startedAt);
    metaEl.textContent = `${statusLabel(run.status)} · ${run.stepsStarted} 步${time ? ` · ${time}` : ''}`;
    btn.appendChild(goalEl);
    btn.appendChild(metaEl);
    btn.addEventListener('click', () => {
      if (state.activeRunId) return;
      openRun(run.runId, { goal: run.goal ?? '' });
    });
    li.appendChild(btn);
    els.history.appendChild(li);
  }
}

/* ---------- wiring ---------- */

for (const input of [els.dir, els.verify]) {
  input.addEventListener('input', () => {
    input.title = input.value;
  });
}

els.form.addEventListener('submit', (e) => {
  e.preventDefault();
  if (state.primaryMode === 'cancel') return;
  startRun();
});

els.primaryBtn.addEventListener('click', async (e) => {
  if (state.primaryMode !== 'cancel') return;
  e.preventDefault();
  const runId = state.activeRunId;
  if (!runId) return;
  els.primaryBtn.disabled = true;
  els.primaryBtn.textContent = '正在取消…';
  try {
    const res = await fetch(`/api/runs/${runId}/cancel`, { method: 'POST' });
    if (!res.ok) {
      els.primaryBtn.disabled = false;
      els.primaryBtn.textContent = '取消';
    }
  } catch {
    els.primaryBtn.disabled = false;
    els.primaryBtn.textContent = '取消';
  }
});

renderHistoryInitial();

async function renderHistoryInitial() {
  setPrimaryStart();
  await loadHistory();
  const hash = location.hash.replace(/^#/, '');
  if (/^[A-Za-z0-9_-]+$/.test(hash)) {
    openRun(hash, null);
  }
}

// small indirection so setPrimaryStart() can be called before history exists in tests
function renderHistory() {
  for (const btn of els.history.querySelectorAll('button')) {
    btn.disabled = Boolean(state.activeRunId);
  }
}
