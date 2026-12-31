/**
 * LOOM agent adapter for OpenAI Codex CLI (`codex exec --json`) — the second
 * runtime agent alongside Claude Code.
 *
 * Verified against local `codex-cli 0.179.0`:
 *   - `codex` on Windows is an npm shim (`codex.cmd` -> `@openai/codex/bin/codex.js`).
 *     LOOM never spawns `.cmd`; `resolveCodexEntry()` resolves the package bin
 *     (run through process.execPath) or a native exe (see win-spawn.js).
 *   - stdin MUST be 'ignore' (spawnCodex): Codex reads the prompt from stdin when
 *     no positional prompt is given (or `-`), and blocks on an open pipe.
 *   - new turn: `codex exec --json --skip-git-repo-check -s <sandbox> [-m <model>] <prompt>`
 *   - resume:   `codex exec --json --skip-git-repo-check -s <sandbox> [-m <model>] resume <thread_id> <prompt>`
 *     (all options must precede the `resume` subcommand; `--last` is not used)
 *   - stdout is JSONL: thread.started{thread_id}, turn.started, item.started{item},
 *     item.completed{item}, turn.completed{usage}, turn.failed / error.
 *
 * Events are normalized into the SAME LOOM v1 vocabulary as Claude Code:
 *   thread.started            -> agent.session{sessionId: thread_id, model?}
 *   item reasoning            -> agent.activity{kind:'thinking'}
 *   item agent_message        -> agent.activity{kind:'message'} (+ finalText; phase=final_answer preferred)
 *   item command_execution    -> agent.activity{kind:'tool_use'} at start,
 *                                agent.activity{kind:'command', detail:{command, exitCode, ok, output, ...}} at completion
 *   item tool_call            -> agent.activity{kind:'tool_use'} + kind:'tool_result'
 *   item file_change          -> agent.activity{kind:'file_edit'} per changed path (or raw if no paths)
 *   item <unknown>            -> agent.activity{kind:'raw'} (never dropped; capped JSON text)
 *   non-JSON stdout line      -> agent.activity{kind:'raw', stream:'stdout'}
 *   turn.completed            -> agent.activity{kind:'status' ... usage} + success info
 *   turn.failed / error       -> failed status -> runner AGENT_ERROR
 *
 * Output caps (event-caps.js): head 8 KiB + tail 2 KiB, sha256 of full output,
 * `truncated:{omittedBytes}`, full output saved to `<runDir>/artifacts/*.txt`.
 *
 * Codex does NOT report subagents and `codex exec` cannot accept streamed
 * follow-up input within a running turn: capabilities advertise
 * supportsFollowup:false / supportsSubagents:false so the UI/API stay honest.
 * Session id is agent-assigned (`agentAssignedSessionId: true`): the thread_id
 * from thread.started, not a LOOM-generated UUID.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { capOutputText, capHeadText, capStderrLine, EVENT_CAPS } from '../event-caps.js';
import { resolveCodexEntry, spawnCodex, killProcessTree } from './win-spawn.js';

export { resolveCodexEntry };

export const id = 'codex';
export const displayName = 'Codex';
export const implementation = 'codex-cli';
export const providerHandleType = 'codex-cli';

export const capabilities = Object.freeze({
  streamJson: true,
  resume: true,
  usage: true,
  approvals: false,
  sdk: false,
  sandbox: true, // Codex CLI provides a real sandbox policy (-s)
  supportsFollowup: false, // codex exec takes one prompt; no mid-run streaming input
  supportsSubagents: false, // Codex does not report subagent events
  agentAssignedSessionId: true, // thread_id comes from thread.started
});

export const permissionProfiles = Object.freeze({
  default: Object.freeze({
    id: 'default',
    label: 'Codex sandbox: write to current project',
    description: 'Codex CLI -s workspace-write: read and write the current project directory; the sandbox is provided by Codex, not LOOM.',
    isSandbox: true,
  }),
  'read-only': Object.freeze({
    id: 'read-only',
    label: 'Read-only sandbox',
    description: 'Codex CLI -s read-only: can only read content; cannot modify files or run write commands.',
    isSandbox: true,
  }),
  'full-access': Object.freeze({
    id: 'full-access',
    label: 'Full access (bypass approvals and sandbox)',
    description:
      '--dangerously-bypass-approvals-and-sandbox: skips all approvals and sandboxing; can modify files and run arbitrary commands; enable explicitly only for tasks with clear authorization.',
    isSandbox: false,
  }),
});

export const DEFAULT_MODEL_DISPLAY = 'Default (determined by Codex config)';
export const DEFAULT_MODELS = Object.freeze([
  Object.freeze({ value: null, displayName: DEFAULT_MODEL_DISPLAY, isDefault: true }),
]);

/**
 * Models: Codex has no supportedModels() listing. We expose only the default
 * row (value:null = do not pass -m; the model comes from Codex's own config).
 */
export async function listModels() {
  return { models: DEFAULT_MODELS.map((m) => ({ ...m })), source: 'fallback' };
}

/** Map a LOOM permission profile to Codex CLI flags (`--approve-for-me` is never combined with -s). */
export function codexPermissionArgs(permission = 'default') {
  if (!permissionProfiles[permission]) {
    throw new Error(
      `unknown permission profile "${permission}" (allowed: ${Object.keys(permissionProfiles).join(', ')})`,
    );
  }
  if (permission === 'full-access') return ['--dangerously-bypass-approvals-and-sandbox'];
  if (permission === 'read-only') return ['-s', 'read-only'];
  return ['-s', 'workspace-write'];
}

/**
 * Build the Codex CLI args for one turn.
 * New turn:  exec --json --skip-git-repo-check <sandbox flags> [-m <model>] <prompt>
 * Resume:    exec --json --skip-git-repo-check <sandbox flags> [-m <model>] resume <thread_id> <prompt>
 */
export function buildCodexArgs({ goal, permission = 'default', model = null, resume = null } = {}) {
  if (typeof goal !== 'string' || goal.trim() === '') {
    throw new TypeError('buildCodexArgs requires a non-empty goal');
  }
  const args = ['exec', '--json', '--skip-git-repo-check', ...codexPermissionArgs(permission)];
  if (typeof model === 'string' && model.trim() !== '') args.push('-m', model.trim());
  const resumeId = typeof resume === 'string' && resume.trim() !== '' ? resume.trim() : null;
  if (resumeId) args.push('resume', resumeId, goal);
  else args.push(goal);
  return args;
}

/**
 * Locate the Codex CLI entry (never .cmd/.bat) and run `--version` with stdin ignored.
 * @returns {{id:string, available:boolean, command?:string, version?:string, versionRaw?:string, kind?:string, sourcePath?:string, packageVersion?:string, reason?:string}}
 */
export function detect({ env = process.env, platform = process.platform, timeoutMs = 10_000 } = {}) {
  const entry = resolveCodexEntry({ env, platform });
  if (!entry) {
    return {
      id,
      available: false,
      reason:
        'codex executable not found on PATH or known install locations (codex.cmd alone is not spawnable; set LOOM_CODEX_BIN to the real codex.exe/codex.js)',
    };
  }
  const fail = (reason) => ({
    id,
    available: false,
    command: entry.command,
    kind: entry.kind,
    sourcePath: entry.sourcePath,
    reason,
  });
  let res;
  try {
    res = spawnSync(entry.command, [...(entry.prefixArgs ?? []), '--version'], {
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    return fail(`Failed to run ${entry.command} --version: ${err?.message ?? String(err)}`);
  }
  if (res.error) return fail(`Failed to run ${entry.command} --version: ${res.error.message}`);
  if (res.status !== 0) {
    const stderr = String(res.stderr ?? '').trim().slice(0, 200);
    return fail(`${entry.command} --version exited with code ${res.status}${stderr ? `: ${stderr}` : ''}`);
  }
  const versionRaw = String(res.stdout ?? '').trim().split(/\r?\n/)[0] ?? '';
  const match = /(\d+\.\d+\.\d+)/.exec(versionRaw);
  return {
    id,
    available: true,
    command: entry.command,
    version: match ? match[1] : versionRaw,
    versionRaw,
    kind: entry.kind,
    sourcePath: entry.sourcePath,
    ...(entry.version ? { packageVersion: entry.version } : {}),
  };
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function collapse(text) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function shorten(text, max = 240) {
  const s = collapse(text);
  return s.length <= max ? s : `${s.slice(0, Math.max(0, max - 1))}…`;
}

export function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

function safeArtifactName(name) {
  const cleaned = String(name ?? '')
    .replace(/[^A-Za-z0-9_.-]/g, '_')
    .replace(/^_+/, '')
    .slice(0, 80);
  return cleaned || 'output';
}

function writeArtifactFile(artifactsDir, baseName, fullText) {
  if (!artifactsDir) return null;
  try {
    fs.mkdirSync(artifactsDir, { recursive: true });
    const base = safeArtifactName(baseName);
    let fileName = `${base}.txt`;
    let fullPath = path.join(artifactsDir, fileName);
    let n = 2;
    while (fs.existsSync(fullPath)) {
      fileName = `${base}_${n}.txt`;
      fullPath = path.join(artifactsDir, fileName);
      n += 1;
    }
    fs.writeFileSync(fullPath, String(fullText), 'utf8');
    return `artifacts/${fileName}`;
  } catch {
    return null;
  }
}

/**
 * Bound output text: head 8 KiB + tail 2 KiB (or head 16 KiB when headOnly).
 * Always returns sha256 of full text; writes full text to artifactsDir when
 * truncated (or alwaysArtifact).
 */
export function boundOutputText(
  text,
  { artifactsDir = null, artifactName = null, headOnly = false, alwaysArtifact = false } = {},
) {
  const full = String(text ?? '');
  const capped = headOnly ? capHeadText(full, EVENT_CAPS.summaryMaxBytes) : capOutputText(full);
  const result = {
    text: capped.text,
    sha256: sha256Hex(full),
    omittedBytes: capped.omittedBytes,
  };
  if (capped.omittedBytes > 0) result.truncated = { omittedBytes: capped.omittedBytes };
  if ((capped.omittedBytes > 0 || alwaysArtifact) && artifactsDir && artifactName) {
    const artifact = writeArtifactFile(artifactsDir, artifactName, full);
    if (artifact) result.artifact = artifact;
  }
  return result;
}

/** Normalize Codex turn.completed usage into LOOM's usage shape (input/output/total compatible). */
export function normalizeUsage(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const input = num(raw.input_tokens ?? raw.inputTokens);
  const output = num(raw.output_tokens ?? raw.outputTokens);
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
  }
  out.input_tokens = input;
  out.output_tokens = output;
  out.total_tokens = input + output;
  const cached = raw.cached_input_tokens ?? raw.cachedInputTokens;
  if (typeof cached === 'number' && Number.isFinite(cached)) out.cached_input_tokens = cached;
  const reasoning = raw.reasoning_output_tokens ?? raw.reasoningOutputTokens;
  if (typeof reasoning === 'number' && Number.isFinite(reasoning)) out.reasoning_output_tokens = reasoning;
  return out;
}

function extractItemText(item) {
  if (!item || typeof item !== 'object') return '';
  if (typeof item.text === 'string') return item.text;
  if (typeof item.message === 'string') return item.message;
  if (Array.isArray(item.content)) {
    return item.content
      .map((block) => {
        if (typeof block === 'string') return block;
        if (block && typeof block.text === 'string') return block.text;
        return '';
      })
      .join('\n');
  }
  return '';
}

function itemToolName(item) {
  if (!item || typeof item !== 'object') return 'tool';
  for (const key of ['name', 'tool', 'tool_name', 'call_name']) {
    if (typeof item[key] === 'string' && item[key].trim() !== '') return item[key].trim();
  }
  return 'tool_call';
}

function itemToolUseId(item) {
  if (!item || typeof item !== 'object') return null;
  for (const key of ['id', 'call_id', 'tool_call_id']) {
    if (typeof item[key] === 'string' && item[key] !== '') return item[key];
  }
  return null;
}

function summarizeToolArgs(item) {
  if (!item || typeof item !== 'object') return '';
  const args = item.arguments ?? item.input ?? item.params ?? item.args ?? null;
  if (typeof args === 'string') return args;
  if (args && typeof args === 'object') {
    try {
      const json = JSON.stringify(args);
      return json === '{}' ? '' : json;
    } catch {
      return '';
    }
  }
  return '';
}

function extractToolResultOutput(item) {
  if (!item || typeof item !== 'object') return '';
  for (const key of ['result', 'output', 'aggregated_output', 'content', 'text']) {
    const v = item[key];
    if (typeof v === 'string') return v;
    if (Array.isArray(v)) {
      return v
        .map((block) => {
          if (typeof block === 'string') return block;
          if (block && typeof block.text === 'string') return block.text;
          return '';
        })
        .join('\n');
    }
    if (v && typeof v === 'object') {
      try {
        return JSON.stringify(v);
      } catch {
        /* ignore */
      }
    }
  }
  return '';
}

function extractErrorText(obj, fallback = 'codex error') {
  if (typeof obj === 'string' && obj.trim() !== '') return obj;
  if (obj && typeof obj === 'object') {
    if (typeof obj.message === 'string' && obj.message.trim() !== '') return obj.message;
    if (typeof obj.error === 'string' && obj.error.trim() !== '') return obj.error;
    if (obj.error && typeof obj.error === 'object' && typeof obj.error.message === 'string') return obj.error.message;
    if (typeof obj.detail === 'string' && obj.detail.trim() !== '') return obj.detail;
  }
  return fallback;
}

/** stderr lines to ignore (Codex prints these even with a positional prompt / empty stdin). */
const IGNORED_STDERR_RE =
  /^(Reading additional input from stdin|WARNING: This thread is configured to ask a human for approval|-\s+(To review requests yourself|To change the thread's saved reviewer|To disable approval prompts))/i;

/**
 * Benign Codex MCP startup/turn-teardown noise (rust tracing lines observed on
 * codex-cli 0.179.0). These are NOT process errors — the user's MCP servers
 * (e.g. amap-maps / node_repl / cua_repl) are simply unavailable or reject the
 * synthetic `turn_ended` tool call at shutdown. Kept narrow on purpose so real
 * errors from codex_core / codex_app_server / codex_mcp (any other tool or
 * message) still surface as `agent.activity{kind:'raw', stream:'stderr'}`.
 *
 * Real lines observed:
 *   2026-12-31T03:10:17.769961Z  WARN codex_mcp_startup: MCP server unavailable server_name="amap-maps" reason="initialization failed"
 *   2026-12-31T03:11:01.597093Z ERROR codex_mcp::connection_manager: MCP tool call failed during startup server=node_repl tool="turn_ended"
 *   2026-12-31T03:11:01.597166Z ERROR codex_mcp::connection_manager: MCP tool call failed during startup server=cua_repl (environment local) tool="turn_ended"
 */
export const MCP_NOISE_STDERR_RE = new RegExp(
  [
    '^\\s*\\d{4}-\\d{2}-\\d{2}T\\S+\\s+WARN\\s+codex_mcp(?:_startup)?(?::[\\w:]+)?:\\s',
    '^\\s*\\d{4}-\\d{2}-\\d{2}T\\S+\\s+ERROR\\s+codex_mcp::connection_manager:\\s+MCP tool call failed during startup\\b.*\\btool="turn_ended"(?:\\s|$)',
  ].join('|'),
  'i',
);

export function isIgnoredStderrLine(line) {
  return IGNORED_STDERR_RE.test(line);
}

export function isMcpNoiseStderrLine(line) {
  return MCP_NOISE_STDERR_RE.test(line);
}

const MCP_NOISE_ARTIFACT = 'stderr-mcp-noise.log';

function appendMcpNoiseArtifact(artifactsDir, line) {
  if (!artifactsDir) return null;
  try {
    fs.mkdirSync(artifactsDir, { recursive: true });
    const file = path.join(artifactsDir, MCP_NOISE_ARTIFACT);
    fs.appendFileSync(file, `${line}\n`, 'utf8');
    return `artifacts/${MCP_NOISE_ARTIFACT}`;
  } catch {
    return null;
  }
}

/**
 * stderr line handler.
 * - stdin/approval boilerplate: dropped.
 * - MCP startup/teardown noise: suppressed from the timeline (no raw event),
 *   appended to `<artifactsDir>/stderr-mcp-noise.log` for diagnostics, and only
 *   emitted as raw when `debug` is on (e.g. LOOM_CODEX_DEBUG_STDERR=1).
 * - everything else: emitted as `agent.activity{kind:'raw', stream:'stderr'}`
 *   (capped, original behavior).
 */
export function createStderrHandler({ onEvent, artifactsDir = null, debug = false } = {}) {
  let buffer = '';
  const stats = { ignored: 0, mcpNoise: 0, emitted: 0 };
  let mcpNoiseArtifact = null;
  const emitRaw = (line) => {
    const capped = capStderrLine(line);
    const detail = { stream: 'stderr', text: capped.text };
    if (capped.omittedBytes > 0) detail.truncated = { omittedBytes: capped.omittedBytes };
    stats.emitted += 1;
    if (typeof onEvent === 'function') {
      onEvent({ type: 'agent.activity', payload: { kind: 'raw', summary: shorten(line, 240), detail } });
    }
  };
  const emitLine = (rawLine) => {
    const line = rawLine.replace(/\r$/, '');
    if (line.trim() === '') return;
    if (IGNORED_STDERR_RE.test(line)) {
      stats.ignored += 1;
      return;
    }
    if (MCP_NOISE_STDERR_RE.test(line)) {
      stats.mcpNoise += 1;
      const art = appendMcpNoiseArtifact(artifactsDir, line);
      if (art) mcpNoiseArtifact = art;
      if (debug) emitRaw(line);
      return;
    }
    emitRaw(line);
  };
  return {
    feed(chunk) {
      if (chunk === undefined || chunk === null) return;
      buffer += String(chunk);
      let idx;
      while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        emitLine(line);
      }
    },
    flush() {
      if (buffer === '') return;
      const rest = buffer;
      buffer = '';
      for (const line of rest.split(/\r?\n/)) emitLine(line);
    },
    stats() {
      return { ...stats, mcpNoiseArtifact };
    },
  };
}

// ---------------------------------------------------------------------------
// Codex JSONL parser / normalizer -> LOOM v1 events
// ---------------------------------------------------------------------------

/**
 * Create a line-oriented parser for `codex exec --json` stdout.
 *
 * Usage:
 *   const parser = createParser({ artifactsDir, onEvent });
 *   stdout.on('data', (chunk) => parser.feed(chunk));
 *   stdout.on('end', () => parser.end());
 *   const info = parser.summary(); // sessionId/isError/finalText/usage/sawTurnCompleted
 *
 * `feed()`/`end()` return the normalized events; when `onEvent` is provided
 * each event is also delivered immediately.
 */
export function createParser({ artifactsDir = null, onEvent = null, model = null } = {}) {
  return new CodexParser({ artifactsDir, onEvent, model });
}

export function createEventNormalizer(opts = {}) {
  return createParser(opts);
}

class CodexParser {
  constructor({ artifactsDir = null, onEvent = null, model = null } = {}) {
    this.artifactsDir = artifactsDir;
    this.onEvent = typeof onEvent === 'function' ? onEvent : null;
    this.model = typeof model === 'string' && model.trim() !== '' ? model.trim() : null;
    this._buffer = '';
    this._decoder = new StringDecoder('utf8');
    this._ended = false;

    this.threadId = null;
    this._sessionEmittedFor = null;
    this.finalAnswerText = null;
    this.lastAgentMessageText = null;
    this.isError = false;
    this.subtype = null;
    this.errorMessage = null;
    this.usage = null;
    this.sawTurnCompleted = false;

    this._startedItems = new Set();
    this._itemMeta = new Map(); // item id -> { type, name }
    this._seq = 0;
    this._cmdSeq = 0;
    this._toolSeq = 0;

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

  /** Flush any trailing partial line and finish the stream. */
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
    const finalText = this.finalAnswerText ?? this.lastAgentMessageText;
    return {
      sessionId: this.threadId,
      model: this.model,
      finalText,
      isError: this.isError,
      subtype: this.subtype,
      error: this.errorMessage,
      usage: this.usage,
      sawTurnCompleted: this.sawTurnCompleted,
      parsedLines: this.parsedLines,
      rawLines: this.rawLines,
      counts: { ...this.counts },
    };
  }

  _emit(events, event) {
    events.push(event);
    const key = event.type === 'agent.activity' ? `${event.type}:${event.payload.kind}` : event.type;
    this.counts[key] = (this.counts[key] ?? 0) + 1;
    if (this.onEvent) {
      try {
        this.onEvent(event);
      } catch {
        /* observer errors never break the parser */
      }
    }
  }

  _activity(events, kind, summary, detail, { toolUseId = null } = {}) {
    const payload = { kind, summary };
    if (detail !== undefined) payload.detail = detail;
    payload.parentToolUseId = null;
    payload.toolUseId = typeof toolUseId === 'string' && toolUseId ? toolUseId : null;
    this._emit(events, { type: 'agent.activity', payload });
  }

  _rawActivity(events, rawLine, stream = 'stdout') {
    this.rawLines += 1;
    const bounded = boundOutputText(rawLine, { artifactsDir: this.artifactsDir, artifactName: `raw_${++this._seq}` });
    const detail = { stream, text: bounded.text, sha256: bounded.sha256 };
    if (bounded.truncated) detail.truncated = bounded.truncated;
    if (bounded.artifact) detail.artifact = bounded.artifact;
    this._activity(events, 'raw', shorten(rawLine, 240), detail);
  }

  _consumeLine(rawLine, events) {
    const line = rawLine.trim();
    if (line === '') return;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      this._rawActivity(events, rawLine, 'stdout');
      return;
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      this._rawActivity(events, rawLine, 'stdout');
      return;
    }
    this.parsedLines += 1;
    this._handleEvent(obj, events);
  }

  _noteThread(obj, events) {
    const tid = typeof obj.thread_id === 'string' && obj.thread_id
      ? obj.thread_id
      : typeof obj.threadId === 'string' && obj.threadId
        ? obj.threadId
        : null;
    if (!tid) return;
    this.threadId = tid;
    if (this._sessionEmittedFor !== tid) {
      this._sessionEmittedFor = tid;
      const payload = { sessionId: tid };
      if (this.model) payload.model = this.model;
      this._emit(events, { type: 'agent.session', payload });
    }
  }

  _handleEvent(obj, events) {
    const type = typeof obj.type === 'string' ? obj.type : '';
    switch (type) {
      case 'thread.started':
        this._noteThread(obj, events);
        return;
      case 'turn.started':
        // Passive marker; no activity needed.
        return;
      case 'item.started':
        this._handleItem(obj.item, 'started', events);
        return;
      case 'item.completed':
        this._handleItem(obj.item, 'completed', events);
        return;
      case 'turn.completed':
        this._handleTurnCompleted(obj, events);
        return;
      case 'turn.failed':
        this._handleTurnFailed(obj, events);
        return;
      case 'error':
        this._handleError(obj, events);
        return;
      default:
        this._emitUnknownEvent(obj, type, events);
        return;
    }
  }

  _emitUnknownEvent(obj, type, events) {
    let json;
    try {
      json = JSON.stringify(obj);
    } catch {
      json = String(obj);
    }
    const bounded = boundOutputText(json, {
      artifactsDir: this.artifactsDir,
      artifactName: `event_${safeArtifactName(type || 'unknown')}_${++this._seq}`,
    });
    const detail = { stream: 'codex', eventType: type || null, text: bounded.text, sha256: bounded.sha256 };
    if (bounded.truncated) detail.truncated = bounded.truncated;
    if (bounded.artifact) detail.artifact = bounded.artifact;
    this._activity(events, 'raw', shorten(`codex event: ${type || 'unknown'}`, 240), detail);
  }

  _handleItem(item, phase, events) {
    if (!item || typeof item !== 'object') return;
    const itemType = typeof item.type === 'string' ? item.type : 'unknown';
    const toolUseId = itemToolUseId(item);

    switch (itemType) {
      case 'reasoning': {
        if (phase === 'started') return;
        const text = extractItemText(item);
        if (text.trim() === '') return;
        const bounded = boundOutputText(text, {
          artifactsDir: this.artifactsDir,
          artifactName: toolUseId || `reason_${++this._seq}`,
        });
        const detail = { text: bounded.text, sha256: bounded.sha256 };
        if (bounded.truncated) detail.truncated = bounded.truncated;
        if (bounded.artifact) detail.artifact = bounded.artifact;
        this._activity(events, 'thinking', shorten(text, 240), detail, { toolUseId });
        return;
      }
      case 'agent_message': {
        if (phase === 'started') return;
        const text = extractItemText(item);
        if (text.trim() !== '') {
          const bounded = boundOutputText(text, {
            artifactsDir: this.artifactsDir,
            artifactName: toolUseId || `msg_${++this._seq}`,
          });
          const detail = { text: bounded.text, sha256: bounded.sha256 };
          if (bounded.truncated) detail.truncated = bounded.truncated;
          if (bounded.artifact) detail.artifact = bounded.artifact;
          if (typeof item.phase === 'string' && item.phase) detail.phase = item.phase;
          this._activity(events, 'message', shorten(text, 240), detail, { toolUseId });
        }
        if (item.phase === 'final_answer') this.finalAnswerText = text;
        else if (item.phase !== 'final_answer') this.lastAgentMessageText = text;
        return;
      }
      case 'command_execution': {
        const command = typeof item.command === 'string' ? item.command : '';
        if (phase === 'started') {
          if (toolUseId) this._startedItems.add(toolUseId);
          this._emitCommandToolUse(events, item, command, toolUseId);
          return;
        }
        if (!toolUseId || !this._startedItems.has(toolUseId)) {
          // No item.started seen (partial stream / fixture): still emit the call row.
          this._emitCommandToolUse(events, item, command, toolUseId);
        }
        if (toolUseId) this._startedItems.add(toolUseId);
        const output = typeof item.aggregated_output === 'string'
          ? item.aggregated_output
          : typeof item.output === 'string'
            ? item.output
            : '';
        const exitCode = typeof item.exit_code === 'number' ? item.exit_code : null;
        const status = typeof item.status === 'string' ? item.status : null;
        const ok = status !== 'failed' && (exitCode === null ? status !== 'failed' : exitCode === 0);
        const artifactName = toolUseId || `cmd_${++this._cmdSeq}`;
        const bounded = boundOutputText(output, {
          artifactsDir: this.artifactsDir,
          artifactName,
          alwaysArtifact: true,
        });
        const detail = {
          command,
          exitCode,
          ok,
          output: bounded.text,
          sha256: bounded.sha256,
          toolUseId,
        };
        if (status) detail.status = status;
        if (bounded.truncated) detail.truncated = bounded.truncated;
        if (bounded.artifact) detail.artifact = bounded.artifact;
        this._activity(events, 'command', shorten(command || 'command_execution', 240), detail, { toolUseId });
        return;
      }
      case 'tool_call': {
        const name = itemToolName(item);
        if (phase === 'started') {
          if (toolUseId) {
            this._startedItems.add(toolUseId);
            this._itemMeta.set(toolUseId, { type: itemType, name });
          }
          this._emitToolCallUse(events, item, name, toolUseId);
          return;
        }
        if (!toolUseId || !this._startedItems.has(toolUseId)) {
          if (toolUseId) this._itemMeta.set(toolUseId, { type: itemType, name });
          this._emitToolCallUse(events, item, name, toolUseId);
        }
        if (toolUseId) this._startedItems.add(toolUseId);
        const pending = toolUseId ? this._itemMeta.get(toolUseId) : null;
        const resultName = pending?.name || name;
        const output = extractToolResultOutput(item);
        const ok = item.is_error !== true && item.status !== 'failed' && item.error == null;
        const artifactName = toolUseId || `tool_${++this._toolSeq}`;
        const bounded = boundOutputText(output, {
          artifactsDir: this.artifactsDir,
          artifactName,
          alwaysArtifact: true,
        });
        const compact = shorten(bounded.text, 500);
        const detail = {
          name: resultName,
          ok,
          outputSummary: bounded.text,
          sha256: bounded.sha256,
          toolUseId,
        };
        if (bounded.truncated) detail.truncated = bounded.truncated;
        if (bounded.artifact) detail.artifact = bounded.artifact;
        this._activity(
          events,
          'tool_result',
          shorten(`${resultName || 'tool'} ${ok ? 'ok' : 'error'}${compact ? `: ${compact}` : ''}`, 240),
          detail,
          { toolUseId },
        );
        return;
      }
      case 'file_change': {
        if (phase === 'started') return;
        const changes = Array.isArray(item.changes) ? item.changes : [];
        const paths = changes
          .map((ch) => (ch && typeof ch === 'object' ? ch.path ?? ch.file ?? ch.filename : null))
          .filter((p) => typeof p === 'string' && p);
        if (paths.length === 0) {
          this._emitUnknownItem(item, events);
          return;
        }
        for (const change of changes) {
          const filePath = change && typeof change === 'object' ? change.path ?? change.file ?? change.filename : null;
          if (typeof filePath !== 'string' || !filePath) continue;
          const changeKind = change.kind ?? change.type ?? 'change';
          this._activity(
            events,
            'file_edit',
            shorten(`file_change ${filePath}`, 240),
            {
              tool: 'file_change',
              path: filePath,
              inputSummary: shorten(typeof changeKind === 'string' ? changeKind : JSON.stringify(changeKind), 240),
              toolUseId,
            },
            { toolUseId },
          );
        }
        return;
      }
      default: {
        if (phase === 'started') {
          if (toolUseId) this._startedItems.add(toolUseId);
          return;
        }
        this._emitUnknownItem(item, events);
      }
    }
  }

  _emitCommandToolUse(events, item, command, toolUseId) {
    const inputSummary = shorten(command, 240);
    const detail = {
      name: 'command_execution',
      inputSummary,
      toolUseId,
      toolClass: 'command',
      command,
    };
    this._activity(events, 'tool_use', shorten(`Command: ${command || 'command_execution'}`, 240), detail, { toolUseId });
  }

  _emitToolCallUse(events, item, name, toolUseId) {
    const inputSummary = shorten(summarizeToolArgs(item), 240);
    const detail = {
      name,
      inputSummary,
      toolUseId,
    };
    this._activity(
      events,
      'tool_use',
      shorten(`${name}${inputSummary ? `: ${inputSummary}` : ''}`, 240),
      detail,
      { toolUseId },
    );
  }

  _emitUnknownItem(item, events) {
    const itemType = typeof item.type === 'string' && item.type ? item.type : 'unknown';
    let json;
    try {
      json = JSON.stringify(item);
    } catch {
      json = String(item);
    }
    const bounded = boundOutputText(json, {
      artifactsDir: this.artifactsDir,
      artifactName: `item_${safeArtifactName(itemType)}_${++this._seq}`,
    });
    const detail = { stream: 'codex', itemType, text: bounded.text, sha256: bounded.sha256 };
    if (bounded.truncated) detail.truncated = bounded.truncated;
    if (bounded.artifact) detail.artifact = bounded.artifact;
    this._activity(events, 'raw', shorten(`codex item: ${itemType}`, 240), detail, { toolUseId: itemToolUseId(item) });
  }

  _handleTurnCompleted(obj, events) {
    const usage = normalizeUsage(obj.usage);
    this.usage = usage;
    this.sawTurnCompleted = true;
    const finalText = this.finalAnswerText ?? this.lastAgentMessageText;
    const detail = {
      subtype: 'success',
      isError: this.isError,
      finalText,
      usage,
    };
    this._activity(
      events,
      'status',
      `result: ${this.subtype ?? 'success'}${this.isError ? ' (error)' : ''}`,
      detail,
    );
  }

  _noteError(subtype, message) {
    this.isError = true;
    if (!this.subtype) this.subtype = subtype;
    if (!this.errorMessage) this.errorMessage = message;
  }

  _handleTurnFailed(obj, events) {
    const message = extractErrorText(obj?.error ?? obj, 'codex turn failed');
    this._noteError('turn.failed', message);
    this._activity(events, 'status', 'result: turn.failed (error)', {
      subtype: 'turn.failed',
      isError: true,
      error: message,
      finalText: this.finalAnswerText ?? this.lastAgentMessageText,
    });
  }

  _handleError(obj, events) {
    const message = extractErrorText(obj, 'codex error');
    this._noteError('error', message);
    this._activity(events, 'status', 'result: error (error)', {
      subtype: 'error',
      isError: true,
      error: message,
      finalText: this.finalAnswerText ?? this.lastAgentMessageText,
    });
  }
}

// ---------------------------------------------------------------------------
// runSession: spawn codex exec, stream JSONL -> LOOM events
// ---------------------------------------------------------------------------

/**
 * Run one Codex session (first turn or resume).
 *
 * @param {object} opts
 * @param {string} opts.goal
 * @param {string} opts.cwd
 * @param {'default'|'read-only'|'full-access'} [opts.permission]
 * @param {string|null} [opts.sessionId] ignored for fresh Codex turns (thread id is agent-assigned)
 * @param {string|null} [opts.resume]     previous thread_id to resume (never --last)
 * @param {string} [opts.model]
 * @param {AbortSignal} [opts.signal]
 * @param {(event: object) => void} [opts.onEvent]
 * @param {(info: object) => void} [opts.onSpawn]
 * @param {string|null} [opts.artifactsDir]
 * @param {object} [opts.deps] test seams: { entry, spawn, killTree, env, platform, exitWaitMs }
 */
export async function runSession({
  goal,
  cwd,
  permission = 'default',
  sessionId = null,
  resume = null,
  model,
  signal = null,
  onEvent,
  onSpawn,
  artifactsDir = null,
  deps = {},
} = {}) {
  if (typeof goal !== 'string' || goal.trim() === '') throw new TypeError('runSession requires a non-empty goal');
  if (typeof cwd !== 'string' || cwd.trim() === '') throw new TypeError('runSession requires a cwd');
  if (typeof onEvent !== 'function') throw new TypeError('runSession requires onEvent');

  const args = buildCodexArgs({ goal, permission, model, resume });
  const killTreeFn = typeof deps.killTree === 'function' ? deps.killTree : killProcessTree;
  const exitWaitMs = typeof deps.exitWaitMs === 'number' ? deps.exitWaitMs : 3000;
  const resumeId = typeof resume === 'string' && resume.trim() !== '' ? resume.trim() : null;
  const cleanModel = typeof model === 'string' && model.trim() !== '' ? model.trim() : null;

  const base = {
    status: 'failed',
    finalText: null,
    isError: true,
    subtype: null,
    exitCode: null,
    usage: null,
    totalCostUsd: null,
    durationMs: null,
    numTurns: null,
    permissionDenials: [],
    errors: [],
    sessionId: resumeId,
    model: cleanModel,
    error: null,
    errorKind: null,
    spawned: false,
    pid: null,
    providerHandle: null,
  };

  if (signal?.aborted) {
    return { ...base, status: 'cancelled', isError: false, subtype: 'cancelled' };
  }

  let entry = deps.entry ?? null;
  if (!entry) {
    const env = { ...process.env, ...(deps.env && typeof deps.env === 'object' ? deps.env : {}) };
    entry = resolveCodexEntry({ env, platform: deps.platform ?? process.platform });
  }
  if (!entry) {
    return {
      ...base,
      status: 'failed',
      errorKind: 'SPAWN_FAILED',
      error:
        'codex executable not found on PATH or known install locations (codex.cmd alone is not spawnable; set LOOM_CODEX_BIN to the real codex.exe/codex.js)',
    };
  }

  const parser = createParser({ artifactsDir, onEvent, model: cleanModel });
  const debugStderrRaw = String(deps.env?.LOOM_CODEX_DEBUG_STDERR ?? process.env.LOOM_CODEX_DEBUG_STDERR ?? '').toLowerCase();
  const stderrHandler = createStderrHandler({
    onEvent,
    artifactsDir,
    debug: debugStderrRaw === '1' || debugStderrRaw === 'true',
  });

  let child = null;
  let spawned = false;
  let spawnError = null;
  let pid = null;
  let exitInfo = null;
  let closeResolved = false;
  let resolveClose = null;
  const closePromise = new Promise((resolve) => {
    resolveClose = resolve;
  });
  const finishClose = (info) => {
    if (closeResolved) return;
    closeResolved = true;
    exitInfo = info;
    resolveClose(info);
  };

  try {
    const spawnedRes = spawnCodex(
      { args, cwd, env: deps.env },
      {
        spawn: deps.spawn,
        entry,
        platform: deps.platform,
        onSpawn: null,
      },
    );
    child = spawnedRes.child;
    entry = spawnedRes.entry;
    pid = typeof child?.pid === 'number' ? child.pid : null;
  } catch (err) {
    return {
      ...base,
      status: 'failed',
      errorKind: 'SPAWN_FAILED',
      error: err?.message ?? String(err),
    };
  }

  const emitSpawn = () => {
    if (typeof onSpawn !== 'function') return;
    try {
      onSpawn({
        pid,
        command: entry.command,
        args: [...(entry.prefixArgs ?? []), ...args],
        entry,
      });
    } catch {
      /* observer errors never break the session */
    }
  };

  if (child && typeof child.on === 'function') {
    child.on('spawn', () => {
      spawned = true;
      emitSpawn();
    });
    child.on('error', (err) => {
      if (!spawned) {
        spawnError = err?.message ?? String(err);
        finishClose({ code: null, signal: null });
      }
    });
    child.on('close', (code, sig) => {
      finishClose({ code: typeof code === 'number' ? code : null, signal: typeof sig === 'string' ? sig : null });
    });
  } else {
    spawned = true;
    emitSpawn();
    finishClose({ code: 0, signal: null });
  }

  let cancelled = false;
  let abortTimer = null;
  const onAbort = () => {
    if (cancelled) return;
    cancelled = true;
    if (pid !== null) {
      try {
        killTreeFn(pid);
      } catch {
        /* best effort */
      }
    }
    if (!closeResolved) {
      abortTimer = setTimeout(() => finishClose({ code: null, signal: 'SIGTERM' }), exitWaitMs);
      abortTimer.unref?.();
    }
  };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  if (child?.stdout?.on) {
    child.stdout.on('data', (chunk) => {
      try {
        parser.feed(chunk);
      } catch (err) {
        spawnError = spawnError ?? `codex parser error: ${err?.message ?? String(err)}`;
      }
    });
    child.stdout.on('error', () => {});
  }
  if (child?.stderr?.on) {
    child.stderr.on('data', (chunk) => {
      try {
        stderrHandler.feed(chunk);
      } catch {
        /* stderr is diagnostic only */
      }
    });
    child.stderr.on('error', () => {});
  }

  await closePromise;
  if (abortTimer) clearTimeout(abortTimer);
  if (signal) signal.removeEventListener('abort', onAbort);
  try {
    parser.end();
  } catch {
    /* flush is best effort */
  }
  try {
    stderrHandler.flush();
  } catch {
    /* ignore */
  }

  const info = parser.summary();
  const exitCode = exitInfo && typeof exitInfo.code === 'number' ? exitInfo.code : null;
  const nativeSessionId = info.sessionId ?? resumeId ?? null;
  const providerHandle = {
    type: providerHandleType,
    version: entry.version ?? null,
    nativeSessionId,
    pid,
    command: entry.command,
  };
  const common = {
    ...base,
    spawned,
    pid,
    sessionId: nativeSessionId,
    model: info.model ?? cleanModel,
    usage: info.usage,
    providerHandle,
    exitCode,
  };

  if (cancelled || signal?.aborted) {
    return {
      ...common,
      status: 'cancelled',
      isError: false,
      subtype: 'cancelled',
      finalText: info.finalText ?? null,
      error: null,
      errorKind: null,
    };
  }
  if (spawnError && !spawned) {
    return {
      ...common,
      status: 'failed',
      isError: true,
      error: spawnError,
      errorKind: 'SPAWN_FAILED',
    };
  }
  if (spawnError) {
    return {
      ...common,
      status: 'failed',
      isError: true,
      error: spawnError,
      errorKind: 'ADAPTER_ERROR',
    };
  }
  if (info.isError) {
    return {
      ...common,
      status: 'failed',
      isError: true,
      subtype: info.subtype,
      finalText: info.finalText ?? null,
      error: info.error ?? `codex reported an error${info.subtype ? ` (${info.subtype})` : ''}`,
      errors: info.error ? [info.error] : [],
      errorKind: null,
    };
  }
  if (exitCode !== null && exitCode !== 0) {
    return {
      ...common,
      status: 'failed',
      isError: false,
      subtype: info.subtype,
      finalText: info.finalText ?? null,
      error: `codex exited with code ${exitCode}`,
      errorKind: null,
    };
  }
  if (exitCode === null) {
    return {
      ...common,
      status: 'failed',
      isError: false,
      subtype: info.subtype,
      finalText: info.finalText ?? null,
      error: 'codex process ended without an exit code',
      errorKind: null,
    };
  }
  if (!info.sawTurnCompleted) {
    return {
      ...common,
      status: 'failed',
      isError: true,
      subtype: 'no_turn_completed',
      finalText: info.finalText ?? null,
      error: 'codex exited without completing a turn',
      errorKind: null,
    };
  }
  return {
    ...common,
    status: 'completed',
    isError: false,
    subtype: 'success',
    finalText: info.finalText ?? '',
    error: null,
    errorKind: null,
  };
}

export default {
  id,
  displayName,
  implementation,
  providerHandleType,
  capabilities,
  permissionProfiles,
  DEFAULT_MODELS,
  DEFAULT_MODEL_DISPLAY,
  detect,
  listModels,
  codexPermissionArgs,
  buildCodexArgs,
  runSession,
  createParser,
  createEventNormalizer,
  createStderrHandler,
  normalizeUsage,
  boundOutputText,
  resolveCodexEntry,
};
