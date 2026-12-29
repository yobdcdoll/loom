/**
 * Helper process for boundary (b): one independent EventLog writer process
 * appending a legal 6-event run to a shared events.jsonl path.
 *
 * Args: <eventsFilePath> <runId> <writerId> <initialDelayMs> <stepDelayMs>
 */

import { EventLog } from '../../src/events.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const [filePath, runId, writerId, initialDelayMs = '0', stepDelayMs = '80'] = process.argv.slice(2);
  const stepDelay = Number(stepDelayMs);
  await sleep(Number(initialDelayMs));

  // Deliberately does NOT read/adopt the existing file: same as a second
  // process opening a new run log for a runId that already has a writer.
  const log = new EventLog({ runId, filePath });
  log.append('run.queued', {
    task: { goal: `double-write demo (writer ${writerId})`, inputs: [], context: {} },
    budget: { maxSteps: 20, maxMs: 600000, maxTokens: null },
    provider: 'scripted',
  });
  await sleep(stepDelay);
  log.append('run.started', {});
  await sleep(stepDelay);
  log.append('step.started', { step: 1 });
  await sleep(stepDelay);
  log.append('llm.responded', {
    step: 1,
    text: `writer-${writerId}`,
    toolCall: null,
    usage: { totalTokens: 1 },
  });
  await sleep(stepDelay);
  log.append('step.finished', { step: 1, outcome: 'final' });
  await sleep(stepDelay);
  log.append('run.finished', { finalText: `writer-${writerId} done` });

  process.stdout.write(
    `${JSON.stringify({ writerId, pid: process.pid, ownSeqs: log.events.map((e) => e.seq), ownState: log.state })}\n`,
  );
}

main().catch((err) => {
  process.stderr.write(`${err?.stack ?? err}\n`);
  process.exitCode = 1;
});
