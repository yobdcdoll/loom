#!/usr/bin/env node
/**
 * Generates deterministic synthetic session data for the subagent-view
 * evidence (issue #11). No real Claude/Codex calls are made.
 *
 * Writes: synthetic-data/projects.json, sessions.json, runs/<run>/events.jsonl + meta.json
 * Project directories are placeholders (`__PROJECT_DIR__`, `__CODEX_PROJECT_DIR__`)
 * replaced by demo-server.mjs with a temporary directory.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'synthetic-data');
const T0 = Date.parse('2026-12-31T15:00:00.000Z');
const at = (sec) => new Date(T0 + sec * 1000).toISOString();

const PROJECT_ID = 'prj_subagent_demo';
const CODEX_PROJECT_ID = 'prj_codex_demo';
const SESSION_ID = 'ses_20261231150000_subdemo1';
const CODEX_SESSION_ID = 'ses_20261231150001_codexdemo';
const RUN_HIST_1 = 'run_20261231150001_hist0001';
const RUN_HIST_2 = 'run_20261231150002_hist2nd';
const RUN_CODEX = 'run_20261231150003_codex001';

const CLAUDE_SESSION_UUID = '33333333-3333-4333-8333-333333333333';

function envelope(runId, seq, type, payload, sec) {
  return { v: 1, seq, ts: at(sec), runId, type, payload };
}

function act(kind, payload) {
  return { kind, ...payload };
}

function buildRun({ runId, seqOffset = 0, sessionId, projectId, turnIndex, goal, permDir = '__PROJECT_DIR__', events, meta }) {
  const list = [];
  let seq = 1;
  const push = (type, payload, sec) => list.push(envelope(runId, seq++, type, payload, sec));
  push(
    'run.queued',
    {
      task: { goal, agent: { id: meta.agent.id, model: null }, permission: 'default' },
      workspace: { dir: permDir },
      origin: 'web',
      projectId,
      sessionId,
      turnIndex,
      model: null,
    },
    meta.startSec,
  );
  push('run.started', {}, meta.startSec + 1);
  push('agent.launched', { agent: { id: meta.agent.id, version: meta.agent.version }, cwd: permDir, permission: 'default' }, meta.startSec + 1);
  push('agent.session', { sessionId: meta.agent.sessionId, model: meta.agent.model }, meta.startSec + 1);
  for (const [sec, type, payload] of events) {
    if (type === 'finished' || type === 'run.finished') push('run.finished', payload, meta.startSec + sec);
    else push('agent.activity', payload, meta.startSec + sec);
  }
  return {
    events: list,
    meta: {
      runId,
      goal,
      projectId,
      sessionId,
      turnIndex,
      claudeSessionId: meta.agent.sessionId,
      agent: meta.agent,
      workspace: { dir: permDir },
      startedAt: at(meta.startSec + 1),
      endedAt: at(meta.endSec),
      durationMs: (meta.endSec - (meta.startSec + 1)) * 1000,
      exitCode: 0,
      status: 'succeeded',
    },
  };
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

// ---- Turn 1: Explore + Plan subagents (cross-turn total >= 2) ----
const turn1Events = [
  [2, 'activity', act('message', { summary: 'Split the work', detail: { text: "I'll split this into an Explore pass and a small Plan." } })],
  [
    3,
    'activity',
    act('subagent', {
      summary: 'Subagent: Search files related to slugify',
      parentToolUseId: null,
      toolUseId: 'toolu_hist_explore_1',
      detail: {
        description: 'Search files related to slugify',
        prompt: 'Find the slugify implementation and its tests.\nReport the file paths and key functions.',
        name: 'Agent',
        inputSummary: 'Search files related to slugify',
        toolUseId: 'toolu_hist_explore_1',
        subagentType: 'Explore',
        runInBackground: false,
      },
    }),
  ],
  [
    4,
    'activity',
    act('thinking', {
      summary: 'Check src/ and tests/',
      parentToolUseId: 'toolu_hist_explore_1',
      toolUseId: null,
      detail: { text: 'Check src/ and tests/ for slugify references.' },
    }),
  ],
  [
    4.5,
    'activity',
    act('tool_use', {
      summary: 'Read: src/slugify.js',
      parentToolUseId: 'toolu_hist_explore_1',
      toolUseId: 'toolu_hist_read_1',
      detail: { name: 'Read', inputSummary: 'src/slugify.js', toolUseId: 'toolu_hist_read_1', toolClass: 'tool' },
    }),
  ],
  [
    5,
    'activity',
    act('tool_result', {
      summary: 'Read ok',
      parentToolUseId: 'toolu_hist_explore_1',
      toolUseId: 'toolu_hist_read_1',
      detail: {
        name: 'Read',
        ok: true,
        outputSummary: 'export function slugify(input) {\n  return String(input).trim().toLowerCase().replace(/\\s+/g, "-");\n}',
        toolUseId: 'toolu_hist_read_1',
      },
    }),
  ],
  [
    5.5,
    'activity',
    act('tool_use', {
      summary: 'Bash: ls tests',
      parentToolUseId: 'toolu_hist_explore_1',
      toolUseId: 'toolu_hist_cmd_1',
      detail: { name: 'Bash', inputSummary: 'ls tests', toolUseId: 'toolu_hist_cmd_1', toolClass: 'command' },
    }),
  ],
  [
    6,
    'activity',
    act('command', {
      summary: 'ls tests',
      parentToolUseId: 'toolu_hist_explore_1',
      toolUseId: 'toolu_hist_cmd_1',
      detail: {
        command: 'ls tests',
        exitCode: 0,
        ok: true,
        output: 'test_slugify.py\ntest_cli.py\n',
        toolUseId: 'toolu_hist_cmd_1',
      },
    }),
  ],
  [
    6.5,
    'activity',
    act('message', {
      summary: 'Found slugify files',
      parentToolUseId: 'toolu_hist_explore_1',
      toolUseId: null,
      detail: { text: 'Found `src/slugify.js`, `tests/test_slugify.py` and `tests/test_cli.py`.' },
    }),
  ],
  [
    8,
    'activity',
    act('tool_result', {
      summary: 'Agent ok: found implementation and tests',
      parentToolUseId: null,
      toolUseId: 'toolu_hist_explore_1',
      detail: {
        name: 'Agent',
        ok: true,
        outputSummary:
          'Found the slugify implementation and tests:\n\n- `src/slugify.js` — `slugify(input)` trims and lowercases.\n- `tests/test_slugify.py` — edge cases for whitespace\n- `tests/test_cli.py` — CLI entry point',
        toolUseId: 'toolu_hist_explore_1',
      },
    }),
  ],
  [
    9,
    'activity',
    act('subagent', {
      summary: 'Subagent: Plan the slugify fix',
      parentToolUseId: null,
      toolUseId: 'toolu_hist_plan_1',
      detail: {
        description: 'Plan the slugify fix',
        prompt: 'Propose the smallest safe fix for slugify edge cases and list the tests to add.',
        name: 'Agent',
        inputSummary: 'Plan the slugify fix',
        toolUseId: 'toolu_hist_plan_1',
        subagentType: 'Plan',
        runInBackground: false,
      },
    }),
  ],
  [
    9.5,
    'activity',
    act('thinking', {
      summary: 'Draft the plan',
      parentToolUseId: 'toolu_hist_plan_1',
      toolUseId: null,
      detail: { text: 'Normalize whitespace first, then lowercase; cover empty input and tabs.' },
    }),
  ],
  [
    10,
    'activity',
    act('message', {
      summary: 'Plan draft',
      parentToolUseId: 'toolu_hist_plan_1',
      toolUseId: null,
      detail: { text: 'Plan: normalize whitespace then lowercase; add tests for empty input and tabs.' },
    }),
  ],
  [
    13,
    'activity',
    act('tool_result', {
      summary: 'Agent ok: plan ready',
      parentToolUseId: null,
      toolUseId: 'toolu_hist_plan_1',
      detail: {
        name: 'Agent',
        ok: true,
        outputSummary:
          '1. Normalize whitespace in `slugify`\n2. Keep existing CLI behavior\n3. Add tests for empty input and tabs',
        toolUseId: 'toolu_hist_plan_1',
      },
    }),
  ],
  [14, 'activity', act('message', { summary: 'Applying plan', detail: { text: 'Both subagents are done. Applying the plan now.' } })],
  [15, 'finished', { finalText: 'Fixed edge cases in `slugify` and added regression tests.', exitCode: 0 }],
];

// ---- Turn 2: nested subagent + background subagent ----
const turn2Events = [
  [1, 'activity', act('message', { summary: 'Audit CLI', detail: { text: 'Let me audit the CLI entry point and the changelog in parallel.' } })],
  [
    2,
    'activity',
    act('subagent', {
      summary: 'Subagent: Audit CLI entry point',
      parentToolUseId: null,
      toolUseId: 'toolu_hist_t2_root',
      detail: {
        description: 'Audit CLI entry point',
        prompt: 'Check src/cli.js for argument handling, especially --lower and --strict.',
        name: 'Agent',
        inputSummary: 'Audit CLI entry point',
        toolUseId: 'toolu_hist_t2_root',
        subagentType: 'Explore',
        runInBackground: false,
      },
    }),
  ],
  [
    3,
    'activity',
    act('subagent', {
      summary: 'Subagent: Draft fix plan',
      parentToolUseId: 'toolu_hist_t2_root',
      toolUseId: 'toolu_hist_t2_nested',
      detail: {
        description: 'Draft fix plan',
        prompt: 'Draft a plan for the CLI fix.',
        name: 'Agent',
        inputSummary: 'Draft fix plan',
        toolUseId: 'toolu_hist_t2_nested',
        subagentType: 'Plan',
        runInBackground: false,
      },
    }),
  ],
  [
    3.5,
    'activity',
    act('thinking', {
      summary: 'Nested plan',
      parentToolUseId: 'toolu_hist_t2_nested',
      toolUseId: null,
      detail: { text: 'Validate --lower before calling slugify.' },
    }),
  ],
  [
    4,
    'activity',
    act('message', {
      summary: 'Nested plan ready',
      parentToolUseId: 'toolu_hist_t2_nested',
      toolUseId: null,
      detail: { text: 'Nested plan ready: validate `--lower` before calling `slugify`.' },
    }),
  ],
  [
    5,
    'activity',
    act('tool_result', {
      summary: 'Agent ok: nested plan',
      parentToolUseId: 'toolu_hist_t2_root',
      toolUseId: 'toolu_hist_t2_nested',
      detail: {
        name: 'Agent',
        ok: true,
        outputSummary: 'Nested plan: validate `--lower` before calling `slugify`.',
        toolUseId: 'toolu_hist_t2_nested',
      },
    }),
  ],
  [
    6,
    'activity',
    act('message', {
      summary: 'Nested plan looks good',
      parentToolUseId: 'toolu_hist_t2_root',
      toolUseId: null,
      detail: { text: 'The nested plan looks good; the CLI parses `--lower` correctly.' },
    }),
  ],
  [
    7,
    'activity',
    act('tool_result', {
      summary: 'Agent ok: root audit complete',
      parentToolUseId: null,
      toolUseId: 'toolu_hist_t2_root',
      detail: {
        name: 'Agent',
        ok: true,
        outputSummary: 'Root audit complete: `--lower` is parsed; one gap in `--strict` handling.',
        toolUseId: 'toolu_hist_t2_root',
      },
    }),
  ],
  [
    2.5,
    'activity',
    act('subagent', {
      summary: 'Subagent: Check changelog',
      parentToolUseId: null,
      toolUseId: 'toolu_hist_t2_bg',
      detail: {
        description: 'Check changelog',
        prompt: 'Read CHANGELOG.md and report whether the slugify fix is listed.',
        name: 'Agent',
        inputSummary: 'Check changelog',
        toolUseId: 'toolu_hist_t2_bg',
        subagentType: 'Explore',
        runInBackground: true,
      },
    }),
  ],
  [
    4.5,
    'activity',
    act('command', {
      summary: 'cat CHANGELOG.md',
      parentToolUseId: 'toolu_hist_t2_bg',
      toolUseId: 'toolu_hist_t2_bg_cmd',
      detail: {
        command: 'cat CHANGELOG.md',
        exitCode: 0,
        ok: true,
        output: '# Changelog\n\n## 0.0.1\n- Initial release\n',
        toolUseId: 'toolu_hist_t2_bg_cmd',
      },
    }),
  ],
  [
    6.5,
    'activity',
    act('message', {
      summary: 'No changelog entry',
      parentToolUseId: 'toolu_hist_t2_bg',
      toolUseId: null,
      detail: { text: 'The changelog does not mention the slugify fix yet.' },
    }),
  ],
  [
    8,
    'activity',
    act('tool_result', {
      summary: 'Agent ok: changelog checked',
      parentToolUseId: null,
      toolUseId: 'toolu_hist_t2_bg',
      detail: {
        name: 'Agent',
        ok: true,
        outputSummary: 'CHANGELOG has no entry for this fix yet.',
        toolUseId: 'toolu_hist_t2_bg',
      },
    }),
  ],
  [9, 'activity', act('message', { summary: 'Audit recorded', detail: { text: 'Audit findings recorded.' } })],
  [10, 'finished', { finalText: 'Audited the CLI entry point and changelog; next step is to add the `--strict` note.', exitCode: 0 }],
];

// sort activities by timestamp keeping seq order stable
function sortEvents(events) {
  return events
    .map((e, i) => ({ ...e, _i: i }))
    .sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts) || a._i - b._i)
    .map(({ _i, ...rest }) => rest);
}

const run1 = buildRun({
  runId: RUN_HIST_1,
  sessionId: SESSION_ID,
  projectId: PROJECT_ID,
  turnIndex: 1,
  goal: 'Fix slugify edge cases and add tests',
  events: turn1Events,
  meta: {
    startSec: 0,
    endSec: 15,
    agent: { id: 'claude-code', version: '2.1.0', permission: 'default', sessionId: CLAUDE_SESSION_UUID, model: 'claude-sonnet-4-5', requestedModel: null },
  },
});
const run2 = buildRun({
  runId: RUN_HIST_2,
  sessionId: SESSION_ID,
  projectId: PROJECT_ID,
  turnIndex: 2,
  goal: 'Also check the CLI entry point and changelog',
  events: turn2Events,
  meta: {
    startSec: 30,
    endSec: 40,
    agent: { id: 'claude-code', version: '2.1.0', permission: 'default', sessionId: CLAUDE_SESSION_UUID, model: 'claude-sonnet-4-5', requestedModel: null },
  },
});

// ---- Codex session: no subagent events ----
const codexEvents = [
  [2, 'activity', act('message', { summary: 'Working', detail: { text: 'I will list the project files.' } })],
  [
    3,
    'activity',
    act('tool_use', {
      summary: 'shell: ls',
      parentToolUseId: null,
      toolUseId: 'cx_hist_1',
      detail: { name: 'shell', inputSummary: 'ls', toolUseId: 'cx_hist_1', toolClass: 'command' },
    }),
  ],
  [
    4,
    'activity',
    act('command', {
      summary: 'ls',
      parentToolUseId: null,
      toolUseId: 'cx_hist_1',
      detail: { command: 'ls', exitCode: 0, ok: true, output: 'README.md\nsrc\n', toolUseId: 'cx_hist_1' },
    }),
  ],
  [5, 'activity', act('message', { summary: 'Done', detail: { text: 'Listed the project files.' } })],
  [6, 'finished', { finalText: 'Listed the project files.', exitCode: 0 }],
];
const runCodex = buildRun({
  runId: RUN_CODEX,
  sessionId: CODEX_SESSION_ID,
  projectId: CODEX_PROJECT_ID,
  turnIndex: 1,
  goal: 'List the project files',
  permDir: '__CODEX_PROJECT_DIR__',
  events: codexEvents,
  meta: {
    startSec: 0,
    endSec: 6,
    agent: { id: 'codex', version: '0.9.0', permission: 'default', sessionId: 'thread_demo_1', model: 'gpt-5-codex', requestedModel: null },
  },
});

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

writeJson(path.join(OUT, 'projects.json'), {
  version: 1,
  projects: [
    {
      id: PROJECT_ID,
      name: 'Subagent Demo',
      dir: '__PROJECT_DIR__',
      defaultAgent: 'claude-code',
      createdAt: at(0),
      updatedAt: at(42),
    },
    {
      id: CODEX_PROJECT_ID,
      name: 'Codex Demo',
      dir: '__CODEX_PROJECT_DIR__',
      defaultAgent: 'codex',
      createdAt: at(0),
      updatedAt: at(6),
    },
  ],
});

writeJson(path.join(OUT, 'sessions.json'), {
  version: 1,
  sessions: [
    {
      id: SESSION_ID,
      projectId: PROJECT_ID,
      title: 'Fix slugify edge cases',
      agent: 'claude-code',
      permission: 'default',
      model: null,
      claudeSessionId: CLAUDE_SESSION_UUID,
      createdAt: at(0),
      updatedAt: at(42),
      turnCount: 2,
      lastStatus: 'succeeded',
      runs: [RUN_HIST_1, RUN_HIST_2],
    },
    {
      id: CODEX_SESSION_ID,
      projectId: CODEX_PROJECT_ID,
      title: 'Codex session without subagents',
      agent: 'codex',
      permission: 'default',
      model: null,
      claudeSessionId: 'thread_demo_1',
      createdAt: at(0),
      updatedAt: at(6),
      turnCount: 1,
      lastStatus: 'succeeded',
      runs: [RUN_CODEX],
    },
  ],
});

for (const run of [run1, run2, runCodex]) {
  const dir = path.join(OUT, 'runs', run.meta.runId);
  fs.mkdirSync(dir, { recursive: true });
  const events = sortEvents(run.events);
  // Re-sequence after sorting so seq stays 1..N.
  events.forEach((ev, idx) => {
    ev.seq = idx + 1;
  });
  fs.writeFileSync(path.join(dir, 'events.jsonl'), `${events.map((e) => JSON.stringify(e)).join('\n')}\n`, 'utf8');
  writeJson(path.join(dir, 'meta.json'), run.meta);
}

process.stdout.write(`Wrote synthetic data to ${OUT}\n`);
