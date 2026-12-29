/**
 * Aggregate hero-flow evidence into experiments/hero-flow/evidence/summary.json
 * (machine-readable tables used by docs/architecture/hero-flow-evidence.md).
 *
 * Reads each evidence dir's events.jsonl + meta.json (does not modify them).
 * Usage: node experiments/hero-flow/analyze-hero-flow.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { readEvents } from '../../src/events.js';
import { replayEvents } from '../../src/replay.js';
import { ACTOR_HARNESS, EVIDENCE_ROOT, HERE, writeJson } from './lib.mjs';

function readJson(file) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

function eventTtfv(events) {
  const queuedAt = events.find((e) => e.type === 'run.queued')?.ts ?? null;
  const verifyOk = events.find((e) => e.type === 'verify.completed' && e.payload?.ok === true)?.ts ?? null;
  const wc = events.find((e) => e.type === 'workspace.changed')?.ts ?? null;
  const terminal = events.at(-1);
  const t1 = verifyOk && wc ? new Date(Math.max(Date.parse(verifyOk), Date.parse(wc))).toISOString() : null;
  return {
    t0QueuedEventTs: queuedAt,
    t1VerifyPassTs: verifyOk,
    t1WorkspaceChangedTs: wc,
    t1ProxyEventTs: t1,
    ttfvEventProxyMs: queuedAt && t1 ? Date.parse(t1) - Date.parse(queuedAt) : null,
    terminalType: terminal?.type ?? null,
    terminalTs: terminal?.ts ?? null,
  };
}

function summarizeDir(dir, kindLabel) {
  const eventsPath = path.join(dir, 'events.jsonl');
  if (!fs.existsSync(eventsPath)) return null;
  const events = readEvents(eventsPath);
  const summary = replayEvents(events);
  const meta = readJson(path.join(dir, 'meta.json'));
  const clean = readJson(path.join(dir, 'clean-replay', 'results.json'));
  return {
    evidenceDir: path.relative(HERE, dir).split(path.sep).join('/'),
    kind: meta?.kind ?? kindLabel,
    fixture: meta?.fixture ?? null,
    runId: summary.runId,
    status: summary.status,
    stopReason: summary.stopReason,
    verified: summary.verified,
    verifyAttempts: summary.verifyAttempts,
    handoffs: summary.handoffs,
    stepsStarted: summary.stepsStarted,
    llmCalls: summary.llmCalls,
    toolCalls: summary.toolCalls,
    toolFailures: summary.toolFailures,
    inputTokens: summary.inputTokens,
    outputTokens: summary.outputTokens,
    tokensUsed: summary.tokensUsed,
    durationMs: summary.durationMs,
    provider: summary.provider,
    error: summary.error,
    files: (summary.workspaceChanged?.files ?? []).map((f) => `${f.path}:${f.change}`),
    baselineHead: summary.workspace?.baselineHead ?? null,
    headAfter: summary.workspaceChanged?.headAfter ?? null,
    headUnchanged:
      summary.workspace != null && summary.workspaceChanged != null
        ? summary.workspace.baselineHead === summary.workspaceChanged.headAfter
        : null,
    patchSha256: summary.workspaceChanged?.patchSha256 ?? null,
    verifyCommand: summary.verifyCommand,
    baselineExitCode: meta?.baseline?.exitCode ?? null,
    cleanReplay: clean
      ? clean.applicable
        ? {
            ok: clean.ok,
            applyExitCode: clean.apply.exitCode,
            patchShaMatch: clean.patch.match,
            fileHashesMatch: clean.fileHashes.match,
            allPass: clean.allPass,
            runs: clean.runs.map((r) => r.exitCode),
          }
        : { applicable: false, reason: clean.reason }
      : null,
    ttfv: eventTtfv(events),
  };
}

function main() {
  const fixtures = ['py-slugify', 'py-duration', 'node-cart'].map((f) => summarizeDir(path.join(EVIDENCE_ROOT, f), 'real-llm')).filter(Boolean);
  const scriptedCli = summarizeDir(path.join(EVIDENCE_ROOT, 'scripted-cli'), 'scripted-demo');
  const webScenarios = ['retry', 'abnormal-failure', 'cancel']
    .map((s) => summarizeDir(path.join(EVIDENCE_ROOT, 'scripted-web', s), 'scripted-web'))
    .filter(Boolean);

  const walk = readJson(path.join(EVIDENCE_ROOT, 'ui-walkthrough', 'operations.json'));
  const ttfvUi = readJson(path.join(EVIDENCE_ROOT, 'ui-walkthrough', 'ttfv.json'));
  const pageTexts = readJson(path.join(EVIDENCE_ROOT, 'ui-walkthrough', 'page-texts.json'));
  const recording = readJson(path.join(EVIDENCE_ROOT, 'ui-walkthrough', 'recording.json'));

  const ops = walk?.operations ?? [];
  const counted = ops.filter((o) => o.countedForA6 === true);
  const byScenario = {};
  for (const o of counted) {
    const m = /\(([^)]+)\)/.exec(o.action + ' ' + (o.detail ?? ''));
    const scenario = /retry/.test(o.action) ? 'success-with-retry' : /fail/.test(o.action) ? 'abnormal-failure' : /cancel/.test(o.action) ? 'cancel' : 'other';
    byScenario[scenario] = (byScenario[scenario] ?? 0) + 1;
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    note: 'Aggregated from experiments/hero-flow/evidence/* (events replay). Real-LLM runs are single-shot; py-duration failed with budget_exceeded and was NOT rerun.',
    realLlm: fixtures,
    scriptedCli,
    scriptedWeb: webScenarios,
    uiWalkthrough: {
      operationCount: ops.length,
      countedOperations: counted.length,
      countedByScenario: byScenario,
      countedOperationsDetail: counted.map((o) => ({ t: o.t, action: o.action, actor: o.actor })),
      allOperations: ops.map((o) => ({ t: o.t, actor: o.actor, action: o.action, countedForA6: o.countedForA6, ok: o.ok })),
      ttfv: ttfvUi?.rows ?? [],
      recording: recording ?? null,
      pageTextChecks: pageTexts
        ? {
            retrySuccess: {
              status: pageTexts.retrySuccess?.status,
              hasVerifiedPass: /验证通过/.test(pageTexts.retrySuccess?.result ?? ''),
              hasChangedFile: /fix\.txt/.test(pageTexts.retrySuccess?.result ?? ''),
              hasRerunButton: /复跑验证/.test(pageTexts.retrySuccess?.result ?? ''),
            },
            fail: {
              status: pageTexts.fail?.status,
              hasTaskNotDone: /任务没有完成/.test(pageTexts.fail?.result ?? ''),
              hasVerificationNotPassed: /验证没有通过/.test(pageTexts.fail?.result ?? ''),
              hasNextStep: /下一步/.test(pageTexts.fail?.result ?? ''),
              leaksModelClaimAsSuccess: /I fixed it/i.test((pageTexts.fail?.result ?? '') + (pageTexts.fail?.timeline ?? '')),
            },
            cancel: {
              status: pageTexts.cancel?.status,
              hasCancelled: /已取消/.test(pageTexts.cancel?.result ?? ''),
              hasNextStep: /下一步/.test(pageTexts.cancel?.result ?? ''),
            },
            historyReopen: {
              status: pageTexts.historyReopen?.status,
              actions: (pageTexts.historyReopen?.actions ?? '').split('\n').filter(Boolean),
            },
          }
        : null,
    },
  };

  writeJson(path.join(EVIDENCE_ROOT, 'summary.json'), summary);
  console.log('Hero-flow summary written: experiments/hero-flow/evidence/summary.json');
  for (const r of fixtures) {
    console.log(
      `  real ${r.fixture}: status=${r.status} verifyAttempts=${r.verifyAttempts} handoffs=${r.handoffs} steps=${r.stepsStarted} tokens=${r.tokensUsed} durationMs=${r.durationMs} files=${r.files.join(',')} cleanReplay=${r.cleanReplay ? r.cleanReplay.ok : 'n/a'} ttfvProxyMs=${r.ttfv.ttfvEventProxyMs}`,
    );
  }
  if (scriptedCli) {
    console.log(`  scripted-cli: status=${scriptedCli.status} verifyAttempts=${scriptedCli.verifyAttempts} handoffs=${scriptedCli.handoffs} steps=${scriptedCli.stepsStarted}`);
  }
  for (const r of webScenarios) {
    console.log(`  scripted-web/${r.evidenceDir}: status=${r.status} verifyAttempts=${r.verifyAttempts} handoffs=${r.handoffs} steps=${r.stepsStarted} actions=${r.status}`);
  }
  console.log(`  UI operations: total=${ops.length} countedForA6=${counted.length} ${JSON.stringify(byScenario)}`);
  console.log(`  UI TTFV rows: ${ttfvUi?.rows?.length ?? 0}; recording=${JSON.stringify(recording?.webm ? { started: recording.webm.started, stopped: recording.webm.stopped, sizeBytes: recording.webm.sizeBytes } : null)}`);
}

main();
