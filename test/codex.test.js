import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as codex from '../src/agents/codex.js';
import { resolveCodexEntry, spawnCodex, clearTrackedProcesses } from '../src/agents/win-spawn.js';
import { runTask } from '../src/runner.js';
import { readEvents } from '../src/events.js';
import { replayEvents } from '../src/replay.js';
import { capOutputText, EVENT_CAPS } from '../src/event-caps.js';
import { createWebServer } from '../src/web/server.js';
import { getSession } from '../src/sessions.js';
import { getSettings, updateSettings } from '../src/settings.js';
import { makeTempDir, writeScript, waitFor } from './_helpers.js';
import { spawnSync } from 'node:child_process';

function tempRoot(t, prefix = 'loom-codex-') {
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

function makeCodexPackage(root, { version = '0.179.0', bin = { codex: 'bin/codex.js' }, files = ['bin/codex.js'] } = {}) {
  const pkgRoot = path.join(root, 'node_modules', '@openai', 'codex');
  fs.mkdirSync(pkgRoot, { recursive: true });
  fs.writeFileSync(path.join(pkgRoot, 'package.json'), JSON.stringify({ name: '@openai/codex', version, bin }));
  for (const rel of files) {
    const target = path.join(pkgRoot, ...rel.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, '');
  }
  return pkgRoot;
}

function jsonl(lines) {
  return `${lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n')}\n`;
}

function feedAll(text, opts = {}) {
  const parser = codex.createParser(opts);
  const events = parser.feed(text);
  events.push(...parser.end());
  return { events, parser, summary: parser.summary() };
}

function activities(events, kind) {
  return events.filter((e) => e.type === 'agent.activity' && e.payload.kind === kind);
}

// ---------------------------------------------------------------------------
// Entry resolution (never .cmd; LOOM_CODEX_BIN override)
// ---------------------------------------------------------------------------

test('resolveCodexEntry (win32): codex.cmd is only a breadcrumb -> @openai/codex bin/codex.js via node-bin', { skip: process.platform !== 'win32' }, (t) => {
  const root = tempRoot(t);
  const pkgRoot = makeCodexPackage(root);
  fs.writeFileSync(path.join(root, 'codex.cmd'), '@echo off\r\n');
  const entry = resolveCodexEntry({ env: { PATH: root }, platform: 'win32' });
  assert.ok(entry);
  const js = path.join(pkgRoot, 'bin', 'codex.js');
  assert.equal(entry.command, process.execPath);
  assert.deepEqual(entry.prefixArgs, [js]);
  assert.equal(entry.kind, 'node-bin');
  assert.equal(entry.sourcePath, js);
  assert.equal(entry.version, '0.179.0');
  assert.equal(entry.via, 'path-shim-package');
  assert.ok(!entry.command.toLowerCase().endsWith('.cmd'));
  assert.ok(!entry.prefixArgs[0].toLowerCase().endsWith('.cmd'));
});

test('resolveCodexEntry (win32): codex.exe on PATH, APPDATA npm root, home native, shim-only -> null', { skip: process.platform !== 'win32' }, (t) => {
  const root = tempRoot(t);
  const pathDir = path.join(root, 'bin');
  fs.mkdirSync(pathDir, { recursive: true });
  const directExe = path.join(pathDir, 'codex.exe');
  fs.writeFileSync(directExe, '');
  const direct = resolveCodexEntry({ env: { PATH: pathDir }, platform: 'win32' });
  assert.equal(direct.command, directExe);
  assert.equal(direct.kind, 'native');
  assert.equal(direct.via, 'path-exe');
  assert.ok(!direct.command.toLowerCase().endsWith('.cmd'));

  const appdata = path.join(root, 'appdata');
  const npmRoot = path.join(appdata, 'npm');
  const pkgRoot = makeCodexPackage(npmRoot);
  const viaAppData = resolveCodexEntry({ env: { PATH: '', APPDATA: appdata }, platform: 'win32' });
  assert.equal(viaAppData.command, process.execPath);
  assert.deepEqual(viaAppData.prefixArgs, [path.join(pkgRoot, 'bin', 'codex.js')]);
  assert.equal(viaAppData.via, 'appdata-npm-package');

  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
  const homeExe = path.join(home, '.local', 'bin', 'codex.exe');
  fs.writeFileSync(homeExe, '');
  const viaHome = resolveCodexEntry({ env: { PATH: '', USERPROFILE: home }, platform: 'win32' });
  assert.equal(viaHome.command, homeExe);
  assert.equal(viaHome.via, 'home-native');

  const shimOnly = path.join(root, 'shim-only');
  fs.mkdirSync(shimOnly, { recursive: true });
  fs.writeFileSync(path.join(shimOnly, 'codex.cmd'), '@echo off\r\n');
  assert.equal(resolveCodexEntry({ env: { PATH: shimOnly }, platform: 'win32' }), null);
});

test('resolveCodexEntry: LOOM_CODEX_BIN overrides (.cmd -> package beside it, .js -> node-bin, missing -> null); legacy BATON_ fallback', { skip: process.platform !== 'win32' }, (t) => {
  const root = tempRoot(t);
  const pkgRoot = makeCodexPackage(root);
  const shim = path.join(root, 'codex.cmd');
  fs.writeFileSync(shim, '@echo off\r\n');

  const fromShim = resolveCodexEntry({ env: { PATH: '', LOOM_CODEX_BIN: shim }, platform: 'win32' });
  assert.equal(fromShim.command, process.execPath);
  assert.deepEqual(fromShim.prefixArgs, [path.join(pkgRoot, 'bin', 'codex.js')]);
  assert.equal(fromShim.via, 'env-shim-package');
  assert.ok(!fromShim.command.toLowerCase().endsWith('.cmd'));

  const legacyShim = resolveCodexEntry({ env: { PATH: '', BATON_CODEX_BIN: shim }, platform: 'win32' });
  assert.equal(legacyShim.via, 'env-shim-package');

  const jsFile = path.join(root, 'fake-codex.js');
  fs.writeFileSync(jsFile, '// fake');
  const fromJs = resolveCodexEntry({ env: { PATH: '', LOOM_CODEX_BIN: jsFile }, platform: 'win32' });
  assert.equal(fromJs.command, process.execPath);
  assert.deepEqual(fromJs.prefixArgs, [jsFile]);
  assert.equal(fromJs.kind, 'node-bin');
  assert.equal(fromJs.via, 'env');

  assert.equal(resolveCodexEntry({ env: { PATH: '', LOOM_CODEX_BIN: path.join(root, 'nope.exe') }, platform: 'win32' }), null);
  // A .cmd override without a package beside it stays unresolved — never returns the shim.
  const lonely = path.join(root, 'lonely');
  fs.mkdirSync(lonely);
  const lonelyShim = path.join(lonely, 'codex.cmd');
  fs.writeFileSync(lonelyShim, '@echo off\r\n');
  assert.equal(resolveCodexEntry({ env: { PATH: '', LOOM_CODEX_BIN: lonelyShim }, platform: 'win32' }), null);
});

test('spawnCodex: shell:false, cwd, stdio stdin ignored (Codex must not wait on stdin), resolved entry, tracks pid', (t) => {
  t.after(() => clearTrackedProcesses());
  clearTrackedProcesses();
  const calls = [];
  const fakeChild = { pid: 5151, once() {} };
  const entry = { command: '/fake/node', prefixArgs: ['/fake/codex.js'], kind: 'node-bin', sourcePath: '/fake/codex.js', via: 'test' };
  const res = spawnCodex(
    { args: ['exec', '--json', 'hi'], cwd: '/fake/project', env: { LOOM_CODEX_TEST: 'yes' } },
    {
      entry,
      spawn: (command, args, options) => {
        calls.push({ command, args, options });
        return fakeChild;
      },
    },
  );
  assert.equal(res.child, fakeChild);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, '/fake/node');
  assert.deepEqual(calls[0].args, ['/fake/codex.js', 'exec', '--json', 'hi']);
  assert.equal(calls[0].options.cwd, '/fake/project');
  assert.equal(calls[0].options.env.LOOM_CODEX_TEST, 'yes');
  assert.equal(calls[0].options.shell, false);
  assert.equal(calls[0].options.windowsHide, true);
  assert.deepEqual(calls[0].options.stdio, ['ignore', 'pipe', 'pipe']);
});

test('spawnCodex: missing entry throws CODEX_ENTRY_NOT_FOUND and never spawns', (t) => {
  const root = tempRoot(t);
  const shim = path.join(root, 'codex.cmd');
  fs.writeFileSync(shim, '@echo off\r\n');
  let spawned = false;
  assert.throws(
    () =>
      spawnCodex(
        { args: ['exec', 'hi'], cwd: root, env: { PATH: '', APPDATA: '', USERPROFILE: '', HOME: '', LOOM_CODEX_BIN: shim } },
        {
          platform: 'win32',
          spawn: () => {
            spawned = true;
            return { pid: 1 };
          },
        },
      ),
    (err) => err.code === 'CODEX_ENTRY_NOT_FOUND',
  );
  assert.equal(spawned, false);
});

// ---------------------------------------------------------------------------
// Command construction
// ---------------------------------------------------------------------------

test('buildCodexArgs: fresh vs resume order, three permission tiers, optional model', () => {
  assert.deepEqual(codex.buildCodexArgs({ goal: 'do it' }), [
    'exec', '--json', '--skip-git-repo-check', '-s', 'workspace-write', 'do it',
  ]);
  assert.deepEqual(codex.buildCodexArgs({ goal: 'do it', permission: 'read-only' }), [
    'exec', '--json', '--skip-git-repo-check', '-s', 'read-only', 'do it',
  ]);
  const full = codex.buildCodexArgs({ goal: 'do it', permission: 'full-access' });
  assert.deepEqual(full, ['exec', '--json', '--skip-git-repo-check', '--dangerously-bypass-approvals-and-sandbox', 'do it']);
  assert.ok(!full.includes('-s'), 'full-access does not combine -s with bypass');
  assert.ok(!full.includes('--approve-for-me'), '--approve-for-me is never mixed with -s');

  // Options (sandbox + model) must precede the `resume` subcommand.
  const resumed = codex.buildCodexArgs({
    goal: 'next',
    permission: 'read-only',
    model: 'gpt-5-codex',
    resume: '01a2ca0c-thread',
  });
  assert.deepEqual(resumed, [
    'exec', '--json', '--skip-git-repo-check', '-s', 'read-only', '-m', 'gpt-5-codex',
    'resume', '01a2ca0c-thread', 'next',
  ]);
  const resumeIdx = resumed.indexOf('resume');
  assert.ok(resumed.indexOf('-s') < resumeIdx);
  assert.ok(resumed.indexOf('-m') < resumeIdx);
  assert.ok(!resumed.includes('--last'), 'never relies on --last');
  // Empty/whitespace model is omitted.
  assert.deepEqual(codex.buildCodexArgs({ goal: 'x', model: '   ' }), [
    'exec', '--json', '--skip-git-repo-check', '-s', 'workspace-write', 'x',
  ]);
  assert.throws(() => codex.buildCodexArgs({ goal: '' }), /non-empty goal/);
  assert.throws(() => codex.buildCodexArgs({ goal: 'x', permission: 'nope' }), /unknown permission/);
});

test('permissionProfiles: honest labels/descriptions, sandbox flags; models default only', async () => {
  assert.deepEqual(Object.keys(codex.permissionProfiles), ['default', 'read-only', 'full-access']);
  assert.equal(codex.permissionProfiles.default.label, 'Codex sandbox: write to current project');
  assert.equal(codex.permissionProfiles.default.isSandbox, true);
  assert.match(codex.permissionProfiles.default.description, /-s workspace-write/);
  assert.match(codex.permissionProfiles.default.description, /provided by Codex/);
  assert.equal(codex.permissionProfiles['read-only'].label, 'Read-only sandbox');
  assert.equal(codex.permissionProfiles['read-only'].isSandbox, true);
  assert.equal(codex.permissionProfiles['full-access'].label, 'Full access (bypass approvals and sandbox)');
  assert.equal(codex.permissionProfiles['full-access'].isSandbox, false);
  assert.equal(codex.capabilities.supportsFollowup, false);
  assert.equal(codex.capabilities.supportsSubagents, false);
  assert.equal(codex.capabilities.agentAssignedSessionId, true);

  const models = await codex.listModels();
  assert.equal(models.source, 'fallback');
  assert.deepEqual(models.models, [{ value: null, displayName: 'Default (determined by Codex config)', isDefault: true }]);
});

test('detect: resolves LOOM_CODEX_BIN fake script and reports version; missing entry reports unavailable', (t) => {
  const script = writeScript(
    t,
    "if (process.argv.includes('--version')) { console.log('codex-cli 0.179.0'); process.exit(0); }\n",
  );
  const det = codex.detect({ env: { PATH: '', LOOM_CODEX_BIN: script, APPDATA: '', USERPROFILE: '', HOME: '' }, platform: process.platform });
  assert.equal(det.available, true);
  assert.equal(det.id, 'codex');
  assert.equal(det.version, '0.179.0');
  assert.equal(det.versionRaw, 'codex-cli 0.179.0');
  assert.equal(det.kind, 'node-bin');

  const missing = codex.detect({ env: { PATH: '', APPDATA: '', USERPROFILE: '', HOME: '', LOOM_CODEX_BIN: '' }, platform: 'win32' });
  assert.equal(missing.available, false);
  assert.match(missing.reason, /codex executable not found/);
});

// ---------------------------------------------------------------------------
// JSONL parser / event normalization
// ---------------------------------------------------------------------------

test('parser: thread.started, reasoning, agent_message (final_answer), turn.completed usage + status', () => {
  const fixture = jsonl([
    { type: 'thread.started', thread_id: 'thr-123' },
    { type: 'turn.started' },
    { type: 'item.started', item: { id: 'r1', type: 'reasoning', text: '' } },
    { type: 'item.completed', item: { id: 'r1', type: 'reasoning', text: 'thinking about it' } },
    { type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'commentary text', phase: 'commentary' } },
    { type: 'item.completed', item: { id: 'm2', type: 'agent_message', text: 'final answer', phase: 'final_answer' } },
    { type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 20, reasoning_output_tokens: 10 } },
  ]);
  const { events, summary } = feedAll(fixture, { model: 'gpt-5-codex' });
  assert.equal(events[0].type, 'agent.session');
  assert.deepEqual(events[0].payload, { sessionId: 'thr-123', model: 'gpt-5-codex' });
  assert.equal(activities(events, 'thinking').length, 1);
  assert.equal(activities(events, 'thinking')[0].payload.detail.text, 'thinking about it');
  const messages = activities(events, 'message');
  assert.equal(messages.length, 2);
  assert.equal(messages[0].payload.detail.text, 'commentary text');
  assert.equal(messages[0].payload.detail.phase, 'commentary');
  assert.equal(messages[1].payload.detail.text, 'final answer');
  assert.equal(messages[1].payload.detail.phase, 'final_answer');
  assert.equal(summary.finalText, 'final answer', 'phase=final_answer is preferred as finalText');
  assert.equal(summary.sessionId, 'thr-123');
  assert.equal(summary.isError, false);
  assert.equal(summary.sawTurnCompleted, true);
  assert.deepEqual(summary.usage, {
    input_tokens: 100,
    cached_input_tokens: 40,
    output_tokens: 20,
    reasoning_output_tokens: 10,
    total_tokens: 120,
  });
  const status = activities(events, 'status');
  assert.equal(status.length, 1);
  assert.equal(status[0].payload.detail.subtype, 'success');
  assert.equal(status[0].payload.detail.finalText, 'final answer');
  assert.deepEqual(status[0].payload.detail.usage, summary.usage);
});

test('parser: agent_message without phase falls back to last message as finalText', () => {
  const { summary } = feedAll(
    jsonl([
      { type: 'thread.started', thread_id: 'thr-x' },
      { type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'first' } },
      { type: 'item.completed', item: { id: 'm2', type: 'agent_message', text: 'last' } },
      { type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 2 } },
    ]),
  );
  assert.equal(summary.finalText, 'last');
});

test('parser: command_execution success + failure -> tool_use at start, command at completion (exitCode/ok/output)', () => {
  const fixture = jsonl([
    { type: 'thread.started', thread_id: 'thr-cmd' },
    { type: 'item.started', item: { id: 'c1', type: 'command_execution', command: 'echo hi', aggregated_output: '', exit_code: null, status: 'in_progress' } },
    { type: 'item.completed', item: { id: 'c1', type: 'command_execution', command: 'echo hi', aggregated_output: 'hi\n', exit_code: 0, status: 'completed' } },
    { type: 'item.started', item: { id: 'c2', type: 'command_execution', command: 'exit 2', status: 'in_progress' } },
    { type: 'item.completed', item: { id: 'c2', type: 'command_execution', command: 'exit 2', aggregated_output: 'boom\n', exit_code: 2, status: 'failed' } },
    { type: 'turn.completed', usage: { input_tokens: 5, output_tokens: 3 } },
  ]);
  const { events } = feedAll(fixture);
  const toolUses = activities(events, 'tool_use');
  assert.equal(toolUses.length, 2);
  assert.equal(toolUses[0].payload.detail.toolClass, 'command');
  assert.equal(toolUses[0].payload.detail.command, 'echo hi');
  assert.equal(toolUses[0].payload.toolUseId, 'c1');
  const cmds = activities(events, 'command');
  assert.equal(cmds.length, 2);
  assert.equal(cmds[0].payload.detail.command, 'echo hi');
  assert.equal(cmds[0].payload.detail.exitCode, 0);
  assert.equal(cmds[0].payload.detail.ok, true);
  assert.equal(cmds[0].payload.detail.output, 'hi\n');
  assert.equal(cmds[0].payload.detail.toolUseId, 'c1');
  assert.match(cmds[0].payload.detail.sha256, /^[0-9a-f]{64}$/);
  assert.equal(cmds[1].payload.detail.command, 'exit 2');
  assert.equal(cmds[1].payload.detail.exitCode, 2);
  assert.equal(cmds[1].payload.detail.ok, false);
  assert.equal(cmds[1].payload.detail.output, 'boom\n');
});

test('parser: command_execution output capped (head 8KiB + tail 2KiB + sha256 + artifact) and status=failed without exit code', (t) => {
  const artifactsDir = tempRoot(t, 'loom-codex-artifacts-');
  const big = `${'A'.repeat(EVENT_CAPS.outputHeadBytes)}${'B'.repeat(2000)}${'C'.repeat(EVENT_CAPS.outputTailBytes)}`;
  const fixture = jsonl([
    { type: 'thread.started', thread_id: 'thr-big' },
    { type: 'item.started', item: { id: 'cb', type: 'command_execution', command: 'big', status: 'in_progress' } },
    { type: 'item.completed', item: { id: 'cb', type: 'command_execution', command: 'big', aggregated_output: big, exit_code: 0, status: 'completed' } },
    { type: 'item.completed', item: { id: 'cf', type: 'command_execution', command: 'false', aggregated_output: 'nope', exit_code: null, status: 'failed' } },
    { type: 'turn.completed', usage: {} },
  ]);
  const { events } = feedAll(fixture, { artifactsDir });
  const cmds = activities(events, 'command');
  const detail = cmds[0].payload.detail;
  assert.equal(detail.output, capOutputText(big).text);
  assert.equal(Buffer.byteLength(detail.output, 'utf8'), EVENT_CAPS.outputHeadBytes + EVENT_CAPS.outputTailBytes);
  assert.equal(detail.truncated.omittedBytes, 2000);
  assert.equal(detail.sha256, codex.sha256Hex(big));
  assert.equal(detail.artifact, 'artifacts/cb.txt');
  assert.equal(fs.readFileSync(path.join(artifactsDir, 'cb.txt'), 'utf8'), big);
  assert.equal(cmds[1].payload.detail.ok, false);
  assert.equal(cmds[1].payload.detail.exitCode, null);
});

test('parser: tool_call -> tool_use + tool_result; tool_call without started still emits paired rows', (t) => {
  const artifactsDir = tempRoot(t, 'loom-codex-tool-');
  const fixture = jsonl([
    { type: 'thread.started', thread_id: 'thr-tool' },
    { type: 'item.started', item: { id: 't1', type: 'tool_call', name: 'read_file', arguments: { path: 'a.txt' } } },
    { type: 'item.completed', item: { id: 't1', type: 'tool_call', name: 'read_file', result: 'file contents' } },
    { type: 'item.completed', item: { id: 't2', type: 'tool_call', name: 'web_search', status: 'failed', error: 'nope' } },
  ]);
  const { events } = feedAll(fixture, { artifactsDir });
  const uses = activities(events, 'tool_use');
  assert.equal(uses.length, 2);
  assert.equal(uses[0].payload.detail.name, 'read_file');
  assert.match(uses[0].payload.detail.inputSummary, /a\.txt/);
  const results = activities(events, 'tool_result');
  assert.equal(results.length, 2);
  assert.equal(results[0].payload.detail.name, 'read_file');
  assert.equal(results[0].payload.detail.ok, true);
  assert.equal(results[0].payload.detail.outputSummary, 'file contents');
  assert.equal(results[0].payload.detail.toolUseId, 't1');
  assert.equal(results[1].payload.detail.ok, false);
  assert.equal(results[1].payload.detail.name, 'web_search');
});

test('parser: file_change -> file_edit; unknown item type / unknown event / non-JSON line -> raw (never lost)', () => {
  const fixture = jsonl([
    { type: 'thread.started', thread_id: 'thr-misc' },
    { type: 'item.completed', item: { id: 'f1', type: 'file_change', changes: [{ path: 'a.txt', kind: 'update' }, { path: 'b.txt', kind: 'add' }] } },
    { type: 'item.completed', item: { id: 'u1', type: 'mystery_item', foo: 'bar' } },
    { type: 'some.unknown.event', detail: { x: 1 } },
    'not json at all',
  ]);
  const { events, summary } = feedAll(fixture);
  const edits = activities(events, 'file_edit');
  assert.equal(edits.length, 2);
  assert.equal(edits[0].payload.detail.path, 'a.txt');
  assert.equal(edits[0].payload.detail.tool, 'file_change');
  assert.equal(edits[1].payload.detail.path, 'b.txt');
  const raws = activities(events, 'raw');
  assert.equal(raws.length, 3);
  assert.equal(raws[0].payload.detail.itemType, 'mystery_item');
  assert.match(raws[0].payload.detail.text, /mystery_item/);
  assert.equal(raws[1].payload.detail.eventType, 'some.unknown.event');
  assert.equal(raws[2].payload.detail.stream, 'stdout');
  assert.equal(raws[2].payload.detail.text, 'not json at all');
  assert.equal(summary.parsedLines, 4);
  assert.equal(summary.rawLines, 1);
});

test('parser: turn.failed and error events mark failure with subtype/message', () => {
  const failed = feedAll(
    jsonl([
      { type: 'thread.started', thread_id: 'thr-fail' },
      { type: 'turn.failed', error: { message: 'model refused' } },
    ]),
  );
  assert.equal(failed.summary.isError, true);
  assert.equal(failed.summary.subtype, 'turn.failed');
  assert.equal(failed.summary.error, 'model refused');
  const st = activities(failed.events, 'status')[0];
  assert.equal(st.payload.detail.isError, true);
  assert.equal(st.payload.detail.error, 'model refused');

  const err = feedAll(
    jsonl([
      { type: 'thread.started', thread_id: 'thr-err' },
      { type: 'error', message: 'stream disconnected' },
    ]),
  );
  assert.equal(err.summary.isError, true);
  assert.equal(err.summary.subtype, 'error');
  assert.equal(err.summary.error, 'stream disconnected');
  assert.equal(activities(err.events, 'status')[0].payload.detail.error, 'stream disconnected');
});

test('parser: chunk boundaries (byte-level splits incl. multi-byte UTF-8) produce identical events', () => {
  const fixture = jsonl([
    { type: 'thread.started', thread_id: 'thr-chunk' },
    { type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: '中文回复：完成 ✅', phase: 'final_answer' } },
    { type: 'item.completed', item: { id: 'c1', type: 'command_execution', command: 'echo 你好', aggregated_output: '你好\n', exit_code: 0, status: 'completed' } },
    { type: 'turn.completed', usage: { input_tokens: 3, output_tokens: 4 } },
  ]);
  const full = feedAll(fixture);
  const buf = Buffer.from(fixture, 'utf8');
  for (const size of [1, 7, 13, 64]) {
    const parser = codex.createParser();
    const events = [];
    for (let i = 0; i < buf.length; i += size) {
      events.push(...parser.feed(buf.subarray(i, Math.min(buf.length, i + size))));
    }
    events.push(...parser.end());
    assert.deepEqual(events, full.events, `chunk size ${size}`);
    assert.deepEqual(parser.summary(), full.summary);
  }
});

test('stderr handler: ignores stdin/approval warnings, keeps other lines capped as raw', () => {
  const events = [];
  const h = codex.createStderrHandler({ onEvent: (e) => events.push(e) });
  h.feed('Reading additional input from stdin. Close stdin to start the turn.\n');
  h.feed('WARNING: This thread is configured to ask a human for approval. `codex exec` runs non-interactively\n');
  h.feed('- To disable approval prompts for this and future turns, pass `--config`\n');
  h.feed('real error line\n');
  h.feed('partial tail');
  h.flush();
  assert.equal(events.length, 2);
  assert.equal(events[0].payload.detail.text, 'real error line');
  assert.equal(events[1].payload.detail.text, 'partial tail');
  assert.equal(events[0].payload.kind, 'raw');
  assert.equal(h.stats().ignored, 3);
});

test('stderr handler: MCP startup/teardown noise suppressed from timeline, saved to artifact; real errors kept', (t) => {
  const events = [];
  const artifactsDir = path.join(tempRoot(t, 'loom-codex-noise-'), 'artifacts');
  const h = codex.createStderrHandler({ onEvent: (e) => events.push(e), artifactsDir });
  h.feed('2026-12-31T03:10:17.769961Z  WARN codex_mcp_startup: MCP server unavailable server_name="amap-maps" reason="initialization failed"\n');
  h.feed('2026-12-31T03:11:01.597093Z ERROR codex_mcp::connection_manager: MCP tool call failed during startup server=node_repl tool="turn_ended"\n');
  h.feed('2026-12-31T03:11:01.597166Z ERROR codex_mcp::connection_manager: MCP tool call failed during startup server=cua_repl (environment local) tool="turn_ended"\n');
  // Genuine errors must NOT be swallowed: other tool, other module, plain text.
  h.feed('2026-12-31T03:10:56.605203Z ERROR codex_app_server::bespoke_event_handling: client approval request failed\n');
  h.feed('2026-12-31T03:10:56.656702Z ERROR codex_core::tools::router: error=exec_command failed: CreateProcess { message: "Rejected" }\n');
  h.feed('2026-12-31T03:11:02.000000Z ERROR codex_mcp::connection_manager: MCP tool call failed during startup server=node_repl tool="shell"\n');
  h.feed('codex: something broke\n');
  h.flush();
  const texts = events.map((e) => e.payload.detail.text);
  assert.equal(texts.length, 4, `unexpected events: ${JSON.stringify(texts)}`);
  assert.ok(texts.every((x) => !/codex_mcp_startup: MCP server unavailable|turn_ended/.test(x)));
  assert.ok(texts.some((x) => /codex_app_server::bespoke_event_handling/.test(x)));
  assert.ok(texts.some((x) => /codex_core::tools::router/.test(x)));
  // An MCP error for a real tool ("shell") is not the benign turn_ended teardown — kept.
  assert.ok(texts.some((x) => /tool="shell"/.test(x)));
  assert.ok(texts.includes('codex: something broke'));
  const stats = h.stats();
  assert.equal(stats.mcpNoise, 3);
  assert.equal(stats.emitted, 4);
  assert.equal(stats.mcpNoiseArtifact, 'artifacts/stderr-mcp-noise.log');
  const artifact = fs.readFileSync(path.join(artifactsDir, 'stderr-mcp-noise.log'), 'utf8');
  const lines = artifact.trim().split('\n');
  assert.equal(lines.length, 3);
  assert.match(lines[0], /WARN codex_mcp_startup: MCP server unavailable/);
  assert.match(lines[1], /tool="turn_ended"/);
  assert.match(lines[2], /cua_repl/);
});

test('stderr handler: debug flag re-emits MCP noise as raw while still logging artifact', (t) => {
  const events = [];
  const artifactsDir = path.join(tempRoot(t, 'loom-codex-noise-debug-'), 'artifacts');
  const h = codex.createStderrHandler({ onEvent: (e) => events.push(e), artifactsDir, debug: true });
  const noise = '2026-12-31T03:10:17.769961Z  WARN codex_mcp_startup: MCP server unavailable server_name="amap-maps" reason="initialization failed"';
  h.feed(`${noise}\n`);
  h.flush();
  assert.equal(events.length, 1);
  assert.equal(events[0].payload.kind, 'raw');
  assert.equal(events[0].payload.detail.stream, 'stderr');
  assert.equal(events[0].payload.detail.text, noise);
  assert.equal(h.stats().mcpNoise, 1);
  assert.equal(fs.readFileSync(path.join(artifactsDir, 'stderr-mcp-noise.log'), 'utf8'), `${noise}\n`);
});

// ---------------------------------------------------------------------------
// Runner E2E with a fake Codex CLI script (no network)
// ---------------------------------------------------------------------------

const FAKE_CODEX = `
const fs = require('fs');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('codex-cli 0.179.0-fake'); process.exit(0); }
if (process.env.CODEX_ARGS_LOG) fs.appendFileSync(process.env.CODEX_ARGS_LOG, JSON.stringify(args) + '\\n', 'utf8');
const emit = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const prompt = args[args.length - 1] || '';
const resumeIdx = args.indexOf('resume');
const resumeId = resumeIdx >= 0 ? args[resumeIdx + 1] : null;
const thread = resumeId || 'thread-fake-001';
emit({ type: 'thread.started', thread_id: thread });
emit({ type: 'turn.started' });
if (prompt.includes('mcp-noise')) {
  process.stderr.write('2026-12-31T03:10:17.769961Z  WARN codex_mcp_startup: MCP server unavailable server_name="amap-maps" reason="initialization failed"\\n');
  process.stderr.write('2026-12-31T03:11:01.597093Z ERROR codex_mcp::connection_manager: MCP tool call failed during startup server=node_repl tool="turn_ended"\\n');
  process.stderr.write('2026-12-31T03:10:56.656702Z ERROR codex_core::tools::router: error=exec_command failed: fake boom\\n');
}
if (prompt.includes('slow')) {
  emit({ type: 'item.completed', item: { id: 'm0', type: 'agent_message', text: 'working slowly', phase: 'commentary' } });
  setInterval(() => {}, 1000);
  return;
}
if (prompt.includes('fail-turn')) {
  emit({ type: 'turn.failed', error: { message: 'fake turn failed' } });
  process.exit(0);
}
if (prompt.includes('fail-error')) {
  emit({ type: 'error', message: 'fake stream error' });
  process.exit(0);
}
if (prompt.includes('fail-exit')) {
  emit({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'partial', phase: 'commentary' } });
  process.exit(3);
}
if (prompt.includes('no-complete')) {
  emit({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'no turn.completed' } });
  process.exit(0);
}
if (prompt.includes('big-output')) {
  const big = 'A'.repeat(9000) + 'B'.repeat(3000);
  emit({ type: 'item.started', item: { id: 'cb', type: 'command_execution', command: 'big-cmd', status: 'in_progress' } });
  emit({ type: 'item.completed', item: { id: 'cb', type: 'command_execution', command: 'big-cmd', aggregated_output: big, exit_code: 0, status: 'completed' } });
  emit({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'big done', phase: 'final_answer' } });
  emit({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5, cached_input_tokens: 2, reasoning_output_tokens: 1 } });
  process.exit(0);
}
if (prompt.includes('command')) {
  emit({ type: 'item.started', item: { id: 'c1', type: 'command_execution', command: 'node -v', status: 'in_progress' } });
  emit({ type: 'item.completed', item: { id: 'c1', type: 'command_execution', command: 'node -v', aggregated_output: 'v24.1.0\\n', exit_code: 0, status: 'completed' } });
}
emit({ type: 'item.completed', item: { id: 'r1', type: 'reasoning', text: 'fake reasoning' } });
fs.writeFileSync('out.txt', 'fake codex wrote this\\n');
const reply = resumeId ? 'resumed:' + resumeId + ':' + prompt : 'done: ' + prompt;
emit({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: reply, phase: 'final_answer' } });
emit({ type: 'turn.completed', usage: { input_tokens: 11, output_tokens: 3, cached_input_tokens: 1, reasoning_output_tokens: 2 } });
process.exit(0);
`;

function makeFakeEntry(scriptPath) {
  return { command: process.execPath, prefixArgs: [scriptPath], kind: 'node-bin', sourcePath: scriptPath, via: 'test' };
}

function makeCodexAdapter({ scriptPath, env = {}, detect } = {}) {
  const entry = makeFakeEntry(scriptPath);
  return {
    ...codex.default,
    detect: () =>
      detect ?? {
        id: 'codex',
        available: true,
        command: process.execPath,
        version: '0.179.0-fake',
        kind: 'node-bin',
      },
    runSession: (opts) =>
      codex.runSession({ ...opts, deps: { entry, env, exitWaitMs: 500 } }),
  };
}

test('runner E2E (fake codex): events v1, command/reasoning/message mapping, patch, meta/providerHandle, live===replay', async (t) => {
  const dir = makeTempDir(t, 'loom-codex-run-');
  const dataDir = makeTempDir(t, 'loom-codex-data-');
  const scriptPath = writeScript(t, FAKE_CODEX);
  const adapter = makeCodexAdapter({ scriptPath });
  // Git repo so the workspace patch is a real unified diff (not the non-git manifest).
  const git = (...args) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  if (git('--version').status !== 0) {
    t.skip('git is not available');
    return;
  }
  assert.equal(git('init', '-q').status, 0);
  assert.equal(git('config', 'user.email', 'test@example.com').status, 0);
  assert.equal(git('config', 'user.name', 'Loom Test').status, 0);
  fs.writeFileSync(path.join(dir, 'README.md'), 'base\n');
  assert.equal(git('add', 'README.md').status, 0);
  assert.equal(git('commit', '-q', '-m', 'init').status, 0);

  const result = await runTask({ goal: 'run a command please', dir, dataDir, agentId: 'codex', adapter, origin: 'test' });
  const { events, summary, runDir, metaPath } = result;

  assert.equal(summary.status, 'succeeded');
  assert.equal(summary.agent.id, 'codex');
  assert.equal(summary.agent.sessionId, 'thread-fake-001');
  assert.equal(summary.claudeSessionId, 'thread-fake-001');
  assert.equal(summary.finalText, 'done: run a command please');
  assert.equal(summary.exitCode, 0);
  assert.equal(summary.commands.length, 1);
  assert.equal(summary.commands[0].command, 'node -v');
  assert.equal(summary.commands[0].exitCode, 0);
  assert.equal(summary.commands[0].ok, true);
  assert.equal(summary.commands[0].output, 'v24.1.0\n');
  assert.equal(summary.commands[0].artifact, 'artifacts/c1.txt');
  assert.equal(summary.usage.input_tokens, 11);
  assert.equal(summary.usage.output_tokens, 3);
  assert.equal(summary.usage.total_tokens, 14);
  assert.equal(summary.usage.cached_input_tokens, 1);
  assert.equal(summary.usage.reasoning_output_tokens, 2);
  assert.deepEqual(summary.filesChanged.map((f) => f.path), ['out.txt']);

  assert.equal(events[0].type, 'run.queued');
  assert.deepEqual(events[0].payload.task.agent, { id: 'codex' });
  assert.ok(events.some((e) => e.type === 'agent.session' && e.payload.sessionId === 'thread-fake-001'));
  const activityKinds = events.filter((e) => e.type === 'agent.activity').map((e) => e.payload.kind);
  for (const k of ['thinking', 'message', 'tool_use', 'command', 'status']) {
    assert.ok(activityKinds.includes(k), `missing activity kind ${k}`);
  }
  assert.equal(events.at(-1).type, 'run.finished');
  assert.equal(events.at(-1).payload.finalText, 'done: run a command please');

  // Live summary === replay summary; patch exists with git/unified diff form.
  assert.deepEqual(replayEvents(readEvents(result.logPath)), summary);
  assert.ok(fs.existsSync(path.join(runDir, 'workspace.patch')));
  const patch = fs.readFileSync(path.join(runDir, 'workspace.patch'), 'utf8');
  assert.match(patch, /out\.txt/);
  assert.match(patch, /\+fake codex wrote this/);
  assert.equal(fs.readFileSync(path.join(runDir, 'artifacts', 'c1.txt'), 'utf8'), 'v24.1.0\n');

  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  assert.equal(meta.agent.id, 'codex');
  assert.equal(meta.agent.sessionId, 'thread-fake-001');
  assert.equal(meta.claudeSessionId, 'thread-fake-001');
  assert.equal(meta.agent.providerHandle.type, 'codex-cli');
  assert.equal(meta.agent.providerHandle.nativeSessionId, 'thread-fake-001');
  assert.equal(meta.agent.providerHandle.command, process.execPath);
  assert.equal(meta.usage.total_tokens, 14);
});

test('runner E2E (fake codex): MCP stderr noise kept out of events timeline, preserved in artifacts/stderr-mcp-noise.log', async (t) => {
  const scriptPath = writeScript(t, FAKE_CODEX);
  const run = async (env = {}) => {
    const dir = makeTempDir(t, 'loom-codex-noise-dir-');
    const dataDir = makeTempDir(t, 'loom-codex-noise-data-');
    const adapter = makeCodexAdapter({ scriptPath, env });
    return runTask({ goal: 'mcp-noise please', dir, dataDir, agentId: 'codex', adapter });
  };
  const result = await run();
  assert.equal(result.summary.status, 'succeeded');
  const stderrRaws = result.events.filter(
    (e) => e.type === 'agent.activity' && e.payload.kind === 'raw' && e.payload.detail?.stream === 'stderr',
  );
  assert.equal(stderrRaws.length, 1, JSON.stringify(stderrRaws.map((e) => e.payload.detail.text)));
  assert.match(stderrRaws[0].payload.detail.text, /ERROR codex_core::tools::router/);
  const eventsText = fs.readFileSync(result.logPath, 'utf8');
  assert.ok(!eventsText.includes('codex_mcp_startup'), 'MCP startup noise leaked into events.jsonl');
  assert.ok(!eventsText.includes('tool=\\"turn_ended\\"') && !eventsText.includes('tool="turn_ended"'), 'turn_ended noise leaked into events.jsonl');
  const noiseLog = fs.readFileSync(path.join(result.runDir, 'artifacts', 'stderr-mcp-noise.log'), 'utf8');
  const noiseLines = noiseLog.trim().split('\n');
  assert.equal(noiseLines.length, 2);
  assert.match(noiseLines[0], /WARN codex_mcp_startup: MCP server unavailable/);
  assert.match(noiseLines[1], /tool="turn_ended"/);

  // Debug opt-in (LOOM_CODEX_DEBUG_STDERR=1) restores raw emission for diagnosis.
  const dbg = await run({ LOOM_CODEX_DEBUG_STDERR: '1' });
  assert.equal(dbg.summary.status, 'succeeded');
  const dbgTexts = dbg.events
    .filter((e) => e.type === 'agent.activity' && e.payload.kind === 'raw' && e.payload.detail?.stream === 'stderr')
    .map((e) => e.payload.detail.text);
  assert.equal(dbgTexts.length, 3, JSON.stringify(dbgTexts));
  assert.ok(dbgTexts.some((x) => /codex_mcp_startup/.test(x)));
});

test('runner E2E (fake codex): oversized command output capped in events + artifacts; prompt/model/sandbox flags passed', async (t) => {
  const dir = makeTempDir(t, 'loom-codex-big-');
  const dataDir = makeTempDir(t, 'loom-codex-data-');
  const scriptPath = writeScript(t, FAKE_CODEX);
  const argsLog = path.join(tempRoot(t, 'loom-codex-args-'), 'args.log');
  const adapter = makeCodexAdapter({ scriptPath, env: { CODEX_ARGS_LOG: argsLog } });

  const result = await runTask({
    goal: 'big-output please',
    dir,
    dataDir,
    agentId: 'codex',
    adapter,
    model: 'gpt-5-codex',
    permission: 'read-only',
  });
  assert.equal(result.summary.status, 'succeeded');
  const cmd = result.events.find((e) => e.type === 'agent.activity' && e.payload.kind === 'command');
  assert.ok(cmd);
  const out = cmd.payload.detail.output;
  assert.equal(Buffer.byteLength(out, 'utf8'), EVENT_CAPS.outputHeadBytes + EVENT_CAPS.outputTailBytes);
  assert.equal(cmd.payload.detail.truncated.omittedBytes, 12000 - 10240);
  assert.ok(out.startsWith('A'.repeat(EVENT_CAPS.outputHeadBytes)));
  assert.ok(out.endsWith('B'.repeat(2000)));
  assert.equal(cmd.payload.detail.artifact, 'artifacts/cb.txt');
  assert.equal(fs.readFileSync(path.join(result.runDir, 'artifacts', 'cb.txt'), 'utf8').length, 12000);

  const logged = JSON.parse(fs.readFileSync(argsLog, 'utf8').trim().split('\n')[0]);
  assert.equal(logged[0], 'exec');
  assert.ok(logged.includes('--json'));
  assert.ok(logged.includes('--skip-git-repo-check'));
  assert.ok(logged.includes('-s') && logged.includes('read-only'));
  assert.ok(logged.includes('-m') && logged.includes('gpt-5-codex'));
  assert.equal(logged.at(-1), 'big-output please');
});

test('runner E2E (fake codex): failure modes -> AGENT_ERROR / SPAWN_FAILED (turn.failed, error, nonzero exit, no turn.completed, unavailable)', async (t) => {
  const scriptPath = writeScript(t, FAKE_CODEX);
  const adapter = makeCodexAdapter({ scriptPath });
  const mk = (t2) => ({ dir: makeTempDir(t2, 'loom-codex-fail-'), dataDir: makeTempDir(t2, 'loom-codex-data-') });

  const tf = mk(t);
  const r1 = await runTask({ goal: 'fail-turn', dir: tf.dir, dataDir: tf.dataDir, agentId: 'codex', adapter });
  assert.equal(r1.summary.status, 'failed');
  assert.equal(r1.summary.error.code, 'AGENT_ERROR');
  assert.equal(r1.summary.error.reason, 'agent_error');
  assert.match(r1.summary.error.message, /fake turn failed/);
  assert.equal(r1.summary.exitCode, 0);

  const er = mk(t);
  const r2 = await runTask({ goal: 'fail-error', dir: er.dir, dataDir: er.dataDir, agentId: 'codex', adapter });
  assert.equal(r2.summary.status, 'failed');
  assert.equal(r2.summary.error.code, 'AGENT_ERROR');
  assert.match(r2.summary.error.message, /fake stream error/);

  const nz = mk(t);
  const r3 = await runTask({ goal: 'fail-exit', dir: nz.dir, dataDir: nz.dataDir, agentId: 'codex', adapter });
  assert.equal(r3.summary.status, 'failed');
  assert.equal(r3.summary.error.code, 'AGENT_ERROR');
  assert.equal(r3.summary.error.reason, 'nonzero_exit');
  assert.equal(r3.summary.exitCode, 3);

  const nc = mk(t);
  const r4 = await runTask({ goal: 'no-complete', dir: nc.dir, dataDir: nc.dataDir, agentId: 'codex', adapter });
  assert.equal(r4.summary.status, 'failed');
  assert.equal(r4.summary.error.code, 'AGENT_ERROR');

  const unavailable = mk(t);
  const r5 = await runTask({
    goal: 'x',
    dir: unavailable.dir,
    dataDir: unavailable.dataDir,
    agentId: 'codex',
    adapter: makeCodexAdapter({ scriptPath, detect: { id: 'codex', available: false, reason: 'codex executable not found' } }),
  });
  assert.equal(r5.summary.status, 'failed');
  assert.equal(r5.summary.error.code, 'SPAWN_FAILED');
  assert.deepEqual(r5.events.map((e) => e.type), ['run.queued', 'run.failed']);
});

test('runner E2E (fake codex): thread.started arrives -> no random UUID pre-seeded; session id null if no thread.started', async (t) => {
  const dir = makeTempDir(t, 'loom-codex-nothread-');
  const dataDir = makeTempDir(t, 'loom-codex-data-');
  const scriptPath = writeScript(
    t,
    `
const emit = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
emit({ type: 'turn.completed', usage: {} });
process.exit(0);
`,
  );
  const adapter = makeCodexAdapter({ scriptPath });
  const result = await runTask({ goal: 'no thread', dir, dataDir, agentId: 'codex', adapter });
  assert.equal(result.summary.status, 'succeeded');
  assert.equal(result.summary.agent.sessionId, null);
  assert.equal(result.summary.claudeSessionId, null);
  const meta = JSON.parse(fs.readFileSync(result.metaPath, 'utf8'));
  assert.equal(meta.agent.sessionId, null);
  assert.equal(meta.claudeSessionId, null);
});

// ---------------------------------------------------------------------------
// Web API: /api/agents (Claude + Codex), settings defaultAgent=codex, sessions resume
// ---------------------------------------------------------------------------

async function startServer(t, { dataDir, agents }) {
  const registry = {
    listAgents: () => agents,
    getAgent: (id) => agents.find((a) => a.id === id) ?? null,
  };
  const app = createWebServer({ dataDir, agents: registry });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await app.shutdown();
  };
  t.after(close);
  return { base, close };
}

async function api(base, pathname, { method = 'GET', body } = {}) {
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, body: json, text };
}

async function waitTerminal(base, runId, { timeoutMs = 10_000 } = {}) {
  return waitFor(
    async () => {
      const r = await api(base, `/api/runs/${runId}`);
      if (r.status !== 200) return null;
      if (['succeeded', 'failed', 'cancelled', 'incomplete'].includes(r.body.status)) return r.body;
      return null;
    },
    { timeoutMs, label: `run ${runId} terminal` },
  );
}

test('GET /api/agents: claude-code + codex with per-agent models, permissionProfiles, capabilities', async (t) => {
  const dataDir = makeTempDir(t, 'loom-codex-web-');
  const claudeAdapter = {
    id: 'claude-code',
    displayName: 'Claude Code',
    capabilities: { streamJson: true, resume: true, usage: true, approvals: false, sdk: true },
    permissionProfiles: {
      default: { id: 'default', label: 'Edit files and run commands', description: 'd', isSandbox: false },
      'read-only': { id: 'read-only', label: 'Read-only', description: 'r', isSandbox: false },
      'full-access': { id: 'full-access', label: 'Full access (use with care)', description: 'f', isSandbox: false },
    },
    models: [{ value: null, displayName: 'Default model', isDefault: true }],
    detect: () => ({ available: true, version: '2.1.0' }),
  };
  const codexAdapter = {
    ...codex.default,
    detect: () => ({ id: 'codex', available: true, version: '0.179.0', command: process.execPath, kind: 'node-bin' }),
  };
  const { base } = await startServer(t, { dataDir, agents: [claudeAdapter, codexAdapter] });

  const res = await api(base, '/api/agents');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.map((a) => a.id), ['claude-code', 'codex']);
  const cx = res.body.find((a) => a.id === 'codex');
  assert.equal(cx.displayName, 'Codex');
  assert.equal(cx.available, true);
  assert.equal(cx.version, '0.179.0');
  assert.deepEqual(cx.permissionProfiles.map((p) => p.id), ['default', 'read-only', 'full-access']);
  assert.equal(cx.permissionProfiles[0].label, 'Codex sandbox: write to current project');
  assert.equal(cx.permissionProfiles[0].isSandbox, true);
  assert.equal(cx.permissionProfiles[1].label, 'Read-only sandbox');
  assert.equal(cx.permissionProfiles[1].isSandbox, true);
  assert.equal(cx.permissionProfiles[2].label, 'Full access (bypass approvals and sandbox)');
  assert.equal(cx.permissionProfiles[2].isSandbox, false);
  assert.deepEqual(cx.models, [{ value: null, displayName: 'Default (determined by Codex config)', isDefault: true }]);
  assert.equal(cx.defaultModel, null);
  assert.equal(cx.capabilities.supportsFollowup, false);
  assert.equal(cx.capabilities.supportsSubagents, false);
  assert.equal(cx.capabilities.resume, true);
  const cl = res.body.find((a) => a.id === 'claude-code');
  assert.equal(cl.capabilities.sdk, true);
  assert.notEqual(cl.capabilities.supportsFollowup, false);
});

test('settings: defaultAgent=codex accepted by store and API when codex is registered', async (t) => {
  const dataDir = makeTempDir(t, 'loom-codex-settings-');
  // Store accepts codex when knownAgents includes it (or unrestricted).
  const updated = updateSettings(dataDir, { defaultAgent: 'codex', defaultModel: null }, { knownAgents: ['claude-code', 'codex'] });
  assert.equal(updated.defaultAgent, 'codex');
  assert.equal(getSettings(dataDir).defaultAgent, 'codex');

  const codexAdapter = { ...codex.default, detect: () => ({ available: true, version: '0.179.0' }) };
  const claudeAdapter = {
    id: 'claude-code',
    displayName: 'Claude Code',
    capabilities: {},
    permissionProfiles: { default: { id: 'default', label: 'x', description: 'd', isSandbox: false } },
    detect: () => ({ available: true, version: '1.0.0' }),
  };
  const { base } = await startServer(t, { dataDir, agents: [claudeAdapter, codexAdapter] });

  const initial = await api(base, '/api/settings');
  assert.equal(initial.status, 200);
  assert.equal(initial.body.defaultAgent, 'codex');

  const patched = await api(base, '/api/settings', { method: 'PATCH', body: { defaultAgent: 'claude-code', defaultModel: 'sonnet' } });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.defaultAgent, 'claude-code');
  const back = await api(base, '/api/settings', { method: 'PATCH', body: { defaultAgent: 'codex', defaultModel: null } });
  assert.equal(back.status, 200);
  assert.equal(back.body.defaultAgent, 'codex');
  assert.equal(back.body.defaultModel, null);
  assert.equal(getSettings(dataDir).defaultAgent, 'codex');

  const bad = await api(base, '/api/settings', { method: 'PATCH', body: { defaultAgent: 'dsh' } });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, 'INVALID_AGENT');
});

test('Codex session E2E via API: turn 1 thread_id -> session.claudeSessionId; turn 2 resumes same thread; patch; no follow-up mid-run', async (t) => {
  const dataDir = makeTempDir(t, 'loom-codex-ses-');
  const projDir = makeTempDir(t, 'loom-codex-proj-');
  const scriptPath = writeScript(t, FAKE_CODEX);
  const argsLog = path.join(tempRoot(t, 'loom-codex-args-'), 'args.log');
  const codexAdapter = makeCodexAdapter({ scriptPath, env: { CODEX_ARGS_LOG: argsLog } });
  const { base } = await startServer(t, { dataDir, agents: [codexAdapter] });
  const project = (await api(base, '/api/projects', { method: 'POST', body: { dir: projDir, name: 'Codex demo' } })).body;

  const created = await api(base, `/api/projects/${project.id}/sessions`, {
    method: 'POST',
    body: { goal: '第一轮：创建 out.txt', agent: 'codex', permission: 'default' },
  });
  assert.equal(created.status, 201);
  const { sessionId, runId: run1 } = created.body;
  const done1 = await waitTerminal(base, run1);
  assert.equal(done1.status, 'succeeded');
  assert.equal(done1.agent.id, 'codex');
  assert.equal(done1.agent.sessionId, 'thread-fake-001');
  assert.equal(done1.claudeSessionId, 'thread-fake-001');
  assert.equal(done1.finalText, 'done: 第一轮：创建 out.txt');
  const s1 = getSession(dataDir, sessionId);
  assert.equal(s1.claudeSessionId, 'thread-fake-001');
  assert.equal(s1.agent, 'codex');

  const patch = await fetch(`${base}/api/runs/${run1}/patch`);
  assert.equal(patch.status, 200);
  assert.match(await patch.text(), /out\.txt/);

  // Turn 2 resumes the same thread_id (options before `resume`).
  const turn2 = await api(base, `/api/sessions/${sessionId}/turns`, { method: 'POST', body: { goal: '第二轮：刚才创建了什么？' } });
  assert.equal(turn2.status, 201);
  const done2 = await waitTerminal(base, turn2.body.runId);
  assert.equal(done2.status, 'succeeded');
  assert.deepEqual(done2.resumeOf, { sessionId: 'thread-fake-001', parentRunId: run1 });
  assert.equal(done2.finalText, 'resumed:thread-fake-001:第二轮：刚才创建了什么？');
  assert.equal(getSession(dataDir, sessionId).turnCount, 2);

  const logged = fs.readFileSync(argsLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(logged.length, 2);
  assert.ok(!logged[0].includes('resume'));
  const r2 = logged[1];
  assert.ok(r2.includes('resume'));
  assert.ok(r2.indexOf('resume') < r2.indexOf('thread-fake-001'));
  assert.equal(r2.at(-2), 'thread-fake-001');
  assert.ok(r2.indexOf('-s') < r2.indexOf('resume'));

  // History replay after server restart: same events/summary from disk.
  const second = await startServer(t, { dataDir, agents: [codexAdapter] });
  const detail = await api(second.base, `/api/sessions/${sessionId}`);
  assert.equal(detail.body.turns.length, 2);
  assert.equal(detail.body.resumable, true);
  assert.equal(detail.body.turns[1].status, 'succeeded');
  await second.close();
});

test('Codex session: failed first turn -> no thread id -> 409 SESSION_NOT_RESUMABLE; mid-run append -> 409 FOLLOWUP_UNSUPPORTED', async (t) => {
  const dataDir = makeTempDir(t, 'loom-codex-ses-');
  const projDir = makeTempDir(t, 'loom-codex-proj-');
  const scriptPath = writeScript(t, FAKE_CODEX);
  const codexAdapter = makeCodexAdapter({ scriptPath });
  const { base } = await startServer(t, { dataDir, agents: [codexAdapter] });
  const project = (await api(base, '/api/projects', { method: 'POST', body: { dir: projDir } })).body;

  // Failed turn -> no claudeSessionId -> SESSION_NOT_RESUMABLE.
  const failed = await api(base, `/api/projects/${project.id}/sessions`, {
    method: 'POST',
    body: { goal: 'fail-turn', agent: 'codex' },
  });
  assert.equal(failed.status, 201);
  const failedDone = await waitTerminal(base, failed.body.runId);
  assert.equal(failedDone.status, 'failed');
  // The run log records the thread id observed before the failure, but the
  // session store only keeps a resumable agent session after a successful turn.
  assert.equal(failedDone.agent.sessionId, 'thread-fake-001');
  assert.equal(failedDone.claudeSessionId, 'thread-fake-001');
  assert.equal(getSession(dataDir, failed.body.sessionId).claudeSessionId, null);
  const failedDetail = await api(base, `/api/sessions/${failed.body.sessionId}`);
  assert.equal(failedDetail.body.resumable, false);
  const nope = await api(base, `/api/sessions/${failed.body.sessionId}/turns`, { method: 'POST', body: { goal: 'continue?' } });
  assert.equal(nope.status, 409);
  assert.equal(nope.body.code, 'SESSION_NOT_RESUMABLE');

  // Mid-run append on a running Codex turn -> explicit 409 (no fake success).
  const slow = await api(base, `/api/projects/${project.id}/sessions`, {
    method: 'POST',
    body: { goal: 'slow job', agent: 'codex' },
  });
  assert.equal(slow.status, 201);
  await waitFor(
    async () => {
      const r = await api(base, `/api/runs/${slow.body.runId}`);
      return r.status === 200 && r.body.status === 'running' && r.body.agent?.sessionId === 'thread-fake-001';
    },
    { label: 'codex slow turn running' },
  );
  const msg = await api(base, `/api/runs/${slow.body.runId}/messages`, { method: 'POST', body: { text: 'add this' } });
  assert.equal(msg.status, 409);
  assert.equal(msg.body.code, 'FOLLOWUP_UNSUPPORTED');
  assert.match(msg.body.error, /Codex does not support appending messages while running; you can continue chatting after this turn ends/);

  // Cancel still kills the process tree and records run.cancelled.
  const cancel = await api(base, `/api/runs/${slow.body.runId}/cancel`, { method: 'POST' });
  assert.equal(cancel.status, 202);
  const cancelled = await waitTerminal(base, slow.body.runId);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.cancelledReason, 'cancelled_by_user');
  assert.equal(cancel.body.cancelled, true);
});

test('Codex runner: cancelled while running -> run.cancelled, process tree killed', async (t) => {
  const dir = makeTempDir(t, 'loom-codex-cancel-');
  const dataDir = makeTempDir(t, 'loom-codex-data-');
  const scriptPath = writeScript(t, FAKE_CODEX);
  const adapter = makeCodexAdapter({ scriptPath });
  const controller = new AbortController();
  const p = runTask({ goal: 'slow job', dir, dataDir, agentId: 'codex', adapter, signal: controller.signal });
  await waitFor(async () => {
    const eventsFile = path.join(dataDir, 'runs');
    const dirs = fs.existsSync(eventsFile) ? fs.readdirSync(eventsFile) : [];
    for (const d of dirs) {
      const f = path.join(eventsFile, d, 'events.jsonl');
      if (fs.existsSync(f) && fs.readFileSync(f, 'utf8').includes('thread-fake-001')) return true;
    }
    return false;
  }, { label: 'codex started' });
  controller.abort();
  const result = await p;
  assert.equal(result.summary.status, 'cancelled');
  assert.equal(result.summary.cancelledReason, 'cancelled_by_user');
});
