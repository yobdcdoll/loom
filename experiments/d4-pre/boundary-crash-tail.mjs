/**
 * Boundary (a): half-line crash tail (contract v0 behavior).
 *
 * Simulates a process killed while writing the last JSONL line:
 *   - clean-running.jsonl:        valid events ending mid-run (no terminal)
 *   - torn-tail.jsonl:            same prefix + a truncated JSON line without newline
 *   - complete.jsonl:             a full succeeded run (control)
 *   - complete-torn-tail.jsonl:   full run + truncated trailing line
 *
 * Contract v0: readEvents tolerates ONLY a torn last line (no trailing
 * newline) and reports `truncatedTail: true`; mid-file bad lines still throw;
 * logs without a terminal event replay as status "incomplete".
 *
 * Usage: node experiments/d4-pre/boundary-crash-tail.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { EventLog, readEvents } from '../../src/events.js';
import { replayEvents } from '../../src/replay.js';
import { EVIDENCE_ROOT, resetDir, runBaton, writeJson } from './lib.mjs';

const RUN_ID = 'run_crash_tail_demo';
const OUT_DIR = path.join(EVIDENCE_ROOT, 'boundary-crash-tail');

function makeClock(isoBase) {
  const base = Date.parse(isoBase);
  let i = 0;
  return () => {
    const value = base + i * 100;
    i += 1;
    return value;
  };
}

function buildPrefix(filePath) {
  const log = new EventLog({ runId: RUN_ID, filePath, clock: makeClock('2026-12-29T10:00:00.000Z') });
  log.append('run.queued', {
    task: { goal: 'crash tail demo', inputs: [], context: {} },
    budget: { maxSteps: 20, maxMs: 600000, maxTokens: null },
    provider: { name: 'scripted', model: 'scripted' },
    workspace: { dir: OUT_DIR, baselineHead: null },
    parentRunId: null,
    origin: 'boundary',
  });
  log.append('run.started', {});
  log.append('step.started', { step: 1, actor: 'main' });
  log.append('llm.responded', {
    step: 1,
    actor: 'main',
    text: 'working...',
    toolCall: null,
    usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
  });
  return log;
}

function buildComplete(filePath) {
  const log = buildPrefix(filePath);
  log.append('step.finished', { step: 1, actor: 'main', outcome: 'final' });
  log.append('workspace.changed', { files: [], patchSha256: '0'.repeat(64), headBefore: null, headAfter: null });
  log.append('run.finished', { finalText: 'done' });
  return log;
}

const TORN_TAIL =
  `{"v":1,"seq":5,"ts":"2026-12-29T10:00:00.400Z","runId":"${RUN_ID}","type":"tool.result","payload":{"step":2,"ok":tr`;

function probe(name, filePath) {
  let directRead;
  let directReplay;
  try {
    const events = readEvents(filePath);
    directRead = { threw: false, events: events.length, truncatedTail: events.truncatedTail };
    try {
      const summary = replayEvents(events);
      directReplay = {
        threw: false,
        status: summary.status,
        lastState: summary.lastState,
        stopReason: summary.stopReason,
        durationMs: summary.durationMs,
      };
    } catch (err) {
      directReplay = { threw: true, error: `${err.name}: ${err.message}` };
    }
  } catch (err) {
    directRead = { threw: true, error: `${err.name}: ${err.message}` };
    directReplay = { threw: true, error: `${err.name}: ${err.message}` };
  }

  const cli = runBaton(['replay', '--file', filePath, '--json']);
  let cliSummary = null;
  try {
    cliSummary = JSON.parse(cli.stdout);
  } catch {
    cliSummary = null;
  }
  return {
    name,
    file: path.basename(filePath),
    directRead,
    directReplay,
    cliReplay: {
      exitCode: cli.exitCode,
      status: cliSummary ? cliSummary.status : null,
      lastState: cliSummary ? cliSummary.lastState : null,
      stderr: cli.stderr.trim(),
    },
  };
}

async function main() {
  resetDir(OUT_DIR);

  const cleanPath = path.join(OUT_DIR, 'clean-running.jsonl');
  const tornPath = path.join(OUT_DIR, 'torn-tail.jsonl');
  const completePath = path.join(OUT_DIR, 'complete.jsonl');
  const completeTornPath = path.join(OUT_DIR, 'complete-torn-tail.jsonl');

  buildPrefix(cleanPath);
  const cleanText = fs.readFileSync(cleanPath, 'utf8');
  fs.writeFileSync(tornPath, `${cleanText}${TORN_TAIL}`, 'utf8');

  buildComplete(completePath);
  const completeText = fs.readFileSync(completePath, 'utf8');
  fs.writeFileSync(completeTornPath, `${completeText}${TORN_TAIL}`, 'utf8');

  const results = [
    probe('clean-running-prefix', cleanPath),
    probe('torn-tail-mid-run', tornPath),
    probe('complete-control', completePath),
    probe('torn-tail-after-terminal', completeTornPath),
  ];

  const observations = {
    question:
      '在 events.jsonl 末尾追加无换行/截断的半行 JSON（模拟 kill 时撕裂），readEvents / replay / baton replay 的行为？',
    answer:
      '契约 v0：readEvents 仅容忍文件末尾无换行的半行，丢弃该半行并标记 truncatedTail=true，其余事件正常返回；baton replay 以 exit 0 回放。mid-run 前缀回放为 status=incomplete / lastState=running；完整终态 run + 撕裂尾回放仍为 succeeded。中间坏行或带换行的坏行仍抛错（exit 2）。',
    detail: {
      cleanRunning: {
        cliExitCode: results[0].cliReplay.exitCode,
        status: results[0].directReplay.status,
        lastState: results[0].directReplay.lastState,
        truncatedTail: results[0].directRead.truncatedTail,
      },
      tornMidRun: {
        cliExitCode: results[1].cliReplay.exitCode,
        truncatedTail: results[1].directRead.truncatedTail,
        status: results[1].directReplay.status,
        lastState: results[1].directReplay.lastState,
      },
      completeControl: {
        cliExitCode: results[2].cliReplay.exitCode,
        status: results[2].directReplay.status,
      },
      tornAfterTerminal: {
        cliExitCode: results[3].cliReplay.exitCode,
        truncatedTail: results[3].directRead.truncatedTail,
        status: results[3].directReplay.status,
      },
    },
    tornTailFragment: TORN_TAIL,
  };

  writeJson(path.join(OUT_DIR, 'results.json'), { generatedAt: new Date().toISOString(), observations, results });

  console.log('Boundary (a) crash-tail complete (contract v0)');
  for (const r of results) {
    console.log(
      `  ${r.name.padEnd(26)} cliExit=${r.cliReplay.exitCode} truncatedTail=${r.directRead.truncatedTail} status=${r.directReplay.status ?? 'THREW'} lastState=${r.directReplay.lastState ?? '-'}`,
    );
  }
  console.log(`  evidence: ${OUT_DIR}`);
}

main().catch((err) => {
  console.error(err?.stack ?? err);
  process.exitCode = 1;
});
