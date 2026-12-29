/**
 * Run orchestration entry point: creates a run directory under the local data
 * dir, appends run.queued, runs the single-agent loop, then derives the run
 * summary by replaying the written events.jsonl (so live result === replay).
 *
 * Local-process + embeddable by design: no network/browser assumptions; events
 * are exposed through a replaceable transport (see src/transport.js).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { EventLog, readEvents } from './events.js';
import { replayEvents } from './replay.js';
import { createTask, normalizeBudget } from './task.js';
import { runAgent } from './agent-loop.js';
import { createDefaultTools } from './tools/index.js';

export const DEFAULT_DATA_DIR = '.baton';

export function newRunId(now = () => Date.now()) {
  const stamp = new Date(now()).toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  return `run_${stamp}_${crypto.randomBytes(3).toString('hex')}`;
}

export function runLogPath({ dataDir = DEFAULT_DATA_DIR, runId }) {
  return path.resolve(dataDir, 'runs', runId, 'events.jsonl');
}

/**
 * @param {object} options
 * @param {string} [options.goal]
 * @param {object} [options.task]        explicit { goal, inputs, context }; overrides goal/inputs/context
 * @param {object} options.budget        { maxSteps?, maxMs?, maxTokens? }
 * @param {import('./llm.js').LlmProvider} options.provider
 * @param {string} [options.dataDir]     default '.baton' (resolved against cwd)
 * @param {string} [options.runId]
 * @param {Array}  [options.tools]       default [run_command, read_file, write_file, list_files]
 * @param {object} [options.toolContext] opaque context passed to tools (e.g. { dir })
 * @param {number} [options.toolTimeoutMs]
 * @param {AbortSignal} [options.signal]
 * @param {() => number} [options.now]
 * @param {{publish: (event: object) => void, close?: () => void, finish?: (summary: object) => void}} [options.transport]
 * @param {(event: object) => void} [options.onEvent]  convenience callback (ignored if transport given)
 */
export async function runTask({
  goal,
  task: taskInput,
  inputs,
  context,
  budget: budgetInput,
  provider,
  dataDir = DEFAULT_DATA_DIR,
  runId = newRunId(),
  tools,
  toolContext = {},
  toolTimeoutMs,
  signal,
  now = () => Date.now(),
  transport = null,
  onEvent = null,
} = {}) {
  if (!provider || typeof provider.complete !== 'function') {
    throw new TypeError('runTask requires an LlmProvider (an object with complete())');
  }
  if (transport !== null && (typeof transport !== 'object' || typeof transport.publish !== 'function')) {
    throw new TypeError('transport must be an object with publish(event)');
  }

  const task = createTask(taskInput ?? { goal, inputs, context });
  const budget = normalizeBudget(budgetInput ?? {});
  const logPath = runLogPath({ dataDir, runId });
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  if (fs.existsSync(logPath) && fs.statSync(logPath).size > 0) {
    throw new Error(`event log already exists and is not empty: ${logPath}`);
  }

  const publish = transport
    ? (event) => transport.publish(event)
    : typeof onEvent === 'function'
      ? onEvent
      : null;

  const log = new EventLog({ runId, filePath: logPath, clock: now, onEvent: publish });
  log.append('run.queued', { task, budget, provider: provider.name ?? 'unknown' });

  try {
    await runAgent({
      log,
      task,
      budget,
      provider,
      tools: tools ?? createDefaultTools(),
      toolContext,
      signal,
      toolTimeoutMs,
      now,
    });
  } catch (err) {
    // Defensive: an unexpected internal error must still close the run with a
    // unique terminal event if the log is still in a non-terminal state.
    if (log.state === 'queued' || log.state === 'running') {
      if (log.state === 'queued') log.append('run.started', {});
      log.append('run.failed', { step: null, error: { message: `internal error: ${err?.message ?? String(err)}` } });
    }
  }

  const events = readEvents(logPath);
  const summary = replayEvents(events);
  try {
    transport?.finish?.(summary);
  } catch {
    /* transport errors never fail the run */
  }
  return { runId, logPath, events, summary };
}
