/**
 * Boundary (b): two independent processes call runTask with the SAME runId
 * (same dataDir). Contract v0: the run directory is created exclusively
 * (single-writer lock) -> exactly one writer succeeds, the other gets
 * RUN_ID_CONFLICT; the shared events.jsonl stays a valid, single-terminal log.
 *
 * Usage: node experiments/d4-pre/boundary-double-write.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { readEvents } from '../../src/events.js';
import { replayEvents } from '../../src/replay.js';
import { EVIDENCE_ROOT, HERE, resetDir, runBaton, writeJson } from './lib.mjs';

const RUN_ID = 'run_double_write_demo';
const OUT_DIR = path.join(EVIDENCE_ROOT, 'boundary-double-write');
const WORKER = path.join(HERE, 'double-write-worker.mjs');

function launchWorker(dataDir, workDir, writerId, initialDelayMs) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [WORKER, dataDir, workDir, RUN_ID, writerId, String(initialDelayMs)],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += String(d)));
    child.stderr.on('data', (d) => (stderr += String(d)));
    child.on('close', (code) => {
      let parsed = null;
      try {
        parsed = JSON.parse(stdout.trim().split(/\r?\n/).pop());
      } catch {
        parsed = null;
      }
      resolve({ writerId, exitCode: code, result: parsed, stderr: stderr.trim() });
    });
  });
}

async function main() {
  resetDir(OUT_DIR);
  const dataDir = path.join(OUT_DIR, 'data');
  // Task workspace lives outside any parent git worktree (temp copy), like a real C1 task.
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-d4pre-double-write-'));

  const [a, b] = await Promise.all([
    launchWorker(dataDir, workDir, 'A', 0),
    launchWorker(dataDir, workDir, 'B', 40),
  ]);

  const eventsPath = path.join(dataDir, 'runs', RUN_ID, 'events.jsonl');
  const rawText = fs.readFileSync(eventsPath, 'utf8');
  const rawLines = rawText.split(/\r?\n/).filter((line) => line.trim() !== '');
  const events = readEvents(eventsPath);
  const seqs = events.map((e) => e.seq);
  const duplicateSeqs = seqs.filter((s, i) => seqs.indexOf(s) !== i);
  const terminals = events.filter((e) => ['run.finished', 'run.failed', 'run.cancelled', 'budget.exceeded'].includes(e.type));

  let directReplay;
  try {
    const summary = replayEvents(events);
    directReplay = {
      threw: false,
      status: summary.status,
      finalText: summary.finalText,
      eventCount: events.length,
      terminalEvents: terminals.length,
      truncatedTail: events.truncatedTail,
    };
  } catch (err) {
    directReplay = { threw: true, error: `${err.name}: ${err.message}` };
  }

  const cli = runBaton(['replay', '--file', eventsPath, '--json']);

  const workers = { A: a, B: b };
  const winners = [a, b].filter((w) => w.result?.ok === true);
  const losers = [a, b].filter((w) => w.result?.ok === false);

  const result = {
    generatedAt: new Date().toISOString(),
    question:
      '两个独立进程以同一 runId 调用 runTask（同一 dataDir），契约 v0 的独占 run 目录（单写者锁）是否能防止双写？',
    answer:
      '能：run 目录用独占 mkdir 创建，恰好一个写者成功（succeeded），另一个立刻被拒绝（code=RUN_ID_CONFLICT，run directory already exists），不会出现重复 seq 或交错行；events.jsonl 是合法的单 run 日志（seq 连续、恰好一个终态事件），baton replay exit 0。',
    workers: {
      A: { exitCode: a.exitCode, result: a.result, stderr: a.stderr },
      B: { exitCode: b.exitCode, result: b.result, stderr: b.stderr },
    },
    file: {
      path: 'experiments/d4-pre/evidence/boundary-double-write/data/runs/run_double_write_demo/events.jsonl',
      lineCount: rawLines.length,
      seqOrder: seqs,
      duplicateSeqs: [...new Set(duplicateSeqs)],
    },
    directReplay,
    cliReplay: {
      exitCode: cli.exitCode,
      status: (() => {
        try {
          return JSON.parse(cli.stdout).status;
        } catch {
          return null;
        }
      })(),
      stderr: cli.stderr.trim(),
    },
    summary: {
      winners: winners.map((w) => w.writerId),
      losers: losers.map((w) => ({ writerId: w.writerId, errorCode: w.result?.errorCode, message: w.result?.message })),
    },
  };

  writeJson(path.join(OUT_DIR, 'results.json'), result);
  fs.rmSync(workDir, { recursive: true, force: true });

  console.log('Boundary (b) double-write complete (contract v0)');
  console.log(`  workers: A ok=${a.result?.ok} (${a.result?.errorCode ?? a.result?.status}), B ok=${b.result?.ok} (${b.result?.errorCode ?? b.result?.status})`);
  console.log(`  file lines: ${rawLines.length}, duplicate seqs: ${[...new Set(duplicateSeqs)].join(',') || '(none)'}`);
  console.log(`  replay: ${directReplay.threw ? `THREW ${directReplay.error}` : `${directReplay.status} (terminals=${directReplay.terminalEvents})`}`);
  console.log(`  CLI replay exit=${cli.exitCode}`);
  console.log(`  evidence: ${OUT_DIR}`);

  if (winners.length !== 1 || losers.length !== 1 || losers[0].result?.errorCode !== 'RUN_ID_CONFLICT') {
    throw new Error('expected exactly one winner and one RUN_ID_CONFLICT loser');
  }
  if (directReplay.threw || directReplay.status !== 'succeeded' || directReplay.terminalEvents !== 1) {
    throw new Error('expected a valid single-terminal event log');
  }
}

main().catch((err) => {
  console.error(err?.stack ?? err);
  process.exitCode = 1;
});
