#!/usr/bin/env node
/**
 * Reproducible browser evidence for issue #8 slice 3 (Jira-style session
 * board + four-region skeleton).
 *
 * Real web server + real public assets + synthetic fixture (projects,
 * sessions, archived run events) + a slow local fake adapter for the Active
 * card. No real Claude/Codex calls are made.
 *
 * Usage: node experiments/shell/board/capture.mjs
 * Writes: ui/*.png, layout-metrics.json
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI_DIR = path.join(HERE, 'ui');
const DEMO = path.join(HERE, 'demo-server.mjs');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function resolveAgentBrowser() {
  if (process.platform === 'win32') {
    const exe = path.join(
      os.homedir(),
      'AppData',
      'Roaming',
      'npm',
      'node_modules',
      'agent-browser',
      'bin',
      'agent-browser-win32-x64.exe',
    );
    if (fs.existsSync(exe)) return exe;
  }
  return 'agent-browser';
}
const AB = resolveAgentBrowser();

function ab(session, args, { allowFail = false } = {}) {
  const res = spawnSync(AB, ['--session', session, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (res.error) throw res.error;
  if (res.status !== 0 && !allowFail) {
    throw new Error(`agent-browser ${args.join(' ')} failed (${res.status}): ${res.stderr || res.stdout}`);
  }
  return `${res.stdout ?? ''}${res.stderr ?? ''}`;
}

function abEval(session, expression) {
  const out = ab(session, ['eval', expression]).trim();
  let parsed;
  try {
    parsed = JSON.parse(out);
  } catch {
    const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    parsed = JSON.parse(lines[lines.length - 1] ?? 'null');
  }
  if (typeof parsed === 'string') {
    try {
      return JSON.parse(parsed);
    } catch {
      return parsed;
    }
  }
  return parsed;
}

async function waitForEval(session, expression, { label = 'condition', timeoutMs = 15000 } = {}) {
  const start = Date.now();
  let last = null;
  for (;;) {
    try {
      last = abEval(session, expression);
      if (last) return last;
    } catch (err) {
      last = String(err?.message ?? err);
    }
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${label}; last=${JSON.stringify(last)}`);
    await sleep(150);
  }
}

function startDemo() {
  const child = spawn(process.execPath, [DEMO], { cwd: HERE, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stderr.on('data', (d) => {
    err += d.toString('utf8');
  });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`demo-server ready timeout; stderr: ${err}`)), 15000);
    const onData = (d) => {
      out += d.toString('utf8');
      const idx = out.indexOf('\n');
      if (idx === -1) return;
      const line = out.slice(0, idx);
      if (!line.startsWith('LOOM_DEMO_READY ')) return;
      clearTimeout(timer);
      try {
        resolve(JSON.parse(line.slice('LOOM_DEMO_READY '.length)));
      } catch (e) {
        reject(e);
      }
    };
    child.stdout.on('data', onData);
    child.once('exit', (code) => {
      if (code !== null && code !== 0) {
        clearTimeout(timer);
        reject(new Error(`demo-server exited ${code}: ${err}`));
      }
    });
  });
  return { child, ready };
}

const LAYOUT_EXPR = `(() => {
  const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) }; };
  const rail = document.getElementById('rail');
  const sidebar = document.getElementById('sidebar');
  const board = document.getElementById('view-board');
  const cols = document.getElementById('board-columns');
  const doc = document.documentElement;
  const buttons = [...document.querySelectorAll('#rail button, .board-header button, .board-header select, .board-header input, .board-card-open, .board-card-menu-btn')];
  const smallTargets = buttons
    .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (r.width < 32 || r.height < 32); })
    .map((el) => { const r = el.getBoundingClientRect(); return { tag: el.tagName, cls: String(el.className), w: Math.round(r.width), h: Math.round(r.height) }; });
  const columns = [...document.querySelectorAll('.board-column')].map((c) => ({
    key: c.dataset.column,
    label: c.querySelector('.board-column-title')?.textContent ?? null,
    count: c.querySelector('.board-column-count')?.textContent ?? null,
    cards: c.querySelectorAll('.board-card').length,
    emptyText: c.querySelector('.board-column-empty')?.textContent ?? null,
    rect: rect(c),
  }));
  return {
    viewport: { width: window.innerWidth, height: window.innerHeight },
    railVisible: Boolean(rail && rail.getBoundingClientRect().width > 0),
    railRect: rect(rail),
    railWidth: rail ? Math.round(rail.getBoundingClientRect().width) : null,
    sidebarHidden: sidebar ? sidebar.hidden : null,
    sidebarRect: rect(sidebar),
    boardVisible: board ? !board.hidden : null,
    boardRect: rect(board),
    columnsRect: rect(cols),
    docHorizontalOverflowPx: Math.max(0, Math.max(doc.scrollWidth, document.body.scrollWidth) - window.innerWidth),
    boardHorizontalOverflowPx: cols ? Math.max(0, cols.scrollWidth - cols.clientWidth) : null,
    boardScrollableX: cols ? cols.scrollWidth > cols.clientWidth + 1 : null,
    columnCount: columns.length,
    columns,
    cardCount: document.querySelectorAll('.board-card').length,
    smallTargets,
    activeCountText: document.getElementById('board-active-count')?.textContent ?? null,
    statusText: document.getElementById('board-status')?.hidden ? '' : (document.getElementById('board-status')?.textContent ?? ''),
    activeCard: (() => {
      const c = document.querySelector('.board-card-active');
      if (!c) return null;
      return {
        title: c.querySelector('.board-card-title')?.textContent ?? null,
        badge: c.querySelector('.board-badge')?.textContent ?? null,
        meta: c.querySelector('.board-card-meta')?.textContent ?? null,
        activity: c.querySelector('.board-card-current')?.textContent ?? null,
        liveElapsed: c.querySelector('.board-live-elapsed')?.textContent ?? null,
        context: c.querySelector('.board-card-context')?.textContent ?? null,
        stats: c.querySelector('.board-card-stats')?.innerText.replace(/\\s+/g, ' ').trim() ?? null,
        rect: rect(c),
      };
    })(),
  };
})()`;

const CONTRAST_EXPR = `(() => {
  const parse = (s) => { const m = String(s).match(/rgba?\\(([^)]+)\\)/); if (!m) return null; const p = m[1].split(',').map((x) => parseFloat(x)); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const over = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 });
  const lum = (c) => { const f = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); const hi = Math.max(l1, l2), lo = Math.min(l1, l2); return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100; };
  const bgOf = (el) => {
    let cur = el;
    let acc = null;
    while (cur) {
      const c = parse(getComputedStyle(cur).backgroundColor);
      if (c && c.a > 0) {
        acc = acc ? over(acc, c) : c;
        if (c.a >= 1) return acc;
      }
      cur = cur.parentElement;
    }
    return acc || { r: 11, g: 12, b: 14, a: 1 };
  };
  const measure = (label, el) => {
    if (!el) return null;
    const fg = parse(getComputedStyle(el).color);
    const bg = bgOf(el);
    return { label, fg: getComputedStyle(el).color, bg: \`rgb(\${Math.round(bg.r)}, \${Math.round(bg.g)}, \${Math.round(bg.b)})\`, ratio: ratio(fg.a < 1 ? over(fg, bg) : fg, bg) };
  };
  const out = {};
  const card = document.querySelector('.board-card');
  if (card) {
    out.cardTitle = measure('card title', card.querySelector('.board-card-title'));
    out.cardMeta = measure('card meta', card.querySelector('.board-card-meta'));
    out.cardStats = measure('card stats', card.querySelector('.board-card-stats'));
    out.cardContext = measure('card context estimate', card.querySelector('.board-card-context'));
    out.activeActivity = measure('active activity', card.querySelector('.board-card-current'));
    out.liveElapsed = measure('active live elapsed', card.querySelector('.board-live-elapsed'));
  }
  const badges = {};
  for (const b of document.querySelectorAll('.board-badge')) {
    const key = b.dataset.badge || b.textContent;
    if (badges[key]) continue;
    badges[key] = measure('badge ' + key, b);
  }
  out.badges = badges;
  const railBtn = document.querySelector('#rail .rail-btn');
  if (railBtn) out.railIcon = measure('rail icon', railBtn);
  const boardTitle = document.querySelector('.board-title');
  if (boardTitle) out.boardTitle = measure('board title', boardTitle);
  const select = document.getElementById('board-sort');
  if (select) out.select = measure('sort select', select);
  return out;
})()`;

function writeScreenshot(session, name) {
  ab(session, ['screenshot', path.join(UI_DIR, name)]);
}

function boardCardInfoExpr(title) {
  return `(() => {
    const card = [...document.querySelectorAll('.board-card')].find((c) => c.querySelector('.board-card-title')?.textContent === ${JSON.stringify(title)});
    if (!card) return null;
    return {
      state: card.dataset.state,
      badge: card.querySelector('.board-badge')?.textContent ?? null,
      column: card.closest('.board-column')?.dataset.column ?? null,
      meta: card.querySelector('.board-card-meta')?.textContent ?? null,
      stats: card.querySelector('.board-card-stats')?.innerText.replace(/\\s+/g, ' ').trim() ?? null,
      actions: [...card.querySelectorAll('[data-board-action]')].map((b) => b.textContent),
    };
  })()`;
}

async function timedBoardFetch(base) {
  const times = [];
  let bytes = 0;
  for (let i = 0; i < 5; i += 1) {
    const start = performance.now();
    const res = await fetch(`${base}/api/board`);
    const text = await res.text();
    times.push(performance.now() - start);
    bytes = Buffer.byteLength(text, 'utf8');
  }
  const sorted = [...times].sort((a, b) => a - b);
  return {
    samplesMs: times.map((n) => Math.round(n * 10) / 10),
    medianMs: Math.round(sorted[Math.floor(sorted.length / 2)] * 10) / 10,
    maxMs: Math.round(sorted[sorted.length - 1] * 10) / 10,
    responseBytes: bytes,
    sessions: 9,
  };
}

async function main() {
  fs.mkdirSync(UI_DIR, { recursive: true });
  const demo = startDemo();
  const info = await demo.ready;
  const base = info.url;
  const abSession = `board-evidence-${Date.now()}`;
  const metrics = {
    capturedAt: new Date().toISOString(),
    agentBrowser: AB,
    note: 'Real server + real public assets + synthetic fixture (projects, sessions, archived run events) + slow local fake adapter; no real Claude/Codex calls.',
    demo: { activeSessionId: info.activeSessionId, activeRunId: info.activeRunId },
    viewports: {},
    interactions: {},
    screenshots: [],
  };
  const shot = (name) => {
    writeScreenshot(abSession, name);
    metrics.screenshots.push(name);
  };
  const assert = (cond, message) => {
    if (!cond) throw new Error(`evidence assertion failed: ${message}`);
  };

  try {
    // Static synthetic fixture sample (all four columns / every badge state).
    const sampleRes = await fetch(`${base}/api/board`);
    const sampleBody = await sampleRes.json();
    fs.writeFileSync(path.join(HERE, 'board-sample.json'), `${JSON.stringify(sampleBody, null, 2)}\n`, 'utf8');
    ab(abSession, ['set', 'viewport', '1280', '800']);
    ab(abSession, ['open', `${base}/#board`]);
    await waitForEval(
      abSession,
      `(() => document.querySelectorAll('.board-card').length === 9 && document.querySelector('.board-card-active'))()`,
      { label: 'board loaded with 9 cards including Active' },
    );
    await sleep(500);

    // 1) Default board at 1280x800.
    const initialLayout = abEval(abSession, LAYOUT_EXPR);
    const initialCards = {};
    for (const title of [
      'Write onboarding guide',
      'Fix slugify edge cases',
      'Add nightly pruning job',
      'Refactor build pipeline',
      'Try migrating the fixtures',
      'Codex: tighten CLI flags',
      'Archive old release notes',
      'Draft launch checklist',
      'Run the full test suite and report findings',
    ]) {
      initialCards[title] = abEval(abSession, boardCardInfoExpr(title));
    }
    metrics.viewports['1280x800'] = {
      board: initialLayout,
      cards: initialCards,
      contrastDark: abEval(abSession, CONTRAST_EXPR),
    };
    shot('01-board-default-1280x800.png');

    // 2) Active card: live elapsed ticks, activity + context estimate.
    await sleep(2200);
    const activeAfter = abEval(abSession, LAYOUT_EXPR).activeCard;
    metrics.interactions.activeCard = { initial: initialLayout.activeCard, after2s: activeAfter };
    assert(initialLayout.activeCard.activity === 'Running command…', 'active card shows current activity');
    assert(/^≈ 42\.2k \(~ est\.\)$/.test(initialLayout.activeCard.context), 'active card shows ~ est. context estimate');
    assert(/\d+:\d\d/.test(initialLayout.activeCard.liveElapsed), 'active card shows live elapsed clock');
    assert(activeAfter.liveElapsed !== initialLayout.activeCard.liveElapsed, 'live elapsed ticks while active');
    assert(!/progressbar|width:.*%/i.test(abEval(abSession, `(() => document.querySelector('.board-card-active').innerHTML)()`)), 'no percentage/progress bar on active card');
    shot('02-board-active-card-1280x800.png');

    // 3) Reopen a Closed session -> Done · Completed.
    abEval(abSession, `(() => {
      const card = [...document.querySelectorAll('.board-card')].find((c) => c.querySelector('.board-card-title')?.textContent === 'Archive old release notes');
      card.querySelector('details.menu summary').click();
      return true;
    })()`);
    await waitForEval(abSession, `(() => [...document.querySelectorAll('.board-card')].some((c) => c.querySelector('.board-card-title')?.textContent === 'Archive old release notes' && c.querySelector('details.menu[open]')))()`, {
      label: 'closed card menu open',
    });
    abEval(abSession, `(() => {
      const card = [...document.querySelectorAll('.board-card')].find((c) => c.querySelector('.board-card-title')?.textContent === 'Archive old release notes');
      card.querySelector('[data-board-action="reopen"]').click();
      return true;
    })()`);
    await waitForEval(abSession, `(() => {
      const card = [...document.querySelectorAll('.board-card')].find((c) => c.querySelector('.board-card-title')?.textContent === 'Archive old release notes');
      return card && card.dataset.state === 'done' && card.closest('.board-column')?.dataset.column === 'done' && !document.getElementById('board-status').hidden && document.getElementById('board-status').textContent === 'Session reopened.';
    })()`, { label: 'reopened card moved to Done' });
    await sleep(300);
    metrics.interactions.reopen = {
      card: abEval(abSession, boardCardInfoExpr('Archive old release notes')),
      layout: abEval(abSession, LAYOUT_EXPR),
    };
    assert(metrics.interactions.reopen.card.badge === 'Completed', 'reopened succeeded card keeps Completed badge');
    shot('03-board-reopen-1280x800.png');

    // 4) Close a Done session -> confirm dialog -> Closed.
    abEval(abSession, `(() => {
      const card = [...document.querySelectorAll('.board-card')].find((c) => c.querySelector('.board-card-title')?.textContent === 'Refactor build pipeline');
      card.querySelector('details.menu summary').click();
      return true;
    })()`);
    await waitForEval(abSession, `(() => [...document.querySelectorAll('.board-card')].some((c) => c.querySelector('.board-card-title')?.textContent === 'Refactor build pipeline' && c.querySelector('details.menu[open]')))()`, {
      label: 'done card menu open',
    });
    metrics.interactions.doneCardMenuActions = abEval(abSession, `(() => [...[...document.querySelectorAll('.board-card')].find((c) => c.querySelector('.board-card-title')?.textContent === 'Refactor build pipeline').querySelectorAll('[data-board-action]')].map((b) => b.textContent))()`);
    abEval(abSession, `(() => {
      const card = [...document.querySelectorAll('.board-card')].find((c) => c.querySelector('.board-card-title')?.textContent === 'Refactor build pipeline');
      card.querySelector('[data-board-action="close"]').click();
      return true;
    })()`);
    await waitForEval(abSession, `(() => document.getElementById('board-confirm-dialog')?.open)()`, { label: 'close confirm dialog' });
    await sleep(250);
    metrics.interactions.closeConfirm = abEval(abSession, `(() => ({
      title: document.getElementById('board-confirm-title').textContent,
      message: document.getElementById('board-confirm-message').textContent,
      ok: document.getElementById('board-confirm-ok').textContent,
      cancel: document.getElementById('board-confirm-cancel').textContent,
    }))()`);
    assert(
      metrics.interactions.closeConfirm.message === 'Close this session? It moves to Closed and leaves the sidebar; you can reopen it anytime.',
      'exact close confirm copy',
    );
    shot('04-board-close-confirm-1280x800.png');
    abEval(abSession, `(() => { document.getElementById('board-confirm-ok').click(); return true; })()`);
    await waitForEval(abSession, `(() => {
      const card = [...document.querySelectorAll('.board-card')].find((c) => c.querySelector('.board-card-title')?.textContent === 'Refactor build pipeline');
      return card && card.dataset.state === 'closed' && card.closest('.board-column')?.dataset.column === 'closed' && document.getElementById('board-status').textContent === 'Session closed.';
    })()`, { label: 'closed card moved to Closed' });
    await sleep(300);
    metrics.interactions.close = {
      card: abEval(abSession, boardCardInfoExpr('Refactor build pipeline')),
      layout: abEval(abSession, LAYOUT_EXPR),
    };
    assert(metrics.interactions.close.card.badge === 'Closed', 'closed card shows Closed badge');
    shot('05-board-closed-1280x800.png');

    // 5) Client-side search filters cards without any network request.
    abEval(abSession, `(() => {
      const input = document.getElementById('board-search');
      input.focus();
      input.value = 'codex';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await sleep(250);
    const netAfter = abEval(abSession, `(() => performance.getEntriesByType('resource').filter((e) => e.name.includes('/api/board')).length)()`);
    await sleep(500);
    const netLater = abEval(abSession, `(() => performance.getEntriesByType('resource').filter((e) => e.name.includes('/api/board')).length)()`);
    // Board polls every 2s; typing must not have triggered an immediate request:
    // compare a short window immediately after the input event (< 2s).
    metrics.interactions.boardSearch = {
      layout: abEval(abSession, LAYOUT_EXPR),
      networkRequestsAfterInput: netAfter,
      networkRequestsAfterShortWindow: netLater,
      matches: abEval(abSession, `(() => [...document.querySelectorAll('.board-card .board-card-title')].map((e) => e.textContent))()`),
    };
    assert(metrics.interactions.boardSearch.matches.length === 2, 'board search matches title/project/agent substring (2 codex cards)');
    assert(metrics.interactions.boardSearch.matches.some((t) => t.includes('Codex')), 'search matched agent name');
    shot('06-board-search-filter-1280x800.png');

    // Empty search state.
    abEval(abSession, `(() => {
      const input = document.getElementById('board-search');
      input.value = 'zzzz-no-match';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await waitForEval(abSession, `(() => document.getElementById('board-columns').innerText.includes('No sessions match.'))()`, { label: 'empty filtered board' });
    metrics.interactions.boardSearch.emptyText = abEval(abSession, `(() => document.getElementById('board-columns').innerText.replace(/\\s+/g, ' ').trim())()`);
    // Clear via the clear button.
    abEval(abSession, `(() => { document.getElementById('board-search-clear').click(); return true; })()`);
    await waitForEval(abSession, `(() => document.querySelectorAll('.board-card').length === 9)()`, { label: 'search cleared' });

    // Sidebar search: project name match shows all open sessions of that project (closed hidden).
    abEval(abSession, `(() => {
      const input = document.getElementById('sidebar-search');
      input.focus();
      input.value = 'garden';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await sleep(250);
    metrics.interactions.sidebarSearch = abEval(abSession, `(() => ({
      projects: [...document.querySelectorAll('.tree-project .p-name')].map((e) => e.textContent),
      sessions: [...document.querySelectorAll('.tree-session .tree-session-title')].map((e) => e.textContent),
      empty: Boolean(document.querySelector('.tree-search-empty')),
      closedVisible: [...document.querySelectorAll('.tree-session .tree-session-title')].some((e) => e.textContent === 'Draft launch checklist'),
    }))()`);
    assert(metrics.interactions.sidebarSearch.projects.length === 1 && metrics.interactions.sidebarSearch.projects[0] === 'Garden App', 'sidebar search filters to matching project');
    assert(metrics.interactions.sidebarSearch.closedVisible === false, 'closed sessions stay hidden from the sidebar tree');
    shot('07-sidebar-search-1280x800.png');
    abEval(abSession, `(() => { const input = document.getElementById('sidebar-search'); input.value = 'zzzz-no-match'; input.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await waitForEval(abSession, `(() => Boolean(document.querySelector('.tree-search-empty')))()`, { label: 'sidebar empty search state' });
    metrics.interactions.sidebarSearch.emptyText = abEval(abSession, `(() => document.querySelector('.tree-search-empty')?.innerText.replace(/\\s+/g, ' ').trim())()`);
    abEval(abSession, `(() => { document.querySelector('.tree-search-clear')?.click(); return true; })()`);
    await sleep(200);

    // Board project filter + sort (client-side, remembered in localStorage).
    abEval(abSession, `(() => {
      const sel = document.getElementById('board-project-filter');
      sel.value = ${JSON.stringify(info.projectB)};
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await sleep(200);
    metrics.interactions.projectFilter = abEval(abSession, `(() => ({
      cards: [...document.querySelectorAll('.board-card .board-card-meta')].map((e) => e.textContent),
      stored: JSON.parse(localStorage.getItem('loom.ui.board') || 'null'),
    }))()`);
    assert(metrics.interactions.projectFilter.cards.length === 3 && metrics.interactions.projectFilter.cards.every((m) => m.startsWith('Garden App')), 'project filter shows only that project');
    abEval(abSession, `(() => {
      const sel = document.getElementById('board-project-filter');
      sel.value = 'all';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      const sort = document.getElementById('board-sort');
      sort.value = 'title';
      sort.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await sleep(250);
    metrics.interactions.sortTitle = abEval(abSession, `(() => ({
      titles: [...document.querySelectorAll('.board-column-done .board-card-title')].map((e) => e.textContent),
      stored: JSON.parse(localStorage.getItem('loom.ui.board') || 'null'),
    }))()`);
    const sortedTitles = metrics.interactions.sortTitle.titles;
    assert(
      JSON.stringify(sortedTitles) === JSON.stringify([...sortedTitles].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))),
      'Title (A-Z) sort applies inside each column',
    );
    abEval(abSession, `(() => { const sort = document.getElementById('board-sort'); sort.value = 'activity'; sort.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await sleep(200);

    // 6) Sidebar collapse toggle (remembered in localStorage).
    abEval(abSession, `(() => { document.getElementById('sidebar-toggle').click(); return true; })()`);
    await waitForEval(abSession, `(() => document.getElementById('sidebar').hidden === true)()`, { label: 'sidebar collapsed' });
    await sleep(250);
    metrics.interactions.sidebarCollapsed = {
      layout: abEval(abSession, LAYOUT_EXPR),
      stored: abEval(abSession, `(() => localStorage.getItem('loom.ui.sidebarCollapsed'))()`),
      toggle: abEval(abSession, `(() => ({ expanded: document.getElementById('sidebar-toggle').getAttribute('aria-expanded'), label: document.getElementById('sidebar-toggle').getAttribute('aria-label') }))()`),
    };
    assert(metrics.interactions.sidebarCollapsed.layout.sidebarHidden === true, 'collapsed sidebar hidden');
    assert(metrics.interactions.sidebarCollapsed.layout.railVisible === true && metrics.interactions.sidebarCollapsed.layout.railWidth === 48, 'rail stays 48px when sidebar collapsed');
    assert(String(metrics.interactions.sidebarCollapsed.stored) === '1', 'collapsed state persisted');
    shot('08-sidebar-collapsed-1280x800.png');
    abEval(abSession, `(() => { document.getElementById('sidebar-toggle').click(); return true; })()`);
    await waitForEval(abSession, `(() => document.getElementById('sidebar').hidden === false)()`, { label: 'sidebar expanded' });

    // 7) Click a board card -> Sessions view (existing session page, no regression).
    abEval(abSession, `(() => {
      const card = [...document.querySelectorAll('.board-card')].find((c) => c.querySelector('.board-card-title')?.textContent === 'Fix slugify edge cases');
      card.querySelector('.board-card-open').click();
      return true;
    })()`);
    await waitForEval(abSession, `(() => !document.getElementById('view-session').hidden && document.getElementById('session-title-text')?.textContent === 'Fix slugify edge cases' && document.querySelectorAll('.session-turns .turn-card, .session-turns .turn-summary-row, .session-turns article').length > 0)()`, {
      label: 'opened session from board card',
    });
    await sleep(500);
    metrics.interactions.openFromBoard = abEval(abSession, `(() => {
      const composer = document.getElementById('session-composer');
      const r = composer.getBoundingClientRect();
      return {
        view: !document.getElementById('view-board').hidden ? 'board' : !document.getElementById('view-session').hidden ? 'session' : 'other',
        hash: location.hash,
        title: document.getElementById('session-title-text')?.textContent,
        railSessionsActive: document.getElementById('rail-sessions').classList.contains('is-active'),
        railBoardActive: document.getElementById('rail-board').classList.contains('is-active'),
        composerVisible: r.width > 100 && r.height > 20 && r.bottom <= window.innerHeight + 1,
        rightPanelHidden: document.getElementById('right-panel').hidden,
        turnCount: document.querySelectorAll('#session-turns .turn-card, #session-turns .turn-summary-row').length,
        selectedTreeSession: document.querySelector('.tree-session.active .tree-session-title')?.textContent ?? null,
        docHorizontalOverflowPx: Math.max(0, Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth),
      };
    })()`);
    assert(metrics.interactions.openFromBoard.view === 'session', 'board card click opens Sessions view');
    assert(metrics.interactions.openFromBoard.composerVisible === true, 'session composer visible (no regression)');
    assert(metrics.interactions.openFromBoard.rightPanelHidden === true, 'right panel stays closed by default');
    shot('09-sessions-view-1280x800.png');

    // Rail Sessions/Board switching preserves selected session & session DOM.
    abEval(abSession, `(() => { document.getElementById('rail-board').click(); return true; })()`);
    await waitForEval(abSession, `(() => !document.getElementById('view-board').hidden && document.querySelectorAll('.board-card').length === 9)()`, { label: 'board restored' });
    await sleep(400);
    metrics.interactions.railSwitch = abEval(abSession, `(() => ({
      hash: location.hash,
      boardActive: document.getElementById('rail-board').classList.contains('is-active'),
      sessionsActive: document.getElementById('rail-sessions').classList.contains('is-active'),
      storedView: localStorage.getItem('loom.ui.view'),
      selectedTreeSession: document.querySelector('.tree-session.active .tree-session-title')?.textContent ?? null,
      sessionDomKept: Boolean(document.getElementById('session-title-text')?.textContent === 'Fix slugify edge cases'),
    }))()`);
    assert(metrics.interactions.railSwitch.storedView === 'board', 'view switch persisted');
    assert(metrics.interactions.railSwitch.selectedTreeSession === 'Fix slugify edge cases', 'selected session kept across Board/Sessions switch');

    // 8) Stop and close the Active card (D3).
    abEval(abSession, `(() => {
      const card = document.querySelector('.board-card-active');
      card.querySelector('details.menu summary').click();
      return true;
    })()`);
    await waitForEval(abSession, `(() => Boolean(document.querySelector('.board-card-active details.menu[open]')))()`, { label: 'active card menu open' });
    metrics.interactions.activeMenuActions = abEval(abSession, `(() => [...document.querySelector('.board-card-active').querySelectorAll('[data-board-action]')].map((b) => b.textContent))()`);
    abEval(abSession, `(() => { document.querySelector('.board-card-active [data-board-action="close"]').click(); return true; })()`);
    await waitForEval(abSession, `(() => document.getElementById('board-confirm-dialog')?.open)()`, { label: 'stop-and-close confirm dialog' });
    await sleep(250);
    metrics.interactions.stopAndCloseConfirm = abEval(abSession, `(() => ({
      title: document.getElementById('board-confirm-title').textContent,
      message: document.getElementById('board-confirm-message').textContent,
      ok: document.getElementById('board-confirm-ok').textContent,
    }))()`);
    assert(
      metrics.interactions.stopAndCloseConfirm.message === 'Stop the running turn and close this session? Partial output and changes are kept.',
      'exact stop-and-close confirm copy',
    );
    shot('10-stop-and-close-confirm-1280x800.png');
    abEval(abSession, `(() => { document.getElementById('board-confirm-ok').click(); return true; })()`);
    await waitForEval(abSession, `(() => {
      const card = [...document.querySelectorAll('.board-card')].find((c) => c.querySelector('.board-card-title')?.textContent === 'Run the full test suite and report findings');
      return card && card.dataset.state === 'closed' && card.closest('.board-column')?.dataset.column === 'closed';
    })()`, { label: 'active card closed via stop and close' });
    await sleep(600);
    const runCheck = await (await fetch(`${base}/api/runs/${encodeURIComponent(info.activeRunId)}`)).json();
    metrics.interactions.stopAndClose = {
      layout: abEval(abSession, LAYOUT_EXPR),
      card: abEval(abSession, boardCardInfoExpr('Run the full test suite and report findings')),
      runStatus: runCheck.status,
      runningSectionHidden: abEval(abSession, `(() => document.getElementById('running-section').hidden)()`),
      railRunningHidden: abEval(abSession, `(() => document.getElementById('rail-running').hidden)()`),
    };
    assert(metrics.interactions.stopAndClose.runStatus === 'cancelled', 'Stop and close cancels the active run');
    assert(metrics.interactions.stopAndClose.card.badge === 'Closed', 'stop-and-close card shows Closed badge');
    assert(metrics.interactions.stopAndClose.layout.columns[0].count === '0', 'Active column is empty after Stop and close');
    shot('11-after-stop-close-1280x800.png');

    // 9) Light theme spot check.
    abEval(abSession, `(() => { document.documentElement.dataset.theme = 'light'; return true; })()`);
    await sleep(350);
    metrics.interactions.lightTheme = {
      contrast: abEval(abSession, CONTRAST_EXPR),
      docHorizontalOverflowPx: abEval(abSession, LAYOUT_EXPR).docHorizontalOverflowPx,
    };
    shot('12-board-light-1280x800.png');
    abEval(abSession, `(() => { document.documentElement.dataset.theme = 'dark'; return true; })()`);
    await sleep(250);

    // 10) Other viewports.
    ab(abSession, ['set', 'viewport', '1440', '900']);
    await sleep(500);
    metrics.viewports['1440x900'] = { board: abEval(abSession, LAYOUT_EXPR) };
    shot('13-board-1440x900.png');

    ab(abSession, ['set', 'viewport', '960', '640']);
    await sleep(500);
    metrics.viewports['960x640'] = { board: abEval(abSession, LAYOUT_EXPR) };
    shot('14-board-960x640.png');

    ab(abSession, ['set', 'viewport', '640', '427']);
    await sleep(600);
    metrics.viewports['640x427'] = { board: abEval(abSession, LAYOUT_EXPR) };
    shot('15-board-640x427.png');
    abEval(abSession, `(() => { document.getElementById('sidebar-toggle').click(); return true; })()`);
    await sleep(400);
    metrics.viewports['640x427'].sidebarCollapsed = abEval(abSession, LAYOUT_EXPR);
    shot('16-board-640x427-sidebar-collapsed.png');
    abEval(abSession, `(() => { document.getElementById('sidebar-toggle').click(); return true; })()`);
    await sleep(250);

    // 11) API timing for /api/board.
    metrics.api = { board: await timedBoardFetch(base) };

    // 12) Page / console errors.
    metrics.pageErrors = ab(abSession, ['errors'], { allowFail: true }).trim();
    metrics.console = ab(abSession, ['console'], { allowFail: true }).trim();

    // Contast spot check: every measured text pair >= 4.5:1 (dark + light).
    const contrastEntries = [];
    const collect = (obj, prefix = '') => {
      if (!obj || typeof obj !== 'object') return;
      if (typeof obj.ratio === 'number') contrastEntries.push({ name: `${prefix}${obj.label}`, ratio: obj.ratio });
      for (const [k, v] of Object.entries(obj)) if (v && typeof v === 'object') collect(v, `${prefix}${k}.`);
    };
    collect(metrics.viewports['1280x800'].contrastDark);
    collect(metrics.interactions.lightTheme.contrast);
    metrics.contrastMin = contrastEntries.reduce((m, e) => Math.min(m, e.ratio), Infinity);
    metrics.contrastEntries = contrastEntries;

    // Assertions as evidence.
    for (const [name, data] of Object.entries(metrics.viewports)) {
      const b = data.board;
      assert(b.docHorizontalOverflowPx === 0, `no horizontal page overflow at ${name} (got ${b.docHorizontalOverflowPx})`);
      assert(b.railWidth === 48, `rail is 48px at ${name}`);
      assert(b.columns.map((c) => c.label).join('>') === 'Active>Idle>Done>Closed', `column order Active>Idle>Done>Closed at ${name}`);
      if (b.cardCount > 0) assert(b.smallTargets.length === 0, `interactive targets >= 32px at ${name}: ${JSON.stringify(b.smallTargets)}`);
    }
    assert(metrics.viewports['1280x800'].board.sidebarRect.width === 272, 'sidebar 272px at 1280x800');
    assert(metrics.viewports['1440x900'].board.sidebarRect.width === 272, 'sidebar 272px at 1440x900');
    assert(metrics.viewports['1440x900'].board.columns.every((c) => c.rect.width > 150), '4 columns side by side at 1440');
    assert(metrics.viewports['960x640'].board.docHorizontalOverflowPx === 0, 'no page overflow at 960x640');
    assert(metrics.viewports['640x427'].board.docHorizontalOverflowPx === 0, 'no page overflow at 640x427');
    assert(metrics.viewports['640x427'].board.boardScrollableX === true, 'narrow board scrolls columns inside its container');
    assert(metrics.viewports['640x427'].sidebarCollapsed.docHorizontalOverflowPx === 0, 'no page overflow at 640x427 collapsed');
    assert(metrics.viewports['640x427'].board.railWidth === 48, 'rail stays visible at 640x427');
    assert(metrics.contrastMin >= 4.5, `contrast spot check >= 4.5 (min ${metrics.contrastMin})`);
    assert(metrics.api.board.medianMs < 100, `GET /api/board median under 100ms (got ${metrics.api.board.medianMs}ms)`);
    assert(metrics.pageErrors === '' && metrics.console === '', 'no page/console errors');

    fs.writeFileSync(path.join(HERE, 'layout-metrics.json'), `${JSON.stringify(metrics, null, 2)}\n`, 'utf8');
    process.stdout.write(
      `captured ${metrics.screenshots.length} screenshots; GET /api/board median ${metrics.api.board.medianMs}ms; contrast min ${metrics.contrastMin}; metrics written\n`,
    );
  } finally {
    try {
      ab(abSession, ['close'], { allowFail: true });
    } catch {
      /* ignore */
    }
    try {
      demo.child.kill();
    } catch {
      /* ignore */
    }
  }
}

main().catch((err) => {
  process.stderr.write(`${err?.stack ?? err}\n`);
  process.exit(1);
});
