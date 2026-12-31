import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const QA = 'C:/Users/rose/AppData/Roaming/orca/chat-scratch/458e5d4c7f732ce914a08062dbb057d2/qa-ui';
const REPO = 'C:/Users/rose/AppData/Roaming/orca/chat-scratch/458e5d4c7f732ce914a08062dbb057d2/qa-45fb9f6';
const BATON = path.join(REPO, 'bin/baton.js');
const BIN = 'C:/Users/rose/AppData/Roaming/npm/node_modules/agent-browser/bin/agent-browser-win32-x64.exe';
const SESSION = 'qa-ui-layout';
const PORT = 39333;
const SCREENS = path.join(QA, 'screens');
const AUDIT_JS = fs.readFileSync(path.join(QA, 'audit.js'), 'utf8');
const results = { generatedAt: new Date().toISOString(), viewports: [], states: {}, notes: [] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function ab(args, { timeout = 40000, allowFail = false } = {}) {
  const r = spawnSync(BIN, ['--session', SESSION, ...args], { encoding: 'utf8', timeout, maxBuffer: 32 * 1024 * 1024 });
  if (r.status !== 0 && !allowFail) {
    throw new Error(`agent-browser ${args.join(' ')} failed (${r.status}):\n${r.stdout}\n${r.stderr}`);
  }
  return { ok: r.status === 0, stdout: r.stdout ?? '', stderr: r.stderr ?? '', status: r.status };
}
function evaluate(expr) {
  const r = spawnSync(BIN, ['--session', SESSION, 'eval', '--stdin'], { input: expr, encoding: 'utf8', timeout: 30000, maxBuffer: 32 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`eval failed: ${r.stdout}\n${r.stderr}`);
  let out = (r.stdout ?? '').trim();
  // strip leading checkmark lines if any
  const lines = out.split(/\r?\n/).filter((l) => !l.startsWith('✓'));
  out = lines.join('\n').trim();
  let v;
  try { v = JSON.parse(out); } catch { return out; }
  if (typeof v === 'string') { try { return JSON.parse(v); } catch { return v; } }
  return v;
}
function audit() { return evaluate(AUDIT_JS); }
function viewport(w, h) { ab(['set', 'viewport', String(w), String(h)]); ab(['wait', '120'], { allowFail: true }); }
function shot(name, { full = false } = {}) {
  const p = path.join(SCREENS, name);
  ab(['screenshot', ...(full ? ['--full'] : []), p], { timeout: 20000 });
  return p;
}
function waitText(text, ms = 20000) { return ab(['wait', '--text', text, '--timeout', String(ms)], { timeout: ms + 5000, allowFail: true }); }
function fill(sel, val) { ab(['fill', sel, String(val)], { timeout: 15000 }); }

let server = null;
function startServer(scriptFile, label) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BATON, 'serve', '--provider', 'scripted', '--script', scriptFile, '--port', String(PORT), '--host', '127.0.0.1', '--data-dir', path.join(QA, 'data')], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const timer = setTimeout(() => { try { child.kill(); } catch {} reject(new Error(`server ${label} timeout\n${out}`)); }, 8000);
    child.stdout.on('data', (d) => {
      out += String(d);
      if (out.includes('BATON web UI:')) { clearTimeout(timer); server = child; resolve(`http://127.0.0.1:${PORT}`); }
    });
    child.stderr.on('data', (d) => (out += String(d)));
    child.on('exit', (c) => { clearTimeout(timer); if (!out.includes('BATON web UI:')) reject(new Error(`server ${label} exited ${c}\n${out}`)); });
  });
}
async function stopServer() {
  if (!server) return;
  const c = server; server = null;
  await new Promise((res) => { c.once('exit', res); c.kill(); setTimeout(() => { try { c.kill('SIGKILL'); } catch {} res(); }, 1500); });
  await sleep(300);
}

const ALL_VP = [
  [1920, 1080, '100%', '1920x1080'],
  [1536, 864, '1920@125', '1536x864'],
  [1280, 720, '1920@150', '1280x720'],
  [1440, 900, '100%', '1440x900'],
  [1152, 720, '1440@125', '1152x720'],
  [960, 600, '1440@150', '960x600'],
  [1280, 800, '100%', '1280x800'],
  [1024, 640, '1280@125', '1024x640'],
  [853, 533, '1280@150', '853x533'],
  [960, 640, 'min-window 100%', '960x640'],
  [768, 512, 'min@125', '768x512'],
  [640, 427, 'min@150', '640x427'],
];
const KEY_SHOTS = new Set(['1920x1080', '1440x900', '1280x800', '1024x640', '853x533', '960x640', '768x512', '640x427']);

function summarizeAudit(a) {
  return {
    overflowX: a.overflowX, scrollWidth: a.scrollWidth, overflowY: a.overflowY, scrollHeight: a.scrollHeight,
    primaryInFirstViewport: a.primaryInFirstViewport, primaryBtn: a.primaryBtn,
    smallTargets: a.smallTargets, offscreenCount: a.offscreen.length, offscreen: a.offscreen.slice(0, 5),
    clippedCount: a.clipped.length, clipped: a.clipped.slice(0, 5),
    inputClipCount: a.inputClip.length,
    contrastViolCount: a.contrastViolations.length, contrastViolations: a.contrastViolations.slice(0, 15),
    overlaps: a.overlaps, status: a.state.status, resultTitle: a.state.resultTitle,
  };
}

async function main() {
  fs.mkdirSync(SCREENS, { recursive: true });
  try { ab(['close'], { allowFail: true }); } catch {}
  ab(['set', 'viewport', '1280', '800'], { allowFail: true });
  const retryUrl = await startServer(path.join(QA, 'scripts/retry.json'), 'retry');
  ab(['open', retryUrl], { timeout: 60000 });
  waitText('要完成什么？', 15000);

  // ---- empty state across viewports ----
  results.states.empty = {};
  for (const [w, h, scale, key] of ALL_VP) {
    viewport(w, h);
    const a = audit();
    results.states.empty[key] = summarizeAudit(a);
    if (KEY_SHOTS.has(key)) shot(`empty-${key}.png`);
  }
  results.viewports = ALL_VP.map(([w, h, scale, key]) => ({ w, h, scale, key }));

  // ---- long text in form at narrow widths ----
  viewport(640, 427);
  const longGoal = '把用户上传的季度销售明细表按区域、品类、月份三层汇总，并生成一份带同比环比和异常高亮的可读报告，同时检查所有公式引用是否正确、空值是否处理，最后把结果写成 Markdown 文件和 CSV 摘要供老板直接转发。';
  const longDir = 'C:/Users/rose/AppData/Local/Temp/' + 'very-long-directory-name-'.repeat(8) + 'task';
  const longVerify = 'python -m unittest discover -s tests -v';
  evaluate(`(() => { const set=(id,v)=>{const e=document.getElementById(id); e.value=v; e.dispatchEvent(new Event('input',{bubbles:true}));}; set('goal', ${JSON.stringify(longGoal)}); set('dir', ${JSON.stringify(longDir)}); set('verify', ${JSON.stringify(longVerify)}); return true; })()`);
  ab(['wait', '100'], { allowFail: true });
  results.states.longText640 = summarizeAudit(audit());
  shot('longtext-640x427.png');
  viewport(960, 640); ab(['wait', '100'], { allowFail: true });
  results.states.longText960 = summarizeAudit(audit());
  shot('longtext-960x640.png');

  // reload clean for actual run
  ab(['reload']); waitText('要完成什么？', 15000);
  viewport(1280, 800);

  // ---- loading state (delay fetch POST) + running/retry + success ----
  const retryGoal = 'Create fix.txt with content final so verification passes';
  fill('#goal', retryGoal);
  fill('#dir', path.join(QA, 'tasks/retry/task'));
  fill('#verify', 'node verify.cjs');
  evaluate(`(() => { const orig = window.fetch.bind(window); window.fetch = async (...args) => { const u = String(args[0] && args[0].url ? args[0].url : args[0]); const m = (args[1] && args[1].method) || 'GET'; if (u.includes('/api/runs') && !u.includes('/events') && !u.includes('/actions') && m === 'POST') await new Promise(r => setTimeout(r, 1800)); return orig(...args); }; return true; })()`);
  ab(['click', '#primary-btn']);
  await sleep(450);
  results.states.loading = summarizeAudit(audit());
  results.states.loading.statusText = evaluate("document.getElementById('run-status').innerText");
  results.states.loading.buttonText = evaluate("document.getElementById('primary-btn').innerText");
  shot('loading-1280x800.png');
  shot('loading-960x640-full.png', { full: true });

  waitText('验证者 · 第 2 步', 20000);
  results.states.running = summarizeAudit(audit());
  shot('running-1280x800.png');
  viewport(960, 640); results.states.running960 = summarizeAudit(audit()); shot('running-960x640.png');
  viewport(640, 427); results.states.running640 = summarizeAudit(audit()); shot('running-640x427.png');
  viewport(1280, 800);
  waitText('自动再试一次（1/2）', 15000);
  results.states.runningRetry = summarizeAudit(audit());
  shot('running-retry-1280x800.png');
  waitText('完成，验证通过', 30000);
  await sleep(300);

  results.states.success = {};
  for (const [w, h, scale, key] of ALL_VP) {
    viewport(w, h);
    results.states.success[key] = summarizeAudit(audit());
    if (KEY_SHOTS.has(key)) shot(`success-${key}.png`);
  }
  viewport(1280, 800);
  shot('success-1280x800-full.png', { full: true });

  // step expand probe on success page
  results.stepExpandProbe = evaluate(`(() => {
    const tl = document.getElementById('timeline');
    const before = { htmlLen: tl.innerHTML.length, liCount: tl.children.length, interactive: tl.querySelectorAll('button,details,summary,a,[aria-expanded],[role=button]').length, tabbable: [...tl.querySelectorAll('*')].filter(e => e.tabIndex >= 0).length };
    const first = tl.children[0];
    if (first) first.click();
    return { before, afterClick: { htmlLen: tl.innerHTML.length, firstText: first ? first.innerText : null } };
  })()`);

  // ---- failure scenario ----
  await stopServer();
  await startServer(path.join(QA, 'scripts/fail.json'), 'fail');
  ab(['open', retryUrl], { timeout: 60000 });
  waitText('要完成什么？', 15000);
  viewport(1280, 800);
  fill('#goal', 'Fix the failing test (unfixable demo)');
  fill('#dir', path.join(QA, 'tasks/fail/task'));
  fill('#verify', 'node verify.cjs');
  ab(['click', '#primary-btn']);
  waitText('任务没有完成', 20000);
  await sleep(300);
  results.states.failed = {};
  for (const [w, h, scale, key] of ALL_VP) {
    viewport(w, h);
    results.states.failed[key] = summarizeAudit(audit());
    if (KEY_SHOTS.has(key)) shot(`failed-${key}.png`);
  }
  viewport(1280, 800);
  shot('failed-1280x800-full.png', { full: true });

  // ---- cancel scenario ----
  await stopServer();
  await startServer(path.join(QA, 'scripts/cancel.json'), 'cancel');
  ab(['open', retryUrl], { timeout: 60000 });
  waitText('要完成什么？', 15000);
  viewport(1280, 800);
  fill('#goal', 'Cancel me while running');
  fill('#dir', path.join(QA, 'tasks/cancel/task'));
  fill('#verify', 'node verify.cjs');
  ab(['click', '#primary-btn']);
  await sleep(900);
  results.states.cancelling = summarizeAudit(audit());
  ab(['click', '#primary-btn']);
  waitText('已取消', 10000);
  await sleep(300);
  results.states.cancelled = {};
  for (const [w, h, scale, key] of ALL_VP) {
    viewport(w, h);
    results.states.cancelled[key] = summarizeAudit(audit());
    if (KEY_SHOTS.has(key)) shot(`cancelled-${key}.png`);
  }

  // ---- history state (3 runs in shared data dir) + reopen ----
  ab(['open', retryUrl], { timeout: 60000 });
  waitText('要完成什么？', 15000);
  viewport(1280, 800);
  results.states.history = {};
  for (const [w, h, scale, key] of ALL_VP) {
    viewport(w, h);
    results.states.history[key] = summarizeAudit(audit());
    if (KEY_SHOTS.has(key)) shot(`history-${key}.png`, { full: true });
  }
  viewport(1280, 800);
  // history reopen loading state: delay GET /api/runs/:id
  evaluate(`(() => { const orig = window.fetch.bind(window); window.fetch = async (...args) => { const u = String(args[0] && args[0].url ? args[0].url : args[0]); if (/\\/api\\/runs\\/[^/]+$/.test(u)) await new Promise(r => setTimeout(r, 1500)); return orig(...args); }; return true; })()`);
  evaluate(`(() => { const b=[...document.querySelectorAll('.history-item')].find(x=>x.textContent.includes('Create fix.txt')); if(b) b.click(); return !!b; })()`);
  await sleep(350);
  results.states.historyLoading = summarizeAudit(audit());
  results.states.historyLoading.statusText = evaluate("document.getElementById('run-status').innerText");
  results.states.historyLoading.goalText = evaluate("document.getElementById('run-goal').innerText");
  shot('history-loading-1280x800.png');
  waitText('完成，验证通过', 10000);
  await sleep(300);
  results.states.historyReopen = {};
  for (const [w, h, scale, key] of ALL_VP) {
    viewport(w, h);
    results.states.historyReopen[key] = summarizeAudit(audit());
    if (KEY_SHOTS.has(key)) shot(`history-reopen-${key}.png`);
  }

  // ---- tab order + focus styles on fresh page ----
  ab(['open', retryUrl], { timeout: 60000 });
  waitText('要完成什么？', 15000);
  viewport(1280, 800);
  ab(['click', '#goal']); // set initial focus
  evaluate("document.activeElement.blur()");
  results.tabOrder = [];
  for (let i = 0; i < 10; i++) {
    ab(['press', 'Tab']);
    await sleep(60);
    const info = evaluate(`(() => { const e=document.activeElement; if(!e) return null; const s=getComputedStyle(e); const r=e.getBoundingClientRect(); return { tag:e.tagName, id:e.id||null, cls:typeof e.className==='string'?e.className:null, text:(e.innerText||e.value||'').trim().replace(/\\s+/g,' ').slice(0,30), outlineStyle:s.outlineStyle, outlineWidth:s.outlineWidth, outlineColor:s.outlineColor, outlineOffset:s.outlineOffset, boxShadow:s.boxShadow, rect:{x:+r.x.toFixed(1),y:+r.y.toFixed(1),w:+r.width.toFixed(1),h:+r.height.toFixed(1)}}; })()`);
    results.tabOrder.push(info);
    if (i === 3) shot('focus-tab4-1280x800.png');
    if (i === 4) shot('focus-tab5-1280x800.png');
  }

  // ---- IME / Chinese input simulation ----
  viewport(1280, 800);
  fill('#goal', '修复这个失败的测试');
  ab(['wait', '100'], { allowFail: true });
  const ime = evaluate(`(() => {
    const el = document.getElementById('goal'); el.focus(); el.value='';
    try { el.dispatchEvent(new CompositionEvent('compositionstart', { data: '' })); } catch (e) {}
    el.value = 'zhongwen'; el.dispatchEvent(new InputEvent('input', { bubbles: true, data: 'zhongwen', isComposing: true }));
    try { el.dispatchEvent(new CompositionEvent('compositionupdate', { data: '中文' })); } catch (e) {}
    el.value = '中文输入测试'; el.dispatchEvent(new InputEvent('input', { bubbles: true, data: '中文输入测试', isComposing: true }));
    try { el.dispatchEvent(new CompositionEvent('compositionend', { data: '中文输入测试' })); } catch (e) {}
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return { value: el.value, lang: document.documentElement.lang, active: document.activeElement.id, formErrorHidden: document.getElementById('form-error').hidden };
  })()`);
  results.ime = ime;
  shot('ime-1280x800.png');

  fs.writeFileSync(path.join(QA, 'results.json'), JSON.stringify(results, null, 2), 'utf8');
  console.log('DONE; results written');
}
main().catch(async (e) => {
  console.error('DRIVER ERROR', e);
  try { await stopServer(); } catch {}
  try { fs.writeFileSync(path.join(QA, 'results-partial.json'), JSON.stringify(results, null, 2), 'utf8'); } catch {}
  process.exitCode = 1;
}).finally(async () => {
  try { await stopServer(); } catch {}
  try { ab(['close'], { allowFail: true }); } catch {}
});
