import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('board UI static: four-region skeleton (48px rail, 272px sidebar, collapse, view switch, reserved slots)', () => {
  const html = read('src/web/public/index.html');
  const app = read('src/web/public/app.js');
  const css = read('src/web/public/styles.css');
  const boardModel = read('src/web/public/board-model.js');

  // Rail markup before the sidebar; 48px token + fixed width.
  const railPos = html.indexOf('<nav class="rail" id="rail" aria-label="Primary"');
  const sidebarPos = html.indexOf('<aside class="sidebar" id="sidebar"');
  assert.ok(railPos > 0, 'index.html contains the primary rail nav');
  assert.ok(sidebarPos > railPos, 'rail comes before the sidebar');
  assert.ok(css.includes('--rail-w: 48px'), 'rail width token is 48px');
  assert.ok(/\.rail\s*\{[^}]*width:\s*var\(--rail-w\)/.test(css), 'rail uses the 48px token');
  assert.ok(css.includes('--sidebar-w: 272px'), 'sidebar stays 272px');
  assert.ok(/\.sidebar\s*\{[^}]*width:\s*var\(--sidebar-w\)/.test(css), 'sidebar uses the 272px token');

  // Rail controls: brand, Sessions, Board, Running count, Settings, sidebar toggle, hidden #9 slots.
  for (const id of [
    'rail-brand',
    'rail-sessions',
    'rail-board',
    'rail-running',
    'rail-running-count',
    'sidebar-toggle',
    'settings-btn',
    'rail-bots',
    'rail-rooms',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `index.html should contain id="${id}"`);
  }
  for (const id of ['rail-sessions', 'rail-board', 'rail-running', 'sidebar-toggle', 'settings-btn', 'rail-brand']) {
    const tag = new RegExp(`<button id="${id}"[^>]*>`).exec(html)?.[0] ?? '';
    assert.ok(/aria-label="[^"]+"/.test(tag), `${id} has an English aria-label`);
    assert.ok(/title="[^"]+"/.test(tag), `${id} has a tooltip`);
  }
  assert.ok(/id="rail-sessions"[^>]*aria-current="page"/.test(html), 'Sessions is the default active destination');
  assert.ok(/id="rail-board"[^>]*aria-label="Board"/.test(html), 'Board rail button label');
  assert.ok(/id="rail-running"[^>]*hidden/.test(html), 'Running count entry starts hidden (hidden at 0)');
  assert.ok(/data-reserved="issue-9"/.test(html), '#9 rail slots are reserved placeholder buttons');
  assert.ok(/id="rail-bots"[^>]*data-reserved="issue-9"[^>]*hidden|id="rail-bots"[^>]*hidden/.test(html), 'bots slot hidden until #9');
  assert.ok(/id="rail-rooms"[^>]*hidden/.test(html), 'rooms slot hidden until #9');
  assert.ok(html.includes('aria-controls="sidebar"') && html.includes('aria-expanded="true"'), 'sidebar toggle ARIA');
  assert.ok(html.includes('id="settings-btn"') && html.includes('#i-gear'), 'Settings gear lives in the rail');
  // Icons: 16/20px, stroke 1.5 via the shared .icon rule; new symbols exist.
  for (const name of ['search', 'list', 'board', 'activity', 'sidebar']) {
    assert.ok(html.includes(`<symbol id="i-${name}"`), `icon sprite defines #i-${name}`);
  }
  assert.ok(/\.icon\s*\{[^}]*stroke-width:\s*1\.5/.test(css), 'icons use stroke 1.5');
  assert.ok(css.includes('.icon-lg') && css.includes('width: 20px'), 'rail uses 20px icons');

  // Sidebar: search at the very top, then Running, then Projects tree; no brand row.
  const aside = html.slice(sidebarPos, html.indexOf('</aside>', sidebarPos));
  assert.ok(!aside.includes('class="brand"') && !aside.includes('<h1>LOOM</h1>'), 'brand row moved out of the sidebar');
  const searchPos = aside.indexOf('id="sidebar-search"');
  const runningPos = aside.indexOf('id="running-section"');
  const projectsPos = aside.indexOf('id="project-list"');
  assert.ok(searchPos > 0 && runningPos > searchPos && projectsPos > runningPos, 'sidebar order: search → Running → project tree');
  assert.ok(aside.includes('placeholder="Search projects & sessions"'), 'sidebar search placeholder');
  assert.ok(aside.includes('role="search"'), 'sidebar search landmark');
  assert.ok(aside.includes('id="sidebar-search-clear"'), 'sidebar search clear button');
  assert.ok(aside.includes('id="add-project-toggle"'), 'Add project stays reachable from the Projects heading');

  // Collapsed state and sidebar layout CSS.
  for (const token of [
    '.rail-top',
    '.rail-bottom',
    '.rail-btn',
    '.rail-badge',
    '.rail-btn.is-active::before',
    '.shell-body',
    '.sidebar[hidden]',
    '.shell.is-sidebar-collapsed .sidebar',
    '.sidebar-search',
    '.sidebar-search-input',
    '.sidebar-search-clear',
    '.tree-search-empty',
  ]) {
    assert.ok(css.includes(token), `styles.css should contain ${token}`);
  }
  assert.ok(/\.sidebar-search-input\s*\{[^}]*height:\s*32px/.test(css), 'search input is 32px');
  assert.ok(/\.sidebar-search-input\s*\{[^}]*border-radius:\s*var\(--radius-md\)/.test(css), 'search input radius 8');
  assert.ok(/\.rail-btn\s*\{[^}]*width:\s*36px[^}]*height:\s*36px/.test(css), 'rail buttons are 36px hit targets (>=32)');

  // Session view now owns the slice-5 subagent breadcrumb slot (Main -> subagent).
  assert.ok(html.includes('id="session-view-slot"') && !html.includes('data-reserved="slice-5"'), 'slice-5 breadcrumb slot is implemented (no longer reserved)');
  assert.ok(html.includes('id="subagent-switch-btn"') && html.includes('id="subagent-menu"') && html.includes('role="listbox"'), 'subagent switch dropdown lives in the topbar slot');
  assert.ok(html.includes('id="session-project-name"') && html.includes('id="session-crumb-title"'), 'session breadcrumb kept');

  // JS functions + wiring + persistence.
  for (const fn of [
    'updateRailState',
    'applySidebarCollapsed',
    'expandSidebar',
    'jumpToRunningSection',
    'showSessionsView',
    'enterBoardView',
    'renderSidebarSearchControls',
    'setSidebarQuery',
    'clearSidebarSearch',
    'sidebarSessionMatches',
    'sidebarProjectMatches',
    'renderBoard',
    'renderBoardColumnsDom',
    'boardCardElement',
    'positionBoardMenu',
    'fetchBoardSnapshot',
    'refreshBoard',
    'startBoardPolling',
    'stopBoardPolling',
    'tickBoardClocks',
    'openBoardCard',
    'openBoardConfirm',
    'closeBoardConfirm',
    'runBoardAction',
    'onBoardCardAction',
    'setBoardStatus',
    'matchMedia',
  ]) {
    const present = fn === 'matchMedia' ? app.includes('matchMedia') : app.includes(`function ${fn}`);
    assert.ok(present, `app.js should define ${fn}`);
  }
  assert.ok(app.includes("from './board-model.js'"), 'app.js imports the pure board model');
  for (const imported of ['loadBoardPrefs', 'saveBoardPrefs', 'loadSidebarCollapsed', 'saveSidebarCollapsed', 'loadUiView', 'saveUiView']) {
    assert.ok(app.includes(imported), `app.js imports ${imported} from board-model.js`);
  }
  assert.ok(app.includes("document.getElementById('rail-board')") === false || app.includes('railBoard'), 'rail ids wired through els');
  assert.ok(app.includes("els.railBoard.addEventListener('click', () => enterBoardView())"), 'rail Board switches the main view');
  assert.ok(app.includes("els.railSessions.addEventListener('click', () => showSessionsView())"), 'rail Sessions returns to the session view');
  assert.ok(app.includes("els.railBrand.addEventListener('click', () => showSessionsView())"), 'brand returns to Sessions');
  assert.ok(app.includes("els.railRunning.addEventListener('click', () => jumpToRunningSection())"), 'Running count jumps to the sidebar Running section');
  assert.ok(app.includes("els.sidebarToggle.addEventListener('click', () => applySidebarCollapsed(!state.sidebarCollapsed))"), 'sidebar toggle wired');
  assert.ok(app.includes('state.sidebarCollapsed'), 'sidebar collapsed state tracked');
  assert.ok(boardModel.includes("'loom.ui.sidebarCollapsed'"), 'sidebar collapsed key');
  assert.ok(app.includes("from './board-model.js'") && boardModel.includes("'loom.ui.view'"), 'view persisted in localStorage');
  assert.ok(app.includes("from './board-model.js'") && boardModel.includes("'loom.ui.board'"), 'board prefs persisted in localStorage');
  assert.ok(app.includes('localStorage'), 'localStorage used for view memory');
  assert.ok(app.includes("VIEW_ELEMENTS") && /board:\s*els\.viewBoard/.test(app), 'setView knows the board view');
  assert.ok(app.includes("if (name === 'board')") && app.includes('startBoardPolling()'), 'board view starts polling');
  assert.ok(app.includes('stopBoardPolling()'), 'leaving board stops polling');
  assert.ok(app.includes("history.replaceState(null, '', '#board')"), 'board hash routing');
  assert.ok(app.includes('state.workspaceView'), 'last workspace view kept across Board/Sessions');
  assert.ok(app.includes('is-sidebar-collapsed'), 'collapsed CSS class toggled');

  // CSS reduced motion + responsive narrow behavior (rail stays left, sidebar top strip).
  const reduced = css.slice(css.lastIndexOf('@media (prefers-reduced-motion: reduce)'));
  assert.ok(reduced.includes('.board-active-dot') && reduced.includes('animation: none'), 'reduced motion disables board pulses');
  assert.ok(css.includes('@keyframes loom-board-pulse'), 'pulse keyframes defined');
  assert.ok(/@media \(max-width: 760px\)\s*\{\s*\.shell-body\s*\{\s*flex-direction:\s*column;/.test(css), 'narrow layout stacks sidebar above main inside shell-body');
});

test('board UI static: board view, four columns, cards, estimates (no progress bar), search/sort, confirm copy', () => {
  const html = read('src/web/public/index.html');
  const app = read('src/web/public/app.js');
  const css = read('src/web/public/styles.css');
  const model = read('src/web/public/board-model.js');

  // Board view markup (a main-area section, not a modal; no right panel inside).
  assert.ok(/<section id="view-board"[^>]*hidden/.test(html), 'board view starts hidden');
  assert.ok(html.indexOf('id="view-board"') > html.indexOf('<main'), 'board view lives inside main');
  assert.ok(html.indexOf('id="view-board"') > html.indexOf('</section>', html.indexOf('id="view-session"')), 'board view is separate from the session view');
  for (const id of [
    'board-active-count',
    'board-project-filter',
    'board-search',
    'board-search-clear',
    'board-sort',
    'board-status',
    'board-columns',
    'board-confirm-dialog',
    'board-confirm-title',
    'board-confirm-message',
    'board-confirm-cancel',
    'board-confirm-ok',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `index.html should contain id="${id}"`);
  }
  const boardSection = html.slice(html.indexOf('id="view-board"'), html.indexOf('</section>', html.indexOf('id="view-board"')));
  assert.equal(boardSection.includes('right-panel'), false, 'board view does not include the right panel');
  assert.ok(boardSection.includes('placeholder="Search sessions"'), 'board search placeholder');
  assert.ok(boardSection.includes('All projects') || boardSection.includes('board-project-filter'), 'project filter present');
  assert.ok(boardSection.includes('Sort: Last activity') && boardSection.includes('Sort: Title (A–Z)'), 'sort options');
  assert.ok(boardSection.includes('>Board</h2>'), 'board title');

  // Fixed column order + labels from the pure model.
  assert.ok(model.includes("export const BOARD_COLUMNS = Object.freeze(['active', 'idle', 'done', 'closed'])"), 'column order Active → Idle → Done → Closed (D1)');
  assert.ok(model.includes("active: 'Active'") && model.includes("idle: 'Idle'") && model.includes("done: 'Done'") && model.includes("closed: 'Closed'"), 'column labels');
  assert.ok(model.includes("active: 'Nothing running.'") && model.includes("idle: 'No sessions waiting.'") && model.includes("done: 'No finished sessions yet.'") && model.includes("closed: 'No closed sessions.'"), 'per-column empty copy');
  assert.ok(model.includes("'No sessions yet. Start one from a project.'"), 'board empty copy');
  assert.ok(model.includes("'No sessions match.'"), 'filtered board empty copy');
  assert.ok(model.includes("'No matching sessions.'"), 'filtered column empty copy');

  // App renders columns from buildBoardColumns and never drags.
  assert.ok(app.includes('buildBoardColumns('), 'board renders via the pure grouping helper');
  assert.ok(app.includes("section.dataset.column = col.key"), 'columns carry data-column');
  assert.ok(app.includes('board-card-open') && app.includes('board-card-menu'), 'cards have an open button and a menu');
  assert.ok(app.includes("openBoardCard(cardEl.dataset.sessionId)"), 'clicking a card opens the session');
  for (const phrase of ['Open', 'View diff', 'Stop', 'Stop and close', 'Close', 'Reopen']) {
    assert.ok(model.includes(`'${phrase}'`) || app.includes(`'${phrase}'`), `card action copy ${phrase}`);
  }
  assert.ok(app.includes("onBoardCardAction(actionBtn.dataset.boardAction, cardEl.dataset.sessionId)"), 'card menu actions wired');
  assert.equal(/draggable|dragstart|drop\b|data-drag/.test(app.slice(app.indexOf('function boardCardElement'), app.indexOf('function renderBoardColumnsDom'))), false, 'board cards are not draggable');
  assert.equal(/draggable|ondragstart/.test(boardSection), false, 'no drag markup');

  // Card fields and Active-only lines.
  for (const token of [
    'board-card-title',
    'board-card-meta',
    'board-card-stats',
    'board-card-rel',
    'board-card-elapsed',
    'board-card-tokens',
    'board-card-active-row',
    'board-card-current',
    'board-live-elapsed',
    'board-card-context',
    'board-badge',
    'board-active-dot',
    'board-badge-dot',
  ]) {
    assert.ok(app.includes(token), `card field ${token} present in app.js`);
  }
  for (const token of [
    '.board-card-title',
    '.board-card-meta',
    '.board-card-stats',
    '.board-card-active-row',
    '.board-card-current',
    '.board-live-elapsed',
    '.board-card-context',
    '.board-badge',
    '.board-active-dot',
    '.board-badge-dot',
  ]) {
    assert.ok(css.includes(token), `card field style ${token} present in CSS`);
  }
  assert.ok(app.includes('boardModelLabel(card)') && app.includes('formatCumulativeTokens(card.cumulativeTokens)'), 'model + cumulative token formatting');
  assert.ok(app.includes('formatRelativeTime(ts)') && app.includes('formatElapsed(card.elapsedMs)'), 'relative time + elapsed rendered');
  assert.ok(app.includes('formatLiveElapsed(card.active.startedAt)') && app.includes('data-live-started-at'), 'live elapsed clock on Active cards');
  assert.ok(app.includes('card.active.currentActivity'), 'current activity shown on Active cards');
  assert.ok(app.includes('card.active.lastRequestContextTokens'), 'context estimate uses lastRequestContextTokens');
  assert.ok(app.includes('board-card-context') && app.includes('formatContextEstimate('), 'context estimate line rendered');

  // Context estimate contract: ≈ + ~ est.; no percentage/progress bar anywhere.
  assert.ok(model.includes('`≈ ${formatTokenCount(n)} (~ est.)`'), 'context estimate label is text-only with ≈ and ~ est.');
  assert.ok(model.includes("formatCumulativeTokens(cumulative)") && model.includes("return '—'"), 'cumulative tokens — when unreported');
  assert.ok(model.includes("return `${formatTokenCount(total)} tokens`"), 'cumulative tokens copy');
  for (const source of [html, app, model, css]) {
    assert.equal(/progressbar|<progress/i.test(source), false, 'no progress bar in board UI');
    assert.equal(/role="progressbar"/.test(source), false, 'no progressbar role');
  }
  const boardApp = app.slice(app.indexOf('/* ---------- board view'), app.indexOf('/* ---------- projects & sidebar tree'));
  assert.equal(/:\s*\d+%|width:\s*\d+%|\.style\.width\s*=/.test(boardApp), false, 'board code never renders a percentage width/bar');
  assert.equal(boardApp.includes("'%'") || boardApp.includes('"% "'), false, 'board code does not append % to estimate');

  // Badge semantic tones use existing tokens only.
  for (const tone of ['accent', 'success', 'danger', 'danger-outline', 'neutral']) {
    assert.ok(css.includes(`.board-badge.tone-${tone}`), `badge tone ${tone} style`);
  }
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css.slice(css.indexOf('Session board (issue #8 slice 3'))), 'board CSS uses shared tokens (no raw hex palette)');
  assert.ok(css.includes('var(--accent)') && css.includes('var(--success-text)') && css.includes('var(--danger-text)'), 'badge tones map to existing tokens');

  // Confirm copy exact + buttons.
  assert.equal(
    /closeConfirm: '([^']+)'/.exec(model)?.[1],
    'Close this session? It moves to Closed and leaves the sidebar; you can reopen it anytime.',
  );
  assert.equal(
    /stopAndCloseConfirm: '([^']+)'/.exec(model)?.[1],
    'Stop the running turn and close this session? Partial output and changes are kept.',
  );
  assert.ok(html.includes('id="board-confirm-cancel"') && html.includes('>Cancel</button>'), 'confirm Cancel button');
  assert.ok(app.includes('boardConfirmDialog.showModal'), 'confirm dialog opened with showModal');
  assert.ok(app.includes("els.boardConfirmDialog.addEventListener('cancel'"), 'Esc/cancel closes the dialog');
  assert.ok(app.includes('trapDialogFocus(els.boardConfirmDialog'), 'focus trapped in the confirm dialog');
  assert.ok(app.includes("setBoardStatus(pending.stop ? BOARD_COPY.stoppedAndClosedStatus : BOARD_COPY.closedStatus, 'success')"), 'close feedback');
  assert.ok(app.includes("BOARD_COPY.reopenedStatus"), 'reopen feedback');
  assert.ok(app.includes("BOARD_COPY.stillRunning"), '409 human error');
  assert.ok(app.includes("BOARD_COPY.unreachable"), 'network human error');

  // Search/sort/project filter are client-side; board polls 2s and pauses when hidden.
  assert.ok(app.includes('function startBoardPolling') && app.includes('}, 2000)'), 'board polls every 2 seconds');
  assert.ok(app.includes('if (document.hidden || state.view !== \'board\') return;'), 'polling pauses when document.hidden');
  assert.ok(app.includes("document.addEventListener('visibilitychange'") && app.includes("if (state.view === 'board') fetchBoardSnapshot()"), 'visible again refreshes immediately');
  assert.ok(app.includes("fetch('/api/board')") || app.includes("getJson('/api/board')"), 'board fetches /api/board');
  assert.ok(app.includes("key === '/'"), 'slash focuses search');
  assert.ok(app.includes("if (state.view === 'board')") && app.includes('els.boardSearch?.focus()'), 'slash focuses board search in board view');
  assert.ok(app.includes('els.sidebarSearch?.focus()'), 'slash focuses sidebar search elsewhere');
  assert.ok(app.includes('state.board.query') && app.includes('state.board.sort') && app.includes('state.board.projectFilter'), 'client filters state');
  assert.ok(app.includes('buildBoardColumns(state.board.cards'), 'client filters/sorts cards locally');
  assert.ok(app.includes("els.boardSearch.addEventListener('input'") && app.includes('renderBoard({ rebuild: true })'), 'typing filters immediately');
  assert.ok(app.includes("event.key !== 'Escape'"), 'Esc clears search inputs');
  assert.ok(app.includes('No projects or sessions match.') && app.includes('Clear filter'), 'sidebar empty-search copy');
  assert.ok(app.includes('clearSidebarSearch'), 'sidebar clear restores tree');
  assert.ok(app.includes('query ? true : state.expanded instanceof Set'), 'sidebar auto-expands matching projects while filtering');
  assert.ok(app.includes('closedAt') && app.includes('allSessions.filter((s) => !s.closedAt)'), 'closed sessions hidden from sidebar tree');
  assert.ok(app.includes('Clear search and filters'), 'filtered board clear action');
  assert.ok(app.includes('sessionSignature') || app.includes('state.board.signature'), 'board skips DOM rebuild when cards unchanged');

  // Layout CSS: 4 columns wide, inner horizontal scroll narrow, column vertical scroll, no drag.
  assert.ok(/\.board-columns\s*\{[^}]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/.test(css), 'wide layout is four side-by-side columns');
  assert.ok(/@media \(max-width: 1199px\)\s*\{[\s\S]*?\.board-columns\s*\{[^}]*overflow-x:\s*auto/.test(css), 'narrow layout scrolls columns horizontally inside the board');
  assert.ok(/\.board-column-body\s*\{[^}]*overflow-y:\s*auto/.test(css), 'column content scrolls vertically');
  assert.ok(/\.board-columns\.is-empty/.test(css), 'board empty state layout');
  assert.ok(/\.board-card details\.board-card-menu\s*\{[^}]*position:\s*absolute/.test(css), 'card menu anchored over the card');
  assert.ok(/\.board-status\.is-error/.test(css) && /\.board-status\.is-success/.test(css), 'status feedback tones');
  assert.ok(/\.board-card-menu-btn[\s\S]*?width:\s*32px[\s\S]*?height:\s*32px/.test(css), 'card menu button is 32px target');
  assert.ok(/\.board-select\s*\{[^}]*height:\s*32px/.test(css) && /\.board-search-input\s*\{[^}]*height:\s*32px/.test(css), 'board controls are 32px tall');
  assert.ok(css.includes('background: var(--bg-sidebar)') && css.includes('var(--border-subtle)'), 'board surfaces use shared tokens');
});

test('board UI static: docs, routes and English-only copy', () => {
  const server = read('src/web/server.js');
  const board = read('src/board.js');
  const doc = read('docs/architecture/board.md');
  const boss = read('docs/architecture/boss-trial.md');
  const html = read('src/web/public/index.html');
  const model = read('src/web/public/board-model.js');

  // Server routes + static asset.
  assert.ok(server.includes("pathname === '/api/board'"), 'GET /api/board route');
  assert.ok(server.includes('function handleGetBoard'), 'board handler');
  assert.ok(server.includes("sub === 'close' && method === 'POST'"), 'POST close route');
  assert.ok(server.includes("sub === 'reopen' && method === 'POST'"), 'POST reopen route');
  assert.ok(server.includes('handleCloseSession') && server.includes('handleReopenSession'), 'close/reopen handlers');
  assert.ok(server.includes("code: 'SESSION_RUNNING'") && server.includes("code: 'INVALID_STOP'"), 'close error codes');
  assert.ok(server.includes('hub.controller.abort(\'user-cancelled\')'), 'Stop and close reuses the cancel abort path');
  assert.ok(server.includes("pathname === '/board-model.js'"), 'server serves board-model.js');
  assert.ok(server.includes('BOARD_COLUMNS') && server.includes('BOARD_MAX_SESSIONS'), 'board module wired');
  assert.ok(server.includes("code: 'METHOD_NOT_ALLOWED'"), '405 code');
  assert.ok(server.includes('deriveSessionCard') && server.includes('countBoardCards'), 'server derives cards via the shared pure module');
  assert.ok(board.includes("BOARD_COLUMNS = Object.freeze(['active', 'idle', 'done', 'closed'])"), 'shared column order');
  assert.ok(board.includes("case 'cancelled':") && board.includes("case 'budget_exceeded':"), 'Stopped mapping incl. legacy budget_exceeded');

  // Docs.
  for (const phrase of [
    'four regions',
    '48px',
    '272px',
    'rail',
    'sidebar',
    'loom.ui.view',
    'loom.ui.sidebarCollapsed',
    'loom.ui.board',
    'Active',
    'Idle',
    'Done',
    'Closed',
    'closedAt',
    'POST /api/sessions/:id/close',
    'POST /api/sessions/:id/reopen',
    'SESSION_RUNNING',
    'GET /api/board',
    'projectId',
    'statusBadge',
    'cumulativeTokens',
    'elapsedMs',
    '~ est.',
    'no percentage',
    'progress bar',
    '500',
    '2s',
    'document.hidden',
    'visibilitychange',
    'no drag-and-drop',
    'no custom columns',
    'unknown top-level',
    'Unknown-field round-trip',
    'mtime',
    'benchmark',
    'experiments/shell/board',
  ]) {
    assert.ok(doc.includes(phrase), `board.md should mention ${JSON.stringify(phrase)}`);
  }
  assert.ok(/Visibility slice 3[\s\S]*board|board[\s\S]*Visibility slice 3/i.test(boss), 'boss-trial.md links the board slice');
  assert.ok(boss.includes('docs/architecture/board.md'), 'boss-trial.md references board.md');

  // English default: no CJK in the new board UI/model/docs.
  const boardHtml = html.slice(html.indexOf('<nav class="rail"'), html.indexOf('<dialog id="add-project-dialog"'));
  for (const [name, source] of [
    ['board section HTML', boardHtml],
    ['board-ui model', model],
    ['board docs', doc],
  ]) {
    assert.equal(/[\u3000-\u9fff]/.test(source), false, `${name} must be English-only`);
  }
});
