/**
 * Boundary (c): wall-clock rollback (NTP step backward).
 *
 * Runs a real kernel runTask with an injected `now()` clock that steps
 * backwards mid-run (simulating NTP/clock rollback), then replays the written
 * events.jsonl with replayEvents() and `baton replay`.
 *
 * Usage: node experiments/d4-pre/boundary-clock-rollback.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readEvents } from '../../src/events.js';
import { replayEvents } from '../../src/replay.js';
import { runTask } from '../../src/runner.js';
import { createScriptedProvider } from '../../src/providers/scripted.js';
import { EVIDENCE_ROOT, resetDir, runBaton, writeJson } from './lib.mjs';

const OUT_DIR = path.join(EVIDENCE_ROOT, 'boundary-clock-rollback');

async function main() {
  resetDir(OUT_DIR);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-d4pre-clock-'));
  const dataDir = path.join(tmpRoot, 'data');
  const workDir = path.join(tmpRoot, 'work');
  fs.mkdirSync(workDir, { recursive: true });

  const base = Date.UTC(2026, 11, 29, 10, 0, 0);
  let calls = 0;
  const now = () => {
    const n = calls;
    calls += 1;
    if (n < 8) return base + n * 10;
    // Clock jumps backwards 30 seconds after the first tool result.
    return base - 30_000 + (n - 8) * 10;
  };

  const provider = createScriptedProvider([
    { type: 'tool_call', name: 'run_command', arguments: { command: 'echo clock-rollback' } },
    { type: 'text', text: 'done' },
  ]);

  const result = await runTask({
    goal: 'clock rollback boundary demo',
    inputs: [workDir],
    budget: { maxSteps: 10, maxMs: 600000 },
    provider,
    dataDir,
    runId: 'run_clock_rollback_demo',
    toolContext: { dir: workDir },
    now,
  });

  const eventsPath = path.join(OUT_DIR, 'events.jsonl');
  fs.copyFileSync(result.logPath, eventsPath);

  const events = readEvents(eventsPath);
  const replayed = replayEvents(events);
  const tsValues = events.map((e) => ({ seq: e.seq, ts: e.ts, ms: Date.parse(e.ts), type: e.type }));
  const backwardsSteps = [];
  for (let i = 1; i < tsValues.length; i += 1) {
    if (tsValues[i].ms < tsValues[i - 1].ms) {
      backwardsSteps.push({
        fromSeq: tsValues[i - 1].seq,
        fromTs: tsValues[i - 1].ts,
        fromType: tsValues[i - 1].type,
        toSeq: tsValues[i].seq,
        toTs: tsValues[i].ts,
        toType: tsValues[i].type,
        deltaMs: tsValues[i].ms - tsValues[i - 1].ms,
      });
    }
  }

  const cli = runBaton(['replay', '--file', eventsPath, '--json']);

  const output = {
    generatedAt: new Date().toISOString(),
    question: '构造 ts 倒退的事件日志（或模拟时钟回拨），看 replay 摘要的 durationMs / 顺序是否异常。',
    answer:
      'replay 不校验 ts 单调性，也不按 ts 排序：事件仍按文件/seq 顺序处理，回放 exit=0 且 status=succeeded。但 durationMs = 终态 ts - run.started ts 变成负值；startedAt 晚于 endedAt；摘要里没有任何告警/夹零。消费者若按 ts 展示时间线或计算耗时会出现负时长/乱序。',
    clock: {
      baseIso: new Date(base).toISOString(),
      rollbackAfterCalls: 8,
      rollbackOffsetMs: -30_000,
      totalNowCalls: calls,
    },
    events: {
      path: 'experiments/d4-pre/evidence/boundary-clock-rollback/events.jsonl',
      count: events.length,
      tsSequence: tsValues,
      backwardsSteps,
      seqOrderOk: events.every((e, i) => e.seq === i + 1),
    },
    directReplay: {
      status: replayed.status,
      stopReason: replayed.stopReason,
      startedAt: replayed.startedAt,
      endedAt: replayed.endedAt,
      durationMs: replayed.durationMs,
      durationIsNegative: replayed.durationMs < 0,
      endedBeforeStarted: Date.parse(replayed.endedAt) < Date.parse(replayed.startedAt),
    },
    cliReplay: {
      exitCode: cli.exitCode,
      stdout: cli.stdout.trim(),
      stderr: cli.stderr.trim(),
    },
  };

  writeJson(path.join(OUT_DIR, 'results.json'), output);
  fs.rmSync(tmpRoot, { recursive: true, force: true });

  console.log('Boundary (c) clock-rollback complete');
  console.log(`  events: ${events.length}, seqOrderOk: ${output.events.seqOrderOk}`);
  console.log(`  backwards ts steps: ${backwardsSteps.length}`);
  console.log(`  startedAt: ${replayed.startedAt}`);
  console.log(`  endedAt:   ${replayed.endedAt}`);
  console.log(`  durationMs: ${replayed.durationMs}`);
  console.log(`  CLI replay exit=${cli.exitCode} status=${replayed.status}`);
  console.log(`  evidence: ${OUT_DIR}`);
}

main().catch((err) => {
  console.error(err?.stack ?? err);
  process.exitCode = 1;
});
