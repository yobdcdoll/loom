/**
 * D10-D12 Web UI walkthrough (browser automation via agent-browser CLI).
 *
 * Drives the real BATON Web UI (baton serve + scripted provider) through:
 *   success with retry (handoff + 自动再试一次 1/2), post-terminal actions
 *   (复跑验证 / 导出 patch / 标记完成), abnormal failure (VERIFICATION_FAILED),
 *   cancel, and history re-open (shared data dir across server restarts).
 *
 * Artifacts:
 *   experiments/hero-flow/screenshots/*.png (+ web-walkthrough.webm if recording works)
 *   experiments/hero-flow/evidence/ui-walkthrough/operations.json, ttfv.json, page-texts.json
 *   experiments/hero-flow/evidence/scripted-web/{retry,abnormal-failure,cancel}/...
 *
 * Usage: node experiments/hero-flow/ui-walkthrough.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { readEvents } from '../../src/events.js';
import { replayEvents } from '../../src/replay.js';
import { actionsFilePath, runDirFor } from '../../src/actions.js';
import {
  BATON_BIN,
  EVIDENCE_ROOT,
  HERE,
  REPO_ROOT,
  SCREENSHOT_ROOT,
  ensureDir,
  resetDir,
  writeJson,
  writeText,
} from './lib.mjs';

const SESSION = (() => {
  const r = spawnSync('agent-browser', ['session', 'id', '--scope', 'worktree', '--prefix', 'baton-hero'], {
    encoding: 'utf8',
    shell: true,
  });
  return (r.stdout || '').trim() || 'baton-hero-ui';
})();

const operations = [];
const pageTexts = {};
const ttfvRows = [];

function nowIso() {
  return new Date().toISOString();
}

function shellQuote(arg) {
  const s = String(arg);
  if (s === '' || /[\s&|<>^()"']/.test(s)) return `"${s.replace(/"/g, '\\"')}"`;
  return s;
}

function ab(args, { timeout = 40_000, allowFail = false, label = null, actor = 'automation-browser', counted = false } = {}) {
  const started = Date.now();
  const line = ['agent-browser', '--session', SESSION, ...args].map(shellQuote).join(' ');
  const res = spawnSync(line, {
    encoding: 'utf8',
    timeout,
    shell: true,
  });
  const finished = Date.now();
  const ok = res.status === 0;
  if (label) {
    operations.push({
      t: new Date(started).toISOString(),
      tEnd: new Date(finished).toISOString(),
      actor,
      action: label,
      detail: args.slice(0, 3).join(' '),
      countedForA6: counted,
      ok,
      durationMs: finished - started,
    });
  }
  if (!ok && !allowFail) {
    throw new Error(
      `agent-browser ${args.join(' ')} failed (exit ${res.status}):\n${res.stdout}\n${res.stderr}`,
    );
  }
  return { ok, status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function abQuiet(args, opts = {}) {
  return ab(args, { ...opts, label: null });
}

function escapeArg(text) {
  return String(text);
}

function startServer({ scriptFile, dataDir, label }) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        BATON_BIN,
        'serve',
        '--provider',
        'scripted',
        '--script',
        scriptFile,
        '--port',
        '0',
        '--host',
        '127.0.0.1',
        '--data-dir',
        dataDir,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } },
    );
    let out = '';
    let err = '';
    const timer = setTimeout(() => reject(new Error(`server ${label} start timeout\n${out}\n${err}`)), 8000);
    child.stderr.on('data', (d) => (err += String(d)));
    child.stdout.on('data', (d) => {
      out += String(d);
      const m = /BATON web UI: (http:\/\/[^\s]+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve({
          child,
          url: m[1],
          stop: () =>
            new Promise((res) => {
              if (child.exitCode !== null) return res();
              child.once('exit', () => res());
              child.kill();
              setTimeout(() => {
                try {
                  child.kill();
                } catch {
                  /* ignore */
                }
                res();
              }, 1500);
            }),
        });
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (!out.includes('BATON web UI:')) reject(new Error(`server ${label} exited ${code}\n${out}\n${err}`));
    });
  });
}

function screenshot(name, { full = false, scenario = null } = {}) {
  ensureDir(SCREENSHOT_ROOT);
  const target = path.join(SCREENSHOT_ROOT, name);
  const args = ['screenshot'];
  if (full) args.push('--full');
  args.push(target);
  const r = ab(args, { allowFail: true, timeout: 20_000 });
  const t = nowIso();
  if (!r.ok) throw new Error(`screenshot ${name} failed: ${r.stdout}\n${r.stderr}`);
  operations.push({
    t,
    actor: 'automation-browser',
    action: `screenshot ${name}`,
    detail: scenario ? `scenario=${scenario}` : '',
    countedForA6: false,
    ok: true,
    durationMs: 0,
  });
  return target;
}

function textOf(selector) {
  const r = abQuiet(['get', 'text', selector], { allowFail: true, timeout: 15_000 });
  return r.ok ? r.stdout.trim() : '';
}

function fillForm({ goal, dir, verify, scenario }) {
  ab(['fill', '#goal', escapeArg(goal)], { label: `type goal (${scenario}) [part of submit]`, counted: false });
  ab(['fill', '#dir', escapeArg(dir)], { label: `type dir (${scenario})`, counted: false });
  ab(['fill', '#verify', escapeArg(verify)], { label: `type verify command (${scenario})`, counted: false });
}

function findRunByGoal(dataDir, goal) {
  const runsDir = path.join(dataDir, 'runs');
  if (!fs.existsSync(runsDir)) return null;
  const matches = [];
  for (const id of fs.readdirSync(runsDir)) {
    const file = path.join(runsDir, id, 'events.jsonl');
    if (!fs.existsSync(file)) continue;
    try {
      const events = readEvents(file);
      const summary = replayEvents(events);
      if (summary.goal === goal) matches.push({ runId: id, events, summary });
    } catch {
      /* ignore */
    }
  }
  matches.sort((a, b) => String(b.summary.queuedAt).localeCompare(String(a.summary.queuedAt)));
  return matches[0] ?? null;
}

function eventProxyTtfv(events) {
  const queuedAt = events[0]?.ts ?? null;
  const verifyOk = events.find((e) => e.type === 'verify.completed' && e.payload?.ok === true)?.ts ?? null;
  const wc = events.find((e) => e.type === 'workspace.changed')?.ts ?? null;
  const finished = events.find((e) => e.type === 'run.finished')?.ts ?? null;
  const t1 = verifyOk && wc ? new Date(Math.max(Date.parse(verifyOk), Date.parse(wc))).toISOString() : null;
  return {
    t0QueuedEventTs: queuedAt,
    t1VerifyPassTs: verifyOk,
    t1WorkspaceChangedTs: wc,
    t1ProxyEventTs: t1,
    t1RunFinishedTs: finished,
    ttfvEventProxyMs: queuedAt && t1 ? Date.parse(t1) - Date.parse(queuedAt) : null,
  };
}

function copyRunArtifacts({ dataDir, runId, destDir, goal, scenario, extraMeta = {} }) {
  resetDir(destDir);
  const runDir = runDirFor({ dataDir, runId });
  const eventsSrc = path.join(runDir, 'events.jsonl');
  const events = readEvents(eventsSrc);
  const summary = replayEvents(events);
  fs.copyFileSync(eventsSrc, path.join(destDir, 'events.jsonl'));
  const actionsSrc = actionsFilePath({ dataDir, runId });
  let actions = [];
  if (fs.existsSync(actionsSrc)) {
    fs.copyFileSync(actionsSrc, path.join(destDir, 'actions.jsonl'));
    actions = fs
      .readFileSync(actionsSrc, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.trim() !== '')
      .map((l) => JSON.parse(l));
  }
  const patchSrc = path.join(runDir, 'workspace.patch');
  if (fs.existsSync(patchSrc)) fs.copyFileSync(patchSrc, path.join(destDir, 'workspace.patch'));

  const meta = {
    generatedAt: nowIso(),
    kind: 'scripted-web-ui-walkthrough',
    scenario,
    provider: summary.provider,
    runId,
    goal,
    verifyCommand: summary.verifyCommand,
    result: {
      status: summary.status,
      stopReason: summary.stopReason,
      verified: summary.verified,
      verifyAttempts: summary.verifyAttempts,
      error: summary.error,
      finalText: summary.finalText,
    },
    metrics: {
      stepsStarted: summary.stepsStarted,
      stepsCompleted: summary.stepsCompleted,
      llmCalls: summary.llmCalls,
      toolCalls: summary.toolCalls,
      handoffs: summary.handoffs,
      verifyAttempts: summary.verifyAttempts,
      inputTokens: summary.inputTokens,
      outputTokens: summary.outputTokens,
      tokensUsed: summary.tokensUsed,
      durationMs: summary.durationMs,
      roles: summary.roles,
      maxVerifyRetries: summary.maxVerifyRetries,
    },
    workspace: {
      baselineHead: summary.workspace?.baselineHead ?? null,
      headBefore: summary.workspaceChanged?.headBefore ?? null,
      headAfter: summary.workspaceChanged?.headAfter ?? null,
      files: summary.workspaceChanged?.files ?? [],
      patchSha256: summary.workspaceChanged?.patchSha256 ?? null,
    },
    actions: {
      note: 'Actions below were clicked in the Web UI by browser automation (actor=user in actions.jsonl); separate from harness actions in CLI evidence.',
      records: actions.map((a) => ({ seq: a.seq, type: a.type, actor: a.actor, ts: a.ts, ok: a.payload?.ok ?? null, exitCode: a.payload?.exitCode ?? null })),
    },
    ui: { screenshots: extraMeta.screenshots ?? [], note: extraMeta.note ?? '' },
    env: { node: process.version, platform: process.platform },
  };
  writeJson(path.join(destDir, 'meta.json'), meta);
  return { summary, actions, meta };
}

async function main() {
  resetDir(path.join(EVIDENCE_ROOT, 'ui-walkthrough'));
  resetDir(path.join(EVIDENCE_ROOT, 'scripted-web'));
  resetDir(SCREENSHOT_ROOT);
  ensureDir(SCREENSHOT_ROOT);

  const tmpDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-hero-web-data-'));
  const dataDir = path.join(tmpDataRoot, 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  const workDirs = {};
  for (const name of ['retry', 'fail', 'cancel']) {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), `baton-hero-web-${name}-`));
    const dir = path.join(parent, 'task');
    fs.mkdirSync(dir);
    workDirs[name] = { parent, dir };
  }
  // Small verify scripts inside each temp task dir, so the UI verify command has
  // no embedded quotes (keeps shell-driven agent-browser fill simple/robust).
  fs.writeFileSync(
    path.join(workDirs.retry.dir, 'verify.cjs'),
    "setTimeout(()=>{const fs=require('fs');const c=fs.existsSync('fix.txt')?fs.readFileSync('fix.txt','utf8'):'';if(c!=='final'){console.error('content is '+JSON.stringify(c));process.exit(1)}console.log('final ok');},1200);\n",
    'utf8',
  );
  fs.writeFileSync(
    path.join(workDirs.fail.dir, 'verify.cjs'),
    "console.log('FAIL: 2 assertions failed');process.exit(1);\n",
    'utf8',
  );
  fs.writeFileSync(path.join(workDirs.cancel.dir, 'verify.cjs'), 'process.exit(0);\n', 'utf8');

  const scriptsDir = path.join(HERE, 'web-scripts');
  const retryScript = path.join(scriptsDir, 'retry.json');
  const failScript = path.join(scriptsDir, 'fail.json');
  const cancelScript = path.join(scriptsDir, 'cancel.json');

  const retryVerify = 'node verify.cjs';
  const failVerify = 'node verify.cjs';
  const passVerify = 'node verify.cjs';

  let server = null;
  const recordings = {};
  try {
    // ---------------- scenario 1: success with retry + UI actions ----------------
    server = await startServer({ scriptFile: retryScript, dataDir, label: 'retry' });
    ab(['open', server.url], { label: 'open UI (retry scenario)', timeout: 60_000 });
    abQuiet(['wait', '--text', '要完成什么？'], { timeout: 15_000 });
    screenshot('01-empty.png', { scenario: 'retry' });


    const retryGoal = 'Create fix.txt with content final so verification passes';
    fillForm({ goal: retryGoal, dir: workDirs.retry.dir, verify: retryVerify, scenario: 'retry' });
    screenshot('02-form-filled.png', { scenario: 'retry' });

    const t0Retry = nowIso();
    ab(['click', '#primary-btn'], { label: 'click 开始 (submit task, retry scenario)', counted: true });
    // Capture running states: verifier step / handoff / retry 1/2.
    abQuiet(['wait', '--text', '验证者 · 第 2 步', '--timeout', '20000'], { allowFail: true });
    abQuiet(['eval', "document.getElementById('run-panel').scrollIntoView({block:'start'})"], { allowFail: true });
    screenshot('03-running-verifier-step.png', { scenario: 'retry' });
    abQuiet(['wait', '--text', '自动再试一次（1/2）', '--timeout', '20000'], { allowFail: true });
    abQuiet(['eval', "document.getElementById('run-panel').scrollIntoView({block:'start'})"], { allowFail: true });
    screenshot('04-running-retry-1of2.png', { scenario: 'retry' });
    abQuiet(['wait', '--text', '完成，验证通过', '--timeout', '25000']);
    const t1Retry = nowIso();
    screenshot('05-success.png', { full: true, scenario: 'retry' });

    pageTexts.retrySuccess = {
      status: textOf('#run-status'),
      result: textOf('#result'),
      timeline: textOf('#timeline'),
      actions: textOf('#actions-box'),
    };

    // Post-terminal UI actions (actual button clicks).
    ab(['find', 'role', 'button', 'click', '--name', '复跑验证'], { label: 'click 复跑验证 (retry scenario)' });
    abQuiet(['wait', '--text', '复跑验证：通过', '--timeout', '20000']);
    screenshot('06-after-rerun-verify.png', { full: true, scenario: 'retry' });

    ab(['find', 'role', 'button', 'click', '--name', '导出 patch'], { label: 'click 导出 patch (retry scenario)' });
    abQuiet(['wait', '--text', '导出 patch：', '--timeout', '20000']);
    screenshot('07-after-export-patch.png', { full: true, scenario: 'retry' });

    ab(['find', 'role', 'button', 'click', '--name', '标记完成'], { label: 'click 标记完成 (retry scenario)' });
    abQuiet(['wait', '--text', '已标记完成', '--timeout', '20000']);
    screenshot('08-after-mark-done.png', { full: true, scenario: 'retry' });
    pageTexts.retryActions = { actions: textOf('#actions-box') };


    const retryRun = findRunByGoal(dataDir, retryGoal);
    const retryCopy = copyRunArtifacts({
      dataDir,
      runId: retryRun.runId,
      destDir: path.join(EVIDENCE_ROOT, 'scripted-web', 'retry'),
      goal: retryGoal,
      scenario: 'success-with-retry',
      extraMeta: {
        screenshots: ['05-success.png', '06-after-rerun-verify.png', '07-after-export-patch.png', '08-after-mark-done.png'],
        note: 'Run with two verification failures then success; 复跑验证/导出 patch/标记完成 clicked in UI.',
      },
    });
    const retryEventProxy = eventProxyTtfv(retryCopy.summary ? retryRun.events : []);
    ttfvRows.push({
      scenario: 'scripted-web: success-with-retry',
      kind: 'scripted-web',
      runId: retryRun.runId,
      t0SubmitClick: t0Retry,
      t1ResultVisible: t1Retry,
      ttfvWallMs: Date.parse(t1Retry) - Date.parse(t0Retry),
      ...retryEventProxy,
      note: 'T0/T1 measured from browser-automation action timestamps; event proxy from run.queued → verify.completed(ok)+workspace.changed.',
    });
    await server.stop();
    server = null;

    // ---------------- scenario 2: abnormal failure (VERIFICATION_FAILED) ----------------
    server = await startServer({ scriptFile: failScript, dataDir, label: 'fail' });
    ab(['open', server.url], { label: 'open UI (fail scenario)', timeout: 60_000 });
    abQuiet(['wait', '--text', '要完成什么？'], { timeout: 15_000 });
    const failGoal = 'Fix the failing test (unfixable demo)';
    fillForm({ goal: failGoal, dir: workDirs.fail.dir, verify: failVerify, scenario: 'fail' });
    const t0Fail = nowIso();
    ab(['click', '#primary-btn'], { label: 'click 开始 (submit task, fail scenario)', counted: true });
    abQuiet(['wait', '--text', '任务没有完成', '--timeout', '25000']);
    abQuiet(['wait', '--text', '验证没有通过', '--timeout', '25000']);
    const t1Fail = nowIso();
    screenshot('09-failed.png', { full: true, scenario: 'fail' });
    pageTexts.fail = {
      status: textOf('#run-status'),
      result: textOf('#result'),
      timeline: textOf('#timeline'),
    };
    const failRun = findRunByGoal(dataDir, failGoal);
    copyRunArtifacts({
      dataDir,
      runId: failRun.runId,
      destDir: path.join(EVIDENCE_ROOT, 'scripted-web', 'abnormal-failure'),
      goal: failGoal,
      scenario: 'abnormal-verification-failed',
      extraMeta: {
        screenshots: ['09-failed.png'],
        note: 'Unfixable / failing verification demo: 3 verify attempts, run.failed VERIFICATION_FAILED; UI shows 任务没有完成 + 验证没有通过 + 下一步, and does not display the model claim as a success.',
      },
    });
    ttfvRows.push({
      scenario: 'scripted-web: abnormal-failure (no success T1)',
      kind: 'scripted-web',
      runId: failRun.runId,
      t0SubmitClick: t0Fail,
      t1ResultVisible: t1Fail,
      ttfvWallMs: Date.parse(t1Fail) - Date.parse(t0Fail),
      ...eventProxyTtfv(failRun.events),
      note: 'T1 here = failure result visible (not a successful TTFV sample).',
    });
    await server.stop();
    server = null;

    // ---------------- scenario 3: cancel while running ----------------
    server = await startServer({ scriptFile: cancelScript, dataDir, label: 'cancel' });
    ab(['open', server.url], { label: 'open UI (cancel scenario)', timeout: 60_000 });
    abQuiet(['wait', '--text', '要完成什么？'], { timeout: 15_000 });
    const cancelGoal = 'Cancel me while running';
    fillForm({ goal: cancelGoal, dir: workDirs.cancel.dir, verify: passVerify, scenario: 'cancel' });
    const t0Cancel = nowIso();
    ab(['click', '#primary-btn'], { label: 'click 开始 (submit task, cancel scenario)', counted: true });
    abQuiet(['wait', '--text', '实现者 · 第 1 步', '--timeout', '15000']);
    screenshot('10-running-before-cancel.png', { scenario: 'cancel' });
    ab(['click', '#primary-btn'], { label: 'click 取消 (cancel running task)', counted: true });
    abQuiet(['wait', '--text', '已取消', '--timeout', '20000']);
    abQuiet(['wait', '--text', '任务已取消', '--timeout', '20000']);
    const t1Cancel = nowIso();
    screenshot('11-cancelled.png', { full: true, scenario: 'cancel' });
    pageTexts.cancel = {
      status: textOf('#run-status'),
      result: textOf('#result'),
      timeline: textOf('#timeline'),
    };
    const cancelRun = findRunByGoal(dataDir, cancelGoal);
    copyRunArtifacts({
      dataDir,
      runId: cancelRun.runId,
      destDir: path.join(EVIDENCE_ROOT, 'scripted-web', 'cancel'),
      goal: cancelGoal,
      scenario: 'cancel-while-running',
      extraMeta: { screenshots: ['10-running-before-cancel.png', '11-cancelled.png'], note: 'Cancelled via the single primary button while implementer step 1 was pending.' },
    });
    ttfvRows.push({
      scenario: 'scripted-web: cancel',
      kind: 'scripted-web',
      runId: cancelRun.runId,
      t0SubmitClick: t0Cancel,
      t1ResultVisible: t1Cancel,
      ttfvWallMs: Date.parse(t1Cancel) - Date.parse(t0Cancel),
      ...eventProxyTtfv(cancelRun.events),
      note: 'T1 = cancelled state visible (not a successful TTFV sample).',
    });

    // ---------------- scenario 4: history re-open (same server, shared dataDir) ----------------
    const historyButtonsText = textOf('#history');
    abQuiet(['eval', "document.getElementById('history').scrollIntoView({block:'start'})"], { allowFail: true });
    screenshot('12-history-list.png', { scenario: 'history' });
    const tHistory = nowIso();
    ab(['find', 'text', retryGoal, 'click'], { label: 'click history item (re-open success run)', counted: false });
    abQuiet(['wait', '--text', '完成，验证通过', '--timeout', '20000']);
    abQuiet(['wait', '--text', '改动的文件', '--timeout', '15000']);
    abQuiet(['wait', '--text', '之后的操作', '--timeout', '15000']);
    screenshot('13-history-reopen-success.png', { full: true, scenario: 'history' });
    pageTexts.historyReopen = {
      status: textOf('#run-status'),
      result: textOf('#result'),
      actions: textOf('#actions-box'),
      meta: textOf('#run-meta'),
    };
    ttfvRows.push({
      scenario: 'scripted-web: history re-open',
      kind: 'scripted-web-history',
      tAction: tHistory,
      note: 'Re-opened a previous run from the history list; events/result/actions reconstructed from disk via SSE.',
    });
    await server.stop();
    server = null;

    // ---------------- dedicated video recording pass (separate temp data dir) ----------------
    // Recording is kept out of the screenshot pass because full-page screenshots
    // taken while a screencast is active were glitchy on this Chrome build.
    try {
      const recDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-hero-web-rec-'));
      const recData = path.join(recDataRoot, 'data');
      fs.mkdirSync(recData, { recursive: true });
      const recParent = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-hero-web-rec-task-'));
      const recDir = path.join(recParent, 'task');
      fs.mkdirSync(recDir);
      fs.writeFileSync(
        path.join(recDir, 'verify.cjs'),
        "setTimeout(()=>{const fs=require('fs');const c=fs.existsSync('fix.txt')?fs.readFileSync('fix.txt','utf8'):'';if(c!=='final'){console.error('content is '+JSON.stringify(c));process.exit(1)}console.log('final ok');},1200);\n",
        'utf8',
      );
      const recServer = await startServer({ scriptFile: retryScript, dataDir: recData, label: 'record' });
      try {
        ab(['open', recServer.url], { label: 'open UI (video recording pass)', timeout: 60_000, actor: 'automation-browser-recording', counted: false });
        abQuiet(['wait', '--text', '要完成什么？'], { timeout: 15_000 });
        const webmPath = path.join(SCREENSHOT_ROOT, 'web-walkthrough.webm');
        if (fs.existsSync(webmPath)) fs.rmSync(webmPath);
        const rec = abQuiet(['record', 'start', webmPath, '--cursor', '--fps', '15'], { allowFail: true, timeout: 20_000 });
        recordings.webm = { started: rec.ok, path: webmPath };
        if (rec.ok) {
          fillForm({ goal: retryGoal, dir: recDir, verify: 'node verify.cjs', scenario: 'record-pass' });
          ab(['click', '#primary-btn'], {
            label: 'click 开始 (video recording pass)',
            counted: false,
            actor: 'automation-browser-recording',
          });
          abQuiet(['wait', '--text', '完成，验证通过', '--timeout', '30000']);
          await new Promise((resolve) => setTimeout(resolve, 600));
          const stop = abQuiet(['record', 'stop'], { allowFail: true, timeout: 20_000 });
          recordings.webm.stopped = stop.ok;
          recordings.webm.sizeBytes = fs.existsSync(webmPath) ? fs.statSync(webmPath).size : 0;
        }
      } finally {
        await recServer.stop();
        fs.rmSync(recParent, { recursive: true, force: true });
        fs.rmSync(recDataRoot, { recursive: true, force: true });
      }
    } catch (err) {
      recordings.error = err?.message ?? String(err);
    }

    // ---------------- write walkthrough evidence ----------------
    const outDir = path.join(EVIDENCE_ROOT, 'ui-walkthrough');
    writeJson(path.join(outDir, 'operations.json'), {
      generatedAt: nowIso(),
      session: SESSION,
      note:
        'Browser automation actions (agent-browser) against the local Web UI using the scripted provider. actor=automation-browser actions simulate a human user; scenario scripts/SSE/actions/server are background. countedForA6 follows qa-c1-acceptance §4 (submission = 1; cancel = 1; post-result actions do not count toward submission→result).',
      operations,
    });
    writeJson(path.join(outDir, 'ttfv.json'), { generatedAt: nowIso(), rows: ttfvRows });
    writeJson(path.join(outDir, 'page-texts.json'), pageTexts);
    writeJson(path.join(outDir, 'recording.json'), recordings);

    console.log('UI walkthrough complete');
    console.log(`  session: ${SESSION}`);
    for (const s of ['01-empty.png', '03-running-verifier-step.png', '04-running-retry-1of2.png', '05-success.png', '09-failed.png', '11-cancelled.png', '13-history-reopen-success.png']) {
      console.log(`  screenshot: ${path.join(SCREENSHOT_ROOT, s)} (${fs.existsSync(path.join(SCREENSHOT_ROOT, s)) ? fs.statSync(path.join(SCREENSHOT_ROOT, s)).size : 0} bytes)`);
    }
    console.log(`  recording: ${JSON.stringify(recordings)}`);
    console.log(`  ttfv rows: ${ttfvRows.length}`);
  } finally {
    if (server) await server.stop();
    abQuiet(['close'], { allowFail: true, timeout: 15_000 });
    for (const w of Object.values(workDirs)) fs.rmSync(w.parent, { recursive: true, force: true });
    fs.rmSync(tmpDataRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err?.stack ?? err);
  process.exitCode = 1;
});
