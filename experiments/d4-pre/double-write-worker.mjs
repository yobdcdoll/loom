/**
 * Helper process for boundary (b): one independent process starts a runTask
 * with a shared runId. With contract v0's exclusive run-directory lock, one
 * writer succeeds and the other is rejected with RUN_ID_CONFLICT.
 *
 * Args: <dataDir> <workDir> <runId> <writerId> <delayMs>
 */

import { runTask } from '../../src/runner.js';
import { createScriptedProvider } from '../../src/providers/scripted.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const [dataDir, workDir, runId, writerId = 'A', delayMs = '0'] = process.argv.slice(2);
  await sleep(Number(delayMs));

  try {
    const result = await runTask({
      goal: `double-write demo (writer ${writerId})`,
      verify: { command: `"${process.execPath}" -e "process.exit(0)"` },
      budget: { maxSteps: 5, maxMs: 20_000 },
      provider: createScriptedProvider([{ type: 'text', text: `writer-${writerId}`, delayMs: 150 }]),
      toolContext: { dir: workDir },
      dataDir,
      runId,
      origin: 'boundary-double-write',
    });
    process.stdout.write(
      `${JSON.stringify({ writerId, pid: process.pid, ok: true, status: result.summary.status, events: result.events.length })}\n`,
    );
  } catch (err) {
    process.stdout.write(
      `${JSON.stringify({ writerId, pid: process.pid, ok: false, errorCode: err?.code ?? null, message: err?.message ?? String(err) })}\n`,
    );
    process.exitCode = 1;
  }
}

main().catch((err) => {
  process.stderr.write(`${err?.stack ?? err}\n`);
  process.exitCode = 2;
});
