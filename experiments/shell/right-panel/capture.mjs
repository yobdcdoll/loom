#!/usr/bin/env node
/**
 * Reproducible browser evidence for issue #8 slice 4 (right tool panel).
 *
 * Uses the real web server + real public assets + a synthetic local session
 * fixture and a temporary project directory (no real Claude/Codex calls).
 *
 * Usage: node experiments/shell/right-panel/capture.mjs
 * Writes: ui/*.png, ui-metrics.json
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI_DIR = path.join(HERE, 'ui');
const DEMO = path.join(HERE, 'demo-server.mjs');
const SESSION_ID = 'ses_20261231140000_rpdemo1';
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

async function waitForEval(session, expression, { label = 'condition', timeoutMs = 10000 } = {}) {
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
  const panel = document.getElementById('right-panel');
  const center = document.getElementById('session-center');
  const composer = document.getElementById('session-composer');
  const scrim = document.getElementById('right-panel-scrim');
  const toggle = document.getElementById('session-panel-toggle');
  const rail = document.getElementById('rail');
  const doc = document.documentElement;
  const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) }; };
  const pr = rect(panel), cr = rect(center), comp = rect(composer), rr = rect(rail);
  const isDrawer = panel ? panel.classList.contains('is-drawer') : null;
  let stored = null;
  try { const s = JSON.parse(localStorage.getItem('loom.rightPanel.sessions') || '{}'); stored = s[${JSON.stringify(SESSION_ID)}] || null; } catch {}
  return {
    viewport: { width: window.innerWidth, height: window.innerHeight },
    panelHidden: panel ? panel.hidden : null,
    panelRect: pr,
    panelWidth: pr ? pr.width : null,
    isDrawer,
    railRect: rr,
    centerRect: cr,
    composerRect: comp,
    composerVisible: Boolean(comp && comp.width > 100 && comp.height > 20 && comp.bottom <= window.innerHeight + 1),
    composerOverlappedByPanel: Boolean(pr && comp && !isDrawer && pr.left < comp.right && pr.right > comp.left && pr.top < comp.bottom && pr.bottom > comp.top),
    scrimHidden: scrim ? scrim.hidden : null,
    toggleExpanded: toggle ? toggle.getAttribute('aria-expanded') : null,
    resizeDisplay: getComputedStyle(document.getElementById('right-panel-resize')).display,
    docHorizontalOverflowPx: Math.max(0, Math.max(doc.scrollWidth, document.body.scrollWidth) - window.innerWidth),
    centerHorizontalOverflowPx: center ? Math.max(0, center.scrollWidth - center.clientWidth) : null,
    panelHorizontalOverflowPx: panel && !panel.hidden ? Math.max(0, panel.scrollWidth - panel.clientWidth) : null,
    stored,
  };
})()`;

const TABS_EXPR = `(() => ({
  tabs: [...document.querySelectorAll('#right-panel-tabs [role="tab"]')].map((t) => t.textContent),
  active: document.querySelector('#right-panel-tabs [role="tab"][aria-selected="true"]')?.textContent ?? null,
  tablistRole: document.getElementById('right-panel-tabs')?.getAttribute('role'),
  tabpanelRole: document.getElementById('right-panel-body')?.getAttribute('role'),
  closeButtons: [...document.querySelectorAll('#right-panel-tabs [data-close-tab]')].map((b) => b.getAttribute('aria-label')),
}))()`;

const FILES_TAB_EXPR = `(() => {
  const body = document.getElementById('right-panel-body');
  return {
    title: body.querySelector('.rp-tab-title')?.textContent ?? null,
    itemCount: body.querySelectorAll('.rp-file-item').length,
    paths: [...body.querySelectorAll('.rp-file-item .rp-file-path')].map((e) => e.textContent),
    changed: [...body.querySelectorAll('.rp-file-item')].filter((e) => e.querySelector('.rp-file-change')).map((e) => ({ path: e.dataset.path, letter: e.querySelector('.rp-file-change').textContent })),
    hasFilter: Boolean(document.getElementById('rp-file-filter')),
    hasOpenPath: Boolean(document.getElementById('rp-open-path')),
    hasGit: [...body.querySelectorAll('.rp-file-item .rp-file-path')].some((e) => e.textContent.startsWith('.git/')),
    hasNodeModules: [...body.querySelectorAll('.rp-file-item .rp-file-path')].some((e) => e.textContent.startsWith('node_modules/')),
    hasShowIgnored: Boolean(document.getElementById('rp-show-ignored')),
    showIgnoredChecked: document.getElementById('rp-show-ignored')?.checked ?? null,
    ignoredPaths: [...body.querySelectorAll('.rp-file-item[data-ignored="true"] .rp-file-path')].map((e) => e.textContent),
    ignoredBadges: body.querySelectorAll('.rp-file-ignored').length,
  };
})()`;

const PREVIEW_EXPR = `(() => {
  const body = document.getElementById('right-panel-body');
  const md = body.querySelector('.rp-md');
  const tv = body.querySelector('.rp-text-view');
  const ph = body.querySelector('.rp-placeholder');
  const seg = [...body.querySelectorAll('.rp-segmented button')].map((b) => ({ label: b.textContent, pressed: b.getAttribute('aria-pressed') }));
  return {
    fileTitle: body.querySelector('.rp-file-title')?.textContent ?? null,
    meta: body.querySelector('.rp-viewer-meta')?.innerText.replace(/\\s+/g, ' ').trim() ?? null,
    segmented: seg,
    markdown: md ? {
      h1: md.querySelector('h1')?.textContent ?? null,
      hasTable: Boolean(md.querySelector('table')),
      hasCode: Boolean(md.querySelector('pre code')),
      imgCount: md.querySelectorAll('img').length,
      rawScriptNodes: md.querySelectorAll('script').length,
      scriptEscapedText: md.innerHTML.includes('&lt;script&gt;'),
      imagePlaceholder: md.innerText.includes('Image not shown in preview: assets/arch.png'),
    } : null,
    textView: tv ? {
      wrapped: tv.classList.contains('is-wrapped'),
      lineCount: tv.querySelectorAll('.rp-line').length,
      firstLine: tv.querySelector('.rp-lc')?.textContent ?? null,
    } : null,
    placeholder: ph ? ph.innerText.replace(/\\s+/g, ' ') : null,
    stateBlock: body.querySelector('.state-block')?.innerText.replace(/\\s+/g, ' ') ?? null,
    wrapButton: Boolean([...body.querySelectorAll('button')].find((b) => b.textContent.includes('Wrap lines'))),
    copyPathButton: Boolean([...body.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Copy path')),
  };
})()`;

const DIFF_EXPR = `(() => {
  const body = document.getElementById('right-panel-body');
  const files = [...body.querySelectorAll('.rp-diff-file')];
  const openFile = files.find((f) => f.open) || null;
  return {
    title: body.querySelector('.rp-tab-title')?.textContent ?? null,
    meta: body.querySelector('.rp-tab-meta')?.textContent ?? null,
    stats: body.querySelector('.rp-diff-file + .rp-diff-file') ? null : null,
    buttons: [...body.querySelectorAll('button')].map((b) => b.textContent.trim()).filter(Boolean),
    note: [...body.querySelectorAll('.rp-note')].map((n) => n.textContent),
    files: files.map((f) => ({
      path: f.querySelector('.rp-diff-path')?.textContent ?? null,
      badge: f.querySelector('.badge')?.textContent ?? null,
      stats: f.querySelector('.diff-stats')?.textContent ?? null,
      open: f.open,
    })),
    open: openFile ? {
      path: openFile.querySelector('.rp-diff-path')?.textContent ?? null,
      hunkHeaders: [...openFile.querySelectorAll('.dl.hunk')].map((e) => e.textContent),
      addRows: openFile.querySelectorAll('.dl.add').length,
      delRows: openFile.querySelectorAll('.dl.del').length,
      ctxRows: openFile.querySelectorAll('.dl.ctx').length,
      rawHidden: openFile.querySelector('.rp-raw-patch') ? openFile.querySelector('.rp-raw-patch').hidden : null,
      hasOpenInPreview: [...openFile.querySelectorAll('button')].some((b) => b.textContent.includes('Open in Preview')),
      hasShowRaw: [...openFile.querySelectorAll('button')].some((b) => b.textContent.includes('Show raw patch')),
    } : null,
  };
})()`;

const TRANSCRIPT_EXPR = `(() => {
  const body = document.getElementById('right-panel-body');
  const frame = body.querySelector('iframe.rp-transcript-frame');
  const src = frame?.srcdoc || '';
  return {
    title: body.querySelector('.rp-tab-title')?.textContent ?? null,
    meta: body.querySelector('.rp-tab-meta')?.textContent ?? null,
    note: body.querySelector('.rp-transcript-note')?.textContent ?? null,
    buttons: [...body.querySelectorAll('button')].map((b) => b.textContent.trim()).filter(Boolean),
    hasFrame: Boolean(frame),
    sandbox: frame?.getAttribute('sandbox') ?? null,
    srcdocLength: src.length,
    srcdocHasScript: /<script/i.test(src),
    srcdocHasExternal: /https?:\\/\\//i.test(src.replace(/https?:\\/\\/www\\.w3\\.org[^"'\\s]*/g, '')),
    srcdocHasSessionTitle: src.includes('Polish the right panel demo'),
    srcdocHasNotModelContext: src.includes('This is not the model'),
  };
})()`;

function writeScreenshot(session, name) {
  ab(session, ['screenshot', path.join(UI_DIR, name)]);
}

/** Browser-side expression counting `/file` resource entries for one project path. */
const fileRequestExpr = (path) => `(() => {
  try {
    return performance.getEntriesByType('resource').filter((e) => {
      const u = new URL(e.name);
      return u.pathname.endsWith('/file') && u.searchParams.get('path') === ${JSON.stringify(path)};
    }).length;
  } catch { return -1; }
})()`;

const skeletonCountExpr = `(() => document.querySelectorAll('#right-panel-body .skeleton').length)()`;
const activeTabExpr = `(() => document.querySelector('#right-panel-tabs [role="tab"][aria-selected="true"]')?.textContent ?? null)()`;

async function main() {
  fs.mkdirSync(UI_DIR, { recursive: true });
  const demo = startDemo();
  const info = await demo.ready;
  const base = info.url;
  const sessionUrl = `${base}/#session/${SESSION_ID}`;
  const abSession = `rp-evidence-${Date.now()}`;
  const metrics = {
    capturedAt: new Date().toISOString(),
    agentBrowser: AB,
    note: 'Real server + real public assets + synthetic session fixture + temporary project files; no real Claude/Codex calls.',
    sessionId: SESSION_ID,
    viewports: {},
    interactions: {},
    screenshots: [],
  };
  const shot = (name) => {
    writeScreenshot(abSession, name);
    metrics.screenshots.push(name);
  };

  try {
    ab(abSession, ['set', 'viewport', '1280', '800']);
    ab(abSession, ['open', sessionUrl]);
    await waitForEval(
      abSession,
      `(() => Boolean(document.getElementById('session-title-text')?.textContent.includes('Polish the right panel demo') && document.querySelectorAll('.turn-card').length === 1))()`,
      { label: 'session page loaded' },
    );
    await sleep(500);

    // 1) Default closed at 1280x800.
    await sleep(300);
    metrics.viewports['1280x800'] = { defaultClosed: abEval(abSession, LAYOUT_EXPR) };
    shot('01-default-closed-1280x800.png');

    // 2) Open via header toggle -> Files tab.
    abEval(abSession, `(() => { document.getElementById('session-panel-toggle').click(); return true; })()`);
    await waitForEval(abSession, `(() => !document.getElementById('right-panel').hidden && document.querySelectorAll('.rp-file-item').length > 0)()`, {
      label: 'Files tab loaded',
    });
    await sleep(250);
    metrics.viewports['1280x800'].files = abEval(abSession, LAYOUT_EXPR);
    metrics.viewports['1280x800'].filesTab = { ...abEval(abSession, TABS_EXPR), ...abEval(abSession, FILES_TAB_EXPR) };
    shot('02-files-1280x800.png');

    // 3) Preview: Markdown rendered (README.md).
    abEval(abSession, `(() => { document.querySelector('.rp-file-item[data-path="README.md"]').click(); return true; })()`);
    await waitForEval(abSession, `(() => Boolean(document.querySelector('#right-panel-body .rp-md')) && document.querySelector('#right-panel-tabs [role="tab"][aria-selected="true"]')?.textContent === 'Preview')()`, {
      label: 'Markdown preview rendered',
    });
    await sleep(250);
    metrics.viewports['1280x800'].previewMarkdown = abEval(abSession, LAYOUT_EXPR);
    metrics.interactions.previewMarkdown = { ...abEval(abSession, TABS_EXPR), ...abEval(abSession, PREVIEW_EXPR) };
    shot('03-preview-markdown-1280x800.png');

    // 4) Preview: Source toggle.
    abEval(abSession, `(() => { [...document.getElementById('right-panel-body').querySelectorAll('.rp-segmented button')].find((b) => b.textContent === 'Source').click(); return true; })()`);
    await waitForEval(abSession, `(() => Boolean(document.querySelector('#right-panel-body .rp-text-view')))()`, { label: 'Markdown source view' });
    await sleep(200);
    metrics.interactions.previewSource = abEval(abSession, PREVIEW_EXPR);
    shot('04-preview-source-1280x800.png');

    // 5) Diff tab with line-level highlight.
    abEval(abSession, `(() => { document.querySelector('#right-panel-tabs [role="tab"][data-tab-id="diff"]').click(); return true; })()`);
    await waitForEval(abSession, `(() => document.querySelectorAll('#right-panel-body .rp-diff-file').length === 3)()`, { label: 'Diff tab loaded' });
    abEval(abSession, `(() => { const f = [...document.querySelectorAll('#right-panel-body .rp-diff-file')].find((x) => x.querySelector('.rp-diff-path')?.textContent === 'src/app.js'); if (f) f.open = true; return Boolean(f); })()`);
    await sleep(250);
    metrics.viewports['1280x800'].diff = abEval(abSession, LAYOUT_EXPR);
    metrics.interactions.diff = abEval(abSession, DIFF_EXPR);
    shot('05-diff-highlight-1280x800.png');

    // 6) Preview: binary placeholder (assets/arch.png).
    abEval(abSession, `(() => { document.querySelector('#right-panel-tabs [role="tab"][data-tab-id="files"]').click(); return true; })()`);
    await waitForEval(abSession, `(() => document.querySelectorAll('.rp-file-item').length > 0)()`, { label: 'Files tab again' });
    abEval(abSession, `(() => { document.querySelector('.rp-file-item[data-path="assets/arch.png"]').click(); return true; })()`);
    await waitForEval(abSession, `(() => Boolean(document.querySelector('#right-panel-body .rp-placeholder')))()`, { label: 'binary placeholder' });
    await sleep(200);
    metrics.interactions.binaryPlaceholder = abEval(abSession, PREVIEW_EXPR);
    shot('06-preview-binary-placeholder-1280x800.png');

    // 7) Preview: too-large error (1 MiB cap).
    abEval(abSession, `(() => {
      document.querySelector('#right-panel-tabs [role="tab"][data-tab-id="files"]').click();
      return true;
    })()`);
    await waitForEval(abSession, `(() => Boolean(document.getElementById('rp-open-path')))()`, { label: 'open-path input' });
    abEval(abSession, `(() => {
      const i = document.getElementById('rp-open-path');
      i.value = 'src/large.txt';
      [...document.getElementById('right-panel-body').querySelectorAll('button')].find((b) => b.textContent === 'Open').click();
      return true;
    })()`);
    await waitForEval(abSession, `(() => document.querySelector('#right-panel-body .state-block')?.innerText.includes('too large'))()`, {
      label: 'too-large error',
    });
    await sleep(200);
    metrics.interactions.tooLarge = abEval(abSession, PREVIEW_EXPR);
    shot('07-preview-too-large-1280x800.png');

    // 8) Path escape error (symlink/junction outside project, or traversal).
    abEval(abSession, `(() => {
      document.querySelector('#right-panel-tabs [role="tab"][data-tab-id="files"]').click();
      return true;
    })()`);
    await waitForEval(abSession, `(() => Boolean(document.getElementById('rp-open-path')))()`, { label: 'open-path input again' });
    abEval(abSession, `(() => {
      const i = document.getElementById('rp-open-path');
      i.value = 'escape-link/secret.txt';
      [...document.getElementById('right-panel-body').querySelectorAll('button')].find((b) => b.textContent === 'Open').click();
      return true;
    })()`);
    await sleep(700);
    metrics.interactions.escapeBlocked = {
      preview: abEval(abSession, PREVIEW_EXPR),
      leaksOutsideSecret: abEval(abSession, `(() => document.getElementById('right-panel-body').innerText.includes('OUTSIDE_SECRET_DO_NOT_SHOW'))()`),
    };

    // 8b) F4-01: non-image binary / invalid UTF-8 settle on a placeholder with exactly one /file request.
    abEval(abSession, `(() => { performance.setResourceTimingBufferSize(2000); return true; })()`);
    abEval(abSession, `(() => { document.querySelector('#right-panel-tabs [role="tab"][data-tab-id="files"]').click(); return true; })()`);
    await waitForEval(abSession, `(() => Boolean(document.querySelector('.rp-file-item[data-path="binary-nul.bin"]')))()`, { label: 'binary-nul entry' });
    abEval(abSession, `(() => { document.querySelector('.rp-file-item[data-path="binary-nul.bin"]').click(); return true; })()`);
    await waitForEval(abSession, `(() => Boolean(document.querySelector('#right-panel-body .rp-placeholder')))()`, { label: 'binary-nul placeholder' });
    await sleep(2200);
    metrics.interactions.f4_01_binaryNul = {
      preview: abEval(abSession, PREVIEW_EXPR),
      fileRequests: abEval(abSession, fileRequestExpr('binary-nul.bin')),
      skeletonCount: abEval(abSession, skeletonCountExpr),
      activeTab: abEval(abSession, activeTabExpr),
    };
    shot('16-preview-binary-nul-1280x800.png');

    abEval(abSession, `(() => { document.querySelector('#right-panel-tabs [role="tab"][data-tab-id="files"]').click(); return true; })()`);
    await waitForEval(abSession, `(() => Boolean(document.querySelector('.rp-file-item[data-path="bad-utf8.bin"]')))()`, { label: 'bad-utf8 entry' });
    abEval(abSession, `(() => { document.querySelector('.rp-file-item[data-path="bad-utf8.bin"]').click(); return true; })()`);
    await waitForEval(abSession, `(() => Boolean(document.querySelector('#right-panel-body .rp-placeholder')))()`, { label: 'bad-utf8 placeholder' });
    await sleep(1600);
    metrics.interactions.f4_01_badUtf8 = {
      preview: abEval(abSession, PREVIEW_EXPR),
      fileRequests: abEval(abSession, fileRequestExpr('bad-utf8.bin')),
      skeletonCount: abEval(abSession, skeletonCountExpr),
      activeTab: abEval(abSession, activeTabExpr),
    };
    // Image-extension placeholder stays stable and makes no /file request.
    abEval(abSession, `(() => { document.querySelector('#right-panel-tabs [role="tab"][data-tab-id="files"]').click(); return true; })()`);
    await waitForEval(abSession, `(() => Boolean(document.querySelector('.rp-file-item[data-path="assets/arch.png"]')))()`, { label: 'image entry again' });
    abEval(abSession, `(() => { document.querySelector('.rp-file-item[data-path="assets/arch.png"]').click(); return true; })()`);
    await waitForEval(abSession, `(() => Boolean(document.querySelector('#right-panel-body .rp-placeholder')))()`, { label: 'image placeholder again' });
    await sleep(1000);
    metrics.interactions.f4_01_imageStable = {
      preview: abEval(abSession, PREVIEW_EXPR),
      fileRequests: abEval(abSession, fileRequestExpr('assets/arch.png')),
      activeTab: abEval(abSession, activeTabExpr),
    };

    // 8c) F4-02: default Files hides ignored entries; Preview refuses; Show ignored reveals + allows.
    abEval(abSession, `(() => { document.querySelector('#right-panel-tabs [role="tab"][data-tab-id="files"]').click(); return true; })()`);
    await waitForEval(abSession, `(() => document.querySelectorAll('.rp-file-item').length > 0)()`, { label: 'Files tab for F4-02' });
    await sleep(200);
    metrics.interactions.f4_02_defaultFiles = abEval(abSession, FILES_TAB_EXPR);
    shot('17-files-default-no-ignored-1280x800.png');
    abEval(abSession, `(() => {
      const i = document.getElementById('rp-open-path');
      i.value = 'ignored-secret.env';
      [...document.getElementById('right-panel-body').querySelectorAll('button')].find((b) => b.textContent === 'Open').click();
      return true;
    })()`);
    await waitForEval(abSession, `(() => document.querySelector('#right-panel-body .state-block')?.innerText.includes('ignored by .gitignore'))()`, { label: 'ignored file refused' });
    await sleep(300);
    metrics.interactions.f4_02_ignoredRefused = {
      preview: abEval(abSession, PREVIEW_EXPR),
      leaksSecret: abEval(abSession, `(() => document.getElementById('right-panel-body').innerText.includes('IGNORED_SECRET_DEMO'))()`),
      fileRequests: abEval(abSession, fileRequestExpr('ignored-secret.env')),
    };
    shot('18-preview-ignored-refused-1280x800.png');
    abEval(abSession, `(() => { document.querySelector('#right-panel-tabs [role="tab"][data-tab-id="files"]').click(); return true; })()`);
    await waitForEval(abSession, `(() => Boolean(document.getElementById('rp-show-ignored')) && !document.getElementById('rp-show-ignored').checked)()`, { label: 'Show ignored toggle present and off' });
    abEval(abSession, `(() => { document.getElementById('rp-show-ignored').click(); return true; })()`);
    await waitForEval(abSession, `(() => document.querySelectorAll('.rp-file-item[data-ignored="true"]').length >= 3)()`, { label: 'ignored entries shown' });
    await sleep(300);
    metrics.interactions.f4_02_showIgnoredFiles = abEval(abSession, FILES_TAB_EXPR);
    shot('19-files-show-ignored-1280x800.png');
    abEval(abSession, `(() => { document.querySelector('.rp-file-item[data-path="ignored-secret.env"]').click(); return true; })()`);
    await waitForEval(abSession, `(() => Boolean(document.querySelector('#right-panel-body .rp-text-view')) && document.getElementById('right-panel-body').innerText.includes('IGNORED_SECRET_DEMO'))()`, { label: 'ignored file preview allowed' });
    await sleep(300);
    metrics.interactions.f4_02_ignoredAllowed = {
      preview: abEval(abSession, PREVIEW_EXPR),
      fileRequests: abEval(abSession, fileRequestExpr('ignored-secret.env')),
      activeTab: abEval(abSession, activeTabExpr),
    };
    shot('20-preview-ignored-allowed-1280x800.png');

    // 9) Transcript tab.
    abEval(abSession, `(() => { document.querySelector('#right-panel-tabs [role="tab"][data-tab-id="transcript"]').click(); return true; })()`);
    await waitForEval(abSession, `(() => Boolean(document.querySelector('#right-panel-body iframe.rp-transcript-frame')?.srcdoc))()`, {
      label: 'transcript iframe',
    });
    await sleep(400);
    metrics.viewports['1280x800'].transcript = abEval(abSession, LAYOUT_EXPR);
    metrics.interactions.transcript = abEval(abSession, TRANSCRIPT_EXPR);
    shot('08-transcript-1280x800.png');

    // 10) Resize bounds: keyboard Home/End and a drag clamp check via synthetic pointer events.
    abEval(abSession, `(() => { document.querySelector('#right-panel-tabs [role="tab"][data-tab-id="files"]').click(); document.getElementById('right-panel-resize').focus(); return true; })()`);
    await sleep(150);
    ab(abSession, ['press', 'End']);
    await sleep(150);
    const widthMax = abEval(abSession, LAYOUT_EXPR).panelWidth;
    ab(abSession, ['press', 'Home']);
    await sleep(150);
    const widthMin = abEval(abSession, LAYOUT_EXPR).panelWidth;
    ab(abSession, ['press', 'ArrowLeft']);
    await sleep(150);
    const widthStep = abEval(abSession, LAYOUT_EXPR).panelWidth;
    // Drag attempt far beyond the bounds via real mouse-ish pointer events on the resize handle.
    abEval(abSession, `(() => {
      const h = document.getElementById('right-panel-resize');
      const r = h.getBoundingClientRect();
      const opts = (x) => ({ bubbles: true, pointerId: 1, pointerType: 'mouse', button: 0, clientX: x, clientY: r.top + 40 });
      h.dispatchEvent(new PointerEvent('pointerdown', opts(r.left + 2)));
      window.dispatchEvent(new PointerEvent('pointermove', opts(-500)));
      window.dispatchEvent(new PointerEvent('pointerup', opts(-500)));
      return true;
    })()`);
    await sleep(150);
    const widthDragMax = abEval(abSession, LAYOUT_EXPR).panelWidth;
    abEval(abSession, `(() => {
      const h = document.getElementById('right-panel-resize');
      const r = h.getBoundingClientRect();
      const opts = (x) => ({ bubbles: true, pointerId: 1, pointerType: 'mouse', button: 0, clientX: x, clientY: r.top + 40 });
      h.dispatchEvent(new PointerEvent('pointerdown', opts(r.left + 2)));
      window.dispatchEvent(new PointerEvent('pointermove', opts(5000)));
      window.dispatchEvent(new PointerEvent('pointerup', opts(5000)));
      return true;
    })()`);
    await sleep(150);
    const widthDragMin = abEval(abSession, LAYOUT_EXPR).panelWidth;
    metrics.interactions.resize = {
      keyboardEnd: widthMax,
      keyboardHome: widthMin,
      keyboardArrowLeft: widthStep,
      dragFarLeft: widthDragMax,
      dragFarRight: widthDragMin,
      bounds: [360, 480],
    };
    // Restore a comfortable width (400) for the remaining shots.
    abEval(abSession, `(() => { localStorage.removeItem('loom.rightPanel.sessions'); const h = document.getElementById('right-panel-resize'); h.focus(); return true; })()`);
    // (Re-open happens after reload below; reset state now.)
    ab(abSession, ['reload']);
    await waitForEval(abSession, `(() => Boolean(document.getElementById('session-title-text')?.textContent.includes('Polish the right panel demo')))()`, {
      label: 'reload after reset',
    });
    await sleep(400);
    metrics.interactions.afterResetReload = abEval(abSession, LAYOUT_EXPR);

    // 11) Timeline file link opens the panel from closed state.
    await waitForEval(abSession, `(() => Boolean(document.querySelector('.turn-summary-row')))()`, { label: 'turn row rendered' });
    abEval(abSession, `(() => { const sr = document.querySelector('.turn-summary-row'); if (sr.getAttribute('aria-expanded') !== 'true') sr.click(); return true; })()`);
    await waitForEval(abSession, `(() => [...document.querySelectorAll('.turn-timeline .file-link')].some((l) => l.textContent === 'src/app.js'))()`, {
      label: 'timeline file links',
    });
    abEval(abSession, `(() => { const link = [...document.querySelectorAll('.turn-timeline .file-link')].find((l) => l.textContent === 'src/app.js'); link.click(); return true; })()`);
    await waitForEval(
      abSession,
      `(() => !document.getElementById('right-panel').hidden && document.querySelector('#right-panel-tabs [role="tab"][aria-selected="true"]')?.textContent === 'Preview' && document.querySelector('#right-panel-body .rp-file-title')?.textContent === 'src/app.js')()`,
      { label: 'timeline file opens preview' },
    );
    await sleep(500);
    metrics.interactions.timelineOpenFile = {
      layout: abEval(abSession, LAYOUT_EXPR),
      preview: abEval(abSession, PREVIEW_EXPR),
    };
    shot('09-timeline-open-file-1280x800.png');

    // 12) Turn card View diff scopes the Diff tab to that turn.
    abEval(abSession, `(() => { document.getElementById('rp-close-btn').click(); return true; })()`);
    await sleep(200);
    abEval(abSession, `(() => { const btn = [...document.querySelectorAll('.turn-actions button')].find((b) => b.textContent.includes('View diff')); btn.click(); return true; })()`);
    await waitForEval(abSession, `(() => !document.getElementById('right-panel').hidden && document.querySelector('#right-panel-body .rp-tab-title')?.textContent === 'Changes in Turn 1')()`, {
      label: 'turn-scoped diff',
    });
    await sleep(300);
    metrics.interactions.turnScopedDiff = abEval(abSession, DIFF_EXPR);
    abEval(abSession, `(() => { document.querySelector('#right-panel-tabs [role="tab"][data-tab-id="files"]').click(); return true; })()`);
    await sleep(250);

    // 13) 960x640: inline mode; reset memory for closed default, then open and shoot Files/Diff/Preview.
    abEval(abSession, `(() => { localStorage.removeItem('loom.rightPanel.sessions'); return true; })()`);
    ab(abSession, ['set', 'viewport', '960', '640']);
    ab(abSession, ['reload']);
    await waitForEval(abSession, `(() => Boolean(document.getElementById('session-title-text')?.textContent.includes('Polish the right panel demo')))()`, {
      label: 'reload 960',
    });
    await sleep(500);
    metrics.viewports['960x640'] = { defaultClosed: abEval(abSession, LAYOUT_EXPR) };
    shot('10-default-closed-960x640.png');
    abEval(abSession, `(() => { document.getElementById('session-panel-toggle').click(); return true; })()`);
    await waitForEval(abSession, `(() => !document.getElementById('right-panel').hidden && document.querySelectorAll('.rp-file-item').length > 0)()`, {
      label: '960 files',
    });
    await sleep(250);
    metrics.viewports['960x640'].files = { layout: abEval(abSession, LAYOUT_EXPR), tab: abEval(abSession, FILES_TAB_EXPR) };
    shot('11-files-960x640.png');
    abEval(abSession, `(() => { document.querySelector('.rp-file-item[data-path="README.md"]').click(); return true; })()`);
    await waitForEval(abSession, `(() => Boolean(document.querySelector('#right-panel-body .rp-md')))()`, { label: '960 markdown' });
    await sleep(250);
    metrics.viewports['960x640'].previewMarkdown = { layout: abEval(abSession, LAYOUT_EXPR), preview: abEval(abSession, PREVIEW_EXPR) };
    shot('12-preview-markdown-960x640.png');
    abEval(abSession, `(() => { document.querySelector('#right-panel-tabs [role="tab"][data-tab-id="diff"]').click(); return true; })()`);
    await waitForEval(abSession, `(() => document.querySelectorAll('#right-panel-body .rp-diff-file').length === 3)()`, { label: '960 diff' });
    abEval(abSession, `(() => { const f = [...document.querySelectorAll('#right-panel-body .rp-diff-file')].find((x) => x.querySelector('.rp-diff-path')?.textContent === 'src/app.js'); if (f) f.open = true; return true; })()`);
    await sleep(250);
    metrics.viewports['960x640'].diff = { layout: abEval(abSession, LAYOUT_EXPR), diff: abEval(abSession, DIFF_EXPR) };
    shot('13-diff-highlight-960x640.png');

    // 14) 1440x900 spot check.
    ab(abSession, ['set', 'viewport', '1440', '900']);
    await sleep(400);
    metrics.viewports['1440x900'] = { layout: abEval(abSession, LAYOUT_EXPR) };
    abEval(abSession, `(() => { document.querySelector('#right-panel-tabs [role="tab"][data-tab-id="files"]').click(); return true; })()`);
    await sleep(300);
    metrics.viewports['1440x900'].files = abEval(abSession, LAYOUT_EXPR);
    shot('14-files-1440x900.png');

    // 14b) P3 live resize clamp: remembered 480px at 1440 -> resize to 960 clamps to 360
    // without reload, back to 1280 restores 480, 640 switches to the overlay drawer.
    abEval(abSession, `(() => { const h = document.getElementById('right-panel-resize'); h.focus(); return true; })()`);
    ab(abSession, ['press', 'End']);
    await sleep(200);
    const resizeAt1440 = abEval(abSession, LAYOUT_EXPR);
    ab(abSession, ['set', 'viewport', '960', '640']);
    await sleep(450);
    const resizeAt960 = abEval(abSession, LAYOUT_EXPR);
    shot('21-resize-clamp-960x640.png');
    ab(abSession, ['set', 'viewport', '1280', '800']);
    await sleep(450);
    const resizeBack1280 = abEval(abSession, LAYOUT_EXPR);
    ab(abSession, ['set', 'viewport', '640', '427']);
    await sleep(450);
    const resizeAt640 = abEval(abSession, LAYOUT_EXPR);
    ab(abSession, ['set', 'viewport', '1280', '800']);
    await sleep(450);
    const resizeBack1280Again = abEval(abSession, LAYOUT_EXPR);
    metrics.interactions.resizeClamp = {
      at1440x900: resizeAt1440,
      afterResizeTo960x640: resizeAt960,
      backTo1280x800: resizeBack1280,
      afterResizeTo640x427: resizeAt640,
      backTo1280x800Again: resizeBack1280Again,
    };

    // 15) 640x427: narrow overlay drawer.
    ab(abSession, ['set', 'viewport', '640', '427']);
    await sleep(500);
    metrics.viewports['640x427'] = { drawer: abEval(abSession, LAYOUT_EXPR), tabs: abEval(abSession, TABS_EXPR) };
    shot('15-drawer-640x427.png');
    // Scrim click closes the drawer.
    abEval(abSession, `(() => { document.getElementById('right-panel-scrim').click(); return true; })()`);
    await sleep(250);
    metrics.interactions.drawerScrimClose = abEval(abSession, LAYOUT_EXPR);
    // Reopen in drawer, verify Esc closes when focus is not editable.
    abEval(abSession, `(() => { document.getElementById('session-panel-toggle').click(); document.getElementById('right-panel-body').focus(); return true; })()`);
    await sleep(250);
    ab(abSession, ['press', 'Escape']);
    await sleep(250);
    metrics.interactions.drawerEscClose = abEval(abSession, LAYOUT_EXPR);

    // Page errors / console errors should be empty.
    const errorsOut = ab(abSession, ['errors'], { allowFail: true });
    const consoleOut = ab(abSession, ['console'], { allowFail: true });
    metrics.pageErrors = errorsOut.trim();
    metrics.console = consoleOut.trim();

    // Assertions as evidence (fail the capture if a core guarantee breaks).
    const assert = (cond, message) => {
      if (!cond) throw new Error(`evidence assertion failed: ${message}`);
    };
    assert(metrics.viewports['1280x800'].defaultClosed.panelHidden === true, 'panel closed by default at 1280x800');
    assert(metrics.viewports['1280x800'].files.panelWidth === 400, 'default panel width 400');
    assert(metrics.viewports['1280x800'].files.panelWidth >= 360 && metrics.viewports['1280x800'].files.panelWidth <= 480, 'width within 360-480');
    assert(metrics.viewports['1280x800'].files.composerOverlappedByPanel === false, 'composer not overlapped inline');
    assert(metrics.viewports['1280x800'].files.composerVisible === true, 'composer visible inline');
    assert(metrics.viewports['1280x800'].files.docHorizontalOverflowPx === 0, 'no horizontal overflow at 1280');
    assert(metrics.interactions.diff.open.addRows > 0 && metrics.interactions.diff.open.delRows > 0 && metrics.interactions.diff.open.hunkHeaders.length > 0, 'diff line-level highlight input present');
    assert(metrics.interactions.previewMarkdown.markdown.h1 === 'Right Panel Demo', 'Markdown rendered');
    assert(metrics.interactions.previewMarkdown.markdown.imgCount === 0, 'no image rendered');
    assert(metrics.interactions.previewMarkdown.markdown.imagePlaceholder === true, 'image placeholder text');
    assert(metrics.interactions.previewSource.textView.lineCount > 10, 'Markdown source lines');
    assert(metrics.interactions.binaryPlaceholder.placeholder.includes('Binary/image preview is not available in this version.'), 'binary placeholder copy');
    assert(metrics.interactions.tooLarge.stateBlock.includes('This file is too large to preview (max 1 MB).'), 'too large copy');
    assert(metrics.interactions.escapeBlocked.leaksOutsideSecret === false, 'no outside content leak');
    assert(metrics.interactions.transcript.hasFrame && metrics.interactions.transcript.srcdocHasScript === false, 'transcript iframe sandboxed & script-free');
    assert(metrics.interactions.resize.keyboardEnd === 480 && metrics.interactions.resize.keyboardHome === 360, 'keyboard resize bounds');
    assert(metrics.interactions.resize.dragFarLeft === 480 && metrics.interactions.resize.dragFarRight === 360, 'pointer drag clamps to 360-480');
    assert(metrics.interactions.timelineOpenFile.layout.panelHidden === false, 'timeline file link opens panel');
    assert(metrics.interactions.timelineOpenFile.preview.fileTitle === 'src/app.js', 'timeline opens the clicked file');
    assert(metrics.interactions.turnScopedDiff.title === 'Changes in Turn 1', 'turn-scoped diff title');
    assert(metrics.viewports['960x640'].defaultClosed.panelHidden === true, 'panel closed by default at 960x640');
    assert(metrics.viewports['960x640'].files.layout.isDrawer === false, '960x640 stays inline (breakpoint < 960)');
    assert(metrics.viewports['960x640'].files.layout.composerOverlappedByPanel === false, 'composer not overlapped at 960');
    assert(metrics.viewports['960x640'].files.layout.panelWidth >= 360 && metrics.viewports['960x640'].files.layout.panelWidth <= 480, '960 width in range');
    assert(metrics.viewports['960x640'].files.layout.docHorizontalOverflowPx === 0, 'no horizontal overflow at 960');
    assert(metrics.viewports['1440x900'].files.panelWidth >= 360 && metrics.viewports['1440x900'].files.panelWidth <= 480, '1440 width in range');
    assert(metrics.viewports['1440x900'].files.docHorizontalOverflowPx === 0, 'no horizontal overflow at 1440');
    assert(metrics.viewports['640x427'].drawer.isDrawer === true, '640x427 is drawer mode');
    assert(metrics.viewports['640x427'].drawer.scrimHidden === false, 'drawer scrim visible');
    const d640 = metrics.viewports['640x427'].drawer;
    // The drawer overlays the center: only the fixed 48px icon rail sits beside it.
    assert(d640.centerRect.left === d640.railRect.width && d640.centerRect.width === 640 - d640.railRect.width, `drawer does not squeeze center (center=${JSON.stringify(d640.centerRect)}, rail=${JSON.stringify(d640.railRect)})`);
    assert(metrics.viewports['640x427'].drawer.docHorizontalOverflowPx === 0, 'no horizontal overflow at 640');
    assert(metrics.viewports['640x427'].drawer.panelRect.right === 640, 'drawer anchored right');
    assert(metrics.viewports['640x427'].drawer.panelWidth === Math.min(420, Math.round(640 * 0.92)), 'drawer width min(420px, 92vw)');
    assert(metrics.interactions.drawerScrimClose.panelHidden === true, 'scrim click closes drawer');
    assert(metrics.interactions.drawerEscClose.panelHidden === true, 'Esc closes drawer');
    assert(metrics.pageErrors === '' && metrics.console === '', 'no page/console errors');

    // F4-01: placeholder settles with one request, no skeleton, no further requests.
    const f401a = metrics.interactions.f4_01_binaryNul;
    assert(f401a.preview.placeholder?.includes('Binary/image preview is not available in this version.'), 'F4-01 binary placeholder copy');
    assert(f401a.preview.placeholder?.includes('binary-nul.bin'), 'F4-01 binary placeholder path');
    assert(f401a.fileRequests === 1, `F4-01 binary-nul: expected 1 /file request, got ${f401a.fileRequests}`);
    assert(f401a.skeletonCount === 0, 'F4-01 binary-nul: no skeleton');
    assert(f401a.activeTab === 'Preview', 'F4-01 binary-nul stays on Preview');
    const f401b = metrics.interactions.f4_01_badUtf8;
    assert(f401b.preview.placeholder?.includes('Binary/image preview is not available in this version.'), 'F4-01 bad-utf8 placeholder copy');
    assert(f401b.preview.placeholder?.includes('bad-utf8.bin'), 'F4-01 bad-utf8 placeholder path');
    assert(f401b.fileRequests === 1, `F4-01 bad-utf8: expected 1 /file request, got ${f401b.fileRequests}`);
    assert(f401b.skeletonCount === 0, 'F4-01 bad-utf8: no skeleton');
    assert(metrics.interactions.f4_01_imageStable.fileRequests === 0, 'F4-01 image placeholder makes no /file request');
    assert(metrics.interactions.f4_01_imageStable.preview.placeholder?.includes('Binary/image preview is not available in this version.'), 'F4-01 image placeholder stable');

    // F4-02: default hides ignored; toggle reveals with marker; Preview refuses then allows.
    const f402default = metrics.interactions.f4_02_defaultFiles;
    assert(f402default.hasShowIgnored === true && f402default.showIgnoredChecked === false, 'F4-02 Show ignored toggle defaults off');
    assert(!f402default.paths.includes('ignored-secret.env'), 'F4-02 ignored-secret.env hidden by default');
    assert(!f402default.paths.includes('app.log'), 'F4-02 *.log hidden by default');
    assert(!f402default.paths.some((p) => p.startsWith('secret/')), 'F4-02 ignored directory not traversed');
    assert(f402default.ignoredBadges === 0, 'F4-02 no ignored badges by default');
    assert(metrics.interactions.f4_02_ignoredRefused.preview.stateBlock?.includes('ignored by .gitignore'), 'F4-02 ignored preview refusal copy');
    assert(metrics.interactions.f4_02_ignoredRefused.leaksSecret === false, 'F4-02 refused preview leaks nothing');
    const f402shown = metrics.interactions.f4_02_showIgnoredFiles;
    assert(f402shown.showIgnoredChecked === true, 'F4-02 toggle on');
    assert(f402shown.ignoredPaths.includes('ignored-secret.env'), 'F4-02 ignored file listed with marker');
    assert(f402shown.ignoredPaths.includes('secret/token.txt'), 'F4-02 ignored directory contents listed with marker');
    assert(f402shown.ignoredBadges >= 4, 'F4-02 ignored badges rendered');
    assert(metrics.interactions.f4_02_ignoredAllowed.preview.textView?.firstLine?.includes('IGNORED_SECRET_DEMO'), 'F4-02 ignored file visible after opt-in');

    // P3: live resize clamp.
    const rc = metrics.interactions.resizeClamp;
    assert(rc.at1440x900.panelWidth === 480, `P3 at 1440 width 480, got ${rc.at1440x900.panelWidth}`);
    assert(rc.afterResizeTo960x640.panelWidth === 360, `P3 resize 1440->960 clamps to 360 without reload, got ${rc.afterResizeTo960x640.panelWidth}`);
    assert(rc.afterResizeTo960x640.isDrawer === false, 'P3 960 remains inline');
    assert(rc.afterResizeTo960x640.docHorizontalOverflowPx === 0, 'P3 no overflow at 960 after resize');
    assert(rc.afterResizeTo960x640.stored?.width === 480, 'P3 preferred width stays remembered');
    assert(rc.backTo1280x800.panelWidth === 480, `P3 resizing back to 1280 restores 480, got ${rc.backTo1280x800.panelWidth}`);
    assert(rc.afterResizeTo640x427.isDrawer === true, 'P3 resize to 640 switches to drawer');
    assert(rc.afterResizeTo640x427.docHorizontalOverflowPx === 0, 'P3 no overflow at 640 after resize');
    assert(rc.backTo1280x800Again.isDrawer === false && rc.backTo1280x800Again.panelWidth === 480, 'P3 back to inline 480');
    assert(metrics.pageErrors === '' && metrics.console === '', 'no page/console errors');

    fs.writeFileSync(path.join(UI_DIR, '..', 'ui-metrics.json'), `${JSON.stringify(metrics, null, 2)}\n`, 'utf8');
    process.stdout.write(`captured ${metrics.screenshots.length} screenshots; metrics written\n`);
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
