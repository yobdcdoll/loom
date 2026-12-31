import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import adapter, {
  id,
  displayName,
  capabilities,
  permissionProfiles,
  LIMITS,
  detect,
  resolveExecutable,
  buildLaunch,
  createParser,
  classifyExit,
  resumeArgs,
} from '../src/agents/claude-code.js';
import { getAgent, listAgents, registerAgent, selectAdapter, DEFAULT_AGENT_ID } from '../src/agents/index.js';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const RECORDINGS_DIR = path.resolve(TEST_DIR, '..', 'experiments', 'shell', 'recordings');

function readRecording(name) {
  return fs.readFileSync(path.join(RECORDINGS_DIR, name), 'utf8');
}

function parseAll(text, chunkSize = 0) {
  const parser = createParser();
  const events = [];
  if (chunkSize > 0) {
    const buf = Buffer.from(text, 'utf8');
    for (let i = 0; i < buf.length; i += chunkSize) {
      events.push(...parser.feed(buf.subarray(i, i + chunkSize)));
    }
  } else {
    events.push(...parser.feed(text));
  }
  events.push(...parser.end());
  return { parser, events };
}

function activities(events, kind) {
  return events.filter((e) => e.type === 'agent.activity' && e.payload.kind === kind);
}

function jsonl(lines) {
  return `${lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n')}\n`;
}

test('registry: claude-code is the SDK adapter; handwritten adapter stays registered as claude-code-direct fallback', () => {
  assert.equal(id, 'claude-code');
  assert.equal(displayName, 'Claude Code');
  assert.equal(DEFAULT_AGENT_ID, 'claude-code');
  assert.deepEqual(
    listAgents().map((a) => a.id),
    ['claude-code', 'codex'],
  );
  const codex = getAgent('codex');
  assert.ok(codex);
  assert.equal(codex.displayName, 'Codex');
  assert.equal(typeof codex.runSession, 'function');
  assert.equal(typeof codex.detect, 'function');
  assert.equal(selectAdapter('codex'), codex);
  const primary = getAgent('claude-code');
  assert.ok(primary);
  assert.equal(primary.id, 'claude-code');
  assert.equal(typeof primary.runSession, 'function'); // S3 main path: Agent SDK query()
  const direct = getAgent('claude-code-direct');
  assert.equal(direct, adapter);
  assert.equal(direct.id, 'claude-code');
  for (const method of ['detect', 'buildLaunch', 'createParser', 'classifyExit', 'resumeArgs']) {
    assert.equal(typeof direct[method], 'function');
  }
  assert.equal(getAgent('nope'), null);
  assert.equal(getAgent(undefined), null);
  assert.throws(() => registerAgent({ id: 'x' }), /displayName/);
});

test('capabilities and permission profiles match the ADR §5 two-tier mapping (v2 naming)', () => {
  assert.deepEqual(capabilities, { streamJson: true, resume: true, usage: true, approvals: false });
  assert.deepEqual(Object.keys(permissionProfiles), ['default', 'full-access']);
  for (const profile of Object.values(permissionProfiles)) {
    assert.equal(typeof profile.label, 'string');
    assert.ok(profile.label.length > 0);
    assert.equal(typeof profile.description, 'string');
    assert.ok(profile.description.length > 0);
    // Claude Code's profiles are NOT an OS sandbox (--allowedTools includes Bash).
    assert.equal(profile.isSandbox, false);
    assert.ok(profile.description.includes('not an OS sandbox') || profile.description.includes('command reach is not restricted') || profile.description.includes('Skips all permission checks'));
  }
  assert.deepEqual([...permissionProfiles.default.args], [
    '--permission-prompts',
    'none',
    '--permission-mode',
    'acceptEdits',
    '--allowedTools',
    'Read,Edit,Write,Bash',
  ]);
  assert.deepEqual([...permissionProfiles['full-access'].args], [
    '--permission-mode',
    'bypassPermissions',
    '--dangerously-skip-permissions',
  ]);
  assert.equal(LIMITS.outputHeadBytes, 8192);
  assert.equal(LIMITS.outputTailBytes, 2048);
  assert.equal(LIMITS.summaryMaxBytes, 16384);
});

test('parser: basic recording yields session, Read tool_use/tool_result, message and result status', () => {
  const raw = readRecording('claude-basic.jsonl');
  const { parser, events } = parseAll(raw, 37);

  const sessions = events.filter((e) => e.type === 'agent.session');
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].payload.sessionId, '3904421a-e413-4a6b-9682-2d613e749dbc');
  assert.equal(sessions[0].payload.model, 'opencode-go/deepseek-v4.1-flash[1m]');

  const messages = activities(events, 'message');
  assert.equal(messages.length, 1);
  assert.equal(messages[0].payload.summary, '# Task: implement `slugify(text)`');
  assert.equal(messages[0].payload.detail.text, '# Task: implement `slugify(text)`');

  const thinking = activities(events, 'thinking');
  assert.equal(thinking.length, 1);
  assert.ok(thinking[0].payload.detail.text.length > 0);

  const toolUses = activities(events, 'tool_use');
  assert.equal(toolUses.length, 1);
  assert.equal(toolUses[0].payload.detail.name, 'Read');
  assert.ok(toolUses[0].payload.detail.inputSummary.endsWith('README.md'));
  assert.ok(toolUses[0].payload.summary.startsWith('Read'));

  const toolResults = activities(events, 'tool_result');
  assert.equal(toolResults.length, 1);
  assert.equal(toolResults[0].payload.detail.name, 'Read');
  assert.equal(toolResults[0].payload.detail.ok, true);
  assert.ok(toolResults[0].payload.detail.outputSummary.includes('slugify'));

  assert.equal(activities(events, 'command').length, 0);
  const status = activities(events, 'status');
  assert.equal(status.length, 1);
  assert.equal(status[0].payload.detail.subtype, 'success');
  assert.equal(status[0].payload.detail.isError, false);

  const summary = parser.summary();
  assert.equal(summary.sessionId, '3904421a-e413-4a6b-9682-2d613e749dbc');
  assert.equal(summary.model, 'opencode-go/deepseek-v4.1-flash[1m]');
  assert.equal(summary.isError, false);
  assert.equal(summary.sawResult, true);
  assert.equal(summary.finalText, '# Task: implement `slugify(text)`');
  assert.equal(typeof summary.usage.input_tokens, 'number');
  assert.equal(summary.rawLines, 0);
  assert.equal(summary.parsedLines, raw.trim().split(/\r?\n/).length);
  assert.equal(summary.counts['agent.session'], 1);
  assert.equal(summary.counts['agent.activity:status'], 1);
  assert.equal(summary.counts['agent.activity:tool_use'], 1);
  assert.equal(summary.counts['agent.activity:tool_result'], 1);
  assert.equal(summary.init.permissionMode, 'default');
  assert.equal(summary.init.claudeCodeVersion, '2.1.357');
});

test('parser: tools recording maps Bash tool_use -> command (exitCode/output) and Edit -> file_edit', () => {
  const raw = readRecording('claude-tools.jsonl');
  const { parser, events } = parseAll(raw);

  const sessions = events.filter((e) => e.type === 'agent.session');
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].payload.sessionId, 'f0048b61-5928-4b7b-a3db-d1ff92692d20');

  const commands = activities(events, 'command');
  assert.equal(commands.length, 4);
  assert.ok(commands[0].payload.detail.command.includes('ls -la'));
  assert.equal(commands[0].payload.detail.exitCode, 0);
  assert.equal(commands[0].payload.detail.ok, true);
  assert.ok(commands[1].payload.detail.command.includes('ls tests'));
  assert.equal(commands[1].payload.detail.exitCode, 0);
  assert.equal(commands[1].payload.detail.output.trim(), 'test_slugify.py');

  assert.ok(commands[2].payload.detail.command.includes('python -m unittest discover -s tests -v'));
  assert.equal(commands[2].payload.detail.exitCode, 1);
  assert.equal(commands[2].payload.detail.ok, false);
  assert.ok(commands[2].payload.detail.output.startsWith('Exit code 1'));
  assert.ok(commands[2].payload.summary.includes('unittest discover'));

  assert.ok(commands[3].payload.detail.command.includes('python -m unittest discover -s tests -v'));
  assert.equal(commands[3].payload.detail.exitCode, 0);
  assert.equal(commands[3].payload.detail.ok, true);
  assert.ok(commands[3].payload.detail.output.includes('OK'));

  const fileEdits = activities(events, 'file_edit');
  assert.equal(fileEdits.length, 1);
  assert.equal(fileEdits[0].payload.detail.tool, 'Edit');
  assert.ok(fileEdits[0].payload.detail.path.endsWith('slugify.py'));
  assert.ok(fileEdits[0].payload.summary.startsWith('Edit '));

  const toolUses = activities(events, 'tool_use');
  assert.equal(toolUses.length, 3);
  assert.ok(toolUses.every((e) => e.payload.detail.name === 'Read'));
  assert.ok(toolUses.some((e) => e.payload.detail.inputSummary.endsWith('README.md')));
  assert.ok(toolUses.some((e) => e.payload.detail.inputSummary.endsWith('tests/test_slugify.py')));

  // Read x3 + Edit x1 results (Bash results become `command` events instead).
  const toolResults = activities(events, 'tool_result');
  assert.equal(toolResults.length, 4);
  const editResult = toolResults.find((e) => e.payload.detail.name === 'Edit');
  assert.ok(editResult);
  assert.equal(editResult.payload.detail.ok, true);
  assert.ok(editResult.payload.detail.outputSummary.includes('updated successfully'));

  const messages = activities(events, 'message');
  assert.equal(messages.length, 2);
  assert.ok(messages[0].payload.detail.text.includes('Baseline: 5 of 7 tests fail'));
  assert.ok(messages[1].payload.detail.text.includes('All 7 tests pass'));

  const status = activities(events, 'status');
  assert.equal(status.length, 1);
  assert.equal(status[0].payload.detail.isError, false);
  assert.equal(status[0].payload.detail.subtype, 'success');
  assert.equal(status[0].payload.detail.numTurns, 9);

  const summary = parser.summary();
  assert.equal(summary.isError, false);
  assert.equal(summary.permissionDenials.length, 0);
  assert.equal(summary.totalCostUsd, 0.228253);
  assert.ok(summary.finalText.startsWith('All 7 tests pass'));
  assert.equal(summary.usage.input_tokens, 25250);
  assert.equal(summary.rawLines, 0);
  assert.equal(summary.counts['agent.activity:command'], 4);
  assert.equal(summary.counts['agent.activity:file_edit'], 1);
});

test('parser: non-JSON lines and chunk boundaries are tolerated, partial tail flushed on end()', () => {
  const text = jsonl([
    { type: 'system', subtype: 'init', session_id: 'sess-1', model: 'm1', cwd: '/tmp/x' },
    'plain text not json',
    '42',
    { type: 'assistant', message: { role: 'assistant', model: 'm1', content: [{ type: 'text', text: 'hello' }] } },
    { type: 'result', subtype: 'success', is_error: false, session_id: 'sess-1', result: 'hello', usage: { input_tokens: 3 } },
  ]);
  // Feed 1-byte buffers to exercise UTF-8 decoding + line reassembly.
  const { parser, events } = parseAll(`前置\n${text}`, 1);

  const raws = activities(events, 'raw');
  assert.equal(raws.length, 3); // "前置", "plain text not json", "42"
  assert.equal(raws[0].payload.detail.stream, 'stdout');
  assert.equal(raws[0].payload.detail.text, '前置');
  assert.equal(raws[0].payload.summary, '前置');
  assert.equal(raws[1].payload.detail.stream, 'stdout');
  assert.equal(raws[1].payload.detail.text, 'plain text not json');
  assert.equal(raws[1].payload.summary, 'plain text not json');
  assert.equal(raws[2].payload.detail.text, '42');
  assert.equal(parser.summary().rawLines, 3);
  assert.equal(parser.summary().parsedLines, 3);

  // Partial line without trailing newline is only emitted by end().
  const partial = createParser();
  assert.deepEqual(partial.feed('{"type":"assistant","session_id":"s2","message":{"content":[{"type":"text","text":"hi"}]}}'), []);
  const tail = partial.end();
  assert.equal(tail.filter((e) => e.type === 'agent.session').length, 1);
  assert.equal(tail.filter((e) => e.type === 'agent.activity' && e.payload.kind === 'message').length, 1);
  assert.equal(partial.summary().sessionId, 's2');
  assert.deepEqual(partial.end(), []);

  // CRLF line endings.
  const crlf = parseAll('{"type":"system","subtype":"init","session_id":"s3","model":"m3"}\r\n');
  assert.equal(crlf.parser.summary().sessionId, 's3');
  assert.equal(crlf.parser.summary().rawLines, 0);
});

test('parser: error result, unmatched tools, and Bash exit-code parsing edge cases', () => {
  const lines = [
    {
      type: 'system',
      subtype: 'init',
      session_id: 'sess-err',
      model: 'm',
    },
    { type: 'system', subtype: 'thinking_tokens', estimated_tokens: 5, session_id: 'sess-err' },
    { type: 'assistant', session_id: 'sess-err', message: { content: [{ type: 'tool_use', id: 'c1', name: 'Bash', input: { command: 'false' } }] } },
    { type: 'user', session_id: 'sess-err', message: { content: [{ type: 'tool_result', tool_use_id: 'c1', is_error: true, content: 'boom' }] } },
    { type: 'assistant', session_id: 'sess-err', message: { content: [{ type: 'tool_use', id: 'c2', name: 'Bash', input: { command: 'exit 7' } }] } },
    { type: 'user', session_id: 'sess-err', message: { content: [{ type: 'tool_result', tool_use_id: 'c2', is_error: true, content: 'Exit code 7\nbad' }] } },
    { type: 'assistant', session_id: 'sess-err', message: { content: [{ type: 'tool_use', id: 'c3', name: 'Write', input: { file_path: '/x/y.txt', content: 'a' } }] } },
    { type: 'user', session_id: 'sess-err', message: { content: [{ type: 'tool_result', tool_use_id: 'c3', content: [{ type: 'text', text: 'written' }] }] } },
    { type: 'user', session_id: 'sess-err', message: { content: [{ type: 'tool_result', tool_use_id: 'orphan', is_error: false, content: 'out' }] } },
    { type: 'user', session_id: 'sess-err', message: { content: 'plain user text ignored' } },
    { type: 'unknown_top_level', session_id: 'sess-err' },
    {
      type: 'result',
      subtype: 'error_max_turns',
      is_error: true,
      session_id: 'sess-err',
      result: 'Reached max turns',
      usage: { input_tokens: 10, output_tokens: 2 },
      permission_denials: [{ tool_name: 'Bash' }],
      num_turns: 12,
    },
  ];
  const { parser, events } = parseAll(jsonl(lines));

  const commands = activities(events, 'command');
  assert.equal(commands.length, 2);
  assert.equal(commands[0].payload.detail.command, 'false');
  assert.equal(commands[0].payload.detail.ok, false);
  assert.equal(commands[0].payload.detail.exitCode, null);
  assert.equal(commands[0].payload.detail.output, 'boom');
  assert.equal(commands[1].payload.detail.exitCode, 7);
  assert.equal(commands[1].payload.detail.output, 'Exit code 7\nbad');

  const fileEdits = activities(events, 'file_edit');
  assert.equal(fileEdits.length, 1);
  assert.equal(fileEdits[0].payload.detail.path, '/x/y.txt');
  assert.equal(fileEdits[0].payload.detail.inputSummary, '/x/y.txt');

  const toolResults = activities(events, 'tool_result');
  assert.equal(toolResults.length, 2);
  assert.equal(toolResults[0].payload.detail.name, 'Write');
  assert.equal(toolResults[0].payload.detail.ok, true);
  assert.equal(toolResults[1].payload.detail.name, null);
  assert.equal(toolResults[1].payload.detail.outputSummary, 'out');

  // thinking_tokens / unknown_top_level / plain user text are ignored; only init emits session.
  assert.equal(events.filter((e) => e.type === 'agent.session').length, 1);

  const summary = parser.summary();
  assert.equal(summary.isError, true);
  assert.equal(summary.subtype, 'error_max_turns');
  assert.equal(summary.finalText, 'Reached max turns');
  assert.deepEqual(summary.permissionDenials, [{ tool_name: 'Bash' }]);
  assert.equal(summary.numTurns, 12);
  assert.deepEqual(summary.usage, { input_tokens: 10, output_tokens: 2 });
  assert.equal(summary.rawLines, 0);

  const exit = classifyExit({ code: 0, parsed: summary });
  assert.deepEqual(exit, { status: 'failed', reason: 'agent_error', exitCode: 0 });
});

test('classifyExit covers cancelled > agent_error > exit code / signal precedence', () => {
  assert.deepEqual(classifyExit({ code: 0, cancelled: true, parsed: { isError: true } }), {
    status: 'cancelled',
    reason: 'cancelled_by_user',
    exitCode: 0,
  });
  assert.deepEqual(classifyExit({ code: 1, cancelled: true }), {
    status: 'cancelled',
    reason: 'cancelled_by_user',
    exitCode: 1,
  });
  assert.deepEqual(classifyExit({ code: 0, parsed: { isError: false } }), {
    status: 'completed',
    reason: 'success',
    exitCode: 0,
  });
  assert.deepEqual(classifyExit({ code: 0, parsed: null }), {
    status: 'completed',
    reason: 'success',
    exitCode: 0,
  });
  assert.deepEqual(classifyExit({ code: 2, parsed: { isError: false } }), {
    status: 'failed',
    reason: 'nonzero_exit',
    exitCode: 2,
  });
  assert.deepEqual(classifyExit({ code: 2, parsed: { isError: true } }), {
    status: 'failed',
    reason: 'agent_error',
    exitCode: 2,
  });
  assert.deepEqual(classifyExit({ code: null, signal: 'SIGKILL', parsed: { isError: false } }), {
    status: 'failed',
    reason: 'killed_by_signal',
    exitCode: null,
    signal: 'SIGKILL',
  });
  assert.deepEqual(classifyExit({ code: null, signal: null }), {
    status: 'failed',
    reason: 'exited_without_code',
    exitCode: null,
  });
});

test('buildLaunch builds both permission profiles, passes goal/model, and validates inputs', () => {
  const env = { LOOM_CLAUDE_BIN: 'C:/fake/bin/claude.exe', PATH: '' };
  const base = buildLaunch({ goal: 'fix it', cwd: 'C:/proj', env, platform: 'win32' });
  assert.equal(base.command, 'C:/fake/bin/claude.exe');
  assert.deepEqual(base.args, [
    '-p',
    'fix it',
    '--output-format',
    'stream-json',
    '--verbose',
    '--permission-prompts',
    'none',
    '--permission-mode',
    'acceptEdits',
    '--allowedTools',
    'Read,Edit,Write,Bash',
  ]);

  const full = buildLaunch({ goal: 'fix it', permission: 'full-access', model: 'sonnet', env, platform: 'win32' });
  assert.deepEqual(full.args.slice(5), [
    '--permission-mode',
    'bypassPermissions',
    '--dangerously-skip-permissions',
    '--model',
    'sonnet',
  ]);

  assert.throws(() => buildLaunch({ goal: '', env }), TypeError);
  assert.throws(() => buildLaunch({ goal: '   ', env }), TypeError);
  assert.throws(() => buildLaunch({ goal: 'x', permission: 'yolo', env }), /Unknown permission profile/);
  assert.throws(() => buildLaunch({ goal: 'x', permission: 'workspace-write', env }), /Unknown permission profile/);

  // Unresolved entry: refuse to build a non-absolute/.cmd spawn instead of hoping for shell resolution.
  assert.throws(
    () => buildLaunch({ goal: 'x', env: { PATH: '' }, platform: 'linux' }),
    (err) => err.code === 'AGENT_NOT_AVAILABLE' && /claude executable not found/.test(err.message),
  );
  assert.throws(
    () =>
      buildLaunch({
        goal: 'x',
        env: { LOOM_CLAUDE_BIN: 'C:/where/claude.cmd' },
        platform: 'win32',
      }),
    (err) => err.code === 'AGENT_NOT_AVAILABLE',
  );
});

test('resumeArgs returns --resume <id> and validates sessionId', () => {
  assert.deepEqual(resumeArgs({ sessionId: 'abc-123' }), ['--resume', 'abc-123']);
  assert.deepEqual(resumeArgs({ sessionId: ' abc-123 ', prompt: 'ignored' }), ['--resume', 'abc-123']);
  assert.throws(() => resumeArgs({}), TypeError);
  assert.throws(() => resumeArgs({ sessionId: '  ' }), TypeError);
});

test('detect reports availability, version, and failure reasons', () => {
  // Use the running node binary as a stand-in for an executable that answers --version.
  const ok = detect({ env: { LOOM_CLAUDE_BIN: process.execPath }, platform: process.platform });
  assert.equal(ok.id, 'claude-code');
  assert.equal(ok.available, true);
  assert.equal(ok.command, process.execPath);
  assert.match(ok.version, /^\d+\.\d+\.\d+$/);
  assert.ok(ok.versionRaw.length > 0);

  const missing = detect({
    env: { LOOM_CLAUDE_BIN: path.join(os.tmpdir(), 'loom-no-such-claude-exe') },
    platform: process.platform,
  });
  assert.equal(missing.available, false);
  assert.match(missing.reason, /Failed to run/);

  const notFound = detect({ env: { PATH: '' }, platform: 'linux' });
  assert.equal(notFound.available, false);
  assert.match(notFound.reason, /not found on PATH/);
});

test('resolveExecutable resolves real entries (.exe / package.json bin .js) and never returns a .cmd shim', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-claude-bin-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  if (process.platform === 'win32') {
    // Windows npm shim layout: <bin>/claude.cmd + node_modules/@anthropic-ai/claude-code (package.json bin -> .exe)
    const winNpm = path.join(root, 'win-npm');
    const pkgRoot = path.join(winNpm, 'node_modules', '@anthropic-ai', 'claude-code');
    const exe = path.join(pkgRoot, 'bin', 'claude.exe');
    fs.mkdirSync(path.dirname(exe), { recursive: true });
    fs.writeFileSync(exe, '');
    fs.writeFileSync(path.join(pkgRoot, 'package.json'), JSON.stringify({ name: '@anthropic-ai/claude-code', bin: { claude: 'bin/claude.exe' } }));
    fs.writeFileSync(path.join(winNpm, 'claude.cmd'), '@echo off\r\n');
    const resolvedWin = resolveExecutable({ env: { PATH: winNpm }, platform: 'win32' });
    assert.equal(resolvedWin.command, exe);
    assert.equal(resolvedWin.via, 'native-bin');

    // Package.json bin pointing at a .js file: run with process.execPath, never spawn the shim.
    const jsNpm = path.join(root, 'js-npm');
    const jsPkgRoot = path.join(jsNpm, 'node_modules', '@anthropic-ai', 'claude-code');
    const cliJs = path.join(jsPkgRoot, 'cli.js');
    fs.mkdirSync(jsPkgRoot, { recursive: true });
    fs.writeFileSync(cliJs, '#!/usr/bin/env node\n');
    fs.writeFileSync(path.join(jsPkgRoot, 'package.json'), JSON.stringify({ name: '@anthropic-ai/claude-code', bin: { claude: 'cli.js' } }));
    fs.writeFileSync(path.join(jsNpm, 'claude.cmd'), '@echo off\r\n');
    const resolvedJs = resolveExecutable({ env: { PATH: jsNpm }, platform: 'win32' });
    assert.equal(resolvedJs.command, process.execPath);
    assert.deepEqual(resolvedJs.argsPrefix, [cliJs]);
    assert.equal(resolvedJs.via, 'node-bin');

    // A .cmd override resolves the real entry beside it (or reports shim-only); it is never returned for spawn.
    const viaOverride = resolveExecutable({ env: { LOOM_CLAUDE_BIN: path.join(winNpm, 'claude.cmd') }, platform: 'win32' });
    assert.equal(viaOverride.command, exe);
    assert.ok(!viaOverride.command.toLowerCase().endsWith('.cmd'));

    // Shim without a package: shim-only (detect explains, never spawns via shell).
    const shimOnly = path.join(root, 'shim-only');
    fs.mkdirSync(shimOnly, { recursive: true });
    fs.writeFileSync(path.join(shimOnly, 'claude.cmd'), '@echo off\r\n');
    const resolvedShim = resolveExecutable({ env: { PATH: shimOnly }, platform: 'win32' });
    assert.equal(resolvedShim.command, null);
    assert.equal(resolvedShim.via, 'shim-only');
    const det = detect({ env: { PATH: shimOnly }, platform: 'win32' });
    assert.equal(det.available, false);
    assert.match(det.reason, /claude\.cmd shim/);

    // Windows native install under %USERPROFILE%\.local\bin\claude.exe.
    const home = path.join(root, 'home');
    fs.mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(home, '.local', 'bin', 'claude.exe'), '');
    const resolvedNative = resolveExecutable({ env: { PATH: '', USERPROFILE: home }, platform: 'win32' });
    assert.equal(resolvedNative.command, path.join(home, '.local', 'bin', 'claude.exe'));
    assert.equal(resolvedNative.via, 'known-dir');
  } else {
    // POSIX: plain `claude` on PATH.
    const posix = path.join(root, 'posix');
    fs.mkdirSync(posix, { recursive: true });
    fs.writeFileSync(path.join(posix, 'claude'), '#!/bin/sh\n');
    const resolvedPosix = resolveExecutable({ env: { PATH: posix }, platform: 'linux' });
    assert.equal(resolvedPosix.command, path.posix.join(posix, 'claude'));
    assert.equal(resolvedPosix.via, 'path');
  }
});

test('parser: ADR v2 default-profile recording (--permission-prompts none) ran Edit + Bash with no denials', () => {
  const raw = readRecording('claude-default-profile.jsonl');
  const { parser, events } = parseAll(raw);
  const commands = activities(events, 'command');
  assert.equal(commands.length, 3);
  assert.ok(commands.some((e) => /Traceback|FAILED/.test(e.payload.detail.output)));
  assert.ok(commands.every((e) => e.payload.detail.ok === true));
  const fileEdits = activities(events, 'file_edit');
  assert.equal(fileEdits.length, 1);
  assert.ok(fileEdits[0].payload.detail.path.endsWith('slugify.py'));
  const summary = parser.summary();
  assert.equal(summary.isError, false);
  assert.deepEqual(summary.permissionDenials, []);
  assert.equal(summary.init.permissionMode, 'acceptEdits');
});

test('parser: ADR §2.6 output caps (head 8 KiB + tail 2 KiB, summary/finalText <= 16 KiB)', () => {
  const head = LIMITS.outputHeadBytes;
  const tail = LIMITS.outputTailBytes;

  // ASCII Bash output: 20000 bytes -> 8192 head + 2048 tail, omitted = 9760.
  const bigOut = `${'H'.repeat(head)}${'M'.repeat(20000 - head - tail)}${'T'.repeat(tail)}`;
  // Multibyte Bash output: '中' * 4000 = 12000 bytes; boundary-safe head 8190 + tail 2046 = 10236 kept.
  const cnOut = '中'.repeat(4000);
  const lines = [
    { type: 'system', subtype: 'init', session_id: 'cap-sess', model: 'm' },
    { type: 'assistant', session_id: 'cap-sess', message: { content: [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'cat big' } }] } },
    { type: 'user', session_id: 'cap-sess', message: { content: [{ type: 'tool_result', tool_use_id: 'b1', is_error: false, content: bigOut }] } },
    { type: 'assistant', session_id: 'cap-sess', message: { content: [{ type: 'tool_use', id: 'b2', name: 'Bash', input: { command: 'cat cn' } }] } },
    { type: 'user', session_id: 'cap-sess', message: { content: [{ type: 'tool_result', tool_use_id: 'b2', is_error: false, content: cnOut }] } },
    { type: 'assistant', session_id: 'cap-sess', message: { content: [{ type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: '/x/big.txt' } }] } },
    { type: 'user', session_id: 'cap-sess', message: { content: [{ type: 'tool_result', tool_use_id: 'r1', is_error: false, content: 'R'.repeat(15000) }] } },
    { type: 'assistant', session_id: 'cap-sess', message: { content: [{ type: 'text', text: 'Y'.repeat(20000) }] } },
    `RAW-${'Z'.repeat(15000)}`,
    { type: 'result', subtype: 'success', is_error: false, session_id: 'cap-sess', result: 'F'.repeat(20000), usage: { input_tokens: 1 } },
  ];
  const { parser, events } = parseAll(jsonl(lines));

  const commands = activities(events, 'command');
  assert.equal(commands.length, 2);
  const ascii = commands[0].payload.detail;
  assert.equal(Buffer.byteLength(ascii.output, 'utf8'), head + tail);
  assert.ok(ascii.output.startsWith('H'.repeat(head)));
  assert.ok(ascii.output.endsWith('T'.repeat(tail)));
  assert.equal(ascii.truncated.omittedBytes, 20000 - head - tail);

  const cn = commands[1].payload.detail;
  assert.equal(Buffer.byteLength(cn.output, 'utf8'), 10236); // 8190 + 2046
  assert.ok(cn.output.startsWith('中'));
  assert.ok(cn.output.endsWith('中'));
  assert.equal(cn.output.includes('\uFFFD'), false);
  assert.equal(cn.truncated.omittedBytes, 12000 - 10236);

  const toolResults = activities(events, 'tool_result');
  assert.equal(Buffer.byteLength(toolResults[0].payload.detail.outputSummary, 'utf8'), head + tail);
  assert.equal(toolResults[0].payload.detail.truncated.omittedBytes, 15000 - head - tail);

  const messages = activities(events, 'message');
  assert.equal(Buffer.byteLength(messages[0].payload.detail.text, 'utf8'), head + tail);
  assert.equal(messages[0].payload.detail.truncated.omittedBytes, 20000 - head - tail);

  const raws = activities(events, 'raw');
  assert.equal(Buffer.byteLength(raws[0].payload.detail.text, 'utf8'), head + tail);
  assert.equal(raws[0].payload.detail.truncated.omittedBytes, 15004 - head - tail);

  const summary = parser.summary();
  assert.equal(Buffer.byteLength(summary.finalText, 'utf8'), LIMITS.summaryMaxBytes);
  assert.equal(summary.finalTextOmittedBytes, 20000 - LIMITS.summaryMaxBytes);
  const status = activities(events, 'status')[0].payload.detail;
  assert.equal(Buffer.byteLength(status.finalText, 'utf8'), LIMITS.summaryMaxBytes);
  assert.equal(status.truncated.omittedBytes, 20000 - LIMITS.summaryMaxBytes);

  // Multibyte finalText cap stays on a code-point boundary: 6000 * 3 = 18000 bytes -> 16383 kept.
  const cnResult = parseAll(
    jsonl([{ type: 'result', subtype: 'success', is_error: false, session_id: 's', result: '中'.repeat(6000) }]),
  );
  assert.equal(Buffer.byteLength(cnResult.parser.summary().finalText, 'utf8'), 16383);
  assert.equal(cnResult.parser.summary().finalTextOmittedBytes, 18000 - 16383);
  assert.equal(cnResult.parser.summary().finalText.includes('\uFFFD'), false);

  // Every emitted payload.summary stays <= 16 KiB.
  for (const event of events) {
    if (event.payload && typeof event.payload.summary === 'string') {
      assert.ok(Buffer.byteLength(event.payload.summary, 'utf8') <= LIMITS.summaryMaxBytes);
    }
  }
});
