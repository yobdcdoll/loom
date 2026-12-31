import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { EventLog } from '../src/events.js';
import { replayEvents } from '../src/replay.js';
import sdkAdapter, {
  createEventNormalizer,
  createPermissionHandler,
  createReadOnlyPermissionHandler,
  createStderrHandler,
  sdkPermissionConfig,
  listModels,
  resetModelsCache,
  normalizeModels,
  FALLBACK_MODELS,
  boundOutputText,
  sha256Hex,
  runSession,
  SDK_VERSION,
} from '../src/agents/claude-sdk.js';

const SESSION_ID = 'sess-sdk-1';
const MODEL = 'model-sdk';

const INIT = {
  type: 'system',
  subtype: 'init',
  cwd: '/proj',
  session_id: SESSION_ID,
  model: MODEL,
  claude_code_version: '2.1.357',
  permissionMode: 'acceptEdits',
  tools: ['Read', 'Bash'],
};
const streamEvent = (event) => ({ type: 'stream_event', event, session_id: SESSION_ID, uuid: 'u' });
const assistantFrame = (messageId, content) => ({
  type: 'assistant',
  message: { id: messageId, role: 'assistant', model: MODEL, content },
  parent_tool_use_id: null,
  session_id: SESSION_ID,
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
  session_id: SESSION_ID,
  uuid: 'u',
});
const resultMsg = (overrides = {}) => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  session_id: SESSION_ID,
  result: 'done',
  usage: { input_tokens: 10, output_tokens: 2 },
  total_cost_usd: 0.0123,
  duration_ms: 1234,
  num_turns: 2,
  permission_denials: [],
  ...overrides,
});

function collectNormalizer({ artifactsDir = null } = {}) {
  const events = [];
  const normalizer = createEventNormalizer({
    onEvent: (ev) => events.push(ev),
    artifactsDir,
    sessionId: null,
  });
  const feed = (...msgs) => {
    for (const msg of msgs) normalizer.handle(msg);
  };
  const acts = (kind) => events.filter((e) => e.type === 'agent.activity' && e.payload.kind === kind);
  return { normalizer, events, feed, acts };
}

function tempDir(t, prefix = 'loom-sdk-artifacts-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  });
  return dir;
}

test('normalizer: init emits agent.session once; streamed text reconciles with assistant frame exactly once', () => {
  const { normalizer, events, feed, acts } = collectNormalizer();

  feed(INIT, { type: 'system', subtype: 'hook_started' }, { type: 'system', subtype: 'thinking_tokens' });
  const sessions = events.filter((e) => e.type === 'agent.session');
  assert.equal(sessions.length, 1);
  assert.deepEqual(sessions[0].payload, { sessionId: SESSION_ID, model: MODEL });

  // Frame arrives BEFORE content_block_stop (observed real SDK ordering).
  feed(
    streamEvent({ type: 'message_start', message: { id: 'msg_1', model: MODEL } }),
    streamEvent({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
    streamEvent({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hel' } }),
    streamEvent({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo' } }),
    assistantFrame('msg_1', [{ type: 'text', text: 'Hello' }]),
    streamEvent({ type: 'content_block_stop', index: 0 }),
    streamEvent({ type: 'message_stop' }),
  );
  const messages = acts('message');
  assert.equal(messages.length, 1);
  assert.equal(messages[0].payload.summary, 'Hello');
  assert.equal(messages[0].payload.detail.text, 'Hello');
  assert.equal(messages[0].payload.detail.sha256, sha256Hex('Hello'));

  // Frame arrives AFTER content_block_stop (stop emits from accumulated deltas; frame must not duplicate).
  feed(
    streamEvent({ type: 'message_start', message: { id: 'msg_2', model: MODEL } }),
    streamEvent({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
    streamEvent({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'World' } }),
    streamEvent({ type: 'content_block_stop', index: 0 }),
    assistantFrame('msg_2', [{ type: 'text', text: 'World' }]),
    streamEvent({ type: 'message_stop' }),
  );
  const allMessages = acts('message');
  assert.equal(allMessages.length, 2);
  assert.equal(allMessages[1].payload.detail.text, 'World');
  normalizer.flush();
  assert.equal(acts('message').length, 2); // flush adds nothing
});

test('normalizer: thinking + Bash tool_use -> command with exitCode/output; no duplicate entries', (t) => {
  const artifactsDir = tempDir(t);
  const { normalizer, feed, acts } = collectNormalizer({ artifactsDir });
  feed(INIT);

  feed(
    streamEvent({ type: 'message_start', message: { id: 'msg_3', model: MODEL } }),
    streamEvent({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }),
    streamEvent({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Let me ' } }),
    streamEvent({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'check.' } }),
    assistantFrame('msg_3', [{ type: 'thinking', thinking: 'Let me check.', signature: '' }]),
    streamEvent({ type: 'content_block_stop', index: 0 }),
    streamEvent({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'call_1', name: 'Bash', input: {} } }),
    streamEvent({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"command":"ls' } }),
    streamEvent({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: ' -la"}' } }),
    assistantFrame('msg_3', [
      { type: 'tool_use', id: 'call_1', name: 'Bash', input: { command: 'ls -la', description: 'list files' } },
    ]),
    streamEvent({ type: 'content_block_stop', index: 1 }),
    streamEvent({ type: 'message_delta', delta: { stop_reason: 'tool_use' } }),
    streamEvent({ type: 'message_stop' }),
  );

  const thinking = acts('thinking');
  assert.equal(thinking.length, 1);
  assert.equal(thinking[0].payload.detail.text, 'Let me check.');

  const toolUses = acts('tool_use');
  assert.equal(toolUses.length, 1);
  assert.equal(toolUses[0].payload.detail.name, 'Bash');
  assert.equal(toolUses[0].payload.detail.inputSummary, 'ls -la');
  assert.equal(toolUses[0].payload.detail.toolUseId, 'call_1');
  assert.equal(toolUses[0].payload.detail.toolClass, 'command');
  assert.equal(toolUses[0].payload.summary, 'Bash: ls -la');

  // Tool result attaches by tool_use_id and becomes a command event.
  feed(userToolResult('call_1', 'Exit code 1\nboom from tests', true));
  const commands = acts('command');
  assert.equal(commands.length, 1);
  const c = commands[0].payload.detail;
  assert.equal(c.command, 'ls -la');
  assert.equal(c.exitCode, 1);
  assert.equal(c.ok, false);
  assert.equal(c.output, 'Exit code 1\nboom from tests');
  assert.equal(c.toolUseId, 'call_1');
  assert.equal(c.description, 'list files');
  assert.equal(c.sha256, sha256Hex('Exit code 1\nboom from tests'));
  assert.equal(c.artifact, 'artifacts/call_1.txt');
  assert.equal(fs.readFileSync(path.join(artifactsDir, 'call_1.txt'), 'utf8'), 'Exit code 1\nboom from tests');
  assert.equal(acts('tool_result').length, 0);
  assert.equal(acts('command').length, 1);

  normalizer.flush();
  assert.equal(acts('command').length, 1);
  assert.equal(acts('thinking').length, 1);
  assert.equal(acts('tool_use').length, 1);
});

test('normalizer: Edit/Write -> file_edit, other tools -> tool_use + tool_result (attached by tool_use_id)', (t) => {
  const artifactsDir = tempDir(t);
  const { feed, acts } = collectNormalizer({ artifactsDir });
  feed(INIT);
  feed(
    assistantFrame('msg_4', [
      { type: 'tool_use', id: 'call_edit', name: 'Edit', input: { file_path: '/proj/slugify.py', old_string: 'a', new_string: 'b' } },
    ]),
    assistantFrame('msg_4', [
      { type: 'tool_use', id: 'call_read', name: 'Read', input: { file_path: '/proj/README.md' } },
    ]),
    userToolResult('call_edit', 'The file /proj/slugify.py has been updated successfully.'),
    userToolResult('call_read', '# Task: slugify'),
    // Replayed history frames are ignored.
    { ...userToolResult('call_edit', 'duplicate replay'), isReplay: true },
  );

  const edits = acts('file_edit');
  assert.equal(edits.length, 1);
  assert.equal(edits[0].payload.detail.tool, 'Edit');
  assert.equal(edits[0].payload.detail.path, '/proj/slugify.py');
  assert.equal(edits[0].payload.summary, 'Edit /proj/slugify.py');

  const toolUses = acts('tool_use');
  assert.equal(toolUses.length, 1);
  assert.equal(toolUses[0].payload.detail.name, 'Read');
  assert.equal(toolUses[0].payload.detail.inputSummary, '/proj/README.md');

  const results = acts('tool_result');
  assert.equal(results.length, 2);
  assert.equal(results[0].payload.detail.name, 'Edit');
  assert.equal(results[0].payload.detail.ok, true);
  assert.equal(results[0].payload.detail.outputSummary, 'The file /proj/slugify.py has been updated successfully.');
  assert.equal(results[0].payload.detail.artifact, 'artifacts/call_edit.txt');
  assert.equal(results[1].payload.detail.name, 'Read');
  assert.equal(results[1].payload.detail.outputSummary, '# Task: slugify');
});

test('normalizer: PowerShell is command-class; Bash success gives exitCode 0; unknown tool_result still emitted', () => {
  const { feed, acts } = collectNormalizer();
  feed(INIT);
  feed(
    assistantFrame('msg_5', [{ type: 'tool_use', id: 'call_ps', name: 'PowerShell', input: { command: 'dir' } }]),
    userToolResult('call_ps', 'ok'),
    userToolResult('call_orphan', 'orphan output'),
  );
  const commands = acts('command');
  assert.equal(commands.length, 1);
  assert.equal(commands[0].payload.detail.command, 'dir');
  assert.equal(commands[0].payload.detail.exitCode, 0);
  assert.equal(commands[0].payload.detail.ok, true);
  const results = acts('tool_result');
  assert.equal(results.length, 1);
  assert.equal(results[0].payload.detail.name, null);
  assert.equal(results[0].payload.detail.outputSummary, 'orphan output');
});

test('normalizer: flush() emits accumulated stream-only blocks once (cancel/interrupted streams do not lose content)', () => {
  const { normalizer, feed, acts } = collectNormalizer();
  feed(INIT);
  feed(
    streamEvent({ type: 'message_start', message: { id: 'msg_partial', model: MODEL } }),
    streamEvent({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
    streamEvent({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'partial ' } }),
    streamEvent({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'answer' } }),
    streamEvent({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'call_cut', name: 'Bash', input: {} } }),
    streamEvent({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"command":"echo hi"}' } }),
  );
  assert.equal(acts('message').length, 0); // nothing complete yet
  normalizer.flush();
  const messages = acts('message');
  assert.equal(messages.length, 1);
  assert.equal(messages[0].payload.detail.text, 'partial answer');
  const toolUses = acts('tool_use');
  assert.equal(toolUses.length, 1);
  assert.equal(toolUses[0].payload.detail.name, 'Bash');
  assert.equal(toolUses[0].payload.detail.inputSummary, 'echo hi');
  normalizer.flush();
  assert.equal(acts('message').length, 1);
  assert.equal(acts('tool_use').length, 1);

  // A later complete assistant frame for an already-emitted block does not duplicate.
  feed(assistantFrame('msg_partial', [{ type: 'text', text: 'partial answer' }]));
  assert.equal(acts('message').length, 1);
});

test('normalizer: result success/error emits status + extracted finalText, is_error, usage', () => {
  const ok = collectNormalizer();
  ok.feed(INIT, resultMsg());
  const statusOk = ok.acts('status');
  assert.equal(statusOk.length, 1);
  assert.equal(statusOk[0].payload.detail.subtype, 'success');
  assert.equal(statusOk[0].payload.detail.isError, false);
  assert.equal(statusOk[0].payload.detail.finalText, 'done');
  assert.deepEqual(statusOk[0].payload.detail.usage, { input_tokens: 10, output_tokens: 2 });
  assert.equal(statusOk[0].payload.detail.totalCostUsd, 0.0123);
  assert.equal(ok.normalizer.summary().result.isError, false);
  assert.equal(ok.normalizer.summary().sessionId, SESSION_ID);

  const bad = collectNormalizer();
  bad.feed(
    INIT,
    resultMsg({ subtype: 'error_max_turns', is_error: true, result: undefined, errors: ['Reached max turns'] }),
  );
  const statusBad = bad.acts('status');
  assert.equal(statusBad.length, 1);
  assert.equal(statusBad[0].payload.detail.isError, true);
  assert.equal(statusBad[0].payload.detail.subtype, 'error_max_turns');
  assert.equal(statusBad[0].payload.detail.finalText, 'Reached max turns');
  assert.deepEqual(statusBad[0].payload.detail.errors, ['Reached max turns']);
  assert.equal(bad.normalizer.summary().result.isError, true);
  assert.equal(bad.normalizer.summary().result.finalText, 'Reached max turns');
});

test('sdkPermissionConfig + createPermissionHandler: default auto-allows & records approval/question; full-access bypasses', async () => {
  assert.deepEqual(sdkPermissionConfig('default'), {
    permissionMode: 'acceptEdits',
    allowDangerouslySkipPermissions: false,
    useCanUseTool: true,
  });
  assert.deepEqual(sdkPermissionConfig('full-access'), {
    permissionMode: 'bypassPermissions',
    allowDangerouslySkipPermissions: true,
    useCanUseTool: false,
  });
  assert.throws(() => sdkPermissionConfig('workspace-write'), /unknown permission profile/);

  const activities = [];
  const canUseTool = createPermissionHandler({ onActivity: (p) => activities.push(p) });
  const allow = await canUseTool('Bash', { command: 'rm -rf tmp' }, { description: 'remove tmp', title: 'Run command' });
  assert.deepEqual(allow, { behavior: 'allow', updatedInput: { command: 'rm -rf tmp' } });
  assert.equal(activities.length, 1);
  assert.equal(activities[0].kind, 'approval');
  assert.match(activities[0].summary, /approval: Bash/);
  assert.equal(activities[0].detail.tool, 'Bash');
  assert.equal(activities[0].detail.inputSummary, 'rm -rf tmp');
  assert.equal(activities[0].detail.decision, 'allow');
  assert.equal(activities[0].detail.description, 'remove tmp');

  const question = await canUseTool(
    'AskUserQuestion',
    { questions: [{ question: 'Which file?', options: [{ label: 'a' }] }] },
    {},
  );
  assert.equal(question.behavior, 'allow');
  assert.equal(activities[1].kind, 'question');
  assert.equal(activities[1].detail.questions.length, 1);
  assert.equal(activities[1].detail.tool, 'AskUserQuestion');

  // Descriptions remain honest: non-sandbox.
  assert.equal(sdkAdapter.permissionProfiles.default.isSandbox, false);
  assert.match(sdkAdapter.permissionProfiles.default.description, /not an OS sandbox|outside the project directory/);
  assert.equal(sdkAdapter.permissionProfiles.default.label, 'Edit files and run commands');
  assert.equal(sdkAdapter.permissionProfiles['read-only'].label, 'Read-only');
  assert.equal(sdkAdapter.permissionProfiles['read-only'].isSandbox, false);
  assert.equal(sdkAdapter.permissionProfiles['full-access'].label, 'Full access (use with care)');
  assert.equal(sdkAdapter.permissionProfiles['full-access'].isSandbox, false);
});

test('read-only permission: sdkPermissionConfig + canUseTool allows reads, denies edits/Bash/commands', async () => {
  assert.deepEqual(sdkPermissionConfig('read-only'), {
    permissionMode: 'default',
    allowDangerouslySkipPermissions: false,
    useCanUseTool: true,
  });
  const activities = [];
  const canUseTool = createReadOnlyPermissionHandler({ onActivity: (p) => activities.push(p) });
  for (const tool of ['Read', 'Grep', 'Glob', 'LS', 'NotebookRead']) {
    const res = await canUseTool(tool, { file_path: 'a.txt', pattern: 'x' }, {});
    assert.equal(res.behavior, 'allow', `${tool} should be allowed in read-only`);
    assert.deepEqual(res.updatedInput, { file_path: 'a.txt', pattern: 'x' });
  }
  for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell', 'Task']) {
    const res = await canUseTool(tool, { file_path: 'a.txt', command: 'rm -rf /' }, {});
    assert.equal(res.behavior, 'deny', `${tool} should be denied in read-only`);
    assert.match(res.message, /Read-only/);
  }
  assert.equal(activities.length, 12);
  assert.ok(activities.filter((a) => a.detail.decision === 'deny').every((a) => a.detail.readOnly === true));
  assert.equal(activities.find((a) => a.detail.tool === 'Write').detail.decision, 'deny');
  assert.equal(activities.find((a) => a.detail.tool === 'Read').detail.decision, 'allow');
});

test('model list: normalizeModels shapes SDK default/aliases; listModels sdk path, fallback path, cache + reset', async () => {
  const normalized = normalizeModels([
    { value: 'default', displayName: 'Default (recommended)', description: 'x' },
    { value: 'sonnet', displayName: 'Sonnet' },
    { value: 'opus', displayName: 'Opus' },
  ]);
  assert.deepEqual(normalized, [
    { value: null, displayName: 'Default (recommended)', isDefault: true },
    { value: 'sonnet', displayName: 'Sonnet' },
    { value: 'opus', displayName: 'Opus' },
  ]);
  // No default row -> default option prepended.
  const noDefault = normalizeModels([{ value: 'sonnet', displayName: 'Sonnet' }]);
  assert.deepEqual(noDefault[0], { value: null, displayName: 'Default model', isDefault: true });
  assert.equal(normalizeModels([]), null);
  assert.equal(normalizeModels(null), null);

  resetModelsCache();
  let queryCalls = 0;
  let closed = 0;
  const sdkDeps = {
    query: () => {
      queryCalls += 1;
      return {
        supportedModels: async () => [
          { value: 'default', displayName: 'Default (recommended)' },
          { value: 'sonnet', displayName: 'Sonnet' },
          { value: 'haiku', displayName: 'Haiku' },
        ],
        close: () => {
          closed += 1;
        },
      };
    },
  };
  const first = await listModels({ deps: sdkDeps });
  assert.equal(first.source, 'sdk');
  assert.deepEqual(first.models, [
    { value: null, displayName: 'Default (recommended)', isDefault: true },
    { value: 'sonnet', displayName: 'Sonnet' },
    { value: 'haiku', displayName: 'Haiku' },
  ]);
  // Cached per process: second call does not spawn another query.
  const second = await listModels({ deps: sdkDeps });
  assert.equal(second, first);
  assert.equal(queryCalls, 1);
  assert.equal(closed, 1);

  // Failure -> fallback list with source:'fallback' (cached).
  resetModelsCache();
  const fallback = await listModels({
    deps: {
      query: () => ({
        supportedModels: async () => {
          throw new Error('nope');
        },
      }),
    },
  });
  assert.equal(fallback.source, 'fallback');
  assert.deepEqual(fallback.models, FALLBACK_MODELS.map((m) => ({ ...m })));
  assert.equal(fallback.models[0].value, null);
  assert.equal(fallback.models[0].isDefault, true);
  assert.equal(fallback.error, 'nope');
  resetModelsCache();
});

test('model list: listModels passes the resolved local Claude entry + spawn hook to the SDK (trimmed install works)', async () => {
  resetModelsCache();
  let captured = null;
  const fakeEntry = { kind: 'native', command: 'C:/fake/claude.exe', prefixArgs: [] };
  const spawned = [];
  const fakeChild = { pid: 4242, exitCode: 0 };
  const res = await listModels({
    deps: {
      entry: fakeEntry,
      query: (args) => {
        captured = args.options;
        return {
          supportedModels: async () => [{ value: 'default', displayName: 'Default' }, { value: 'sonnet', displayName: 'Sonnet' }],
          close() {},
        };
      },
      spawnClaude: (spawnOptions, ctx) => {
        spawned.push({ spawnOptions, ctx });
        return fakeChild;
      },
    },
  });
  assert.equal(res.source, 'sdk');
  assert.equal(captured.pathToClaudeCodeExecutable, 'C:/fake/claude.exe');
  assert.equal(typeof captured.spawnClaudeCodeProcess, 'function');
  const child = captured.spawnClaudeCodeProcess({ command: 'C:/fake/claude.exe', args: ['--version'] });
  assert.equal(child, fakeChild);
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].ctx.entry, fakeEntry);
  resetModelsCache();
});

test('stderr handler: lines split across chunks -> raw stderr activities, 2 KiB per-line cap', () => {
  const events = [];
  const handler = createStderrHandler({ onEvent: (e) => events.push(e) });
  handler.feed('warn line 1\n');
  handler.feed('warn li');
  handler.feed('ne 2\r\n\n');
  const bigLine = 'E'.repeat(3000);
  handler.feed(bigLine);
  handler.feed('\n');
  handler.feed('tail without newline');
  handler.flush();
  handler.flush();

  const raws = events.map((e) => e.payload);
  assert.equal(raws.length, 4);
  assert.equal(raws[0].kind, 'raw');
  assert.equal(raws[0].detail.stream, 'stderr');
  assert.equal(raws[0].detail.text, 'warn line 1');
  assert.equal(raws[1].detail.text, 'warn line 2');
  assert.equal(Buffer.byteLength(raws[2].detail.text, 'utf8'), 2048);
  assert.equal(raws[2].detail.truncated.omittedBytes, 3000 - 2048);
  assert.equal(raws[3].detail.text, 'tail without newline');
});

test('output caps + artifacts + sha256: truncated command/output/finalText full copies saved, UTF-8 safe', (t) => {
  const artifactsDir = tempDir(t);
  const big = 'A'.repeat(20000);
  const { feed, acts, normalizer } = collectNormalizer({ artifactsDir });
  feed(INIT);
  feed(
    assistantFrame('msg_big', [{ type: 'tool_use', id: 'call_big', name: 'Bash', input: { command: 'cat big' } }]),
    userToolResult('call_big', big, false),
  );
  const detail = acts('command')[0].payload.detail;
  assert.equal(Buffer.byteLength(detail.output, 'utf8'), 10240); // 8192 + 2048
  assert.ok(detail.output.startsWith('A'.repeat(8192)));
  assert.ok(detail.output.endsWith('A'.repeat(2048)));
  assert.equal(detail.truncated.omittedBytes, 20000 - 10240);
  assert.equal(detail.sha256, crypto.createHash('sha256').update(big).digest('hex'));
  assert.equal(detail.artifact, 'artifacts/call_big.txt');
  assert.equal(fs.readFileSync(path.join(artifactsDir, 'call_big.txt'), 'utf8'), big);

  // Multibyte output: boundary-safe truncation and sha256 of the full text.
  const cn = '中'.repeat(4000); // 12000 bytes
  const bounded = boundOutputText(cn, { artifactsDir, artifactName: 'cn' });
  assert.equal(Buffer.byteLength(bounded.text, 'utf8'), 10236); // 8190 head + 2046 tail
  assert.equal(bounded.text.includes('\uFFFD'), false);
  assert.equal(bounded.omittedBytes, 12000 - 10236);
  assert.equal(bounded.sha256, sha256Hex(cn));
  assert.equal(fs.readFileSync(path.join(artifactsDir, 'cn.txt'), 'utf8'), cn);

  // Oversized finalText: <= 16 KiB + artifact full copy.
  const bigFinal = 'F'.repeat(20000);
  feed(resultMsg({ result: bigFinal }));
  const status = acts('status')[0].payload.detail;
  assert.equal(Buffer.byteLength(status.finalText, 'utf8'), 16384);
  assert.equal(status.truncated.omittedBytes, 20000 - 16384);
  assert.equal(status.finalTextSha256, sha256Hex(bigFinal));
  assert.equal(status.artifact, 'artifacts/final_text.txt');
  assert.equal(fs.readFileSync(path.join(artifactsDir, 'final_text.txt'), 'utf8'), bigFinal);
  assert.equal(Buffer.byteLength(normalizer.summary().result.finalText, 'utf8'), 16384);

  // Oversized assistant text block: capped detail + artifact.
  feed(assistantFrame('msg_text_big', [{ type: 'text', text: 'T'.repeat(20000) }]));
  const msg = acts('message').at(-1).payload.detail;
  assert.equal(Buffer.byteLength(msg.text, 'utf8'), 10240);
  assert.equal(msg.truncated.omittedBytes, 20000 - 10240);
  assert.equal(msg.artifact, 'artifacts/msg_msg_text_big_0.txt');
  assert.equal(fs.readFileSync(path.join(artifactsDir, 'msg_msg_text_big_0.txt'), 'utf8'), 'T'.repeat(20000));
});

test('runSession: builds query() options for new session (default profile), consumes prompt iterable, returns outcome', async () => {
  const calls = [];
  const fakeEntry = { command: 'C:/fake/claude.exe', prefixArgs: [], kind: 'native', sourcePath: 'C:/fake/claude.exe', via: 'test' };
  let childExitFn = null;
  const spawnCalls = [];
  const spawnMock = (options, deps) => {
    spawnCalls.push({ options, deps });
    return {
      pid: 5555,
      once: (event, fn) => {
        if (event === 'exit') childExitFn = fn;
      },
    };
  };
  const fakeQuery = (params) => {
    calls.push(params);
    const q = {
      interruptCalls: 0,
      closed: 0,
      interrupt() {
        this.interruptCalls += 1;
        return Promise.resolve();
      },
      close() {
        this.closed += 1;
      },
      async *[Symbol.asyncIterator]() {
        params.options.spawnClaudeCodeProcess({ command: 'ignored', args: ['--output-format', 'stream-json'], cwd: '/proj', env: {} });
        yield INIT;
        yield assistantFrame('msg_q', [{ type: 'text', text: 'sdk final' }]);
        yield resultMsg({ result: 'sdk final' });
        childExitFn?.(0, null);
      },
    };
    return q;
  };

  const events = [];
  const spans = [];
  const res = await runSession({
    goal: 'do sdk thing',
    cwd: '/proj',
    permission: 'default',
    sessionId: 'loom-uuid-new',
    model: 'model-x',
    onEvent: (ev) => events.push(ev),
    onSpawn: (info) => spans.push(info),
    artifactsDir: null,
    deps: { query: fakeQuery, spawnClaude: spawnMock, killTree: () => {}, entry: fakeEntry },
  });

  assert.equal(calls.length, 1);
  const { prompt, options } = calls[0];
  const promptMsgs = [];
  for await (const m of prompt) promptMsgs.push(m);
  assert.equal(promptMsgs.length, 1);
  assert.equal(promptMsgs[0].type, 'user');
  assert.equal(promptMsgs[0].message.role, 'user');
  assert.deepEqual(promptMsgs[0].message.content, [{ type: 'text', text: 'do sdk thing' }]);
  assert.equal(promptMsgs[0].parent_tool_use_id, null);

  assert.equal(options.cwd, '/proj');
  assert.equal(options.sessionId, 'loom-uuid-new');
  assert.equal(options.resume, undefined);
  assert.equal(options.includePartialMessages, true);
  assert.equal(options.permissionMode, 'acceptEdits');
  assert.equal(typeof options.canUseTool, 'function');
  assert.equal(options.allowDangerouslySkipPermissions, undefined);
  assert.equal(typeof options.spawnClaudeCodeProcess, 'function');
  assert.equal(typeof options.stderr, 'function');
  assert.equal(options.pathToClaudeCodeExecutable, 'C:/fake/claude.exe');
  assert.equal(options.model, 'model-x');
  assert.ok(options.abortController instanceof AbortController);

  // Our spawn hook ignored the SDK hint command and spawned our resolved entry.
  assert.equal(spawnCalls.length, 1);
  assert.equal(spawnCalls[0].deps.entry, fakeEntry);
  assert.equal(spans.length, 1);
  assert.equal(spans[0].pid, 5555);
  assert.equal(spans[0].command, 'C:/fake/claude.exe');

  assert.equal(events[0].type, 'agent.session');
  assert.deepEqual(events[0].payload, { sessionId: SESSION_ID, model: MODEL });
  assert.ok(events.some((e) => e.type === 'agent.activity' && e.payload.kind === 'message' && e.payload.detail.text === 'sdk final'));
  assert.ok(events.some((e) => e.type === 'agent.activity' && e.payload.kind === 'status'));

  assert.equal(res.status, 'completed');
  assert.equal(res.finalText, 'sdk final');
  assert.equal(res.isError, false);
  assert.equal(res.subtype, 'success');
  assert.equal(res.exitCode, 0);
  assert.equal(res.sessionId, SESSION_ID);
  assert.equal(res.model, MODEL);
  assert.equal(res.spawned, true);
  assert.equal(res.pid, 5555);
  assert.deepEqual(res.usage, { input_tokens: 10, output_tokens: 2 });
  assert.equal(res.totalCostUsd, 0.0123);
  assert.equal(res.durationMs, 1234);
  assert.equal(res.numTurns, 2);
  assert.equal(res.providerHandle.type, 'claude-agent-sdk');
  assert.equal(res.providerHandle.nativeSessionId, SESSION_ID);
  assert.equal(res.providerHandle.sdkVersion, SDK_VERSION);
});

test('runSession: resume passes options.resume (no sessionId, no --continue); full-access bypasses canUseTool', async () => {
  const calls = [];
  const fakeEntry = { command: 'C:/fake/claude.exe', prefixArgs: [], kind: 'native', sourcePath: 'C:/fake/claude.exe', via: 'test' };
  const spawnMock = () => ({ pid: 6666, once: () => {} });
  const makeQuery = () => (params) => {
    calls.push(params);
    return {
      close() {},
      async *[Symbol.asyncIterator]() {
        params.options.spawnClaudeCodeProcess({ command: 'ignored', args: [], cwd: params.options.cwd, env: {} });
        yield { ...INIT, session_id: 'prev-session-9' };
        yield resultMsg({ session_id: 'prev-session-9', result: 'resumed' });
      },
    };
  };

  const res1 = await runSession({
    goal: 'continue it',
    cwd: '/proj',
    permission: 'full-access',
    sessionId: 'should-not-be-used',
    resume: 'prev-session-9',
    onEvent: () => {},
    deps: { query: makeQuery(), spawnClaude: spawnMock, killTree: () => {}, entry: fakeEntry, exitWaitMs: 5 },
  });
  const opts1 = calls[0].options;
  assert.equal(opts1.resume, 'prev-session-9');
  assert.equal(opts1.sessionId, undefined);
  assert.equal(opts1.permissionMode, 'bypassPermissions');
  assert.equal(opts1.allowDangerouslySkipPermissions, true);
  assert.equal(opts1.canUseTool, undefined);
  assert.equal(res1.status, 'completed');
  assert.equal(res1.sessionId, 'prev-session-9');
  assert.equal(res1.finalText, 'resumed');
  // The prompt is still the plain goal message (never --continue).
  const msgs = [];
  for await (const m of calls[0].prompt) msgs.push(m);
  assert.deepEqual(msgs[0].message.content, [{ type: 'text', text: 'continue it' }]);
});

test('runSession: cancel calls interrupt() first, aborts, kills process tree; returns cancelled', async () => {
  const audit = [];
  const extController = new AbortController();
  let capturedOptions = null;
  let spawnedPid = null;
  const fakeEntry = { command: 'C:/fake/claude.exe', prefixArgs: [], kind: 'native', sourcePath: 'C:/fake/claude.exe', via: 'test' };
  const fakeQuery = (params) => {
    capturedOptions = params.options;
    const q = {
      closed: 0,
      interrupt() {
        audit.push('interrupt');
        return Promise.resolve();
      },
      close() {
        this.closed += 1;
      },
      async *[Symbol.asyncIterator]() {
        params.options.spawnClaudeCodeProcess({ command: 'ignored', args: [], cwd: params.options.cwd, env: {} });
        yield { ...INIT, session_id: 'cancel-sess' };
        // Wait until the caller aborts (query aborted by runSession's abortController).
        await new Promise((resolve, reject) => {
          const fail = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          if (params.options.abortController.signal.aborted) fail();
          else params.options.abortController.signal.addEventListener('abort', fail, { once: true });
        });
      },
    };
    return q;
  };

  const sessionPromise = runSession({
    goal: 'cancel me',
    cwd: '/proj',
    sessionId: 'cancel-uuid',
    signal: extController.signal,
    onEvent: (ev) => {
      if (ev.type === 'agent.session') audit.push('session');
    },
    onSpawn: (info) => {
      spawnedPid = info.pid;
    },
    deps: {
      query: fakeQuery,
      spawnClaude: () => ({ pid: 7777, once: () => {} }),
      killTree: (pid) => {
        audit.push(`kill:${pid}`);
      },
      entry: fakeEntry,
      exitWaitMs: 5,
    },
  });

  // Wait until the session has started.
  const start = Date.now();
  while (spawnedPid === null && Date.now() - start < 2000) {
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(spawnedPid, 7777);
  assert.ok(capturedOptions);
  capturedOptions.abortController.signal.addEventListener('abort', () => audit.push('abort'));

  extController.abort();
  const res = await sessionPromise;

  assert.equal(res.status, 'cancelled');
  assert.equal(res.isError, false);
  assert.equal(res.error, null);
  assert.equal(audit.includes('interrupt'), true);
  assert.equal(audit.includes('abort'), true);
  assert.equal(audit.includes('kill:7777'), true);
  assert.ok(audit.indexOf('interrupt') < audit.indexOf('kill:7777'), `order: ${audit.join(',')}`);
  assert.ok(audit.indexOf('abort') < audit.indexOf('kill:7777'), `order: ${audit.join(',')}`);
});

test('runSession: failure paths (is_error result, nonzero exit without result, missing entry, pre-spawn query throw)', async () => {
  const fakeEntry = { command: 'C:/fake/claude.exe', prefixArgs: [], kind: 'native', sourcePath: 'C:/fake/claude.exe', via: 'test' };

  const errResult = await runSession({
    goal: 'g',
    cwd: '/proj',
    sessionId: 's1',
    onEvent: () => {},
    deps: {
      entry: fakeEntry,
      killTree: () => {},
      exitWaitMs: 5,
      spawnClaude: () => ({ pid: 1001, once: () => {} }),
      query: (params) => ({
        close() {},
        async *[Symbol.asyncIterator]() {
          params.options.spawnClaudeCodeProcess({ command: 'x', args: [], cwd: '/proj', env: {} });
          yield INIT;
          yield resultMsg({ subtype: 'error_max_turns', is_error: true, result: undefined, errors: ['Reached max turns'] });
        },
      }),
    },
  });
  assert.equal(errResult.status, 'failed');
  assert.equal(errResult.isError, true);
  assert.equal(errResult.subtype, 'error_max_turns');
  assert.equal(errResult.error, 'Reached max turns');
  assert.equal(errResult.errorKind, null);

  let exitFn = null;
  const nonzero = await runSession({
    goal: 'g',
    cwd: '/proj',
    onEvent: () => {},
    deps: {
      entry: fakeEntry,
      killTree: () => {},
      exitWaitMs: 5,
      spawnClaude: () => ({ pid: 1002, once: (e, fn) => { if (e === 'exit') exitFn = fn; } }),
      query: (params) => ({
        close() {},
        async *[Symbol.asyncIterator]() {
          params.options.spawnClaudeCodeProcess({ command: 'x', args: [], cwd: '/proj', env: {} });
          yield INIT;
          exitFn?.(2, null);
        },
      }),
    },
  });
  assert.equal(nonzero.status, 'failed');
  assert.equal(nonzero.exitCode, 2);
  assert.equal(nonzero.errorKind, null);
  assert.match(nonzero.error, /exited with code 2/);

  // Missing entry (LOOM_CLAUDE_BIN points nowhere): no query call at all.
  let queryCalled = false;
  const missing = await runSession({
    goal: 'g',
    cwd: '/proj',
    onEvent: () => {},
    deps: {
      env: { LOOM_CLAUDE_BIN: path.join(os.tmpdir(), 'loom-no-such-claude-entry-xyz') },
      query: () => {
        queryCalled = true;
        throw new Error('should not be called');
      },
    },
  });
  assert.equal(queryCalled, false);
  assert.equal(missing.status, 'failed');
  assert.equal(missing.errorKind, 'SPAWN_FAILED');
  assert.equal(missing.spawned, false);
  assert.match(missing.error, /not found/);

  // Query throws before the spawn hook ran -> SPAWN_FAILED.
  const preSpawn = await runSession({
    goal: 'g',
    cwd: '/proj',
    onEvent: () => {},
    deps: {
      entry: fakeEntry,
      query: () => ({
        async *[Symbol.asyncIterator]() {
          throw new Error('spawn hook broke');
        },
      }),
    },
  });
  assert.equal(preSpawn.status, 'failed');
  assert.equal(preSpawn.errorKind, 'SPAWN_FAILED');
  assert.equal(preSpawn.error, 'spawn hook broke');

  // Query throws after spawn -> ADAPTER_ERROR.
  const postSpawn = await runSession({
    goal: 'g',
    cwd: '/proj',
    onEvent: () => {},
    deps: {
      entry: fakeEntry,
      killTree: () => {},
      exitWaitMs: 5,
      spawnClaude: () => ({ pid: 1003, once: () => {} }),
      query: (params) => ({
        async *[Symbol.asyncIterator]() {
          params.options.spawnClaudeCodeProcess({ command: 'x', args: [], cwd: '/proj', env: {} });
          yield INIT;
          throw new Error('adapter exploded');
        },
      }),
    },
  });
  assert.equal(postSpawn.status, 'failed');
  assert.equal(postSpawn.errorKind, 'ADAPTER_ERROR');
  assert.equal(postSpawn.error, 'adapter exploded');
});

test('detect: unresolved entry reports unavailable with reason; permissionProfiles shape', () => {
  const missing = sdkAdapter.detect({
    env: { PATH: '', LOOM_CLAUDE_BIN: path.join(os.tmpdir(), 'loom-no-claude-entity') },
    platform: process.platform,
  });
  assert.equal(missing.id, 'claude-code');
  assert.equal(missing.available, false);
  assert.match(missing.reason, /not found/);
  assert.equal(typeof missing.sdkVersion, 'string');
  assert.deepEqual(Object.keys(sdkAdapter.permissionProfiles), ['default', 'read-only', 'full-access']);
  assert.equal(sdkAdapter.id, 'claude-code');
  assert.equal(sdkAdapter.displayName, 'Claude Code');
});

test('normalizer: subagent (Agent tool) keeps parentToolUseId/toolUseId, stream path too, main finalText only', () => {
  const { normalizer, events, feed, acts } = collectNormalizer();
  const AGENT_ID = 'toolu_agent_1';
  const SUB_BASH = 'toolu_sub_bash_1';
  const withParent = (msg, parent) => ({ ...msg, parent_tool_use_id: parent });
  const subStream = (event, parent) => ({
    type: 'stream_event',
    event,
    session_id: SESSION_ID,
    parent_tool_use_id: parent,
    uuid: 'u',
  });

  feed(INIT);
  // 1) Main assistant calls the Agent tool.
  feed(
    assistantFrame('msg_main_1', [
      { type: 'text', text: '先派一个子代理看看测试。' },
      {
        type: 'tool_use',
        id: AGENT_ID,
        name: 'Agent',
        input: {
          description: '确认测试结构',
          prompt: '在项目里找测试文件并说明结构',
          subagent_type: 'Explore',
          run_in_background: false,
        },
      },
    ]),
  );

  // 2) Subagent thinking via streaming deltas only (aggregated stream_event path).
  feed(
    subStream({ type: 'message_start', message: { id: 'msg_sub_stream', model: MODEL } }, AGENT_ID),
    subStream({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }, AGENT_ID),
    subStream({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '先看 tests 目录' } }, AGENT_ID),
    subStream({ type: 'content_block_stop', index: 0 }, AGENT_ID),
    subStream({ type: 'message_stop' }, AGENT_ID),
  );

  // 3) Subagent assistant frame (thinking + Bash tool_use) carries parent_tool_use_id.
  feed(
    withParent(
      assistantFrame('msg_sub_2', [
        { type: 'thinking', thinking: '列一下 tests' },
        { type: 'tool_use', id: SUB_BASH, name: 'Bash', input: { command: 'ls tests' } },
      ]),
      AGENT_ID,
    ),
  );
  // 4) Subagent tool_result frame (parent set) -> command activity.
  feed(
    withParent(
      userToolResult(SUB_BASH, 'test_slugify.py\n'),
      AGENT_ID,
    ),
  );
  // 5) Subagent final text message.
  feed(
    withParent(
      assistantFrame('msg_sub_3', [{ type: 'text', text: '找到 tests/test_slugify.py。' }]),
      AGENT_ID,
    ),
  );
  // 6) Main thread receives the Agent tool_result, then writes the final answer.
  feed(
    userToolResult(AGENT_ID, '找到 tests/test_slugify.py。'),
    assistantFrame('msg_main_2', [{ type: 'text', text: '主代理最终回答。' }]),
    resultMsg({ result: '主代理最终回答。' }),
  );

  const subagent = acts('subagent');
  assert.equal(subagent.length, 1);
  assert.equal(subagent[0].payload.parentToolUseId, null);
  assert.equal(subagent[0].payload.toolUseId, AGENT_ID);
  assert.equal(subagent[0].payload.detail.description, '确认测试结构');
  assert.equal(subagent[0].payload.detail.prompt, '在项目里找测试文件并说明结构');
  assert.equal(subagent[0].payload.detail.subagentType, 'Explore');
  assert.equal(subagent[0].payload.detail.runInBackground, false);
  assert.equal(subagent[0].payload.detail.toolUseId, AGENT_ID);

  // Stream-aggregated subagent thinking kept its parent.
  const streamThinking = acts('thinking').find((e) => e.payload.detail.text === '先看 tests 目录');
  assert.ok(streamThinking, 'stream-only thinking block was emitted');
  assert.equal(streamThinking.payload.parentToolUseId, AGENT_ID);

  // Frame-based subagent thinking / tool_use / command / message all carry the parent.
  const frameThinking = acts('thinking').find((e) => e.payload.detail.text === '列一下 tests');
  assert.equal(frameThinking.payload.parentToolUseId, AGENT_ID);
  const subToolUse = acts('tool_use').find((e) => e.payload.detail.toolUseId === SUB_BASH);
  assert.equal(subToolUse.payload.parentToolUseId, AGENT_ID);
  assert.equal(subToolUse.payload.toolUseId, SUB_BASH);
  const subCommand = acts('command').find((e) => e.payload.detail.toolUseId === SUB_BASH);
  assert.equal(subCommand.payload.parentToolUseId, AGENT_ID);
  assert.equal(subCommand.payload.toolUseId, SUB_BASH);
  assert.equal(subCommand.payload.detail.exitCode, 0);

  const subMessage = acts('message').find((e) => e.payload.detail.text === '找到 tests/test_slugify.py。');
  assert.equal(subMessage.payload.parentToolUseId, AGENT_ID);

  // Main-thread tool_result for the Agent call is not parented; main text stays parent null.
  const agentResult = acts('tool_result').find((e) => e.payload.detail.toolUseId === AGENT_ID);
  assert.equal(agentResult.payload.parentToolUseId, null);
  assert.equal(agentResult.payload.detail.name, 'Agent');
  assert.equal(agentResult.payload.detail.ok, true);
  const mainMessages = acts('message').filter((e) => e.payload.parentToolUseId === null);
  assert.deepEqual(
    mainMessages.map((e) => e.payload.detail.text),
    ['先派一个子代理看看测试。', '主代理最终回答。'],
  );

  // Result finalText is the main result only.
  const status = acts('status').at(-1);
  assert.equal(status.payload.detail.finalText, '主代理最终回答。');

  normalizer.flush();
  // No duplicate emissions after flush (all blocks were already emitted once).
  assert.equal(acts('thinking').length, 2);
  assert.equal(acts('message').length, 3);

  // Replay: main counters exclude parented activities; subagents counted separately.
  const log = new EventLog({ runId: 'run_subagent_test' });
  log.append('run.queued', {
    task: { goal: 'g', agent: { id: 'claude-code' }, permission: 'default' },
    workspace: { dir: '/proj', baselineHead: null },
    origin: 'test',
  });
  log.append('run.started', {});
  log.append('agent.launched', { agent: { id: 'claude-code', version: '9.9.9' }, cwd: '/proj', permission: 'default' });
  for (const ev of events) log.append(ev.type, ev.payload);
  log.append('run.finished', { finalText: '主代理最终回答。', exitCode: 0 });
  const summary = replayEvents(log.events);
  assert.equal(summary.status, 'succeeded');
  assert.equal(summary.finalText, '主代理最终回答。');
  assert.equal(summary.subagentCount, 1);
  assert.equal(summary.subagentActivityCount, 5);
  assert.equal(summary.activityCount, 5); // 2 main messages + subagent call + main tool_result + status
  assert.equal(summary.kindCounts.subagent, 1);
  assert.equal(summary.kindCounts.message, 2);
  assert.deepEqual(summary.commands, [], 'subagent commands do not pollute the main command list');
  assert.equal(summary.subagentCommands.length, 1);
  assert.equal(summary.subagentCommands[0].parentToolUseId, AGENT_ID);
  assert.equal(summary.subagentCommands[0].command, 'ls tests');
});
