import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import sdkAdapter from '../src/agents/claude-sdk.js';
import * as claudeSdk from '../src/agents/claude-sdk.js';
import { selectAdapter } from '../src/agents/index.js';
import { runTask } from '../src/runner.js';
import { readEvents } from '../src/events.js';
import { replayEvents } from '../src/replay.js';
import { makeTempDir, waitFor } from './_helpers.js';

const INIT = {
  type: 'system',
  subtype: 'init',
  cwd: '/proj',
  session_id: 'sess-sdk-runner-1',
  model: 'model-sdk',
  claude_code_version: '2.1.357',
  permissionMode: 'acceptEdits',
  tools: ['Read', 'Bash'],
};
const streamEvent = (event) => ({ type: 'stream_event', event, session_id: 'sess-sdk-runner-1', uuid: 'u' });
const assistantFrame = (messageId, content) => ({
  type: 'assistant',
  message: { id: messageId, role: 'assistant', model: 'model-sdk', content },
  parent_tool_use_id: null,
  session_id: 'sess-sdk-runner-1',
  uuid: 'u',
});
const userToolResult = (toolUseId, content, isError) => ({
  type: 'user',
  message: {
    role: 'user',
    content: [
      { type: 'tool_result', tool_use_id: toolUseId, content, ...(isError === undefined ? {} : { is_error: isError }) },
    ],
  },
  parent_tool_use_id: null,
  session_id: 'sess-sdk-runner-1',
  uuid: 'u',
});
const resultMsg = (overrides = {}) => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  session_id: 'sess-sdk-runner-1',
  result: 'all done',
  usage: { input_tokens: 11, output_tokens: 3 },
  total_cost_usd: 0.02,
  duration_ms: 1234,
  num_turns: 3,
  permission_denials: [],
  ...overrides,
});

const FAKE_ENTRY = { command: 'C:/fake/claude.exe', prefixArgs: [], kind: 'native', sourcePath: 'C:/fake/claude.exe', via: 'test' };

function makeSdkHarness({ messages = [], exitCode = 0, detect, entry = FAKE_ENTRY, queryFactory } = {}) {
  const state = {
    queryCalls: [],
    interruptCalls: 0,
    closeCalls: 0,
    spawnCalls: [],
    childPid: 9001,
    exitFn: null,
    killed: [],
  };
  const spawnClaude = (spawnOptions, depsArg) => {
    state.spawnCalls.push({ spawnOptions, depsArg });
    return {
      pid: state.childPid,
      once: (event, fn) => {
        if (event === 'exit') state.exitFn = fn;
      },
    };
  };
  const exit = (code = exitCode, signal = null) => state.exitFn?.(code, signal);
  const defaultQuery = (params) => {
    state.queryCalls.push(params);
    return {
      interrupt() {
        state.interruptCalls += 1;
        return Promise.resolve();
      },
      close() {
        state.closeCalls += 1;
      },
      async *[Symbol.asyncIterator]() {
        params.options.spawnClaudeCodeProcess({ command: 'ignored', args: ['--output-format', 'stream-json'], cwd: params.options.cwd, env: {} });
        for (const item of messages) {
          if (typeof item === 'function') await item(params, state);
          else yield item;
        }
        if (exitCode !== null) exit(exitCode, null);
      },
    };
  };
  const query = typeof queryFactory === 'function' ? queryFactory(state, defaultQuery) : defaultQuery;
  const adapter = {
    ...sdkAdapter,
    detect: () =>
      detect ?? {
        id: 'claude-code',
        available: true,
        command: FAKE_ENTRY.command,
        version: '2.1.357',
        kind: 'native',
        sdkVersion: claudeSdk.SDK_VERSION,
      },
    runSession: (opts) => claudeSdk.runSession({ ...opts, deps: { query, spawnClaude, killTree: (pid) => state.killed.push(pid), entry, exitWaitMs: 5 } }),
  };
  return { adapter, state, exit };
}

test('sdk adapter + runner success: events, approval, artifacts, patch, meta.providerHandle, live===replay', async (t) => {
  const dir = makeTempDir(t, 'loom-sdk-run-');
  const dataDir = makeTempDir(t, 'loom-sdk-data-');
  const harness = makeSdkHarness({
    messages: [
      INIT,
      async (params) => {
        // Simulate the CLI asking permission for a Bash call (canUseTool auto-allows + records).
        const res = await params.options.canUseTool('Bash', { command: 'echo hi' }, { description: 'run echo' });
        assert.equal(res.behavior, 'allow');
        const q = await params.options.canUseTool('AskUserQuestion', { questions: [{ question: 'Pick one?' }] }, {});
        assert.equal(q.behavior, 'allow');
      },
      streamEvent({ type: 'message_start', message: { id: 'msg_a', model: 'model-sdk' } }),
      streamEvent({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
      streamEvent({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'work' } }),
      assistantFrame('msg_a', [{ type: 'text', text: 'working on it' }]),
      streamEvent({ type: 'content_block_stop', index: 0 }),
      assistantFrame('msg_b', [{ type: 'tool_use', id: 'call_b', name: 'Bash', input: { command: 'echo hi', description: 'say hi' } }]),
      userToolResult('call_b', 'hi\n', false),
      assistantFrame('msg_c', [{ type: 'tool_use', id: 'call_e', name: 'Edit', input: { file_path: 'slugify.py', old_string: 'a', new_string: 'b' } }]),
      userToolResult('call_e', 'The file slugify.py has been updated successfully.'),
      async (params) => {
        fs.writeFileSync(path.join(params.options.cwd, 'hello.txt'), 'from sdk\n');
      },
      resultMsg({ result: 'all done' }),
    ],
  });

  const result = await runTask({
    goal: 'fix things via sdk',
    dir,
    projectId: 'prj_sdk',
    dataDir,
    adapter: harness.adapter,
    origin: 'test',
  });
  const { events, summary, logPath, metaPath, runDir } = result;

  assert.equal(summary.status, 'succeeded');
  assert.equal(summary.legacy, false);
  assert.equal(summary.goal, 'fix things via sdk');
  assert.equal(summary.projectId, 'prj_sdk');
  assert.equal(summary.exitCode, 0);
  assert.equal(summary.finalText, 'all done');
  assert.deepEqual(summary.agent, {
    id: 'claude-code',
    permission: 'default',
    version: '2.1.357',
    sessionId: 'sess-sdk-runner-1',
    model: 'model-sdk',
  });
  assert.equal(summary.filesChanged.length, 1);
  assert.equal(summary.filesChanged[0].path, 'hello.txt');
  assert.equal(summary.filesChanged[0].change, 'added');
  assert.equal(summary.commands.length, 1);
  assert.equal(summary.commands[0].command, 'echo hi');
  assert.equal(summary.commands[0].exitCode, 0);
  assert.equal(summary.commands[0].ok, true);
  assert.equal(summary.commands[0].output, 'hi\n');
  assert.equal(summary.commands[0].artifact, 'artifacts/call_b.txt');
  assert.ok(summary.kindCounts.approval >= 1);
  assert.ok(summary.kindCounts.question >= 1);
  assert.equal(summary.usage.input_tokens, 11);

  // Event sequence / vocabulary.
  assert.equal(events[0].type, 'run.queued');
  assert.deepEqual(events[0].payload.task, { goal: 'fix things via sdk', agent: { id: 'claude-code' }, permission: 'default' });
  assert.equal(events[1].type, 'run.started');
  assert.equal(events[2].type, 'agent.launched');
  assert.deepEqual(events[2].payload, {
    agent: { id: 'claude-code', version: '2.1.357' },
    cwd: dir,
    permission: 'default',
  });
  assert.ok(events.some((e) => e.type === 'agent.session' && e.payload.sessionId === 'sess-sdk-runner-1' && e.payload.model === 'model-sdk'));
  const kinds = events.filter((e) => e.type === 'agent.activity').map((e) => e.payload.kind);
  assert.ok(kinds.includes('approval'));
  assert.ok(kinds.includes('question'));
  assert.ok(kinds.includes('message'));
  assert.ok(kinds.includes('tool_use'));
  assert.ok(kinds.includes('command'));
  assert.ok(kinds.includes('file_edit'));
  assert.ok(kinds.includes('tool_result'));
  assert.ok(kinds.includes('status'));
  assert.equal(events.at(-2).type, 'workspace.changed');
  assert.equal(events.at(-1).type, 'run.finished');
  assert.deepEqual(events.at(-1).payload, { finalText: 'all done', exitCode: 0 });
  events.forEach((e, i) => assert.equal(e.seq, i + 1));

  // Artifacts: full outputs saved under runDir/artifacts.
  assert.equal(fs.readFileSync(path.join(runDir, 'artifacts', 'call_b.txt'), 'utf8'), 'hi\n');
  assert.equal(fs.readFileSync(path.join(runDir, 'artifacts', 'call_e.txt'), 'utf8'), 'The file slugify.py has been updated successfully.');

  // Workspace patch + meta.json.
  assert.ok(fs.existsSync(path.join(runDir, 'workspace.patch')));
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  assert.equal(meta.status, 'succeeded');
  assert.equal(meta.goal, 'fix things via sdk');
  assert.equal(meta.projectId, 'prj_sdk');
  assert.equal(meta.agent.id, 'claude-code');
  assert.equal(meta.agent.permission, 'default');
  assert.equal(meta.agent.version, '2.1.357');
  assert.equal(meta.agent.sessionId, 'sess-sdk-runner-1');
  assert.equal(meta.agent.model, 'model-sdk');
  assert.equal(meta.agent.providerHandle.type, 'claude-agent-sdk');
  assert.equal(meta.agent.providerHandle.nativeSessionId, 'sess-sdk-runner-1');
  assert.equal(meta.agent.providerHandle.pid, 9001);
  assert.equal(meta.agent.providerHandle.command, 'C:/fake/claude.exe');
  assert.equal(meta.agent.providerHandle.sdkVersion, claudeSdk.SDK_VERSION);
  assert.equal(meta.exitCode, 0);
  assert.equal(typeof meta.durationMs, 'number');
  assert.equal(meta.usage.input_tokens, 11);

  // Query options built by the adapter for this run.
  assert.equal(harness.state.queryCalls.length, 1);
  const opts = harness.state.queryCalls[0].options;
  assert.equal(opts.cwd, dir);
  assert.match(opts.sessionId, /^[0-9a-f-]{36}$/);
  assert.equal(opts.resume, undefined);
  assert.equal(opts.permissionMode, 'acceptEdits');
  assert.equal(typeof opts.canUseTool, 'function');
  assert.equal(opts.includePartialMessages, true);
  assert.equal(typeof opts.spawnClaudeCodeProcess, 'function');
  assert.equal(harness.state.spawnCalls[0].depsArg.entry, FAKE_ENTRY);

  // Live summary === replay summary.
  assert.deepEqual(replayEvents(readEvents(logPath)), summary);
});

test('sdk adapter + runner (model + read-only): queryOptions.model passthrough, meta.agent.model/requestedModel, read-only canUseTool denies writes', async (t) => {
  const dir = makeTempDir(t, 'loom-sdk-model-');
  const dataDir = makeTempDir(t, 'loom-sdk-data-');
  const harness = makeSdkHarness({
    messages: [INIT, assistantFrame('msg_m', [{ type: 'text', text: 'model done' }]), resultMsg({ result: 'model done' })],
  });
  const result = await runTask({
    goal: 'use a specific model',
    dir,
    dataDir,
    adapter: harness.adapter,
    model: 'opus',
    permission: 'read-only',
    origin: 'test',
  });
  assert.equal(result.summary.status, 'succeeded');
  const opts = harness.state.queryCalls[0].options;
  assert.equal(opts.model, 'opus');
  assert.equal(opts.permissionMode, 'default');
  assert.equal(opts.allowDangerouslySkipPermissions, undefined);
  assert.equal(typeof opts.canUseTool, 'function');
  // Read-only handler: reads allowed, writes/Bash denied.
  assert.equal((await opts.canUseTool('Read', { file_path: 'a.txt' }, {})).behavior, 'allow');
  const deniedWrite = await opts.canUseTool('Write', { file_path: 'a.txt', content: 'x' }, {});
  assert.equal(deniedWrite.behavior, 'deny');
  const deniedBash = await opts.canUseTool('Bash', { command: 'echo hi > a.txt' }, {});
  assert.equal(deniedBash.behavior, 'deny');

  const meta = JSON.parse(fs.readFileSync(result.metaPath, 'utf8'));
  assert.equal(meta.sessionModel, 'opus');
  assert.equal(meta.agent.requestedModel, 'opus');
  // INIT reports the actual model (model-sdk), which replaces the requested one.
  assert.equal(meta.agent.model, 'model-sdk');
  const queued = result.events[0];
  assert.equal(queued.type, 'run.queued');
  assert.deepEqual(queued.payload.task.agent, { id: 'claude-code', model: 'opus' });
  assert.equal(queued.payload.model, 'opus');
  // Live === replay still holds with the extra fields.
  assert.deepEqual(replayEvents(readEvents(result.logPath)), result.summary);
});

test('sdk adapter + runner: result is_error -> run.failed AGENT_ERROR(agent_error); nonzero exit w/o result -> nonzero_exit', async (t) => {
  const dir = makeTempDir(t, 'loom-sdk-fail-');
  const dataDir = makeTempDir(t, 'loom-sdk-data-');

  const errHarness = makeSdkHarness({
    messages: [INIT, resultMsg({ subtype: 'error_max_turns', is_error: true, result: undefined, errors: ['Reached max turns'] })],
    exitCode: 0,
  });
  const r1 = await runTask({ goal: 'fail logically', dir, dataDir, adapter: errHarness.adapter });
  assert.equal(r1.summary.status, 'failed');
  assert.equal(r1.summary.exitCode, 0);
  assert.equal(r1.summary.error.code, 'AGENT_ERROR');
  assert.equal(r1.summary.error.reason, 'agent_error');
  assert.equal(r1.summary.error.exitCode, 0);
  assert.match(r1.summary.error.message, /error_max_turns/);
  assert.match(r1.summary.error.message, /Reached max turns/);
  assert.equal(r1.events.at(-1).type, 'run.failed');
  const meta1 = JSON.parse(fs.readFileSync(r1.metaPath, 'utf8'));
  assert.equal(meta1.status, 'failed');
  assert.equal(meta1.error.code, 'AGENT_ERROR');

  const nzHarness = makeSdkHarness({ messages: [INIT], exitCode: 3 });
  const r2 = await runTask({ goal: 'crash', dir, dataDir, adapter: nzHarness.adapter });
  assert.equal(r2.summary.status, 'failed');
  assert.equal(r2.summary.exitCode, 3);
  assert.equal(r2.summary.error.code, 'AGENT_ERROR');
  assert.equal(r2.summary.error.reason, 'nonzero_exit');
  assert.equal(r2.summary.error.exitCode, 3);
  assert.match(r2.summary.error.message, /code 3/);
  assert.equal(r2.events.at(-1).type, 'run.failed');
});

test('sdk adapter + runner: spawn failures (detect unavailable, pre-spawn query throw) and adapter error after spawn', async (t) => {
  const dir = makeTempDir(t, 'loom-sdk-spawn-');
  const dataDir = makeTempDir(t, 'loom-sdk-data-');

  const unavailable = makeSdkHarness({ detect: { id: 'claude-code', available: false, reason: 'claude executable not found on PATH' } });
  const r1 = await runTask({ goal: 'x', dir, dataDir, adapter: unavailable.adapter });
  assert.equal(r1.summary.status, 'failed');
  assert.equal(r1.summary.error.code, 'SPAWN_FAILED');
  assert.match(r1.summary.error.message, /not found/);
  assert.deepEqual(r1.events.map((e) => e.type), ['run.queued', 'run.failed']);
  assert.equal(unavailable.state.queryCalls.length, 0);

  const preSpawn = makeSdkHarness({
    queryFactory: (state) => (params) => {
      state.queryCalls.push(params);
      return {
        async *[Symbol.asyncIterator]() {
          throw new Error('spawn hook broke');
        },
      };
    },
  });
  const r2 = await runTask({ goal: 'x', dir, dataDir, adapter: preSpawn.adapter });
  assert.equal(r2.summary.status, 'failed');
  assert.equal(r2.summary.error.code, 'SPAWN_FAILED');
  assert.equal(r2.summary.error.message, 'spawn hook broke');
  assert.deepEqual(r2.events.map((e) => e.type), ['run.queued', 'run.failed']);
  const meta2 = JSON.parse(fs.readFileSync(r2.metaPath, 'utf8'));
  assert.equal(meta2.status, 'failed');

  const postSpawn = makeSdkHarness({
    queryFactory: (state) => (params) => {
      state.queryCalls.push(params);
      return {
        async *[Symbol.asyncIterator]() {
          params.options.spawnClaudeCodeProcess({ command: 'ignored', args: [], cwd: dir, env: {} });
          yield INIT;
          state.exitFn?.(1, null);
          throw new Error('adapter exploded');
        },
      };
    },
  });
  const r3 = await runTask({ goal: 'x', dir, dataDir, adapter: postSpawn.adapter });
  assert.equal(r3.summary.status, 'failed');
  assert.equal(r3.summary.error.code, 'ADAPTER_ERROR');
  assert.equal(r3.summary.error.reason, 'adapter_error');
  assert.match(r3.summary.error.message, /adapter exploded/);
  assert.equal(r3.summary.exitCode, 1);
  const types3 = r3.events.map((e) => e.type);
  assert.ok(types3.includes('run.started'));
  assert.ok(types3.includes('workspace.changed'));
  assert.equal(types3.at(-1), 'run.failed');
});

test('sdk adapter + runner: cancellation interrupts query, aborts, kills tree, records cancelled with workspace.changed', async (t) => {
  const dir = makeTempDir(t, 'loom-sdk-cancel-');
  const dataDir = makeTempDir(t, 'loom-sdk-data-');
  const harness = makeSdkHarness({
    exitCode: null,
    messages: [
      INIT,
      async (params) => {
        fs.writeFileSync(path.join(params.options.cwd, 'partial.txt'), 'written before cancel\n');
        await new Promise((resolve, reject) => {
          const sig = params.options.abortController.signal;
          const fail = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          if (sig.aborted) fail();
          else sig.addEventListener('abort', fail, { once: true });
        });
      },
    ],
  });
  const controller = new AbortController();
  const promise = runTask({
    goal: 'slow sdk job',
    dir,
    dataDir,
    adapter: harness.adapter,
    signal: controller.signal,
  });

  // Wait until the session event was appended (agent running).
  await waitFor(() => {
    const runsRoot = path.join(dataDir, 'runs');
    if (!fs.existsSync(runsRoot)) return false;
    const ids = fs.readdirSync(runsRoot);
    if (ids.length === 0) return false;
    const file = path.join(runsRoot, ids[0], 'events.jsonl');
    if (!fs.existsSync(file)) return false;
    try {
      return readEvents(file).some((e) => e.type === 'agent.session');
    } catch {
      return false;
    }
  }, { label: 'agent.session event' });

  controller.abort('user-cancelled');
  const result = await promise;

  assert.equal(result.summary.status, 'cancelled');
  assert.equal(result.summary.cancelledReason, 'cancelled_by_user');
  const types = result.events.map((e) => e.type);
  assert.ok(types.includes('agent.session'));
  assert.ok(types.includes('workspace.changed'));
  assert.equal(types.at(-1), 'run.cancelled');
  assert.equal(result.events.at(-1).payload.reason, 'cancelled_by_user');
  assert.ok(result.summary.filesChanged.some((f) => f.path === 'partial.txt'));
  assert.equal(harness.state.interruptCalls >= 1, true);
  assert.deepEqual(harness.state.killed, [9001]);
  const meta = JSON.parse(fs.readFileSync(result.metaPath, 'utf8'));
  assert.equal(meta.status, 'cancelled');
});

test('sdk adapter + runner: resume passes options.resume and records resumeOf.parentRunId; new run gets LOOM session UUID', async (t) => {
  const dir = makeTempDir(t, 'loom-sdk-resume-');
  const dataDir = makeTempDir(t, 'loom-sdk-data-');

  const resumed = makeSdkHarness({
    messages: [
      { ...INIT, session_id: 'prev-sess-7' },
      resultMsg({ session_id: 'prev-sess-7', result: 'continued' }),
    ],
    exitCode: 0,
  });
  const r1 = await runTask({
    goal: 'keep going',
    dir,
    dataDir,
    adapter: resumed.adapter,
    resumeOf: { sessionId: 'prev-sess-7', parentRunId: 'run_parent_x' },
  });
  assert.equal(r1.summary.status, 'succeeded');
  assert.equal(r1.summary.finalText, 'continued');
  assert.equal(r1.summary.parentRunId, 'run_parent_x');
  assert.deepEqual(r1.summary.resumeOf, { sessionId: 'prev-sess-7', parentRunId: 'run_parent_x' });
  assert.deepEqual(r1.events[0].payload.resumeOf, { sessionId: 'prev-sess-7', parentRunId: 'run_parent_x' });
  assert.equal(r1.events[0].payload.parentRunId, 'run_parent_x');
  assert.equal(r1.summary.agent.sessionId, 'prev-sess-7');
  const opts1 = resumed.state.queryCalls[0].options;
  assert.equal(opts1.resume, 'prev-sess-7');
  assert.equal(opts1.sessionId, undefined);

  const fresh = makeSdkHarness({ messages: [INIT, resultMsg()], exitCode: 0 });
  const r2 = await runTask({ goal: 'new session', dir, dataDir, adapter: fresh.adapter });
  assert.equal(r2.summary.status, 'succeeded');
  assert.equal(r2.events[0].payload.resumeOf, undefined);
  const opts2 = fresh.state.queryCalls[0].options;
  assert.match(opts2.sessionId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(opts2.resume, undefined);
  const meta2 = JSON.parse(fs.readFileSync(r2.metaPath, 'utf8'));
  assert.equal(meta2.agent.sessionId, 'sess-sdk-runner-1'); // SDK-reported session id is authoritative
  assert.equal(meta2.agent.providerHandle.nativeSessionId, 'sess-sdk-runner-1');
});

test('registry selection: SDK is primary; LOOM_CLAUDE_BIN / LOOM_CLAUDE_IMPL=direct select the direct fallback', () => {
  const primary = selectAdapter('claude-code', { env: {} });
  assert.equal(typeof primary.runSession, 'function');
  assert.equal(typeof primary.buildLaunch, 'undefined');

  const viaBin = selectAdapter('claude-code', { env: { LOOM_CLAUDE_BIN: 'C:/x/claude.js' } });
  assert.equal(typeof viaBin.buildLaunch, 'function');
  assert.equal(typeof viaBin.runSession, 'undefined');

  const viaDirect = selectAdapter('claude-code', { env: { LOOM_CLAUDE_IMPL: 'direct' } });
  assert.equal(typeof viaDirect.buildLaunch, 'function');

  const viaSdk = selectAdapter('claude-code', { env: { LOOM_CLAUDE_IMPL: 'sdk', LOOM_CLAUDE_BIN: 'C:/x/claude.js' } });
  assert.equal(typeof viaSdk.runSession, 'function');

  assert.equal(selectAdapter('nope', { env: {} }), null);
});

test('sdk adapter + runner subagent: parent_tool_use_id flows to events/summary/meta; main steps + finalText stay clean', async (t) => {
  const dir = makeTempDir(t, 'loom-sdk-sub-');
  const dataDir = makeTempDir(t, 'loom-sdk-sub-data-');
  const AGENT_ID = 'call_agent_1';
  const SUB_CMD = 'call_sub_bash_1';
  const withParent = (msg, parent) => ({ ...msg, parent_tool_use_id: parent });
  const harness = makeSdkHarness({
    messages: [
      INIT,
      assistantFrame('m1', [
        {
          type: 'tool_use',
          id: AGENT_ID,
          name: 'Agent',
          input: { description: '检查测试', prompt: '看看 tests', subagent_type: 'Explore' },
        },
      ]),
      withParent(
        assistantFrame('s1', [
          { type: 'thinking', thinking: '先列目录' },
          { type: 'tool_use', id: SUB_CMD, name: 'Bash', input: { command: 'ls tests' } },
        ]),
        AGENT_ID,
      ),
      withParent(userToolResult(SUB_CMD, 'test_a.py\n'), AGENT_ID),
      withParent(assistantFrame('s2', [{ type: 'text', text: 'tests/test_a.py 存在。' }]), AGENT_ID),
      userToolResult(AGENT_ID, 'tests/test_a.py 存在。'),
      assistantFrame('m2', [{ type: 'text', text: 'main answer only' }]),
      resultMsg({ result: 'main answer only' }),
    ],
  });

  const result = await runTask({
    goal: 'use a subagent',
    dir,
    dataDir,
    adapter: harness.adapter,
    origin: 'test',
  });
  const { summary, events, logPath, metaPath } = result;

  assert.equal(summary.status, 'succeeded');
  assert.equal(summary.finalText, 'main answer only');
  assert.equal(summary.subagentCount, 1);
  assert.equal(summary.subagentActivityCount, 4); // thinking + tool_use + command + message
  assert.equal(summary.activityCount, 4); // subagent call + main tool_result + main message + status
  assert.equal(summary.kindCounts.subagent, 1);
  assert.equal(summary.kindCounts.message, 1);
  assert.deepEqual(summary.commands, []);
  assert.equal(summary.subagentCommands.length, 1);
  assert.equal(summary.subagentCommands[0].command, 'ls tests');
  assert.equal(summary.subagentCommands[0].parentToolUseId, AGENT_ID);

  const acts = events.filter((e) => e.type === 'agent.activity').map((e) => e.payload);
  const sub = acts.find((a) => a.kind === 'subagent');
  assert.equal(sub.parentToolUseId, null);
  assert.equal(sub.toolUseId, AGENT_ID);
  assert.equal(sub.detail.description, '检查测试');
  assert.equal(sub.detail.subagentType, 'Explore');
  assert.equal(sub.detail.prompt, '看看 tests');
  const nested = acts.filter((a) => a.parentToolUseId === AGENT_ID);
  assert.deepEqual(
    nested.map((a) => a.kind),
    ['thinking', 'tool_use', 'command', 'message'],
  );
  assert.ok(nested.some((a) => a.kind === 'message' && a.detail.text === 'tests/test_a.py 存在。'));

  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  assert.equal(meta.subagentCount, 1);
  assert.equal(meta.subagentActivityCount, 4);
  assert.deepEqual(replayEvents(readEvents(logPath)), summary);
});
