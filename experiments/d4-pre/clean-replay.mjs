/**
 * A3 clean-replay evidence for the contract-v0 C1 drill.
 *
 * Steps:
 *   1. read evidence/c1-drill/events.jsonl + workspace.patch (from the drill run)
 *   2. copy repo fixtures/py-slugify to a fresh temp dir, git init/commit baseline
 *      with core.autocrlf=false
 *   3. git apply workspace.patch; verify patch sha256 matches workspace.changed.patchSha256
 *      and the resulting file hashes match workspace.changed.sha256After
 *      (core.autocrlf=false keeps file bytes/sha identical on Windows)
 *   4. run the verification command twice on the clean copy; both must exit 0
 *
 * Output: experiments/d4-pre/evidence/clean-replay/results.json + verify-runs.txt
 *
 * Usage: node experiments/d4-pre/clean-replay.mjs [--fixture <path-to-py-slugify>]
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readEvents } from '../../src/events.js';
import { replayEvents } from '../../src/replay.js';
import {
  EVIDENCE_ROOT,
  REPO_ROOT,
  cleanPythonEnv,
  copyDir,
  ensureDir,
  listFiles,
  resetDir,
  resolveFixtureDir,
  runCommand,
  sha256File,
  writeJson,
  writeText,
} from './lib.mjs';

const VERIFY_COMMAND = 'python -m unittest discover -s tests -v';
const DRILL_DIR = path.join(EVIDENCE_ROOT, 'c1-drill');
const OUT_DIR = path.join(EVIDENCE_ROOT, 'clean-replay');

function parseFixtureArg(argv) {
  const idx = argv.indexOf('--fixture');
  if (idx !== -1 && argv[idx + 1]) return argv[idx + 1];
  const withEq = argv.find((a) => a.startsWith('--fixture='));
  if (withEq) return withEq.slice('--fixture='.length);
  return null;
}

function git(args, cwd, env) {
  return runCommand(`git ${args}`, cwd, { env });
}

async function main() {
  resetDir(OUT_DIR);
  const fixtureArg = parseFixtureArg(process.argv.slice(2));
  const fixtureSrc = resolveFixtureDir(fixtureArg);
  const env = cleanPythonEnv();

  const eventsPath = path.join(DRILL_DIR, 'events.jsonl');
  const patchPath = path.join(DRILL_DIR, 'workspace.patch');
  const snapshotPath = path.join(DRILL_DIR, 'snapshot.json');
  if (!fs.existsSync(eventsPath) || !fs.existsSync(patchPath)) {
    throw new Error('run c1-drill.mjs first (missing evidence/c1-drill/events.jsonl or workspace.patch)');
  }
  const events = readEvents(eventsPath);
  const summary = replayEvents(events);
  const wc = summary.workspaceChanged;
  if (!wc || wc.files.length === 0) throw new Error('drill run has no workspace.changed files');

  const patchShaActual = sha256File(patchPath);
  const patchShaExpected = wc.patchSha256;
  const patchShaMatch = patchShaActual === patchShaExpected;

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-clean-replay-'));
  const workspace = path.join(tmpRoot, 'py-slugify');
  copyDir(fixtureSrc, workspace);

  // Fresh baseline copy with core.autocrlf=false so line endings/sha are preserved.
  const steps = {};
  steps.init = git('init', workspace, env);
  steps.autocrlf = git('config core.autocrlf false', workspace, env);
  steps.add = git('add -A', workspace, env);
  steps.commit = git('-c user.name=BATON -c user.email=baton@local commit -m baseline', workspace, env);
  const headBefore = git('rev-parse HEAD', workspace, env).stdout.trim();

  // Apply the saved patch on the clean copy.
  steps.apply = runCommand(`git apply --whitespace=nowarn "${patchPath}"`, workspace, env);
  steps.applyStat = steps.apply.exitCode === 0 ? git('status --porcelain', workspace, env) : null;
  const headAfter = git('rev-parse HEAD', workspace, env).stdout.trim();

  // Compare resulting file hashes against workspace.changed.sha256After.
  const filesNow = new Map(listFiles(workspace).map((f) => [f.path, f.sha256]));
  const fileHashChecks = wc.files.map((f) => {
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

  // Compare unchanged test files against the final workspace snapshot (if present).
  let testsUnchangedVsSnapshot = null;
  if (fs.existsSync(snapshotPath)) {
    const snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
    const snapTests = snapshot.files.find((f) => f.path === 'tests/test_slugify.py');
    const nowTests = filesNow.get('tests/test_slugify.py') ?? null;
    testsUnchangedVsSnapshot = {
      expected: snapTests ? snapTests.sha256 : null,
      actual: nowTests,
      match: Boolean(snapTests) && snapTests.sha256 === nowTests,
    };
  }

  // Run the verification command twice on the clean copy.
  const runs = [];
  for (let i = 1; i <= 2; i += 1) {
    const r = runCommand(VERIFY_COMMAND, workspace, { env });
    runs.push({
      attempt: i,
      command: VERIFY_COMMAND,
      exitCode: r.exitCode,
      durationMs: r.durationMs,
      stdout: r.stdout,
      stderr: r.stderr,
    });
  }
  const allPass = runs.every((r) => r.exitCode === 0);

  const fixtureResolved = path.resolve(fixtureSrc);
  const fromRepo = fixtureResolved.toLowerCase().startsWith(path.resolve(REPO_ROOT).toLowerCase());

  const results = {
    generatedAt: new Date().toISOString(),
    note:
      'Clean replay: fresh baseline fixture copy -> git apply workspace.patch -> run the verification command twice. core.autocrlf=false keeps file bytes/sha256 identical to workspace.changed.sha256After.',
    fixtureSource: fixtureSrc,
    fixtureFromRepo: fromRepo,
    autocrlf: 'core.autocrlf=false',
    sourceRun: { events: 'experiments/d4-pre/evidence/c1-drill/events.jsonl', runId: summary.runId, status: summary.status, verified: summary.verified },
    patch: {
      artifact: 'experiments/d4-pre/evidence/c1-drill/workspace.patch',
      sha256Expected: patchShaExpected,
      sha256Actual: patchShaActual,
      match: patchShaMatch,
    },
    gitSetup: {
      initExitCode: steps.init.exitCode,
      autocrlfExitCode: steps.autocrlf.exitCode,
      addExitCode: steps.add.exitCode,
      commitExitCode: steps.commit.exitCode,
      headBefore,
      headAfter,
      headUnchanged: headBefore === headAfter,
    },
    apply: {
      exitCode: steps.apply.exitCode,
      stdout: steps.apply.stdout,
      stderr: steps.apply.stderr,
      statusPorcelainAfter: steps.applyStat ? steps.applyStat.stdout : '',
    },
    fileHashes: { match: hashesMatch, files: fileHashChecks },
    testsFileUnchangedVsSnapshot: testsUnchangedVsSnapshot,
    verifyCommand: VERIFY_COMMAND,
    runs: runs.map((r) => ({ attempt: r.attempt, command: r.command, exitCode: r.exitCode, durationMs: r.durationMs })),
    allPass,
  };

  writeJson(path.join(OUT_DIR, 'results.json'), results);
  writeText(
    path.join(OUT_DIR, 'verify-runs.txt'),
    [
      `fixture: ${fixtureSrc}`,
      `patch sha256 expected: ${patchShaExpected}`,
      `patch sha256 actual:   ${patchShaActual} (match=${patchShaMatch})`,
      `git apply exit:       ${steps.apply.exitCode}`,
      `hashes match:          ${hashesMatch} (core.autocrlf=false)`,
      '',
      ...runs.map((r) =>
        [`=== run ${r.attempt}: ${VERIFY_COMMAND} (exit ${r.exitCode}, ${r.durationMs}ms) ===`, '--- stdout ---', r.stdout, '--- stderr ---', r.stderr, ''].join('\n'),
      ),
    ].join('\n'),
  );

  fs.rmSync(tmpRoot, { recursive: true, force: true });

  console.log('Clean replay complete (contract v0)');
  console.log(`  fixture:        ${fixtureSrc}${fromRepo ? ' (repo fixtures)' : ' (external)'}`);
  console.log(`  patch sha match: ${patchShaMatch}`);
  console.log(`  git apply exit:  ${steps.apply.exitCode}`);
  console.log(`  hashes match:    ${hashesMatch} (core.autocrlf=false)`);
  runs.forEach((r) => console.log(`  verify run ${r.attempt}: exit=${r.exitCode} (${r.durationMs}ms)`));
  console.log(`  evidence:        ${OUT_DIR}`);

  if (!patchShaMatch || steps.apply.exitCode !== 0 || !hashesMatch || !allPass) {
    throw new Error(
      `clean replay check failed: patchShaMatch=${patchShaMatch} apply=${steps.apply.exitCode} hashesMatch=${hashesMatch} allPass=${allPass}`,
    );
  }
  if (testsUnchangedVsSnapshot && !testsUnchangedVsSnapshot.match) {
    throw new Error('clean replay test file hash differs from snapshot');
  }
}

main().catch((err) => {
  console.error(err?.stack ?? err);
  process.exitCode = 1;
});
