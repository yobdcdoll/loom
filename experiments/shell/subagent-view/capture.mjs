#!/usr/bin/env node
/**
 * Reproducible browser evidence for issue #11 slice 5 (read-only subagent view
 * + Main <-> subagent breadcrumb).
 *
 * Uses the real web server + real public assets + synthetic local session
 * fixture + a fake in-process SDK adapter streaming a live subagent run.
 * No real Claude/Codex calls are made.
 *
 * Usage: node experiments/shell/subagent-view/capture.mjs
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
const HISTORY_SESSION = 'ses_20261231150000_subdemo1';
const CODEX_SESSION = 'ses_20261231150001_codexdemo';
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
  const res = spawnSync(AB, ['--session', session, ...args], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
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
    await sleep(120);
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

const OVERFLOW_EXPR = `(() => {
  const doc = document.documentElement;
  const sc = document.getElementById('session-scroll');
  const center = document.getElementById('session-center');
  return {
    docHorizontalOverflowPx: Math.max(0, Math.max(doc.scrollWidth, document.body.scrollWidth) - window.innerWidth),
    scrollHorizontalOverflowPx: sc ? Math.max(0, sc.scrollWidth - sc.clientWidth) : null,
    centerHorizontalOverflowPx: center ? Math.max(0, center.scrollWidth - center.clientWidth) : null,
  };
})()`;

const MAIN_EXPR = `(() => {
  const dock = document.querySelector('.session-dock');
  const composer = document.getElementById('session-composer');
  const slot = document.getElementById('session-view-slot');
  const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) }; };
  return {
    title: document.getElementById('session-title-text')?.textContent ?? null,
    crumbTitle: document.getElementById('session-crumb-title')?.textContent ?? null,
    slotHidden: slot ? slot.hidden : null,
    slotRect: rect(slot),
    switchLabel: document.getElementById('subagent-switch-label')?.textContent ?? null,
    switchAriaLabel: document.getElementById('subagent-switch-btn')?.getAttribute('aria-label') ?? null,
    mode: document.body.getAttribute('data-session-mode'),
    entries: [...document.querySelectorAll('#session-turns .subagent-entry')].map((b) => ({
      text: b.innerText.replace(/\\s+/g, ' ').trim(),
      aria: b.getAttribute('aria-label'),
      chip: b.querySelector('.chip')?.innerText.trim() ?? null,
      rect: rect(b),
    })),
    turns: [...document.querySelectorAll('.turn-card')].map((a) => ({
      runId: a.dataset.runId,
      processOpen: !a.querySelector('.turn-process')?.hidden,
      processVisible: (() => { const p = a.querySelector('.turn-process'); return p ? !p.hidden : false; })(),
      processItems: a.querySelectorAll('.turn-process .tl-item').length,
    })),
    dockDisplay: dock ? getComputedStyle(dock).display : null,
    dockVisible: dock ? Boolean(dock.offsetWidth || dock.offsetHeight) && getComputedStyle(dock).display !== 'none' : null,
    composerVisible: composer ? Boolean(composer.offsetWidth || composer.offsetHeight) && getComputedStyle(composer).display !== 'none' : null,
    composerDraft: document.getElementById('turn-goal')?.value ?? null,
    turnGoalDisabled: document.getElementById('turn-goal')?.disabled ?? null,
    queueTrayHidden: document.getElementById('queue-tray')?.hidden ?? null,
    stopBtnVisible: (() => { const b = document.getElementById('session-stop-btn'); return b ? !b.hidden && getComputedStyle(b).display !== 'none' : null; })(),
    subagentViewHidden: document.getElementById('subagent-view')?.hidden ?? null,
    mainTurnsDisplay: getComputedStyle(document.getElementById('session-turns')).display,
    overflow: ${OVERFLOW_EXPR},
  };
})()`;

const SUBAGENT_EXPR = `(() => {
  const view = document.getElementById('subagent-view');
  const dock = document.querySelector('.session-dock');
  const composer = document.getElementById('session-composer');
  const stop = document.getElementById('session-stop-btn');
  const tray = document.getElementById('queue-tray');
  const banner = document.querySelector('.subagent-notice');
  const badge = document.getElementById('subagent-status-badge');
  const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) }; };
  const visible = (el) => Boolean(el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden');
  const details = [...document.querySelectorAll('#subagent-result-body details')];
  return {
    mode: document.body.getAttribute('data-session-mode'),
    hidden: view ? view.hidden : null,
    title: document.getElementById('subagent-view-title')?.textContent ?? null,
    titleVisible: visible(document.getElementById('subagent-view-title')),
    bgChipHidden: document.getElementById('subagent-bg-chip')?.hidden ?? null,
    statusText: badge?.innerText.trim() ?? null,
    statusClass: badge?.className ?? null,
    hasSpinner: Boolean(badge?.querySelector('.spinner')),
    duration: document.getElementById('subagent-duration')?.hidden ? null : document.getElementById('subagent-duration')?.textContent ?? '',
    origin: document.getElementById('subagent-origin')?.textContent ?? null,
    counts: document.getElementById('subagent-counts')?.textContent ?? null,
    notice: document.getElementById('subagent-note')?.textContent ?? null,
    noticeVisible: visible(banner),
    noticeRect: rect(banner),
    backMainVisible: visible(document.getElementById('subagent-back-main')),
    promptSummary: document.querySelector('#subagent-prompt-box summary')?.textContent ?? null,
    promptOpen: document.querySelector('#subagent-prompt-box details')?.open ?? null,
    promptText: document.querySelector('#subagent-prompt-box pre')?.textContent ?? null,
    processItems: document.querySelectorAll('#subagent-process .tl-item').length,
    workRuns: [...document.querySelectorAll('#subagent-process .work-run')].map((d) => ({ open: d.open, summary: d.querySelector('summary')?.textContent ?? null })),
    commands: [...document.querySelectorAll('#subagent-process .command-text')].map((c) => c.textContent),
    commandOutputs: [...document.querySelectorAll('#subagent-process .command-output')].map((o) => o.textContent),
    resultOpen: details[0]?.open ?? null,
    resultSummary: details[0]?.querySelector('summary')?.textContent ?? null,
    resultText: document.querySelector('#subagent-result-body .subagent-result-md')?.innerText ?? null,
    resultHtmlIsMarkdown: Boolean(document.querySelector('#subagent-result-body .subagent-result-md strong, #subagent-result-body .subagent-result-md code')),
    resultRawScripts: document.querySelectorAll('#subagent-result-body script').length,
    resultNote: document.querySelector('#subagent-result-body .subagent-result-note')?.textContent ?? null,
    errorNote: document.querySelector('#subagent-result-body .subagent-error-note')?.textContent ?? null,
    inputCount: view ? view.querySelectorAll('textarea, input, form, [contenteditable="true"]').length : null,
    viewButtons: view ? [...view.querySelectorAll('button')].map((b) => ({ label: b.getAttribute('aria-label') || b.textContent.trim(), cls: String(b.className || '') })) : [],
    dockDisplay: dock ? getComputedStyle(dock).display : null,
    dockVisible: dock ? Boolean(dock.offsetWidth || dock.offsetHeight) && getComputedStyle(dock).display !== 'none' : null,
    composerVisible: composer ? Boolean(composer.offsetWidth || composer.offsetHeight) && getComputedStyle(composer).display !== 'none' : null,
    stopBtnVisible: stop ? !stop.hidden && Boolean(stop.offsetWidth || stop.offsetHeight) && getComputedStyle(stop).display !== 'none' : null,
    queueTrayHidden: tray ? tray.hidden : null,
    mainTurnsDisplay: getComputedStyle(document.getElementById('session-turns')).display,
    sessionHeadDisplay: getComputedStyle(document.querySelector('.session-head')).display,
    breadcrumb: {
      slotHidden: document.getElementById('session-view-slot')?.hidden ?? null,
      chain: [...document.querySelectorAll('#subagent-crumb-chain > *')].map((e) => ({ tag: e.tagName, text: e.textContent.trim(), current: e.getAttribute('aria-current'), key: e.dataset.subagentKey || null })),
      switchLabel: document.getElementById('subagent-switch-label')?.textContent ?? null,
      switchAriaLabel: document.getElementById('subagent-switch-btn')?.getAttribute('aria-label') ?? null,
      switchAriaCurrent: document.getElementById('subagent-switch-btn')?.getAttribute('aria-current') ?? null,
      expanded: document.getElementById('subagent-switch-btn')?.getAttribute('aria-expanded') ?? null,
      menuHidden: document.getElementById('subagent-menu')?.hidden ?? null,
    },
    overflow: ${OVERFLOW_EXPR},
  };
})()`;

const MENU_EXPR = `(() => {
  const menu = document.getElementById('subagent-menu');
  const trigger = document.getElementById('subagent-switch-btn');
  return {
    hidden: menu?.hidden ?? null,
    expanded: trigger?.getAttribute('aria-expanded') ?? null,
    role: menu?.getAttribute('role') ?? null,
    groups: [...document.querySelectorAll('#subagent-menu .subagent-menu-group')].map((g) => g.textContent.trim()),
    options: [...document.querySelectorAll('#subagent-menu [role="option"]')].map((o) => ({
      text: o.innerText.replace(/\\s+/g, ' ').trim(),
      selected: o.getAttribute('aria-selected'),
      key: o.dataset.subagentKey || null,
      nested: o.classList.contains('is-nested'),
      rect: (() => { const r = o.getBoundingClientRect(); return { width: Math.round(r.width), height: Math.round(r.height) }; })(),
    })),
    activeIsOption: document.activeElement?.getAttribute('role') === 'option',
  };
})()`;

const MIN_TARGETS_EXPR = `(() => {
  const visible = (el) => Boolean(el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden');
  const sels = ['#subagent-switch-btn', '#subagent-crumb-chain button', '#subagent-back-main', '.subagent-entry', '#subagent-menu [role="option"]', '#subagent-prompt-box summary', '#subagent-result-body summary'];
  const seen = new Set();
  const items = [];
  for (const sel of sels) {
    for (const el of document.querySelectorAll(sel)) {
      if (seen.has(el) || !visible(el)) continue;
      seen.add(el);
      const r = el.getBoundingClientRect();
      items.push({ sel, text: el.getAttribute('aria-label') || el.textContent.trim().slice(0, 40), width: Math.round(r.width), height: Math.round(r.height) });
    }
  }
  return items;
})()`;

const CONTRAST_EXPR = `(() => {
  function parse(rgb) {
    const m = String(rgb).match(/rgba?\\(([^)]+)\\)/);
    if (!m) return null;
    const p = m[1].split(',').map((v) => parseFloat(v));
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  }
  function lum(c) {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  }
  function bgOf(el) {
    const layers = [];
    let cur = el;
    while (cur) {
      const c = parse(getComputedStyle(cur).backgroundColor);
      if (c && c.a > 0.001) {
        layers.push(c);
        if (c.a >= 0.999) break;
      }
      cur = cur.parentElement;
    }
    let out = { r: 11, g: 12, b: 14, a: 1 };
    for (let i = layers.length - 1; i >= 0; i -= 1) {
      const layer = layers[i];
      if (layer.a >= 0.999) out = { r: layer.r, g: layer.g, b: layer.b, a: 1 };
      else out = { r: layer.r * layer.a + out.r * (1 - layer.a), g: layer.g * layer.a + out.g * (1 - layer.a), b: layer.b * layer.a + out.b * (1 - layer.a), a: 1 };
    }
    return out;
  }
  function ratio(el) {
    const fg = parse(getComputedStyle(el).color);
    if (!fg) return null;
    const bg = bgOf(el);
    const comp = fg.a >= 0.999 ? fg : { r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 };
    const l1 = lum(comp);
    const l2 = lum(bg);
    const hi = Math.max(l1, l2);
    const lo = Math.min(l1, l2);
    return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
  }
  const samples = [
    ['subagentTitle', '#subagent-view-title'],
    ['subagentMeta', '#subagent-origin'],
    ['subagentCounts', '#subagent-counts'],
    ['subagentNotice', '#subagent-note'],
    ['statusBadge', '#subagent-status-badge'],
    ['breadcrumbSwitch', '#subagent-switch-btn'],
    ['entryRow', '.subagent-entry .subagent-label'],
    ['resultText', '#subagent-result-body .subagent-result-md p'],
    ['menuItem', '#subagent-menu [role="option"]'],
  ];
  const out = {};
  for (const [name, sel] of samples) {
    const el = document.querySelector(sel);
    out[name] = el ? ratio(el) : null;
  }
  return { theme: document.documentElement.getAttribute('data-theme'), ratios: out };
})()`;

function writeScreenshot(session, name) {
  ab(session, ['screenshot', path.join(UI_DIR, name)]);
}

const EXPAND_TURNS_EXPR = `(() => {
  for (const row of document.querySelectorAll('.turn-summary-row')) {
    const card = row.closest('.turn-card');
    const panel = card?.querySelector('.turn-process');
    if (panel && panel.hidden) row.click();
  }
  return true;
})()`;

const CLICK_ENTRY_EXPR = (needle) => `(() => {
  const btn = [...document.querySelectorAll('#session-turns .subagent-entry')].find((b) => b.innerText.includes(${JSON.stringify(needle)}));
  if (!btn) return false;
  btn.click();
  return true;
})()`;

const CLICK_MAIN_CRUMB_EXPR = `(() => {
  const btn = document.querySelector('#subagent-crumb-chain .subagent-crumb-main');
  if (!btn) return false;
  btn.click();
  return true;
})()`;

const CLICK_MENU_OPTION_EXPR = (needle) => `(() => {
  const opt = [...document.querySelectorAll('#subagent-menu [role="option"]')].find((o) => o.innerText.includes(${JSON.stringify(needle)}));
  if (!opt) return false;
  opt.click();
  return true;
})()`;

async function main() {
  fs.mkdirSync(UI_DIR, { recursive: true });
  const demo = startDemo();
  const info = await demo.ready;
  const base = info.url;
  const abSession = `subagent-evidence-${Date.now()}`;
  const metrics = {
    capturedAt: new Date().toISOString(),
    agentBrowser: AB,
    note: 'Real server + real public assets + synthetic session fixture + fake in-process SDK adapter streaming a live run; no real Claude/Codex calls.',
    sessionId: HISTORY_SESSION,
    codexSessionId: CODEX_SESSION,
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
  const openUrl = async (hash, readyExpr, label) => {
    ab(abSession, ['open', `${base}/${hash}`]);
    // hash-only navigation in the same tab does not re-run init(); reload to
    // emulate a fresh page load (history replay / deep link).
    ab(abSession, ['reload']);
    await waitForEval(abSession, readyExpr, { label });
    await sleep(350);
  };

  try {
    ab(abSession, ['set', 'viewport', '1280', '800']);
    const historyUrl = `#session/${HISTORY_SESSION}`;
    const readyHistory = `(() => Boolean(document.getElementById('session-crumb-title')?.textContent.includes('Fix slugify edge cases') && document.querySelectorAll('.turn-card').length === 2 && document.querySelectorAll('#session-turns .subagent-entry').length >= 4))()`;
    await openUrl(historyUrl, readyHistory, 'history session loaded with subagent entries');
    abEval(abSession, EXPAND_TURNS_EXPR);
    await sleep(250);
    // Scroll to the top so Turn 1's two subagent entries are visible.
    abEval(abSession, `(() => { document.getElementById('session-scroll').scrollTop = 40; return true; })()`);
    await sleep(250);

    // 1) Historical main view: subagent entries inside View process.
    metrics.interactions.historyMain = abEval(abSession, MAIN_EXPR);
    metrics.interactions.historyMain.scrollTop = abEval(abSession, `document.getElementById('session-scroll').scrollTop`);
    shot('01-history-main-entries-1280x800.png');
    assert(metrics.interactions.historyMain.entries.length === 4, 'four top-level subagent entries across two turns (nested one lives inside its parent view)');
    assert(
      metrics.interactions.historyMain.entries.some((e) => e.text.includes('Explore · Search files related to slugify')),
      'explore entry label',
    );
    assert(
      metrics.interactions.historyMain.entries.some((e) => e.text.includes('Plan · Plan the slugify fix')),
      'plan entry label',
    );
    assert(
      metrics.interactions.historyMain.entries.some((e) => e.chip === 'Completed'),
      'completed status chip on entries',
    );
    assert(metrics.interactions.historyMain.slotHidden === false, 'breadcrumb slot visible with subagents');
    assert(metrics.interactions.historyMain.switchLabel === 'Subagents (5)', 'main-mode switch shows total subagents');
    assert(metrics.interactions.historyMain.overflow.docHorizontalOverflowPx === 0, 'no horizontal overflow in history main');

    // Set a composer draft to verify it survives entering/leaving the subagent view.
    abEval(abSession, `(() => { const el = document.getElementById('turn-goal'); el.focus(); el.value = 'draft follow-up after review'; el.dispatchEvent(new Event('input', { bubbles: true })); return el.value; })()`);
    await sleep(100);

    // 2) Click the first subagent entry -> read-only subagent view replaces the main view.
    assert(abEval(abSession, CLICK_ENTRY_EXPR('Explore · Search files related to slugify')), 'clicked Explore entry');
    await waitForEval(
      abSession,
      `(() => document.body.getAttribute('data-session-mode') === 'subagent' && document.getElementById('subagent-view-title')?.textContent?.includes('Explore · Search files related to slugify'))()`,
      { label: 'subagent view opened' },
    );
    await sleep(250);
    metrics.interactions.historySubagentView = abEval(abSession, SUBAGENT_EXPR);
    shot('02-history-subagent-view-1280x800.png');
    const hv = metrics.interactions.historySubagentView;
    assert(hv.title === 'Explore · Search files related to slugify', 'subagent title');
    assert(hv.statusText === 'Completed', 'completed status badge');
    assert(hv.duration === '5s', `duration 5s, got ${hv.duration}`);
    assert(hv.origin && hv.origin.includes('Turn 1') && hv.origin.includes('Claude Code'), 'origin line Turn 1 · Claude Code');
    assert(hv.noticeVisible, 'one-shot notice bar visible');
    assert(
      hv.notice === "Read-only subagent view. This subagent ran once and returned its result to the main agent — it can't be messaged, resumed, or dispatched again from here. To try again, go back to Main and ask the main agent.",
      'exact one-shot notice',
    );
    assert(hv.dockDisplay === 'none' && hv.dockVisible === false, 'composer/tray dock hidden');
    assert(hv.composerVisible === false, 'composer not visible');
    assert(hv.stopBtnVisible === false, 'Stop hidden');
    assert(hv.inputCount === 0, 'no input/textarea/form inside subagent view');
    assert(
      hv.viewButtons.some((b) => b.label === 'Back to Main') &&
        hv.viewButtons.every(
          (b) =>
            b.label === 'Back to Main' ||
            b.cls.includes('file-link') ||
            b.cls.includes('copy-btn') ||
            b.cls.includes('output-toggle'),
        ),
      `only Back to Main + right-panel file links inside view, got ${JSON.stringify(hv.viewButtons)}`,
    );
    assert(hv.mainTurnsDisplay === 'none' && hv.sessionHeadDisplay === 'none', 'main timeline + head hidden');
    assert(hv.processItems >= 4, `subagent steps rendered (${hv.processItems})`);
    assert(hv.resultText && hv.resultText.includes('Found the slugify implementation'), 'result text rendered');
    assert(hv.resultOpen === true, 'Subagent result open by default');
    assert(hv.resultSummary === 'Subagent result', 'Subagent result summary');
    assert(hv.breadcrumb.chain.length === 1 && hv.breadcrumb.chain[0].text === 'Main', 'breadcrumb has Main crumb');
    assert(hv.breadcrumb.switchLabel === 'Explore · Search files related to slugify', 'active crumb label');
    assert(hv.breadcrumb.switchAriaCurrent === 'page', 'aria-current on active crumb');
    assert(hv.overflow.docHorizontalOverflowPx === 0 && hv.overflow.scrollHorizontalOverflowPx === 0, 'no horizontal overflow in subagent view');

    // 3) Expand process group + command output; verify mono output.
    abEval(abSession, `(() => { const d = document.querySelector('#subagent-process .work-run'); if (d) d.open = true; const c = document.querySelector('#subagent-process .command-details'); if (c) c.open = true; return true; })()`);
    await sleep(200);
    metrics.interactions.historySubagentExpanded = abEval(abSession, SUBAGENT_EXPR);
    shot('03-subagent-view-expanded-1280x800.png');
    assert(metrics.interactions.historySubagentExpanded.commands.includes('ls tests'), 'command shown');
    assert(
      metrics.interactions.historySubagentExpanded.commandOutputs.some((o) => o.includes('test_slugify.py')),
      'command output shown mono',
    );
    const minTargets1280 = abEval(abSession, MIN_TARGETS_EXPR);
    assert(minTargets1280.length > 0 && minTargets1280.every((t) => t.width >= 32 && t.height >= 32), `controls >= 32px at 1280: ${JSON.stringify(minTargets1280.filter((t) => t.width < 32 || t.height < 32))}`);
    metrics.viewports['1280x800'] = {
      main: metrics.interactions.historyMain,
      subagent: metrics.interactions.historySubagentView,
      minTargets: minTargets1280,
      contrast: abEval(abSession, CONTRAST_EXPR),
    };

    // 4) Breadcrumb dropdown (all turns, nested + background markers).
    abEval(abSession, `(() => { document.getElementById('subagent-switch-btn').click(); return true; })()`);
    await waitForEval(abSession, `(() => !document.getElementById('subagent-menu').hidden && document.querySelectorAll('#subagent-menu [role="option"]').length >= 6)()`, { label: 'subagent dropdown open' });
    await sleep(200);
    metrics.interactions.dropdown = abEval(abSession, MENU_EXPR);
    shot('04-subagent-dropdown-1280x800.png');
    assert(metrics.interactions.dropdown.groups.join(',') === 'Turn 1,Turn 2', 'grouped by Turn 1 / Turn 2');
    assert(metrics.interactions.dropdown.options.length === 6, 'Main session + 5 subagents');
    assert(metrics.interactions.dropdown.options[0].text.includes('Main session') && metrics.interactions.dropdown.options[0].selected === 'false', 'Main session option present (not current) while in subagent view');
    assert(
      metrics.interactions.dropdown.options.some((o) => o.selected === 'true' && o.text.includes('Explore · Search files related to slugify')),
      'active subagent option marked selected',
    );
    assert(metrics.interactions.dropdown.options.some((o) => o.nested && o.text.includes('Plan · Draft fix plan')), 'nested subagent listed with indent');
    assert(metrics.interactions.dropdown.options.some((o) => o.text.includes('Background') && o.text.includes('Check changelog')), 'background chip shown in dropdown');
    assert(metrics.interactions.dropdown.options.every((o) => o.rect.height >= 32), 'dropdown options >= 32px');

    // Switch to another subagent across turns (Turn 2 nested subagent).
    assert(abEval(abSession, CLICK_MENU_OPTION_EXPR('Draft fix plan')), 'picked nested subagent in dropdown');
    await waitForEval(abSession, `(() => document.getElementById('subagent-view-title')?.textContent?.includes('Plan · Draft fix plan'))()`, { label: 'nested subagent view' });
    await sleep(200);
    metrics.interactions.nestedView = abEval(abSession, SUBAGENT_EXPR);
    shot('05-nested-subagent-breadcrumb-1280x800.png');
    assert(metrics.interactions.nestedView.statusText === 'Completed', 'nested subagent completed');
    assert(metrics.interactions.nestedView.duration === '2s', `nested duration 2s, got ${metrics.interactions.nestedView.duration}`);
    assert(metrics.interactions.nestedView.resultText.includes('Nested plan'), 'nested result shown');
    const nestedChain = metrics.interactions.nestedView.breadcrumb.chain.map((c) => c.text);
    assert(nestedChain[0] === 'Main', 'chain starts at Main');
    assert(nestedChain.some((t) => t.includes('Audit CLI')), `parent crumb present in nested chain: ${JSON.stringify(nestedChain)}`);
    assert(metrics.interactions.nestedView.breadcrumb.switchLabel === 'Plan · Draft fix plan', 'nested active crumb');
    assert(metrics.interactions.nestedView.origin.includes('Turn 2'), 'nested origin Turn 2');

    // Click ancestor crumb -> parent subagent; its nested subagent entry is clickable too.
    abEval(abSession, `(() => { const b = document.querySelector('#subagent-crumb-chain .subagent-crumb-ancestor'); if (b) b.click(); return Boolean(b); })()`);
    await waitForEval(abSession, `(() => document.getElementById('subagent-view-title')?.textContent?.includes('Explore · Audit CLI entry point'))()`, { label: 'parent crumb switch' });
    await sleep(150);
    metrics.interactions.parentViewNestedEntry = abEval(
      abSession,
      `(() => ({ count: document.querySelectorAll('#subagent-process .subagent-entry').length, text: document.querySelector('#subagent-process .subagent-entry')?.innerText.replace(/\\s+/g, ' ').trim() ?? null }))()`,
    );
    assert(
      metrics.interactions.parentViewNestedEntry.count === 1 && metrics.interactions.parentViewNestedEntry.text.includes('Plan · Draft fix plan'),
      `nested entry inside parent subagent view: ${JSON.stringify(metrics.interactions.parentViewNestedEntry)}`,
    );
    abEval(abSession, `(() => { const b = document.querySelector('#subagent-process .subagent-entry'); if (b) b.click(); return Boolean(b); })()`);
    await waitForEval(abSession, `(() => document.getElementById('subagent-view-title')?.textContent?.includes('Plan · Draft fix plan'))()`, { label: 'nested entry click' });
    await sleep(120);
    assert(abEval(abSession, CLICK_MAIN_CRUMB_EXPR), 'clicked Main crumb');
    await waitForEval(abSession, `(() => document.body.getAttribute('data-session-mode') === null && document.getElementById('subagent-view')?.hidden === true)()`, { label: 'back to Main' });
    await sleep(250);
    metrics.interactions.backToMain = abEval(abSession, MAIN_EXPR);
    metrics.interactions.backToMain.scrollTop = abEval(abSession, `document.getElementById('session-scroll').scrollTop`);
    shot('06-back-to-main-1280x800.png');
    assert(metrics.interactions.backToMain.composerVisible === true, 'composer visible after returning to Main');
    assert(metrics.interactions.backToMain.composerDraft === 'draft follow-up after review', 'composer draft preserved');
    assert(metrics.interactions.backToMain.turns.every((t) => t.processOpen), 'expanded process state preserved');
    assert(metrics.interactions.backToMain.entries.length === 4, 'main timeline entries intact');
    assert(
      Math.abs(metrics.interactions.backToMain.scrollTop - metrics.interactions.historyMain.scrollTop) <= 2,
      `main timeline scroll restored (${metrics.interactions.historyMain.scrollTop} -> ${metrics.interactions.backToMain.scrollTop})`,
    );
    assert(metrics.interactions.backToMain.slotHidden === false && metrics.interactions.backToMain.switchLabel === 'Subagents (5)', 'breadcrumb back to Main mode');

    // 5) Main-mode dropdown + Esc closes and restores focus to trigger.
    abEval(abSession, `(() => { document.getElementById('subagent-switch-btn').click(); return true; })()`);
    await waitForEval(abSession, `(() => !document.getElementById('subagent-menu').hidden)()`, { label: 'main-mode dropdown' });
    await sleep(150);
    shot('07-main-breadcrumb-dropdown-1280x800.png');
    ab(abSession, ['press', 'Escape']);
    await sleep(200);
    metrics.interactions.dropdownEsc = abEval(abSession, `(() => ({ menuHidden: document.getElementById('subagent-menu').hidden, expanded: document.getElementById('subagent-switch-btn').getAttribute('aria-expanded'), focusOnTrigger: document.activeElement === document.getElementById('subagent-switch-btn') }))()`);
    assert(metrics.interactions.dropdownEsc.menuHidden === true && metrics.interactions.dropdownEsc.focusOnTrigger === true, 'Esc closes dropdown and restores focus');

    // 6) Codex session: no entry, no breadcrumb, nothing fabricated.
    await openUrl(
      `#session/${CODEX_SESSION}`,
      `(() => Boolean(document.getElementById('session-crumb-title')?.textContent.includes('Codex session without subagents') && document.querySelectorAll('.turn-card').length === 1 && document.querySelectorAll('.turn-process .tl-item').length > 0))()`,
      'codex session loaded',
    );
    abEval(abSession, EXPAND_TURNS_EXPR);
    await sleep(200);
    metrics.interactions.codex = abEval(abSession, MAIN_EXPR);
    shot('08-codex-no-entry-1280x800.png');
    assert(metrics.interactions.codex.entries.length === 0, 'Codex shows no subagent entries');
    assert(metrics.interactions.codex.slotHidden === true, 'Codex shows no breadcrumb slot');
    assert(metrics.interactions.codex.mode === null, 'Codex stays in main mode');
    assert(metrics.interactions.codex.composerVisible === true, 'Codex composer normal');

    // 7) Live run: running -> completed via SSE, then reload/replay matches.
    const liveCreated = await fetch(`${base}/api/projects/${info.projectId}/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ goal: 'Live subagent run: inspect slugify', agent: 'claude-code', permission: 'default' }),
    }).then((r) => r.json());
    const liveSessionId = liveCreated.sessionId;
    const liveRunId = liveCreated.runId;
    metrics.live = { sessionId: liveSessionId, runId: liveRunId };
    await openUrl(
      `#session/${liveSessionId}`,
      `(() => document.querySelectorAll('#session-turns .subagent-entry').length >= 1)()`,
      'live subagent entry appears',
    );
    abEval(abSession, EXPAND_TURNS_EXPR);
    await waitForEval(abSession, `(() => { const b = document.querySelector('#session-turns .subagent-entry'); return Boolean(b && b.innerText.includes('Running')); })()`, { label: 'live subagent running state', timeoutMs: 6000 });
    metrics.interactions.liveMainRunning = abEval(abSession, MAIN_EXPR);
    shot('09-live-main-running-1280x800.png');
    assert(metrics.interactions.liveMainRunning.entries.some((e) => e.chip === 'Running'), 'live entry shows Running');

    // Enter the running subagent view.
    assert(abEval(abSession, CLICK_ENTRY_EXPR('Explore · Search files related to slugify')), 'clicked live running entry');
    await waitForEval(
      abSession,
      `(() => document.body.getAttribute('data-session-mode') === 'subagent' && document.getElementById('subagent-status-badge')?.innerText.trim() === 'Running')()`,
      { label: 'live subagent view running', timeoutMs: 5000 },
    );
    // Expand a work group while running to prove SSE updates preserve open state.
    abEval(abSession, `(() => { const d = document.querySelector('#subagent-process .work-run'); if (d && !d.open) d.querySelector('summary').click(); return Boolean(d); })()`);
    await sleep(900);
    metrics.interactions.liveSubagentRunning = abEval(abSession, SUBAGENT_EXPR);
    shot('10-live-subagent-running-1280x800.png');
    const lr = metrics.interactions.liveSubagentRunning;
    assert(lr.statusText === 'Running' && lr.hasSpinner === true, 'running badge with spinner');
    assert(/^\d+:\d{2}$/.test(lr.duration || ''), `live duration clock, got ${lr.duration}`);
    assert(lr.noticeVisible === true, 'one-shot notice visible while running');
    assert(lr.dockDisplay === 'none' && lr.composerVisible === false && lr.stopBtnVisible === false, 'read-only while running');

    // Wait for live completion + SSE append (Explore result, then Plan subagent appears).
    await waitForEval(
      abSession,
      `(() => document.getElementById('subagent-status-badge')?.innerText.trim() === 'Completed' && document.querySelector('#subagent-result-body .subagent-result-md')?.innerText.includes('Found the slugify implementation'))()`,
      { label: 'live subagent completed + result', timeoutMs: 8000 },
    );
    await sleep(250);
    metrics.interactions.liveSubagentCompleted = abEval(abSession, SUBAGENT_EXPR);
    shot('11-live-subagent-completed-1280x800.png');
    assert(metrics.interactions.liveSubagentCompleted.statusText === 'Completed', 'live completed');
    assert(metrics.interactions.liveSubagentCompleted.resultText.includes('Found the slugify implementation'), 'live result rendered');
    assert(metrics.interactions.liveSubagentCompleted.resultOpen === true, 'live result open');
    assert(metrics.interactions.liveSubagentCompleted.workRuns.some((w) => w.open), 'expanded work group preserved across live SSE updates');

    // While still in the subagent view, wait for the whole turn to finish; main updates in background.
    await waitForEval(
      abSession,
      `(async () => { const r = await fetch('/api/runs/${liveRunId}'); const j = await r.json(); return ['succeeded','failed','cancelled','incomplete'].includes(j.status); })()`,
      { label: 'live run terminal', timeoutMs: 12000 },
    );
    await openUrl(
      `#session/${liveSessionId}`,
      `(() => Boolean(document.querySelector('.turn-card') && document.querySelector('#session-turns .subagent-entry') && document.querySelectorAll('#session-turns .subagent-entry').length >= 2))()`,
      'live session reload (replay)',
    );
    abEval(abSession, EXPAND_TURNS_EXPR);
    await sleep(300);
    metrics.interactions.liveReplayMain = abEval(abSession, MAIN_EXPR);
    assert(metrics.interactions.liveReplayMain.entries.length === 2, 'replayed live run has both subagents');
    assert(metrics.interactions.liveReplayMain.entries.every((e) => e.chip === 'Completed'), 'replayed entries completed');
    // Open dropdown to check live-added subagents are listed after replay.
    abEval(abSession, `(() => { document.getElementById('subagent-switch-btn').click(); return true; })()`);
    await waitForEval(abSession, `(() => !document.getElementById('subagent-menu').hidden)()`, { label: 'replay dropdown' });
    await sleep(120);
    metrics.interactions.liveReplayDropdown = abEval(abSession, MENU_EXPR);
    assert(metrics.interactions.liveReplayDropdown.options.length === 3, 'replay dropdown: Main + 2 subagents');
    ab(abSession, ['press', 'Escape']);
    await sleep(100);
    assert(abEval(abSession, CLICK_ENTRY_EXPR('Explore · Search files related to slugify')), 'open replayed subagent');
    await waitForEval(abSession, `(() => document.body.getAttribute('data-session-mode') === 'subagent' && document.getElementById('subagent-status-badge')?.innerText.trim() === 'Completed')()`, { label: 'replayed subagent view' });
    await sleep(250);
    metrics.interactions.liveReplaySubagent = abEval(abSession, SUBAGENT_EXPR);
    shot('12-live-replay-subagent-1280x800.png');
    assert(metrics.interactions.liveReplaySubagent.title === metrics.interactions.liveSubagentCompleted.title, 'live/replay title match');
    assert(metrics.interactions.liveReplaySubagent.statusText === metrics.interactions.liveSubagentCompleted.statusText, 'live/replay status match');
    assert(metrics.interactions.liveReplaySubagent.resultText === metrics.interactions.liveSubagentCompleted.resultText, 'live/replay result match');
    assert(metrics.interactions.liveReplaySubagent.counts === metrics.interactions.liveSubagentCompleted.counts, 'live/replay counts match');
    assert(metrics.interactions.liveReplaySubagent.processItems === metrics.interactions.liveSubagentCompleted.processItems, 'live/replay process items match');

    // 8) 960x640: history main entries + subagent view + dropdown.
    ab(abSession, ['set', 'viewport', '960', '640']);
    await openUrl(historyUrl, readyHistory, 'history session at 960');
    abEval(abSession, EXPAND_TURNS_EXPR);
    await sleep(250);
    metrics.interactions.historyMain960 = abEval(abSession, MAIN_EXPR);
    shot('13-history-main-entries-960x640.png');
    assert(metrics.interactions.historyMain960.overflow.docHorizontalOverflowPx === 0, 'no horizontal overflow at 960 main');
    assert(abEval(abSession, CLICK_ENTRY_EXPR('Explore · Search files related to slugify')), 'open subagent at 960');
    await waitForEval(abSession, `(() => document.body.getAttribute('data-session-mode') === 'subagent' && document.getElementById('subagent-view-title')?.textContent?.includes('Search files related to slugify'))()`, { label: '960 subagent view' });
    await sleep(250);
    metrics.interactions.historySubagentView960 = abEval(abSession, SUBAGENT_EXPR);
    const minTargets960 = abEval(abSession, MIN_TARGETS_EXPR);
    shot('14-history-subagent-view-960x640.png');
    assert(metrics.interactions.historySubagentView960.overflow.docHorizontalOverflowPx === 0, 'no horizontal overflow at 960 subagent');
    assert(metrics.interactions.historySubagentView960.overflow.scrollHorizontalOverflowPx === 0, 'no scroll overflow at 960 subagent');
    assert(minTargets960.length > 0 && minTargets960.every((t) => t.width >= 32 && t.height >= 32), `controls >= 32px at 960: ${JSON.stringify(minTargets960.filter((t) => t.width < 32 || t.height < 32))}`);
    abEval(abSession, `(() => { document.getElementById('subagent-switch-btn').click(); return true; })()`);
    await waitForEval(abSession, `(() => !document.getElementById('subagent-menu').hidden)()`, { label: '960 dropdown' });
    await sleep(150);
    const menu960 = abEval(abSession, MENU_EXPR);
    shot('15-subagent-dropdown-960x640.png');
    assert(menu960.options.length === 6, '960 dropdown options');
    assert(menu960.options.every((o) => o.rect.height >= 32), '960 dropdown targets >= 32');
    abEval(abSession, `(() => { document.getElementById('subagent-switch-btn').click(); return true; })()`);
    await sleep(100);
    assert(abEval(abSession, CLICK_MAIN_CRUMB_EXPR), 'back to main at 960');
    await waitForEval(abSession, `(() => document.body.getAttribute('data-session-mode') === null)()`, { label: '960 back to main' });
    const main960Back = abEval(abSession, MAIN_EXPR);
    assert(main960Back.composerVisible === true && main960Back.entries.length === 4, '960 main restored');
    metrics.viewports['960x640'] = {
      main: metrics.interactions.historyMain960,
      subagent: metrics.interactions.historySubagentView960,
      dropdown: menu960,
      mainBack: main960Back,
      minTargets: minTargets960,
      contrast: abEval(abSession, CONTRAST_EXPR),
    };

    // 9) Light theme spot check (same history session / subagent view).
    ab(abSession, ['set', 'viewport', '1280', '800']);
    const patch = await fetch(`${base}/api/settings`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ theme: 'light' }),
    });
    assert(patch.status === 200, `settings PATCH light status ${patch.status}`);
    await openUrl(historyUrl, readyHistory, 'history light theme');
    abEval(abSession, EXPAND_TURNS_EXPR);
    await sleep(200);
    assert(abEval(abSession, CLICK_ENTRY_EXPR('Explore · Search files related to slugify')), 'open subagent in light theme');
    await waitForEval(abSession, `(() => document.body.getAttribute('data-session-mode') === 'subagent' && document.documentElement.getAttribute('data-theme') === 'light')()`, { label: 'light subagent view' });
    await sleep(250);
    metrics.interactions.lightSubagentView = abEval(abSession, SUBAGENT_EXPR);
    metrics.interactions.lightContrast = abEval(abSession, CONTRAST_EXPR);
    shot('16-light-subagent-view-1280x800.png');
    assert(metrics.interactions.lightContrast.theme === 'light', 'light theme applied');
    await fetch(`${base}/api/settings`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ theme: 'dark' }),
    });

    // Page errors / console errors should be empty.
    const errorsOut = ab(abSession, ['errors'], { allowFail: true });
    const consoleOut = ab(abSession, ['console'], { allowFail: true });
    metrics.pageErrors = errorsOut.trim();
    metrics.console = consoleOut.trim();
    assert(metrics.pageErrors === '', `no page errors: ${metrics.pageErrors}`);
    assert(metrics.console === '', `no console errors: ${metrics.console}`);

    // Contrast spot-checks (WCAG >= 4.5 for body text).
    for (const [label, entry] of [
      ['1280x800', metrics.viewports['1280x800'].contrast],
      ['960x640', metrics.viewports['960x640'].contrast],
      ['light', metrics.interactions.lightContrast],
    ]) {
      for (const [name, value] of Object.entries(entry.ratios)) {
        if (value === null) continue;
        assert(value >= 4.5, `contrast ${label} ${name} = ${value} (< 4.5)`);
      }
    }

    fs.writeFileSync(path.join(HERE, 'layout-metrics.json'), `${JSON.stringify(metrics, null, 2)}\n`, 'utf8');
    process.stdout.write(`captured ${metrics.screenshots.length} screenshots; layout-metrics.json written\n`);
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
