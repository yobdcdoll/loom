/**
 * Boundary (b): two independent processes append to the SAME run's
 * events.jsonl (same runId), interleaving writes.
 *
 * Expectation to observe: each writer keeps its own local seq counter 1..N,
 * but the shared file contains duplicate seqs in interleaved order; replay
 * rejects the whole file with a non-monotonic seq error.
 *
 * Usage: node experiments/d4-pre/boundary-double-write.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { readEvents } from '../../src/events.js';
import { replayEvents } from '../../src/replay.js';
import { EVIDENCE_ROOT, HERE, resetDir, runBaton, writeJson } from './lib.mjs';

const RUN_ID = 'run_double_write_demo';
const OUT_DIR = path.join(EVIDENCE_ROOT, 'boundary-double-write');
const WORKER = path.join(HERE, 'double-write-worker.mjs');

function launchWorker(filePath, writerId, initialDelayMs, stepDelayMs) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [WORKER, filePath, RUN_ID, writerId, String(initialDelayMs), String(stepDelayMs)],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += String(d)));
    child.stderr.on('data', (d) => (stderr += String(d)));
    child.on('close', (code) => {
      resolve({ writerId, exitCode: code, stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}

async function main() {
  resetDir(OUT_DIR);
  const runDir = path.join(OUT_DIR, 'runs', RUN_ID);
  fs.mkdirSync(runDir, { recursive: true });
  const eventsPath = path.join(runDir, 'events.jsonl');

  // Writer A appends at t=0,80,160,...; Writer B starts at t=40 and appends
  // at t=40,120,200,..., so their 6 legal events interleave line by line.
  const [a, b] = await Promise.all([
    launchWorker(eventsPath, 'A', 0, 80),
    launchWorker(eventsPath, 'B', 40, 80),
  ]);

  const rawText = fs.readFileSync(eventsPath, 'utf8');
  const rawLines = rawText.split(/\r?\n/).filter((line) => line.trim() !== '');
  const parsedLines = [];
  const malformed = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    try {
      const obj = JSON.parse(rawLines[i]);
      parsedLines.push({
        line: i + 1,
        seq: obj.seq,
        type: obj.type,
        writer: obj.type === 'run.queued' ? obj.payload?.task?.goal : obj.payload?.text ?? null,
      });
    } catch (err) {
      malformed.push({ line: i + 1, error: err.message, text: rawLines[i] });
    }
  }
  const seqs = parsedLines.map((l) => l.seq);
  const duplicateSeqs = seqs.filter((s, i) => seqs.indexOf(s) !== i);

  let directReplay;
  try {
    const events = readEvents(eventsPath);
    const summary = replayEvents(events);
    directReplay = { threw: false, status: summary.status, events: events.length };
  } catch (err) {
    directReplay = { threw: true, error: `${err.name}: ${err.message}` };
  }

  const cli = runBaton(['replay', '--file', eventsPath, '--json']);

  const result = {
    generatedAt: new Date().toISOString(),
    question:
      '两个进程同时向同一 run 目录 append（同一 events.jsonl、同一 runId），观察 seq 冲突/行交错/回放结果。',
    answer:
      '两个写者各自从 seq=1 递增且都“成功”写入（各自 EventLog 状态正常），但共享文件按写入时序交错，出现重复 seq（1,1,2,2,...,6,6），行本身大多仍是完整 JSON；回放/readEvents 直接抛 non-monotonic seq 错误，整条 run 不可回放。源码里 runTask 的 existsSync 检查与首次 append 之间是 TOCTOU 窗口，且 EventLog 没有独占创建/文件锁/seq 协调。',
    workers: { A: a, B: b },
    file: {
      path: 'experiments/d4-pre/evidence/boundary-double-write/runs/run_double_write_demo/events.jsonl',
      lineCount: rawLines.length,
      malformedLineCount: malformed.length,
      malformed,
      seqOrder: seqs,
      duplicateSeqs: [...new Set(duplicateSeqs)],
      lines: parsedLines,
    },
    directReplay,
    cliReplay: {
      exitCode: cli.exitCode,
      stdout: cli.stdout.trim(),
      stderr: cli.stderr.trim(),
    },
  };

  writeJson(path.join(OUT_DIR, 'results.json'), result);

  console.log('Boundary (b) double-write complete');
  console.log(`  workers: A exit=${a.exitCode}, B exit=${b.exitCode}`);
  console.log(`  file lines: ${rawLines.length}, malformed: ${malformed.length}`);
  console.log(`  seq order: ${seqs.join(',')}`);
  console.log(`  duplicate seqs: ${[...new Set(duplicateSeqs)].join(',') || '(none)'}`);
  console.log(`  direct replay: ${directReplay.threw ? `THREW ${directReplay.error}` : directReplay.status}`);
  console.log(`  CLI replay exit=${cli.exitCode}`);
  console.log(`  evidence: ${OUT_DIR}`);
}

main().catch((err) => {
  console.error(err?.stack ?? err);
  process.exitCode = 1;
});
