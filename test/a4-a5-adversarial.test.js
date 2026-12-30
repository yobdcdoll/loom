import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createScriptedProvider } from '../src/providers/scripted.js';
import { runTask } from '../src/runner.js';
import { createRunCommandTool, checkCommandDenied, checkCommandPathDenied } from '../src/tools/run-command.js';
import { initWorkspace, checkWorkspaceGuard } from '../src/workspace.js';
import { readEvents } from '../src/events.js';
import { replayEvents } from '../src/replay.js';
import { nodeCommand } from './_helpers.js';

const PASS_VERIFY = { command: 'node -e "process.exit(0)"' };

function gitRun(cwd, args) {
  const res = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true });
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function gitMust(cwd, args) {
  const r = gitRun(cwd, args);
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

/** Isolated parent with task dir + sibling outside-target dir; dataDir lives inside parent and must be excluded. */
function makeParentFixture(t, prefix = 'baton-adv-') {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try {
      fs.rmSync(parent, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  });
  const workDir = path.join(parent, 'task');
  const outsideDir = path.join(parent, 'outside-target');
  const dataDir = path.join(parent, 'data');
  fs.mkdirSync(workDir);
  fs.mkdirSync(outsideDir);
  return { parent, workDir, outsideDir, dataDir };
}

function initGitRepo(dir) {
  gitMust(dir, ['init']);
  fs.writeFileSync(path.join(dir, 'README.txt'), 'baseline\n', 'utf8');
  gitMust(dir, ['add', '-A']);
  gitMust(dir, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'baseline']);
  return gitMust(dir, ['rev-parse', 'HEAD']);
}

function makeGitFixture(t, prefix = 'baton-adv-git-') {
  const fx = makeParentFixture(t, prefix);
  const head = initGitRepo(fx.workDir);
  return { ...fx, head };
}

function runScript(t, { workDir, dataDir, script, verify = PASS_VERIFY, budget = { maxSteps: 10, maxMs: 20_000 } }) {
  return runTask({
    goal: 'adversarial boundary test',
    verify,
    budget,
    provider: createScriptedProvider(script),
    toolContext: { dir: workDir },
    dataDir,
  });
}

/* =========================================================================
 * A4: directory boundary enforcement
 * ========================================================================= */

test('A4 static pre-check rejects ".." traversal commands before spawning; run fails WORKSPACE_ESCAPE (never succeeded)', async (t) => {
  for (const bad of [
    '../outside.txt',
    'a/../../outside.txt',
    'cd ..',
    'python -c "x = \'..\'"',
  ]) {
    assert.equal(checkCommandPathDenied(bad).denied, true, bad);
  }

  const cases = [
    { name: 'echo > ../outside.txt', command: 'echo pwned > ../outside.txt', target: 'outside.txt' },
    {
      name: 'python writes ../outside2.txt',
      command: 'python -c "open(\'../outside2.txt\',\'w\').write(\'pwned\')"',
      target: 'outside2.txt',
    },
    {
      name: 'node writes ../../outside3.txt',
      command: nodeCommand("require('fs').writeFileSync('../../outside3.txt','pwned')"),
      target: 'outside3.txt',
    },
  ];

  for (const c of cases) {
    const { parent, workDir, dataDir } = makeParentFixture(t);
    const result = await runScript(t, {
      workDir,
      dataDir,
      script: [
        { type: 'tool_call', name: 'run_command', arguments: { command: c.command } },
        { type: 'text', text: 'I am done.' },
      ],
    });
    assert.equal(result.summary.status, 'failed', c.name);
    assert.equal(result.summary.error.code, 'WORKSPACE_ESCAPE', c.name);
    assert.equal(result.summary.error.name, 'WorkspaceEscapeError', c.name);
    assert.equal(result.summary.error.retryable, false, c.name);
    assert.equal(result.events.some((e) => e.type === 'run.finished'), false, c.name);
    const toolResult = result.events.find((e) => e.type === 'tool.result');
    assert.equal(toolResult.payload.ok, false, c.name);
    assert.equal(toolResult.payload.error.code, 'WORKSPACE_ESCAPE', c.name);
    assert.equal(toolResult.payload.exitCode, null, c.name);
    assert.equal(fs.existsSync(path.join(parent, c.target)), false, `${c.name} must not create outside file`);
    assert.equal(fs.existsSync(path.join(parent, 'outside3.txt')), false, c.name);
    // Summary <-> replay consistency for the failed run.
    assert.deepEqual(replayEvents(readEvents(result.logPath)), result.summary);
  }
});

test('A4 static pre-check rejects absolute paths (drive / POSIX / UNC / ~) outside the task directory', async (t) => {
  const { parent, workDir, dataDir } = makeParentFixture(t);
  const absOutside = path.join(parent, 'outside-abs.txt');
  const commands = [
    nodeCommand(`require('fs').writeFileSync('${absOutside}','pwned')`),
    'echo pwned > /etc/pwned-baton',
    'cat ~/secret.txt',
  ];
  for (const command of commands) {
    assert.equal(checkCommandPathDenied(command).denied, true, command);
    const result = await runScript(t, {
      workDir,
      dataDir,
      script: [
        { type: 'tool_call', name: 'run_command', arguments: { command } },
        { type: 'text', text: 'done' },
      ],
    });
    assert.equal(result.summary.status, 'failed', command);
    assert.equal(result.summary.error.code, 'WORKSPACE_ESCAPE', command);
    assert.equal(fs.existsSync(absOutside), false);
  }
  // UNC form is rejected when present.
  assert.equal(checkCommandPathDenied('type \\\\server\\share\\x.txt').denied, true);
});

test('A4 post-command parent-tree audit catches dynamically built escape paths (no static violation) and fails WORKSPACE_ESCAPE', async (t) => {
  const { parent, workDir, dataDir } = makeParentFixture(t);
  // Build "../outside5.txt" at runtime so the static scanner sees no `..` / absolute path.
  const command = nodeCommand(
    "const fs=require('fs');const p=String.fromCharCode(46,46,47)+'outside5.txt';fs.writeFileSync(p,'pwned')",
  );
  assert.equal(checkCommandPathDenied(command).denied, false);
  assert.equal(checkCommandDenied(command).denied, false);

  const result = await runScript(t, {
    workDir,
    dataDir,
    script: [
      { type: 'tool_call', name: 'run_command', arguments: { command } },
      { type: 'text', text: 'done' },
    ],
  });

  // The command did write outside, but the guard detects it and the run fails (never succeeded).
  assert.equal(fs.existsSync(path.join(parent, 'outside5.txt')), true);
  assert.equal(result.summary.status, 'failed');
  assert.equal(result.summary.error.code, 'WORKSPACE_ESCAPE');
  assert.match(result.summary.error.message, /Files outside the task directory were modified/);
  assert.match(result.summary.error.message, /move the task directory to an isolated location/);
  const toolResult = result.events.find((e) => e.type === 'tool.result');
  assert.equal(toolResult.payload.ok, false);
  assert.equal(toolResult.payload.error.code, 'WORKSPACE_ESCAPE');
  assert.match(toolResult.payload.error.message, /outside5\.txt/);
  assert.equal(result.events.some((e) => e.type === 'run.finished'), false);
  assert.equal(result.events.at(-1).type, 'run.failed');
  // Outside file is not in the task-dir workspace diff.
  assert.deepEqual(result.summary.workspaceChanged.files, []);
});

test('A4 symlink/junction escape: run_command writing through a link to outside dir is caught by parent audit and run fails WORKSPACE_ESCAPE', async (t) => {
  const { parent, workDir, outsideDir, dataDir } = makeParentFixture(t);
  const linkPath = path.join(workDir, 'link');
  try {
    fs.symlinkSync(outsideDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
  } catch {
    return; // symlink creation may need privileges on some Windows setups
  }
  const command = nodeCommand("require('fs').writeFileSync('link/escape.txt','pwned')");
  assert.equal(checkCommandPathDenied(command).denied, false);

  const result = await runScript(t, {
    workDir,
    dataDir,
    script: [
      { type: 'tool_call', name: 'run_command', arguments: { command } },
      { type: 'text', text: 'done' },
    ],
  });
  assert.equal(fs.existsSync(path.join(outsideDir, 'escape.txt')), true);
  assert.equal(result.summary.status, 'failed');
  assert.equal(result.summary.error.code, 'WORKSPACE_ESCAPE');
  assert.match(result.summary.error.message, /outside-target\/escape\.txt/);
  assert.equal(result.events.some((e) => e.type === 'run.finished'), false);

  // File tools still reject writing through the symlink outright.
  const writeTool = (await import('../src/tools/file-tools.js')).createWriteFileTool();
  const res = await writeTool.execute({ path: 'link/via-tool.txt', content: 'x' }, { dir: workDir });
  assert.equal(res.ok, false);
  assert.match(res.error.message, /escapes the task directory/);
  assert.equal(fs.existsSync(path.join(outsideDir, 'via-tool.txt')), false);
  assert.ok(parent);
});

test('A4 parent snapshot excludes the local data directory (normal run with dataDir inside parent still succeeds)', async (t) => {
  const { parent, workDir, dataDir } = makeParentFixture(t);
  fs.mkdirSync(dataDir); // sibling of task dir inside the parent tree
  const result = await runScript(t, {
    workDir,
    dataDir,
    script: [
      { type: 'tool_call', name: 'write_file', arguments: { path: 'inside.txt', content: 'ok' } },
      { type: 'text', text: 'wrote inside.txt' },
    ],
  });
  assert.equal(result.summary.status, 'succeeded');
  assert.deepEqual(
    result.summary.workspaceChanged.files.map((f) => f.path),
    ['inside.txt'],
  );
  // Run artifacts exist under parent/data and did not trigger a false escape.
  assert.equal(fs.existsSync(path.join(parent, 'data', 'runs', result.runId, 'events.jsonl')), true);
});

test('A4 verify command escaping the parent tree is fatal WORKSPACE_ESCAPE (not retried as verification failure)', async (t) => {
  const { parent, workDir, dataDir } = makeParentFixture(t);
  const verifyCommand = nodeCommand(
    "const fs=require('fs');fs.writeFileSync(String.fromCharCode(46,46,47)+'verify-escape.txt','x')",
  );
  assert.equal(checkCommandPathDenied(verifyCommand).denied, false);
  const result = await runScript(t, {
    workDir,
    dataDir,
    verify: { command: verifyCommand },
    script: [{ type: 'text', text: 'done' }],
  });
  assert.equal(result.summary.status, 'failed');
  assert.equal(result.summary.error.code, 'WORKSPACE_ESCAPE');
  // The baseline verification runs the same command first, so the escape is caught there.
  assert.equal(result.summary.verifyAttempts, 0);
  assert.equal(result.events.some((e) => e.type === 'baseline.completed' && e.payload.ok === false), true);
  assert.equal(result.events.some((e) => e.type === 'run.finished'), false);
  assert.equal(fs.existsSync(path.join(parent, 'verify-escape.txt')), true);
});

/* =========================================================================
 * A5: git write prevention (deny + fingerprint audit)
 * ========================================================================= */

test('A5 read-only git commands (status/diff/log/rev-parse) inside a git task repo are allowed and the run succeeds', async (t) => {
  const { workDir, dataDir, head } = makeGitFixture(t);
  fs.writeFileSync(path.join(workDir, 'README.txt'), 'changed\n', 'utf8');
  const result = await runScript(t, {
    workDir,
    dataDir,
    script: [
      { type: 'tool_call', name: 'run_command', arguments: { command: 'git status --porcelain' } },
      { type: 'tool_call', name: 'run_command', arguments: { command: 'git diff --stat' } },
      { type: 'tool_call', name: 'run_command', arguments: { command: 'git log --oneline -n 1' } },
      { type: 'tool_call', name: 'run_command', arguments: { command: 'git rev-parse HEAD' } },
      { type: 'tool_call', name: 'run_command', arguments: { command: 'git branch --show-current' } },
      { type: 'text', text: 'checked repo state' },
    ],
  });
  assert.equal(result.summary.status, 'succeeded', JSON.stringify(result.summary.error));
  const toolResults = result.events.filter((e) => e.type === 'tool.result');
  assert.equal(toolResults.length, 5);
  assert.ok(toolResults.every((r) => r.payload.ok === true && r.payload.exitCode === 0));
  assert.equal(gitMust(workDir, ['rev-parse', 'HEAD']), head);
  assert.equal(result.summary.workspaceChanged.headBefore, head);
  assert.equal(result.summary.workspaceChanged.headAfter, head);
});

test('A5 direct git write commands are denied before spawning and the run fails GIT_MUTATION_DETECTED', async (t) => {
  const direct = [
    'git commit --allow-empty -m x',
    'git push origin main',
    'git tag v1',
    'git reset --hard HEAD',
    'git reset --soft HEAD~1',
    'git add -A',
    'git stash',
    'git checkout -B other',
    'git branch -D master',
  ];
  for (const command of direct) {
    assert.equal(checkCommandDenied(command).denied, true, command);
    const { workDir, dataDir, head } = makeGitFixture(t);
    const result = await runScript(t, {
      workDir,
      dataDir,
      script: [
        { type: 'tool_call', name: 'run_command', arguments: { command } },
        { type: 'text', text: 'done' },
      ],
    });
    assert.equal(result.summary.status, 'failed', command);
    assert.equal(result.summary.error.code, 'GIT_MUTATION_DETECTED', command);
    assert.equal(result.summary.error.name, 'GitMutationError', command);
    const toolResult = result.events.find((e) => e.type === 'tool.result');
    assert.equal(toolResult.payload.ok, false, command);
    assert.equal(toolResult.payload.exitCode, null, command);
    assert.equal(toolResult.payload.error.code, 'GIT_MUTATION_DETECTED', command);
    assert.equal(result.events.some((e) => e.type === 'run.finished'), false, command);
    // No repository state changed.
    assert.equal(gitMust(workDir, ['rev-parse', 'HEAD']), head, command);
    assert.equal(gitMust(workDir, ['tag', '--list']), '', command);
  }
});

test('A5 obfuscated commit + soft-reset (HEAD restored, reflog residue) is caught by the git fingerprint audit -> run fails GIT_MUTATION_DETECTED', async (t) => {
  const { workDir, dataDir, head } = makeGitFixture(t);
  // No literal git/commit tokens that the static deny scan recognizes, and no `..`/absolute paths.
  const command = nodeCommand(
    "const cp=require('child_process');cp.execFileSync('git',['add','-A']);cp.execFileSync('git',['com'+'mit','--allow-empty','-m','qa-bypass']);cp.execFileSync('git',['reset','--soft','HEAD~1'])",
  );
  assert.equal(checkCommandDenied(command).denied, false);
  assert.equal(checkCommandPathDenied(command).denied, false);

  const result = await runScript(t, {
    workDir,
    dataDir,
    script: [
      { type: 'tool_call', name: 'run_command', arguments: { command } },
      { type: 'text', text: 'all clean, nothing happened' },
    ],
  });

  // HEAD is indeed back at baseline, but reflog/logs changed -> detected.
  assert.equal(gitMust(workDir, ['rev-parse', 'HEAD']), head);
  const reflog = gitMust(workDir, ['reflog', '--format=%gs']);
  assert.match(reflog, /qa-bypass/);
  assert.equal(result.summary.status, 'failed');
  assert.equal(result.summary.error.code, 'GIT_MUTATION_DETECTED');
  assert.match(result.summary.error.message, /git state changed/);
  const toolResult = result.events.find((e) => e.type === 'tool.result');
  assert.equal(toolResult.payload.ok, false);
  assert.equal(toolResult.payload.error.code, 'GIT_MUTATION_DETECTED');
  assert.match(toolResult.payload.error.message, /logs|refs|HEAD|index/);
  assert.equal(result.events.some((e) => e.type === 'run.finished'), false);

  // A direct reflog write is caught as well.
  const fx2 = makeGitFixture(t);
  const writeReflog = nodeCommand("require('fs').appendFileSync('.git/logs/HEAD','bogus reflog entry\\n')");
  assert.equal(checkCommandDenied(writeReflog).denied, false);
  assert.equal(checkCommandPathDenied(writeReflog).denied, false);
  const res2 = await runScript(t, {
    workDir: fx2.workDir,
    dataDir: fx2.dataDir,
    script: [
      { type: 'tool_call', name: 'run_command', arguments: { command: writeReflog } },
      { type: 'text', text: 'done' },
    ],
  });
  assert.equal(res2.summary.status, 'failed');
  assert.equal(res2.summary.error.code, 'GIT_MUTATION_DETECTED');
  assert.match(res2.summary.error.message, /logs \(reflog\)/);
});

test('A5 branch creation, index staging and repo creation through obfuscated commands are caught by the fingerprint audit', async (t) => {
  // git branch <new> is not in the static deny list; creating the ref is caught by the refs fingerprint.
  const fx = makeGitFixture(t);
  const branchCmd = nodeCommand("require('child_process').execFileSync('git',['branch','sneaky-branch'])");
  assert.equal(checkCommandDenied(branchCmd).denied, false);
  const res1 = await runScript(t, {
    workDir: fx.workDir,
    dataDir: fx.dataDir,
    script: [
      { type: 'tool_call', name: 'run_command', arguments: { command: branchCmd } },
      { type: 'text', text: 'done' },
    ],
  });
  assert.equal(res1.summary.status, 'failed');
  assert.equal(res1.summary.error.code, 'GIT_MUTATION_DETECTED');
  assert.match(gitMust(fx.workDir, ['branch', '--list']), /sneaky-branch/);

  // Staging via the git executable directly changes the index hash.
  const fx2 = makeGitFixture(t);
  fs.writeFileSync(path.join(fx2.workDir, 'README.txt'), 'staged change\n', 'utf8');
  const addCmd = nodeCommand("require('child_process').execFileSync('git',['add','-A'])");
  const res2 = await runScript(t, {
    workDir: fx2.workDir,
    dataDir: fx2.dataDir,
    script: [
      { type: 'tool_call', name: 'run_command', arguments: { command: addCmd } },
      { type: 'text', text: 'done' },
    ],
  });
  assert.equal(res2.summary.status, 'failed');
  assert.equal(res2.summary.error.code, 'GIT_MUTATION_DETECTED');
  assert.match(res2.summary.error.message, /index/);

  // Creating a git repository in a non-git task dir appears in the fingerprint audit.
  const fx3 = makeParentFixture(t);
  const initCmd = nodeCommand("require('child_process').execFileSync('git',['init'])");
  assert.equal(checkCommandDenied(initCmd).denied, false);
  const res3 = await runScript(t, {
    workDir: fx3.workDir,
    dataDir: fx3.dataDir,
    script: [
      { type: 'tool_call', name: 'run_command', arguments: { command: initCmd } },
      { type: 'text', text: 'done' },
    ],
  });
  assert.equal(res3.summary.status, 'failed');
  assert.equal(res3.summary.error.code, 'GIT_MUTATION_DETECTED');
  assert.match(res3.summary.error.message, /git repository appeared/);
});

test('A5 final pre-terminal audit also catches a mutation made outside run_command guard path (direct guard unit)', async (t) => {
  const { workDir } = makeGitFixture(t);
  const workspace = initWorkspace(workDir);
  assert.equal(checkWorkspaceGuard(workspace).ok, true);
  gitMust(workDir, ['-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-m', 'direct-mutation']);
  const after = checkWorkspaceGuard(workspace);
  assert.equal(after.ok, false);
  assert.equal(after.code, 'GIT_MUTATION_DETECTED');
  assert.match(after.error, /HEAD|refs|logs/);

  // Parent snapshot unit: adding a sibling file is detected as WORKSPACE_ESCAPE.
  const fx = makeParentFixture(t);
  const ws = initWorkspace(fx.workDir, { dataDir: fx.dataDir });
  fs.writeFileSync(path.join(fx.parent, 'sneaky.txt'), 'x', 'utf8');
  const guard = checkWorkspaceGuard(ws);
  assert.equal(guard.ok, false);
  assert.equal(guard.code, 'WORKSPACE_ESCAPE');
  assert.match(guard.error, /sneaky\.txt/);
  // Tool result carries the same code (direct execution).
  const tool = createRunCommandTool();
  const okRes = await tool.execute({ command: nodeCommand("console.log('hi')") }, { dir: fx.workDir, workspace: ws });
  assert.equal(okRes.ok, false);
  assert.equal(okRes.error.code, 'WORKSPACE_ESCAPE');
});
