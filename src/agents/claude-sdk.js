/**
 * LOOM Claude Code adapter powered by @anthropic-ai/claude-agent-sdk query()
 * (ADR v4 §0) + the LOOM Windows spawn layer (src/agents/win-spawn.js).
 *
 * Main path (S3):
 *   runner -> adapter.runSession({ goal, cwd, permission, sessionId, resume,
 *                                  signal, onEvent, onSpawn, artifactsDir })
 *          -> query({ prompt: AsyncIterable<SDKUserMessage>, options })
 *          -> SDK spawns claude via our spawnClaudeCodeProcess hook
 *          -> SDKMessage stream normalized to ADR §3 events:
 *               system/init           -> agent.session{sessionId, model}
 *               text block            -> agent.activity{kind:'message'}
 *               thinking block        -> agent.activity{kind:'thinking'}
 *               Bash/PowerShell       -> tool_use (start) + command (result, exitCode/output)
 *               Edit/Write/MultiEdit  -> file_edit + tool_result
 *               other tools           -> tool_use + tool_result (attached by tool_use_id)
 *               canUseTool            -> approval / question (auto-allow, recorded)
 *               result                -> status activity + returned outcome
 *
 * Streaming reconciliation: `stream_event` deltas (message_start /
 * content_block_start / *_delta / content_block_stop) are accumulated per
 * (message.id, block index); complete `assistant` frames are authoritative and
 * may arrive before or after content_block_stop. Each block emits exactly one
 * final activity (`emitted` set per message/index); blocks left without a
 * complete frame (e.g. on cancel) are flushed from the accumulated deltas.
 *
 * Output bounds (ADR §2.6): head 8 KiB + tail 2 KiB by UTF-8 bytes, sha256 of
 * the full output, `truncated:{omittedBytes}`, and full output saved to
 * `<runDir>/artifacts/<toolUseId|msgId|final_text>.txt`.
 *
 * Permission profiles (ADR v4 §5 + read-only tier):
 *   - `default`     -> permissionMode 'acceptEdits' + canUseTool auto-allow.
 *   - `read-only`   -> permissionMode 'default' + canUseTool that allows only
 *                      read/search tools and denies edits/Bash/commands.
 *   - `full-access` -> permissionMode 'bypassPermissions' +
 *                      allowDangerouslySkipPermissions:true (explicit opt-in).
 * None of them is an OS sandbox. No `--permission-prompts`, no `--continue`.
 *
 * Models: the SDK `Query.supportedModels()` list is probed once per process
 * (cached) when the UI asks for /api/agents; if the probe fails or times out,
 * a static fallback list (default = no model param, plus sonnet/opus/haiku
 * aliases) is returned with source:'fallback'.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { query as sdkQuery } from '@anthropic-ai/claude-agent-sdk';
import { capOutputText, capHeadText, capStderrLine, EVENT_CAPS } from '../event-caps.js';
import { resolveClaudeEntry, spawnClaude, killProcessTree } from './win-spawn.js';

function readSdkVersion() {
  try {
    const pkgUrl = new URL('../../node_modules/@anthropic-ai/claude-agent-sdk/package.json', import.meta.url);
    const pkg = JSON.parse(fs.readFileSync(pkgUrl, 'utf8'));
    return typeof pkg.version === 'string' ? pkg.version : null;
  } catch {
    return null;
  }
}

export const SDK_VERSION = readSdkVersion();
export const id = 'claude-code';
export const displayName = 'Claude Code';
export const implementation = 'claude-agent-sdk';

export const capabilities = Object.freeze({
  streamJson: true,
  resume: true,
  usage: true,
  approvals: false, // headless: canUseTool auto-allows and records, never prompts a UI
  sdk: true,
});

export const permissionProfiles = Object.freeze({
  default: Object.freeze({
    id: 'default',
    label: 'Edit files and run commands',
    description: 'Edit files and run commands by default without approval prompts; not an OS sandbox, so commands can reach outside the project directory.',
    isSandbox: false,
  }),
  'read-only': Object.freeze({
    id: 'read-only',
    label: 'Read-only',
    description: 'Can only read and search files; cannot modify files or run commands.',
    isSandbox: false,
  }),
  'full-access': Object.freeze({
    id: 'full-access',
    label: 'Full access (use with care)',
    description: 'Skips all permission checks; enable explicitly only for tasks with clear authorization.',
    isSandbox: false,
  }),
});

/** Static model list used when SDK supportedModels() is unavailable. */
export const FALLBACK_MODELS = Object.freeze([
  Object.freeze({ value: null, displayName: 'Default model', isDefault: true }),
  Object.freeze({ value: 'sonnet', displayName: 'Sonnet' }),
  Object.freeze({ value: 'opus', displayName: 'Opus' }),
  Object.freeze({ value: 'haiku', displayName: 'Haiku' }),
]);

/** Tools allowed under the read-only permission tier. Anything else is denied. */
export const READ_ONLY_TOOLS = Object.freeze([
  'Read',
  'Grep',
  'Glob',
  'LS',
  'NotebookRead',
  'TodoRead',
  'ListMcpResources',
  'ReadMcpResource',
]);
const READ_ONLY_TOOL_SET = new Set(READ_ONLY_TOOLS);

/** Map a LOOM permission profile to SDK query() permission options. */
export function sdkPermissionConfig(permission = 'default') {
  if (!permissionProfiles[permission]) {
    throw new Error(
      `unknown permission profile "${permission}" (allowed: ${Object.keys(permissionProfiles).join(', ')})`,
    );
  }
  if (permission === 'full-access') {
    return {
      permissionMode: 'bypassPermissions',
      allowDangerouslySkipPermissions: true,
      useCanUseTool: false,
    };
  }
  if (permission === 'read-only') {
    return {
      permissionMode: 'default',
      allowDangerouslySkipPermissions: false,
      useCanUseTool: true,
    };
  }
  return {
    permissionMode: 'acceptEdits',
    allowDangerouslySkipPermissions: false,
    useCanUseTool: true,
  };
}

// ---------------------------------------------------------------------------
// Model list (SDK supportedModels() with per-process cache + fallback)
// ---------------------------------------------------------------------------

/**
 * Normalize a raw model list into [{value, displayName, isDefault?}].
 * The SDK "default" row (value 'default') is mapped to value:null (LOOM omits
 * the model param for the default) and flagged isDefault:true.
 */
export function normalizeModels(rawModels) {
  if (!Array.isArray(rawModels)) return null;
  const out = [];
  const seen = new Set();
  let hasDefault = false;
  for (const m of rawModels) {
    if (!m || typeof m !== 'object') continue;
    const rawValue = typeof m.value === 'string' ? m.value.trim() : '';
    const displayName =
      typeof m.displayName === 'string' && m.displayName.trim() ? m.displayName.trim() : rawValue;
    if (!rawValue && !displayName) continue;
    const looksDefault = m.isDefault === true || rawValue === 'default' || /^default\b/i.test(displayName);
    const value = looksDefault ? null : rawValue || null;
    const key = value === null ? '__default__' : value;
    if (seen.has(key)) continue;
    seen.add(key);
    const item = { value, displayName };
    if (looksDefault && !hasDefault) {
      item.isDefault = true;
      hasDefault = true;
    }
    out.push(item);
  }
  if (out.length === 0) return null;
  if (!hasDefault) {
    out.unshift({ value: null, displayName: 'Default model', isDefault: true });
  }
  return out;
}

let modelsCachePromise = null;

/** Clear the per-process models cache (tests / diagnostics). */
export function resetModelsCache() {
  modelsCachePromise = null;
}

/**
 * Return the model list for this agent: { models:[{value,displayName,isDefault?}], source:'sdk'|'fallback' }.
 * Cached per process (so /api/agents never launches a subprocess per request).
 */
export async function listModels({ deps = {}, timeoutMs = 15_000, force = false } = {}) {
  if (modelsCachePromise && !force) return modelsCachePromise;
  modelsCachePromise = (async () => {
    const queryFn = typeof deps.query === 'function' ? deps.query : sdkQuery;
    const spawnFn = typeof deps.spawnClaude === 'function' ? deps.spawnClaude : spawnClaude;
    const killTreeFn = typeof deps.killTree === 'function' ? deps.killTree : killProcessTree;
    // The SDK's supportedModels() starts the CLI itself; without an explicit
    // entry it looks for the optional bundled binary (absent in trimmed
    // installs). Resolve the local Claude Code entry and plug in our spawn
    // layer the same way runSession() does, so the model list works with
    // `--omit=optional` too.
    let entry = deps.entry ?? null;
    if (!entry && typeof deps.query !== 'function') {
      const env = { ...process.env, ...(deps.env && typeof deps.env === 'object' ? deps.env : {}) };
      entry = resolveClaudeEntry({ env });
    }
    const spawned = [];
    const spawnWithEntry = (spawnOptions = {}) => {
      const child = spawnFn({ ...spawnOptions }, { entry });
      if (child) spawned.push(child);
      return child;
    };
    let q = null;
    let ac = null;
    let timer = null;
    try {
      ac = new AbortController();
      async function* emptyPrompt() {
        /* supportedModels() only needs the initialize handshake, no prompt. */
      }
      const options = {
        cwd: typeof deps.cwd === 'string' && deps.cwd ? deps.cwd : process.cwd(),
        abortController: ac,
        permissionMode: 'default',
      };
      if (entry) {
        options.pathToClaudeCodeExecutable = entry.kind === 'node-bin' ? entry.prefixArgs[0] : entry.command;
        options.spawnClaudeCodeProcess = spawnWithEntry;
      }
      Object.assign(options, deps.options && typeof deps.options === 'object' ? deps.options : {});
      q = queryFn({ prompt: emptyPrompt(), options });
      if (!q || typeof q.supportedModels !== 'function') {
        throw new Error('SDK query object does not expose supportedModels()');
      }
      const raw = await Promise.race([
        q.supportedModels(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('supportedModels() timed out')), timeoutMs);
          timer.unref?.();
        }),
      ]);
      const models = normalizeModels(raw);
      if (!models) throw new Error('supportedModels() returned no models');
      return { models, source: 'sdk' };
    } catch (err) {
      return {
        models: FALLBACK_MODELS.map((m) => ({ ...m })),
        source: 'fallback',
        error: err?.message ?? String(err),
      };
    } finally {
      if (timer) clearTimeout(timer);
      try {
        q?.close?.();
      } catch {
        /* best effort */
      }
      try {
        ac?.abort();
      } catch {
        /* best effort */
      }
      for (const child of spawned) {
        if (child && typeof child.pid === 'number' && child.exitCode === null) {
          try {
            killTreeFn(child.pid);
          } catch {
            /* best effort */
          }
        }
      }
    }
  })();
  return modelsCachePromise;
}

/**
 * Locate the real Claude Code entry (never .cmd/.bat) and run `--version`.
 * @returns {{id:string, available:boolean, command?:string, version?:string, versionRaw?:string, kind?:string, sourcePath?:string, sdkVersion?:string, reason?:string}}
 */
export function detect({ env = process.env, platform = process.platform, timeoutMs = 10_000 } = {}) {
  const entry = resolveClaudeEntry({ env, platform });
  if (!entry) {
    return {
      id,
      available: false,
      sdkVersion: SDK_VERSION,
      reason:
        'claude executable not found on PATH or known install locations (claude.cmd alone is not spawnable; set LOOM_CLAUDE_BIN to the real claude.exe/cli.js)',
    };
  }
  let res;
  try {
    res = spawnSync(entry.command, [...entry.prefixArgs, '--version'], {
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
    });
  } catch (err) {
    return {
      id,
      available: false,
      command: entry.command,
      kind: entry.kind,
      sourcePath: entry.sourcePath,
      sdkVersion: SDK_VERSION,
      reason: `Failed to run ${entry.command} --version: ${err.message}`,
    };
  }
  if (res.error) {
    return {
      id,
      available: false,
      command: entry.command,
      kind: entry.kind,
      sourcePath: entry.sourcePath,
      sdkVersion: SDK_VERSION,
      reason: `Failed to run ${entry.command} --version: ${res.error.message}`,
    };
  }
  if (res.status !== 0) {
    const stderr = String(res.stderr ?? '').trim().slice(0, 200);
    return {
      id,
      available: false,
      command: entry.command,
      kind: entry.kind,
      sourcePath: entry.sourcePath,
      sdkVersion: SDK_VERSION,
      reason: `${entry.command} --version exited with code ${res.status}${stderr ? `: ${stderr}` : ''}`,
    };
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
    sdkVersion: SDK_VERSION,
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
 * Bound a text output per ADR §2.6 (head 8 KiB + tail 2 KiB, or head 16 KiB
 * for finalText). Always returns the sha256 of the full text; writes the full
 * text to artifactsDir when truncated (or when alwaysArtifact is set).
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

function summarizeToolInput(name, input) {
  if (!input || typeof input !== 'object') return '';
  switch (name) {
    case 'Bash':
    case 'PowerShell':
      return typeof input.command === 'string' ? input.command : typeof input.script === 'string' ? input.script : '';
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
    case 'Task':
    case 'Agent': {
      const desc = typeof input.description === 'string' ? input.description : '';
      const type = typeof input.subagent_type === 'string' ? ` (${input.subagent_type})` : '';
      return `${desc}${type}`.trim();
    }
    case 'AskUserQuestion': {
      const qs = Array.isArray(input.questions) ? input.questions.map((q) => (q && typeof q.question === 'string' ? q.question : '')).filter(Boolean) : [];
      return qs.join(' | ');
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

// ---------------------------------------------------------------------------
// Permission callback (auto-allow + record, never prompts)
// ---------------------------------------------------------------------------

export function createPermissionHandler({ onActivity } = {}) {
  return async function canUseTool(toolName, input, options = {}) {
    const safeInput = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const isQuestion = toolName === 'AskUserQuestion';
    const inputSummary = shorten(summarizeToolInput(toolName, safeInput), 240);
    const detail = {
      tool: toolName,
      inputSummary,
      decision: 'allow',
      auto: true,
    };
    if (typeof options?.description === 'string' && options.description) detail.description = options.description;
    if (typeof options?.title === 'string' && options.title) detail.title = options.title;
    if (typeof options?.blockedPath === 'string' && options.blockedPath) detail.blockedPath = options.blockedPath;
    if (typeof options?.decisionReason === 'string' && options.decisionReason) detail.decisionReason = options.decisionReason;
    if (isQuestion) {
      if (Array.isArray(safeInput.questions)) detail.questions = safeInput.questions;
    }
    const payload = isQuestion
      ? {
          kind: 'question',
          summary: shorten(`question: ${inputSummary || 'AskUserQuestion'}`, 240),
          detail,
        }
      : {
          kind: 'approval',
          summary: shorten(`approval: ${toolName}${inputSummary ? ` — ${inputSummary}` : ''}`, 240),
          detail,
        };
    if (typeof onActivity === 'function') {
      try {
        onActivity(payload);
      } catch {
        /* recording must never block the tool call */
      }
    }
    return { behavior: 'allow', updatedInput: safeInput };
  };
}

/**
 * canUseTool handler for the read-only permission tier: allows only read /
 * search tools (READ_ONLY_TOOLS), denies every mutation / command tool with an
 * explicit message so the model (and run.result.permission_denials) sees why.
 */
export function createReadOnlyPermissionHandler({ onActivity } = {}) {
  return async function canUseTool(toolName, input, options = {}) {
    const safeInput = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const allowed = READ_ONLY_TOOL_SET.has(toolName);
    const inputSummary = shorten(summarizeToolInput(toolName, safeInput), 240);
    const detail = {
      tool: toolName,
      inputSummary,
      decision: allowed ? 'allow' : 'deny',
      auto: true,
      readOnly: true,
    };
    if (typeof options?.description === 'string' && options.description) detail.description = options.description;
    if (typeof options?.title === 'string' && options.title) detail.title = options.title;
    if (typeof options?.blockedPath === 'string' && options.blockedPath) detail.blockedPath = options.blockedPath;
    if (typeof options?.decisionReason === 'string' && options.decisionReason) detail.decisionReason = options.decisionReason;
    if (typeof onActivity === 'function') {
      try {
        onActivity({
          kind: 'approval',
          summary: shorten(`approval: ${toolName}${inputSummary ? ` — ${inputSummary}` : ''}`, 240),
          detail,
        });
      } catch {
        /* recording must never block the tool call */
      }
    }
    if (allowed) return { behavior: 'allow', updatedInput: safeInput };
    return {
      behavior: 'deny',
      message: `Read-only mode does not allow ${toolName}: you can only read and search files; you cannot modify files or run commands.`,
    };
  };
}

// ---------------------------------------------------------------------------
// stderr line buffer -> raw stderr activities (2 KiB per line)
// ---------------------------------------------------------------------------

export function createStderrHandler({ onEvent } = {}) {
  let buffer = '';
  const emitLine = (rawLine) => {
    const line = rawLine.replace(/\r$/, '');
    if (line.trim() === '') return;
    const capped = capStderrLine(line);
    const detail = { stream: 'stderr', text: capped.text };
    if (capped.omittedBytes > 0) detail.truncated = { omittedBytes: capped.omittedBytes };
    if (typeof onEvent === 'function') {
      onEvent({ type: 'agent.activity', payload: { kind: 'raw', summary: shorten(line, 240), detail } });
    }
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
  };
}

// ---------------------------------------------------------------------------
// SDK message normalizer (stream_event reconciliation + complete frames)
// ---------------------------------------------------------------------------

function blockFromContentBlock(cb) {
  const type = cb && typeof cb.type === 'string' ? cb.type : 'unknown';
  if (type === 'text') return { type: 'text', text: typeof cb.text === 'string' ? cb.text : '' };
  if (type === 'thinking') return { type: 'thinking', thinking: typeof cb.thinking === 'string' ? cb.thinking : '' };
  if (type === 'tool_use') {
    return {
      type: 'tool_use',
      id: typeof cb.id === 'string' ? cb.id : null,
      name: typeof cb.name === 'string' ? cb.name : 'unknown',
      input: cb.input && typeof cb.input === 'object' && !Array.isArray(cb.input) ? cb.input : {},
      partialJson: '',
    };
  }
  return { type };
}

function applyStreamDelta(block, delta) {
  if (!block || !delta || typeof delta !== 'object') return;
  switch (delta.type) {
    case 'text_delta':
      if (block.type === 'text') block.text += typeof delta.text === 'string' ? delta.text : '';
      break;
    case 'thinking_delta':
      if (block.type === 'thinking') block.thinking += typeof delta.thinking === 'string' ? delta.thinking : '';
      break;
    case 'input_json_delta':
      if (block.type === 'tool_use') block.partialJson += typeof delta.partial_json === 'string' ? delta.partial_json : '';
      break;
    case 'signature_delta':
    default:
      break;
  }
}

function streamBlockToFinal(block) {
  if (block.type === 'text') return { type: 'text', text: block.text };
  if (block.type === 'thinking') return { type: 'thinking', thinking: block.thinking };
  if (block.type === 'tool_use') {
    let input = {};
    if (block.partialJson && block.partialJson.trim() !== '') {
      try {
        const parsed = JSON.parse(block.partialJson);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) input = parsed;
      } catch {
        input = block.input && typeof block.input === 'object' ? block.input : {};
      }
    } else if (block.input && typeof block.input === 'object') {
      input = block.input;
    }
    return { type: 'tool_use', id: block.id, name: block.name, input };
  }
  return block;
}

/**
 * Create the SDKMessage -> LOOM event normalizer.
 * @param {{onEvent: (event: object) => void, artifactsDir?: string|null, sessionId?: string|null}} opts
 */
export function createEventNormalizer({ onEvent, artifactsDir = null, sessionId: fallbackSessionId = null } = {}) {
  if (typeof onEvent !== 'function') throw new TypeError('createEventNormalizer requires onEvent');

  const state = {
    sessionId: fallbackSessionId,
    sessionEmitted: false,
    model: null,
    init: null,
    result: null,
    activeStreamId: null,
    anonSeq: 0,
    toolSeq: 0,
    streams: new Map(), // messageId -> { blocks: Map<idx, blockState>, emitted: Set<idx>, assistantAssigned: Set<idx>, nextAssistantIndex, model? }
    pendingTools: new Map(), // tool_use_id -> { name, toolClass, command?, description?, filePath? }
  };

  function normalizeParentId(value) {
    return typeof value === 'string' && value !== '' ? value : null;
  }

  function emitActivity(kind, summary, detail, meta = {}) {
    const payload = {
      kind,
      summary,
      ...(detail === undefined ? {} : { detail }),
      parentToolUseId: normalizeParentId(meta.parentToolUseId),
      toolUseId: typeof meta.toolUseId === 'string' && meta.toolUseId ? meta.toolUseId : null,
    };
    onEvent({ type: 'agent.activity', payload });
  }

  function noteSession(sidRaw, modelRaw) {
    if (typeof sidRaw === 'string' && sidRaw !== '') state.sessionId = sidRaw;
    if (typeof modelRaw === 'string' && modelRaw !== '') state.model = modelRaw;
    if (!state.sessionEmitted && state.sessionId) {
      state.sessionEmitted = true;
      const payload = { sessionId: state.sessionId };
      if (state.model) payload.model = state.model;
      onEvent({ type: 'agent.session', payload });
    }
  }

  function getStream(messageId) {
    let entry = state.streams.get(messageId);
    if (!entry) {
      entry = {
        blocks: new Map(),
        emitted: new Set(),
        assistantAssigned: new Set(),
        nextAssistantIndex: 0,
        model: null,
      };
      state.streams.set(messageId, entry);
    }
    return entry;
  }

  function handleToolUse(block, parentId = null) {
    const parent = normalizeParentId(parentId);
    const name = typeof block.name === 'string' && block.name ? block.name : 'unknown';
    const input = block.input && typeof block.input === 'object' && !Array.isArray(block.input) ? block.input : {};
    const toolUseId = typeof block.id === 'string' && block.id ? block.id : null;
    const inputSummary = summarizeToolInput(name, input);

    if (name === 'Agent' || name === 'Task') {
      const description = typeof input.description === 'string' ? input.description : '';
      const prompt = typeof input.prompt === 'string' ? input.prompt : '';
      const subagentType = typeof input.subagent_type === 'string' && input.subagent_type ? input.subagent_type : null;
      const runInBackground = typeof input.run_in_background === 'boolean' ? input.run_in_background : null;
      if (toolUseId) state.pendingTools.set(toolUseId, { name, toolClass: 'subagent', description });
      const detail = {
        description,
        prompt,
        name,
        inputSummary: shorten(inputSummary, 240),
        toolUseId,
      };
      if (subagentType) detail.subagentType = subagentType;
      if (runInBackground !== null) detail.runInBackground = runInBackground;
      const label = description || (subagentType ? `Subagent (${subagentType})` : 'Subagent');
      emitActivity('subagent', shorten(`Subagent: ${label}`, 240), detail, { parentToolUseId: parent, toolUseId });
      return;
    }

    if (name === 'Bash' || name === 'PowerShell') {
      const command =
        typeof input.command === 'string' ? input.command : typeof input.script === 'string' ? input.script : '';
      const description = typeof input.description === 'string' && input.description ? input.description : null;
      if (toolUseId) {
        state.pendingTools.set(toolUseId, { name, toolClass: 'command', command, description });
      }
      const detail = {
        name,
        inputSummary: shorten(inputSummary, 240),
        toolUseId,
        toolClass: 'command',
      };
      if (description) detail.description = description;
      emitActivity('tool_use', shorten(`${name}${inputSummary ? `: ${inputSummary}` : ''}`, 240), detail, {
        parentToolUseId: parent,
        toolUseId,
      });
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
      if (toolUseId) state.pendingTools.set(toolUseId, { name, toolClass: 'file_edit', filePath });
      emitActivity(
        'file_edit',
        shorten(`${name} ${filePath ?? '(unknown path)'}`, 240),
        {
          tool: name,
          path: filePath,
          inputSummary: shorten(inputSummary, 240),
          toolUseId,
        },
        { parentToolUseId: parent, toolUseId },
      );
      return;
    }

    if (toolUseId) state.pendingTools.set(toolUseId, { name, toolClass: 'tool' });
    emitActivity(
      'tool_use',
      shorten(`${name}${inputSummary ? `: ${inputSummary}` : ''}`, 240),
      {
        name,
        inputSummary: shorten(inputSummary, 240),
        toolUseId,
      },
      { parentToolUseId: parent, toolUseId },
    );
  }

  function emitBlock(entry, messageId, index, block, { source, parentId = null } = {}) {
    if (!block || typeof block !== 'object') return;
    const parent = normalizeParentId(parentId);
    const artifactBase = `msg_${messageId}_${index}`;
    if (block.type === 'text') {
      const text = typeof block.text === 'string' ? block.text : '';
      if (text.trim() === '') return;
      const bounded = boundOutputText(text, { artifactsDir, artifactName: artifactBase });
      const detail = { text: bounded.text, sha256: bounded.sha256 };
      if (bounded.truncated) detail.truncated = bounded.truncated;
      if (bounded.artifact) detail.artifact = bounded.artifact;
      emitActivity('message', shorten(text, 240), detail, { parentToolUseId: parent });
      return;
    }
    if (block.type === 'thinking' || block.type === 'reasoning') {
      const text = typeof block.thinking === 'string' ? block.thinking : typeof block.text === 'string' ? block.text : '';
      if (text.trim() === '') return;
      const bounded = boundOutputText(text, { artifactsDir, artifactName: artifactBase });
      const detail = { text: bounded.text, sha256: bounded.sha256 };
      if (bounded.truncated) detail.truncated = bounded.truncated;
      if (bounded.artifact) detail.artifact = bounded.artifact;
      emitActivity('thinking', shorten(text, 240), detail, { parentToolUseId: parent });
      return;
    }
    if (block.type === 'tool_use') {
      handleToolUse(block, parent);
      return;
    }
    void source;
  }

  function handleStreamEvent(msg) {
    const ev = msg.event;
    if (!ev || typeof ev !== 'object') return;
    const frameParentId = normalizeParentId(msg.parent_tool_use_id);
    const modelFromStart =
      ev.type === 'message_start' && ev.message && typeof ev.message.model === 'string' ? ev.message.model : null;
    noteSession(msg.session_id, modelFromStart);

    if (ev.type === 'message_start') {
      const mid =
        ev.message && typeof ev.message.id === 'string' && ev.message.id ? ev.message.id : `anon_${++state.anonSeq}`;
      state.activeStreamId = mid;
      const entry = getStream(mid);
      entry.parentToolUseId = frameParentId;
      if (modelFromStart) entry.model = modelFromStart;
      return;
    }
    const mid = state.activeStreamId ?? `anon_${++state.anonSeq}`;
    const entry = getStream(mid);
    if (frameParentId && !entry.parentToolUseId) entry.parentToolUseId = frameParentId;

    switch (ev.type) {
      case 'content_block_start': {
        const idx = Number.isInteger(ev.index) ? ev.index : entry.blocks.size;
        entry.blocks.set(idx, blockFromContentBlock(ev.content_block ?? {}));
        break;
      }
      case 'content_block_delta': {
        const idx = Number.isInteger(ev.index) ? ev.index : null;
        if (idx === null) break;
        const block = entry.blocks.get(idx);
        if (block) applyStreamDelta(block, ev.delta);
        break;
      }
      case 'content_block_stop': {
        const idx = Number.isInteger(ev.index) ? ev.index : null;
        if (idx === null) break;
        const block = entry.blocks.get(idx);
        if (block) block.stopped = true;
        if (block && !entry.emitted.has(idx)) {
          emitBlock(entry, mid, idx, streamBlockToFinal(block), {
            source: 'stream',
            parentId: entry.parentToolUseId ?? null,
          });
          entry.emitted.add(idx);
        }
        break;
      }
      case 'message_stop':
      case 'message_delta':
      default:
        break;
    }
  }

  function handleAssistantFrame(msg) {
    const message = msg.message && typeof msg.message === 'object' ? msg.message : {};
    const frameParentId = normalizeParentId(msg.parent_tool_use_id);
    const mid =
      typeof message.id === 'string' && message.id ? message.id : `assistant_${++state.anonSeq}`;
    const entry = getStream(mid);
    if (frameParentId && !entry.parentToolUseId) entry.parentToolUseId = frameParentId;
    if (typeof message.model === 'string' && message.model) {
      entry.model = message.model;
      if (!state.model) state.model = message.model;
    }
    const blocks = Array.isArray(message.content) ? message.content : [];
    for (const block of blocks) {
      if (!block || typeof block !== 'object') continue;
      let idx = null;
      if (block.type === 'tool_use' && typeof block.id === 'string' && block.id) {
        for (const [i, b] of entry.blocks) {
          if (b.type === 'tool_use' && b.id === block.id) {
            idx = i;
            break;
          }
        }
      }
      if (idx === null) {
        let candidate = entry.nextAssistantIndex;
        const streamBlock = entry.blocks.get(candidate);
        if (streamBlock && streamBlock.type !== block.type) {
          const match = [...entry.blocks.keys()]
            .sort((a, b) => a - b)
            .find((i) => i >= candidate && entry.blocks.get(i).type === block.type && !entry.assistantAssigned.has(i));
          if (match !== undefined) candidate = match;
        }
        idx = candidate;
      }
      entry.assistantAssigned.add(idx);
      entry.nextAssistantIndex = Math.max(entry.nextAssistantIndex, idx + 1);
      if (entry.emitted.has(idx)) continue; // already emitted via stream/stop — never duplicate
      emitBlock(entry, mid, idx, block, { source: 'assistant', parentId: entry.parentToolUseId ?? null });
      entry.emitted.add(idx);
    }
  }

  function handleToolResult(block, parentId = null) {
    const parent = normalizeParentId(parentId);
    const toolUseId = typeof block.tool_use_id === 'string' ? block.tool_use_id : null;
    const pending = toolUseId ? state.pendingTools.get(toolUseId) : null;
    if (toolUseId) state.pendingTools.delete(toolUseId);
    const ok = block.is_error !== true;
    const output = extractResultText(block.content);
    const artifactName = toolUseId || `tool_${++state.toolSeq}`;

    if (pending && pending.toolClass === 'command') {
      const exitCode = parseBashExitCode(output, ok);
      const bounded = boundOutputText(output, { artifactsDir, artifactName, alwaysArtifact: true });
      const command = pending.command ?? '';
      const detail = {
        command,
        exitCode,
        ok,
        output: bounded.text,
        sha256: bounded.sha256,
        toolUseId,
      };
      if (bounded.truncated) detail.truncated = bounded.truncated;
      if (bounded.artifact) detail.artifact = bounded.artifact;
      if (pending.description) detail.description = pending.description;
      emitActivity('command', shorten(command || pending.name || 'command', 240), detail, {
        parentToolUseId: parent,
        toolUseId,
      });
      return;
    }

    const name = pending?.name ?? null;
    const bounded = boundOutputText(output, { artifactsDir, artifactName, alwaysArtifact: true });
    const compact = shorten(bounded.text, 500);
    const detail = {
      name,
      ok,
      outputSummary: bounded.text,
      sha256: bounded.sha256,
      toolUseId,
    };
    if (bounded.truncated) detail.truncated = bounded.truncated;
    if (bounded.artifact) detail.artifact = bounded.artifact;
    emitActivity(
      'tool_result',
      shorten(`${name ?? 'tool'} ${ok ? 'ok' : 'error'}${compact ? `: ${compact}` : ''}`, 240),
      detail,
      { parentToolUseId: parent, toolUseId },
    );
  }

  function handleUserFrame(msg) {
    if (msg.isReplay === true) return;
    const frameParentId = normalizeParentId(msg.parent_tool_use_id);
    const content = msg.message?.content;
    if (typeof content === 'string') return; // user prompt echo: not agent activity
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (!block || typeof block !== 'object' || block.type !== 'tool_result') continue;
      handleToolResult(block, frameParentId);
    }
  }

  function handleResult(msg) {
    const subtype = typeof msg.subtype === 'string' ? msg.subtype : null;
    const isError = msg.is_error === true || (subtype !== null && subtype !== 'success');
    const errors = Array.isArray(msg.errors) ? msg.errors.filter((x) => typeof x === 'string') : [];
    const rawFinal =
      typeof msg.result === 'string'
        ? msg.result
        : errors.length > 0
          ? errors.join('\n')
          : null;
    const bounded =
      rawFinal !== null
        ? boundOutputText(rawFinal, { artifactsDir, artifactName: 'final_text', headOnly: true })
        : null;
    const usage = msg.usage && typeof msg.usage === 'object' ? msg.usage : null;
    const info = {
      subtype,
      isError,
      finalText: bounded ? bounded.text : null,
      finalTextSha256: bounded ? bounded.sha256 : null,
      finalTextTruncated: bounded ? bounded.truncated ?? null : null,
      finalTextArtifact: bounded ? bounded.artifact ?? null : null,
      usage,
      totalCostUsd: typeof msg.total_cost_usd === 'number' ? msg.total_cost_usd : null,
      durationMs: typeof msg.duration_ms === 'number' ? msg.duration_ms : null,
      numTurns: typeof msg.num_turns === 'number' ? msg.num_turns : null,
      permissionDenials: Array.isArray(msg.permission_denials) ? msg.permission_denials : [],
      errors,
      sessionId: typeof msg.session_id === 'string' ? msg.session_id : state.sessionId,
    };
    state.result = info;
    if (typeof msg.session_id === 'string' && msg.session_id) state.sessionId = msg.session_id;

    const detail = {
      subtype,
      isError,
      finalText: info.finalText,
      usage: info.usage,
      totalCostUsd: info.totalCostUsd,
      durationMs: info.durationMs,
      numTurns: info.numTurns,
      permissionDenials: info.permissionDenials,
    };
    if (info.finalTextSha256) detail.finalTextSha256 = info.finalTextSha256;
    if (info.errors.length > 0) detail.errors = info.errors;
    if (info.finalTextTruncated) detail.truncated = info.finalTextTruncated;
    if (info.finalTextArtifact) detail.artifact = info.finalTextArtifact;
    emitActivity('status', `result: ${subtype ?? 'unknown'}${isError ? ' (error)' : ''}`, detail);
  }

  function handleMessage(msg) {
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;
    if (msg.isReplay === true) return;
    switch (msg.type) {
      case 'system':
        if (msg.subtype === 'init') {
          state.init = {
            cwd: typeof msg.cwd === 'string' ? msg.cwd : null,
            permissionMode: typeof msg.permissionMode === 'string' ? msg.permissionMode : null,
            claudeCodeVersion: typeof msg.claude_code_version === 'string' ? msg.claude_code_version : null,
            tools: Array.isArray(msg.tools) ? msg.tools.filter((t) => typeof t === 'string') : [],
          };
          noteSession(msg.session_id, msg.model);
        }
        return;
      case 'stream_event':
        handleStreamEvent(msg);
        return;
      case 'assistant':
        noteSession(msg.session_id, msg.message?.model);
        handleAssistantFrame(msg);
        return;
      case 'user':
        noteSession(msg.session_id, null);
        handleUserFrame(msg);
        return;
      case 'result':
        noteSession(msg.session_id, null);
        handleResult(msg);
        return;
      default:
        return;
    }
  }

  /** Emit activities for stream blocks that never got a complete frame (e.g. cancel). */
  function flush() {
    for (const [mid, entry] of state.streams) {
      const indices = [...entry.blocks.keys()].sort((a, b) => a - b);
      for (const idx of indices) {
        if (entry.emitted.has(idx)) continue;
        const block = entry.blocks.get(idx);
        emitBlock(entry, mid, idx, streamBlockToFinal(block), {
          source: 'flush',
          parentId: entry.parentToolUseId ?? null,
        });
        entry.emitted.add(idx);
      }
    }
  }

  function summary() {
    return {
      sessionId: state.sessionId,
      model: state.model,
      init: state.init,
      result: state.result,
      sessionEmitted: state.sessionEmitted,
      pendingToolCount: state.pendingTools.size,
    };
  }

  function emitActivityExternal(payload) {
    if (!payload || typeof payload !== 'object' || typeof payload.kind !== 'string') return;
    onEvent({ type: 'agent.activity', payload });
  }

  return { handle: handleMessage, handleMessage, flush, summary, emitActivity: emitActivityExternal };
}

// ---------------------------------------------------------------------------
// query() session runner
// ---------------------------------------------------------------------------

/**
 * Writable prompt queue for one query() session (S7).
 *
 * The first prompt is the turn's `goal`; `push(text)` appends a further
 * SDKUserMessage while the same query() is still running. The SDK pulls
 * messages lazily from the async iterable as it writes them to the CLI stdin,
 * so `onQueued` fires when the message is accepted and `onDelivered` when the
 * iterator actually hands it to the SDK. `cancelPending()` removes messages
 * that were never taken and notifies `onCancelled`. `close()` ends the stream
 * (after the current result and no pending messages) so query() terminates.
 *
 * No `priority` is set on appended messages: the CLI consumes them at the next
 * model/tool gap without interrupting the current turn (never `priority:'now'`).
 */
export function createPromptQueue(goal, { onQueued, onDelivered, onCancelled } = {}) {
  let closed = false;
  let waiter = null;
  let deliveredCount = 0;
  let seq = 0;
  const pending = [];

  function userMessage(text) {
    return {
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text }] },
      parent_tool_use_id: null,
      uuid: crypto.randomUUID(),
    };
  }

  const goalMessage = userMessage(goal);

  function wake() {
    if (waiter) {
      const resolve = waiter;
      waiter = null;
      resolve();
    }
  }

  function notify(fn, item) {
    if (typeof fn !== 'function') return;
    try {
      fn(item);
    } catch {
      /* observer errors never break the prompt stream */
    }
  }

  async function* iterate() {
    yield goalMessage;
    for (;;) {
      if (pending.length > 0) {
        const item = pending.shift();
        deliveredCount += 1;
        notify(onDelivered, item);
        yield item.message;
        continue;
      }
      if (closed) return;
      await new Promise((resolve) => {
        waiter = resolve;
      });
    }
  }

  function push(text) {
    if (closed) return null;
    if (typeof text !== 'string' || text.trim() === '') return null;
    seq += 1;
    const messageId = `umsg_${String(seq).padStart(4, '0')}_${crypto.randomBytes(4).toString('hex')}`;
    const item = { messageId, text, message: userMessage(text) };
    pending.push(item);
    notify(onQueued, item);
    wake();
    return messageId;
  }

  function close() {
    if (closed) return;
    closed = true;
    wake();
  }

  function cancelPending() {
    if (pending.length === 0) return [];
    const items = pending.splice(0);
    for (const item of items) notify(onCancelled, item);
    wake();
    return items.map((item) => item.messageId);
  }

  return {
    iterable: iterate(),
    push,
    close,
    cancelPending,
    get pendingCount() {
      return pending.length;
    },
    get deliveredCount() {
      return deliveredCount;
    },
    get closed() {
      return closed;
    },
  };
}

/**
 * Run one Claude session through the Agent SDK query().
 *
 * @param {object} opts
 * @param {string} opts.goal
 * @param {string} opts.cwd
 * @param {'default'|'read-only'|'full-access'|string} [opts.permission]
 * @param {string|null} [opts.sessionId]  LOOM-generated UUID for a new session
 * @param {string|null} [opts.resume]     previous session id to resume (never --continue)
 * @param {string} [opts.model]
 * @param {AbortSignal} [opts.signal]
 * @param {(event: object) => void} [opts.onEvent]
 * @param {(info: {pid: number|null, command: string, args: string[], entry: object}) => void} [opts.onSpawn]
 * @param {(control: {pushMessage:(text:string)=>string|null, cancelPending:()=>string[], closeInput:()=>void}) => void} [opts.onControl]
 * @param {string|null} [opts.artifactsDir]
 * @param {object} [opts.deps]  test seams: { query, spawnClaude, killTree, entry, env, exitWaitMs }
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
  onControl = null,
  artifactsDir = null,
  deps = {},
} = {}) {
  if (typeof goal !== 'string' || goal.trim() === '') throw new TypeError('runSession requires a non-empty goal');
  if (typeof cwd !== 'string' || cwd.trim() === '') throw new TypeError('runSession requires a cwd');
  if (typeof onEvent !== 'function') throw new TypeError('runSession requires onEvent');
  const permCfg = sdkPermissionConfig(permission);

  const queryFn = typeof deps.query === 'function' ? deps.query : sdkQuery;
  const spawnFn = typeof deps.spawnClaude === 'function' ? deps.spawnClaude : spawnClaude;
  const killTreeFn = typeof deps.killTree === 'function' ? deps.killTree : killProcessTree;
  const exitWaitMs = typeof deps.exitWaitMs === 'number' ? deps.exitWaitMs : 3000;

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
    sessionId: resume || sessionId || null,
    model: model ?? null,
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
    entry = resolveClaudeEntry({ env });
  }
  if (!entry) {
    return {
      ...base,
      status: 'failed',
      errorKind: 'SPAWN_FAILED',
      error:
        'claude executable not found on PATH or known install locations (claude.cmd alone is not spawnable; set LOOM_CLAUDE_BIN to the real claude.exe/cli.js)',
    };
  }

  const normalizer = createEventNormalizer({ onEvent, artifactsDir, sessionId: resume || sessionId || null });
  const stderrHandler = createStderrHandler({ onEvent });
  const permissionHandler = permCfg.useCanUseTool
    ? (permission === 'read-only' ? createReadOnlyPermissionHandler : createPermissionHandler)({
        onActivity: (payload) => normalizer.emitActivity(payload),
      })
    : null;

  const emitUserMessage = (item, status) => {
    try {
      onEvent({
        type: 'user.message',
        payload: { messageId: item.messageId, text: item.text, status },
      });
    } catch {
      /* user message events are best effort; never break the session */
    }
  };
  const promptQueue = createPromptQueue(goal, {
    onQueued: (item) => emitUserMessage(item, 'queued'),
    onDelivered: (item) => emitUserMessage(item, 'delivered'),
    onCancelled: (item) => emitUserMessage(item, 'cancelled'),
  });
  const control = {
    pushMessage: (text) => promptQueue.push(text),
    cancelPending: () => promptQueue.cancelPending(),
    closeInput: () => promptQueue.close(),
  };
  if (typeof onControl === 'function') {
    try {
      onControl(control);
    } catch {
      /* observer errors never break the session */
    }
  }

  const abortController = new AbortController();
  let cancelled = false;
  let queryObj = null;
  let childPid = null;
  let childExit = null;
  let sawChild = false;
  let childExitPromise = null;

  const onAbort = () => {
    if (cancelled) return;
    cancelled = true;
    // Undelivered queued messages are cancelled (delivered ones stay delivered).
    try {
      promptQueue.cancelPending();
    } catch {
      /* best effort */
    }
    try {
      promptQueue.close();
    } catch {
      /* best effort */
    }
    // 1) graceful interrupt if the SDK exposes it, 2) abort the query controller,
    // 3) hard-kill the process tree (Windows taskkill /T /F, POSIX process group).
    try {
      if (queryObj && typeof queryObj.interrupt === 'function') {
        const maybe = queryObj.interrupt();
        if (maybe && typeof maybe.catch === 'function') maybe.catch(() => {});
      }
    } catch {
      /* ignore interrupt failures; abort + kill follow */
    }
    try {
      abortController.abort();
    } catch {
      /* ignore */
    }
    if (childPid !== null) {
      try {
        killTreeFn(childPid);
      } catch {
        /* best effort */
      }
    }
  };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  const spawnClaudeCodeProcess = (spawnOptions = {}) => {
    const child = spawnFn({ ...spawnOptions }, { entry });
    sawChild = true;
    if (child && typeof child.pid === 'number') childPid = child.pid;
    if (child && typeof child.once === 'function' && !childExitPromise) {
      childExitPromise = new Promise((resolve) => {
        child.once('exit', (code, sig) => {
          childExit = { code: typeof code === 'number' ? code : null, signal: typeof sig === 'string' ? sig : null };
          resolve(childExit);
        });
      });
    } else {
      childExitPromise = Promise.resolve(null);
    }
    if (typeof onSpawn === 'function') {
      try {
        onSpawn({
          pid: childPid,
          command: entry.command,
          args: [...(entry.prefixArgs ?? []), ...(Array.isArray(spawnOptions.args) ? spawnOptions.args : [])],
          entry,
        });
      } catch {
        /* observer errors never break the session */
      }
    }
    return child;
  };

  const queryOptions = {
    cwd,
    abortController,
    pathToClaudeCodeExecutable: entry.kind === 'node-bin' ? entry.prefixArgs[0] : entry.command,
    spawnClaudeCodeProcess,
    includePartialMessages: true,
    permissionMode: permCfg.permissionMode,
    stderr: (chunk) => stderrHandler.feed(chunk),
  };
  if (permCfg.allowDangerouslySkipPermissions) queryOptions.allowDangerouslySkipPermissions = true;
  if (permissionHandler) queryOptions.canUseTool = permissionHandler;
  if (typeof model === 'string' && model.trim() !== '') queryOptions.model = model.trim();
  if (resume) queryOptions.resume = resume;
  else if (sessionId) queryOptions.sessionId = sessionId;

  let queryError = null;
  let queryErrorKind = null;
  try {
    // Same query() stays open while the prompt iterable is open: appended
    // messages are pulled by the SDK and consumed within this run.
    const q = queryFn({ prompt: promptQueue.iterable, options: queryOptions });
    queryObj = q;
    if (cancelled) onAbort();
    for await (const msg of q) {
      try {
        normalizer.handle(msg);
      } catch (err) {
        queryError = queryError ?? `normalizer error: ${err?.message ?? String(err)}`;
        queryErrorKind = queryErrorKind ?? 'ADAPTER_ERROR';
      }
      if (msg && msg.type === 'result') {
        // Stop the input stream once a result arrived and nothing is pending:
        // query() then ends. A message already delivered to the SDK may be
        // folded into this same turn (one result, num_turns incremented) or
        // produce the next turn; either way an empty pending queue lets the
        // query finish. If messages are still pending, the same query keeps
        // running and processes them.
        if (promptQueue.pendingCount === 0) {
          promptQueue.close();
        }
      }
    }
  } catch (err) {
    if (cancelled || signal?.aborted) {
      cancelled = true;
    } else {
      queryError = err?.message ?? String(err);
      queryErrorKind = sawChild ? 'ADAPTER_ERROR' : 'SPAWN_FAILED';
    }
  } finally {
    try {
      promptQueue.cancelPending();
    } catch {
      /* best effort */
    }
    try {
      promptQueue.close();
    } catch {
      /* best effort */
    }
    try {
      normalizer.flush();
    } catch {
      /* flush is best effort */
    }
    try {
      stderrHandler.flush();
    } catch {
      /* ignore */
    }
    if (signal) signal.removeEventListener('abort', onAbort);
    try {
      if (queryObj && typeof queryObj.close === 'function') queryObj.close();
    } catch {
      /* ignore */
    }
  }

  if (childExitPromise) {
    await Promise.race([
      childExitPromise,
      new Promise((resolve) => {
        const timer = setTimeout(resolve, exitWaitMs);
        timer.unref?.();
      }),
    ]);
  }

  const snapshot = normalizer.summary();
  const resultInfo = snapshot.result;
  const exitCode =
    childExit && typeof childExit.code === 'number'
      ? childExit.code
      : resultInfo && !resultInfo.isError
        ? 0
        : null;
  const nativeSessionId = resultInfo?.sessionId ?? snapshot.sessionId ?? resume ?? sessionId ?? null;
  const providerHandle = {
    type: 'claude-agent-sdk',
    sdkVersion: SDK_VERSION,
    nativeSessionId,
    pid: childPid,
  };
  const common = {
    ...base,
    spawned: sawChild,
    pid: childPid,
    sessionId: nativeSessionId ?? base.sessionId,
    model: snapshot.model ?? model ?? null,
    usage: resultInfo?.usage ?? null,
    totalCostUsd: resultInfo?.totalCostUsd ?? null,
    durationMs: resultInfo?.durationMs ?? null,
    numTurns: resultInfo?.numTurns ?? null,
    permissionDenials: resultInfo?.permissionDenials ?? [],
    errors: resultInfo?.errors ?? [],
    providerHandle,
    exitCode,
  };

  if (cancelled || signal?.aborted) {
    return {
      ...common,
      status: 'cancelled',
      isError: false,
      subtype: 'cancelled',
      finalText: resultInfo?.finalText ?? null,
      error: null,
      errorKind: null,
    };
  }
  if (queryError) {
    return {
      ...common,
      status: 'failed',
      isError: true,
      subtype: resultInfo?.subtype ?? null,
      finalText: resultInfo?.finalText ?? null,
      error: queryError,
      errorKind: queryErrorKind ?? (sawChild ? 'ADAPTER_ERROR' : 'SPAWN_FAILED'),
    };
  }
  if (!resultInfo) {
    const noResultError = sawChild
      ? exitCode !== null && exitCode !== 0
        ? `claude exited with code ${exitCode} without a result message`
        : 'claude process ended without a result message'
      : 'claude process did not start';
    return {
      ...common,
      status: 'failed',
      isError: false,
      error: noResultError,
      errorKind: sawChild ? null : 'SPAWN_FAILED',
    };
  }
  if (resultInfo.isError) {
    return {
      ...common,
      status: 'failed',
      isError: true,
      subtype: resultInfo.subtype,
      finalText: resultInfo.finalText,
      error:
        resultInfo.errors[0] ??
        (resultInfo.finalText && resultInfo.finalText.trim() !== '' ? resultInfo.finalText : `agent result: ${resultInfo.subtype ?? 'error'}`),
      errorKind: null,
    };
  }
  return {
    ...common,
    status: 'completed',
    isError: false,
    subtype: resultInfo.subtype,
    finalText: resultInfo.finalText ?? '',
    error: null,
    errorKind: null,
  };
}

export default {
  id,
  displayName,
  implementation,
  sdkVersion: SDK_VERSION,
  capabilities,
  permissionProfiles,
  detect,
  runSession,
  sdkPermissionConfig,
  createPermissionHandler,
  createReadOnlyPermissionHandler,
  listModels,
  resetModelsCache,
  normalizeModels,
  FALLBACK_MODELS,
  READ_ONLY_TOOLS,
  createEventNormalizer,
  createStderrHandler,
  boundOutputText,
};
