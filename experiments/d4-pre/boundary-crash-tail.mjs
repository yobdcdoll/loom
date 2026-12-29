/**
 * Boundary (a): half-line crash tail.
 *
 * Simulates a process killed while writing the last JSONL line:
 *   - clean-running.jsonl: valid events ending mid-run (line boundary, no terminal)
 *   - torn-tail.jsonl:     same prefix + a truncated JSON line without newline
 *   - complete.jsonl:      a full succeeded run (control)
 *   - complete-torn-tail.jsonl: full run + truncated trailing line
 *
 * Reads each via readEvents() and `baton replay --file ... --json`.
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
    provider: 'scripted',
  });
  log.append('run.started', {});
  log.append('step.started', { step: 1 });
  log.append('llm.responded', {
    step: 1,
    text: 'working...',
    toolCall: null,
    usage: { totalTokens: 5 },
  });
  return log;
}

function buildComplete(filePath) {
  const log = buildPrefix(filePath);
  log.append('step.finished', { step: 1, outcome: 'final' });
  log.append('run.finished', { finalText: 'done' });
  return log;
}

const TORN_TAIL =
  `{"seq":5,"ts":"2026-12-29T10:00:00.400Z","runId":"${RUN_ID}","type":"tool.result","payload":{"step":2,"ok":tr`;

function probe(name, filePath) {
  let directRead;
  try {
    const events = readEvents(filePath);
    directRead = { threw: false, events: events.length };
  } catch (err) {
    directRead = { threw: true, error: `${err.name}: ${err.message}` };
  }

  let directReplay;
  try {
    const events = readEvents(filePath);
    const summary = replayEvents(events);
    directReplay = {
      threw: false,
      status: summary.status,
      stopReason: summary.stopReason,
      startedAt: summary.startedAt,
      endedAt: summary.endedAt,
      durationMs: summary.durationMs,
    };
  } catch (err) {
    directReplay = { threw: true, error: `${err.name}: ${err.message}` };
  }

  const cli = runBaton(['replay', '--file', filePath, '--json']);
  return {
    name,
    file: path.basename(filePath),
    directRead,
    directReplay,
    cliReplay: {
      exitCode: cli.exitCode,
      stdout: cli.stdout.trim(),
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
      '在 events.jsonl 末尾追加一个无换行/截断的半行 JSON（模拟 kill 时撕裂），baton replay / readEvents 是抛错、丢整条 run 还是能读到 running？',
    answer:
      '撕裂半行会抛错：readEvents() 对任何坏行零容忍，baton replay 以 exit 2 退出；整条 run（包括前面合法的 running 事件或已完成的终态事件）都无法回放，不是“读到 running”。只有截断发生在行边界（clean-running.jsonl）时才能 replay 得到 status=running（stopReason=null, endedAt=null, durationMs=null）。',
    detail: {
      cleanRunning: {
        cliExitCode: results[0].cliReplay.exitCode,
        status: results[0].directReplay.status,
        stopReason: results[0].directReplay.stopReason,
        endedAt: results[0].directReplay.endedAt,
        durationMs: results[0].directReplay.durationMs,
      },
      tornMidRun: {
        cliExitCode: results[1].cliReplay.exitCode,
        readEventsError: results[1].directRead.error,
      },
      completeControl: {
        cliExitCode: results[2].cliReplay.exitCode,
        status: results[2].directReplay.status,
      },
      tornAfterTerminal: {
        cliExitCode: results[3].cliReplay.exitCode,
        readEventsError: results[3].directRead.error,
      },
    },
    tornTailFragment: TORN_TAIL,
  };

  writeJson(path.join(OUT_DIR, 'results.json'), { generatedAt: new Date().toISOString(), observations, results });

  console.log('Boundary (a) crash-tail complete');
  for (const r of results) {
    console.log(
      `  ${r.name.padEnd(26)} cliExit=${r.cliReplay.exitCode} directRead=${r.directRead.threw ? 'THREW' : `ok(${r.directRead.events})`} replay=${r.directReplay.threw ? 'THREW' : r.directReplay.status}`,
    );
  }
  console.log(`  evidence: ${OUT_DIR}`);
}

main().catch((err) => {
  console.error(err?.stack ?? err);
  process.exitCode = 1;
});
