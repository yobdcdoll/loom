/**
 * Post-terminal actions/outcomes log (contract v0, point 4).
 *
 * The run event log is read-only after its terminal event. User actions and
 * their outcomes live in a separate append-only log:
 *   <dataDir>/runs/<runId>/actions.jsonl
 * Each line: { v: 1, seq, ts, runId, type, actor, payload }
 * (seq is per actions file, starting at 1; type is one of ACTION_TYPES).
 *
 * Actions are only accepted once the run is in a terminal state.
 */

import fs from 'node:fs';
import path from 'node:path';
import { readEvents } from './events.js';
import { replayEvents } from './replay.js';
import { isTerminalState } from './run-state.js';
import { createRunCommandTool } from './tools/run-command.js';
import { DEFAULT_DATA_DIR } from './runner.js';

export const ACTION_SCHEMA_VERSION = 1;
export const ACTION_TYPES = Object.freeze(['verify_rerun', 'export_patch', 'accept_diff', 'mark_done']);

const RUN_ID_RE = /^[A-Za-z0-9_-]+$/;

function assertRunId(runId) {
  if (typeof runId !== 'string' || !RUN_ID_RE.test(runId)) {
    const err = new Error(`invalid runId: ${JSON.stringify(runId)}`);
    err.code = 'INVALID_RUN_ID';
    throw err;
  }
}

export function runDirFor({ dataDir = DEFAULT_DATA_DIR, runId }) {
  assertRunId(runId);
  return path.join(path.resolve(dataDir), 'runs', runId);
}

export function actionsFilePath({ dataDir = DEFAULT_DATA_DIR, runId }) {
  return path.join(runDirFor({ dataDir, runId }), 'actions.jsonl');
}

/**
 * Read actions.jsonl for a run. Returns [] when the file does not exist.
 * A torn last line (no trailing newline) is ignored.
 */
export function readActions({ dataDir = DEFAULT_DATA_DIR, runId }) {
  const file = actionsFilePath({ dataDir, runId });
  if (!fs.existsSync(file)) return [];
  const text = fs.readFileSync(file, 'utf8');
  if (text === '') return [];
  const terminatedByNewline = /\r?\n$/.test(text);
  const lines = text.split(/\r?\n/);
  if (terminatedByNewline) lines.pop();
  const records = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === '') continue;
    try {
      records.push(JSON.parse(line));
    } catch (err) {
      const isLast = i === lines.length - 1;
      if (isLast && !terminatedByNewline) break;
      throw new Error(`${file}:${i + 1}: invalid JSON action line (${err.message})`);
    }
  }
  return records;
}

function loadRunSummary({ dataDir, runId }) {
  const logPath = path.join(runDirFor({ dataDir, runId }), 'events.jsonl');
  if (!fs.existsSync(logPath)) {
    const err = new Error(`run not found: ${runId}`);
    err.code = 'RUN_NOT_FOUND';
    throw err;
  }
  const events = readEvents(logPath);
  if (events.length === 0) {
    const err = new Error(`run has no events: ${runId}`);
    err.code = 'RUN_NOT_FOUND';
    throw err;
  }
  return { summary: replayEvents(events), events, logPath };
}

/**
 * Append an action record. The run must exist and be terminal.
 */
export function appendAction({
  dataDir = DEFAULT_DATA_DIR,
  runId,
  type,
  payload = {},
  actor = 'user',
  now = () => Date.now(),
}) {
  if (!ACTION_TYPES.includes(type)) {
    const err = new Error(`unknown action type "${type}" (allowed: ${ACTION_TYPES.join(', ')})`);
    err.code = 'INVALID_ACTION_TYPE';
    throw err;
  }
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    const err = new Error('action payload must be a plain object');
    err.code = 'INVALID_ACTION_PAYLOAD';
    throw err;
  }
  if (typeof actor !== 'string' || actor.trim() === '') {
    const err = new Error('action actor must be a non-empty string');
    err.code = 'INVALID_ACTOR';
    throw err;
  }

  const { summary } = loadRunSummary({ dataDir, runId });
  if (!isTerminalState(summary.status)) {
    const err = new Error(`run is not terminal (status: ${summary.status}); actions are only recorded after a terminal state`);
    err.code = 'RUN_NOT_TERMINAL';
    throw err;
  }

  const existing = readActions({ dataDir, runId });
  const lastSeq = existing.reduce((max, r) => (Number.isInteger(r?.seq) && r.seq > max ? r.seq : max), 0);
  const record = {
    v: ACTION_SCHEMA_VERSION,
    seq: lastSeq + 1,
    ts: new Date(now()).toISOString(),
    runId,
    type,
    actor,
    payload,
  };
  const file = actionsFilePath({ dataDir, runId });
  fs.appendFileSync(file, `${JSON.stringify(record)}\n`, 'utf8');
  return record;
}

/**
 * Perform a user action and record it in the actions log.
 *  - verify_rerun: re-runs the run's configured verification command in the
 *    workspace and records command/ok/exitCode/stdout/stderr/timedOut/durationMs.
 *  - export_patch: records the stored workspace.patch artifact (sha256 + files).
 *  - accept_diff / mark_done: records the caller payload as-is.
 */
export async function performAction({
  dataDir = DEFAULT_DATA_DIR,
  runId,
  type,
  payload = {},
  actor = 'user',
  timeoutMs = 30_000,
  now = () => Date.now(),
} = {}) {
  if (!ACTION_TYPES.includes(type)) {
    const err = new Error(`unknown action type "${type}" (allowed: ${ACTION_TYPES.join(', ')})`);
    err.code = 'INVALID_ACTION_TYPE';
    throw err;
  }
  const { summary } = loadRunSummary({ dataDir, runId });
  if (!isTerminalState(summary.status)) {
    const err = new Error(`run is not terminal (status: ${summary.status}); actions are only recorded after a terminal state`);
    err.code = 'RUN_NOT_TERMINAL';
    throw err;
  }

  if (type === 'verify_rerun') {
    if (!summary.verifyCommand) {
      const err = new Error('run has no verification command configured');
      err.code = 'VERIFICATION_REQUIRED';
      throw err;
    }
    const dir = summary.workspace?.dir;
    if (!dir) {
      const err = new Error('run has no workspace directory recorded');
      err.code = 'WORKSPACE_REQUIRED';
      throw err;
    }
    const tool = createRunCommandTool();
    const result = await tool.execute({ command: summary.verifyCommand }, { dir, timeoutMs });
    const ok = result.ok === true && result.exitCode === 0;
    return appendAction({
      dataDir,
      runId,
      type,
      actor,
      now,
      payload: {
        ...payload,
        command: summary.verifyCommand,
        ok,
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
        truncated: result.truncated,
        timedOut: result.timedOut,
        durationMs: result.durationMs,
      },
    });
  }

  if (type === 'export_patch') {
    const wc = summary.workspaceChanged;
    const patchPath = path.join(runDirFor({ dataDir, runId }), 'workspace.patch');
    if (!wc || !fs.existsSync(patchPath)) {
      const err = new Error('no workspace patch artifact exists for this run');
      err.code = 'NO_PATCH';
      throw err;
    }
    return appendAction({
      dataDir,
      runId,
      type,
      actor,
      now,
      payload: {
        ...payload,
        patchFile: 'workspace.patch',
        patchSha256: wc.patchSha256,
        files: wc.files.map((f) => ({ path: f.path, change: f.change })),
      },
    });
  }

  // accept_diff / mark_done
  return appendAction({ dataDir, runId, type, actor, now, payload: { ...payload } });
}
