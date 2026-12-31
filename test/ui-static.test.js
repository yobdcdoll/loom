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
  assert.ok(app.includes('loom.expandedProjects'));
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
  assert.ok(app.includes('Edit files and run commands'));
  assert.ok(app.includes('Full access (use with care)'));
  assert.ok(app.includes('Read-only'));
  assert.ok(/id="session-stop-btn"[^>]*class="secondary sm danger"/.test(html), 'session stop is a danger secondary button');
  assert.ok(/id="stop-btn"[^>]*class="secondary sm danger"/.test(html), 'run stop is a danger secondary button');
  assert.ok(html.includes('id="session-title-text"'), 'session title is plain text, not an input box');
  assert.ok(html.includes('id="session-more"'), 'session metadata folded into ... details');
  assert.ok(html.includes('id="session-running-bar"'), 'prominent running status bar');
  assert.ok(html.includes('id="queue-toggle-btn"'), 'tray collapse/expand toggle');

  // Markdown code block header: copy + wrap toggles.
  assert.ok(markdown.includes('data-md-wrap'));
  assert.ok(markdown.includes('Wrap lines'));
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
  assert.ok(app.includes('View process'), 'app.js should label the folded process toggle');
  assert.ok(app.includes('Paused'), 'tray should show paused state after Stop');
  assert.ok(app.includes('Queued') && app.includes('Delivered'), 'tray/message states queued/delivered');
  assert.ok(app.includes('Send now') && app.includes('Resume sending') && app.includes('Edit') && app.includes('Delete') && app.includes('Retry'));
  assert.ok(app.includes('Same as the final reply above; merged'), 'process dedup marker (merged into final reply)');
  assert.ok(app.includes('sessionStorage'), 'expanded turns remembered per session');
  assert.ok(/e\.shiftKey/.test(app) && /isComposing/.test(app) && /compositionstart/.test(app), 'Enter/Shift+Enter/IME handling');
  assert.ok(html.includes('Back to latest'), 'jump-to-latest button copy lives in index.html');
  assert.ok(app.includes('1500'), 'copy feedback lasts 1.5s');

  for (const cls of ['.queue-tray', '.queue-card', '.turn-summary-row', '.turn-process', '.work-run', '.jump-latest', '.tl-dup-final']) {
    assert.ok(css.includes(cls), `styles.css should define ${cls}`);
  }
  assert.ok(css.includes('200ms'), 'spinner shown only after 200ms');

  for (const phrase of [
    'append during run',
    'Queued',
    'Delivered',
    'cancelled',
    'Paused',
    'View process',
    'collapsed by default',
    'Resume sending',
    'Send now',
    'Jump to bottom',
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
  assert.ok(html.includes('Claude Code · Edit files and run commands · Default model'), 'default summary row copy');
  assert.ok(html.includes('placeholder="What do you want to accomplish?"'), 'new-session composer placeholder is short');
  assert.ok(html.includes('placeholder="Say something more…"'), 'session composer placeholder is short');
  assert.ok(html.includes('Advanced · Full access (use with care)') || app.includes('Advanced · Full access (use with care)'), 'full-access lives in nested advanced');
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
  const launcher = read('scripts/start-loom.mjs');
  const cmd = read('start-loom.cmd');
  const ps1 = read('start-loom.ps1');
  const envExample = read('.env.example');
  const doc = read('docs/architecture/boss-trial.md');

  assert.ok(launcher.includes("'serve'"));
  assert.ok(launcher.includes("'--port'"));
  assert.ok(launcher.includes("'--data-dir'"));
  assert.ok(launcher.includes('--no-open'));
  assert.ok(!launcher.includes("'--provider'"), 'shell launcher must not pass the retired --provider flag');
  assert.ok(launcher.includes('/api/health'));
  assert.ok(launcher.includes('/api/agents'));
  assert.ok(launcher.includes('loom-trial'));
  assert.ok(launcher.includes('.loom'));
  assert.ok(!/console\.(log|error)\([^)]*process\.env/.test(launcher), 'launcher must not print env values');

  assert.ok(cmd.includes('scripts/start-loom.mjs'));
  assert.ok(ps1.includes('scripts\\start-loom.mjs'));
  assert.ok(envExample.includes('ANTHROPIC_BASE_URL'));
  assert.ok(envExample.includes('.gitignore'));

  for (const phrase of [
    'Add project',
    'New session',
    'default permission',
    'export patch',
    'Unassigned / legacy prototype',
    'prototype',
    'Known limitations',
    'step/time budget',
    'independent verification',
    'multi-turn',
    'Continue this session',
    'continuation',
    'Markdown',
    'left',
  ]) {
    assert.ok(doc.includes(phrase), `boss-trial.md should mention "${phrase}"`);
  }
});

test('round 4: bottom-anchored composer, add-project modal, subagent display, theme + settings', () => {
  const html = read('src/web/public/index.html');
  const app = read('src/web/public/app.js');
  const css = read('src/web/public/styles.css');
  const doc = read('docs/architecture/boss-trial.md');

  // 1) New-session page: scrollable content + bottom-anchored composer (same composer component).
  for (const id of ['new-session-scroll', 'new-session-dock', 'new-session-composer', 'new-permission-chip', 'config-summary', 'config-panel', 'new-agent-chip', 'model-trigger-new', 'goal-samples']) {
    assert.ok(html.includes(`id="${id}"`), `index.html should contain id="${id}"`);
  }
  assert.ok(/id="view-new-session"[^>]*class="view view-new-session"/.test(html), 'new session view has its own flex layout class');
  assert.ok(html.includes('class="composer new-session-composer"'), 'new session reuses the shared .composer control');
  const dockPos = html.indexOf('id="new-session-dock"');
  const samplesPos = html.indexOf('id="goal-samples"');
  assert.ok(samplesPos > 0 && dockPos > 0 && samplesPos < dockPos, 'samples live in the top content area, composer dock below');
  for (const token of ['.view.view-new-session', '.new-session-scroll', '.new-session-dock', '.new-session-dock-inner', '.new-session-config .config-panel']) {
    assert.ok(css.includes(token), `styles.css should define ${token}`);
  }
  assert.ok(css.includes('height: 100%'), 'new session view fills the main area for bottom anchoring');

  // 2) Add project is a modal dialog (no inline sidebar form).
  assert.ok(html.includes('<dialog id="add-project-dialog"'), 'add-project uses a native <dialog>');
  assert.ok(html.includes('aria-modal="true"'), 'dialog declares aria-modal');
  assert.ok(html.includes('id="add-project-form"'), 'add-project form id kept');
  assert.ok(html.includes('id="add-project-close"'), 'dialog close button');
  assert.ok(!/class="add-project"/.test(html), 'old inline sidebar form is gone');
  for (const fn of ['openAddProjectDialog', 'closeAddProjectDialog', 'onAddProjectClosed', 'submitAddProject']) {
    assert.ok(app.includes(`function ${fn}`) || app.includes(`async function ${fn}`), `app.js should define ${fn}`);
  }
  assert.ok(app.includes('showModal'), 'dialog opens with showModal()');
  assert.ok(app.includes('trapDialogFocus'), 'modal dialogs trap Tab focus inside');
  assert.ok(app.includes('Back to project') || app.includes('focus()'), 'focus management present');
  assert.ok(app.includes('This directory was not found; check the path'), 'human-readable missing-dir error');
  assert.ok(app.includes('This directory cannot be read; check permissions'), 'human-readable permission error');
  assert.ok(app.includes('This project has already been added'), 'human-readable duplicate error');
  assert.ok(css.includes('dialog.modal') && css.includes('dialog.modal::backdrop'), 'dialog + backdrop styling');

  // 3) Subagent display: nested process model + clickable entry to the read-only view.
  for (const fn of ['ensureSubagentStep', 'renderProcessSteps', 'addActivityStep', 'buildStepContent']) {
    assert.ok(app.includes(`function ${fn}`), `app.js should define ${fn}`);
  }
  assert.ok(app.includes('parentToolUseId'), 'frontend routes activities by parentToolUseId');
  assert.ok(app.includes("kind === 'subagent'"), 'frontend handles kind=subagent');
  assert.ok(app.includes('Subagent'), 'subagent label copy');
  assert.ok(read('src/web/public/subagent-model.js').includes("resultTitle: 'Subagent result'"), 'subagent result section');
  for (const cls of ['.subagent-step', '.subagent-summary', '.subagent-body', '.subagent-timeline']) {
    assert.ok(css.includes(cls), `styles.css should define ${cls}`);
  }
  assert.ok(!/subagent[\s\S]{0,400}send (?:a )?message to (?:the )?subagent/i.test(app), 'no fake chat-with-subagent UI');

  // 4) Theme: light token block + matchMedia logic + data-theme.
  assert.ok(css.includes(':root[data-theme="light"]'), 'light token block keyed by html[data-theme]');
  assert.ok(css.includes('@media (prefers-color-scheme: light)'), 'prefers-color-scheme media rule present');
  assert.ok(css.includes('#F4F5F6') && css.includes('#17191C') && css.includes('#FFFFFF'), 'light tokens from docs/ui-craft.md §2.2');
  assert.ok(html.includes('id="theme-options"') && html.includes('data-theme-value="system"') && html.includes('data-theme-value="dark"') && html.includes('data-theme-value="light"'));
  for (const fn of ['applyTheme', 'resolveTheme', 'wireThemeMedia', 'setThemeMode']) {
    assert.ok(app.includes(`function ${fn}`) || app.includes(`async function ${fn}`), `app.js should define ${fn}`);
  }
  assert.ok(app.includes('matchMedia'), 'follows system color scheme');
  assert.ok(app.includes('addEventListener(\'change\'') || app.includes('addEventListener("change"'), 'listens for system theme changes');
  assert.ok(html.includes("dataset.theme"), 'pre-paint theme script sets data-theme before first paint');
  assert.ok(html.includes("localStorage.getItem('loom.themeMode')") && html.includes("|| 'dark'"), 'pre-paint script defaults to dark and reads the LOOM key');
  assert.ok(app.includes("localStorage.setItem('loom.themeMode'") && !app.includes("localStorage.setItem('baton."), 'theme cache uses LOOM keys (legacy baton.* only migrated)');

  // 5) Settings: sidebar gear entry + minimal dialog with exactly the four blocks.
  assert.ok(html.includes('id="settings-btn"') && html.includes('#i-gear'), 'sidebar settings gear button');
  assert.ok(html.includes('id="session-settings-btn"'), 'session ⋯ menu also has a settings entry');
  assert.ok(html.includes('<dialog id="settings-dialog"'), 'settings dialog');
  assert.ok(html.includes('/OFL.txt') && html.includes('SIL OFL 1.1'), 'about block links the font license');
  for (const id of ['theme-options', 'settings-default-agent', 'settings-default-model', 'settings-data-dir', 'settings-copy-dir', 'settings-open-dir', 'settings-version', 'settings-close']) {
    assert.ok(html.includes(`id="${id}"`), `settings dialog should contain id="${id}"`);
  }
  for (const text of ['Appearance · Theme', 'Defaults · Default agent and default model', 'Data · Data directory', 'About', 'System', 'Dark', 'Light', 'Open folder', 'LOOM']) {
    assert.ok(html.includes(text), `settings dialog should contain "${text}"`);
  }
  assert.ok(!/DSH/.test(html), 'UI must not mention DSH yet');
  // Second runtime agent: Codex is data-driven from /api/agents (icon, labels, capabilities).
  assert.ok(html.includes('<symbol id="i-codex"'), 'icon sprite defines the Codex icon');
  assert.ok(app.includes("agent.id === 'codex'"), 'agent selector renders Codex from /api/agents data');
  assert.ok(app.includes('agent.capabilities'), 'UI reads agent capability flags from /api/agents');
  assert.ok(app.includes('supportsFollowup'), 'UI reads supportsFollowup capability');
  assert.ok(app.includes('does not support appending messages while running; you can continue chatting after this turn ends'), 'Codex mid-run append disabled copy');
  assert.ok(!app.includes('即将支持'), 'no coming-soon placeholder for Codex');
  for (const fn of ['loadSettings', 'renderSettingsUi', 'openSettingsDialog', 'closeSettingsDialog', 'openDataDir', 'onDefaultAgentChange', 'onDefaultModelChange']) {
    assert.ok(app.includes(`function ${fn}`) || app.includes(`async function ${fn}`), `app.js should define ${fn}`);
  }
  for (const endpoint of ['/api/settings', '/api/settings/open-data-dir']) {
    assert.ok(app.includes(endpoint), `app.js should call ${endpoint}`);
  }
  assert.ok(/method:\s*'PATCH'/.test(app), 'settings changes PATCH the server');
  assert.ok(app.includes('settings.defaultAgent') && app.includes('settings.defaultModel'), 'new session preselects default agent/model');
  assert.ok(css.includes('.settings-dialog') && css.includes('.segmented-item') && css.includes('.settings-select'));

  // Docs updated with the round 4 wording.
  for (const phrase of ['Round 4', 'dialog', 'subagent', 'Follow system', 'Light', 'Settings', 'data directory', 'cannot send messages to a subagent']) {
    assert.ok(doc.includes(phrase), `boss-trial.md should mention "${phrase}"`);
  }
});

test('folder picker UI + QA round-4 fixes (R4-02 theme migration, R4-03 subagent note, R4-04 separators)', () => {
  const html = read('src/web/public/index.html');
  const app = read('src/web/public/app.js');
  const css = read('src/web/public/styles.css');
  const doc = read('docs/architecture/boss-trial.md');

  // 1) Add-project modal: system folder picker as the primary path, manual input folded away.
  assert.ok(html.includes('id="pick-folder-btn"'), 'primary pick-folder button exists');
  assert.ok(html.includes('Select folder…'), 'pick button copy');
  assert.ok(/id="pick-folder-btn"[^>]*class="primary/.test(html), 'pick button is a primary action');
  const dirInput = /<input[^>]*id="new-project-dir"[^>]*>/.exec(html);
  assert.ok(dirInput, 'path display input exists');
  assert.ok(/\breadonly\b/.test(dirInput[0]), '#new-project-dir is readonly (filled by the picker)');
  assert.ok(html.includes('id="new-project-dir-copy"'), 'copy-path button exists');
  assert.ok(html.includes('<details id="manual-path-details"'), 'manual input is folded in a details block');
  assert.ok(!/<details id="manual-path-details"[^>]*\bopen\b/.test(html), 'manual input is collapsed by default');
  assert.ok(html.includes('<summary>Enter path manually</summary>'), 'manual input summary copy');
  const manualInput = /<input[^>]*id="manual-project-dir"[^>]*>/.exec(html);
  assert.ok(manualInput, 'manual path input exists');
  assert.ok(!/\breadonly\b/.test(manualInput[0]), 'manual path input is editable');
  assert.ok(html.includes('Choose a project folder on this machine'), 'subtitle describes picking a folder');

  for (const fn of ['pickProjectFolder', 'setAddProjectDir', 'resetAddProjectForm', 'pickProjectInitialDir']) {
    assert.ok(app.includes(`function ${fn}`) || app.includes(`async function ${fn}`), `app.js should define ${fn}`);
  }
  assert.ok(app.includes('/api/fs/pick-directory'), 'app calls the local Web picker endpoint');
  assert.ok(app.includes('__TAURI_INTERNALS__'), 'app detects the Tauri desktop shell');
  assert.ok(app.includes("invoke('pick_directory'"), 'desktop branch invokes the native pick_directory command');
  assert.ok(app.includes('initialDir'), 'picker receives the current input as an initialDir hint');
  for (const phrase of [
    'A folder picker window is already open; finish or cancel it first',
    'Could not open the system folder picker; enter the path manually',
    'The system folder picker is not supported on this platform',
    'timed out',
    'No folder selected yet',
  ]) {
    assert.ok(app.includes(phrase), `app.js should surface "${phrase}" inline`);
  }
  assert.ok(html.includes('Choose a project folder on this machine'), 'subtitle describes picking a folder');
  for (const cls of ['.pick-folder-row', '.pick-folder-btn', '.picked-path-row', '.manual-path', '.manual-path > summary']) {
    assert.ok(css.includes(cls), `styles.css should define ${cls}`);
  }
  assert.ok(/\.pick-folder-btn\s*\{[^}]*height:\s*40px/.test(css), 'pick button is >= 32px tall');
  assert.ok(/\.manual-path > summary\s*\{[^}]*min-height:\s*32px/.test(css), 'manual summary target is >= 32px');
  assert.ok(doc.includes('Choose folder…') && doc.includes('Enter path manually'), 'boss-trial.md documents the new add-project flow');

  // 2) R4-02: legacy baton.themeMode=light is handed to the server settings once.
  assert.ok(app.includes("'baton.themeMode'") && app.includes('loom.legacyThemeMigrated'), 'one-time migration marker exists');
  assert.ok(app.includes('function migrateLegacyThemeToServer') || app.includes('async function migrateLegacyThemeToServer'), 'server handoff helper exists');
  assert.ok(app.includes('pendingLegacyThemeMode'), 'legacy theme value is captured at startup');
  assert.ok(app.includes('migrateLegacyThemeToServer(data.theme)'), 'loadSettings applies the legacy theme before applyTheme');
  assert.ok(/apiJson\('\/api\/settings',\s*\{\s*method:\s*'PATCH',\s*body:\s*\{\s*theme:\s*legacyMode\s*\}/.test(app), 'legacy theme is PATCHed to /api/settings');
  assert.ok(/loomMode === null \|\| loomMode === oldMode/.test(app), 'manual LOOM theme choices are not overwritten');

  // 3) R4-03 (superseded by slice 5): the one-shot limitation notice lives in the subagent view.
  assert.ok(html.includes('id="subagent-note"') && html.includes('class="subagent-note"'), 'subagent note element is rendered');
  assert.ok(app.includes('els.subagentNote.textContent = SUBAGENT_COPY.notice'), 'app fills the one-shot notice copy from the model');
  assert.ok(app.includes("from './subagent-model.js'"), 'app.js imports the pure subagent model');
  assert.ok(read('src/web/public/subagent-model.js').includes("Read-only subagent view. This subagent ran once and returned its result to the main agent"), 'one-shot notice copy (experience.md)');
  assert.ok(css.includes('.subagent-note'), 'subagent note has styling');

  // 4) R4-04: separators use a >= 4.5:1 token in both themes (not --text-disabled).
  for (const sel of ['.crumb-sep', '.dot-sep', '.turn-summary-sep']) {
    const block = new RegExp(`\\${sel}\\s*\\{[^}]*color:\\s*var\\(--text-muted\\)`).test(css);
    assert.ok(block, `${sel} uses --text-muted`);
  }
  assert.ok(/\.final-time::before\s*\{[^}]*color:\s*var\(--text-muted\)/.test(css), 'final-time dot separator uses --text-muted');
  assert.ok(!/\.(crumb-sep|dot-sep|turn-summary-sep)\s*\{[^}]*--text-disabled/.test(css), 'no separator falls back to --text-disabled');
});

test('visibility slice 1: sidebar Running section contract (HTML/CSS/JS/docs, English default)', () => {
  const html = read('src/web/public/index.html');
  const app = read('src/web/public/app.js');
  const css = read('src/web/public/styles.css');
  const server = read('src/web/server.js');
  const doc = read('docs/architecture/boss-trial.md');

  // 1) HTML: pinned section under the brand row and above the project tree; hidden by default.
  for (const id of ['running-section', 'running-heading', 'running-count', 'running-list']) {
    assert.ok(html.includes(`id="${id}"`), `index.html should contain id="${id}"`);
  }
  // Slice 3 moved the brand into the 48px rail and added the sidebar search
  // above Running; the Running section still sits above the project tree.
  const railPos = html.indexOf('<nav class="rail"');
  const brandPos = html.indexOf('id="rail-brand"');
  const sidebarPos = html.indexOf('<aside class="sidebar"');
  const searchPos = html.indexOf('id="sidebar-search"');
  const runningPos = html.indexOf('id="running-section"');
  const projectsPos = html.indexOf('id="project-list"');
  assert.ok(railPos > 0 && brandPos > railPos && sidebarPos > brandPos, 'brand lives in the leftmost rail');
  assert.ok(searchPos > sidebarPos && runningPos > searchPos, 'Running section sits below the sidebar search');
  assert.ok(runningPos < projectsPos, 'Running section sits above the project tree');
  const runningTag = html.slice(html.lastIndexOf('<section', runningPos), html.indexOf('>', runningPos) + 1);
  assert.ok(/\bhidden\b/.test(runningTag), 'Running section starts hidden when no run is active');
  assert.ok(html.includes('>Running</h2>'), 'English header label "Running"');
  assert.ok(/id="running-heading"[^>]*>Running/.test(html), 'Running heading id is wired');

  // 2) JS: SSE snapshot + 2s polling fallback, render, click-to-open, live elapsed, keyboard, hide on empty.
  for (const fn of [
    'renderRunningSection',
    'openActiveRun',
    'runningActivityText',
    'runningModelLabel',
    'runningAgentModelLabel',
    'runningElapsedText',
    'updateRunningElapsed',
    'ensureRunningElapsedTimer',
    'stopRunningElapsedTimer',
    'applyActiveRuns',
    'sortActiveRuns',
    'fetchActiveRuns',
    'startActiveRunsStream',
    'startActiveRunsPolling',
    'stopActiveRunsPolling',
    'wireRunningListKeyboard',
  ]) {
    assert.ok(app.includes(`function ${fn}`), `app.js should define ${fn}`);
  }
  assert.ok(app.includes("new EventSource('/api/active-runs/events')"), 'Running section subscribes to the active-runs SSE stream');
  assert.ok(app.includes("fetchActiveRuns") && app.includes("'/api/active-runs'"), 'Running section reads the snapshot endpoint');
  assert.ok(app.includes("addEventListener('snapshot'"), 'SSE snapshot events are handled');
  assert.ok(app.includes('2000'), 'polling fallback uses a 2s interval');
  assert.ok(app.includes('openSession(run.sessionId)'), 'clicking a running session reuses openSession');
  assert.ok(app.includes('selectProject(run.projectId'), 'clicking a non-session run falls back to selectProject');
  assert.ok(app.includes('els.runningSection.hidden = true'), 'section is hidden when the list is empty');
  assert.ok(app.includes('els.runningSection.hidden = false'), 'section is shown when runs exist');
  assert.ok(app.includes('els.runningCount.textContent = String(count)'), 'count badge updates');
  assert.ok(app.includes('`Running, ${count} ${count === 1 ? \'session\' : \'sessions\'}`'), 'screen-reader label groups header + count');
  assert.ok(app.includes("event.key !== 'ArrowDown' && event.key !== 'ArrowUp'"), 'arrow keys move between running rows');
  assert.ok(app.includes(".focus()"), 'keyboard navigation focuses rows');
  assert.ok(app.includes("'Untitled session'") && app.includes("'Default'") && app.includes("'Unassigned'"), 'English fallbacks');
  assert.ok(app.includes('setInterval(updateRunningElapsed, 1000)'), 'elapsed time ticks live');
  assert.ok(app.includes('text-overflow: ellipsis') || css.includes('text-overflow: ellipsis'), 'truncation handled in CSS');

  // 3) CSS: 272px sidebar with independent column layout, height cap + internal scroll, animation + reduced motion.
  for (const token of [
    '.running-section',
    '.running-head',
    '.running-count',
    '.running-list',
    '.running-item',
    '.running-row',
    '.running-spinner',
    '.running-body',
    '.running-top',
    '.running-title',
    '.running-meta',
    '.running-project',
    '.running-agent',
    '.running-elapsed',
    '.running-activity',
    '@keyframes loom-running-pulse',
  ]) {
    assert.ok(css.includes(token), `styles.css should contain ${token}`);
  }
  assert.ok(css.includes('--sidebar-w: 272px'), 'sidebar stays 272px');
  assert.ok(/\.running-section\s*\{[^}]*max-height:\s*184px/.test(css), 'Running section height is capped at ~184px');
  assert.ok(/\.running-list\s*\{[^}]*overflow-y:\s*auto/.test(css), 'Running list scrolls internally');
  assert.ok(/\.running-list\s*\{[^}]*overflow-x:\s*hidden/.test(css), 'Running list never scrolls horizontally');
  assert.ok(/\.running-row\s*\{[^}]*height:\s*40px/.test(css), 'each Running row is 40px tall');
  assert.ok(/\.running-spinner\s*\{[^}]*width:\s*6px/.test(css), 'status dot is 6px');
  assert.ok(/\.running-row:focus-visible/.test(css), 'rows expose a visible focus ring');
  const runningBlock = /\.running-section\s*\{[^}]*\}/.exec(css)?.[0] ?? '';
  assert.ok(!/position:\s*(fixed|absolute)/.test(runningBlock), 'Running section stays in the sidebar column flow (no viewport-fixed offsets)');
  assert.ok(!/\bleft:\s*\d/.test(runningBlock), 'no hard-coded left offset on the Running section');
  const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.ok(reduced.includes('.running-spinner'), 'reduced-motion disables the Running pulse animation');
  assert.ok(css.includes(':root[data-theme="light"]') && css.includes('var(--text-muted)'), 'Running styles use shared dark/light tokens');

  // 4) Server: snapshot + SSE endpoints exist with snapshot event framing.
  assert.ok(server.includes("pathname === '/api/active-runs'"), 'server exposes GET /api/active-runs');
  assert.ok(server.includes("pathname === '/api/active-runs/events'"), 'server exposes GET /api/active-runs/events');
  assert.ok(server.includes('event: snapshot'), 'SSE pushes named snapshot events');
  assert.ok(server.includes("req.on('close', cleanup)"), 'SSE listeners are cleaned up on disconnect');

  // 5) Docs: English section describing the Running slice.
  for (const phrase of ['Running section', '/api/active-runs', '/api/active-runs/events', 'lastActivity', 'startedAt']) {
    assert.ok(doc.includes(phrase), `boss-trial.md should mention "${phrase}"`);
  }
});

test('visibility slice 2: transcript export/preview dialog contract + slice 1 P3 fixes (English default)', () => {
  const html = read('src/web/public/index.html');
  const app = read('src/web/public/app.js');
  const css = read('src/web/public/styles.css');
  const server = read('src/web/server.js');
  const doc = read('docs/architecture/transcript-export.md');
  const trial = read('docs/architecture/boss-trial.md');

  // 1) Entry points in the session ⋯ menu: Preview transcript + Export transcript….
  for (const id of [
    'session-preview-transcript-btn',
    'session-export-transcript-btn',
    'transcript-dialog',
    'transcript-title',
    'transcript-close',
    'transcript-cancel',
    'transcript-download',
    'transcript-preview-link',
    'transcript-redact',
    'transcript-native-logs',
    'transcript-error',
    'transcript-status',
    'transcript-session-summary',
    'transcript-context-note',
    'transcript-warning',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `index.html should contain id="${id}"`);
  }
  const menuPos = html.indexOf('id="session-more"');
  const exportPos = html.indexOf('id="session-export-transcript-btn"');
  const detailPos = html.indexOf('id="session-detail-dir"');
  assert.ok(menuPos > 0 && exportPos > menuPos && exportPos < detailPos, 'Export transcript entry lives in the session ⋯ menu');
  assert.ok(html.includes('>Preview transcript</span>'), 'Preview transcript entry copy');
  assert.ok(html.includes('>Export transcript…</span>'), 'Export transcript… entry copy');

  // 2) Dialog is a native modal with English copy, redaction default ON, disabled native logs, warnings.
  const dialogTag = html.slice(html.indexOf('<dialog id="transcript-dialog"'), html.indexOf('>', html.indexOf('<dialog id="transcript-dialog"')) + 1);
  assert.ok(/class="modal transcript-dialog"/.test(dialogTag), 'transcript dialog reuses the shared modal style');
  assert.ok(/role="dialog"/.test(dialogTag) && /aria-modal="true"/.test(dialogTag), 'transcript dialog is modal and labelled');
  assert.ok(/aria-labelledby="transcript-title"/.test(dialogTag), 'transcript dialog labels its title');
  assert.ok(/Export transcript<\/h2>/.test(html), 'English dialog title');
  for (const phrase of [
    "Recorded session events only. This is not the model's full context",
    'JSONL (normalized records, one JSON object per line)',
    'HTML preview (self-contained single file, opens offline)',
    'Redact common secrets (best-effort)',
    'Best-effort only — patterns can miss secrets. Check the file before sharing.',
    'Heads up: transcripts record prompts, file paths, command output, environment values and anything the agent printed. They may contain secrets or personal data. Review before sharing.',
    'Include raw native agent logs (uncleaned; may contain more)',
    "Native logs aren't available for this agent yet.",
    'Size limit: large sessions are capped at 20 MiB of transcript records.',
    'Preview HTML',
    'Download',
  ]) {
    assert.ok(html.includes(phrase), `index.html transcript dialog should include "${phrase.slice(0, 60)}"`);
  }
  const contextNote = html.slice(html.indexOf('id="transcript-context-note"'), html.indexOf('</p>', html.indexOf('id="transcript-context-note"')));
  assert.ok(contextNote.includes("Recorded session events only. This is not the model's full context"), 'not-model-context note is visible in the dialog');
  assert.ok(/id="transcript-redact"[^>]*checked/.test(html), 'best-effort redaction is ON by default');
  assert.ok(/id="transcript-native-logs"[^>]*disabled/.test(html), 'native agent logs option is disabled (v0, D13)');
  assert.ok(!/id="transcript-native-logs"[^>]*checked/.test(html), 'native logs stay unchecked');
  assert.ok(/id="transcript-preview-link"[^>]*target="_blank"/.test(html), 'Preview HTML opens in a new tab');

  // 3) JS wiring: dialog open/close/focus, preview url, download with errors/size/redaction status.
  for (const fn of [
    'transcriptFormat',
    'transcriptRedactEnabled',
    'transcriptUrl',
    'transcriptPreviewUrl',
    'updateTranscriptPreviewLink',
    'openTranscriptDialog',
    'closeTranscriptDialog',
    'onTranscriptClosed',
    'openTranscriptPreview',
    'transcriptFetchErrorMessage',
    'downloadTranscript',
  ]) {
    assert.ok(app.includes(`function ${fn}`), `app.js should define ${fn}`);
  }
  assert.ok(app.includes('/transcript?format='), 'app.js calls the transcript API');
  assert.ok(app.includes('format=html') || app.includes("format: 'html'"), 'preview requests the HTML format');
  assert.ok(app.includes("x-loom-transcript-truncated"), 'download reports truncation from the API response');
  assert.ok(app.includes("x-loom-transcript-redaction"), 'download reports redaction from the API response');
  assert.ok(app.includes('trapDialogFocus(els.transcriptDialog, event)'), 'transcript dialog traps Tab focus');
  assert.ok(app.includes("els.transcriptDialog.addEventListener('close', onTranscriptClosed)"), 'closing restores focus');
  assert.ok(app.includes('if (event.target === els.transcriptDialog) closeTranscriptDialog()'), 'backdrop click closes the dialog');
  assert.ok(app.includes('event.key === \'Escape\'') || html.includes('<dialog'), 'Esc closes via native dialog');
  assert.ok(app.includes("els.transcriptDialog.showModal()"), 'uses native showModal for Esc/backdrop/focus');
  assert.ok(app.includes('This session no longer exists'), '404 friendly copy');
  assert.ok(app.includes('The export reached the 20 MiB limit and is marked as truncated'), 'truncation human message');
  assert.ok(app.includes('No turns recorded yet — the export contains session metadata only.'), 'empty/no-run session copy');
  assert.ok(app.includes('triggerDownload(text, filename, mime)'), 'download reuses triggerDownload with a MIME type');

  // 3b) P3 F2-03: dialog summary shows the real model (session.model → reportedModel → latest turn model → 'default').
  assert.ok(app.includes('function transcriptSessionModel'), 'app.js defines the dialog model helper');
  assert.ok(app.includes('const modelTxt = transcriptSessionModel(session);'), 'dialog summary uses the real model, not a generic default');
  assert.ok(!app.includes("const modelTxt = session.model || 'default';"), 'old session.model || default summary is gone');
  const modelFn = app.slice(app.indexOf('function transcriptSessionModel'), app.indexOf('function openTranscriptDialog'));
  assert.ok(modelFn.indexOf('session.model') < modelFn.indexOf('session.reportedModel'), 'explicit session model has priority');
  assert.ok(modelFn.indexOf('session.reportedModel') < modelFn.indexOf('turns[i]'), 'reported model beats the per-turn agent.session fallback');
  assert.ok(modelFn.includes("return 'default';"), "falls back to 'default' only when nothing is reported");

  // 3c) P3 F2-05: disabled native logs copy uses the exact D13 sentence and stays disabled.
  assert.ok(html.includes('title="Native logs aren\'t available for this agent yet."'), 'native logs label title uses D13 copy');
  assert.ok(html.includes('Native logs aren\'t available for this agent yet. LOOM does not locate or attach'), 'native logs note uses D13 copy');
  assert.ok(server.includes("Native logs aren't available for this agent yet."), 'API native=1 error uses D13 copy');

  // 4) CSS reuses theme tokens.
  for (const token of [
    '.transcript-dialog',
    '.transcript-form',
    '.transcript-context-note',
    '.transcript-warning',
    '.transcript-check.is-disabled',
    '.transcript-actions',
    '.btn-link',
    '.menu-actions',
  ]) {
    assert.ok(css.includes(token), `styles.css should contain ${token}`);
  }
  const dialogCss = /\.transcript-dialog\s*\{[^}]*\}/.exec(css)?.[0] ?? '';
  assert.ok(dialogCss.includes('width: 520px'), 'transcript dialog width matches modal style');

  // 5) Server route + docs pointers.
  assert.ok(server.includes("sub === 'transcript' && method === 'GET'"), 'server exposes GET /api/sessions/:id/transcript');
  assert.ok(server.includes("'x-loom-transcript-truncated'"), 'server sets the truncation header');
  assert.ok(server.includes("x-loom-transcript-redaction"), 'server sets the redaction header');

  for (const phrase of [
    'loom-transcript/1',
    'schemaVersion',
    '/api/sessions/:id/transcript',
    'redact=1|0',
    '[REDACTED]',
    '20 MiB',
    'not the model\'s full context',
    'Native agent logs',
    'Content-Disposition',
    'parentToolUseId',
    'Best-effort',
    'maxBytes',
  ]) {
    assert.ok(doc.toLowerCase().includes(phrase.toLowerCase()), `transcript-export.md should mention "${phrase}"`);
  }
  assert.ok(trial.includes('Export transcript') || trial.includes('/api/sessions/:id/transcript'), 'boss-trial.md should mention the transcript export entry');
  assert.ok(trial.includes('/api/sessions/:id/transcript'), 'boss-trial.md should mention the transcript API');

  // 6) Slice 1 QA P3-①: Running meta line stays inside the 272px sidebar; model is shortened, activity gets space, tooltips keep full text.
  assert.ok(app.includes('function runningModelFullLabel'), 'full model label helper exists for tooltips');
  assert.ok(app.includes("return clip((match && match.displayName) || raw, 18);"), 'running model label is shortened for the meta line');
  assert.ok(app.includes('agent.title = agentTooltip'), 'agent span keeps the full model in its tooltip');
  assert.ok(app.includes('row.title = `${titleText} — ${runningProjectLabel(run)} · ${agentTooltip}'), 'row tooltip keeps the full model text');
  const runningMetaBlock = /\.running-meta\s*\{[^}]*\}/.exec(css)?.[0] ?? '';
  assert.ok(/max-width:\s*100%/.test(runningMetaBlock) && /overflow:\s*hidden/.test(runningMetaBlock), 'running meta clips within its row');
  const runningAgentBlock = /\.running-agent\s*\{[^}]*\}/.exec(css)?.[0] ?? '';
  assert.ok(/min-width:\s*0/.test(runningAgentBlock), 'running agent segment can shrink (no forced 84px min-width)');
  assert.ok(/max-width:\s*\d+px/.test(runningAgentBlock), 'running agent segment is bounded');
  assert.ok(!/min-width:\s*84px/.test(runningAgentBlock), 'old fixed min-width that caused 8px overflow is gone');
  const runningActivityBlock = /\.running-activity\s*\{[^}]*\}/.exec(css)?.[0] ?? '';
  assert.ok(/flex:\s*1 1 0/.test(runningActivityBlock), 'running activity takes the remaining space first');
  assert.ok(/text-overflow:\s*ellipsis/.test(runningActivityBlock), 'activity truncates with ellipsis');

  // 7) Slice 1 QA P3-②: hidden branch resets ARIA/title state; shown branch updates it.
  assert.ok(app.includes("els.runningSection.setAttribute('aria-label', 'Running sessions');"), 'hidden branch resets the section aria-label');
  assert.ok(app.includes("els.runningHeading.removeAttribute('title')"), 'hidden branch resets the heading tooltip');
  assert.ok(app.includes("els.runningCount.setAttribute('aria-label', 'Running sessions')"), 'hidden branch resets the count aria-label');
  assert.ok(app.includes("els.runningCount.setAttribute('aria-label', label)"), 'shown branch updates the count aria-label');
  assert.ok(app.includes("els.runningCount.removeAttribute('title')"), 'hidden branch clears the count tooltip');
  assert.ok(html.includes('id="running-section" class="running-section" aria-label="Running sessions" role="region" hidden'), 'initial hidden markup carries the base aria-label');
});

test('visibility slice 4: right tool panel contract (Files / Diff / Preview / Transcript)', () => {
  const html = read('src/web/public/index.html');
  const app = read('src/web/public/app.js');
  const css = read('src/web/public/styles.css');
  const server = read('src/web/server.js');
  const doc = read('docs/architecture/right-panel.md');

  // Session view: center column + right panel; closed by default.
  for (const id of [
    'session-center',
    'session-panel-toggle',
    'right-panel',
    'right-panel-scrim',
    'right-panel-resize',
    'right-panel-tabs',
    'right-panel-body',
    'rp-close-btn',
    'rp-add-menu',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `index.html should contain id="${id}"`);
  }
  assert.ok(/<aside id="right-panel"[^>]*hidden/.test(html), 'right panel starts closed (D12)');
  assert.ok(/id="right-panel-tabs"[^>]*role="tablist"/.test(html), 'role=tablist');
  assert.ok(/id="right-panel-body"[^>]*role="tabpanel"/.test(html), 'role=tabpanel');
  assert.ok(/id="right-panel-resize"[^>]*aria-valuemin="360"/.test(html));
  assert.ok(/id="right-panel-resize"[^>]*aria-valuemax="480"/.test(html));

  // Tabs and English copy.
  for (const label of ['Files', 'Diff', 'Preview', 'Transcript']) {
    assert.ok(app.includes(`'${label}'`) || read('src/web/public/right-panel-model.js').includes(`'${label}'`), `tab label ${label}`);
  }
  for (const phrase of [
    'Changes in this session',
    'No changes yet in this session.',
    'Copy patch',
    'Export patch',
    'Binary/image preview is not available in this version.',
    'Transcript preview',
    'Preview transcript',
    'Export transcript…',
  ]) {
    assert.ok(app.includes(phrase) || read('src/web/public/right-panel-model.js').includes(phrase), `right panel copy ${phrase}`);
  }

  // Panel behaviour and timeline integration.
  assert.ok(app.includes("from './right-panel-model.js'"));
  assert.ok(app.includes('loom.rightPanel.sessions') || read('src/web/public/right-panel-model.js').includes('loom.rightPanel.sessions'));
  assert.ok(app.includes('rpOpenFile(') && app.includes('rpOpenDiff(') && app.includes('rpExportPatch('));
  assert.ok(app.includes("rpOpenDiff({ scope: 'turn', runId: view.runId })"), 'View diff from a turn card');
  assert.ok(app.includes('makeFileLinkButton(step.path)'), 'timeline file paths open the panel');
  assert.ok(app.includes('format=html&redact=1') && app.includes('srcdoc'), 'Transcript tab embeds slice-2 HTML preview');
  assert.ok(css.includes('@media (max-width: 959px)') && css.includes('.right-panel.is-drawer'), 'narrow drawer');
  assert.ok(css.includes('min-width: 360px') && css.includes('max-width: 480px'), 'panel width range');

  // Backend routes + docs.
  assert.ok(server.includes("sub === 'file' && method === 'GET'"));
  assert.ok(server.includes("sub === 'files' && method === 'GET'"));
  assert.ok(server.includes("sub === 'changes' && method === 'GET'"));
  assert.ok(doc.includes('GET /api/sessions/:id/file?path=<rel>'));
  assert.ok(doc.includes('OUTSIDE_PROJECT') && doc.includes('FILE_TOO_LARGE') && doc.includes('BINARY_FILE'));
  assert.ok(read('docs/architecture/boss-trial.md').includes('docs/architecture/right-panel.md'));
});

test('visibility slice 5: read-only subagent view + Main <-> subagent breadcrumb contract (English default)', () => {
  const html = read('src/web/public/index.html');
  const app = read('src/web/public/app.js');
  const css = read('src/web/public/styles.css');
  const model = read('src/web/public/subagent-model.js');
  const server = read('src/web/server.js');
  const doc = read('docs/architecture/subagent-view.md');

  // 1) Topbar breadcrumb slot (slice-5 reservation is now implemented).
  assert.ok(!html.includes('data-reserved="slice-5"'), 'slice-5 placeholder is no longer reserved');
  const crumbsStart = html.indexOf('<nav class="crumbs" aria-label="Breadcrumb">');
  const crumbsEnd = html.indexOf('</nav>', crumbsStart);
  const crumbs = html.slice(crumbsStart, crumbsEnd);
  for (const id of ['session-project-name', 'session-crumb-title', 'session-view-slot', 'subagent-crumb-chain', 'subagent-switch-btn', 'subagent-switch-label', 'subagent-menu']) {
    assert.ok(crumbs.includes(`id="${id}"`), `breadcrumb contains #${id}`);
  }
  assert.ok(/id="session-view-slot"[^>]*hidden/.test(crumbs), 'subagent breadcrumb slot starts hidden (no subagents -> unchanged layout)');
  assert.ok(/id="subagent-switch-btn"[^>]*aria-haspopup="listbox"/.test(crumbs), 'switch trigger has aria-haspopup=listbox');
  assert.ok(/id="subagent-switch-btn"[^>]*aria-expanded="false"/.test(crumbs), 'switch trigger starts collapsed');
  assert.ok(/id="subagent-switch-btn"[^>]*aria-controls="subagent-menu"/.test(crumbs), 'switch trigger controls the dropdown');
  assert.ok(/id="subagent-menu"[^>]*role="listbox"/.test(crumbs), 'dropdown is a listbox');

  // 2) Read-only subagent view markup: header/body/result/notice; no composer/input/send/stop controls.
  const viewStart = html.indexOf('<section id="subagent-view"');
  assert.ok(viewStart > 0, 'index.html has the subagent view');
  assert.ok(/<section id="subagent-view"[^>]*hidden/.test(html), 'subagent view starts hidden');
  const viewEnd = html.indexOf('<div class="session-dock">', viewStart);
  const subHtml = html.slice(viewStart, viewEnd > viewStart ? viewEnd : undefined);
  for (const id of [
    'subagent-view-title',
    'subagent-bg-chip',
    'subagent-status-badge',
    'subagent-duration',
    'subagent-origin',
    'subagent-counts',
    'subagent-prompt-box',
    'subagent-empty',
    'subagent-process',
    'subagent-result-section',
    'subagent-result-body',
    'subagent-note',
    'subagent-back-main',
  ]) {
    assert.ok(subHtml.includes(`id="${id}"`), `subagent view contains #${id}`);
  }
  assert.ok(subHtml.includes('class="subagent-notice"') && subHtml.includes('role="note"'), 'one-shot notice bar is present');
  assert.ok(subHtml.includes('>Back to Main</span>'), 'Back to Main button copy');
  for (const forbidden of ['<form', '<textarea', '<input', 'turn-send-btn', 'turn-goal', 'session-stop-btn', 'queue-tray', 'session-composer']) {
    assert.ok(!subHtml.includes(forbidden), `read-only subagent view must not include ${forbidden}`);
  }
  assert.ok(
    !/subagent-view[\s\S]{0,4000}id="(turn-form|queue-tray|session-stop-btn|turn-send-btn)"/.test(html.slice(viewStart, html.indexOf('<div class="session-dock">', viewStart))),
    'subagent view never embeds composer/queue/stop controls',
  );
  assert.ok(html.includes('id="session-subagent-notice"'), 'missing-target notice element exists');
  assert.ok(html.includes('class="tl-item subagent') || app.includes('tl-item subagent'), 'subagent entry row uses the timeline component family');

  // 3) One-shot copy (docs/experience.md exact sentence) + English-only copy.
  assert.ok(
    model.includes(
      "Read-only subagent view. This subagent ran once and returned its result to the main agent — it can't be messaged, resumed, or dispatched again from here. To try again, go back to Main and ask the main agent.",
    ),
    'exact one-shot notice copy from experience.md',
  );
  assert.ok(app.includes('els.subagentNote.textContent = SUBAGENT_COPY.notice'), 'notice bar is filled from the model copy');
  assert.ok(!app.includes('cannot message a subagent directly or resume it on its own'), 'old inline subagent note is retired');
  for (const [name, source] of [
    ['subagent model', model],
    ['subagent view HTML', subHtml],
    ['subagent docs', doc],
  ]) {
    assert.equal(/[\u3000-\u9fff]/.test(source), false, `${name} must be English-only`);
  }

  // 4) Read-only contract in CSS: hide composer dock/tray, main timeline, main head and Stop.
  const modeBlock = css.slice(css.indexOf('Read-only subagent view + Main <-> subagent breadcrumb'));
  assert.ok(/body\[data-session-mode=['"]subagent['"]\]\s*\.session-dock\s*\{[^}]*display:\s*none/.test(modeBlock), 'composer/tray dock hidden in subagent mode');
  assert.ok(/body\[data-session-mode=['"]subagent['"]\]\s*#session-turns\s*\{[^}]*display:\s*none/.test(modeBlock), 'main timeline hidden in subagent mode');
  assert.ok(/body\[data-session-mode=['"]subagent['"]\]\s*#session-stop-btn\s*\{[^}]*display:\s*none/.test(modeBlock), 'Stop hidden in subagent mode');
  for (const cls of [
    '.session-view-slot',
    '.subagent-crumb-chain',
    '.crumb-btn',
    '.subagent-switch',
    '.subagent-switch-btn',
    '.subagent-menu',
    '.subagent-menu-item',
    '.subagent-menu-group',
    '.subagent-missing-notice',
    '.subagent-view',
    '.subagent-view-head',
    '.subagent-view-title',
    '.subagent-meta-row',
    '.subagent-prompt-text',
    '.subagent-view-body',
    '.subagent-result-section',
    '.subagent-result-md',
    '.subagent-notice',
    '.subagent-back-btn',
    '.subagent-entry-status',
    '.subagent-spinner',
  ]) {
    assert.ok(modeBlock.includes(cls), `styles.css should define ${cls}`);
  }
  assert.ok(/\.subagent-summary\s*\{[^}]*min-height:\s*32px/.test(modeBlock) || /\.subagent-summary\s*\{[^}]*min-height:\s*32px/.test(css), 'subagent entry target is >= 32px');
  assert.ok(/\.crumb-btn\s*\{[^}]*min-height:\s*32px/.test(modeBlock), 'breadcrumb buttons are >= 32px');
  assert.ok(/\.subagent-menu-item\s*\{[^}]*min-height:\s*36px/.test(modeBlock), 'dropdown options are >= 32px');
  assert.ok(/\.subagent-back-btn\s*\{[^}]*min-height:\s*32px/.test(modeBlock), 'Back to Main button is >= 32px');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(modeBlock), 'subagent CSS reuses theme tokens (no raw hex palette)');
  assert.ok(modeBlock.includes('@media (max-width: 760px)'), 'narrow fallback for breadcrumb menu');

  // 5) JS wiring / pure model usage / live + replay consistency.
  assert.ok(app.includes("from './subagent-model.js'"), 'app.js imports the pure subagent model');
  for (const fn of [
    'collectSessionSubagents',
    'subagentOpenState',
    'resetSubagentMode',
    'renderSubagentNotice',
    'renderSubagentNavigation',
    'renderSubagentMenu',
    'openSubagentMenu',
    'closeSubagentMenu',
    'renderSubagentResult',
    'renderSubagentView',
    'applySubagentMode',
    'refreshSubagentUi',
    'enterSubagentView',
    'leaveSubagentView',
    'openSubagentForStep',
    'updateSubagentLiveDuration',
    'inSubagentMode',
  ]) {
    assert.ok(app.includes(`function ${fn}`), `app.js should define ${fn}`);
  }
  for (const imported of [
    'SUBAGENT_COPY',
    'SUBAGENT_STATUS_LABELS',
    'SUBAGENT_STATUS_TONES',
    'buildSubagentLabel',
    'collectSubagents',
    'createSubagentNavState',
    'deriveSubagentStatus',
    'findSubagent',
    'formatSubagentDuration',
    'groupSubagentsForMenu',
    'reduceSubagentNav',
    'resolveSubagentNav',
    'subagentDurationMs',
    'subagentsButtonLabel',
    'truncateSubagentLabel',
  ]) {
    assert.ok(app.includes(imported), `app.js imports ${imported}`);
  }
  assert.ok(app.includes("setAttribute('data-session-mode', 'subagent')"), 'subagent mode toggles the body attribute');
  assert.ok(app.includes("addEventListener('click', () => openSubagentForStep(step))"), 'subagent entry opens the read-only view');
  assert.ok(app.includes("btn.setAttribute('aria-label', `${SUBAGENT_COPY.openEntry}:"), 'entry exposes an aria label');
  assert.ok(app.includes('startedAt: eventTs'), 'subagent step records startedAt from the event ts');
  assert.ok(app.includes('targetStep.endedAt = eventTs'), 'tool_result records endedAt from the event ts');
  assert.ok(/if \(inSubagentMode\(\)\) return;\s*\n\s*if \(state\.sendingTurn\) return;/.test(app), 'submitTurn refuses to submit in subagent mode');
  assert.ok(app.includes('if (inSubagentMode()) return;') && app.includes('function scrollTurnsToBottom'), 'main auto-scroll is paused while the subagent view is shown');
  assert.ok(app.includes("reduceSubagentNav(state.subagentView, { type: 'session-changed' })"), 'switching sessions resets the view to Main');
  assert.ok(app.includes("reduceSubagentNav(state.subagentView, { type: 'target-missing' })"), 'missing target falls back to Main with a notice');
  assert.ok(app.includes("reduceSubagentNav(state.subagentView, { type: 'view-changed' })"), 'leaving the session view resets to Main');
  assert.ok(app.includes('refreshSubagentUi()'), 'live events/finalize refresh the subagent view');
  assert.ok(app.includes('setMarkdown(md, output)'), 'subagent result is Markdown-rendered via the shared renderer');
  assert.ok(app.includes('els.subagentBackMain') && app.includes('leaveSubagentView()'), 'Back to Main / Main crumb both return to Main');
  assert.ok(app.includes("event.key === 'ArrowDown'") && app.includes("closeSubagentMenu(true)"), 'dropdown supports keyboard navigation + Esc return-focus');
  assert.ok(server.includes("pathname === '/subagent-model.js'"), 'server serves subagent-model.js');
  assert.ok(doc.includes('Subagent') && doc.includes('Main') && doc.includes('running') && doc.includes('replay'), 'subagent-view.md documents behavior');
});
