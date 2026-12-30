import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('shell UI static assets: required S6 shell surfaces exist and retired verify/budget UI is gone', () => {
  const html = read('src/web/public/index.html');
  const app = read('src/web/public/app.js');
  const css = read('src/web/public/styles.css');
  const markdown = read('src/web/public/markdown.js');

  // Two-column shell surfaces (sidebar tree, project overview, session page, standalone run, unassigned).
  for (const id of [
    'add-project-form',
    'project-list',
    'unassigned-btn',
    'view-no-project',
    'view-project',
    'overview-new-session-btn',
    'legacy-runs-box',
    'view-new-session',
    'run-form',
    'goal',
    'agent-list',
    'permission-list',
    'advanced-permissions',
    'view-session',
    'session-title-input',
    'session-title-edit',
    'session-stop-btn',
    'session-turns',
    'session-composer',
    'turn-form',
    'turn-goal',
    'turn-send-btn',
    'view-unassigned',
    'view-run',
    'stop-btn',
    'result',
    'result-title',
    'result-meta',
    'outside-note',
    'result-actions',
    'diff-box',
    'diff-files',
    'commands-box',
    'commands-list',
    'timeline',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `index.html should contain id="${id}"`);
  }

  // Retired prototype controls must not return: no verify command input, no budget inputs, no plan card.
  for (const forbiddenId of ['verify', 'max-steps', 'max-ms']) {
    assert.ok(!new RegExp(`id="${forbiddenId}"`).test(html), `index.html must not contain id="${forbiddenId}"`);
  }
  for (const word of ['验证命令', '验证通过', '验证未通过', '验证面板', '复跑验证', '预算', '步数上限', '时间上限', '自动计划', '计划卡', '自动重试']) {
    assert.ok(!html.includes(word), `index.html UI copy must not contain "${word}"`);
    assert.ok(!app.includes(word), `app.js UI copy must not contain "${word}"`);
  }

  // The app talks to the thin-shell + session API only.
  for (const endpoint of [
    '/api/projects',
    '/api/agents',
    '/api/runs',
    '/api/sessions',
    '/sessions',
    '/turns',
    '/events',
    '/cancel',
    '/patch',
    '/actions',
  ]) {
    assert.ok(app.includes(endpoint), `app.js should call ${endpoint}`);
  }
  for (const fnName of [
    'exportPatch',
    'copyPatch',
    'markDone',
    'stopRun',
    'renderCommands',
    'renderDiff',
    'renderLegacyRun',
    'startNewTask',
    'startNewSession',
    'openSession',
    'submitTurn',
    'renderProjectTree',
    'setMarkdown',
  ]) {
    assert.ok(app.includes(`function ${fnName}`) || new RegExp(`(const|let|var)\\s+${fnName}\\b`).test(app), `app.js should define ${fnName}`);
  }
  assert.ok(app.includes('EventSource'));
  assert.ok(app.includes('full-access'));
  assert.ok(app.includes("from './markdown.js'"), 'app.js should import the shared markdown module');
  assert.ok(app.includes('data-md-copy'), 'app.js should wire markdown code copy buttons');

  // Markdown module: ES module shared with node:test, no dependencies.
  assert.ok(markdown.includes('export function renderMarkdown'));
  assert.ok(markdown.includes('target="_blank"'));
  assert.ok(markdown.includes('rel="noopener"'));
  assert.ok(markdown.includes('escapeHtml'));
  assert.ok(!/from ['"](?!\.)/.test(markdown), 'markdown.js must not import external packages');

  // Sidebar tree + localStorage + scroll.
  assert.ok(app.includes('baton.expandedProjects'));
  assert.ok(app.includes('localStorage'));
  assert.ok(css.includes('.tree-session'));
  assert.ok(css.includes('.turn-card'));
  assert.ok(css.includes('.md-body'));

  // Accessibility / layout basics.
  assert.ok(css.includes(':focus-visible'));
  assert.ok(css.includes('max-height'));
  assert.ok(css.includes('@media (max-width: 760px)'));
  assert.ok(css.includes('overflow-y: auto'));

  // Inline SVG symbol sprite (16px, currentColor): required icon names from docs/ui-polish.md §3.7.
  for (const name of [
    'plus',
    'chevron-down',
    'chevron-right',
    'chevron-left',
    'folder',
    'message-square',
    'send',
    'stop',
    'copy',
    'check',
    'x',
    'alert-triangle',
    'info',
    'download',
    'pencil',
    'trash',
    'more-horizontal',
    'rotate-ccw',
    'clock',
    'file-text',
    'git-compare',
    'wrap-text',
    'arrow-down',
  ]) {
    assert.ok(html.includes(`<symbol id="i-${name}"`), `index.html sprite should define #i-${name}`);
  }
  assert.ok(!/https?:\/\/[^"']*\.(css|woff2?|svg)/.test(html), 'no external CSS/font/icon resources');

  // Token layer in CSS.
  for (const token of [
    '--bg-app',
    '--bg-surface',
    '--bg-surface-2',
    '--bg-hover',
    '--bg-selected',
    '--border-strong',
    '--text-muted',
    '--primary',
    '--primary-soft',
    '--success',
    '--warning',
    '--danger',
    '--radius-sm',
    '--radius-md',
    '--radius-lg',
    '--shadow-sm',
    '--shadow-composer',
    '--focus-ring',
    '--dur-fast',
    '@media (prefers-reduced-motion: reduce)',
  ]) {
    assert.ok(css.includes(token), `styles.css should define/use ${token}`);
  }
  assert.ok(css.includes('padding-bottom: 24px'), 'session thread keeps bottom breathing room above the dock');
  assert.ok(css.includes('scroll-padding-bottom: 32px'), 'session scroller scroll-padding-bottom matches bottom padding');

  // Default chrome must not carry debug leftovers / raw character icons.
  for (const forbidden of ['旧原型', '概览', '权限档', '非 OS 沙箱', '不弹审批', 'diff 来自 git', '＋']) {
    assert.ok(!html.includes(forbidden), `index.html default chrome must not contain "${forbidden}"`);
  }
  for (const forbidden of ['旧原型', '权限档', '概览', '非 OS 沙箱', '不弹审批', 'diff 来自 git', '退出码', '查看详情', '最终回复（已在上方显示）']) {
    assert.ok(!app.includes(forbidden), `app.js UI copy must not contain "${forbidden}"`);
  }

  // Human-readable permission labels + danger-secondary stop buttons.
  assert.ok(app.includes('可改文件并运行命令'));
  assert.ok(app.includes('完全访问（谨慎）'));
  assert.ok(app.includes('只读查看'));
  assert.ok(/id="session-stop-btn"[^>]*class="secondary sm danger"/.test(html), 'session stop is a danger secondary button');
  assert.ok(/id="stop-btn"[^>]*class="secondary sm danger"/.test(html), 'run stop is a danger secondary button');
  assert.ok(html.includes('id="session-title-text"'), 'session title is plain text, not an input box');
  assert.ok(html.includes('id="session-more"'), 'session metadata folded into ... details');
  assert.ok(html.includes('id="session-running-bar"'), 'prominent running status bar');
  assert.ok(html.includes('id="queue-toggle-btn"'), 'tray collapse/expand toggle');

  // Markdown code block header: copy + wrap toggles.
  assert.ok(markdown.includes('data-md-wrap'));
  assert.ok(markdown.includes('自动换行'));
  assert.ok(app.includes('data-md-wrap'));
});

test('S7 shell UI: follow-up tray, folded turns, work runs, autoscroll + docs', () => {
  const html = read('src/web/public/index.html');
  const app = read('src/web/public/app.js');
  const css = read('src/web/public/styles.css');
  const doc = read('docs/architecture/boss-trial.md');

  for (const id of ['queue-tray', 'queue-list', 'queue-status', 'queue-resume-btn', 'queue-clear-btn', 'jump-latest-btn']) {
    assert.ok(html.includes(`id="${id}"`), `index.html should contain id="${id}"`);
  }
  for (const fn of [
    'renderQueueTray',
    'enqueueFollowUp',
    'drainQueue',
    'sendQueueCard',
    'pauseQueue',
    'resumeQueue',
    'sendCardNow',
    'editQueueCard',
    'deleteQueueCard',
    'retryQueueCard',
    'handleUserMessageEvent',
    'ensureDeliveredBubble',
    'renderProcess',
    'renderTurnSummaryRow',
    'setTurnExpanded',
    'workRunSentence',
    'sameReplyText',
    'startNewTurnForSession',
    'scrollTurnsToBottom',
  ]) {
    assert.ok(app.includes(`function ${fn}`) || app.includes(`async function ${fn}`), `app.js should define ${fn}`);
  }
  assert.ok(app.includes('/messages'), 'app.js should POST /api/runs/:id/messages while running');
  assert.ok(app.includes('查看过程'), 'app.js should label the folded process toggle');
  assert.ok(app.includes('已暂停'), 'tray should show paused state after Stop');
  assert.ok(app.includes('排队中') && app.includes('已送达'), 'tray/message states queued/delivered');
  assert.ok(app.includes('立即发送') && app.includes('恢复发送') && app.includes('编辑') && app.includes('删除') && app.includes('重试'));
  assert.ok(app.includes('与上方最终回复相同，已合并显示'), 'process dedup marker (merged into final reply)');
  assert.ok(app.includes('sessionStorage'), 'expanded turns remembered per session');
  assert.ok(/e\.shiftKey/.test(app) && /isComposing/.test(app) && /compositionstart/.test(app), 'Enter/Shift+Enter/IME handling');
  assert.ok(html.includes('回到最新'), 'jump-to-latest button copy lives in index.html');
  assert.ok(app.includes('1500'), 'copy feedback lasts 1.5s');

  for (const cls of ['.queue-tray', '.queue-card', '.turn-summary-row', '.turn-process', '.work-run', '.jump-latest', '.tl-dup-final']) {
    assert.ok(css.includes(cls), `styles.css should define ${cls}`);
  }
  assert.ok(css.includes('200ms'), 'spinner shown only after 200ms');

  for (const phrase of [
    '运行中追加',
    '排队中',
    '已送达',
    '已取消',
    '已暂停',
    '查看过程',
    '默认折叠',
    '恢复发送',
    '立即发送',
    '跳到底部',
    'user.message',
  ]) {
    assert.ok(doc.includes(phrase), `boss-trial.md should mention "${phrase}"`);
  }
});

test('B3 new-session page + model selector + composer static contract', () => {
  const html = read('src/web/public/index.html');
  const app = read('src/web/public/app.js');
  const css = read('src/web/public/styles.css');

  // Compact summary row + config panel (no flat advanced card).
  for (const id of [
    'new-agent-chip',
    'model-trigger-new',
    'model-trigger-session',
    'config-summary',
    'config-summary-text',
    'config-panel',
    'composer-permission-chip',
    'model-menu',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `index.html should contain id="${id}"`);
  }
  assert.ok(html.includes('Claude Code · 可改文件并运行命令 · 默认模型'), 'default summary row copy');
  assert.ok(html.includes('placeholder="要完成什么？"'), 'new-session composer placeholder is short');
  assert.ok(html.includes('placeholder="继续说点什么…"'), 'session composer placeholder is short');
  assert.ok(html.includes('高级 · 完全访问（谨慎）') || app.includes('高级 · 完全访问（谨慎）'), 'full-access lives in nested advanced');
  assert.ok(!html.includes('高级（agent 与权限）'), 'flat advanced (agent + permission) card is gone');
  assert.ok(!html.includes('composer-advanced'), 'old <details> advanced block is gone');
  assert.ok(app.includes('config-summary'), 'app wires the compact summary row');
  assert.ok(app.includes('config-panel'), 'app renders the compact config panel');

  // Model selector + per-agent model list + session model persistence.
  for (const fn of [
    'openModelMenu',
    'closeModelMenu',
    'positionModelMenu',
    'setConfigPanelOpen',
    'updateSessionModel',
    'updateSessionModelControls',
    'agentModels',
    'agentDefaultModel',
    'modelDisplayName',
  ]) {
    assert.ok(
      app.includes(`function ${fn}`) || new RegExp(`(const|let|var)\\s+${fn}\\b`).test(app),
      `app.js should define ${fn}`,
    );
  }
  assert.ok(app.includes('agent.models'), 'model list comes from /api/agents data');
  assert.ok(/model:\s*normalizeModelValue\(state\.selectedModel\)/.test(app), 'new session submits model');
  assert.ok(/method:\s*'PATCH'[\s\S]{0,120}body:\s*\{\s*model:\s*next\s*\}/.test(app), 'session model change PATCHes the session');
  assert.ok(/body:\s*\{\s*goal,\s*model:\s*normalizeModelValue\(session\.model\)\s*\}/.test(app), 'turns carry the session model');
  assert.ok(html.includes('aria-haspopup="menu"'), 'model triggers expose a menu popup');

  // CSS: big composer + shared toolbar + menus.
  for (const token of [
    '.composer-toolbar',
    '.model-trigger',
    '.model-menu',
    '.model-menu-item',
    '.config-summary',
    '.config-panel',
    '.config-option',
    '.permission-chip',
    'border-radius: 16px',
    'min-height: 64px',
    'min-height: 72px',
  ]) {
    assert.ok(css.includes(token), `styles.css should contain ${token}`);
  }
  assert.ok(/@media \(max-width: 760px\)/.test(css), 'responsive breakpoint retained');
});

test('shell trial launcher + docs are for the multi-session shell build (serve, no provider flag, no verification step)', () => {
  const launcher = read('scripts/start-baton.mjs');
  const cmd = read('start-baton.cmd');
  const ps1 = read('start-baton.ps1');
  const envExample = read('.env.example');
  const doc = read('docs/architecture/boss-trial.md');

  assert.ok(launcher.includes("'serve'"));
  assert.ok(launcher.includes("'--port'"));
  assert.ok(launcher.includes("'--data-dir'"));
  assert.ok(launcher.includes('--no-open'));
  assert.ok(!launcher.includes("'--provider'"), 'shell launcher must not pass the retired --provider flag');
  assert.ok(launcher.includes('/api/health'));
  assert.ok(launcher.includes('/api/agents'));
  assert.ok(launcher.includes('baton-trial'));
  assert.ok(launcher.includes('.baton'));
  assert.ok(!/console\.(log|error)\([^)]*process\.env/.test(launcher), 'launcher must not print env values');

  assert.ok(cmd.includes('scripts/start-baton.mjs'));
  assert.ok(ps1.includes('scripts\\start-baton.mjs'));
  assert.ok(envExample.includes('ANTHROPIC_BASE_URL'));
  assert.ok(envExample.includes('.gitignore'));

  for (const phrase of [
    '添加项目',
    '新建会话',
    '默认权限档',
    '导出 patch',
    '未归属 / 旧原型',
    '旧原型',
    '已知限制',
    '不设步数/时间预算',
    '不做独立验证',
    '多轮会话',
    '继续这个会话',
    '续聊',
    'Markdown',
    '左侧',
  ]) {
    assert.ok(doc.includes(phrase), `boss-trial.md should mention "${phrase}"`);
  }
});
