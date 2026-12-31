#!/usr/bin/env node
/**
 * Reproducible browser evidence for issue #8 slice 2 (transcript export dialog,
 * HTML preview) plus the slice-1 QA P3 follow-ups (Running row meta overflow at
 * 272px, hidden-section ARIA reset).
 *
 * Uses the real web server + real public assets + the synthetic transcript
 * fixture and a local fake slow adapter (no real Claude/Codex calls).
 *
 * Usage: node experiments/shell/transcript-export/capture.mjs
 * Writes: ui/*.png, ui-metrics.json, slice1-p3-fixes.json
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FIXTURE } from '../../../test/_transcript-fixture.js';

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
let abSessionCounter = 0;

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

async function api(base, pathname, { method = 'GET', body } = {}) {
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) throw new Error(`${method} ${pathname} -> ${res.status} ${text}`);
  return json;
}

const DIALOG_METRICS_EXPR = `(() => {
  const dlg = document.getElementById('transcript-dialog');
  const rect = dlg ? dlg.getBoundingClientRect() : null;
  const radios = [...document.querySelectorAll('input[name="transcript-format"]')];
  const native = document.getElementById('transcript-native-logs');
  const redact = document.getElementById('transcript-redact');
  const link = document.getElementById('transcript-preview-link');
  const doc = document.documentElement;
  return {
    open: Boolean(dlg && dlg.open),
    viewport: { width: window.innerWidth, height: window.innerHeight },
    rect: rect ? { left: Math.round(rect.left), top: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) } : null,
    dialogClientHeight: dlg ? dlg.clientHeight : 0,
    dialogScrollHeight: dlg ? dlg.scrollHeight : 0,
    dialogHorizontalOverflow: dlg ? dlg.scrollWidth - dlg.clientWidth : 0,
    docHorizontalOverflowPx: Math.max(0, Math.max(doc.scrollWidth, document.body.scrollWidth) - window.innerWidth),
    title: document.getElementById('transcript-title')?.textContent ?? '',
    contextNote: document.getElementById('transcript-context-note')?.textContent ?? '',
    warning: document.getElementById('transcript-warning')?.textContent ?? '',
    sessionSummary: document.getElementById('transcript-session-summary')?.textContent ?? '',
    formats: radios.map((r) => ({ value: r.value, checked: r.checked })),
    redactChecked: redact ? redact.checked : null,
    nativeDisabled: native ? native.disabled : null,
    nativeChecked: native ? native.checked : null,
    nativeLabel: native?.closest('label')?.textContent?.replace(/\\s+/g, ' ').trim() ?? '',
    previewHref: link ? link.getAttribute('href') : null,
    previewTarget: link ? link.getAttribute('target') : null,
    bodyHasScript: Boolean(document.querySelector('#transcript-dialog script')),
  };
})()`;

const RUNNING_META_EXPR = `(() => {
  const sidebar = document.querySelector('.sidebar');
  const section = document.getElementById('running-section');
  const row = document.querySelector('.running-row');
  const meta = row ? row.querySelector('.running-meta') : null;
  const metaRect = meta ? meta.getBoundingClientRect() : null;
  const children = meta
    ? [...meta.children].map((el) => {
        const r = el.getBoundingClientRect();
        return {
          className: el.className,
          text: el.textContent,
          title: el.title || null,
          width: Math.round(r.width),
          right: Math.round(r.right),
          clientWidth: el.clientWidth,
          scrollWidth: el.scrollWidth,
          overflowPx: Math.max(0, el.scrollWidth - el.clientWidth),
          withinMeta: metaRect ? r.right <= metaRect.right + 1 && r.left >= metaRect.left - 1 : null,
        };
      })
    : [];
  const doc = document.documentElement;
  return {
    viewport: { width: window.innerWidth, height: window.innerHeight },
    sidebarWidth: sidebar ? Math.round(sidebar.getBoundingClientRect().width) : null,
    sectionHidden: section ? section.hidden : null,
    rowText: row ? row.innerText.replace(/\\s+/g, ' ').trim() : '',
    rowTitle: row ? row.title : null,
    rowWidth: row ? row.clientWidth : null,
    rowScrollWidth: row ? row.scrollWidth : null,
    rowOverflowPx: row ? Math.max(0, row.scrollWidth - row.clientWidth) : null,
    metaWidth: metaRect ? Math.round(metaRect.width) : null,
    metaClientWidth: meta ? meta.clientWidth : null,
    metaScrollWidth: meta ? meta.scrollWidth : null,
    metaOverflowPx: meta ? Math.max(0, meta.scrollWidth - meta.clientWidth) : null,
    children,
    agentTitle: row?.querySelector('.running-agent')?.title ?? null,
    activityWidth: row?.querySelector('.running-activity')?.getBoundingClientRect().width ?? null,
    activityText: row?.querySelector('.running-activity')?.textContent ?? null,
    docHorizontalOverflowPx: Math.max(0, Math.max(doc.scrollWidth, document.body.scrollWidth) - window.innerWidth),
  };
})()`;

const ARIA_EXPR = `(() => {
  const section = document.getElementById('running-section');
  const heading = document.getElementById('running-heading');
  const count = document.getElementById('running-count');
  const rows = document.querySelectorAll('.running-row');
  return {
    hidden: section ? section.hidden : null,
    sectionAriaLabel: section ? section.getAttribute('aria-label') : null,
    headingTitle: heading ? heading.getAttribute('title') : null,
    headingAriaLabel: heading ? heading.getAttribute('aria-label') : null,
    countText: count ? count.textContent : null,
    countAriaLabel: count ? count.getAttribute('aria-label') : null,
    countTitle: count ? count.getAttribute('title') : null,
    rowCount: rows.length,
    listHasAriaLabel: document.getElementById('running-list')?.hasAttribute('aria-label') ?? null,
  };
})()`;

function startDemo() {
  const child = spawn(process.execPath, [DEMO], { cwd: path.dirname(DEMO), stdio: ['ignore', 'pipe', 'pipe'] });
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

async function main() {
  fs.mkdirSync(UI_DIR, { recursive: true });
  const demo = startDemo();
  const info = await demo.ready;
  const base = info.url;
  const projectRoot = info.projectRoot;
  const LONG_MODEL_VALUE = info.longModel;
  const LONG_MODEL_DISPLAY = info.longModelDisplay;
  const metrics = {
    capturedAt: new Date().toISOString(),
    agentBrowser: AB,
    note: 'Real server + real public assets + synthetic transcript fixture + fake slow adapter for the Running row; no real Claude/Codex calls.',
    dialog: {},
    interactions: {},
    htmlPreviewShots: [],
  };
  const p3 = {
    capturedAt: new Date().toISOString(),
    modelValue: LONG_MODEL_VALUE,
    modelDisplay: LONG_MODEL_DISPLAY,
    layout: {},
    aria: {},
  };
  let abSession = null;

  async function startLongRun(projectDir, name) {
    fs.mkdirSync(projectDir, { recursive: true });
    const project = await api(base, '/api/projects', { method: 'POST', body: { dir: projectDir, name } });
    const created = await api(base, `/api/projects/${project.id}/sessions`, {
      method: 'POST',
      body: {
        goal: 'Fix the login redirect loop\n[[activity:message:Fixing the login redirect bug]]',
        agent: 'claude-code',
        model: LONG_MODEL_VALUE,
      },
    });
    return { projectId: project.id, ...created };
  }

  try {
    // Active run with a long model name for the Running row (P3-1) + ARIA test (P3-2).
    let longRun = await startLongRun(path.join(projectRoot, 'long-model-project'), 'Long Model Project');
    await sleep(700);

    abSession = `transcript-evidence-${++abSessionCounter}`;
    const sessionUrl = `${base}/#session/${FIXTURE.sessionId}`;
    ab(abSession, ['set', 'viewport', '1280', '800']);
    ab(abSession, ['open', sessionUrl]);
    await waitForEval(
      abSession,
      `(() => Boolean(document.getElementById('session-title-text') && document.getElementById('session-title-text').textContent.includes('Fixture') && document.querySelector('.running-row')))()`,
      { label: 'session page + running row' },
    );
    await sleep(300);
    ab(abSession, ['screenshot', path.join(UI_DIR, 'session-page-with-running-1280x800.png')]);

    // P3-1 layout metrics at both target viewports.
    for (const [w, h] of [
      [1280, 800],
      [960, 640],
    ]) {
      ab(abSession, ['set', 'viewport', String(w), String(h)]);
      await sleep(250);
      const m = abEval(abSession, RUNNING_META_EXPR);
      p3.layout[`${w}x${h}`] = m;
      if (w === 1280) {
        ab(abSession, ['screenshot', path.join(UI_DIR, `running-long-model-${w}x${h}.png`)]);
      }
    }
    ab(abSession, ['set', 'viewport', '1280', '800']);
    await sleep(200);

    // Open the session ⋯ menu and the Export transcript… dialog.
    abEval(abSession, `(() => { document.getElementById('session-more').open = true; return true; })()`);
    await sleep(200);
    abEval(abSession, `(() => { document.getElementById('session-export-transcript-btn').click(); return true; })()`);
    await waitForEval(abSession, `(() => document.getElementById('transcript-dialog')?.open === true)()`, {
      label: 'transcript dialog open',
    });
    await sleep(350);
    ab(abSession, ['screenshot', path.join(UI_DIR, 'export-dialog-1280x800.png')]);
    metrics.dialog['1280x800'] = abEval(abSession, DIALOG_METRICS_EXPR);

    // Dialog interactions: redact toggle updates the preview link; format radio; Esc restores focus.
    const linkBefore = abEval(abSession, `(() => document.getElementById('transcript-preview-link').getAttribute('href'))()`);
    abEval(abSession, `(() => { const r = document.getElementById('transcript-redact'); r.checked = false; r.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    const linkAfterUncheck = abEval(abSession, `(() => document.getElementById('transcript-preview-link').getAttribute('href'))()`);
    abEval(abSession, `(() => { const r = document.getElementById('transcript-redact'); r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); const html = document.querySelector('input[name="transcript-format"][value="html"]'); html.checked = true; return true; })()`);
    const afterFormat = abEval(
      abSession,
      `(() => ({ htmlChecked: document.querySelector('input[name="transcript-format"][value="html"]').checked, link: document.getElementById('transcript-preview-link').getAttribute('href') }))()`,
    );
    ab(abSession, ['press', 'Escape']);
    await sleep(250);
    const afterEsc = abEval(
      abSession,
      `(() => ({
        open: document.getElementById('transcript-dialog').open,
        activeId: document.activeElement ? document.activeElement.id : null,
        activeTag: document.activeElement ? document.activeElement.tagName : null,
        focusOnMenuSummary: document.activeElement === document.querySelector('#session-more > summary'),
      }))()`,
    );
    // Reopen, test backdrop click close.
    abEval(abSession, `(() => { document.getElementById('session-export-transcript-btn').click(); return true; })()`);
    await sleep(250);
    abEval(abSession, `(() => { const d = document.getElementById('transcript-dialog'); d.dispatchEvent(new MouseEvent('click', { bubbles: true })); return true; })()`);
    await sleep(200);
    const afterBackdrop = abEval(abSession, `(() => ({ open: document.getElementById('transcript-dialog').open }))()`);
    // Reopen at 960x640 for the second screenshot; test Close button.
    ab(abSession, ['set', 'viewport', '960', '640']);
    abEval(abSession, `(() => { document.getElementById('session-export-transcript-btn').click(); return true; })()`);
    await sleep(350);
    ab(abSession, ['screenshot', path.join(UI_DIR, 'export-dialog-960x640.png')]);
    metrics.dialog['960x640'] = abEval(abSession, DIALOG_METRICS_EXPR);
    abEval(abSession, `(() => { document.getElementById('transcript-cancel').click(); return true; })()`);
    await sleep(200);
    const afterCancel = abEval(abSession, `(() => ({ open: document.getElementById('transcript-dialog').open }))()`);
    metrics.interactions = {
      previewHrefDefault: linkBefore,
      previewHrefRedactOff: linkAfterUncheck,
      redactOffUpdatesPreviewLink: Boolean(linkBefore && linkAfterUncheck && linkBefore.includes('redact=1') && linkAfterUncheck.includes('redact=0')),
      afterFormat,
      escClosesDialog: afterEsc.open === false,
      focusAfterEsc: afterEsc,
      focusRestoredAfterEsc: afterEsc.activeId === 'session-export-transcript-btn' || afterEsc.focusOnMenuSummary === true,
      backdropClickClosesDialog: afterBackdrop.open === false,
      closeButtonClosesDialog: afterCancel.open === false,
    };

    // P3-2: hidden branch resets ARIA; shown branch updates; then hidden again resets.
    await api(base, `/api/runs/${longRun.runId}/cancel`, { method: 'POST', body: {} });
    await waitForEval(abSession, `(() => document.getElementById('running-section')?.hidden === true)()`, {
      label: 'running section hidden after cancel',
      timeoutMs: 8000,
    });
    await sleep(250);
    p3.aria.afterHide = abEval(abSession, ARIA_EXPR);

    // Reappear with a new run in the same project (lock released after cancel).
    longRun = await startLongRun(path.join(projectRoot, 'long-model-project-2'), 'Long Model Project 2');
    await waitForEval(
      abSession,
      `(() => { const s = document.getElementById('running-section'); return Boolean(s && s.hidden === false && document.querySelectorAll('.running-row').length === 1); })()`,
      { label: 'running section shown again', timeoutMs: 8000 },
    );
    await sleep(300);
    p3.aria.afterReappear = abEval(abSession, ARIA_EXPR);
    await api(base, `/api/runs/${longRun.runId}/cancel`, { method: 'POST', body: {} });
    await waitForEval(abSession, `(() => document.getElementById('running-section')?.hidden === true)()`, {
      label: 'running section hidden again',
      timeoutMs: 8000,
    });
    await sleep(250);
    p3.aria.afterHideAgain = abEval(abSession, ARIA_EXPR);

    // HTML preview screenshots (served inline by the real endpoint).
    ab(abSession, ['set', 'viewport', '1280', '800']);
    const previewUrl = `${base}/api/sessions/${FIXTURE.sessionId}/transcript?format=html&redact=1`;
    ab(abSession, ['open', previewUrl]);
    await sleep(700);
    ab(abSession, ['screenshot', path.join(UI_DIR, 'html-preview-top-1280x800.png')]);
    metrics.htmlPreviewShots.push('ui/html-preview-top-1280x800.png');
    abEval(abSession, `(() => { window.scrollTo(0, 720); return true; })()`);
    await sleep(250);
    ab(abSession, ['screenshot', path.join(UI_DIR, 'html-preview-turn1-1280x800.png')]);
    metrics.htmlPreviewShots.push('ui/html-preview-turn1-1280x800.png');
    abEval(abSession, `(() => { document.querySelectorAll('details.event.subagent, details.event.command, details.event.thinking').forEach((d) => { d.open = true; }); const sub = document.querySelector('details.event.subagent'); if (sub) sub.scrollIntoView({ block: 'start' }); return true; })()`);
    await sleep(300);
    ab(abSession, ['screenshot', path.join(UI_DIR, 'html-preview-subagent-details-1280x800.png')]);
    metrics.htmlPreviewShots.push('ui/html-preview-subagent-details-1280x800.png');

    fs.writeFileSync(path.join(HERE, 'ui-metrics.json'), `${JSON.stringify(metrics, null, 2)}\n`, 'utf8');
    fs.writeFileSync(path.join(HERE, 'slice1-p3-fixes.json'), `${JSON.stringify(p3, null, 2)}\n`, 'utf8');
    process.stdout.write('Wrote UI evidence to ' + UI_DIR + '\n');
  } finally {
    if (abSession) ab(abSession, ['close'], { allowFail: true });
    try {
      demo.child.kill('SIGTERM');
    } catch {
      /* ignore */
    }
    await new Promise((resolve) => {
      if (demo.child.exitCode !== null) return resolve();
      const timer = setTimeout(resolve, 1000);
      demo.child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

main().catch((err) => {
  process.stderr.write(`${err?.stack ?? err}\n`);
  process.exit(1);
});
