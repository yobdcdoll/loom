/**
 * Offline scripted C1 hero-flow demo (CLI) with evidence.
 *
 * Runs the CLI with the deterministic scripted provider on a temp copy of
 * repo fixtures/py-slugify: partial implementation -> verifier fails -> retry
 * (implementer/verifier handoff) -> complete implementation -> verifier passes.
 * Then harness post-terminal actions (verify_rerun x2, export_patch,
 * accept_diff, mark_done), snapshot, clean replay, meta.
 *
 * Evidence: experiments/hero-flow/evidence/scripted-cli/
 * Usage: node experiments/hero-flow/run-scripted-cli.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ACTOR_HARNESS,
  EVIDENCE_ROOT,
  FIXTURES,
  REPO_ROOT,
  buildSnapshot,
  captureBaselineEvidence,
  cleanPythonEnv,
  environmentSummary,
  estimatedCostInfo,
  initGitBaseline,
  makeRunTempRoot,
  parseJsonFromStdout,
  resetDir,
  runBaton,
  runCleanReplayForRun,
  runHarnessActions,
  writeJson,
  writeText,
} from './lib.mjs';

const WRONG_IMPL = `"""URL-friendly slug generation.

See README.md for the full specification.
"""


def slugify(text: str) -> str:
    """Return a lowercase, hyphen-separated ASCII slug for *text*."""
    return text.lower().replace(" ", "-").replace("_", "-")
`;

const CORRECT_IMPL = `"""URL-friendly slug generation.

See README.md for the full specification.
"""

import re


def slugify(text: str) -> str:
    """Return a lowercase, hyphen-separated ASCII slug for *text*."""
    text = text.lower()
    text = re.sub(r"[\\s_]+", "-", text)
    text = re.sub(r"[^a-z0-9-]", "", text)
    text = re.sub(r"-+", "-", text)
    return text.strip("-")
`;

async function main() {
  const name = 'py-slugify';
  const cfg = FIXTURES[name];
  const evDir = resetDir(path.join(EVIDENCE_ROOT, 'scripted-cli'));
  const env = cleanPythonEnv();
  const { tmpRoot, workspace, dataDir } = makeRunTempRoot(name, 'baton-hero-scripted-');

  try {
    initGitBaseline(workspace, env);
    const baseline = captureBaselineEvidence({ evDir, cfg, workspace, env });
    fs.mkdirSync(dataDir, { recursive: true });

    const script = [
      {
        type: 'tool_call',
        name: 'write_file',
        arguments: { path: 'slugify.py', content: WRONG_IMPL },
        text: 'Round 1: write a partial implementation of slugify() to slugify.py.',
      },
      { type: 'text', text: 'I implemented slugify(); the task is done.' },
      {
        type: 'tool_call',
        name: 'write_file',
        arguments: { path: 'slugify.py', content: CORRECT_IMPL },
        text: 'The verification failed; writing the complete implementation of slugify().',
      },
      { type: 'text', text: 'Implemented slugify(); ready for verification.' },
    ];
    const scriptPath = writeJson(path.join(evDir, 'script.json'), script);

    const cliArgs = [
      'run',
      '--goal',
      cfg.goal,
      '--dir',
      workspace,
      '--provider',
      'scripted',
      '--script',
      scriptPath,
      '--verify-cmd',
      cfg.verifyCommand,
      '--verify-retries',
      '2',
      '--max-steps',
      '10',
      '--max-ms',
      '120000',
      '--origin',
      'hero-flow-scripted-cli',
      '--data-dir',
      dataDir,
      '--json',
    ];
    const cliRun = runBaton(cliArgs, { cwd: REPO_ROOT, env, timeout: 120000 });
    writeText(
      path.join(evDir, 'cli-run.txt'),
      [
        `command: "${process.execPath}" ${cliArgs.map((a) => JSON.stringify(a)).join(' ')}`,
        `exitCode: ${cliRun.exitCode}`,
        `durationMs: ${cliRun.durationMs}`,
        '--- stdout ---',
        cliRun.stdout,
        '--- stderr ---',
        cliRun.stderr,
        '',
      ].join('\n'),
    );
    const parsed = parseJsonFromStdout(cliRun.stdout);
    if (!parsed.ok) throw new Error(`CLI did not emit JSON: ${parsed.error}\n${cliRun.stdout}\n${cliRun.stderr}`);
    const result = parsed.value;
    const { summary, runId } = result;
    const runDir = path.dirname(result.logPath);
    fs.copyFileSync(result.logPath, path.join(evDir, 'events.jsonl'));
    const patchSrc = path.join(runDir, 'workspace.patch');
    const patchDst = path.join(evDir, 'workspace.patch');
    if (fs.existsSync(patchSrc)) fs.copyFileSync(patchSrc, patchDst);

    const actionResults = await runHarnessActions({ runId, dataDir, evDir, env });

    const snap = buildSnapshot(workspace, env);
    writeJson(path.join(evDir, 'snapshot.json'), snap.snapshot);
    writeText(path.join(evDir, 'workspace.diff'), snap.diffText);

    const cleanReplay = runCleanReplayForRun({
      evDir,
      cfg,
      workspaceChanged: summary.workspaceChanged,
      patchPath: fs.existsSync(patchDst) ? patchDst : null,
      env,
      snapshotPath: path.join(evDir, 'snapshot.json'),
    });

    const files = summary.workspaceChanged?.files ?? [];
    const onlyAllowed = files.length === 1 && files[0].path === cfg.allowedFile;
    const headUnchanged =
      summary.workspace != null &&
      summary.workspaceChanged != null &&
      summary.workspace.baselineHead === summary.workspaceChanged.headAfter;

    const meta = {
      generatedAt: new Date().toISOString(),
      kind: 'scripted-demo',
      fixture: name,
      allowedFile: cfg.allowedFile,
      goal: cfg.goal,
      verifyCommand: cfg.verifyCommand,
      verifyRetryBudget: summary.maxVerifyRetries,
      provider: summary.provider,
      runId,
      origin: summary.origin,
      result: {
        status: summary.status,
        stopReason: summary.stopReason,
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
        verifyAttempts: summary.verifyAttempts,
        verified: summary.verified,
        handoffs: summary.handoffs,
        roles: summary.roles,
        inputTokens: summary.inputTokens,
        outputTokens: summary.outputTokens,
        tokensUsed: summary.tokensUsed,
        durationMs: summary.durationMs,
      },
      estimatedCost: estimatedCostInfo(),
      workspace: {
        baselineHead: summary.workspace?.baselineHead ?? null,
        headBefore: summary.workspaceChanged?.headBefore ?? null,
        headAfter: summary.workspaceChanged?.headAfter ?? null,
        headUnchanged,
        files,
        patchSha256: summary.workspaceChanged?.patchSha256 ?? null,
        onlyAllowedFileChanged: onlyAllowed,
      },
      baseline: { command: cfg.verifyCommand, exitCode: baseline.baselineRun.exitCode, expectedExitCode: 1 },
      actions: {
        note: 'Harness-invoked post-terminal actions (actor=hero-flow-harness); not human operations.',
        actor: ACTOR_HARNESS,
        records: actionResults.map((a) => ({ type: a.type, ok: a.ok, seq: a.record?.seq ?? null, payloadOk: a.record?.payload?.ok ?? null, payloadExitCode: a.record?.payload?.exitCode ?? null })),
      },
      cleanReplay,
      environment: environmentSummary(name),
      cli: { exitCode: cliRun.exitCode, durationMs: cliRun.durationMs },
      artifacts: {
        baselineRed: 'baseline-red.txt',
        baselineSnapshot: 'baseline-snapshot.json',
        script: 'script.json',
        events: 'events.jsonl',
        actions: 'actions.jsonl',
        actionsRun: 'actions-run.json',
        patch: 'workspace.patch',
        snapshot: 'snapshot.json',
        workspaceDiff: 'workspace.diff',
        cleanReplay: 'clean-replay/results.json',
        cleanReplayRuns: 'clean-replay/verify-runs.txt',
        cliRun: 'cli-run.txt',
        meta: 'meta.json',
      },
    };
    writeJson(path.join(evDir, 'meta.json'), meta);

    console.log('Scripted CLI hero-flow demo complete');
    console.log(`  runId:      ${runId}`);
    console.log(`  status:     ${summary.status} (verified=${summary.verified}, verifyAttempts=${summary.verifyAttempts}, handoffs=${summary.handoffs})`);
    console.log(`  steps:      ${summary.stepsStarted} | llmCalls=${summary.llmCalls} toolCalls=${summary.toolCalls}`);
    console.log(`  files:      ${files.map((f) => `${f.path}:${f.change}`).join(', ') || '(none)'} | onlyAllowed=${onlyAllowed} | headUnchanged=${headUnchanged}`);
    console.log(`  baseline:   exit=${baseline.baselineRun.exitCode} (expected 1)`);
    console.log(`  cleanReplay: ${cleanReplay.applicable ? `ok=${cleanReplay.ok} apply=${cleanReplay.apply.exitCode} hashMatch=${cleanReplay.fileHashes.match} allPass=${cleanReplay.allPass}` : `skipped (${cleanReplay.reason})`}`);
    console.log(`  evidence:   ${evDir}`);
    if (cliRun.exitCode !== 0 || summary.status !== 'succeeded' || summary.verifyAttempts !== 2) {
      throw new Error(`scripted CLI demo unexpected result: exit=${cliRun.exitCode} status=${summary.status} attempts=${summary.verifyAttempts}`);
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err?.stack ?? err);
  process.exitCode = 1;
});
