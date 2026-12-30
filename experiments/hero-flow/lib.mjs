/**
 * Shared helpers for the C1 hero-flow evidence scripts (D10-D12).
 *
 * Fixtures come from this repository's fixtures/ (copied to temp dirs, never
 * modified in place). Evidence is written under experiments/hero-flow/evidence/.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BATON_BIN,
  REPO_ROOT,
  cleanPythonEnv,
  copyDir,
  ensureDir,
  envInfo,
  listFiles,
  parseJsonFromStdout,
  resetDir,
  runBaton,
  runCommand,
  sha256File,
  writeJson,
  writeText,
} from '../d4-pre/lib.mjs';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const EVIDENCE_ROOT = path.join(HERE, 'evidence');
export const SCREENSHOT_ROOT = path.join(HERE, 'screenshots');

export const FIXTURES = {
  'py-slugify': {
    name: 'py-slugify',
    runtime: 'python',
    verifyCommand: 'python -m unittest discover -s tests -v',
    goal: 'Implement slugify(text) in slugify.py so the fixture test suite passes. Edit only slugify.py; do not modify tests; do not commit.',
    allowedFile: 'slugify.py',
  },
  'py-duration': {
    name: 'py-duration',
    runtime: 'python',
    verifyCommand: 'python -m unittest discover -s tests -v',
    goal: 'Implement parse_duration(text) in duration.py so the fixture test suite passes. Edit only duration.py; do not modify tests; do not commit.',
    allowedFile: 'duration.py',
  },
  'node-cart': {
    name: 'node-cart',
    runtime: 'node',
    verifyCommand: 'node --test',
    goal: 'Implement orderTotal(items, options) in cart.js so the fixture test suite passes. Edit only cart.js; do not modify test/ or package.json; do not commit.',
    allowedFile: 'cart.js',
  },
};

export {
  BATON_BIN,
  REPO_ROOT,
  cleanPythonEnv,
  copyDir,
  ensureDir,
  listFiles,
  parseJsonFromStdout,
  resetDir,
  runBaton,
  runCommand,
  sha256File,
  writeJson,
  writeText,
};

export const ACTOR_HARNESS = 'hero-flow-harness';

export function fixtureDir(name) {
  const cfg = FIXTURES[name];
  if (!cfg) throw new Error(`unknown fixture "${name}" (expected: ${Object.keys(FIXTURES).join(', ')})`);
  return path.join(REPO_ROOT, 'fixtures', name);
}

export function git(args, cwd, env) {
  return runCommand(`git ${args}`, cwd, { env });
}

/** Create a temp root with an isolated task workspace and sibling data dir. */
export function makeRunTempRoot(fixtureName, prefix = 'baton-hero-') {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const workspace = path.join(tmpRoot, fixtureName);
  const dataDir = path.join(tmpRoot, 'data');
  copyDir(fixtureDir(fixtureName), workspace);
  return { tmpRoot, workspace, dataDir };
}

/** git init + core.autocrlf=false + baseline commit in the temp fixture copy. */
export function initGitBaseline(workspace, env) {
  const steps = {};
  steps.init = git('init', workspace, env);
  steps.autocrlf = git('config core.autocrlf false', workspace, env);
  steps.add = git('add -A', workspace, env);
  steps.commit = git('-c user.name=BATON -c user.email=baton@local commit -m baseline', workspace, env);
  if (steps.init.exitCode !== 0 || steps.add.exitCode !== 0 || steps.commit.exitCode !== 0) {
    throw new Error(`git baseline failed: ${JSON.stringify(steps)}`);
  }
  return git('rev-parse HEAD', workspace, env).stdout.trim();
}

export function captureBaselineEvidence({ evDir, cfg, workspace, env }) {
  const head = git('rev-parse HEAD', workspace, env).stdout.trim();
  const baselineRun = runCommand(cfg.verifyCommand, workspace, { env });
  const baselineSnapshot = {
    capturedAt: new Date().toISOString(),
    fixture: cfg.name,
    command: cfg.verifyCommand,
    exitCode: baselineRun.exitCode,
    files: listFiles(workspace),
    head,
  };
  const baselineRedTxt = [
    `fixture: ${cfg.name}`,
    `cwd: ${workspace}`,
    `command: ${cfg.verifyCommand}`,
    `exitCode: ${baselineRun.exitCode}`,
    `durationMs: ${baselineRun.durationMs}`,
    '--- stdout ---',
    baselineRun.stdout,
    '--- stderr ---',
    baselineRun.stderr,
    '',
  ].join('\n');
  writeText(path.join(evDir, 'baseline-red.txt'), baselineRedTxt);
  writeJson(path.join(evDir, 'baseline-snapshot.json'), baselineSnapshot);
  return { head, baselineRun, baselineSnapshot };
}

export function buildSnapshot(workspace, env) {
  const status = git('status --porcelain', workspace, env);
  const diffStat = git('diff --stat', workspace, env);
  const diff = git('diff', workspace, env);
  const diffNames = git('diff --name-only', workspace, env);
  const diffTests = git('diff -- tests test', workspace, env);
  const head = git('rev-parse HEAD', workspace, env);
  const log = git('log --oneline', workspace, env);
  const branch = git('branch --show-current', workspace, env);
  const tags = git('tag --list', workspace, env);
  const remotes = git('remote -v', workspace, env);
  return {
    snapshot: {
      capturedAt: new Date().toISOString(),
      description:
        'Final workspace snapshot: file list with SHA-256 hashes, plus git diff/status/log/branch/tag/remote evidence relative to the baseline commit.',
      files: listFiles(workspace),
      git: {
        head: head.stdout.trim(),
        statusPorcelain: status.stdout,
        diffStat: diffStat.stdout,
        changedFiles: diffNames.stdout
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean),
        diffText: diff.stdout,
        testsDiffText: diffTests.stdout,
        logOneline: log.stdout,
        branch: branch.stdout.trim(),
        tags: tags.stdout
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean),
        remotes: remotes.stdout,
      },
    },
    diffText: diff.stdout,
  };
}

/**
 * A3 clean replay for one hero-flow run:
 * fresh repo fixture copy + git baseline (core.autocrlf=false) + git apply
 * workspace.patch + hash check vs workspace.changed.sha256After + verify x2.
 */
export function runCleanReplayForRun({ evDir, cfg, workspaceChanged, patchPath, env, snapshotPath }) {
  const outDir = path.join(evDir, 'clean-replay');
  resetDir(outDir);
  const base = {
    generatedAt: new Date().toISOString(),
    fixture: cfg.name,
    verifyCommand: cfg.verifyCommand,
    autocrlf: 'core.autocrlf=false',
    patchArtifact: path.relative(evDir, patchPath).split(path.sep).join('/'),
  };

  if (!workspaceChanged || !Array.isArray(workspaceChanged.files) || workspaceChanged.files.length === 0) {
    const skipped = { ...base, applicable: false, reason: 'run produced no workspace changes (nothing to replay)' };
    writeJson(path.join(outDir, 'results.json'), skipped);
    return skipped;
  }
  if (!patchPath || !fs.existsSync(patchPath)) {
    const skipped = { ...base, applicable: false, reason: 'workspace.patch artifact is missing' };
    writeJson(path.join(outDir, 'results.json'), skipped);
    return skipped;
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-hero-clean-replay-'));
  const cleanWorkspace = path.join(tmpRoot, cfg.name);
  copyDir(fixtureDir(cfg.name), cleanWorkspace);
  try {
    fs.rmSync(path.join(cleanWorkspace, '.git'), { recursive: true, force: true });
    initGitBaseline(cleanWorkspace, env);
    const headBefore = git('rev-parse HEAD', cleanWorkspace, env).stdout.trim();
    const apply = runCommand(`git apply --whitespace=nowarn "${patchPath}"`, cleanWorkspace, { env });
    const headAfter = git('rev-parse HEAD', cleanWorkspace, env).stdout.trim();
    const patchShaActual = sha256File(patchPath);
    const patchShaExpected = workspaceChanged.patchSha256;

    const filesNow = new Map(listFiles(cleanWorkspace).map((f) => [f.path, f.sha256]));
    const fileHashChecks = workspaceChanged.files.map((f) => {
      const actual = filesNow.get(f.path) ?? null;
      return {
        path: f.path,
        change: f.change,
        expected: f.sha256After,
        actual,
        match: f.change === 'deleted' ? actual === null : actual === f.sha256After,
      };
    });
    const hashesMatch = fileHashChecks.every((c) => c.match);

    let testsUnchangedVsSnapshot = null;
    if (snapshotPath && fs.existsSync(snapshotPath)) {
      const snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
      const testFiles = snapshot.files.filter((f) => /(^|\/)(tests?|test)\//.test(f.path) || /(^|\/)package\.json$/.test(f.path));
      const checks = testFiles.map((f) => ({
        path: f.path,
        expected: f.sha256,
        actual: filesNow.get(f.path) ?? null,
        match: (filesNow.get(f.path) ?? null) === f.sha256,
      }));
      testsUnchangedVsSnapshot = { match: checks.every((c) => c.match), files: checks };
    }

    const runs = [];
    for (let i = 1; i <= 2; i += 1) {
      const r = runCommand(cfg.verifyCommand, cleanWorkspace, { env });
      runs.push({ attempt: i, command: cfg.verifyCommand, exitCode: r.exitCode, durationMs: r.durationMs, stdout: r.stdout, stderr: r.stderr });
    }
    const allPass = runs.every((r) => r.exitCode === 0);
    const results = {
      ...base,
      applicable: true,
      fixtureSource: path.join(REPO_ROOT, 'fixtures', cfg.name),
      sourceRun: { events: '../events.jsonl', patchSha256Expected: patchShaExpected },
      patch: { sha256Expected: patchShaExpected, sha256Actual: patchShaActual, match: patchShaActual === patchShaExpected },
      gitSetup: { headBefore, headAfter, headUnchanged: headBefore === headAfter },
      apply: { exitCode: apply.exitCode, stdout: apply.stdout, stderr: apply.stderr },
      fileHashes: { match: hashesMatch, files: fileHashChecks },
      testsFilesUnchangedVsSnapshot: testsUnchangedVsSnapshot,
      runs: runs.map((r) => ({ attempt: r.attempt, command: r.command, exitCode: r.exitCode, durationMs: r.durationMs })),
      allPass,
      ok: apply.exitCode === 0 && hashesMatch && allPass && patchShaActual === patchShaExpected,
    };
    writeJson(path.join(outDir, 'results.json'), results);
    writeText(
      path.join(outDir, 'verify-runs.txt'),
      [
        `fixture: ${cfg.name}`,
        `patch sha256 expected: ${patchShaExpected}`,
        `patch sha256 actual:   ${patchShaActual} (match=${results.patch.match})`,
        `git apply exit:       ${apply.exitCode}`,
        `hashes match:          ${hashesMatch} (core.autocrlf=false)`,
        '',
        ...runs.map((r) =>
          [`=== run ${r.attempt}: ${cfg.verifyCommand} (exit ${r.exitCode}, ${r.durationMs}ms) ===`, '--- stdout ---', r.stdout, '--- stderr ---', r.stderr, ''].join('\n'),
        ),
      ].join('\n'),
    );
    return results;
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

/**
 * Perform post-terminal actions as the harness actor (never counted as human
 * operations). Uses the kernel action library directly (avoids shell quoting
 * issues with JSON payloads on Windows cmd).
 */
export async function runHarnessActions({ runId, dataDir, evDir, env, extraPayload = {} }) {
  const { performAction } = await import('../../src/actions.js');
  const plan = [
    ['verify_rerun', {}],
    ['verify_rerun', {}],
    ['export_patch', {}],
    ['accept_diff', { note: 'accepted by hero-flow harness for evidence' }],
    ['mark_done', { note: 'marked done by hero-flow harness for evidence' }],
  ];
  const results = [];
  for (const [type, payload] of plan) {
    const merged = { ...payload, ...extraPayload };
    try {
      const record = await performAction({ dataDir, runId, type, actor: ACTOR_HARNESS, payload: merged });
      results.push({ type, ok: true, record, stderr: '' });
    } catch (err) {
      results.push({ type, ok: false, record: null, stderr: err?.message ?? String(err) });
    }
  }
  writeJson(path.join(evDir, 'actions-run.json'), results);
  const actionsPath = path.join(dataDir, 'runs', runId, 'actions.jsonl');
  if (fs.existsSync(actionsPath)) {
    fs.copyFileSync(actionsPath, path.join(evDir, 'actions.jsonl'));
  }
  return results;
}

export function environmentSummary(fixtureName) {
  const envInfoValue = envInfo(fixtureDir(fixtureName));
  return {
    generatedAt: new Date().toISOString(),
    node: envInfoValue.node,
    platform: envInfoValue.platform,
    osRelease: envInfoValue.osRelease,
    python: envInfoValue.python,
    git: envInfoValue.git,
    fixtureSource: envInfoValue.fixtureSource,
    fixtureCopy: 'temporary copy under os.tmpdir(); original repo fixtures untouched',
  };
}

export function estimatedCostInfo() {
  return {
    currency: 'USD',
    estimatedAmount: null,
    basis:
      'N/A: no public per-token price configured for the local gateway model; gateway billing must be checked externally. Raw tokens are recorded (inputTokens/outputTokens/totalTokens) so cost can be computed once a price table is supplied.',
  };
}
