#!/usr/bin/env node
/**
 * Reproducible evidence capture for issue #8 slice 1 (sidebar Running section).
 *
 * Starts demo-server.mjs for each scenario (real web server + real public
 * assets + fake in-process slow adapter — no real Claude/Codex calls), drives
 * agent-browser to capture screenshots and layout metrics at 1280×800,
 * 960×640, 640×427 and 1440×900, and writes:
 *   - before/01-baseline-running-1280x800.png, before/02-baseline-running-960x640.png
 *     (main baseline public assets via `git show main:src/web/public/...`)
 *   - after/01-empty-hidden-1280x800.png, after/02-empty-hidden-960x640.png
 *   - after/03-running-1280x800.png, after/04-running-960x640.png
 *   - after/05-running-many-1280x800.png, after/06-running-light-1280x800.png
 *   - layout-metrics.json
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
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
  const res = spawnSync(AB, ['--session', session, ...args], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
  if (res.error) throw res.error;
  if (res.status !== 0 && !allowFail) {
    throw new Error(`agent-browser ${args.join(' ')} failed (${res.status}): ${res.stderr || res.stdout}`);
  }
  return `${res.stdout ?? ''}${res.stderr ?? ''}`;
}

function abEval(session, expression) {
  const out = ab(session, ['eval', expression]).trim();
  // agent-browser prints the JSON-encoded result; objects/arrays are returned directly.
  let parsed;
  try {
    parsed = JSON.parse(out);
  } catch {
    const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const last = lines[lines.length - 1] ?? '';
    parsed = JSON.parse(last);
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

function startDemo(scenario, { publicDir } = {}) {
  const args = [DEMO, '--scenario', scenario];
  if (publicDir) args.push('--public-dir', publicDir);
  const child = spawn(process.execPath, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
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

async function stopDemo(handle, info) {
  try {
    handle.child.kill('SIGTERM');
  } catch {
    /* ignore */
  }
  await new Promise((resolve) => {
    if (handle.child.exitCode !== null) return resolve();
    const timer = setTimeout(resolve, 800);
    handle.child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
  if (info && typeof info.dataDir === 'string') {
    const tempRoot = path.dirname(info.dataDir);
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

function extractBaselinePublic() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-vis-baseline-public-'));
  for (const file of ['index.html', 'app.js', 'styles.css', 'markdown.js']) {
    const buf = execFileSync('git', ['show', `main:src/web/public/${file}`], {
      cwd: ROOT,
      maxBuffer: 32 * 1024 * 1024,
    });
    fs.writeFileSync(path.join(dir, file), buf);
  }
  for (const file of ['geist-latin-wght-normal.woff2', 'geist-mono-latin-wght-normal.woff2', 'OFL.txt']) {
    fs.copyFileSync(path.join(ROOT, 'src/web/public', file), path.join(dir, file));
  }
  return dir;
}

const METRICS_EXPR = `(() => {
  const sidebar = document.querySelector('.sidebar');
  const section = document.getElementById('running-section');
  const list = document.getElementById('running-list');
  const rows = [...document.querySelectorAll('.running-row')];
  const sidebarRect = sidebar ? sidebar.getBoundingClientRect() : null;
  const rowRects = rows.map((r) => {
    const b = r.getBoundingClientRect();
    return { top: Math.round(b.top), bottom: Math.round(b.bottom), left: Math.round(b.left), right: Math.round(b.right), width: Math.round(b.width), height: Math.round(b.height) };
  });
  const doc = document.documentElement;
  const body = document.body;
  const overflowX = Math.max(doc.scrollWidth, body.scrollWidth) - window.innerWidth;
  return {
    viewport: { width: window.innerWidth, height: window.innerHeight },
    theme: doc.dataset.theme,
    docScrollWidth: doc.scrollWidth,
    bodyScrollWidth: body.scrollWidth,
    horizontalOverflowPx: Math.max(0, overflowX),
    sidebar: sidebarRect ? {
      width: Math.round(sidebarRect.width),
      height: Math.round(sidebarRect.height),
      scrollWidth: sidebar.scrollWidth,
      clientWidth: sidebar.clientWidth,
      horizontalOverflow: sidebar.scrollWidth > sidebar.clientWidth,
    } : null,
    running: {
      present: Boolean(section),
      hidden: section ? section.hidden : null,
      sectionHeight: section ? Math.round(section.getBoundingClientRect().height) : 0,
      count: document.getElementById('running-count') ? document.getElementById('running-count').textContent : '',
      rowCount: rows.length,
      listClientHeight: list ? list.clientHeight : 0,
      listScrollHeight: list ? list.scrollHeight : 0,
      scrollable: list ? list.scrollHeight > list.clientHeight + 1 : false,
      visibleRows: rows.filter((r) => {
        const b = r.getBoundingClientRect();
        return b.top >= 0 && b.bottom <= window.innerHeight + 1;
      }).length,
      rowsWithinSidebar: rowRects.every((r) => !sidebarRect || r.right <= Math.ceil(sidebarRect.right) + 1),
      rowRects,
    },
    runningText: section && !section.hidden ? section.innerText.replace(/\\s+/g, ' ').trim() : '',
    activeRunsText: rows.map((r) => r.innerText.replace(/\\s+/g, ' ').trim()),
  };
})()`;

const VIEWPORTS = [
  [1280, 800],
  [960, 640],
  [640, 427],
  [1440, 900],
];

async function waitForPage(session, { expectRows = null, timeoutMs = 8000 } = {}) {
  const started = Date.now();
  for (;;) {
    let state;
    try {
      state = abEval(
        session,
        `(() => ({ ready: !document.querySelector('.skeleton-item'), rows: document.querySelectorAll('.running-row').length, section: Boolean(document.getElementById('running-section')), hidden: document.getElementById('running-section') ? document.getElementById('running-section').hidden : null }))()`,
      );
    } catch {
      state = null;
    }
    if (state && state.ready) {
      if (expectRows === null) return state;
      if (state.rows === expectRows && (expectRows === 0 ? state.hidden === true || state.section === false : state.hidden === false)) {
        return state;
      }
    }
    if (Date.now() - started > timeoutMs) throw new Error(`page wait timeout; last state=${JSON.stringify(state)}`);
    await sleep(150);
  }
}

async function captureScreens(session, url, viewport, { screenshotPath = null, expectRows = null } = {}) {
  ab(session, ['set', 'viewport', String(viewport[0]), String(viewport[1])]);
  ab(session, ['open', url]);
  await sleep(500);
  await waitForPage(session, { expectRows });
  await sleep(250);
  const metrics = abEval(session, METRICS_EXPR);
  if (screenshotPath) {
    ab(session, ['screenshot', screenshotPath]);
  }
  return metrics;
}

async function main() {
  fs.mkdirSync(path.join(HERE, 'before'), { recursive: true });
  fs.mkdirSync(path.join(HERE, 'after'), { recursive: true });

  const metrics = {
    capturedAt: new Date().toISOString(),
    agentBrowser: AB,
    note: 'Generated with demo-server.mjs (real server + real public assets + fake in-process slow adapter; no real Claude/Codex calls).',
    before: {},
    after: {},
    interactions: {},
  };

  // ---- before: main baseline public assets (no Running section), 2 active runs exist ----
  const baselineDir = extractBaselinePublic();
  try {
    const demo = startDemo('running', { publicDir: baselineDir });
    const info = await demo.ready;
    const session = `vis-before-${++abSessionCounter}`;
    try {
      for (const vp of [
        [1280, 800],
        [960, 640],
      ]) {
        const key = `${vp[0]}x${vp[1]}`;
        const shot = path.join(HERE, 'before', `0${key === '1280x800' ? 1 : 2}-baseline-running-${key}.png`);
        metrics.before[key] = await captureScreens(session, info.url, vp, { screenshotPath: shot, expectRows: null });
        metrics.before[key].activeRunCountOnServer = Array.isArray(info.runs) ? info.runs.length : 0;
      }
    } finally {
      ab(session, ['close'], { allowFail: true });
      await stopDemo(demo, info);
    }
  } finally {
    try {
      fs.rmSync(baselineDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  // ---- after: feature branch, empty scenario (section hidden) ----
  {
    const demo = startDemo('empty');
    const info = await demo.ready;
    const session = `vis-empty-${++abSessionCounter}`;
    try {
      const shots = {
        '1280x800': path.join(HERE, 'after', '01-empty-hidden-1280x800.png'),
        '960x640': path.join(HERE, 'after', '02-empty-hidden-960x640.png'),
      };
      for (const vp of VIEWPORTS) {
        const key = `${vp[0]}x${vp[1]}`;
        metrics.after[`empty-${key}`] = await captureScreens(session, info.url, vp, {
          screenshotPath: shots[key] ?? null,
          expectRows: 0,
        });
      }
    } finally {
      ab(session, ['close'], { allowFail: true });
      await stopDemo(demo, info);
    }
  }

  // ---- after: feature branch, running scenario (2 active runs across 2 projects) ----
  {
    const demo = startDemo('running');
    const info = await demo.ready;
    const session = `vis-running-${++abSessionCounter}`;
    try {
      const shots = {
        '1280x800': path.join(HERE, 'after', '03-running-1280x800.png'),
        '960x640': path.join(HERE, 'after', '04-running-960x640.png'),
      };
      for (const vp of VIEWPORTS) {
        const key = `${vp[0]}x${vp[1]}`;
        metrics.after[`running-${key}`] = await captureScreens(session, info.url, vp, {
          screenshotPath: shots[key] ?? null,
          expectRows: 2,
        });
      }

      // Light theme screenshot (theme tokens shared by the Running section).
      ab(session, ['set', 'viewport', '1280', '800']);
      ab(session, ['open', info.url]);
      await sleep(500);
      await waitForPage(session, { expectRows: 2 });
      abEval(session, `(() => { document.documentElement.dataset.theme = 'light'; return true; })()`);
      await sleep(250);
      ab(session, ['screenshot', path.join(HERE, 'after', '06-running-light-1280x800.png')]);
      metrics.after['running-light-1280x800'] = abEval(session, METRICS_EXPR);

      // Keyboard + click interaction checks at 1280x800.
      ab(session, ['set', 'viewport', '1280', '800']);
      ab(session, ['open', info.url]);
      await sleep(500);
      await waitForPage(session, { expectRows: 2 });
      abEval(session, `(() => { document.querySelector('.running-row').focus(); return true; })()`);
      ab(session, ['press', 'ArrowDown']);
      await sleep(150);
      const afterArrow = abEval(
        session,
        `(() => ({ index: [...document.querySelectorAll('.running-row')].indexOf(document.activeElement), focusedClass: document.activeElement ? document.activeElement.className : '' }))()`,
      );
      ab(session, ['press', 'ArrowUp']);
      await sleep(150);
      const afterArrowUp = abEval(
        session,
        `(() => ({ index: [...document.querySelectorAll('.running-row')].indexOf(document.activeElement) }))()`,
      );
      ab(session, ['press', 'Enter']);
      await sleep(700);
      const afterEnter = abEval(
        session,
        `(() => ({ hash: location.hash, sessionViewVisible: !document.getElementById('view-session').hidden, sessionTitle: document.getElementById('session-title-text').textContent, runningRows: document.querySelectorAll('.running-row').length }))()`,
      );
      metrics.interactions = {
        arrowDown: afterArrow,
        arrowUp: afterArrowUp,
        enterOpensSession: afterEnter,
        expectedFirstSessionId: info.sessions[0]?.sessionId ?? null,
      };
    } finally {
      ab(session, ['close'], { allowFail: true });
      await stopDemo(demo, info);
    }
  }

  // ---- after: feature branch, many scenario (4 active runs; height cap + internal scroll) ----
  {
    const demo = startDemo('many');
    const info = await demo.ready;
    const session = `vis-many-${++abSessionCounter}`;
    try {
      const shots = {
        '1280x800': path.join(HERE, 'after', '05-running-many-1280x800.png'),
      };
      for (const vp of VIEWPORTS) {
        const key = `${vp[0]}x${vp[1]}`;
        metrics.after[`many-${key}`] = await captureScreens(session, info.url, vp, {
          screenshotPath: shots[key] ?? null,
          expectRows: 4,
        });
      }
    } finally {
      ab(session, ['close'], { allowFail: true });
      await stopDemo(demo, info);
    }
  }

  fs.writeFileSync(path.join(HERE, 'layout-metrics.json'), `${JSON.stringify(metrics, null, 2)}\n`, 'utf8');
  process.stdout.write(`Evidence captured in ${HERE}\n`);
}

main().catch((err) => {
  process.stderr.write(`${err?.stack ?? err}\n`);
  process.exit(1);
});
