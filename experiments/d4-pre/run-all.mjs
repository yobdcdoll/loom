/**
 * Run every D4-pre verification script in order and refresh
 * experiments/d4-pre/evidence/.
 *
 * Self-check: fixtures/ lives inside this repository; scripts use a temp copy
 * of the repo fixture by default (no dependency on the main checkout path).
 *
 * Usage: node experiments/d4-pre/run-all.mjs [--fixture <path-to-py-slugify>]
 */

import { EVIDENCE_ROOT, REPO_ROOT, assertRepoFixtures, resolveFixtureDir, runNode } from './lib.mjs';
import path from 'node:path';

const fixtureIdx = process.argv.indexOf('--fixture');
const fixtureArgs =
  fixtureIdx !== -1 && process.argv[fixtureIdx + 1]
    ? ['--fixture', process.argv[fixtureIdx + 1]]
    : process.argv.find((a) => a.startsWith('--fixture='))
      ? [process.argv.find((a) => a.startsWith('--fixture='))]
      : [];

// Self-check (always, even when a custom --fixture is passed).
const repoFixtures = assertRepoFixtures();
console.log(`repo fixtures: ${repoFixtures}`);
const resolvedFixture = resolveFixtureDir(fixtureIdx !== -1 ? process.argv[fixtureIdx + 1] : null);
console.log(`fixture used:  ${resolvedFixture}`);
if (fixtureArgs.length === 0 && !resolvedFixture.toLowerCase().startsWith(path.resolve(REPO_ROOT).toLowerCase())) {
  console.error('ERROR: default fixture resolution must use repo fixtures/ when no --fixture/BATON_FIXTURE_DIR override is given');
  process.exitCode = 1;
  process.exit(1);
}

const scripts = [
  ['c1-drill.mjs', fixtureArgs],
  ['clean-replay.mjs', fixtureArgs],
  ['analyze-a1-e1.mjs', []],
  ['boundary-crash-tail.mjs', []],
  ['boundary-double-write.mjs', []],
  ['boundary-clock-rollback.mjs', []],
];

let failed = 0;
for (const [script, args] of scripts) {
  console.log(`\n=== ${script} ===`);
  const result = runNode(path.join(REPO_ROOT, 'experiments', 'd4-pre', script), args, {
    cwd: REPO_ROOT,
    timeout: 180_000,
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.exitCode !== 0) {
    console.error(`FAILED: ${script} (exit ${result.exitCode})`);
    failed += 1;
  }
}

console.log(`\nEvidence directory: ${EVIDENCE_ROOT}`);
if (failed > 0) {
  console.error(`${failed} script(s) failed`);
  process.exitCode = 1;
} else {
  console.log('All D4-pre verification scripts completed.');
}
