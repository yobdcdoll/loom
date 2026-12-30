/**
 * Multi-viewport UI layout self-check after QA UI-02..UI-10 + diff/retry fixes.
 *
 * Drives the real Web UI with the scripted provider (deterministic, offline) via
 * agent-browser + Chrome at 1280x800, 1440x900, 960x640, 640x427 and records
 * screenshots + geometry measurements under experiments/boss-trial/evidence/ui-layout/.
 *
 * Usage: node experiments/boss-trial/ui-layout-audit.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  EVIDENCE_ROOT,
  REPO_ROOT,
  createBrowser,
  ensureDir,
  makeTempRoot,
  resetDir,
  sleep,
  startServer,
  writeJson,
} from './lib.mjs';

const OUT_DIR = path.join(EVIDENCE_ROOT, 'ui-layout');
const SCREEN_DIR = path.join(OUT_DIR, 'screens');
const SESSION = `baton-boss-layout-${Date.now().toString(36)}`;

const AUDIT_JS = String.raw`(() => {
  const vw = innerWidth, vh = innerHeight;
  const doc = document.documentElement;
  const rect = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1), right: +r.right.toFixed(1), bottom: +r.bottom.toFixed(1) }; };
  const visible = (e) => { if (!e) return false; const s = getComputedStyle(e); const r = e.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && parseFloat(s.opacity) > 0 && r.width > 0 && r.height > 0; };
  const inView = (r) => !!(r && r.y >= -0.5 && r.bottom <= vh + 0.5 && r.x >= -0.5 && r.right <= vw + 0.5);
  const describe = (e) => e.id ? ('#' + e.id) : (e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/).join('.') : '') + (e.textContent && e.textContent.trim() ? ' "' + e.textContent.trim().replace(/\s+/g, ' ').slice(0, 28) + '"' : ''));
  const ints = [...document.querySelectorAll('button,input,textarea,select,summary,a')].filter(visible).map((e) => ({ el: describe(e), rect: rect(e), disabled: !!e.disabled }));
  const smallTargets = ints.filter((x) => x.rect.w < 32 || x.rect.h < 32);
  const offscreen = [...document.querySelectorAll('body *')].filter(visible).filter((e) => { const r = e.getBoundingClientRect(); return r.right > vw + 1 || r.left < -1; }).filter((e) => getComputedStyle(e).position !== 'fixed' && e.tagName !== 'SCRIPT').slice(0, 10).map((e) => ({ el: describe(e), rect: rect(e) }));

  const parseColor = (s) => { const m = s.match(/rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\)/); if (!m) return null; return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] }; };
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const blend = (fg, bg) => { const a = fg.a; return { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a), a: 1 }; };
  const effBg = (el) => { const stack = []; let cur = el; while (cur) { const s = getComputedStyle(cur); const c = parseColor(s.backgroundColor); if (c && c.a > 0) stack.push(c); if (c && c.a >= 0.999) break; cur = cur.parentElement; } let bg = { r: 255, g: 255, b: 255, a: 1 }; for (let i = stack.length - 1; i >= 0; i--) bg = blend(stack[i], bg); return bg; };
  const contrastViolations = [];
  for (const el of document.querySelectorAll('body *')) {
    if (!visible(el)) continue;
    const txt = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(' ').trim();
    if (!txt) continue;
    const s = getComputedStyle(el);
    const fg0 = parseColor(s.color); if (!fg0) continue;
    const bg = effBg(el); const fg = blend(fg0, bg);
    const l1 = lum(fg), l2 = lum(bg); const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    const fsz = parseFloat(s.fontSize); const fw = parseInt(s.fontWeight, 10) || 400;
    const large = fsz >= 24 || (fsz >= 18.66 && fw >= 700);
    const req = large ? 3 : 4.5;
    if (ratio < req - 0.01) contrastViolations.push({ el: describe(el), text: txt.slice(0, 30), ratio: +ratio.toFixed(2), req, color: s.color, bg: 'rgb(' + bg.r.toFixed(0) + ',' + bg.g.toFixed(0) + ',' + bg.b.toFixed(0) + ')' });
  }

  const keyEls = [...document.querySelectorAll('.card, .panel-head, .timeline, .result, .verify-box, .diff-box, .actions-box, #primary-btn, button.secondary, .history-item')].filter(visible);
  const overlaps = [];
  for (let i = 0; i < keyEls.length; i++) for (let j = i + 1; j < keyEls.length; j++) {
    const a = keyEls[i], b = keyEls[j]; if (a.contains(b) || b.contains(a)) continue;
    const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
    const ix = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left); const iy = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
    if (ix > 2 && iy > 2) overlaps.push({ a: describe(a), b: describe(b) });
  }

  const primaryBtn = document.getElementById('primary-btn');
  const resultTitle = document.getElementById('result-title');
  const result = document.getElementById('result');
  const verifyVerdict = document.getElementById('verify-verdict');
  const resultActions = document.getElementById('result-actions');
  const primaryAction = document.querySelector('#result-actions .primary-action');
  const retryBtn = [...document.querySelectorAll('#result-actions button')].find((b) => /重试此任务/.test(b.textContent));
  const budgetSummary = document.querySelector('details.budget > summary');
  const diffFiles = document.getElementById('diff-files');
  const diffDetails = [...document.querySelectorAll('#diff-files details')];
  const diffStats = [...document.querySelectorAll('#diff-files .diff-stats')].map((e) => e.textContent);
  const runStatus = document.getElementById('run-status');
  return JSON.stringify({
    state: {
      status: runStatus ? runStatus.textContent : null,
      resultTitle: resultTitle && visible(resultTitle) ? resultTitle.textContent : null,
      resultVisible: visible(result),
      goal: (document.getElementById('goal') || {}).value || '',
    },
    viewport: { w: vw, h: vh, dpr: devicePixelRatio },
    scrollHeight: doc.scrollHeight,
    scrollY: window.scrollY,
    overflowX: doc.scrollWidth > vw + 0.5,
    offscreen,
    overlaps,
    smallTargets,
    contrastViolations,
    primaryBtn: { rect: rect(primaryBtn), inFirstViewport: inView(rect(primaryBtn)), demoted: primaryBtn ? primaryBtn.classList.contains('demoted') : null },
    budgetSummary: rect(budgetSummary),
    resultTitle: { text: resultTitle ? resultTitle.textContent : null, rect: rect(resultTitle), inViewport: inView(rect(resultTitle)) },
    verifyVerdict: { text: verifyVerdict ? verifyVerdict.textContent : null, rect: rect(verifyVerdict), inViewport: inView(rect(verifyVerdict)) },
    resultActions: { rect: rect(resultActions), inViewport: inView(rect(resultActions)) },
    primaryAction: primaryAction ? { text: primaryAction.textContent, rect: rect(primaryAction), inViewport: inView(rect(primaryAction)) } : null,
    retryButton: retryBtn ? { text: retryBtn.textContent, rect: rect(retryBtn), inViewport: inView(rect(retryBtn)) } : null,
    diff: { inViewport: visible(document.getElementById('diff-box')) ? inView(rect(document.getElementById('diff-box'))) : false, filesText: diffFiles ? diffFiles.textContent : '', stats: diffStats, detailsCount: diffDetails.length },
    timelineItems: document.querySelectorAll('#timeline li').length,
    timelineHeight: rect(document.getElementById('timeline')) ? rect(document.getElementById('timeline')).h : 0,
  });
})()`;

function parseAuditOutput(stdout) {
  const s = String(stdout ?? '').trim();
  let value = null;
  try {
    value = JSON.parse(s);
  } catch {
    const start = s.indexOf('{');
    const end = s.lastIndexOf('}');
    if (start === -1 || end <= start) throw new Error(`audit eval returned no JSON: ${s.slice(0, 400)}`);
    value = JSON.parse(s.slice(start, end + 1));
  }
  if (typeof value === 'string') return JSON.parse(value);
  return value;
}

async function audit(browser, name, results) {
  await sleep(350);
  const r = await browser.eval(AUDIT_JS, { allowFail: false, timeout: 20_000 });
  const data = parseAuditOutput(r.stdout);
  results.states[name] = data;
  return data;
}

async function shot(browser, file, { full = false } = {}) {
  ensureDir(SCREEN_DIR);
  const target = path.join(SCREEN_DIR, file);
  await browser.screenshot(target, { full, allowFail: false });
  return target;
}

async function main() {
  resetDir(OUT_DIR);
  ensureDir(SCREEN_DIR);
  const results = {
    generatedAt: new Date().toISOString(),
    tool: 'agent-browser 0.45.1 + Chrome (headless CDP), scripted provider',
    viewports: ['1280x800', '1440x900', '960x640', '640x427'],
    states: {},
    checks: {},
    screenshots: [],
  };
  const tmp = makeTempRoot('baton-boss-layout-');
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const work = path.join(tmp, 'work');
  fs.mkdirSync(work);

  const successDir = path.join(work, 'success-task');
  const failDir = path.join(work, 'fail-task');
  const cancelDir = path.join(work, 'cancel-task');
  for (const d of [successDir, failDir, cancelDir]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(successDir, 'fix.txt'), 'seed\n', 'utf8');
  // baseline fails? use a marker file the agent creates so baseline is red.
  fs.rmSync(path.join(successDir, 'fix.txt'));
  fs.writeFileSync(
    path.join(successDir, 'verify.cjs'),
    "const fs=require('fs');const c=fs.existsSync('fix.txt')?fs.readFileSync('fix.txt','utf8'):'';if(!c.includes('hello')){console.error('missing hello in fix.txt');process.exit(1)}console.log('# tests 2\\n# pass 2\\n# fail 0\\n# skipped 0');\n",
    'utf8',
  );
  fs.writeFileSync(path.join(failDir, 'verify.cjs'), "console.log('1 failed, 1 passed');console.error('assertion failed');process.exit(1);\n", 'utf8');
  fs.writeFileSync(path.join(cancelDir, 'verify.cjs'), 'process.exit(0);\n', 'utf8');

  const successScript = path.join(work, 'success-script.json');
  fs.writeFileSync(
    successScript,
    JSON.stringify([
      { type: 'tool_call', name: 'write_file', arguments: { path: 'fix.txt', content: 'hello\nworld\n' }, text: '写入 fix.txt' },
      { type: 'text', text: '已写入 fix.txt。' },
    ]),
    'utf8',
  );
  const failScript = path.join(REPO_ROOT, 'experiments', 'hero-flow', 'web-scripts', 'fail.json');
  const cancelScript = path.join(REPO_ROOT, 'experiments', 'hero-flow', 'web-scripts', 'cancel.json');

  const browser = createBrowser(SESSION);
  let server = null;
  try {
    // ---------------- empty state across viewports ----------------
    server = await startServer({ provider: 'scripted', scriptFile: successScript, dataDir, label: 'layout-success' });
    await browser.open(server.url);
    await browser.waitText('要完成什么？', 15_000);
    for (const [w, h] of [
      [1280, 800],
      [1440, 900],
      [960, 640],
      [640, 427],
    ]) {
      browser.setViewport(w, h);
      const key = `empty-${w}x${h}`;
      await audit(browser, key, results);
      results.screenshots.push(await shot(browser, `${key}.png`));
    }
    // long text at 640x427 (UI-03 + UI-09)
    browser.setViewport(640, 427);
    await browser.fill('#goal', '这是一个很长的目标描述，用来验证窄高视口下输入框不会撑破布局，主按钮仍然出现在首屏里，并且长目录路径不会把页面撑出横向滚动。'.repeat(2));
    await browser.fill('#dir', 'C:\\Users\\rose\\AppData\\Roaming\\orca\\chat-scratch\\very-long-directory-name-for-layout-check\\baton-trial\\py-slugify\\nested\\more\\path');
    await browser.fill('#verify', 'python -m unittest discover -s tests -v');
    await audit(browser, 'empty-longtext-640x427', results);
    results.screenshots.push(await shot(browser, 'empty-longtext-640x427.png'));

    // ---------------- success state (with diff stats + expandable diff) ----------------
    browser.setViewport(1280, 800);
    await browser.fill('#goal', 'Create fix.txt with hello');
    await browser.fill('#dir', successDir);
    await browser.fill('#verify', 'node verify.cjs');
    await browser.click('#primary-btn', { label: 'click 开始 (layout success)', counted: true });
    await browser.waitText('完成，验证通过', 30_000);
    await sleep(700); // let smooth scroll settle
    await audit(browser, 'success-1280x800', results);
    results.screenshots.push(await shot(browser, 'success-1280x800.png'));
    results.screenshots.push(await shot(browser, 'success-1280x800-full.png', { full: true }));

    // expand the first diff details and verify text is rendered
    const expandResult = await browser.eval(
      "(() => { const d = document.querySelector('#diff-files details'); if (!d) return 'no-details'; d.querySelector('summary').click(); return d.open ? 'opened' : 'not-open'; })()",
      { allowFail: true },
    );
    results.checks.diffExpand = String(expandResult.stdout).includes('opened');
    await sleep(200);
    results.screenshots.push(await shot(browser, 'success-1280x800-diff-expanded.png'));

    for (const [w, h] of [
      [960, 640],
      [1440, 900],
      [640, 427],
    ]) {
      browser.setViewport(w, h);
      await browser.eval('document.getElementById("result").scrollIntoView({block:"start"})', { allowFail: true });
      await sleep(250);
      const key = `success-${w}x${h}`;
      await audit(browser, key, results);
      results.screenshots.push(await shot(browser, `${key}.png`));
      if (w === 1440) results.screenshots.push(await shot(browser, 'success-1440x900-full.png', { full: true }));
    }
    await server.stop();
    server = null;

    // ---------------- failed state (VERIFICATION_FAILED) ----------------
    server = await startServer({ provider: 'scripted', scriptFile: failScript, dataDir, label: 'layout-fail' });
    await browser.open(server.url);
    await browser.waitText('要完成什么？', 15_000);
    browser.setViewport(1280, 800);
    await browser.fill('#goal', 'Fix the failing check (layout fail demo)');
    await browser.fill('#dir', failDir);
    await browser.fill('#verify', 'node verify.cjs');
    await browser.click('#primary-btn', { label: 'click 开始 (layout fail)', counted: true });
    await browser.waitText('任务没有完成', 30_000);
    await browser.waitText('验证没有通过', 30_000);
    await sleep(700);
    for (const [w, h] of [
      [1280, 800],
      [960, 640],
      [640, 427],
    ]) {
      browser.setViewport(w, h);
      await browser.eval('document.getElementById("result").scrollIntoView({block:"start"})', { allowFail: true });
      await sleep(250);
      const key = `failed-${w}x${h}`;
      await audit(browser, key, results);
      results.screenshots.push(await shot(browser, `${key}.png`));
    }
    await server.stop();
    server = null;

    // ---------------- cancelled state ----------------
    server = await startServer({ provider: 'scripted', scriptFile: cancelScript, dataDir, label: 'layout-cancel' });
    await browser.open(server.url);
    await browser.waitText('要完成什么？', 15_000);
    browser.setViewport(1280, 800);
    await browser.fill('#goal', 'Cancel me while running (layout)');
    await browser.fill('#dir', cancelDir);
    await browser.fill('#verify', 'node verify.cjs');
    await browser.click('#primary-btn', { label: 'click 开始 (layout cancel)', counted: true });
    await browser.waitText('实现者 · 第 1 步', 20_000);
    await browser.click('#primary-btn', { label: 'click 取消 (layout cancel)', counted: true });
    await browser.waitText('已取消', 20_000);
    await sleep(700);
    for (const [w, h] of [
      [1280, 800],
      [960, 640],
    ]) {
      browser.setViewport(w, h);
      await browser.eval('document.getElementById("result").scrollIntoView({block:"start"})', { allowFail: true });
      await sleep(250);
      const key = `cancelled-${w}x${h}`;
      await audit(browser, key, results);
      results.screenshots.push(await shot(browser, `${key}.png`));
    }

    // ---------------- history list / reopen ----------------
    browser.setViewport(1280, 800);
    await browser.eval('window.scrollTo(0, document.body.scrollHeight)', { allowFail: true });
    await sleep(200);
    results.screenshots.push(await shot(browser, 'history-1280x800.png'));
    await server.stop();
    server = null;

    // ---------------- required checks ----------------
    const s = results.states;
    const pass = (name, ok, detail = '') => {
      results.checks[name] = { ok: Boolean(ok), detail };
    };
    pass('empty-640x427 primary button in first viewport', s['empty-640x427']?.primaryBtn.inFirstViewport);
    pass('empty-longtext-640x427 primary button in first viewport', s['empty-longtext-640x427']?.primaryBtn.inFirstViewport);
    pass('empty-640x427 no horizontal overflow', s['empty-640x427']?.overflowX === false);
    pass('empty-640x427 budget summary target >= 32px', (s['empty-640x427']?.budgetSummary?.h ?? 0) >= 32);
    pass('no contrast violations in any state', Object.values(s).every((x) => x.contrastViolations.length === 0), JSON.stringify(Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.contrastViolations.length]).filter(([, n]) => n > 0))));
    pass('no horizontal overflow in any state', Object.values(s).every((x) => x.overflowX === false));
    for (const key of ['success-1280x800', 'success-960x640', 'failed-1280x800', 'failed-960x640', 'cancelled-1280x800', 'cancelled-960x640']) {
      const st = s[key];
      pass(`${key} result title in viewport`, st?.resultTitle.inViewport, JSON.stringify(st?.resultTitle.rect));
      pass(`${key} verify verdict in viewport`, st?.verifyVerdict.inViewport, JSON.stringify(st?.verifyVerdict.rect));
      pass(`${key} primary action / next action in viewport`, st?.primaryAction?.inViewport === true || st?.retryButton?.inViewport === true || st?.resultActions?.inViewport === true);
    }
    for (const key of ['success-1280x800', 'success-960x640', 'failed-1280x800', 'failed-960x640']) {
      const st = s[key];
      pass(`${key} form primary button demoted at terminal`, st?.primaryBtn.demoted === true);
    }
    pass('success-1280x800 diff stats visible (+N -M)', (s['success-1280x800']?.diff.stats ?? []).some((t) => /^\+\d+ −\d+$/.test(t)), JSON.stringify(s['success-1280x800']?.diff.stats));
    pass('success-960x640 diff stats visible (+N -M)', (s['success-960x640']?.diff.stats ?? []).some((t) => /^\+\d+ −\d+$/.test(t)), JSON.stringify(s['success-960x640']?.diff.stats));
    pass('success diff details expandable', results.checks.diffExpand === true && (s['success-1280x800']?.diff.detailsCount ?? 0) >= 1);
    pass('failed-1280x800 retry button present', Boolean(s['failed-1280x800']?.retryButton));

    writeJson(path.join(OUT_DIR, 'results.json'), results);
    const failed = Object.entries(results.checks).filter(([, v]) => !v.ok);
    console.log(`UI layout audit complete: ${path.join(OUT_DIR, 'results.json')}`);
    console.log(`  screenshots: ${results.screenshots.length}`);
    for (const [name, v] of Object.entries(results.checks)) {
      console.log(`  ${v.ok ? 'PASS' : 'FAIL'}  ${name}${v.ok ? '' : `  ${v.detail}`}`);
    }
    if (failed.length > 0) {
      console.error(`\n${failed.length} layout check(s) failed`);
      process.exitCode = 1;
    }
  } finally {
    if (server) await server.stop();
    await browser.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err?.stack ?? err);
  process.exitCode = 1;
});
