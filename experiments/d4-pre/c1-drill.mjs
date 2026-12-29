/**
 * C1 drill (D4 pre-verification): scripted-provider simulation using the
 * existing D1-D3 kernel CLI, on a temporary copy of fixtures/py-slugify.
 *
 * IMPORTANT: the existing kernel has no verifier / orchestrator / automatic
 * retry logic. This script drives ONE `baton run` whose scripted provider
 * happens to emit: implement (partial) -> verify (fails) -> re-implement ->
 * verify (passes) -> final text. The "retry" is part of the fixed script, not
 * a kernel decision. See docs/architecture/d4-pre-verification.md.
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

/** Python one-liner that writes slugify.py from base64 (cmd.exe-safe quoting). */
function writeSlugifyCommand(source) {
  const b64 = Buffer.from(source, 'utf8').toString('base64');
  return `python -c "import base64, pathlib; pathlib.Path('slugify.py').write_bytes(base64.b64decode('${b64}'))"`;
}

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
  const gitCommit = git(
    '-c user.name=BATON -c user.email=baton@local commit -m baseline',
    workspace,
    env,
  );
  const headBefore = git('rev-parse HEAD', workspace, env).stdout.trim();
  const logBefore = git('log --oneline', workspace, env).stdout.trim();

  // ---- baseline red: fixture's own test command on the copied fixture ----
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

  // ---- scripted provider script: fixed C1 sequence (simulated retry) ----
  const script = [
    {
      type: 'tool_call',
      name: 'run_command',
      arguments: { command: writeSlugifyCommand(WRONG_IMPL) },
      text: 'Round 1: write a partial implementation of slugify() to slugify.py.',
    },
    {
      type: 'tool_call',
      name: 'run_command',
      arguments: { command: VERIFY_COMMAND },
      text: 'Round 1: run the verification command.',
    },
    {
      type: 'tool_call',
      name: 'run_command',
      arguments: { command: writeSlugifyCommand(CORRECT_IMPL) },
      text: 'Verification failed; Round 2: write the complete implementation.',
    },
    {
      type: 'tool_call',
      name: 'run_command',
      arguments: { command: VERIFY_COMMAND },
      text: 'Round 2: re-run the verification command.',
    },
    {
      type: 'text',
      text: 'Implemented slugify(); the verification suite passes.',
    },
  ];
  const scriptPath = writeJson(path.join(outDir, 'script.json'), script);

  // ---- run existing CLI with scripted provider ----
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
  fs.copyFileSync(cliResult.logPath, path.join(outDir, 'events.jsonl'));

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
    note: 'Scripted-provider simulation of the C1 sequence; the kernel has no native verifier/orchestrator/retry.',
    fixtureSource: fixtureSrc,
    environment,
    baseline: {
      command: VERIFY_COMMAND,
      exitCode: baselineRun.exitCode,
      durationMs: baselineRun.durationMs,
    },
    cli: {
      command: `node bin/baton.js ${cliArgs.map((a) => JSON.stringify(a)).join(' ')}`,
      exitCode: cliRun.exitCode,
      durationMs: cliRun.durationMs,
      runId: cliResult.runId,
      summary: cliResult.summary,
    },
    artifacts: {
      events: 'experiments/d4-pre/evidence/c1-drill/events.jsonl',
      snapshot: 'experiments/d4-pre/evidence/c1-drill/snapshot.json',
      baselineRed: 'experiments/d4-pre/evidence/c1-drill/baseline-red.txt',
      diff: 'experiments/d4-pre/evidence/c1-drill/workspace.diff',
      script: 'experiments/d4-pre/evidence/c1-drill/script.json',
    },
  };
  writeJson(path.join(outDir, 'drill-meta.json'), meta);

  fs.rmSync(tmpRoot, { recursive: true, force: true });

  console.log('C1 drill complete');
  console.log(`  fixture source: ${fixtureSrc}`);
  console.log(`  baseline exit:  ${baselineRun.exitCode} (expected 1)`);
  console.log(`  CLI exit:       ${cliRun.exitCode} (expected 0)`);
  console.log(`  runId:          ${cliResult.runId}`);
  console.log(`  summary status: ${cliResult.summary.status}`);
  console.log(`  steps/tools:    ${cliResult.summary.stepsStarted} steps, ${cliResult.summary.toolCalls} tool calls`);
  console.log(`  evidence:       ${outDir}`);

  if (baselineRun.exitCode !== 1) {
    throw new Error(`baseline red check failed: expected exit 1, got ${baselineRun.exitCode}`);
  }
  if (cliRun.exitCode !== 0 || cliResult.summary.status !== 'succeeded') {
    throw new Error(
      `C1 drill CLI run failed: exit=${cliRun.exitCode} status=${cliResult.summary.status}`,
    );
  }
}

main().catch((err) => {
  console.error(err?.stack ?? err);
  process.exitCode = 1;
});
