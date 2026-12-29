/**
 * Verifier strategy interface (D7-D9 role model).
 *
 * A verifier is a deterministic strategy that decides whether a candidate
 * result satisfies `task.verify`. The default (C1) strategy is
 * `createCommandVerifier()`: it runs `task.verify.command` in the task
 * directory via the same confined command executor as run_command (timeout,
 * abort, deny-list, workspace guard apply) and yields a verify.completed
 * result — no extra LLM call is made.
 *
 * Replaceable default: pass `runTask({ verifier })` where verifier is
 *   { name?: string, execute(ctx) -> Promise<{ ok, exitCode, stdout, stderr,
 *     truncated, timedOut, aborted, durationMs, command?, error? }> }
 * with ctx = { command, task, toolContext, signal, timeoutMs, step, attempt }.
 * `execute` MUST resolve after signal abort / timeout (same contract as tools).
 * The agent loop normalizes the result and emits verify.completed with
 * `actor = roles.verifier`; the verifier never decides terminal events itself.
 */

import { createRunCommandTool } from './tools/run-command.js';

export function createCommandVerifier() {
  const tool = createRunCommandTool();
  return {
    name: 'command',
    async execute({ command, toolContext = {}, signal, timeoutMs, task, step }) {
      const result = await tool.execute({ command }, { ...toolContext, signal, timeoutMs, task, step });
      return { ...result, command };
    },
  };
}
