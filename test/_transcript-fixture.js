/**
 * Deterministic synthetic session fixture for transcript export tests and
 * evidence. Writes a real dataDir layout (projects.json, sessions.json,
 * runs/<runId>/{events.jsonl,meta.json,actions.jsonl,workspace.patch,artifacts/})
 * without invoking Claude or Codex.
 */

import fs from 'node:fs';
import path from 'node:path';

export const FIXTURE = Object.freeze({
  projectId: 'prj_20261231000000_fixture1',
  projectName: 'Demo Project',
  projectDir: '/tmp/loom-fixture-project',
  sessionId: 'ses_20261231090000_fixture1',
  sessionTitle: '<b>Fixture</b> session',
  claudeSessionId: '11111111-1111-4111-8111-111111111111',
  run1: 'run_20261231090000_aaaaaaaa',
  run2: 'run_20261231091000_bbbbbbbb',
  emptySessionId: 'ses_20261231000000_0000c0de',
});

export const FIXTURE_SECRETS = Object.freeze({
  anthropicToken: 'sk-ant-api03-' + ['QwErTy', '1234567890', 'asdfghjkl'].join(''),
  bearer: ['AbCdEfGh', '1234567890', 'ZyXwVuTs'].join(''),
  password: 'hunter2',
  apiKeyValue: ['fixture', 'api', 'value', '9911'].join('-'),
  urlPassword: ['S3cr3t', 'Url', 'Pw'].join('_'),
  longToken: 'token' + '0123456789' + 'abcdefghijklmnopqrstuvwxyz',
  ghp: 'ghp_' + 'abcdefghijklmnopqrstuvwx' + '123456',
  skProj: 'sk-proj-' + 'Zx9YwVt7Sr6Qp5On4Ml3Kj2',
  githubPat: 'github_pat_' + 'abCdEfGhIjKlMnOpQrStUvWxYz0123456789',
});

export const FIXTURE_SENTINELS = Object.freeze({
  artifact: 'ARTIFACT_SENTINEL_DO_NOT_EMBED',
  patch: 'PATCH_SENTINEL_DO_NOT_EMBED',
});

const T0 = Date.parse('2026-12-31T09:00:00.000Z');
const at = (seconds) => new Date(T0 + seconds * 1000).toISOString();

function envelope(runId, seq, type, payload, seconds) {
  return { v: 1, seq, ts: at(seconds), runId, type, payload };
}

function buildRun1Events() {
  const runId = FIXTURE.run1;
  const sid = FIXTURE.claudeSessionId;
  const goal =
    'Fix slugify so spaces become hyphens. <script>alert("goal-xss")</script> <img src=x onerror="alert(1)">';
  const finalText = 'Fixed slugify and added tests. <script>alert("final-xss")</script>';
  const events = [
    envelope(
      runId,
      1,
      'run.queued',
      {
        task: { goal, agent: { id: 'claude-code', model: 'sonnet' }, permission: 'default' },
        workspace: { dir: FIXTURE.projectDir, baselineHead: 'headbefore1' },
        origin: 'web',
        projectId: FIXTURE.projectId,
        sessionId: FIXTURE.sessionId,
        turnIndex: 1,
        model: 'sonnet',
      },
      0,
    ),
    envelope(runId, 2, 'run.started', {}, 1),
    envelope(runId, 3, 'agent.launched', { agent: { id: 'claude-code', version: '2.1.0' }, cwd: FIXTURE.projectDir, permission: 'default' }, 1),
    envelope(runId, 4, 'agent.session', { sessionId: sid, model: 'claude-sonnet-4-5' }, 2),
    envelope(
      runId,
      5,
      'agent.activity',
      {
        kind: 'thinking',
        summary: 'Planning the change',
        detail: {
          text: `I should inspect slugify.py and run tests. ANTHROPIC_AUTH_TOKEN=${FIXTURE_SECRETS.anthropicToken}`,
        },
        parentToolUseId: null,
        toolUseId: null,
      },
      3,
    ),
    envelope(
      runId,
      6,
      'agent.activity',
      {
        kind: 'message',
        summary: 'Starting',
        detail: {
          text: 'I will update `slugify.py`.\n\n**Plan**: fix spaces and run tests.\n\n<script>alert("assistant-xss")</script>\n\n[bad link](javascript:alert(1))',
        },
        parentToolUseId: null,
        toolUseId: null,
      },
      4,
    ),
    envelope(
      runId,
      7,
      'agent.activity',
      {
        kind: 'tool_use',
        summary: 'Bash: npm test',
        detail: { name: 'Bash', inputSummary: 'npm test', toolUseId: 'toolu_1', toolClass: 'command', command: 'npm test' },
        parentToolUseId: null,
        toolUseId: 'toolu_1',
      },
      5,
    ),
    envelope(
      runId,
      8,
      'user.message',
      { messageId: 'msg_1', text: 'Also add a test for None (queued). password=hunter2', status: 'queued', turnIndex: 1 },
      6,
    ),
    envelope(
      runId,
      9,
      'user.message',
      { messageId: 'msg_1', text: 'Also add a test for None (delivered). password=hunter2', status: 'delivered', turnIndex: 1 },
      7,
    ),
    envelope(
      runId,
      10,
      'agent.activity',
      {
        kind: 'command',
        summary: 'npm test',
        detail: {
          command: 'npm test',
          exitCode: 1,
          ok: false,
          output: `FAIL tests/test_slugify.py\nBearer ${FIXTURE_SECRETS.bearer}\n<img src=x onerror="alert(1)">\noutput line`,
          truncated: { omittedBytes: 2048 },
          artifact: 'tool_outputs/toolu_1.txt',
          sha256: 'a'.repeat(64),
          toolUseId: 'toolu_1',
        },
        parentToolUseId: null,
        toolUseId: 'toolu_1',
      },
      8,
    ),
    envelope(
      runId,
      11,
      'agent.activity',
      {
        kind: 'tool_use',
        summary: 'Edit: src/slugify.py',
        detail: { name: 'Edit', inputSummary: 'replace slugify body', toolUseId: 'toolu_2' },
        parentToolUseId: null,
        toolUseId: 'toolu_2',
      },
      9,
    ),
    envelope(
      runId,
      12,
      'agent.activity',
      {
        kind: 'file_edit',
        summary: 'Edit src/slugify.py',
        detail: { tool: 'Edit', path: 'src/slugify.py', inputSummary: 'replace slugify body', toolUseId: 'toolu_2' },
        parentToolUseId: null,
        toolUseId: 'toolu_2',
      },
      10,
    ),
    envelope(
      runId,
      13,
      'agent.activity',
      {
        kind: 'tool_result',
        summary: 'Edit ok',
        detail: { name: 'Edit', ok: true, outputSummary: 'ok', toolUseId: 'toolu_2' },
        parentToolUseId: null,
        toolUseId: 'toolu_2',
      },
      11,
    ),
    envelope(
      runId,
      14,
      'agent.activity',
      {
        kind: 'subagent',
        summary: 'Subagent: inspect tests',
        detail: {
          description: 'inspect tests',
          prompt: `Inspect tests/test_slugify.py and report cases. API_KEY=${FIXTURE_SECRETS.apiKeyValue}`,
          subagentType: 'Explore',
          inputSummary: 'Inspect tests',
          toolUseId: 'toolu_sub',
        },
        parentToolUseId: null,
        toolUseId: 'toolu_sub',
      },
      12,
    ),
    envelope(
      runId,
      15,
      'agent.activity',
      {
        kind: 'thinking',
        summary: 'Reading tests',
        detail: { text: 'Checking test cases' },
        parentToolUseId: 'toolu_sub',
        toolUseId: null,
      },
      13,
    ),
    envelope(
      runId,
      16,
      'agent.activity',
      {
        kind: 'tool_use',
        summary: 'Read tests',
        detail: { name: 'Read', inputSummary: 'tests/test_slugify.py', toolUseId: 'toolu_sub_read' },
        parentToolUseId: 'toolu_sub',
        toolUseId: 'toolu_sub_read',
      },
      14,
    ),
    envelope(
      runId,
      17,
      'agent.activity',
      {
        kind: 'tool_result',
        summary: 'Read ok',
        detail: { name: 'Read', ok: true, outputSummary: 'def test_slugify(): ...', toolUseId: 'toolu_sub_read' },
        parentToolUseId: 'toolu_sub',
        toolUseId: 'toolu_sub_read',
      },
      15,
    ),
    envelope(
      runId,
      18,
      'agent.activity',
      {
        kind: 'command',
        summary: 'git status',
        detail: { command: 'git status', exitCode: 0, ok: true, output: ' M src/slugify.py', toolUseId: 'toolu_sub_cmd' },
        parentToolUseId: 'toolu_sub',
        toolUseId: 'toolu_sub_cmd',
      },
      16,
    ),
    envelope(
      runId,
      19,
      'agent.activity',
      {
        kind: 'status',
        summary: 'result: success',
        detail: {
          subtype: 'success',
          isError: false,
          finalText,
          usage: { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 400, cache_creation_input_tokens: 50 },
        },
        parentToolUseId: null,
        toolUseId: null,
      },
      17,
    ),
    envelope(runId, 20, 'future.event', { note: 'keep me', label: 'unknown event payload', count: 3 }, 17),
    envelope(
      runId,
      21,
      'workspace.changed',
      {
        files: [
          { path: 'src/slugify.py', change: 'modified', sha256Before: 'b'.repeat(64), sha256After: 'c'.repeat(64) },
          { path: 'tests/test_slugify.py', change: 'added', sha256Before: null, sha256After: 'd'.repeat(64) },
        ],
        patchSha256: 'e'.repeat(64),
        headBefore: 'headbefore1',
        headAfter: 'headafter1',
      },
      18,
    ),
    envelope(
      runId,
      22,
      'workspace.outside_changed',
      { paths: ['../sibling.txt'], gitChanged: false, detail: { added: ['../sibling.txt'], message: 'Files outside the project directory changed' } },
      18,
    ),
    envelope(runId, 23, 'run.finished', { finalText, exitCode: 0 }, 19),
  ];
  return events;
}

function buildRun2Events() {
  const runId = FIXTURE.run2;
  const sid = FIXTURE.claudeSessionId;
  const goal = 'Second turn: run the tests again';
  const events = [
    envelope(
      runId,
      1,
      'run.queued',
      {
        task: { goal, agent: { id: 'claude-code' }, permission: 'default' },
        workspace: { dir: FIXTURE.projectDir, baselineHead: 'headafter1' },
        origin: 'web',
        projectId: FIXTURE.projectId,
        sessionId: FIXTURE.sessionId,
        turnIndex: 2,
        parentRunId: FIXTURE.run1,
        resumeOf: { sessionId: sid, parentRunId: FIXTURE.run1 },
      },
      100,
    ),
    envelope(runId, 2, 'run.started', {}, 101),
    envelope(runId, 3, 'agent.launched', { agent: { id: 'claude-code', version: '2.1.0' }, permission: 'default' }, 101),
    envelope(runId, 4, 'agent.session', { sessionId: sid, model: 'claude-sonnet-4-5' }, 102),
    envelope(
      runId,
      5,
      'agent.activity',
      {
        kind: 'message',
        summary: 'Running tests',
        detail: {
          text:
            `Running the tests again now. https://user:${FIXTURE_SECRETS.urlPassword}@example.com/repo ` +
            `and token example ${FIXTURE_SECRETS.longToken} and ${FIXTURE_SECRETS.ghp} and ${FIXTURE_SECRETS.githubPat} and ${FIXTURE_SECRETS.skProj}\n\n` +
            'Notes: maxTokens: 8192 and inputTokens: 1200 and tokenCount=7 stay intact. The password reset flow uses NormalTokenizer.',
        },
      },
      103,
    ),
    envelope(
      runId,
      6,
      'agent.activity',
      {
        kind: 'command',
        summary: 'npm test',
        detail: { command: 'npm test', exitCode: 1, ok: false, output: 'AssertionError: expected slugify("a b") to equal "a-b"', toolUseId: 'toolu_t2' },
        parentToolUseId: null,
        toolUseId: 'toolu_t2',
      },
      104,
    ),
    envelope(
      runId,
      7,
      'agent.activity',
      {
        kind: 'status',
        summary: 'result: error_during_execution (error)',
        detail: {
          subtype: 'error_during_execution',
          isError: true,
          usage: { input_tokens: 500, output_tokens: 100 },
        },
      },
      105,
    ),
    envelope(
      runId,
      8,
      'workspace.changed',
      { files: [], patchSha256: 'f'.repeat(64), headBefore: 'headafter1', headAfter: 'headafter1' },
      105,
    ),
    envelope(
      runId,
      9,
      'run.failed',
      { error: { message: 'tests still failing', name: 'AgentError', code: 'AGENT_ERROR', exitCode: 1, retryable: false } },
      106,
    ),
  ];
  return events;
}

function writeJsonl(file, records) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${records.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8');
}

function writeRun(dataDir, runId, { events, meta, actions = [], patch = null, artifacts = {} }) {
  const runDir = path.join(dataDir, 'runs', runId);
  fs.mkdirSync(runDir, { recursive: true });
  writeJsonl(path.join(runDir, 'events.jsonl'), events);
  fs.writeFileSync(path.join(runDir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  if (actions.length) writeJsonl(path.join(runDir, 'actions.jsonl'), actions);
  if (patch !== null) fs.writeFileSync(path.join(runDir, 'workspace.patch'), patch, 'utf8');
  for (const [rel, content] of Object.entries(artifacts)) {
    const file = path.join(runDir, 'artifacts', rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, 'utf8');
  }
}

export const HUGE_FIXTURE = Object.freeze({
  sessionId: 'ses_20261231120000_huge1',
  runId: 'run_20261231120000_huge1',
  projectId: 'prj_20261231000000_fixture1',
  projectName: 'Demo Project',
});

/**
 * Synthetic huge session for budget-first / performance tests: one turn with
 * `eventCount` command events whose output is a long pure-letter run (the shape
 * that used to trigger quadratic redaction), optionally followed by a bearer
 * secret line. No Claude/Codex calls.
 */
export function writeHugeTranscriptFixture(dataDir, { eventCount = 700, outputChars = 40 * 1024, withSecret = true } = {}) {
  const root = path.resolve(dataDir);
  fs.mkdirSync(root, { recursive: true });
  const { sessionId, runId, projectId, projectName } = HUGE_FIXTURE;
  const projects = {
    version: 1,
    projects: [
      {
        id: projectId,
        name: projectName,
        dir: '/tmp/loom-huge-project',
        defaultAgent: 'claude-code',
        createdAt: at(0),
        updatedAt: at(0),
      },
    ],
  };
  fs.writeFileSync(path.join(root, 'projects.json'), `${JSON.stringify(projects, null, 2)}\n`, 'utf8');
  const sessions = {
    version: 1,
    sessions: [
      {
        id: sessionId,
        projectId,
        title: 'Huge pure-letter session',
        agent: 'claude-code',
        permission: 'default',
        model: null,
        claudeSessionId: '22222222-2222-4222-8222-222222222222',
        createdAt: at(0),
        updatedAt: at(eventCount + 10),
        turnCount: 1,
        lastStatus: 'succeeded',
        runs: [runId],
      },
    ],
  };
  fs.writeFileSync(path.join(root, 'sessions.json'), `${JSON.stringify(sessions, null, 2)}\n`, 'utf8');

  const output = (withSecret ? `Bearer ${'a'.repeat(24)}\n` : '') + 'Q'.repeat(outputChars);
  const events = [
    envelope(
      runId,
      1,
      'run.queued',
      {
        task: { goal: 'huge pure-letter output', agent: { id: 'claude-code' }, permission: 'default' },
        workspace: { dir: '/tmp/loom-huge-project', baselineHead: 'head0' },
        origin: 'web',
        projectId,
        sessionId,
        turnIndex: 1,
      },
      0,
    ),
    envelope(runId, 2, 'run.started', {}, 1),
    envelope(runId, 3, 'agent.launched', { agent: { id: 'claude-code', version: '2.1.0' }, permission: 'default' }, 1),
    envelope(
      runId,
      4,
      'agent.session',
      { sessionId: '22222222-2222-4222-8222-222222222222', model: 'claude-sonnet-4-5' },
      2,
    ),
  ];
  for (let i = 0; i < eventCount; i += 1) {
    events.push(
      envelope(
        runId,
        5 + i,
        'agent.activity',
        {
          kind: 'command',
          summary: `cmd ${i}`,
          detail: { command: `cmd ${i}`, exitCode: 0, ok: true, output, toolUseId: `toolu_${i}` },
          parentToolUseId: null,
          toolUseId: `toolu_${i}`,
        },
        3 + i,
      ),
    );
  }
  events.push(envelope(runId, 5 + eventCount, 'run.finished', { finalText: 'done', exitCode: 0 }, 4 + eventCount));
  const runDir = path.join(root, 'runs', runId);
  writeJsonl(path.join(runDir, 'events.jsonl'), events);
  fs.writeFileSync(
    path.join(runDir, 'meta.json'),
    `${JSON.stringify(
      {
        runId,
        goal: 'huge pure-letter output',
        projectId,
        sessionId,
        turnIndex: 1,
        sessionModel: 'sonnet',
        agent: {
          id: 'claude-code',
          version: '2.1.0',
          permission: 'default',
          sessionId: '22222222-2222-4222-8222-222222222222',
          model: 'claude-sonnet-4-5',
          requestedModel: 'sonnet',
        },
        status: 'succeeded',
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  return { dataDir: root, sessionId, runId, projectId, projectName };
}

/**
 * Write a rich two-turn session (succeeded then failed, with subagent,
 * appended user message, workspace changes, unknown event, planted secrets,
 * XSS payloads) plus an empty session with no runs.
 */
export function writeTranscriptFixture(dataDir, { sessionId = FIXTURE.sessionId } = {}) {
  const root = path.resolve(dataDir);
  fs.mkdirSync(root, { recursive: true });

  const projects = {
    version: 1,
    projects: [
      {
        id: FIXTURE.projectId,
        name: FIXTURE.projectName,
        dir: FIXTURE.projectDir,
        defaultAgent: 'claude-code',
        createdAt: at(0),
        updatedAt: at(0),
      },
    ],
  };
  fs.writeFileSync(path.join(root, 'projects.json'), `${JSON.stringify(projects, null, 2)}\n`, 'utf8');

  const sessions = {
    version: 1,
    sessions: [
      {
        id: sessionId,
        projectId: FIXTURE.projectId,
        title: FIXTURE.sessionTitle,
        agent: 'claude-code',
        permission: 'default',
        model: 'sonnet',
        claudeSessionId: FIXTURE.claudeSessionId,
        createdAt: at(0),
        updatedAt: at(106),
        turnCount: 2,
        lastStatus: 'failed',
        runs: [FIXTURE.run1, FIXTURE.run2],
      },
      {
        id: FIXTURE.emptySessionId,
        projectId: FIXTURE.projectId,
        title: 'Empty session',
        agent: 'claude-code',
        permission: 'default',
        model: null,
        claudeSessionId: null,
        createdAt: at(200),
        updatedAt: at(200),
        turnCount: 0,
        lastStatus: null,
        runs: [],
      },
    ],
  };
  fs.writeFileSync(path.join(root, 'sessions.json'), `${JSON.stringify(sessions, null, 2)}\n`, 'utf8');

  const run1Events = buildRun1Events();
  writeRun(root, FIXTURE.run1, {
    events: run1Events,
    meta: {
      runId: FIXTURE.run1,
      goal: run1Events[0].payload.task.goal,
      projectId: FIXTURE.projectId,
      sessionId,
      turnIndex: 1,
      parentRunId: null,
      claudeSessionId: FIXTURE.claudeSessionId,
      sessionModel: 'sonnet',
      agent: {
        id: 'claude-code',
        version: '2.1.0',
        permission: 'default',
        sessionId: FIXTURE.claudeSessionId,
        model: 'claude-sonnet-4-5',
        requestedModel: 'sonnet',
      },
      workspace: { dir: FIXTURE.projectDir, baselineHead: 'headbefore1' },
      startedAt: at(1),
      endedAt: at(19),
      durationMs: 18000,
      exitCode: 0,
      status: 'succeeded',
    },
    actions: [
      {
        v: 1,
        seq: 1,
        ts: at(30),
        runId: FIXTURE.run1,
        type: 'export_patch',
        actor: 'user',
        payload: {
          patchFile: 'workspace.patch',
          patchSha256: 'e'.repeat(64),
          files: [{ path: 'src/slugify.py', change: 'modified' }],
        },
      },
    ],
    patch: `diff --git a/src/slugify.py b/src/slugify.py\n+PATCH_SENTINEL_DO_NOT_EMBED\n`,
    artifacts: { 'tool_outputs/toolu_1.txt': 'ARTIFACT_SENTINEL_DO_NOT_EMBED\n' },
  });

  const run2Events = buildRun2Events();
  writeRun(root, FIXTURE.run2, {
    events: run2Events,
    meta: {
      runId: FIXTURE.run2,
      goal: run2Events[0].payload.task.goal,
      projectId: FIXTURE.projectId,
      sessionId,
      turnIndex: 2,
      parentRunId: FIXTURE.run1,
      claudeSessionId: FIXTURE.claudeSessionId,
      sessionModel: 'sonnet',
      agent: {
        id: 'claude-code',
        version: '2.1.0',
        permission: 'default',
        sessionId: FIXTURE.claudeSessionId,
        model: 'claude-sonnet-4-5',
        requestedModel: 'sonnet',
      },
      workspace: { dir: FIXTURE.projectDir, baselineHead: 'headafter1' },
      startedAt: at(101),
      endedAt: at(106),
      durationMs: 5000,
      exitCode: 1,
      status: 'failed',
    },
    patch: 'diff --git a/src/slugify.py b/src/slugify.py\n',
  });

  return { dataDir: root, sessionId, ...FIXTURE };
}
