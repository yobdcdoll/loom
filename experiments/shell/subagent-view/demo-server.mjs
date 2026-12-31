#!/usr/bin/env node
/**
 * Demo server for subagent-view evidence (issue #11, slice 5).
 *
 * Real LOOM web server + real public assets + synthetic session data copied to
 * a temporary data directory + a fake in-process SDK adapter that streams a
 * live subagent run (running -> completed). No real Claude/Codex calls are made.
 *
 * Prints one line `LOOM_DEMO_READY {json}` when ready and stays alive until
 * SIGINT/SIGTERM. Temporary data is removed on exit.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWebServer } from '../../../src/web/server.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = path.join(HERE, 'synthetic-data');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const DEMO = Object.freeze({
  projectId: 'prj_subagent_demo',
  codexProjectId: 'prj_codex_demo',
  sessionId: 'ses_20261231150000_subdemo1',
  codexSessionId: 'ses_20261231150001_codexdemo',
  historyRun1: 'run_20261231150001_hist0001',
  historyRun2: 'run_20261231150002_hist2nd',
  codexRun: 'run_20261231150003_codex001',
});

function copyDir(src, dest, replaceFn = (s) => s) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(from, to, replaceFn);
    else fs.writeFileSync(to, replaceFn(fs.readFileSync(from, 'utf8')), 'utf8');
  }
}

function writeTempFixture(tempRoot) {
  const projectDir = path.join(tempRoot, 'slugify-demo');
  const codexDir = path.join(tempRoot, 'codex-demo');
  for (const dir of [projectDir, codexDir]) {
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
  }
  fs.writeFileSync(path.join(projectDir, 'README.md'), '# Slugify Demo\n\nSmall synthetic project for subagent-view evidence.\n', 'utf8');
  fs.writeFileSync(
    path.join(projectDir, 'src', 'slugify.js'),
    'export function slugify(input) {\n  return String(input).trim().toLowerCase().replace(/\\s+/g, "-");\n}\n',
    'utf8',
  );
  fs.writeFileSync(path.join(projectDir, 'tests', 'test_slugify.py'), 'def test_empty():\n    assert slugify("") == ""\n', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'CHANGELOG.md'), '# Changelog\n\n## 0.0.1\n- Initial release\n', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'src', 'cli.js'), 'export function main(argv) {\n  return argv.includes("--lower");\n}\n', 'utf8');
  fs.writeFileSync(path.join(codexDir, 'README.md'), '# Codex Demo\n', 'utf8');

  const dataDir = path.join(tempRoot, 'data');
  copyDir(FIXTURE_DIR, dataDir, (text) =>
    text
      .replaceAll('__PROJECT_DIR__', projectDir.replace(/\\/g, '\\\\'))
      .replaceAll('__CODEX_PROJECT_DIR__', codexDir.replace(/\\/g, '\\\\')),
  );
  // The replace above escaped Windows backslashes for JSON; normalise via JSON round-trip for JSON files.
  for (const rel of ['projects.json', 'sessions.json']) {
    const file = path.join(dataDir, rel);
    const raw = fs.readFileSync(file, 'utf8');
    try {
      fs.writeFileSync(file, `${JSON.stringify(JSON.parse(raw), null, 2)}\n`, 'utf8');
    } catch {
      /* keep raw */
    }
  }
  for (const runId of [DEMO.historyRun1, DEMO.historyRun2]) {
    const file = path.join(dataDir, 'runs', runId, 'events.jsonl');
    const lines = fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.stringify(JSON.parse(line));
        } catch {
          return line;
        }
      });
    fs.writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');
  }
  return { dataDir, projectDir, codexDir };
}

function makeRunnerAdapters() {
  const profile = {
    default: { id: 'default', label: 'Edit files and run commands', description: 'Synthetic demo profile', isSandbox: false },
  };
  const claude = {
    id: 'claude-code',
    displayName: 'Claude Code',
    permissionProfiles: profile,
    models: [
      { value: null, displayName: 'Default model', isDefault: true },
      { value: 'sonnet', displayName: 'Sonnet' },
    ],
    capabilities: { supportsFollowup: true, supportsSubagents: true },
    detect: () => ({ available: true, version: '2.1.0' }),
    async runSession(opts) {
      const sid = opts.resume || opts.sessionId || 'demo-session-uuid';
      const aborted = () => Boolean(opts.signal?.aborted);
      const emit = async (kind, payload) => {
        if (aborted()) return false;
        opts.onEvent({ type: 'agent.activity', payload: { kind, ...payload } });
        return true;
      };
      opts.onSpawn?.({ pid: 4242, command: 'demo-claude', args: [] });
      opts.onEvent({ type: 'agent.session', payload: { sessionId: sid, model: 'claude-sonnet-4-5' } });
      await sleep(120);
      await emit('message', {
        summary: 'Dispatching subagents',
        detail: { text: 'I will inspect the slugify code with a subagent first.' },
      });
      await sleep(180);
      await emit('subagent', {
        summary: 'Subagent: Search files related to slugify',
        parentToolUseId: null,
        toolUseId: 'toolu_live_explore_1',
        detail: {
          description: 'Search files related to slugify',
          prompt: 'Find the slugify implementation and its tests.\nReport back concisely.',
          name: 'Agent',
          inputSummary: 'Search files related to slugify',
          toolUseId: 'toolu_live_explore_1',
          subagentType: 'Explore',
          runInBackground: false,
        },
      });
      await sleep(260);
      await emit('thinking', {
        summary: 'Look in src and tests',
        parentToolUseId: 'toolu_live_explore_1',
        toolUseId: null,
        detail: { text: 'Check src/ and tests/ for slugify references.' },
      });
      await sleep(240);
      await emit('tool_use', {
        summary: 'Bash: ls tests',
        parentToolUseId: 'toolu_live_explore_1',
        toolUseId: 'toolu_live_bash_1',
        detail: { name: 'Bash', inputSummary: 'ls tests', toolUseId: 'toolu_live_bash_1', toolClass: 'command' },
      });
      await sleep(220);
      await emit('command', {
        summary: 'ls tests',
        parentToolUseId: 'toolu_live_explore_1',
        toolUseId: 'toolu_live_bash_1',
        detail: { command: 'ls tests', exitCode: 0, ok: true, output: 'test_slugify.py\n', toolUseId: 'toolu_live_bash_1' },
      });
      await sleep(220);
      await emit('message', {
        summary: 'Found slugify files',
        parentToolUseId: 'toolu_live_explore_1',
        toolUseId: null,
        detail: { text: 'Found `src/slugify.js` and `tests/test_slugify.py`.' },
      });
      await sleep(1400);
      if (aborted()) return { status: 'cancelled', isError: false, finalText: null, exitCode: null, sessionId: sid, spawned: true, pid: 4242 };
      await emit('tool_result', {
        summary: 'Agent ok: found slugify files',
        parentToolUseId: null,
        toolUseId: 'toolu_live_explore_1',
        detail: {
          name: 'Agent',
          ok: true,
          outputSummary:
            'Found the slugify implementation and tests:\n\n- `src/slugify.js` — trims and lowercases input\n- `tests/test_slugify.py` — covers empty input and whitespace',
          toolUseId: 'toolu_live_explore_1',
        },
      });
      await sleep(240);
      await emit('subagent', {
        summary: 'Subagent: Plan the regression tests',
        parentToolUseId: null,
        toolUseId: 'toolu_live_plan_1',
        detail: {
          description: 'Plan the regression tests',
          prompt: 'List the regression tests to add for slugify.',
          name: 'Agent',
          inputSummary: 'Plan the regression tests',
          toolUseId: 'toolu_live_plan_1',
          subagentType: 'Plan',
          runInBackground: false,
        },
      });
      await sleep(260);
      await emit('message', {
        summary: 'Test plan',
        parentToolUseId: 'toolu_live_plan_1',
        toolUseId: null,
        detail: { text: 'Add tests for empty input, leading/trailing spaces and tabs.' },
      });
      await sleep(260);
      await emit('tool_result', {
        summary: 'Agent ok: test plan ready',
        parentToolUseId: null,
        toolUseId: 'toolu_live_plan_1',
        detail: {
          name: 'Agent',
          ok: true,
          outputSummary: '1. Empty input\n2. Leading/trailing spaces\n3. Tabs and repeated whitespace',
          toolUseId: 'toolu_live_plan_1',
        },
      });
      await sleep(260);
      await emit('message', {
        summary: 'Live run complete',
        detail: { text: 'The live subagents finished; the plan is ready to apply.' },
      });
      return {
        status: 'completed',
        isError: false,
        finalText: 'Live subagents finished: `src/slugify.js` and `tests/test_slugify.py` were inspected and a test plan is ready.',
        exitCode: 0,
        sessionId: sid,
        spawned: true,
        pid: 4242,
      };
    },
  };
  const codex = {
    id: 'codex',
    displayName: 'Codex',
    permissionProfiles: profile,
    models: [{ value: null, displayName: 'Default model', isDefault: true }],
    capabilities: { supportsFollowup: false, supportsSubagents: false },
    detect: () => ({ available: true, version: '0.9.0' }),
    async runSession(opts) {
      const sid = opts.resume || 'thread_demo';
      opts.onSpawn?.({ pid: 5252, command: 'demo-codex', args: [] });
      opts.onEvent({ type: 'agent.session', payload: { sessionId: sid, model: 'gpt-5-codex' } });
      await sleep(120);
      opts.onEvent({
        type: 'agent.activity',
        payload: { kind: 'message', summary: 'Working', detail: { text: 'Working on it.' } },
      });
      await sleep(120);
      opts.onEvent({
        type: 'agent.activity',
        payload: { kind: 'command', summary: 'ls', detail: { command: 'ls', exitCode: 0, ok: true, output: 'README.md\n' } },
      });
      return { status: 'completed', isError: false, finalText: 'Done.', exitCode: 0, sessionId: sid, spawned: true, pid: 5252 };
    },
  };
  return { claude, codex };
}

async function main() {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-subagent-view-demo-'));
  const { dataDir, projectDir, codexDir } = writeTempFixture(tempRoot);
  const { claude, codex } = makeRunnerAdapters();
  const adapters = [claude, codex];
  const app = createWebServer({
    dataDir,
    agents: {
      listAgents: () => adapters,
      getAgent: (id) => adapters.find((a) => a.id === id) ?? null,
    },
  });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  process.stdout.write(
    `LOOM_DEMO_READY ${JSON.stringify({
      url: base,
      dataDir,
      projectDir,
      codexDir,
      sessionId: DEMO.sessionId,
      codexSessionId: DEMO.codexSessionId,
      projectId: DEMO.projectId,
      codexProjectId: DEMO.codexProjectId,
      historyRun1: DEMO.historyRun1,
      historyRun2: DEMO.historyRun2,
      codexRun: DEMO.codexRun,
    })}\n`,
  );

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try {
      await app.shutdown();
    } catch {
      /* ignore */
    }
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((err) => {
  process.stderr.write(`${err?.stack ?? err}\n`);
  process.exit(1);
});
