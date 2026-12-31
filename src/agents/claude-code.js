/**
 * LOOM agent adapter for Claude Code (`claude` CLI, stream-json output).
 *
 * Implements the Agent Adapter interface from
 * docs/architecture/adr-agent-shell.md §1 (v2/v3: Claude Code only in phase 1).
 *   id / displayName / detect() / permissionProfiles / buildLaunch()
 *   createParser() / classifyExit() / resumeArgs() / capabilities
 *
 * Verified against real Claude Code 2.1.357 captures in
 * experiments/shell/recordings/ (see README.md there):
 *   - `claude -p <goal> --output-format stream-json --verbose` emits JSONL on
 *     stdout (system/init, assistant, user tool_result, result, plus passive
 *     system/* lifecycle lines).
 *   - The ADR §5 default profile
 *     `--permission-prompts none --permission-mode acceptEdits
 *      --allowedTools Read,Edit,Write,Bash`
 *     lets a headless run Read, Edit/Write and run Bash without prompting
 *     (permission_denials is empty).
 *   - `--resume <session-id> -p <prompt>` continues the recorded session.
 *   - Windows npm `claude.cmd` shims cannot be spawned with shell:false
 *     (Node 24 EINVAL), so the real `claude.exe` (or package.json bin .js run
 *     through process.execPath) is resolved instead.
 *
 * Normalized events produced by createParser().feed()/end() are
 * `{ type, payload }` without the LOOM envelope; the runner adds
 * `{v, seq, ts, runId}`. Types follow ADR §3:
 *   agent.session  payload { sessionId, model? }
 *   agent.activity payload { kind, summary, detail? }
 *     kind: message | thinking | tool_use | tool_result | command | file_edit | status
 *           (raw is used for non-JSON stdout lines)
 * Large outputs are capped per ADR §2.6: head 8 KiB + tail 2 KiB (UTF-8 bytes)
 * with `detail.truncated = { omittedBytes }`; summary/finalText <= 16 KiB.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

export const id = 'claude-code';
export const displayName = 'Claude Code';

export const capabilities = Object.freeze({
  streamJson: true,
  resume: true,
  usage: true,
  approvals: false, // headless: Claude Code never prompts interactively in -p mode
});

export const DEFAULT_PERMISSION = 'default';

/**
 * Permission profiles per ADR §5 (v2 naming: `default` + `full-access`).
 * Each profile carries label/description/isSandbox so the UI can show them
 * verbatim. Neither profile is an OS sandbox: `--allowedTools` includes Bash,
 * which can run arbitrary commands and reach outside the project directory.
 *
 * Headless spike (Claude Code 2.1.357, experiments/shell/recordings/):
 *   - default (`--permission-prompts none --permission-mode acceptEdits
 *     --allowedTools Read,Edit,Write,Bash`): Read + Bash + Edit ran with
 *     `permission_denials: []` and exit 0 (claude-default-profile.jsonl).
 *   - full-access (`--permission-mode bypassPermissions
 *     --dangerously-skip-permissions`): exit 0 (claude-full-access.jsonl).
 */
export const permissionProfiles = Object.freeze({
  default: Object.freeze({
    id: 'default',
    label: 'Edit and run commands (default, no approval prompts)',
    description:
      'Can edit files and run commands without approval prompts; command reach is not restricted (not an OS sandbox, so Bash can reach outside the project directory).',
    isSandbox: false,
    args: Object.freeze([
      '--permission-prompts',
      'none',
      '--permission-mode',
      'acceptEdits',
      '--allowedTools',
      'Read,Edit,Write,Bash',
    ]),
  }),
  'full-access': Object.freeze({
    id: 'full-access',
    label: 'Full access (advanced, opt-in)',
    description:
      'Skips all permission checks (--permission-mode bypassPermissions --dangerously-skip-permissions); enable only per task with explicit authorization.',
    isSandbox: false,
    args: Object.freeze(['--permission-mode', 'bypassPermissions', '--dangerously-skip-permissions']),
  }),
});

/** Output caps from ADR §2.6 (bytes are UTF-8 bytes). */
export const LIMITS = Object.freeze({
  outputHeadBytes: 8192,
  outputTailBytes: 2048,
  summaryMaxBytes: 16384,
  stderrLineMaxBytes: 2048,
});

const MAX_SUMMARY = 240;
const MAX_OUTPUT_SUMMARY = 500;

function isFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isDir(dirPath) {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function entryFromTarget(target) {
  const lower = target.toLowerCase();
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    // Run package JS bins through the current Node binary (absolute process.execPath).
    return { command: process.execPath, argsPrefix: [target], via: 'node-bin' };
  }
  if (lower.endsWith('.cmd') || lower.endsWith('.bat')) return null; // never spawn shims
  return { command: target, argsPrefix: [], via: 'native-bin' };
}

/** Resolve `<installRoot>/node_modules/@anthropic-ai/claude-code` via package.json `bin`, then the native exe. */
function resolvePackageEntry(installRoot, P) {
  const pkgRoot = P.join(installRoot, 'node_modules', '@anthropic-ai', 'claude-code');
  if (!isDir(pkgRoot)) return null;
  const pkgJsonPath = P.join(pkgRoot, 'package.json');
  if (isFile(pkgJsonPath)) {
    let pkg = null;
    try {
      pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
    } catch {
      pkg = null;
    }
    if (pkg) {
      const binField = pkg.bin;
      let rel = null;
      if (typeof binField === 'string') rel = binField;
      else if (binField && typeof binField === 'object') rel = binField.claude ?? binField['claude-code'] ?? null;
      if (typeof rel === 'string' && rel !== '') {
        const target = P.resolve(P.join(pkgRoot, ...rel.split('/')));
        if (isFile(target)) {
          const entry = entryFromTarget(target);
          if (entry) return entry;
        }
      }
    }
  }
  const exe = P.resolve(P.join(pkgRoot, 'bin', 'claude.exe'));
  if (isFile(exe)) return { command: exe, argsPrefix: [], via: 'native-bin' };
  return null;
}

/**
 * Locate a directly spawnable Claude Code entry (never a `.cmd`/`.bat` shim).
 *
 * Windows: `claude` / `claude.cmd` on PATH are npm shims that Node 24 cannot
 * spawn with shell:false (EINVAL), so we resolve the real entry:
 *   1. LOOM_CLAUDE_BIN override (.js -> process.execPath; .cmd -> resolve shim target)
 *   2. `claude.exe` on PATH
 *   3. `<PATH dir with claude.cmd|claude>/node_modules/@anthropic-ai/claude-code`
 *      via package.json `bin` (real .exe, or .js run with process.execPath)
 *   4. %APPDATA%\npm\node_modules\... (package bin) and %USERPROFILE%\.local\bin\claude.exe
 * POSIX: `claude` on PATH or ~/.local/bin/claude.
 *
 * @returns {{command: string, argsPrefix: string[], via: string}|{command: null, argsPrefix: string[], via: 'shim-only', shim: string}|null}
 */
export function resolveExecutable({ env = process.env, platform = process.platform } = {}) {
  const isWin = platform === 'win32';
  const P = isWin ? path.win32 : path.posix;
  // LOOM_CLAUDE_BIN first; deprecated legacy BATON_CLAUDE_BIN accepted as fallback.
  const override =
    typeof env.LOOM_CLAUDE_BIN === 'string' && env.LOOM_CLAUDE_BIN.trim() !== ''
      ? env.LOOM_CLAUDE_BIN
      : env.BATON_CLAUDE_BIN;
  if (typeof override === 'string' && override.trim() !== '') {
    const raw = override.trim();
    const lower = raw.toLowerCase();
    if (isWin && (lower.endsWith('.cmd') || lower.endsWith('.bat'))) {
      const installRoot = P.dirname(P.resolve(raw));
      const entry = resolvePackageEntry(installRoot, P);
      if (entry) return entry;
      return { command: null, argsPrefix: [], via: 'shim-only', shim: raw };
    }
    if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
      return { command: process.execPath, argsPrefix: [P.resolve(raw)], via: 'env-node-bin' };
    }
    return { command: raw, argsPrefix: [], via: 'env' };
  }

  const pathValue = env.PATH ?? env.Path ?? '';
  const dirs = String(pathValue)
    .split(isWin ? ';' : ':')
    .map((d) => d.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);

  if (isWin) {
    for (const dir of dirs) {
      const exe = P.resolve(P.join(dir, 'claude.exe'));
      if (isFile(exe)) return { command: exe, argsPrefix: [], via: 'path-exe' };
    }
    for (const dir of dirs) {
      if (isFile(P.join(dir, 'claude.cmd')) || isFile(P.join(dir, 'claude'))) {
        const entry = resolvePackageEntry(P.resolve(dir), P);
        if (entry) return entry;
      }
    }
    if (env.APPDATA) {
      const entry = resolvePackageEntry(P.resolve(env.APPDATA, 'npm'), P);
      if (entry) return entry;
    }
    const home = env.USERPROFILE ?? env.HOME ?? '';
    if (home) {
      const native = P.resolve(P.join(home, '.local', 'bin', 'claude.exe'));
      if (isFile(native)) return { command: native, argsPrefix: [], via: 'known-dir' };
    }
    for (const dir of dirs) {
      const shim = P.resolve(P.join(dir, 'claude.cmd'));
      if (isFile(shim)) return { command: null, argsPrefix: [], via: 'shim-only', shim };
    }
    return null;
  }

  for (const dir of dirs) {
    const bin = P.resolve(P.join(dir, 'claude'));
    if (isFile(bin)) return { command: bin, argsPrefix: [], via: 'path' };
  }
  const home = env.HOME ?? '';
  if (home) {
    const native = P.resolve(P.join(home, '.local', 'bin', 'claude'));
    if (isFile(native)) return { command: native, argsPrefix: [], via: 'known-dir' };
  }
  return null;
}

function unresolvedReason(bin) {
  if (bin && bin.via === 'shim-only') {
    return `Found only the ${bin.shim} shim (not spawnable with shell:false); no real claude.exe/cli.js resolved. Set LOOM_CLAUDE_BIN to the real entry.`;
  }
  return 'claude executable not found on PATH (install Claude Code or set LOOM_CLAUDE_BIN).';
}

/**
 * Locate the CLI and run `--version`.
 * @returns {{id: string, available: boolean, command?: string, version?: string, versionRaw?: string, reason?: string}}
 */
export function detect({ env = process.env, platform = process.platform, timeoutMs = 10000 } = {}) {
  const bin = resolveExecutable({ env, platform });
  if (!bin || !bin.command) {
    return { id, available: false, reason: unresolvedReason(bin) };
  }
  let res;
  try {
    res = spawnSync(bin.command, [...bin.argsPrefix, '--version'], {
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
    });
  } catch (err) {
    return { id, available: false, command: bin.command, reason: `Failed to run ${bin.command} --version: ${err.message}` };
  }
  if (res.error) {
    return { id, available: false, command: bin.command, reason: `Failed to run ${bin.command} --version: ${res.error.message}` };
  }
  if (res.status !== 0) {
    const stderr = String(res.stderr ?? '').trim().slice(0, 200);
    return {
      id,
      available: false,
      command: bin.command,
      reason: `${bin.command} --version exited with code ${res.status}${stderr ? `: ${stderr}` : ''}`,
    };
  }
  const versionRaw = String(res.stdout ?? '').trim().split(/\r?\n/)[0] ?? '';
  const match = /(\d+\.\d+\.\d+)/.exec(versionRaw);
  return {
    id,
    available: true,
    command: bin.command,
    version: match ? match[1] : versionRaw,
    versionRaw,
  };
}

/**
 * Build the headless launch spec. Direct spawn with shell:false; `command` is
 * an absolute real executable (or process.execPath for package .js bins).
 * The caller spawns `command` with `args` in `{cwd, stdio:['pipe','pipe','pipe'], windowsHide:true}`.
 *
 * @param {{goal: string, cwd?: string, permission?: string, model?: string, env?: object, platform?: string}} input
 * @returns {{command: string, args: string[]}}
 */
export function buildLaunch({ goal, cwd, permission = DEFAULT_PERMISSION, model, env = process.env, platform = process.platform } = {}) {
  if (typeof goal !== 'string' || goal.trim() === '') {
    throw new TypeError('buildLaunch requires a non-empty goal string');
  }
  const profile = permissionProfiles[permission];
  if (!profile) {
    throw new Error(
      `Unknown permission profile "${permission}" (expected one of: ${Object.keys(permissionProfiles).join(', ')})`,
    );
  }
  const bin = resolveExecutable({ env, platform });
  if (!bin || !bin.command) {
    const err = new Error(unresolvedReason(bin));
    err.code = 'AGENT_NOT_AVAILABLE';
    throw err;
  }
  const args = [...bin.argsPrefix, '-p', goal, '--output-format', 'stream-json', '--verbose', ...profile.args];
  if (typeof model === 'string' && model.trim() !== '') {
    args.push('--model', model.trim());
  }
  return { command: bin.command, args };
}

/**
 * Args to continue a previous Claude Code session.
 * The new prompt is supplied positionally by buildLaunch (`-p <goal>`), so
 * `prompt` is accepted for interface uniformity and not repeated here.
 *
 * @param {{sessionId: string, prompt?: string}} input
 * @returns {string[]}
 */
export function resumeArgs({ sessionId } = {}) {
  if (typeof sessionId !== 'string' || sessionId.trim() === '') {
    throw new TypeError('resumeArgs requires a non-empty sessionId');
  }
  return ['--resume', sessionId.trim()];
}

/**
 * Map process exit + parser summary to a terminal state (ADR §1).
 * Precedence: cancelled > agent-reported error > exit code/signal.
 *
 * @param {{code?: number|null, signal?: string|null, cancelled?: boolean, parsed?: object|null}} input
 * @returns {{status: 'cancelled'|'completed'|'failed', reason: string, exitCode: number|null, signal?: string}}
 */
export function classifyExit({ code = null, signal = null, cancelled = false, parsed = null } = {}) {
  const exitCode = typeof code === 'number' ? code : null;
  if (cancelled) {
    return { status: 'cancelled', reason: 'cancelled_by_user', exitCode };
  }
  if (parsed && parsed.isError === true) {
    return { status: 'failed', reason: 'agent_error', exitCode };
  }
  if (exitCode === 0) {
    return { status: 'completed', reason: 'success', exitCode: 0 };
  }
  if (exitCode !== null) {
    return { status: 'failed', reason: 'nonzero_exit', exitCode };
  }
  if (signal) {
    return { status: 'failed', reason: 'killed_by_signal', exitCode: null, signal };
  }
  return { status: 'failed', reason: 'exited_without_code', exitCode: null };
}

function collapse(text) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncate(text, max) {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  return `${s.slice(0, Math.max(0, max - 1))}…`;
}

/** Slice a UTF-8 buffer to <= maxBytes without splitting a multi-byte code point (head). */
function utf8Head(buf, maxBytes) {
  if (buf.length <= maxBytes) return buf;
  let end = maxBytes;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
  return buf.subarray(0, end);
}

/** Slice a UTF-8 buffer to <= maxBytes from the end, starting on a code-point boundary. */
function utf8Tail(buf, maxBytes) {
  if (buf.length <= maxBytes) return buf;
  let start = buf.length - maxBytes;
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start += 1;
  return buf.subarray(start);
}

/**
 * ADR §2.6 output cap: keep head 8 KiB + tail 2 KiB by UTF-8 bytes.
 * Returns { text, omittedBytes } (omittedBytes === 0 when nothing was cut).
 */
function capOutput(text) {
  const s = String(text ?? '');
  const buf = Buffer.from(s, 'utf8');
  const limit = LIMITS.outputHeadBytes + LIMITS.outputTailBytes;
  if (buf.length <= limit) return { text: s, omittedBytes: 0 };
  const head = utf8Head(buf, LIMITS.outputHeadBytes);
  const tail = utf8Tail(buf, LIMITS.outputTailBytes);
  return {
    text: Buffer.concat([head, tail]).toString('utf8'),
    omittedBytes: buf.length - (head.length + tail.length),
  };
}

/** Cap a single text field by UTF-8 bytes (used for finalText <= 16 KiB). */
function capHead(text, maxBytes) {
  const s = String(text ?? '');
  const buf = Buffer.from(s, 'utf8');
  if (buf.length <= maxBytes) return { text: s, omittedBytes: 0 };
  const head = utf8Head(buf, maxBytes);
  return { text: head.toString('utf8'), omittedBytes: buf.length - head.length };
}

function withTruncation(detail, omittedBytes) {
  if (omittedBytes > 0) detail.truncated = { omittedBytes };
  return detail;
}

function summarizeInput(name, input) {
  if (!input || typeof input !== 'object') return '';
  switch (name) {
    case 'Bash':
      return typeof input.command === 'string' ? input.command : '';
    case 'Read':
    case 'Edit':
    case 'Write':
    case 'MultiEdit':
      return typeof input.file_path === 'string' ? input.file_path : '';
    case 'NotebookEdit':
      return typeof input.notebook_path === 'string' ? input.notebook_path : '';
    case 'Glob':
    case 'Grep': {
      const pattern = typeof input.pattern === 'string' ? input.pattern : '';
      const where = typeof input.path === 'string' && input.path !== '' ? ` in ${input.path}` : '';
      return `${pattern}${where}`.trim();
    }
    case 'Task': {
      const desc = typeof input.description === 'string' ? input.description : '';
      const type = typeof input.subagent_type === 'string' ? ` (${input.subagent_type})` : '';
      return `${desc}${type}`.trim();
    }
    default: {
      try {
        const json = JSON.stringify(input);
        return json === '{}' ? '' : json;
      } catch {
        return '';
      }
    }
  }
}

function extractResultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((block) => {
        if (typeof block === 'string') return block;
        if (block && block.type === 'text' && typeof block.text === 'string') return block.text;
        if (block && block.type === 'image') return '[image]';
        if (block && typeof block.text === 'string') return block.text;
        return '';
      })
      .join('\n');
  }
  if (content === null || content === undefined) return '';
  try {
    return JSON.stringify(content);
  } catch {
    return String(content);
  }
}

function parseBashExitCode(output, ok) {
  const match = /^Exit code (\d+)/.exec(output);
  if (match) return Number(match[1]);
  return ok ? 0 : null;
}

/**
 * Create a line-oriented parser for `claude --output-format stream-json`.
 *
 * Usage:
 *   const parser = adapter.createParser();
 *   stdout.on('data', (chunk) => { for (const ev of parser.feed(chunk)) emit(ev); });
 *   stdout.on('end', () => { for (const ev of parser.end()) emit(ev); });
 *   const parsed = parser.summary(); // passed to classifyExit
 */
export function createParser() {
  return new ClaudeCodeParser();
}

class ClaudeCodeParser {
  constructor() {
    this._buffer = '';
    this._decoder = new StringDecoder('utf8');
    this._ended = false;
    this._sessionEmittedFor = null;
    this._pendingToolUses = new Map();

    this.sessionId = null;
    this.model = null;
    this.init = null;
    this.usage = null;
    this.finalText = null;
    this.isError = null;
    this.resultInfo = null;
    this.sawResult = false;
    this.parsedLines = 0;
    this.rawLines = 0;
    this.counts = Object.create(null);
  }

  /** Feed a stdout chunk (Buffer or string); returns normalized events. */
  feed(chunk) {
    if (this._ended) throw new Error('parser already ended');
    const text = typeof chunk === 'string' ? chunk : this._decoder.write(chunk);
    this._buffer += text;
    const events = [];
    let newlineIndex;
    while ((newlineIndex = this._buffer.indexOf('\n')) !== -1) {
      const line = this._buffer.slice(0, newlineIndex).replace(/\r$/, '');
      this._buffer = this._buffer.slice(newlineIndex + 1);
      this._consumeLine(line, events);
    }
    return events;
  }

  /** Flush any trailing partial line (no newline) and finish the stream. */
  end() {
    if (this._ended) return [];
    this._ended = true;
    this._buffer += this._decoder.end();
    const events = [];
    const rest = this._buffer.replace(/\r$/, '');
    this._buffer = '';
    if (rest !== '') this._consumeLine(rest, events);
    return events;
  }

  summary() {
    const info = this.resultInfo;
    return {
      sessionId: this.sessionId,
      model: this.model,
      finalText: this.finalText,
      finalTextOmittedBytes: info ? info.finalTextOmittedBytes : 0,
      isError: this.isError,
      subtype: info ? info.subtype : null,
      usage: this.usage,
      totalCostUsd: info ? info.totalCostUsd : null,
      durationMs: info ? info.durationMs : null,
      numTurns: info ? info.numTurns : null,
      permissionDenials: info ? info.permissionDenials : [],
      sawResult: this.sawResult,
      init: this.init,
      parsedLines: this.parsedLines,
      rawLines: this.rawLines,
      counts: { ...this.counts },
    };
  }

  _emit(events, event) {
    events.push(event);
    const key = event.type === 'agent.activity' ? `${event.type}:${event.payload.kind}` : event.type;
    this.counts[key] = (this.counts[key] ?? 0) + 1;
  }

  _activity(events, kind, summary, detail) {
    const payload = detail === undefined ? { kind, summary } : { kind, summary, detail };
    this._emit(events, { type: 'agent.activity', payload });
  }

  _rawActivity(events, rawLine) {
    this.rawLines += 1;
    const capped = capOutput(rawLine);
    const detail = withTruncation({ stream: 'stdout', text: capped.text }, capped.omittedBytes);
    this._activity(events, 'raw', truncate(collapse(rawLine), MAX_SUMMARY), detail);
  }

  _textActivity(events, kind, text) {
    const capped = capOutput(text);
    const detail = withTruncation({ text: capped.text }, capped.omittedBytes);
    this._activity(events, kind, truncate(collapse(text), MAX_SUMMARY), detail);
  }

  _consumeLine(rawLine, events) {
    const line = rawLine.trim();
    if (line === '') return;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      this._rawActivity(events, rawLine);
      return;
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      this._rawActivity(events, rawLine);
      return;
    }
    this.parsedLines += 1;
    this._handleEvent(obj, rawLine, events);
  }

  _noteSession(obj, events) {
    // Passive system lifecycle lines (hook_*, session_state_changed, thinking_tokens)
    // also carry session_id but must not pre-empt the init event (which has model).
    if (obj.type === 'system' && obj.subtype !== 'init') return;
    if (obj.type === 'system' && obj.subtype === 'init') {
      if (typeof obj.model === 'string' && obj.model !== '') this.model = obj.model;
    }
    if (obj.type === 'assistant' && typeof obj.message?.model === 'string' && obj.message.model !== '' && !this.model) {
      this.model = obj.message.model;
    }
    const sid = typeof obj.session_id === 'string' && obj.session_id !== '' ? obj.session_id : null;
    if (!sid) return;
    this.sessionId = sid;
    if (this._sessionEmittedFor !== sid || (this.model && this._modelEmitted !== this.model)) {
      this._sessionEmittedFor = sid;
      this._modelEmitted = this.model;
      const payload = { sessionId: sid };
      if (this.model) payload.model = this.model;
      this._emit(events, { type: 'agent.session', payload });
    }
  }

  _handleEvent(obj, rawLine, events) {
    this._noteSession(obj, events);

    switch (obj.type) {
      case 'system':
        this._handleSystem(obj, rawLine, events);
        return;
      case 'assistant':
        this._handleAssistant(obj, events);
        return;
      case 'user':
        this._handleUser(obj, events);
        return;
      case 'result':
        this._handleResult(obj, events);
        return;
      default:
        // Unknown/passive event types (e.g. stream_event, rate_limit_event) are ignored.
        return;
    }
  }

  _handleSystem(obj, rawLine, events) {
    if (obj.subtype === 'init') {
      this.init = {
        cwd: typeof obj.cwd === 'string' ? obj.cwd : null,
        permissionMode: typeof obj.permissionMode === 'string' ? obj.permissionMode : null,
        claudeCodeVersion: typeof obj.claude_code_version === 'string' ? obj.claude_code_version : null,
        tools: Array.isArray(obj.tools) ? obj.tools.filter((t) => typeof t === 'string') : [],
        mcpServers: Array.isArray(obj.mcp_servers) ? obj.mcp_servers : [],
      };
      return;
    }
    // Passive lifecycle events (hook_started, hook_response, session_state_changed,
    // thinking_tokens, ...) are intentionally ignored.
  }

  _handleAssistant(obj, events) {
    const content = obj.message?.content;
    if (typeof content === 'string') {
      const text = content;
      if (text.trim() !== '') {
        this._textActivity(events, 'message', text);
      }
      return;
    }
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (!block || typeof block !== 'object') continue;
      switch (block.type) {
        case 'text': {
          const text = typeof block.text === 'string' ? block.text : '';
          if (text.trim() !== '') {
            this._textActivity(events, 'message', text);
          }
          break;
        }
        case 'thinking': {
          const text = typeof block.thinking === 'string' ? block.thinking : typeof block.text === 'string' ? block.text : '';
          if (text.trim() !== '') {
            this._textActivity(events, 'thinking', text);
          }
          break;
        }
        case 'tool_use': {
          const name = typeof block.name === 'string' ? block.name : 'unknown';
          const input = block.input && typeof block.input === 'object' ? block.input : {};
          const toolUseId = typeof block.id === 'string' ? block.id : null;
          this._handleToolUse(name, input, toolUseId, events);
          break;
        }
        default:
          break;
      }
    }
  }

  _handleToolUse(name, input, toolUseId, events) {
    const inputSummary = summarizeInput(name, input);
    if (name === 'Bash') {
      // Deferred: emit a single `command` event when the matching tool_result
      // arrives so command, exitCode and output live in one event.
      if (toolUseId) {
        this._pendingToolUses.set(toolUseId, {
          name: 'Bash',
          command: typeof input.command === 'string' ? input.command : '',
          description: typeof input.description === 'string' ? input.description : null,
        });
      }
      return;
    }
    if (name === 'Edit' || name === 'Write' || name === 'MultiEdit' || name === 'NotebookEdit') {
      const filePath =
        typeof input.file_path === 'string'
          ? input.file_path
          : typeof input.notebook_path === 'string'
            ? input.notebook_path
            : typeof input.path === 'string'
              ? input.path
              : null;
      if (toolUseId) this._pendingToolUses.set(toolUseId, { name });
      const summary = truncate(`${name} ${filePath ?? '(unknown path)'}`, MAX_SUMMARY);
      this._activity(events, 'file_edit', summary, {
        tool: name,
        path: filePath,
        inputSummary: truncate(collapse(inputSummary), MAX_SUMMARY),
        toolUseId,
      });
      return;
    }
    if (toolUseId) this._pendingToolUses.set(toolUseId, { name });
    const summary = truncate(`${name}${inputSummary ? `: ${inputSummary}` : ''}`, MAX_SUMMARY);
    this._activity(events, 'tool_use', summary, {
      name,
      inputSummary: truncate(collapse(inputSummary), MAX_SUMMARY),
      toolUseId,
    });
  }

  _handleUser(obj, events) {
    const content = obj.message?.content;
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (!block || typeof block !== 'object' || block.type !== 'tool_result') continue;
      const toolUseId = typeof block.tool_use_id === 'string' ? block.tool_use_id : null;
      const pending = toolUseId ? this._pendingToolUses.get(toolUseId) : undefined;
      if (toolUseId) this._pendingToolUses.delete(toolUseId);
      const ok = block.is_error !== true;
      const output = extractResultText(block.content);
      if (pending && pending.name === 'Bash') {
        const exitCode = parseBashExitCode(output, ok);
        const capped = capOutput(output);
        const command = pending.command;
        const detail = withTruncation(
          {
            command,
            exitCode,
            output: capped.text,
            ok,
            toolUseId,
          },
          capped.omittedBytes,
        );
        if (pending.description) detail.description = pending.description;
        this._activity(events, 'command', truncate(command || 'Bash', MAX_SUMMARY), detail);
        continue;
      }
      const name = pending?.name ?? null;
      const capped = capOutput(output);
      const compact = truncate(collapse(capped.text), MAX_OUTPUT_SUMMARY);
      const summary = truncate(
        `${name ?? 'tool'} ${ok ? 'ok' : 'error'}${compact ? `: ${compact}` : ''}`,
        MAX_SUMMARY,
      );
      const detail = withTruncation(
        {
          name,
          ok,
          outputSummary: capped.text,
          toolUseId,
        },
        capped.omittedBytes,
      );
      this._activity(events, 'tool_result', summary, detail);
    }
  }

  _handleResult(obj, events) {
    const usage = obj.usage && typeof obj.usage === 'object' ? obj.usage : null;
    const rawFinalText = typeof obj.result === 'string' ? obj.result : null;
    const cappedFinal =
      rawFinalText === null ? { text: null, omittedBytes: 0 } : capHead(rawFinalText, LIMITS.summaryMaxBytes);
    const info = {
      subtype: typeof obj.subtype === 'string' ? obj.subtype : null,
      isError: obj.is_error === true,
      finalText: cappedFinal.text,
      finalTextOmittedBytes: cappedFinal.omittedBytes,
      usage,
      totalCostUsd: typeof obj.total_cost_usd === 'number' ? obj.total_cost_usd : null,
      durationMs: typeof obj.duration_ms === 'number' ? obj.duration_ms : null,
      numTurns: typeof obj.num_turns === 'number' ? obj.num_turns : null,
      stopReason: typeof obj.stop_reason === 'string' ? obj.stop_reason : null,
      permissionDenials: Array.isArray(obj.permission_denials) ? obj.permission_denials : [],
      sessionId: typeof obj.session_id === 'string' ? obj.session_id : this.sessionId,
      modelUsage: obj.modelUsage ?? null,
    };
    this.resultInfo = info;
    this.sawResult = true;
    this.usage = usage;
    this.finalText = info.finalText;
    this.isError = info.isError;
    const detail = withTruncation(
      {
        subtype: info.subtype,
        isError: info.isError,
        finalText: info.finalText,
        usage: info.usage,
        totalCostUsd: info.totalCostUsd,
        durationMs: info.durationMs,
        numTurns: info.numTurns,
        permissionDenials: info.permissionDenials,
      },
      cappedFinal.omittedBytes,
    );
    this._activity(events, 'status', `result: ${info.subtype ?? 'unknown'}${info.isError ? ' (error)' : ''}`, detail);
  }
}

export default {
  id,
  displayName,
  detect,
  permissionProfiles,
  buildLaunch,
  createParser,
  classifyExit,
  resumeArgs,
  capabilities,
};
