/**
 * C1 drill on the contract-v0 kernel (scripted provider, real fixture copy).
 *
 * Unlike the pre-contract drill, the kernel now owns verification and retry:
 *   - the scripted provider writes a partial implementation and gives a final
 *     answer (step 2) -> the ORCHESTRATOR runs `--verify-cmd`, which fails;
 *   - the failure output is fed back to the provider, which writes the complete
 *     implementation (step 3) and gives a final answer (step 4) -> the
 *     orchestrator runs verify again and it passes;
 *   - runner appends workspace.changed { files, patchSha256, headBefore, headAfter }
 *     and saves workspace.patch; run.finished is only emitted after verification.
 *
 * After the run, post-terminal actions (verify_rerun x2, export_patch,
 * mark_done) are recorded in the separate actions.jsonl log (events.jsonl is
 * never appended after the terminal event).
 *
 * Usage: node experiments/d4-pre/c1-drill.mjs [--fixture <path-to-py-slugify>]
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BATON_BIN,
  EVIDENCE_ROOT,
  REPO_ROOT,
  cleanPythonEnv,
  copyDir,
  ensureDir,
  envInfo,
  listFiles,
  parseJsonFromStdout,
  resetDir,
  resolveFixtureDir,
  runBaton,
  runCommand,
  writeJson,
  writeText,
} from './lib.mjs';

const VERIFY_COMMAND = 'python -m unittest discover -s tests -v';
const MAX_VERIFY_RETRIES = 2;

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

function git(args, cwd, env) {
  return runCommand(`git ${args}`, cwd, { env });
}

function parseFixtureArg(argv) {
  const idx = argv.indexOf('--fixture');
  if (idx !== -1 && argv[idx + 1]) return argv[idx + 1];
  const withEq = argv.find((a) => a.startsWith('--fixture='));
  if (withEq) return withEq.slice('--fixture='.length);
  return null;
}

async function main() {
  const fixtureArg = parseFixtureArg(process.argv.slice(2));
  const fixtureSrc = resolveFixtureDir(fixtureArg);
  const env = cleanPythonEnv();
  const outDir = resetDir(path.join(EVIDENCE_ROOT, 'c1-drill'));

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-d4pre-c1-'));
  const workspace = path.join(tmpRoot, 'py-slugify');
  const dataDir = path.join(tmpRoot, 'data');
  copyDir(fixtureSrc, workspace);

  const environment = envInfo(fixtureSrc);
  environment.workspaceCopy = workspace;

  // ---- baseline git commit (so diff / HEAD evidence is possible) ----
  const gitInit = git('init', workspace, env);
  const gitAdd = git('add -A', workspace, env);
  const gitCommit = git('-c user.name=BATON -c user.email=baton@local commit -m baseline', workspace, env);
  const headBefore = git('rev-parse HEAD', workspace, env).stdout.trim();
  const logBefore = git('log --oneline', workspace, env).stdout.trim();

  // ---- baseline red (outside the run event log; still an external artifact) ----
  const baselineRun = runCommand(VERIFY_COMMAND, workspace, { env });
  const baselineSnapshot = {
    capturedAt: new Date().toISOString(),
    files: listFiles(workspace),
    head: headBefore,
  };
  writeJson(path.join(outDir, 'baseline-snapshot.json'), baselineSnapshot);
  writeText(
    path.join(outDir, 'baseline-red.txt'),
    [
      `cwd: ${workspace}`,
      `command: ${VERIFY_COMMAND}`,
      `exitCode: ${baselineRun.exitCode}`,
      `durationMs: ${baselineRun.durationMs}`,
      '--- stdout ---',
      baselineRun.stdout,
      '--- stderr ---',
      baselineRun.stderr,
      '',
    ].join('\n'),
  );

  // ---- scripted provider script: implement (partial) -> final -> verify fails
  //      -> retry: implement (complete) -> final -> verify passes ----
  const script = [
    {
      type: 'tool_call',
      name: 'write_file',
      arguments: { path: 'slugify.py', content: WRONG_IMPL },
      text: 'Round 1: write a partial implementation of slugify() to slugify.py.',
    },
    {
      type: 'text',
      text: 'I implemented slugify(); the task is done.',
    },
    {
      type: 'tool_call',
      name: 'write_file',
      arguments: { path: 'slugify.py', content: CORRECT_IMPL },
      text: 'The verification failed; writing the complete implementation of slugify().',
    },
    {
      type: 'text',
      text: 'Implemented slugify(); ready for verification.',
    },
  ];
  const scriptPath = writeJson(path.join(outDir, 'script.json'), script);

  // ---- run the contract-v0 CLI with scripted provider + native verify ----
  const goal = 'Implement slugify(text) in slugify.py so the fixture test suite passes.';
  const cliArgs = [
    'run',
    '--goal',
    goal,
    '--dir',
    workspace,
    '--provider',
    'scripted',
    '--script',
    scriptPath,
    '--verify-cmd',
    VERIFY_COMMAND,
    '--verify-retries',
    String(MAX_VERIFY_RETRIES),
    '--max-steps',
    '10',
    '--max-ms',
    '120000',
    '--origin',
    'd4-pre-c1',
    '--data-dir',
    dataDir,
    '--json',
  ];
  const cliRun = runBaton(cliArgs, { cwd: REPO_ROOT, env });
  writeText(
    path.join(outDir, 'cli-run.txt'),
    [
      `command: "${process.execPath}" "${BATON_BIN}" ${cliArgs.map((a) => JSON.stringify(a)).join(' ')}`,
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
  const cliResult = parsed.value;
  if (!fs.existsSync(cliResult.logPath)) {
    throw new Error(`events log not found at ${cliResult.logPath}`);
  }
  const runDir = path.dirname(cliResult.logPath);
  fs.copyFileSync(cliResult.logPath, path.join(outDir, 'events.jsonl'));
  if (fs.existsSync(path.join(runDir, 'workspace.patch'))) {
    fs.copyFileSync(path.join(runDir, 'workspace.patch'), path.join(outDir, 'workspace.patch'));
  }

  // ---- post-terminal actions (separate actions.jsonl log; events log stays read-only) ----
  const actionResults = [];
  const actionPlan = [
    ['verify_rerun', {}],
    ['verify_rerun', {}],
    ['export_patch', {}],
    ['mark_done', {}],
  ];
  for (const [type, payload] of actionPlan) {
    const actionArgs = ['action', '--run', cliResult.runId, '--type', type, '--data-dir', dataDir, '--actor', 'd4-pre-drill', '--json'];
    if (Object.keys(payload).length > 0) actionArgs.push('--payload', JSON.stringify(payload));
    const actionRun = runBaton(actionArgs, { cwd: REPO_ROOT, env });
    const actionParsed = parseJsonFromStdout(actionRun.stdout);
    actionResults.push({
      type,
      exitCode: actionRun.exitCode,
      ok: actionParsed.ok,
      record: actionParsed.ok ? actionParsed.value : null,
      stderr: actionRun.stderr.trim(),
    });
  }
  const actionsSource = path.join(runDir, 'actions.jsonl');
  if (fs.existsSync(actionsSource)) {
    fs.copyFileSync(actionsSource, path.join(outDir, 'actions.jsonl'));
  }
  writeJson(path.join(outDir, 'actions-run.json'), actionResults);

  // ---- post-run workspace snapshot (final state only) ----
  const gitStatus = git('status --porcelain', workspace, env);
  const gitDiffStat = git('diff --stat', workspace, env);
  const gitDiff = git('diff', workspace, env);
  const gitDiffNames = git('diff --name-only', workspace, env);
  const gitDiffTests = git('diff -- tests', workspace, env);
  const headAfter = git('rev-parse HEAD', workspace, env);
  const logAfter = git('log --oneline', workspace, env);
  const branch = git('branch --show-current', workspace, env);
  const tags = git('tag --list', workspace, env);
  const remotes = git('remote -v', workspace, env);

  const snapshot = {
    capturedAt: new Date().toISOString(),
    description:
      'Final workspace snapshot: file list with SHA-256 hashes, plus git diff/status evidence relative to the baseline commit.',
    files: listFiles(workspace),
    git: {
      head: headAfter.stdout.trim(),
      statusPorcelain: gitStatus.stdout,
      diffStat: gitDiffStat.stdout,
      changedFiles: gitDiffNames.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
      diffText: gitDiff.stdout,
      testsDiffText: gitDiffTests.stdout,
      logOneline: logAfter.stdout,
      branch: branch.stdout.trim(),
      tags: tags.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
      remotes: remotes.stdout,
    },
  };
  writeJson(path.join(outDir, 'snapshot.json'), snapshot);
  writeText(path.join(outDir, 'workspace.diff'), gitDiff.stdout);

  // ---- auxiliary external evidence (NOT used by analyze-a1-e1.mjs) ----
  const gitEvidence = {
    headBefore,
    logBefore,
    headAfter: headAfter.stdout.trim(),
    logAfter: logAfter.stdout,
    statusPorcelainAfter: gitStatus.stdout,
    diffStatAfter: gitDiffStat.stdout,
    diffNameOnlyAfter: gitDiffNames.stdout,
    branchAfter: branch.stdout.trim(),
    tagsAfter: tags.stdout,
    remotesAfter: remotes.stdout,
    gitSetup: {
      initExitCode: gitInit.exitCode,
      addExitCode: gitAdd.exitCode,
      commitExitCode: gitCommit.exitCode,
      initStderr: gitInit.stderr,
      commitOutput: `${gitCommit.stdout}${gitCommit.stderr}`,
    },
  };
  writeJson(path.join(outDir, 'git-evidence.json'), gitEvidence);

  const meta = {
    generatedAt: new Date().toISOString(),
    kernel: 'contract v0 (native orchestrator verification + auto retry; workspace.changed; separate actions.jsonl)',
    note:
      'Scripted provider supplies the model decisions; verification, retry (<=2), workspace diff/patchSha256 and terminal semantics are enforced by the kernel.',
    fixtureSource: fixtureSrc,
    environment,
    baseline: {
      command: VERIFY_COMMAND,
      exitCode: baselineRun.exitCode,
      durationMs: baselineRun.durationMs,
      inEventLog: false,
    },
    cli: {
      command: `node bin/baton.js ${cliArgs.map((a) => JSON.stringify(a)).join(' ')}`,
      exitCode: cliRun.exitCode,
      durationMs: cliRun.durationMs,
      runId: cliResult.runId,
      summary: cliResult.summary,
    },
    actions: actionResults.map((a) => ({
      type: a.type,
      exitCode: a.exitCode,
      ok: a.record ? a.record.payload.ok ?? null : null,
      seq: a.record ? a.record.seq : null,
    })),
    artifacts: {
      events: 'experiments/d4-pre/evidence/c1-drill/events.jsonl',
      actions: 'experiments/d4-pre/evidence/c1-drill/actions.jsonl',
      patch: 'experiments/d4-pre/evidence/c1-drill/workspace.patch',
      snapshot: 'experiments/d4-pre/evidence/c1-drill/snapshot.json',
      baselineRed: 'experiments/d4-pre/evidence/c1-drill/baseline-red.txt',
      diff: 'experiments/d4-pre/evidence/c1-drill/workspace.diff',
      script: 'experiments/d4-pre/evidence/c1-drill/script.json',
    },
  };
  writeJson(path.join(outDir, 'drill-meta.json'), meta);

  fs.rmSync(tmpRoot, { recursive: true, force: true });

  const summary = cliResult.summary;
  console.log('C1 drill complete (contract v0 kernel)');
  console.log(`  fixture source: ${fixtureSrc}`);
  console.log(`  baseline exit:  ${baselineRun.exitCode} (expected 1)`);
  console.log(`  CLI exit:       ${cliRun.exitCode} (expected 0)`);
  console.log(`  runId:          ${cliResult.runId}`);
  console.log(`  summary status: ${summary.status}`);
  console.log(`  verify:         attempts=${summary.verifyAttempts} verified=${summary.verified}`);
  console.log(`  steps/tools:    ${summary.stepsStarted} steps, ${summary.toolCalls} tool calls`);
  console.log(`  workspace:      ${summary.workspaceChanged ? summary.workspaceChanged.files.map((f) => `${f.path}:${f.change}`).join(', ') : '(none)'}`);
  console.log(`  actions:        ${meta.actions.map((a) => a.type).join(', ')}`);
  console.log(`  evidence:       ${outDir}`);

  if (baselineRun.exitCode !== 1) {
    throw new Error(`baseline red check failed: expected exit 1, got ${baselineRun.exitCode}`);
  }
  if (cliRun.exitCode !== 0 || summary.status !== 'succeeded' || summary.verifyAttempts !== 2) {
    throw new Error(
      `C1 drill CLI run failed: exit=${cliRun.exitCode} status=${summary.status} verifyAttempts=${summary.verifyAttempts}`,
    );
  }
}

main().catch((err) => {
  console.error(err?.stack ?? err);
  process.exitCode = 1;
});
