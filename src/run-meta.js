/**
 * Per-run meta.json (environment / model / budget / tokens / steps / verify
 * counts / cost estimate). Never contains credentials.
 *
 * Environment probes (OS, Node, Python, git) are best effort and cached per
 * process; a missing tool records null and never fails the run.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

let cachedEnv = null;

function probeVersion(command, args) {
  try {
    const res = spawnSync(command, args, { encoding: 'utf8', timeout: 3000, windowsHide: true });
    if (res.error) return null;
    const out = `${res.stdout ?? ''}${res.stderr ?? ''}`.trim();
    if (!out) return null;
    return out.split(/\r?\n/)[0].trim() || null;
  } catch {
    return null;
  }
}

/** Best-effort environment versions (cached per process). */
export function collectEnvironment({ refresh = false } = {}) {
  if (cachedEnv && !refresh) return { ...cachedEnv };
  cachedEnv = {
    platform: process.platform,
    osRelease: os.release(),
    arch: process.arch,
    node: process.version,
    python: probeVersion('python', ['--version']),
    git: probeVersion('git', ['--version']),
  };
  return { ...cachedEnv };
}

export function buildRunMeta({
  summary,
  provider,
  task,
  budget,
  environment,
  estimatedCost,
  artifacts = {},
}) {
  const env = environment ?? collectEnvironment();
  return {
    schema: 1,
    generatedAt: new Date().toISOString(),
    runId: summary.runId,
    status: summary.status,
    stopReason: summary.stopReason,
    origin: summary.origin,
    parentRunId: summary.parentRunId ?? null,
    provider: provider ?? summary.provider ?? { name: 'unknown', model: 'unknown' },
    task: {
      goal: task?.goal ?? summary.goal,
      verifyCommand: summary.verifyCommand,
      roles: summary.roles,
    },
    budget: budget ?? summary.budget,
    timestamps: {
      queuedAt: summary.queuedAt,
      startedAt: summary.startedAt,
      endedAt: summary.endedAt,
      durationMs: summary.durationMs,
      clockAnomaly: summary.clockAnomaly,
    },
    result: {
      status: summary.status,
      verified: summary.verified,
      verifyAttempts: summary.verifyAttempts,
      error: summary.error,
      finalText: summary.finalText,
    },
    metrics: {
      stepsStarted: summary.stepsStarted,
      stepsCompleted: summary.stepsCompleted,
      llmCalls: summary.llmCalls,
      toolCalls: summary.toolCalls,
      toolFailures: summary.toolFailures,
      handoffs: summary.handoffs,
      verifyAttempts: summary.verifyAttempts,
      verified: summary.verified,
      inputTokens: summary.inputTokens,
      outputTokens: summary.outputTokens,
      tokensUsed: summary.tokensUsed,
    },
    baseline: summary.baseline ?? null,
    verifyTestCounts: summary.verifyTestCounts ?? null,
    estimatedCost: estimatedCost ?? null,
    environment: {
      collectedAt: new Date().toISOString(),
      platform: env.platform,
      osRelease: env.osRelease,
      arch: env.arch,
      node: env.node,
      python: env.python,
      git: env.git,
    },
    artifacts,
  };
}

export function writeRunMeta({ runDir, meta }) {
  const metaPath = path.join(runDir, 'meta.json');
  fs.writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  return metaPath;
}
