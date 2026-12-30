/**
 * D10-D12 real-LLM C1 hero-flow run for one fixture.
 *
 * One run per invocation (no automatic rerun to hide failures):
 *   copy repo fixtures/<name> to temp dir + git baseline -> baseline red ->
 *   `baton run --provider anthropic --verify-cmd ...` -> harness post-terminal
 *   actions (clearly labelled actor=hero-flow-harness) -> snapshot ->
 *   clean replay (fresh copy + git apply patch + verify x2) -> meta.json
 *
 * Evidence: experiments/hero-flow/evidence/<fixture>/ (and <fixture>-real if
 * a scripted set already uses that name; real runs use the fixture name).
 *
 * Usage: node experiments/hero-flow/run-real-fixture.mjs --fixture py-slugify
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

function parseArg(name, fallback = null) {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  const withEq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEq ? withEq.slice(name.length + 3) : fallback;
}

async function main() {
  const name = parseArg('fixture', 'py-slugify');
  const cfg = FIXTURES[name];
  if (!cfg) throw new Error(`unknown fixture: ${name}`);
  const evDir = resetDir(path.join(EVIDENCE_ROOT, name));
  const env = cleanPythonEnv();
  const { tmpRoot, workspace, dataDir } = makeRunTempRoot(name, 'baton-hero-real-');

  try {
    initGitBaseline(workspace, env);
    const baseline = captureBaselineEvidence({ evDir, cfg, workspace, env });
    fs.mkdirSync(dataDir, { recursive: true });

    const cliArgs = [
      'run',
      '--goal',
      cfg.goal,
      '--dir',
      workspace,
      '--provider',
      'anthropic',
      '--verify-cmd',
      cfg.verifyCommand,
      '--verify-retries',
      '2',
      '--max-steps',
      '20',
      '--max-ms',
      '240000',
      '--origin',
      'hero-flow-real',
      '--data-dir',
      dataDir,
      '--json',
    ];
    const cliRun = runBaton(cliArgs, { cwd: REPO_ROOT, env, timeout: 300000 });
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
    if (!parsed.ok) {
      throw new Error(`CLI did not emit JSON: ${parsed.error}\n${cliRun.stdout}\n${cliRun.stderr}`);
    }
    const result = parsed.value;
    const { summary, runId } = result;
    const runDir = path.dirname(result.logPath);
    fs.copyFileSync(result.logPath, path.join(evDir, 'events.jsonl'));
    const patchSrc = path.join(runDir, 'workspace.patch');
    const patchDst = path.join(evDir, 'workspace.patch');
    if (fs.existsSync(patchSrc)) fs.copyFileSync(patchSrc, patchDst);

    // Post-terminal actions performed by the harness (NOT human operations).
    const actionResults = await runHarnessActions({ runId, dataDir, evDir, env });

    // Final workspace snapshot.
    const snap = buildSnapshot(workspace, env);
    writeJson(path.join(evDir, 'snapshot.json'), snap.snapshot);
    writeText(path.join(evDir, 'workspace.diff'), snap.diffText);

    // A3 clean replay (fresh baseline copy + patch + verify x2).
    const cleanReplay = runCleanReplayForRun({
      evDir,
      cfg,
      workspaceChanged: summary.workspaceChanged,
      patchPath: fs.existsSync(patchDst) ? patchDst : null,
      env,
      snapshotPath: path.join(evDir, 'snapshot.json'),
    });

    const files = summary.workspaceChanged?.files ?? [];
    const testsTouched = files.filter((f) => /(^|\/)(tests?|test)\//.test(f.path) || /(^|\/)package\.json$/.test(f.path));
    const onlyAllowed = files.length === 1 && files[0].path === cfg.allowedFile;
    const headUnchanged =
      summary.workspace != null &&
      summary.workspaceChanged != null &&
      summary.workspace.baselineHead === summary.workspaceChanged.headAfter;

    const meta = {
      generatedAt: new Date().toISOString(),
      kind: 'real-llm',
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
        clockAnomaly: summary.clockAnomaly,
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
        queuedAt: summary.queuedAt,
        startedAt: summary.startedAt,
        endedAt: summary.endedAt,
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
        testsOrPackageTouched: testsTouched.map((f) => f.path),
      },
      baseline: {
        command: cfg.verifyCommand,
        exitCode: baseline.baselineRun.exitCode,
        expectedExitCode: 1,
      },
      actions: {
        note: 'Post-terminal actions were invoked by the hero-flow harness (actor=hero-flow-harness), NOT by a human; they are evidence for A3/export, not A6 operation counts.',
        actor: ACTOR_HARNESS,
        records: actionResults.map((a) => ({
          type: a.type,
          ok: a.ok,
          seq: a.record?.seq ?? null,
          payloadOk: a.record?.payload?.ok ?? null,
          payloadExitCode: a.record?.payload?.exitCode ?? null,
        })),
      },
      cleanReplay,
      environment: environmentSummary(name),
      cli: { exitCode: cliRun.exitCode, durationMs: cliRun.durationMs },
      artifacts: {
        baselineRed: 'baseline-red.txt',
        baselineSnapshot: 'baseline-snapshot.json',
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

    console.log(`Real LLM hero-flow run complete: ${name}`);
    console.log(`  runId:      ${runId}`);
    console.log(`  status:     ${summary.status} (verified=${summary.verified}, verifyAttempts=${summary.verifyAttempts}, handoffs=${summary.handoffs})`);
    console.log(`  provider:   ${summary.provider?.name} / ${summary.provider?.model}`);
    console.log(`  tokens:     total=${summary.tokensUsed} (in=${summary.inputTokens}, out=${summary.outputTokens})`);
    console.log(`  steps:      ${summary.stepsStarted} (llmCalls=${summary.llmCalls}, toolCalls=${summary.toolCalls}, toolFailures=${summary.toolFailures})`);
    console.log(`  duration:   ${summary.durationMs}ms`);
    console.log(`  files:      ${files.map((f) => `${f.path}:${f.change}`).join(', ') || '(none)'} | onlyAllowed=${onlyAllowed} | headUnchanged=${headUnchanged}`);
    console.log(`  baseline:   exit=${baseline.baselineRun.exitCode} (expected 1)`);
    console.log(`  cleanReplay: ${cleanReplay.applicable ? `ok=${cleanReplay.ok} apply=${cleanReplay.apply.exitCode} hashMatch=${cleanReplay.fileHashes.match} allPass=${cleanReplay.allPass}` : `skipped (${cleanReplay.reason})`}`);
    if (summary.error) console.log(`  error:      ${JSON.stringify(summary.error)}`);
    console.log(`  evidence:   ${evDir}`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err?.stack ?? err);
  process.exitCode = 1;
});
