/**
 * Session transcript export / preview (issue #8 slice 2).
 *
 * Pure, read-only projection of ONE session (all its turns/runs) into:
 *   - a normalized record stream: meta + session + per-turn record + event
 *     records in original seq order (`loom-transcript/1`, schemaVersion 1);
 *   - a self-contained HTML preview (inline CSS, no scripts, no external
 *     resources, every piece of content HTML-escaped; Markdown rendered with
 *     the shared escape-by-construction `src/web/public/markdown.js`);
 *   - a nested JSON object (`{ meta, session, turns }`) for tests/tools.
 *
 * Sources (read-only; never written):
 *   <dataDir>/sessions.json                    session metadata
 *   <dataDir>/runs/<runId>/events.jsonl        recorded events (seq order)
 *   <dataDir>/runs/<runId>/meta.json           run metadata (best effort)
 *   <dataDir>/runs/<runId>/actions.jsonl       post-terminal actions (summary)
 *   <dataDir>/projects.json (via caller)       project display name
 * Artifacts (`runs/<runId>/artifacts/*`) and `workspace.patch` are NEVER read
 * or embedded: only their relative names / sha256 are referenced.
 *
 * Honest boundary (printed in both formats): the transcript is the RECORDED
 * session, not the model's full context. System prompt, injected skills/MCP
 * tool definitions, compaction summaries and hidden reasoning the agent does
 * not emit are not exposed by the agent CLIs and are not in the transcript.
 *
 * Native agent session logs (Claude Code / Codex raw session files) are NOT
 * located or attached in v0 (design D13); `includesNativeLogs` stays false.
 */

import fs from 'node:fs';
import path from 'node:path';
import { readEvents } from './events.js';
import { replayEvents } from './replay.js';
import { readActions, runDirFor } from './actions.js';
import { getSession } from './sessions.js';
import { renderMarkdown, escapeHtml } from './web/public/markdown.js';

export const TRANSCRIPT_SCHEMA_VERSION = 1;
export const TRANSCRIPT_SPEC = 'loom-transcript/1';
export const DEFAULT_MAX_EXPORT_BYTES = 20 * 1024 * 1024; // 20 MiB of JSONL record bytes
export const MIN_MAX_BYTES = 1024;
export const MAX_RECORD_OUTPUT_BYTES = 32 * 1024; // per-record tool/command/user text cap
export const MAX_RAW_PAYLOAD_BYTES = 8 * 1024;

export const RECORDED_SESSION_NOTE =
  "Recorded session events only. This is not the model's full context: system prompt, injected skills/MCP and compaction summaries are not exposed by the agent.";
export const SENSITIVE_WARNING =
  'Heads up: transcripts record prompts, file paths, command output, environment values and anything the agent printed. They may contain secrets or personal data. Review before sharing.';
export const REDACTION_NOTE = 'Best-effort only — patterns can miss secrets. Check the file before sharing.';
export const NATIVE_LOGS_NOTE =
  "Native logs aren't available for this agent yet. Raw Claude Code / Codex session log files are not located or attached.";
export const TRUNCATION_NOTE = (limitBytes) =>
  `Export truncated: reached the ${limitBytes} byte limit; remaining turns/events were omitted.`;

/* --------------------------------------------------------------------------
 * Formatting helpers
 * ------------------------------------------------------------------------ */

export function transcriptStatusLabel(status) {
  switch (status) {
    case 'succeeded':
      return 'Completed';
    case 'failed':
      return 'Failed';
    case 'cancelled':
      return 'Stopped';
    case 'incomplete':
      return 'Incomplete';
    case 'budget_exceeded':
      return 'Incomplete';
    case 'missing':
      return 'Missing';
    case 'running':
      return 'Running';
    case 'queued':
      return 'Queued';
    case 'idle':
      return 'Not started';
    default:
      return 'Incomplete';
  }
}

function statusTone(status) {
  if (status === 'succeeded') return 'ok';
  if (status === 'failed' || status === 'missing') return 'err';
  if (status === 'cancelled') return 'muted';
  if (status === 'running' || status === 'queued') return 'active';
  return 'warn';
}

/** `<1,000` exact; `1,000–999,999` as x.xk; `>=1,000,000` as x.xxM. */
export function formatTokenCount(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
  const v = Math.max(0, n);
  if (v < 1000) return String(Math.round(v));
  if (v < 1_000_000) return `${(v / 1000).toFixed(1)}k`;
  return `${(v / 1_000_000).toFixed(2)}M`;
}

/** `≈ 42k tokens in context (estimate)` — always with ≈ and (estimate). */
export function formatContextEstimate(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  return `≈ ${formatTokenCount(n)} tokens in context (estimate)`;
}

export function formatElapsedMs(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 3600) return `${Math.floor(totalSec / 60)}m ${totalSec % 60}s`;
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  return `${h}h ${m}m`;
}

function isoOrNull(value) {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function strOrNull(value) {
  return typeof value === 'string' ? value : null;
}

/* --------------------------------------------------------------------------
 * Redaction (best-effort heuristics — documented as incomplete)
 * ------------------------------------------------------------------------ */

/**
 * Linear long-token check. Given a maximal run of `[A-Za-z0-9_-]` characters,
 * return the `[start, end)` core range to redact, or null when the run is not
 * a long token.
 *
 * The original lookahead regex `\b(?=[...]{40,}\b)(?=[...]*[0-9])(?=[...]*[A-Za-z])[...]{40,}\b`
 * behaved quadratically on long runs. Its semantics are preserved exactly:
 * `-` is a non-word character, so `\b` never includes leading/trailing `-`
 * (they are kept), while every character in the core counts toward length.
 * The core is redacted iff it is >= 40 chars and contains both a letter and a
 * digit. One O(len) pass over the core.
 */
function longTokenCore(run) {
  let start = 0;
  let end = run.length;
  while (start < end && run[start] === '-') start += 1;
  while (end > start && run[end - 1] === '-') end -= 1;
  if (end - start < 40) return null;
  let hasLetter = false;
  let hasDigit = false;
  for (let i = start; i < end; i += 1) {
    const code = run.charCodeAt(i);
    if (code >= 48 && code <= 57) hasDigit = true;
    else if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) hasLetter = true;
    if (hasLetter && hasDigit) return { start, end };
  }
  return null;
}

const URL_USER_STOP = /[\s/:@]/;
const URL_PASS_STOP = /[\s/@]/;

function isSchemeChar(code) {
  return (
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    (code >= 48 && code <= 57) || // 0-9
    code === 43 || // +
    code === 46 || // .
    code === 45 // -
  );
}

function isAsciiLetter(code) {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

/**
 * Linear equivalent of `/([a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:)([^\s/@]+)(@)/gi`:
 * find each `://` separator, locate the scheme run before it, then parse
 * `user:pass@` after it. Keeps the exact groups (`$1` → `$1[REDACTED]@`).
 */
function redactUrlCredentials(text) {
  const parts = [];
  let count = 0;
  let searchFrom = 0;
  let lastCopied = 0;
  for (;;) {
    const sep = text.indexOf('://', searchFrom);
    if (sep === -1) break;
    let runStart = sep;
    while (runStart > 0 && isSchemeChar(text.charCodeAt(runStart - 1))) runStart -= 1;
    let schemeStart = -1;
    for (let i = runStart; i < sep; i += 1) {
      if (isAsciiLetter(text.charCodeAt(i))) {
        schemeStart = i;
        break;
      }
    }
    let colonAfterUser = -1;
    let matchEnd = -1;
    if (schemeStart !== -1) {
      let p = sep + 3;
      const userStart = p;
      while (p < text.length && !URL_USER_STOP.test(text[p])) p += 1;
      if (p > userStart && text[p] === ':') {
        colonAfterUser = p;
        let q = p + 1;
        const passStart = q;
        while (q < text.length && !URL_PASS_STOP.test(text[q])) q += 1;
        if (q > passStart && text[q] === '@') matchEnd = q + 1;
      }
    }
    if (matchEnd !== -1) {
      parts.push(text.slice(lastCopied, colonAfterUser + 1), '[REDACTED]@');
      count += 1;
      lastCopied = matchEnd;
      searchFrom = matchEnd;
    } else {
      searchFrom = sep + 1;
    }
  }
  if (count === 0) return { text, count: 0 };
  parts.push(text.slice(lastCopied));
  return { text: parts.join(''), count };
}

const REDACTION_RULES = [
  {
    name: 'pem-private-key',
    re: /(-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----)[\s\S]*?(-----END [A-Z0-9 ]*PRIVATE KEY-----)/g,
    replacement: '$1\n[REDACTED]\n$2',
  },
  {
    // Credentials in URLs: scheme://user:password@host → scheme://user:[REDACTED]@host.
    // Linear implementation (the regex `[a-z][a-z0-9+.-]*:\/\/` backtracks
    // quadratically on long letter runs, e.g. 32k base64-like text).
    name: 'url-credentials',
    re: null,
    replacement: '[REDACTED]',
    apply: redactUrlCredentials,
  },
  {
    name: 'authorization-header',
    re: /\b(Authorization\s*[:=]\s*["']?\s*(?:Bearer|Basic|Token)\s+)(?!\[REDACTED\])([^\s"']+)/gi,
    replacement: '$1[REDACTED]',
  },
  {
    name: 'bearer-token',
    re: /\b(Bearer\s+)(?!\[REDACTED\])([A-Za-z0-9._~+/=-]{8,})/gi,
    replacement: '$1[REDACTED]',
  },
  {
    // Uppercase environment-style keys (ANTHROPIC_AUTH_TOKEN=..., OPENAI_API_KEY=...).
    // Ends with a sensitive suffix, so MAX_TOKENS / TOKEN_COUNT are not matched.
    name: 'env-assignment',
    re: /\b((?:[A-Z][A-Z0-9_]*_)?(?:AUTH_TOKEN|ACCESS_TOKEN|API_KEY|APIKEY|ACCESS_KEY|SECRET_KEY|PRIVATE_KEY|CLIENT_SECRET|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIALS?))(["']?\s*[:=]\s*["']?)(?!\[REDACTED\])([^\s"'`,;\]}]+)/g,
    replacement: '$1$2[REDACTED]',
  },
  {
    // Lowercase / JSON keys: password=..., "token": "...", api_key: ...
    // Word boundaries keep inputTokens / maxTokens / tokenCount untouched.
    name: 'key-assignment',
    re: /\b(password|passwd|secret|client_secret|api_key|apikey|api-key|access_token|auth_token|token|private_key|credentials)(["']?\s*[:=]\s*["']?)(?!\[REDACTED\])([^\s"'`,;\]}]+)/gi,
    replacement: '$1$2[REDACTED]',
  },
  {
    name: 'provider-keys',
    re: /\b(?:sk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}|glpat-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{30,})\b/g,
    replacement: '[REDACTED]',
  },
  {
    name: 'jwt',
    re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replacement: '[REDACTED]',
  },
  {
    // Long random-looking token strings: >= 40 chars of [A-Za-z0-9_-] containing
    // both letters and digits. UUIDs (36 chars) and 64-hex digests in content
    // fields match; short words, paths, URLs and token counters do not.
    //
    // Linear scan: `re` finds maximal token-character runs in one pass (no
    // lookaheads / backtracking); `findCore` checks each run in O(len).
    name: 'long-token',
    re: /[A-Za-z0-9_-]{40,}/g,
    replacement: '[REDACTED]',
    linear: true,
    findCore: longTokenCore,
  },
];

/** Mask common secrets in one string. Returns `{ text, count }`. Heuristic only. */
export function redactText(input) {
  let text = String(input ?? '');
  let count = 0;
  for (const rule of REDACTION_RULES) {
    if (typeof rule.apply === 'function') {
      const res = rule.apply(text);
      text = res.text;
      count += res.count;
      continue;
    }
    if (rule.linear) {
      text = text.replace(rule.re, (match) => {
        const core = rule.findCore(match);
        if (!core) return match;
        count += 1;
        return `${match.slice(0, core.start)}${rule.replacement}${match.slice(core.end)}`;
      });
      continue;
    }
    text = text.replace(rule.re, (...args) => {
      count += 1;
      return rule.replacement.replace(/\$(\d)/g, (_, d) => {
        const idx = Number(d);
        // For replace callbacks args = [match, p1, p2, ..., offset, string]
        const value = args[idx];
        return value === undefined ? '' : String(value);
      });
    });
  }
  return { text, count };
}

// Keys whose string values are structural identifiers / timestamps / hashes /
// paths and are NOT rewritten by redaction (documented limitation).
const STRUCTURAL_KEYS = new Set([
  'kind',
  'schemaVersion',
  'spec',
  'redaction',
  'includesNativeLogs',
  'truncated',
  'truncation',
  'sessionId',
  'projectId',
  'runId',
  'parentRunId',
  'resumeOf',
  'messageId',
  'toolUseId',
  'parentToolUseId',
  'claudeSessionId',
  'threadId',
  'createdAt',
  'updatedAt',
  'queuedAt',
  'startedAt',
  'endedAt',
  'ts',
  'exportedAt',
  'patchSha256',
  'sha256',
  'sha256Before',
  'sha256After',
  'headBefore',
  'headAfter',
  'baselineHead',
  'artifact',
  'path',
  'paths',
  'dir',
  'model',
  'permission',
  'change',
  'category',
  'type',
  'status',
  'statusLabel',
  'subtype',
  'stream',
  'itemType',
  'tool',
  'toolClass',
  'name',
  'id',
  'version',
  'agent',
  'projectName',
  'displayName',
  'note',
  'warning',
  'nativeLogs',
  'actions',
  'actor',
]);

/**
 * Recursively redact string values of a transcript data structure, skipping
 * structural identifier keys. Returns `{ value, count }`. Input is untouched.
 */
export function redactTranscriptData(input) {
  let count = 0;
  const walk = (val, key, depth) => {
    if (typeof val === 'string') {
      if (key !== null && STRUCTURAL_KEYS.has(key)) return val;
      const res = redactText(val);
      count += res.count;
      return res.text;
    }
    if (Array.isArray(val)) {
      if (depth > 64) return val;
      return val.map((item) => walk(item, key, depth + 1));
    }
    if (val && typeof val === 'object') {
      if (depth > 64) return val;
      const out = {};
      for (const [k, v] of Object.entries(val)) out[k] = walk(v, k, depth + 1);
      return out;
    }
    return val;
  };
  const value = walk(input, null, 0);
  return { value, count };
}

/* --------------------------------------------------------------------------
 * Normalization helpers
 * ------------------------------------------------------------------------ */

function utf8Head(buf, maxBytes) {
  if (buf.length <= maxBytes) return buf;
  let end = Math.max(0, maxBytes);
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
  return buf.subarray(0, end);
}

/** Bound a text field to maxBytes of UTF-8 (head only, never splits a code point). */
export function boundText(text, maxBytes = MAX_RECORD_OUTPUT_BYTES) {
  const s = typeof text === 'string' ? text : String(text ?? '');
  const buf = Buffer.from(s, 'utf8');
  if (buf.length <= maxBytes) return { text: s, omittedBytes: 0 };
  const head = utf8Head(buf, maxBytes);
  return { text: head.toString('utf8'), omittedBytes: buf.length - head.length };
}

function boundOutputText(text, { maxBytes = MAX_RECORD_OUTPUT_BYTES, upstreamTruncated = null, artifact = null } = {}) {
  const bound = boundText(text, maxBytes);
  let omitted = bound.omittedBytes;
  if (upstreamTruncated && typeof upstreamTruncated === 'object' && Number.isFinite(upstreamTruncated.omittedBytes)) {
    omitted += Math.max(0, upstreamTruncated.omittedBytes);
  }
  return {
    output: bound.text,
    outputOmittedBytes: omitted,
    truncated: omitted > 0 ? { omittedBytes: omitted, marker: `[truncated: ${omitted} bytes omitted]` } : null,
    artifact: typeof artifact === 'string' && artifact ? artifact : null,
  };
}

function serializeRawPayload(payload, maxBytes = MAX_RAW_PAYLOAD_BYTES) {
  let json;
  try {
    json = JSON.stringify(payload ?? {});
  } catch {
    json = String(payload);
  }
  if (typeof json !== 'string') json = String(json);
  const bound = boundText(json, maxBytes);
  const out = { raw: bound.text };
  if (bound.omittedBytes > 0) {
    out.rawTruncatedBytes = bound.omittedBytes;
    out.raw = `${bound.text}\n[truncated: ${bound.omittedBytes} bytes omitted]`;
  }
  return out;
}

/**
 * Normalize usage shapes from Claude (raw SDK: input_tokens / output_tokens /
 * cache_read_input_tokens / cache_creation_input_tokens) and Codex
 * (normalized: input_tokens / output_tokens / total_tokens / cached_input_tokens).
 */
export function normalizeUsage(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const pick = (...keys) => {
    for (const key of keys) {
      if (typeof raw[key] === 'number' && Number.isFinite(raw[key])) return raw[key];
    }
    return undefined;
  };
  const input = pick('inputTokens', 'input_tokens');
  const output = pick('outputTokens', 'output_tokens');
  const cacheRead = pick('cacheReadInputTokens', 'cache_read_input_tokens', 'cached_input_tokens', 'cachedInputTokens');
  const cacheCreation = pick('cacheCreationInputTokens', 'cache_creation_input_tokens', 'cacheCreationTokens');
  const totalRaw = pick('totalTokens', 'total_tokens');
  if (input === undefined && output === undefined && totalRaw === undefined && cacheRead === undefined) return null;
  const inputTokens = input ?? 0;
  const outputTokens = output ?? 0;
  const cacheReadInputTokens = cacheRead ?? 0;
  const cacheCreationInputTokens = cacheCreation ?? 0;
  const cumulativeTokens =
    totalRaw !== undefined ? totalRaw : inputTokens + outputTokens + cacheReadInputTokens + cacheCreationInputTokens;
  // Claude: context = input + cache read + cache creation of the last request.
  // Codex: input_tokens already includes cached input tokens.
  const contextEstimateTokens = totalRaw !== undefined ? inputTokens : inputTokens + cacheReadInputTokens + cacheCreationInputTokens;
  return {
    inputTokens,
    outputTokens,
    cacheReadInputTokens,
    cacheCreationInputTokens,
    totalTokens: cumulativeTokens,
    contextEstimateTokens,
  };
}

function normalizeRunError(err) {
  if (!err || typeof err !== 'object') {
    return { message: String(err ?? 'unknown error'), name: null, code: null, exitCode: null, reason: null, retryable: null };
  }
  return {
    message: typeof err.message === 'string' && err.message ? err.message : 'unknown error',
    name: typeof err.name === 'string' && err.name ? err.name : null,
    code: typeof err.code === 'string' && err.code ? err.code : null,
    exitCode: typeof err.exitCode === 'number' ? err.exitCode : null,
    reason: typeof err.reason === 'string' && err.reason ? err.reason : null,
    retryable: typeof err.retryable === 'boolean' ? err.retryable : null,
  };
}

function normalizeWorkspaceChanged(p) {
  const files = Array.isArray(p?.files)
    ? p.files.map((f) => ({
        path: typeof f?.path === 'string' ? f.path : '',
        change: f?.change === 'added' || f?.change === 'deleted' || f?.change === 'modified' ? f.change : 'modified',
        sha256Before: typeof f?.sha256Before === 'string' ? f.sha256Before : null,
        sha256After: typeof f?.sha256After === 'string' ? f.sha256After : null,
      }))
    : [];
  return {
    files,
    patchSha256: typeof p?.patchSha256 === 'string' ? p.patchSha256 : null,
    headBefore: typeof p?.headBefore === 'string' ? p.headBefore : null,
    headAfter: typeof p?.headAfter === 'string' ? p.headAfter : null,
  };
}

function makeEventBase(event, ctx, category) {
  return {
    kind: 'event',
    schemaVersion: TRANSCRIPT_SCHEMA_VERSION,
    turnIndex: ctx.turnIndex,
    runId: typeof event.runId === 'string' && event.runId ? event.runId : ctx.runId,
    seq: Number.isInteger(event.seq) ? event.seq : null,
    ts: typeof event.ts === 'string' ? event.ts : null,
    type: event.type,
    category,
  };
}

function normalizeActivityEvent(event, ctx, base) {
  const p = event.payload && typeof event.payload === 'object' ? event.payload : {};
  const kind = typeof p.kind === 'string' && p.kind ? p.kind : 'raw';
  const d = p.detail && typeof p.detail === 'object' && !Array.isArray(p.detail) ? p.detail : {};
  const parentToolUseId = typeof p.parentToolUseId === 'string' && p.parentToolUseId ? p.parentToolUseId : null;
  const toolUseId = typeof p.toolUseId === 'string' && p.toolUseId ? p.toolUseId : null;
  const link = { parentToolUseId, toolUseId, subagent: Boolean(parentToolUseId) };
  const maxBytes = ctx.maxRecordOutputBytes;

  switch (kind) {
    case 'message': {
      const bound = boundText(typeof d.text === 'string' ? d.text : typeof p.summary === 'string' ? p.summary : '', maxBytes);
      const upstream = d.truncated && typeof d.truncated === 'object' ? d.truncated : null;
      const omitted = bound.omittedBytes + (upstream && Number.isFinite(upstream.omittedBytes) ? upstream.omittedBytes : 0);
      return {
        ...base,
        category: 'assistant_message',
        activityKind: kind,
        ...link,
        text: bound.text,
        summary: strOrNull(p.summary),
        truncated: omitted > 0 ? { omittedBytes: omitted, marker: `[truncated: ${omitted} bytes omitted]` } : null,
        artifact: strOrNull(d.artifact),
        sha256: strOrNull(d.sha256),
      };
    }
    case 'thinking': {
      const bound = boundText(typeof d.text === 'string' ? d.text : typeof p.summary === 'string' ? p.summary : '', maxBytes);
      const upstream = d.truncated && typeof d.truncated === 'object' ? d.truncated : null;
      const omitted = bound.omittedBytes + (upstream && Number.isFinite(upstream.omittedBytes) ? upstream.omittedBytes : 0);
      return {
        ...base,
        category: 'thinking',
        activityKind: kind,
        ...link,
        text: bound.text,
        summary: strOrNull(p.summary),
        truncated: omitted > 0 ? { omittedBytes: omitted, marker: `[truncated: ${omitted} bytes omitted]` } : null,
        artifact: strOrNull(d.artifact),
        sha256: strOrNull(d.sha256),
      };
    }
    case 'tool_use':
      return {
        ...base,
        category: 'tool_use',
        activityKind: kind,
        ...link,
        name: strOrNull(d.name ?? d.tool),
        inputSummary: strOrNull(d.inputSummary),
        toolClass: strOrNull(d.toolClass),
        command: strOrNull(d.command),
        description: strOrNull(d.description),
      };
    case 'tool_result': {
      const out = boundOutputText(typeof d.outputSummary === 'string' ? d.outputSummary : typeof d.output === 'string' ? d.output : '', {
        maxBytes,
        upstreamTruncated: d.truncated && typeof d.truncated === 'object' ? d.truncated : null,
        artifact: d.artifact,
      });
      return {
        ...base,
        category: 'tool_result',
        activityKind: kind,
        ...link,
        name: strOrNull(d.name ?? d.tool),
        ok: typeof d.ok === 'boolean' ? d.ok : null,
        output: out.output,
        truncated: out.truncated,
        artifact: out.artifact,
        sha256: strOrNull(d.sha256),
      };
    }
    case 'command': {
      const out = boundOutputText(typeof d.output === 'string' ? d.output : '', {
        maxBytes,
        upstreamTruncated: d.truncated && typeof d.truncated === 'object' ? d.truncated : null,
        artifact: d.artifact,
      });
      return {
        ...base,
        category: 'command',
        activityKind: kind,
        ...link,
        command: typeof d.command === 'string' ? d.command : typeof p.summary === 'string' ? p.summary : '',
        exitCode: typeof d.exitCode === 'number' ? d.exitCode : null,
        ok: typeof d.ok === 'boolean' ? d.ok : null,
        output: out.output,
        truncated: out.truncated,
        artifact: out.artifact,
        sha256: strOrNull(d.sha256),
        description: strOrNull(d.description),
      };
    }
    case 'file_edit':
      return {
        ...base,
        category: 'file_edit',
        activityKind: kind,
        ...link,
        path: strOrNull(d.path),
        tool: strOrNull(d.tool ?? d.name),
        change: strOrNull(d.change ?? d.inputSummary),
        inputSummary: strOrNull(d.inputSummary),
      };
    case 'subagent': {
      const bound = boundText(typeof d.prompt === 'string' ? d.prompt : '', maxBytes);
      return {
        ...base,
        category: 'subagent',
        activityKind: kind,
        ...link,
        description: strOrNull(d.description),
        prompt: bound.text,
        truncated: bound.omittedBytes > 0 ? { omittedBytes: bound.omittedBytes, marker: `[truncated: ${bound.omittedBytes} bytes omitted]` } : null,
        subagentType: strOrNull(d.subagentType),
        runInBackground: typeof d.runInBackground === 'boolean' ? d.runInBackground : null,
        inputSummary: strOrNull(d.inputSummary),
        label: strOrNull(p.summary),
      };
    }
    case 'status':
      return {
        ...base,
        category: 'status',
        activityKind: kind,
        ...link,
        subtype: strOrNull(d.subtype),
        isError: d.isError === true,
        finalText: strOrNull(d.finalText),
        usage: normalizeUsage(d.usage),
        totalCostUsd: typeof d.totalCostUsd === 'number' ? d.totalCostUsd : null,
        durationMs: typeof d.durationMs === 'number' ? d.durationMs : null,
        numTurns: typeof d.numTurns === 'number' ? d.numTurns : null,
        errors: Array.isArray(d.errors) ? d.errors.filter((e) => typeof e === 'string') : [],
        permissionDenials: Array.isArray(d.permissionDenials) ? d.permissionDenials : [],
      };
    case 'approval':
    case 'question': {
      const text =
        typeof d.text === 'string'
          ? d.text
          : typeof d.message === 'string'
            ? d.message
            : typeof d.reason === 'string'
              ? d.reason
              : typeof p.summary === 'string'
                ? p.summary
                : '';
      return {
        ...base,
        category: kind === 'approval' ? 'approval' : 'question',
        activityKind: kind,
        ...link,
        summary: strOrNull(p.summary),
        text: boundText(text, maxBytes).text,
        ...serializeRawPayload(p),
      };
    }
    case 'raw':
    default: {
      const text =
        typeof d.text === 'string'
          ? d.text
          : typeof d.output === 'string'
            ? d.output
            : typeof d.outputSummary === 'string'
              ? d.outputSummary
              : '';
      const bound = boundText(text, maxBytes);
      const out = {
        ...base,
        category: 'raw',
        activityKind: kind,
        ...link,
        summary: strOrNull(p.summary),
        stream: strOrNull(d.stream),
        itemType: strOrNull(d.itemType),
        text: bound.text,
        truncated: bound.omittedBytes > 0 ? { omittedBytes: bound.omittedBytes, marker: `[truncated: ${bound.omittedBytes} bytes omitted]` } : null,
        artifact: strOrNull(d.artifact),
        sha256: strOrNull(d.sha256),
        ...serializeRawPayload(p),
      };
      return out;
    }
  }
}

/** Normalize one raw event (v1 envelope or legacy) to a transcript event record. */
export function normalizeEvent(event, { turnIndex, runId, maxRecordOutputBytes = MAX_RECORD_OUTPUT_BYTES }) {
  const base = makeEventBase(event, { turnIndex, runId }, 'raw');
  const p = event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload) ? event.payload : {};
  switch (event.type) {
    case 'run.queued':
      return {
        ...base,
        category: 'run_queued',
        origin: strOrNull(p.origin),
        model: strOrNull(p.model ?? p.task?.agent?.model),
        baselineHead: strOrNull(p.workspace?.baselineHead),
      };
    case 'run.started':
      return { ...base, category: 'run_started' };
    case 'agent.launched':
      return {
        ...base,
        category: 'agent_launched',
        agent: {
          id: strOrNull(p.agent?.id),
          version: strOrNull(p.agent?.version),
        },
        permission: strOrNull(p.permission),
      };
    case 'agent.session':
      return {
        ...base,
        category: 'agent_session',
        sessionId: strOrNull(p.sessionId),
        model: strOrNull(p.model),
      };
    case 'agent.activity':
      return normalizeActivityEvent(event, { turnIndex, runId, maxRecordOutputBytes }, base);
    case 'user.message': {
      const bound = boundText(typeof p.text === 'string' ? p.text : '', maxRecordOutputBytes);
      const upstream = p.truncated && typeof p.truncated === 'object' ? p.truncated : null;
      const omitted = bound.omittedBytes + (upstream && Number.isFinite(upstream.omittedBytes) ? upstream.omittedBytes : 0);
      return {
        ...base,
        category: 'user_message',
        messageId: strOrNull(p.messageId),
        text: bound.text,
        status: strOrNull(p.status),
        delivery: p.status === 'delivered' ? 'delivered' : p.status === 'queued' ? 'queued' : strOrNull(p.status),
        truncated: omitted > 0 ? { omittedBytes: omitted, marker: `[truncated: ${omitted} bytes omitted]` } : null,
      };
    }
    case 'workspace.changed': {
      const wc = normalizeWorkspaceChanged(p);
      return { ...base, category: 'workspace_changed', ...wc };
    }
    case 'workspace.outside_changed':
      return {
        ...base,
        category: 'outside_changed',
        paths: Array.isArray(p.paths) ? p.paths.filter((x) => typeof x === 'string') : [],
        gitChanged: p.gitChanged === true,
        detail: p.detail && typeof p.detail === 'object' ? p.detail : null,
      };
    case 'run.finished': {
      const bound = boundText(typeof p.finalText === 'string' ? p.finalText : '', maxRecordOutputBytes);
      return {
        ...base,
        category: 'run_finished',
        finalText: bound.text,
        exitCode: typeof p.exitCode === 'number' ? p.exitCode : null,
        truncated: bound.omittedBytes > 0 ? { omittedBytes: bound.omittedBytes } : null,
      };
    }
    case 'run.failed':
      return {
        ...base,
        category: 'run_failed',
        exitCode: typeof p.error?.exitCode === 'number' ? p.error.exitCode : null,
        error: normalizeRunError(p.error),
      };
    case 'run.cancelled':
      return { ...base, category: 'run_cancelled', reason: strOrNull(p.reason) };
    default:
      return {
        ...base,
        category: 'unknown',
        summary: strOrNull(p.summary ?? p.message),
        ...serializeRawPayload(p),
      };
  }
}

/* --------------------------------------------------------------------------
 * Session / turn assembly
 * ------------------------------------------------------------------------ */

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function readActionsSafe(dataDir, runId) {
  try {
    return readActions({ dataDir, runId });
  } catch {
    return [];
  }
}

/**
 * Resolve the model reported by the agent for a session, using the same
 * precedence as the transcript session record (`buildSessionTranscript`):
 *   1. run `meta.json`: last `agent.model`; else first `sessionModel` /
 *      `agent.requestedModel` (only when no `agent.model` was reported);
 *   2. `agent.session` event models via replay summaries (`summary.agent.model`,
 *      last one wins) — these override meta values, matching the transcript.
 * Session-level explicit `session.model` is NOT applied here; callers use
 * `session.model ?? resolveReportedModel(...)` (as the transcript header does).
 * Returns null when nothing was reported.
 */
export function resolveReportedModel({ dataDir, session, summaries = null } = {}) {
  let reportedModel = null;
  let metaFallback = null;
  const runIds = Array.isArray(session?.runs) ? session.runs : [];
  for (const runId of runIds) {
    let meta = null;
    try {
      if (typeof dataDir === 'string' && dataDir && typeof runId === 'string' && runId) {
        meta = readJsonFile(path.join(runDirFor({ dataDir, runId }), 'meta.json'));
      }
    } catch {
      meta = null;
    }
    if (!meta || typeof meta !== 'object') continue;
    if (typeof meta.agent?.model === 'string' && meta.agent.model) reportedModel = meta.agent.model;
    if (metaFallback === null && typeof meta.sessionModel === 'string' && meta.sessionModel) metaFallback = meta.sessionModel;
    if (metaFallback === null && typeof meta.agent?.requestedModel === 'string' && meta.agent.requestedModel) {
      metaFallback = meta.agent.requestedModel;
    }
  }
  if (reportedModel === null) reportedModel = metaFallback;
  if (Array.isArray(summaries)) {
    for (const summary of summaries) {
      if (typeof summary?.agent?.model === 'string' && summary.agent.model) reportedModel = summary.agent.model;
    }
  }
  return reportedModel;
}

function sortEventsBySeq(events) {
  return events
    .map((event, index) => ({ event, index }))
    .sort((a, b) => {
      const sa = Number.isInteger(a.event?.seq) ? a.event.seq : Number.MAX_SAFE_INTEGER;
      const sb = Number.isInteger(b.event?.seq) ? b.event.seq : Number.MAX_SAFE_INTEGER;
      if (sa !== sb) return sa - sb;
      return a.index - b.index;
    })
    .map((x) => x.event);
}

function lastTurnUsage(events) {
  let usage = null;
  for (const event of events) {
    if (event?.type !== 'agent.activity') continue;
    const p = event.payload && typeof event.payload === 'object' ? event.payload : {};
    if (p.kind !== 'status') continue;
    const raw = p.detail && typeof p.detail === 'object' ? p.detail.usage : null;
    const normalized = normalizeUsage(raw);
    if (normalized) usage = normalized;
  }
  return usage;
}

function buildTurn({ dataDir, runId, fallbackIndex, isRunActive, maxRecordOutputBytes }) {
  let runDir = null;
  let openError = null;
  try {
    runDir = runDirFor({ dataDir, runId });
  } catch (err) {
    openError = err?.message ?? String(err);
  }
  const meta = runDir ? readJsonFile(path.join(runDir, 'meta.json')) : null;
  const eventsPath = runDir ? path.join(runDir, 'events.jsonl') : null;
  let rawEvents = null;
  let readError = openError;
  if (eventsPath && fs.existsSync(eventsPath)) {
    try {
      rawEvents = readEvents(eventsPath);
      if (rawEvents.length === 0) rawEvents = null;
    } catch (err) {
      readError = err?.message ?? String(err);
      rawEvents = null;
    }
  }
  const actions = runDir ? readActionsSafe(dataDir, runId) : [];

  if (!rawEvents) {
    const turnIndex = Number.isInteger(meta?.turnIndex) ? meta.turnIndex : fallbackIndex;
    const status = 'missing';
    return {
      turn: {
        kind: 'turn',
        schemaVersion: TRANSCRIPT_SCHEMA_VERSION,
        turnIndex,
        runId,
        parentRunId: strOrNull(meta?.parentRunId),
        resumeOf: null,
        goal: strOrNull(meta?.goal),
        status,
        statusLabel: transcriptStatusLabel(status),
        exitCode: null,
        queuedAt: null,
        startedAt: null,
        endedAt: null,
        durationMs: null,
        usage: null,
        error: { message: readError ?? 'run events not found', name: 'TranscriptSourceError', code: 'RUN_EVENTS_MISSING', exitCode: null, reason: null, retryable: null },
        finalText: null,
        userMessages: [],
        filesChanged: [],
        workspaceChanged: null,
        outsideChanged: [],
        actions,
        artifactRefs: [],
        eventsCount: 0,
        note: 'This run has no readable events.jsonl; only metadata is recorded for this turn.',
        events: [],
      },
      meta,
    };
  }

  const sorted = sortEventsBySeq(rawEvents);
  let summary = null;
  let replayError = null;
  try {
    summary = replayEvents(sorted);
  } catch (err) {
    replayError = err?.message ?? String(err);
  }

  const firstQueued = sorted.find((e) => e?.type === 'run.queued');
  const queuedPayload = firstQueued?.payload && typeof firstQueued.payload === 'object' ? firstQueued.payload : {};
  const turnIndex = Number.isInteger(summary?.turnIndex)
    ? summary.turnIndex
    : Number.isInteger(queuedPayload.turnIndex)
      ? queuedPayload.turnIndex
      : Number.isInteger(meta?.turnIndex)
        ? meta.turnIndex
        : fallbackIndex;
  const runIdFromEvents = sorted[0]?.runId ?? runId;

  const active = typeof isRunActive === 'function' && isRunActive(runId) === true;
  let status;
  if (replayError) status = active ? 'running' : 'incomplete';
  else status = active ? 'running' : summary?.status ?? 'incomplete';

  const events = sorted.map((event) => normalizeEvent(event, { turnIndex, runId: runIdFromEvents, maxRecordOutputBytes }));
  const artifactRefs = [];
  for (const ev of events) {
    if (typeof ev.artifact === 'string' && ev.artifact) artifactRefs.push({ seq: ev.seq, name: ev.artifact });
  }

  const usage = lastTurnUsage(sorted);
  let workspaceChanged = null;
  let outsideChanged = [];
  let userMessages = [];
  let finalText = null;
  let exitCode = null;
  let error = null;
  let durationMs = null;
  let startedAt = null;
  let endedAt = null;
  let queuedAt = null;
  let resumeOf = null;
  let parentRunId = null;
  let goal = null;

  if (summary) {
    workspaceChanged = summary.workspaceChanged ? normalizeWorkspaceChanged(summary.workspaceChanged) : null;
    outsideChanged = Array.isArray(summary.outsideChanges) ? summary.outsideChanges : [];
    userMessages = Array.isArray(summary.userMessages) ? summary.userMessages : [];
    finalText = strOrNull(summary.finalText);
    exitCode = typeof summary.exitCode === 'number' ? summary.exitCode : null;
    error = summary.error ? normalizeRunError(summary.error) : null;
    durationMs = typeof summary.durationMs === 'number' ? summary.durationMs : null;
    startedAt = isoOrNull(summary.startedAt);
    endedAt = isoOrNull(summary.endedAt);
    queuedAt = isoOrNull(summary.queuedAt);
    resumeOf = summary.resumeOf ?? null;
    parentRunId = strOrNull(summary.parentRunId);
    goal = strOrNull(summary.goal);
  } else {
    const terminal = sorted[sorted.length - 1];
    endedAt = terminal && ['run.finished', 'run.failed', 'run.cancelled', 'budget.exceeded'].includes(terminal.type) ? terminal.ts ?? null : null;
    error = { message: `event log could not be replayed: ${replayError}`, name: 'TranscriptReplayError', code: 'REPLAY_FAILED', exitCode: null, reason: null, retryable: null };
    queuedAt = firstQueued?.ts ?? null;
    parentRunId = strOrNull(queuedPayload.parentRunId ?? meta?.parentRunId);
    resumeOf = queuedPayload.resumeOf && typeof queuedPayload.resumeOf === 'object' ? queuedPayload.resumeOf : null;
    goal = strOrNull(queuedPayload.task?.goal ?? meta?.goal);
  }

  if (!workspaceChanged) {
    for (const ev of events) {
      if (ev.category === 'workspace_changed') {
        workspaceChanged = {
          files: ev.files,
          patchSha256: ev.patchSha256,
          headBefore: ev.headBefore,
          headAfter: ev.headAfter,
        };
      }
    }
  }
  if (!finalText) {
    for (const ev of events) {
      if (ev.category === 'assistant_message' && typeof ev.text === 'string' && ev.text && !ev.parentToolUseId) finalText = ev.text;
      if (ev.category === 'status' && typeof ev.finalText === 'string' && ev.finalText) finalText = ev.finalText;
    }
  }
  if (goal === null) goal = strOrNull(queuedPayload.task?.goal ?? meta?.goal);
  if (parentRunId === null) parentRunId = strOrNull(queuedPayload.parentRunId ?? meta?.parentRunId);
  if (resumeOf === null && queuedPayload.resumeOf && typeof queuedPayload.resumeOf === 'object') resumeOf = queuedPayload.resumeOf;
  if (durationMs === null && startedAt && endedAt) {
    const raw = Date.parse(endedAt) - Date.parse(startedAt);
    if (Number.isFinite(raw)) durationMs = Math.max(0, raw);
  }

  return {
    turn: {
      kind: 'turn',
      schemaVersion: TRANSCRIPT_SCHEMA_VERSION,
      turnIndex,
      runId,
      parentRunId,
      resumeOf,
      goal,
      status,
      statusLabel: transcriptStatusLabel(status),
      exitCode,
      queuedAt,
      startedAt,
      endedAt,
      durationMs,
      usage,
      error,
      finalText,
      userMessages: userMessages.map((u) => ({
        messageId: strOrNull(u.messageId),
        text: typeof u.text === 'string' ? u.text : '',
        status: strOrNull(u.status),
        delivery: u.status === 'delivered' ? 'delivered' : u.status === 'queued' ? 'queued' : strOrNull(u.status),
        ...(Number.isInteger(u.seq) ? { seq: u.seq } : {}),
      })),
      filesChanged: Array.isArray(workspaceChanged?.files) ? workspaceChanged.files : [],
      workspaceChanged,
      outsideChanged,
      actions,
      artifactRefs,
      eventsCount: events.length,
      note: replayError ? `Event log replay failed (${replayError}); raw events are exported as-is.` : null,
      events,
    },
    meta,
  };
}

function byteLen(text) {
  return Buffer.byteLength(text, 'utf8');
}

/**
 * Build the full transcript data model for one session.
 *
 * @returns {{ meta: object, session: object, turns: Array<object> }}
 */
export function buildSessionTranscript({
  dataDir,
  sessionId,
  projectName = null,
  agentDisplayName = null,
  isRunActive = null,
  redact = true,
  now = () => Date.now(),
  maxBytes = DEFAULT_MAX_EXPORT_BYTES,
  maxRecordOutputBytes = MAX_RECORD_OUTPUT_BYTES,
} = {}) {
  if (typeof dataDir !== 'string' || dataDir.trim() === '') throw new TypeError('dataDir is required');
  if (typeof sessionId !== 'string' || sessionId === '') throw new TypeError('sessionId is required');
  const session = getSession(dataDir, sessionId);
  if (!session) {
    const err = new Error(`session not found: ${sessionId}`);
    err.code = 'SESSION_NOT_FOUND';
    throw err;
  }
  const limitBytes = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.floor(maxBytes) : DEFAULT_MAX_EXPORT_BYTES;
  const exportedAt = new Date(now()).toISOString();

  const built = session.runs.map((runId, i) => buildTurn({
    dataDir,
    runId,
    fallbackIndex: i + 1,
    isRunActive,
    maxRecordOutputBytes,
  }));
  const turns = built.map((b) => b.turn);

  // Agent version / reported model from run meta.json (best effort).
  let agentVersion = null;
  let reportedModel = null;
  for (const { meta } of built) {
    if (!meta || typeof meta !== 'object') continue;
    if (typeof meta.agent?.version === 'string' && meta.agent.version) agentVersion = meta.agent.version;
    if (typeof meta.agent?.model === 'string' && meta.agent.model) reportedModel = meta.agent.model;
    if (reportedModel === null && typeof meta.sessionModel === 'string' && meta.sessionModel) reportedModel = meta.sessionModel;
    if (reportedModel === null && typeof meta.agent?.requestedModel === 'string' && meta.agent.requestedModel) reportedModel = meta.agent.requestedModel;
  }
  for (const t of turns) {
    for (const ev of t.events) {
      if (ev.category === 'agent_launched' && ev.agent?.version && !agentVersion) agentVersion = ev.agent.version;
      if (ev.category === 'agent_session' && ev.model) reportedModel = ev.model;
    }
  }
  if (!reportedModel) {
    // Fall back to session.model even when null (agent default).
    reportedModel = null;
  }

  const turnsWithUsage = turns.filter((t) => t.usage && Number.isFinite(t.usage.totalTokens));
  const cumulativeTokens = turnsWithUsage.length
    ? turnsWithUsage.reduce((sum, t) => sum + (t.usage.totalTokens ?? 0), 0)
    : null;
  const lastEstimate = turnsWithUsage.length ? turnsWithUsage[turnsWithUsage.length - 1].usage.contextEstimateTokens : null;
  const durations = turns.map((t) => t.durationMs).filter((d) => typeof d === 'number' && Number.isFinite(d));
  const elapsedMs = durations.length ? durations.reduce((a, b) => a + b, 0) : null;
  const firstStart = turns.map((t) => t.startedAt ?? t.queuedAt).find((x) => typeof x === 'string' && x) ?? null;
  const lastEnd = [...turns].reverse().map((t) => t.endedAt).find((x) => typeof x === 'string' && x) ?? null;
  let sessionStatus = 'idle';
  if (turns.length > 0) {
    const latest = turns[turns.length - 1];
    sessionStatus = latest.status;
  } else if (session.lastStatus) {
    sessionStatus = session.lastStatus;
  }

  const sessionRecord = {
    kind: 'session',
    schemaVersion: TRANSCRIPT_SCHEMA_VERSION,
    sessionId: session.id,
    projectId: session.projectId,
    projectName: projectName ?? null,
    sessionTitle: session.title,
    agent: {
      id: session.agent,
      displayName: agentDisplayName ?? session.agent,
      version: agentVersion,
    },
    model: session.model ?? reportedModel ?? null,
    permission: session.permission,
    claudeSessionId: session.claudeSessionId ?? null,
    threadId: session.claudeSessionId ?? null,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    turnCount: session.runs.length,
    status: sessionStatus,
    statusLabel: transcriptStatusLabel(sessionStatus),
    startedAt: firstStart,
    endedAt: lastEnd,
    elapsedMs,
    usage: {
      cumulativeTokens,
      lastRequestContextEstimate: lastEstimate,
      turnsWithUsage: turnsWithUsage.length,
      turnsWithoutUsage: turns.length - turnsWithUsage.length,
      cumulativeLabel: 'Cumulative tokens reported by the agent across turns (input + output + cache, as reported). Informational only — not a bill.',
      estimateLabel: "Estimate from the last request's reported input tokens. The agent decides what actually fits in its window; system prompt, skills and MCP may add more. No exact percentage is available.",
    },
    nativeLogs: {
      included: false,
      available: false,
      note: NATIVE_LOGS_NOTE,
    },
    note: RECORDED_SESSION_NOTE,
    warning: SENSITIVE_WARNING,
  };

  // Flatten records for size budgeting + redaction. Meta is serialized first.
  const contentRecords = [sessionRecord];
  for (const turn of turns) {
    const { events, ...turnRecord } = turn;
    contentRecords.push(turnRecord);
    for (const ev of events) contentRecords.push(ev);
  }

  const metaBase = {
    kind: 'meta',
    schemaVersion: TRANSCRIPT_SCHEMA_VERSION,
    spec: TRANSCRIPT_SPEC,
    exportedAt,
    redaction: redact ? 'best-effort' : 'none',
    redactions: 0,
    includesNativeLogs: false,
    note: RECORDED_SESSION_NOTE,
    warning: SENSITIVE_WARNING,
    truncated: false,
    truncation: null,
  };

  // Size budget FIRST, then redaction: the session record is always kept and we
  // stop adding records at the byte limit; records that do not fit are never
  // redacted (no CPU/memory spent on omitted content). Because redaction can
  // change a record's serialized size, the redacted line is re-checked before
  // it is kept, so the budget still holds on the redacted output.
  const metaLen = byteLen(JSON.stringify(metaBase)) + 1;
  const reserve = 512;
  const contentBudget = Math.max(0, limitBytes - metaLen - 1 - reserve);
  const kept = [];
  let used = 0;
  let truncated = false;
  let omittedRecords = 0;
  let redactions = 0;
  for (let i = 0; i < contentRecords.length; i += 1) {
    const record = contentRecords[i];
    const rawLineSize = byteLen(JSON.stringify(record)) + 1;
    if (i > 0 && used + rawLineSize > contentBudget) {
      truncated = true;
      omittedRecords = contentRecords.length - i;
      break;
    }
    let outRecord = record;
    let recordRedactions = 0;
    if (redact) {
      const res = redactTranscriptData(record);
      outRecord = res.value;
      recordRedactions = res.count;
    }
    const lineSize = redact ? byteLen(JSON.stringify(outRecord)) + 1 : rawLineSize;
    if (i > 0 && used + lineSize > contentBudget) {
      truncated = true;
      omittedRecords = contentRecords.length - i;
      break;
    }
    used += lineSize;
    redactions += recordRedactions;
    kept.push(outRecord);
  }
  const meta = truncated
    ? {
        ...metaBase,
        redactions,
        truncated: true,
        truncation: {
          limitBytes,
          keptRecords: kept.length,
          totalRecords: contentRecords.length,
          omittedRecords,
          note: TRUNCATION_NOTE(limitBytes),
        },
      }
    : { ...metaBase, redactions };

  // Rebuild nested turns from kept records.
  const keptSession = kept.find((r) => r.kind === 'session') ?? contentRecords[0];
  const keptTurns = [];
  let currentTurn = null;
  for (const record of kept) {
    if (record.kind === 'session' || record.kind === 'meta') continue;
    if (record.kind === 'turn') {
      currentTurn = { ...record, events: [] };
      keptTurns.push(currentTurn);
    } else if (record.kind === 'event' && currentTurn) {
      currentTurn.events.push(record);
    }
  }

  return { meta, session: keptSession, turns: keptTurns };
}

/* --------------------------------------------------------------------------
 * Serializers
 * ------------------------------------------------------------------------ */

/** One JSON line per record: meta, session, then per turn: turn record + its events. */
export function serializeTranscriptJsonl(transcript) {
  const lines = [];
  lines.push(JSON.stringify(transcript.meta));
  lines.push(JSON.stringify(transcript.session));
  for (const turn of transcript.turns) {
    const { events, ...turnRecord } = turn;
    lines.push(JSON.stringify(turnRecord));
    for (const ev of events ?? []) lines.push(JSON.stringify(ev));
  }
  return `${lines.join('\n')}\n`;
}

/** Nested JSON object (same data as JSONL). */
export function serializeTranscriptJson(transcript, { pretty = true } = {}) {
  return JSON.stringify(transcript, null, pretty ? 2 : 0);
}

/* --------------------------------------------------------------------------
 * Self-contained HTML renderer (no scripts, no external resources)
 * ------------------------------------------------------------------------ */

function renderMarkdownBlock(text) {
  const html = renderMarkdown(String(text ?? ''));
  if (!html) return '';
  // The in-app Markdown renderer adds copy/wrap buttons for the app shell;
  // transcripts are script-free, so strip those inert buttons.
  return html
    .replace(/<button\b[^>]*>[\s\S]*?<\/button>/g, '')
    .replace(/<span class="md-code-actions">\s*<\/span>/g, '');
}

function truncationHtml(ev) {
  if (!ev?.truncated || !(ev.truncated.omittedBytes > 0)) return '';
  const marker = ev.truncated.marker ?? `[truncated: ${ev.truncated.omittedBytes} bytes omitted]`;
  const artifact = ev.artifact ? ` — full output is stored in the run artifacts (${escapeHtml(ev.artifact)})` : '';
  return `<div class="trunc-note">${escapeHtml(marker)}${artifact}</div>`;
}

function badge(text, tone = 'neutral') {
  return `<span class="badge badge-${escapeHtml(tone)}">${escapeHtml(text)}</span>`;
}

function renderLifecycleLine(ev) {
  let detail = '';
  if (ev.category === 'run_queued') {
    detail = ev.origin ? `origin: ${ev.origin}` : '';
    if (ev.model) detail += `${detail ? ' · ' : ''}model: ${ev.model}`;
  } else if (ev.category === 'agent_launched') {
    detail = [ev.agent?.id, ev.agent?.version].filter(Boolean).join(' ');
    if (ev.permission) detail += `${detail ? ' · ' : ''}permission: ${ev.permission}`;
  } else if (ev.category === 'agent_session') {
    detail = ev.model ? `model: ${ev.model}` : '';
  } else if (ev.category === 'run_finished') {
    detail = `exit code: ${ev.exitCode ?? '—'}`;
  } else if (ev.category === 'run_failed') {
    detail = ev.error?.message ?? 'failed';
  } else if (ev.category === 'run_cancelled') {
    detail = ev.reason ?? 'cancelled';
  }
  return `<div class="lifecycle-line"><code>${escapeHtml(ev.type)}</code> <span class="muted">${escapeHtml(ev.ts ?? '')}</span>${detail ? ` <span>${escapeHtml(detail)}</span>` : ''}</div>`;
}

function renderToolUseBlock(ev, children, renderChildren) {
  const title = [ev.name ?? 'Tool', ev.inputSummary].filter(Boolean).join(' — ');
  const nested = Boolean(ev.parentToolUseId);
  const body = [];
  if (ev.description) body.push(`<p class="ev-desc">${escapeHtml(ev.description)}</p>`);
  if (ev.command) body.push(`<pre class="code">${escapeHtml(ev.command)}</pre>`);
  if (children.length) body.push(renderChildren(children));
  return (
    `<details class="event tool-use${nested ? ' subagent-activity' : ''}">` +
    `<summary>${nested ? 'Subagent tool · ' : 'Tool call · '}${escapeHtml(title)}</summary>` +
    `${body.join('')}</details>`
  );
}

function renderSubagentBlock(ev, children, renderChildren) {
  const label = ev.description || ev.subagentType || ev.label || 'Subagent';
  const meta = [];
  if (ev.subagentType) meta.push(`type: ${ev.subagentType}`);
  if (ev.runInBackground !== null && ev.runInBackground !== undefined) meta.push(`background: ${ev.runInBackground}`);
  const parts = [];
  if (meta.length) parts.push(`<p class="ev-desc">${escapeHtml(meta.join(' · '))}</p>`);
  if (ev.prompt) parts.push(`<h4>Prompt</h4><pre class="code">${escapeHtml(ev.prompt)}</pre>${truncationHtml(ev)}`);
  if (children.length) {
    parts.push(`<div class="subagent-children"><h4>Subagent activity (${children.length})</h4>${renderChildren(children)}</div>`);
  } else {
    parts.push('<p class="muted">No recorded internal activity for this subagent.</p>');
  }
  return (
    `<details class="event subagent"><summary>Subagent · ${escapeHtml(label)}${children.length ? ` · ${children.length} events` : ''}</summary>` +
    `${parts.join('')}</details>`
  );
}

function renderToolResultBlock(ev) {
  const state = ev.ok === true ? 'ok' : ev.ok === false ? 'error' : '';
  const title = ['Tool result', ev.name, state].filter(Boolean).join(' · ');
  const nested = Boolean(ev.parentToolUseId);
  return (
    `<details class="event tool-result${nested ? ' subagent-activity' : ''}">` +
    `<summary>${escapeHtml(title)}</summary>` +
    `<pre class="code output">${escapeHtml(ev.output ?? '')}</pre>${truncationHtml(ev)}</details>`
  );
}

function renderCommandBlock(ev) {
  const exit = typeof ev.exitCode === 'number' ? ` · exit ${ev.exitCode}` : '';
  const title = `Command${exit} · ${ev.command ?? ''}`;
  const nested = Boolean(ev.parentToolUseId);
  return (
    `<details class="event command${nested ? ' subagent-activity' : ''}">` +
    `<summary>${escapeHtml(title)}</summary>` +
    `<pre class="code output">${escapeHtml(ev.output ?? '')}</pre>${truncationHtml(ev)}</details>`
  );
}

function renderThinkingBlock(ev) {
  const nested = Boolean(ev.parentToolUseId);
  return (
    `<details class="event thinking${nested ? ' subagent-activity' : ''}">` +
    `<summary>${nested ? 'Subagent thinking' : 'Thinking'}</summary>` +
    `<pre class="code">${escapeHtml(ev.text ?? '')}</pre>${truncationHtml(ev)}</details>`
  );
}

function renderAssistantMessage(ev) {
  const nested = Boolean(ev.parentToolUseId);
  const html = renderMarkdownBlock(ev.text ?? '');
  const body = html || `<pre class="code">${escapeHtml(ev.summary ?? '')}</pre>`;
  return `<div class="event assistant-message${nested ? ' subagent-activity' : ''}"><div class="md-body">${body}</div>${truncationHtml(ev)}</div>`;
}

function renderWorkspaceChanged(ev) {
  const files = Array.isArray(ev.files) ? ev.files : [];
  const rows = files.length
    ? `<table class="file-table"><thead><tr><th>File</th><th>Change</th><th>Before SHA-256</th><th>After SHA-256</th></tr></thead><tbody>${files
        .map(
          (f) =>
            `<tr><td><code>${escapeHtml(f.path)}</code></td><td>${escapeHtml(f.change)}</td><td class="mono-sm">${escapeHtml(
              f.sha256Before ?? '—',
            )}</td><td class="mono-sm">${escapeHtml(f.sha256After ?? '—')}</td></tr>`,
        )
        .join('')}</tbody></table>`
    : '<p class="muted">No changed files recorded.</p>';
  return (
    `<section class="event workspace-changed"><h4>Workspace changes · ${files.length} file${files.length === 1 ? '' : 's'}</h4>` +
    `${rows}<dl class="kv"><div><dt>patchSha256</dt><dd class="mono-sm">${escapeHtml(ev.patchSha256 ?? '—')}</dd></div>` +
    `<div><dt>headBefore</dt><dd class="mono-sm">${escapeHtml(ev.headBefore ?? '—')}</dd></div>` +
    `<div><dt>headAfter</dt><dd class="mono-sm">${escapeHtml(ev.headAfter ?? '—')}</dd></div></dl>` +
    `<p class="muted small">The patch text is not embedded in the transcript; use the session's Export patch flow for the full diff.</p></section>`
  );
}

function renderEventNode(ev, children) {
  switch (ev.category) {
    case 'thinking':
      return renderThinkingBlock(ev);
    case 'assistant_message':
      return renderAssistantMessage(ev);
    case 'tool_use':
      return renderToolUseBlock(ev, children, (list) => renderEventSequence(list));
    case 'tool_result':
      return renderToolResultBlock(ev);
    case 'command':
      return renderCommandBlock(ev);
    case 'subagent':
      return renderSubagentBlock(ev, children, (list) => renderEventSequence(list));
    case 'file_edit':
      return (
        `<div class="event file-edit">${badge('File edit', 'neutral')} <code>${escapeHtml(ev.path ?? '(unknown path)')}</code>` +
        `${ev.tool ? ` <span class="muted">${escapeHtml(ev.tool)}</span>` : ''}` +
        `${ev.change ? ` <span class="muted">· ${escapeHtml(ev.change)}</span>` : ''}</div>`
      );
    case 'status': {
      const bits = [];
      if (ev.subtype) bits.push(ev.subtype);
      if (ev.isError) bits.push('error');
      if (ev.usage) bits.push(`${formatTokenCount(ev.usage.totalTokens)} tokens`);
      if (ev.errors?.length) bits.push(ev.errors.join('; '));
      return `<div class="event status-row">${badge('Status', ev.isError ? 'err' : 'ok')} ${escapeHtml(bits.join(' · ') || 'status')}</div>`;
    }
    case 'approval':
    case 'question':
      return `<div class="event approval">${badge(ev.category === 'approval' ? 'Approval' : 'Question', 'warn')} ${escapeHtml(ev.text || ev.summary || '')}</div>`;
    case 'workspace_changed':
      return renderWorkspaceChanged(ev);
    case 'outside_changed':
      return (
        `<div class="event outside-changed">${badge('Outside changed', 'warn')} ` +
        `${escapeHtml((ev.paths ?? []).join(', ') || 'git state changed')}` +
        `${ev.gitChanged ? ' <span class="muted">(git state changed)</span>' : ''}</div>`
      );
    case 'raw':
    case 'unknown': {
      const label = ev.category === 'raw' ? `Raw output · ${ev.activityKind ?? 'raw'}` : `Unknown event · ${ev.type}`;
      const content = ev.text || ev.raw || ev.summary || '';
      const rawExtra = ev.text && ev.raw && ev.raw !== ev.text ? `<details class="raw-payload"><summary>Raw payload</summary><pre class="code">${escapeHtml(ev.raw)}</pre></details>` : '';
      return `<details class="event raw"><summary>${escapeHtml(label)}</summary><pre class="code">${escapeHtml(content)}</pre>${rawExtra}${truncationHtml(ev)}</details>`;
    }
    case 'run_queued':
    case 'run_started':
    case 'agent_launched':
    case 'agent_session':
    case 'run_finished':
    case 'run_failed':
    case 'run_cancelled':
      return renderLifecycleLine(ev);
    default:
      return `<div class="event lifecycle-line"><code>${escapeHtml(ev.type ?? 'event')}</code> ${escapeHtml(ev.summary ?? '')}</div>`;
  }
}

function renderEventSequence(events, depth = 0) {
  if (!Array.isArray(events) || events.length === 0) return '';
  if (depth > 8) return '<p class="muted">Nested subagent events too deep to render.</p>';
  const knownToolUseIds = new Set();
  for (const ev of events) {
    for (const id of [ev.toolUseId]) {
      if (typeof id === 'string' && id) knownToolUseIds.add(id);
    }
  }
  const childrenByParent = new Map();
  const topLevel = [];
  for (const ev of events) {
    if (ev.parentToolUseId && knownToolUseIds.has(ev.parentToolUseId)) {
      if (!childrenByParent.has(ev.parentToolUseId)) childrenByParent.set(ev.parentToolUseId, []);
      childrenByParent.get(ev.parentToolUseId).push(ev);
    } else {
      topLevel.push(ev);
    }
  }
  const html = [];
  for (const ev of topLevel) {
    const children = ev.toolUseId && childrenByParent.has(ev.toolUseId) ? childrenByParent.get(ev.toolUseId) : [];
    if (ev.category === 'subagent' || ev.category === 'tool_use') {
      // Children are rendered inside the parent block via the render callback.
      html.push(renderEventNode(ev, children));
    } else {
      html.push(renderEventNode(ev, []));
    }
  }
  return html.join('\n');
}

function renderUserBlock(turn, events) {
  const parts = [];
  const goal = typeof turn.goal === 'string' ? turn.goal : '';
  if (goal) {
    parts.push(`<div class="user-message"><div class="user-message-head">${badge('User', 'neutral')} <span class="muted">direct</span></div><pre class="user-input">${escapeHtml(goal)}</pre></div>`);
  }
  // Collapse per-messageId updates (queued → delivered) into one bubble while
  // keeping the delivery status history; JSONL still carries every event.
  const appended = [];
  const byMessageId = new Map();
  for (const ev of events) {
    if (ev.category !== 'user_message') continue;
    const id = typeof ev.messageId === 'string' && ev.messageId ? ev.messageId : null;
    if (id) {
      const existing = byMessageId.get(id);
      if (existing) {
        existing.events.push(ev);
        existing.latest = ev;
      } else {
        const entry = { messageId: id, events: [ev], latest: ev };
        byMessageId.set(id, entry);
        appended.push(entry);
      }
    } else {
      appended.push({ messageId: null, events: [ev], latest: ev });
    }
  }
  for (const entry of appended) {
    const ev = entry.latest;
    const statuses = [];
    for (const item of entry.events) {
      const st = item.delivery || item.status;
      if (st && !statuses.includes(st)) statuses.push(st);
    }
    const delivery = statuses.length > 1 ? statuses.join(' → ') : statuses[0] || 'message';
    parts.push(
      `<div class="user-message appended"><div class="user-message-head">${badge('User', 'neutral')} <span class="muted">${escapeHtml(String(delivery))}${entry.messageId ? ` · ${escapeHtml(entry.messageId)}` : ''}</span></div><pre class="user-input">${escapeHtml(ev.text ?? '')}</pre>${truncationHtml(ev)}</div>`,
    );
  }
  if (!parts.length && Array.isArray(turn.userMessages)) {
    for (const u of turn.userMessages) {
      parts.push(
        `<div class="user-message appended"><div class="user-message-head">${badge('User', 'neutral')} <span class="muted">${escapeHtml(String(u.delivery || u.status || 'message'))}</span></div><pre class="user-input">${escapeHtml(u.text ?? '')}</pre></div>`,
      );
    }
  }
  return `<section class="user-block"><h3>User input</h3>${parts.length ? parts.join('\n') : '<p class="muted">No user input recorded.</p>'}</section>`;
}

function renderTurn(turn) {
  const events = Array.isArray(turn.events) ? turn.events : [];
  const eventList = events.filter((ev) => ev.category !== 'user_message');
  const badgeTone = statusTone(turn.status);
  const metaRows = [];
  metaRows.push(`<div><dt>Status</dt><dd>${escapeHtml(turn.statusLabel ?? transcriptStatusLabel(turn.status))} <span class="muted">(${escapeHtml(turn.status ?? 'unknown')})</span></dd></div>`);
  if (turn.runId) metaRows.push(`<div><dt>Run</dt><dd class="mono-sm">${escapeHtml(turn.runId)}</dd></div>`);
  if (turn.parentRunId) metaRows.push(`<div><dt>Parent run</dt><dd class="mono-sm">${escapeHtml(turn.parentRunId)}</dd></div>`);
  if (turn.resumeOf?.sessionId) metaRows.push(`<div><dt>Resume of</dt><dd class="mono-sm">${escapeHtml(String(turn.resumeOf.sessionId))}</dd></div>`);
  if (turn.startedAt) metaRows.push(`<div><dt>Started</dt><dd>${escapeHtml(turn.startedAt)}</dd></div>`);
  if (turn.endedAt) metaRows.push(`<div><dt>Ended</dt><dd>${escapeHtml(turn.endedAt)}</dd></div>`);
  metaRows.push(`<div><dt>Duration</dt><dd>${escapeHtml(formatElapsedMs(turn.durationMs))}</dd></div>`);
  if (turn.usage) {
    metaRows.push(
      `<div><dt>Usage</dt><dd>${escapeHtml(formatTokenCount(turn.usage.totalTokens))} tokens <span class="muted">(input ${escapeHtml(String(turn.usage.inputTokens))}, output ${escapeHtml(String(turn.usage.outputTokens))}, cache read ${escapeHtml(String(turn.usage.cacheReadInputTokens))}, cache creation ${escapeHtml(String(turn.usage.cacheCreationInputTokens))})</span></dd></div>`,
    );
    if (typeof turn.usage.contextEstimateTokens === 'number') {
      metaRows.push(`<div><dt>Context (estimate)</dt><dd>${escapeHtml(formatContextEstimate(turn.usage.contextEstimateTokens) ?? '')}</dd></div>`);
    }
  } else {
    metaRows.push('<div><dt>Usage</dt><dd>— <span class="muted">The agent did not report token usage.</span></dd></div>');
  }
  if (turn.exitCode !== null && turn.exitCode !== undefined) {
    metaRows.push(`<div><dt>Exit code</dt><dd>${escapeHtml(String(turn.exitCode))}</dd></div>`);
  }

  const topLevelMessages = events
    .filter((ev) => ev.category === 'assistant_message' && !ev.parentToolUseId)
    .map((ev) => ev.text);
  const finalText = typeof turn.finalText === 'string' ? turn.finalText : '';
  const showFinal = finalText !== '' && !topLevelMessages.includes(finalText);

  const errorHtml = turn.error
    ? `<div class="turn-error" role="note">${badge('Error', 'err')} ${escapeHtml(turn.error.message ?? 'unknown error')}${
        turn.error.code ? ` <span class="muted">(${escapeHtml(turn.error.code)})</span>` : ''
      }</div>`
    : '';

  const fileSummary =
    Array.isArray(turn.filesChanged) && turn.filesChanged.length
      ? `<div class="turn-files">${badge('Files changed', 'neutral')} ${escapeHtml(
          turn.filesChanged.map((f) => `${f.path} (${f.change})`).join(', '),
        )}</div>`
      : '';

  return (
    `<section class="turn" id="turn-${escapeHtml(String(turn.turnIndex))}">` +
    `<header class="turn-head"><h2>Turn ${escapeHtml(String(turn.turnIndex))}</h2> ${badge(
      turn.statusLabel ?? transcriptStatusLabel(turn.status),
      badgeTone,
    )}</header>` +
    `<dl class="kv turn-meta">${metaRows.join('')}</dl>` +
    errorHtml +
    renderUserBlock(turn, events) +
    `<section class="agent-block"><h3>Agent activity</h3>` +
    (eventList.length ? renderEventSequence(eventList) : '<p class="muted">No agent activity recorded for this turn.</p>') +
    `</section>` +
    (showFinal
      ? `<section class="final-reply"><h3>Final reply</h3><div class="md-body">${renderMarkdownBlock(finalText)}</div></section>`
      : '') +
    fileSummary +
    `<footer class="turn-foot">Final status: ${escapeHtml(turn.statusLabel ?? transcriptStatusLabel(turn.status))}${
      typeof turn.durationMs === 'number' ? ` · duration ${escapeHtml(formatElapsedMs(turn.durationMs))}` : ''
    }${turn.usage ? ` · ${escapeHtml(formatTokenCount(turn.usage.totalTokens))} tokens` : ''}</footer>` +
    `</section>`
  );
}

const TRANSCRIPT_CSS = `
:root{color-scheme:light dark;--bg:#ffffff;--panel:#f7f7f8;--panel-2:#f1f1f3;--border:#e2e2e6;--text:#18181b;--text-2:#3f3f46;--muted:#6b7280;--code-bg:#f4f4f5;--accent:#2563eb;--ok:#15803d;--warn:#b45309;--err:#b91c1c;--radius:8px;--sans:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace}
@media (prefers-color-scheme:dark){:root{--bg:#111214;--panel:#181a1d;--panel-2:#1d2024;--border:#2b2f36;--text:#e8eaed;--text-2:#cfd3d8;--muted:#98a0a8;--code-bg:#1b1e22;--accent:#8ab4f8;--ok:#7ee2a8;--warn:#f0b35a;--err:#ff8a8a}}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:var(--bg);color:var(--text);font-family:var(--sans);font-size:14px;line-height:1.55}
.transcript{max-width:1040px;margin:0 auto;padding:28px 20px 48px}
h1{font-size:22px;line-height:1.3;margin:6px 0 4px;font-weight:650;overflow-wrap:anywhere}
h2{font-size:17px;margin:0;font-weight:600}
h3{font-size:13px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);margin:18px 0 8px;font-weight:600}
h4{font-size:12.5px;margin:10px 0 6px;color:var(--text-2);font-weight:600}
.muted{color:var(--muted)}.small{font-size:12px}
.badges{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:6px}
.badge{display:inline-flex;align-items:center;border:1px solid var(--border);border-radius:999px;padding:1px 8px;font-size:11.5px;font-weight:600;line-height:1.6;white-space:nowrap}
.badge-ok{color:var(--ok);border-color:currentColor}.badge-err{color:var(--err);border-color:currentColor}.badge-warn{color:var(--warn);border-color:currentColor}.badge-active{color:var(--accent);border-color:currentColor}.badge-muted{color:var(--muted)}.badge-neutral{color:var(--text-2)}
.session-head{border:1px solid var(--border);border-radius:var(--radius);background:var(--panel);padding:16px 18px;margin-bottom:18px}
.sub{color:var(--muted);margin:0 0 10px;font-size:13px}
.kv{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:6px 16px;margin:10px 0 0}
.kv>div{display:flex;gap:8px;align-items:baseline;min-width:0}
.kv dt{color:var(--muted);font-size:12px;min-width:96px;flex:0 0 auto}
.kv dd{margin:0;overflow-wrap:anywhere;font-size:12.5px}
.mono-sm{font-family:var(--mono);font-size:11.5px;overflow-wrap:anywhere}
.note{border-left:3px solid var(--border);padding:6px 10px;margin:10px 0 0;color:var(--text-2);font-size:12.5px;background:var(--panel-2);border-radius:0 4px 4px 0}
.note.warning{border-left-color:var(--warn)}
.note.truncated{border-left-color:var(--err);color:var(--text)}
.turn{border:1px solid var(--border);border-radius:var(--radius);background:var(--panel);margin:0 0 18px;padding:14px 16px 12px}
.turn-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;border-bottom:1px solid var(--border);padding-bottom:5px}
.turn-meta{margin-top:8px}
.turn-error{margin:10px 0 0;padding:8px 10px;border:1px solid var(--err);border-radius:6px;color:var(--err);background:var(--panel-2);font-size:12.5px}
.user-block,.agent-block{margin-top:4px}
.user-message{margin:0 0 8px;border:1px solid var(--border);border-radius:6px;background:var(--bg);padding:8px 10px}
.user-message-head{display:flex;align-items:center;gap:6px;margin-bottom:4px;font-size:12px}
pre{font-family:var(--mono);font-size:12px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;margin:6px 0 0}
pre.user-input{background:var(--code-bg);padding:8px 10px;border-radius:6px;margin:0}
pre.code{background:var(--code-bg);padding:8px 10px;border-radius:6px;max-height:420px;overflow:auto}
details.event{border:1px solid var(--border);border-radius:6px;background:var(--bg);padding:6px 10px;margin:6px 0}
details.event>summary{cursor:pointer;font-size:12.5px;font-weight:600;overflow-wrap:anywhere}
details.event[open]>summary{margin-bottom:4px}
details.thinking{background:var(--panel-2)}
details.subagent{border-left:3px solid var(--accent)}
.subagent-activity{border-left:2px solid var(--accent)}
.subagent-children{margin:8px 0 4px 6px;padding-left:8px;border-left:1px dashed var(--border)}
.md-body{font-size:13.5px;overflow-wrap:anywhere}
.md-body p{margin:6px 0}.md-body h1,.md-body h2,.md-body h3{text-transform:none;letter-spacing:0;color:var(--text);margin:10px 0 6px}
.md-body ul,.md-body ol{margin:6px 0;padding-left:22px}
.md-body code{font-family:var(--mono);font-size:12px;background:var(--code-bg);padding:1px 4px;border-radius:4px}
.md-body pre{background:var(--code-bg);padding:8px 10px;border-radius:6px;overflow:auto}
.md-body pre code{background:transparent;padding:0}
.md-body blockquote{margin:6px 0;padding:2px 10px;border-left:3px solid var(--border);color:var(--muted)}
.md-body table{border-collapse:collapse;margin:8px 0;font-size:12.5px}
.md-body th,.md-body td{border:1px solid var(--border);padding:4px 8px;text-align:left}
.md-code-block{margin:8px 0}.md-code-head{font-size:11px;color:var(--muted);font-family:var(--mono)}
.md-pre{margin:4px 0 0;background:var(--code-bg);padding:8px 10px;border-radius:6px;overflow:auto}
.md-body a{color:var(--accent)}
.event{font-size:12.5px}
.tool-use,.tool-result,.command{background:var(--bg)}
.file-edit,.status-row,.approval,.outside-changed,.lifecycle-line{margin:5px 0;overflow-wrap:anywhere}
.lifecycle-line{font-size:11.5px;color:var(--muted)}
.lifecycle-line code{font-family:var(--mono)}
.trunc-note{margin:6px 0 0;font-size:11.5px;color:var(--warn);font-family:var(--mono)}
.workspace-changed{margin:8px 0;padding:8px 10px;border:1px solid var(--border);border-radius:6px;background:var(--bg)}
.workspace-changed h4{margin-top:0}
.file-table{border-collapse:collapse;width:100%;font-size:12px}
.file-table th,.file-table td{border:1px solid var(--border);padding:4px 6px;text-align:left;vertical-align:top;overflow-wrap:anywhere}
.final-reply{border:1px solid var(--border);border-radius:6px;background:var(--bg);padding:8px 12px;margin-top:10px}
.final-reply h3{margin-top:4px}
.turn-files{margin-top:8px;font-size:12px;overflow-wrap:anywhere}
.turn-foot{margin-top:10px;padding-top:8px;border-top:1px solid var(--border);font-size:12px;color:var(--muted)}
.transcript-foot{margin-top:26px;padding-top:12px;border-top:1px solid var(--border);font-size:11.5px;color:var(--muted)}
.transcript-foot p{margin:4px 0}
details.raw-payload{margin-top:6px}
@media (max-width:640px){.transcript{padding:16px 10px 32px}.kv{grid-template-columns:1fr}}
@media print{body{background:#fff;color:#000}.transcript{max-width:none;padding:0}.turn{break-inside:avoid}details.event{border-color:#ccc}}
`;

/**
 * Render a self-contained HTML preview. No scripts, no external resources.
 */
export function serializeTranscriptHtml(transcript) {
  const meta = transcript.meta ?? {};
  const session = transcript.session ?? {};
  const turns = Array.isArray(transcript.turns) ? transcript.turns : [];
  const title = session.sessionTitle || 'Untitled session';
  const redactionLabel = meta.redaction === 'best-effort' ? 'Redaction: best-effort' : 'No redaction';
  const usage = session.usage ?? {};
  const cumulative = typeof usage.cumulativeTokens === 'number' ? `${formatTokenCount(usage.cumulativeTokens)} tokens` : '—';
  const usageTitle =
    usage.turnsWithoutUsage > 0
      ? `${usage.turnsWithoutUsage} of ${(usage.turnsWithUsage ?? 0) + (usage.turnsWithoutUsage ?? 0)} turns did not report usage.`
      : usage.cumulativeTokens === null || usage.cumulativeTokens === undefined
        ? 'The agent did not report token usage.'
        : 'Cumulative tokens reported by the agent across turns (input + output + cache, as reported). Informational only — not a bill.';
  const estimate = formatContextEstimate(usage.lastRequestContextEstimate);
  const truncated = meta.truncated === true;
  const limitBytes = meta.truncation?.limitBytes ?? DEFAULT_MAX_EXPORT_BYTES;

  const headerMeta = [];
  headerMeta.push(`<div><dt>Project</dt><dd>${escapeHtml(session.projectName ?? session.projectId ?? '—')}</dd></div>`);
  headerMeta.push(`<div><dt>Agent</dt><dd>${escapeHtml(session.agent?.displayName ?? session.agent?.id ?? 'agent')}${session.agent?.version ? ` <span class="muted">${escapeHtml(String(session.agent.version))}</span>` : ''}</dd></div>`);
  headerMeta.push(`<div><dt>Model</dt><dd>${escapeHtml(session.model ?? 'default')}</dd></div>`);
  headerMeta.push(`<div><dt>Permission</dt><dd>${escapeHtml(session.permission ?? '—')}</dd></div>`);
  headerMeta.push(`<div><dt>Session ID</dt><dd class="mono-sm">${escapeHtml(session.sessionId ?? '—')}</dd></div>`);
  headerMeta.push(`<div><dt>Agent session ID</dt><dd class="mono-sm">${escapeHtml(session.claudeSessionId ?? '—')}</dd></div>`);
  headerMeta.push(`<div><dt>Created</dt><dd>${escapeHtml(session.createdAt ?? '—')}</dd></div>`);
  headerMeta.push(`<div><dt>Updated</dt><dd>${escapeHtml(session.updatedAt ?? '—')}</dd></div>`);
  headerMeta.push(`<div><dt>Turns</dt><dd>${escapeHtml(String(session.turnCount ?? turns.length))}</dd></div>`);
  headerMeta.push(`<div><dt>Elapsed</dt><dd>${escapeHtml(formatElapsedMs(session.elapsedMs))}</dd></div>`);
  headerMeta.push(`<div><dt>Cumulative tokens</dt><dd title="${escapeHtml(usageTitle)}">${escapeHtml(cumulative)}${usage.turnsWithoutUsage > 0 ? ` <span class="muted">(${escapeHtml(String(usage.turnsWithoutUsage))} of ${escapeHtml(String((usage.turnsWithUsage ?? 0) + (usage.turnsWithoutUsage ?? 0)))} turns did not report usage)</span>` : ''}</dd></div>`);
  if (estimate) headerMeta.push(`<div><dt>Context</dt><dd>${escapeHtml(estimate)}</dd></div>`);

  const body = turns.length
    ? turns.map(renderTurn).join('\n')
    : '<section class="turn"><p class="muted">No turns recorded in this session yet — this export contains session metadata only.</p></section>';

  const footerLines = [
    `<p>Generated locally by LOOM at ${escapeHtml(meta.exportedAt ?? '')}. Nothing was uploaded.</p>`,
    `<p>${
      meta.redaction === 'best-effort'
        ? `Redaction: best-effort — ${escapeHtml(REDACTION_NOTE)}`
        : 'Redaction: none — this file may contain secrets or personal data.'
    }</p>`,
    `<p>${escapeHtml(NATIVE_LOGS_NOTE)}</p>`,
    `<p>${escapeHtml(RECORDED_SESSION_NOTE)}</p>`,
  ];
  if (truncated) {
    footerLines.push(
      `<p>${escapeHtml(TRUNCATION_NOTE(limitBytes))} Kept ${escapeHtml(String(meta.truncation?.keptRecords ?? '?'))} of ${escapeHtml(String(meta.truncation?.totalRecords ?? '?'))} records.</p>`,
    );
  }

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="generator" content="LOOM ${escapeHtml(TRANSCRIPT_SPEC)}">
<title>${escapeHtml(`Transcript · ${title}`)}</title>
<style>${TRANSCRIPT_CSS}</style>
</head>
<body>
<main class="transcript">
<header class="session-head">
<div class="badges">${badge(session.statusLabel ?? transcriptStatusLabel(session.status), statusTone(session.status))}${badge(redactionLabel, meta.redaction === 'best-effort' ? 'ok' : 'warn')}${badge('Native logs: not included', 'muted')}</div>
<h1>${escapeHtml(title)}</h1>
<p class="sub">${escapeHtml(session.agent?.displayName ?? session.agent?.id ?? 'agent')} · ${escapeHtml(session.model ?? 'default')} · ${escapeHtml(String(turns.length))} turn${turns.length === 1 ? '' : 's'}</p>
<dl class="kv">${headerMeta.join('')}</dl>
<p class="note">${escapeHtml(RECORDED_SESSION_NOTE)}</p>
<p class="note warning">${escapeHtml(SENSITIVE_WARNING)}</p>${truncated ? `<p class="note truncated">${escapeHtml(TRUNCATION_NOTE(limitBytes))}</p>` : ''}
</header>
${body}
<footer class="transcript-foot">
${footerLines.join('\n')}
</footer>
</main>
</body>
</html>
`;
}

/* --------------------------------------------------------------------------
 * File helpers for the HTTP layer
 * ------------------------------------------------------------------------ */

export function transcriptFileName(sessionId, format) {
  const ext = format === 'html' ? 'html' : format === 'json' ? 'json' : 'jsonl';
  return `loom-${sessionId}-transcript.${ext}`;
}

export function transcriptContentType(format) {
  if (format === 'html') return 'text/html; charset=utf-8';
  if (format === 'json') return 'application/json; charset=utf-8';
  return 'application/x-ndjson; charset=utf-8';
}
